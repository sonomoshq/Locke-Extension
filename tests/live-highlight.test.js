// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Highlighting while the person types: when the page script may ask, what is
// painted, and that it never writes in the message box.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { FakeWindow, MessageEvent, MessagePort, TestEvent, cloneIntoRealm } from './helpers/page-channel.js';

const rd = (p) => readFile(new URL(p, import.meta.url), 'utf8');
const [SHIM, HL, VOCAB, SURFACES] = await Promise.all(['../content/shim.js', '../content/swap-highlight.js',
  '../content/vocab.generated.js', '../content/web-surfaces.generated.js'].map(rd));
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function box(text) {
  const node = { nodeType: 3, data: text, nextSibling: null };
  const p = { nodeType: 1, tagName: 'P', firstChild: node, nextSibling: null, getAttribute: () => null, isContentEditable: true };
  const el = { nodeType: 1, tagName: 'DIV', firstChild: p, isContentEditable: true, isConnected: true,
    parentElement: { isContentEditable: false }, getAttribute: () => 'true' };
  p.parentElement = el; node.parentElement = p;
  return { el, node, p };
}

async function world({ url = 'https://claude.ai/new', config = {}, answer = () => ({ spans: [] }) } = {}) {
  const fw = new FakeWindow();
  const u = new URL(url);
  const painted = new Map();
  const typing = {};
  let inner = null;
  const sandbox = {
    location: { href: url, origin: u.origin, hostname: u.hostname, pathname: u.pathname, search: u.search },
    get top() { return inner; }, get self() { return inner; },
    URL, TextEncoder, TextDecoder, btoa, atob, Response, Request, Headers, FormData, Blob, URLSearchParams, ReadableStream,
    Event: TestEvent, MessageEvent, MessagePort, setTimeout, clearTimeout, setInterval, clearInterval,
    console: { log() {}, warn() {}, debug() {}, error() {} }, fetch: async () => ({}),
    addEventListener: (type, fn, cap) => { if (type === 'message') fw.addEventListener(type, fn, cap); else typing[type] = fn; },
    removeEventListener: fw.removeEventListener, postMessage() {},
    performance: { now: () => Date.now() },
    document: { body: null, adoptedStyleSheets: [], hasFocus: () => true, querySelectorAll: () => [],
      createRange: () => ({ setStart(n, at) { this.a = [n, at]; }, setEnd(n, at) { this.b = [n, at]; } }) },
    CSS: { highlights: { set: (k, v) => painted.set(k, v), delete: (k) => painted.delete(k) } },
    Highlight: function Highlight(...ranges) { this.ranges = ranges; }, CSSStyleSheet: class { replaceSync() {} },
    MutationObserver: class { constructor(cb) { this.cb = cb; } observe() { typing.mutate = this.cb; } disconnect() {} }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  inner = vm.runInContext('window', sandbox);
  for (const src of [SURFACES, VOCAB, HL, SHIM]) vm.runInContext(src, sandbox);
  const [cs, shimEnd] = MessagePort.pair();
  shimEnd.receiveIn((v) => cloneIntoRealm(sandbox, v));
  const asked = [];
  cs.onmessage = ({ data }) => {
    if (data?.type !== 'SONOMOS_PREVIEW') return;
    asked.push(data.text);
    cs.postMessage({ type: 'SONOMOS_PREVIEW', callId: data.callId, ...answer(data.text) });
  };
  fw.dispatch(new MessageEvent('message', { data: cloneIntoRealm(sandbox, { type: 'SONOMOS_PORT_OFFER' }), source: inner, ports: [shimEnd], trusted: true }));
  if (config) cs.postMessage({ type: 'SONOMOS_CONFIG', config });
  await tick();
  const texts = (name) => (painted.get(name)?.ranges || []).map((r) => r.a[0].data.slice(r.a[1], r.b[1]));
  return { asked, painted, typing, texts, push: (c) => cs.postMessage({ type: 'SONOMOS_CONFIG', config: c }),
    type: (target, isTrusted = true) => typing.input?.({ isTrusted, target }) };
}

const TEXT = 'Ann Lee, SSN 123-45-6789';
const found = () => ({ spans: [[0, 7, '[Name#a1b2]'], [13, 24, '[SSN#c3d4]']] });

test('live: values are painted red or yellow while typing, and the box is not written to', async () => {
  const w = await world({ answer: found });
  const b = box(TEXT);
  w.type(b.el);
  await tick(450);
  assert.deepEqual(w.asked, [`${TEXT}\n`]);
  assert.deepEqual(w.texts('locke-live-yellow'), ['Ann Lee']);
  assert.deepEqual(w.texts('locke-live'), ['123-45-6789']);
  assert.equal(b.node.data, TEXT);

  // An edit keeps the colours on what is already known, before the next answer.
  b.node.data = `So: ${TEXT}`;
  w.typing.mutate();
  await tick(60);
  assert.equal(w.asked.length, 1);
  assert.deepEqual(w.texts('locke-live-yellow'), ['Ann Lee']);

  // Sent or cleared: everything goes, and nothing is asked about nothing.
  b.node.data = '';
  w.typing.mutate();
  await tick(450);
  assert.equal(w.painted.size, 0);
  assert.equal(w.asked.length, 1);
});

test('live: an answer that does not fit the text is not painted', async () => {
  const w = await world({ answer: () => ({ spans: [[5, 999, '[SSN#c3d4]'], [3, 1, '[SSN#c3d4]'], [0, 3, 'SSN'], ['0', {}, null], null] }) });
  w.type(box(TEXT).el);
  await tick(450);
  assert.equal(w.asked.length, 1);
  assert.equal(w.painted.size, 0);
});

test('live: the switch turns it off at once', async () => {
  const w = await world({ answer: found });
  const b = box(TEXT);
  w.type(b.el);
  await tick(450);
  assert.equal(w.painted.size, 2);
  w.push({ highlight: false });
  await tick();
  assert.equal(w.painted.size, 0);
  w.type(b.el);
  await tick(450);
  assert.equal(w.asked.length, 1);
});

for (const [name, options] of [
  ['the settings have not arrived', { config: null }],
  ['Locke was never set up', { config: { lockeNotSetUp: true } }],
  ['data sharing is not agreed', { config: { dataSharingAllowed: false } }],
  ['highlighting is off', { config: { highlight: false } }],
  ['the user switched the site off', { config: { disabledWebHosts: ['claude.ai'] } }],
  ['the admin did not list the service', { config: { allowedProviders: ['openai'] } }],
  ['it is not an AI site', { url: 'https://example.org/' }],
  ['it is an ordinary search page', { url: 'https://www.google.com/search?q=x' }],
  ['it is another search site', { url: 'https://kagi.com/' }]
]) {
  test(`live: nothing leaves the page when ${name}`, async () => {
    const w = await world(options);
    w.type(box(TEXT).el);
    await tick(450);
    assert.deepEqual(w.asked, []);
  });
}

test('live: Google AI mode counts as an AI chat', async () => {
  const w = await world({ url: 'https://www.google.com/search?udm=50&q=x' });
  w.type(box(TEXT).el);
  await tick(450);
  assert.equal(w.asked.length, 1);
});

test('live: only a person typing in a message box starts it', async () => {
  const w = await world();
  w.type(box(TEXT).el, false);                                                        // made by the page
  w.type({ nodeType: 1, tagName: 'INPUT', value: 'hunter2', isContentEditable: false }); // a password or search field
  await tick(450);
  assert.deepEqual(w.asked, []);
});

test('live: a failure is not retried on every key', async () => {
  const w = await world({ answer: () => ({ code: 'preview-unavailable' }) });
  const b = box(TEXT);
  w.type(b.el);
  await tick(450);
  for (let i = 0; i < 3; i++) { b.node.data += ' x'; w.typing.mutate(); await tick(400); }
  assert.equal(w.asked.length, 1);
});
