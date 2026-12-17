// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// "This extension is running in this browser, right now" — said to the native
// host over ONE long-lived native-messaging port.
//
// WHY. On a team-locked PC whose administrator has turned on Locke's
// live-extension check (`RequireLiveExtension`, off by default), the Locke
// proxy leaves a real browser's AI traffic alone (hands it to this extension)
// only while the extension in that very browser is alive and is allowed in
// private windows. The native host turns what we say here into a small record
// file the proxy reads. With the check on and no record, the proxy screens the
// traffic itself, or blocks it. With the check off (the default) the proxy does
// not look at the record, and this message changes nothing about screening.
//
// THE MESSAGE (exactly these three keys, nothing else):
//
//   { "type": "extension-live", "v": 1,
//     "private_allowed": <extension.isAllowedIncognitoAccess()> }
//
// It says nothing about the browser (the helper can see which browser it is
// talking to), and it never carries or changes screening settings, page data
// or a request. It goes to the Locke app on the same PC and nowhere else.
// The host answers { "type": "extension-live-ack", "v": 1, "team_locked": <bool> }.
// `team_locked` is the host saying whether this PC is team-locked. It is read
// ONLY to decide whether to show the member the private-windows hint
// (popup/copy.js, and the toolbar badge); nothing about screening depends on
// it. An ack without it (an older Locke), or no ack at all, means "not known",
// and "not known" never shows the hint.
//
// WHO MAY SEND IT. The extension, whenever it is allowed to talk to the Locke
// helper for screening at all: the same data consent that lets it send a
// request for screening (including `orgDataConsent` set by an organisation's
// policy), on every build and store copy. It does not wait for the optional
// technical / connection-indicators consent, because this message is part of
// screening, not an indicator: on a team-locked PC whose administrator has
// turned on the live-extension check the proxy needs it (with the check off,
// the default, the proxy does not look at it). No data consent, no message and
// no port.
//
// WHEN. As soon as the port opens (start-up, and every reconnect); again on
// every trigger that could change `private_allowed` (the caller wires those:
// permission changes, the popup opening, a consent change); and then at least
// every EXTENSION_LIVE_BEAT_MS (25 s) from a timer inside this module for as
// long as the port is open. The host's rule is "at least every 30 s", and a
// browser alarm cannot be set below 30 s (it measured 29 to 31 s), so the
// alarm alone would sometimes miss it. The alarm stays as the backstop: the
// open port keeps a Chromium service worker awake, so the timer runs; if the
// worker did go to sleep anyway, the 30 s alarm wakes it and brings the port
// back, and in that one case the gap can be a little over 25 s but is still
// about 30 s.
//
// THE TAB SWEEP GATE (review R14-1, R15-2). `private_allowed: true` is a promise
// that this extension is looking at the browser's pages. A tab that was open
// before the extension arrived (or before "Allow in Incognito" was ticked) has
// no page script, because browsers inject content scripts only at page load, and
// a prompt typed there would leave unscreened. That matters only on a
// TEAM-LOCKED PC, the one place the proxy hands a browser to the extension, so
// nothing is swept or reloaded anywhere else. The order on a port:
//
//   1. The port opens. If a sweep could be owed (the stored record says the lock
//      or the private-window answer has not been settled), the first message
//      says `private_allowed: false`, whatever the browser answered. If nothing
//      could be owed it says the browser's answer at once. (A browser that says
//      private windows are not allowed says false anyway.)
//   2. The host's ack says `team_locked`. Only `true` lets a sweep run
//      (shared/tab-plan.js decides which tabs, shared/tab-sweep.js pings them
//      and reloads the silent ones). `false`, a missing field (an older Locke)
//      or no ack at all: no sweep, no reload, and the message says the browser's
//      answer truthfully (the proxy only uses it when the PC is locked).
//   3. When the sweep has finished clean, the message is sent again with the
//      true value. If it did not finish clean (tabs could not be listed, a
//      reload was refused or failed, nothing showed our scripts run, it ran out
//      of time) the message keeps saying `false`, and the sweep is tried again
//      no sooner than TAB_SWEEP_RETRY_MS later.
//
// `gate({ teamLocked, privateAllowed })` is asked on every run that follows an
// ack, so it must be cheap once nothing is left to sweep. `nothingOwed()` is
// asked before the first ack of a port, and only when the browser says private
// windows are allowed.
//
// OLD HOSTS. A host from before this message either answers with an error,
// answers something we do not know, or exits. None of that may hurt:
//   * a non-ack reply closes the port and we try again in five minutes;
//   * a port that dies without ever acking counts as a strike, the delay
//     doubles (2 s, 4 s, 8 s, ..., 60 s) and after three strikes in a row we
//     also wait five minutes;
//   * a port only counts as healthy once it has lived EXTENSION_LIVE_HEALTHY_MS
//     (30 s) AFTER being acked. Only then is the slate wiped. A helper that
//     acks and then dies at once is a strike like any other, so it cannot be
//     restarted every two seconds for ever (a reviewer measured 29 starts in a
//     minute when an ack alone cleared the count).
// So an old or broken host costs a handful of short-lived processes, then at
// most one every five minutes.
//
// WHAT IT IS NOT. It is not a security boundary. The record the host writes is
// a file the member's own account can write; this closes the no-effort paths
// (open a private window the extension is not allowed in, repoint Firefox's
// host), not a member who forges Locke's own files.
//
// Everything outside the logic (the port, the clock, the consent gate, the
// incognito read) is injected, so tests drive it without a browser.

import {
  BRIDGE_MSG,
  EXTENSION_LIVE_ACK,
  EXTENSION_LIVE_BEAT_MS,
  EXTENSION_LIVE_HEALTHY_MS,
  EXTENSION_LIVE_NO_ACK_STRIKES,
  EXTENSION_LIVE_RECONNECT_BASE_MS,
  EXTENSION_LIVE_RECONNECT_MAX_MS,
  EXTENSION_LIVE_UNSUPPORTED_RETRY_MS,
  EXTENSION_LIVE_VERSION,
  TAB_SWEEP_RETRY_MS
} from './constants.js';

export function createExtensionLive({
  connect,              // () => native port (ext.runtime.connectNative(host))
  readPrivateAllowed,   // async () => true | false | null (null: could not read)
  mayTalk = async () => true, // async () => boolean — the data-consent gate (screening consent)
  gate = async () => true,    // async ({ teamLocked, privateAllowed }) => boolean — after an ack: the tab sweep. True only when nothing is owed or it ended clean. teamLocked: true | false | null (an ack without the field)
  nothingOwed = async () => true, // async () => boolean — before any ack: true when no sweep could be owed, so the first message may say the browser's answer
  lastError = () => null,     // () => the browser's native-port error, if any
  onChange = () => {},  // () => void — private_allowed or team_locked changed
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  let port = null;
  let handlers = null;      // the listeners on `port`, kept to remove them
  let acked = false;        // has THIS port been acked?
  let ackedAt = 0;          // when THIS port was first acked (ms since epoch)
  let strikes = 0;          // ports in a row that were not healthy (see endedUnhealthy)
  let beatTimer = null;     // the 25 s beat while a port is open
  let nextAttemptAt = 0;    // not before this (ms since epoch)
  let retryTimer = null;
  let privateAllowed = null;
  let reportAllowed = false; // what the wire says: privateAllowed AND, on a locked PC, the sweep came back clean
  let gateOk = null;         // null: not run on this start; true: clean; false: last run not clean
  let gateAt = 0;            // when the gate last ran (ms since epoch)
  let lastPosted = null;     // what the last message on THIS port said (null: nothing yet)
  let teamLocked = null;    // what the CURRENT port's latest ack said; else null
  let told = 'null|null';            // the (privateAllowed, teamLocked) pair onChange last heard
  let chain = Promise.resolve();

  // The wire message. `private_allowed` is true ONLY for a definite yes: a
  // failed or odd read is "no", which is the direction that keeps the proxy
  // from handing traffic to an extension that may not be in private windows.
  function build() {
    return {
      type: BRIDGE_MSG.EXTENSION_LIVE,
      v: EXTENSION_LIVE_VERSION,
      private_allowed: reportAllowed === true
    };
  }

  function dropPort() {
    const p = port;
    const h = handlers;
    port = null;
    handlers = null;
    acked = false;
    ackedAt = 0;
    lastPosted = null;
    clearBeat();
    // The lock answer belongs to the port that gave it. A port that is gone
    // says nothing, and "nothing" never shows the hint.
    teamLocked = null;
    if (p) {
      try { p.onMessage.removeListener(h.onMessage); } catch { /* gone */ }
      try { p.onDisconnect.removeListener(h.onDisconnect); } catch { /* gone */ }
      try { p.disconnect(); } catch { /* already disconnected */ }
    }
    changed();
  }

  // Tell the caller when what the hint depends on has changed. Never throws
  // into the port handlers.
  function changed() {
    const now = `${privateAllowed}|${teamLocked}`;
    if (now === told) return;
    told = now;
    try { onChange(); } catch { /* a listener's problem, not the port's */ }
  }

  function clearRetry() {
    if (retryTimer !== null) { clearTimer(retryTimer); retryTimer = null; }
  }

  function clearBeat() {
    if (beatTimer !== null) { clearTimer(beatTimer); beatTimer = null; }
  }

  // Say it again within EXTENSION_LIVE_BEAT_MS of the last time, for as long as
  // the port is open. Every send re-arms it, so a burst of triggers does not
  // pile timers up.
  function armBeat() {
    clearBeat();
    beatTimer = setTimer(() => {
      beatTimer = null;
      void announce();
    }, EXTENSION_LIVE_BEAT_MS);
    try { beatTimer?.unref?.(); } catch { /* not a Node timer */ }
  }

  // Wait `delay` ms before the next attempt. Short waits get a timer (the
  // worker is awake: it holds the port or just lost it); long ones are left to
  // the 30 s alarm, so a sleeping worker is not kept awake for nothing.
  function backOff(delay) {
    nextAttemptAt = now() + delay;
    clearRetry();
    if (delay <= EXTENSION_LIVE_RECONNECT_MAX_MS) {
      retryTimer = setTimer(() => {
        retryTimer = null;
        // A timer may fire a millisecond before the wall clock agrees.
        nextAttemptAt = Math.min(nextAttemptAt, now());
        void announce();
      }, delay);
      try { retryTimer?.unref?.(); } catch { /* not a Node timer */ }
    }
  }

  // A port ended. It was healthy only if it was acked AND then lived long
  // enough; anything else is a strike. (A port that never acked, or acked and
  // died within seconds, is the same thing to us: a host that cannot be relied
  // on yet.)
  function endedUnhealthy() {
    strikes += 1;
    if (strikes >= EXTENSION_LIVE_NO_ACK_STRIKES) backOff(EXTENSION_LIVE_UNSUPPORTED_RETRY_MS);
    else backOff(Math.min(EXTENSION_LIVE_RECONNECT_MAX_MS, EXTENSION_LIVE_RECONNECT_BASE_MS * 2 ** (strikes - 1)));
  }

  // The port is gone. `wasAcked` and `lived` were read BEFORE dropPort cleared
  // them.
  function portEnded(wasAcked, ackedFor) {
    if (wasAcked && ackedFor >= EXTENSION_LIVE_HEALTHY_MS) {
      strikes = 0;
      backOff(EXTENSION_LIVE_RECONNECT_BASE_MS);
    } else {
      endedUnhealthy();
    }
  }

  function post() {
    try {
      const message = build();
      port.postMessage(message);
      lastPosted = message.private_allowed;
      armBeat();
      return true;
    } catch {
      // A port whose host already left throws on use. Same as a disconnect.
      const wasAcked = acked;
      const ackedFor = wasAcked ? now() - ackedAt : 0;
      dropPort();
      portEnded(wasAcked, ackedFor);
      return false;
    }
  }

  function open() {
    if (now() < nextAttemptAt) return false;
    let p;
    try {
      p = connect();
    } catch {
      endedUnhealthy();
      return false;
    }
    if (!p) { endedUnhealthy(); return false; }
    const mine = {
      onMessage(message) {
        if (p !== port) return;
        if (message && message.type === EXTENSION_LIVE_ACK) {
          // An ack makes the port healthy only after it has lived a while
          // (portEnded). It does NOT clear the strikes: a helper that acks and
          // then dies must not be restarted every couple of seconds.
          if (!acked) ackedAt = now();
          const wasAcked = acked;
          const wasLocked = teamLocked;
          acked = true;
          // The LATEST ack decides: a boolean is the answer, anything else
          // (a missing field from an older Locke, a non-boolean) is "not known".
          teamLocked = typeof message.team_locked === 'boolean' ? message.team_locked : null;
          changed();
          // The first ack of a port tells us whether the PC is locked, which is what
          // decides whether a sweep runs; a later ack whose answer differs (a PC
          // that has just been locked) does the same. The message is sent again
          // only if what it says changes.
          if (!wasAcked || wasLocked !== teamLocked) void announceAfterAck();
          return;
        }
        // An error, or a reply we do not know: an old host. Leave quietly.
        if (!acked) {
          dropPort();
          strikes = EXTENSION_LIVE_NO_ACK_STRIKES;
          backOff(EXTENSION_LIVE_UNSUPPORTED_RETRY_MS);
        }
      },
      onDisconnect() {
        // Chromium shows lastError only inside this callback; Firefox keeps it
        // on the port. Touch it so neither browser logs an unchecked error.
        try { void (lastError() || p.error); } catch { /* nothing to read */ }
        if (p !== port) return;
        const wasAcked = acked;
        const ackedFor = wasAcked ? now() - ackedAt : 0;
        dropPort();
        portEnded(wasAcked, ackedFor);
      }
    };
    port = p;
    handlers = mine;
    acked = false;
    ackedAt = 0;
    try {
      p.onMessage.addListener(mine.onMessage);
      p.onDisconnect.addListener(mine.onDisconnect);
    } catch {
      dropPort();
      endedUnhealthy();
      return false;
    }
    return post();
  }

  // The gate, asked on every run that follows an ack and would say `true`, and
  // not more often than TAB_SWEEP_RETRY_MS after a dirty answer.
  async function passGate() {
    if (gateOk === false && now() - gateAt < TAB_SWEEP_RETRY_MS) return false;
    let ok = false;
    try { ok = (await gate({ teamLocked, privateAllowed })) === true; } catch { ok = false; }
    gateOk = ok;
    gateAt = now();
    return ok;
  }

  // What the next message says. A definite "no" from the browser is `false`.
  // After an ack the gate decides: on a locked PC it sweeps first (and it also
  // runs when the browser says private windows are NOT allowed, because the
  // lock newly seen owes a sweep of the visible tabs; the message is false then
  // anyway); on any other PC it says yes at once. Before the first ack of this
  // port the message says yes only if no sweep could be owed.
  async function decideReport() {
    if (acked) {
      const clean = await passGate();
      return privateAllowed === true && clean;
    }
    if (privateAllowed !== true) return false;
    let none = false;
    try { none = (await nothingOwed()) === true; } catch { none = false; }
    return none;
  }

  async function run(onlyIfChanged = false) {
    try {
      privateAllowed = await readPrivateAllowed();
    } catch {
      privateAllowed = null;
    }
    changed();
    let allowed = false;
    try { allowed = (await mayTalk()) === true; } catch { allowed = false; }
    if (!allowed) {
      // Consent is missing or withdrawn: say nothing, hold nothing open. Any
      // back-off from earlier failures is forgotten, so the moment consent
      // arrives the port opens at once.
      clearRetry();
      dropPort();
      strikes = 0;
      nextAttemptAt = 0;
      return false;
    }
    if (!port && now() < nextAttemptAt) return false; // open() would refuse: nothing is about to be sent
    reportAllowed = await decideReport();
    if (port) {
      if (onlyIfChanged && reportAllowed === lastPosted) return true;
      return post();
    }
    return open();
  }

  // One run at a time, in the order asked. Triggers arrive in bursts (the
  // worker wakes, the alarm fires, a permission changes) and two overlapping
  // runs would each open a port.
  function announce() {
    const next = chain.then(() => run(false), () => run(false));
    chain = next.catch(() => {});
    return next.catch(() => false);
  }

  // After the first ack of a port (or a changed lock answer): decide again, and
  // send only if the answer is different from the last message.
  function announceAfterAck() {
    const next = chain.then(() => run(true), () => run(true));
    chain = next.catch(() => {});
    return next.catch(() => false);
  }

  function stop() {
    clearRetry();
    dropPort();
    nextAttemptAt = 0;
  }

  // Re-read the incognito answer without talking to the host (the popup and the
  // toolbar badge want the current value, not the last-sent one).
  async function refresh() {
    try { privateAllowed = await readPrivateAllowed(); } catch { privateAllowed = null; }
    changed();
    return privateAllowed;
  }

  return {
    announce,
    stop,
    refresh,
    state: () => ({ privateAllowed, teamLocked, connected: port !== null, acked, sweepClean: gateOk })
  };
}
