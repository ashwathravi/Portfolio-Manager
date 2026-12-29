# AGENTS.md — Testing & Quality Guidelines

## Overview

Atlas Wealth uses three layers of automated testing:

| Layer | Tool | Directory | Command |
|-------|------|-----------|---------|
| **Unit tests** | Node.js built-in test runner + `tsx` | `src/**/*.test.ts`, `scripts/**/*.test.ts` | `npm test` |
| **E2E tests** | Playwright (Chromium) | `tests/e2e/*.spec.ts` | `npm run test:e2e` |
| **Post-deploy smoke** | Playwright (Chromium) | `tests/production/*.spec.ts` | `PRODUCTION_URL=… npm run test:production` |

All three run in CI via `.github/workflows/docker-build.yml`. Unit tests run in the `lint-and-test` job; E2E tests run in a separate `e2e-tests` job that depends on the unit tests passing first. The post-deploy smoke suite runs in `deploy-production` against the live site after every production deploy, and in `e2e-tests` against the local production build (Playwright project `production-smoke`).

---

## Running Tests Locally

### Unit tests

```bash
npm test
```

Unit tests use the Node.js built-in `node:test` runner with `tsx` for TypeScript support. No additional test framework (Jest, Vitest) is needed.

### E2E tests

```bash
# Install Playwright browsers (first time only)
npx playwright install chromium

# Run all E2E tests like CI: a fresh database in the Docker Postgres,
# database sessions, and the app connected as a member of app_runtime
npm run test:e2e:local
npm run test:e2e:local -- tests/e2e/holdings.spec.ts   # one spec

# Run without a database (local auth bypass, DB-backed pages show empty states)
npm run test:e2e

# Run with interactive UI
npm run test:e2e:ui
```

`test:e2e:local` (`scripts/e2e/run-local.sh`) recreates `atlas_wealth_e2e` in the Docker container, applies migrations and the fixtures in `scripts/e2e/fixtures.sql` through `scripts/e2e/prepare-database.ts` (the same script CI runs), then starts Playwright. It refuses to start if anything is listening on port 3000, 3100 or 3200. `prepare-database.ts` takes two URLs, both on localhost: `ADMIN_DATABASE_URL`, the table owner, which applies the migrations and fixtures, and `APP_DATABASE_URL`, the login the app connects as, which it creates as a member of `app_runtime`. Playwright then runs with `E2E_DATABASE_AUTH=1` (database sessions, which `CI` turns on in CI), and the main server's `AUTH_SECRET` is `E2E_AUTH_SECRET` or a fixed test value. The run lock below reaches Postgres through `E2E_LOCK_DATABASE_URL`.

Every checkout, git worktrees under `.claude/worktrees/` included, shares one container: `docker-compose.yml` pins the Compose project to `portfolio-manager` (container `atlas-wealth-db`, volume `portfolio-manager_atlas-wealth-db`). A checkout in a directory not named `Portfolio-Manager` may still have `atlas-wealth-db` under its old, directory-named project; `npm run db:up` and `test:e2e:local` then stop and print the commands that move it over, keeping its data (`scripts/db/check-container-project.sh`). Runs from different checkouts take turns through a Postgres advisory lock (`scripts/e2e/run-lock.mjs`): a second run prints which checkout holds the lock and waits up to `E2E_LOCK_WAIT_SECONDS` (default 1800) before exiting 75. The lock lasts exactly as long as the run: the wrapper and a helper process each hold part of it until every process the run started has exited, so if either is killed (even with SIGKILL) the other stops the run and keeps the next one waiting until it has. `test:e2e:local` starts the container if needed but never recreates it; `npm run db:up` applies changes to `docker-compose.yml`. The lock's tests (`scripts/e2e/run-lock.test.ts`) and the database tests in `scripts/db`, the `db:migrate` test among them, need a database: `SCRIPTS_TEST_DATABASE_URL=postgres://atlas:atlas-local-only@127.0.0.1:54329/atlas_wealth npm test`, or only those with `node --import tsx --test 'scripts/db/*.test.ts' scripts/e2e/run-lock.test.ts` and the same variable, as CI's e2e job runs them. That pattern picks up a new test in `scripts/db` with no change to the workflow, so put a database test there; `scripts/ci-database-tests.test.ts` fails `npm test` when a test that reads `SCRIPTS_TEST_DATABASE_URL` is anywhere the e2e job won't give it a database. The backup test also needs `pg_dump` and `pg_restore` 17 or newer: `brew install libpq` (found without changing the `PATH`) or `PG_BIN_DIR`.

Playwright starts three web servers: the main one on port 3000; a "database down" one on port 3100 (a `DATABASE_URL` nothing answers); and an "unusable database URL" one on port 3200 (`DATABASE_URL="[SENSITIVE]"`, Vercel's placeholder, with `PGHOST`/`PGPORT` on a closed port so postgres.js's `localhost:5432` fallback reaches no database, CI's Postgres service included). The last two have their own build directories via `NEXT_DIST_DIR`, use local auth bypass, and serve only `outage.spec.ts`. Every run deletes those two directories before starting their servers: Playwright SIGKILLs its servers at the end of a run, so `next dev` never saves its Turbopack cache while the chunks it wrote stay on disk, and a run that started from that leftover state hot-reloaded the outage pages as they loaded.

With database sessions (CI and `test:e2e:local`) the main server is a **production build**, as Vercel serves it: `next build` into `.next/e2e-production`, then `next start`, with the fixture users as the invite list. That adds a few minutes before the first test; `E2E_DEV_SERVER=1` runs `next dev` instead while debugging. Without a database (`npm run test:e2e`) every server is `next dev`, because the local auth bypass is refused in production, and so are the two outage servers.

The Playwright config (`playwright.config.ts`) starts its own servers (on 3000, 3100 and 3200) and never reuses a running one: if any of those ports is busy, the run fails. Stop your dev server first.

With database sessions the E2E run also includes the project `production-smoke`: the post-deploy smoke suite in `tests/production`, signed out, against the local production build. Its specs must work on the live site too: read-only, signed out, nothing that assumes fixture data, and anything that would reach a real service (starting a Google sign-in makes the server ask Google for its endpoints) skipped against localhost. `docs/deployment.md` › Post-deploy smoke test says what it covers.

With database sessions the run also includes the project `alpha-radar-live` (`tests/e2e/alpha-radar-live.spec.ts`), which inserts an Alpha Radar filer of its own. Tracked filers are shared by every user and every other spec expects none (the examples), so the project runs after the main one, one test at a time, and deletes its filer at the end. It is the main project's `teardown` (`playwright.config.ts`), so it runs whether or not the main project's tests passed, and also after a run of a single other spec. A spec that needs filers in the database goes there.

With database sessions fixture user A (`e2e-a@example.test`) is the only Alpha Radar admin (`AUTH_ADMIN_EMAILS`); fresh and new users aren't, so a test of what admins alone see signs in as one of those.

**Tests that change settings, the watchlist, the journal or theses sign in as a fresh user.** These are stored per user on the server (`user_settings`, `watchlist_items`, `journal_entries`, `theses`), so a test that changes them as fixture user A would change them for every test after it. Call `signInAsFreshUser(context)` from `tests/e2e/helpers/users.ts` first: it creates a copy of user A (same portfolios, holdings and transactions) with settings of its own. Without database sessions it does nothing, since each test's browser storage is already its own.

**E2E never touches real services.** A server Playwright starts gets `DATABASE_URL=""` unless the shell exports one, empty Upstash variables, empty `POLYGON_API_KEY` and `FINNHUB_API_KEY`, an empty `SEC_EDGAR_USER_AGENT` (so nothing asks SEC), empty Plaid keys (so nothing reaches Plaid, and Settings says bank linking isn't set up; tests that open Link stub the `/api/plaid` routes and the Link SDK), empty `RESEND_API_KEY` and `EMAIL_FROM` (so no email is sent, and Settings says this server doesn't send email yet), an empty `CRON_SECRET` (so no scheduled job runs), no Sentry DSN, and no Ask model, Alpha Radar embedding model or AI Gateway credentials (`ASK_MODEL`, `ALPHA_RADAR_EMBEDDING_MODEL`, `AI_GATEWAY_API_KEY`, `VERCEL_OIDC_TOKEN`; Alpha Radar's evidence is searched by keyword). So neither `.env.local`'s database, the shared Redis, the market-data providers, Plaid, Resend, Sentry nor a model through AI Gateway is used. The services stay out even when the shell exports their settings: `scripts/e2e/playwright-config.test.ts` checks every server blanks them. The database is the exception: a `DATABASE_URL` the shell exports reaches the main server, which is how CI and `test:e2e:local` point it at the E2E database. Without a usable `DATABASE_URL` (missing, or Vercel's `"[SENSITIVE]"` placeholder) the app connects to no database at all, not even `PGHOST` or `localhost:5432`: every query rejects at once with `DatabaseNotConfiguredError` (`src/db/unconfigured-client.ts`), and pages show their empty states.

### Local database

Local development uses the Postgres container in `docker-compose.yml`, never the Supabase project (that is production):

```bash
cp .env.example .env.local   # first time only
npm run db:up                # start Postgres on 127.0.0.1:54329
npm run db:setup             # migrate, create the app login and local dev user, seed examples
npm run dev
```

`DATABASE_URL` is the app's least-privilege login (a member of `app_runtime`, migration 0010); `DATABASE_MIGRATION_URL` is the table owner, used only by `db:migrate` and `db:setup`. `db:setup` refuses to run against anything but localhost. It, and `db:migrate` when its URL is local, apply `scripts/db/init-local.sql` first (the pgcrypto extension and the Supabase roles migrations expect); the container has no bind mounts, so its config is the same from every checkout and one checkout's `db:up` never restarts Postgres under another.

---

## Test Coverage Requirements

### When to write tests

**Every source code change must have corresponding test coverage.** Specifically:

1. **New utility functions or modules** (`src/lib/`) — add unit tests in a sibling `.test.ts` file.
2. **New or modified Zod schemas** (`src/lib/validators/`) — add unit tests covering valid input, each validation rule, and boundary values.
3. **New or modified Zustand store actions** (`src/lib/stores/`) — add unit tests exercising every action, including edge cases (empty lists, unknown IDs, reset).
4. **New pages or routes** — add an E2E spec file in `tests/e2e/` that verifies the page renders, key elements are visible, and primary interactions work.
5. **Modified component behaviour** — if a component's rendering logic changes (conditional rendering, calculations, formatting), update the E2E tests that cover that component's page.
6. **Bug fixes** — add a test that reproduces the bug before fixing it, so the fix can be verified and the regression is pinned.

### When to update existing tests

- If you change a Zod schema's validation rules (e.g. changing min length), update the corresponding test assertions.
- If you rename or restructure pages/routes, update the E2E test URLs and selectors.
- If you modify store defaults (e.g. default tags, default accounts), update the store test expectations.
- If you change a utility function's return format, update the unit test expected values.

**Tests are not optional.** PRs that change source code without updating corresponding tests should not be merged.

---

## E2E Test Coverage Map

Every page in the application must have a corresponding E2E spec. The current mapping:

| Route | E2E Spec File | Key assertions |
|-------|--------------|----------------|
| `/` (Today) | `dashboard.spec.ts` | Single "Today" header with greeting/market state, money-first hero (or, before any positions, the first-run steps: add an account, then import positions; without bank linking (E2E has no Plaid keys, as production until they're set) an account is added by hand and no step links to Settings to connect one, which only said bank linking isn't set up and pointed back, nor does anything else on the page: the example section's notice offers Add an account on Accounts (x30); DB mode: a new user goes from no accounts to an account to a portfolio value, the import goes into the account just made, a first sign-in starts with example data off and the card turns it on, the page arrives with the stored setting so examples never flash in or out while it loads, a user with settings keeps them), ranked "Needs your attention" from the policy the user saved (launch item i52), with the option positions the user holds in the checks, an account of cash and options included (launch item i63), holdings valued by hand named in the checks and stress test (in full on a phone), never by their internal key (launch item i54), policy strip + disclosure, no employer stock assumed until the user names it, a real equity curve from nightly valuations outside the example section (none for a new user), example section labelled and hideable, no fabricated deltas, a position with no price yet counts at cost in the portfolio value, Top holdings ranks holdings valued by hand with the positions by value, marked Valued by hand at 4.5:1 contrast (DB mode: a book of only those lists them, never No holdings yet), with other assets and debts the headline is the net worth (DB mode: portfolio value + other assets − debts, a negative one with −, the portfolio value under it, Other assets and Debts facts and a note giving their as-of date, the oldest when they differ; back to the portfolio value once they're deleted; the equity curve says it covers the accounts only; a user with no positions still gets the first-run steps; today's change is a share of the portfolio value, never of the net worth; a seven-figure one fits the hero on a 390px phone and at 1280px, each label on one line and clear of the line saying what the prices are, its small labels at 4.5:1 contrast), the line under the hero says what the prices are (delayed quotes as of the oldest one's time, closes with their session, or how many are delayed; never live; launch item i33); once the user has closed trades (launch item i51, DB mode) the weekly review, its triage item and the pattern feed are theirs, outside the example section (P&L as a share of portfolio value, no adherence score without a reason recorded on Trade, Done clears both, finishing the example review of the same week hides neither and its reflection stays out of the archive, dismissing an example pattern doesn't hide the same pattern from the user's trades, the pattern feed reads only the last 90 days), and without any the example review stays in the example section |
| `/portfolios/holdings` | `holdings.spec.ts` | Portfolio title + Holdings tab, one heading, table or single empty state (without bank linking it offers New account, Import CSV and View accounts, never a Connect link to Settings, and with a database a new user adds an account from it, after which Import CSV leads and New account steps back; x30), sector chips are the sectors held (DB mode: from the securities master's reference data, which outranks the ticker map, with reference names), LEAPS ledger from the user's own option positions, never example ones (launch item i63; DB mode: added by hand at cost, survives reload, a price of your own, deleted after asking, a contract with a stored close marked at it, the same contract twice refused, a CSV's option rows imported with its stocks, a written call the account's own shares cover says so and isn't a breach while one without shares is, the API changes only your own positions: another user's account 404, signed out 401, 413 over 8 KB; a contract a linked account syncs, set up in the database for a fresh user, says it's from the linked account, is marked at the institution's price when that's newer than the stored close, and keeps its contract, contracts, premium and account while the account syncs: the dialog shows them disabled, PUT saves only the user's fields, a move or a delete is 409 `OPTION_POSITION_SYNCED` and the same contract added by hand 409 `OPTION_POSITION_EXISTS`; once the account stops syncing, it's the user's to change or delete), Valued by hand (DB mode: a holding Atlas can't price is added, counts in its account, and is updated and deleted; a new name keeps its value's date and adds no value, a new value is as of today), sparklines never invented, Import CSV (preview, issues, exact payload, errors; a file saved as UTF-16 with no byte-order mark previews and sends its names as written; API 400/cross-tenant 404/unchanged in DB mode; a position with no price yet is valued at cost, not $0; past the day's 20 CSV imports, holdings and transactions alike, 429 `DAILY_QUOTA_REACHED` and the dialog says why, launch item i77; rows with no ticker preview as valued by hand and are sent apart from the positions, the button counting holdings (a future or cleared Values as of says why; no value column: listed, with how to fix it; API: a negative value or a future date 400); DB mode: brought in as of the chosen date, importing the file again updates the same holding and keeps both days' values, a file without it says it stays, a holding added by hand is the one updated, a linked account that still syncs refuses them (409 `LINKED_ACCOUNT`, the dialog first saying it's a linked account whose holdings without a ticker come in with each sync) and its positions alone still import, and once it stops syncing a file updates the fund its last sync brought in), one row per symbol across accounts (DB mode, launch item i79: By symbol adds up the shares, blends the cost, links the accounts to the symbol's breakdown, and survives reload as `?view=symbol`; no choice without a symbol in two accounts), positions worth very little are one row after the rest (DB mode: each under 0.5% of market value, as the row says at 4.5:1 contrast on its tint, and its positions' values to the cent with an allocation under 1% to a hundredth of a percent; it opens and closes from the keyboard with focus kept, also once the open table is long enough to scroll inside its card, which then stays where it was, the column headings in view, and after a filter that draws every row and back is where it was scrolled with its rows drawn; it starts closed on every visit and stays last, also sorted by total return, its positions in the table's order; a filter that leaves only small positions lists them; By symbol judges a symbol across its accounts, and an open group stays open across the switch; a group in two accounts says so and names them for a screen reader; a holding valued by hand is never in it; the summary and the account export count every position; fits a 390px phone), Today P&L counts only today's session, the unrealized gain whole at 1440px with its percentage under it, one line saying what the prices are (delayed with their time, closes with their session, or the stored prices; launch item i33), page gutter; a bucket chosen in Settings is the one Holdings files the position under (`settings.spec.ts`) |
| `/portfolios/accounts` | `accounts.spec.ts` | Accounts tab, real accounts or empty state (never seeded balances; without bank linking it leads with New account and has no Connect link to Settings, and with a database a new user adds one from it; x30). With a database: add an account with cash (survives reload), rename and change cash, an account's type, institution, tax treatment and ownership kept and shown under its name (a type suggests how it's usually taxed and held) and cleared, the accounts' value split by tax treatment and by ownership once any account has one (the rest Not set, each group naming its accounts on screen, kept after a reload, fitting a 390px phone; a hint until then), form errors explained, delete after a confirm that names what goes with it, a name already in use (any case) refused by the form, a rename and an import's new account (keeping its own name is fine), and the API changes only your own accounts (another user's is a 404, signed-out a 401) and takes only the listed ownerships (400 otherwise). With a database, the Other assets and debts card: add, update (the earlier value kept by its day; a new value as of today unless another day is given, a new name or note keeps the date and adds no value) and delete an asset or debt, also before any account, debts with − and never red; the card's strip adds them to the portfolio value for the net worth, the figure the accounts' own strip also calls Portfolio value; two items of one name (two cards left named Credit card) are told apart by their value in their actions button and the prompt to delete; closing Add asset, Add debt or New account by Escape, Cancel or a save gives the focus back to the button that opened it, and closing Update from an item's actions menu gives it to that menu's button; form errors explained, nothing saved; the API changes only your own (another user's is a 404, whatever kind is sent; signed-out a 401) and never makes an asset a debt (400) |
| `/portfolios/activity` | `activity.spec.ts` | Activity tab, real transactions or empty state, side filters, adding needs an account first (without bank linking the empty state leads with New account, never a Connect link to Settings, and with a database a new user adds one from it, after which Add transaction leads; x30). With a database: a buy entered by hand (value and fees, survives reload), its symbol found by company name (the user's holdings say so; Escape closes the suggestions, not the dialog; launch item i35), a deposit by amount, form errors explained, a broker CSV imported once (importing it again adds nothing), one saved as UTF-16 imported with its descriptions as written, unreadable rows listed with nothing imported, a trade in another currency shown in it and totalled apart from dollars, money moved between two accounts shown as a transfer (launch item i80: both sides name the other account, Net deposits leaves it out across all accounts and counts it for one account, Today lists it once), delete after asking, and the API writes only to your own accounts (404 otherwise, 401 signed out, the bad row named) |
| `/portfolios/detail/[symbol]` | `position-detail.spec.ts` | Symbol title, what the price is (today's or an earlier close, or the holding's stored price; launch item i33), draft-order prefill link, thesis link, Add to watchlist toggle, not-held state is not a dead end |
| `/execution` (Trade) | `execution.spec.ts` | Without an account: add one first, no example orders or prices. With a database (launch item i53): a single ticket (no variant switcher) on the user's accounts (opens on the one holding the ticker, else the one with the most positions), a held ticker at the price stored with its holding and any other at its last stored close, or a delayed quote with its time (never called live; launch item i33), a market order without a price refused, cash and position after for the chosen account (short cash warns, selling more than it holds warns), no made-up commission, sector or volatility rows; saving an order (ready to place, survives reload, marked placed, then cancelled), over the approval threshold it waits for approval; the order API saves only to your own accounts and changes only your own orders (404 otherwise, 401 signed out, the bad field named); Buy/Sell, sticky summary, the options premium budget counts the user's option positions (i63), `?symbol=` prefill on the account holding it, keyboard mode (B/S/M/L/T/Q, ⌘↵ respects gates), phone fit, rationale/cooldown/adherence flows; the risk-policy checks run on the user's holdings (i54), the bucket checks count a holding valued by hand in the bucket chosen for it, and a thesis the user writes satisfies a no-add rule |
| `/research` | `research.spec.ts` | One header, one-row tabs that all fit their rail, delete in overflow menu, Sample-tagged recent seed theses and journal entries (an edited entry loses the tag), none of either with example data off, saved watchlist (add/refuse duplicates/edit/remove, survives reload, an item opened while the list loads shows what was saved once it arrives, each price labelled a delayed quote or a close; launch item i33; with a database, a ticker found by company name is added with its name, and Enter adds the ticker typed rather than a longer match; launch item i35), journal entries (add/edit/delete, survive reload, form limits), theses (create, archive, delete, catalyst on the thesis page, survive reload, form limits), watchlist and journal detail panes, labelled illustrative price strip, Alpha Radar workflows (its example filers labelled Sample; with example data off and no filer tracked, an empty state that says so instead, with a button to show the examples; launch item i61; an evidence search ranked by meaning says so, launch item i62); Alpha Radar is managed by admins (DB mode, launch item i69): a user who isn't one sees no Refresh here or on Today, and adding, editing, disabling or refreshing filers is refused (403 `ADMIN_REQUIRED`, signed out 401) while reading stays open; an admin gets past the check, with bodies capped (413), and without a SEC user agent a refresh answers 503 `SEC_NOT_CONFIGURED` (launch item i60) |
| `/research/thesis/[ticker]` | `thesis.spec.ts` | Memo layout, explained thesis check (no opaque health score), links to position and draft order, not-found state |
| `/strategies` | `strategies.spec.ts` | "Strategies" title, compact switcher, examples labelled Sample with no Run backtest, without bank linking the empty state (a new user, example data off) and the examples' notice lead to Add an account on Accounts, never Settings (x30), Duplicate makes a copy of your own, stale-backtest flag, legacy `/strategies/[id]` redirects. With a database (launch item i55): a new strategy saves as it's edited (name, tickers by ticker or company) and survives reload, a backtest runs over the fixture bars (the window it covers, Unproven with its reason, SPY beside it, the assumptions) and stays with the strategy, a rule it can't compute is marked and named, a ticker without stored prices is left out and named, a copy of an example is saved, Delete asks first, and the API changes only your own strategies (another user's is a 404, signed-out a 401) |
| `/performance`, `/performance/attribution`, `/performance/behaviour` | `performance.spec.ts` | An empty state leads someone with accounts to those accounts; without bank linking the empty states of Returns, Attribution and Behaviour (a new user, example data off) and their examples' notices lead to Add an account on Accounts, never Settings (x30). Returns before any history (a fresh user): three cards, one heading, Sample notice, CSV export (same months as the charts after a month rollover). Returns from history (DB mode, fixture valuations): all accounts' time-weighted return vs the S&P 500, only benchmarks with every close, ranges and periods longer than the history disabled or dashed, risk figures hidden over too few returns, heatmap months, `?account=` switcher, a transfer between own accounts isn't a return, an account without history says so, daily CSV export, another user sees none of it. Attribution before any history (a fresh user): plain-language verdict, BHB bars, each total under its label, full table with sector/asset-class switch. Attribution from history (DB mode, fixture valuations and sector ETF closes): all accounts against the S&P 500 by sector (the same return as Returns, beating it by 6.3 pp), only held or benchmark segments, periods longer than the history disabled, asset class compares stocks with the index, `?account=` and an account without history, another user sees none of it. Behaviour: one continuous trading calendar, mood, P&L density, reviews archive. Behaviour from the user's closed trades (launch item i51, DB mode, a new user with example data off): no example journal, each closed trade newest first with its account, holding period, P&L after fees and the reason recorded on Trade (with its mood) or in Research › Journal, or where a reason comes from; mood counts only trades with one; no hour-of-day map for trades with dates only; the review week a sale fell in; tickers whose trades can't be matched (a split) are named even when they are all there is; another user sees none of it |
| `/ask` + ⌘K | `ask.spec.ts` | No worked example with example data off; Command palette (top-bar search + ⌘K), page/ticker/question routing (with a database, tickers by company name, launch item i35), Ask overlay and page history; answers from the user's own data (launch item i56: `POST /api/ask`), never example data (no holdings is said; P&L from closed trades; a stress test on the user's position; no employer stock assumed); with a database the conversation is kept in the account (survives reload, follows to another browser, clears), 30 questions a day that clearing doesn't reset, the API refuses empty, long or extra-field questions and signed-out callers, and one account's conversation never reaches another; without one this browser keeps it; under the question box, answers are not investment advice (launch item i64), and when the API says Claude writes them (`writer: "claude"`, launch item i59) that they're Claude's and can be wrong; E2E has no `ASK_MODEL`, so the rules answer (`writer: "rules"`) and Claude's answers are unit-tested over a mock model (`src/lib/ask/server/claude.test.ts`) |
| `/settings` | `settings.spec.ts` | One column + section rail, legacy `?tab=` links scroll to sections, honest sign-in card, no seeded accounts, example-data toggle, Plaid Link connects the picked accounts and syncs only those (`POST /api/plaid/sync` with their IDs, the result in a toast: the positions, option positions and transactions brought in, and each reason a holding wasn't), connections listed from the server (`GET /api/plaid/connections`: each account's pick and the account it syncs into, balances-only accounts not synced), "Sync now" syncs the connection and shows why when it can't, a connection needing a sign-in reconnects through Link update mode (`link-token` with its `itemId`) then syncs, accounts waiting for a pick are picked on the card, Disconnect asks first and removes the connection, the token exchange reads at most 64 KB (413), a bank that signs in through OAuth and sends the user back to Settings finishes there in Link with the same token and the address it came back to, a new connection and a reconnect alike, and Settings says so when this browser has no session for it or it ran out (launch item i47); without Plaid's keys (as E2E runs) the card says bank linking isn't set up yet, with no Connect button, and the link-token and token-exchange routes answer 503 `PLAID_NOT_CONFIGURED` (x30); Data (DB mode): everything downloads as JSON (the account's data, nothing internal) and transactions as CSV, Delete account needs DELETE typed then signs out with the account's rows and this browser's copies gone; risk policy previews on the user's own portfolio, never example data (launch item i54): each holding in the bucket its type suggests until one is chosen, a chosen bucket survives reload and Today's checks and Allocation follow it, a holding valued by hand is listed by name and account (two of one name in one account told apart by their values, in full on a phone) and starts in core, and a bucket chosen for it survives reload and moves Today's checks, which name it rather than by its internal key, and Allocation, employer stock none until named and the plan for the tickers named surfaces on Today, sell rules triggered on real holdings |
| Settings › Alerts + the bell | `alerts.spec.ts` | With a database (launch item i57): a new account has no example rules; a rule saved survives reload, can be edited, paused and deleted, and a price rule needs its symbol; the bell shows what the nightly alerts job raised, newest first, opening one reads it, Mark all read, Clear (the rule stays, and a cleared alert isn't raised again: `scripts/db/alerts.test.ts`); the API keeps each account's rules and alerts to itself (another user's rule is a 404), refuses unknown fields, a missing symbol (named), bodies over 4 KB (413), a bad read request and signed-out callers (401). Without a database nothing can be saved and the page says why |
| Settings › Email + unsubscribe | `email.spec.ts` | Launch item i58. Without a database the Email card says nothing can be saved, and its switches are off. With one: a new account has both emails off, shows the address they'd go to and that this server doesn't send yet (E2E has no Resend key); a switch turned on survives reload, and the old Weekly Summary switch is gone; the unsubscribe page is public without app chrome, opening it changes nothing, its button turns off that one email (the link's token leaves the address bar), and an unknown or malformed link says so; a mail app's one-click POST to `/api/email/unsubscribe` with the token and no session turns off its email (404 for an unknown token, 400 for a bad list or none); the API keeps each account's choices to itself and refuses an empty body, a non-boolean (named), unknown fields, bodies over 1 KB (413) and signed-out callers (401). Sending is tested in `scripts/db/email.test.ts` |
| `/help` (Settings › Help) | `help.spec.ts` | Getting started (5 steps; without bank linking the first adds an account on Accounts, not a link to Settings to connect one; x30), glossary, Alpha Radar notes, single h1 |
| `/privacy` | `privacy.spec.ts` | Public when signed out, without app chrome, single h1, the date it was last updated (November 23, 2026), every section, the watchlist, journal, theses, drafted orders, strategies, option positions, other assets and debts (each value with its date), Ask conversation, the Alpha Radar filers followed and alert rules with their alerts listed as saved with the account (and what stays when one is removed or the conversation is cleared, and that alerts are checked on our servers, cleared ones keep a short record, and all go after 180 days; launch item i57), the emails a user turns on (off until then, each with a one-click unsubscribe that needs no sign-in; launch item i58), which linked accounts are synced, how often and how to stop one (or disconnect it in Settings), downloading and deleting your data in Settings straight away, every service that receives data (Sentry and Resend included, both price providers by name, the embedding provider for Alpha Radar's search by meaning, and Anthropic: what it receives when Claude writes Ask's answers, and that it keeps none of it, launch item i59), the Plaid end user policy and a contact address, scrolls to the end with links back to sign in and to the terms, off-site callbacks dropped, no overflow at 390px |
| `/terms` | `terms.spec.ts` | Public without app chrome or the app footer, single h1, the date it was last updated (November 14, 2026), every section, nothing in the app is investment advice (naming Today, Trade's checks, Ask, Alpha Radar and Sample data) and Ask's answers can be written by Claude and be wrong (launch item i59), Atlas never places trades or moves money (drafted orders are plans), data credited to Massive, Finnhub, SEC EDGAR and Plaid with prices as stored closes or delayed quotes, never live (launch item i33), the privacy policy and Settings for your data, 30 days' notice before the beta ends, a contact address, links back to sign in and to the privacy policy, off-site callbacks dropped, no overflow at 390px (launch item i64) |
| `/login` | `login.spec.ts` | Google sign-in without app chrome, shared brand mark, no raw setup text, says continuing agrees to the Terms of Service and that Atlas Wealth isn't investment advice, links to the terms and the privacy policy that keep the sign-in callback (also from one legal page to the other); after Delete account (`?deleted=1`, covered in `settings.spec.ts`) a notice that the account and its data were deleted; a refused sign-in says so, and one turned away by open sign-up's daily limit on new accounts (`?error=SignupLimit`) is told to come back tomorrow, while the terms and privacy policy call the beta invite-only (launch item i77); a page loaded before a deploy, whose sign-in action the server no longer has, reloads itself once, then says Atlas was updated with a Reload button (DB mode) |
| 404 | `not-found.spec.ts` | Search button opens the palette, link back to Today |
| Sidebar + IA | `navigation.spec.ts` | Exactly eight sidebar destinations (Help is a Settings tab), section tabs, legacy redirects, identity footer; every page ends with the app footer (not investment advice, never places trades, data from Massive, Finnhub and SEC EDGAR, Terms and Privacy links carrying the page, which the terms bring a signed-in user back to; launch item i64) |
| Database outage | `outage.spec.ts` | Port 3100 (database configured but unreachable): `/api/health/ready` is 503 `unavailable`, and so is `/api/health/jobs` (no job reported late, no closes or snapshots); Today, Holdings, Accounts, Performance › Returns and Behaviour, and Trade show the outage notice inside their page container, never an empty state (no Connect or Add an account; Trade: no ticket), and Holdings still shows it promptly after many failed reads (the pool's reconnect backoff is capped at a second). Port 3200 (`DATABASE_URL="[SENSITIVE]"`): readiness and job health are 503 `not_configured`; the same pages show their empty states (Returns: the labelled example series; Behaviour: the labelled example journal; Trade: add an account first) and no outage notice |
| Content Security Policy | `content-security-policy.spec.ts` | Every main page (the privacy policy, terms and unsubscribe page included) gets a nonce-based policy (`'strict-dynamic'`, no `'unsafe-inline'` for scripts), its scripts carry the nonce, no violations after load, a new nonce per response, injected markup (inline handler, `srcdoc` script) can't run |
| Following Alpha Radar filers | `alpha-radar-live.spec.ts` | Launch item i60, DB mode, in the `alpha-radar-live` project with a filer and report of its own: Today's Alpha Radar card sits outside the example section and asks a user who follows nothing to follow filers; Follow in Research › Alpha Radar saves (badge on the filer, survives reload) and Today then shows that filer's report, though another filer has more newer reports than the reports API returns by default; unfollowing puts both back; one account's follows never reach another; a save that fails is put back with a message; the API follows only filers that exist (404 `TRACKED_FILER_NOT_FOUND`), unfollowing is idempotent, signed-out callers get 401. Each change shows where it meets the reader (launch item i61): a holding, then the watchlist once they add it on the Watchlist tab (shown on coming back, without a reload), matched by company name since the 13F gives no ticker (Apple, not Apple Hospitality, whatever was stored on that row), ranked with it before the API's `limit` applies, and listed under Your overlap; another reader's overlap is their own (the changes API too); a filer with nothing loaded yet says so, with no examples in its place; the changes API refuses signed-out callers |
| Settings sync | `settings-sync.spec.ts` | A change is saved to the server and follows the user to another browser, an edit made just before a reload isn't lost, a browser's existing settings become the user's the first time, one account's settings don't reach another, `PUT /api/settings` refuses unknown slices (API keys), future versions, a field the app could never write (400 naming it) and signed-out callers |
| Theses in the account | `thesis-sync.spec.ts` | With a database (launch item i38): a thesis with its catalysts and evidence follows the user to another browser, a browser's earlier theses (edited and deleted examples included) move to the account once and leave the browser, one account's theses don't reach another, the API refuses mismatched ids, non-http(s) evidence links, unknown fields, writes without an order and oversized imports, ignores a page's older write (a deletion included), and refuses signed-out callers; at 200 theses a new one is refused (409 `THESIS_LIMIT`) while an edit still saves (launch item i77) |
| Journal in the account | `journal-sync.spec.ts` | With a database (launch item i38): an added entry follows the user to another browser, a browser's earlier journal (edited and deleted examples included) moves to the account once and leaves the browser, one account's journal doesn't reach another, a page's older write that lands late is ignored, and so is a save that lands after a deletion, the API refuses mismatched ids, unknown types and fields, writes without an order, oversized imports and signed-out callers; at 2,000 entries a new one is refused (409 `JOURNAL_LIMIT`) while an edit still saves (launch item i77) |
| Watchlist in the account | `watchlist-sync.spec.ts` | With a database (launch item i38): an added ticker follows the user to another browser and to Today, a browser's earlier list (edited and removed examples included) moves to the account once and leaves the browser, one account's list doesn't reach another, a page's older write that lands late doesn't undo its newer one (nor a removal that landed first), changes wait until the list has loaded, why and notes stop at what the account keeps, the API refuses duplicate tickers, mismatched ids, unknown fields, writes without an order, oversized imports and signed-out callers; at 500 tickers a new one is refused (409 `WATCHLIST_LIMIT`, an import of one more too) and the page says why, while an edit still saves (launch item i77). Specs that change the watchlist, journal or theses sign in with `signInAsFreshUser` and wait for the page to load them (`researchLoaded` in `tests/e2e/helpers/research.ts`) |
| Browser data per user | `browser-data-isolation.spec.ts` | `<html data-storage-scope>` is the signed-in user, another account on the same browser doesn't see your Ask history, data saved under an old shared key (pattern snoozes) goes to the first account that opens a page, even one that never shows it, a browser's Ask transcript from before answers came from the user's data goes once the account keeps the conversation, signing out removes an Ask transcript. Specs that read or clear storage use `userKey()` from `tests/e2e/helpers/storage.ts` |
| After a production deploy | `tests/production/post-deploy.spec.ts` | Launch item i72; runs against the live site after every deploy (`playwright.production.config.ts`, after waiting until `/api/health` reports the deployed commit as `release`) and in E2E against the local production build. Signed out and read-only: the site reaches its database, `/api/health/jobs` reads every scheduled job (on time, pending its first run, or not) and the newest stored close and how far the snapshots got (recent or stale), a signed-out visit goes to sign in with the button on, Continue with Google goes to Google with a real client ID, this site's callback, the code flow and PKCE (live site only; the request is answered by the test, so Google is never loaded), the sign-in page, privacy policy, terms and unsubscribe page (launch item i58) answer with their security headers (`upgrade-insecure-requests` included) and load without console errors, CSP violations or failed requests (against a local http build, except the error Chrome logs when that directive upgrades a redirect to https, where nothing answers), they ask search engines to leave them out (`noindex, nofollow` as a header and a meta tag) and `robots.txt` lets crawlers in to read it (launch item i74), the sign-in page fits a phone, the API refuses signed-out callers and the cron routes refuse a call without their secret |
| Cross-cutting | `smoke.spec.ts` | Fonts loaded and self-hosted (Latin files preloaded from `/_next/static/media`, Plex Mono and the Greek subset available, nothing fetched from Google), hydration clean in another timezone and with the browser on the next UTC day, no horizontal overflow at 390px, market-data routes answer 503 `MARKET_DATA_NOT_CONFIGURED` without a provider key, ticker search answers from the symbol directory (user A's holdings marked held, another user's never matched; 503 without a database; launch item i35), quotes answer from the price store (the fixture SPY close, marked a close; 404 `QUOTE_UNAVAILABLE` for an unpriced symbol), and so does history, which sparklines and thesis charts read (the fixture IBM closes, stamped midnight New York like Massive's bars, with no provider key; a symbol whose history isn't stored still asks Massive, so 503 without a key, even with a day's bar stored while its backfill is pending, never drawn as the month; one whose backfill found nothing answers empty without asking; x09), valuation lists unpriced holdings, `/api/cron/daily` and `/api/cron/alpha-radar` (launch item i60) reach their routes without a session and refuse with 503 `CRON_NOT_CONFIGURED` without `CRON_SECRET`, `/api/health/jobs` answers without a session with each scheduled job (`alpha-radar` included) and nothing else (all late in the E2E database, which has no runs, except a job added since its last run fell due, `pending` until its first, x35; not configured without one; launch item i71) and the newest stored close and how far the snapshots got (closes recent in the E2E database, whose fixtures store today's, and snapshots stale, with no runs; neither without one), a signed-in page and an API answer carry noindex (launch item i74) |

### Adding E2E tests for a new page

1. Create `tests/e2e/<page-name>.spec.ts`.
2. Add a `test.describe` block with `test.beforeEach` that navigates to the route.
3. Write tests for:
   - **Page renders** — heading, description, and key structural elements are visible.
   - **Data display** — tables, cards, or lists show expected data.
   - **Interactions** — buttons, tabs, filters, and navigation links work correctly.
   - **Conditional rendering** — elements that appear/disappear based on state are tested in both states.
4. Update the table above in this file.

---

## Unit Test Patterns

### Validators (Zod schemas)

```typescript
import { test, describe } from 'node:test';
import assert from 'node:assert';
import { mySchema } from './myValidator.ts';

describe('mySchema', () => {
    test('should accept valid input', () => {
        const result = mySchema.safeParse({ /* valid data */ });
        assert.strictEqual(result.success, true);
    });

    test('should reject invalid input with correct message', () => {
        const result = mySchema.safeParse({ /* invalid data */ });
        assert.strictEqual(result.success, false);
        if (!result.success) {
            assert.strictEqual(result.error.issues[0].message, 'Expected error message');
        }
    });
});
```

### Zustand stores

```typescript
import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert';

// Mock localStorage before importing the store (Zustand persist needs it)
const kvStore = new Map<string, string>();
// @ts-expect-error — intentional minimal mock
globalThis.localStorage = {
    getItem: (key: string) => kvStore.get(key) ?? null,
    setItem: (key: string, value: string) => { kvStore.set(key, value); },
    removeItem: (key: string) => { kvStore.delete(key); },
};

// NOTE: Use dynamic import inside a before() hook — not top-level await.
// tsx does not support top-level await in CJS output mode.
let useMyStore: any;

describe('myStore', () => {
    before(async () => {
        const mod = await import('./myStore.ts');
        useMyStore = mod.useMyStore;
    });

    beforeEach(() => {
        useMyStore.getState().reset();
    });

    test('action should update state correctly', () => {
        useMyStore.getState().someAction('value');
        assert.strictEqual(useMyStore.getState().someField, 'value');
    });
});
```

### Pure utility functions

```typescript
import { test } from 'node:test';
import assert from 'node:assert';
import { myFunction } from './myUtil.ts';

test('myFunction - describes the scenario', () => {
    assert.strictEqual(myFunction(input), expectedOutput);
});
```

---

## CI Pipeline

The GitHub Actions workflow (`.github/workflows/docker-build.yml`) runs these jobs:

1. **`build`** — Builds the Docker image (never pushes).
2. **`lint-and-test`** — Audits production dependencies (`npm audit --omit=dev --audit-level=high`), lints (`npm run lint`), runs unit tests (`npm test`), and builds Next.js (`npm run build`).
3. **`e2e-tests`** — Installs Playwright browsers, prepares a Postgres service with `scripts/e2e/prepare-database.ts`, runs every test in `scripts/db` and the lock's tests against it (`node --test` expands `'scripts/db/*.test.ts'`, so no list of them is kept; `scripts/ci-database-tests.test.ts` checks that every test reading `SCRIPTS_TEST_DATABASE_URL` is among them and that the PostgreSQL 17 client is installed first), builds and starts the app in production mode connected as a member of `app_runtime`, and runs all E2E tests. Only runs after `lint-and-test` passes. Uploads the Playwright HTML report as a build artifact.
4. **`publish-image`** — On `master` only, after the three checks pass: pushes the image to GHCR.
5. **`deploy-production`** — On `master` only, after the three checks pass: applies migrations, has Vercel build and deploy the commit (Sensitive variables such as the Sentry DSN only exist in Vercel's own builds), checks `/api/health/ready`, then runs the post-deploy smoke test (`npm run test:production`) once the site serves the commit. See `docs/deployment.md`, including the rule that migrations must work with the code already running.

`e2e-tests` and `deploy-production` install Playwright, so they run on `ubuntu-24.04`, not `ubuntu-latest`: GitHub's `ubuntu-latest` is now Ubuntu 26.04, where Playwright 1.58 refuses to install Chromium. Move them back in the change that upgrades Playwright (1.65 supports 26.04).

`.github/workflows/database-backup.yml` backs up production every night: an encrypted dump kept as an artifact for 30 days, restored into a scratch database in the same run and checked table by table; on a pull request that changes the backup or the migrations it rehearses on the E2E fixtures instead. See `docs/backups.md`.

`.github/workflows/production-monitor.yml` checks production every half hour (`/api/health/ready`, and `/api/health/jobs` for the jobs, the stored closes and the snapshots) and keeps one issue open, mentioning the owner, while a check fails. It runs `scripts/monitor/run.mts` with plain Node and no install, so `scripts/monitor` uses only Node's built-ins. See `docs/monitoring.md`.

`.github/workflows/codeql.yml` runs CodeQL on pull requests, on `master`, and weekly. `.github/dependabot.yml` opens weekly grouped updates for npm and GitHub Actions.

### Ensuring CI passes

Before pushing:

```bash
npm run lint && npm test && npm run build
```

For E2E locally:

```bash
npm run test:e2e
```

---

## File Naming Conventions

- Unit tests: `<module>.test.ts` next to the source file (e.g. `charts.ts` → `charts.test.ts`).
- E2E tests: `tests/e2e/<feature>.spec.ts` (e.g. `portfolios.spec.ts`).
- Post-deploy smoke tests: `tests/production/<name>.spec.ts`. They run against production, so they stay signed out and read-only.
- Do not put unit tests in the `tests/` directory — that is reserved for E2E specs.
- Do not put E2E specs in the `src/` directory.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
