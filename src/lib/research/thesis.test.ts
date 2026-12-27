import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
    addCatalyst,
    addEvidence,
    archiveThesis,
    createThesis,
    deleteThesis,
    findThesisByTicker,
    getDefaultTheses,
    partitionTheses,
    rebaseSeedTheses,
    restoreThesis,
    updateThesis,
    visibleTheses,
    type Thesis,
    type ThesisDraft,
} from './thesis.ts';

const NOW = () => '2026-04-17';
const SEEDS = getDefaultTheses();

const draft: ThesisDraft = {
    ticker: 'aapl',
    companyName: '  Apple Inc. ',
    title: '  Services growth ',
    description: 'Strong services revenue acceleration.',
    type: 'bull',
    conviction: 'HIGH',
    targetPrice: 250,
    timeHorizon: '12 months',
};

describe('createThesis', () => {
    test('uppercases the ticker and trims whitespace', () => {
        const t = createThesis(draft, { id: 'x', now: NOW });
        assert.strictEqual(t.ticker, 'AAPL');
        assert.strictEqual(t.companyName, 'Apple Inc.');
        assert.strictEqual(t.title, 'Services growth');
    });

    test('defaults status to active and stamps both dateCreated and dateUpdated', () => {
        const t = createThesis(draft, { id: 'x', now: NOW });
        assert.strictEqual(t.status, 'active');
        assert.strictEqual(t.dateCreated, '2026-04-17');
        assert.strictEqual(t.dateUpdated, '2026-04-17');
        assert.deepStrictEqual(t.tags, []);
    });

    test('fills empty defaults for detail fields when draft omits them', () => {
        const t = createThesis(draft, { id: 'x', now: NOW });
        assert.strictEqual(t.hypothesis, '');
        assert.deepStrictEqual(t.bullCase, []);
        assert.deepStrictEqual(t.bearCase, []);
        assert.deepStrictEqual(t.catalysts, []);
        assert.deepStrictEqual(t.linkedEvidence, []);
        assert.strictEqual(t.healthScore, 50);
    });

    test('carries detail fields through when the draft provides them', () => {
        const t = createThesis(
            {
                ...draft,
                hypothesis: 'Margin expansion thesis.',
                bullCase: ['Point A'],
                bearCase: ['Risk X'],
                healthScore: 75,
                currentPrice: 210,
            },
            { id: 'x', now: NOW },
        );
        assert.strictEqual(t.hypothesis, 'Margin expansion thesis.');
        assert.deepStrictEqual(t.bullCase, ['Point A']);
        assert.deepStrictEqual(t.bearCase, ['Risk X']);
        assert.strictEqual(t.healthScore, 75);
        assert.strictEqual(t.currentPrice, 210);
    });

    test('assigns an id when none is provided', () => {
        const t = createThesis(draft, { now: NOW });
        assert.ok(t.id && t.id.length > 0);
    });
});

describe('updateThesis', () => {
    const original: Thesis = {
        id: '1',
        ticker: 'AAPL',
        companyName: 'Apple Inc.',
        title: 'Services',
        description: 'old',
        type: 'bull',
        status: 'active',
        conviction: 'HIGH',
        targetPrice: 200,
        timeHorizon: '12 months',
        dateCreated: '2024-01-01',
        dateUpdated: '2024-01-01',
        tags: ['services'],
        hypothesis: 'initial hypothesis',
        bullCase: ['a'],
        bearCase: ['b'],
        catalysts: [],
        linkedEvidence: [],
        healthScore: 60,
    };

    test('patches only the matching id', () => {
        const list = [original, { ...original, id: '2', ticker: 'MSFT' }];
        const result = updateThesis(list, '2', { title: 'Azure' }, { now: NOW });
        assert.strictEqual(result[0].title, 'Services');
        assert.strictEqual(result[1].title, 'Azure');
    });

    test('updates dateUpdated and uppercases ticker when patched', () => {
        const result = updateThesis([original], '1', { ticker: 'aapl', conviction: 'LOW' }, { now: NOW });
        assert.strictEqual(result[0].ticker, 'AAPL');
        assert.strictEqual(result[0].conviction, 'LOW');
        assert.strictEqual(result[0].dateUpdated, '2026-04-17');
    });

    test('preserves dateCreated when updating', () => {
        const result = updateThesis([original], '1', { title: 'new title' }, { now: NOW });
        assert.strictEqual(result[0].dateCreated, '2024-01-01');
    });

    test('patches detail fields independently', () => {
        const result = updateThesis(
            [original],
            '1',
            { hypothesis: 'updated hypothesis', healthScore: 90 },
            { now: NOW },
        );
        assert.strictEqual(result[0].hypothesis, 'updated hypothesis');
        assert.strictEqual(result[0].healthScore, 90);
        assert.deepStrictEqual(result[0].bullCase, ['a']);
    });

    test('returns the list unchanged when id is unknown', () => {
        const result = updateThesis([original], 'missing', { title: 'x' }, { now: NOW });
        assert.deepStrictEqual(result, [original]);
    });
});

describe('archiveThesis / restoreThesis', () => {
    test('archive flips status to archived and stamps dateUpdated', () => {
        const result = archiveThesis(SEEDS, 'seed-nvda', { now: NOW });
        const nvda = result.find((t) => t.id === 'seed-nvda');
        assert.strictEqual(nvda?.status, 'archived');
        assert.strictEqual(nvda?.dateUpdated, '2026-04-17');
    });

    test('restore flips status back to active', () => {
        const result = restoreThesis(SEEDS, 'seed-meta', { now: NOW });
        const meta = result.find((t) => t.id === 'seed-meta');
        assert.strictEqual(meta?.status, 'active');
    });

    test('does not mutate inputs', () => {
        const snapshot = SEEDS.map((t) => ({ ...t }));
        archiveThesis(SEEDS, 'seed-nvda', { now: NOW });
        assert.deepStrictEqual(SEEDS, snapshot);
    });
});

describe('deleteThesis', () => {
    test('removes the matching id', () => {
        const result = deleteThesis(SEEDS, 'seed-nvda');
        assert.strictEqual(result.length, SEEDS.length - 1);
        assert.ok(!result.find((t) => t.id === 'seed-nvda'));
    });

    test('is a no-op for unknown id', () => {
        const result = deleteThesis(SEEDS, 'missing');
        assert.strictEqual(result.length, SEEDS.length);
    });
});

describe('partitionTheses', () => {
    test('splits active and archived correctly', () => {
        const { active, archived } = partitionTheses(SEEDS);
        assert.strictEqual(active.length, 3);
        assert.strictEqual(archived.length, 1);
        assert.strictEqual(archived[0].id, 'seed-meta');
    });
});

describe('findThesisByTicker', () => {
    test('normalizes ticker input and returns the match', () => {
        const hit = findThesisByTicker(SEEDS, '  nvda ');
        assert.strictEqual(hit?.id, 'seed-nvda');
    });

    test('returns undefined when not found', () => {
        const miss = findThesisByTicker(SEEDS, 'ZZZZ');
        assert.strictEqual(miss, undefined);
    });
});

describe('addCatalyst', () => {
    test('appends a catalyst with a generated id and stamps dateUpdated', () => {
        const result = addCatalyst(
            SEEDS,
            'seed-nvda',
            { title: 'New Conference', date: '2026-06-01', impact: 'medium' },
            { id: 'cat-new', now: NOW },
        );
        const nvda = result.find((t) => t.id === 'seed-nvda')!;
        const added = nvda.catalysts.find((c) => c.id === 'cat-new');
        assert.ok(added);
        assert.strictEqual(added?.title, 'New Conference');
        assert.strictEqual(nvda.dateUpdated, '2026-04-17');
    });

    test('no-ops for unknown thesis id', () => {
        const result = addCatalyst(
            SEEDS,
            'missing',
            { title: 'x', date: '2026-01-01', impact: 'low' },
            { id: 'cat-x', now: NOW },
        );
        assert.deepStrictEqual(result, SEEDS);
    });
});

describe('addEvidence', () => {
    test('prepends evidence so the newest appears first', () => {
        const result = addEvidence(
            SEEDS,
            'seed-msft',
            { title: 'New Report', type: 'report', date: '2026-04-10', url: 'https://example.com' },
            { id: 'ev-new', now: NOW },
        );
        const msft = result.find((t) => t.id === 'seed-msft')!;
        assert.strictEqual(msft.linkedEvidence[0].id, 'ev-new');
        assert.strictEqual(msft.linkedEvidence[0].url, 'https://example.com');
        assert.strictEqual(msft.dateUpdated, '2026-04-17');
    });
});

describe('seed theses', () => {
    test('regression: the newest seed thesis is two weeks old, not years', async () => {
        const { rebaseSeedTheses } = await import('./thesis');
        const now = Date.parse('2026-09-30T05:56:00Z');
        const rebased = rebaseSeedTheses(SEEDS, now);
        const newest = rebased.map((t) => t.dateUpdated).sort().at(-1);
        assert.strictEqual(newest, '2026-09-16');
    });

    test('rebasing preserves the gaps between dates and leaves non-ISO dates alone', async () => {
        const { rebaseSeedTheses } = await import('./thesis');
        const now = Date.parse('2026-09-30T12:00:00Z');
        const base = SEEDS.find((t) => t.id === 'seed-nvda')!;
        const out = rebaseSeedTheses(SEEDS, now).find((t) => t.id === 'seed-nvda')!;
        const gap = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
        assert.strictEqual(gap(out.dateCreated, out.dateUpdated), gap(base.dateCreated, base.dateUpdated));
        const tsla = rebaseSeedTheses(SEEDS, now).find((t) => t.id === 'seed-tsla')!;
        assert.ok(tsla.catalysts.some((c) => c.date === 'Monthly'));
    });

    test('regression: a long-running process rebases again after UTC midnight', () => {
        // DEFAULT_THESES used to be computed once at module load, so a server
        // that loaded the module at 23:56 UTC kept rendering the previous
        // day's dates after midnight while the browser computed the new day,
        // and /research failed hydration.
        const newest = (list: readonly Thesis[]) => list.map((t) => t.dateUpdated).sort().at(-1);
        const lateOnDayN = getDefaultTheses(Date.parse('2026-09-25T23:59:00Z'));
        const earlyOnDayN1 = getDefaultTheses(Date.parse('2026-09-26T00:01:00Z'));
        assert.strictEqual(newest(lateOnDayN), '2026-09-11');
        assert.strictEqual(newest(earlyOnDayN1), '2026-09-12');
    });

    test('getDefaultTheses returns the same list for every call within a UTC day', () => {
        const morning = getDefaultTheses(Date.parse('2026-09-30T00:01:00Z'));
        const night = getDefaultTheses(Date.parse('2026-09-30T23:59:00Z'));
        assert.strictEqual(morning, night);
    });

    test('rebasing is stable within a UTC day', async () => {
        const { rebaseSeedTheses } = await import('./thesis');
        const morning = rebaseSeedTheses(SEEDS, Date.parse('2026-09-30T00:01:00Z'));
        const night = rebaseSeedTheses(SEEDS, Date.parse('2026-09-30T23:59:00Z'));
        assert.deepStrictEqual(morning, night);
    });

    test('seed theses are identifiable as sample data; user theses are not', async () => {
        const { isSeedThesis } = await import('./thesis');
        assert.ok(SEEDS.every((t) => isSeedThesis(t)));
        assert.strictEqual(isSeedThesis({ id: 'thesis-user-1' }), false);
    });

    test('seed copy no longer pins stale calendar years', () => {
        const text = JSON.stringify(SEEDS.map(({ description, hypothesis, bullCase, bearCase, catalysts }) => ({ description, hypothesis, bullCase, bearCase, catalysts: catalysts.map((c) => c.title) })));
        assert.doesNotMatch(text, /\b(2023|2024|2025)\b|FY2[345]/);
    });
});

describe('visibleTheses', () => {
    const NOW = Date.parse('2026-10-23T15:00:00Z');
    const examples = getDefaultTheses(NOW);
    const [first] = examples;

    test('shows everything while example data is on', () => {
        assert.deepEqual(visibleTheses(examples, examples, true), examples);
    });

    test('hides untouched examples, whatever day they were dated from or order their fields came in', () => {
        const older = rebaseSeedTheses(examples, NOW - 30 * 86_400_000);
        assert.deepEqual(visibleTheses(older, examples, false), []);
        const reordered = Object.fromEntries(Object.entries(first).reverse()) as unknown as Thesis;
        assert.deepEqual(visibleTheses([reordered], examples, false), []);
    });

    test('hides an example that was only archived', () => {
        assert.deepEqual(visibleTheses(archiveThesis(examples, first.id), examples, false), []);
    });

    test('keeps the user\'s own theses and examples they rewrote or added to', () => {
        const own = { ...first, id: 'thesis-user-1' };
        const rewritten = { ...first, hypothesis: 'My own view' };
        const added = { ...first, catalysts: [...first.catalysts, { id: 'mine', title: 'Earnings', date: '2026-11-01', impact: 'high' as const }] };
        for (const thesis of [own, rewritten, added]) {
            assert.deepEqual(visibleTheses([thesis], examples, false), [thesis]);
        }
    });
});
