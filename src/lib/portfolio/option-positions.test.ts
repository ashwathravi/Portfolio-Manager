import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
    chooseOptionMark,
    describeOptionContract,
    describeOptionMark,
    isCalendarDate,
    isOptionStrike,
    optionContractTicker,
    parseOptionContract,
    accountShares,
    coveredCallContracts,
    toOptionRiskPosition,
    toOptionRiskPositions,
    type LoadedOptionPosition,
} from './option-positions';

const AAPL_CALL = { underlying: 'AAPL', contractType: 'call', strike: 250, expiry: '2027-01-15' } as const;

describe('optionContractTicker', () => {
    test("names a contract as Massive does: root, YYMMDD, C or P, strike × 1000 in eight digits", () => {
        assert.equal(optionContractTicker(AAPL_CALL), 'O:AAPL270115C00250000');
        assert.equal(optionContractTicker({ underlying: 'SPY', contractType: 'put', strike: 552.5, expiry: '2026-12-18' }), 'O:SPY261218P00552500');
        assert.equal(optionContractTicker({ underlying: 'F', contractType: 'call', strike: 12.375, expiry: '2027-06-17' }), 'O:F270617C00012375');
    });

    test('a share class drops its dot, as OCC roots do', () => {
        assert.equal(optionContractTicker({ underlying: 'BRK.B', contractType: 'call', strike: 500, expiry: '2027-01-15' }), 'O:BRKB270115C00500000');
    });
});

describe('parseOptionContract', () => {
    const cases: Array<[string, string]> = [
        ['OCC with the root padded', 'AAPL  270115C00250000'],
        ['OCC without padding', 'AAPL270115C00250000'],
        ["Massive's ticker", 'O:AAPL270115C00250000'],
        ['Fidelity', '-AAPL270115C250'],
        ['Schwab', 'AAPL 01/15/2027 250.00 C'],
        ['Interactive Brokers', 'AAPL 15JAN27 250 C'],
        ['E*TRADE', "AAPL Jan 15 '27 $250 Call"],
        ['lower case and extra spaces', '  aapl   01/15/2027  250 c '],
    ];
    for (const [format, raw] of cases) {
        test(`reads ${format}: ${raw.trim()}`, () => {
            assert.deepEqual(parseOptionContract(raw), AAPL_CALL);
        });
    }

    test('puts, fractional strikes and short roots', () => {
        assert.deepEqual(parseOptionContract('-SPY261218P552.5'), { underlying: 'SPY', contractType: 'put', strike: 552.5, expiry: '2026-12-18' });
        assert.deepEqual(parseOptionContract('F 06/17/2027 12.50 P'), { underlying: 'F', contractType: 'put', strike: 12.5, expiry: '2027-06-17' });
        assert.deepEqual(parseOptionContract("RIVN Jan 15 '27 $25 Put"), { underlying: 'RIVN', contractType: 'put', strike: 25, expiry: '2027-01-15' });
    });

    test('a stock ticker, a cash line or a date that does not exist is not a contract', () => {
        for (const raw of ['AAPL', 'BRK.B', 'SPAXX**', 'Cash & Cash Investments', '', 'AAPL 02/30/2027 250 C', 'AAPL271315C00250000', 'AAPL 15FOO27 250 C']) {
            assert.equal(parseOptionContract(raw), null, raw);
        }
    });

    test('a strike of 0 is not a contract', () => {
        assert.equal(parseOptionContract('AAPL 01/15/2027 0 C'), null);
        assert.equal(parseOptionContract('AAPL270115C00000000'), null);
    });
});

describe('validation helpers', () => {
    test('isCalendarDate accepts only real YYYY-MM-DD dates', () => {
        assert.equal(isCalendarDate('2027-01-15'), true);
        assert.equal(isCalendarDate('2028-02-29'), true);
        for (const value of ['2027-02-29', '2027-1-15', '2027-13-01', '15/01/2027', '']) assert.equal(isCalendarDate(value), false, value);
    });

    test('isOptionStrike: above 0, under 100,000, at most three decimals', () => {
        for (const strike of [0.5, 12.375, 250, 99_999]) assert.equal(isOptionStrike(strike), true, String(strike));
        for (const strike of [0, -5, 12.3755, 100_000, Number.NaN]) assert.equal(isOptionStrike(strike), false, String(strike));
    });
});

describe('describeOptionContract', () => {
    test('reads the contract as a person would', () => {
        assert.equal(describeOptionContract(AAPL_CALL), 'AAPL Jan 15 2027 250 call');
        assert.equal(describeOptionContract({ underlying: 'SPY', contractType: 'put', strike: 552.5, expiry: '2026-12-18' }), 'SPY Dec 18 2026 552.5 put');
    });
});

describe('chooseOptionMark', () => {
    test('the stored close, when there is no price of the user’s own', () => {
        assert.deepEqual(chooseOptionMark({ premium: 18.2, close: 21.4, closeDate: '2026-10-16' }), { source: 'close', price: 21.4, date: '2026-10-16' });
    });

    test("the newer of the close and the user's price; the close on the same day", () => {
        const base = { premium: 18.2, close: 21.4, closeDate: '2026-10-14' };
        assert.deepEqual(chooseOptionMark({ ...base, userMark: 20, userMarkDate: '2026-10-15' }), { source: 'user', price: 20, date: '2026-10-15' });
        assert.deepEqual(chooseOptionMark({ ...base, userMark: 20, userMarkDate: '2026-10-13' }), { source: 'close', price: 21.4, date: '2026-10-14' });
        assert.deepEqual(chooseOptionMark({ ...base, userMark: 20, userMarkDate: '2026-10-14' }), { source: 'close', price: 21.4, date: '2026-10-14' });
    });

    test('regression: without any price a position is marked at what was paid, never at $0', () => {
        assert.deepEqual(chooseOptionMark({ premium: 18.2 }), { source: 'cost', price: 18.2 });
        assert.deepEqual(chooseOptionMark({ premium: 18.2, close: null, closeDate: null }), { source: 'cost', price: 18.2 });
    });

    test('a close of $0 (a worthless contract) is a price, not a missing one', () => {
        assert.deepEqual(chooseOptionMark({ premium: 4.4, close: 0, closeDate: '2026-10-16' }), { source: 'close', price: 0, date: '2026-10-16' });
    });

    test("a linked account's price is used when it's the newest", () => {
        const all = { premium: 18.2, close: 21.4, closeDate: '2026-10-01', userMark: 20, userMarkDate: '2026-10-03' };
        assert.deepEqual(chooseOptionMark({ ...all, institutionPrice: 22.5, institutionPriceDate: '2026-10-05' }), { source: 'institution', price: 22.5, date: '2026-10-05' });
        // An older one loses to the close and to the user's own price.
        assert.deepEqual(chooseOptionMark({ ...all, institutionPrice: 22.5, institutionPriceDate: '2026-10-02' }), { source: 'user', price: 20, date: '2026-10-03' });
        assert.deepEqual(
            chooseOptionMark({ premium: 18.2, close: 21.4, closeDate: '2026-10-01', institutionPrice: 22.5, institutionPriceDate: '2026-09-30' }),
            { source: 'close', price: 21.4, date: '2026-10-01' },
        );
    });

    test('on the same day: the close, then the user’s price, then the institution’s', () => {
        const day = '2026-10-05';
        assert.deepEqual(
            chooseOptionMark({ premium: 18.2, close: 21.4, closeDate: day, userMark: 20, userMarkDate: day, institutionPrice: 22.5, institutionPriceDate: day }),
            { source: 'close', price: 21.4, date: day },
        );
        assert.deepEqual(
            chooseOptionMark({ premium: 18.2, userMark: 20, userMarkDate: day, institutionPrice: 22.5, institutionPriceDate: day }),
            { source: 'user', price: 20, date: day },
        );
    });

    test("the institution's price alone is used; without its day, or at $0, it isn't", () => {
        assert.deepEqual(chooseOptionMark({ premium: 18.2, institutionPrice: 22.5, institutionPriceDate: '2026-10-05' }), { source: 'institution', price: 22.5, date: '2026-10-05' });
        assert.deepEqual(chooseOptionMark({ premium: 18.2, institutionPrice: 22.5, institutionPriceDate: null }), { source: 'cost', price: 18.2 });
        assert.deepEqual(chooseOptionMark({ premium: 18.2, institutionPrice: 0, institutionPriceDate: '2026-10-05' }), { source: 'cost', price: 18.2 });
    });
});

describe('describeOptionMark', () => {
    test('where the price comes from, and its day', () => {
        assert.equal(describeOptionMark({ source: 'cost', price: 18.2 }), 'At cost: no price yet');
        assert.equal(describeOptionMark({ source: 'close', price: 21.4, date: '2026-10-01' }), 'Close Oct 1');
        assert.equal(describeOptionMark({ source: 'user', price: 20, date: '2026-10-03' }), 'Your price Oct 3');
        assert.equal(describeOptionMark({ source: 'institution', price: 22.5, date: '2026-10-05' }), "Institution's price Oct 5");
    });
});

const LOADED: LoadedOptionPosition = {
    ...AAPL_CALL,
    id: 'p1',
    portfolioId: 'acct-1',
    account: 'Brokerage',
    contract: 'O:AAPL270115C00250000',
    source: 'manual',
    synced: false,
    quantity: 3,
    premium: 18.2,
    multiplier: 100,
    openedAt: '2026-02-01',
    userMark: null,
    userMarkDate: null,
    institutionPrice: null,
    institutionPriceDate: null,
    thesisId: 'thesis-1',
    thesisTitle: 'Services margin expansion',
    expiryTest: 'Services re-rate earnings by 2027.',
    exitRule: 'Exit if premium halves.',
    mark: { source: 'close', price: 21.4, date: '2026-10-16' },
    underlyingPrice: 231.5,
};

describe('toOptionRiskPosition', () => {
    const loaded = LOADED;

    test('the ledger reads what was paid, the mark, the thesis and the rules', () => {
        assert.deepEqual(toOptionRiskPosition(loaded), {
            id: 'p1',
            underlying: 'AAPL',
            contractType: 'call',
            strike: 250,
            expiry: '2027-01-15',
            quantity: 3,
            premiumPaid: 18.2,
            currentPremium: 21.4,
            underlyingPrice: 231.5,
            contractMultiplier: 100,
            linkedThesisId: 'thesis-1',
            thesisTitle: 'Services margin expansion',
            whatMustBeTrueByExpiry: 'Services re-rate earnings by 2027.',
            plannedExitRule: 'Exit if premium halves.',
            account: 'Brokerage',
            openedAt: '2026-02-01',
        });
    });

    test('regression: a link to a deleted thesis counts as none, so the ledger asks for one', () => {
        const position = toOptionRiskPosition({ ...loaded, thesisTitle: null, expiryTest: '', exitRule: '', openedAt: null, underlyingPrice: null });
        assert.equal(position.linkedThesisId, undefined);
        assert.equal(position.whatMustBeTrueByExpiry, undefined);
        assert.equal(position.plannedExitRule, undefined);
        assert.equal(position.underlyingPrice, undefined);
    });
});

describe('coveredCallContracts', () => {
    const asOf = new Date('2026-12-28T00:00:00Z');
    const written = (id: string, fields: Partial<LoadedOptionPosition> = {}): LoadedOptionPosition => ({ ...LOADED, id, quantity: -1, ...fields });
    const shares = (quantity: number, symbol = 'AAPL', portfolioId = 'acct-1') => ({ portfolioId, symbol, quantity });
    const covered = (positions: LoadedOptionPosition[], held: ReturnType<typeof shares>[]) => Object.fromEntries(coveredCallContracts(positions, held, asOf));

    test('whole contracts only: 100 shares each, added up across the lots of one account', () => {
        assert.deepEqual(covered([written('c', { quantity: -3 })], [shares(150), shares(149)]), { c: 2 });
        assert.deepEqual(covered([written('c')], [shares(99.9)]), {});
        assert.deepEqual(covered([written('c')], [shares(5_000)]), { c: 1 });
    });

    test('shares in another account, or of another ticker, cover nothing', () => {
        assert.deepEqual(covered([written('c')], [shares(100, 'AAPL', 'acct-2'), shares(100, 'MSFT')]), {});
    });

    test('each share covers one contract: the call expiring first is covered first', () => {
        const later = written('later', { expiry: '2027-06-18' });
        const sooner = written('sooner', { expiry: '2027-01-15' });
        assert.deepEqual(covered([later, sooner], [shares(100)]), { sooner: 1 });
        assert.deepEqual(covered([later, sooner], [shares(200)]), { sooner: 1, later: 1 });
    });

    test('an expired call takes no shares from a live one; one expiring today still does', () => {
        const expired = written('expired', { expiry: '2026-12-18' });
        assert.deepEqual(covered([expired, written('live')], [shares(100)]), { live: 1 });
        assert.deepEqual(covered([written('today', { expiry: '2026-12-28' })], [shares(100)]), { today: 1 });
    });

    test('bought options and written puts are never covered by shares', () => {
        assert.deepEqual(covered([{ ...LOADED, id: 'bought' }, written('put', { contractType: 'put' })], [shares(1_000)]), {});
    });

    test('a class share matches however its ticker is written, and an adjusted contract needs its own multiplier', () => {
        assert.deepEqual(covered([written('b', { underlying: 'BRKB' })], [shares(100, 'BRK.B')]), { b: 1 });
        assert.deepEqual(covered([written('adj', { multiplier: 150 })], [shares(149)]), {});
    });

    test('the risk policy reads what is covered, from the accounts as stored', () => {
        const accounts = [{ id: 'acct-1', holdings: [{ symbol: 'aapl', quantity: '100.0000' }] }];
        const [call, bought] = toOptionRiskPositions([written('c', { quantity: -2 }), LOADED], accountShares(accounts), asOf);
        assert.equal(call.coveredContracts, 1);
        assert.equal('coveredContracts' in bought, false);
    });
});
