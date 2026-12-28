import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
    computeOptionRiskLedger,
    DEFAULT_OPTIONS_RISK_POLICY,
    evaluateOptionOrderPolicy,
    optionCurrentValue,
    optionNetValue,
    optionPolicyHoldings,
    optionPremiumAtRisk,
    type OptionRiskPosition,
} from "./options";

const AAPL_CALL: OptionRiskPosition = {
    id: "aapl-call",
    underlying: "AAPL",
    contractType: "call",
    strike: 250,
    expiry: "2027-01-15",
    quantity: 3,
    premiumPaid: 18.2,
    currentPremium: 14.5,
    underlyingPrice: 182.45,
    linkedThesisId: "thesis-aapl",
    whatMustBeTrueByExpiry: "Services and AI margin expansion must re-rate EPS.",
    plannedExitRule: "Exit at 50% premium loss or roll 90 days before expiry.",
};

describe("option value helpers", () => {
    test("calculates premium at risk and current value using contract multiplier", () => {
        assert.equal(optionPremiumAtRisk(AAPL_CALL), 5_460);
        assert.equal(optionCurrentValue(AAPL_CALL), 4_350);
    });

    test("a written option counts against the portfolio's worth; a bought one for it", () => {
        assert.equal(optionNetValue(AAPL_CALL), 4_350);
        const written = { ...AAPL_CALL, quantity: -3 };
        // Gross value is the same; what it adds to the portfolio is the cost of buying it back, negative.
        assert.equal(optionCurrentValue(written), 4_350);
        assert.equal(optionNetValue(written), -4_350);
    });
});

describe("computeOptionRiskLedger", () => {
    test("builds ledger rows with premium, notional, expiry, and portfolio percentages", () => {
        const ledger = computeOptionRiskLedger({
            positions: [AAPL_CALL],
            totalPortfolioValue: 500_000,
            liquidNetWorth: 750_000,
            asOf: "2026-05-15",
        });

        assert.equal(ledger.rows.length, 1);
        assert.equal(ledger.totalPremiumAtRisk, 5_460);
        assert.equal(ledger.totalCurrentValue, 4_350);
        assert.equal(ledger.totalNotionalEquivalent, 54_735);
        assert.equal(Number(ledger.totalPremiumPctOfPortfolio.toFixed(2)), 1.09);
        assert.equal(Number(ledger.totalPremiumPctOfLiquidNetWorth?.toFixed(2)), 0.73);
        assert.equal(ledger.rows[0].daysToExpiry, 245);
        assert.equal(ledger.rows[0].status, "watch");
    });

    test("flags missing thesis metadata and over-cap option size", () => {
        const ledger = computeOptionRiskLedger({
            positions: [
                {
                    id: "rivn-call",
                    underlying: "RIVN",
                    contractType: "call",
                    strike: 25,
                    expiry: "2027-01-16",
                    quantity: 30,
                    premiumPaid: 4.4,
                    currentPremium: 1.9,
                    underlyingPrice: 14.2,
                },
            ],
            totalPortfolioValue: 500_000,
            asOf: "2026-05-15",
        });

        assert.equal(ledger.status, "breached");
        assert.equal(ledger.rows[0].premiumAtRisk, 13_200);
        assert.equal(Number(ledger.rows[0].premiumPctOfPortfolio.toFixed(2)), 2.64);
        assert.ok(ledger.rows[0].issues.some((issue) => issue.code === "position_size_cap"));
        assert.ok(ledger.rows[0].issues.some((issue) => issue.code === "missing_thesis"));
    });

    test("a call the account's shares cover isn't a breach, and its premium isn't at risk", () => {
        // $54,600 received on a $500,000 portfolio: far over every premium cap, were it at risk.
        const covered = { ...AAPL_CALL, quantity: -30, coveredContracts: 30 };
        const ledger = computeOptionRiskLedger({ positions: [covered], totalPortfolioValue: 500_000, liquidNetWorth: 500_000, asOf: "2026-05-15" });
        assert.equal(ledger.status, "inside");
        assert.deepEqual(ledger.rows[0].issues, []);
        assert.equal(ledger.totalPremiumAtRisk, 0);
        assert.equal(ledger.underlyingExposures[0].status, "inside");
        // It is still a written call, valued at what buying it back would cost.
        assert.equal(ledger.rows[0].direction, "short");
        assert.equal(ledger.totalCurrentValue, 43_500);
    });

    test("the other rules still hold for a covered call", () => {
        const covered = { ...AAPL_CALL, quantity: -1, coveredContracts: 1, linkedThesisId: undefined, expiry: "2026-06-15" };
        const [row] = computeOptionRiskLedger({ positions: [covered], totalPortfolioValue: 500_000, asOf: "2026-05-15" }).rows;
        assert.deepEqual(row.issues.map((issue) => issue.code), ["near_expiry", "missing_thesis"]);
    });

    test("a written option without shares behind it, or only some, is a breach", () => {
        const check = (position: OptionRiskPosition) => computeOptionRiskLedger({ positions: [position], totalPortfolioValue: 500_000, asOf: "2026-05-15" });
        const naked = check({ ...AAPL_CALL, quantity: -3 });
        assert.equal(naked.status, "breached");
        assert.equal(naked.totalPremiumAtRisk, 5_460);
        const partly = check({ ...AAPL_CALL, quantity: -3, coveredContracts: 2 });
        assert.equal(partly.status, "breached");
        assert.equal(partly.totalPremiumAtRisk, 1_820);
        assert.equal(partly.rows[0].issues[0].message, "Shares in the account cover only 2 of 3 written contracts.");
    });

    test("detects expiry clusters and per-underlying concentration", () => {
        const ledger = computeOptionRiskLedger({
            positions: [
                {
                    ...AAPL_CALL,
                    id: "aapl-call-near",
                    expiry: "2026-06-15",
                    quantity: 5,
                },
                {
                    ...AAPL_CALL,
                    id: "aapl-call-near-2",
                    expiry: "2026-06-20",
                    quantity: 5,
                },
            ],
            totalPortfolioValue: 500_000,
            policy: {
                ...DEFAULT_OPTIONS_RISK_POLICY,
                maxUnderlyingPremiumPct: 3,
                expiryClusterMaxPremiumPct: 1,
            },
            asOf: "2026-05-15",
        });

        assert.equal(ledger.expiringPremiumAtRisk, 18_200);
        assert.equal(Number(ledger.expiringPremiumPctOfPortfolio.toFixed(2)), 3.64);
        assert.equal(ledger.underlyingExposures[0].status, "breached");
        assert.equal(ledger.status, "breached");
        assert.ok(ledger.actionPrompts.length > 0);
    });
});

describe("evaluateOptionOrderPolicy", () => {
    test("blocks option orders without thesis, max loss acknowledgement, and expiry rules", () => {
        const result = evaluateOptionOrderPolicy({
            isOption: true,
            underlying: "AAPL",
            contractType: "call",
            strike: 250,
            expiry: "2027-01-15",
            quantity: 3,
            premium: 18.2,
            side: "buy",
            totalPortfolioValue: 500_000,
            asOf: "2026-05-15",
        });

        assert.equal(result.blocksSubmit, true);
        assert.equal(result.status, "breached");
        assert.ok(result.checks.some((check) => check.code === "missing_thesis"));
        assert.ok(result.checks.some((check) => check.code === "max_loss_ack"));
        assert.ok(result.checks.some((check) => check.code === "expiry_truth"));
        assert.ok(result.checks.some((check) => check.code === "exit_rule"));
    });

    test("allows a fully documented option order inside caps", () => {
        const result = evaluateOptionOrderPolicy({
            isOption: true,
            underlying: "AAPL",
            contractType: "call",
            strike: 250,
            expiry: "2027-01-15",
            quantity: 1,
            premium: 10,
            side: "buy",
            totalPortfolioValue: 500_000,
            linkedThesisId: "thesis-aapl",
            maxLossAcknowledged: true,
            whatMustBeTrueByExpiry: "Services growth must accelerate.",
            plannedExitRule: "Exit at 50% premium loss.",
            asOf: "2026-05-15",
        });

        assert.equal(result.blocksSubmit, false);
        assert.equal(result.status, "inside");
        assert.equal(result.premiumAtRisk, 1_000);
        assert.equal(result.notionalEquivalent, 25_000);
    });

    test("blocks oversized option orders even with documentation", () => {
        const result = evaluateOptionOrderPolicy({
            isOption: true,
            underlying: "RIVN",
            contractType: "call",
            strike: 25,
            expiry: "2027-01-16",
            quantity: 50,
            premium: 5,
            side: "buy",
            totalPortfolioValue: 500_000,
            linkedThesisId: "thesis-rivn",
            maxLossAcknowledged: true,
            whatMustBeTrueByExpiry: "Deliveries inflect.",
            plannedExitRule: "Exit before 120 days to expiry.",
            asOf: "2026-05-15",
        });

        assert.equal(result.blocksSubmit, true);
        assert.equal(result.premiumAtRisk, 25_000);
        assert.ok(result.checks.some((check) => check.code === "position_size_cap"));
    });
});

describe("optionPolicyHoldings", () => {
    const call = (underlying: string, quantity = 10) => ({
        id: `${underlying}-call`, underlying, contractType: "call" as const, strike: 180, expiry: "2027-01-15",
        quantity, premiumPaid: 40, currentPremium: 50,
    });

    test("regression: an option on one of the employer's tickers is employer stock, as on Today and Trade (Codex, PR #192)", () => {
        const holdings = optionPolicyHoldings([call("goog"), call("NVDA")], ["GOOG", "GOOGL"]);
        assert.deepEqual(holdings.map((h) => [h.symbol, h.marketValue, h.isEmployerStock]), [
            ["GOOG", 50_000, true],
            ["NVDA", 50_000, false],
        ]);
        // No employer named: none is.
        assert.deepEqual(optionPolicyHoldings([call("GOOG")]).map((h) => h.isEmployerStock), [false]);
        // A written option is a liability, not a holding, employer's or not.
        assert.deepEqual(optionPolicyHoldings([call("GOOG", -10)], ["GOOG"]), []);
    });
});
