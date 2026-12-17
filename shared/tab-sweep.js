// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// The tab sweep: "does every open tab that should have our page script have
// one?" It runs when the background worker starts, before the extension says
// it is live with private windows allowed (shared/extension-live.js).
//
// WHY. A browser puts an extension's content scripts into a page only when the
// page LOADS. A tab that was already open when the extension arrived (a fresh
// profile before the force-install finished, an update that orphaned the old
// scripts, a private window opened before "Allow in Incognito" was ticked) has
// no page script. Its fetch, XHR and WebSocket are untouched, so a prompt
// typed there leaves unscreened. On a team-locked PC the Locke proxy hands a
// browser's AI traffic to this extension once the extension says it is live
// and allowed in private windows, so at that moment such a tab is a hole
// (review finding R14-1).
//
// WHAT IT DOES. For every open tab (every window, private ones included when
// the extension is allowed there):
//   - a tab on a page we do not screen (not http/https, a Sonomos site, a site
//     the user or an admin switched off) is left alone;
//   - a tab with no document yet (discarded, "unloaded") is left alone: it has
//     nothing to protect, and it loads fresh, with our scripts, when it wakes;
//   - a tab still loading is waited for, a little;
//   - the top frame is pinged with this run's id. A live script from this very
//     extension answers with the same id: nothing to do;
//   - a tab that does not answer is RELOADED, once, and pinged again. (We do
//     not inject: a page that is already running has run its own scripts and
//     may hold the untouched `fetch`, so only a new load puts our script
//     first.)
// Only when every such tab ended up with a live script does the sweep say so.
//
// FAIL CLOSED. The sweep reports `ok: false` (and the extension then reports
// `private_allowed: false`, so the proxy keeps screening the browser itself)
// when it could not list the tabs, when it could not read any tab's address,
// when a reload failed, when a tab was still silent after its reload, when a
// tab was still loading after the wait, or when it ran out of time. A tab that
// stayed silent after a reload is remembered by id and address and is not
// reloaded again; it keeps the sweep "not ok" until it navigates or closes.
// That is the price of a page the browser will not run scripts in (a PDF
// viewer, a store page): AI sites then go through the proxy's own screening
// instead of being handed to the extension.
//
// WHAT IT DOES NOT DO.
//   - Frames. Only the top frame of each tab is pinged. A screened site inside
//     an iframe of a page that was already open is not checked, and the
//     extension has no way to list frames without another permission.
//   - History. A page frozen in the browser's back/forward cache before the
//     extension arrived comes back without our script when the member goes
//     Back to it. The worker cannot see those pages.
//   - Tabs the extension cannot see: a private window the extension is not
//     allowed in (then the extension says `private_allowed: false` anyway).
//
// The address of a tab is read only to decide whether to reload it. It is not
// stored, logged or sent anywhere.
//
// Everything outside the logic (the tab list, the ping, the reload, the clock,
// the scope rule) is injected, so tests drive it without a browser.

import {
  hostMatches,
  TAB_SWEEP_CONCURRENCY,
  TAB_SWEEP_DEADLINE_MS,
  TAB_SWEEP_LOAD_WAIT_MS,
  TAB_SWEEP_PING_GAP_MS,
  TAB_SWEEP_PING_TRIES
} from './constants.js';

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// "Is this page one the shim screens?" The same rule the shim applies
// (content/shim.js isScreenedHost): every http(s) page is screened except
// Sonomos's own sites, a site the Locke app switched off for this browser
// (`disabledHosts`), and a provider an organisation's policy took out of the
// list (`allowedProviders`, which is empty for "no restriction"). `providers`
// is the catalog's host -> provider id map; a host it cannot place stays in
// scope, as in the shim.
export function buildScope({ disabledHosts = [], allowedProviders = [], providers = {} } = {}) {
  const disabled = Array.isArray(disabledHosts) ? disabledHosts.filter((h) => typeof h === 'string') : [];
  const allowed = Array.isArray(allowedProviders) && allowedProviders.length > 0 ? allowedProviders : null;
  const known = Object.entries(providers || {});
  const providerOf = (host) => {
    let best = null;
    for (const [entry, id] of known) {
      if (host === entry || host.endsWith(`.${entry}`)) {
        if (!best || entry.length > best.entry.length) best = { entry, id };
      }
    }
    return best ? best.id : null;
  };
  return (url) => {
    let parsed;
    try { parsed = new URL(String(url)); } catch { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.replace(/\.+$/, '').toLowerCase();
    if (host === '') return false;
    if (host === 'sonomos.ai' || host.endsWith('.sonomos.ai')) return false;
    if (disabled.some((entry) => hostMatches(entry, host))) return false;
    if (allowed) {
      const id = providerOf(host);
      if (id !== null && !allowed.includes(id)) return false;
    }
    return true;
  };
}

export function createTabSweep({
  runId,                 // string: this worker start's id, echoed by live scripts
  listTabs,              // async () => [{ id, url, pendingUrl, status, discarded }]; throws if it cannot
  getTab,                // async (id) => the same shape, or null when the tab is gone
  readScope,             // async () => (url: string) => boolean ("is this page screened?")
  ping,                  // async (id) => the reply, or throws when nothing answers
  reload,                // async (id) => void; throws when the reload fails
  sleep = sleepDefault,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  deadlineMs = TAB_SWEEP_DEADLINE_MS,
  loadWaitMs = TAB_SWEEP_LOAD_WAIT_MS,
  pingTries = TAB_SWEEP_PING_TRIES,
  pingGapMs = TAB_SWEEP_PING_GAP_MS,
  concurrency = TAB_SWEEP_CONCURRENCY,
  log = () => {}
}) {
  // Tabs reloaded once that still did not answer: id -> address at the time.
  const stuck = new Map();
  let running = null;

  const parse = (url) => {
    try { return new URL(String(url)); } catch { return null; }
  };

  // Did a live script from THIS run answer? A reply that is not exactly ours
  // (no reply, someone else's id, a stale one) is "no".
  async function alive(id) {
    for (let i = 0; i < pingTries; i += 1) {
      try {
        const reply = await ping(id);
        if (reply && reply.ok === true && reply.run === runId) return true;
      } catch { /* nobody there (yet) */ }
      if (i + 1 < pingTries) await sleep(pingGapMs);
    }
    return false;
  }

  // Is this tab really closed? `getTab` saying "no such tab" is not enough: a
  // browser can list a tab it will not let us get or reload (a window the
  // extension API does not reach), and treating that as "closed" would wave an
  // unhooked tab through. It is gone only if a fresh listing no longer has it.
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

  // Wait for a loading tab: 'complete', 'gone' or 'timeout'.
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

  // One tab -> one outcome word.
  async function check(tab, inScope) {
    const first = tab.url || tab.pendingUrl;
    if (!first) return 'no-address';
    const parsedFirst = parse(first);
    if (!parsedFirst || (parsedFirst.protocol !== 'http:' && parsedFirst.protocol !== 'https:')) return 'not-web';
    if (!inScope(first)) return 'not-screened';
    if (tab.discarded === true || tab.status === 'unloaded') return 'discarded';

    let current = tab;
    if (tab.status === 'loading') {
      const settled = await settle(tab.id);
      if (settled === 'gone') return 'gone';
      if (settled === 'unreachable') return 'reload-failed';
      if (settled === 'timeout') return 'still-loading';
      let fresh = null;
      try { fresh = await getTab(tab.id); } catch { fresh = null; }
      if (!fresh) return (await isGone(tab.id)) ? 'gone' : 'reload-failed';
      current = fresh;
      const address = current.url || current.pendingUrl;
      const parsed = address ? parse(address) : null;
      if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return 'not-web';
      if (!inScope(address)) return 'not-screened';
      if (current.discarded === true || current.status === 'unloaded') return 'discarded';
    }
    const address = current.url || current.pendingUrl;

    if (await alive(tab.id)) { stuck.delete(tab.id); return 'alive'; }
    if (stuck.get(tab.id) === address) return 'still-silent';

    try {
      await reload(tab.id);
    } catch {
      // A tab that closed while we looked at it is not a failure; one the
      // browser still lists but will not reload is.
      return (await isGone(tab.id)) ? 'gone' : 'reload-failed';
    }
    const settled = await settle(tab.id);
    if (settled === 'gone') return 'gone';
    if (settled === 'unreachable') return 'reload-failed';
    if (settled === 'timeout') return 'still-loading';
    if (await alive(tab.id)) { stuck.delete(tab.id); return 'reloaded'; }
    let after = null;
    try { after = await getTab(tab.id); } catch { after = null; }
    if (!after) return (await isGone(tab.id)) ? 'gone' : 'reload-failed';
    stuck.set(tab.id, after.url || after.pendingUrl || address);
    return 'still-silent';
  }

  async function run() {
    const counts = {
      alive: 0, reloaded: 0, discarded: 0, 'not-screened': 0, 'not-web': 0, 'no-address': 0, gone: 0,
      'still-loading': 0, 'still-silent': 0, 'reload-failed': 0
    };
    let tabs;
    try {
      tabs = await listTabs();
    } catch {
      return { ok: false, reason: 'cannot-list-tabs', counts };
    }
    if (!Array.isArray(tabs)) return { ok: false, reason: 'cannot-list-tabs', counts };

    // A browser that withholds tab addresses (no permission to read them)
    // returns tabs with none. That is not "nothing to do"; it is "cannot see".
    const withAddress = tabs.filter((t) => t && (t.url || t.pendingUrl));
    if (tabs.length > 0 && withAddress.length === 0) {
      return { ok: false, reason: 'cannot-read-tab-addresses', counts };
    }

    let inScope;
    try {
      inScope = await readScope();
    } catch {
      // The scope could not be read: treat every web page as screened, which
      // can cost a needless reload but never a missed one.
      inScope = (url) => {
        const parsed = parse(url);
        return !!parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
      };
    }

    const live = new Set(tabs.filter((t) => t && t.id !== undefined).map((t) => t.id));
    for (const id of [...stuck.keys()]) if (!live.has(id)) stuck.delete(id);

    const queue = tabs.filter((t) => t && t.id !== undefined && t.id !== null);
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const tab = queue[next]; next += 1;
        let outcome;
        try { outcome = await check(tab, inScope); } catch { outcome = 'reload-failed'; }
        counts[outcome] += 1;
      }
    };
    const lanes = [];
    for (let i = 0; i < Math.max(1, Math.min(concurrency, queue.length)); i += 1) lanes.push(worker());
    await Promise.all(lanes);

    const bad = counts['still-loading'] + counts['still-silent'] + counts['reload-failed'];
    return {
      ok: bad === 0,
      reason: bad === 0 ? 'done' : (counts['reload-failed'] > 0 ? 'reload-failed' : (counts['still-silent'] > 0 ? 'still-silent' : 'still-loading')),
      counts
    };
  }

  // One sweep at a time; a caller that arrives meanwhile gets the same answer.
  function sweep() {
    if (running) return running;
    const work = run();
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

  return { sweep };
}
