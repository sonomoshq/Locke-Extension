// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createExtensionLive } from '../shared/extension-live.js';
import { liveBrowserName } from '../shared/browser-info.js';
import {
  BRIDGE_MSG,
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

function make({ host = makeHost(), allowed = true, name = 'chrome', consent = true } = {}) {
  const clock = makeClock();
  const state = { allowed, name, consent };
  const live = createExtensionLive({
    connect: () => host.connect(),
    readPrivateAllowed: async () => (typeof state.allowed === 'function' ? state.allowed() : state.allowed),
    browser: () => state.name,
    mayTalk: async () => state.consent,
    now: clock.now,
    setTimer: (fn, ms) => clock.setTimer(fn, ms),
    clearTimer: (h) => clock.clearTimer(h)
  });
  return { live, host, clock, state };
}

const sentOn = (port) => port.posted.filter((m) => m.type === 'extension-live');

// ── the message ────────────────────────────────────────────────────

test('extension-live: the message is exactly type, v, browser, private_allowed', async () => {
  const { live, host } = make({ allowed: true, name: 'edge' });
  await live.announce();
  assert.equal(host.ports.length, 1);
  assert.deepEqual(host.ports[0].posted, [
    { type: 'extension-live', v: 1, browser: 'edge', private_allowed: true }
  ]);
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

test('extension-live: the browser name the build reports goes on the wire', async () => {
  for (const name of ['chrome', 'edge', 'firefox']) {
    const { live, host } = make({ name });
    await live.announce();
    assert.equal(host.ports[0].posted[0].browser, name);
  }
});

test('extension-live: the browser name comes from the build first, the user-agent only to tell Edge from Chrome', () => {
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
    browser: () => 'chrome',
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

test('extension-live: the back-off is capped and an ack resets it', async () => {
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
  host.ports.at(-1).hostExits();
  await tick();
  await clock.advance(EXTENSION_LIVE_RECONNECT_BASE_MS + 1);
  assert.equal(host.connects, reached + 1, 'after an ack the very next drop reconnects at the short delay again');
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
    browser: () => 'chrome',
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
    browser: () => 'chrome',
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
    browser: () => 'chrome',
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
