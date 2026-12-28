/**
 * PolygonMassiveAdapter — MarketDataProvider implementation backed by the
 * Massive (formerly Polygon.io) REST API on the free Basic plan (decision
 * D4): end-of-day data, two years of history, 5 calls a minute.
 *
 * Basic has no snapshot (live quote) endpoints, so a quote here is the latest
 * session's closing price from the market-wide grouped daily bars, with the
 * change measured against the session before (two calls price every symbol;
 * bars are cached per date in this process). The app itself reads quotes,
 * and the history it has stored (x09), from the Postgres price store
 * (StoredQuoteProvider) so request paths don't spend the shared rate limit
 * on them; the nightly ingest (i32) fills that store through getDailyBars
 * and getDailyHistory.
 *
 * Environment variables:
 *   POLYGON_API_KEY  — API key appended to every request. Without one the
 *                      adapter still constructs, and every request rejects
 *                      with MarketDataNotConfiguredError before any fetch.
 *   POLYGON_BASE_URL — base URL, defaults to https://api.polygon.io
 */

import {
  easternDateTime,
  getEasternParts,
  getMarketDay,
  lastCompletedSession,
  previousTradingDay,
} from '@/lib/markets/market-hours';
import type { TickerReference } from '@/lib/markets/security-profile';
import type {
  Fundamentals,
  MarketDataProvider,
  OHLC,
  Quote,
  SymbolResult,
} from '@/types/market-data';

import type { ProviderQuota } from './massive-quota';
import { MarketDataNotConfiguredError } from './errors';

// ---------------------------------------------------------------------------
// Custom error classes
// ---------------------------------------------------------------------------

/** Thrown when Polygon returns a 429 rate-limit response. */
export class PolygonRateLimitError extends Error {
  public readonly retryAfterMs: number;

  constructor(retryAfterMs: number, url: string) {
    super(
      `PolygonMassiveAdapter: Rate limited (429). ` +
        `Retry after ${retryAfterMs}ms — ${url}`,
    );
    this.name = 'PolygonRateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** Thrown for non-rate-limit HTTP errors from Polygon. */
export class PolygonApiError extends Error {
  public readonly status: number;
  public readonly statusText: string;

  constructor(status: number, statusText: string, url: string) {
    super(
      `PolygonMassiveAdapter: HTTP ${status} ${statusText} — ${url}`,
    );
    this.name = 'PolygonApiError';
    this.status = status;
    this.statusText = statusText;
  }
}

/** Thrown when a request to Polygon times out. */
export class PolygonTimeoutError extends Error {
  public readonly timeoutMs: number;

  constructor(timeoutMs: number, url: string) {
    super(
      `PolygonMassiveAdapter: Request timed out after ${timeoutMs}ms — ${url}`,
    );
    this.name = 'PolygonTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

// ---------------------------------------------------------------------------
// Polygon-specific response shapes (private — never exported)
// ---------------------------------------------------------------------------

interface PolygonAggBar {
  t: number; // millisecond unix timestamp
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

interface PolygonAggsResponse {
  status: string;
  resultsCount?: number;
  results?: PolygonAggBar[];
}

/** A grouped daily bar: an aggregate bar plus the ticker it belongs to. */
interface PolygonGroupedBar extends PolygonAggBar {
  T: string;
}

/** GET /stocks/v1/splits (replaces the deprecated /v3/reference/splits). */
interface PolygonSplitsResponse {
  status: string;
  results?: Array<{ id?: unknown; ticker?: string; execution_date?: string; split_from?: unknown; split_to?: unknown }>;
  next_url?: string;
}

interface PolygonGroupedResponse {
  status: string;
  resultsCount?: number;
  results?: PolygonGroupedBar[];
}

interface PolygonTickerDetail {
  ticker: string;
  name?: string;
  description?: string;
  market_cap?: number;
  primary_exchange?: string;
  type?: string;
  active?: boolean;
  currency_name?: string;
  sic_code?: string;
  sic_description?: string;
  homepage_url?: string;
}

interface PolygonTickerDetailResponse {
  status: string;
  results?: PolygonTickerDetail;
}

interface PolygonTickerSearchItem {
  ticker: string;
  name: string;
  type: string;
  primary_exchange: string;
  active: boolean;
}

interface PolygonTickerSearchResponse {
  status: string;
  results?: PolygonTickerSearchItem[];
}

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/** A stock split: from its execution date on, adjusted prices use the new scale. */
export interface SplitEvent {
  symbol: string;
  /** Eastern trading date, YYYY-MM-DD. */
  executionDate: string;
  /**
   * The ratio: `splitFrom` old shares became `splitTo` new ones (10-for-1:
   * from 1, to 10). Absent when the provider's numbers aren't positive.
   */
  splitFrom?: number;
  splitTo?: number;
  /** The provider's id for the action: the same action listed twice is applied once. */
  id?: string;
}

/**
 * One symbol's bar for one session. Matches the price store's
 * `PriceBarInput` apart from `source`, so the nightly ingest (i32) can
 * store these as they are.
 */
export interface DailyBar {
  symbol: string;
  /** Eastern trading date, YYYY-MM-DD. */
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface PolygonAdapterConfig {
  /** Request timeout in milliseconds. Default: 10 000 */
  timeoutMs?: number;
  /** Maximum retries on 429 rate-limit. Default: 3 */
  maxRetries?: number;
  /** Initial backoff delay in ms for rate-limit retries. Default: 1 000 */
  initialBackoffMs?: number;
  /** Clock that picks the latest session and ages cached bars. Default: the system clock */
  now?: () => Date;
  /** fetch implementation. Default: `globalThis.fetch`, looked up per request */
  fetch?: typeof globalThis.fetch;
  /**
   * The call budget shared with every other Massive caller (see
   * massive-quota.ts), taken before each request. Default: none.
   */
  quota?: ProviderQuota;
}

type RetryConfig = Required<Pick<PolygonAdapterConfig, 'timeoutMs' | 'maxRetries' | 'initialBackoffMs'>>;

const DEFAULT_CONFIG: RetryConfig = {
  timeoutMs: 10_000,
  maxRetries: 3,
  initialBackoffMs: 1_000,
};

/**
 * A published day's bars change only when a split restates the adjusted
 * prices, so even a full day is refetched hourly. An empty day usually
 * means it isn't published yet; it is asked for again after 10 minutes.
 */
const DAILY_BARS_TTL_MS = 60 * 60_000;
const EMPTY_DAILY_BARS_TTL_MS = 10 * 60_000;
/** Quotes read two or three days. A day's file holds every US stock (a few MB). */
const MAX_CACHED_DAYS = 4;

const NYSE_CLOSE_MINUTES = 16 * 60;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Massive's option ticker: O:, the root, YYMMDD, C or P, the strike × 1000 in eight digits. */
const OPTION_CONTRACT = /^O:[A-Z0-9]{1,6}\d{6}[CP]\d{8}$/;

// ---------------------------------------------------------------------------
// Range helpers
// ---------------------------------------------------------------------------

/**
 * How far back Basic's daily history goes: two years. MAX asks for all of
 * it, and no range asks for more (x22): there is no 5Y, since Massive can't
 * serve one on this plan and its two years would only repeat MAX.
 */
export const PLAN_HISTORY_DAYS = 730;

/** Calendar days each range reaches back from today's Eastern date. */
const RANGE_DAYS: Record<string, number> = {
  '1W': 7,
  '1M': 30,
  '3M': 90,
  '6M': 180,
  '1Y': 365,
  '2Y': PLAN_HISTORY_DAYS,
  MAX: PLAN_HISTORY_DAYS,
};

/**
 * Ranges counted in sessions. Basic has no intraday bars, so 1D and 5D are
 * the last one and five sessions' daily bars.
 */
const RANGE_SESSIONS: Record<string, number> = {
  '1D': 1,
  '5D': 5,
};

/**
 * Extra sessions (a week's) a session range asks for, so it still has enough
 * bars while the last session isn't published yet (Massive publishes after
 * the close) or a symbol didn't trade on one.
 */
const SESSION_RANGE_SLACK = 5;

export interface HistoryWindow {
  /** First and last Eastern dates to ask for, YYYY-MM-DD. */
  from: string;
  to: string;
  /** For a session range, how many of the newest bars it keeps. */
  sessions?: number;
}

/**
 * The dates a history range covers (x22): the window asked of the aggregates
 * endpoint, in Eastern dates from the market calendar. Every range the
 * history routes accept has one; anything else is refused rather than
 * answered with some other window.
 */
export function rangeToDates(range: string, now: Date): HistoryWindow {
  const key = range.toUpperCase();
  const today = getEasternParts(now).date;

  const sessions = RANGE_SESSIONS[key];
  if (sessions !== undefined) {
    const through = lastCompletedSession(now);
    let from = through;
    for (let i = 0; i < sessions - 1 + SESSION_RANGE_SLACK; i++) from = previousTradingDay(from);
    return { from, to: through, sessions };
  }

  if (key === 'YTD') return { from: `${today.slice(0, 4)}-01-01`, to: today };

  const days = RANGE_DAYS[key];
  if (days === undefined) {
    throw new Error(`PolygonMassiveAdapter: Unknown history range "${range}".`);
  }
  return { from: minusDays(today, days), to: today };
}

/** A calendar date `days` before `date`, both YYYY-MM-DD. */
function minusDays(date: string, days: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - days);
  return day.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Safe conversion of a value to a finite number, returning fallback on NaN/Infinity. */
function safeNumber(value: unknown, fallback: number = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Safely convert a millisecond timestamp to an ISO string. */
function safeTimestamp(ms: unknown): string {
  const raw = Number(ms);
  if (!Number.isFinite(raw) || raw <= 0) {
    return new Date().toISOString();
  }
  const d = new Date(raw);
  // Guard against "Invalid Date"
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

/** When a trading day starts since 23/5 trading: 9:00 PM ET the evening before. */
const TRADING_DAY_START_HOUR = 21;

/**
 * The start of the trading day a daily bar covers, at midnight ET. Up to
 * December 4, 2026 Massive stamps a daily bar with exactly that. Since 23/5
 * trading began (December 7) it stamps the day's start, 9:00 PM ET the
 * evening before, which read as a calendar date is a day early.
 */
export function dailyBarStart(ms: number): Date {
  const at = new Date(ms);
  if (Number.isNaN(at.getTime())) return at;
  const { hour, date } = getEasternParts(at);
  if (hour < TRADING_DAY_START_HOUR) return at;
  return easternDateTime(minusDays(date, -1), 0);
}

/** Redact the API key from a URL (or any message quoting one) for safe logging. */
function redactUrl(url: string, apiKey: string): string {
  return apiKey ? url.split(apiKey).join('***') : url;
}

/** Validate that a symbol string is non-empty after trimming. */
function validateSymbol(symbol: string): string {
  const trimmed = symbol.trim();
  if (!trimmed) {
    throw new Error('PolygonMassiveAdapter: Symbol must be a non-empty string.');
  }
  return trimmed;
}

/** The latest session with published bars, the session before it, and when it closed. */
interface ClosingSessions {
  date: string;
  closedAt: string;
  bars: Map<string, DailyBar>;
  previous: Map<string, DailyBar>;
}

/**
 * A symbol's closing quote, or undefined when the session has no positive
 * close for it: an unpriced symbol is left out, never valued at zero.
 */
function closingQuote(symbol: string, sessions: ClosingSessions): Quote | undefined {
  const bar = sessions.bars.get(symbol);
  if (!bar || !(bar.close > 0)) return undefined;

  // Without an earlier close (the symbol's first session) there is no
  // change to measure: it is unknown, not zero.
  const previousClose = sessions.previous.get(symbol)?.close ?? 0;
  const change = previousClose > 0 ? bar.close - previousClose : null;
  return {
    symbol,
    price: bar.close,
    change,
    changePercent: change !== null ? (change / previousClose) * 100 : null,
    timestamp: sessions.closedAt,
    kind: 'close',
    isRealtime: false,
  };
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class PolygonMassiveAdapter implements MarketDataProvider {
  /** False without an API key; every request then rejects with MarketDataNotConfiguredError. */
  readonly isConfigured: boolean;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly config: RetryConfig;
  private readonly now: () => Date;
  private readonly fetchImpl: typeof globalThis.fetch | undefined;
  private readonly quota: ProviderQuota | undefined;
  /** Grouped daily bars by date. Concurrent callers share the pending request. */
  private readonly dailyBarsCache = new Map<string, { bars: Promise<Map<string, DailyBar>>; expiresAt: number }>();

  constructor(
    apiKey: string = process.env.POLYGON_API_KEY ?? '',
    baseUrl: string = process.env.POLYGON_BASE_URL || 'https://api.polygon.io',
    config: PolygonAdapterConfig = {},
  ) {
    this.apiKey = apiKey.trim();
    this.isConfigured = this.apiKey.length > 0;
    this.baseUrl = baseUrl.replace(/\/+$/, ''); // strip trailing slashes
    const { now, fetch, quota, ...retry } = config;
    this.config = { ...DEFAULT_CONFIG, ...retry };
    this.now = now ?? (() => new Date());
    this.fetchImpl = fetch;
    this.quota = quota;
  }

  // -----------------------------------------------------------------------
  // MarketDataProvider implementation
  // -----------------------------------------------------------------------

  async getQuote(symbol: string): Promise<Quote> {
    this.assertConfigured();
    const sym = validateSymbol(symbol).toUpperCase();
    const sessions = await this.latestSessions();
    const quote = closingQuote(sym, sessions);

    if (!quote) {
      throw new PolygonApiError(
        404,
        `No closing price for symbol "${sym}"`,
        redactUrl(this.groupedDailyUrl(sessions.date), this.apiKey),
      );
    }

    return quote;
  }

  async getBatchQuotes(symbols: string[]): Promise<Quote[]> {
    this.assertConfigured();
    if (symbols.length === 0) return [];

    // Validate and deduplicate
    const uniqueSymbols = [
      ...new Set(symbols.map((s) => validateSymbol(s).toUpperCase())),
    ];

    const sessions = await this.latestSessions();
    return uniqueSymbols.flatMap((s) => closingQuote(s, sessions) ?? []);
  }

  async getHistoricalPrices(symbol: string, range: string): Promise<OHLC[]> {
    return (await this.getDailyHistory(symbol, range)).bars;
  }

  /**
   * Daily bars for a range, and how many of the provider's rows couldn't be
   * read (missing a time or a price) and were left out. Charts only need the
   * bars; the nightly backfill also needs the count, since a left-out row is
   * a missing session it must not treat as a complete history.
   */
  async getDailyHistory(symbol: string, range: string): Promise<{ bars: OHLC[]; unreadable: number }> {
    this.assertConfigured();
    const sym = validateSymbol(symbol);
    const { from, to, sessions } = rangeToDates(range, this.now());
    const url =
      `${this.baseUrl}/v2/aggs/ticker/` +
      `${encodeURIComponent(sym.toUpperCase())}/range/1/day/${from}/${to}` +
      `?adjusted=true&sort=asc&limit=5000&apiKey=${this.apiKey}`;

    const data = await this.fetchWithRetry<PolygonAggsResponse>(url);

    // Oldest first: a session range (1D, 5D) keeps its newest sessions.
    const allRows = data.results ?? [];
    const rows = sessions === undefined ? allRows : allRows.slice(-sessions);
    // Filter out bars with missing essential OHLC fields
    const validBars = rows.filter(
      (bar) =>
        bar &&
        Number.isFinite(bar.t) &&
        Number.isFinite(bar.o) &&
        Number.isFinite(bar.h) &&
        Number.isFinite(bar.l) &&
        Number.isFinite(bar.c),
    );

    return { bars: validBars.map((bar) => this.mapAggToOHLC(bar)), unreadable: rows.length - validBars.length };
  }

  /**
   * An option contract's newest daily close from `from` to `to` (Eastern
   * dates), and the trading day it's from; null when it didn't trade in
   * that window (launch item i63). `contract` is Massive's ticker,
   * O:AAPL270115C00250000. A plan without options data answers 403.
   */
  async getLatestOptionClose(contract: string, from: string, to: string): Promise<{ date: string; close: number } | null> {
    this.assertConfigured();
    if (!OPTION_CONTRACT.test(contract)) throw new Error(`PolygonMassiveAdapter: ${contract} is not an option contract ticker.`);
    const url =
      `${this.baseUrl}/v2/aggs/ticker/${encodeURIComponent(contract)}/range/1/day/${from}/${to}` +
      `?adjusted=true&sort=desc&limit=10&apiKey=${this.apiKey}`;
    const data = await this.fetchWithRetry<PolygonAggsResponse>(url);
    const bar = (data.results ?? []).find((b) => b && Number.isFinite(b.t) && Number.isFinite(b.c) && b.c >= 0);
    if (!bar) return null;
    return { date: getEasternParts(dailyBarStart(bar.t)).date, close: bar.c };
  }

  async getFundamentals(symbol: string): Promise<Fundamentals> {
    this.assertConfigured();
    const sym = validateSymbol(symbol);
    const url =
      `${this.baseUrl}/v3/reference/tickers/` +
      `${encodeURIComponent(sym.toUpperCase())}?apiKey=${this.apiKey}`;

    const data = await this.fetchWithRetry<PolygonTickerDetailResponse>(url);

    if (!data.results) {
      // Return a minimal Fundamentals object rather than crashing
      return { symbol: sym.toUpperCase() };
    }

    return this.mapTickerDetailToFundamentals(data.results);
  }

  /**
   * One ticker's reference data (name, security type, SIC industry code),
   * for the securities master (launch item i34): the same endpoint as
   * fundamentals. Null when Massive doesn't know the ticker (404).
   */
  async getTickerReference(symbol: string): Promise<TickerReference | null> {
    this.assertConfigured();
    const sym = validateSymbol(symbol).toUpperCase();
    const url = `${this.baseUrl}/v3/reference/tickers/${encodeURIComponent(sym)}?apiKey=${this.apiKey}`;
    let data: PolygonTickerDetailResponse;
    try {
      data = await this.fetchWithRetry<PolygonTickerDetailResponse>(url);
    } catch (error) {
      if (error instanceof PolygonApiError && error.status === 404) return null;
      throw error;
    }
    const d = data.results;
    if (!d) return null;
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
    return {
      symbol: sym,
      name: text(d.name),
      type: text(d.type),
      primaryExchange: text(d.primary_exchange),
      active: d.active !== false,
      currency: text(d.currency_name),
      sicCode: text(d.sic_code),
      sicDescription: text(d.sic_description),
    };
  }

  async searchSymbol(query: string): Promise<SymbolResult[]> {
    this.assertConfigured();
    const trimmed = query.trim();
    if (!trimmed) return [];

    const url =
      `${this.baseUrl}/v3/reference/tickers` +
      `?search=${encodeURIComponent(trimmed)}` +
      `&market=stocks&active=true&limit=10&apiKey=${this.apiKey}`;

    const data = await this.fetchWithRetry<PolygonTickerSearchResponse>(url);

    // Filter out entries missing required fields
    const validResults = (data.results ?? []).filter(
      (item) =>
        item &&
        typeof item.ticker === 'string' &&
        item.ticker.length > 0 &&
        typeof item.name === 'string',
    );

    return validResults.map((item) => this.mapSearchItem(item));
  }

  // -----------------------------------------------------------------------
  // Grouped daily bars — the free plan's source of closing prices
  // -----------------------------------------------------------------------

  /**
   * Every US stock's split-adjusted bar for one session, keyed by symbol:
   * one call covers the whole market. Results are cached per date and
   * concurrent requests share one call. A day with no bars (not published
   * yet, or not a trading day) comes back as an empty map. Quotes read it
   * here; the nightly ingest (i32) reuses it.
   */
  async getDailyBars(date: string): Promise<Map<string, DailyBar>> {
    this.assertConfigured();
    if (!ISO_DATE.test(date)) {
      throw new Error(`PolygonMassiveAdapter: Expected a date as YYYY-MM-DD, got "${date}".`);
    }

    const cached = this.dailyBarsCache.get(date);
    if (cached && cached.expiresAt > this.now().getTime()) return cached.bars;

    // Re-inserted so the map stays in fetch order and the oldest day goes first.
    const entry = { bars: this.fetchDailyBars(date), expiresAt: Number.POSITIVE_INFINITY };
    this.dailyBarsCache.delete(date);
    this.dailyBarsCache.set(date, entry);
    for (const key of this.dailyBarsCache.keys()) {
      if (this.dailyBarsCache.size <= MAX_CACHED_DAYS) break;
      this.dailyBarsCache.delete(key);
    }

    try {
      const bars = await entry.bars;
      entry.expiresAt =
        this.now().getTime() + (bars.size > 0 ? DAILY_BARS_TTL_MS : EMPTY_DAILY_BARS_TTL_MS);
      return bars;
    } catch (err) {
      // Failures are not cached: the next caller asks again.
      if (this.dailyBarsCache.get(date) === entry) this.dailyBarsCache.delete(date);
      throw err;
    }
  }

  /**
   * The last completed session and the one before it. When the last
   * session's bars aren't published yet, the session before stands in, so
   * quotes show the latest closing prices that exist.
   */
  private async latestSessions(): Promise<ClosingSessions> {
    let date = lastCompletedSession(this.now());
    let previousDate = previousTradingDay(date);
    let [bars, previous] = await Promise.all([
      this.getDailyBars(date),
      this.getDailyBars(previousDate),
    ]);

    if (bars.size === 0) {
      date = previousDate;
      bars = previous;
      previousDate = previousTradingDay(date);
      previous = await this.getDailyBars(previousDate);
    }

    const closeMinutes = getMarketDay(date).closeMinutes ?? NYSE_CLOSE_MINUTES;
    return { date, closedAt: easternDateTime(date, closeMinutes).toISOString(), bars, previous };
  }

  private async fetchDailyBars(date: string): Promise<Map<string, DailyBar>> {
    let data: PolygonGroupedResponse;
    try {
      data = await this.fetchWithRetry<PolygonGroupedResponse>(this.groupedDailyUrl(date));
    } catch (err) {
      // Basic withholds the latest session until Massive publishes it at the
      // end of the day, answering 403 meanwhile: the same as not out yet. An
      // older day refused is a real plan or key problem and is thrown.
      if (err instanceof PolygonApiError && err.status === 403 && date >= lastCompletedSession(this.now())) {
        return new Map();
      }
      throw err;
    }

    const bars = new Map<string, DailyBar>();
    const price = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN);
    for (const bar of data.results ?? []) {
      // A row without a ticker is skipped rather than failing the whole
      // market's file. A ticker with unreadable prices stays in, with NaN
      // prices: nothing prices it (a close must be positive), and the ingest
      // counts it as a rejected bar instead of never knowing it was there.
      if (!bar || typeof bar.T !== 'string' || !bar.T.trim()) continue;
      const symbol = bar.T.trim().toUpperCase();
      bars.set(symbol, {
        symbol,
        date,
        open: price(bar.o),
        high: price(bar.h),
        low: price(bar.l),
        close: price(bar.c),
        volume: safeNumber(bar.v),
      });
    }
    return bars;
  }

  /**
   * Stock splits executed between two dates, inclusive (one call). Stored
   * split-adjusted history changes scale on the execution date, so the
   * nightly ingest refetches those symbols' history.
   */
  async getSplits(from: string, to: string, tickers?: readonly string[]): Promise<SplitEvent[]> {
    this.assertConfigured();
    if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) {
      throw new Error(`PolygonMassiveAdapter: Expected dates as YYYY-MM-DD, got "${from}" and "${to}".`);
    }
    // Every adjustment type (forward and reverse splits, stock dividends)
    // rescales adjusted bars. 5000 is the page maximum: far more than a few
    // days of US splits, so one page is the whole answer.
    // With tickers, only those stocks' actions (the holdings reconciliation
    // looks back further than a few days, so it narrows the answer).
    const only = tickers?.length ? `&ticker.any_of=${tickers.map((ticker) => encodeURIComponent(ticker)).join(',')}` : '';
    const url =
      `${this.baseUrl}/stocks/v1/splits` +
      `?execution_date.gte=${from}&execution_date.lte=${to}${only}&limit=5000&apiKey=${this.apiKey}`;
    const data = await this.fetchWithRetry<PolygonSplitsResponse>(url);
    if (data.next_url) {
      console.warn(`PolygonMassiveAdapter: more than one page of splits between ${from} and ${to}; using the first.`);
    }
    const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0;
    return (data.results ?? []).flatMap((split) => {
      if (typeof split?.ticker !== 'string' || !split.ticker.trim()) return [];
      if (typeof split.execution_date !== 'string' || !ISO_DATE.test(split.execution_date)) return [];
      const event: SplitEvent = { symbol: split.ticker.trim().toUpperCase(), executionDate: split.execution_date };
      if (typeof split.id === 'string' && split.id.trim()) event.id = split.id.trim();
      if (positive(split.split_from) && positive(split.split_to)) {
        event.splitFrom = split.split_from as number;
        event.splitTo = split.split_to as number;
      }
      return [event];
    });
  }

  private groupedDailyUrl(date: string): string {
    return (
      `${this.baseUrl}/v2/aggs/grouped/locale/us/market/stocks/${date}` +
      `?adjusted=true&apiKey=${this.apiKey}`
    );
  }

  private assertConfigured(): void {
    if (!this.isConfigured) throw new MarketDataNotConfiguredError('POLYGON_API_KEY');
  }

  // -----------------------------------------------------------------------
  // Private helpers — mapping Polygon shapes -> provider-agnostic models
  // -----------------------------------------------------------------------

  /** One daily bar, dated by its trading day. */
  private mapAggToOHLC(bar: PolygonAggBar): OHLC {
    return {
      timestamp: safeTimestamp(dailyBarStart(bar.t).getTime()),
      open: safeNumber(bar.o),
      high: safeNumber(bar.h),
      low: safeNumber(bar.l),
      close: safeNumber(bar.c),
      volume: safeNumber(bar.v),
    };
  }

  private mapTickerDetailToFundamentals(d: PolygonTickerDetail): Fundamentals {
    return {
      symbol: d.ticker,
      name: d.name ?? undefined,
      description: d.description ?? undefined,
      marketCap: d.market_cap != null ? safeNumber(d.market_cap) : undefined,
      primaryExchange: d.primary_exchange ?? undefined,
      type: d.type ?? undefined,
      // Polygon doesn't separate sector/industry; sic_description is closest
      industry: d.sic_description ?? undefined,
      website: d.homepage_url ?? undefined,
    };
  }

  private mapSearchItem(item: PolygonTickerSearchItem): SymbolResult {
    return {
      symbol: item.ticker,
      name: item.name ?? '',
      type: item.type ?? '',
      primaryExchange: item.primary_exchange ?? '',
      active: item.active ?? true,
    };
  }

  // -----------------------------------------------------------------------
  // HTTP helper with timeout, rate-limit retry, and error classification
  // -----------------------------------------------------------------------

  /**
   * Fetch with automatic retry on 429 rate-limit responses.
   * Uses exponential backoff with jitter.
   */
  private async fetchWithRetry<T>(url: string): Promise<T> {
    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt++) {
      if (this.quota) {
        const decision = await this.quota.reserve();
        // The shared budget is spent: no request is made, and waiting here
        // would only hold the caller. A route answers 429; the ingest waits.
        if (!decision.allowed) throw new PolygonRateLimitError(decision.retryAfterMs, redactUrl(url, this.apiKey));
      }
      try {
        return await this.fetchOnce<T>(url);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));

        // Only retry on rate-limit errors
        if (err instanceof PolygonRateLimitError && attempt < this.config.maxRetries) {
          const backoff =
            err.retryAfterMs > 0
              ? err.retryAfterMs
              : this.config.initialBackoffMs * Math.pow(2, attempt);
          // Add jitter: +/- 20%
          const jitter = backoff * (0.8 + Math.random() * 0.4);
          await this.sleep(jitter);
          continue;
        }

        throw lastError;
      }
    }

    // Should not be reached, but satisfies the compiler
    throw lastError ?? new Error('PolygonMassiveAdapter: Unexpected retry exhaustion');
  }

  /**
   * Single HTTP request with timeout and error classification.
   */
  private async fetchOnce<T>(url: string): Promise<T> {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      this.config.timeoutMs,
    );

    // No Next.js data cache: a grouped daily file is several MB, and the
    // adapter keeps its own per-date cache.
    const init: RequestInit = { signal: controller.signal, cache: 'no-store' };

    let res: Response;
    try {
      res = await (this.fetchImpl ? this.fetchImpl(url, init) : globalThis.fetch(url, init));
    } catch (err) {
      clearTimeout(timeoutId);

      // AbortController signals abort as an AbortError or DOMException
      if (
        err instanceof DOMException ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw new PolygonTimeoutError(
          this.config.timeoutMs,
          redactUrl(url, this.apiKey),
        );
      }

      // Network error (DNS failure, connection refused, etc.). The cause's
      // message can quote the URL, so it is redacted too.
      throw new Error(
        `PolygonMassiveAdapter: Network error — ${redactUrl(err instanceof Error ? err.message : String(err), this.apiKey)} — ${redactUrl(url, this.apiKey)}`,
      );
    } finally {
      clearTimeout(timeoutId);
    }

    if (!res.ok) {
      // Rate limit detection
      if (res.status === 429) {
        const retryAfterHeader = res.headers.get('Retry-After');
        const retryAfterMs = retryAfterHeader
          ? parseInt(retryAfterHeader, 10) * 1_000
          : this.config.initialBackoffMs;
        throw new PolygonRateLimitError(
          Number.isFinite(retryAfterMs) ? retryAfterMs : this.config.initialBackoffMs,
          redactUrl(url, this.apiKey),
        );
      }

      throw new PolygonApiError(
        res.status,
        res.statusText,
        redactUrl(url, this.apiKey),
      );
    }

    // Parse JSON safely
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new Error(
        `PolygonMassiveAdapter: Invalid JSON in response — ${redactUrl(url, this.apiKey)}`,
      );
    }

    if (body === null || typeof body !== 'object') {
      throw new Error(
        `PolygonMassiveAdapter: Unexpected response shape — ${redactUrl(url, this.apiKey)}`,
      );
    }

    return body as T;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
