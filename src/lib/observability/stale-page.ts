/**
 * A page loaded before a deploy can hold a server action the new deploy no
 * longer has: Next.js makes new action IDs with each build. The click then
 * fails with UnrecognizedActionError, and the boundary's reset() can't help,
 * because it renders the same old page. Only a full page load does.
 */

import { unstable_isUnrecognizedActionError } from "next/navigation";

const RELOADED_AT_KEY = "atlas:stale-page-reloaded-at";
const RELOAD_AGAIN_AFTER_MS = 60_000;

export function isStalePageError(error: unknown): boolean {
    return unstable_isUnrecognizedActionError(error);
}

interface Browser {
    storage: () => Pick<Storage, "getItem" | "setItem">;
    reload: () => void;
    now: () => number;
}

const currentBrowser: Browser = {
    storage: () => window.sessionStorage,
    reload: () => window.location.reload(),
    now: () => Date.now(),
};

/**
 * Reloads the page if that would fix the error, and returns whether it did.
 * If this tab already reloaded within the last minute the reload didn't help,
 * so it returns false and the caller reports the error and shows it. The same
 * goes for a browser that refuses storage, where that can't be known.
 */
export function reloadStalePage(error: unknown, browser: Browser = currentBrowser): boolean {
    if (!isStalePageError(error)) return false;
    try {
        const storage = browser.storage();
        const now = browser.now();
        const reloadedAt = Number(storage.getItem(RELOADED_AT_KEY) ?? 0);
        if (now - reloadedAt < RELOAD_AGAIN_AFTER_MS) return false;
        storage.setItem(RELOADED_AT_KEY, String(now));
    } catch {
        return false;
    }
    browser.reload();
    return true;
}
