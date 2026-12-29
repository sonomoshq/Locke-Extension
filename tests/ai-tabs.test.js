// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AI_TAB_PERMISSIONS } from '../scripts/store-build.mjs';
import { AI_TAB_HOSTS, AI_TAB_MATCHES } from '../shared/ai-tabs.js';
import { AI_TABS_DONE_KEY, AI_TABS_WAIT_MS } from '../shared/constants.js';
import { WEB_HOSTS } from '../shared/web-surfaces.generated.js';

// Open AI tabs with no page script are reloaded once when the extension is
// switched on (shared/ai-tabs.js). Each worker scenario is one start of the real
// service worker in its own process (tests/helpers/sweep-worker-run.mjs), on a
// PC that is NOT team-locked unless it says otherwise.

const RUNNER = fileURLToPath(new URL('./helpers/sweep-worker-run.mjs', import.meta.url));
const run = promisify(execFile);
async function start(options) {
  const { stdout } = await run(process.execPath, [RUNNER, JSON.stringify({
    lock: false, settleMs: AI_TABS_WAIT_MS + 1_500, ...options
  })], { timeout: 40_000 });
  const b = JSON.parse(stdout);
  return { ...b, reloads: b.events.filter((e) => e.startsWith('reload ')).map((e) => Number(e.slice(7))).sort() };
}

const TABS = [
  { id: 1, ai: true },                    // open while the extension was off
  { id: 2, ai: true, hook: true },        // already masking
  { id: 3, ai: true, discarded: true },   // no page: loads fresh when it wakes
  { id: 4 }                               // not an AI site
];

test('switched on: only the AI tab with no page script is reloaded, and the start is marked done', async () => {
  const b = await start({ tabs: TABS });
  assert.deepEqual(b.reloads, [1]);
  assert.ok(!b.pings.some((p) => p.id === 4), 'a tab on another site is not even pinged');
  assert.equal(b.store.session[AI_TABS_DONE_KEY], true);
  assert.deepEqual(b.queries.find((q) => q.url), { url: [...AI_TAB_MATCHES] });
});

test('installed: the same check runs, with no Locke app needed', async () => {
  assert.deepEqual((await start({ tabs: TABS, start: 'install', noHost: true })).reloads, [1]);
});

test('a browser start, an update and a later wake of the worker reload nothing', async () => {
  const runs = await Promise.all([
    start({ tabs: TABS, start: 'browser' }),
    start({ tabs: TABS, start: 'update' }),
    start({ tabs: TABS, session: { [AI_TABS_DONE_KEY]: true } })
  ]);
  for (const b of runs) {
    assert.deepEqual(b.reloads, []);
    assert.equal(b.store.session[AI_TABS_DONE_KEY], true, 'and the next wake does not ask again');
  }
});

test('a page that stays silent after its reload is not reloaded again', async () => {
  const b = await start({ tabs: [{ id: 1, ai: true }], pageCannotRunScripts: [1] });
  assert.deepEqual(b.reloads, [1]);
  assert.equal(b.store.session[AI_TABS_DONE_KEY], true);
});

test('the list covers every AI site in the catalog except the search engines, and the manifest grants it', () => {
  const left = WEB_HOSTS.filter((h) => !AI_TAB_HOSTS.includes(h));
  assert.deepEqual(left.sort(), ['duckduckgo.com', 'kagi.com', 'search.brave.com', 'www.bing.com', 'www.google.com']);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
  for (const m of AI_TAB_PERMISSIONS) assert.ok(manifest.host_permissions.includes(m), m);
});
