// Copyright © 2026 Sonomos, Inc. All rights reserved.
// The consent decision end to end: the REAL content script's config pushed into
// the REAL page-world shim, in two bridged vm contexts, for each extension copy.
// (Unit tests of each half already exist; this pins that they agree.)
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import { FakeWindow, makeBrowserClasses, cloneIntoRealm } from './helpers/page-channel.js';

const read = p => readFile(new URL(`../${p}`, import.meta.url), 'utf8');
const GENERATED = await read('content/web-surfaces.generated.js');
const SHIM = await read('content/shim.js');
const CS = await read('content/content-script.js');

const EDGE_ADDONS_ID = 'lfmmhkkghindbnphkkfbhiinnanmmgjo';
const CHROME_STORE_ID = 'jkpchenllbgfknebokdncegdddknnbpp';
const EDGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0';
const FF_UA = 'Mozilla/5.0 (Windows NT 10.0; rv:140.0) Gecko/20100101 Firefox/140.0';
const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
const AI_URL = 'https://chat.openai.com/backend-api/conversation';
const BODY = JSON.stringify({ messages: [{ content: { content_type: 'text', parts: ['hi'] } }] });
const tick = () => new Promise(r => setTimeout(r, 15));

function chain({ id, userAgent, firefox = false, consentRecord = null, managed = null }) {
  const relayed = [], netCalls = [];
  // The two scripts talk over a MessagePort handed across in one window message
  // (content/shim.js, "the private channel"); each world has its own classes.
  const fakeWindow = new FakeWindow();
  const pageClasses = makeBrowserClasses(), extClasses = makeBrowserClasses();
  const location = { href: 'https://chat.openai.com/', origin: 'https://chat.openai.com', hostname: 'chat.openai.com' };
  const storage = {
    local: { get: async () => ({ dataSharingConsent: consentRecord }) },
    session: { get: async () => ({}) },
    managed: { get: async () => { if (managed === null) throw new Error('no managed schema'); return managed; } },
    onChanged: { addListener() {} }
  };
  const verdict = { ok: true, receipt: { decision: 'allow', redactedCount: 0 } };
  const runtime = {
    id,
    lastError: null,
    getURL: p => `${firefox ? 'moz-extension://uuid' : 'chrome-extension://abc'}/${p}`,
    sendMessage(message, cb) {
      relayed.push(message);
      if (firefox) return Promise.resolve(verdict);
      cb(verdict);
    }
  };
  const csSandbox = {
    location, navigator: { userAgent },
    console: { log() {}, warn() {}, debug() {}, error() {} },
    addEventListener() {},
    postMessage: (data, origin, transfer = []) => {
      const ports = transfer.map(p => pageClasses.MessagePort.adopt(p));
      for (const p of ports) p.receiveIn(v => cloneIntoRealm(shimSandbox, v));
      fakeWindow.dispatch(new pageClasses.MessageEvent('message', { data: cloneIntoRealm(shimSandbox, data), source: shimWin, ports, trusted: true }));
    },
    MessageChannel: class { constructor() { [this.port1, this.port2] = extClasses.MessagePort.pair(); this.port1.receiveIn(v => cloneIntoRealm(csSandbox, v)); } },
    setTimeout, clearTimeout,
    ...(firefox ? { browser: { runtime, storage }, chrome: { runtime: { lastError: null, sendMessage() {} } } } : { chrome: { runtime, storage } })
  };
  csSandbox.window = csSandbox;
  vm.createContext(csSandbox);

  const shimSandbox = {
    location, navigator: { userAgent },
    URL, TextEncoder, TextDecoder, btoa, atob, Response, Request, Headers, FormData, Blob, URLSearchParams, ReadableStream,
    Event: pageClasses.TestEvent, MessageEvent: pageClasses.MessageEvent, MessagePort: pageClasses.MessagePort,
    setTimeout, clearTimeout, console: csSandbox.console,
    fetch: async (...a) => { netCalls.push(a); return { __net: true }; },
    addEventListener: fakeWindow.addEventListener,
    removeEventListener: fakeWindow.removeEventListener,
    postMessage() {}
  };
  Object.defineProperty(shimSandbox, 'top', { get: () => shimWin });
  shimSandbox.window = shimSandbox;
  vm.createContext(shimSandbox);
  const shimWin = vm.runInContext('window', shimSandbox);

  // The manifest runs the MAIN-world shim first, then the isolated content script.
  for (const [ctx, src, name] of [[shimSandbox, GENERATED, 'gen'], [shimSandbox, SHIM, 'shim'], [csSandbox, GENERATED, 'gen'], [csSandbox, CS, 'cs']]) {
    vm.runInContext(src, ctx, { filename: name });
  }
  return { sandbox: shimSandbox, relayed, netCalls };
}
const send = world => world.sandbox.fetch(AI_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: BODY });

test('Chrome Web Store copy running in Edge: content-script config opens the shim, request is screened and relayed', async () => {
  for (const id of [CHROME_STORE_ID, 'abcdefghijklmnopabcdefghijklmnop']) {
    const w = chain({ id, userAgent: EDGE_UA });
    await tick();
    await send(w);
    assert.equal(w.relayed.length, 1, id);
    assert.equal(w.netCalls.length, 1, `${id}: allowed verdict releases the request`);
  }
});

test('Edge Add-ons copy without consent: blocked at the shim, nothing relayed or sent', async () => {
  const w = chain({ id: EDGE_ADDONS_ID, userAgent: EDGE_UA });
  await tick();
  await assert.rejects(send(w), /Data sharing/);
  assert.equal(w.relayed.length, 0);
  assert.equal(w.netCalls.length, 0);
});

test('Edge Add-ons copy with a recorded consent: relayed', async () => {
  const w = chain({ id: EDGE_ADDONS_ID, userAgent: EDGE_UA, consentRecord: { version: 1, granted: true, technical: false } });
  await tick();
  await send(w);
  assert.equal(w.relayed.length, 1);
});

test('Chrome unchanged: relayed with no consent record', async () => {
  const w = chain({ id: CHROME_STORE_ID, userAgent: CHROME_UA });
  await tick();
  await send(w);
  assert.equal(w.relayed.length, 1);
});

test('Firefox unchanged: blocked with no consent, relayed with an org grant from managed storage', async () => {
  const blocked = chain({ id: 'desktop-connector@sonomos.ai', userAgent: FF_UA, firefox: true });
  await tick();
  await assert.rejects(send(blocked), /Data sharing/);
  assert.equal(blocked.relayed.length, 0);
  const org = chain({ id: 'desktop-connector@sonomos.ai', userAgent: FF_UA, firefox: true, managed: { orgDataConsent: true } });
  await tick();
  await send(org);
  assert.equal(org.relayed.length, 1);
  const bad = chain({ id: 'desktop-connector@sonomos.ai', userAgent: FF_UA, firefox: true, managed: { orgDataConsent: 'true' } });
  await tick();
  await assert.rejects(send(bad), /Data sharing/);
});

test('the content script always sends an explicit boolean dataSharingAllowed, and the shim has no Edge user-agent rule', async () => {
  assert.doesNotMatch(SHIM, /Edg\\?\//, 'the shim must not decide consent from an Edge user agent');
  assert.ok(SHIM.split('\n').some(l => /^\s*let dataSharingAllowed = DEFAULT_DATA_SHARING_ALLOWED;/.test(l)), 'the shim starts from its one default');
  const initial = SHIM.split('\n').find(l => /^\s*const DEFAULT_DATA_SHARING_ALLOWED =/.test(l));
  assert.ok(initial, 'found the shim default');
  assert.doesNotMatch(initial, /Edg|Edge|Chrome/, 'the default line itself must not mention Edge');
  assert.match(initial, /Firefox/, 'only Firefox starts closed');
  assert.match(CS, /dataSharingAllowed: !requiresConsent/);
});
