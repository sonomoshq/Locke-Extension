// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { ext } from './browser.js';

// A versioned, explicit choice, never inferred from installation, existing
// settings, native-host approval, or a browser restart. The ONE exception is
// an organisation's own grant, delivered through enterprise policy and read
// ONLY from storage.managed (`orgDataConsent`), on browsers whose store policy
// allows it (see ORG_CONSENT_BROWSERS). storage.managed is written by the
// browser from admin policy; no extension API, message, native host,
// storage.local or storage.sync write can reach it. Anything short of an
// explicit true (absent, false, wrong type, read error, timeout, no managed
// storage at all) is NOT a grant, and the click flow applies as before.
// Increment the version when the disclosed data or purpose changes.
export const DATA_CONSENT_KEY = 'dataSharingConsent';
export const DATA_CONSENT_VERSION = 1;
export const DATA_CONSENT_REQUIRED = 'data-consent-required';
export const TECHNICAL_DATA = 'technicalAndInteraction';
export const ORG_CONSENT_KEY = 'orgDataConsent';
export const ORG_TECHNICAL_KEY = 'orgTechnicalConsent';
export const ORG_VERSION_KEY = 'orgDataConsentVersion';
// Local, org-mode-only: the user turned the org's optional indicators off.
// Deliberately a separate key from DATA_CONSENT_KEY so it can never be read
// back as a click-made grant if the org policy is later removed.
export const ORG_TECHNICAL_OPT_OUT_KEY = 'orgTechnicalOptOut';
export const isFirefox = () => typeof ext.runtime.getBrowserInfo === 'function';
// The extra consent exists because Microsoft's Edge Add-ons store policy asks
// for it, so it follows the COPY of the extension, not the browser: the
// Edge Add-ons listing has its own store-assigned id. The Chrome Web Store
// copy (even when an organisation force-installs it into Edge), an unpacked
// or sideloaded build, and any unknown id behave exactly as Chrome does: no
// extra consent. The id comes from the extension runtime, which a website
// cannot influence.
// If the Edge Add-ons listing is ever re-created under a NEW id, update this
// constant (and the copy in content/content-script.js, pinned by test), or Edge
// Add-ons users silently lose the required consent tab.
export const EDGE_ADDONS_ID = 'lfmmhkkghindbnphkkfbhiinnanmmgjo';
export const isEdgeAddonsCopy = () => ext.runtime?.id === EDGE_ADDONS_ID;
export const requiresDataConsent = () => isFirefox() || isEdgeAddonsCopy();

// Mozilla Add-on Policies 6.2 allows enterprise-policy installs to bypass the
// add-on's own consent; the Edge Add-ons developer policies (1.5.1, 1.5.3) say
// nothing of the kind and ask for consent in the extension's own UI. Edge
// therefore stays on the click flow until Microsoft confirms otherwise.
const ORG_CONSENT_BROWSERS = Object.freeze(['firefox']);
export const orgConsentApplies = () =>
  (ORG_CONSENT_BROWSERS.includes('firefox') && isFirefox()) ||
  (ORG_CONSENT_BROWSERS.includes('edge') && isEdgeAddonsCopy());
const MANAGED_READ_TIMEOUT_MS = 3000;
// A good read is reused for a minute; a failed or empty one for ten seconds, so
// a hung policy lookup costs one wait, not one wait per screened request.
const ORG_CACHE_TTL_MS = 60_000;
const ORG_CACHE_FAILED_TTL_MS = 10_000;

// ORG-RULE-BEGIN
// The ONE definition of "the org granted consent". This block is a byte-identical
// copy in content/content-script.js (a classic script cannot import);
// tests/org-consent.test.js fails if the two differ.
//
// `true`, or the integer 1 (Firefox's registry reader delivers a DWORD as a
// number and does not coerce it; Chromium coerces against the schema).
// `orgDataConsentVersion` ties the grant to the disclosure version: absent
// means version 1, so after DATA_CONSENT_VERSION is bumped the org must
// re-affirm with orgDataConsentVersion >= the new version, otherwise its users
// fall back to the click flow.
const isOrgGrant = value => value === true || value === 1;
function orgGrantFrom(got) {
  const none = { granted: false, technical: false };
  if (!got || typeof got !== 'object') return none;
  const own = key => Object.hasOwn(got, key) ? got[key] : undefined;
  if (!isOrgGrant(own('orgDataConsent'))) return none;
  const version = own('orgDataConsentVersion');
  if (version === undefined ? DATA_CONSENT_VERSION > 1 : !(Number.isInteger(version) && version >= DATA_CONSENT_VERSION)) return none;
  return { granted: true, technical: isOrgGrant(own('orgTechnicalConsent')) };
}
// ORG-RULE-END
export { orgGrantFrom };

let orgCache = null; // { value, at, ttl } — null while cold
let orgInFlight = null;
export function resetOrgConsentCache() { orgCache = null; orgInFlight = null; }

async function lookupOrgConsent() {
  const none = { granted: false, technical: false };
  let timer;
  try {
    const managed = ext.storage?.managed;
    if (!managed || typeof managed.get !== 'function') return { value: none, ok: false };
    const got = await Promise.race([
      managed.get([ORG_CONSENT_KEY, ORG_TECHNICAL_KEY, ORG_VERSION_KEY]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('managed-timeout')), MANAGED_READ_TIMEOUT_MS); })
    ]);
    return { value: orgGrantFrom(got), ok: true };
  } catch {
    return { value: none, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

// Reads the org's grant. Never throws, never consults any writable area.
// Cold or stale cache => one shared lookup that callers wait on (fail closed
// if it fails or times out); a fresh cache answers instantly.
async function readOrgConsent() {
  if (!orgConsentApplies()) return { granted: false, technical: false };
  const now = Date.now();
  if (orgCache && now - orgCache.at < orgCache.ttl) return orgCache.value;
  if (!orgInFlight) {
    const started = generation;
    const flight = lookupOrgConsent().then(({ value, ok }) => {
      // A managed change during the lookup makes its answer unusable for caching.
      if (orgInFlight === flight && started === generation) {
        orgCache = { value, at: Date.now(), ttl: ok && value.granted ? ORG_CACHE_TTL_MS : ORG_CACHE_FAILED_TTL_MS };
      }
      return value;
    }).finally(() => { if (orgInFlight === flight) orgInFlight = null; });
    orgInFlight = flight;
  }
  return orgInFlight;
}

let generation = 0;
const listeners = new Set();
function invalidate() {
  generation++;
  for (const listener of listeners) listener();
}
if (requiresDataConsent()) {
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes[DATA_CONSENT_KEY] || changes[ORG_TECHNICAL_OPT_OUT_KEY])) invalidate();
  });
  // Only where org consent applies: other browsers (Edge, Chrome) get no new
  // listener. Chromium fires this when admin policy changes; Firefox reads
  // managed storage once and needs a browser restart, so it never fires there
  // and the cache TTL is what bounds staleness.
  if (orgConsentApplies()) {
    ext.storage.onChanged.addListener((changes, area) => {
      if (area === 'managed' && (changes[ORG_CONSENT_KEY] || changes[ORG_TECHNICAL_KEY] || changes[ORG_VERSION_KEY])) {
        orgCache = null; orgInFlight = null;
        invalidate();
      }
    });
  }
  // Browser-side changes take effect even while the consent page is closed.
  for (const event of [ext.permissions?.onAdded, ext.permissions?.onRemoved]) {
    event?.addListener(change => {
      if (change.data_collection) invalidate();
    });
  }
}

export function onDataConsentChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function consentIsCurrent(consent) {
  return !consent.required || consent.generation === generation;
}

export async function readDataConsent() {
  if (!requiresDataConsent()) return { required: false, granted: true, technical: true };
  const current = generation;
  const denied = { required: true, granted: false, technical: false, decided: false, generation: current };
  const org = await readOrgConsent();
  if (org.granted) {
    // The org granted the required request-data transfer. The optional
    // connection indicators (technicalAndInteraction) stay OFF unless the org
    // also says so, and then stay under the user's control (Mozilla 6.2.2.3):
    //  - Firefox with built-in data collection: the browser's own
    //    technicalAndInteraction permission decides (the browser wins), and the
    //    user can withdraw it in about:addons.
    //  - Older Firefox: the org's value is the default-on, and the user can
    //    still turn it off on the consent page (a local org-mode-only opt-out).
    // The explicit local consent record is not consulted at all, so a stale
    // local "pause" cannot contradict the org and a local record cannot fake
    // the org grant.
    let technical = false, builtin = false;
    try {
      const permissions = await ext.permissions.getAll();
      builtin = Array.isArray(permissions.data_collection);
      if (org.technical) {
        if (builtin) technical = permissions.data_collection.includes(TECHNICAL_DATA);
        else {
          const out = (await ext.storage.local.get(ORG_TECHNICAL_OPT_OUT_KEY))?.[ORG_TECHNICAL_OPT_OUT_KEY];
          // Any recorded opt-out counts, whatever version wrote it: a disclosure
          // bump must never silently turn indicators back on for someone who
          // switched them off (they only ever narrow what the org offered).
          technical = !(out && typeof out === 'object' && out.optOut === true);
        }
      }
    } catch { technical = false; }
    if (current !== generation) return denied;
    return { ...denied, decided: true, granted: true, org: true, builtin, technical, orgTechnicalOffered: org.technical };
  }
  try {
    const stored = (await ext.storage.local.get(DATA_CONSENT_KEY))?.[DATA_CONSENT_KEY];
    // Mozilla's documented feature detection, not a UA version comparison.
    // A failed lookup is not evidence of an old browser: fail closed.
    const permissions = isFirefox() ? await ext.permissions.getAll() : {};
    const builtin = Array.isArray(permissions.data_collection);
    const decided = stored?.version === DATA_CONSENT_VERSION && typeof stored.granted === 'boolean';
    if (current !== generation) return denied;
    const granted = decided && stored.granted === true;
    return {
      ...denied, decided, granted, builtin,
      technical: granted && stored.technical === true &&
        (!builtin || permissions.data_collection.includes(TECHNICAL_DATA))
    };
  } catch {
    return { ...denied, unavailable: true };
  }
}

export async function saveDataConsent(granted, technical = false) {
  if (!requiresDataConsent()) return;
  await ext.storage.local.set({ [DATA_CONSENT_KEY]: {
    version: DATA_CONSENT_VERSION,
    granted: granted === true,
    technical: granted === true && technical === true
  } });
}

// Org mode, pre-built-in Firefox only: the user may switch the org's optional
// indicators off (or back on, never beyond what the org offered).
export async function saveOrgTechnicalChoice(technical) {
  if (!orgConsentApplies()) return;
  await ext.storage.local.set({ [ORG_TECHNICAL_OPT_OUT_KEY]: { version: DATA_CONSENT_VERSION, optOut: technical !== true } });
}

export async function showDataConsentIfNeeded() {
  const consent = await readDataConsent();
  if (consent.required && !consent.decided) {
    await ext.tabs.create({ url: ext.runtime.getURL('popup/consent.html'), active: true });
  }
}
