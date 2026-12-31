// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// Pages that encrypt their own requests (content/shim.js, "pages that encrypt
// their own requests"). A stand-in Muse client builds the frames Muse's public
// clients describe, encrypts them with real WebCrypto and sends them on a fake
// socket; the tests decrypt what reached the wire, as Muse's server would.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import { FakeWindow, MessageEvent, MessagePort, TestEvent, cloneIntoRealm } from './helpers/page-channel.js';

const SHIM_SRC = await readFile(new URL('../content/shim.js', import.meta.url), 'utf8');
const GENERATED = {};
vm.runInNewContext(await readFile(new URL('../content/web-surfaces.generated.js', import.meta.url), 'utf8'), GENERATED);
const GATEWAY = 'wss://hatch.metaaivm.com/v1/noise?vm_id=1&auth_token=t';

// ── protobuf, written apart from the shim's own ──────────────────────────
const varint = (n) => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return Buffer.from(o); };
const num = (no, v) => Buffer.concat([varint(no * 8), varint(v)]);
const len = (no, v) => { const b = Buffer.from(v); return Buffer.concat([varint(no * 8 + 2), varint(b.length), b]); };
const header = (k, v) => len(3, Buffer.concat([len(1, k), len(2, v)]));

function frame({ path = '/chat/stream', body, verb = num(1, 2), chunk = 7, index = 0, total = 1, headers = [header('Content-Type', 'application/json')] }) {
  const request = Buffer.concat([verb, len(2, path), ...headers, ...(body === undefined ? [] : [len(4, body)]), num(5, 1)]);
  const service = len(2, Buffer.concat([num(1, 300), len(2, request)]));
  return Buffer.concat([num(1, chunk), num(2, index), num(3, total), len(4, service)]);
}
const say = (text) => JSON.stringify({ items: [{ type: 'text', text }], node_id: 'n' });

class FakeWebSocket {
  constructor(url) { this._url = url; this._ready = 1; this.wire = []; this.closes = []; }
  get url() { return this._url; }
  get readyState() { return this._ready; }
  get bufferedAmount() { return 0; }
  send(d) { this.wire.push(Buffer.from(d)); }
  close(code) { this.closes.push(code); this._ready = 3; }
  dispatchEvent() { return true; }
}

async function world(onCapture, { page = 'https://muse.ai/', config = {} } = {}) {
  const captures = [];
  const warnings = [];
  const fakeWindow = new FakeWindow();
  let inner = null;
  const u = new URL(page);
  // A per-world prototype, so one shim's hook never reaches another test.
  class SubtleCrypto { encrypt(...a) { return crypto.subtle.encrypt(...a); } }
  const WS = class extends FakeWebSocket {};
  for (const k of ['url', 'readyState', 'bufferedAmount', 'send', 'close', 'dispatchEvent']) {
    Object.defineProperty(WS.prototype, k, Object.getOwnPropertyDescriptor(FakeWebSocket.prototype, k));
  }
  const sandbox = {
    ...GENERATED,
    location: { href: u.href, origin: u.origin, hostname: u.hostname },
    get top() { return inner; },
    URL, TextEncoder, TextDecoder, btoa, atob, SubtleCrypto,
    Response, Request, Headers, FormData, Blob, URLSearchParams, ReadableStream, Event: TestEvent, MessageEvent, MessagePort, DOMException,
    setTimeout, clearTimeout,
    console: { log() {}, warn: (...a) => warnings.push(a.join(' ')), debug() {}, error() {} },
    fetch: async () => ({}), WebSocket: WS,
    addEventListener: fakeWindow.addEventListener, removeEventListener: fakeWindow.removeEventListener, postMessage() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  inner = vm.runInContext('window', sandbox);
  vm.runInContext(SHIM_SRC, sandbox, { filename: 'content/shim.js' });
  const [cs, shim] = MessagePort.pair();
  shim.receiveIn((v) => cloneIntoRealm(sandbox, v));
  cs.onmessage = ({ data }) => {
    if (data?.type !== 'SONOMOS_CAPTURE') return;
    captures.push({ ...data, raw: Buffer.from(data.requestB64, 'base64').toString() });
    Promise.resolve(onCapture(captures.at(-1))).then((verdict) => cs.postMessage({ type: 'SONOMOS_VERDICT', callId: data.callId, verdict }));
  };
  fakeWindow.dispatch(new MessageEvent('message', {
    data: cloneIntoRealm(sandbox, { type: 'SONOMOS_PORT_OFFER' }), source: inner, ports: [shim], trusted: true
  }));
  cs.postMessage({ type: 'SONOMOS_CONFIG', config });

  // Muse's page: one key, a counter for the nonce, frames sent in order.
  const subtle = new SubtleCrypto();
  const key = await crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const ws = new WS(GATEWAY);
  let n = 0;
  const nonce = (i) => { const iv = Buffer.alloc(12); iv.writeUInt32BE(i, 8); return iv; };
  const send = async (plain) => {
    const iv = nonce(n++);
    const sealing = subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new Uint8Array(0) }, key, plain);
    iv.fill(9); // the page reuses its buffers
    ws.send(await sealing);
  };
  // Muse's server: decrypts strictly in order.
  const received = () => Promise.all(ws.wire.map(async (d, i) =>
    Buffer.from(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce(i) }, key, d))));
  return { captures, warnings, ws, send, received };
}

const allow = { ok: true, receipt: { decision: 'allow', redactedCount: 0 } };
const maskJohn = (c) => ({
  ok: true,
  receipt: { decision: 'redact', redactedCount: 1, requestB64: Buffer.from(c.raw.replaceAll('John Smith', '[Name#k3m9]')).toString('base64') }
});

test('a typed message is masked before the page encrypts it, and the frame stays valid', async () => {
  const w = await world(maskJohn);
  // Long enough that the masked text changes how many bytes each length takes.
  const text = `é😀 I am John Smith. ${'x'.repeat(60)}`;
  await w.send(frame({ body: say(text) }));
  assert.deepEqual(await w.received(), [frame({ body: say(text.replace('John Smith', '[Name#k3m9]')) })]);
  const [c] = w.captures;
  assert.equal(w.captures.length, 1);
  assert.match(c.raw, /^POST \/chat\/stream HTTP\/1\.1\r\nHost: muse\.ai\r\ncontent-type: application\/json\r\n/);
  assert.equal(c.provider, 'muse');
  assert.equal(c.coverage, 'capture_path');
});

test('a clean message and the rest of the channel leave as the page wrote them', async () => {
  const w = await world(() => allow);
  const frames = [
    frame({ body: say('hello') }),
    frame({ path: '/chat/subscribe', body: '{"since":1}' }),
    frame({ path: '/chat/history?limit=5' }),
    Buffer.from([1, 2, 3])
  ];
  for (const f of frames) await w.send(f);
  assert.deepEqual(await w.received(), frames);
  assert.equal(w.captures.length, 1, 'only the message is asked about');
});

test('a held message keeps its place: later frames wait, so the server can still decrypt', async () => {
  let answer;
  const w = await world((c) => new Promise((r) => { answer = () => r(maskJohn(c)); }));
  const sends = [w.send(frame({ body: say('John Smith') })), w.send(frame({ path: '/ping', body: '{}' }))];
  while (!answer) await new Promise((r) => setTimeout(r, 2));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.ws.wire.length, 0);
  answer();
  await Promise.all(sends);
  assert.deepEqual(await w.received(), [frame({ body: say('[Name#k3m9]') }), frame({ path: '/ping', body: '{}' })]);
});

test('a refused message goes out empty, never with its text', async () => {
  for (const verdict of [
    { ok: true, receipt: { decision: 'block', reason: 'ssn found', blockCause: 'policy' } },
    { ok: false, code: 'bridge-unreachable' },
    { ok: true, receipt: { decision: 'redact', redactedCount: 1, requestB64: '!!' } }
  ]) {
    const w = await world(() => verdict);
    await w.send(frame({ body: say('John Smith') }));
    await w.send(frame({ path: '/ping', body: '{}' }));
    assert.deepEqual(await w.received(), [frame({ body: '' }), frame({ path: '/ping', body: '{}' })]);
    assert.ok(w.warnings.some((l) => l.includes('Request blocked by Sonomos')));
  }
});

test('a message that cannot be read is never encrypted', async () => {
  const split = (index) => Buffer.concat([num(1, 9), num(2, index), num(3, 2), len(4, index ? 'and John Smith' : 'xx/chat/stream{"items":')]);
  const cases = {
    'split over several frames': [split(0), split(1)],
    'moved to other field numbers': [len(9, frame({ body: say('John Smith') }))],
    'half a body': [frame({ body: '{"items":[{"text":"John Smith' })],
    'body left for a later frame': [frame({})]
  };
  for (const [name, frames] of Object.entries(cases)) {
    const w = await world(() => allow);
    for (const f of frames) await assert.rejects(w.send(f), /blocked by Sonomos/, name);
    assert.equal(w.ws.wire.length, 0, name);
  }
});

test('a split upload is not a message and passes', async () => {
  const w = await world(() => allow);
  const part = Buffer.concat([num(1, 9), num(2, 0), num(3, 2), len(4, 'xx/files/upload PNG')]);
  await w.send(part);
  assert.deepEqual(await w.received(), [part]);
});

test('a frame encrypted out of this hook’s sight is refused; a handshake is not', async () => {
  const w = await world(() => allow);
  w.ws.send(new Uint8Array(96));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.ws.wire.length, 1);
  w.ws.send(new Uint8Array(400));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.ws.wire.length, 1);
  assert.deepEqual(w.ws.closes, [4403]);
});

test('Muse switched off, or Locke not set up: nothing is held', async () => {
  for (const config of [{ disabledWebHosts: ['muse.ai'] }, { lockeNotSetUp: true }]) {
    const w = await world(maskJohn, { config });
    await new Promise((r) => setTimeout(r, 5));
    await w.send(frame({ body: say('John Smith') }));
    assert.deepEqual(await w.received(), [frame({ body: say('John Smith') })]);
    assert.equal(w.captures.length, 0);
  }
});

test('no other site’s encryption is touched', async () => {
  const w = await world(() => allow, { page: 'https://example.com/' });
  await w.send(frame({ body: say('John Smith') }));
  while (!w.ws.wire.length) await new Promise((r) => setTimeout(r, 2));
  assert.ok(!w.captures[0].raw.includes('John Smith'), 'the socket hook sees ciphertext, as before');
  assert.deepEqual((await w.received())[0], frame({ body: say('John Smith') }));
});
