// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// Reload open AI tabs that have no page script when the extension is switched
// on. A browser adds the page script only when a page loads, so an AI tab that
// was open while the extension was off sends its messages unscreened until it
// is reloaded. This runs once per extension start, on every PC, and looks only
// at tabs on the AI sites below. shared/tab-sweep.js does the pinging and the
// reloading, and never reloads a tab whose script answers.
//
// It does NOT run at a browser start (the tabs load with the script) or after
// an update (the old script blocks its page until a reload, so nothing leaks,
// and a reload would throw away a half-typed message).

import { WEB_HOSTS } from './web-surfaces.generated.js';

// Search engines whose AI answers share a host with ordinary search. Reloading
// every open search page is not worth it.
const SEARCH_HOSTS = ['duckduckgo.com', 'kagi.com', 'search.brave.com', 'www.bing.com', 'www.google.com'];

// manifest.json's host_permissions must list each of these (https only), or the
// browser returns no tab for it (tests/ai-tabs.test.js).
export const AI_TAB_HOSTS = Object.freeze(
  WEB_HOSTS.filter((h) => !SEARCH_HOSTS.includes(h))
    .flatMap((h) => (h.split('.').length === 2 ? [h, `www.${h}`] : [h]))
);
export const AI_TAB_MATCHES = Object.freeze(AI_TAB_HOSTS.map((h) => `*://${h}/*`));

export function createAiTabCheck({
  isDone,          // async () => has this extension start been dealt with?
  markDone,        // async () => void, kept until the extension or browser stops
  sweep,           // async (plan) => the sweep's result
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  waitMs
}) {
  let skipped = false;
  return {
    // A browser start or an update: leave the tabs alone.
    async skip() {
      skipped = true;
      try { await markDone(); } catch { /* `skipped` covers this worker life */ }
    },
    // Called on every worker start. Waits first, because the browser says what
    // kind of start this is only after the worker has loaded.
    async run() {
      try {
        if (await isDone()) return;
        await sleep(waitMs);
        if (skipped || await isDone()) return;
        await sweep({ aiTabs: true });
        await markDone();
      } catch { /* the next worker start tries again */ }
    }
  };
}
