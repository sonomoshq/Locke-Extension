// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// The tab sweep: "does every open tab that can have NO page script have one?"
// It runs when the background worker starts, before the extension says it is
// live with private windows allowed (shared/extension-live.js). WHICH tabs it
// looks at is decided by shared/tab-plan.js from the kind of start; this file
// does the looking. shared/ai-tabs.js uses it too, for open tabs on AI sites.
//
// WHY. A browser puts an extension's content scripts into a page only when the
// page LOADS. A tab that was already open when the extension arrived (a fresh
// profile before the force-install finished; a private window opened before
// "Allow in Incognito" was ticked) has no page script. Its fetch, XHR and
// WebSocket are untouched, so a prompt typed there leaves unscreened. On a
// team-locked PC the Locke proxy hands a browser's AI traffic to this extension
// (where the administrator has turned on Locke's live-extension check, once the
// extension says it is live and allowed in private windows), so at that moment
// such a tab is a hole (review finding R14-1).
//
// WHAT IT NEEDS NO PERMISSION FOR. It never reads a tab's address. The browser
// hands an extension without the `tabs` permission, for every tab, the id,
// whether it is private, whether it is loading, and whether it was discarded;
// that is all this file uses. Pinging and reloading need no permission either.
// Only `listAiTabs` does: the browser finds tabs by site only for the sites in
// host_permissions.
//
// WHAT IT DOES, for each CANDIDATE tab (the caller says which tabs are
// candidates; a private-only plan looks at private tabs only):
//   - a discarded ("unloaded") tab is left alone: it has no page, and it loads
//     fresh, with our scripts, when it wakes;
//   - a tab still loading is waited for, a little;
//   - the top frame is pinged. A live script of this extension answers: nothing
//     to do. The answer does not depend on which worker run asks (the script
//     echoes whatever id it is sent), so a script that is alive answers after
//     any number of worker sleeps and an ordinary wake reloads nothing;
//   - a tab that does not answer is RELOADED, once. (We do not inject: a page
//     that is already running has run its own scripts and may hold the
//     untouched `fetch`, so only a new load puts our script first.) Then the
//     sweep checks that the page really did load again, and pings again.
//
// THREE ENDINGS FOR A TAB THAT WAS SILENT.
//   1. It answers after the reload: it had no script, now it has one.
//   2. The reload never happened. The usual cause is a page's own "leave this
//      page?" prompt that the member answered No to. The tab still has no
//      script, so this FAILS CLOSED (the sweep is not clean). We do not ask
//      again for five minutes, so a prompt is not shown over and over.
//   3. The page loaded again and is STILL silent. Without the tab's address we
//      cannot tell a page the browser will not run scripts in (settings pages,
//      the new-tab page, a store page, an error page) from a page whose script
//      failed to start. We accept it, ON ONE CONDITION: some tab in this
//      browser has shown that our scripts do run (a candidate that answered or
//      answered after its reload, or, failing that, any other open tab that
//      answers a ping). That is the evidence that the silent page is one the
//      browser refuses, not a browser that runs our scripts nowhere (a site
//      access setting that waits for a click, say). With no such evidence the
//      sweep is not clean, and it asks again later, so a profile whose only tab
//      is the new-tab page says `private_allowed: false` until a page that can
//      be scripted has loaded. An accepted tab's id is remembered for this
//      browser session (never reloaded again); the worker re-pings remembered
//      tabs on its beat and forgets one that answers or closes.
//
// FAIL CLOSED. The sweep reports `ok: false` (and the extension then reports
// `private_allowed: false`, so the proxy keeps screening the browser itself)
// when the tabs could not be listed, when a reload failed or was declined, when
// a tab was still loading after the wait, when tabs were silent and nothing at
// all showed that our scripts run in this browser, or when it ran out of time.
//
// WHAT IT DOES NOT DO.
//   - Frames. Only the top frame of each tab is pinged.
//   - History. A page frozen in the back/forward cache before the extension
//     arrived comes back without our script when the member goes Back to it.
//   - A tab nobody asked about: see shared/tab-plan.js for which starts sweep.
//
// Everything outside the logic (the tab list, the ping, the reload, the clock,
// the remembered ids) is injected, so tests drive it without a browser.

import {
  TAB_SWEEP_CONCURRENCY,
  TAB_SWEEP_DEADLINE_MS,
  TAB_SWEEP_DECLINE_COOLDOWN_MS,
  TAB_SWEEP_LOAD_WAIT_MS,
  TAB_SWEEP_PING_GAP_MS,
  TAB_SWEEP_PING_TRIES,
  TAB_SWEEP_RELOAD_SEEN_MS
} from './constants.js';

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const OUTCOMES = [
  'alive', 'reloaded', 'discarded', 'gone', 'silent-after-reload', 'known-silent',
  'still-loading', 'reload-failed', 'reload-declined'
];
const DIRTY = ['still-loading', 'reload-failed', 'reload-declined'];
// How many other tabs are pinged, at most, to find proof that our scripts run.
const EVIDENCE_MAX_TABS = 30;

export function createTabSweep({
  runId,                 // string: an id for the pings this worker start sends
  listTabs,              // async () => [{ id, incognito, status, discarded }]; throws if it cannot
  listAiTabs = async () => [], // async () => the same shape, only tabs on AI sites (shared/ai-tabs.js)
  getTab,                // async (id) => the same shape, or null when the tab is gone
  ping,                  // async (id, runId) => the reply, or throws when nothing answers
  reload,                // async (id) => void; throws when the reload fails
  watchLoads = null,     // () => { saw(id, sinceMs) => boolean, stop() } | null: tabs seen starting to load
  loadMemory = async () => ({}), // async () => { silent: ids, declined: { id: askedAt } } kept for the browser session
  saveMemory = async () => {},   // async ({ silent, declined }) => void
  sleep = sleepDefault,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  deadlineMs = TAB_SWEEP_DEADLINE_MS,
  loadWaitMs = TAB_SWEEP_LOAD_WAIT_MS,
  reloadSeenMs = TAB_SWEEP_RELOAD_SEEN_MS,
  declineCooldownMs = TAB_SWEEP_DECLINE_COOLDOWN_MS,
  pingTries = TAB_SWEEP_PING_TRIES,
  pingGapMs = TAB_SWEEP_PING_GAP_MS,
  concurrency = TAB_SWEEP_CONCURRENCY,
  log = () => {}
}) {
  // What this sweep has already done to which tab, kept for the browser
  // session by `loadMemory` / `saveMemory` (session storage in the worker, so it
  // survives worker sleeps and is gone when the browser closes, like the tab
  // ids): `silent` is tabs reloaded once that were still silent; `declined` is
  // tabs whose reload we asked for and never saw happen, with when we asked.
  // A tab that appears in either is not reloaded again (a declined one only
  // after the cool-down), so one worker start after another never reloads the
  // same tab twice.
  let silent = null;           // Set<number>, loaded lazily
  let declined = null;         // Map<number, number>
  let running = null;
  let runningFor = null;       // the plan of the running sweep, as text

  async function memory() {
    if (silent) return;
    let got = {};
    try { got = (await loadMemory()) || {}; } catch { got = {}; }
    silent = new Set(Array.isArray(got.silent) ? got.silent.filter((n) => Number.isInteger(n)) : []);
    declined = new Map();
    if (got.declined && typeof got.declined === 'object') {
      for (const [k, v] of Object.entries(got.declined)) {
        const id = Number(k);
        if (Number.isInteger(id) && Number.isFinite(v)) declined.set(id, v);
      }
    }
  }

  async function silentSet() { await memory(); return silent; }

  async function remember() {
    try {
      await memory();
      await saveMemory({ silent: [...silent], declined: Object.fromEntries(declined) });
    } catch { /* unsaved memory only costs a second look */ }
  }

  // Did a live script answer? Any well-formed `ok` reply counts, from whichever
  // run: what matters is that THIS extension load has a script in that tab.
  async function alive(id, tries = pingTries) {
    for (let i = 0; i < tries; i += 1) {
      try {
        const reply = await ping(id, runId);
        if (reply && reply.ok === true) return true;
      } catch { /* nobody there (yet) */ }
      if (i + 1 < tries) await sleep(pingGapMs);
    }
    return false;
  }

  // Is this tab really closed? `getTab` saying "no such tab" is not enough: a
  // browser can list a tab it will not let us get or reload, and treating that
  // as "closed" would wave an unhooked tab through. It is gone only if a fresh
  // listing no longer has it.
  async function isGone(id) {
    let tab = null;
    try { tab = await getTab(id); } catch { tab = null; }
    if (tab) return false;
    try {
      const again = await listTabs();
      return Array.isArray(again) && !again.some((t) => t && t.id === id);
    } catch {
      return false;
    }
  }

  // Wait for a loading tab: 'complete', 'gone', 'unreachable' or 'timeout'.
  async function settle(id) {
    const end = now() + loadWaitMs;
    for (;;) {
      let tab = null;
      try { tab = await getTab(id); } catch { tab = null; }
      if (!tab) return (await isGone(id)) ? 'gone' : 'unreachable';
      if (tab.status !== 'loading') return 'complete';
      if (now() >= end) return 'timeout';
      await sleep(250);
    }
  }

  // After a reload was asked for: did the tab really start loading again?
  async function sawReload(id, since, watch) {
    const end = now() + reloadSeenMs;
    for (;;) {
      let heard = false;
      try { heard = !!watch && watch.saw(id, since) === true; } catch { heard = false; }
      if (heard) return true;
      let tab = null;
      try { tab = await getTab(id); } catch { tab = null; }
      if (tab && tab.status === 'loading') return true;
      if (now() >= end) return false;
      await sleep(50);
    }
  }

  // One candidate tab -> one outcome word.
  async function check(tab, watch) {
    const id = tab.id;
    if (tab.discarded === true || tab.status === 'unloaded') return 'discarded';

    if (tab.status === 'loading') {
      const settled = await settle(id);
      if (settled === 'gone') return 'gone';
      if (settled === 'unreachable') return 'reload-failed';
      if (settled === 'timeout') return 'still-loading';
    }

    const known = await silentSet();
    if (await alive(id)) {
      const forgot = known.delete(id) | declined.delete(id);
      if (forgot) await remember();
      return 'alive';
    }
    if (known.has(id)) return 'known-silent';

    const askedAt = declined.get(id);
    if (askedAt !== undefined && now() - askedAt < declineCooldownMs) return 'reload-declined';

    // Written down BEFORE the reload is asked for, so that a worker that sleeps
    // right now still knows this tab was reloaded (it never gets a second one
    // inside the cool-down).
    declined.set(id, now());
    await remember();
    const since = now();
    try {
      await reload(id);
    } catch {
      // A tab that closed while we looked at it is not a failure; one the
      // browser still lists but will not reload is.
      declined.delete(id);
      await remember();
      return (await isGone(id)) ? 'gone' : 'reload-failed';
    }
    if (!(await sawReload(id, since, watch))) {
      if (await isGone(id)) { declined.delete(id); await remember(); return 'gone'; }
      return 'reload-declined';
    }
    declined.delete(id);
    await remember();

    const settled = await settle(id);
    if (settled === 'gone') return 'gone';
    if (settled === 'unreachable') return 'reload-failed';
    if (settled === 'timeout') return 'still-loading';
    if (await alive(id)) return 'reloaded';
    let after = null;
    try { after = await getTab(id); } catch { after = null; }
    if (!after && await isGone(id)) return 'gone';
    known.add(id);
    await remember();
    return 'silent-after-reload';
  }

  async function run(plan) {
    const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0]));
    const all = !!(plan && plan.allTabs);
    const privateOnly = !all && !!(plan && plan.privateTabs);
    const aiOnly = !all && !privateOnly && !!(plan && plan.aiTabs);
    if (!all && !privateOnly && !aiOnly) return { ok: true, reason: 'nothing-to-do', counts };

    let tabs;
    let ai = null;
    try {
      tabs = await listTabs();
      if (aiOnly) ai = new Set((await listAiTabs()).map((t) => t.id));
    } catch {
      return { ok: false, reason: 'cannot-list-tabs', counts };
    }
    if (!Array.isArray(tabs)) return { ok: false, reason: 'cannot-list-tabs', counts };

    const queue = tabs.filter((t) => t && t.id !== undefined && t.id !== null && (all || (ai ? ai.has(t.id) : t.incognito === true)));

    // Forget remembered ids of tabs that are no longer open.
    const known = await silentSet();
    const open = new Set(tabs.filter((t) => t && t.id !== undefined).map((t) => t.id));
    let pruned = false;
    for (const id of [...known]) if (!open.has(id)) { known.delete(id); pruned = true; }
    for (const id of [...declined.keys()]) if (!open.has(id)) { declined.delete(id); pruned = true; }
    if (pruned) await remember();

    let watch = null;
    try { watch = watchLoads ? watchLoads() : null; } catch { watch = null; }
    try {
      let next = 0;
      const worker = async () => {
        while (next < queue.length) {
          const tab = queue[next]; next += 1;
          let outcome;
          try { outcome = await check(tab, watch); } catch { outcome = 'reload-failed'; }
          counts[outcome] += 1;
        }
      };
      const lanes = [];
      for (let i = 0; i < Math.max(1, Math.min(concurrency, queue.length)); i += 1) lanes.push(worker());
      await Promise.all(lanes);
    } finally {
      try { watch?.stop?.(); } catch { /* nothing to stop */ }
    }

    const bad = DIRTY.reduce((n, o) => n + counts[o], 0);
    const quiet = counts['silent-after-reload'] + counts['known-silent'];
    let proof = counts.alive + counts.reloaded > 0;
    if (bad === 0 && quiet > 0 && !proof) {
      const taken = new Set(queue.map((t) => t.id));
      proof = await someTabAnswers(tabs.filter((t) => t && t.id !== undefined && t.id !== null && !taken.has(t.id) && t.discarded !== true && t.status !== 'unloaded'));
    }
    const noProof = bad === 0 && quiet > 0 && !proof;
    return {
      ok: bad === 0 && !noProof,
      reason: noProof ? 'no-script-seen' : (bad === 0 ? 'done' : DIRTY.find((o) => counts[o] > 0)),
      counts: { ...counts, candidates: queue.length }
    };
  }

  // Does ANY of these tabs answer a ping? One try each, a few at a time, and it
  // stops at the first yes. Pings only: nothing is reloaded for this.
  async function someTabAnswers(others) {
    const list = others.slice(0, EVIDENCE_MAX_TABS);
    let found = false;
    let next = 0;
    const lane = async () => {
      while (!found && next < list.length) {
        const tab = list[next]; next += 1;
        if (await alive(tab.id, 1)) found = true;
      }
    };
    const lanes = [];
    for (let i = 0; i < Math.max(1, Math.min(concurrency, list.length)); i += 1) lanes.push(lane());
    await Promise.all(lanes);
    return found;
  }

  // One sweep at a time; a caller that arrives meanwhile with the same plan gets
  // the same answer. One with another plan waits its turn: a clean check of the
  // AI tabs says nothing about the rest.
  function sweep(plan) {
    const key = JSON.stringify(plan ?? null);
    if (running) return runningFor === key ? running : running.then(() => sweep(plan));
    runningFor = key;
    const work = run(plan);
    const timeout = new Promise((resolve) => {
      const timer = setTimer(() => resolve({ ok: false, reason: 'deadline', counts: {} }), deadlineMs);
      try { timer?.unref?.(); } catch { /* not a Node timer */ }
      work.finally(() => clearTimer(timer)).catch(() => {});
    });
    running = Promise.race([work.catch(() => ({ ok: false, reason: 'error', counts: {} })), timeout])
      .then((result) => {
        running = null;
        try { log(result); } catch { /* a log line is never an error */ }
        return result;
      });
    return running;
  }

  // Ping the tabs remembered as silent after a reload, once each, and forget one
  // that answers or has closed. It never changes what the extension says: a
  // silent page cannot be told apart from a page the browser will not script
  // (above), so this only keeps the list honest and cheap. It never reloads.
  async function recheck() {
    const known = await silentSet();
    const checked = known.size;
    if (checked === 0) return { checked: 0, answered: 0, closed: 0 };
    let answered = 0;
    let closed = 0;
    for (const id of [...known]) {
      if (await alive(id, 1)) { known.delete(id); answered += 1; continue; }
      let tab = null;
      try { tab = await getTab(id); } catch { tab = null; }
      if (!tab && await isGone(id)) { known.delete(id); closed += 1; }
    }
    if (answered > 0 || closed > 0) await remember();
    return { checked, answered, closed };
  }

  return { sweep, recheck };
}
