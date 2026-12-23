// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The real service worker, with a stub browser that has OPEN TABS and no `tabs`
// permission (a tab has an id, `incognito`, `status` and `discarded`; never an
// address), for the tab sweep wiring (R14-1, R15-2): nothing is swept or
// reloaded unless the Locke helper's ack says the PC is team-locked; then which
// tabs are swept depends only on what changed; nothing says
// `private_allowed: true` on a locked PC until the sweep for it has finished;
// and if it cannot finish clean the message says false.
//
// Each scenario is one browser start in its own process
// (tests/helpers/sweep-worker-run.mjs): the worker is a singleton per start.

const RUNNER = fileURLToPath(new URL('./helpers/sweep-worker-run.mjs', import.meta.url));

function startWorker(options) {
  const out = execFileSync(process.execPath, [RUNNER, JSON.stringify({
    ...options,
    reloadThrows: [...(options.reloadThrows || [])],
    pageCannotRunScripts: [...(options.pageCannotRunScripts || [])],
    reloadNeverHappens: [...(options.reloadNeverHappens || [])]
  })], { encoding: 'utf8', timeout: 40_000 });
  return JSON.parse(out);
}

const PLAN_KEY = 'tabSweepPlan';
const SETTLED = { v: 2, lockSeen: true, privateSeen: true };
const record = (over = {}) => ({ ...SETTLED, ...over });
const withRecord = (r) => ({ [PLAN_KEY]: r });
const reloads = (b) => b.events.filter((e) => e.startsWith('reload ')).map((e) => Number(e.slice(7)));
const lives = (b) => b.events.filter((e) => e.startsWith('live ')).map((e) => e === 'live private_allowed=true');
const neverTrue = (b) => lives(b).length > 0 && lives(b).every((v) => v === false);
const sweepEvents = (b) => b.events.filter((e) => e === 'tabs.query' || e.startsWith('ping ') || e.startsWith('reload '));

// ── a locked PC: private windows newly allowed (the R14-1 repro) ──

test('worker sweep: a private tab opened before private windows were allowed is reloaded, with its script, BEFORE the first true; no normal tab is touched', () => {
  const b = startWorker({
    storage: withRecord(record({ privateSeen: false })),
    tabs: [{ id: 1 }, { id: 2, incognito: true }, { id: 3, hook: true }, { id: 4, incognito: true, hook: true }]
  });
  assert.deepEqual(reloads(b), [2], 'only the private tab with no script');
  assert.deepEqual(lives(b), [false, true], 'false first, true after the sweep');
  const trueAt = b.events.indexOf('live private_allowed=true');
  assert.ok(trueAt > b.events.indexOf('reload 2'), `the true comes after the reload: ${b.events.join(' | ')}`);
  assert.equal(b.model.find((t) => t.id === 2).hook, true, 'and by then it has its script');
  assert.deepEqual([...new Set(b.pings.map((p) => p.id))].sort(), [2, 4], 'normal tabs are not even pinged');
  assert.deepEqual(b.store.local[PLAN_KEY], record(), 'settled, written down');
});

test('worker sweep: with several normal tabs open, newly allowing private windows reloads NO normal tab', () => {
  const normals = Array.from({ length: 6 }, (_, i) => ({ id: 10 + i }));
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [...normals, { id: 99, incognito: true }] });
  assert.deepEqual(reloads(b), [99]);
});

test('worker sweep: nothing is swept before the port is open, the first message says false, and the sweep starts only after the ack', () => {
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [{ id: 2, incognito: true }] });
  const first = b.events.findIndex((e) => e.startsWith('live '));
  assert.equal(b.events[first], 'live private_allowed=false');
  assert.ok(b.events.indexOf('connectNative') >= 0 && b.events.indexOf('connectNative') < first, 'the port opened first');
  assert.ok(sweepEvents(b).length > 0);
  assert.ok(b.events.indexOf('tabs.query') > first, 'no tab is looked at before the first message went out');
});

test('worker sweep: the ping is a message to the TOP frame with a run id, and carries nothing else', () => {
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [{ id: 1, incognito: true, hook: true }, { id: 2, incognito: true, hook: true }] });
  assert.equal(b.pings.length, 2);
  const runs = new Set(b.pings.map((p) => p.message.run));
  assert.equal(runs.size, 1, 'one id for the whole start');
  const [run] = runs;
  assert.match(run, /^[0-9a-f]{24}$/);
  for (const p of b.pings) {
    assert.deepEqual(p.message, { type: 'liveTabPing', run });
    assert.deepEqual(p.options, { frameId: 0 });
  }
});

test('worker sweep: a script that is alive answers a worker that started LATER, so an ordinary wake reloads nothing (idle worker restart)', () => {
  const first = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [{ id: 2, incognito: true }] });
  assert.deepEqual(reloads(first), [2]);
  // The service worker slept and woke (a new run id), with the record the first start wrote.
  const wake = startWorker({ storage: first.store.local, tabs: [{ id: 2, incognito: true, hook: true }, { id: 5, hook: true }] });
  assert.deepEqual(reloads(wake), []);
  assert.deepEqual(wake.pings, [], 'no tab is even pinged');
  assert.ok(!wake.events.includes('tabs.query'), 'the tab list is not even asked for');
  assert.deepEqual(lives(wake), [true], 'one message, true at once: nothing was owed');
});

test('worker sweep: tabs.query is called with no filter, so every window is covered when private windows are allowed', () => {
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [{ id: 1, incognito: true, hook: true }] });
  assert.deepEqual(b.queries, [{}]);
});

// ── a locked PC: the lock newly seen (this is also the first install) ──

test('worker sweep: the first ack that says "locked" (nothing stored: a first install) sweeps EVERY tab, before the first true', () => {
  const b = startWorker({ tabs: [{ id: 1 }, { id: 2, incognito: true }, { id: 3, hook: true }, { id: 4, discarded: true }] });
  assert.deepEqual(reloads(b).sort(), [1, 2]);
  assert.deepEqual(lives(b), [false, true]);
  assert.ok(b.events.indexOf('live private_allowed=true') > Math.max(b.events.indexOf('reload 1'), b.events.indexOf('reload 2')));
  assert.ok(!b.events.includes('reload 3'), 'a tab that answers is left alone');
  assert.ok(!b.events.includes('reload 4'), 'a discarded tab is left alone');
  assert.deepEqual(b.store.local[PLAN_KEY], record());
});

test('worker sweep: a lock that was not locked before (stored lockSeen false) sweeps every tab', () => {
  const b = startWorker({ storage: withRecord(record({ lockSeen: false })), tabs: [{ id: 1 }, { id: 2, incognito: true }] });
  assert.deepEqual(reloads(b).sort(), [1, 2]);
});

// ── nothing happens unless the helper says the PC is locked ──

test('worker sweep: a PC that is NOT locked reloads nothing and lists no tab, with private windows allowed and nothing settled', () => {
  const b = startWorker({ lock: false, tabs: [{ id: 1 }, { id: 2, incognito: true }] });
  assert.deepEqual(reloads(b), []);
  assert.deepEqual(sweepEvents(b), [], 'not even a tab list');
  assert.deepEqual(lives(b), [false, true], 'and the message is truthful: the browser says allowed');
  assert.equal(b.store.local[PLAN_KEY].lockSeen, false, 'and it is remembered, so a later lock is a change');
});

test('worker sweep: an older Locke whose ack has no team_locked field reloads nothing; the message is the browser\'s answer', () => {
  const b = startWorker({ lock: null, tabs: [{ id: 1 }, { id: 2, incognito: true }] });
  assert.deepEqual(sweepEvents(b), []);
  assert.deepEqual(lives(b), [false, true]);
});

test('worker sweep: a helper that never acks: no sweep, no reload', () => {
  const b = startWorker({ lock: 'none', tabs: [{ id: 1 }, { id: 2, incognito: true }] });
  assert.deepEqual(sweepEvents(b), []);
  assert.deepEqual(lives(b), [false]);
});

test('worker sweep: no Locke installed at all (no native host): no message, no sweep, no reload', () => {
  const b = startWorker({ noHost: true, tabs: [{ id: 1 }, { id: 2, incognito: true }] });
  assert.deepEqual(sweepEvents(b), []);
  assert.deepEqual(lives(b), []);
});

test('worker sweep: a locked PC with private windows not allowed: no sweep, the message says false, and "not allowed" is recorded', () => {
  const b = startWorker({ storage: withRecord(record()), tabs: [{ id: 1 }], incognito: false });
  assert.deepEqual(lives(b), [false]);
  assert.deepEqual(sweepEvents(b), []);
  assert.equal(b.store.local[PLAN_KEY].privateSeen, false);
});

test('worker sweep: a first locked start with private windows NOT allowed sweeps the visible tabs (the lock is newly seen), says false, and leaves the private answer owed', () => {
  const b = startWorker({ incognito: false, tabs: [{ id: 1 }, { id: 2, hook: true }] });
  assert.ok(neverTrue(b), 'false only: private windows are not allowed');
  assert.deepEqual(reloads(b), [1]);
  assert.deepEqual(b.store.local[PLAN_KEY], { v: 2, lockSeen: true, privateSeen: false });
});

// ── every other start ──

test('worker sweep: browser start, update, wake or manual reload on a locked, settled PC reloads and pings nothing', () => {
  for (let i = 0; i < 3; i += 1) {
    const b = startWorker({ storage: withRecord(record()), tabs: [{ id: 1 }, { id: 2 }, { id: 3, incognito: true }] });
    assert.deepEqual(reloads(b), []);
    assert.deepEqual(b.pings, []);
    assert.deepEqual(lives(b), [true]);
  }
});

// ── fail closed ──

test('worker sweep: tabs that cannot be listed -> false, never true, and the owed sweep is not marked done', () => {
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [{ id: 1, incognito: true }], queryThrows: true });
  assert.ok(neverTrue(b), 'every message says false, none says true');
  assert.deepEqual(reloads(b), []);
  assert.equal(b.store.local[PLAN_KEY].privateSeen, false, 'planned again on the next ack');
});

test('worker sweep: a reload that fails -> false', () => {
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [{ id: 1, incognito: true }], reloadThrows: [1] });
  assert.ok(neverTrue(b), 'every message says false, none says true');
});

test('worker sweep: a reload that is asked for and never happens (a prompt answered No) -> false', () => {
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), settleMs: 4500, tabs: [{ id: 1, incognito: true }], reloadNeverHappens: [1] });
  assert.ok(neverTrue(b), 'every message says false, none says true');
  assert.equal(reloads(b).length, 1);
  assert.equal(b.store.local[PLAN_KEY].privateSeen, false, 'still owed');
  assert.ok(b.store.session.tabSweepSilent.declined['1'] > 0, 'and the reload is written down in session storage, so no later start asks again');
});

test('worker sweep: a page still silent after its reload is accepted ONLY because another tab shows scripts run; it is remembered for the session and never reloaded again', () => {
  const first = startWorker({
    storage: withRecord(record({ privateSeen: false })),
    tabs: [{ id: 1, incognito: true }, { id: 2, incognito: true }], pageCannotRunScripts: [1]
  });
  assert.deepEqual(lives(first), [false, true]);
  assert.deepEqual(reloads(first).sort(), [1, 2]);
  assert.deepEqual(first.store.session.tabSweepSilent.silent, [1], 'the silent one is remembered by id, in session storage');
  // A later start in the same browser session re-pings it (it does not reload it) and keeps the answer.
  const later = startWorker({
    storage: first.store.local, session: first.store.session, beat: true,
    tabs: [{ id: 1, incognito: true }, { id: 2, incognito: true, hook: true }]
  });
  assert.deepEqual(reloads(later), []);
  assert.deepEqual(later.pings.map((p) => p.id), [1, 1], 'only the remembered tab is re-pinged: once after the ack, once on the beat');
  assert.deepEqual(lives(later), [true, true]);
  // Even when the record says a sweep is owed again (private windows toggled), it is not reloaded a second time.
  const again = startWorker({
    storage: withRecord(record({ privateSeen: false })), session: first.store.session,
    tabs: [{ id: 1, incognito: true }, { id: 2, incognito: true, hook: true }]
  });
  assert.deepEqual(reloads(again), [], 'one reload per tab id per browser session');
  assert.deepEqual(lives(again), [false, true]);
  // If it later answers, it is forgotten.
  const answered = startWorker({
    storage: first.store.local, session: first.store.session,
    beat: true,
    tabs: [{ id: 1, incognito: true, hook: true }, { id: 2, incognito: true, hook: true }]
  });
  assert.deepEqual(answered.store.session.tabSweepSilent.silent, []);
});

test('worker sweep: silent tabs and NOTHING showing scripts run anywhere -> false (a browser that runs our scripts nowhere is not "allowed")', () => {
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [{ id: 1, incognito: true }], pageCannotRunScripts: [1] });
  assert.ok(neverTrue(b), 'every message says false, none says true');
  assert.equal(reloads(b).length, 1);
});

// ── what the sweep never does ──

test('worker sweep: tabs.onUpdated is listened to only while a sweep runs (a standing listener would wake the worker on every navigation)', () => {
  const b = startWorker({ storage: withRecord(record({ privateSeen: false })), tabs: [{ id: 1, incognito: true }] });
  assert.equal(b.events.filter((e) => e === 'onUpdated+').length, b.events.filter((e) => e === 'onUpdated-').length);
  assert.equal(b.listeners, 0);
  const ordinary = startWorker({ storage: withRecord(record()), tabs: [{ id: 1 }] });
  assert.ok(!ordinary.events.includes('onUpdated+'), 'an ordinary start never listens');
});

test('worker sweep: the diagnostics line carries counts and a reason, never a tab id', () => {
  const b = startWorker({
    storage: withRecord(record({ privateSeen: false })), settleMs: 4500,
    tabs: [{ id: 4242, incognito: true }], reloadNeverHappens: [4242]
  });
  assert.ok(neverTrue(b), 'every message says false, none says true');
  const mine = b.lines.filter((l) => l.includes('tab-sweep'));
  assert.ok(mine.length >= 1, 'the failed sweep says so');
  for (const l of b.lines) assert.equal(l.includes('4242'), false, 'no tab id in any diagnostic');
});
