// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { buildScope, createTabSweep } from '../shared/tab-sweep.js';

// The tab sweep (shared/tab-sweep.js): before the extension says it is live
// with private windows allowed, every open tab on a screened site must have a
// live page script from THIS run; a tab that does not answer is reloaded, once.
// No browser here: a small model of tabs, where a reload gives a tab its script
// (unless the test says the page cannot run one).

const RUN = 'run-abc123';
const tick = () => new Promise((resolve) => setImmediate(resolve));

function makeBrowser(initial, { scope = () => true, reloadGivesScript = (tab) => !tab.noScripts, pingGives = null } = {}) {
  const tabs = initial.map((t) => ({ status: 'complete', discarded: false, hook: false, ...t }));
  const events = [];
  const api = {
    tabs,
    events,
    reloads: () => events.filter((e) => e.startsWith('reload')).map((e) => Number(e.split(' ')[1])),
    pings: () => events.filter((e) => e.startsWith('ping')),
    view: (t) => ({ id: t.id, url: t.url, pendingUrl: t.pendingUrl, status: t.status, discarded: t.discarded }),
    listThrows: false,
    reloadThrows: new Set(),
    inflight: 0,
    maxInflight: 0
  };
  api.deps = {
    runId: RUN,
    listTabs: async () => { if (api.listThrows) throw new Error('tabs api gone'); return tabs.map(api.view); },
    getTab: async (id) => { const t = tabs.find((x) => x.id === id); return t ? api.view(t) : null; },
    readScope: async () => scope,
    ping: async (id) => {
      events.push(`ping ${id}`);
      api.inflight += 1; api.maxInflight = Math.max(api.maxInflight, api.inflight);
      await tick();
      api.inflight -= 1;
      const t = tabs.find((x) => x.id === id);
      if (!t) throw new Error('No tab with id');
      if (pingGives) return pingGives(t);
      if (!t.hook) throw new Error('Could not establish connection. Receiving end does not exist.');
      return { ok: true, run: RUN };
    },
    reload: async (id) => {
      events.push(`reload ${id}`);
      if (api.reloadThrows.has(id)) throw new Error('Tabs cannot be edited right now');
      const t = tabs.find((x) => x.id === id);
      t.hook = reloadGivesScript(t);
    },
    sleep: async () => { await tick(); },
    pingTries: 2,
    pingGapMs: 1
  };
  return api;
}

const WEB = (id, host, extra = {}) => ({ id, url: `https://${host}/chat`, ...extra });

test('tab sweep: a tab that already has a live script is left alone', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com', { hook: true }), WEB(2, 'claude.ai', { hook: true })]);
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [], 'no reload for a tab that answers');
  assert.equal(result.counts.alive, 2);
});

test('tab sweep: a screened tab with no script is pinged, reloaded once, pinged again, and counted clean', async () => {
  const b = makeBrowser([WEB(7, 'chatgpt.com')]);
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [7]);
  // Order: the ping(s) that found it silent, the reload, then a ping that was answered.
  const firstReload = b.events.indexOf('reload 7');
  assert.ok(b.events.slice(0, firstReload).every((e) => e === 'ping 7'), 'only pings before the reload');
  assert.ok(b.events.slice(firstReload + 1).includes('ping 7'), 'checked again after the reload');
  assert.equal(b.tabs[0].hook, true);
  assert.equal(result.counts.reloaded, 1);
});

test('tab sweep: a reply from another run (or a stale one, or not ok) is silence', async () => {
  for (const reply of [{ ok: true, run: 'someone-else' }, { ok: true }, { ok: false, run: RUN }, null, 'ok', undefined]) {
    const b = makeBrowser([WEB(1, 'chatgpt.com', { hook: true })], { pingGives: () => reply });
    const result = await createTabSweep({ ...b.deps }).sweep();
    assert.equal(b.reloads().length, 1, `a reply of ${JSON.stringify(reply)} does not count as alive`);
    assert.equal(result.ok, false, 'and the tab never answers, so the sweep is not clean');
  }
});

test('tab sweep: pages we do not screen, and pages with nothing to protect, are never pinged or reloaded', async () => {
  const scope = buildScope({ disabledHosts: ['off.example.com'], allowedProviders: [], providers: {} });
  const b = makeBrowser([
    { id: 1, url: 'chrome://settings/' },
    { id: 2, url: 'about:blank' },
    { id: 3, url: 'chrome-extension://abcdef/popup.html' },
    { id: 4, url: 'file:///home/x/a.html' },
    { id: 5, url: 'view-source:https://chatgpt.com/' },
    { id: 6, url: 'https://app.sonomos.ai/account' },
    { id: 7, url: 'https://sonomos.ai/' },
    { id: 8, url: 'https://deep.off.example.com/x' },
    { id: 9, url: 'https://chatgpt.com/', discarded: true },
    { id: 10, url: 'https://chatgpt.com/', status: 'unloaded' },
    { id: 11 },                                        // no address at all (a new empty tab)
    { id: 12, url: 'data:text/html,hello' },
    { id: 13, url: 'about:newtab' }
  ].map((t) => ({ hook: false, ...t })), { scope });
  const result = await createTabSweep(b.deps).sweep();
  assert.deepEqual(b.pings(), [], 'no ping for any of them');
  assert.deepEqual(b.reloads(), []);
  assert.equal(result.ok, true);
  assert.equal(result.counts.discarded, 2);
  assert.equal(result.counts['not-screened'], 3);
  assert.equal(result.counts['not-web'] + result.counts['no-address'], 8);
});

test('tab sweep: a private-window tab is swept like any other', async () => {
  const b = makeBrowser([{ ...WEB(3, 'chatgpt.com'), incognito: true }]);
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [3]);
});

test('tab sweep: a tab that is still loading is waited for, then judged', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com', { status: 'loading', hook: true })]);
  let polls = 0;
  const getTab = b.deps.getTab;
  b.deps.getTab = async (id) => { polls += 1; if (polls === 3) b.tabs[0].status = 'complete'; return getTab(id); };
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [], 'it answered once loaded: no reload');
  assert.ok(polls >= 3);
});

test('tab sweep: a tab that never finishes loading is not reloaded, and the sweep is not clean', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com', { status: 'loading' })]);
  let t = 0;
  const result = await createTabSweep({ ...b.deps, now: () => (t += 4_000), loadWaitMs: 10_000 }).sweep();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'still-loading');
  assert.deepEqual(b.reloads(), []);
});

test('tab sweep: if the tabs cannot be listed the sweep is not clean and touches nothing', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com')]);
  b.listThrows = true;
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'cannot-list-tabs');
  assert.deepEqual(b.events, []);
  // A reply that is not a list is the same.
  const odd = createTabSweep({ ...b.deps, listTabs: async () => undefined });
  assert.equal((await odd.sweep()).ok, false);
});

test('tab sweep: a browser that hides every tab address is "cannot see", not "nothing to do"', async () => {
  const b = makeBrowser([{ id: 1 }, { id: 2 }, { id: 3 }]);
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'cannot-read-tab-addresses');
  // With no tabs at all there is nothing to hide and nothing to do.
  assert.equal((await createTabSweep(makeBrowser([]).deps).sweep()).ok, true);
});

test('tab sweep: a failed reload makes the sweep not clean, and the other tabs are still handled', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com'), WEB(2, 'claude.ai')]);
  b.reloadThrows.add(1);
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'reload-failed');
  assert.deepEqual(b.reloads().sort(), [1, 2]);
  assert.equal(b.tabs[1].hook, true, 'tab 2 was reloaded and now answers');
});

test('tab sweep: a page that stays silent after its reload keeps the sweep not clean and is not reloaded again', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com', { noScripts: true }), WEB(2, 'claude.ai', { hook: true })]);
  const sweep = createTabSweep(b.deps);
  const first = await sweep.sweep();
  assert.equal(first.ok, false);
  assert.equal(first.reason, 'still-silent');
  assert.deepEqual(b.reloads(), [1]);
  const second = await sweep.sweep();
  assert.equal(second.ok, false, 'still not clean');
  assert.deepEqual(b.reloads(), [1], 'no reload loop');
  // The page navigates: it is a new document with our script, and counts again.
  b.tabs[0].url = 'https://chatgpt.com/other';
  b.tabs[0].noScripts = false;
  const third = await sweep.sweep();
  assert.equal(third.ok, true);
  assert.deepEqual(b.reloads(), [1, 1], 'a navigated tab is looked at afresh');
  // Closing it also clears the record.
  const c = makeBrowser([WEB(5, 'chatgpt.com', { noScripts: true })]);
  const s2 = createTabSweep(c.deps);
  assert.equal((await s2.sweep()).ok, false);
  c.tabs.length = 0;
  assert.equal((await s2.sweep()).ok, true);
});

test('tab sweep: a tab that closes while it is being checked is not a failure', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com')]);
  const ping = b.deps.ping;
  b.deps.ping = async (id) => { b.tabs.length = 0; return ping(id); };
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, true);
});

test('tab sweep: a tab the browser lists but will not let us get or reload is NOT "gone": the sweep is not clean', async () => {
  // Seen in a real browser: tabs.query lists a private-window tab, but
  // tabs.get and tabs.reload say "No tab with id". Calling that "closed" would
  // wave an unhooked tab through.
  const b = makeBrowser([WEB(1, 'chatgpt.com')]);
  b.deps.getTab = async () => null;
  b.deps.reload = async (id) => { b.events.push(`reload ${id}`); throw new Error(`No tab with id: ${id}.`); };
  const result = await createTabSweep(b.deps).sweep();
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'reload-failed');
  assert.deepEqual(b.reloads(), [1]);
});

test('tab sweep: a sweep that runs out of time is not clean', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com', { hook: true })]);
  b.deps.ping = () => new Promise(() => {}); // never answers
  const timers = [];
  const sweep = createTabSweep({ ...b.deps, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  const pending = sweep.sweep();
  await tick(); await tick();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 25_000, 'the whole sweep has a 25 s deadline');
  timers[0].fn();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'deadline');
});

test('tab sweep: a second caller during a sweep gets the same sweep, not another one', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com', { hook: true })]);
  const sweep = createTabSweep(b.deps);
  const [x, y] = await Promise.all([sweep.sweep(), sweep.sweep()]);
  assert.equal(x, y);
  assert.equal(b.pings().length, 1);
});

test('tab sweep: no more than the allowed number of tabs are handled at once', async () => {
  const many = Array.from({ length: 20 }, (_, i) => WEB(i + 1, 'chatgpt.com', { hook: true }));
  const b = makeBrowser(many);
  await createTabSweep({ ...b.deps, concurrency: 4 }).sweep();
  assert.ok(b.maxInflight <= 4 && b.maxInflight >= 2, `in flight: ${b.maxInflight}`);
});

test('tab sweep: if the scope cannot be read, every web page counts (more reloads, never a missed tab)', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com'), { id: 2, url: 'chrome://settings/' }]);
  const result = await createTabSweep({ ...b.deps, readScope: async () => { throw new Error('storage gone'); } }).sweep();
  assert.equal(result.ok, true);
  assert.deepEqual(b.reloads(), [1]);
});

test('tab sweep: only the top frame is pinged, and the sweep keeps no address', async () => {
  const b = makeBrowser([WEB(1, 'chatgpt.com', { hook: true })]);
  const seen = [];
  b.deps.ping = async (id, ...rest) => { seen.push([id, rest.length]); return { ok: true, run: RUN }; };
  const result = await createTabSweep(b.deps).sweep();
  assert.deepEqual(seen, [[1, 0]], 'the ping takes only a tab id');
  assert.equal(JSON.stringify(result).includes('chatgpt'), false, 'the result carries counts and a reason, never an address');
});

// ── the scope rule: the shim's own ─────────────────────────────────

test('buildScope: web pages are screened except Sonomos, disabled hosts and excluded providers', () => {
  const providers = { 'chatgpt.com': 'openai', 'claude.ai': 'anthropic', 'gemini.google.com': 'google' };
  const scope = buildScope({ disabledHosts: ['gemini.google.com', '*.corp.example'], allowedProviders: ['openai', 'google'], providers });
  assert.equal(scope('https://chatgpt.com/c/1'), true);
  assert.equal(scope('http://chatgpt.com./'), true, 'a trailing dot is the same host');
  assert.equal(scope('https://example.org/'), true, 'an unknown site is screened');
  assert.equal(scope('https://claude.ai/'), false, 'a provider the policy left out');
  assert.equal(scope('https://gemini.google.com/'), false, 'a host the Locke app switched off');
  assert.equal(scope('https://x.gemini.google.com/'), false, 'and its subdomains');
  assert.equal(scope('https://a.corp.example/'), false, 'a wildcard entry');
  assert.equal(scope('https://sonomos.ai/'), false);
  assert.equal(scope('https://clerk.sonomos.ai/sign-in'), false);
  assert.equal(scope('https://notsonomos.ai/'), true, 'a look-alike is still screened');
  assert.equal(scope('https://sonomos.ai.evil.com/'), true);
  assert.equal(scope('chrome://settings/'), false);
  assert.equal(scope('not a url'), false);
  assert.equal(scope(undefined), false);
  const open = buildScope({ allowedProviders: [], providers });
  assert.equal(open('https://claude.ai/'), true, 'an empty allow-list means no restriction');
});
