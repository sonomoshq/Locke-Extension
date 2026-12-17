// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { copyFor, privateHintFor } from '../popup/copy.js';

// The private-windows hint in the popup. The worker puts
// `state.privateWindows = { browser }` in the state only while the Locke helper
// says the PC is team-locked AND the extension is not allowed in private windows
// (tests/extension-live-worker.test.js pins that). This pins the words, the steps
// per browser, and that the popup draws it while it is there and removes it when
// it is not.

test('private hint: no state, no field, or a null field means no hint', () => {
  for (const state of [undefined, null, {}, { privateWindows: null }, { privateWindows: undefined }, { privateWindows: 'yes' }]) {
    assert.equal(privateHintFor(state), null, JSON.stringify(state));
  }
});

test('private hint: says private windows are not covered until Locke is allowed there, and that AI sites may not load', () => {
  const hint = privateHintFor({ privateWindows: { browser: 'chrome' } });
  assert.match(hint.body, /Private windows are not covered until Locke is allowed there\./);
  assert.match(hint.body, /AI sites may not load properly in this browser until then\./);
  assert.equal(hint.steps.length, 2, 'two steps');
});

test('private hint: the two steps are each browser\'s own words', () => {
  const steps = (browser) => privateHintFor({ privateWindows: { browser } }).steps;
  assert.match(steps('chrome').join(' '), /Extensions.*Locke.*Details/);
  assert.match(steps('chrome')[1], /Allow in Incognito/);
  assert.match(steps('edge').join(' '), /Extensions.*Locke.*Details/);
  assert.match(steps('edge')[1], /Allow in InPrivate/);
  assert.match(steps('firefox')[0], /Add-ons and themes/);
  assert.match(steps('firefox')[1], /Run in Private Windows/);
  assert.deepEqual(steps('something else'), steps('chrome'), 'an unknown browser word gets the Chrome steps, never its own text');
});

test('private hint: it adds words only; the Status and Protection rows are unchanged', () => {
  const base = { status: 'connected', screening: 'available' };
  const withHint = { ...base, privateWindows: { browser: 'edge' } };
  assert.deepEqual(copyFor(withHint), copyFor(base));
});

test('private hint: the popup page has a hidden block for it, filled only with textContent', () => {
  const html = readFileSync(new URL('../popup/popup.html', import.meta.url), 'utf8');
  assert.match(html, /id="privateHint"[^>]*hidden/);
  const js = readFileSync(new URL('../popup/popup.js', import.meta.url), 'utf8');
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML/.test(js), false);
});

// ── the real popup.js against a small fake page ────────────────────

const elements = new Map();
function makeElement() {
  return {
    dataset: {}, textContent: '', hidden: false, children: [],
    replaceChildren(...nodes) { this.children = nodes; }
  };
}
globalThis.document = {
  getElementById(id) {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  },
  createElement: () => makeElement(),
  addEventListener() {}
};
let answer;
let message;
globalThis.chrome = {
  runtime: { sendMessage: () => answer(), onMessage: { addListener(fn) { message = fn; } } },
  storage: {
    session: { get: async () => ({}) },
    onChanged: { addListener() {} }
  }
};
const flush = () => new Promise((resolve) => setImmediate(resolve));
const CONNECTED = { status: 'connected', screening: 'available' };

test('private hint: popup.js draws it while the state has it and removes it when the state stops having it', async () => {
  answer = async () => ({ state: { ...CONNECTED, privateWindows: { browser: 'firefox' } } });
  await import('../popup/popup.js?hint');
  await flush();
  const block = elements.get('privateHint');
  assert.equal(block.hidden, false, 'shown');
  assert.match(elements.get('privateHintTitle').textContent, /not covering private windows/i);
  assert.match(elements.get('privateHintBody').textContent, /AI sites may not load properly/);
  assert.equal(block.hidden === false && elements.get('privateHintSteps').children.length, 2);
  assert.match(elements.get('privateHintSteps').children[1].textContent, /Run in Private Windows/);

  // The worker clears it (allowed now, or the PC is not locked): the next state has none.
  message({ type: 'stateUpdate', state: { ...CONNECTED, privateWindows: null } });
  await flush();
  assert.equal(block.hidden, true, 'gone as soon as the condition stops holding');
});

test('private hint: a popup opened with no hint in the state shows none', async () => {
  elements.clear();
  answer = async () => ({ state: { ...CONNECTED } });
  await import('../popup/popup.js?nohint');
  await flush();
  assert.equal(elements.get('privateHint').hidden, true);
});
