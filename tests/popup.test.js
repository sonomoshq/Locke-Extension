// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';

const elements = new Map();
const makeElement = () => ({
  dataset: {}, textContent: '', hidden: false, children: [],
  replaceChildren(...nodes) { this.children = nodes; }
});
globalThis.document = {
  getElementById(id) {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  },
  createElement: makeElement,
  addEventListener() {}
};
let answer;
let storageChanged;
globalThis.chrome = {
  runtime: { getManifest: () => ({ version: '1.2.3' }), sendMessage: () => answer(), onMessage: { addListener() {} } },
  storage: {
    session: { get: async () => ({ connectionState: { status: 'connected', screening: 'available' } }) },
    onChanged: { addListener(fn) { storageChanged = fn; } }
  }
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('popup starts with a fresh check, never a cached connection while worker is silent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  answer = () => new Promise(() => {});
  await import('../popup/popup.js?pending');
  await flush();
  assert.equal(elements.get('statusTitle').textContent, 'Checking…');
  assert.equal(elements.get('version').textContent, 'v1.2.3');
  t.mock.timers.tick(10_001);
  await flush();
  assert.equal(elements.get('statusTitle').textContent, 'Locke is disconnected');
});

test('popup makes an unavailable worker actionable instead of retaining the connection', async () => {
  answer = () => Promise.reject(new Error('extension context invalidated'));
  await import('../popup/popup.js?restart');
  await flush();
  assert.equal(elements.get('statusTitle').textContent, 'Locke is disconnected');
  assert.match(elements.get('factsList').children[0].textContent, /reload/i);
});


test('screening changes during a pending check trigger a fresh follow-up, never a stale connection', async () => {
  const responses = [];
  answer = () => new Promise(resolve => responses.push(resolve));
  await import('../popup/popup.js?evidence-race');
  await flush();
  assert.equal(responses.length, 1);
  storageChanged({ screeningState: { newValue: { state: 'unconfirmed', at: Date.now() } } }, 'session');
  responses[0]({ state: { status: 'connected', screening: 'available' } });
  await flush();
  assert.equal(responses.length, 2, 'failure evidence needs a probe after the older one settles');
  assert.equal(elements.get('statusTitle').textContent, 'Checking…');
  responses[1]({ state: { status: 'connected', screening: 'unconfirmed', lastCaptureFailure: { code: 'native-timeout', at: Date.now() } } });
  await flush();
  assert.match(elements.get('factsList').children[0].textContent, /^Not sent/);
});
