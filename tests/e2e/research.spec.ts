import { test, expect, type Page } from '@playwright/test';
import { clickUntil, gotoAppPage, reloadAppPage, selectAppTab } from './helpers/app';
import { researchLoaded } from './helpers/research';
import { signInAsFreshUser } from './helpers/users';

// With a database the watchlist, journal and theses are kept in the
// account (launch item i38).
const databaseAuthEnabled = Boolean(process.env.CI || process.env.E2E_DATABASE_AUTH === '1');

/**
 * Resolves once a save to `collection` containing `text` has landed; at once
 * when research data is kept in the browser.
 */
async function savedTo(page: Page, collection: 'watchlist' | 'journal' | 'theses', text: string) {
    if (!databaseAuthEnabled) return;
    await page.waitForResponse((response) =>
        response.url().includes(`/api/research/${collection}/`)
        && response.request().method() === 'PUT'
        && (response.request().postData() ?? '').includes(text)
        && response.ok());
}

function watchlistSaved(page: Page, text: string) {
    return savedTo(page, 'watchlist', text);
}

test.describe('Research page', () => {
    test.beforeEach(async ({ page }) => {
        await gotoAppPage(page, '/research');
    });

    test('should render a single page heading with its subtitle in the top bar', async ({ page }) => {
        await expect(page.locator('h1')).toHaveCount(1);
        await expect(page.locator('h1.pm-topbar-title')).toHaveText('Research');
        await expect(page.locator('.pm-topbar-sub')).toHaveText('Theses, watchlist, Alpha Radar, and decision journal');
        // Regression: the in-page "Research workspace" header duplicated the top bar.
        await expect(page.getByText('Research workspace')).toHaveCount(0);
    });

    test('regression: research tabs sit on one row (Alpha Radar no longer wraps)', async ({ page }) => {
        const tabs = page.getByRole('tablist', { name: 'Research section' }).getByRole('tab');
        await expect(tabs).toHaveCount(5);
        await page.evaluate(() => document.fonts.ready);
        // Measure once layout settles (fonts swap in after hydration).
        await expect(async () => {
            const tops = new Set<number>();
            for (let i = 0; i < 5; i++) {
                const box = await tabs.nth(i).boundingBox();
                expect(box?.height ?? 0).toBeLessThan(40);
                tops.add(Math.round(box?.y ?? 0));
            }
            expect(tops.size).toBe(1);
        }).toPass({ timeout: 5000 });
    });

    test('regression: delete lives in an overflow menu, not beside Edit', async ({ page }) => {
        await expect(page.getByRole('button', { name: 'Delete thesis' })).toHaveCount(0);
        await page.getByRole('button', { name: 'More thesis actions' }).click();
        await expect(page.getByRole('menuitem', { name: 'Delete thesis' })).toBeVisible();
        await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeVisible();
    });

    test('example theses are tagged Sample and recently dated', async ({ page }) => {
        const pane = page.locator('.pm-research-col').first();
        await expect(pane.getByTestId('sample-tag').first()).toBeVisible();
        await expect(page.getByText(/updated .*202[34]/)).toHaveCount(0);
    });

    test('should display tab navigation (Theses, Watchlist, Alpha Radar, Journal, Archive)', async ({ page }) => {
        await expect(page.getByRole('tab', { name: 'Theses' })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Watchlist' })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Alpha Radar' })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Journal' })).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Archive' })).toBeVisible();
    });

    test('should show thesis cards on Active Theses tab', async ({ page }) => {
        const list = page.locator('.pm-research-list');
        // Active Theses is the default tab
        await expect(list.getByText('NVDA').first()).toBeVisible();
        await expect(list.getByText('AI Infrastructure Dominance')).toBeVisible();
        await expect(list.getByText('TSLA').first()).toBeVisible();
        await expect(list.getByText('MSFT').first()).toBeVisible();
    });

    test('should show conviction levels on thesis cards', async ({ page }) => {
        const list = page.locator('.pm-research-list');
        await expect(list.getByText('HIGH').first()).toBeVisible();
        await expect(list.getByText('MEDIUM').first()).toBeVisible();
    });

    test('should display target prices on thesis cards', async ({ page }) => {
        const list = page.locator('.pm-research-list');
        await expect(list.getByText('Target $950')).toBeVisible();
        await expect(list.getByText('Target $180')).toBeVisible();
        await expect(list.getByText('Target $485')).toBeVisible();
    });

    test('should switch to Watchlists tab and show watchlist items', async ({ page }) => {
        await selectAppTab(page, 'Watchlist');

        await expect(page.getByText('COIN').first()).toBeVisible();
        await expect(page.getByText('Coinbase Global').first()).toBeVisible();
        await expect(page.getByText('PLTR').first()).toBeVisible();
        await expect(page.getByText('SHOP').first()).toBeVisible();
    });

    test('should show price data on watchlist items', async ({ page }) => {
        await selectAppTab(page, 'Watchlist');

        const list = page.locator('.pm-research-list');
        await expect(list.getByText('Price').first()).toBeVisible();
        await expect(list.getByText('Target entry').first()).toBeVisible();
        await expect(list.getByText('To entry').first()).toBeVisible();
    });

    test('should switch to Decision Journal tab and show entries', async ({ page }) => {
        await selectAppTab(page, 'Journal');

        const list = page.locator('.pm-research-list');
        await expect(list.getByText('Increased position by 50 shares')).toBeVisible();
        await expect(list.getByText('Reduced position by 25 shares')).toBeVisible();
    });

    test('should show entry/exit/hold badges in journal', async ({ page }) => {
        await selectAppTab(page, 'Journal');

        await expect(page.getByText('entry').first()).toBeVisible();
        await expect(page.getByText('exit').first()).toBeVisible();
        await expect(page.getByText('hold').first()).toBeVisible();
    });

    test('should switch to Archive tab and show archived theses', async ({ page }) => {
        await selectAppTab(page, 'Archive');

        const list = page.locator('.pm-research-list');
        await expect(list.getByText('META').first()).toBeVisible();
        await expect(list.getByText('Metaverse Pivot Risk')).toBeVisible();
        await expect(page.getByText('Archived')).toBeVisible();
    });

    test('should show New Thesis button on theses tab', async ({ page }) => {
        await expect(page.getByRole('button', { name: /New thesis/ })).toBeVisible();
    });

    test('should render Alpha Radar filer selection and report detail', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await expect(page.getByTestId('alpha-radar-filer').first()).toBeVisible();
        await expect(page.getByTestId('alpha-radar-detail')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-report')).toContainText('Alpha Radar');
        await expect(page.getByTestId('alpha-radar-change-row').first()).toBeVisible();
    });

    test('should search Alpha Radar evidence memory with fallback citations', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await page.getByTestId('alpha-radar-memory-search').fill('insurance');

        await expect(page.getByTestId('alpha-radar-memory-result').first()).toBeVisible();
        await expect(page.getByTestId('alpha-radar-memory-result').first()).toContainText(/insurance|Chubb/);
        await expect(page.getByTestId('alpha-radar-memory-fallback')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-memory-by-meaning')).toHaveCount(0);
    });

    test('says when Alpha Radar evidence is ranked by meaning (launch item i62)', async ({ page }) => {
        // Embeddings are off in E2E (no gateway): the answer is the one a search gives with them on.
        await page.route('**/api/alpha-radar/memory/search**', (route) => route.fulfill({ status: 200, json: { data: {
            provider: 'embeddings',
            matches: [{
                chunkId: 'ar-memory:filing-text:f-1:0',
                sourceId: 'f-1',
                sourceKind: 'filing-text',
                text: 'CHUBB LIMITED CUSIP H1467J104 $7,800,000,000',
                score: 1,
                citation: { kind: 'filing', id: 'f-1', title: '0001193125-26-352200 information table', url: 'https://www.sec.gov/Archives/edgar/data/1067983/000119312526352200/56757.xml' },
            }],
        } } }));
        await selectAppTab(page, 'Alpha Radar');

        await page.getByTestId('alpha-radar-memory-search').fill('property insurers');

        await expect(page.getByTestId('alpha-radar-memory-result').first()).toContainText('CHUBB LIMITED');
        await expect(page.getByTestId('alpha-radar-memory-by-meaning')).toHaveText('Ranked by meaning as well as by the words you typed.');
        await expect(page.getByTestId('alpha-radar-memory-fallback')).toHaveCount(0);
    });

    test('should show Alpha Radar clone tracking clusters and fund-style filters', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await expect(page.getByTestId('alpha-radar-clone-graph')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-clone-cluster').first()).toBeVisible();
        await expect(page.getByTestId('alpha-radar-clone-cluster').first()).toContainText(/apple|chubb|nvidia/i);

        await page.getByTestId('alpha-radar-clone-style').filter({ hasText: 'Technology growth' }).click();
        await expect(page.getByTestId('alpha-radar-clone-cluster').first()).toContainText(/apple|nvidia/i);
    });

    test('should show Alpha Radar conviction ranking with component scores', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await expect(page.getByTestId('alpha-radar-conviction-ranking')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-conviction-row').first()).toBeVisible();
        await expect(page.getByTestId('alpha-radar-conviction-components').first()).toContainText(/Raw \d+ · User \d+ · Evidence \d+/);
    });

    test('should show Alpha Radar external overlays and filter by theme', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await expect(page.getByTestId('alpha-radar-overlays')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-overlay-idea').first()).toBeVisible();

        await page.getByTestId('alpha-radar-overlay-filter').filter({ hasText: 'AI infrastructure' }).click();
        await expect(page.getByTestId('alpha-radar-overlay-idea').first()).toContainText(/NVIDIA|NVDA|AI infrastructure/i);
    });

    test('should review Alpha Radar thesis drafts before promotion', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await expect(page.getByTestId('alpha-radar-thesis-drafts')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-thesis-draft').first()).toContainText(/citations/i);

        await page.getByTestId('alpha-radar-thesis-edit').first().click();
        await expect(page.getByTestId('alpha-radar-thesis-edit-field').first()).toBeVisible();
        await page.getByTestId('alpha-radar-thesis-edit-field').first().fill('Reviewed Alpha Radar hypothesis with cited evidence.');
        await page.getByTestId('alpha-radar-thesis-save').first().click();
        await expect(page.getByTestId('alpha-radar-thesis-draft').first()).toContainText('Reviewed Alpha Radar hypothesis');

        await page.getByTestId('alpha-radar-thesis-accept').first().click();
        await expect(page.getByTestId('alpha-radar-thesis-draft').first()).toContainText(/accepted/i);
    });

    test('should show Alpha Radar scheduled orchestration status', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await expect(page.getByTestId('alpha-radar-scheduler')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-scheduler')).toContainText('Scheduled orchestration');
        await expect(page.getByTestId('alpha-radar-scheduler')).toContainText('In-app delivery');
        await expect(page.getByTestId('alpha-radar-scheduler')).toContainText(/queued|No run due/i);
    });

    test('should show Alpha Radar run operations and provider budgets', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await expect(page.getByTestId('alpha-radar-operations')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-operations')).toContainText('Run operations');
        await expect(page.getByTestId('alpha-radar-operations')).toContainText('Retries');
        await expect(page.getByTestId('alpha-radar-provider-budget').first()).toContainText('SEC EDGAR');
        await expect(page.getByTestId('alpha-radar-operations')).toContainText(/warned|blocked|Dry-run ready/i);
    });

    test('should show Alpha Radar exploratory backtest summaries', async ({ page }) => {
        await selectAppTab(page, 'Alpha Radar');

        await expect(page.getByTestId('alpha-radar-backtest')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-backtest')).toContainText('Exploratory backtest');
        await expect(page.getByTestId('alpha-radar-backtest')).toContainText(/not production trading recommendations/i);
        await expect(page.getByTestId('alpha-radar-backtest-summary').first()).toContainText(/Hit rate|Avg relative|Lag-aware/i);
    });

    test('should show Alpha Radar refresh state', async ({ page }) => {
        await page.route('**/api/alpha-radar/filers/*/refresh', async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 250));
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    data: {
                        scope: 'filer',
                        startedAt: new Date().toISOString(),
                        completedAt: new Date().toISOString(),
                        totalFilers: 1,
                        fetched: 0,
                        skipped: 0,
                        parsed: 0,
                        changed: 0,
                        memoGenerated: 0,
                        filers: [],
                        errors: [],
                    },
                }),
            });
        });

        await selectAppTab(page, 'Alpha Radar');
        await page.getByTestId('alpha-radar-refresh').click();
        await expect(page.getByTestId('alpha-radar-refresh')).toContainText('Refreshing');
    });

    test('should open Alpha Radar directly from query params', async ({ page }) => {
        await gotoAppPage(page, '/research?tab=alpha-radar');

        await expect(page.getByRole('tab', { name: 'Alpha Radar' })).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByTestId('alpha-radar-detail')).toBeVisible();
    });

    test('Alpha Radar\'s example filers are labelled examples', async ({ page }) => {
        await gotoAppPage(page, '/research?tab=alpha-radar');

        await expect(page.getByTestId('alpha-radar-fallback')).toContainText('Example filers and reports, not real 13F data');
        await expect(page.getByTestId('alpha-radar-fallback').getByTestId('sample-tag')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-your-overlap')).toContainText('Your overlap');
    });

    test('regression (i61): with example data off and no filer tracked, Alpha Radar says so instead of showing examples', async ({ page, context }) => {
        await signInAsFreshUser(context);
        await gotoAppPage(page, '/settings');
        const card = page.getByTestId('example-data-card');
        const toggle = card.getByRole('checkbox');
        await expect(toggle).toBeChecked();
        await clickUntil(card.locator('label.pm-switch'), async () => {
            await expect(toggle).not.toBeChecked({ timeout: 1000 });
        });

        await gotoAppPage(page, '/research?tab=alpha-radar');
        await expect(page.getByTestId('alpha-radar-no-filers')).toHaveText('No filers are tracked yet.');
        await expect(page.getByTestId('alpha-radar-filer')).toHaveCount(0);
        const empty = page.getByTestId('alpha-radar-detail-empty');
        await expect(empty).toContainText(/tracking any 13F filers yet/);
        await expect(page.getByTestId('alpha-radar-fallback')).toHaveCount(0);
        await expect(page.getByTestId('alpha-radar-change-row')).toHaveCount(0);

        await empty.getByTestId('alpha-radar-show-examples').click();
        await expect(page.getByTestId('alpha-radar-filer').first()).toBeVisible();
        await expect(page.getByTestId('alpha-radar-fallback').getByTestId('sample-tag')).toBeVisible();
    });
});

// Alpha Radar's tracked filers are shared by every user, and a refresh calls
// SEC EDGAR for them, so only an admin (AUTH_ADMIN_EMAILS: fixture user A in
// E2E runs) may change either (launch item i69). The local developer is one.
test.describe('Alpha Radar is managed by admins', () => {
    test.skip(!databaseAuthEnabled, 'Without database sessions the only user is the local developer, an admin.');

    const MISSING_FILER = '00000000-0000-4000-8000-0000000f0000';
    const filer = { cik: '0001067983', name: 'Not Saved Capital', enabled: true };

    test('a user who is not an admin sees no Refresh and is refused every change', async ({ page, context }) => {
        await signInAsFreshUser(context);

        await gotoAppPage(page, '/research?tab=alpha-radar');
        await expect(page.getByTestId('alpha-radar-detail')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-help-link')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-refresh')).toHaveCount(0);

        await gotoAppPage(page, '/');
        await expect(page.getByTestId('alpha-radar-dashboard-card')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-dashboard-help')).toBeVisible();
        await expect(page.getByTestId('alpha-radar-dashboard-refresh')).toHaveCount(0);

        const refused = [
            await page.request.post('/api/alpha-radar/filers', { data: filer }),
            await page.request.patch(`/api/alpha-radar/filers/${MISSING_FILER}`, { data: { enabled: false } }),
            await page.request.delete(`/api/alpha-radar/filers/${MISSING_FILER}`),
            await page.request.post('/api/alpha-radar/refresh', { data: { force: true } }),
            await page.request.post(`/api/alpha-radar/filers/${MISSING_FILER}/refresh`, { data: { force: true } }),
        ];
        for (const response of refused) {
            expect(response.status(), response.url()).toBe(403);
            expect(await response.json()).toEqual({ error: 'Only an admin can do this.', code: 'ADMIN_REQUIRED' });
        }

        // Reading stays open to every signed-in user.
        expect((await page.request.get('/api/alpha-radar/filers')).status()).toBe(200);
    });

    test('an admin gets past the check, and a signed-out caller is refused', async ({ page, playwright }) => {
        await gotoAppPage(page, '/research?tab=alpha-radar');
        await expect(page.getByTestId('alpha-radar-refresh')).toBeVisible();

        // A filer that doesn't exist: past the admin check, and nothing changes.
        expect((await page.request.patch(`/api/alpha-radar/filers/${MISSING_FILER}`, { data: { enabled: false } })).status()).toBe(404);
        expect((await page.request.delete(`/api/alpha-radar/filers/${MISSING_FILER}`)).status()).toBe(404);
        // Bodies are read under a cap, and one that isn't JSON is refused, not a 500.
        const oversized = await page.request.post('/api/alpha-radar/refresh', { data: { force: true, pad: 'x'.repeat(20_000) } });
        expect(oversized.status()).toBe(413);
        expect((await oversized.json()).code).toBe('REQUEST_TOO_LARGE');
        const notJson = await page.request.post('/api/alpha-radar/filers', { headers: { 'content-type': 'application/json' }, data: '{"cik":' });
        expect(notJson.status()).toBe(400);
        // E2E servers have no SEC user agent (launch item i60): a refresh asks SEC nothing.
        for (const path of ['/api/alpha-radar/refresh', `/api/alpha-radar/filers/${MISSING_FILER}/refresh`]) {
            const refresh = await page.request.post(path, { data: { force: true } });
            expect(refresh.status(), path).toBe(503);
            expect(await refresh.json()).toEqual({ error: 'SEC requests are not configured.', code: 'SEC_NOT_CONFIGURED' });
        }

        const anonymous = await playwright.request.newContext({
            baseURL: 'http://localhost:3000',
            storageState: { cookies: [], origins: [] },
        });
        expect((await anonymous.post('/api/alpha-radar/filers', { data: filer })).status()).toBe(401);
        expect((await anonymous.post('/api/alpha-radar/refresh', { data: {} })).status()).toBe(401);
        await anonymous.dispose();
    });
});

test.describe('Research thesis price strip', () => {
    const strip = (page: import('@playwright/test').Page) =>
        page.getByRole('region', { name: 'Price over the last 30 days' });

    test('regression: without live prices the line is labelled Illustrative and claims no change', async ({ page }) => {
        await page.route('**/api/market-data/historical**', (route) =>
            route.fulfill({ status: 500, json: { error: 'provider unavailable' } }),
        );
        await gotoAppPage(page, '/research');
        await expect(strip(page).getByTestId('sample-tag')).toHaveText('Illustrative');
        await expect(strip(page)).toContainText('Live prices unavailable');
        await expect(strip(page)).toContainText('Last saved');
    });

    test('regression: live daily bars in the { data } envelope replace the illustrative line', async ({ page }) => {
        const bars = Array.from({ length: 21 }, (_, i) => ({
            time: `2026-09-${String(i + 1).padStart(2, '0')}`,
            open: 100 + i,
            high: 101 + i,
            low: 99 + i,
            close: 100 + i,
            volume: 1000,
        }));
        await page.route('**/api/market-data/historical**', (route) =>
            route.fulfill({ status: 200, json: { data: bars } }),
        );
        await gotoAppPage(page, '/research');
        await expect(strip(page)).toContainText('Daily closes');
        await expect(strip(page).getByTestId('sample-tag')).toHaveCount(0);
        await expect(strip(page)).toContainText('$100.00');
        await expect(strip(page)).toContainText('$120.00');
    });
});

test.describe('Research watchlist', () => {
    // Changes are saved to the account, so each test has one of its own,
    // and wait for its list to load.
    test.beforeEach(async ({ context, page }) => {
        await signInAsFreshUser(context);
        const loaded = databaseAuthEnabled
            ? page.waitForResponse((response) => response.url().endsWith('/api/research/watchlist') && response.ok())
            : Promise.resolve();
        await gotoAppPage(page, '/research?tab=watchlist');
        await loaded;
    });

    test('regression: example rows are tagged Sample and the pane is real, not a placeholder', async ({ page }) => {
        const list = page.locator('.pm-research-list');
        await expect(list.getByTestId('sample-tag').first()).toBeVisible();
        await expect(page.getByText(/coming in Phase/)).toHaveCount(0);
        await list.getByRole('button', { name: /PLTR/ }).click();
        const pane = page.locator('.pm-research-pane');
        await expect(pane.locator('.pm-thesis-detail-sym')).toHaveText('PLTR');
        await expect(pane.getByRole('link', { name: 'Draft order' })).toHaveAttribute('href', '/execution?symbol=PLTR');
        await expect(pane.getByLabel('Why it is on the list')).toHaveValue(/AI platform/);
    });

    test('a watched ticker\'s price says whether it is a delayed quote or a close (i33)', async ({ page }) => {
        const quotedAt = new Date();
        let kind = 'delayed';
        await page.route('**/api/market-data/quotes**', (route) => route.fulfill({ status: 200, json: { data: [
            { symbol: 'AMD', price: 160, change: 1, changePercent: 0.63, timestamp: kind === 'delayed' ? quotedAt.toISOString() : '2026-10-30T20:00:00.000Z', kind, isRealtime: false },
        ] } }));
        const add = page.getByLabel('Add ticker to watchlist');
        await expect(async () => {
            await add.fill('amd');
            await expect(add).toHaveValue('AMD', { timeout: 1_000 });
        }).toPass({ timeout: 10_000 });
        const saved = watchlistSaved(page, '"AMD"');
        await page.getByRole('button', { name: 'Add', exact: true }).click();
        await saved;
        const card = page.locator('.pm-research-list').getByRole('button', { name: /AMD/ });
        const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(quotedAt);
        await expect(card.locator('.pm-live-dot')).toHaveAttribute('aria-label', new RegExp(`^Delayed quote, (\\w{3} \\d{1,2} )?${clock} ET$`));
        await expect(card.locator('.pm-live-dot')).not.toHaveClass(/is-closed/);
        await expect(card.getByLabel(/live/i)).toHaveCount(0);

        kind = 'close';
        await reloadAppPage(page);
        const reloaded = page.locator('.pm-research-list').getByRole('button', { name: /AMD/ });
        await expect(reloaded.locator('.pm-live-dot')).toHaveAttribute('aria-label', /^Last close, Oct 30(, 2026)?$/);
        await expect(reloaded.locator('.pm-live-dot')).toHaveClass(/is-closed/);
    });

    test('add a ticker, and it is still there after a reload', async ({ page }) => {
        const add = page.getByLabel('Add ticker to watchlist');
        await expect(async () => {
            await add.fill('amd');
            await expect(add).toHaveValue('AMD', { timeout: 1_000 });
        }).toPass({ timeout: 10_000 });
        const saved = watchlistSaved(page, '"AMD"');
        await page.getByRole('button', { name: 'Add', exact: true }).click();
        const pane = page.locator('.pm-research-pane');
        await expect(pane.locator('.pm-thesis-detail-sym')).toHaveText('AMD');
        await saved;
        await reloadAppPage(page);
        await expect(page.locator('.pm-research-list').getByRole('button', { name: /AMD/ })).toBeVisible();
    });

    test('a ticker found by company name is added with its name (i35)', async ({ page }) => {
        test.skip(!databaseAuthEnabled, 'ticker search reads the symbol directory in the database');
        const add = page.getByLabel('Add ticker to watchlist');
        await add.fill('coca');
        const option = page.getByRole('option', { name: /KO\s*COCA COLA CO\s*NYSE/ });
        await expect(option).toBeVisible();
        await expect(add).toHaveAttribute('aria-expanded', 'true');
        const saved = watchlistSaved(page, '"KO"');
        await option.click();
        await saved;
        const card = page.locator('.pm-research-list').getByRole('button', { name: /KO/ });
        await expect(card.locator('.pm-watch-list-company')).toHaveText('COCA COLA CO');
        await expect(add).toHaveValue('');
        await expect(page.getByRole('listbox', { name: 'Matching tickers' })).toBeHidden();
    });

    test('regression: Enter adds the ticker typed, not a longer match that starts the same way (i35)', async ({ page }) => {
        test.skip(!databaseAuthEnabled, 'ticker search reads the symbol directory in the database');
        const add = page.getByLabel('Add ticker to watchlist');
        // APL isn't in the directory; APLE starts the same way.
        await add.fill('apl');
        await expect(page.getByRole('option', { name: /APLE/ })).toBeVisible();
        await expect(page.getByRole('option', { selected: true })).toHaveCount(0);
        const saved = watchlistSaved(page, '"APL"');
        await add.press('Enter');
        await saved;
        await expect(page.locator('.pm-research-pane .pm-thesis-detail-sym')).toHaveText('APL');

        // The arrows pick a match, and Enter adds it.
        await add.fill('micro');
        await expect(page.getByRole('option', { name: /MSFT/ })).toBeVisible();
        await add.press('ArrowDown');
        await expect(page.getByRole('option', { name: /MSFT/ })).toHaveAttribute('aria-selected', 'true');
        const msft = watchlistSaved(page, '"MSFT"');
        await add.press('Enter');
        await msft;
        await expect(page.locator('.pm-research-pane .pm-thesis-detail-sym')).toHaveText('MSFT');
    });

    test('duplicates and malformed tickers are refused with a message', async ({ page }) => {
        const add = page.getByLabel('Add ticker to watchlist');
        const addButton = page.getByRole('button', { name: 'Add', exact: true });
        await expect(async () => {
            await add.fill('intc');
            await expect(add).toHaveValue('INTC', { timeout: 1_000 });
        }).toPass({ timeout: 10_000 });
        await addButton.click();
        await expect(page.locator('.pm-research-pane .pm-thesis-detail-sym')).toHaveText('INTC');
        await add.fill('intc');
        await addButton.click();
        await expect(page.locator('#watch-add-error')).toContainText('already on your watchlist');
        await add.fill('a..b');
        await page.getByRole('button', { name: 'Add', exact: true }).click();
        await expect(page.locator('#watch-add-error')).toContainText('Enter a ticker like');
    });

    test('notes and target entry save and survive a reload', async ({ page }) => {
        await page.locator('.pm-research-list').getByRole('button', { name: /SHOP/ }).click();
        const pane = page.locator('.pm-research-pane');
        await pane.getByLabel('Target entry ($)').fill('70');
        const saved = watchlistSaved(page, 'Check margins first');
        await pane.getByRole('textbox', { name: 'Notes' }).fill('Check margins first');
        await pane.getByRole('textbox', { name: 'Notes' }).blur();
        await saved;
        await reloadAppPage(page);
        await page.locator('.pm-research-list').getByRole('button', { name: /SHOP/ }).click();
        await expect(pane.getByRole('textbox', { name: 'Notes' })).toHaveValue('Check margins first');
        await expect(pane.getByLabel('Target entry ($)')).toHaveValue('70');
    });

    test('regression: an item opened while the list loads shows what was saved, and leaving a field keeps it', async ({ page }) => {
        // Found running E2E locally: SHOP opened on its example row before
        // the saved list arrived kept the example's text, and leaving a
        // field then saved that text over the user's.
        test.skip(!databaseAuthEnabled, 'Without a database the list is read from this browser before anything can be opened.');
        const list = page.locator('.pm-research-list');
        const pane = page.locator('.pm-research-pane');
        const notes = pane.getByRole('textbox', { name: 'Notes' });
        const target = pane.getByLabel('Target entry ($)');
        await list.getByRole('button', { name: /SHOP/ }).click();
        await target.fill('70');
        const saved = watchlistSaved(page, 'Check margins first');
        await notes.fill('Check margins first');
        await notes.blur();
        await saved;

        // Hold the next read of the list until SHOP is open on its example row.
        let releaseList = () => {};
        const listHeld = new Promise<void>((resolve) => { releaseList = resolve; });
        await page.route('**/api/research/watchlist', async (route) => {
            await listHeld;
            await route.continue();
        });
        await reloadAppPage(page);
        await list.getByRole('button', { name: /SHOP/ }).click();
        await expect(notes).toHaveValue('Add on a market-wide pullback');
        const loaded = researchLoaded(page, 'watchlist');
        releaseList();
        await loaded;
        await page.unroute('**/api/research/watchlist');
        await expect(notes).toHaveValue('Check margins first');
        await expect(target).toHaveValue('70');

        // Leaving the notes unchanged saves nothing, so the next save keeps them.
        await notes.focus();
        await notes.blur();
        const why = pane.getByLabel('Why it is on the list');
        const savedWhy = watchlistSaved(page, 'Waiting for the margin turn');
        await why.fill('Waiting for the margin turn');
        await why.blur();
        await savedWhy;
        const reloaded = researchLoaded(page, 'watchlist');
        await reloadAppPage(page);
        await reloaded;
        await list.getByRole('button', { name: /SHOP/ }).click();
        await expect(notes).toHaveValue('Check margins first');
        await expect(why).toHaveValue('Waiting for the margin turn');
    });

    test("regression: why and notes stop at what the account keeps", async ({ page }) => {
        // The Codex finding on PR #147: longer text could be typed, then was
        // cut short when saved.
        await page.locator('.pm-research-list').getByRole('button', { name: /PLTR/ }).click();
        const pane = page.locator('.pm-research-pane');
        await expect(pane.getByLabel('Why it is on the list')).toHaveAttribute('maxlength', '500');
        await expect(pane.getByRole('textbox', { name: 'Notes' })).toHaveAttribute('maxlength', '5000');
    });

    test('adding a ticker that is only an example makes it yours (no Sample tag)', async ({ page }) => {
        const add = page.getByLabel('Add ticker to watchlist');
        await expect(async () => {
            await add.fill('coin');
            await expect(add).toHaveValue('COIN', { timeout: 1_000 });
        }).toPass({ timeout: 10_000 });
        await page.getByRole('button', { name: 'Add', exact: true }).click();
        await expect(page.locator('#watch-add-error')).toHaveCount(0);
        const card = page.locator('.pm-research-list').getByRole('button', { name: /COIN/ });
        await expect(card).toHaveCount(1);
        await expect(card.getByTestId('sample-tag')).toHaveCount(0);
    });

    test('remove takes a ticker off the list, and it stays off after a reload', async ({ page }) => {
        await page.locator('.pm-research-list').getByRole('button', { name: /COIN/ }).click();
        const saved = watchlistSaved(page, '"dismissed":true');
        await page.locator('.pm-research-pane').getByRole('button', { name: 'Remove' }).click();
        await expect(page.locator('.pm-research-list').getByRole('button', { name: /COIN/ })).toHaveCount(0);
        await saved;
        await reloadAppPage(page);
        await expect(page.locator('.pm-research-list').getByRole('button', { name: /PLTR/ })).toBeVisible();
        await expect(page.locator('.pm-research-list').getByRole('button', { name: /COIN/ })).toHaveCount(0);
    });
});

test.describe('Research journal', () => {
    // Changes are saved to the account, so each test has one of its own,
    // and wait for its journal to load.
    test.beforeEach(async ({ context, page }) => {
        await signInAsFreshUser(context);
        const loaded = databaseAuthEnabled
            ? page.waitForResponse((response) => response.url().endsWith('/api/research/journal') && response.ok())
            : Promise.resolve();
        await gotoAppPage(page, '/research?tab=journal');
        await loaded;
    });

    test('selecting an entry shows its rationale beside the linked thesis', async ({ page }) => {
        await expect(page.getByText(/coming in Phase/)).toHaveCount(0);
        const list = page.locator('.pm-research-list');
        await list.getByRole('button', { name: /Reduced position by 25 shares/ }).click();
        const pane = page.locator('.pm-research-pane');
        await expect(pane.getByRole('heading', { level: 2 })).toHaveText('Reduced position by 25 shares');
        await expect(pane.getByRole('region', { name: 'Rationale at the time' })).toBeVisible();
        await expect(pane.getByRole('region', { name: 'Linked thesis' })).toBeVisible();
    });

    test('example entries are labelled Sample, and an edited one is not', async ({ page }) => {
        const list = page.locator('.pm-research-list');
        const pane = page.locator('.pm-research-pane');
        await expect(list.getByTestId('sample-tag')).toHaveCount(4);
        await list.getByRole('button', { name: /Maintaining position through earnings/ }).click();
        await expect(pane.getByTestId('sample-tag')).toBeVisible();

        await pane.getByRole('button', { name: 'Edit' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByPlaceholder('e.g. Opened position with 20 shares').fill('Trimmed ahead of earnings');
        await dialog.getByRole('button', { name: 'Save Changes' }).click();
        await expect(pane.getByRole('heading', { level: 2 })).toHaveText('Trimmed ahead of earnings');
        await expect(pane.getByTestId('sample-tag')).toHaveCount(0);
        await expect(list.getByTestId('sample-tag')).toHaveCount(3);
    });

    test('the entry form stops at what the account keeps', async ({ page }) => {
        await page.getByRole('button', { name: 'New entry' }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByPlaceholder('AAPL')).toHaveAttribute('maxlength', '20');
        await expect(dialog.getByPlaceholder('e.g. Opened position with 20 shares')).toHaveAttribute('maxlength', '500');
        await expect(dialog.getByPlaceholder('Why are you making this decision?')).toHaveAttribute('maxlength', '5000');
    });

    test('a new entry is saved and is still there after a reload', async ({ page }) => {
        await page.getByRole('button', { name: 'New entry' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByPlaceholder('AAPL').fill('amd');
        await dialog.getByPlaceholder('e.g. Opened position with 20 shares').fill('Opened a starter position');
        await dialog.getByPlaceholder('Why are you making this decision?').fill('Data-centre GPUs gaining share');
        const saved = savedTo(page, 'journal', 'Opened a starter position');
        await dialog.getByRole('button', { name: 'Add Entry' }).click();
        const list = page.locator('.pm-research-list');
        await expect(list.getByRole('button', { name: /Opened a starter position/ })).toBeVisible();
        await saved;

        await reloadAppPage(page);
        const entry = list.getByRole('button', { name: /Opened a starter position/ });
        await expect(entry).toBeVisible();
        await expect(entry).toContainText('AMD');
    });

    test('an edited entry keeps the change after a reload', async ({ page }) => {
        const list = page.locator('.pm-research-list');
        await list.getByRole('button', { name: /Maintaining position through earnings/ }).click();
        await page.locator('.pm-research-pane').getByRole('button', { name: 'Edit' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByPlaceholder('e.g. Opened position with 20 shares').fill('Trimmed ahead of earnings');
        const saved = savedTo(page, 'journal', 'Trimmed ahead of earnings');
        await dialog.getByRole('button', { name: 'Save Changes' }).click();
        await expect(list.getByRole('button', { name: /Trimmed ahead of earnings/ })).toBeVisible();
        await saved;

        await reloadAppPage(page);
        await expect(list.getByRole('button', { name: /Trimmed ahead of earnings/ })).toBeVisible();
        await expect(list.getByRole('button', { name: /Maintaining position through earnings/ })).toHaveCount(0);
    });

    test('a deleted entry stays deleted after a reload', async ({ page }) => {
        const list = page.locator('.pm-research-list');
        await expect(list.getByRole('button', { name: /Increased position by 50 shares/ })).toBeVisible();
        page.once('dialog', (dialog) => dialog.accept());
        const saved = savedTo(page, 'journal', '"dismissed":true');
        await page.getByRole('button', { name: 'Delete journal entry for AAPL' }).click();
        await expect(list.getByRole('button', { name: /Increased position by 50 shares/ })).toHaveCount(0);
        await saved;

        await reloadAppPage(page);
        await expect(list.getByRole('button', { name: /Reduced position by 25 shares/ })).toBeVisible();
        await expect(list.getByRole('button', { name: /Increased position by 50 shares/ })).toHaveCount(0);
    });
});

test('regression: with example data off, Research shows no example theses or journal entries', async ({ page, context }) => {
    await signInAsFreshUser(context);
    await gotoAppPage(page, '/settings');
    const card = page.getByTestId('example-data-card');
    const toggle = card.getByRole('checkbox');
    await expect(toggle).toBeChecked();
    await clickUntil(card.locator('label.pm-switch'), async () => {
        await expect(toggle).not.toBeChecked({ timeout: 1000 });
    });

    await gotoAppPage(page, '/research');
    const list = page.locator('.pm-research-list');
    await expect(list).toContainText('No active theses');
    await expect(page.locator('.pm-research-pane')).toContainText('No theses yet');
    await selectAppTab(page, 'Archive');
    await expect(list).toContainText('Nothing archived yet');
    await selectAppTab(page, 'Journal');
    await expect(list).toContainText('No entries yet');
    await expect(page.getByTestId('sample-tag')).toHaveCount(0);
});

test('regression: every Research tab fits in its rail', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoAppPage(page, '/research');
    const rail = page.getByRole('tablist', { name: 'Research section' });
    await page.evaluate(() => document.fonts.ready);
    // Measure once layout settles (fonts swap in after hydration).
    await expect(async () => {
        const cut = await rail.evaluate((el) => {
            const edge = el.getBoundingClientRect().right;
            return [...el.querySelectorAll('[role="tab"]')]
                .filter((tab) => tab.scrollWidth > tab.clientWidth || tab.getBoundingClientRect().right > edge)
                .map((tab) => tab.textContent);
        });
        expect(cut).toEqual([]);
    }).toPass({ timeout: 5000 });
});

test.describe('Research theses', () => {
    // Changes are saved to the account, so each test has one of its own,
    // and wait for its theses to load.
    test.beforeEach(async ({ context, page }) => {
        await signInAsFreshUser(context);
        const loaded = researchLoaded(page, 'theses');
        await gotoAppPage(page, '/research');
        await loaded;
    });

    test('a new thesis is saved and is still there after a reload', async ({ page }) => {
        await page.getByRole('button', { name: /New thesis/ }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByPlaceholder('AAPL').fill('AMD');
        await dialog.getByPlaceholder('Apple Inc.').fill('Advanced Micro Devices');
        await dialog.getByPlaceholder('e.g. AI-Driven Services Acceleration').fill('MI300 share gains');
        await dialog.getByPlaceholder('250').fill('200');
        const saved = savedTo(page, 'theses', 'MI300 share gains');
        await dialog.getByRole('button', { name: 'Create Thesis' }).click();
        const list = page.locator('.pm-research-list');
        await expect(list.getByText('MI300 share gains')).toBeVisible();
        await saved;

        await reloadAppPage(page);
        await expect(list.getByText('MI300 share gains')).toBeVisible();
    });

    test('an archived thesis stays archived, and a deleted one stays deleted, after a reload', async ({ page }) => {
        const list = page.locator('.pm-research-list');
        await list.getByText('AI Infrastructure Dominance').click();
        const archived = savedTo(page, 'theses', '"status":"archived"');
        await page.getByRole('button', { name: 'More thesis actions' }).click();
        await page.getByRole('menuitem', { name: 'Archive' }).click();
        await expect(list.getByText('AI Infrastructure Dominance')).toHaveCount(0);
        await archived;

        await list.getByText('Azure AI Growth Acceleration').click();
        page.once('dialog', (dialog) => dialog.accept());
        const deleted = savedTo(page, 'theses', '"dismissed":true');
        await page.getByRole('button', { name: 'More thesis actions' }).click();
        await page.getByRole('menuitem', { name: 'Delete thesis' }).click();
        await expect(list.getByText('Azure AI Growth Acceleration')).toHaveCount(0);
        await deleted;

        await reloadAppPage(page);
        await expect(list.getByText('AI Infrastructure Dominance')).toHaveCount(0);
        await expect(list.getByText('Azure AI Growth Acceleration')).toHaveCount(0);
        await selectAppTab(page, 'Archive');
        await expect(list.getByText('AI Infrastructure Dominance')).toBeVisible();
    });

    test('a catalyst added on the thesis page is still there after a reload', async ({ page }) => {
        const loaded = researchLoaded(page, 'theses');
        await gotoAppPage(page, '/research/thesis/NVDA');
        await loaded;
        const catalysts = page.getByRole('region', { name: 'Catalysts' });
        await catalysts.getByRole('button', { name: 'Add' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByPlaceholder('e.g. Q4 Earnings').fill('Rubin launch');
        await dialog.getByPlaceholder('2026-05-01 or Q2 2026').fill('Q3 2027');
        const saved = savedTo(page, 'theses', 'Rubin launch');
        await dialog.getByRole('button', { name: 'Add Catalyst' }).click();
        await expect(catalysts.getByText('Rubin launch')).toBeVisible();
        await saved;

        await reloadAppPage(page);
        await expect(page.getByRole('region', { name: 'Catalysts' }).getByText('Rubin launch')).toBeVisible();
    });

    test('the thesis forms stop at what the account keeps', async ({ page }) => {
        await page.getByRole('button', { name: /New thesis/ }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByPlaceholder('e.g. AI-Driven Services Acceleration')).toHaveAttribute('maxlength', '200');
        await expect(dialog.getByPlaceholder('Summarise your thesis...')).toHaveAttribute('maxlength', '5000');
    });
});

