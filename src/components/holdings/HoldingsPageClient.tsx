"use client";

import { ImportHoldingsDialog, type ImportAccountOption } from "./ImportHoldingsDialog";
import { NewAccountButton } from "@/components/portfolio/AccountControls";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useAutoRefreshQuotes } from "@/lib/hooks/useAutoRefreshQuotes";
import { describeQuotes } from "@/lib/markets/quote-label";
import { sectorFor, type Sector } from "@/lib/holdings/sector";
import {
    computeBucketAllocation,
    computeThemeExposure,
    employerSymbols,
    optionNetValue,
    policyBucketLabel,
    resolvePolicyBucketAssignment,
    themeLabel,
    themeWeightsForSymbol,
    type PolicyBucketId,
    type PolicyBucketStatus,
    type ThemeId,
    type ThemeWeight,
} from "@/lib/risk-policy";
import { HoldingsFilterRow } from "./HoldingsFilterRow";
import { useSettingsStore } from "@/lib/stores/settingsStore";
import { HoldingsFullTable, type HoldingsTableRow, type SmallPositionsTableGroup } from "./HoldingsFullTable";
import { HoldingsSummaryStrip } from "./HoldingsSummaryStrip";
import { OptionsRiskLedgerCard } from "./OptionsRiskLedgerCard";
import type { OptionThesisOption } from "./OptionPositionDialog";
import { toOptionRiskPosition, type AccountShares, type LoadedOptionPosition } from "@/lib/portfolio/option-positions";
import { isTodaysQuote } from "@/lib/markets/quote-session";
import { useEasternDate } from "@/lib/hooks/useEasternDate";
import { combineBySymbol, hasSymbolInSeveralAccounts, type HoldingsRowView } from "@/lib/holdings/combine";
import { smallPositionsLimitLabel, splitSmallPositions } from "@/lib/holdings/small-positions";
import { sortHoldings, type HoldingsSortKey } from "@/lib/holdings/sort";

/**
 * Phase 4 (AR-74) Holdings page wrapper.
 *
 * This component owns:
 *   - quote polling via `useAutoRefreshQuotes`, labelled delayed or close
 *   - the filter + sort state, and one row per account position or per symbol
 *   - which positions are small (src/lib/holdings/small-positions.ts)
 *   - the derived summary metrics
 *
 * The server page just fetches the seed + hands it here. The summary strip
 * and filter row downstream are stateless, and the table keeps only how
 * it's drawn: its scroll position and whether the small positions are open.
 */

export interface HoldingsSeed {
    id: string;
    symbol: string;
    name: string;
    quantity: number;
    avgCost: number;
    /** Null when there is no price for it yet (no quote, nothing stored). */
    currentPrice: number | null;
    marketValue: number;
    /** The account's ID; names can repeat. */
    accountId: string;
    account: string;
    /** Approx days since the position was opened, for the "Avg holding period" cell. */
    holdingDays?: number;
    /** Optional sector override — if omitted we fall back to `sectorFor(symbol)`. */
    sector?: Sector;
    policyBucket?: PolicyBucketId;
    /** The bucket its type suggests, until the user chooses one in Settings. */
    defaultBucket?: PolicyBucketId | null;
    themeWeights?: readonly ThemeWeight[];
}

export interface HoldingsPageClientProps {
    holdings: HoldingsSeed[];
    /** From `?view=`: one row per account position (the default) or per symbol. */
    initialRowView?: HoldingsRowView;
    /** The user's option positions, for the LEAPS ledger (launch item i63). */
    optionPositions?: readonly LoadedOptionPosition[];
    /** The user's theses, to link an option position to. */
    optionTheses?: readonly OptionThesisOption[];
    /** Accounts offered as the CSV import target, and for option positions. */
    importAccounts?: readonly ImportAccountOption[];
    /** What the accounts hold that a file's rows with no ticker may update or replace, for the import's preview. */
    importExisting?: React.ComponentProps<typeof ImportHoldingsDialog>["existing"];
    /** How many holdings valued by hand the accounts have: with any, the empty state says none has a ticker yet. */
    handValuedCount?: number;
    /** Cash across the accounts: part of what the LEAPS ledger measures against. */
    cashTotal?: number;
    /** Holdings valued by hand, across the accounts: part of it too. */
    handValuedTotal?: number;
    /**
     * Whether Settings can connect a bank (bankLinkingAvailable, x30). Without
     * it the empty state offers to add an account by hand instead of a
     * Connect link to a Settings card that says bank linking isn't set up.
     */
    bankLinking: boolean;
}

export function HoldingsPageClient({
    holdings,
    initialRowView = "account",
    optionPositions = [],
    optionTheses = [],
    importAccounts = [],
    importExisting,
    handValuedCount = 0,
    cashTotal = 0,
    handValuedTotal = 0,
    bankLinking,
}: HoldingsPageClientProps) {
    const [sectorFilter, setSectorFilter] = useState<Sector | "All">("All");
    const [bucketFilter, setBucketFilter] = useState<PolicyBucketId | "All">("All");
    const [themeFilter, setThemeFilter] = useState<ThemeId | "All">("All");
    const [sortKey, setSortKey] = useState<HoldingsSortKey>("marketValue");
    const [rowView, setRowView] = useState<HoldingsRowView>(initialRowView);

    const symbols = useMemo(
        () => holdings.map((h) => h.symbol).filter(Boolean),
        [holdings],
    );
    const { quotes } = useAutoRefreshQuotes(symbols);
    const todayEt = useEasternDate();
    // The user's risk policy: their bucket choices, caps, and employer stock (launch item i54).
    const riskPolicy = useSettingsStore((s) => s.riskPolicy);

    // ---- Enrich with the latest quote, then derive allocation + today% ----
    const enriched = useMemo(() => {
        const employer = new Set(employerSymbols(riskPolicy));
        const withQuote = holdings.map((h) => {
            const q = quotes[h.symbol.toUpperCase()];
            const last = Number.isFinite(q?.price) ? q!.price : h.currentPrice;
            const costBasis = h.quantity * h.avgCost;
            // Without a price a position is valued at cost (and shown as such),
            // not at $0.
            const marketValue = last !== null ? h.quantity * last : costBasis;
            const totalReturnPct: number | null =
                last !== null && h.avgCost > 0 ? ((last - h.avgCost) / h.avgCost) * 100 : null;
            // An earlier session's closing quote prices the row but isn't today's move.
            const todays = q != null && isTodaysQuote(q, todayEt);
            // Null when there is no move from today's session: shown as a dash.
            const todayPct: number | null = todays ? q.changePercent : null;
            const todayChangeAbs = todays ? q.change * h.quantity : 0;
            const sector = h.sector ?? sectorFor(h.symbol);
            const ticker = h.symbol.toUpperCase();
            const bucketAssignment = resolvePolicyBucketAssignment({
                ...h,
                policyBucket: h.policyBucket ?? riskPolicy.bucketAssignments[ticker],
            });
            const isEmployerStock = employer.has(ticker);
            const themeWeights = themeWeightsForSymbol(h.symbol, h.themeWeights, { employer: isEmployerStock });
            return {
                ...h,
                sector,
                policyBucket: bucketAssignment.bucket,
                themeWeights,
                isEmployerStock,
                last,
                marketValue,
                costBasis,
                totalReturnPct,
                todayPct,
                todayChangeAbs,
            };
        });

        const totalMV = withQuote.reduce((s, r) => s + r.marketValue, 0);
        const enrichedRows = withQuote.map((r) => ({
            ...r,
            allocationPct: totalMV > 0 ? (r.marketValue / totalMV) * 100 : 0,
        }));
        return { rows: enrichedRows, totalMV };
    }, [holdings, quotes, todayEt, riskPolicy]);

    const { rows, totalMV } = enriched;

    // The choice of rows only matters when some symbol is in more than one account.
    const hasSharedSymbols = useMemo(() => hasSymbolInSeveralAccounts(rows), [rows]);
    const bySymbol = hasSharedSymbols && rowView === "symbol";

    const changeRowView = (next: HoldingsRowView) => {
        setRowView(next);
        // Kept in the address so a reload or a shared link opens the same view.
        const url = new URL(window.location.href);
        if (next === "symbol") url.searchParams.set("view", "symbol");
        else url.searchParams.delete("view");
        window.history.replaceState(null, "", url);
    };

    // The sector chips: the sectors held, largest first.
    const sectorChips = useMemo<Array<Sector | "All">>(() => {
        const bySector = new Map<Sector, number>();
        for (const r of rows) bySector.set(r.sector, (bySector.get(r.sector) ?? 0) + r.marketValue);
        return ["All", ...[...bySector].sort((a, b) => b[1] - a[1]).map(([sector]) => sector)];
    }, [rows]);

    // ---- Summary metrics (always over the full set, not the filtered view) ----
    const summary = useMemo(() => {
        const totalCostBasis = rows.reduce((s, r) => s + r.costBasis, 0);
        const unrealized = totalMV - totalCostBasis;
        const unrealizedPct =
            totalCostBasis > 0 ? (unrealized / totalCostBasis) * 100 : 0;
        const today = rows.reduce((s, r) => s + r.todayChangeAbs, 0);
        const positions = rows.length;

        const avgHoldingDays = (() => {
            const withDays = rows.filter((r) => Number.isFinite(r.holdingDays ?? NaN));
            if (withDays.length === 0) return 0;
            const sum = withDays.reduce((s, r) => s + (r.holdingDays ?? 0), 0);
            return sum / withDays.length;
        })();

        // Concentration = share of total MV in the 3 largest positions.
        const sortedByMV = [...rows].sort((a, b) => b.marketValue - a.marketValue);
        const top3 = sortedByMV.slice(0, 3).reduce((s, r) => s + r.marketValue, 0);
        const concentrationTop3 = totalMV > 0 ? top3 / totalMV : 0;

        return {
            marketValue: totalMV,
            unrealized,
            unrealizedPct,
            today,
            positions,
            avgHoldingDays,
            concentrationTop3,
        };
    }, [rows, totalMV]);

    const policySummary = useMemo(
        () => computeBucketAllocation(rows, riskPolicy.bucketPolicies),
        [rows, riskPolicy.bucketPolicies],
    );
    const themeSummary = useMemo(
        () => computeThemeExposure(rows, riskPolicy.themeCaps),
        [rows, riskPolicy.themeCaps],
    );
    const optionsNetValue = useMemo(
        // A written option's cost to buy back counts against the portfolio.
        () => optionPositions.reduce((sum, position) => sum + optionNetValue(toOptionRiskPosition(position)), 0),
        [optionPositions],
    );
    // The shares each account holds, to tell a covered call from an uncovered one.
    const optionCover = useMemo<AccountShares[]>(
        () => holdings.map(({ accountId, symbol, quantity }) => ({ portfolioId: accountId, symbol, quantity })),
        [holdings],
    );
    // As policyPortfolioValue measures it for Today and Trade: holdings
    // (those valued by hand too), cash and options together.
    const totalPolicyValue = summary.marketValue + handValuedTotal + cashTotal + optionsNetValue;

    // ---- Filter, sort and small positions for the table ----
    const table = useMemo<{ rows: HoldingsTableRow[]; smallPositions: SmallPositionsTableGroup | null }>(() => {
        const filtered = rows.filter((r) => {
            if (sectorFilter !== "All" && r.sector !== sectorFilter) return false;
            if (bucketFilter !== "All" && r.policyBucket !== bucketFilter) return false;
            if (themeFilter !== "All" && !r.themeWeights.some((weight) => weight.theme === themeFilter)) {
                return false;
            }
            return true;
        });
        // Sector, bucket and themes belong to the symbol, so filtering before
        // combining keeps or drops every account's position in it together.
        const shown = bySymbol
            ? combineBySymbol(filtered)
            : filtered.map((r) => ({ ...r, accounts: [r.account], accountIds: [r.accountId], partlyAtCost: false }));
        // Small against every position's value, not the filtered rows': a
        // filter never changes which positions are small, and the summary,
        // buckets, themes and ledger above are over every row already.
        const { shown: individual, small } = splitSmallPositions(sortHoldings(shown, sortKey), totalMV);
        const toTableRow = (r: (typeof shown)[number]): HoldingsTableRow => ({
            id: r.id,
            symbol: r.symbol,
            name: r.name,
            sector: r.sector,
            policyBucket: r.policyBucket ?? "unassigned",
            policyBucketStatus: bucketStatusForHolding(r.policyBucket ?? "unassigned", policySummary),
            themeWeights: r.themeWeights,
            quantity: r.quantity,
            avgCost: r.avgCost,
            last: r.last,
            marketValue: r.marketValue,
            todayPct: r.todayPct,
            totalReturnPct: r.totalReturnPct,
            allocationPct: r.allocationPct,
            account: r.account,
            accounts: r.accounts,
            partlyAtCost: r.partlyAtCost,
        });
        return {
            rows: individual.map(toTableRow),
            smallPositions: small && {
                rows: small.rows.map(toTableRow),
                marketValue: small.marketValue,
                atCost: small.atCost,
                partlyAtCost: small.partlyAtCost,
                todayPct: small.todayPct,
                totalReturnPct: small.totalReturnPct,
                allocationPct: small.allocationPct,
                accounts: small.accounts.map((a) => a.name),
                limitLabel: smallPositionsLimitLabel(small.limitedBy),
            },
        };
    }, [rows, totalMV, bySymbol, sectorFilter, bucketFilter, themeFilter, sortKey, policySummary]);

    const ledger = (
        <OptionsRiskLedgerCard
            positions={optionPositions}
            shares={optionCover}
            totalPortfolioValue={totalPolicyValue}
            liquidNetWorth={totalPolicyValue}
            accounts={importAccounts}
            theses={optionTheses}
        />
    );

    if (rows.length === 0) {
        // With an account already, importing its positions is the next step,
        // so Import CSV leads, as on Today's first-run steps; before one,
        // getting an account (connected or added by hand) does.
        const hasAccount = importAccounts.length > 0;
        const variant = hasAccount ? "ghost" : "primary";
        const accountAction = bankLinking
            ? <Link href="/settings#accounts" className={`pm-btn pm-btn-${variant}`}>Connect an account</Link>
            : <NewAccountButton variant={variant} />;
        return (
            <div className="pm-holdings-stack">
                <section className="pm-card pm-empty-card" data-testid="holdings-empty">
                    {/* Holdings valued by hand have their own card below. */}
                    <h2>{handValuedCount > 0 ? "No holdings with a ticker yet" : "No holdings yet"}</h2>
                    <p>
                        {hasAccount
                            ? `Import a positions export from your broker into ${importAccounts.length === 1 ? "your account" : "one of your accounts"}, or ${bankLinking ? "connect" : "add"} another account.`
                            : `${bankLinking ? "Connect an account" : "Add an account"}, or import a positions export from your broker.`}{" "}
                        Market value, unrealized gain, policy buckets, and theme exposure are all calculated from
                        your own positions.
                    </p>
                    <div className="pm-empty-actions">
                        {!hasAccount && accountAction}
                        <ImportHoldingsDialog
                            accounts={importAccounts}
                            existing={importExisting}
                            triggerClassName={`pm-btn pm-btn-${hasAccount ? "primary" : "ghost"}`}
                        />
                        {hasAccount && accountAction}
                        <Link href="/portfolios/accounts" className="pm-btn pm-btn-ghost">View accounts</Link>
                    </div>
                </section>
                {/* With an account, the ledger is where option positions are
                    added, stock or no stock. */}
                {(optionPositions.length > 0 || importAccounts.length > 0) && ledger}
            </div>
        );
    }

    return (
        <div className="pm-holdings-stack">
            <HoldingsSummaryStrip
                marketValue={summary.marketValue}
                unrealizedGain={summary.unrealized}
                unrealizedGainPct={summary.unrealizedPct}
                todayPnL={summary.today}
                positions={summary.positions}
                avgHoldingDays={summary.avgHoldingDays}
                concentrationTop3={summary.concentrationTop3}
            />
            <p className="pm-metric-note pm-price-note" data-testid="holdings-price-note">
                {describeQuotes(Object.values(quotes), todayEt) ?? "Prices stored with your holdings"}
            </p>

            <PolicyExposureOverview
                bucketSummary={policySummary}
                themeSummary={themeSummary}
            />

            {ledger}

            <HoldingsFilterRow
                sectors={sectorChips}
                sectorFilter={sectorFilter}
                onSectorChange={setSectorFilter}
                bucketFilter={bucketFilter}
                onBucketChange={setBucketFilter}
                themeFilter={themeFilter}
                onThemeChange={setThemeFilter}
                sortKey={sortKey}
                onSortChange={setSortKey}
                rowView={bySymbol ? "symbol" : "account"}
                onRowViewChange={hasSharedSymbols ? changeRowView : undefined}
            />

            <HoldingsFullTable rows={table.rows} smallPositions={table.smallPositions} />
        </div>
    );
}

function PolicyExposureOverview({
    bucketSummary,
    themeSummary,
}: {
    bucketSummary: ReturnType<typeof computeBucketAllocation>;
    themeSummary: ReturnType<typeof computeThemeExposure>;
}) {
    const bucketRows = bucketSummary.rows.filter((row) => row.marketValue > 0 || row.status === "missing_data");
    const themeRows = themeSummary.rows
        .filter((row) => row.marketValue > 0 || row.status === "missing_data")
        .sort((a, b) => b.marketValue - a.marketValue)
        .slice(0, 5);

    return (
        <div className="pm-risk-overview-grid" aria-label="Policy and theme exposure">
            <section className="pm-card pm-risk-overview-card" aria-label="Policy buckets">
                <header className="pm-card-header">
                    <div>
                        <h3 className="pm-card-title">Policy buckets</h3>
                        <p className="pm-card-subtitle">
                            {bucketSummary.actionPrompts.length > 0
                                ? bucketSummary.actionPrompts[0]
                                : "All classified holdings are inside first-slice policy bands."}
                        </p>
                    </div>
                </header>
                <div className="pm-risk-row-list">
                    {bucketRows.length === 0 ? (
                        <p className="pm-card-subtitle">No policy exposure yet.</p>
                    ) : (
                        bucketRows.map((row) => (
                            <RiskMiniRow
                                key={row.bucket}
                                label={policyBucketLabel(row.bucket)}
                                value={fmtCurrency0(row.marketValue)}
                                pct={row.percentOfPortfolio}
                                status={row.status}
                            />
                        ))
                    )}
                </div>
            </section>

            <section className="pm-card pm-risk-overview-card" aria-label="Theme exposure">
                <header className="pm-card-header">
                    <div>
                        <h3 className="pm-card-title">Theme exposure</h3>
                        <p className="pm-card-subtitle">
                            AI, mega-cap, semiconductor, and cash-equivalent exposure by weighted fallback tags.
                        </p>
                    </div>
                </header>
                <div className="pm-risk-row-list">
                    {themeRows.length === 0 ? (
                        <p className="pm-card-subtitle">No theme exposure yet.</p>
                    ) : (
                        themeRows.map((row) => (
                            <RiskMiniRow
                                key={row.theme}
                                label={themeLabel(row.theme)}
                                value={fmtCurrency0(row.marketValue)}
                                pct={row.percentOfPortfolio}
                                status={row.status}
                            />
                        ))
                    )}
                </div>
            </section>
        </div>
    );
}

function RiskMiniRow({
    label,
    value,
    pct,
    status,
}: {
    label: string;
    value: string;
    pct: number;
    status: PolicyBucketStatus | "inside" | "watch" | "breached" | "missing_data";
}) {
    return (
        <div className="pm-risk-mini-row">
            <div className="pm-risk-mini-main">
                <span className={`pm-policy-chip is-${status}`}>{label}</span>
                <span className="pm-card-subtitle">{value}</span>
            </div>
            <span className="pm-risk-mini-pct">{pct.toFixed(1)}%</span>
        </div>
    );
}

function bucketStatusForHolding(
    bucket: PolicyBucketId,
    bucketSummary: ReturnType<typeof computeBucketAllocation>,
): PolicyBucketStatus {
    return bucketSummary.rows.find((row) => row.bucket === bucket)?.status ?? "inside";
}

function fmtCurrency0(n: number): string {
    return `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}
