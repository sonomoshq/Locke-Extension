// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// WHICH tabs does the team-lock sweep (shared/tab-sweep.js) look at, and WHEN?
// (shared/ai-tabs.js decides the other one: open AI tabs, on every PC.) Decided
// from what the Locke helper says and what was settled before, never from a
// tab's address.
//
// NOTHING HERE HAPPENS ON A PC THAT IS NOT TEAM-LOCKED, or that has no Locke. The
// sweep runs only after the helper's ack says `team_locked: true`
// (shared/extension-live.js). No helper, no ack, `team_locked: false` or an
// older Locke whose ack has no such field: no sweep, no reload.
//
// On a locked PC the only tabs that can have NO page script at all are ones that
// were already open when the extension, or its access to them, arrived:
//
//   1. THE LOCK IS NEWLY SEEN: the stored last-known lock answer was false or
//      unknown, and the ack now says true. This covers the first install on a
//      locked PC (nothing was ever stored), a PC locked after the extension was
//      installed, and an install of this build onto a locked PC. Every tab was
//      open before the extension was handed the browser, so every tab the
//      extension can see is a candidate (private ones too, if it is allowed
//      there). This sweep runs at that ack even if private windows are not
//      allowed yet (the message says false then, and nothing is handed over),
//      so that it is settled before private windows are ever allowed.
//
//   2. PRIVATE WINDOWS NEWLY ALLOWED. The last known
//      `extension.isAllowedIncognitoAccess()` answer is kept in storage.local. A
//      start that finds it true while the record says false (or has never heard)
//      has a private window the extension could not see before, so its private
//      tabs, and only those, are candidates: their scripts are missing by
//      definition. No normal tab is touched. An answer never recorded counts as
//      "newly allowed" (it can only cost one reload of each private tab).
//
//   3. ANYTHING ELSE: browser start, an update, a service-worker wake, a manual
//      reload: no candidates, no reloads. A tab whose script was orphaned by an
//      extension reload or update already fails closed. Its page script keeps
//      running but its channel to the extension is dead, so every screened
//      request in it is blocked with "Locke was reloaded or updated after this
//      page was opened" until the tab is reloaded (content/content-script.js
//      DEAD_CHANNEL, content/shim.js `extension-reloaded`). Nothing can leave
//      through such a tab, so there is nothing to sweep.
//
// Only a silent tab is ever reloaded, and only once (shared/tab-sweep.js keeps
// "already reloaded" by tab id for the browser session).
//
// "Settled" is written down only when a sweep ends clean, so a start that could
// not finish (tabs could not be listed, a reload was refused, the deadline) is
// planned again on the next ack, and again, until it is. A start where private
// windows are not allowed does no sweep (the extension then says
// `private_allowed: false`, which hands nothing over) but still records the "not
// allowed" answer, so the later "allowed" is seen as a change. An ack that says
// the PC is NOT locked records that too, so a lock that appears later is a change.
//
// Everything outside the logic (storage, the sweep) is injected, so tests drive
// it without a browser.

const VERSION = 2;

const tri = (v) => v === true || v === false || v === null;
const validRecord = (r) => !!r && typeof r === 'object' && r.v === VERSION && tri(r.lockSeen) && tri(r.privateSeen);

// What the sweep should look at, given the record, on a PC the helper says is
// locked. `privateAllowed` is the browser's answer (true, false, or null when
// it could not be read).
export function planFor(record, privateAllowed) {
  const allTabs = record.lockSeen !== true;
  const privateTabs = !allTabs && privateAllowed === true && record.privateSeen !== true;
  return { allTabs, privateTabs };
}

// The record after a sweep ended clean on a locked PC.
export function afterClean(record, privateAllowed) {
  return {
    v: VERSION,
    lockSeen: true,
    privateSeen: privateAllowed === true ? true : record.privateSeen
  };
}

export function createTabPlanner({
  readRecord,        // async () => the stored record, or undefined/null when none; throws if unreadable
  writeRecord,       // async (record) => void
  sweep,             // async (plan) => { ok, reason, counts }
  recheck = async () => {}, // async () => void: re-ping tabs remembered as silent
  log = () => {}
}) {
  let current = null;       // the record this worker life works from
  let loading = null;       // the promise that fills it

  async function load() {
    const stored = await readRecord();
    if (validRecord(stored)) return stored;
    // Nothing stored (or something we do not understand): nothing is settled.
    const fresh = { v: VERSION, lockSeen: null, privateSeen: null };
    try { await writeRecord(fresh); } catch { /* the next start decides again, from the same facts */ }
    try { log({ event: 'first-start' }); } catch { /* a log line */ }
    return fresh;
  }

  // The record, read (and on a first start created) once per worker life. A
  // read that fails is not remembered: the next call tries again.
  function record() {
    if (current) return Promise.resolve(current);
    if (!loading) {
      loading = load().then((r) => { current = r; loading = null; return r; }, (e) => { loading = null; throw e; });
    }
    return loading;
  }

  async function save(next) {
    current = next;
    try { await writeRecord(next); } catch { /* a start that cannot save sweeps again next time */ }
  }

  // Before the first ack of a port, with private windows allowed: could a sweep
  // be owed if the PC turns out to be locked? True means no, so the message may
  // say the browser's answer at once.
  async function nothingOwed() {
    let rec;
    try { rec = await record(); } catch { return false; }
    const plan = planFor(rec, true);
    return !plan.allTabs && !plan.privateTabs;
  }

  // The gate for extension-live, asked after an ack. True only when nothing is
  // left to sweep or the sweep ended clean. `teamLocked` is what the ack said:
  // true, false, or null (no such field: an older Locke). `privateAllowed` is
  // the browser's answer.
  async function gate({ teamLocked, privateAllowed } = {}) {
    if (teamLocked === false) {
      // Not locked: nothing is swept. Remember it, so a lock that appears later
      // is seen as a change.
      let rec;
      try { rec = await record(); } catch { return true; }
      if (rec.lockSeen !== false) await save({ ...rec, lockSeen: false });
      return true;
    }
    if (teamLocked !== true) return true; // an older Locke: no lock information, nothing swept, nothing recorded

    let rec;
    try { rec = await record(); } catch { return false; }
    const plan = planFor(rec, privateAllowed);
    if (!plan.allTabs && !plan.privateTabs) {
      try { await recheck(); } catch { /* the list of silent tabs is housekeeping */ }
      return true;
    }
    const result = await sweep(plan);
    if (!result || result.ok !== true) return false;
    await save(afterClean(current || rec, privateAllowed));
    return true;
  }

  // Note an answer that is not "allowed" (so that the later "allowed" is a
  // change). Never waits for the sweep; safe to call on every read.
  async function observePrivate(value) {
    if (value !== false) return;
    let rec;
    try { rec = await record(); } catch { return; }
    if (rec.privateSeen === false) return;
    await save({ ...rec, privateSeen: false });
  }

  return { gate, nothingOwed, observePrivate, record };
}
