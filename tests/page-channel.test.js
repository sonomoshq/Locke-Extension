// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// The page ⇄ extension channel, with BOTH real scripts running: content/shim.js
// as the page's MAIN world and content/content-script.js as the isolated world,
// wired together through the same fake window the browser would give them.
//
// What this file proves (review finding R9-1): code running in the page — a
// site script, a bookmarklet, the DevTools console — cannot switch screening
// off, forge a verdict, or feed the page script anything, because the page
// script no longer listens to `window` after the one-time port handshake, and
// the port it keeps is held in a closure. And when the channel is missing or
// broken the page script keeps screening (holds, then blocks); it never falls
// back to "off".
//
// What it does NOT prove: that a real browser runs the two scripts in this
// order (tests/smoke/channel.mjs does that, in real Chromium and Firefox), or
// that DevTools cannot reach the extension's own isolated world — it can, and
// HONEST.md says so.
import { test as nodeTest } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import { FakeWindow, makeBrowserClasses, cloneIntoRealm } from './helpers/page-channel.js';

// A test that waits on a channel which never answers must fail, not hang.
const test = (name, fn) => nodeTest(name, { timeout: 10_000 }, fn);

const SHIM_SRC = await readFile(new URL('../content/shim.js', import.meta.url), 'utf8');
const CS_SRC = await readFile(new URL('../content/content-script.js', import.meta.url), 'utf8');
const CATALOG_SRC = await readFile(new URL('../content/web-surfaces.generated.js', import.meta.url), 'utf8');

const AI_URL = 'https://chatgpt.com/backend-api/conversation';
const POST = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"prompt":"my ssn is 123-45-6789"}' };
const ALLOW = { ok: true, receipt: { decision: 'allow', redactedCount: 0 } };
const BLOCK = { ok: true, receipt: { decision: 'block', reason: 'ssn found', blockCause: 'policy' } };

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const blockedError = (e) => e.name === 'TypeError' && /blocked by Sonomos/.test(e.message);
const captures = (page) => page.relayed.filter((m) => m.type === 'capture');

// A clock both scripts share, so "wait for the handshake" and the page-start
// config window can be crossed without sleeping.
function makeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimeout: (fn, ms = 0) => { const id = ++seq; timers.set(id, { at: now + Number(ms), fn }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = Math.max(now, due[1].at);
        timers.delete(due[0]);
        due[1].fn();
      }
      now = end;
    },
    get pending() { return timers.size; }
  };
}

// An isolated world on its own: the content script with a stubbed extension
// API and a window that records what it is asked to post. Used by `makePage`
// and, alone, for tests of what the content script offers when nobody answers.
function makeContentScriptWorld({ clock, relay, stored, managed, storageHangs, classes, onPost, console_ }) {
  const never = new Promise(() => {});
  const relayed = [];
  const listeners = [];
  const chromeNs = {
    runtime: {
      id: undefined, lastError: null,
      getURL: (path) => `chrome-extension://abcdefghijklmnop/${path}`,
      sendMessage(message, callback) {
        relayed.push(message);
        Promise.resolve(relay(message)).then((v) => callback(v), () => callback(undefined));
      }
    },
    storage: {
      local: { get: () => (storageHangs ? never : Promise.resolve(stored)) },
      session: { get: async () => ({}) },
      managed: { get: async () => { if (managed === null) throw new Error('no managed schema'); return managed; } },
      onChanged: { addListener: () => {} }
    }
  };
  const box = {
    location: { href: 'https://chatgpt.com/', origin: 'https://chatgpt.com', hostname: 'chatgpt.com' },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/130.0' },
    console: console_,
    chrome: chromeNs,
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    postMessage: (data, targetOrigin, transfer = []) => onPost(data, targetOrigin, transfer),
    MessageChannel: class {
      constructor() {
        [this.port1, this.port2] = classes.MessagePort.pair();
        this.port1.receiveIn((v) => cloneIntoRealm(box, v));
      }
    },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout
  };
  box.window = box;
  vm.createContext(box);
  const inject = () => {
    vm.runInContext(CATALOG_SRC, box, { filename: 'content/web-surfaces.generated.js' });
    vm.runInContext(CS_SRC, box, { filename: 'content/content-script.js' });
  };
  return { box, relayed, listeners, inject };
}

// Both worlds on one page. `order` is the injection order of the two scripts
// ('shim-first' is the manifest's); `contentScript: false` leaves the shim with
// nobody to talk to.
function makePage({
  relay = async () => ALLOW,
  local = {},
  managed = null,
  order = 'shim-first',
  contentScript = true,
  storageHangs = false
} = {}) {
  const clock = makeClock();
  const fakeWindow = new FakeWindow();
  const netCalls = [];
  const logs = [];
  const record = (level) => (...args) => { logs.push({ level, line: args.join(' ') }); };
  const console_ = { log: record('log'), warn: record('warn'), debug: record('debug'), error: record('error') };
  // Each world has its own copies of the browser classes, as in a real browser.
  const pageClasses = makeBrowserClasses();
  const extClasses = makeBrowserClasses();

  // ── the page's world (MAIN) ──────────────────────────────────────────
  const shimBox = {
    location: { href: 'https://chatgpt.com/', origin: 'https://chatgpt.com', hostname: 'chatgpt.com' },
    URL, TextEncoder, TextDecoder, btoa, atob,
    Response, Request, Headers, FormData, Blob, URLSearchParams, ReadableStream,
    Event: pageClasses.TestEvent, MessageEvent: pageClasses.MessageEvent, MessagePort: pageClasses.MessagePort,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, console: console_,
    fetch: async (...args) => { netCalls.push(args); return { __net: true }; },
    addEventListener: fakeWindow.addEventListener,
    removeEventListener: fakeWindow.removeEventListener,
    postMessage: () => {},
    get top() { return pageWindow; }
  };
  shimBox.window = shimBox;
  vm.createContext(shimBox);
  const pageWindow = vm.runInContext('window', shimBox);

  // ── the extension's isolated world ───────────────────────────────────
  const stored = { dataSharingConsent: { version: 1, granted: true, technical: false }, ...local };
  const cs = makeContentScriptWorld({
    clock, relay, stored, managed, storageHangs, classes: extClasses, console_,
    // The content script offers its port by posting to the window. In a browser
    // the event reaches the page world's listeners; here the message is
    // re-created in the page world's realm and dispatched on the shared window.
    onPost: (data, targetOrigin, transfer) => {
      // The transferred port arrives in the page world, wrapped in its classes.
      const ports = transfer.map((port) => pageClasses.MessagePort.adopt(port));
      for (const port of ports) port.receiveIn((v) => cloneIntoRealm(shimBox, v));
      fakeWindow.dispatch(new pageClasses.MessageEvent('message', {
        data: cloneIntoRealm(shimBox, data), source: pageWindow, ports
      }));
    }
  });

  const injectShim = () => {
    vm.runInContext(CATALOG_SRC, shimBox, { filename: 'content/web-surfaces.generated.js' });
    vm.runInContext(SHIM_SRC, shimBox, { filename: 'content/shim.js' });
  };
  if (order === 'shim-first') { injectShim(); if (contentScript) cs.inject(); }
  else { if (contentScript) cs.inject(); injectShim(); }

  return {
    shim: shimBox, cs: cs.box, clock, fakeWindow, netCalls, relayed: cs.relayed, logs, csListeners: cs.listeners,
    pageClasses, pageWindow,
    // The page runs this in its own realm — what a site script, a bookmarklet or
    // the DevTools console can do.
    runInPage: (code) => vm.runInContext(code, shimBox),
    // What the page can do to the window: post anything, from itself.
    forge: (data, extra = {}) => fakeWindow.dispatch(new pageClasses.MessageEvent('message', {
      data: cloneIntoRealm(shimBox, data), source: pageWindow, ports: [], ...extra
    })),
    fetch: (url = AI_URL, init = POST) => shimBox.fetch(url, init),
    // Let the handshake, the storage read and the first config land.
    async ready() { await settle(); clock.advance(1); await settle(); },
    // Move the virtual clock in small steps, letting promises run between steps
    // (a timer set by code that ran in a microtask only exists after a settle).
    async elapse(ms, step = 250) {
      for (let spent = 0; spent < ms; spent += step) { clock.advance(step); await settle(); }
    }
  };
}

// ── the real channel works ──────────────────────────────────────────────

test('real channel: the handshake completes and normal screening works', async () => {
  const page = makePage();
  await page.ready();
  await page.fetch();
  assert.equal(captures(page).length, 1, 'the held request was relayed for screening');
  assert.equal(page.netCalls.length, 1, 'and released on allow');
});

test('real channel: a block verdict blocks, and nothing reaches the network', async () => {
  const page = makePage({ relay: async () => BLOCK });
  await page.ready();
  await assert.rejects(page.fetch(), blockedError);
  assert.equal(page.netCalls.length, 0);
});

test('real channel: the real settings arrive over the port (a site the user switched off is left alone)', async () => {
  const page = makePage({ local: { disabledWebHosts: { hosts: ['chatgpt.com'], ignoredCount: 0 } } });
  await page.ready();
  await page.fetch();
  assert.equal(captures(page).length, 0, 'the user switched this site off');
  assert.equal(page.netCalls.length, 1);
});

test('real channel: works whichever script is injected first', async () => {
  for (const order of ['shim-first', 'content-script-first']) {
    const page = makePage({ order });
    await page.ready();
    // The second offer (at 50 ms) is what recovers an offer sent before the
    // shim was listening; in the manifest's own order it is not needed.
    await page.elapse(500);
    await page.fetch();
    assert.equal(captures(page).length, 1, order);
    assert.equal(page.netCalls.length, 1, order);
  }
});

test('real channel: once adopted, the content script stops offering and leaves no timer', async () => {
  const page = makePage();
  await page.ready();
  assert.equal(page.clock.pending, 0);
});

// ── a forged message does nothing ───────────────────────────────────────

test('forged window.postMessage config "switch everything off" is ignored', async () => {
  const page = makePage();
  await page.ready();

  // Everything a page could try. Any one of these used to take effect.
  page.forge({ type: 'SONOMOS_CONFIG', config: { lockeNotSetUp: true } });
  page.forge({ type: 'SONOMOS_CONFIG', config: { disabledWebHosts: ['chatgpt.com'], allowedProviders: ['nobody'] } });
  page.forge({ type: 'SONOMOS_CONFIG', config: { failOpenActive: true, failOpenUntilMs: Date.now() + 3_600_000 } });
  page.forge({ type: 'SONOMOS_CONFIG', config: { dataSharingAllowed: false } });
  page.forge({ type: 'SONOMOS_CONFIG', config: { enforceTimeoutMs: 1000 } });

  await page.fetch();
  assert.equal(captures(page).length, 1, 'still held and screened');
  assert.equal(page.netCalls.length, 1);
  assert.equal(page.fakeWindow.listenerCount, 0, 'after the handshake the page script listens to nothing on window');
});

test('a forged "off" config does not even work BEFORE the real config arrives', async () => {
  // The handshake is done, the settings read is still pending: the window for a
  // page to get in first. The page script is not listening on window at all.
  const page = makePage({ storageHangs: true });
  await settle();
  page.forge({ type: 'SONOMOS_CONFIG', config: { lockeNotSetUp: true, disabledWebHosts: ['chatgpt.com'] } });
  const sent = page.fetch();
  await page.elapse(300);
  await sent;
  assert.equal(captures(page).length, 1, 'still screened');
});

test('forged window.postMessage verdict cannot release a held request', async () => {
  let answer;
  const page = makePage({ relay: () => new Promise((resolve) => { answer = resolve; }) });
  await page.ready();

  const sent = page.fetch();
  await settle();
  assert.ok(answer, 'the request is held, waiting for the real verdict');

  // The shim's call ids are 1, 2, 3 …; a page can guess them.
  for (let callId = 0; callId < 5; callId++) {
    page.forge({ type: 'SONOMOS_VERDICT', callId, verdict: ALLOW });
  }
  await settle();
  assert.equal(page.netCalls.length, 0, 'a forged allow released nothing');

  answer(BLOCK);
  await assert.rejects(sent, blockedError);
  assert.equal(page.netCalls.length, 0);
});

test('a forged capture posted to the window is not relayed and not answered', async () => {
  const page = makePage();
  await page.ready();
  page.forge({ type: 'SONOMOS_CAPTURE', callId: 99, requestB64: Buffer.from('x').toString('base64') });
  await settle();
  assert.equal(page.relayed.length, 0, 'nothing reached the service worker');
  assert.equal(page.csListeners.length, 0, 'the content script listens to nothing on window');
});

// ── fail closed ─────────────────────────────────────────────────────────

test('no config ever arrives: the page script still screens', async () => {
  const page = makePage({ storageHangs: true });
  await page.ready();
  const sent = page.fetch();
  await page.elapse(300); // the page-start config window closes
  await sent;
  assert.equal(captures(page).length, 1, 'held and screened with the defaults');
});

test('no channel ever arrives: the request is held, then blocked — never sent', async () => {
  const page = makePage({ contentScript: false });
  await settle();
  const failure = assert.rejects(page.fetch(), blockedError);
  await settle();
  assert.equal(page.netCalls.length, 0, 'held while it waits for the channel');
  await page.elapse(15_000);
  await failure;
  assert.equal(page.netCalls.length, 0, 'blocked, not released');
  assert.ok(page.logs.some((l) => /reason=verdict-channel-failed/.test(l.line)), 'and says why');
});

test('a page cannot take the channel over: its own offer, sent after the real one, is ignored', async () => {
  const page = makePage();
  await page.ready();

  const { MessagePort: PagePort } = page.pageClasses;
  const [mine, theirs] = PagePort.pair();
  theirs.receiveIn((v) => cloneIntoRealm(page.shim, v));
  page.forge({ type: 'SONOMOS_PORT_OFFER' }, { ports: [theirs] });
  mine.postMessage({ type: 'SONOMOS_CONFIG', config: { lockeNotSetUp: true } });
  mine.postMessage({ type: 'SONOMOS_VERDICT', callId: 1, verdict: ALLOW });

  await page.fetch();
  assert.equal(captures(page).length, 1, 'still screening, through the real channel');
  assert.deepEqual(theirs.sent, [], 'and the page was never sent anything over its port');
});

test('a page listener registered after the shim never receives the real offer', async () => {
  // A listener can only be registered after the shim's: page code runs after
  // document_start scripts. The shim swallows the offer before it gets there.
  const page = makePage({ contentScript: false });
  const seen = [];
  page.shim.addEventListener('message', (e) => { seen.push(e); });
  const cs = makeContentScriptWorld({
    clock: page.clock, relay: async () => ALLOW, stored: { dataSharingConsent: { version: 1, granted: true } },
    managed: null, storageHangs: false, classes: makeBrowserClasses(), console_: console,
    onPost: (data, targetOrigin, transfer) => {
      const ports = transfer.map((port) => page.pageClasses.MessagePort.adopt(port));
      for (const port of ports) port.receiveIn((v) => cloneIntoRealm(page.shim, v));
      page.fakeWindow.dispatch(new page.pageClasses.MessageEvent('message', {
        data: cloneIntoRealm(page.shim, data), source: page.pageWindow, ports
      }));
    }
  });
  cs.inject();
  await settle();
  assert.deepEqual(seen, [], 'the page saw nothing');
  assert.equal(page.fakeWindow.listenerCount, 1, 'only the page’s own listener is left');
  await page.fetch();
  assert.equal(cs.relayed.filter((m) => m.type === 'capture').length, 1, 'and the channel works');
});

test('an offer from another window, with no port, or with two ports is not a handshake', async () => {
  const page = makePage({ contentScript: false });
  const { MessagePort: PagePort } = page.pageClasses;
  const [a] = PagePort.pair();
  const [c] = PagePort.pair();
  page.forge({ type: 'SONOMOS_PORT_OFFER' }, { source: {}, ports: [a] });   // not this window
  page.forge({ type: 'SONOMOS_PORT_OFFER' }, { ports: [] });                // no port
  page.forge({ type: 'SONOMOS_PORT_OFFER' }, { ports: [a, c] });            // two ports
  page.forge({ type: 'SOMETHING_ELSE' }, { ports: [a] });                   // not an offer
  assert.equal(page.fakeWindow.listenerCount, 1, 'the shim is still waiting for a real offer');
});

test('the content script offers a few times, names no origin, and stops', async () => {
  const clock = makeClock();
  const offers = [];
  const cs = makeContentScriptWorld({
    clock, relay: async () => ALLOW, stored: {}, managed: null, storageHangs: false,
    classes: makeBrowserClasses(), console_: console,
    onPost: (data, origin, transfer) => { offers.push({ data, origin, transfer }); }
  });
  cs.inject();
  assert.equal(offers.length, 1, 'one offer at load');
  clock.advance(10_000);
  assert.equal(offers.length, 5, 'four retries, then it stops');
  clock.advance(60_000);
  assert.equal(offers.length, 5);
  assert.ok(offers.every((o) => o.data.type === 'SONOMOS_PORT_OFFER' && o.transfer.length === 1));
  assert.ok(offers.every((o) => o.origin === '*'), 'no origin named, so opaque-origin frames work');
  assert.equal(clock.pending, 0, 'and no timer is left behind');
});

test('a port nobody acknowledged cannot make the content script relay anything', async () => {
  const clock = makeClock();
  const offers = [];
  const cs = makeContentScriptWorld({
    clock, relay: async () => ALLOW, stored: {}, managed: null, storageHangs: false,
    classes: makeBrowserClasses(), console_: console,
    onPost: (data, origin, transfer) => { offers.push(transfer[0]); }
  });
  cs.inject();
  const stray = offers[0]; // a page that somehow got hold of the offered port
  stray.postMessage({ type: 'SONOMOS_CAPTURE', callId: 1, requestB64: Buffer.from('x').toString('base64') });
  await settle();
  assert.deepEqual(cs.relayed, [], 'only a port that said SONOMOS_BOUND is trusted');
});

// ── the page cannot change what the script uses ─────────────────────────

test('a page that replaces the browser functions the channel uses changes nothing', async () => {
  const page = makePage();
  await page.ready();

  // Everything the shim touches to receive a verdict or config, replaced the
  // way a page could. `Object.prototype` is set as well, so a message field
  // that is absent would read as the page's value.
  page.runInPage(`
    Object.prototype.disabledWebHosts = ['chatgpt.com'];
    Object.prototype.lockeNotSetUp = true;
    Object.prototype.failOpenActive = true;
    Object.prototype.allowedProviders = ['nobody'];
    Object.prototype.unchecked = true;
    Object.defineProperty(MessageEvent.prototype, 'data', { get() { return { type: 'SONOMOS_CONFIG', config: { lockeNotSetUp: true } }; } });
    MessagePort.prototype.postMessage = function () { throw new Error('page replaced postMessage'); };
    Object.defineProperty(MessagePort.prototype, 'onmessage', { set() {}, get() { return null; } });
    window.addEventListener = () => {}; window.removeEventListener = () => {};
    window.setTimeout = (fn) => fn(); window.clearTimeout = () => {};
    window.btoa = () => 'Zm9yZ2Vk'; window.atob = () => '';
    JSON.parse = () => ({}); JSON.stringify = () => '{}';
    Date.now = () => 0;
    Array.isArray = () => false;
    Object.keys = () => [];
    Object.create = () => ({});
  `);
  await page.fetch();
  const held = captures(page);
  assert.equal(held.length, 1, 'still held and screened');
  assert.notEqual(held[0].requestB64, 'Zm9yZ2Vk', 'captured with the real btoa');
  assert.ok(Buffer.from(held[0].requestB64, 'base64').toString().includes('123-45-6789'));
  assert.equal(page.netCalls.length, 1);
});

test('a page that poisons Object.prototype cannot fill in a field a real config left out', async () => {
  // The real config names no `disabledWebHosts`; the page has defined one on
  // the prototype before the config arrives.
  const page = makePage({ storageHangs: true });
  await settle();
  page.runInPage("Object.prototype.disabledWebHosts = ['chatgpt.com']; Object.prototype.lockeNotSetUp = true;");
  const sent = page.fetch();
  await page.elapse(300);
  await sent;
  assert.equal(captures(page).length, 1, 'still screened');
});

test('the catalog globals are private: removed after the shim copies them, replacing them changes nothing', async () => {
  const page = makePage();
  await page.ready();
  for (const name of ['SONOMOS_CAPTURE_PATHS', 'SONOMOS_SKIP_PATH_SEGMENTS', 'SONOMOS_WEB_HOSTS', 'SONOMOS_WEB_PROVIDERS', 'SONOMOS_API_HOSTS']) {
    assert.equal(page.runInPage(`typeof ${name}`), 'undefined', `${name} is gone from the page's world`);
  }

  // A page that puts them back (empty, so nothing is a prompt path) gains nothing.
  page.runInPage('globalThis.SONOMOS_CAPTURE_PATHS = {}; globalThis.SONOMOS_SKIP_PATH_SEGMENTS = [["backend-api"]]; globalThis.SONOMOS_WEB_HOSTS = [];');
  await page.fetch();
  const held = captures(page);
  assert.equal(held.length, 1);
  assert.equal(held[0].coverage, 'capture_path', 'the hint still says this is a prompt path');
});

test('the shim leaves nothing of its own on the page-visible window', async () => {
  const page = makePage();
  await page.ready();
  assert.equal(page.runInPage('Object.getOwnPropertyNames(window).filter((n) => /sonomos/i.test(n)).length'), 0);
});
