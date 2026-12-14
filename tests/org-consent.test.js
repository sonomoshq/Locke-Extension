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
const EDGE_ADDONS_ID = 'lfmmhkkghindbnphkkfbhiinnanmmgjo';
const CHROME_STORE_ID = 'jkpchenllbgfknebokdncegdddknnbpp';
// kinds: firefox | edge (the Edge Add-ons copy) | edge-chromecopy (Chrome Web Store copy in Edge) | chrome
function setBrowser(kind) {
  const ua = { firefox: FF_UA, edge: EDGE_UA, 'edge-chromecopy': EDGE_UA, chrome: CHROME_UA }[kind];
  runtime.id = kind === 'edge' ? EDGE_ADDONS_ID : kind === 'edge-chromecopy' ? CHROME_STORE_ID : 'desktop-connector@sonomos.ai';
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ua }, configurable: true, writable: true });
  if (kind === 'firefox') runtime.getBrowserInfo = async () => ({ name: 'Firefox' });
  else delete runtime.getBrowserInfo;
}
setBrowser('firefox'); // listeners are registered at import time
const consent = await import('../shared/data-consent.js');
const { readDataConsent, showDataConsentIfNeeded, consentIsCurrent, saveDataConsent, saveOrgTechnicalChoice, resetOrgConsentCache, orgGrantFrom } = consent;

const fresh = () => { resetOrgConsentCache(); return readDataConsent(); };

beforeEach(() => {
  setBrowser('firefox');
  store.local = {}; store.sync = {};
  tabs.length = 0; managedCalls = 0; localGets = 0; localFails = false;
  builtin = true; grantedPerms = [];
  managedImpl = async () => ({});
  mock.timers.reset();
  resetOrgConsentCache();
});

const localGrant = (technical = false) => ({ [CONSENT_KEY]: { version: 1, granted: true, technical } });

test('managed orgDataConsent=true grants consent, decided, with no consent tab', async () => {
  managedImpl = async () => ({ orgDataConsent: true });
  const c = await fresh();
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
  const c = await fresh();
  assert.equal(c.granted, true);
  assert.equal(localGets, 0, 'storage.local is not consulted for an org grant');
});

test('a Firefox DWORD arrives as the number 1 and counts; no other number does', async () => {
  managedImpl = async () => ({ orgDataConsent: 1 });
  assert.equal((await fresh()).granted, true);
  for (const value of [0, 2, -1, 1.5, NaN]) {
    managedImpl = async () => ({ orgDataConsent: value });
    resetOrgConsentCache();
    assert.equal((await fresh()).granted, false, String(value));
  }
});

for (const [name, value] of [
  ['false', false], ['absent', undefined], ['null', null], ['string true', 'true'], ['string 1', '1'],
  ['string yes', 'yes'], ['array', [true]], ['object', { value: true }], ['empty string', '']
]) {
  test(`managed orgDataConsent ${name} is not a grant: the click flow applies`, async () => {
    managedImpl = async () => (value === undefined ? {} : { orgDataConsent: value });
    const c = await fresh();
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
    managedImpl = impl; resetOrgConsentCache();
    const c = await fresh();
    assert.equal(c.granted, false, name);
    assert.equal(c.unavailable, undefined, `${name}: a missing policy is the normal case, not an outage`);
    assert.equal(c.decided, false, name);
  }
  // and an explicit local choice still works exactly as before
  store.local = localGrant();
  const c = await fresh();
  assert.equal(c.granted, true);
  assert.equal(c.org, undefined);
});

test('a hanging managed read times out to "not granted"', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  managedImpl = () => new Promise(() => {});
  const pending = fresh();
  mock.timers.tick(3000);
  const c = await pending;
  assert.equal(c.granted, false);
  assert.equal(c.decided, false);
});

test('a missing storage.managed API is not a grant', async () => {
  const saved = globalThis.browser.storage.managed;
  delete globalThis.browser.storage.managed;
  try {
    assert.equal((await fresh()).granted, false);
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
    store.local = fake; store.sync = fake; resetOrgConsentCache();
    const c = await fresh();
    assert.equal(c.granted, false, JSON.stringify(fake));
    assert.equal(c.org, undefined);
  }
  // a stored explicit pause is still honoured as before when no org grant exists
  await saveDataConsent(false);
  await showDataConsentIfNeeded();
  assert.equal(tabs.length, 0, 'a recorded decision (even a pause) does not reopen the tab');
});

test('the managed read asks for the three org keys only, and only storage.managed is read for the grant', async () => {
  let asked;
  managedImpl = async keys => { asked = keys; return { orgDataConsent: true }; };
  await fresh();
  assert.deepEqual([...asked].sort(), ['orgDataConsent', 'orgDataConsentVersion', 'orgTechnicalConsent']);
});

test('prototype tricks do not count: an inherited orgDataConsent is ignored', async () => {
  managedImpl = async () => Object.create({ orgDataConsent: true });
  assert.equal((await fresh()).granted, false);
});

test('org grant overrides a stale local pause; the org decides', async () => {
  store.local = { [CONSENT_KEY]: { version: 1, granted: false, technical: false } };
  managedImpl = async () => ({ orgDataConsent: true });
  const c = await fresh();
  assert.equal(c.granted, true);
  assert.equal(c.org, true);
});

test('technical indicators: only with orgTechnicalConsent, never without org consent, and the browser permission wins', async () => {
  managedImpl = async () => ({ orgDataConsent: true, orgTechnicalConsent: true });
  grantedPerms = [];
  assert.equal((await fresh()).technical, false, 'built-in permission not granted: browser wins');
  grantedPerms = ['technicalAndInteraction'];
  assert.equal((await fresh()).technical, true);
  builtin = false; // Firefox without the built-in data_collection permissions
  assert.equal((await fresh()).technical, true);
  managedImpl = async () => ({ orgTechnicalConsent: true });
  grantedPerms = ['technicalAndInteraction']; builtin = true;
  const c = await fresh();
  assert.equal(c.granted, false, 'orgTechnicalConsent alone grants nothing');
  assert.equal(c.technical, false);
  managedImpl = async () => ({ orgDataConsent: true, orgTechnicalConsent: 'true' });
  assert.equal((await fresh()).technical, false);
});

test('a failing permissions lookup keeps the org grant but leaves technical off', async () => {
  managedImpl = async () => ({ orgDataConsent: true, orgTechnicalConsent: true });
  const saved = globalThis.browser.permissions.getAll;
  globalThis.browser.permissions.getAll = async () => { throw new Error('boom'); };
  try {
    const c = await fresh();
    assert.equal(c.granted, true);
    assert.equal(c.technical, false);
  } finally { globalThis.browser.permissions.getAll = saved; }
});

test('Edge keeps the click flow: a managed grant is not even read there', async () => {
  setBrowser('edge');
  managedImpl = async () => ({ orgDataConsent: true });
  const c = await fresh();
  assert.equal(c.required, true);
  assert.equal(c.granted, false);
  assert.equal(c.decided, false);
  assert.equal(managedCalls, 0);
  await showDataConsentIfNeeded();
  assert.equal(tabs.length, 1);
});

test('the Chrome Web Store copy running in Edge needs no consent: nothing is read, nothing opens', async () => {
  for (const kind of ['edge-chromecopy']) {
    setBrowser(kind);
    managedImpl = async () => ({ orgDataConsent: false });
    assert.deepEqual(await readDataConsent(), { required: false, granted: true, technical: true });
    assert.equal(managedCalls, 0);
    await showDataConsentIfNeeded();
    assert.equal(tabs.length, 0);
  }
  for (const id of ['abcdefghijklmnopabcdefghijklmnop', undefined, '']) {
    setBrowser('edge-chromecopy'); runtime.id = id;
    assert.equal((await readDataConsent()).required, false, `unknown/unpacked id ${String(id)}`);
  }
});

test('Chrome is unaffected: no consent required, managed storage never consulted for consent', async () => {
  setBrowser('chrome');
  managedImpl = async () => ({ orgDataConsent: false });
  assert.deepEqual(await fresh(), { required: false, granted: true, technical: true });
  assert.equal(managedCalls, 0);
  await showDataConsentIfNeeded();
  assert.equal(tabs.length, 0);
});

test('a managed change invalidates in-flight reads (admin revocation takes effect)', async () => {
  managedImpl = async () => ({ orgDataConsent: true });
  const c = await fresh();
  assert.ok(consentIsCurrent(c));
  emit('storage', { orgDataConsent: { oldValue: true, newValue: false } }, 'managed');
  assert.equal(consentIsCurrent(c), false);
  const other = await fresh();
  emit('storage', { somethingElse: { newValue: 1 } }, 'managed');
  assert.ok(consentIsCurrent(other), 'unrelated managed keys do not churn consent');
  emit('storage', { orgDataConsent: { newValue: true } }, 'local');
  assert.ok(consentIsCurrent(other), 'a local key with that name is not a managed change');
});

test('a managed change landing during the read denies that read', async () => {
  let release;
  managedImpl = () => new Promise(resolve => { release = () => resolve({ orgDataConsent: true }); });
  const pending = fresh();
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

// ── cache: no policy lookup per screened request ───────────────────────────

test('a good managed read is cached: repeated reads cost one lookup, not one each', async () => {
  managedImpl = async () => ({ orgDataConsent: true });
  for (let i = 0; i < 5; i++) assert.equal((await readDataConsent()).granted, true);
  assert.equal(managedCalls, 1);
});

test('the cache expires after its TTL and a revoked policy is then noticed', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  managedImpl = async () => ({ orgDataConsent: true });
  assert.equal((await readDataConsent()).granted, true);
  managedImpl = async () => ({});
  mock.timers.tick(59_000);
  assert.equal((await readDataConsent()).granted, true, 'still inside the TTL');
  mock.timers.tick(2_000);
  assert.equal((await readDataConsent()).granted, false, 'past the TTL: re-read, revoked');
  assert.equal(managedCalls, 2);
});

test('cold cache fails closed and concurrent reads share one lookup', async () => {
  let release;
  managedImpl = () => new Promise(resolve => { release = () => resolve({ orgDataConsent: true }); });
  const reads = [readDataConsent(), readDataConsent(), readDataConsent()];
  await new Promise(r => setImmediate(r));
  assert.equal(managedCalls, 1);
  release();
  for (const r of await Promise.all(reads)) assert.equal(r.granted, true);
});

test('a failed lookup is cached briefly so a hung policy store is not paid for on every request', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 5_000_000 });
  managedImpl = () => new Promise(() => {});
  const first = readDataConsent();
  mock.timers.tick(3000);
  assert.equal((await first).granted, false);
  assert.equal(managedCalls, 1);
  for (let i = 0; i < 4; i++) assert.equal((await readDataConsent()).granted, false);
  assert.equal(managedCalls, 1, 'no new lookup inside the failure TTL');
  mock.timers.tick(11_000);
  managedImpl = async () => ({ orgDataConsent: true });
  assert.equal((await readDataConsent()).granted, true, 'recovers once the store answers');
});

test('a managed change event drops the cache immediately', async () => {
  managedImpl = async () => ({ orgDataConsent: true });
  assert.equal((await readDataConsent()).granted, true);
  managedImpl = async () => ({ orgDataConsent: false });
  emit('storage', { orgDataConsent: { newValue: false } }, 'managed');
  assert.equal((await readDataConsent()).granted, false);
});

// ── version tie ────────────────────────────────────────────────────────────

test('org grant is tied to the disclosure version: absent means v1, a higher required version needs re-affirmation', () => {
  assert.equal(orgGrantFrom({ orgDataConsent: true }).granted, true, 'current version is 1, absent = 1');
  assert.equal(orgGrantFrom({ orgDataConsent: true, orgDataConsentVersion: 1 }).granted, true);
  assert.equal(orgGrantFrom({ orgDataConsent: true, orgDataConsentVersion: 2 }).granted, true, 'newer than required is fine');
  for (const bad of [0, -1, 1.5, '1', null, NaN, [1], true]) {
    assert.equal(orgGrantFrom({ orgDataConsent: true, orgDataConsentVersion: bad }).granted, false, String(bad));
  }
});

test('bumping DATA_CONSENT_VERSION drops an unversioned org grant back to the click flow', async () => {
  // Re-evaluate the shipped rule as if the extension required disclosure version 2.
  const src = readFileSync(new URL('../shared/data-consent.js', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('// ORG-RULE-BEGIN'), src.indexOf('// ORG-RULE-END'));
  const makeRule = v => new Function('DATA_CONSENT_VERSION', `${block}; return orgGrantFrom;`)(v);
  const v2 = makeRule(2);
  assert.equal(v2({ orgDataConsent: true }).granted, false, 'unversioned grant no longer enough');
  assert.equal(v2({ orgDataConsent: true, orgDataConsentVersion: 1 }).granted, false);
  assert.equal(v2({ orgDataConsent: true, orgDataConsentVersion: 2 }).granted, true);
});

// ── technical opt-out stays with the user (Mozilla 6.2.2.3) ────────────────

test('older Firefox: org technical consent is default-on and the user can turn it off, and on again', async () => {
  managedImpl = async () => ({ orgDataConsent: true, orgTechnicalConsent: true });
  builtin = false;
  let c = await fresh();
  assert.equal(c.technical, true);
  assert.equal(c.orgTechnicalOffered, true);
  await saveOrgTechnicalChoice(false);
  c = await fresh();
  assert.equal(c.granted, true);
  assert.equal(c.technical, false, 'user opt-out is honoured');
  await saveOrgTechnicalChoice(true);
  assert.equal((await fresh()).technical, true);
});

test('the user cannot switch technical ON beyond what the org offered, and the opt-out record is not a consent record', async () => {
  managedImpl = async () => ({ orgDataConsent: true });
  builtin = false;
  await saveOrgTechnicalChoice(true);
  assert.equal((await fresh()).technical, false);
  // org policy removed: the leftover org-mode record must not read as click consent
  managedImpl = async () => ({});
  store.local = { orgTechnicalOptOut: { version: 1, optOut: false } };
  const c = await fresh();
  assert.equal(c.granted, false);
  assert.equal(c.decided, false);
});

test('older Firefox: an unreadable opt-out record turns technical off (fail closed), not on', async () => {
  managedImpl = async () => ({ orgDataConsent: true, orgTechnicalConsent: true });
  builtin = false; localFails = true;
  const c = await fresh();
  assert.equal(c.granted, true);
  assert.equal(c.technical, false);
});

// ── Edge identical to main ─────────────────────────────────────────────────

test('Edge gets no managed-storage listener; Firefox gets exactly one more than Edge', async () => {
  const count = () => events.get('storage')?.size ?? 0;
  setBrowser('edge');
  const beforeEdge = count();
  await import('../shared/data-consent.js?edge-listeners');
  const edgeAdded = count() - beforeEdge;
  setBrowser('firefox');
  const beforeFf = count();
  await import('../shared/data-consent.js?firefox-listeners');
  const ffAdded = count() - beforeFf;
  assert.equal(edgeAdded, 1, 'only the pre-existing local-consent listener');
  assert.equal(ffAdded, 2);
  setBrowser('chrome');
  const beforeChrome = count();
  await import('../shared/data-consent.js?chrome-listeners');
  setBrowser('edge-chromecopy');
  const beforeCopy = count();
  await import('../shared/data-consent.js?edgecopy-listeners');
  assert.equal(count() - beforeCopy, 0);
  assert.equal(count() - beforeChrome, 0);
});

// ── the content script cannot drift from the shared rule ───────────────────

test('content-script org rule is byte-identical to shared/data-consent.js', () => {
  const grab = path => {
    const src = readFileSync(new URL(path, import.meta.url), 'utf8');
    const a = src.indexOf('// ORG-RULE-BEGIN'), b = src.indexOf('// ORG-RULE-END');
    assert.ok(a >= 0 && b > a, path);
    return src.slice(a, b).split('\n').map(l => l.trim()).join('\n');
  };
  assert.equal(grab('../content/content-script.js'), grab('../shared/data-consent.js'));
});

test('older Firefox: an opt-out recorded under an earlier disclosure version still holds after a version bump', async () => {
  managedImpl = async () => ({ orgDataConsent: true, orgDataConsentVersion: 5, orgTechnicalConsent: true });
  builtin = false;
  for (const version of [0, 1, 4]) {
    store.local = { orgTechnicalOptOut: { version, optOut: true } };
    const c = await fresh();
    assert.equal(c.granted, true);
    assert.equal(c.technical, false, `opt-out from v${version} survives`);
  }
  store.local = { orgTechnicalOptOut: { version: 0, optOut: false } };
  assert.equal((await fresh()).technical, true, 'a recorded opt-IN is just the org default');
  store.local = { orgTechnicalOptOut: 'garbage' };
  assert.equal((await fresh()).technical, true);
});

test('the Edge Add-ons id is pinned identically in the worker module and the content script', () => {
  const lit = path => readFileSync(new URL(path, import.meta.url), 'utf8').match(/EDGE_ADDONS_ID = '([a-p]{32})'/)?.[1];
  assert.equal(lit('../shared/data-consent.js'), 'lfmmhkkghindbnphkkfbhiinnanmmgjo');
  assert.equal(lit('../content/content-script.js'), lit('../shared/data-consent.js'));
});
