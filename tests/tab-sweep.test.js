// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { createTabSweep } from '../shared/tab-sweep.js';

// The tab sweep (shared/tab-sweep.js): the tabs the planner calls candidates
// must have a live page script from this extension load; a tab that does not
// answer is reloaded once, and the reload is checked to have really happened.
// No tab address is ever read. No browser here: a small model of tabs, where a
// reload makes a tab load again and gives it its script (unless the test says
// the page cannot run one, or never reloads at all).

const RUN = 'run-abc123';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const ALL = { allTabs: true, privateTabs: false };
const PRIVATE = { allTabs: false, privateTabs: true };

function makeBrowser(initial, { reloadGivesScript = (tab) => !tab.noScripts, pingGives = null, silent = [] } = {}) {
  const tabs = initial.map((t) => ({ status: 'complete', discarded: false, incognito: false, hook: false, ...t }));
  const events = [];
  const loads = new Map();           // id -> last time it was seen to start loading
  const saved = { silent: silent.slice(), declined: {} };
  const api = {
    tabs,
    events,
    saved,
    reloads: () => events.filter((e) => e.startsWith('reload')).map((e) => Number(e.split(' ')[1])),
    pings: () => events.filter((e) => e.startsWith('ping')),
    view: (t) => ({ id: t.id, incognito: t.incognito, status: t.status, discarded: t.discarded }),
    listThrows: false,
    reloadThrows: new Set(),
    reloadNeverHappens: new Set(),   // asked for, nothing happens (a "leave this page?" prompt answered No)
    inflight: 0,
    maxInflight: 0,
    listCalls: 0
  };
  api.deps = {
    runId: RUN,
    listTabs: async () => { api.listCalls += 1; if (api.listThrows) throw new Error('tabs api gone'); return tabs.map(api.view); },
    getTab: async (id) => { const t = tabs.find((x) => x.id === id); return t ? api.view(t) : null; },
    ping: async (id, run) => {
      events.push(`ping ${id}`);
      api.inflight += 1; api.maxInflight = Math.max(api.maxInflight, api.inflight);
      await tick();
      api.inflight -= 1;
      const t = tabs.find((x) => x.id === id);
      if (!t) throw new Error('No tab with id');
      if (pingGives) return pingGives(t);
      if (!t.hook) throw new Error('Could not establish connection. Receiving end does not exist.');
      return { ok: true, run };
    },
    reload: async (id) => {
      events.push(`reload ${id}`);
      if (api.reloadThrows.has(id)) throw new Error('Tabs cannot be edited right now');
      if (api.reloadNeverHappens.has(id)) return;
      const t = tabs.find((x) => x.id === id);
      loads.set(id, Date.now());
      t.status = 'loading';
      setImmediate(() => { t.status = 'complete'; t.hook = reloadGivesScript(t); });
    },
    watchLoads: () => ({
      saw: (id, since) => (loads.get(id) ?? 0) >= since,
      stop: () => { events.push('watch-stop'); }
    }),
    loadMemory: async () => ({ silent: saved.silent.slice(), declined: { ...saved.declined } }),
    saveMemory: async (m) => { saved.silent = m.silent.slice(); saved.declined = { ...m.declined }; },
    sleep: async () => { await tick(); },
    pingTries: 2,
    pingGapMs: 1,
    reloadSeenMs: 25
  };
  return api;
}

const TAB = (id, extra = {}) => ({ id, ...extra });

test('tab sweep: with no plan nothing is listed, pinged or reloaded, and the answer is clean', async () => {
  const b = makeBrowser([TAB(1), TAB(2, { incognito: true })]);
  for (const plan of [undefined, null, {}, { allTabs: false, privateTabs: false }]) {
    const result = await createTabSweep(b.deps).sweep(plan);
    assert.equal(result.ok, true);
    assert.equal(result.reason, 'nothing-to-do');
  }
  assert.equal(b.listCalls, 0, 'not even the tab list is asked for');
  assert.deepEqual(b.events, []);
});

test('tab sweep: a tab that already has a live script is left alone', async () => {
  const b = makeBrowser([TAB(1, { hook: true }), TAB(2, { hook: true })]);
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [], 'no reload for a tab that answers');
  assert.equal(result.counts.alive, 2);
});

test('tab sweep: a candidate with no script is pinged, reloaded once, seen to load, pinged again, and counted clean', async () => {
  const b = makeBrowser([TAB(7)]);
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [7]);
  const firstReload = b.events.indexOf('reload 7');
  assert.ok(b.events.slice(0, firstReload).every((e) => e === 'ping 7'), 'only pings before the reload');
  assert.ok(b.events.slice(firstReload + 1).includes('ping 7'), 'checked again after the reload');
  assert.equal(b.tabs[0].hook, true);
  assert.equal(result.counts.reloaded, 1);
  assert.equal(b.events.at(-1), 'watch-stop', 'the load watcher is always stopped');
});

test('tab sweep: any ok reply is alive, whatever run id comes back (a script answers every worker, however often it slept)', async () => {
  for (const reply of [{ ok: true, run: 'an-earlier-start' }, { ok: true }, { ok: true, run: RUN }]) {
    const b = makeBrowser([TAB(1, { hook: true })], { pingGives: () => reply });
    const result = await createTabSweep(b.deps).sweep(ALL);
    assert.equal(b.reloads().length, 0, `a reply of ${JSON.stringify(reply)} is alive: no reload`);
    assert.equal(result.ok, true);
  }
  // And what is not an answer is silence: it is reloaded, and (still silent) accepted without a loop.
  for (const reply of [{ ok: false, run: RUN }, null, 'ok', undefined, { run: RUN }]) {
    const b = makeBrowser([TAB(1, { hook: true })], { pingGives: () => reply });
    await createTabSweep(b.deps).sweep(ALL);
    assert.equal(b.reloads().length, 1, `a reply of ${JSON.stringify(reply)} does not count as alive`);
  }
});

test('tab sweep: a private-only plan looks at private tabs and never touches a normal one', async () => {
  const b = makeBrowser([TAB(1), TAB(2, { incognito: true }), TAB(3, { incognito: true, hook: true }), TAB(4, { hook: true })]);
  const result = await createTabSweep(b.deps).sweep(PRIVATE);
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [2], 'only the private tab with no script');
  const pinged = new Set(b.pings().map((e) => e.split(' ')[1]));
  assert.deepEqual([...pinged].sort(), ['2', '3'], 'normal tabs are not even pinged');
  assert.equal(result.counts.candidates, 2);
});

test('tab sweep: an all-tabs plan covers normal and private tabs', async () => {
  const b = makeBrowser([TAB(1), TAB(2, { incognito: true }), TAB(3, { hook: true })]);
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads().sort(), [1, 2]);
  assert.equal(result.counts.candidates, 3);
});

test('tab sweep: a discarded tab has nothing to protect and is left alone', async () => {
  const b = makeBrowser([TAB(9, { discarded: true }), TAB(10, { status: 'unloaded' })]);
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, true);
  assert.deepEqual(b.pings(), []);
  assert.deepEqual(b.reloads(), []);
  assert.equal(result.counts.discarded, 2);
});

test('tab sweep: a tab that is still loading is waited for, then judged', async () => {
  const b = makeBrowser([TAB(1, { status: 'loading', hook: true })]);
  let polls = 0;
  const getTab = b.deps.getTab;
  b.deps.getTab = async (id) => { polls += 1; if (polls === 3) b.tabs[0].status = 'complete'; return getTab(id); };
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [], 'it answered once loaded: no reload');
});

test('tab sweep: a tab that never finishes loading is not clean (it could not be judged)', async () => {
  const b = makeBrowser([TAB(1, { status: 'loading' })]);
  let t = 0;
  b.deps.now = () => (t += 5000);
  const result = await createTabSweep({ ...b.deps, loadWaitMs: 10_000 }).sweep(ALL);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'still-loading');
  assert.deepEqual(b.reloads(), []);
});

test('tab sweep: a reload that throws for a tab that is still open is not clean', async () => {
  const b = makeBrowser([TAB(1)]);
  b.reloadThrows.add(1);
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'reload-failed');
});

test('tab sweep: a tab that closes while it is being looked at is not a failure', async () => {
  const b = makeBrowser([TAB(1)]);
  b.deps.reload = async (id) => { b.events.push(`reload ${id}`); b.tabs.splice(0, 1); throw new Error('No tab with id'); };
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, true);
  assert.equal(result.counts.gone, 1);
});

test('tab sweep: a tab the browser lists but will not get or reload is NOT "gone": the sweep is not clean', async () => {
  // Seen in a real browser: tabs.query lists a tab that tabs.get and tabs.reload
  // refuse ("No tab with id"). Calling that "closed" would wave an unhooked tab through.
  const b = makeBrowser([TAB(1)]);
  b.deps.getTab = async () => null;
  b.deps.reload = async (id) => { b.events.push(`reload ${id}`); throw new Error(`No tab with id: ${id}.`); };
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'reload-failed');
  assert.deepEqual(b.reloads(), [1]);
});

test('tab sweep: a reload that is asked for and never happens (a prompt answered No) FAILS CLOSED and is not asked again at once', async () => {
  const b = makeBrowser([TAB(1)]);
  b.reloadNeverHappens.add(1);
  let t = 0;
  const deps = { ...b.deps, now: () => t };
  deps.sleep = async () => { t += 10; await tick(); };
  const sweep = createTabSweep(deps);
  const first = await sweep.sweep(ALL);
  assert.equal(first.ok, false);
  assert.equal(first.reason, 'reload-declined');
  assert.deepEqual(b.reloads(), [1]);
  // A retry a little later pings (the member may have reloaded it themselves) but does not ask again.
  t += 30_000;
  const second = await sweep.sweep(ALL);
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'reload-declined');
  assert.deepEqual(b.reloads(), [1], 'no second prompt inside the cool-down');
  // The member reloads it themselves: it answers, and the sweep is clean.
  b.tabs[0].hook = true;
  const third = await sweep.sweep(ALL);
  assert.equal(third.ok, true);
  assert.equal(third.counts.alive, 1);
  // After five minutes a still-silent declined tab is asked again.
  b.tabs[0].hook = false;
  b.reloadNeverHappens.delete(1);
  t += 400_000;
  const fourth = await sweep.sweep(ALL);
  assert.equal(fourth.ok, true, 'this time the reload happens and the script arrives');
  assert.deepEqual(b.reloads(), [1, 1]);
});

test('tab sweep: "already reloaded" survives a worker restart: a tab is never reloaded a second time by the next start', async () => {
  // Start 1: the page stays silent after its reload (another tab shows scripts run).
  const b = makeBrowser([TAB(1, { noScripts: true }), TAB(2, { hook: true })]);
  await createTabSweep(b.deps).sweep(ALL);
  assert.deepEqual(b.reloads(), [1]);
  // Start 2, 3, 4: new sweep objects (nothing in memory), the same session memory.
  for (let i = 0; i < 3; i += 1) await createTabSweep(b.deps).sweep(ALL);
  assert.deepEqual(b.reloads(), [1], 'one reload in total');
  // A reload that was asked for and never seen is written down before it is asked for,
  // so a worker that sleeps in the middle does not ask a second time.
  const c = makeBrowser([TAB(7)]);
  c.reloadNeverHappens.add(7);
  await createTabSweep(c.deps).sweep(ALL);
  assert.ok(String(7) in c.saved.declined, 'written down');
  const fresh = await createTabSweep({ ...c.deps, now: () => Date.now() + 1000 }).sweep(ALL);
  assert.equal(fresh.reason, 'reload-declined');
  assert.deepEqual(c.reloads(), [7], 'not asked again by the next start');
});

test('tab sweep: a tab still silent after its reload is accepted (a page the browser will not script), remembered, and never reloaded again', async () => {
  const b = makeBrowser([TAB(1, { noScripts: true }), TAB(2, { hook: true })]);
  const first = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(first.ok, true, 'cannot be told from a page the browser refuses to script: accepted');
  assert.equal(first.counts['silent-after-reload'], 1);
  assert.deepEqual(b.reloads(), [1]);
  assert.deepEqual(b.saved.silent, [1], 'its id is remembered for this browser session');
  // The next sweep (another start, a retry) remembers and does not reload it again.
  const second = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(second.ok, true);
  assert.equal(second.counts['known-silent'], 1);
  assert.deepEqual(b.reloads(), [1], 'no reload loop');
});

test('tab sweep: silent tabs are accepted only if SOME tab has shown that our scripts run; with no proof the sweep is not clean', async () => {
  // The only candidate is a page that stays silent after its reload, and nothing else answers:
  // it cannot be told from a browser that runs our scripts nowhere (site access set to "on click").
  const alone = makeBrowser([TAB(1, { noScripts: true })]);
  const result = await createTabSweep(alone.deps).sweep(ALL);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'no-script-seen');
  assert.deepEqual(alone.reloads(), [1]);
  // The retry pings it again but does not reload it (it is remembered), and is still not clean.
  const again = await createTabSweep(alone.deps).sweep(ALL);
  assert.equal(again.ok, false);
  assert.equal(again.counts['known-silent'], 1);
  assert.deepEqual(alone.reloads(), [1]);
  // A page that can be scripted loads and answers: now it is clean, with no further reload.
  alone.tabs.push({ id: 2, status: 'complete', discarded: false, incognito: false, hook: true });
  const fixed = await createTabSweep(alone.deps).sweep(ALL);
  assert.equal(fixed.ok, true);
  assert.deepEqual(alone.reloads(), [1]);
});

test('tab sweep: proof can come from a tab outside the plan (a private-only sweep whose private tab is the new-tab page)', async () => {
  const b = makeBrowser([TAB(1, { incognito: true, noScripts: true }), TAB(2, { hook: true })]);
  const result = await createTabSweep(b.deps).sweep(PRIVATE);
  assert.equal(result.ok, true, 'a normal tab answered, so the silent private tab is just a page that cannot run scripts');
  assert.deepEqual(b.reloads(), [1], 'and the normal tab was only pinged');
  const silentToo = makeBrowser([TAB(1, { incognito: true, noScripts: true }), TAB(2, { noScripts: true }), TAB(3, { discarded: true })]);
  const no = await createTabSweep(silentToo.deps).sweep(PRIVATE);
  assert.equal(no.ok, false, 'nothing answers anywhere');
  assert.equal(no.reason, 'no-script-seen');
  assert.deepEqual(silentToo.reloads(), [1], 'the tab outside the plan is never reloaded');
});

test('tab sweep: a remembered silent tab that later answers is forgotten', async () => {
  const b = makeBrowser([TAB(1, { hook: true })], { silent: [1] });
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.counts.alive, 1);
  assert.deepEqual(b.saved.silent, []);
});

test('tab sweep: remembered ids of tabs that are no longer open are dropped', async () => {
  const b = makeBrowser([TAB(1, { noScripts: true }), TAB(2, { hook: true })], { silent: [1, 99, 100] });
  await createTabSweep(b.deps).sweep(ALL);
  assert.deepEqual(b.saved.silent, [1], 'the two closed tabs are forgotten');
});

test('tab sweep: unreadable remembered ids are treated as none, never as a failure', async () => {
  const b = makeBrowser([TAB(1, { hook: true })]);
  b.deps.loadMemory = async () => { throw new Error('storage gone'); };
  b.deps.saveMemory = async () => { throw new Error('storage gone'); };
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, true);
});

test('tab sweep: recheck pings remembered tabs once, forgets the ones that answer or closed, reloads nothing', async () => {
  const b = makeBrowser([TAB(1, { hook: true }), TAB(2), TAB(3, { noScripts: true })], { silent: [1, 2, 77] });
  const sweep = createTabSweep(b.deps);
  const got = await sweep.recheck();
  assert.deepEqual(b.reloads(), []);
  assert.equal(got.answered, 1);
  assert.equal(got.closed, 1);
  assert.deepEqual(b.saved.silent, [2], 'the silent one that is still open stays remembered');
  assert.deepEqual(b.pings().sort(), ['ping 1', 'ping 2', 'ping 77']);
  assert.deepEqual(await createTabSweep(makeBrowser([]).deps).recheck(), { checked: 0, answered: 0, closed: 0 });
});

test('tab sweep: tabs that cannot be listed make the sweep not clean', async () => {
  const b = makeBrowser([TAB(1)]);
  b.listThrows = true;
  const result = await createTabSweep(b.deps).sweep(ALL);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'cannot-list-tabs');
  const odd = makeBrowser([]);
  odd.deps.listTabs = async () => 'nonsense';
  assert.equal((await createTabSweep(odd.deps).sweep(ALL)).reason, 'cannot-list-tabs');
});

test('tab sweep: a sweep that runs out of time is not clean', async () => {
  const b = makeBrowser([TAB(1)]);
  b.deps.ping = () => new Promise(() => {});          // never answers
  const late = await createTabSweep({ ...b.deps, setTimer: (fn) => { setImmediate(fn); return 1; }, clearTimer: () => {} }).sweep(ALL);
  assert.equal(late.ok, false);
  assert.equal(late.reason, 'deadline');
});

test('tab sweep: tabs are handled in parallel but never more than the cap at once', async () => {
  const many = Array.from({ length: 20 }, (_, i) => TAB(i + 1, { hook: true }));
  const b = makeBrowser(many);
  const result = await createTabSweep({ ...b.deps, concurrency: 3 }).sweep(ALL);
  assert.equal(result.ok, true);
  assert.ok(b.maxInflight <= 3, `at most 3 at once, saw ${b.maxInflight}`);
  assert.ok(b.maxInflight > 1, 'and really in parallel');
});

test('tab sweep: a second caller while a sweep runs gets the same answer, not a second sweep', async () => {
  const b = makeBrowser([TAB(1, { hook: true })]);
  const sweep = createTabSweep(b.deps);
  const [x, y] = await Promise.all([sweep.sweep(ALL), sweep.sweep(ALL)]);
  assert.equal(x, y);
  assert.equal(b.pings().length, 1);
});

test('tab sweep: the ping carries only the tab id and a run id; the sweep never reads an address', async () => {
  const source = await readFile(new URL('../shared/tab-sweep.js', import.meta.url), 'utf8');
  const code = source.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(!/\.url\b|pendingUrl|\.title\b|favIconUrl/.test(code), 'no tab address, title or icon is read anywhere in the sweep');
  const b = makeBrowser([TAB(5, { hook: true })]);
  const seen = [];
  const ping = b.deps.ping;
  b.deps.ping = async (...args) => { seen.push(args); return ping(...args); };
  await createTabSweep(b.deps).sweep(ALL);
  assert.deepEqual(seen, [[5, RUN]]);
});

// ── open AI tabs (shared/ai-tabs.js) ──

test('sweep: an AI-tabs plan looks only at the tabs on AI sites', async () => {
  const b = makeBrowser([{ id: 1 }, { id: 2 }, { id: 3, incognito: true }]);
  const s = createTabSweep({ ...b.deps, listAiTabs: async () => [{ id: 2 }] });
  await s.sweep({ aiTabs: true });
  assert.deepEqual(b.reloads(), [2]);
});

test('sweep: a different plan that arrives during a sweep runs after it, and never takes its answer', async () => {
  const b = makeBrowser([{ id: 1 }, { id: 2 }]);
  const s = createTabSweep({ ...b.deps, listAiTabs: async () => [{ id: 2 }] });
  const [ai, all] = await Promise.all([s.sweep({ aiTabs: true }), s.sweep({ allTabs: true })]);
  assert.equal(ai.counts.candidates, 1);
  assert.equal(all.counts.candidates, 2);
  assert.deepEqual(b.reloads(), [2, 1], 'and no tab is reloaded twice');
});
