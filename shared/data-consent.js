// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { ext } from './browser.js';
import { detectBrowser } from './browser-info.js';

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
export const isFirefox = () => typeof ext.runtime.getBrowserInfo === 'function';
// This runs in an extension-owned context; a website cannot override its UA.
// Both Chromium stores share a package, so scope the added consent to Edge.
export const requiresDataConsent = () => isFirefox() ||
  detectBrowser(globalThis.navigator?.userAgent, globalThis.navigator) === 'edge';

// Mozilla Add-on Policies 6.2 allows enterprise-policy installs to bypass the
// add-on's own consent; the Edge Add-ons developer policies (1.5.1, 1.5.3) say
// nothing of the kind and ask for consent in the extension's own UI. Edge
// therefore stays on the click flow until Microsoft confirms otherwise.
const ORG_CONSENT_BROWSERS = Object.freeze(['firefox']);
export const orgConsentApplies = () =>
  (ORG_CONSENT_BROWSERS.includes('firefox') && isFirefox()) ||
  (ORG_CONSENT_BROWSERS.includes('edge') &&
    detectBrowser(globalThis.navigator?.userAgent, globalThis.navigator) === 'edge');
const MANAGED_READ_TIMEOUT_MS = 3000;

// `true`, or the integer 1 (Firefox's registry reader delivers a DWORD as a
// number and does not coerce it; Chromium coerces against the schema).
const isGrant = value => value === true || value === 1;

// Reads the org's grant. Never throws, never consults any writable area.
async function readOrgConsent() {
  const none = { granted: false, technical: false };
  if (!orgConsentApplies()) return none;
  let timer;
  try {
    const managed = ext.storage?.managed;
    if (!managed || typeof managed.get !== 'function') return none;
    const got = await Promise.race([
      managed.get([ORG_CONSENT_KEY, ORG_TECHNICAL_KEY]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('managed-timeout')), MANAGED_READ_TIMEOUT_MS); })
    ]);
    if (!got || typeof got !== 'object') return none;
    const own = key => Object.hasOwn(got, key) ? got[key] : undefined;
    const granted = isGrant(own(ORG_CONSENT_KEY));
    return { granted, technical: granted && isGrant(own(ORG_TECHNICAL_KEY)) };
  } catch {
    return none;
  } finally {
    clearTimeout(timer);
  }
}

let generation = 0;
const listeners = new Set();
function invalidate() {
  generation++;
  for (const listener of listeners) listener();
}
if (requiresDataConsent()) {
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[DATA_CONSENT_KEY]) invalidate();
    // Chromium fires this when admin policy changes; Firefox reads managed
    // storage once and needs a browser restart, so there is nothing to fire.
    if (area === 'managed' && (changes[ORG_CONSENT_KEY] || changes[ORG_TECHNICAL_KEY])) invalidate();
  });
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
    // also says so, and, like Mozilla's built-in flow, never against the
    // browser's own permission state: if Firefox has the built-in data
    // collection permissions and technicalAndInteraction is not granted, the
    // browser wins. The explicit local choice is not consulted at all, so a
    // stale local "pause" cannot contradict the org and a local record cannot
    // fake the org grant.
    let technical = false, builtin = false;
    try {
      const permissions = await ext.permissions.getAll();
      builtin = Array.isArray(permissions.data_collection);
      technical = org.technical && (!builtin || permissions.data_collection.includes(TECHNICAL_DATA));
    } catch { /* technical stays off */ }
    if (current !== generation) return denied;
    return { ...denied, decided: true, granted: true, org: true, builtin, technical };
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

export async function showDataConsentIfNeeded() {
  const consent = await readDataConsent();
  if (consent.required && !consent.decided) {
    await ext.tabs.create({ url: ext.runtime.getURL('popup/consent.html'), active: true });
  }
}
