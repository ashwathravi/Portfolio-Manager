import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";

import { isStalePageError, reloadStalePage } from "./stale-page";

function fakeBrowser(now = 1_000_000) {
    const values = new Map<string, string>();
    const browser = {
        time: now,
        reloads: 0,
        storage: () => ({
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => { values.set(key, value); },
        }),
        reload: () => { browser.reloads += 1; },
        now: () => browser.time,
    };
    return browser;
}

const staleAction = () => new UnrecognizedActionError('Server Action "40a6" was not found on the server.');

describe("isStalePageError", () => {
    test("is only the error for an action the server doesn't have", () => {
        assert.equal(isStalePageError(staleAction()), true);
        assert.equal(isStalePageError(new Error("render failed")), false);
        assert.equal(isStalePageError(undefined), false);
    });
});

describe("reloadStalePage", () => {
    test("reloads once, then leaves the error to be shown", () => {
        const browser = fakeBrowser();

        assert.equal(reloadStalePage(staleAction(), browser), true);
        browser.time += 59_999;
        assert.equal(reloadStalePage(staleAction(), browser), false);
        assert.equal(browser.reloads, 1);
    });

    test("reloads again for a later deploy", () => {
        const browser = fakeBrowser();
        reloadStalePage(staleAction(), browser);
        browser.time += 60_000;

        assert.equal(reloadStalePage(staleAction(), browser), true);
        assert.equal(browser.reloads, 2);
    });

    test("never reloads for any other error", () => {
        const browser = fakeBrowser();

        assert.equal(reloadStalePage(new Error("render failed"), browser), false);
        assert.equal(browser.reloads, 0);
    });

    test("doesn't reload where storage is refused", () => {
        const browser = { ...fakeBrowser(), storage: () => { throw new Error("SecurityError"); } };
        let reloads = 0;
        browser.reload = () => { reloads += 1; };

        assert.equal(reloadStalePage(staleAction(), browser), false);
        assert.equal(reloads, 0);
    });
});
