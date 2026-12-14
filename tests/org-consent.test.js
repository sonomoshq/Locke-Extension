// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Org-granted data-sharing consent (storage.managed `orgDataConsent`).
// This is a screening-path gate: every "not granted" shape below must land on
// today's click flow, and nothing writable may ever stand in for the org.
import { test, beforeEach, mock } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';

const CONSENT_KEY = 'dataSharingConsent';
const FF_UA = 'Mozilla/5.0 (Windows NT 10.0; rv:140.0) Gecko/20100101 Firefox/140.0';
const EDGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const store = { local: {}, sync: {} };
const events = new Map();
const tabs = [];
let managedCalls = 0, managedImpl, localGets = 0, localFails = false;
let builtin = true, grantedPerms = [];
const event = name => ({ addListener(fn) {
  if (!events.has(name)) events.set(name, new Set());
  events.get(name).add(fn);
} });
const emit = (name, ...args) => { for (const fn of events.get(name) || []) fn(...args); };
const runtime = {
  id: 'desktop-connector@sonomos.ai',
  getBrowserInfo: async () => ({ name: 'Firefox' }),
  getURL: p => `moz-extension://x/${p}`
};
globalThis.browser = {
  runtime,
  storage: {
    local: {
      async get(key) { localGets++; if (localFails) throw new Error('local unavailable'); return { [key]: store.local[key] }; },
      async set(values) { Object.assign(store.local, values); }
    },
    sync: { async get(key) { return { [key]: store.sync[key] }; }, async set(v) { Object.assign(store.sync, v); } },
    managed: { async get(keys) { managedCalls++; return managedImpl(keys); } },
    onChanged: event('storage')
  },
  permissions: {
    async getAll() { return builtin ? { data_collection: grantedPerms } : {}; },
    onAdded: event('perm-added'), onRemoved: event('perm-removed')
  },
  tabs: { async create(o) { tabs.push(o); } }
};
function setBrowser(kind) {
  const ua = { firefox: FF_UA, edge: EDGE_UA, chrome: CHROME_UA }[kind];
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ua }, configurable: true, writable: true });
  if (kind === 'firefox') runtime.getBrowserInfo = async () => ({ name: 'Firefox' });
  else delete runtime.getBrowserInfo;
}
setBrowser('firefox'); // listeners are registered at import time
const consent = await import('../shared/data-consent.js');
const { readDataConsent, showDataConsentIfNeeded, consentIsCurrent, saveDataConsent } = consent;

beforeEach(() => {
  setBrowser('firefox');
  store.local = {}; store.sync = {};
  tabs.length = 0; managedCalls = 0; localGets = 0; localFails = false;
  builtin = true; grantedPerms = [];
  managedImpl = async () => ({});
  mock.timers.reset();
});

const localGrant = (technical = false) => ({ [CONSENT_KEY]: { version: 1, granted: true, technical } });

test('managed orgDataConsent=true grants consent, decided, with no consent tab', async () => {
  managedImpl = async () => ({ orgDataConsent: true });
  const c = await readDataConsent();
  assert.equal(c.required, true);
  assert.equal(c.granted, true);
  assert.equal(c.decided, true);
  assert.equal(c.org, true);
  assert.equal(c.technical, false, 'org consent does not grant the optional indicators');
  assert.ok(consentIsCurrent(c));
  await showDataConsentIfNeeded();
  assert.equal(tabs.length, 0);
});

test('org consent is independent of storage.local: works with no record and with a broken local store', async () => {
  managedImpl = async () => ({ orgDataConsent: true });
  localFails = true;
  const c = await readDataConsent();
  assert.equal(c.granted, true);
  assert.equal(localGets, 0, 'storage.local is not consulted for an org grant');
});

test('a Firefox DWORD arrives as the number 1 and counts; no other number does', async () => {
  managedImpl = async () => ({ orgDataConsent: 1 });
  assert.equal((await readDataConsent()).granted, true);
  for (const value of [0, 2, -1, 1.5, NaN]) {
    managedImpl = async () => ({ orgDataConsent: value });
    assert.equal((await readDataConsent()).granted, false, String(value));
  }
});

for (const [name, value] of [
  ['false', false], ['absent', undefined], ['null', null], ['string true', 'true'], ['string 1', '1'],
  ['string yes', 'yes'], ['array', [true]], ['object', { value: true }], ['empty string', '']
]) {
  test(`managed orgDataConsent ${name} is not a grant: the click flow applies`, async () => {
    managedImpl = async () => (value === undefined ? {} : { orgDataConsent: value });
    const c = await readDataConsent();
    assert.equal(c.granted, false);
    assert.equal(c.decided, false);
    assert.equal(c.org, undefined);
    await showDataConsentIfNeeded();
    assert.equal(tabs.length, 1, 'consent tab still opens');
  });
}

test('managed read failures fail closed (no grant) and never turn into an "unavailable" lockout', async () => {
  const shapes = {
    'get throws synchronously': () => { throw new Error('Managed storage manifest not found'); },
    'get rejects': async () => { throw new Error('no policy'); },
    'returns undefined': async () => undefined,
    'returns null': async () => null,
    'returns a string': async () => 'orgDataConsent',
    'returns true': async () => true
  };
  for (const [name, impl] of Object.entries(shapes)) {
    managedImpl = impl;
    const c = await readDataConsent();
    assert.equal(c.granted, false, name);
    assert.equal(c.unavailable, undefined, `${name}: a missing policy is the normal case, not an outage`);
    assert.equal(c.decided, false, name);
  }
  // and an explicit local choice still works exactly as before
  store.local = localGrant();
  const c = await readDataConsent();
  assert.equal(c.granted, true);
  assert.equal(c.org, undefined);
});

test('a hanging managed read times out to "not granted"', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  managedImpl = () => new Promise(() => {});
  const pending = readDataConsent();
  mock.timers.tick(3000);
  const c = await pending;
  assert.equal(c.granted, false);
  assert.equal(c.decided, false);
});

test('a missing storage.managed API is not a grant', async () => {
  const saved = globalThis.browser.storage.managed;
  delete globalThis.browser.storage.managed;
  try {
    assert.equal((await readDataConsent()).granted, false);
  } finally { globalThis.browser.storage.managed = saved; }
});

test('storage.local and storage.sync cannot fake the org grant', async () => {
  managedImpl = async () => ({});
  const fakes = [
    { orgDataConsent: true },
    { settings: { orgDataConsent: true, orgTechnicalConsent: true } },
    { [CONSENT_KEY]: { version: 1, granted: false, org: true, orgDataConsent: true } },
    { [CONSENT_KEY]: { version: 0, granted: true } },
    { [CONSENT_KEY]: { version: 1, granted: 'true' } }
  ];
  for (const fake of fakes) {
    store.local = fake; store.sync = fake;
    const c = await readDataConsent();
    assert.equal(c.granted, false, JSON.stringify(fake));
    assert.equal(c.org, undefined);
  }
  // a stored explicit pause is still honoured as before when no org grant exists
  await saveDataConsent(false);
  await showDataConsentIfNeeded();
  assert.equal(tabs.length, 0, 'a recorded decision (even a pause) does not reopen the tab');
});

test('the managed read asks for the two consent keys only, and only storage.managed is read for the grant', async () => {
  let asked;
  managedImpl = async keys => { asked = keys; return { orgDataConsent: true }; };
  await readDataConsent();
  assert.deepEqual([...asked].sort(), ['orgDataConsent', 'orgTechnicalConsent']);
});

test('prototype tricks do not count: an inherited orgDataConsent is ignored', async () => {
  managedImpl = async () => Object.create({ orgDataConsent: true });
  assert.equal((await readDataConsent()).granted, false);
});

test('org grant overrides a stale local pause; the org decides', async () => {
  store.local = { [CONSENT_KEY]: { version: 1, granted: false, technical: false } };
  managedImpl = async () => ({ orgDataConsent: true });
  const c = await readDataConsent();
  assert.equal(c.granted, true);
  assert.equal(c.org, true);
});

test('technical indicators: only with orgTechnicalConsent, never without org consent, and the browser permission wins', async () => {
  managedImpl = async () => ({ orgDataConsent: true, orgTechnicalConsent: true });
  grantedPerms = [];
  assert.equal((await readDataConsent()).technical, false, 'built-in permission not granted: browser wins');
  grantedPerms = ['technicalAndInteraction'];
  assert.equal((await readDataConsent()).technical, true);
  builtin = false; // Firefox without the built-in data_collection permissions
  assert.equal((await readDataConsent()).technical, true);
  managedImpl = async () => ({ orgTechnicalConsent: true });
  grantedPerms = ['technicalAndInteraction']; builtin = true;
  const c = await readDataConsent();
  assert.equal(c.granted, false, 'orgTechnicalConsent alone grants nothing');
  assert.equal(c.technical, false);
  managedImpl = async () => ({ orgDataConsent: true, orgTechnicalConsent: 'true' });
  assert.equal((await readDataConsent()).technical, false);
});

test('a failing permissions lookup keeps the org grant but leaves technical off', async () => {
  managedImpl = async () => ({ orgDataConsent: true, orgTechnicalConsent: true });
  const saved = globalThis.browser.permissions.getAll;
  globalThis.browser.permissions.getAll = async () => { throw new Error('boom'); };
  try {
    const c = await readDataConsent();
    assert.equal(c.granted, true);
    assert.equal(c.technical, false);
  } finally { globalThis.browser.permissions.getAll = saved; }
});

test('Edge keeps the click flow: a managed grant is not even read there', async () => {
  setBrowser('edge');
  managedImpl = async () => ({ orgDataConsent: true });
  const c = await readDataConsent();
  assert.equal(c.required, true);
  assert.equal(c.granted, false);
  assert.equal(c.decided, false);
  assert.equal(managedCalls, 0);
  await showDataConsentIfNeeded();
  assert.equal(tabs.length, 1);
});

test('Chrome is unaffected: no consent required, managed storage never consulted for consent', async () => {
  setBrowser('chrome');
  managedImpl = async () => ({ orgDataConsent: false });
  assert.deepEqual(await readDataConsent(), { required: false, granted: true, technical: true });
  assert.equal(managedCalls, 0);
  await showDataConsentIfNeeded();
  assert.equal(tabs.length, 0);
});

test('a managed change invalidates in-flight reads (admin revocation takes effect)', async () => {
  managedImpl = async () => ({ orgDataConsent: true });
  const c = await readDataConsent();
  assert.ok(consentIsCurrent(c));
  emit('storage', { orgDataConsent: { oldValue: true, newValue: false } }, 'managed');
  assert.equal(consentIsCurrent(c), false);
  const other = await readDataConsent();
  emit('storage', { somethingElse: { newValue: 1 } }, 'managed');
  assert.ok(consentIsCurrent(other), 'unrelated managed keys do not churn consent');
  emit('storage', { orgDataConsent: { newValue: true } }, 'local');
  assert.ok(consentIsCurrent(other), 'a local key with that name is not a managed change');
});

test('a managed change landing during the read denies that read', async () => {
  let release;
  managedImpl = () => new Promise(resolve => { release = () => resolve({ orgDataConsent: true }); });
  const pending = readDataConsent();
  await new Promise(r => setImmediate(r));
  emit('storage', { orgDataConsent: { newValue: false } }, 'managed');
  release();
  const c = await pending;
  assert.equal(consentIsCurrent(c), false);
});

test('schema, MANAGED_KEYS and DEFAULTS agree on the org keys', async () => {
  const schema = JSON.parse(readFileSync(new URL('../managed-schema.json', import.meta.url), 'utf8'));
  const { MANAGED_KEYS, DEFAULTS } = await import('../shared/constants.js');
  for (const key of ['orgDataConsent', 'orgTechnicalConsent']) {
    assert.equal(schema.properties[key].type, 'boolean');
    assert.equal(schema.properties[key].default, false);
    assert.ok(MANAGED_KEYS.includes(key));
    assert.equal(DEFAULTS[key], false, 'default is never a grant');
  }
  for (const key of Object.keys(schema.properties)) assert.ok(MANAGED_KEYS.includes(key), key);
});

test('nothing in the extension writes storage.managed or derives consent from settings', () => {
  const files = ['../shared/data-consent.js', '../background/service-worker.js', '../popup/consent.js', '../popup/popup.js',
    '../content/content-script.js', '../shared/native-client.js'];
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /storage\.managed\.(set|remove|clear)\b/, f);
  }
  const dc = readFileSync(new URL('../shared/data-consent.js', import.meta.url), 'utf8')
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(dc, /getSettings|SETTINGS_KEY|storage\.(sync|session)/, 'consent never reads merged settings or sync/session');
});
