// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { ext } from '../shared/browser.js';
import { nativeRequest } from '../shared/native-client.js';
import { consentIsCurrent, DATA_CONSENT_REQUIRED, isEdgeAddonsCopy, isFirefox, requiresDataConsent, onDataConsentChanged, readDataConsent, showDataConsentIfNeeded } from '../shared/data-consent.js';
import { detectBrowser, liveBrowserName } from '../shared/browser-info.js';
import { createExtensionLive } from '../shared/extension-live.js';
import { checkHealth, classifyLastError, isHostMissing } from '../shared/health-client.js';
import { WEB_HOSTS } from '../shared/web-surfaces.generated.js';
import { createTabPlanner } from '../shared/tab-plan.js';
import { createTabSweep } from '../shared/tab-sweep.js';
import { installNavigationRules, screenNavigation } from './navigation-screen.js';
import {
  AUDIT_KEY,
  AUDIT_MAX_ENTRIES,
  BLOCK_BADGE_MS,
  BRIDGE_MSG,
  COVERAGE_WORDS,
  DEFAULTS,
  DISABLED_WEB_HOSTS_KEY,
  EVER_CONNECTED_KEY,
  EXTENSION_LIVE_ALARM,
  EXTENSION_LIVE_PERIOD_MINUTES,
  hostMatches,
  LOCKE_NOT_SET_UP,
  LOCKE_NOT_SET_UP_KEY,
  MANAGED_KEYS,
  MSG,
  NATIVE_CALL_TIMEOUT_MS,
  NATIVE_HOST,
  PRESENCE_INTERVAL_SECONDS,
  PRESENCE_URL,
  REGISTRATION_MIN_INTERVAL_MS,
  REGISTRATION_URL,
  SCREENING,
  SCREENING_KEY,
  FAIL_OPEN_KEY,
  HIGHLIGHT_KEY,
  STATE_KEY,
  SETTINGS_KEY,
  STATUS,
  TAB_PLAN_KEY,
  TAB_SILENT_KEY
} from '../shared/constants.js';
import {
  captureFailureToName,
  evidenceFromReceipt,
  evidenceFromRelayFailure,
  screeningFor,
  tallyFromReceipt
} from '../shared/screening.js';

const ALARM_NAME = 'sonomos-desktop-heartbeat';
// A SECOND alarm, on purpose. `ALARM_NAME` carries the health probe and backs
// off when it fails; this one carries nothing but "I am installed" and never
// does. See PRESENCE_INTERVAL_SECONDS in shared/constants.js for why the two
// were split.
const PRESENCE_ALARM = 'sonomos-presence';
const BACKOFF_KEY = 'backoff';
// Session-storage timestamp of the last self-registration POST, the client
// half of REGISTRATION_MIN_INTERVAL_MS.
const REGISTRATION_ATTEMPT_KEY = 'registrationLastAttempt';

const BADGE = {
  [STATUS.CONNECTED]:    { text: '',    color: '#16a34a' },
  [STATUS.WARMING]:      { text: '…',   color: '#f59e0b' },
  [STATUS.DISCONNECTED]: { text: 'off', color: '#dc2626' },
  [STATUS.NO_BRIDGE]:    { text: '!',   color: '#f59e0b' },
  [STATUS.UNKNOWN]:      { text: '?',   color: '#6b7280' }
};

function initialState() {
  return {
    status: STATUS.UNKNOWN,
    httpStatus: null,
    body: null,
    latencyMs: null,
    lastCheck: null,
    lastChange: Date.now(),
    error: null,
    consecutiveFailures: 0,
    // Screening availability is NOT the connection status — see
    // shared/screening.js. Unconfirmed until real traffic proves otherwise.
    screening: SCREENING.UNCONFIRMED,
    // `{ code, at }` for a capture that just failed, or null. See runCheck.
    lastCaptureFailure: null,
    uncheckedSends: 0,
    withheldItems: 0,
    redactedItems: 0,
    blockedSends: 0
  };
}

async function getManagedSettings() {
  // chrome.storage.managed throws if no managed schema is configured for
  // this profile (the common case on a personal install). Treat any
  // failure as "no policy" — never fail-closed on policy lookup, since
  // that would brick the extension for every non-managed user.
  try {
    const got = await ext.storage.managed.get(MANAGED_KEYS);
    if (!got || typeof got !== 'object') return {};
    const out = {};
    for (const key of MANAGED_KEYS) {
      if (got[key] === undefined) continue;
      out[key] = got[key];
    }
    if (Object.keys(out).length > 0) {
      maybeAuditPolicyLoaded(Object.keys(out));
    }
    return out;
  } catch {
    return {};
  }
}

let policyLoadedAudited = false;
function maybeAuditPolicyLoaded(keys) {
  if (policyLoadedAudited) return;
  policyLoadedAudited = true;
  appendAudit('policy-loaded', { keys });
}

async function getSettings() {
  const got = await ext.storage.local.get(SETTINGS_KEY);
  const managed = await getManagedSettings();
  // Precedence: DEFAULTS < user-local < managed. Managed always wins.
  return { ...DEFAULTS, ...(got?.[SETTINGS_KEY] ?? {}), ...managed };
}

// Has this browser profile ever reached the Locke desktop app? Read on the
// no-bridge path only, so a storage read never sits on a healthy capture.
// Any failure to read counts as "yes": the cost of a wrong yes is today's
// fail-closed block, the cost of a wrong no is an unscreened non-AI request.
async function everConnected() {
  try {
    const got = await ext.storage.local.get(EVER_CONNECTED_KEY);
    return got?.[EVER_CONNECTED_KEY] === true;
  } catch { return true; }
}

// Every write to the pairing state (EVER_CONNECTED_KEY and the pass-through
// flag) runs through this one queue. Deciding "not set up" takes several
// awaits (never connected? managed install?), and a decision begun before
// Locke answered must not land after it: that would turn pass-through back on
// for every page once screening had started. So the flag is only ever SET
// inside the queue, after re-reading EVER_CONNECTED_KEY there.
let pairingQueue = Promise.resolve();
function pairingStep(fn) {
  const run = pairingQueue.then(fn, fn);
  pairingQueue = run.catch(() => {});
  return run;
}

async function markEverConnected() {
  // Locke has been seen: screening starts now, on every page. Paired first,
  // then the flag cleared, both inside the queue.
  await pairingStep(async () => {
    try {
      const got = await ext.storage.local.get(EVER_CONNECTED_KEY);
      if (got?.[EVER_CONNECTED_KEY] !== true) await ext.storage.local.set({ [EVER_CONNECTED_KEY]: true });
    } catch { /* retried on the next connected check */ }
    await writeNotSetUp(false);
  });
}

// The "not set up" pass-through flag the content script hands to the shim
// (shared/constants.js LOCKE_NOT_SET_UP_KEY). Written only when it changes, so
// a heartbeat does not wake every tab's storage listener. A failed write
// leaves the last value, and the shim's default is false (screen).
function storeNotSetUp(value) {
  return pairingStep(async () => {
    // A stale "not set up" never outlives a connection: re-checked here,
    // after every earlier pairing write has landed.
    if (value === true && await everConnected()) value = false;
    await writeNotSetUp(value === true);
    return value === true;
  });
}

async function writeNotSetUp(value) {
  try {
    const got = await ext.storage.local.get(LOCKE_NOT_SET_UP_KEY);
    if (got?.[LOCKE_NOT_SET_UP_KEY] === value) return;
    await ext.storage.local.set({ [LOCKE_NOT_SET_UP_KEY]: value });
  } catch { /* the next health check retries */ }
}

async function recordNotSetUp(requested) {
  // What was actually stored, which a connection that landed first overrides.
  const value = await storeNotSetUp(requested);
  await setActionTitle(value);
  await maybeShowNotConnectedTab(value);
  return value;
}

// The one-time "Locke isn't connected yet" tab (popup/welcome.html). Armed by
// onInstalled on a FRESH install, on browsers with no data-sharing page
// (Firefox and Edge open that page instead, and it carries the same link).
// The first answer about set-up decides it and disarms it, whichever way it
// goes: not set up → the tab opens; Locke already there, or an IT-managed
// install → nothing opens. So it can only ever appear once per install. The
// in-memory promise stops a capture and a health check racing to open two.
// WELCOME_DONE_KEY is permanent: once the decision is made it is never armed
// again, even if the browser fires `install` again (Chromium does, on every
// launch, for an extension loaded with --load-extension).
const WELCOME_PENDING_KEY = 'notConnectedTabPending';
const WELCOME_DONE_KEY = 'notConnectedTabDecided';
let welcomeDecision = null;
function maybeShowNotConnectedTab(notSetUp) {
  welcomeDecision ??= (async () => {
    try {
      const got = await ext.storage.local.get(WELCOME_PENDING_KEY);
      if (got?.[WELCOME_PENDING_KEY] !== true) return;
      await ext.storage.local.remove(WELCOME_PENDING_KEY);
      await ext.storage.local.set({ [WELCOME_DONE_KEY]: true });
      if (notSetUp) await ext.tabs.create({ url: ext.runtime.getURL('popup/welcome.html'), active: true });
    } catch { /* cosmetic: the popup and toolbar still say it */ }
  })();
  return welcomeDecision;
}

// The toolbar tooltip. While Locke is not set up it says so in words, so the
// state is visible on hover without opening the popup; otherwise it is the
// manifest's own title. Cosmetic: never let it fail a check.
async function setActionTitle(notSetUp) {
  try {
    const title = notSetUp === true
      ? 'Locke Extension — not connected. Install the Locke desktop app to start screening (click for the link).'
      : privateWindowsHint() !== null
        ? 'Locke Extension — private windows are not covered yet. Click for the steps.'
        : (ext.runtime.getManifest?.()?.action?.default_title ?? 'Locke Extension');
    await ext.action.setTitle({ title });
  } catch { /* the badge and popup still say it */ }
}

// Not set up, before any data-sharing consent (Firefox/Edge): the extension
// may not talk to the app yet, so it cannot have seen it. Decided from local
// state only — nothing is sent anywhere to find out.
async function notSetUpWithoutProbe() {
  if (await everConnected()) return false;
  if (await isManagedInstall()) return false;
  return true;
}

// An administrator-installed or policy-configured extension keeps the full
// fail-closed posture from the first request: IT pushed it on purpose and may
// be relying on it before the desktop app lands. `management.getSelf` needs no
// permission; any failure counts as managed, which keeps blocking.
async function isManagedInstall() {
  try {
    if (Object.keys(await getManagedSettings()).length > 0) return true;
    const self = await ext.management?.getSelf?.();
    return self?.installType === 'admin';
  } catch { return true; }
}

// The relay code for a browser that could not start the native host. Only when
// the browser says no host is registered at all, this profile has never
// reached Locke, and IT did not install it, does that mean "the desktop app is
// not set up here yet". A host that exited or disconnected may have crashed
// mid-screen, so it stays 'no-bridge' (fail-closed).
async function noBridgeCode(hostMissing) {
  if (!hostMissing) return 'no-bridge';
  if (await everConnected()) return 'no-bridge';
  if (await isManagedInstall()) return 'no-bridge';
  return LOCKE_NOT_SET_UP;
}

async function getState() {
  const got = await ext.storage.session.get(STATE_KEY);
  return got?.[STATE_KEY] ?? initialState();
}

async function setState(state) {
  await ext.storage.session.set({ [STATE_KEY]: state });
}

// ── Screening evidence ──────────────────────────────────────────────
//
// The health check answers "is the Locke desktop app reachable". It cannot
// answer "is anything actually screening", because the host's probe only
// establishes reachability and the screener behind it can be dead — so a popup
// that reads one as the other tells the user they are protected while nothing
// is. shared/screening.js holds the reasoning; this holds the storage.
//
// What accrues here is first-hand: every capture receipt is testimony from the
// screener itself. Alongside it we keep the fail-open tallies, because a
// sanctioned bypass that nobody can see is indistinguishable from a clean
// screen, which is the whole reason `unchecked` exists.

function initialScreening() {
  return {
    // AVAILABLE | UNAVAILABLE | UNCONFIRMED ("a capture failed and we cannot
    // tell whose fault it was" — shared/screening.js) | null (nothing yet)
    state: null,
    fragment: null,     // which INFRASTRUCTURE_REASONS fragment matched, if any
    code: null,         // our own closed-set code for a capture that failed
    at: 0,              // when the evidence was observed
    uncheckedSends: 0,  // requests that left WITHOUT a full screen (fail-open)
    pausedSends: 0,     // requests that went out unscreened during the user's Locke pause
    withheldItems: 0,   // items held back because they could not be examined
    redactedItems: 0,   // PII spans the screener actually found and removed
    // Requests the desktop app DECIDED to block. Not requests blocked because
    // the chain was broken — those are an outage and are named by
    // `lastCaptureFailure`, not counted here. See shared/screening.js
    // `tallyFromReceipt` for why the two must not be pooled.
    blockedSends: 0,
    lastBlockAt: null,  // drives the badge's BLOCK_BADGE_MS window
    lastUncheckedAt: null
  };
}

// Which of the served entries name a surface we actually screen.
//
// The same membership rule the desktop app applies to its own half: an entry
// has effect only if the
// catalog already matches it, and `hostMatches` is the one definition of that
// — so `openai.com` counts, because `chat.openai.com` is below it, while
// `login.bank.example` resolves to nothing here and is reported as ignored
// rather than stored. Shape validation alone could not tell those apart.
//
// The remainder is not dropped silently: it becomes `ignored_count` in the
// ack, which is how a setting that names nothing we screen gets *reported*
// instead of just quietly failing to do anything.
function applicableDisabledHosts(served) {
  return served.filter((entry) => WEB_HOSTS.some((host) => hostMatches(entry, host)));
}

// Persist the desktop app's disable set, and only when it actually changed —
// every write fires storage.onChanged in every content script on every open
// tab, which re-pushes config to each shim. The set moves when a user flips a
// toggle; the health probe runs on a heartbeat.
//
// Stores the applied set and the count it could not apply, because that pair
// IS the ack we owe the desktop app (reportedApplied below sends it back on
// the next probe). Keeping it in memory instead would lose it to the next
// worker eviction, which on MV3 is constantly.
async function storeDisabledWebHosts(served) {
  const applied = { hosts: applicableDisabledHosts(served), ignoredCount: 0 };
  applied.ignoredCount = served.length - applied.hosts.length;
  try {
    const stored = (await ext.storage.local.get(DISABLED_WEB_HOSTS_KEY))?.[DISABLED_WEB_HOSTS_KEY];
    const same = stored && typeof stored === 'object' &&
      Array.isArray(stored.hosts) && stored.ignoredCount === applied.ignoredCount &&
      stored.hosts.length === applied.hosts.length &&
      stored.hosts.every((host, i) => host === applied.hosts[i]);
    if (same) return applied;
    await ext.storage.local.set({ [DISABLED_WEB_HOSTS_KEY]: applied });
  } catch { /* storage unavailable — the previous set stands */ }
  return applied;
}

// Content scripts read the fail-open window straight from storage.session
// (see content-script.js), which Chromium hides from them by default.
try {
  const lifted = ext.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
  if (lifted && typeof lifted.catch === 'function') lifted.catch(() => {});
} catch { /* no such API (Firefox) — content scripts then read closed */ }

// Persist the fail-open window the host reported. Only a status reply that
// said something rewrites it (`served` null leaves the last answer, which
// expires on its own). Written only on change, so content scripts re-push
// config exactly when the answer moved.
async function storeFailOpen(served) {
  if (!served) return;
  try {
    const stored = (await ext.storage.session.get(FAIL_OPEN_KEY))?.[FAIL_OPEN_KEY];
    if (stored && stored.failOpen === served.failOpen && stored.untilMs === served.untilMs) return;
    await ext.storage.session.set({
      [FAIL_OPEN_KEY]: { failOpen: served.failOpen, untilMs: served.untilMs, receivedAt: Date.now() }
    });
  } catch { /* storage unavailable — the previous answer stands, and expires */ }
}

// Persist the desktop app's highlighting switch, only when it moved: every
// write re-pushes config to every open tab. `null` said nothing.
async function storeHighlight(served) {
  if (typeof served !== 'boolean') return;
  try {
    if ((await ext.storage.local.get(HIGHLIGHT_KEY))?.[HIGHLIGHT_KEY] === served) return;
    await ext.storage.local.set({ [HIGHLIGHT_KEY]: served });
  } catch { /* storage unavailable — the previous answer stands */ }
}

// What this extension is currently enforcing, for the ack. Read from storage
// rather than remembered, for the same eviction reason. `null` when we have
// nothing stored: the host must then write no ack at all rather than one
// claiming an empty set is in force.
async function reportedApplied() {
  try {
    const stored = (await ext.storage.local.get(DISABLED_WEB_HOSTS_KEY))?.[DISABLED_WEB_HOSTS_KEY];
    if (!stored || typeof stored !== 'object' || !Array.isArray(stored.hosts)) return null;
    return { hosts: stored.hosts, ignoredCount: Number.isSafeInteger(stored.ignoredCount) ? stored.ignoredCount : 0 };
  } catch {
    return null;
  }
}

async function getScreening() {
  try {
    const got = await ext.storage.session.get(SCREENING_KEY);
    const stored = got?.[SCREENING_KEY];
    return (stored && typeof stored === 'object') ? { ...initialScreening(), ...stored } : initialScreening();
  } catch {
    return initialScreening();
  }
}

// A capture happens per outbound AI request, so refreshing the timestamp on
// every one would mean a session-storage write per keystroke-ish send. Only
// write when something meaningful moved, or when the stored evidence is old
// enough that its freshness is what's being asserted.
const SCREENING_WRITE_MIN_INTERVAL_MS = 30_000;

// Captures run concurrently (a busy chat page has several in flight), and a
// read-modify-write on session storage would silently drop increments under a
// burst. "How many requests went out unscreened" is precisely the number that
// must not be quietly wrong, so the writes are serialized. They are tiny and
// already off the critical path, so the queue costs nothing perceptible.
let screeningWrites = Promise.resolve();

function noteScreening(evidence, tally) {
  if (!evidence && !tally) return screeningWrites;
  screeningWrites = screeningWrites.then(() => applyScreening(evidence, tally)).catch(() => {});
  return screeningWrites;
}

async function applyScreening(evidence, tally) {
  try {
    const prev = await getScreening();
    const next = { ...prev };
    let changed = false;

    if (evidence) {
      const code = evidence.code ?? null;
      if (prev.state !== evidence.state || prev.fragment !== evidence.fragment ||
          (prev.code ?? null) !== code) {
        changed = true;
        // A screening outage and its recovery are exactly what an admin
        // reconstructing "what happened on this machine" needs, and the
        // fragment is from our own closed set — never a string echoed from
        // upstream. Shape-only, like every other audited event.
        //
        // "Restored" is asserted ONLY on a real positive. Leaving an outage
        // for UNCONFIRMED is not a recovery — it is losing sight of the thing
        // that was broken — and an audit trail that records the second as the
        // first is the same lie as a green popup, written down for an
        // incident responder to read later.
        if (evidence.state === SCREENING.UNAVAILABLE) {
          appendAudit('screening-unavailable', { fragment: evidence.fragment });
        } else if (evidence.state === SCREENING.AVAILABLE && prev.state === SCREENING.UNAVAILABLE) {
          appendAudit('screening-restored', {});
        }
      } else if (evidence.at - (prev.at ?? 0) > SCREENING_WRITE_MIN_INTERVAL_MS) {
        changed = true;
      }
      next.state = evidence.state;
      next.fragment = evidence.fragment;
      next.code = code;
      next.at = evidence.at;
    }

    if (tally && (tally.uncheckedSends > 0 || tally.withheldItems > 0 ||
                  tally.redactedItems > 0 || tally.blockedSends > 0 || tally.pausedSends > 0)) {
      next.pausedSends = (prev.pausedSends ?? 0) + (tally.pausedSends ?? 0);
      next.uncheckedSends = (prev.uncheckedSends ?? 0) + tally.uncheckedSends;
      next.withheldItems = (prev.withheldItems ?? 0) + tally.withheldItems;
      next.redactedItems = (prev.redactedItems ?? 0) + (tally.redactedItems ?? 0);
      next.blockedSends = (prev.blockedSends ?? 0) + (tally.blockedSends ?? 0);
      if (tally.uncheckedSends > 0) next.lastUncheckedAt = evidence?.at ?? Date.now();
      // Stamped from the receipt's own observation time when we have one, so
      // the badge window is measured from when the block HAPPENED rather than
      // from when this serialized write got its turn.
      if (tally.blockedSends > 0) next.lastBlockAt = evidence?.at ?? Date.now();
      changed = true;
    }

    if (!changed) return;
    await ext.storage.session.set({ [SCREENING_KEY]: next });
    await refreshBadgeFromEvidence(next);
  } catch {
    /* evidence-keeping must never be the thing that breaks a capture */
  }
}

// Re-derive the toolbar badge from evidence a capture just produced.
//
// The badge used to move only in `runCheck`, on the heartbeat — so a screener
// that died between beats left the toolbar clean for up to 30 s while every
// in-scope request on the page was already being refused. The evidence for
// that outage was in hand at the instant of the first failed send; nothing but
// the wiring made the user wait for a timer to see it. Same for the leak mark:
// a fail-open send that ships unexamined bytes is over by the time the next
// heartbeat runs.
//
// Deliberately does NOT re-run the health probe or rewrite the stored state.
// The held request is waiting on the capture reply this rides behind, so this
// path may cost nothing measurable; and the connection status it reads is the
// last one a real probe established, which is the only status anyone here is
// entitled to assert. `screeningFor` with no live signal falls through to
// exactly the evidence just written — see shared/screening.js.
// `null` means "re-derive from whatever is stored" — the shape the badge-clear
// timer uses, and the one a caller with no evidence in hand wants: reading the
// stored copy is how it avoids blanking a badge the current status still earns.
async function refreshBadgeFromEvidence(evidence) {
  try {
    const stored = evidence ?? await getScreening();
    const state = await getState();
    const now = Date.now();
    await applyBadge(
      state.status,
      screeningFor(state.status, stored, now),
      captureFailureToName(stored, now)?.code ?? null,
      stored
    );
  } catch {
    /* the badge is a hint; never let it break the capture path */
  }
}

// ── Audit log ───────────────────────────────────────────────────────
//
// Persists important events to storage.local as a 100-entry ring buffer for
// IT incident response. Each entry is shape-only — no request bodies, no PII.
//
// Audited events. The `kind` strings below are this extension's own storage
// vocabulary and are kept as they are; the descriptions say what each means:
//   daemon-down            — the host could no longer reach the desktop app
//   daemon-recovered       — the host reached the desktop app again
//   bridge-missing         — the native-messaging host is not registered
//   policy-loaded          — managed-storage values present at startup
//   csp-violation          — CSP violation on an extension page
//   screening-unavailable  — a capture proved nothing could screen
//   screening-restored     — a capture proved something could again
const AUDITED_KINDS = new Set([
  'daemon-down',
  'daemon-recovered',
  'bridge-missing',
  'policy-loaded',
  'csp-violation',
  'screening-unavailable',
  'screening-restored'
]);

async function appendAudit(kind, details = {}) {
  if (!AUDITED_KINDS.has(kind)) return;
  try {
    const got = await ext.storage.local.get(AUDIT_KEY);
    const log = Array.isArray(got?.[AUDIT_KEY]) ? got[AUDIT_KEY] : [];
    log.push({ ts: Date.now(), kind, details });
    if (log.length > AUDIT_MAX_ENTRIES) {
      log.splice(0, log.length - AUDIT_MAX_ENTRIES);
    }
    await ext.storage.local.set({ [AUDIT_KEY]: log });
  } catch {
    /* storage failure is non-fatal — never throw from audit path */
  }
}

// The toolbar badge, from the connection status AND the screening state.
//
// Connected shows no badge at all, which reads as "nothing to report". That is
// the right mark for a connected extension that is screening, and the wrong
// one for a connected extension whose screener is down — in that state every
// in-scope request is being held back and the toolbar is saying nothing about
// it, which is the same unearned reassurance the popup used to give. So a
// connected-but-not-screening extension gets the amber `!` that STATUS.NO_BRIDGE
// already uses for "up, but something needs you".
//
// UNCONFIRMED keeps the blank badge for the state it was named after — "no
// capture has proved anything yet", typically a fresh browser start. An absent
// mark is the absence of a claim, not a green one, and "we cannot tell yet"
// does not warrant pulling the user's eye to the toolbar on every startup.
//
// ONE EVENT INSIDE UNCONFIRMED IS MARKED, and the split is deliberate.
// `code: 'sent-unscreened'` is not "we cannot tell": it is a fact we know —
// under the user's own fail-open window a request went out carrying bytes
// nobody examined (shared/screening.js `shippedUnscreened`). Left blank, the
// one state where content provably left unprotected was the one state the
// toolbar said nothing about, while a screening outage — where nothing leaked,
// because everything was held back — wore the amber `!`. That ordering is
// backwards: the outage is the safe failure and the leak is the costly one.
//
// It is the SAME amber `!`, not a new glyph. The mark means "up, but something
// needs you" in both cases and the popup one click away carries the sentence
// that distinguishes them (`popup/copy.js` gives `sent-unscreened` its own
// line, saying plainly that the bytes left). A second glyph would ask the user
// to learn a legend to find out what the popup will tell them in words.
//
// It clears itself. `lastCaptureFailure` is null outside
// SCREENING_CONTRADICTION_WINDOW_MS and one clean receipt restores AVAILABLE,
// so this marks a recent event, never a standing penalty for a setting the
// user is entitled to have on.
// The blocked-count badge text, or null when the window is closed or there is
// nothing to report. A pure function of the stored evidence and the clock, so a
// badge write from ANY wake — capture, heartbeat, popup — computes it afresh and
// an evicted worker cannot leave a stale number behind.
//
// Clamped at 99+: three characters is roughly all a badge renders legibly, and
// the exact figure past that point is the popup's job anyway.
function blockBadgeText(evidence, now) {
  const count = Number(evidence?.blockedSends) || 0;
  const at = Number(evidence?.lastBlockAt) || 0;
  if (count <= 0 || at <= 0) return null;
  // A future timestamp means a clock that moved backwards, not a block that has
  // not happened yet; treat it as expired rather than as a window that never
  // closes.
  const age = now - at;
  if (age < 0 || age > BLOCK_BADGE_MS) return null;
  return count > 99 ? '99+' : String(count);
}

async function applyBadge(status, screening = null, captureCode = null, evidence = null) {
  const base = BADGE[status] ?? BADGE[STATUS.UNKNOWN];
  // The private-windows hint (a team-locked PC where the extension is not
  // allowed in private windows) is the same "up, but something needs you"
  // mark; the popup carries the sentence and the steps.
  const needsAttention = status === STATUS.CONNECTED &&
    (screening === SCREENING.UNAVAILABLE || captureCode === 'sent-unscreened' ||
      privateWindowsHint() !== null);
  const { text, color } = needsAttention ? BADGE[STATUS.NO_BRIDGE] : base;

  // The blocked count fills the EMPTY badge and nothing else. Every existing
  // badge value still wins — '…' warming, 'off' disconnected, '!' attention,
  // '?' unknown — so no state that already means something is overwritten by a
  // count, and the '' healthy badge is the only one relaxed. That keeps the
  // whole existing contract intact: a non-empty badge still means exactly what
  // it meant before, and the one new value is scoped to the ten seconds after a
  // block on an otherwise-healthy browser.
  //
  // Colour is left as the base status colour — green, when this can appear at
  // all. A block is enforcement working, and repainting the badge amber or red
  // for it would say the opposite.
  // One clock reading for the whole decision, so the text and the clear that
  // follows it cannot disagree about what time it is.
  const now = Date.now();
  const blocked = text === '' ? blockBadgeText(evidence, now) : null;

  try {
    await ext.action.setBadgeBackgroundColor({ color });
    await ext.action.setBadgeText({ text: blocked ?? text });
  } catch {
    /* action API occasionally unavailable during transitions */
  }

  // Best-effort prompt clear. The window is authoritative — this only decides
  // whether the badge empties on time or waits for the next wake. A worker
  // evicted before it fires loses nothing but the promptness.
  if (blocked) scheduleBlockBadgeClear(blockBadgeRemainingMs(evidence, now));
}

// What is LEFT of the window, not how long the window is.
//
// The clear used to be scheduled at BLOCK_BADGE_MS from the moment it was
// armed, which is only the same thing on the wake that recorded the block. Any
// later badge write inside the window — the next heartbeat, a popup opening, a
// second capture — re-armed a full ten seconds from THEN, so a wake at +9 s left
// the count on the toolbar for 19 s. Repeated often enough (a busy chat page
// writes the badge on every capture) the badge could be held past the window
// indefinitely, which is precisely the "empty when healthy" contract this
// feature promised not to break.
function blockBadgeRemainingMs(evidence, now) {
  const at = Number(evidence?.lastBlockAt) || 0;
  return Math.max(0, BLOCK_BADGE_MS - (now - at));
}

// One pending clear at a time: a burst of blocks should extend the window, not
// queue a clear per block, each of which would fire while the window is still
// open and be immediately undone by the next capture's badge write.
let blockBadgeClear = null;
function scheduleBlockBadgeClear(remainingMs) {
  if (blockBadgeClear) clearTimeout(blockBadgeClear);
  blockBadgeClear = setTimeout(() => {
    blockBadgeClear = null;
    // Re-derive rather than blanking: the status may have moved to something
    // with its own badge value in the meantime, and this must not clobber it.
    void refreshBadgeFromEvidence(null);
  }, remainingMs + 250);
  // Node's timers keep the process alive and fire into whatever runs next; a
  // browser's do not. Under `node --test` that difference is a pending badge
  // write landing in an unrelated later test, which is how a suite gets a
  // failure nobody can place. `unref` is Node-only and absent in the worker.
  blockBadgeClear?.unref?.();
}

// Test hook, and the reason it exists rather than the tests reaching in: the
// timer above is deliberately fire-and-forget in production, so there is no
// natural seam to await. A suite that has just driven a block needs to cancel
// the pending clear before moving on, or the next test inherits it.
// `unref` alone is not enough — it stops the timer holding the process open, not
// from firing while the process is still busy.
export function __cancelBlockBadgeClear() {
  if (blockBadgeClear) clearTimeout(blockBadgeClear);
  blockBadgeClear = null;
}

// A Promise belongs to this worker instance. Session storage outlives worker
// eviction and cannot be a lock: no old task remains to release it on wake.
let healthCheck = null;
function runCheck(reason = 'alarm') {
  if (healthCheck) return healthCheck;
  healthCheck = performCheck(reason).finally(() => { healthCheck = null; });
  return healthCheck;
}

async function consentRequiredState() {
  const notSetUp = await storeNotSetUp(await notSetUpWithoutProbe());
  const state = { ...initialState(), error: DATA_CONSENT_REQUIRED, screening: SCREENING.UNAVAILABLE, notSetUp };
  await setState(state);
  await ext.action.setBadgeText({ text: '!' });
  await ext.action.setBadgeBackgroundColor({ color: '#f59e0b' });
  await setActionTitle(notSetUp);
  broadcast(state);
  return state;
}

async function performCheck(_reason) {
  try {
    const consent = await readDataConsent();
    if (!consent.granted || !consentIsCurrent(consent)) return consentRequiredState();
    const settings = await getSettings();
    const prev = await getState();
    // Sent with the probe so the native host can write the extension's half
    // of the surface-override ack. It reports the
    // PREVIOUS round's applied set — the browser cannot confirm a set it has
    // not stored yet — so the ack trails the file by one heartbeat. That lag
    // is the honest content: it is the gap between written and enforced.
    const result = await checkHealth({ settings, applied: await reportedApplied() });

    if (result.error === DATA_CONSENT_REQUIRED || !consentIsCurrent(consent)) return consentRequiredState();

    const statusChanged = result.status !== prev.status;
    const isFailure = result.status === STATUS.DISCONNECTED || result.status === STATUS.NO_BRIDGE;
    const consecutiveFailures = isFailure ? (prev.consecutiveFailures ?? 0) + 1 : 0;

    if (statusChanged) {
      if (result.status === STATUS.DISCONNECTED) {
        appendAudit('daemon-down', { from: prev.status, error: result.error });
      } else if (result.status === STATUS.NO_BRIDGE) {
        appendAudit('bridge-missing', { from: prev.status, kind: result.noBridgeKind ?? null });
      } else if (result.status === STATUS.CONNECTED &&
                 (prev.status === STATUS.DISCONNECTED || prev.status === STATUS.NO_BRIDGE)) {
        appendAudit('daemon-recovered', { from: prev.status, latencyMs: result.latencyMs });
      }
    }

    // The host refused or is missing — ask the desktop app to fix the
    // registration. Fire-and-forget beside the health path, throttled
    // internally; see requestHostRegistration.
    if (result.status === STATUS.NO_BRIDGE) {
      void requestHostRegistration();
    }

    // The connection status says the desktop app is reachable. Whether
    // anything is SCREENING is a separate question with separate evidence, and
    // collapsing the two is how a popup ends up claiming protection that
    // isn't there.
    const screening = await getScreening();
    // The private-window answer as of NOW (the member may have just changed
    // it), for the hint the popup shows.
    await extensionLive.refresh();

    // The surfaces the user switched off in the desktop app. Stored, not held
    // in memory: this worker is evicted constantly, and content scripts read
    // the stored copy directly (content-script.js pushes it to the shim).
    // `null` means the host said nothing this round — an older host, or no
    // reply at all — and leaves the stored set exactly as it was.
    if (result.disabledWebHosts) {
      await storeDisabledWebHosts(result.disabledWebHosts);
    }

    await storeFailOpen(result.failOpen);
    await storeHighlight(result.highlight);

    if (result.status === STATUS.CONNECTED || result.status === STATUS.WARMING) {
      await markEverConnected();
    }

    const next = {
      status: result.status,
      httpStatus: result.httpStatus,
      body: result.body,
      latencyMs: result.latencyMs,
      lastCheck: result.timestamp,
      lastChange: statusChanged ? result.timestamp : prev.lastChange,
      error: result.error,
      consecutiveFailures,
      // A browser that has never reached Locke, on an install IT didn't push:
      // the popup says the app is missing and links to it, and the shim lets
      // non-AI traffic through (LOCKE_NOT_SET_UP).
      notSetUp: await recordNotSetUp(result.status === STATUS.NO_BRIDGE && (await noBridgeCode(result.hostMissing === true)) === LOCKE_NOT_SET_UP),
      // `result.screening` is the host's own live probe answer for THIS check
      // (shared/health-client.js::screeningFromStatus) — 'unavailable', or
      // null. There is deliberately no positive: the probe establishes
      // reachability, not that anything behind it screens. So it can take the
      // answer DOWN instantly when screening dies, and never up; "Active" is
      // earned from capture receipts alone. See shared/screening.js.
      screening: screeningFor(result.status, screening, result.timestamp, result.screening),
      // The capture failure the popup is allowed to name, or null. Non-null
      // only while it is recent enough to be the same event the user is
      // looking at on the page. It reads the same stored evidence
      // `screeningFor` does, so it can never sit next to an "Active" row.
      lastCaptureFailure: captureFailureToName(screening, result.timestamp),
      uncheckedSends: screening.uncheckedSends ?? 0,
      pausedSends: screening.pausedSends ?? 0,
      withheldItems: screening.withheldItems ?? 0,
      redactedItems: screening.redactedItems ?? 0,
      // Requests the desktop app decided to block this session. Carried into
      // the popup's state beside the other three counts; `lastBlockAt` stays in
      // the session evidence, since only the badge window reads it.
      blockedSends: screening.blockedSends ?? 0,
      // `{ browser }` while Locke is team-locked here and this extension is not
      // allowed in private windows, else null. Words and a badge glyph only.
      privateWindows: privateWindowsHint()
    };

    if (!consentIsCurrent(consent)) return consentRequiredState();
    await setState(next);
    if (!consentIsCurrent(consent)) return consentRequiredState();
    await applyBadge(
      next.status, next.screening, next.lastCaptureFailure?.code ?? null, screening
    );
    if (!consentIsCurrent(consent)) return consentRequiredState();
    await scheduleNextAlarm(next);
    if (!consentIsCurrent(consent)) return consentRequiredState();
    broadcast(next);
    return next;
  } catch {
    const consent = await readDataConsent();
    if (!consent.granted || !consentIsCurrent(consent)) return consentRequiredState();
    const prev = await getState();
    const next = {
      ...prev,
      status: STATUS.DISCONNECTED,
      error: 'worker-error',
      lastCheck: Date.now(),
      consecutiveFailures: (prev.consecutiveFailures ?? 0) + 1,
      // Disconnected means no path to the desktop app, so screening is certainly
      // unavailable — never carry a stale "available" through a failure.
      screening: SCREENING.UNAVAILABLE,
      lastCaptureFailure: null
    };
    await setState(next);
    await applyBadge(next.status, next.screening);
    if (!consentIsCurrent(consent)) return consentRequiredState();
    broadcast(next);
    return next;
  }
}

// The HEALTH alarm only. It backs off — deliberately: `checkHealth` is a
// native-messaging round trip that can launch a host process and probe the
// desktop app behind it, and a desktop app that is down should not be hammered with
// that every 30 s indefinitely. Nothing here touches PRESENCE_ALARM, and
// nothing here may: the whole defect this shape fixes was a cheap, always-true
// fact being rationed at the expensive question's rate.
async function scheduleNextAlarm(state) {
  const settings = await getSettings();
  const base = settings.heartbeatSeconds;
  const max = settings.backoffMaxSeconds;
  const fails = state.consecutiveFailures ?? 0;
  const seconds = fails <= 0
    ? base
    : Math.min(base * Math.pow(2, Math.min(fails, 8)), max);

  await ext.storage.session.set({ [BACKOFF_KEY]: seconds });
  await ext.alarms.create(ALARM_NAME, {
    periodInMinutes: Math.max(seconds / 60, 0.5)
  });
}

// ── Desktop presence beacon ─────────────────────────────────────────
//
// Announces this extension to the Locke desktop app's loopback presence
// listener (PRESENCE_URL) so the app can show "extension connected" per
// browser. Fire-and-forget: never awaited by the health path, never affects
// badge/status logic, and every failure is swallowed — the desktop app not
// running is the normal case, so silence is correct. Payload is only
// { browser, version }; no page data ever rides this channel.
//
// WHAT THIS DOES AND DOES NOT CLAIM. It says one thing: this extension is
// installed and its worker is running. It is not evidence that anything was
// screened, that screening is reachable, or that the desktop app is
// connected — those have their own evidence (shared/screening.js) and their
// own surfaces, and none of them is derived from this. That is also why the
// beacon is deliberately absent from the capture path: tying it to real
// traffic would quietly turn "installed" into "screening", which is the
// conflation this codebase keeps having to unwind — and it would spend a
// held request's latency on bookkeeping.
function sendPresenceBeacon() {
  if (requiresDataConsent()) {
    return readDataConsent().then(consent => {
      if (consent.granted && consent.technical && consentIsCurrent(consent)) postPresenceBeacon();
    });
  }
  postPresenceBeacon();
}
// For a short while after a fresh install the beacon also says
// `justInstalled: true`, so the desktop app can come back in front of the
// browser: the person installed the extension and carries on in Locke instead
// of being left on the store page. A yes, never a time or an identifier, and
// absent from every other beacon.
const INSTALLED_AT_KEY = 'freshInstallAt';
const JUST_INSTALLED_MS = 20 * 60 * 1000;
async function justInstalled() {
  try {
    const at = (await ext.storage.local.get(INSTALLED_AT_KEY))?.[INSTALLED_AT_KEY];
    return Number.isFinite(at) && Date.now() - at < JUST_INSTALLED_MS;
  } catch {
    return false;
  }
}
async function postPresenceBeacon() {
  const body = {
    browser: detectBrowser(navigator.userAgent, navigator),
    version: ext.runtime.getManifest().version
  };
  if (await justInstalled()) body.justInstalled = true;
  try {
    fetch(PRESENCE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }).catch(() => {});
  } catch {
    /* fetch unavailable or throwing synchronously — presence is best-effort */
  }
}

// ── Native-host self-registration ───────────────────────────────────
//
// When the native host refuses us (NO_BRIDGE), ask the Locke desktop app to
// authorise this extension's id — the request that replaces "go run
// install.sh --extension-id" with one Allow click in the app. POSTs
// { id, browser, version } to REGISTRATION_URL on the same loopback origin
// as the presence beacon; the app takes the id primarily from the request's
// Origin header (browser-attested) and uses this body as the fallback and
// cross-check.
//
// Deliberately fired on EVERY no-bridge shape, not just "forbidden": the app,
// not the browser's unpinnable error wording, decides what a request means.
// An id that is already authorised (every store install) answers `approved`
// with no UI at all; `not-found` with the app running means registration is
// missing or damaged, and this request is exactly the repair channel.
//
// Chromium-only by construction: a Firefox id is `desktop-connector@
// sonomos.ai`, fixed in the manifest and never path-derived, so there is
// nothing to register — the id-shape gate below keeps Firefox from ever
// POSTing. Same fire-and-forget discipline as the beacon: never awaited by
// the health path, every failure swallowed (the app not running is normal).
//
// The one thing it does on success: an `approved` reply re-arms the health
// alarm at its floor, so recovery costs one heartbeat instead of waiting out
// a 300 s backoff that was earned while the host was refusing us.
async function requestHostRegistration() {
  try {
    const id = ext.runtime.id;
    if (isFirefox() || !/^[a-p]{32}$/.test(id)) return;

    const consent = await readDataConsent();
    if (!consent.granted || !consent.technical || !consentIsCurrent(consent)) return;

    const now = Date.now();
    const stored = await ext.storage.session.get(REGISTRATION_ATTEMPT_KEY);
    const last = stored?.[REGISTRATION_ATTEMPT_KEY] ?? 0;
    if (now - last < REGISTRATION_MIN_INTERVAL_MS) return;
    await ext.storage.session.set({ [REGISTRATION_ATTEMPT_KEY]: now });

    if (!consentIsCurrent(consent)) return;
    const response = await fetch(REGISTRATION_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id,
        browser: detectBrowser(navigator.userAgent, navigator),
        version: ext.runtime.getManifest().version
      })
    });

    let status = null;
    try {
      status = (await response.json())?.status ?? null;
    } catch {
      /* non-JSON reply (old app: a 404) — nothing to act on */
    }
    if (status === 'approved') {
      // The manifest just gained (or already had) this id — probe at the
      // floor instead of the current backoff. runCheck's own
      // scheduleNextAlarm takes over from the next beat.
      await ext.alarms.create(ALARM_NAME, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
    }
  } catch {
    /* app not running, fetch unavailable, storage failure — all normal */
  }
}

// Arm the presence tick if it is not already armed.
//
// IDEMPOTENT ON PURPOSE. `alarms.create` REPLACES an alarm of the same name
// and restarts its countdown, so an unconditional create on a worker that
// wakes often would keep pushing the tick into the future and starve the very
// signal it exists to produce. Asking first is what makes it safe to call
// this from the module's top level, which is where it earns its keep: the MV3
// worker re-evaluates on every wake, so any wake at all — a capture, a health
// beat, a popup — re-arms a presence alarm lost to an update or a crash.
//
// It never runs the health probe and never reads the connection state; there
// is no state in which the extension declines to say it is installed.
async function ensurePresenceAlarm() {
  try {
    if (await ext.alarms.get(PRESENCE_ALARM)) return false;
  } catch {
    // A browser that cannot be asked what is armed gets the create anyway.
    // Re-creating costs one restarted countdown; not creating costs presence.
  }
  try {
    await ext.alarms.create(PRESENCE_ALARM, { periodInMinutes: PRESENCE_INTERVAL_SECONDS / 60 });
    return true;
  } catch {
    return false;
  }
}

// ── "This extension is running here, now" (team-locked PCs) ─────────
//
// One long-lived native-messaging port to the host, over which we say
// `{ type: 'extension-live', v: 1, private_allowed }`. The logic, the
// back-off and the old-host handling live in shared/extension-live.js; this is
// the wiring: what the browser answers, when to speak, and who may be told.
//
// `private_allowed` is `extension.isAllowedIncognitoAccess()`. Chrome and Edge
// call it "Allow in Incognito" / "Allow in InPrivate", Firefox "Run in Private
// Windows". A read that fails is "not allowed": the safe direction for the
// proxy, which (when the administrator has turned on Locke's live-extension
// check) only hands traffic to an extension that is allowed there.
async function readPrivateAllowed() {
  try {
    if (typeof ext.extension?.isAllowedIncognitoAccess !== 'function') return null;
    return (await ext.extension.isAllowedIncognitoAccess()) === true;
  } catch {
    return null;
  }
}

// The same consent that lets the extension send a request to the Locke app for
// screening: data consent (including `orgDataConsent` from an organisation's
// policy), on every build and store copy. It does NOT wait for the optional
// technical consent that gates the presence beacon: this message is part of
// screening, not an indicator, and it carries nothing about the browser. It
// matters only on a team-locked PC whose administrator has turned on Locke's
// live-extension check; with the check off (the default) the proxy does not
// look at it. No data consent: no message, no port, and, where the check is on,
// the proxy does not hand that browser's traffic to us. A build that needs no
// store consent (the Chrome Web Store copy) has nothing to wait for.
async function liveMayTalk() {
  if (!requiresDataConsent()) return true;
  const consent = await readDataConsent();
  return consent.granted === true && consentIsCurrent(consent);
}

// ── The tab sweep (R14-1, R15-2) ────────────────────────────────────
//
// Browsers inject content scripts only into pages that LOAD after the extension
// is there. A tab that was open before the extension arrived, or before it was
// allowed in private windows, has no page script, so its prompts would leave
// unscreened while the proxy has already handed the browser to us. That only
// matters on a TEAM-LOCKED PC, so nothing is swept or reloaded anywhere else:
// the sweep runs only after the Locke helper's ack says `team_locked: true`
// (shared/extension-live.js has the order). Then the tabs that can have no
// script at all are pinged and the silent ones reloaded, once, before the
// message that says `private_allowed: true`. WHICH tabs depends only on what
// changed (shared/tab-plan.js): the lock newly seen (this covers a first install
// on a locked PC) sweeps every tab, private windows newly allowed sweep the
// private tabs, and anything else (a browser start, an update, a service-worker
// wake) sweeps none: a tab orphaned by a reload or update already blocks every
// screened request. No tab address is read and no permission was added: the
// browser gives every extension a tab's id, `incognito`, `status` and
// `discarded`, and `tabs.sendMessage` / `tabs.reload` / `tabs.onUpdated` need
// nothing extra.
const SWEEP_RUN_ID = (() => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
})();

const tabView = (t) => ({
  id: t.id, incognito: t.incognito === true, status: t.status, discarded: t.discarded
});

// Which tabs started loading, from `tabs.onUpdated`, which needs no permission
// (the url is withheld, the status is not). Listened to only while a sweep is
// running: a listener kept for good would wake this worker on every navigation.
function watchTabLoads() {
  const seen = new Map();
  const onUpdated = (tabId, changeInfo) => {
    if (changeInfo && changeInfo.status === 'loading') seen.set(tabId, Date.now());
  };
  ext.tabs.onUpdated.addListener(onUpdated);
  return {
    saw: (id, since) => (seen.get(id) ?? 0) >= since,
    stop: () => { try { ext.tabs.onUpdated.removeListener(onUpdated); } catch { /* already gone */ } }
  };
}

async function loadSweepMemory() {
  const got = await ext.storage.session.get(TAB_SILENT_KEY);
  return got?.[TAB_SILENT_KEY] || {};
}

const tabSweep = createTabSweep({
  runId: SWEEP_RUN_ID,
  listTabs: async () => (await ext.tabs.query({})).map(tabView),
  getTab: async (id) => {
    try { return tabView(await ext.tabs.get(id)); } catch { return null; }
  },
  ping: (id, run) => ext.tabs.sendMessage(id, { type: MSG.LIVE_PING, run }, { frameId: 0 }),
  reload: (id) => ext.tabs.reload(id),
  watchLoads: watchTabLoads,
  loadMemory: loadSweepMemory,
  saveMemory: (memory) => ext.storage.session.set({ [TAB_SILENT_KEY]: memory }),
  log: (result) => {
    // Counts and a reason word only. No address, no tab id.
    const fields = { ok: result.ok, reason: result.reason, ...(result.counts || {}) };
    if (result.ok) relayDebug('tab-sweep', fields); else relayWarn('tab-sweep', fields);
  }
});

const tabPlanner = createTabPlanner({
  readRecord: async () => (await ext.storage.local.get(TAB_PLAN_KEY))?.[TAB_PLAN_KEY],
  writeRecord: (record) => ext.storage.local.set({ [TAB_PLAN_KEY]: record }),
  sweep: (plan) => tabSweep.sweep(plan),
  recheck: async () => {
    const got = await tabSweep.recheck();
    if (got.checked > 0) relayDebug('tab-sweep-recheck', got);
  }
});

const extensionLive = createExtensionLive({
  connect: () => ext.runtime.connectNative(NATIVE_HOST),
  readPrivateAllowed: async () => {
    const value = await readPrivateAllowed();
    void tabPlanner.observePrivate(value);
    return value;
  },
  mayTalk: liveMayTalk,
  gate: (info) => tabPlanner.gate(info),
  nothingOwed: () => tabPlanner.nothingOwed(),
  lastError: () => ext.runtime.lastError,
  onChange: () => { void showPrivateWindowsHint(); }
});

// Idempotent for the same reason ensurePresenceAlarm is: `alarms.create`
// restarts the countdown, and a worker that wakes often would otherwise keep
// pushing the tick into the future.
async function ensureExtensionLiveAlarm() {
  try {
    if (await ext.alarms.get(EXTENSION_LIVE_ALARM)) return;
  } catch { /* cannot ask what is armed: create anyway */ }
  try {
    await ext.alarms.create(EXTENSION_LIVE_ALARM, { periodInMinutes: EXTENSION_LIVE_PERIOD_MINUTES });
  } catch { /* the port and the other triggers still run */ }
}

function sayExtensionLive() {
  void ensureExtensionLiveAlarm();
  return extensionLive.announce();
}

// Anything that could change `private_allowed`, or whether we may say it.
try {
  ext.permissions?.onAdded?.addListener(() => { void extensionLive.announce(); });
  ext.permissions?.onRemoved?.addListener(() => { void extensionLive.announce(); });
} catch { /* no permissions events: the alarm still re-reads it every 30 s */ }
onDataConsentChanged(() => { void extensionLive.announce(); });

// ── The member-facing hint: private windows are not covered ─────────
//
// On a team-locked PC where this extension is NOT allowed in private windows,
// a private window cannot be handed to us, so Locke does not let it through
// unscreened and AI sites may not load properly there. The member is told in
// the popup (popup/copy.js, with the steps for their browser) and the toolbar
// badge turns to the same amber `!` the popup explains. Nothing is drawn in a
// page. It shows for as long as the condition holds and clears itself the
// moment `private_allowed` becomes true, `team_locked` is false, or the host
// stops answering.
//
// ONLY the latest ack from the host says the PC is team-locked
// (`team_locked: true`). No ack, or an ack without the field (an older Locke),
// is "not known" and shows nothing: there is no guessing from how the
// extension was installed. And nothing about screening reads this; it decides
// words and one badge glyph, never whether a request is held, sent or blocked.
function liveBrowser() {
  return liveBrowserName({
    firefox: isFirefox(),
    edgeAddonsCopy: isEdgeAddonsCopy(),
    userAgent: navigator.userAgent,
    nav: navigator
  });
}

// `{ browser }` while the hint applies, else null. Read from the live port's
// own state, so a stale answer cannot outlive the port that gave it.
function privateWindowsHint() {
  const live = extensionLive.state();
  return live.teamLocked === true && live.privateAllowed === false
    ? { browser: liveBrowser() }
    : null;
}

// The condition moved. Put it into the stored state the popup renders, the
// toolbar badge and the tooltip, without waiting for the next health check.
async function showPrivateWindowsHint() {
  try {
    const hint = privateWindowsHint();
    const state = await getState();
    if ((state.privateWindows?.browser ?? null) === (hint?.browser ?? null)) return;
    const next = { ...state, privateWindows: hint };
    await setState(next);
    await refreshBadgeFromEvidence(null);
    await setActionTitle(next.notSetUp === true);
    broadcast(next);
  } catch { /* a hint: never let it break anything else */ }
}

function broadcast(state) {
  try {
    ext.runtime.sendMessage({ type: MSG.STATE_UPDATE, state }).catch(() => {});
  } catch {
    /* no listeners — fine */
  }
}

function isTrustedSender(sender) {
  return sender && sender.id === ext.runtime.id;
}

// ── Capture relay ───────────────────────────────────────────────────
//
// One held AI request from a content script — the shim's synthesized raw HTTP
// request, base64 — goes through the native messaging host to the Locke
// desktop app, which returns a Receipt carrying the verdict:
// { decision, reason, redactedCount, requestB64? } where `requestB64`
// (redact only) is the whole rebuilt request. We hand that straight back to
// the content script, which relays it to the shim to enforce. The raw request
// and the rebuilt one (both sensitive) cross native messaging to the same-user
// host; we never log them here — only the receipt metadata.

// Diagnostics for the relay hop, in the same `[sonomos] reason=…` logfmt the
// shim uses so both halves of the chain grep alike. Shape-only: how many bytes
// of base64 crossed, how long it took, which decision came back — never the
// payload. Warnings are unconditional (a failed relay is always a blocked
// send); the healthy line is debug and gated behind the debugLogging setting.
function relayWarn(reason, fields) {
  try { console.warn(`[sonomos] reason=${reason} via=service-worker${logfmt(fields)}`); } catch { /* no console */ }
}

function relayDebug(reason, fields) {
  if (!debugLogging) return;
  try { console.debug(`[sonomos] reason=${reason} via=service-worker${logfmt(fields)}`); } catch { /* no console */ }
}

function logfmt(fields) {
  let out = '';
  for (const key of Object.keys(fields)) {
    const value = fields[key];
    if (value === undefined || value === null) continue;
    const s = String(value);
    out += ` ${key}=${/[\s"=]/.test(s) ? JSON.stringify(s) : s}`;
  }
  return out;
}

// Error text from the native-messaging layer names hosts and shapes, never
// request content — but clip it anyway so nothing upstream can turn one line
// into a dump.
function clip(s, max = 120) {
  if (typeof s !== 'string') return null;
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

// Cached so the capture path never blocks on a storage read. Only the debug
// lines consult it; warnings are always emitted.
let debugLogging = DEFAULTS.debugLogging;

async function refreshDebugFlag() {
  try {
    const settings = await getSettings();
    debugLogging = settings.debugLogging === true;
  } catch { /* keep the last known value */ }
}

// `provider` is the catalog id the shim attributed this capture to, relayed
// verbatim — this worker holds no catalog of its own and must not coin one.
// Omitted from the frame entirely when there is none, so an unattributed
// capture is byte-identical to the frame older builds sent. `coverage` is the
// shim's catalog hint for the guard's discovery gate (capture_path |
// catalog_host | open_web), relayed the same way: verbatim when it is one of
// the known words, omitted otherwise — and omitted means "screen regardless".
async function captureViaHost(requestB64, provider, coverage) {
  const startedAt = Date.now();
  // Base64 length, not the payload: enough to tell "a 4 MB upload timed out"
  // from "a 2 KB prompt was rejected".
  const b64Bytes = requestB64.length;
  try {
    const response = await nativeRequest({
      type: BRIDGE_MSG.CAPTURE,
      requestB64,
      ...(provider ? { provider } : {}),
      ...(COVERAGE_WORDS.has(coverage) ? { coverage } : {})
    }, NATIVE_CALL_TIMEOUT_MS, 'native-timeout');
    const ms = Date.now() - startedAt;
    if (!response || typeof response !== 'object') {
      relayWarn('bridge-empty', { ms, b64Bytes });
      // Every failure below blocks a real request in the page, so each one is
      // recorded. It proves nothing about the screener — hence UNCONFIRMED, not
      // UNAVAILABLE — but it does prove the popup may not go on claiming a
      // screen it cannot see happening. shared/screening.js draws that line.
      noteScreening(evidenceFromRelayFailure('bridge-empty'), null);
      return { ok: false, code: 'bridge-empty' };
    }
    if (response.type === 'receipt') {
      const receipt = response.receipt ?? null;
      relayDebug('receipt', {
        ms,
        b64Bytes,
        decision: clip(receipt?.decision) ?? 'missing',
        blockCause: clip(receipt?.blockCause) ?? 'missing',
        redactedCount: receipt?.redactedCount ?? null,
        rebuilt: typeof receipt?.requestB64 === 'string'
      });
      // Not awaited: the held request is waiting on this reply, and evidence
      // is never worth a millisecond of a user's send.
      noteScreening(evidenceFromReceipt(receipt), tallyFromReceipt(receipt));
      void markEverConnected();
      return { ok: true, receipt };
    }
    if (response.type === 'error') {
      relayWarn('bridge-error', {
        ms,
        b64Bytes,
        code: clip(response.code) || 'bridge-error',
        detail: clip(response.message)
      });
      noteScreening(evidenceFromRelayFailure(response.code), null);
      return { ok: false, code: response.code || 'bridge-error', message: response.message || '' };
    }
    relayWarn('bridge-unknown-response', { ms, b64Bytes, responseType: clip(String(response.type)) });
    noteScreening(evidenceFromRelayFailure('bridge-unknown-response'), null);
    return { ok: false, code: 'bridge-unknown-response' };
  } catch (e) {
    if (e?.message === DATA_CONSENT_REQUIRED) return { ok: false, code: DATA_CONSENT_REQUIRED };
    const ms = Date.now() - startedAt;
    if (e?.message === 'native-timeout') {
      relayWarn('native-timeout', { ms, b64Bytes });
      noteScreening(evidenceFromRelayFailure('native-timeout'), null);
      return { ok: false, code: 'native-timeout' };
    }
    // This is `runtime.lastError.message` from the per-request native port.
    const detail = e?.message || String(e);
    // The SAME classifier the health check uses, deliberately, instead of the
    // second copy of the pattern list that used to live here. The copies had
    // already drifted: this one tested `native host exited` while Chrome's
    // actual string is "Native host has exited.", so a crashed host was
    // reported to the page as "the desktop app could not be reached. Start
    // it" while the popup — running the other list — was correctly saying the
    // connector had not started. Two surfaces, two stories, one event, which
    // is the exact defect class this round of fixes exists to remove.
    if (classifyLastError(detail) === 'no-bridge') {
      relayWarn('no-bridge', { ms, b64Bytes, detail: clip(detail) });
      noteScreening(evidenceFromRelayFailure('no-bridge'), null);
      // A held request just hit the missing/refusing host — same repair
      // request the health path fires; the internal throttle makes this a
      // no-op when one went out recently.
      void requestHostRegistration();
      const code = await noBridgeCode(isHostMissing(detail));
      // Flip every open page to pass-through now, not at the next heartbeat.
      if (code === LOCKE_NOT_SET_UP) void recordNotSetUp(true);
      return { ok: false, code, message: e.message };
    }
    relayWarn('native-call-failed', { ms, b64Bytes, detail: clip(detail) });
    noteScreening(evidenceFromRelayFailure('bridge-error'), null);
    return { ok: false, code: 'bridge-error', message: detail };
  }
}

// Keep the cached verbosity flag in step with settings/policy changes, so
// flipping debugLogging takes effect without reloading the extension.
try {
  ext.storage.onChanged.addListener((_changes, area) => {
    refreshDebugFlag();
    // IT policy arrived (or changed): a managed install never passes traffic
    // through, so re-decide now rather than at the next health check. Only
    // ever clears the flag — a policy change cannot make a profile un-managed
    // into pass-through here; the health check re-derives that.
    if (area === 'managed') {
      void isManagedInstall().then((managed) => { if (managed) return recordNotSetUp(false); }).catch(() => {});
    }
  });
} catch { /* storage events unavailable — the startup read still applies */ }
refreshDebugFlag();

// Invalidate positive evidence on revoke, including while the popup is open.
onDataConsentChanged(() => {
  if (requiresDataConsent()) void readDataConsent().then(consent => {
    if (!consent.granted) {
      __cancelBlockBadgeClear();
      void consentRequiredState();
    }
  });
});

// Re-arm the presence tick on every worker evaluation. Cheap (one
// `alarms.get`), silent, and the only thing standing between a presence alarm
// lost to an extension update and a desktop app that says "not installed"
// until the browser restarts.
ensurePresenceAlarm();
// Say "extension live" on every worker evaluation too: a worker that slept
// (and so lost its port) starts the port again the moment anything wakes it.
void sayExtensionLive();
// The redirect rules for prompt-carrying navigations. Idempotent and cheap;
// re-run on every worker evaluation so an update or a cleared rule set heals.
void installNavigationRules((reason, detail) => relayWarn(reason, { detail: clip(detail) }));
// Browser alarms can be lost across an update/restart. Re-arm only a missing
// health alarm, preserving the countdown and backoff on ordinary wakes.
async function ensureHealthAlarm() {
  try {
    if (await ext.alarms.get(ALARM_NAME)) return;
    await ext.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  } catch { /* startup/install handlers also arm it */ }
}
ensureHealthAlarm();

// A fresh install records "never connected" (false); an update finding no
// record at all is an install from before EVER_CONNECTED_KEY existed, and is
// treated as paired so it stays fail-closed. An update that finds a record
// keeps it, so an install that has never reached Locke stays "not set up"
// across later updates.
async function settlePairingOnInstall(reason) {
  try {
    const got = await ext.storage.local.get(EVER_CONNECTED_KEY);
    if (got?.[EVER_CONNECTED_KEY] !== undefined) return;
    if (reason === 'install') await ext.storage.local.set({ [EVER_CONNECTED_KEY]: false });
    else if (reason === 'update') await ext.storage.local.set({ [EVER_CONNECTED_KEY]: true });
  } catch { /* everConnected() treats an unreadable store as paired */ }
}

ext.runtime.onInstalled.addListener(async (details) => {
  await settlePairingOnInstall(details?.reason);
  if (details?.reason === 'install') {
    // Set once: Chromium repeats `install` on every launch for an unpacked
    // --load-extension build, and uninstalling clears storage anyway.
    try {
      if (!Number.isFinite((await ext.storage.local.get(INSTALLED_AT_KEY))?.[INSTALLED_AT_KEY])) {
        await ext.storage.local.set({ [INSTALLED_AT_KEY]: Date.now() });
      }
    } catch { /* the app just won't come forward */ }
  }
  if (details?.reason === 'install' && !requiresDataConsent()) {
    try {
      const done = (await ext.storage.local.get(WELCOME_DONE_KEY))?.[WELCOME_DONE_KEY] === true;
      if (!done) {
        await ext.storage.local.set({ [WELCOME_PENDING_KEY]: true });
        welcomeDecision = null;
      }
    } catch { /* no tab, no harm */ }
  }
  await showDataConsentIfNeeded().catch(() => {});
  await setState(initialState());
  await applyBadge(STATUS.UNKNOWN);
  await ext.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  await ensurePresenceAlarm();
  sendPresenceBeacon();
  void sayExtensionLive();
  runCheck('install');
});

ext.runtime.onStartup.addListener(async () => {
  await ext.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  await ensurePresenceAlarm();
  sendPresenceBeacon();
  void sayExtensionLive();
  runCheck('startup');
});

ext.alarms.onAlarm.addListener((alarm) => {
  // The presence tick. No health probe rides it: that is the entire point of
  // the split — a probe that keeps failing must not take the "I am installed"
  // answer down with it.
  if (alarm.name === PRESENCE_ALARM) {
    sendPresenceBeacon();
    return;
  }
  // The "extension live" beat: re-say it (and reopen the port if it dropped).
  if (alarm.name === EXTENSION_LIVE_ALARM) {
    void extensionLive.announce();
    return;
  }
  // The health beat, and only the health check. The beacon used to fire here
  // too; that is exactly what tied "I am installed" to the backoff below it,
  // so it is gone from this branch rather than kept as a redundant second
  // producer with a five-minute worst case. The top-level `ensurePresenceAlarm`
  // is the real safety net — this wake re-runs it.
  if (alarm.name === ALARM_NAME) {
    runCheck('alarm');
  }
});

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isTrustedSender(sender)) return false;
  // One held request (raw, base64) to relay to the desktop app.
  if (message?.type === MSG.CAPTURE && typeof message.requestB64 === 'string') {
    captureViaHost(
      message.requestB64,
      typeof message.provider === 'string' && message.provider ? message.provider : null,
      message.coverage
    )
      .then(sendResponse)
      .catch((e) => {
        relayWarn('capture-error', { detail: clip(e?.message) });
        noteScreening(evidenceFromRelayFailure('capture-error'), null);
        sendResponse({ ok: false, code: 'capture-error' });
      });
    return true;
  }
  // A top-level navigation whose URL carries a prompt (Google AI Mode from
  // the search bar), from screen/navigation.html. See navigation-screen.js.
  if (message?.type === MSG.SCREEN_NAVIGATION && typeof message.url === 'string') {
    screenNavigation(message.url, sender?.tab?.id, captureViaHost)
      .then((r) => {
        relayDebug('navigation', { decision: clip(r.decision || r.block) });
        sendResponse(r);
      })
      .catch((e) => {
        relayWarn('navigation-error', { detail: clip(e?.message) });
        sendResponse(null);
      });
    return true;
  }
  if (message?.type === MSG.UNCHECKED) {
    // A send that left unscreened under the desktop app's fail-open window:
    // same tally as an `unchecked` receipt. Shape-only, no content.
    noteScreening(null, { uncheckedSends: 1, withheldItems: 0, redactedItems: 0, blockedSends: 0 });
    return false;
  }
  if (message?.type === MSG.CHANNEL_UNBOUND) {
    // The page script in this frame never answered the port the content script
    // offered, so the content script told the page script to block everything
    // in that frame. This only records it. No page content, no URL.
    try {
      relayWarn('page-channel-unanswered', { tab: sender?.tab?.id ?? null, frame: sender?.frameId ?? null });
    } catch { /* a log line, never an error */ }
    return false;
  }
  if (message?.type === MSG.REQUEST_CHECK) {
    // The popup is open: the member may have just flipped the private-window
    // switch, so say the current answer now rather than at the next beat.
    void extensionLive.announce();
    // The popup is open, so the worker is awake and the user is looking at
    // the connection right now — the cheapest possible moment to be seen by
    // a desktop app that may have started since the last tick. Fired ahead of
    // the probe and never awaited: presence does not wait on health, and a
    // beacon that fails changes nothing about the answer below.
    sendPresenceBeacon();
    runCheck('popup').then((state) => sendResponse({ ok: true, state }));
    return true;
  }
  if (message?.type === MSG.TELEMETRY && message.event) {
    handleTelemetry(message.event, sender);
    return false;
  }
  return false;
});

// Fire-and-forget diagnostic signals. Shape-only — bodies never appear here.
function handleTelemetry(event, sender) {
  try {
    const tabId = sender?.tab?.id ?? null;
    const url = sender?.tab?.url ? sender.tab.url.slice(0, 200) : null;
    console.debug('[Sonomos] telemetry', event.kind || '?', { tabId, url, event });
    if (event?.kind === 'csp-violation') {
      appendAudit('csp-violation', {
        directive: event.directive,
        blockedURI: event.blockedURI,
        documentURI: event.documentURI,
        sourceFile: event.sourceFile,
        lineNumber: event.lineNumber
      });
    }
  } catch { /* never throw from telemetry path */ }
}
