# Portfolio Manager Product Guide

## Purpose

Portfolio Manager is a personal investment operating system. Use it to monitor portfolio state, inspect holdings, research ideas, review behavior, enforce risk policy, plan trades, and ask deterministic questions about your portfolio.

It does not provide financial advice and does not execute trades automatically.

## Local Setup

Install dependencies:

```bash
npm install
```

Start the app:

```bash
npm run dev
```

Open the local URL printed by Next.js, usually:

```text
http://localhost:3000
```

Run unit tests:

```bash
npm test
```

Run type check:

```bash
npx tsc --noEmit --pretty false --allowImportingTsExtensions
```

Run a production build with webpack:

```bash
npx next build --webpack
```

Run Playwright E2E:

```bash
npm run test:e2e
```

In restricted sandboxes, E2E may fail because the dev server cannot bind to port 3000. Run it in a normal local shell when needed.

## Environment Variables

Create `.env.local` for local secrets. Do not commit real secrets.

Common variables:

```bash
DATABASE_URL="postgresql://..."
POLYGON_API_KEY=""
SEC_EDGAR_USER_AGENT="Portfolio-Manager local contact@example.com"
```

Auth.js (required for any network-reachable environment):

```bash
AUTH_SECRET="replace-with-a-managed-random-secret"
AUTH_GOOGLE_ID="your_google_oauth_client_id"
AUTH_GOOGLE_SECRET="your_google_oauth_client_secret"
# Required in production: the invite list (comma-separated). Set either or
# both; when both are set a person must match both.
AUTH_ALLOWED_EMAILS="you@example.com"
# AUTH_ALLOWED_DOMAINS="example.com"
```

Missing or partial Auth.js configuration fails closed for browser access, and
so does production without an invite list (503). The invite list is checked at
sign-in and again on every session read, so removing someone ends their access
immediately.

User-scoped API routes take the user only from the Auth.js session. A
validated `INTERNAL_API_SECRET` (bearer token or `x-api-key`) authorizes
service calls to routes that need no user, such as market data; it never
names a user, and an `x-user-id` header is ignored. Fixture-only local and E2E
use may opt into one fixed principal; this bypass is ignored in production:

```bash
AUTH_LOCAL_DEV_BYPASS="1"
AUTH_LOCAL_DEV_USER_ID="the-exact-seeded-auth_users-id"
```

Set `SEED_USER_ID` (or the same `AUTH_LOCAL_DEV_USER_ID`) to an existing
`auth_users.id` before running `node --import tsx scripts/seed.ts`. The command
refuses to create an Auth.js identity, and atomically replaces only that user's
portfolios. Before deploying the ownership constraint over an existing
database, follow `docs/portfolio-ownership-migration.md`; the migration stops
rather than guessing an owner for legacy rows.

Plaid sandbox:

```bash
PLAID_ENV="sandbox"
PLAID_CLIENT_ID="your_client_id"
PLAID_SECRET="your_sandbox_secret"
PLAID_TOKEN_ENCRYPTION_KEY="local_32_plus_character_secret"
PLAID_PRODUCTS="investments,transactions"
PLAID_COUNTRY_CODES="US"
```

`PLAID_TOKEN_ENCRYPTION_KEY` enables encrypted local persistence for Plaid access tokens in `.runtime/plaid-token-vault.json`. Without it, Plaid tokens are cached only in the running server process and accounts must be reconnected after a server restart before provider sync can resume.

Schwab (off unless `SCHWAB_INTEGRATION_ENABLED="1"`, and never in production;
the routes are not ready for real accounts):

```bash
SCHWAB_INTEGRATION_ENABLED="0"
SCHWAB_CLIENT_ID=""
SCHWAB_CLIENT_SECRET=""
SCHWAB_REDIRECT_URI=""
SCHWAB_ACCESS_TOKEN=""
SCHWAB_ACCOUNT_ID=""
INTERNAL_API_SECRET=""
```

Restart the dev server after changing env vars.

Production secrets:

- Do not deploy `.env` or `.env.local`; configure production values through the hosting platform or a secrets manager such as Vercel environment variables, AWS Secrets Manager, or 1Password CLI.
- `DATABASE_URL` must be a production database credential with SSL enabled. Local-style hosts such as `localhost`, `127.0.0.1`, `postgres`, or `db` are treated as misconfiguration in production.
- Configure all three Auth.js values (`AUTH_SECRET`, `AUTH_GOOGLE_ID`, and `AUTH_GOOGLE_SECRET`) and at least one non-empty invite list (`AUTH_ALLOWED_EMAILS` or `AUTH_ALLOWED_DOMAINS`). Missing or partial production auth, or no invite list, returns a closed configuration error (503); `AUTH_LOCAL_DEV_BYPASS` can never enable production access.
- Keep Plaid and broker access tokens server-side only. The encrypted local Plaid vault is a development bridge; production sync needs user-scoped durable storage and managed key rotation.
- `INTERNAL_API_SECRET` is optional: set it only if a service needs to call non-user API routes (bearer token or `x-api-key`). It never acts as a user.
- Set `PLAID_TOKEN_ENCRYPTION_KEY` before linking accounts in production; no other secret is used in its place.

Production Plaid token storage:

- Store Plaid access tokens in Postgres as encrypted token rows scoped by authenticated `user_id` and internal Plaid item id.
- Encrypt tokens before database write with an application key from the production secrets manager or KMS-backed secret. Track key version on each token row for rotation.
- Keep displayable account metadata separate from encrypted token material. Client responses may include account names, masks, institution metadata, and sync state, but never access tokens, public tokens, or encrypted token blobs.
- Set `PLAID_TOKEN_STORAGE=postgres` in production so Plaid connections write to the durable registry. Leave it unset in local development to keep the encrypted file vault behavior; set it locally too to sync linked accounts into portfolios, since the file vault keeps only the token, not the connection (`POST /api/plaid/sync` answers 503 `PLAID_CONNECTIONS_NOT_STORED` without it).
- Use `PLAID_TOKEN_KEY_VERSION` during operator-managed key rotation; rotate by re-encrypting registry rows under the new key version before disabling the old key.

Supabase Data API posture:

- Portfolio Manager uses Supabase-hosted Postgres through server-side Drizzle, not direct browser Data API access.
- Do not grant `anon` or `authenticated` table access unless a table is intentionally exposed through Supabase REST, GraphQL, or `supabase-js`.
- Every new `public` table migration must enable row-level security, revoke implicit Data API access for internal-only tables, or add explicit `GRANT` statements with concrete RLS policies for intentionally exposed tables.
- Re-run the Supabase Security Advisor after database privilege changes and document any remaining accepted findings.

## Navigation Overview

The sidebar has two sections.

Workspace:

- Dashboard.
- Performance.
- Holdings.
- Research.
- Strategies.
- Execution.
- Ask Ledger.

System:

- Settings.
- Help.

## Dashboard

Use Dashboard first each day.

### First run

Before you have any positions, Today shows two steps in place of your portfolio value:

1. **Add an account**: **New account** (a name and the cash it holds), or **Connect an account** for a brokerage where bank linking is set up (Plaid's keys and a database; without them the link isn't offered, here or anywhere else, since Settings would only say bank linking isn't set up). Once done, the step shows how many accounts and how much cash.
2. **Add your positions**: **Import CSV** with your broker's positions export (symbol, quantity, and average cost or cost basis). A fund with no ticker, such as a 401(k) trust, comes in valued by hand at the file's market value. You see what was read before anything is saved, and it goes into your account (or a new one).

When the first positions are in, the steps give way to your portfolio value. A new sign-in starts with example data off, so every number is your own; **Show example data** on the card (or Settings) turns the labelled examples on to look around first.

What to review:

- Net worth (once you add other assets and debts on Accounts), portfolio value and daily movement, which is a share of the portfolio value, not of the net worth.
- Allocation.
- Top holdings, by value: positions and holdings valued by hand together, each marked Valued by hand where it is. A position nothing has priced yet counts at cost, with no return shown.
- Recent activity.
- Alpha Radar signal card.
- Risk Policy Dashboard card.
- Weekly review and pattern feed.

Recommended workflow:

1. Check breached risk policies.
2. Check missing metadata.
3. Open the highest-priority next action.
4. Ask Ledger for explanation if the risk is unclear.
5. Avoid adding new risk until policy breaches are understood.

## Holdings

Open **Holdings** to inspect exposure at the position level.

Use it to:

- Review holdings table.
- Search/filter holdings.
- Inspect allocation and concentration.
- Review bucket classifications.
- Review theme/factor exposure.
- Review options risk ledger.
- Identify unassigned or missing metadata.

The sector chips above the table are the sectors you hold, largest first. A position's sector and company name come from market reference data: its industry code, fetched by the nightly price job a few symbols a night. A symbol not fetched yet uses a built-in list of well-known tickers, or "Other".

Positions worth very little, such as a robo-advisor's fractional shares, are shown together as one **small positions** row at the end of the table. Each is worth under $500 and under 0.5% of your market value, and it takes at least three of them (never every position you're looking at). Select it to see them, in the table's order; it starts closed each time you open Holdings. The summary above the table, the policy buckets, Today and the holdings CSV in Settings › Data still count each one. In **By symbol**, a symbol is small only if it is across all its accounts together.

Important fields:

- Policy bucket: core, satellite, speculative/options, special situation, cash reserve, or unassigned.
- Theme/factor tags: AI infrastructure, semiconductors, mega-cap growth, cloud/platform, crypto/risk-on, employer-linked, broad core, bonds/cash.
- Options risk: premium at risk, notional equivalent, expiry, thesis and max-loss policy.

**Valued by hand** keeps the holdings Atlas can't price (a 401(k) fund with no ticker, a 529 portfolio, a private company): each counts at the value given, as of its date. Add one with **Add holding**, or import your broker's positions file: a row with no ticker but a market value comes in valued by hand, listed on its own in the preview, as of the day you choose in **Values as of**. Importing the file again updates the same holding (found by its CUSIP or other code, else its name) and keeps each day's value in its history; a file older than the value saved only adds its day. A holding the file no longer lists stays until you delete it. While a linked account syncs, its holdings without a ticker come in with each sync, so a file's can't be imported into it; once it stops syncing (disconnected, say), a file updates the ones its last sync brought in. In **Update value** a new value is dated today unless you give another day, and changing anything but the value (its name, units, cost, code or account) leaves the date as it was. You can keep up to 1,000, a linked account's included.

## Portfolios

Open **Portfolios** for account and portfolio-level views.

Use it to:

- Review portfolio list.
- Search and sort rows.
- Navigate into portfolio or holding details.
- Track account count and high-level portfolio metadata.

On **Portfolio › Accounts**, **New account** adds an account with its cash and, optionally, its type, tax treatment, ownership, institution and a description, and each row's **⋯** menu edits or deletes one. Picking a type suggests how it's usually taxed and held, which you can keep or change. The line under the name shows the type, institution and ownership. Once any account has a tax treatment, the page splits your accounts' value by tax treatment, with the accounts that don't say under Not set, and the same goes for ownership; each group names its accounts under its value. A linked account takes its type and institution from Plaid, and the tax treatment that kind of account usually has, until you change any of them or its ownership. Only you set its ownership. Ownership doesn't change any total: an account held for a dependent or a business still counts in your portfolio value. Deleting an account deletes its positions, transactions and valuation history.

Account names are unique, ignoring case and surrounding spaces: creating an account, renaming one, or importing a CSV into a new account with a name you already use is refused, so the import's account picker and the Returns account switcher can tell your accounts apart. You can have up to 50 accounts.

Below your accounts, **Other assets and debts** keeps what you own and owe outside them: a home, a vehicle, cash in the bank, valuables or money owed to you, and a mortgage, auto loan, credit card, student loan or other debt. Give each a value (for a debt, the balance owed) and the date of it; **Update** changes both, and each value you give is kept by its date. In **Update** a new value is dated today unless you give another day, and a new name or note leaves the date as it was. Once you have any, this card shows your net worth, and so does Today's headline once your accounts hold positions (your portfolio value plus other assets, minus debts), with your portfolio value beside it; before then Today shows the first-run steps. The card's first figure is your portfolio value, as Today and the strip at the top of Accounts call it. Two items of the same name, such as two cards left named Credit card, are told apart by their value, which a screen reader reads with the row's **⋯** button and its menu, and which the prompt and the message show when you delete one. Returns, the equity curve and the risk policy still measure your accounts only. Investment and retirement accounts belong in Accounts, so don't add them here too. You can keep up to 100.

## Trade Log

Open **Portfolios > Trade Log** to review transaction activity.

Use it to:

- Review buy/sell history.
- Inspect trade summary stats.
- Filter high-churn names.
- Review repeated buys and sells.
- Look for trades made without thesis or rule adherence.

Risk Policy Engine uses trade history to detect churn, reopened positions, short holding periods, and behavioral patterns.

## Performance

Open **Performance** for returns and behavior context.

**Returns** measures your own history once your accounts have nightly valuations: the first is recorded at the market close after you add holdings, and returns start from the next one. Pick **All accounts** or one account at the top (the choice is in the page address, so it can be bookmarked). The return is time-weighted: money you add, withdraw or move between your accounts doesn't count as a gain or a loss. It's a price return, like the S&P 500, NASDAQ-100, Russell 2000 and Dow ETFs it's compared with, so dividends aren't included, and a trade's gain on the day you make it counts from the next close. Ranges and periods longer than your history are disabled or shown as dashes, and volatility and Sharpe wait for at least three returns over four weeks. **Export CSV** downloads each day's value and return beside the benchmark. Until there is any history, Returns shows labelled example data (or an empty state with example data turned off).

**Attribution** explains the gap between your return and the S&P 500 once there are two valuations: whether it came from what you chose to own (allocation: more or less of a sector than the index, cash included, which earns nothing) or from how your picks did against their sector (selection). The benchmark is the S&P 500 by sector, each sector's return its SPDR sector ETF's, and large companies are counted in the index's sector (Alphabet and Meta in Communication, though Holdings lists them under Tech); the index's sector weights are estimated from how SPY moved with those ETFs over the past year, so attribution waits until about three months of their prices are in. Pick **All accounts** or one, and a period; periods longer than your history are disabled. The **Asset class** view compares your stocks with the index and shows what your funds and cash did instead.

Use it to:

- Review equity curve.
- Compare attribution.
- Inspect metrics by period.
- Review monthly heatmap.
- Review P&L density.
- Review mood and behavioral overlays.
- Browse review archive.

Recommended weekly workflow:

1. Review returns and attribution.
2. Compare performance against behavior patterns.
3. Review mood-driven trades.
4. Update strategy rules or sell discipline if needed.

## Analytics

Open **Analytics** for deeper trading behavior review.

Use it to inspect:

- Trading activity heatmap.
- Trade calendar.
- Behavioral insights.
- Chart sections.

Analytics is most useful after the trade journal has enough entries.

## Research

Open **Research** to manage investment ideas.

Tabs and surfaces include:

- Theses.
- Watchlist.
- Alpha Radar.
- Journal.
- Archive.

Use Research to:

- Create and update theses.
- Track hypothesis, evidence, risks, target, confidence, and falsify-if criteria.
- Add catalysts and evidence.
- Review watchlist ideas.
- Inspect Alpha Radar 13F changes.
- Generate and review thesis draft candidates.
- Archive stale or rejected ideas.

Good thesis hygiene:

- Every active single-name idea should have a written thesis.
- Every thesis should have a falsify-if condition.
- Every add should reference a thesis or intentionally record an exception.

## Alpha Radar

Alpha Radar surfaces institutional 13F activity and turns it into research evidence.

Use it to:

- Follow the filers you care about: choose **Follow** on a filer in Research › Alpha Radar, and Today's Alpha Radar card shows their latest reports. Admins choose which filers Atlas tracks, and Atlas checks SEC for their new filings every day.
- Review quarterly changes.
- See top adds, trims, exits, and new positions.
- Review clone tracking and consensus.
- Inspect conviction-ranked ideas.
- Search semantic filing memory.
- View external overlays when configured.
- Run exploratory backtests.
- Review thesis draft candidates.

Alpha Radar evidence is not a buy signal by itself. Treat it as sourced research input.

## Strategies

Open **Strategies** to write entry rules, backtest them, and keep discipline rules beside them.

- **Your strategies** are saved to your account: start one with **New strategy**, or **Duplicate** an example. Edits save a moment after you make them.
- **Rules** compare an indicator with a number or another indicator: `Close > SMA(50)`, `RSI(14) < 30`, `Mom(6M) > 10%`, `ADV(30) >= $5M`, `Close crosses above SMA(20)`. AND binds tighter than OR. Atlas works these out from daily prices; fundamentals like P/E aren't available.
- **Tickers** are what the strategy may hold, up to 25: type a ticker or company, or add the index or sector ETFs.
- **Guardrails** set each buy's size as a share of equity, a stop loss, and how often the rules are checked.
- **Run backtest** replays the rules over the daily prices Atlas has stored (up to two years): rules are read at a close and trades happen at the next open, long only, from $100,000, with no fees. It shows the return beside SPY's, Sharpe, drawdown, trades, a Monte Carlo resample of the daily returns, and a verdict with its reason. A ticker Atlas has no prices for yet is named and left out; its history arrives over the next few nights. Change a rule and the result is marked out of date until you run it again.
- **Examples** (labelled Sample) show the builder with illustrative results; edits to them stay in the tab.

Strategy rules should describe process, not just desired outcomes. A backtest describes the past, not what will happen next.

## Execution

Open **Execution** to plan orders with guardrails.

Execution variants:

- Focus: normal order planning.
- Checkout: step-based confirmation flow.
- Terminal: fast keyboard-oriented workflow.

Before submitting a trade plan:

1. Enter ticker, side, quantity, order type, and prices.
2. Complete pre-trade rationale if required.
3. Review mood/cooldown warnings.
4. Review thesis linkage.
5. Review risk-policy impact.
6. If the trade worsens breached risk, provide an override reason or cancel.
7. Prefer risk-reducing trims when policies are breached.

Options rules:

- Option trades require thesis context.
- Max-loss acknowledgement is required.
- Selling options from the Trade page is not supported in v1.
- A written call you hold is within policy when shares of the same stock in the same account cover it (100 per contract); its premium was received, so it doesn't count as premium at risk. Any other written option is a breach: its loss isn't modeled.
- Speculative/options exposure should stay inside configured caps.

## Ask Ledger

Open **Ask Ledger** from the sidebar or `/ask`.

Ask Ledger answers deterministic questions using internal tools.

Examples:

```text
What risk policies are breached?
What happens if GOOG drops 40%?
How much of my portfolio is AI exposure?
Which positions do not have a thesis?
Which names are high churn?
How much cash is unassigned?
What should I trim to reach my GOOG target?
What Alpha Radar evidence exists for NVDA?
```

Read the citations and links. Ask Ledger is a navigation and reasoning aid, not an adviser.

## Settings

Open **Settings** to configure the operating system.

Primary cards:

- Profile.
- Connected accounts.
- Appearance.
- Guardrails.
- Execution.
- Bucket policy.
- GOOG de-risking.
- Trading activity.
- Cash jobs.
- Sell discipline.

Advanced settings:

- Notifications.
- Alerts.
- API keys.
- Security.
- Data.
- Tags.

### Appearance

Configure:

- Theme.
- Density.
- Accent.
- Animations.

### Connected Accounts

For Plaid:

1. Confirm Plaid env vars are set.
2. Click Connect.
3. Complete Plaid Link.
4. Review returned accounts.
5. Select accounts to connect.
6. Confirm.

The app stores account metadata in settings. Plaid access tokens stay server-side.

For local sandbox testing, configure `PLAID_TOKEN_ENCRYPTION_KEY` before connecting accounts if you want Plaid access tokens to survive a dev-server restart, and `PLAID_TOKEN_STORAGE=postgres` to sync the linked accounts' holdings and transactions into portfolios.

### Bucket Policy

Set targets and caps for:

- Core.
- Satellite.
- Speculative/options.
- Special situations.
- Cash reserve.
- Unassigned.

Under **Your holdings**, choose the bucket each holding is in. A holding starts in the one its type suggests (funds and bonds core, single stocks active ideas, crypto and warrants speculative), and one valued by hand starts in core and is listed by its name and account. Today's checks, Allocation and stress test, Trade's checks and Ask follow the bucket you choose.

### GOOG De-Risking

Configure:

- Target allocation.
- Intermediate target.
- Trim amount.
- Tax reserve percent.
- Next action date.
- Destination allocation.

The planner computes planning output only. It does not trade.

### Cash Jobs

Classify cash into jobs:

- Emergency.
- Tax.
- Near-term.
- Opportunistic.
- Scheduled deployment.
- Settlement.
- Unassigned.

Set a deployment rule if excess cash should be invested on a schedule.

### Trading Activity

Configure churn thresholds:

- Lookback days.
- Watch repeated names.
- Breach repeated names.

Use this to tune high-churn warnings.

### Sell Discipline

Create sell rules:

- Allocation cap.
- Drawdown.
- Thesis stale.
- Target reached.
- Position doubled.
- Employer vest.
- Thesis break.
- No-add rule.

Triggered rules can be snoozed or resolved with a reason. Reasons become review evidence.

## Help

Open **Help** for release notes, Alpha Radar guidance, and product links.

Use it when:

- You need to understand Alpha Radar v1/v2.
- You want release context.
- You need links back to primary workflows.

## Common Troubleshooting

### App Starts But Data Is Missing

Check:

- `DATABASE_URL` is set if you need database-backed data.
- Seed data has been loaded if working locally.
- Provider API keys are set if expecting live data.

Without database/provider keys, many UI surfaces still render seeded or fallback data.

### Market Data Returns Errors

Quotes and the other market-data routes need different settings:

- **Quotes** (`/api/market-data/quote`, `/api/market-data/quotes`) come from the price store in Postgres, never from Massive, so they need `DATABASE_URL`, not `POLYGON_API_KEY`. Without a database they answer 503 `MARKET_DATA_NOT_CONFIGURED`. A symbol with no stored close yet is 404 `QUOTE_UNAVAILABLE` (left out of a batch); the nightly price ingest stores closes, and starts pricing a looked-up symbol from its next run. With `FINNHUB_API_KEY`, during the session a tracked US stock answers with a delayed Finnhub quote instead (`kind: "delayed"`); every price still showing "Close" during market hours means the key is missing, the minute's budget is spent, or Finnhub has no quote for the symbol (the server logs say which).
- **History** (`/api/market-data/history`, `historical`: the sparklines on Holdings and Today, and the thesis charts) answers from the daily bars the nightly price ingest stores in Postgres, so it costs no Massive calls once a symbol's history is stored. That takes the ingest's two-year backfill, which reaches a dozen or so symbols a weekday run, held symbols and benchmarks first, so a newly watched or looked-up symbol (or one of many holdings imported at once) can wait several nights, and a stock that split waits again for its history on the new scale. Until then the daily bars stored since it was tracked answer only a range they cover, from its first session (5D: five sessions); any other range asks Massive, rather than draw a few days as a month. So does a symbol the store doesn't track. Massive needs `POLYGON_API_KEY` (503 `MARKET_DATA_NOT_CONFIGURED` without it), and a dash for one symbol while the others draw means its history isn't stored yet and Massive couldn't answer for it (its five calls a minute were spent). A symbol whose backfill found nothing (a mutual fund or money-market fund, which Massive's stocks feed doesn't price, or a delisted ticker) answers empty from the store, a dash, without asking Massive again. Without a database history always asks Massive. The two routes return daily bars, since the free plan has no intraday ones: `history`'s `range` is `1D` or `5D` (the last one or five sessions), `1M`, `3M`, `6M`, `1Y` or `MAX` (the plan's two years, so there is no `5Y`), and the legacy `historical`'s `timeframe` is `1D` or `1M`; anything else is 400.
- **Fundamentals** (`/api/market-data/fundamentals`) call Massive, so they need `POLYGON_API_KEY`; without it they answer 503 `MARKET_DATA_NOT_CONFIGURED`. A 429 `RATE_LIMITED`, here or from history Massive answers, means the free plan's five calls a minute are spent.
- **Ticker search** (`/api/market-data/search`) reads the symbol directory in Postgres, so it needs `DATABASE_URL` and no key. Search finding only the benchmark ETFs and your own holdings means the directory is empty: the nightly price job copies it from SEC EDGAR's ticker file, so it fills after the first weekday run (its result is in `job_runs`, under the `prices` job's `symbolDirectory`). Without a database search calls Massive and needs `POLYGON_API_KEY`.

Also check network access to Massive. Pages degrade to dashes, not errors, when a quote is unavailable.

### A Position Looks Wrong After a Stock Split

Prices are split-adjusted. When a stock you hold splits, the nightly price job moves imported positions to the new share count: quantity times the ratio, average cost divided by it, so cost basis and value don't change. It adjusts only positions imported before the split took effect (the start of the split day, Eastern time; brokers show post-split numbers from then on), and each one only once. Several actions on the same day are applied together. Each night it checks every split since your oldest position was imported, so a split from before you started using Atlas is caught too. If the provider gave no ratio for a split, the position is left as imported and the job's run log lists it as `unadjusted` (with the split's date): re-import that account's positions. Until you do, that account's daily value history pauses rather than record a value on the wrong share scale.

### Plaid Link Fails

Settings › Connected accounts saying "Bank linking isn't set up yet." (with no Connect button) means the server has no `PLAID_CLIENT_ID` or `PLAID_SECRET`, or no database: the Plaid routes answer 503 `PLAID_NOT_CONFIGURED`, and nothing in the app offers **Connect an account**: the empty states on Today, Holdings, Accounts and Activity offer **New account**, and the example-data notices, the empty Performance and Strategies pages and Help's first step offer **Add an account**, which goes to Portfolio › Accounts. Otherwise, check:

- `PLAID_ENV=sandbox`.
- `PLAID_CLIENT_ID` is set.
- `PLAID_SECRET` is set.
- Dev server was restarted after env changes.
- Plaid account has product access for `investments` and `transactions`.

### Alpha Radar Routes Return 500

Check:

- `DATABASE_URL`.
- Alpha Radar migrations.
- `SEC_EDGAR_USER_AGENT` for any SEC call (a refresh without it answers 503 `SEC_NOT_CONFIGURED`).
- Provider budgets and circuit-breaker state.

### E2E Cannot Start Server In Sandbox

Run E2E from a normal local shell:

```bash
npm run test:e2e
```

The sandbox can block binding to port 3000.

## Operator Checklist

Before treating a release as ready:

1. Run `npm test`.
2. Run `npx tsc --noEmit --pretty false --allowImportingTsExtensions`.
3. Run `npx next build --webpack`.
4. Run focused and full Playwright E2E from a shell that can bind port 3000.
5. Run `npm run lint` and resolve existing repo-wide lint debt.
6. Run `npm audit --audit-level=moderate` in a network-enabled shell.
7. Confirm no real secrets are committed.
8. Confirm `.env*`, `.runtime/`, and `.next/` artifacts are not included in Docker images or commits.
9. Confirm Plaid and Schwab tokens are not stored in localStorage.
10. Confirm production secrets are set through the deployment secrets manager, not copied from local `.env` files.
11. Confirm auth and rate limits are in place before network-visible deployment.
12. Update Linear with verification evidence before moving work to Done.
