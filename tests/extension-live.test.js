// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createExtensionLive } from '../shared/extension-live.js';
import { liveBrowserName } from '../shared/browser-info.js';
import {
  BRIDGE_MSG,
  EXTENSION_LIVE_BEAT_MS,
  EXTENSION_LIVE_HEALTHY_MS,
  EXTENSION_LIVE_NO_ACK_STRIKES,
  EXTENSION_LIVE_RECONNECT_BASE_MS,
  EXTENSION_LIVE_RECONNECT_MAX_MS,
  EXTENSION_LIVE_UNSUPPORTED_RETRY_MS
} from '../shared/constants.js';

// The "extension live" message and the one long-lived native port it rides on
// (shared/extension-live.js). Contract: the extension tells the native host,
// as soon as the port opens, whenever the private-window answer could have
// changed, and at least every 30 s, that it is running — and an old host that
// has never heard of the message must be left alone, not hammered.
//
// No browser here. The port, the clock and the consent gate are fakes, so each
// test can say exactly what the host did and how long ago.

const tick = () => new Promise((resolve) => setImmediate(resolve));

// A clock whose timers only run when the test says so.
function makeClock() {
  let t = 1_000_000;
  let id = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer(fn, ms) { id += 1; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer(handle) { timers.delete(handle); },
    pending: () => timers.size,
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = Math.max(t, due[1].at);
        due[1].fn();
        await tick();
      }
      t = end;
      await tick();
    }
  };
}

// A native host that replies with whatever `reply(message)` says. `reply`
// returning undefined stays silent; `exit` ends the port the way a host that
// quit does.
function makeHost({ reply = () => ({ type: 'extension-live-ack', v: 1 }), connectThrows = false } = {}) {
  const ports = [];
  const host = {
    ports,
    connects: 0,
    reply,
    connectThrows,
    connect() {
      host.connects += 1;
      if (host.connectThrows) throw new Error('Specified native messaging host not found.');
      const messages = new Set();
      const disconnects = new Set();
      const port = {
        posted: [],
        closed: false,
        onMessage: { addListener: (fn) => messages.add(fn), removeListener: (fn) => messages.delete(fn) },
        onDisconnect: { addListener: (fn) => disconnects.add(fn), removeListener: (fn) => disconnects.delete(fn) },
        postMessage(message) {
          if (port.closed) throw new Error('Attempting to use a disconnected port object');
          port.posted.push(message);
          const answer = host.reply(message, port);
          if (answer === 'exit') { queueMicrotask(() => port.hostExits()); return; }
          if (answer !== undefined) queueMicrotask(() => { for (const fn of [...messages]) fn(answer); });
        },
        disconnect() { port.closed = true; },
        hostExits() { if (port.closed) return; port.closed = true; for (const fn of [...disconnects]) fn(port); },
        listenerCount: () => messages.size + disconnects.size
      };
      ports.push(port);
      return port;
    }
  };
  return host;
}

function make({ host = makeHost(), allowed = true, consent = true } = {}) {
  const clock = makeClock();
  const state = { allowed, consent };
  const live = createExtensionLive({
    connect: () => host.connect(),
    readPrivateAllowed: async () => (typeof state.allowed === 'function' ? state.allowed() : state.allowed),
    mayTalk: async () => state.consent,
    now: clock.now,
    setTimer: (fn, ms) => clock.setTimer(fn, ms),
    clearTimer: (h) => clock.clearTimer(h)
  });
  return { live, host, clock, state };
}

const sentOn = (port) => port.posted.filter((m) => m.type === 'extension-live');

// ── the message ────────────────────────────────────────────────────

test('extension-live: the message is exactly type, v, private_allowed (Amendment 2: no browser)', async () => {
  const { live, host } = make({ allowed: true });
  await live.announce();
  assert.equal(host.ports.length, 1);
  assert.deepEqual(host.ports[0].posted, [
    { type: 'extension-live', v: 1, private_allowed: true }
  ]);
  assert.deepEqual(Object.keys(host.ports[0].posted[0]), ['type', 'v', 'private_allowed']);
  assert.equal(BRIDGE_MSG.EXTENSION_LIVE, 'extension-live');
});

test('extension-live: private_allowed is true only for a definite yes', async () => {
  for (const [read, wanted] of [[true, true], [false, false], [null, false], [undefined, false], ['yes', false]]) {
    const { live, host } = make({ allowed: () => read });
    await live.announce();
    assert.equal(host.ports[0].posted[0].private_allowed, wanted, `read ${String(read)}`);
  }
  // A read that throws is "no", and does not break the message.
  const { live, host } = make({ allowed: () => { throw new Error('no api'); } });
  await live.announce();
  assert.equal(host.ports[0].posted[0].private_allowed, false);
});

test('extension-live: the browser name is for the member hint only; it is never sent', () => {
  const chromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  const edgeUa = `${chromeUa} Edg/140.0.0.0`;
  // The Firefox build decides Firefox whatever the string says.
  assert.equal(liveBrowserName({ firefox: true, edgeAddonsCopy: false, userAgent: edgeUa }), 'firefox');
  // The Edge Add-ons copy is Edge whatever the string says.
  assert.equal(liveBrowserName({ firefox: false, edgeAddonsCopy: true, userAgent: chromeUa }), 'edge');
  // The Chrome Web Store copy in Edge is Edge only by its token.
  assert.equal(liveBrowserName({ firefox: false, edgeAddonsCopy: false, userAgent: edgeUa }), 'edge');
  assert.equal(liveBrowserName({ firefox: false, edgeAddonsCopy: false, userAgent: chromeUa }), 'chrome');
  // Other Chromium browsers are Chromium: 'chrome'. Never anything outside the three.
  assert.equal(liveBrowserName({ firefox: false, edgeAddonsCopy: false, userAgent: chromeUa, nav: { brave: {} } }), 'chrome');
  assert.equal(liveBrowserName({ firefox: false, edgeAddonsCopy: false, userAgent: `${chromeUa} OPR/120.0` }), 'chrome');
  assert.equal(liveBrowserName({ firefox: false, edgeAddonsCopy: false, userAgent: undefined }), 'chrome');
});

// ── when it is sent ────────────────────────────────────────────────

test('extension-live: sent as soon as the port opens, on ONE port, and again on every beat', async () => {
  const { live, host } = make();
  await live.announce();            // worker start-up
  await live.announce();            // the 30 s alarm
  await live.announce();            // the next
  assert.equal(host.connects, 1, 'one long-lived port, not one per message');
  assert.equal(sentOn(host.ports[0]).length, 3);
  assert.equal(host.ports[0].closed, false, 'and it is kept open');
});

test('extension-live: a changed private-window answer goes out on the open port at once', async () => {
  const { live, host, state } = make({ allowed: false });
  await live.announce();
  state.allowed = true;             // the member ticked "Allow in Incognito"
  await live.announce();
  assert.equal(host.connects, 1);
  assert.deepEqual(sentOn(host.ports[0]).map((m) => m.private_allowed), [false, true]);
});

test('extension-live: overlapping triggers open one port, not several', async () => {
  const { live, host } = make();
  await Promise.all([live.announce(), live.announce(), live.announce(), live.announce()]);
  assert.equal(host.connects, 1);
  assert.equal(sentOn(host.ports[0]).length, 4, 'each trigger still says it');
});

test('extension-live: reopens the port after the host goes away, after the back-off, and says it again', async () => {
  const { live, host, clock } = make();
  await live.announce();
  host.ports[0].hostExits();        // browser restarted the host, or it crashed
  await tick();
  assert.equal(host.connects, 1, 'not instantly: a short back-off first');
  await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS - 1);
  assert.equal(host.connects, 1);
  await clock.advance(2);
  assert.equal(host.connects, 2, 'reopened on its own');
  assert.equal(sentOn(host.ports[1]).length, 1, 'and said it again on the new port');
});

test('extension-live: the beat brings a dropped port back even if the timer was lost', async () => {
  // A sleeping MV3 worker loses its timers. The 30 s alarm is what wakes it,
  // and the wake itself must bring the port back.
  const host = makeHost();
  const clock = makeClock();
  const live = createExtensionLive({
    connect: () => host.connect(),
    readPrivateAllowed: async () => true,
    now: clock.now,
    setTimer: () => 0,            // timers never fire: the worker was asleep
    clearTimer: () => {}
  });
  await live.announce();
  host.ports[0].hostExits();
  await tick();
  await live.announce();
  assert.equal(host.connects, 1, 'too soon after the drop: waits out the short back-off');
  await clock.advance(30_000);
  await live.announce();            // the 30 s alarm wakes the worker
  assert.equal(host.connects, 2);
  assert.equal(sentOn(host.ports[1]).length, 1);
});

// ── old hosts and failures: nothing breaks, nothing storms ─────────

test('extension-live: a host that answers with an error is left alone for five minutes', async () => {
  const host = makeHost({ reply: () => ({ type: 'error', code: 'bridge-error', message: 'unknown message type' }) });
  const { live, clock } = make({ host });
  await live.announce();
  await tick();
  assert.equal(host.connects, 1);
  assert.equal(host.ports[0].closed, true, 'the port is closed; no host process is kept for nothing');
  // The 30 s alarm keeps beating, and must not reopen it.
  for (let i = 0; i < 9; i += 1) { await clock.advance(30_000); await live.announce(); }
  assert.equal(host.connects, 1, 'four and a half minutes of beats: no reconnects');
  await clock.advance(EXTENSION_LIVE_UNSUPPORTED_RETRY_MS);
  await live.announce();
  assert.equal(host.connects, 2, 'tries again after five minutes, in case the host was updated');
});

test('extension-live: an unknown reply is treated the same way', async () => {
  const host = makeHost({ reply: () => ({ type: 'something-newer', v: 9 }) });
  const { live, clock } = make({ host });
  await live.announce();
  await tick();
  for (let i = 0; i < 6; i += 1) { await clock.advance(30_000); await live.announce(); }
  assert.equal(host.connects, 1);
  assert.equal(host.ports[0].closed, true);
});

test('extension-live: a host that quits on the message backs off and stops after three strikes', async () => {
  const host = makeHost({ reply: () => 'exit' });
  const { live, clock } = make({ host });
  await live.announce();
  await tick();
  // 2 s, then 4 s, then (third strike) five minutes.
  await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS + 1);
  assert.equal(host.connects, 2);
  await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS * 2 + 1);
  assert.equal(host.connects, 3);
  assert.equal(EXTENSION_LIVE_NO_ACK_STRIKES, 3);
  // Ten minutes of 30 s beats and timers: one more attempt at the five-minute mark, no more.
  for (let i = 0; i < 20; i += 1) { await clock.advance(30_000); await live.announce(); }
  assert.ok(host.connects <= 5, `a host that quits on it was tried ${host.connects} times in ten minutes`);
  assert.ok(host.connects >= 4, 'but it is still retried');
});

test('extension-live: a missing host (connect throws) never throws out of announce and backs off', async () => {
  const host = makeHost({ connectThrows: true });
  const { live, clock } = make({ host });
  assert.equal(await live.announce(), false);
  for (let i = 0; i < 30; i += 1) { await clock.advance(10_000); await live.announce(); }
  assert.ok(host.connects <= 8, `a host that is not installed was tried ${host.connects} times in five minutes`);
});

test('extension-live: the back-off is capped and a port that was acked AND lived 30 s resets it', async () => {
  let acking = false;
  const host = makeHost({ reply: () => (acking ? { type: 'extension-live-ack', v: 1 } : 'exit') });
  const { live, clock } = make({ host });
  await live.announce();
  await tick();
  assert.ok(EXTENSION_LIVE_RECONNECT_MAX_MS <= 60_000);
  acking = true;
  await clock.advance(EXTENSION_LIVE_UNSUPPORTED_RETRY_MS + 1);
  await live.announce();
  const reached = host.connects;
  assert.equal(host.ports.at(-1).closed, false, 'a host that acks keeps its port');
  await clock.advance(EXTENSION_LIVE_HEALTHY_MS + 1);   // it has now proven itself
  host.ports.at(-1).hostExits();
  await tick();
  await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS + 1);
  assert.equal(host.connects, reached + 1, 'after a healthy port the very next drop reconnects at the short delay again');
});

test('extension-live: a dead port that throws on use is treated as a drop', async () => {
  const { live, host, clock } = make();
  await live.announce();
  host.ports[0].closed = true;      // the host went away between beats
  assert.equal(await live.announce(), false);
  await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS + 1);
  assert.equal(host.connects, 2);
  assert.equal(sentOn(host.ports[1]).length, 1);
});

test('extension-live: no consent means no port and no message; consent opens it; withdrawing closes it', async () => {
  const { live, host, state } = make({ consent: false });
  await live.announce();
  assert.equal(host.connects, 0);
  state.consent = true;
  await live.announce();
  assert.equal(host.connects, 1);
  assert.equal(sentOn(host.ports[0]).length, 1);
  state.consent = false;
  await live.announce();
  assert.equal(host.ports[0].closed, true, 'withdrawn consent closes the port');
  assert.equal(sentOn(host.ports[0]).length, 1, 'and nothing more is sent');
});

test('extension-live: a gate that throws counts as no consent', async () => {
  const host = makeHost();
  const live = createExtensionLive({
    connect: () => host.connect(),
    readPrivateAllowed: async () => true,
    mayTalk: async () => { throw new Error('storage unavailable'); }
  });
  await live.announce();
  assert.equal(host.connects, 0);
});

test('extension-live: team_locked is whatever the LATEST ack on the current port said; only a boolean counts', async () => {
  let said = { team_locked: true };
  const host = makeHost({ reply: () => ({ type: 'extension-live-ack', v: 1, ...said }) });
  const { live } = make({ host });
  assert.equal(live.state().teamLocked, null, 'not known until a host says');
  await live.announce(); await tick();
  assert.equal(live.state().teamLocked, true);
  said = { team_locked: false };
  await live.announce(); await tick();
  assert.equal(live.state().teamLocked, false, 'the latest ack wins');
  said = {};                       // an older Locke: the field is gone
  await live.announce(); await tick();
  assert.equal(live.state().teamLocked, null, 'an ack without the field is "not known", not the old answer');
  said = { team_locked: 'yes' };
  await live.announce(); await tick();
  assert.equal(live.state().teamLocked, null, 'a non-boolean is "not known"');
  assert.equal(live.state().acked, true);
});

test('extension-live: a port that is gone no longer says the PC is locked', async () => {
  const { live, host, clock } = make({ host: makeHost({ reply: () => ({ type: 'extension-live-ack', v: 1, team_locked: true }) }) });
  await live.announce(); await tick();
  assert.equal(live.state().teamLocked, true);
  host.ports[0].hostExits();
  await tick();
  assert.equal(live.state().teamLocked, null, 'Locke stopped answering: nothing is known');
  await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS + 1);
  assert.equal(live.state().teamLocked, true, 'and it is back with the next ack');
});

test('extension-live: an old host that never acks leaves team_locked unknown', async () => {
  const host = makeHost({ reply: () => ({ type: 'error', code: 'bridge-error' }) });
  const { live } = make({ host });
  await live.announce(); await tick();
  assert.equal(live.state().teamLocked, null);
});

test('extension-live: onChange fires when private_allowed or team_locked changes, and only then', async () => {
  let team = true;
  const calls = [];
  const clock = makeClock();
  const host = makeHost({ reply: () => ({ type: 'extension-live-ack', v: 1, team_locked: team }) });
  const state = { allowed: false };
  const live = createExtensionLive({
    connect: () => host.connect(),
    readPrivateAllowed: async () => state.allowed,
    onChange: () => calls.push(`${live.state().privateAllowed}|${live.state().teamLocked}`),
    now: clock.now, setTimer: (fn, ms) => clock.setTimer(fn, ms), clearTimer: (h) => clock.clearTimer(h)
  });
  await live.announce(); await tick();
  assert.deepEqual(calls, ['false|null', 'false|true'], 'the read, then the ack');
  await live.announce(); await tick();
  assert.equal(calls.length, 2, 'a beat that changes nothing tells nobody');
  state.allowed = true;
  await live.announce(); await tick();
  assert.equal(calls.at(-1), 'true|true');
  team = false;
  await live.announce(); await tick();
  assert.equal(calls.at(-1), 'true|false');
  host.ports[0].hostExits();
  await tick();
  assert.equal(calls.at(-1), 'true|null', 'losing the port clears what it said');
});

test('extension-live: a listener that throws cannot break the port', async () => {
  const host = makeHost();
  const live = createExtensionLive({
    connect: () => host.connect(),
    readPrivateAllowed: async () => false,
    onChange: () => { throw new Error('listener bug'); }
  });
  await live.announce(); await tick();
  assert.equal(host.connects, 1);
  assert.equal(live.state().acked, true);
});

test('extension-live: stop() closes the port and cancels the retry', async () => {
  const { live, host, clock } = make();
  await live.announce();
  host.ports[0].hostExits();
  await tick();
  assert.equal(clock.pending(), 1);
  live.stop();
  assert.equal(clock.pending(), 0);
  await clock.advance(120_000);
  assert.equal(host.connects, 1);
});

// ── R12-3: a helper that acks and then dies must not be restarted for ever ──

test('extension-live: a helper that acks and then dies at once is a strike, so no reconnect storm (R12-3)', async () => {
  // The reviewer's case: the host answers the ack and exits straight away. An
  // ack used to wipe the strike count, so the port was reopened every 2 s
  // (29 starts in 60 s in a real browser).
  const host = makeHost({ reply: () => ({ type: 'extension-live-ack', v: 1 }) });
  const { live, clock } = make({ host });
  const dieSoon = () => { for (const port of host.ports) if (!port.closed) port.hostExits(); };
  await live.announce(); await tick(); dieSoon(); await tick();
  const startsIn = async (ms) => {
    const before = host.connects;
    const end = ms;
    for (let waited = 0; waited < end; waited += 1000) {
      await clock.advance(1000);
      dieSoon();
      await tick();
    }
    return host.connects - before;
  };
  const firstMinute = await startsIn(60_000);
  assert.ok(firstMinute <= 3, `acks-then-dies helper was started ${firstMinute + 1} times in the first minute`);
  const nextTenMinutes = await startsIn(600_000);
  assert.ok(nextTenMinutes <= 3, `then at most one every five minutes: ${nextTenMinutes} more starts in ten minutes`);
});

test('extension-live: a port that lived 30 s after its ack is healthy; one that did not is a strike (R12-3)', async () => {
  const run = async (livedMs) => {
    const host = makeHost();
    const { live, clock } = make({ host });
    // Two earlier strikes: the next unhealthy end would be the third.
    host.reply = () => 'exit';
    await live.announce(); await tick();
    await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS + 1);
    host.reply = () => ({ type: 'extension-live-ack', v: 1 });
    await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS * 2 + 1);
    const port = host.ports.at(-1);
    assert.equal(port.closed, false, 'the third port is acked and open');
    await clock.advance(livedMs);
    const before = host.connects;
    port.hostExits();
    await tick();
    await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS + 1);
    return host.connects - before;
  };
  assert.equal(await run(EXTENSION_LIVE_HEALTHY_MS), 1, 'lived 30 s: strikes wiped, reconnects after 2 s');
  assert.equal(await run(EXTENSION_LIVE_HEALTHY_MS - 5_000), 0, 'lived 25 s: a strike, so the five-minute wait');
});

// ── R12-6: the beat is under 30 s ──────────────────────────────────

test('extension-live: while the port is open the beat comes every 25 s, not every 30 (R12-6)', async () => {
  const stamps = [];
  const clock = makeClock();
  const host = makeHost({ reply: () => { stamps.push(clock.now()); return { type: 'extension-live-ack', v: 1 }; } });
  const live = createExtensionLive({
    connect: () => host.connect(),
    readPrivateAllowed: async () => true,
    now: clock.now,
    setTimer: (fn, ms) => clock.setTimer(fn, ms),
    clearTimer: (h) => clock.clearTimer(h)
  });
  assert.equal(EXTENSION_LIVE_BEAT_MS, 25_000);
  await live.announce();
  await clock.advance(24_000);
  assert.equal(stamps.length, 1, 'nothing before 25 s');
  await clock.advance(2_000);
  assert.equal(stamps.length, 2, 'the beat is 25 s after the last message');
  await clock.advance(300_000);
  assert.equal(host.connects, 1, 'on the same port');
  const gaps = stamps.slice(1).map((t, i) => t - stamps[i]);
  assert.ok(Math.max(...gaps) <= 25_000, `largest gap ${Math.max(...gaps)} ms`);
  // The ceiling in the host's contract is "at least every 30 s".
  assert.ok(Math.max(...gaps) < 30_000);
});

test('extension-live: a message sent for another reason re-arms the beat; closing, withdrawing consent or stop() ends it', async () => {
  const { live, host, clock, state } = make();
  await live.announce();
  await clock.advance(20_000);
  await live.announce();                       // e.g. the popup opened
  await clock.advance(20_000);
  assert.equal(sentOn(host.ports[0]).length, 2, '20 s after the last message: not yet');
  await clock.advance(6_000);
  assert.equal(sentOn(host.ports[0]).length, 3);
  state.consent = false;
  await live.announce();
  assert.equal(clock.pending(), 0, 'consent withdrawn: no timer left running');
  state.consent = true;
  await live.announce();
  assert.ok(clock.pending() >= 1);
  live.stop();
  assert.equal(clock.pending(), 0, 'stop() leaves nothing behind');
});

// ── the tab sweep gate (R14-1) ─────────────────────────────────────
//
// `private_allowed: true` is only said after every open tab on a screened site
// has been checked for a live page script (shared/tab-sweep.js). Nothing is
// sent, and no port is opened, until the sweep has finished; a sweep that did
// not come back clean makes the message say false.

function makeGated({ allowed = true, consent = true, gate } = {}) {
  const host = makeHost();
  const clock = makeClock();
  const state = { allowed, consent, gateCalls: 0, events: [] };
  const live = createExtensionLive({
    connect: () => { state.events.push('connect'); return host.connect(); },
    readPrivateAllowed: async () => state.allowed,
    mayTalk: async () => state.consent,
    gate: async () => { state.gateCalls += 1; state.events.push('gate-start'); const r = await gate(state); state.events.push('gate-end'); return r; },
    now: clock.now,
    setTimer: (fn, ms) => clock.setTimer(fn, ms),
    clearTimer: (h) => clock.clearTimer(h)
  });
  return { live, host, clock, state };
}

test('tab sweep gate: no port is opened and nothing is sent until the sweep has finished', async () => {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  const { live, host, state } = makeGated({ gate: () => waiting });
  const first = live.announce();
  await tick(); await tick();
  assert.equal(host.connects, 0, 'no port while the sweep runs');
  assert.deepEqual(state.events, ['gate-start']);
  release(true);
  await first;
  assert.deepEqual(state.events, ['gate-start', 'gate-end', 'connect'], 'the port opens only after the sweep ended');
  assert.deepEqual(host.ports[0].posted, [{ type: 'extension-live', v: 1, private_allowed: true }]);
});

test('tab sweep gate: a sweep that is not clean (or throws) makes the message say false, never true', async () => {
  for (const result of [false, undefined, null, 'yes', 1]) {
    const { live, host } = makeGated({ gate: async () => result });
    await live.announce();
    assert.equal(host.ports[0].posted[0].private_allowed, false, `gate said ${String(result)}`);
  }
  const { live, host } = makeGated({ gate: async () => { throw new Error('tabs api gone'); } });
  await live.announce();
  assert.equal(host.ports[0].posted[0].private_allowed, false, 'a throwing sweep is "not clean"');
  // The hint logic still sees the browser's own answer (the member can fix THAT).
  assert.equal(live.state().privateAllowed, true);
});

test('tab sweep gate: a clean sweep runs once; a dirty one is retried no sooner than 30 s later', async () => {
  let clean = false;
  const { live, host, clock, state } = makeGated({ gate: async () => clean });
  await live.announce();
  assert.equal(state.gateCalls, 1);
  assert.equal(host.ports[0].posted.at(-1).private_allowed, false);
  await live.announce();
  assert.equal(state.gateCalls, 1, 'not again within the retry window');
  assert.equal(host.ports[0].posted.at(-1).private_allowed, false);
  await clock.advance(31_000);
  clean = true;
  await live.announce();
  assert.equal(state.gateCalls, 2, 'tried again after the window');
  assert.equal(host.ports[0].posted.at(-1).private_allowed, true);
  await live.announce();
  await live.announce();
  assert.equal(state.gateCalls, 2, 'a clean result is kept for the rest of this start');
  assert.equal(host.ports[0].posted.at(-1).private_allowed, true);
});

test('tab sweep gate: a start that would say false anyway does not sweep (nothing is reloaded for nothing)', async () => {
  const { live, host, state } = makeGated({ allowed: false, gate: async () => true });
  await live.announce();
  assert.equal(state.gateCalls, 0);
  assert.equal(host.ports[0].posted[0].private_allowed, false);
  const unreadable = makeGated({ allowed: null, gate: async () => true });
  await unreadable.live.announce();
  assert.equal(unreadable.state.gateCalls, 0, 'an unreadable answer is "no"');
});

test('tab sweep gate: no data consent means no sweep either', async () => {
  const { live, host, state } = makeGated({ consent: false, gate: async () => true });
  await live.announce();
  assert.equal(state.gateCalls, 0);
  assert.equal(host.connects, 0);
});

test('tab sweep gate: the sweep waits until the member allows private windows, then runs before the first true', async () => {
  const { live, host, state } = makeGated({ allowed: false, gate: async () => true });
  await live.announce();
  assert.equal(host.ports[0].posted.at(-1).private_allowed, false);
  assert.equal(state.gateCalls, 0);
  state.allowed = true;
  state.events.length = 0;
  await live.announce();
  assert.deepEqual(state.events, ['gate-start', 'gate-end'], 'swept before saying true');
  assert.equal(host.ports[0].posted.at(-1).private_allowed, true);
});

test('tab sweep gate: a new start is a new module instance, so it sweeps again', async () => {
  const a = makeGated({ gate: async () => true });
  await a.live.announce();
  const b = makeGated({ gate: async () => true });
  await b.live.announce();
  assert.equal(a.state.gateCalls, 1);
  assert.equal(b.state.gateCalls, 1);
});

test('tab sweep gate: while the host is being backed off nothing is swept (nothing is about to be sent)', async () => {
  const host = makeHost({ connectThrows: true });
  const clock = makeClock();
  let calls = 0;
  const live = createExtensionLive({
    connect: () => host.connect(), readPrivateAllowed: async () => true, mayTalk: async () => true,
    gate: async () => { calls += 1; return true; },
    now: clock.now, setTimer: (fn, ms) => clock.setTimer(fn, ms), clearTimer: (h) => clock.clearTimer(h)
  });
  await live.announce();      // connect throws: back-off starts
  const before = calls;
  await live.announce();      // inside the back-off: refused, no sweep
  assert.equal(calls, before);
});
