// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createTabPlanner, planFor, afterClean } from '../shared/tab-plan.js';

// Which tabs does the sweep look at, and when? Only on a PC the Locke helper
// says is team-locked (the ack's `team_locked: true`), and decided from what
// changed, never from an address (shared/tab-plan.js):
//   1. the lock newly seen (first install on a locked PC included) -> every tab
//      the extension can see, at that ack, even if private windows are not allowed yet
//   2. private windows newly allowed                                -> private tabs only
//   3. anything else (browser start, update, wake, manual reload)   -> none
// Not locked, no ack, an older Locke: nothing is swept, nothing is reloaded.

function makePlanner({ stored, sweepOk = true, readThrows = false, writeThrows = false } = {}) {
  const state = { record: stored, writes: [], sweeps: [], rechecks: 0 };
  const planner = createTabPlanner({
    readRecord: async () => { if (readThrows) throw new Error('storage unreadable'); return state.record; },
    writeRecord: async (r) => { if (writeThrows) throw new Error('quota'); state.writes.push(r); state.record = r; },
    sweep: async (plan) => { state.sweeps.push(plan); return typeof sweepOk === 'function' ? sweepOk(plan) : { ok: sweepOk, reason: sweepOk ? 'done' : 'still-loading', counts: {} }; },
    recheck: async () => { state.rechecks += 1; }
  });
  return { planner, state };
}

const REC = (over = {}) => ({ v: 2, lockSeen: true, privateSeen: true, ...over });
const LOCKED = { teamLocked: true, privateAllowed: true };
const LOCKED_NO_PRIVATE = { teamLocked: true, privateAllowed: false };

// ── nothing happens unless the helper says the PC is locked ──

test('plan: not locked, an older Locke (no field) or no information: no sweep, ever, whatever is stored', async () => {
  for (const info of [{ teamLocked: false }, { teamLocked: null }, {}, undefined]) {
    for (const stored of [undefined, REC({ lockSeen: null, privateSeen: null }), REC({ lockSeen: false, privateSeen: false })]) {
      const { planner, state } = makePlanner({ stored });
      assert.equal(await planner.gate(info), true, `ack ${JSON.stringify(info)}`);
      assert.deepEqual(state.sweeps, [], `no sweep for ${JSON.stringify(info)}`);
      assert.equal(state.rechecks, 0);
    }
  }
});

test('plan: an ack that says "not locked" is remembered, so a lock that appears later is a change; an older Locke records nothing', async () => {
  const { planner, state } = makePlanner({ stored: REC({ lockSeen: true }) });
  await planner.gate({ teamLocked: false });
  assert.equal(state.record.lockSeen, false);
  const writes = state.writes.length;
  await planner.gate({ teamLocked: false });
  assert.equal(state.writes.length, writes, 'written once');
  const old = makePlanner({ stored: REC({ lockSeen: true }) });
  await old.planner.gate({ teamLocked: null });
  assert.deepEqual(old.state.writes, [], 'no information: nothing changes');
});

// ── trigger 1: the lock newly seen (this is also the first install on a locked PC) ──

test('plan: the first ack that says "locked" sweeps EVERY tab, once, and then no more', async () => {
  const { planner, state } = makePlanner({});
  assert.equal(await planner.gate(LOCKED), true);
  assert.deepEqual(state.sweeps, [{ allTabs: true, privateTabs: false }]);
  assert.deepEqual(state.record, { v: 2, lockSeen: true, privateSeen: true }, 'settled is written only after a clean sweep');
  assert.equal(await planner.gate(LOCKED), true);
  assert.equal(state.sweeps.length, 1, 'the next ask does not sweep again');
  assert.equal(state.rechecks, 1, 'it only re-pings the tabs remembered as silent');
});

test('plan: the lock newly seen sweeps every VISIBLE tab even while private windows are not allowed (so it is settled before they ever are)', async () => {
  const { planner, state } = makePlanner({ stored: REC({ lockSeen: null, privateSeen: false }) });
  assert.equal(await planner.gate(LOCKED_NO_PRIVATE), true);
  assert.deepEqual(state.sweeps, [{ allTabs: true, privateTabs: false }]);
  assert.deepEqual(state.record, { v: 2, lockSeen: true, privateSeen: false }, 'the private answer is left as it was');
  // Later, private windows are allowed: the PRIVATE tabs only.
  const next = makePlanner({ stored: state.record });
  await next.planner.gate(LOCKED);
  assert.deepEqual(next.state.sweeps, [{ allTabs: false, privateTabs: true }]);
  // Settled and still not allowed: nothing.
  const quiet = makePlanner({ stored: REC({ privateSeen: false }) });
  await quiet.planner.gate(LOCKED_NO_PRIVATE);
  assert.deepEqual(quiet.state.sweeps, []);
});

test('plan: a lock that was not seen, then appears (a PC locked after the install), sweeps every tab', async () => {
  const { planner, state } = makePlanner({ stored: REC({ lockSeen: false }) });
  await planner.gate(LOCKED);
  assert.deepEqual(state.sweeps, [{ allTabs: true, privateTabs: false }]);
});

test('plan: an unlock then a lock again is a new lock: every tab again', async () => {
  const { planner, state } = makePlanner({ stored: REC() });
  await planner.gate(LOCKED);
  assert.deepEqual(state.sweeps, [], 'locked and settled: nothing');
  await planner.gate({ teamLocked: false });
  await planner.gate(LOCKED);
  assert.deepEqual(state.sweeps, [{ allTabs: true, privateTabs: false }]);
});

test('plan: a sweep that does not end clean is owed again on the next ack, across starts', async () => {
  const first = makePlanner({ sweepOk: false });
  assert.equal(await first.planner.gate(LOCKED), false, 'not finished: not allowed');
  assert.equal(first.state.record.lockSeen, null, 'still owed in storage');
  const second = makePlanner({ stored: first.state.record });
  assert.equal(await second.planner.gate(LOCKED), true);
  assert.deepEqual(second.state.sweeps, [{ allTabs: true, privateTabs: false }]);
  assert.deepEqual(second.state.record, { v: 2, lockSeen: true, privateSeen: true });
});

// ── trigger 2: private windows newly allowed ──

test('plan: locked, settled, private windows newly allowed (the record said not allowed): the PRIVATE tabs only', async () => {
  const { planner, state } = makePlanner({ stored: REC({ privateSeen: false }) });
  assert.equal(await planner.gate(LOCKED), true);
  assert.deepEqual(state.sweeps, [{ allTabs: false, privateTabs: true }]);
  assert.equal(state.record.privateSeen, true);
});

test('plan: a private answer never recorded counts as "newly allowed" (one reload of each silent private tab at most)', async () => {
  const { planner, state } = makePlanner({ stored: REC({ privateSeen: null }) });
  await planner.gate(LOCKED);
  assert.deepEqual(state.sweeps, [{ allTabs: false, privateTabs: true }]);
});

test('plan: after a clean private sweep a later start finds nothing to do, and a new "not allowed" answer rearms it', async () => {
  const a = makePlanner({ stored: REC({ privateSeen: false }) });
  await a.planner.gate(LOCKED);
  const b = makePlanner({ stored: a.state.record });
  await b.planner.gate(LOCKED);
  assert.deepEqual(b.state.sweeps, [], 'allowed both times: no sweep');
  await b.planner.observePrivate(false);
  assert.equal(b.state.record.privateSeen, false);
  const c = makePlanner({ stored: b.state.record });
  await c.planner.gate(LOCKED);
  assert.deepEqual(c.state.sweeps, [{ allTabs: false, privateTabs: true }], 'turned back on: private tabs again');
});

test('plan: observePrivate only records "not allowed", once; true and unreadable answers change nothing', async () => {
  const { planner, state } = makePlanner({ stored: REC() });
  await planner.observePrivate(true);
  await planner.observePrivate(null);
  assert.deepEqual(state.writes, []);
  await planner.observePrivate(false);
  await planner.observePrivate(false);
  assert.equal(state.writes.length, 1);
  assert.equal(state.record.privateSeen, false);
});

// ── trigger 3: everything else ──

test('plan: an ordinary start (locked and settled, private windows unchanged) sweeps nothing and reloads nothing', async () => {
  const { planner, state } = makePlanner({ stored: REC() });
  for (let i = 0; i < 5; i += 1) assert.equal(await planner.gate(LOCKED), true);
  assert.deepEqual(state.sweeps, []);
  assert.equal(state.rechecks, 5, 'only the re-ping of remembered silent tabs');
});

// ── before any ack ──

test('plan: nothingOwed says yes only when no sweep could be owed if the PC turns out to be locked', async () => {
  assert.equal(await makePlanner({ stored: REC() }).planner.nothingOwed(), true);
  assert.equal(await makePlanner({}).planner.nothingOwed(), false, 'nothing settled: a sweep may be owed');
  assert.equal(await makePlanner({ stored: REC({ lockSeen: false }) }).planner.nothingOwed(), false);
  assert.equal(await makePlanner({ stored: REC({ lockSeen: null }) }).planner.nothingOwed(), false);
  assert.equal(await makePlanner({ stored: REC({ privateSeen: false }) }).planner.nothingOwed(), false);
  assert.equal(await makePlanner({ readThrows: true }).planner.nothingOwed(), false, 'unreadable: not nothing');
});

// ── fail closed ──

test('plan: a record that is unreadable fails closed on a locked PC; a bad record counts as none', async () => {
  const bad = makePlanner({ readThrows: true });
  assert.equal(await bad.planner.gate(LOCKED), false, 'cannot read what is owed: not allowed');
  assert.deepEqual(bad.state.sweeps, []);
  for (const junk of ['x', 7, { v: 1, lockSeen: true, privateSeen: true }, { v: 2, lockSeen: 'yes', privateSeen: null }, { v: 2, lockSeen: true }]) {
    const { planner, state } = makePlanner({ stored: junk });
    await planner.gate(LOCKED);
    assert.deepEqual(state.sweeps, [{ allTabs: true, privateTabs: false }], `${JSON.stringify(junk)} is treated as nothing settled`);
  }
});

test('plan: a record that cannot be written does not stop a clean answer, and the next start simply sweeps again', async () => {
  const { planner, state } = makePlanner({ stored: REC({ privateSeen: false }), writeThrows: true });
  assert.equal(await planner.gate(LOCKED), true);
  assert.deepEqual(state.sweeps, [{ allTabs: false, privateTabs: true }]);
  assert.equal(state.record.privateSeen, false, 'nothing was stored');
});

test('plan: planFor and afterClean', () => {
  assert.deepEqual(planFor(REC({ lockSeen: null }), true), { allTabs: true, privateTabs: false });
  assert.deepEqual(planFor(REC({ lockSeen: false, privateSeen: true }), true), { allTabs: true, privateTabs: false });
  assert.deepEqual(planFor(REC(), true), { allTabs: false, privateTabs: false });
  assert.deepEqual(planFor(REC({ privateSeen: false }), true), { allTabs: false, privateTabs: true });
  assert.deepEqual(planFor(REC({ privateSeen: false }), false), { allTabs: false, privateTabs: false });
  assert.deepEqual(planFor(REC({ lockSeen: null, privateSeen: false }), null), { allTabs: true, privateTabs: false }, 'the lock newly seen does not wait for private windows');
  assert.deepEqual(afterClean(REC({ privateSeen: false }), true), { v: 2, lockSeen: true, privateSeen: true });
  assert.deepEqual(afterClean(REC({ privateSeen: false }), false), { v: 2, lockSeen: true, privateSeen: false });
  assert.deepEqual(afterClean(REC({ lockSeen: null, privateSeen: null }), null), { v: 2, lockSeen: true, privateSeen: null });
});
