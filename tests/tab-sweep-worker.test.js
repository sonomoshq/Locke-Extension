// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The real service worker, with a stub browser that has OPEN TABS, for the tab
// sweep wiring (R14-1): before the first `extension-live` that says
// `private_allowed: true`, every open tab on a screened site is pinged with
// this run's id and the ones with no live page script are reloaded; nothing is
// said to the Locke host until that has finished; and if it cannot finish
// clean the message says false.
//
// Each scenario is one browser start in its own process
// (tests/helpers/sweep-worker-run.mjs): the worker is a singleton per start.

const RUNNER = fileURLToPath(new URL('./helpers/sweep-worker-run.mjs', import.meta.url));

function startWorker(options) {
  const out = execFileSync(process.execPath, [RUNNER, JSON.stringify({
    ...options,
    reloadThrows: [...(options.reloadThrows || [])],
    pageCannotRunScripts: [...(options.pageCannotRunScripts || [])]
  })], { encoding: 'utf8', timeout: 30_000 });
  return JSON.parse(out);
}

const WEB = (id, host, extra = {}) => ({ id, url: `https://${host}/c/1`, ...extra });
const firstLive = (b) => b.events.findIndex((e) => e.startsWith('live '));

test('worker sweep: a tab opened before the member allowed private windows is reloaded, with its script, BEFORE the first true', () => {
  const b = startWorker({ tabs: [WEB(11, 'chatgpt.com', { incognito: true }), WEB(12, 'claude.ai', { hook: true })] });
  const reload = b.events.indexOf('reload 11');
  const live = firstLive(b);
  assert.ok(reload >= 0, 'the tab with no script was reloaded');
  assert.ok(live > reload, `the first extension-live (${live}) comes after the reload (${reload}): ${b.events.join(' | ')}`);
  assert.equal(b.events[live], 'live private_allowed=true');
  assert.equal(b.model[0].hook, true, 'and by then it has its script');
  assert.ok(!b.events.includes('reload 12'), 'a tab that answers is not reloaded');
  assert.ok(b.events.indexOf('connectNative') > b.events.lastIndexOf('reload 11'), 'the port is not even opened until the sweep is done');
  // Nothing at all went to the host before the sweep ended.
  assert.ok(b.events.indexOf('connectNative') > b.events.indexOf('tabs.query'));
});

test('worker sweep: the ping is a message to the TOP frame with this run\'s id, and carries nothing else', () => {
  const b = startWorker({ tabs: [WEB(1, 'chatgpt.com', { hook: true }), WEB(2, 'claude.ai', { hook: true })] });
  assert.equal(b.pings.length, 2);
  const runs = new Set(b.pings.map((p) => p.message.run));
  assert.equal(runs.size, 1, 'one id for the whole start');
  const [run] = runs;
  assert.match(run, /^[0-9a-f]{24}$/);
  for (const p of b.pings) {
    assert.deepEqual(p.message, { type: 'liveTabPing', run });
    assert.deepEqual(p.options, { frameId: 0 });
  }
  // The next start has a different id.
  const again = startWorker({ tabs: [WEB(1, 'chatgpt.com', { hook: true })] });
  assert.notEqual(again.pings[0].message.run, run);
});

test('worker sweep: tabs.query lists every window (no filter), so private windows are included when the browser allows them', () => {
  const b = startWorker({ tabs: [WEB(1, 'chatgpt.com', { hook: true })] });
  assert.deepEqual(b.queries, [{}]);
});

test('worker sweep: pages we do not screen are not touched: browser pages, Sonomos, hosts the app switched off, discarded tabs', () => {
  const b = startWorker({
    storage: { disabledWebHosts: { hosts: ['off.example.com'], ignoredCount: 0 } },
    tabs: [
      { id: 1, url: 'chrome://extensions/' }, { id: 2, url: 'https://app.sonomos.ai/' },
      { id: 3, url: 'https://off.example.com/x' }, WEB(4, 'chatgpt.com', { discarded: true }),
      { id: 5, url: 'about:blank' }, WEB(6, 'claude.ai', { hook: true })
    ]
  });
  assert.deepEqual(b.events.filter((e) => e.startsWith('reload')), []);
  assert.deepEqual(b.pings.map((p) => p.id), [6], 'only the one screened, loaded tab is pinged');
  assert.equal(b.events[firstLive(b)], 'live private_allowed=true');
});

test('worker sweep: a policy that left a provider out means its tabs are not reloaded either', () => {
  const b = startWorker({
    storage: { settings: { allowedProviders: ['openai'] } },
    tabs: [WEB(1, 'chatgpt.com'), WEB(2, 'claude.ai')]
  });
  assert.deepEqual(b.events.filter((e) => e.startsWith('reload')), ['reload 1'], 'only the provider still screened');
});

test('worker sweep: tabs that cannot be listed -> the message says false, never true', () => {
  const b = startWorker({ tabs: [WEB(1, 'chatgpt.com')], queryThrows: true });
  assert.ok(firstLive(b) >= 0, 'it still says it is live');
  assert.equal(b.events[firstLive(b)], 'live private_allowed=false');
  assert.ok(!b.events.some((e) => e.startsWith('reload')));
});

test('worker sweep: a browser that hides tab addresses -> false (the permission is what shows them)', () => {
  const b = startWorker({ tabs: [WEB(1, 'chatgpt.com')], hideAddresses: true });
  assert.equal(b.events[firstLive(b)], 'live private_allowed=false');
});

test('worker sweep: a reload that fails -> false', () => {
  const b = startWorker({ tabs: [WEB(1, 'chatgpt.com')], reloadThrows: [1] });
  assert.equal(b.events[firstLive(b)], 'live private_allowed=false');
});

test('worker sweep: a page that stays silent after its reload (it cannot run scripts) -> false, and no reload loop', () => {
  const b = startWorker({ tabs: [WEB(1, 'chatgpt.com')], pageCannotRunScripts: [1] });
  assert.equal(b.events[firstLive(b)], 'live private_allowed=false');
  assert.equal(b.events.filter((e) => e === 'reload 1').length, 1);
});

test('worker sweep: with private windows not allowed nothing is swept or reloaded and the message says false', () => {
  const b = startWorker({ tabs: [WEB(1, 'chatgpt.com')], incognito: false });
  assert.equal(b.events[firstLive(b)], 'live private_allowed=false');
  assert.ok(!b.events.includes('tabs.query'), 'no sweep for a message that hands nothing over');
  assert.ok(!b.events.some((e) => e.startsWith('reload')));
});

test('worker sweep: the diagnostics line carries counts and a reason, never an address or a tab id', () => {
  const b = startWorker({ tabs: [WEB(4242, 'private-company-intranet.example')], pageCannotRunScripts: [4242] });
  assert.equal(b.events[firstLive(b)], 'live private_allowed=false');
  const mine = b.lines.filter((l) => l.includes('tab-sweep'));
  assert.ok(mine.length >= 1, 'the failed sweep says so');
  assert.match(mine[0], /reason=tab-sweep/);
  for (const l of b.lines) {
    assert.equal(l.includes('private-company-intranet'), false, 'no address in any diagnostic');
    assert.equal(l.includes('4242'), false, 'no tab id either');
  }
});
