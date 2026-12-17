// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { NATIVE_HOST, STATE_KEY } from '../shared/constants.js';

// The real service worker, with a stub browser, for the "extension live" wiring:
// the long-lived native port opens at start-up and says what the contract says,
// the 30 s alarm keeps saying it, permission changes and the popup make it say
// it again, an old host does no harm, the existing request relay is untouched,
// and the private-windows hint (popup state, toolbar badge, tooltip) shows only
// while the host's LATEST ack says the PC is team-locked and the extension is
// not allowed in private windows, and never touches screening.
//
// Like tests/service-worker.test.js this file is its own process, so the one
// import of the worker below is ours.

// The worker measures how long a port lived after its ack (a port is healthy
// only after 30 s). Tests cannot wait 30 s per port, so the worker's clock is
// this one: real time plus whatever a test has skipped ahead.
let clockSkew = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + clockSkew;
const proveHealthy = () => { clockSkew += 31_000; };

// A record of a locked PC whose sweep is settled, so the first message says the
// browser's answer at once (tests/tab-sweep-worker.test.js covers the tab sweep
// and the ack-first order, with tabs).
const store = { local: { tabSweepPlan: { v: 2, lockSeen: true, privateSeen: true } }, session: {} };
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

const badge = { text: null, color: null, title: null };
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
  // No tabs are open in these tests, so the tab sweep that runs before a
  // `private_allowed: true` that follows a newly allowed private window has
  // nothing to do (tests/tab-sweep-worker.test.js covers it with tabs).
  tabs: {
    create: async () => ({}),
    onUpdated: { addListener: () => {}, removeListener: () => {} },
    query: async () => [],
    get: async () => { throw new Error('No tab'); },
    sendMessage: async () => { throw new Error('Receiving end does not exist.'); },
    reload: async () => {}
  },
  permissions: {
    onAdded: { addListener: (fn) => permissionListeners.added.push(fn) },
    onRemoved: { addListener: (fn) => permissionListeners.removed.push(fn) }
  },
  storage: {
    local: areaFor('local'),
    session: areaFor('session'),
    managed: { get: async () => { throw new Error('no managed schema'); } },
    onChanged: on('storageChanged')
  },
  alarms: {
    create: async (name, info) => { alarmCreates.push({ name, info }); alarmRegistry.set(name, { name, ...info }); },
    get: async (name) => alarmRegistry.get(name),
    onAlarm: on('alarm')
  },
  action: {
    setBadgeText: async ({ text }) => { badge.text = text; },
    setBadgeBackgroundColor: async ({ color }) => { badge.color = color; },
    setTitle: async ({ title }) => { badge.title = title; }
  }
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
    type: 'extension-live', v: 1, private_allowed: false
  });
  assert.deepEqual(Object.keys(ports[0].port.posted[0]), ['type', 'v', 'private_allowed']);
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

// ── consent: the same data consent that lets a request go for screening ──
//
// Amendment 2: this message is part of screening, not an optional indicator.
// It matters only on a team-locked PC whose administrator has turned on Locke's
// live-extension check; with the check off (the default) the proxy does not
// look at it. It goes out whenever the extension may talk to the Locke helper
// for screening (data consent, including an organisation's `orgDataConsent`)
// on every build and store copy. It does not wait for the optional technical
// consent, and with no data consent it is not sent.

const EDGE_ADDONS_ID = 'lfmmhkkghindbnphkkfbhiinnanmmgjo';

async function sendsUnder(consent) {
  proveHealthy();
  openLivePort()?.hostExits();
  await sleep(2100);
  const before = liveMessages().length;
  if (consent === undefined) delete store.local.dataSharingConsent;
  else store.local.dataSharingConsent = consent;
  registered.alarm({ name: LIVE_ALARM });
  await settle();
  return { sent: liveMessages().length - before, open: openLivePort() !== undefined };
}

test('extension-live worker: Firefox: no data consent sends nothing; data consent alone sends it; the technical part is not needed', async () => {
  chrome.runtime.getBrowserInfo = async () => ({ name: 'Firefox' });   // makes this the Firefox build
  chrome.permissions.getAll = async () => ({});
  try {
    assert.deepEqual(await sendsUnder(undefined), { sent: 0, open: false }, 'no consent: nothing is said and no port is held open');
    assert.deepEqual(await sendsUnder({ version: 1, granted: false, technical: true }), { sent: 0, open: false }, 'declined: nothing');
    const dataOnly = await sendsUnder({ version: 1, granted: true, technical: false });
    assert.equal(dataOnly.sent, 1, 'data consent without the technical part: it is sent');
    assert.equal(dataOnly.open, true);
    assert.deepEqual(Object.keys(lastLiveMessage()), ['type', 'v', 'private_allowed'], 'and it says nothing about the browser');
    const both = await sendsUnder({ version: 1, granted: true, technical: true });
    assert.equal(both.sent, 1);
    assert.deepEqual(Object.keys(lastLiveMessage()), ['type', 'v', 'private_allowed']);
  } finally {
    delete chrome.runtime.getBrowserInfo;
    delete chrome.permissions.getAll;
    delete store.local.dataSharingConsent;
  }
});

test('extension-live worker: Firefox: an organisation\'s orgDataConsent (policy) is enough, with no technical consent', async () => {
  chrome.runtime.getBrowserInfo = async () => ({ name: 'Firefox' });
  chrome.permissions.getAll = async () => ({});
  const realManaged = chrome.storage.managed.get;
  chrome.storage.managed.get = async () => ({ orgDataConsent: true, orgDataConsentVersion: 1 });
  try {
    const result = await sendsUnder(undefined);
    assert.equal(result.sent, 1, 'policy consent alone: sent');
    assert.equal(result.open, true);
    assert.deepEqual(Object.keys(lastLiveMessage()), ['type', 'v', 'private_allowed']);
  } finally {
    chrome.storage.managed.get = realManaged;
    delete chrome.runtime.getBrowserInfo;
    delete chrome.permissions.getAll;
    delete store.local.dataSharingConsent;
  }
});

test('extension-live worker: Edge Add-ons copy: needs the member\'s data consent, not the technical part', async () => {
  const realId = chrome.runtime.id;
  chrome.runtime.id = EDGE_ADDONS_ID;
  try {
    assert.deepEqual(await sendsUnder(undefined), { sent: 0, open: false });
    const dataOnly = await sendsUnder({ version: 1, granted: true, technical: false });
    assert.equal(dataOnly.sent, 1);
    assert.equal(dataOnly.open, true);
  } finally {
    chrome.runtime.id = realId;
    delete store.local.dataSharingConsent;
  }
});

test('extension-live worker: Chrome Web Store copy (no store consent) sends it with nothing extra', async () => {
  // This is the default test build: not Firefox, not the Edge Add-ons id.
  const result = await sendsUnder(undefined);
  assert.equal(result.sent, 1);
  assert.equal(result.open, true);
  assert.deepEqual(Object.keys(lastLiveMessage()), ['type', 'v', 'private_allowed']);
});

// ── the private-windows hint ───────────────────────────────────────

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function newPortWith(handler) {
  nativeHandler = handler;
  proveHealthy();                              // the old port has lived long enough to count as healthy
  openLivePort()?.hostExits();
  await sleep(2100);                           // the short reconnect back-off
  registered.alarm({ name: LIVE_ALARM });
  await settle();
}
const ackWith = (fields) => (p) => (p.type === 'extension-live'
  ? { type: 'extension-live-ack', v: 1, ...fields }
  : { type: 'status', connected: true });
const storedHint = () => store.session[STATE_KEY]?.privateWindows ?? null;
const DEFAULT_TITLE = 'Locke Extension';

test('hint: shown only when the latest ack says team_locked is true and private windows are not allowed', async () => {
  incognitoAllowed = false;
  await newPortWith(ackWith({ team_locked: true }));
  const { state } = await deliver({ type: 'requestCheck' }, TRUSTED);
  assert.deepEqual({ ...state.privateWindows }, { browser: 'chrome' }, 'the popup is handed it');
  assert.deepEqual({ ...storedHint() }, { browser: 'chrome' }, 'and it is in the stored state');
  assert.equal(badge.text, '!', 'the toolbar badge shows the amber mark');
  assert.equal(badge.color, '#f59e0b');
  assert.match(badge.title, /private windows are not covered yet/i);
});

test('hint: clears the moment the extension is allowed in private windows', async () => {
  incognitoAllowed = true;
  for (const fn of permissionListeners.added) fn({ permissions: ['internal:privateBrowsingAllowed'] });
  await settle();
  assert.equal(storedHint(), null);
  assert.equal(badge.text, '', 'the healthy, empty badge is back');
  assert.equal(badge.title, DEFAULT_TITLE);
  const { state } = await deliver({ type: 'requestCheck' }, TRUSTED);
  assert.equal(state.privateWindows, null);
});

test('hint: comes back while the condition holds, and goes when the host says the PC is not locked', async () => {
  incognitoAllowed = false;
  for (const fn of permissionListeners.removed) fn({ permissions: ['internal:privateBrowsingAllowed'] });
  await settle();
  assert.deepEqual({ ...storedHint() }, { browser: 'chrome' }, 'allowed -> not allowed: back');
  assert.equal(badge.text, '!');

  await newPortWith(ackWith({ team_locked: false }));
  assert.equal(storedHint(), null, 'team_locked false: gone');
  assert.equal(badge.text, '');
  const { state } = await deliver({ type: 'requestCheck' }, TRUSTED);
  assert.equal(state.privateWindows, null);
});

test('hint: an ack without team_locked (an older Locke) shows nothing, and so does no ack at all', async () => {
  incognitoAllowed = false;
  await newPortWith(ackWith({ team_locked: true }));
  assert.ok(storedHint(), 'shown while the latest ack says locked');
  await newPortWith(ackWith({}));            // the next port's ack has no field
  assert.equal(storedHint(), null, 'the field is gone: not known, so nothing');
  assert.equal(badge.text, '');
  const { state } = await deliver({ type: 'requestCheck' }, TRUSTED);
  assert.equal(state.privateWindows, null);
});

test('hint: an unreadable private-window answer shows nothing', async () => {
  await newPortWith(ackWith({ team_locked: true }));
  assert.ok(storedHint());
  const real = chrome.extension.isAllowedIncognitoAccess;
  chrome.extension.isAllowedIncognitoAccess = async () => { throw new Error('unavailable'); };
  try {
    registered.alarm({ name: LIVE_ALARM });
    await settle();
    assert.equal(storedHint(), null);
  } finally { chrome.extension.isAllowedIncognitoAccess = real; }
});

test('hint: nothing about screening depends on team_locked', async () => {
  const b64 = Buffer.from('POST /v1/messages HTTP/1.1\r\n\r\nhello').toString('base64');
  const outcomes = [];
  for (const fields of [{ team_locked: true }, { team_locked: false }, {}]) {
    incognitoAllowed = false;
    await newPortWith((p) => (p.type === 'capture'
      ? { type: 'receipt', receipt: { decision: 'allow', redactedCount: 0 } }
      : ackWith(fields)(p)));
    const before = nativeCalls.length;
    const answer = await deliver({ type: 'capture', requestB64: b64 }, TRUSTED);
    const sent = nativeCalls.slice(before).flatMap((c) => c.port.posted).filter((m) => m.type === 'capture');
    outcomes.push(JSON.stringify({ answer, sent }));
    assert.equal(sent.length, 1);
    assert.equal(JSON.stringify(sent[0]).includes('team_locked'), false, 'nothing about the lock rides on a capture');
    assert.equal(JSON.stringify(sent[0]).includes('privateWindows'), false);
  }
  assert.equal(new Set(outcomes).size, 1, 'a locked PC, an unlocked one and an older Locke screen identically');
});

test('hint: the browser name in it is the build\'s (Firefox)', async () => {
  chrome.runtime.getBrowserInfo = async () => ({ name: 'Firefox' });
  chrome.permissions.getAll = async () => ({});
  store.local.dataSharingConsent = { version: 1, granted: true, technical: true };
  try {
    incognitoAllowed = false;
    await newPortWith(ackWith({ team_locked: true }));
    assert.deepEqual({ ...storedHint() }, { browser: 'firefox' });
  } finally {
    delete chrome.runtime.getBrowserInfo;
    delete chrome.permissions.getAll;
    delete store.local.dataSharingConsent;
  }
});

test('extension-live worker: an old host that answers with an error does no harm and is not hammered', async () => {
  let asked = 0;
  await newPortWith((p) => {
    if (p.type === 'extension-live') { asked += 1; return { type: 'error', code: 'bridge-error', message: 'unknown message type' }; }
    return { type: 'status', connected: true };
  });
  assert.equal(asked, 1);
  assert.equal(openLivePort(), undefined, 'the port is closed again');
  assert.equal(storedHint(), null, 'an old host never shows the hint');
  assert.equal(badge.text, '');
  const connectsBefore = nativeCalls.length;
  for (let i = 0; i < 8; i += 1) { registered.alarm({ name: LIVE_ALARM }); await settle(); }
  assert.equal(nativeCalls.length, connectsBefore, 'eight beats later: no new port, no storm');
  assert.equal(asked, 1);
  // And the rest of the worker is fine: a capture still goes through its own port.
  nativeHandler = (p) => (p.type === 'capture' ? { type: 'receipt', receipt: { decision: 'allow', redactedCount: 0 } } : { type: 'error', code: 'x' });
  const b64 = Buffer.from('POST / HTTP/1.1\r\n\r\nx').toString('base64');
  assert.equal((await deliver({ type: 'capture', requestB64: b64 }, TRUSTED)).ok, true);
});
