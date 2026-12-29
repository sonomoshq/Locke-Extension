// Copyright © 2026 Sonomos, Inc. All rights reserved.
// What the shared code does differently when Safari is running it.

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sent = [];
const sessionRules = [];
let answer = async () => ({});
globalThis.browser = {
  runtime: {
    id: 'com.sonomos.desktop.safari-extension (UNSIGNED)',
    getURL: (p) => `safari-web-extension://1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed/${p}`,
    connectNative: () => { throw new Error('a Safari port never carries the answer'); },
    sendNativeMessage: (name, payload) => { sent.push(payload); return answer(payload); }
  },
  declarativeNetRequest: {
    updateDynamicRules: async () => {},
    updateSessionRules: async ({ addRules = [] }) => { sessionRules.push(...addRules); }
  }
};

const { nativeRequest } = await import('../shared/native-client.js');
const { checkHealth } = await import('../shared/health-client.js');
const { redirectRules, screenNavigation } = await import('../background/navigation-screen.js');
const { stage, validate } = await import('../scripts/store-build.mjs');

test('safari: a request goes to the app that carries the extension, and its answer comes back', async () => {
  const receipt = { type: 'receipt', receipt: { decision: 'redact' } };
  answer = async () => receipt;
  const payload = { type: 'capture', requestB64: 'AA==' };
  assert.deepEqual(await nativeRequest(payload, 1000, 'native-timeout'), receipt);
  assert.deepEqual(sent.at(-1), payload);
});

test('safari: no answer in time, or a refusal, is an error and never an allow', async () => {
  answer = () => new Promise(() => {});
  await assert.rejects(nativeRequest({ type: 'capture' }, 5, 'native-timeout'), /native-timeout/);
  answer = async () => { throw new Error('handler crashed'); };
  await assert.rejects(nativeRequest({ type: 'capture' }, 1000, 'native-timeout'), /handler crashed/);
});

test('safari: Locke not running reads as disconnected, not as never installed', async () => {
  answer = async () => ({ type: 'status', connected: false, screening: 'unavailable', code: 'bridge-unreachable' });
  const state = await checkHealth();
  assert.equal(state.status, 'disconnected');
  assert.equal(state.screening, 'unavailable');
  assert.ok(!state.hostMissing);
});

test('safari: the navigation rules use only conditions Safari 18.4 has', async () => {
  const [redirect] = redirectRules('safari-web-extension://x/screen/navigation.html');
  assert.equal(redirect.condition.requestMethods, undefined);
  // WebKit's rule regexes have no alternation; one would drop the whole rule.
  assert.ok(!redirect.condition.regexFilter.includes('|'));

  const url = 'https://www.google.com/search?q=x&udm=50';
  await screenNavigation(url, 7, async () => ({ ok: true, receipt: { decision: 'allow' } }));
  const { condition, action } = sessionRules.at(-1);
  assert.equal(action.type, 'allow');
  assert.equal(condition.tabIds, undefined);
  // Without a tab, the exact address is all that limits the rule.
  assert.ok(new RegExp(condition.regexFilter).test(url));
  assert.ok(!new RegExp(condition.regexFilter).test(`${url}&q=other`));
});

test('safari: the build is an event page with no other browser\'s keys', () => {
  const dist = mkdtempSync(join(tmpdir(), 'locke-safari-'));
  try {
    const dir = stage('safari', dist);
    const file = join(dir, 'manifest.json');
    const m = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(m.background, { scripts: ['background/service-worker.js'], type: 'module' });
    assert.equal(m.minimum_chrome_version, undefined);
    assert.equal(m.storage, undefined);
    assert.deepEqual(m.browser_specific_settings, { safari: { strict_min_version: '18.4' } });

    m.browser_specific_settings = { gecko: {}, safari: { strict_min_version: '18.3' } };
    writeFileSync(file, JSON.stringify(m));
    const errors = validate('safari', dir).join('\n');
    assert.match(errors, /Gecko-only/);
    assert.match(errors, /18\.4 or later/);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
