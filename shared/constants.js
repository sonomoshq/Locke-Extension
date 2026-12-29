// Copyright © 2026 Sonomos, Inc. All rights reserved.

// INFRASTRUCTURE_REASONS is GENERATED, not declared — see the block further
// down that used to hold the literal, and scripts/generate-vocab.mjs.
// Re-exported from here because this is where every consumer already imports
// it from, and moving that would be churn with no reader on the other end.
import { INFRASTRUCTURE_REASONS } from './vocab.generated.js';

export { INFRASTRUCTURE_REASONS };

export const DEFAULTS = Object.freeze({
  heartbeatSeconds: 30,
  backoffMaxSeconds: 300,
  bridgeTimeoutMs: 4000,
  schemaVersion: 3,
  // Enterprise-overridable defaults — see managed-schema.json. The
  // service worker merges (DEFAULTS < storage.local < storage.managed)
  // so an admin policy always wins.
  //
  // `allowedProviders` holds CATALOG PROVIDER IDS from
  // `shared/ai-surfaces.json` (`openai`, `anthropic`, `google`, …) — not
  // product nicknames. Empty means "every catalog surface is screened", which
  // is both the default and the only safe reading of an unset policy.
  allowedProviders: [],
  telemetryEnabled: true,
  lockedSettings: [],
  // ── capture-path diagnostics + the shim's fail-closed ceiling ──────
  //
  // Both are consumed by the MAIN-world shim, which has no chrome.* APIs and
  // cannot read storage itself: content/content-script.js reads them with this
  // same DEFAULTS < local < managed precedence and posts them over as
  // PAGE_MSG.CONFIG. See content/shim.js for what each one governs.
  //
  // `debugLogging` only gates the *healthy-path* console lines. Warnings for a
  // blocked or unscreened send are unconditional — that is the case a user
  // needs explained, and it must never depend on having flipped a flag first.
  debugLogging: false,
  // Clears the native host's 180 s CAPTURE_DEADLINE (Bridge
  // src/extension/messages.rs, raised from 25 s on 2026-09-07 so one cold pass over a
  // long conversation can finish). Rationale in content/shim.js, where the
  // value is also inlined as the default the shim holds until a config push
  // arrives.
  enforceTimeoutMs: 200_000,
  // Never read from here for consent — see MANAGED_KEYS.
  orgDataConsent: false,
  orgTechnicalConsent: false,
  orgDataConsentVersion: 0
});

// Property names that storage.managed is allowed to override. Anything
// not in this list is ignored even if an admin sets it — limits blast
// radius if the schema accidentally drifts wider than intended.
//
// `daemonUrl` was removed when the extension stopped talking to an HTTP
// daemon: there is no URL left for a policy to point (or mis-point)
// anywhere. Capture flows through the native-messaging host to the Locke
// desktop app over a local, user-only channel — no network egress for a
// managed policy to redirect.
export const MANAGED_KEYS = Object.freeze([
  'allowedProviders',
  'telemetryEnabled',
  'heartbeatSeconds',
  'lockedSettings',
  'debugLogging',
  'enforceTimeoutMs',
  // Org-granted data-sharing consent. Listed so a policy that sets it is not
  // rejected and so the schema and this list agree, but it is NOT consumed via
  // getSettings(): the consent gate (shared/data-consent.js) reads
  // storage.managed directly and never a merged settings object, because the
  // merge lets storage.local supply a value and a local value must never
  // count as consent. The DEFAULTS entries below are false for that reason.
  'orgDataConsent',
  'orgTechnicalConsent',
  'orgDataConsentVersion'
]);

// The subset of settings the page-world shim needs. content-script.js reads
// exactly these and posts them across as PAGE_MSG.CONFIG — nothing else about
// the user's configuration crosses into a page's world.
//
// `allowedProviders` is here because the shim is the only place that decides
// what is in scope. It was declared in `managed-schema.json` and merged into
// `settings` for a long time while no runtime code read it: an admin could push
// it, `getSettings()` would return it, and screening carried on over every
// catalog surface exactly as before. A policy knob that does nothing is worse
// than an absent one — it reads as a control in a deployment review. It is
// wired now (content/shim.js `isProviderAllowed`, tests/shim.test.js "policy:").
//
// Two of its neighbours in MANAGED_KEYS are still in that state and are
// documented as inert rather than quietly left to look live:
// `telemetryEnabled` (nothing consults it — `handleTelemetry` in
// background/service-worker.js logs unconditionally) and `lockedSettings`
// (there is no popup settings UI for anything to be locked in). See
// docs/enterprise/DEPLOYMENT.md, which says so to the admin who would
// otherwise set them.
//
// SUBTRACTIVE, like `disabledWebHosts` and for the same reason: it can only
// ever REMOVE a catalog surface from screening. Nothing an admin (or a page
// forging this message) puts in it can screen a host the manifest does not
// already inject us on. See content/shim.js `isProviderAllowed`.
export const SHIM_SETTING_KEYS = Object.freeze([
  'debugLogging',
  'enforceTimeoutMs',
  'allowedProviders'
]);

// ── the one definition of "the same host" ───────────────────────────
//
// The single definition of "the same host", and the one every capture surface
// uses: an entry matches itself, and any SUBDOMAIN of itself,
// case-insensitively, with trailing dots stripped from BOTH sides
// (`chatgpt.com.` is not a different host, it is the same host spelled
// absolutely — a regression on exactly that point has shipped before).
//
// The `.`-boundary is what stops the prefix trick: `notanthropic.com` is not a
// subdomain of `anthropic.com`, and must never be treated as one.
//
// PLUS, since the catalog's 2026-10-01 `host_matching` note, a WILDCARD: an
// entry label may carry ONE `*`, standing for a non-empty run of characters
// WITHIN THAT ONE LABEL — it never crosses a dot, so it matches exactly one
// label's worth of host and nothing more. `bedrock-runtime.*.amazonaws.com`
// covers `bedrock-runtime.us-east-1.amazonaws.com` (and, by the subdomain
// rule, `x.bedrock-runtime.us-east-1.amazonaws.com`) but NOT
// `bedrock-runtime.amazonaws.com` (nothing for `*` to stand for), NOT
// `bedrock-runtime.a.b.amazonaws.com` (two labels) and NOT
// `s3.us-east-1.amazonaws.com` (the literal label differs);
// `*-aiplatform.googleapis.com` covers `us-central1-aiplatform.googleapis.com`
// — a PARTIAL label, the shape Google chose for Vertex's regional endpoints,
// which the plain subdomain rule cannot reach. The last two labels of an
// entry are always literal (the crate's `is_valid_host_entry` refuses `*.com`
// and `api.*.com`, and the shipped catalog is linted against it), so a
// wildcard can never swallow an estate the catalog did not review. A
// wildcard-free entry matches exactly as it always did: this adds a case, it
// does not change one. Today every wildcard in the catalog is an `api_hosts`
// entry (the proxy's side); `web_hosts` carries none, and the generator
// refuses one, because a manifest match pattern cannot express a partial
// label and the shim would be injected nowhere for it.
//
// This lives here so the generator, the tests and the ES-module halves of the
// extension all read the same rule instead of restating it. `content/shim.js`
// carries an inline copy — a MAIN-world classic script cannot import an ES
// module — and tests/shim.test.js drives the same spelling matrix through the
// real shim so the two cannot drift. The shim's copy is wildcard-free on
// purpose: it tests the generated `web_hosts` list, which the generator keeps
// literal.
export function hostMatches(entry, host) {
  const e = String(entry ?? '').replace(/\.+$/, '').toLowerCase();
  const h = String(host ?? '').replace(/\.+$/, '').toLowerCase();
  if (e === '' || h === '') return false;
  if (!e.includes('*')) return h === e || h.endsWith(`.${e}`);
  const entryLabels = e.split('.');
  const hostLabels = h.split('.');
  if (hostLabels.length < entryLabels.length) return false;
  // The subdomain rule, label-aligned: the entry must match the host's
  // trailing labels one-for-one, and anything in front is a subdomain.
  const tail = hostLabels.slice(hostLabels.length - entryLabels.length);
  return entryLabels.every((pattern, i) => labelMatches(pattern, tail[i]));
}

// Does one entry label match one host label? Both are already lowercased. A
// `*` stands for a non-empty run of characters inside the label; a label with
// two of them is malformed and matches nothing (the safe direction).
function labelMatches(pattern, label) {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === label;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (suffix.includes('*')) return false;
  return label.length > prefix.length + suffix.length
    && label.startsWith(prefix)
    && label.endsWith(suffix);
}

export const STATE_KEY = 'connectionState';
export const SETTINGS_KEY = 'settings';
// Ring-buffered audit log for IT incident response. Stored in
// storage.local (persists across browser restarts unlike storage.session)
// so an admin investigating "what happened on this user's machine
// yesterday" can pull the trail without needing live debugging access.
// Capped — see AUDIT_MAX_ENTRIES.
export const AUDIT_KEY = 'auditLog';
export const AUDIT_MAX_ENTRIES = 100;

// Web surfaces the user switched off in the desktop app, as last reported by
// the native host (which reads ~/.sonomos/surfaces.local.json).
// NOT a setting: the extension never writes it and neither the user nor an
// admin edits it here, which is why it sits outside SETTINGS_KEY.
//
// storage.local, so it survives a browser restart and an MV3 worker eviction.
// That persistence is deliberate: a host we cannot reach must not quietly
// re-enable screening on a surface the user excluded. "Off" has to keep
// meaning "Locke leaves this site alone", including while Locke is down —
// otherwise the site the user took out of scope is the one that starts
// failing closed the moment the desktop app stops.
export const DISABLED_WEB_HOSTS_KEY = 'disabledWebHosts';

// The desktop app's fail-open window, as the native host's last status reply
// reported it: { failOpen, untilMs, receivedAt } in storage.session. Desktop-
// owned like DISABLED_WEB_HOSTS_KEY: the extension has no setting for it and
// never asks the user. Active only while `failOpen && Date.now() < untilMs`;
// absent / never probed / expired all mean CLOSED (block, as always).
export const FAIL_OPEN_KEY = 'failOpenWindow';

// The desktop app's highlighting switch, as the native host's last status reply
// reported it (it reads ~/.sonomos/highlight.json): a boolean in storage.local.
// Desktop-owned like DISABLED_WEB_HOSTS_KEY. Absent means on. It decides what
// is drawn on the page, never what is masked.
export const HIGHLIGHT_KEY = 'highlight';

// Set in storage.local the first time this browser profile reaches the Locke
// desktop app (a health check that answers connected or warming, or a real
// screening receipt). Never cleared by the extension. Until it is set, a
// `no-bridge` relay failure is reported as LOCKE_NOT_SET_UP instead: the app
// has never been installed or paired here, so there is nothing that crashed
// mid-screen, and the shim may let ordinary non-AI traffic through on the
// same narrow rule it uses for `locke-signed-out`. AI hosts still block.
export const EVER_CONNECTED_KEY = 'everConnectedToLocke';
export const LOCKE_NOT_SET_UP = 'locke-not-set-up';
// Written to storage.local by the service worker: true while this profile has
// never reached the desktop app, is not IT-managed, and either no native host
// is registered or (Firefox/Edge) data sharing has not been allowed yet. While
// it is true the extension screens nothing — every request, AI traffic
// included, goes out untouched — and the popup says Locke is not connected.
// Cleared the first time the app is reached. content/content-script.js reads
// it under the same literal and hands it to the shim as `lockeNotSetUp`.
export const LOCKE_NOT_SET_UP_KEY = 'lockeNotSetUp';
// Where someone without the desktop app gets it. Fixed, never derived.
export const LOCKE_DOWNLOAD_URL = 'https://sonomos.ai/downloads/';
// Matches the cap the host and the desktop writer both apply.
export const MAX_DISABLED_WEB_HOSTS = 64;

// The native-messaging host the browser launches. The registered host name is
// unchanged from earlier builds, so host manifests already installed on disk
// keep resolving.
export const NATIVE_HOST = 'ai.sonomos.desktop';

// The Locke desktop app's presence listener accepts `POST /heartbeat` on this
// loopback port. The extension announces itself there on its own fixed
// presence tick, fire-and-forget — the app not running is the normal case.
export const PRESENCE_URL = 'http://127.0.0.1:18795/heartbeat';

// Same listener, the self-registration route: when the native host refuses
// this extension (NO_BRIDGE — an unpacked load whose path-derived id is not
// in allowed_origins, or nothing registered at all), the worker POSTs
// `{ id, browser, version }` here and the desktop app decides — an already-
// authorised id answers `approved` with no UI; an unknown one pends a
// one-click consent prompt in the app. Same origin as PRESENCE_URL, which
// is the one origin the manifest's CSP `connect-src` pins — a new PATH
// needs no manifest change, a new port would.
export const REGISTRATION_URL = 'http://127.0.0.1:18795/register-extension';

// Client-side floor between registration POSTs. Rides under the 30 s
// presence/heartbeat cadence so at most one request per tick; the desktop
// app has its own pending-set cap on top.
export const REGISTRATION_MIN_INTERVAL_MS = 25_000;

// ── presence is a fact, not a health verdict ────────────────────────
//
// Two questions, two answers, two cadences:
//
//   "am I installed?"        — the extension always knows. Never in doubt,
//                              never expensive to say, and the desktop app
//                              shows an INSTALL instruction when the answer
//                              goes missing.
//   "can I reach the app?"   — a native-messaging round trip that may launch
//                              a host process and probe the desktop app behind
//                              it (shared/health-client.js::checkHealth).
//                              Worth backing off when it keeps failing.
//
// The beacon used to ride the health alarm, so the second question's backoff
// silenced the first one's answer: with Locke down the health alarm walks out
// to `backoffMaxSeconds` (300 s), and the moment Locke comes UP is precisely
// the moment the backoff is at its widest. The app — whose listener only
// starts with the app, so it begins each run having never heard from us — then
// told the user to install an extension that was installed and screening, for
// up to five minutes. Presence now has its own alarm that never backs off.
//
// 30 s is the MV3 `chrome.alarms` floor and the cadence the reader's staleness
// window was sized for. It is deliberately NOT derived from `heartbeatSeconds`
// (user- and policy-settable): the presence cadence is half of a contract with
// another process, not a preference.
export const PRESENCE_INTERVAL_SECONDS = 30;

// The reader's half of that contract: the desktop app marks a heartbeat stale
// — and reports the browser as absent — once it is older than this. Mirrored
// here so the producer cadence can be checked against it.
export const PRESENCE_STALE_MS = 45_000;

// How long the service worker waits for the native messaging host to answer a
// held capture before it gives up and fails the send closed.
//
// The host, when it can reach the desktop app, is bound by the app's own
// extension-surface scan budget in the guard (175 s) and answers — allow, redact, or an
// `error` receipt — well inside it. This ceiling is NOT that budget: it is the
// backstop for a host that neither answers NOR exits, which is what a
// mesh-restart transition produces (the bridge socket exists and accepts, but
// nothing behind it replies yet, so the host never replies on its port). Without a bound the worker awaits that call for its
// whole MV3 lifetime (up to ~5 min), and EVERY subsequent capture queues behind
// it — the page hangs until the user reloads the extension by hand.
//
// 190 s: above the native host's 180 s CAPTURE_DEADLINE (and the guard's
// 175 s budget behind it) so a slow-but-valid screen is never false-blocked,
// and below content/shim.js's 200 s enforce ceiling so the worker owns the
// specific `native-timeout` diagnosis instead of the shim's generic give-up.
// Inside Chrome's ~5 min hard cap on a worker kept alive by a pending call.
// On timeout the worker closes the native port, releases its callbacks and
// answers `{ ok: false, code: 'native-timeout' }`, so the next capture spawns
// a fresh host and screening resumes with no reload.
export const NATIVE_CALL_TIMEOUT_MS = 190_000;

export const STATUS = Object.freeze({
  CONNECTED: 'connected',
  WARMING: 'warming',
  DISCONNECTED: 'disconnected',
  NO_BRIDGE: 'no-bridge',
  UNKNOWN: 'unknown'
});

// ── infrastructure vs policy ────────────────────────────────────────
//
// The whole capture chain fails CLOSED, so "screening was down" and "your
// content was refused" both arrive as `decision: block`. The difference is
// the entire message a user gets: an outage is transient and retrying is the
// right advice; a policy refusal is terminal and the user must change what
// they are sending. Telling somebody the second when the first is true sends
// them hunting for PII they never sent, which is how a privacy tool loses
// their trust.
//
// `receipt.blockCause` answers that question directly, and
// [`isInfrastructureBlock`] below is the classifier every caller should use:
// cause first, this string set only as the fallback.
//
// ── TRANSITIONAL FALLBACK — do not extend, and do not delete yet ────
//
// `INFRASTRUCTURE_REASONS` / `isInfrastructureReason` / `infrastructureFragment`
// stay for the mixed-version window where a sender predates `blockCause` (or
// hasn't set it): the extension and the Locke desktop app ship on separate
// schedules, so that window is real. Once every peer this extension talks to
// is confirmed to send a real cause on every block, this whole set — and
// `isInfrastructureBlock`'s fallback arm — can go.
//
// Two facts govern the set. Every fragment names an OUTAGE rather than a
// policy refusal — that is the only distinction it exists to draw. And the
// fragments are matched as substrings against text the desktop app authors, so
// they must stay in step with what it emits; one that drifts stops recognising
// the outage it names.
//
// The sixth fragment, `bridge protocol failure`, covers a frame that could not
// be decoded at all — a wire-version mismatch, not a policy decision. That
// branch still fails CLOSED (`decision: block`), correctly, but until this
// fragment was added here it carried no token this repo recognised, so
// `evidenceFromReceipt` (`shared/screening.js`) read it as a real verdict and
// the popup showed "Screening: Active" while every capture on that connection
// was silently failing to decode.
//
// NOT on this list, deliberately: the screener's own capacity refusals —
// `request exceeds the size cap`, `over the … cap`, `unparseable request` —
// which really are infrastructure (it declined to LOOK, on a byte count, a
// field count, or a parse failure) but were never enumerated here. Reading
// them through this string set alone (no `blockCause`) fell through to the
// policy default and showed the user "screening stopped this request" on a
// prompt with nothing sensitive in it. `isInfrastructureBlock` is what fixes
// that, by reading `blockCause` before ever reaching this fallback.
//
// Degradation is one-way and safe: an UNMATCHED reason is read as a policy
// refusal, which still blocks. Drift costs a worse message, never a send.
//
// ── where the list comes from ───────────────────────────────────────
//
// It is NOT declared here any more. `INFRASTRUCTURE_REASONS` is imported at the
// top of this file from `shared/vocab.generated.js`, which
// `scripts/generate-vocab.mjs` compiles from `shared/vocab.json` — the copy of
// `Service-Mesh/sonomos-vocab/vocab.json` that Locke's
// `scripts/sync-surfaces.sh` vendors into this repo.
//
// The chain, and what holds each link:
//
//   sonomos_vocab::INFRASTRUCTURE_REASON_FRAGMENTS   the one declaration
//     ↓  pinned entry-for-entry and IN ORDER by that crate's
//        `vocab_json_matches_the_enums`
//   Service-Mesh/sonomos-vocab/vocab.json            canonical, machine-readable
//     ↓  vendored by Locke `scripts/sync-surfaces.sh`, held identical by its
//        `--check` mode, which Locke's `vendored-vocab` fleet pin runs on every
//        gated push
//   shared/vocab.json                                this repo's copy
//     ↓  `npm run generate`, and `tests/constants.test.js` pins the export back
//        to the JSON so a hand-edit of the generated file is caught
//   shared/vocab.generated.js → what you import from here
//
// Until this landed, the fragments were declared here as a literal and the only
// thing holding them to the Rust was a test in a THIRD repo: Extension-Bridge
// read a constants.js off the filesystem and regexed the array out of it. It
// was the wrong mechanism — no repo can declare, version or fetch
// `../<Neighbour>`, so it was green only on a machine with the whole fleet
// checked out beside it — and it was also aimed at the wrong repo: the path it
// read was `../Depreciated-Desktop-Extension/shared/constants.js`, this
// extension's home before the 2026-08-31 rename. It had been comparing Rust to
// a copy in a repo that ships no extension. There is nothing here to drift now.
//
// Deleting all of this stays easy, which the note above says is the plan: it is
// this import, the generated file, two tests and one Locke sync target. No
// consumer changes, because `isInfrastructureBlock` reads the cause first and
// only falls through to these strings.
//
// `content/shim.js` carries a byte-identical copy — a MAIN-world classic script
// cannot import an ES module, generated or not — and tests/constants.test.js
// fails if the two ever drift.

// Which fragment matched, or null. Returning the fragment (rather than a bare
// boolean) means anything we persist or display is a string from OUR closed
// set, never one echoed back from upstream.
export function infrastructureFragment(reason) {
  if (typeof reason !== 'string') return null;
  return INFRASTRUCTURE_REASONS.find((fragment) => reason.includes(fragment)) ?? null;
}

// Transitional fallback — see the module doc above. Prefer
// [`isInfrastructureBlock`] for anything that has a receipt to read.
export function isInfrastructureReason(reason) {
  return infrastructureFragment(reason) !== null;
}

// The three wire values `blockCause` can carry.
export const BLOCK_CAUSE = Object.freeze({
  POLICY: 'policy',
  INFRASTRUCTURE: 'infrastructure',
  UNSPECIFIED: 'unspecified'
});

// THE REAL CLASSIFIER. Reads `receipt.blockCause` when the sender said
// something meaningful — authoritative, never second-guessed against
// `reason` prose — and falls back to [`isInfrastructureReason`]'s string
// match only when the cause is `unspecified`, missing, or a value this
// build doesn't recognise (a newer peer's vocabulary; absorbing here, not
// throwing, is deliberate — the whole point of a closed-set field is that a
// reader who doesn't know a word still has a safe answer). Never lets an
// unknown cause soften a block: whatever this returns, the caller still has
// exactly the same fail-closed default it had before `blockCause` existed.
export function isInfrastructureBlock(receipt) {
  const cause = receipt && typeof receipt === 'object' ? receipt.blockCause : undefined;
  if (cause === BLOCK_CAUSE.INFRASTRUCTURE) return true;
  if (cause === BLOCK_CAUSE.POLICY) return false;
  return isInfrastructureReason(receipt && receipt.reason);
}

// ── screening availability ──────────────────────────────────────────
//
// Deliberately NOT the same thing as STATUS. STATUS answers "is the Locke
// desktop app reachable"; this answers "is anything actually screening". The
// host's `status` probe can only establish the first — see
// shared/screening.js for why, and for the evidence that establishes the
// second.
export const SCREENING = Object.freeze({
  // A real verdict came back inside the freshness window.
  AVAILABLE: 'available',
  // Either there is no path to the desktop app, or it told us screening
  // could not happen (one of INFRASTRUCTURE_REASONS).
  UNAVAILABLE: 'unavailable',
  // The desktop app is reachable but nothing has proved anything behind it is
  // screening. This is the honest answer to "connected", NOT "protected".
  UNCONFIRMED: 'unconfirmed'
});

// storage.session key for the screening evidence + fail-open tallies.
export const SCREENING_KEY = 'screeningState';

// How long a capture's verdict stays evidence about *now*. Ten minutes: long
// enough that an idle popup still reflects the session the user was just in,
// short enough that "screened fine this morning" never renders as "Active"
// on an afternoon where screening has since died.
export const SCREENING_EVIDENCE_TTL_MS = 10 * 60 * 1000;

// How long a capture that failed stays the event the popup may NAME.
//
// It used to have a second, larger job — holding a failed send above a live
// reachability probe that said the desktop app was fine. That arbitration is
// gone, because the conflict cannot arise any more: a live positive is not evidence
// of screening at all (`shared/screening.js`, and `shared/health-client.js`'s
// `screeningFromStatus`, which no longer forwards one), so there is nothing
// for a failed capture to have to outrank. The popup-vs-page contradiction
// that motivated the window — "Sonomos blocks my attachment saying the Locke
// desktop app could not be reached, but the popup says Online / Active at the
// same time" — is now prevented structurally rather than for sixty seconds.
//
// What remains is naming: `captureFailureToName` uses this to decide whether a
// recent failure is still the same event the user is looking at on the page,
// and therefore whether the popup may describe it as that event rather than as
// a second problem.
//
// One minute: long enough to cover the heartbeat that follows a failed send
// (`heartbeatSeconds`, 30s) plus the retry a user makes straight after it,
// short enough that the popup stops pointing at an event that has scrolled out
// of the user's attention. Well under SCREENING_EVIDENCE_TTL_MS, which still
// bounds the same evidence for every other purpose.
export const SCREENING_CONTRADICTION_WINDOW_MS = 60 * 1000;

// How long the toolbar badge shows the session's blocked count after a block.
//
// A block was previously invisible outside a console: the page renders our
// refusal as its own network error, and the popup has to be opened to learn
// anything. The badge is the one surface a user sees without asking, so it
// carries the count — briefly.
//
// Briefly, because the badge's standing contract is "empty when healthy", and a
// block IS the healthy path: enforcement working. A number parked there
// permanently would read as an unresolved problem and would train the user to
// ignore the badge, which is the state every other badge value depends on not
// being in.
//
// Ten seconds: long enough to be seen by someone whose send just failed and who
// is looking at the page, short enough that it is gone before it becomes
// scenery. Applied as a WINDOW measured from the last block, never as a timer:
// the MV3 worker can be evicted at any moment, and a pending setTimeout dies
// with it. Deriving the badge from a timestamp means an evicted worker cannot
// leave a stale count on the toolbar — the next badge write of any kind, from
// any wake, computes the window afresh and finds it closed.
export const BLOCK_BADGE_MS = 10 * 1000;

// The exact receipt reason extension-bridge answers a held capture with while
// the user's Locke pause is in force (unchecked Allow, nothing screened).
// MUST match Bridge src/capture_pause.rs PAUSED_REASON. content/shim.js is a
// classic script and carries its own copy of this literal.
export const PAUSED_REASON = 'protection paused by the user';

export const MSG = Object.freeze({
  REQUEST_CHECK: 'requestCheck',
  STATE_UPDATE: 'stateUpdate',
  TELEMETRY: 'telemetry',
  // Content script → service worker: one held request to relay to the
  // desktop app via the native host. Carries `requestB64` — the shim's synthesized
  // raw HTTP request, base64 (sensitive; relayed, never logged) — plus the
  // optional `provider` and `coverage` labels.
  CAPTURE: 'capture',
  // Content script → service worker: a request left unscreened under the
  // desktop app's fail-open window. Tallied like an `unchecked` receipt.
  UNCHECKED: 'uncheckedSend',
  // screen/navigation.html → service worker: a top-level navigation whose URL
  // carries a prompt (background/navigation-screen.js). Carries `url`.
  SCREEN_NAVIGATION: 'screenNavigation',
  // Content script → service worker: the page script never answered the port we
  // offered (see content-script.js). Records that it happened; blocks nothing
  // by itself. No content.
  CHANNEL_UNBOUND: 'channelUnbound',
  // Service worker → the top frame of a tab: "is a page script of THIS
  // extension load alive here?" Carries `run`, an id the worker makes up for
  // the ping; the content script echoes it back as `{ ok: true, run }`. The id
  // is made up per start and is not stored anywhere in the page, so a script
  // that is alive answers every worker that ever asks, however many times the
  // worker has slept. Nothing else rides it (shared/tab-sweep.js).
  LIVE_PING: 'liveTabPing'
});

// The catalog's say in a capture decision, carried on every capture as
// `coverage` for the guard's discovery gate (content/shim.js coverageFor):
//   capture_path — catalog host on a prompt path, or a catalog page's upload:
//                  screened regardless of what the classifier says
//   catalog_host — catalog host, off its capture paths: classify, then screen
//                  only if it looks like AI
//   open_web     — every other host: classify, then screen only if AI
// An absent or unrecognised word is read by the native host as `capture_path`.
// content/content-script.js keeps an inline copy of this set.
export const COVERAGE = Object.freeze({
  CAPTURE_PATH: 'capture_path',
  CATALOG_HOST: 'catalog_host',
  OPEN_WEB: 'open_web'
});
export const COVERAGE_WORDS = new Set(Object.values(COVERAGE));

// Native-messaging host message `type`s. A current host knows exactly these
// four. `extension-live` is the newest; an older host does not know it, and the
// extension must keep working against one (shared/extension-live.js).
export const BRIDGE_MSG = Object.freeze({
  HELLO: 'hello',
  STATUS: 'status',
  CAPTURE: 'capture',
  EXTENSION_LIVE: 'extension-live'
});

// ── "this extension is running, here, now" ──────────────────────────
//
// On a team-locked PC whose administrator has turned on Locke's live-extension
// check, the proxy hands a browser's AI traffic to this extension only while
// the extension in THAT browser is running and is allowed in private windows.
// With the check off (the default) the proxy does not read the record. The
// extension says so to the native host, which writes a small record the proxy
// reads (shared/extension-live.js has the whole story).
//
// The message: { type, v, private_allowed } — nothing about the browser. The
// host answers { type: ACK, v: 1, team_locked: <bool> }; `team_locked` only
// decides whether the member sees the private-windows hint in the popup, never
// anything about screening.
export const EXTENSION_LIVE_VERSION = 1;
export const EXTENSION_LIVE_ACK = 'extension-live-ack';
// Its own alarm: the health alarm backs off when Locke is down, and this one
// must not (same reason PRESENCE_ALARM is separate). 0.5 min is the MV3 floor
// and it was measured at 29 to 31 s, so the alarm alone cannot keep "at least
// every 30 s". It is the backstop that wakes a sleeping worker. While the port
// is open a timer inside the worker beats every EXTENSION_LIVE_BEAT_MS.
export const EXTENSION_LIVE_ALARM = 'sonomos-extension-live';
export const EXTENSION_LIVE_PERIOD_MINUTES = 0.5;
export const EXTENSION_LIVE_BEAT_MS = 25_000;
// A port counts as healthy (and the strike count is wiped) only after it has
// been acked AND then lived this long. An ack alone is not enough: a helper
// that acks and dies at once must not be restarted every two seconds.
export const EXTENSION_LIVE_HEALTHY_MS = 30_000;
// Reconnect back-off for the one long-lived port: 2 s, 4 s, 8 s ... capped at
// 60 s. It restarts from 2 s the moment a port gets an ack.
export const EXTENSION_LIVE_RECONNECT_BASE_MS = 2_000;
export const EXTENSION_LIVE_RECONNECT_MAX_MS = 60_000;
// A host that answers with anything but an ack (an old host: an error or an
// unknown reply), or whose port dies three times in a row before it has been
// acked and lived EXTENSION_LIVE_HEALTHY_MS, is
// treated as "does not understand this". We stop trying quickly and try again
// every five minutes, so an old host costs one short-lived process per five
// minutes and no reconnect storm.
export const EXTENSION_LIVE_NO_ACK_STRIKES = 3;
export const EXTENSION_LIVE_UNSUPPORTED_RETRY_MS = 300_000;

// The tab sweep (shared/tab-sweep.js, shared/tab-plan.js): before the extension
// says it is live with private windows allowed, the tabs that can have no page
// script at all are checked for one, and a tab without one is reloaded once.
// Only on a PC the Locke helper says is team-locked, and with no tab address
// read: which tabs depends only on what changed (the lock newly seen: every tab;
// private windows newly allowed: the private tabs; anything else: none).
//
//   TAB_SWEEP_DEADLINE_MS     the whole sweep gives up after this, and the
//                             answer is "not done" (`private_allowed` stays false)
//   TAB_SWEEP_LOAD_WAIT_MS    how long to wait for a tab that is still loading
//   TAB_SWEEP_RELOAD_SEEN_MS  after asking for a reload, how long to wait to SEE
//                             the tab start loading before calling it declined
//                             (a page's "leave this page?" prompt, answered No)
//   TAB_SWEEP_DECLINE_COOLDOWN_MS  a declined reload is not asked again sooner
//   TAB_SWEEP_PING_TRIES      pings per tab before it is called silent
//   TAB_SWEEP_PING_GAP_MS     gap between pings
//   TAB_SWEEP_CONCURRENCY     tabs handled at once
//   TAB_SWEEP_RETRY_MS        after a sweep that did not finish clean, the next
//                             one is tried no sooner than this
export const TAB_SWEEP_DEADLINE_MS = 25_000;
export const TAB_SWEEP_LOAD_WAIT_MS = 10_000;
export const TAB_SWEEP_RELOAD_SEEN_MS = 3_000;
export const TAB_SWEEP_DECLINE_COOLDOWN_MS = 300_000;
export const TAB_SWEEP_PING_TRIES = 3;
export const TAB_SWEEP_PING_GAP_MS = 300;
export const TAB_SWEEP_CONCURRENCY = 6;
export const TAB_SWEEP_RETRY_MS = 30_000;
// storage.local: what the sweep has already settled (shared/tab-plan.js).
export const TAB_PLAN_KEY = 'tabSweepPlan';
// storage.session: what the sweep already did to which tab id (tabs reloaded
// once that stayed silent; reloads that were asked for and never seen). Gone
// when the browser closes, like the tab ids.
export const TAB_SILENT_KEY = 'tabSweepSilent';

// Page-world (shim) ↔ content-script protocol. Tagged with a unique prefix so
// we never confuse Sonomos messages with anything else a page might post.
// Request/response, matched by callId: the shim sends CAPTURE (holding the
// page's request; `requestB64` is the synthesized raw HTTP request) and the
// content script answers with VERDICT once the desktop app returns one. The
// shim enforces on that verdict — send as held, send the rebuilt request, or
// block. Redaction itself happens in the desktop app; the shim only applies
// the result.
//
// All of it, except the one-time handshake, travels over a MessagePort that
// only those two scripts hold — NOT over `window.postMessage`, which any page
// script can call. The handshake is PORT_OFFER: one window message at
// document_start that carries the port to the shim, which acknowledges with
// PORT_BOUND on the port itself. After that the shim's one `window` listener
// only swallows repeats of the offer and answers PORT_GIVE_UP; it accepts no
// settings or verdicts. See content/shim.js ("the private channel").
export const PAGE_MSG = Object.freeze({
  CAPTURE: 'SONOMOS_CAPTURE',
  VERDICT: 'SONOMOS_VERDICT',
  // Content script → shim, one-way: the SHIM_SETTING_KEYS values, pushed at
  // document_start and re-pushed whenever they change. The shim holds working
  // defaults until (and if) this ever arrives — it must never wait on config
  // to enforce.
  CONFIG: 'SONOMOS_CONFIG',
  // The handshake (see above): the offer travels on `window`, the
  // acknowledgement on the port.
  PORT_OFFER: 'SONOMOS_PORT_OFFER',
  PORT_BOUND: 'SONOMOS_BOUND',
  // Content script → shim, on `window`: "I offered a port and nobody answered".
  // A shim that holds a port then blocks every in-scope request (the port it
  // holds is not ours). It can only tighten, so it carries no proof.
  PORT_GIVE_UP: 'SONOMOS_GIVE_UP'
});
