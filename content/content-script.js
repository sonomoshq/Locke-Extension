// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Runs in the content-script isolated world at document_start.
//
// shim.js (MAIN world) intercepts an outbound AI request, holds it, and sends
// the synthesized raw HTTP request (base64) to this world tagged with a callId.
// Our job is the round-trip: relay it to the service worker (which forwards it
// to the Locke desktop app through the native messaging host), then send the
// verdict back to the shim under the same callId so it can act — send as held,
// send the rebuilt request, or block.
//
// THE CHANNEL IS PRIVATE. The two halves talk over one MessagePort that this
// script creates at document_start and hands to the shim in a single window
// message (see "the private channel" at the bottom). Page code runs in the
// same world as the shim and can post anything to `window`, so nothing that
// decides screening — captures, verdicts, settings — is read from `window`
// messages. A window message from the page is ignored here, whatever it says.
//
// The base64 payload is the full request (sensitive): relayed, never logged.
//
// FAIL CLOSED: if the service worker can't be reached (extension reload, SW
// restart, torn-down context), we reply with a null verdict, which the shim
// treats as "block". We never leave a held request without an answer.
//
// One of those causes is told apart from the rest, and only so the block can
// explain itself: an extension reload orphans this script for the life of the
// tab, so the answer is "reload the page" rather than "try again" (see
// DEAD_CHANNEL). It is still a block — the reply is the same fail-closed shape
// with a reason attached, never a send.
//
// We are also the shim's only route to its own settings: a MAIN-world script
// has no chrome.* APIs, so we read them here and send them over the port (see
// pushConfig at the bottom).

(() => {
  'use strict';

  // Duplicated from shared/constants.js on purpose — a content script cannot
  // import an ES module. Keep them in step (PAGE_MSG, SETTINGS_KEY,
  // SHIM_SETTING_KEYS, COVERAGE_WORDS, and the two DEFAULTS values).
  const CAPTURE = 'SONOMOS_CAPTURE';
  const VERDICT = 'SONOMOS_VERDICT';
  const CONFIG = 'SONOMOS_CONFIG';
  const PORT_OFFER = 'SONOMOS_PORT_OFFER';
  const PORT_BOUND = 'SONOMOS_BOUND';
  const PORT_GIVE_UP = 'SONOMOS_GIVE_UP';
  const SETTINGS_KEY = 'settings';
  const SHIM_SETTING_KEYS = ['debugLogging', 'enforceTimeoutMs', 'allowedProviders'];
  // `allowedProviders: []` means "no restriction", matching DEFAULTS. It is a
  // real default rather than an omission, so a profile with nothing stored
  // screens every catalog surface — the safe direction for a subtractive knob.
  const SHIM_DEFAULTS = { debugLogging: false, enforceTimeoutMs: 200000, allowedProviders: [] };
  // Desktop-owned, not a setting: the service worker writes it from the native
  // host's status reply (shared/constants.js DISABLED_WEB_HOSTS_KEY). Read from
  // storage.local only — never storage.managed, because it is not a policy
  // knob, and never merged into `settings`, because nothing here may edit it.
  const DISABLED_WEB_HOSTS_KEY = 'disabledWebHosts';
  // Desktop-owned fail-open window (shared/constants.js FAIL_OPEN_KEY), read
  // from storage.session. Never a setting here; absent or expired reads closed.
  const FAIL_OPEN_KEY = 'failOpenWindow';
  // Worker-owned, never a setting (shared/constants.js LOCKE_NOT_SET_UP_KEY):
  // true while this browser has never reached the desktop app. The shim then
  // screens nothing. Absent or unreadable reads false — screen as usual.
  const LOCKE_NOT_SET_UP_KEY = 'lockeNotSetUp';
  // Desktop-owned (shared/constants.js HIGHLIGHT_KEY): draw the red→green
  // highlight? Absent or unreadable reads on.
  const HIGHLIGHT_KEY = 'highlight';
  const UNCHECKED = 'SONOMOS_UNCHECKED';
  // Worker -> this frame: "are you alive, from this run?" (shared/constants.js
  // MSG.LIVE_PING). The reply echoes the run id; nothing else is said.
  const LIVE_PING = 'liveTabPing';
  const COVERAGE_WORDS = new Set(['capture_path', 'catalog_host', 'open_web']);

  // Loaded by the manifest in THIS isolated world, independently of the
  // page's mutable MAIN-world globals. Provider labels are untrusted page
  // input; only identities from this shipped catalog may leave the relay.
  // Missing catalog data costs attribution, never screening.
  const providerIds = new Set(Object.values(globalThis.SONOMOS_WEB_PROVIDERS || {}));

  // The `targetOrigin` the one window post below (the port offer) uses — '*',
  // and deliberately: the target is this very window, `location.origin` names
  // the frame URL's origin rather than the document's, and in a frame with an
  // opaque origin (`about:blank`, `about:srcdoc`, `data:`, anything sandboxed —
  // all of which the manifest's `match_about_blank` / `match_origin_as_fallback`
  // keys opt us into) passing it either throws or is silently dropped, which
  // would leave the shim with no channel at all. The offer carries no secret;
  // what makes the channel private is that only the shim's listener, which is
  // registered first and swallows the event, ever receives the port.
  const SAME_WINDOW = '*';

  // Warnings only, and shape-only: which relay hop failed and why. The base64
  // payload never appears here. Mirrors the shim's `[sonomos] reason=…` format
  // so both halves of the chain grep alike.
  function warn(reason, detail) {
    try {
      const suffix = detail ? ` detail=${JSON.stringify(String(detail).slice(0, 120))}` : '';
      console.warn(`[sonomos] reason=${reason} via=content-script action=block${suffix}`);
    } catch { /* no console */ }
  }

  // Content scripts are classic scripts and can't import shared/browser.js, so
  // the namespace pick is inlined. Firefox exposes BOTH `browser` (promises)
  // and a Chrome-compat `chrome` (callbacks only — `sendMessage` there returns
  // undefined, not a promise), so preferring `browser` is what keeps Firefox
  // from failing closed on every in-scope request. Chrome 153+ ALSO exposes a
  // promise-based `browser`, so "has `browser`" picks the namespace and
  // nothing else: it is not "is Firefox".
  const hasBrowserNs = typeof globalThis.browser !== 'undefined' && !!globalThis.browser?.runtime;
  const api = hasBrowserNs ? globalThis.browser : globalThis.chrome;
  // Keep these version/key literals pinned to shared/data-consent.js by test.
  const DATA_CONSENT_KEY = 'dataSharingConsent';
  const DATA_CONSENT_VERSION = 1;
  // The Edge Add-ons copy of the extension (see shared/data-consent.js).
  // If the Edge Add-ons listing is ever re-created under a NEW id, this constant
  // (and shared/data-consent.js) must be updated, or Edge Add-ons users silently
  // lose the required consent tab.
  const EDGE_ADDONS_ID = 'lfmmhkkghindbnphkkfbhiinnanmmgjo';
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
  // Which browser decides the consent requirement — the same answer
  // shared/data-consent.js's requiresDataConsent() gives. That one asks
  // `runtime.getBrowserInfo`, which content scripts don't get, so this asks
  // the extension's own URL scheme instead: `moz-extension:` is Firefox and
  // nothing else, and a page cannot reach this isolated world to fake it. The
  // user-agent is only the fallback for a runtime with no getURL. Treating
  // Chrome as Firefox here left Chrome 153 stuck in "consent required", every
  // in-scope prompt blocked (super PR #15 review).
  const ownUrl = (() => {
    try { return String(api?.runtime?.getURL?.('') || ''); } catch { return ''; }
  })();
  const userAgent = globalThis.navigator?.userAgent || '';
  const isFirefox = ownUrl ? ownUrl.startsWith('moz-extension:') : /Firefox\//.test(userAgent);
  // Edge needs the extra consent only for the Edge Add-ons copy (store policy),
  // not for the Chrome Web Store copy running in Edge.
  const requiresConsent = isFirefox || api?.runtime?.id === EDGE_ADDONS_ID;
  let dataSharingAllowed = !requiresConsent;
  let configGeneration = 0;

  // ── "this tab's channel is dead" vs "the worker is asleep" ─────────────
  //
  // Both arrive here as a failed sendMessage, both block the send, and the
  // difference is the only thing the user can act on.
  //
  // Reloading, updating or re-enabling the extension orphans every content
  // script already injected into an open tab. THIS script keeps running — it
  // is page-lifetime, not extension-lifetime — but its `runtime` port belongs
  // to a generation of the extension that no longer exists, so every later
  // relay fails and every in-scope request in this tab blocks for the rest of
  // the tab's life. Retrying cannot clear it. Nothing in the browser says so,
  // and the popup cannot see it either: the worker is never reached, so no
  // capture failure is ever recorded for it. The one fix is a page reload,
  // which injects a live content script — and until we said that, a correct
  // fail-closed block on a healthy install was indistinguishable from Locke
  // being broken.
  //
  // The other shape ("Could not establish connection. Receiving end does not
  // exist") is an MV3 service worker that had been evicted, which the next
  // send wakes. Same block, opposite advice, so they must not share a
  // sentence.
  //
  // Matched on the browser's own message text because that is the only signal
  // there is: `runtime.id` reads `undefined` in an orphaned Chromium context
  // but is not specified to, and touching `runtime` at all can throw here.
  // An unrecognised message keeps the old, weaker answer — a null verdict —
  // rather than claiming a cause we did not observe.
  const DEAD_CHANNEL = /context invalidated/i;

  // What we hand the shim for a dead channel, instead of a bare null.
  //
  // It is the service worker's own relay-failure shape, which the shim
  // already routes through `RELAY_BLOCK_REASON` (content/shim.js) — and every
  // entry in that table blocks. So this buys the user a sentence and can
  // never buy the page a send: `ok: false` reaches the same fail-closed
  // branch a null does, one reason string better off. `message` is our own
  // fixed text, never the browser's, so nothing from this tab rides out.
  const DEAD_CHANNEL_VERDICT = Object.freeze({
    ok: false,
    code: 'extension-reloaded',
    message: 'the extension was reloaded, updated or re-enabled after this page was opened'
  });

  const isDeadChannel = (e) => {
    try {
      return DEAD_CHANNEL.test(String((e && e.message) || ''));
    } catch {
      // A thrown getter on a hostile error object is not evidence of a
      // reload. Fall back to the unattributed block.
      return false;
    }
  };

  // The two dialects can't share one call shape, and guessing wrong is not
  // cheap: `browser.runtime.sendMessage(message, fn)` reads that second
  // argument as the *options* object and rejects a function, while sending
  // once per dialect would relay the same held request twice.
  // So branch on the namespace and use each one's native contract.
  function askWorker(message) {
    if (hasBrowserNs) return api.runtime.sendMessage(message);
    return new Promise((resolve, reject) => {
      try {
        api.runtime.sendMessage(message, (response) => {
          const err = api.runtime.lastError;
          if (err) reject(new Error(err.message || String(err)));
          else resolve(response);
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  // ── what the page shows ─────────────────────────────────────────────────
  //
  // `{"message": "..."}` looks the same going to an AI tool nobody has listed
  // and to a support form, so the request alone can't settle whether to screen
  // it. The page can: the guard scores this object with a small local model.
  // It holds the page's address without its query, its title, description and
  // headings, the hints inside its boxes, its button labels and a few counts.
  // It never holds what is in a box, or the page's text. It goes to the Locke
  // desktop app with the request and nowhere else, and is not kept there.
  //
  // Read here and not in the shim, so page scripts can't change it. The
  // selectors and the limits must stay as they are: the model was trained on
  // pages read exactly this way.
  const PAGE_READ_AFTER_MS = [1000, 5000];
  const PAGE_REREAD_MS = 2000;
  const TYPED_IN = 'textarea,[contenteditable="true"],[role=textbox]';
  let pageSeen = null;
  let pageSeenAt = 0;
  let pageTimer = 0;

  const pageSite = () => location.hostname + (location.pathname === '/' ? '' : location.pathname);

  function readPage() {
    // Half of a character pair, left by cutting text short, is not valid in
    // the message the desktop app reads and would cost the request.
    const cut = (s, n) => String(s || '').slice(0, n)
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
    const shown = (e) => {
      const r = e.getBoundingClientRect();
      if (r.width <= 30 || r.height <= 8) return false;
      const style = getComputedStyle(e);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const find = (selector, max) => {
      const out = [];
      for (const e of document.querySelectorAll(selector)) {
        if (out.length >= max) break;
        if (shown(e)) out.push(e);
      }
      return out;
    };
    const meta = (name) => cut(document.querySelector(`meta[name="${name}"],meta[property="${name}"]`)?.content, 400);
    const hint = (e) => cut(e.getAttribute('placeholder') || e.getAttribute('aria-label') || e.getAttribute('data-placeholder'), 80);
    const boxes = find(TYPED_IN, 4);
    return {
      site: cut(pageSite(), 400),
      title: cut(document.title, 200),
      desc: meta('description'),
      og: meta('og:description'),
      ogt: meta('og:title'),
      kw: meta('keywords'),
      // A heading inside a box is something the person wrote.
      h: find('h1,h2', 8).filter((e) => !e.closest(TYPED_IN)).map((e) => cut(e.innerText.trim(), 120)).filter(Boolean),
      ph_big: boxes.map(hint).filter(Boolean),
      ph_in: find('input[type=text],input[type=search],input:not([type])', 6).map(hint).filter(Boolean),
      btn: find('button,[role=button]', 40)
        .map((e) => cut((e.innerText || e.getAttribute('aria-label') || '').trim(), 30)).filter(Boolean).slice(0, 25),
      n_textarea: boxes.length,
      n_search: find('input[type=search],[role=searchbox],input[name=q]', 1).length,
      n_pw: find('input[type=password]', 1).length,
      n_email: find('input[type=email]', 1).length,
      n_links: document.querySelectorAll('a[href]').length
    };
  }

  function seePage() {
    if (!dataSharingAllowed || !location.hostname) return;
    pageSeenAt = Date.now();
    try { pageSeen = readPage(); } catch { /* this read is skipped; the request still goes */ }
  }

  // The page as it was before the send, when there is one: sending the first
  // message is often what replaces the page that said it was an AI tool.
  function pageForCapture() {
    if (!pageSeen) seePage();
    else if (pageSeen.site !== pageSite() && !pageTimer) {
      pageTimer = setTimeout(() => { pageTimer = 0; seePage(); }, PAGE_READ_AFTER_MS[0]);
    }
    return pageSeen;
  }

  try {
    const later = () => { for (const ms of PAGE_READ_AFTER_MS) setTimeout(seePage, ms); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', later, { once: true });
    else later();
    document.addEventListener('focusin', (event) => {
      if (Date.now() - pageSeenAt < PAGE_REREAD_MS) return;
      if (event.target?.matches?.(`input,${TYPED_IN}`)) seePage();
    }, true);
  } catch { /* no page to read: requests go as they did before */ }

  // One message from the shim, received on the private port `port` (never on
  // `window`: a page can post there, so nothing on it is trusted or read).
  function handleShimMessage(port, data) {
    // The shim sent a request unscreened under the desktop app's fail-open
    // window: forward the tally. Content-free; best effort (a dead channel
    // cannot be told, and the send already happened).
    if (data && data.type === UNCHECKED) {
      try {
        const p = askWorker({ type: 'uncheckedSend' });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* nothing to tell */ }
      return;
    }
    if (!data || data.type !== CAPTURE || typeof data.callId !== 'number' ||
        typeof data.requestB64 !== 'string') return;

    // A page can put arbitrary content in this field. Keep only an exact
    // catalog identity; do not log, truncate or otherwise preserve unknown
    // labels. The request and verdict still travel normally without a label.
    const provider = typeof data.provider === 'string' && providerIds.has(data.provider)
      ? data.provider : null;

    // How much of the capture decision the catalog already made (shim.js
    // coverageFor): the guard screens `capture_path` regardless and classifies
    // the rest first. Only the three known words are relayed; anything else is
    // dropped, and an absent hint is read downstream as "screen regardless" —
    // the old behaviour. A page that forges `open_web` on a capture path gains
    // nothing it could not get from a pristine `fetch` (HONEST.md).
    const coverage = COVERAGE_WORDS.has(data.coverage) ? data.coverage : null;

    const reply = (verdict) => {
      try {
        port.postMessage({ type: VERDICT, callId: data.callId, verdict });
      } catch { /* page gone — nothing to answer */ }
    };

    if (!dataSharingAllowed) {
      reply({ ok: false, code: 'data-consent-required' });
      return;
    }

    // On a site the catalog doesn't know, what the page shows is what tells an
    // AI tool from a form. It can only make the guard screen more.
    const page = coverage === 'open_web' ? pageForCapture() : null;

    // Relay to the service worker and answer the shim with its verdict. Any
    // failure (context invalidated, no receiving end during an SW restart)
    // blocks the request: a null verdict, or — for the one cause whose remedy
    // is not "try again" — the relay-failure shape carrying its reason. Both
    // land in the shim's fail-closed branches; neither can produce a send.
    try {
      // Omitted, not nulled, when the shim attributed nothing — an
      // unattributed capture stays the exact message older builds sent.
      const resp = askWorker({
        type: 'capture',
        requestB64: data.requestB64,
        ...(provider ? { provider } : {}),
        ...(coverage ? { coverage } : {}),
        ...(page ? { page } : {})
      });
      if (resp && typeof resp.then === 'function') {
        resp.then((v) => reply(v ?? null), (e) => {
          // The classic one: "Extension context invalidated" after a reload,
          // or "Could not establish connection" while the SW restarts. Both
          // block the send, and neither is visible anywhere else — so the
          // first gets named, because its remedy is a page reload and the
          // other's is nothing at all. See DEAD_CHANNEL.
          const dead = isDeadChannel(e);
          warn(dead ? 'extension-reloaded' : 'relay-rejected', e && e.message);
          reply(dead ? DEAD_CHANNEL_VERDICT : null);
        });
      } else {
        // askWorker's Chromium branch always hands back a promise, so this is
        // the Gecko one answering with something that is not thenable: the
        // messaging API is not behaving as documented, and we treat that as
        // unreachable rather than guessing what came back.
        warn('relay-no-promise', null);
        reply(null);
      }
    } catch (e) {
      // Firefox's `browser.runtime.sendMessage` throws synchronously on a
      // torn-down context rather than returning a rejected promise, so the
      // dead channel arrives here as often as it arrives above. Same
      // attribution, or the remedy would depend on which browser the user
      // happened to be in.
      const dead = isDeadChannel(e);
      warn(dead ? 'extension-reloaded' : 'relay-threw', e && e.message);
      reply(dead ? DEAD_CHANNEL_VERDICT : null);
    }
  }

  // ── settings → the MAIN-world shim ──────────────────────────────────────
  //
  // Precedence matches the service worker's getSettings(): DEFAULTS <
  // storage.local < storage.managed, so an admin policy always wins. Re-posted
  // on every storage change, so flipping debugLogging takes effect on the next
  // request without reloading the page.

  function pick(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    for (const key of SHIM_SETTING_KEYS) {
      if (obj[key] !== undefined) out[key] = obj[key];
    }
    return out;
  }

  // Read through `api`, not `chrome`, for the same reason the relay does: on
  // Firefox the Chrome-compat namespace is callback-only, so awaiting
  // `chrome.storage.local.get(…)` there yields undefined and every profile
  // would silently fall back to SHIM_DEFAULTS — including an admin policy.
  async function readShimConfig() {
    const config = {
      ...SHIM_DEFAULTS,
      // Always explicit: the shim never derives consent from the user agent.
      dataSharingAllowed: !requiresConsent,
      failOpenActive: false,
      failOpenUntilMs: 0,
      lockeNotSetUp: false,
      highlight: true
    };
    try {
      const w = (await api.storage.session.get(FAIL_OPEN_KEY))?.[FAIL_OPEN_KEY];
      if (w && w.failOpen === true && Number.isFinite(w.untilMs) && Date.now() < w.untilMs) {
        config.failOpenActive = true;
        config.failOpenUntilMs = w.untilMs;
      }
    } catch { /* unreadable → closed */ }
    try {
      const local = await api.storage.local.get([SETTINGS_KEY, DISABLED_WEB_HOSTS_KEY, DATA_CONSENT_KEY, LOCKE_NOT_SET_UP_KEY, HIGHLIGHT_KEY]);
      Object.assign(config, pick(local?.[SETTINGS_KEY]));
      config.lockeNotSetUp = local?.[LOCKE_NOT_SET_UP_KEY] === true;
      config.highlight = local?.[HIGHLIGHT_KEY] !== false;
      if (requiresConsent) {
        const consent = local?.[DATA_CONSENT_KEY];
        config.dataSharingAllowed = consent?.version === DATA_CONSENT_VERSION && consent.granted === true;
      }
      // `{ hosts, ignoredCount }` — the worker stores the count alongside so
      // it can be acked; only the hosts concern the shim. Omitted rather than
      // sent empty when we have nothing stored, so the shim keeps whatever it
      // already applied instead of a missing read silently putting a surface
      // the user excluded back in scope.
      const disabled = local?.[DISABLED_WEB_HOSTS_KEY];
      if (disabled && Array.isArray(disabled.hosts)) config.disabledWebHosts = disabled.hosts;
    } catch { /* nothing stored yet — defaults stand */ }
    if (requiresConsent && isFirefox && config.dataSharingAllowed !== true) {
      // Org-granted consent (Firefox only, same rule and same block as
      // shared/data-consent.js). Only storage.managed counts; any failure
      // leaves dataSharingAllowed as the local click record decided it.
      try {
        const got = await api.storage.managed.get(['orgDataConsent', 'orgTechnicalConsent', 'orgDataConsentVersion']);
        if (orgGrantFrom(got).granted) config.dataSharingAllowed = true;
      } catch { /* no policy: click flow */ }
    }
    try {
      // storage.managed throws when no managed schema is configured for this
      // profile (the common case on a personal install). A policy lookup must
      // never change behaviour by failing — same rule as the service worker.
      Object.assign(config, pick(await api.storage.managed.get(SHIM_SETTING_KEYS)));
    } catch { /* no policy */ }
    try {
      // Any IT policy at all makes this a managed install, and a managed
      // install never passes traffic through — decided here, from the policy
      // itself, so a policy pushed after the worker raised `lockeNotSetUp`
      // takes effect on the very next push instead of at the next health
      // check. (The worker clears its flag on the same change.)
      const policy = await api.storage.managed.get(null);
      if (policy && typeof policy === 'object' && Object.keys(policy).length > 0) config.lockeNotSetUp = false;
    } catch { /* no policy */ }
    return config;
  }

  // The newest settings the shim should have, merged the way the shim merges
  // them (a later push replaces keys, and a key it omits is left alone). Kept
  // so a shim that binds late — or a second offer — still gets the full set.
  let latestConfig = null;

  function postConfig(config) {
    latestConfig = { ...(latestConfig || {}), ...config };
    // Nothing to send to until the shim has accepted the port; it is sent the
    // moment it does (adoptPort). Consent revocation is therefore never lost:
    // it is merged above and goes out first.
    if (boundPort === null) return;
    try {
      // Only shipped settings and the consent boolean cross this boundary, and
      // only over the private port.
      boundPort.postMessage({ type: CONFIG, config });
    } catch { /* page gone */ }
  }

  function pushConfig() {
    const generation = ++configGeneration;
    readShimConfig().then((config) => {
      if (generation !== configGeneration) return;
      if (requiresConsent) dataSharingAllowed = config.dataSharingAllowed === true;
      postConfig(config);
    }).catch(() => { /* the shim's own defaults hold */ });
  }

  // ── the private channel to the shim ─────────────────────────────────────
  //
  // We create a MessageChannel, keep one end, and offer the other to the
  // MAIN-world shim in ONE window message — SONOMOS_PORT_OFFER with the port
  // transferred. The shim registered its listener before any page code ran,
  // swallows the event (stopImmediatePropagation) and then stops listening, so
  // the page never sees the port. The shim answers on the port with
  // SONOMOS_BOUND; only a port that has said so is trusted, and the first one
  // wins. Everything after that — captures in, verdicts and settings out — is
  // on that port.
  //
  // If the shim's listener is not there yet when we offer (the two scripts are
  // injected back to back and the order is not promised), the offer is
  // repeated a few times, with the port from the earlier attempts still
  // waiting. A repeat that arrives after the shim has already bound is
  // swallowed by the shim's own listener (it stays registered for exactly that),
  // so it never reaches a page listener.
  //
  // WHEN NOBODY ANSWERS. After the last repeat we wait a little longer. If
  // still no SONOMOS_BOUND has come back on any port we offered, one of two
  // things is true: the shim is not running in this frame (then it holds no
  // port and holds every in-scope request, then blocks it), or the shim bound a
  // port that is not ours (a page got there first). We cannot tell which, and
  // the second must not carry on, so we do two things. We tell the shim, over
  // the window (SONOMOS_GIVE_UP: a shim that holds a port now blocks every
  // in-scope request in this frame until it is reloaded; one that holds none
  // ignores it), and we tell the service worker (`channelUnbound`, which only
  // records that it happened; a browser extension without host permission
  // cannot block network traffic itself). A busy page can delay every timer; if
  // ours fired late we wait again instead of crying wolf.
  //
  // The offers are the one place a page could in principle see a port: only if
  // its own listener were registered before the shim's. It is not, at
  // document_start. A frame the PAGE creates and scripts before this extension
  // is injected into it is the exception, and there the page already holds
  // that frame's pristine `fetch` (HONEST.md).
  const OFFER_RETRY_MS = [50, 250, 1000, 3000];
  const MAX_PENDING_PORTS = 6;
  const GIVE_UP_AFTER_MS = 1500;      // after the last repeat
  const GIVE_UP_MAX_LATE_MS = 500;    // a timer later than this says the page was busy
  const GIVE_UP_MAX_DEFERS = 4;
  let boundPort = null;
  let pendingPorts = [];
  let offerTimers = [];
  let gaveUp = false;

  function adoptPort(port) {
    boundPort = port;
    for (const timer of offerTimers) clearTimeout(timer);
    offerTimers = [];
    for (const other of pendingPorts) {
      if (other === port) continue;
      try { other.onmessage = null; other.close(); } catch { /* already gone */ }
    }
    pendingPorts = [];
    if (latestConfig !== null) {
      try { port.postMessage({ type: CONFIG, config: latestConfig }); } catch { /* page gone */ }
    }
  }

  function onPortMessage(port, event) {
    const data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (boundPort === null) {
      // Before anyone has claimed the port the only thing we take is the
      // shim's acknowledgement.
      if (data.type === PORT_BOUND) adoptPort(port);
      return;
    }
    // Anything from a port that is not the adopted one is ignored.
    if (port !== boundPort) return;
    handleShimMessage(port, data);
  }

  function offerPort() {
    if (boundPort !== null || pendingPorts.length >= MAX_PENDING_PORTS) return;
    let channel;
    try { channel = new MessageChannel(); } catch { return; }
    const mine = channel.port1;
    mine.onmessage = (event) => onPortMessage(mine, event);
    pendingPorts.push(mine);
    try {
      // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
      window.postMessage({ type: PORT_OFFER }, SAME_WINDOW, [channel.port2]);
    } catch {
      pendingPorts = pendingPorts.filter((p) => p !== mine);
      try { mine.close(); } catch { /* already gone */ }
    }
  }

  function giveUp() {
    if (gaveUp || boundPort !== null) return;
    gaveUp = true;
    warn('page-channel-unanswered');
    try {
      // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration
      window.postMessage({ type: PORT_GIVE_UP }, SAME_WINDOW);
    } catch { /* nothing more we can say to the page script */ }
    try {
      const p = askWorker({ type: 'channelUnbound' });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* the worker is not reachable: the shim was told */ }
  }

  function checkAnswered(waitedMs, defers) {
    const startedAt = Date.now();
    offerTimers.push(setTimeout(() => {
      if (boundPort !== null || gaveUp) return;
      const late = Date.now() - startedAt - waitedMs;
      if (late > GIVE_UP_MAX_LATE_MS && defers < GIVE_UP_MAX_DEFERS) { checkAnswered(GIVE_UP_AFTER_MS, defers + 1); return; }
      giveUp();
    }, waitedMs));
  }

  offerPort();
  // (An offer may already have been answered by now; then there is nothing to retry.)
  if (boundPort === null) {
    for (const delay of OFFER_RETRY_MS) offerTimers.push(setTimeout(offerPort, delay));
    checkAnswered(OFFER_RETRY_MS[OFFER_RETRY_MS.length - 1] + GIVE_UP_AFTER_MS, 0);
  }

  // The service worker's tab sweep (shared/tab-sweep.js) asks the top frame of
  // every open tab whether this script is here. Only our own extension can send
  // it, and the reply is the run id it came with and nothing else: no address,
  // no page data, no state. A tab that does not answer gets reloaded.
  try {
    api.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || message.type !== LIVE_PING) return false;
      if (!sender || sender.id !== api.runtime.id) return false;
      if (typeof message.run !== 'string' || message.run.length === 0 || message.run.length > 64) return false;
      try { sendResponse({ ok: true, run: message.run }); } catch { /* the sender went away */ }
      return false;
    });
  } catch { /* no runtime messaging: the sweep sees a silent tab and reloads it */ }

  try {
    api.storage.onChanged.addListener((changes, area) => {
      if (requiresConsent && area === 'local' && changes[DATA_CONSENT_KEY]) {
        // Revoke synchronously before asynchronous settings/policy reads.
        dataSharingAllowed = false;
        postConfig({ dataSharingAllowed: false });
      }
      pushConfig();
    });
  } catch { /* no storage events — the initial push still lands */ }
  pushConfig();

  // ── the question Google AI Mode keeps in the page's address ─────────────
  // The question goes out masked, but Google's page then writes it as typed
  // into its own address, and the browser sends the address of the page as the
  // Referer of every later request to Google (seen 2026-12-29). This limits
  // that to the site's origin. All of www.google.com, because a results page
  // turns into AI Mode without loading again.
  try {
    if (location.hostname === 'www.google.com' && document.documentElement) {
      const policy = document.createElement('meta');
      policy.name = 'referrer';
      policy.content = 'strict-origin';
      (document.head || document.documentElement).appendChild(policy);
    }
  } catch { /* the page is left as it was */ }
})();
