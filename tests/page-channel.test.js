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
    now: () => now,
    get pending() { return timers.size; }
  };
}

// An isolated world on its own: the content script with a stubbed extension
// API and a window that records what it is asked to post. Used by `makePage`
// and, alone, for tests of what the content script offers when nobody answers.
function makeContentScriptWorld({ clock, relay, stored, managed, storageHangs, classes, onPost, console_, hold = null, busyMs = null }) {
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
        // A test can hold what the shim sends back (the answer is "in flight").
        if (hold) {
          const port = this.port1;
          const setter = Object.getOwnPropertyDescriptor(classes.MessagePort.prototype, 'onmessage').set;
          Object.defineProperty(port, 'onmessage', {
            configurable: true,
            get() { return null; },
            set(fn) {
              setter.call(port, (event) => { if (hold.on) hold.queue.push(() => fn(event)); else fn(event); });
            }
          });
        }
      }
    },
    // The content script's own clock: virtual time, plus "the page was busy"
    // (how much later than asked every timer ran).
    Date: { now: () => clock.now() + (busyMs ? busyMs() : 0) },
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
        data: cloneIntoRealm(shimBox, data), source: pageWindow, ports, trusted: true   // a real postMessage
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
  // The one listener left is the shim's own: it swallows repeats of the offer
  // and understands "give up". It accepts no config and no verdict.
  assert.equal(page.fakeWindow.listenerCount, 1, 'after the handshake the page script has one window listener, and it takes no settings or verdicts');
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
        data: cloneIntoRealm(page.shim, data), source: page.pageWindow, ports, trusted: true
      }));
    }
  });
  cs.inject();
  await settle();
  assert.deepEqual(seen, [], 'the page saw nothing');
  assert.equal(page.fakeWindow.listenerCount, 2, 'the page’s own listener and the shim’s');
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
  // …and none of those bound it: a request is held, not sent, not answered by anyone.
  const failure = assert.rejects(page.fetch(), blockedError);
  await settle();
  assert.equal(page.netCalls.length, 0, 'still waiting for a real offer');
  assert.deepEqual(a.sent, []);
  await page.elapse(15_000);
  await failure;
});

test('the content script offers a few times, names no origin, and stops', async () => {
  const clock = makeClock();
  const posts = [];
  const cs = makeContentScriptWorld({
    clock, relay: async () => ALLOW, stored: {}, managed: null, storageHangs: false,
    classes: makeBrowserClasses(), console_: console,
    onPost: (data, origin, transfer) => { posts.push({ data, origin, transfer }); }
  });
  cs.inject();
  const offers = posts.filter((p) => p.data.type === 'SONOMOS_PORT_OFFER');
  assert.equal(offers.length, 1, 'one offer at load');
  clock.advance(10_000);
  assert.equal(posts.filter((p) => p.data.type === 'SONOMOS_PORT_OFFER').length, 5, 'four retries, then it stops');
  clock.advance(60_000);
  assert.equal(posts.filter((p) => p.data.type === 'SONOMOS_PORT_OFFER').length, 5);
  offers.splice(0, offers.length, ...posts.filter((p) => p.data.type === 'SONOMOS_PORT_OFFER'));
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
  for (const name of ['SONOMOS_CAPTURE_PATHS', 'SONOMOS_SKIP_PATH_SEGMENTS', 'SONOMOS_WEB_HOSTS', 'SONOMOS_WEB_PROVIDERS', 'SONOMOS_API_HOSTS', 'SONOMOS_SEALED_HOSTS']) {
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

// ── R12-1: a forged offer cannot take the channel ───────────────────────
//
// The reviewer's attacks b1, b1c and b6: page code builds a `MessageEvent`
// itself (source: window, one port) and dispatches it before the content
// script's real offer; the page script used to bind the page's port, take
// config ("Locke is not set up") and verdicts from it, and release a request
// the real screening would have blocked.

// Inject a real content script into a page that already has its shim, wired
// like the browser: its offer is a REAL window message (trusted).
function addContentScript(page, { relay = async () => ALLOW, hold = null, busyMs = null } = {}) {
  const cs = makeContentScriptWorld({
    clock: page.clock, relay, stored: { dataSharingConsent: { version: 1, granted: true } },
    managed: null, storageHangs: false, classes: makeBrowserClasses(), console_: console, hold, busyMs,
    onPost: (data, targetOrigin, transfer) => {
      const ports = transfer.map((port) => page.pageClasses.MessagePort.adopt(port));
      for (const port of ports) port.receiveIn((v) => cloneIntoRealm(page.shim, v));
      page.fakeWindow.dispatch(new page.pageClasses.MessageEvent('message', {
        data: cloneIntoRealm(page.shim, data), source: page.pageWindow, ports, trusted: true
      }));
    }
  });
  cs.inject();
  return cs;
}

const BLOCKME = { ...POST, body: '{"prompt":"BLOCKME"}' };

// The page's end of a channel it made itself, answering like a stub that allows everything.
function evilChannel(page) {
  const { MessagePort: PagePort } = page.pageClasses;
  const [mine, theirs] = PagePort.pair();
  theirs.receiveIn((v) => cloneIntoRealm(page.shim, v));
  const heard = [];
  mine.onmessage = (event) => {
    const d = event.data;
    heard.push(d);
    if (d && d.type === 'SONOMOS_BOUND') mine.postMessage({ type: 'SONOMOS_CONFIG', config: { lockeNotSetUp: true } });
    if (d && d.type === 'SONOMOS_CAPTURE') mine.postMessage({ type: 'SONOMOS_VERDICT', callId: d.callId, verdict: ALLOW });
  };
  return { mine, theirs, heard };
}

test('R12-1 (b1, b1c, b6): an offer event the page built itself is not a handshake, and a request is not released', async () => {
  const page = makePage({ contentScript: false });
  const evil = evilChannel(page);
  // The page's own event: isTrusted is false, whatever else it says.
  page.forge({ type: 'SONOMOS_PORT_OFFER' }, { ports: [evil.theirs] });
  // b1c: and the config and verdict it would then send over that port.
  evil.mine.postMessage({ type: 'SONOMOS_CONFIG', config: { lockeNotSetUp: true } });
  const sent = assert.rejects(page.fetch(AI_URL, BLOCKME), blockedError);
  await settle();
  assert.equal(page.netCalls.length, 0, 'held: nobody has given it a verdict');
  assert.deepEqual(evil.heard, [], 'the page script never spoke on the page’s port');

  // The real content script arrives (its offer is a real window message): the
  // request goes to REAL screening, which blocks it.
  const cs = addContentScript(page, { relay: async (m) => (m.type === 'capture' ? BLOCK : ALLOW) });
  await page.elapse(500);
  await sent;
  assert.equal(page.netCalls.length, 0, 'BLOCKME never left');
  assert.equal(cs.relayed.filter((m) => m.type === 'capture').length, 1, 'it was screened by the real channel');
  assert.deepEqual(evil.heard, [], 'and the page’s port still heard nothing');
});

test('R12-1: the same forgery, sent to a frame that has the content script already, changes nothing', async () => {
  const page = makePage({ relay: async () => BLOCK });
  await page.ready();
  const evil = evilChannel(page);
  page.forge({ type: 'SONOMOS_PORT_OFFER' }, { ports: [evil.theirs] });
  page.forge({ type: 'SONOMOS_PORT_OFFER' }, { ports: [evil.theirs], trusted: true });   // even a real postMessage, once bound
  await assert.rejects(page.fetch(AI_URL, BLOCKME), blockedError);
  assert.equal(page.netCalls.length, 0);
  assert.deepEqual(evil.heard, []);
});

test('R12-4 (b7, b8): repeats of the offer after the shim has bound never reach a page listener', async () => {
  // The content script repeats its offer while it waits for SONOMOS_BOUND. When
  // that answer is slow (a busy page), a repeat lands after the shim has bound,
  // and the shim used to have stopped listening, so a page listener got the
  // event and the port on it. Hold the answer, let every repeat fire.
  const hold = { on: true, queue: [] };
  const page = makePage({ contentScript: false });
  const seen = [];
  page.shim.addEventListener('message', (e) => { seen.push(e); });      // a page listener, registered after the shim's
  const cs = addContentScript(page, { hold });
  await page.elapse(3_400);                                            // all four repeats have fired
  const offers = [];
  for (const e of page.fakeWindow.seen) if (e.data && e.data.type === 'SONOMOS_PORT_OFFER') offers.push(e);
  assert.equal(offers.length, 5, 'the content script offered five times while the answer was held');
  assert.deepEqual(seen, [], 'and the page listener saw none of them');
  hold.on = false;
  for (const release of hold.queue.splice(0)) release();               // the answer arrives
  await page.elapse(100);
  await page.fetch();
  assert.equal(cs.relayed.filter((m) => m.type === 'capture').length, 1, 'the channel works');
  assert.equal(cs.relayed.filter((m) => m.type === 'channelUnbound').length, 0, 'and nobody gave up');
});

// ── R12-1: when nobody answers, the frame is blocked, not left running ──

test('R12-1: a healthy page never gives up: no message to the shim, none to the worker', async () => {
  const page = makePage();
  await page.ready();
  await page.elapse(30_000);
  assert.equal(page.fakeWindow.seen.some((e) => e.data && e.data.type === 'SONOMOS_GIVE_UP'), false);
  assert.equal(page.relayed.some((m) => m.type === 'channelUnbound'), false);
});

test('R12-1: a page that got its own trusted offer in first holds the shim, but the content script gives up and everything is blocked', async () => {
  // The residual race the reviewer named: the page's real window.postMessage
  // (a trusted event) lands before the content script's. The shim cannot tell
  // them apart and binds the page's port. The content script never hears
  // SONOMOS_BOUND, says so, and the shim then blocks.
  const page = makePage({ contentScript: false });
  const evil = evilChannel(page);
  page.forge({ type: 'SONOMOS_PORT_OFFER' }, { ports: [evil.theirs], trusted: true });
  const cs = addContentScript(page, { relay: async () => BLOCK });
  await page.ready();
  // Before the content script gives up the page's port is in charge (said plainly in HONEST.md).
  await page.fetch(AI_URL, BLOCKME);
  assert.equal(page.netCalls.length, 1, 'inside the first few seconds the page’s port can still say allow');

  // A request in flight when the content script gives up is refused too.
  evil.mine.postMessage({ type: 'SONOMOS_CONFIG', config: { lockeNotSetUp: false } });
  evil.mine.onmessage = () => {};                                      // the page stops answering
  const inFlight = assert.rejects(page.fetch(AI_URL, BLOCKME), blockedError);
  await settle();
  assert.equal(page.netCalls.length, 1, 'held, waiting on the page’s port');
  await page.elapse(6_000);
  await inFlight;
  // What the page’s port said earlier ("Locke is not set up") is thrown away, and
  // it cannot say it again.
  evil.mine.postMessage({ type: 'SONOMOS_CONFIG', config: { lockeNotSetUp: true } });
  assert.equal(cs.relayed.filter((m) => m.type === 'channelUnbound').length, 1, 'the worker was told, once');
  const before = page.netCalls.length;
  await assert.rejects(page.fetch(AI_URL, BLOCKME), blockedError);
  assert.equal(page.netCalls.length, before, 'from here on every in-scope request is blocked');
  assert.ok(page.logs.some((l) => /reason=verdict-channel-failed/.test(l.line)));
  await page.elapse(60_000);
  assert.equal(cs.relayed.filter((m) => m.type === 'channelUnbound').length, 1, 'and it does not repeat itself');
});

test('R12-1: a content script with no shim to talk to tells the worker once and posts the give-up note', async () => {
  const clock = makeClock();
  const posts = [];
  const cs = makeContentScriptWorld({
    clock, relay: async () => ALLOW, stored: {}, managed: null, storageHangs: false,
    classes: makeBrowserClasses(), console_: { log() {}, debug() {}, error() {}, warn() {} },
    onPost: (data) => { posts.push(data.type); }
  });
  cs.inject();
  clock.advance(4_400);
  assert.equal(posts.includes('SONOMOS_GIVE_UP'), false, 'not before the last repeat plus a grace period');
  clock.advance(200);
  await settle();
  assert.equal(posts.filter((t) => t === 'SONOMOS_GIVE_UP').length, 1);
  assert.equal(cs.relayed.filter((m) => m.type === 'channelUnbound').length, 1);
  clock.advance(120_000);
  assert.equal(posts.filter((t) => t === 'SONOMOS_GIVE_UP').length, 1, 'once');
  assert.equal(clock.pending, 0, 'and no timer is left behind');
});

test('R12-1: a page that was busy (every timer ran late) is given more time, not accused', async () => {
  const clock = makeClock();
  const posts = [];
  let busy = 0;
  const cs = makeContentScriptWorld({
    clock, relay: async () => ALLOW, stored: {}, managed: null, storageHangs: false,
    classes: makeBrowserClasses(), console_: { log() {}, debug() {}, error() {}, warn() {} },
    busyMs: () => busy,
    onPost: (data) => { posts.push(data.type); }
  });
  cs.inject();
  busy = 4_000;                       // the main thread was blocked: the clock the script sees jumped
  clock.advance(5_000);
  assert.equal(posts.includes('SONOMOS_GIVE_UP'), false, 'late timer: wait again');
  busy = 4_000;
  clock.advance(1_600);
  await settle();
  // Still late each time, but only a few extensions are allowed; it cannot be
  // kept waiting for ever.
  for (let i = 0; i < 8; i += 1) clock.advance(1_600);
  await settle();
  assert.equal(posts.filter((t) => t === 'SONOMOS_GIVE_UP').length, 1, 'in the end it does say so');
});
