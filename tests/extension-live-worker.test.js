// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { NATIVE_HOST, PRIVATE_NOTICE_SHOWN_KEY } from '../shared/constants.js';

// The real service worker, with a stub browser, for the "extension live" wiring:
// the long-lived native port opens at start-up and says what the contract says,
// the 30 s alarm keeps saying it, permission changes and the popup make it say
// it again, an old host does no harm, the existing request relay is untouched,
// and the member notice shows only when the PC is team-locked and the extension
// is not allowed in private windows.
//
// Like tests/service-worker.test.js this file is its own process, so the one
// import of the worker below is ours.

const store = { local: {}, session: {} };
let managed = null;                  // null: no managed schema (throws), else the policy object
let installType = 'normal';
let incognitoAllowed = false;
let nativeHandler = (payload) => (payload.type === 'extension-live'
  ? { type: 'extension-live-ack', v: 1 }
  : { type: 'status', connected: true });
const nativeCalls = [];              // { host, port }
const registered = {};
const permissionListeners = { added: [], removed: [] };

const areaFor = (name) => ({
  get: async (keys) => {
    const bag = store[name];
    if (typeof keys === 'string') return { [keys]: bag[keys] };
    if (Array.isArray(keys)) {
      const out = {};
      for (const k of keys) if (bag[k] !== undefined) out[k] = bag[k];
      return out;
    }
    return { ...bag };
  },
  set: async (obj) => { Object.assign(store[name], obj); },
  remove: async (key) => { delete store[name][key]; }
});
const on = (name) => ({ addListener: (fn) => { registered[name] = fn; } });

const alarmRegistry = new Map();
const alarmCreates = [];

globalThis.chrome = {
  runtime: {
    id: 'locke-extension-id',
    lastError: null,
    getManifest: () => ({ version: '2.0.0' }),
    onMessage: on('message'),
    onInstalled: on('installed'),
    onStartup: on('startup'),
    sendMessage: () => Promise.resolve(),
    connectNative: (host) => {
      const messages = new Set();
      const disconnects = new Set();
      const port = {
        posted: [],
        closed: false,
        onMessage: { addListener: (fn) => messages.add(fn), removeListener: (fn) => messages.delete(fn) },
        onDisconnect: { addListener: (fn) => disconnects.add(fn), removeListener: (fn) => disconnects.delete(fn) },
        disconnect() { this.closed = true; },
        hostExits() { this.closed = true; for (const fn of [...disconnects]) fn(port); },
        postMessage(payload) {
          if (port.closed) throw new Error('Attempting to use a disconnected port object');
          port.posted.push(payload);
          const response = nativeHandler(payload);
          if (response === undefined) return;
          queueMicrotask(() => { for (const fn of [...messages]) fn(response); });
        }
      };
      nativeCalls.push({ host, port });
      return port;
    }
  },
  extension: { isAllowedIncognitoAccess: async () => incognitoAllowed },
  management: { getSelf: async () => ({ installType }) },
  permissions: {
    onAdded: { addListener: (fn) => permissionListeners.added.push(fn) },
    onRemoved: { addListener: (fn) => permissionListeners.removed.push(fn) }
  },
  storage: {
    local: areaFor('local'),
    session: areaFor('session'),
    managed: { get: async () => { if (managed === null) throw new Error('no managed schema'); return managed; } },
    onChanged: on('storageChanged')
  },
  alarms: {
    create: async (name, info) => { alarmCreates.push({ name, info }); alarmRegistry.set(name, { name, ...info }); },
    get: async (name) => alarmRegistry.get(name),
    onAlarm: on('alarm')
  },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} }
};

await import('../background/service-worker.js');
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));
await settle();

const LIVE_ALARM = 'sonomos-extension-live';
const livePorts = () => nativeCalls.filter((c) => c.port.posted.some((m) => m.type === 'extension-live'));
const liveMessages = () => livePorts().flatMap((c) => c.port.posted.filter((m) => m.type === 'extension-live'));
const lastLiveMessage = () => liveMessages().at(-1);
const openLivePort = () => livePorts().map((c) => c.port).find((p) => !p.closed);

const TRUSTED = { id: 'locke-extension-id', tab: { id: 4 } };
function deliver(message, sender) {
  return new Promise((resolve) => {
    let answered = false;
    const kept = registered.message(message, sender, (response) => { answered = true; resolve(response); });
    if (kept !== true) setImmediate(() => { if (!answered) resolve('no-answer'); });
  });
}
const siteSender = (url, over = {}) => ({ ...TRUSTED, frameId: 0, tab: { id: 4, url, incognito: false }, ...over });

// ── the port and the message ───────────────────────────────────────

test('extension-live worker: on start-up one port opens to the Locke host and says exactly the contract message', () => {
  const ports = livePorts();
  assert.equal(ports.length, 1, 'one long-lived port');
  assert.equal(ports[0].host, NATIVE_HOST);
  assert.deepEqual(ports[0].port.posted[0], {
    type: 'extension-live', v: 1, browser: 'chrome', private_allowed: false
  });
  assert.deepEqual(Object.keys(ports[0].port.posted[0]), ['type', 'v', 'browser', 'private_allowed']);
  assert.equal(ports[0].port.closed, false);
});

test('extension-live worker: a 30 s alarm of its own is armed, separate from the health and presence alarms', () => {
  const mine = alarmCreates.filter((c) => c.name === LIVE_ALARM);
  assert.ok(mine.length >= 1, 'armed at start-up');
  assert.equal(mine[0].info.periodInMinutes, 0.5);
  assert.notEqual(LIVE_ALARM, 'sonomos-desktop-heartbeat');
  assert.notEqual(LIVE_ALARM, 'sonomos-presence');
});

test('extension-live worker: the alarm says it again on the same port, with the current answer', async () => {
  const before = liveMessages().length;
  const portsBefore = nativeCalls.length;
  incognitoAllowed = true;           // the member ticked the box meanwhile
  registered.alarm({ name: LIVE_ALARM });
  await settle();
  assert.equal(liveMessages().length, before + 1);
  assert.equal(lastLiveMessage().private_allowed, true);
  assert.equal(nativeCalls.length, portsBefore, 'no new port for a beat');
  incognitoAllowed = false;
});

test('extension-live worker: start-up, install, a permission change and the popup each say it again', async () => {
  let n = liveMessages().length;
  const expectMore = async (what) => { await settle(); assert.ok(liveMessages().length > n, what); n = liveMessages().length; };

  await registered.startup();
  await expectMore('onStartup');

  await registered.installed({ reason: 'update' });
  await expectMore('onInstalled');

  incognitoAllowed = true;
  for (const fn of permissionListeners.added) fn({ permissions: ['internal:privateBrowsingAllowed'] });
  await expectMore('permissions.onAdded');
  assert.equal(lastLiveMessage().private_allowed, true);
  incognitoAllowed = false;
  for (const fn of permissionListeners.removed) fn({ permissions: ['internal:privateBrowsingAllowed'] });
  await expectMore('permissions.onRemoved');
  assert.equal(lastLiveMessage().private_allowed, false);

  await deliver({ type: 'requestCheck' }, TRUSTED);
  await expectMore('the popup opening');
});

test('extension-live worker: the existing request relay is untouched and the live port survives it', async () => {
  const live = openLivePort();
  assert.ok(live, 'live port open before');
  const real = nativeHandler;
  nativeHandler = (payload) => (payload.type === 'capture'
    ? { type: 'receipt', receipt: { decision: 'allow', redactedCount: 0 } }
    : real(payload));
  const b64 = Buffer.from('POST /v1/messages HTTP/1.1\r\n\r\nhello').toString('base64');
  const answer = await deliver({ type: 'capture', requestB64: b64 }, TRUSTED);
  nativeHandler = real;
  assert.equal(answer.ok, true);
  assert.equal(answer.receipt.decision, 'allow');
  assert.equal(live.closed, false, 'the relay closes its own port, never the live one');
  const captureCall = nativeCalls.find((c) => c.port.posted.some((m) => m.type === 'capture'));
  assert.ok(captureCall && captureCall.port !== live, 'the capture used its own port');
  assert.equal(captureCall.port.posted.some((m) => m.type === 'extension-live'), false);
});

test('extension-live worker: a message from another extension cannot ask for the notice', async () => {
  const answer = await deliver({ type: 'privateNotice' }, { id: 'someone-else', frameId: 0, tab: { url: 'https://chatgpt.com/', incognito: false } });
  assert.equal(answer, 'no-answer');
});

// ── Firefox / Edge Add-ons: nothing without the technical part of consent ──

test('extension-live worker: where store consent applies, nothing is sent without the technical consent', async () => {
  chrome.runtime.getBrowserInfo = async () => ({ name: 'Firefox' });   // makes this the Firefox build
  chrome.permissions.getAll = async () => ({});
  try {
    openLivePort()?.hostExits();
    await settle();
    const sentBefore = liveMessages().length;
    store.local.dataSharingConsent = undefined;
    registered.alarm({ name: LIVE_ALARM });
    await settle();
    assert.equal(liveMessages().length, sentBefore, 'no consent: nothing is said');
    assert.equal(openLivePort(), undefined, 'and no port is held open');

    store.local.dataSharingConsent = { version: 1, granted: true, technical: false };
    registered.alarm({ name: LIVE_ALARM });
    await settle();
    assert.equal(liveMessages().length, sentBefore, 'data consent without the technical part: still nothing');

    store.local.dataSharingConsent = { version: 1, granted: true, technical: true };
    registered.alarm({ name: LIVE_ALARM });
    await settle();
    assert.equal(liveMessages().length, sentBefore + 1);
    assert.equal(lastLiveMessage().browser, 'firefox');
    assert.ok(openLivePort());
  } finally {
    delete chrome.runtime.getBrowserInfo;
    delete chrome.permissions.getAll;
    delete store.local.dataSharingConsent;
  }
});

// ── the member notice ──────────────────────────────────────────────

async function resetNotice() { delete store.session[PRIVATE_NOTICE_SHOWN_KEY]; }

test('notice: shown on a screened site when org-installed and not allowed in private windows, with the browser name', async () => {
  await resetNotice();
  managed = { heartbeatSeconds: 30 };         // what an IT-pushed install looks like
  incognitoAllowed = false;
  const answer = await deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/c/abc'));
  assert.deepEqual(answer, { show: true, browser: 'chrome' });
});

test('notice: also shown for an administrator-installed extension with no policy values', async () => {
  await resetNotice();
  managed = null; installType = 'admin';
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://claude.ai/new'))).show, true);
  installType = 'normal';
});

test('notice: not shown when the PC is not locked (a personal install)', async () => {
  await resetNotice();
  managed = null; installType = 'normal';
  assert.deepEqual(await deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/')), { show: false });
});

test('notice: not shown when the extension is already allowed in private windows, or that cannot be read', async () => {
  await resetNotice();
  managed = { heartbeatSeconds: 30 };
  incognitoAllowed = true;
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/'))).show, false);
  incognitoAllowed = false;
  const real = chrome.extension.isAllowedIncognitoAccess;
  chrome.extension.isAllowedIncognitoAccess = async () => { throw new Error('unavailable'); };
  try {
    assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/'))).show, false,
      'an unreadable answer is not a reason to tell the member anything');
  } finally { chrome.extension.isAllowedIncognitoAccess = real; }
});

test('notice: once per browser session per site, not once per tab', async () => {
  await resetNotice();
  managed = { heartbeatSeconds: 30 };
  incognitoAllowed = false;
  const asks = await Promise.all([
    deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/a')),
    deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/b')),
    deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/c'))
  ]);
  assert.equal(asks.filter((a) => a.show).length, 1, 'three tabs loading together: one notice');
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/d'))).show, false);
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://claude.ai/'))).show, true, 'another site is its own');
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://claude.ai/again'))).show, false);
  // The record is session storage: it goes when the browser closes.
  assert.deepEqual([...store.session[PRIVATE_NOTICE_SHOWN_KEY]].sort(), ['chatgpt.com', 'claude.ai']);
});

test('notice: the worker reads the address itself; a page cannot talk it into showing, and sub-frames and private tabs never show', async () => {
  managed = { heartbeatSeconds: 30 };
  incognitoAllowed = false;
  await resetNotice();
  assert.equal((await deliver({ type: 'privateNotice', host: 'chatgpt.com', url: 'https://chatgpt.com/' }, siteSender('https://example.com/'))).show, false,
    'a claim in the message is not believed; the tab address is');
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/', { frameId: 3 }))).show, false);
  assert.equal((await deliver({ type: 'privateNotice' }, { ...TRUSTED, frameId: 0, tab: { id: 4, url: 'https://chatgpt.com/', incognito: true } })).show, false);
  assert.equal((await deliver({ type: 'privateNotice' }, { ...TRUSTED, frameId: 0 })).show, false, 'no tab address at all');
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('not a url'))).show, false);
  assert.equal(store.session[PRIVATE_NOTICE_SHOWN_KEY], undefined, 'none of those used up the once-per-session notice');
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://chat.openai.com/'))).show, true, 'the real thing still shows');
});

// ── a host that says whether the PC is locked, and old hosts ───────

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function newPortWith(handler) {
  nativeHandler = handler;
  openLivePort()?.hostExits();
  await sleep(2100);                           // the short reconnect back-off
  registered.alarm({ name: LIVE_ALARM });
  await settle();
}

test('notice: a host that says the PC is not locked wins over an org-looking install', async () => {
  await resetNotice();
  managed = { heartbeatSeconds: 30 };
  incognitoAllowed = false;
  await newPortWith((p) => (p.type === 'extension-live' ? { type: 'extension-live-ack', v: 1, team_locked: false } : { type: 'status' }));
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/'))).show, false);
});

test('notice: a host that says the PC is locked shows it even with no policy values', async () => {
  await resetNotice();
  managed = null; installType = 'normal';
  incognitoAllowed = false;
  await newPortWith((p) => (p.type === 'extension-live' ? { type: 'extension-live-ack', v: 1, team_locked: true } : { type: 'status' }));
  assert.equal((await deliver({ type: 'privateNotice' }, siteSender('https://chatgpt.com/'))).show, true);
});

test('extension-live worker: an old host that answers with an error does no harm and is not hammered', async () => {
  let asked = 0;
  await newPortWith((p) => {
    if (p.type === 'extension-live') { asked += 1; return { type: 'error', code: 'bridge-error', message: 'unknown message type' }; }
    return { type: 'status', connected: true };
  });
  assert.equal(asked, 1);
  assert.equal(openLivePort(), undefined, 'the port is closed again');
  const connectsBefore = nativeCalls.length;
  for (let i = 0; i < 8; i += 1) { registered.alarm({ name: LIVE_ALARM }); await settle(); }
  assert.equal(nativeCalls.length, connectsBefore, 'eight beats later: no new port, no storm');
  assert.equal(asked, 1);
  // And the rest of the worker is fine: a capture still goes through its own port.
  nativeHandler = (p) => (p.type === 'capture' ? { type: 'receipt', receipt: { decision: 'allow', redactedCount: 0 } } : { type: 'error', code: 'x' });
  const b64 = Buffer.from('POST / HTTP/1.1\r\n\r\nx').toString('base64');
  assert.equal((await deliver({ type: 'capture', requestB64: b64 }, TRUSTED)).ok, true);
});
