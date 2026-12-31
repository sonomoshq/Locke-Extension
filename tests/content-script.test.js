// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import { MessagePort, cloneIntoRealm } from './helpers/page-channel.js';

// content/content-script.js is the isolated-world half of the capture chain.
// It is three things, and all of them are boundaries:
//
//   1. the RELAY. The MAIN-world shim is holding the page's request while this
//      file talks to the service worker. Every way that call can fail must end
//      in a null verdict, because the shim reads null as "block". A branch that
//      answered nothing would leave the page hanging forever; one that answered
//      a truthy verdict on a failure would SEND an unscreened body.
//   2. the TRUST test. The two halves talk over a MessagePort handed to the
//      shim in one window message; the content script listens to NOTHING on
//      `window`, so a page (or an embedded frame) cannot post a capture in or
//      read a verdict out.
//   3. the SETTINGS bridge. A MAIN-world script has no extension APIs, so the
//      shim's config is read here and posted across, admin policy winning.
//
// The dialect matters for all three. Firefox exposes BOTH `browser` (promises)
// and a Chrome-compat `chrome` whose `runtime.sendMessage` and promise-style
// `storage.*.get` return undefined. A relay that assumed a promise back from
// `chrome` never got one on Firefox, replied `null`, and the shim's fail-closed
// path blocked every in-scope AI request; a settings read through the same
// namespace silently yields defaults and drops the admin policy on the floor.
// Every case below therefore runs against both dialects, with Firefox's compat
// `chrome` present and useless — exactly as the browser presents it.
//
// It is a classic isolated-world script (no exports), so it is tested the way
// the browser runs it: the real source evaluated in a vm context standing in
// for the content-script world.

const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
const isolatedEntry = manifest.content_scripts.find((cs) => cs.js.includes('content/content-script.js'));
const isolatedScripts = await Promise.all(isolatedEntry.js.map(async (path) => ({
  path, source: await readFile(new URL(`../${path}`, import.meta.url), 'utf8')
})));

const VERDICT = { ok: true, receipt: { decision: 'allow', redactedCount: 0 } };
const PAYLOAD_B64 = Buffer.from('POST /x HTTP/1.1\r\n\r\nssn 123-45-6789').toString('base64');

const capture = (callId = 1) => ({ type: 'SONOMOS_CAPTURE', callId, requestB64: PAYLOAD_B64 });

// Let the relay's promise chain (and the config push) settle before asserting.
// A timer tick runs after every queued microtask, however long the chain.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// Objects built inside the vm realm carry that realm's prototypes, so strict
// deep-equal never matches them. Compare structure, which is all that crosses
// postMessage anyway.
const plain = (v) => JSON.parse(JSON.stringify(v));

// `relay(message)` stands in for the service worker: return a promise, return
// something that is not thenable, or throw synchronously.
function makeWorld({ dialect = 'chromium', relay, local = {}, session = {}, managed = null, userAgent = '',
                    consentRecord = { version: 1, granted: true, technical: false },
                    location = { origin: 'https://chat.openai.com', href: 'https://chat.openai.com/' },
                    documentOrigin = null, extensionId = undefined, autoBind = true, document = undefined } = {}) {
  const posted = [];       // everything the content script sent the shim over the port
  const listeners = [];    // its window message listeners (there should be none)
  const windowPosts = [];  // everything it posted to `window`: only the port offers
  const offers = [];       // the ports it offered
  let shimEnd = null;      // the shim's end of the adopted port, once bound
  const relayed = [];      // everything it handed the service worker
  const runtimeListeners = []; // its runtime.onMessage listeners (the worker's tab sweep ping)
  const logs = [];
  const answer = relay || (async () => VERDICT);

  const record = (level) => (...args) => { logs.push({ level, line: args.join(' ') }); };

  // The storage half, reached through whichever namespace the script picks.
  const stored = { ...local, dataSharingConsent: consentRecord };
  let storageChanged;
  const storage = {
    local: { get: async () => stored },
    session: { get: async (key) => (typeof key === 'string' ? { [key]: session[key] } : { ...session }) },
    // storage.managed throws when no policy is configured — the common case on
    // a personal install, and it must never change behaviour.
    managed: { get: async () => { if (managed === null) throw new Error('no managed schema'); return managed; } },
    onChanged: { addListener: fn => { storageChanged = fn; } }
  };

  // Chromium: callback-only messaging, failures surface through lastError, and
  // a torn-down context throws out of sendMessage itself.
  const chromeNs = {
    runtime: {
      id: extensionId,
      lastError: null,
      onMessage: { addListener: (fn) => { runtimeListeners.push(fn); } },
      getURL: (path) => `chrome-extension://abcdefghijklmnop/${path}`,
      sendMessage(message, callback) {
        relayed.push(message);
        const out = answer(message);   // may throw, as an invalidated context does
        Promise.resolve(out).then(
          (v) => { chromeNs.runtime.lastError = null; callback(v); },
          (e) => {
            chromeNs.runtime.lastError = { message: e?.message || String(e) };
            callback(undefined);
            chromeNs.runtime.lastError = null;
          }
        );
      }
    },
    storage
  };

  // Firefox: `browser` returns a promise and is strict about its signature —
  // the second parameter is the *options* object, so a callback passed there is
  // a type error, not a fallback.
  const browserNs = {
    runtime: {
      id: extensionId,
      lastError: null,
      onMessage: { addListener: (fn) => { runtimeListeners.push(fn); } },
      getURL: (path) => `moz-extension://0e2b6c1a-uuid/${path}`,
      sendMessage(message, options) {
        if (options !== undefined) throw new TypeError('Incorrect argument types for runtime.sendMessage');
        relayed.push(message);
        return answer(message);
      }
    },
    storage
  };

  // Firefox's Chrome-compat namespace: present, and useless for both jobs.
  // Anything the script routes through here is a bug that reaches users.
  const geckoCompatChrome = {
    runtime: { lastError: null, sendMessage() { return undefined; } },
    storage: {
      local: { get: () => undefined },
      managed: { get: () => undefined },
      onChanged: { addListener: () => {} }
    }
  };

  // Chrome 153+: a promise-based `browser` alongside `chrome`, both Chromium.
  // `browser` is picked for messaging, exactly as on Firefox, so the relay is
  // the promise path — but the extension URL is chrome-extension:.
  const chromeBrowserNs = { ...browserNs, runtime: { ...browserNs.runtime, getURL: chromeNs.runtime.getURL } };

  const namespace = dialect === 'firefox'
    ? { browser: browserNs, chrome: geckoCompatChrome }
    : dialect === 'chrome-with-browser'
      ? { browser: chromeBrowserNs, chrome: chromeNs }
      : { chrome: chromeNs };

  // What the browser does with postMessage's second argument, which this
  // harness used to record and ignore. A targetOrigin that does not parse
  // THROWS (the string 'null', which is what `location.origin` reads in an
  // opaque-origin frame), and one that parses but names an origin the
  // receiving DOCUMENT does not have is silently dropped. Either way the shim
  // is left holding a request nobody will ever answer, so `posted` records
  // only what actually arrives.
  const docOrigin = documentOrigin ?? location.origin;
  const deliverable = (targetOrigin) => {
    if (targetOrigin === '*') return true;
    let named;
    try {
      named = new URL(String(targetOrigin)).origin;
    } catch {
      const err = new Error(`Failed to execute 'postMessage': Invalid target origin '${targetOrigin}'`);
      err.name = 'SyntaxError';
      throw err;
    }
    // An opaque document origin is same origin with nothing, itself included.
    return docOrigin !== 'null' && named === docOrigin;
  };

  const sandbox = {
    location,
    document,
    navigator: { userAgent },
    console: { log: record('log'), warn: record('warn'), debug: record('debug'), error: record('error') },
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    // The shim's side of the handshake: take the offered port, and (unless a
    // test is driving the handshake itself) answer SONOMOS_BOUND on it.
    postMessage: (data, targetOrigin, transfer) => {
      if (!deliverable(targetOrigin)) return;
      windowPosts.push({ data, targetOrigin, transfer });
      if (data && data.type === 'SONOMOS_PORT_OFFER' && transfer && transfer[0]) {
        offers.push(transfer[0]);
        if (autoBind && shimEnd === null) bind(transfer[0]);
      }
    },
    MessageChannel: class { constructor() { [this.port1, this.port2] = MessagePort.pair(); this.port1.receiveIn((v) => cloneIntoRealm(sandbox, v)); } },
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    ...namespace
  };
  function bind(port) {
    shimEnd = port;
    port.onmessage = (event) => { posted.push({ data: event.data, targetOrigin: undefined }); };
    port.postMessage({ type: 'SONOMOS_BOUND' });
  }
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const innerWindow = vm.runInContext('window', sandbox);
  for (const { path, source } of isolatedScripts) {
    vm.runInContext(source, sandbox, { filename: path });
  }

  // Send a message INTO the isolated world the way the MAIN-world shim does:
  // on the private port.
  const fromPage = (data) => { shimEnd.postMessage(data); };
  // What a PAGE can do: post to `window`. The content script has no listener
  // there, so this reaches nothing.
  const fromWindow = (data, source = innerWindow) => {
    for (const fn of listeners) fn({ source, data });
  };
  const verdicts = () => posted.filter((p) => p.data?.type === 'SONOMOS_VERDICT');
  const configs = () => posted.filter((p) => p.data?.type === 'SONOMOS_CONFIG');
  const warning = (reason) => logs.find((l) => l.line.includes(`reason=${reason}`));
  const changeConsent = (record) => {
    stored.dataSharingConsent = record;
    storageChanged({ dataSharingConsent: { newValue: record } }, 'local');
  };
  // What the worker's tab sweep does: a message to this frame from the
  // extension. `replies` is every response a listener gave.
  const fromWorker = (message, sender = { id: extensionId }) => {
    const replies = [];
    for (const fn of runtimeListeners) fn(message, sender, (r) => replies.push(plain(r)));
    return replies;
  };
  return { sandbox, posted, relayed, logs, fromPage, fromWindow, fromWorker, verdicts, configs, warning, innerWindow, changeConsent, runtimeListeners,
    windowListeners: listeners, windowPosts, offers, bind, shimEnd: () => shimEnd };
}

for (const dialect of ['chromium', 'firefox']) {
  // ── the relay ────────────────────────────────────────────────────

  test(`content-script (${dialect}): a valid capture is relayed once and its verdict returned under the same callId`, async () => {
    const world = makeWorld({ dialect });

    await settle();

    world.fromPage(capture(7));
    await settle();

    // Exactly once: a dialect probe that retried would relay the same held
    // request twice.
    assert.equal(world.relayed.length, 1);
    assert.deepEqual(plain(world.relayed[0]), { type: 'capture', requestB64: PAYLOAD_B64 });

    const answers = world.verdicts();
    assert.equal(answers.length, 1);
    assert.equal(answers[0].data.callId, 7, 'a verdict for the wrong call is a verdict for nobody');
    assert.equal(answers[0].data.verdict, VERDICT);
  });

  test(`content-script (${dialect}): a rejected relay answers null and names the hop`, async () => {
    // "Extension context invalidated" after a reload, or "Could not establish
    // connection" while the worker restarts. Both must block the send.
    const world = makeWorld({ dialect, relay: async () => { throw new Error('Could not establish connection'); } });

    await settle();

    world.fromPage(capture(3));
    await settle();

    const answers = world.verdicts();
    assert.equal(answers.length, 1, 'a held request must never be left without an answer');
    assert.equal(answers[0].data.verdict, null);
    assert.equal(answers[0].data.callId, 3);
    const warn = world.warning('relay-rejected');
    assert.ok(warn, 'the failing hop must name itself');
    assert.equal(warn.level, 'warn');
    assert.match(warn.line, /via=content-script action=block/);
  });

  test(`content-script (${dialect}): an undefined verdict is normalised to null, never to a send`, async () => {
    // The service worker answering with nothing must fail closed, not fall
    // through to the shim's "no verdict object" path with an undefined.
    const world = makeWorld({ dialect, relay: async () => undefined });

    await settle();

    world.fromPage(capture());
    await settle();

    assert.equal(world.verdicts()[0].data.verdict, null);
  });

  test(`content-script (${dialect}): no diagnostic ever carries the payload`, async () => {
    const world = makeWorld({ dialect, relay: async () => { throw new Error('boom'); } });

    await settle();

    world.fromPage(capture());
    await settle();

    const all = world.logs.map((l) => l.line).join('\n');
    assert.ok(all.length > 0, 'there must be something to check');
    assert.doesNotMatch(all, /123-45-6789/, 'the request body must never reach the console');
    assert.doesNotMatch(all, new RegExp(PAYLOAD_B64.slice(0, 16)), 'nor the base64 of it');
  });

  // ── settings → the page world ────────────────────────────────────

  test(`content-script (${dialect}): only the shim settings cross into the page world`, async () => {
    const world = makeWorld({
      dialect,
      local: {
        settings: {
          debugLogging: true,
          enforceTimeoutMs: 9000,
          // Nothing else about the user's configuration may cross the seam.
          lockedSettings: ['heartbeatSeconds'],
          allowedProviders: ['openai'],
          heartbeatSeconds: 30
        }
      }
    });
    await settle();

    const pushed = world.configs();
    assert.ok(pushed.length >= 1, 'the shim is pushed its config at document_start');
    assert.deepEqual(
      Object.keys(pushed[0].data.config).sort(),
      ['allowedProviders', 'dataSharingAllowed', 'debugLogging', 'enforceTimeoutMs', 'failOpenActive', 'failOpenUntilMs', 'highlight', 'lockeNotSetUp'],
      'only shim settings, the (always explicit) consent boolean, the highlighting switch and the not-set-up boolean cross; private preferences stay isolated'
    );
    assert.equal(pushed[0].data.config.lockeNotSetUp, false, 'absent flag reads false: screen as usual');
    assert.equal(pushed[0].data.config.enforceTimeoutMs, 9000);
    // The policy is one of the three now, and it crosses with the value an
    // admin (or the user) actually set, not a placeholder.
    assert.deepEqual(pushed[0].data.config.allowedProviders, ['openai']);
  });

  test(`content-script (${dialect}): the worker's not-set-up flag reaches the shim, and only a real true counts`, async () => {
    for (const [stored, expected] of [[true, true], [false, false], ['true', false], [1, false]]) {
      const world = makeWorld({ dialect, local: { lockeNotSetUp: stored } });
      await settle();
      const pushed = world.configs();
      assert.equal(pushed.at(-1).data.config.lockeNotSetUp, expected, `stored ${JSON.stringify(stored)}`);
    }
  });

  test(`content-script (${dialect}): any IT policy turns the not-set-up pass-through off (Codex P2)`, async () => {
    const world = makeWorld({ dialect, local: { lockeNotSetUp: true }, managed: { enforceTimeoutMs: 20000 } });
    await settle();
    assert.equal(world.configs().at(-1).data.config.lockeNotSetUp, false);
    const unmanaged = makeWorld({ dialect, local: { lockeNotSetUp: true }, managed: null });
    await settle();
    assert.equal(unmanaged.configs().at(-1).data.config.lockeNotSetUp, true, 'no policy: the worker flag stands');
  });

  test(`content-script (${dialect}): an admin policy beats the local value`, async () => {
    const world = makeWorld({
      dialect,
      local: { settings: { enforceTimeoutMs: 9000, debugLogging: true } },
      managed: { enforceTimeoutMs: 20000 }
    });
    await settle();

    const config = world.configs()[0].data.config;
    assert.equal(config.enforceTimeoutMs, 20000, 'DEFAULTS < local < managed');
    assert.equal(config.debugLogging, true, 'and a policy silent on a key leaves it alone');
  });

  test(`content-script (${dialect}): no policy configured is not a failure`, async () => {
    // storage.managed throws on an unmanaged profile. A policy lookup must never
    // be the thing that changes behaviour.
    const world = makeWorld({ dialect, local: {}, managed: null });
    await settle();

    const config = world.configs()[0].data.config;
    assert.equal(config.enforceTimeoutMs, 200000, 'the shim default holds');
    assert.equal(config.debugLogging, false);
  });
}

// ── the trust test ─────────────────────────────────────────────────

test('content-script: a capture posted to the window — by the page or a frame — is ignored', async () => {
  const world = makeWorld();
  // A page (or an embedded frame) posting into the document. If this were
  // relayed, the page could push captures through our chain and read the
  // verdict, and a frame we do not cover could do the same.
  await settle();
  world.fromWindow(capture());
  world.fromWindow(capture(), { notThisWindow: true });
  await settle();

  assert.equal(world.windowListeners.length, 0, 'the content script listens to nothing on window');
  assert.deepEqual(world.relayed, [], 'nothing may reach the service worker');
  assert.deepEqual(world.verdicts(), [], 'and nothing may be answered');
});

test('content-script: a malformed capture is ignored, not answered', async () => {
  const world = makeWorld();
  for (const bad of [
    null,
    { type: 'SOMETHING_ELSE', callId: 1, requestB64: 'x' },
    { type: 'SONOMOS_CAPTURE', callId: '1', requestB64: 'x' },   // callId must be a number
    { type: 'SONOMOS_CAPTURE', callId: 1 },                      // no payload
    { type: 'SONOMOS_CAPTURE', callId: 1, requestB64: 42 }
  ]) {
    await settle();
    world.fromPage(bad);
  }
  await settle();

  assert.deepEqual(world.relayed, []);
  assert.deepEqual(world.verdicts(), []);
});

test('content-script: the verdict and the config reach an opaque-origin frame', async () => {
  // Both posts used to name `location.origin`, which in an `about:blank`,
  // `about:srcdoc`, `data:` or sandboxed frame — every frame the manifest's
  // `match_about_blank` / `match_origin_as_fallback` keys opt us into — is the
  // string 'null': truthy, so the `|| '*'` fallback never fired, and not a
  // parseable URL, so postMessage threw. The verdict never left this world and
  // the shim blocked the page's request as `verdict-channel-failed`, telling
  // the user to reload a frame whose origin is opaque by construction.
  //
  // Naming no origin is the fix and it gives nothing away: the target is this
  // very window, the listener already rejects any `event.source` that is not
  // it, and targetOrigin filters by the receiving document's origin — never by
  // listener — so the page could read both posts whatever we passed.
  const world = makeWorld({
    location: { origin: 'null', href: 'about:srcdoc' },
    documentOrigin: 'null'
  });

  await settle();

  world.fromPage(capture());
  await settle();

  assert.equal(world.verdicts().length, 1, 'the held request gets its answer');
  assert.deepEqual(plain(world.verdicts()[0].data.verdict), VERDICT);
  assert.equal(world.configs().length, 1, 'and the shim still gets its settings');
});

// ── the two failures only the promise dialect can produce ──────────
//
// On Chromium the relay is callback-driven, so it always hands back a promise
// and both of these land in `relay-rejected` instead. On Firefox the namespace
// answers directly, and either way the send must still be blocked.

test('content-script (firefox): a relay that hands back no promise answers null', async () => {
  // MV3 and browser.* both document sendMessage as promise-returning. If it is
  // not, we treat the channel as unreachable rather than guessing what came
  // back — the trap the Chrome-compat namespace sets on Firefox.
  const world = makeWorld({ dialect: 'firefox', relay: () => ({ ok: true, receipt: { decision: 'allow' } }) });

  await settle();

  world.fromPage(capture());
  await settle();

  assert.equal(world.verdicts()[0].data.verdict, null,
    'a non-promise reply must not be mistaken for a verdict');
  assert.equal(world.warning('relay-no-promise')?.level, 'warn');
});

test('content-script (firefox): a relay that throws synchronously answers null', async () => {
  // Deliberately NOT an invalidated-context message: that one now carries a
  // reason (see the dead-channel cases below), and this test is here for
  // everything else — an API that is not behaving as documented at all. The
  // unattributed null is the answer for a cause we cannot name.
  const world = makeWorld({ dialect: 'firefox', relay: () => { throw new TypeError('sendMessage is not a function'); } });

  await settle();

  world.fromPage(capture());
  await settle();

  assert.equal(world.verdicts()[0].data.verdict, null);
  assert.equal(world.warning('relay-threw')?.level, 'warn');
});

test('content-script (chromium): a sendMessage that throws is a rejected relay, not an unanswered one', async () => {
  // chrome.runtime.sendMessage throws outright on a torn-down context. The
  // callback never runs, so the wrapper's own try/catch is what keeps the held
  // request from hanging forever. Same note as above on the message: an
  // unrecognised one must still be answered, and answered with a block.
  const world = makeWorld({ dialect: 'chromium', relay: () => { throw new Error('port closed before a response was received'); } });

  await settle();

  world.fromPage(capture(9));
  await settle();

  const answers = world.verdicts();
  assert.equal(answers.length, 1);
  assert.equal(answers[0].data.verdict, null);
  assert.equal(answers[0].data.callId, 9);
  assert.ok(world.warning('relay-rejected'), 'the block must still name its hop');
});

// ── the dead channel: a correct block that read as a broken product ──
//
// Reloading, updating or re-enabling the extension orphans every content
// script already injected into an open tab. This script keeps running; its
// `runtime` port belongs to an extension generation that is gone. So every
// later relay fails and every in-scope request in that tab blocks — for the
// life of the tab, until the page is reloaded.
//
// That was already true and already correct. What was missing is that nothing
// said so: the block was the same generic "the extension restarted, try
// again" a sleeping service worker produces, whose advice does not work here
// and whose absence of a cause made a healthy install look broken. The user's
// own next moves — retry, restart the desktop app, reinstall the extension —
// range from useless to actively worse, since a reinstall orphans more tabs.
//
// So this cause is told apart from the others and handed to the shim with a
// reason, and the tests below pin both halves of that: it must be a BLOCK
// (the fail-closed posture is not what is being changed), and it must be the
// attributed one.

const DEAD_CHANNEL_CODE = 'extension-reloaded';

for (const [dialect, message] of [
  // The spellings the two engines actually produce for an orphaned context.
  ['chromium', 'Extension context invalidated.'],
  ['firefox', 'Extension context invalidated'],
  // Lower-case, and embedded in a longer sentence: the match is on the
  // browser's wording, which is not a contract, so it is deliberately loose.
  ['chromium', 'Uncaught Error: extension context invalidated'],
  ['firefox', 'context invalidated']
]) {
  test(`content-script (${dialect}): "${message}" blocks with a reason, not a bare null`, async () => {
    // Both failure shapes at once: Firefox throws synchronously out of
    // sendMessage on a dead context, Chromium rejects through lastError.
    // Whichever this dialect does, the answer must be the same — otherwise
    // the remedy a user is given depends on their browser.
    const world = makeWorld({ dialect, relay: () => { throw new Error(message); } });

    await settle();

    world.fromPage(capture(4));
    await settle();

    const answers = world.verdicts();
    assert.equal(answers.length, 1, 'a held request must never be left without an answer');
    assert.equal(answers[0].data.callId, 4);

    const verdict = plain(answers[0].data.verdict);
    // FAIL CLOSED, still. `ok: false` is the service worker's own
    // relay-failure shape, which the shim routes through RELAY_BLOCK_REASON —
    // a table whose every entry blocks. Anything truthy on `ok` here would
    // SEND an unscreened body, which is the one outcome this must never buy.
    assert.equal(verdict.ok, false, 'the attributed answer must still be a failure');
    assert.notEqual(verdict.ok, true);
    assert.equal(verdict.code, DEAD_CHANNEL_CODE);
    assert.ok(!('receipt' in verdict), 'there is no receipt — nothing was screened');

    // Our own fixed text, never the browser's. The error message is not
    // page content, but it is also not ours to forward, and the block copy
    // the user reads comes from content/shim.js either way.
    assert.ok(!verdict.message.includes('Uncaught'), verdict.message);
    assert.match(verdict.message, /reloaded, updated or re-enabled/);

    // The console line names the same cause the page will be told, so the two
    // halves of the chain can be grepped together.
    const warn = world.warning(DEAD_CHANNEL_CODE);
    assert.ok(warn, 'the block must name the cause it attributed');
    assert.equal(warn.level, 'warn');
    assert.match(warn.line, /via=content-script action=block/);
  });
}

test('content-script: a relay failure we cannot attribute stays an unattributed block', async () => {
  // The guard on the whole idea. "Could not establish connection. Receiving
  // end does not exist" is an evicted MV3 service worker, which the next send
  // wakes — telling that user to reload the page would be wrong advice
  // dressed as a diagnosis, and telling them the extension was reloaded when
  // it was not is worse than telling them nothing.
  for (const dialect of ['chromium', 'firefox']) {
    const world = makeWorld({
      dialect,
      relay: async () => { throw new Error('Could not establish connection. Receiving end does not exist.'); }
    });

    await settle();

    world.fromPage(capture(5));
    await settle();

    assert.equal(world.verdicts()[0].data.verdict, null, dialect);
    assert.ok(world.warning('relay-rejected'), dialect);
    assert.equal(world.warning(DEAD_CHANNEL_CODE), undefined,
      `${dialect}: a sleeping worker must not be reported as a reloaded extension`);
  }
});

// ── the desktop app's disable set ──────────────────────────────────
//
// Not a setting: the service worker writes it from the native host's status
// reply and nothing here may edit it, so it is read from storage.local
// directly rather than merged through the DEFAULTS < local < managed
// precedence the shim's own knobs use.

for (const dialect of ['chromium', 'firefox']) {
  test(`content-script (${dialect}): the stored disable set is pushed to the shim`, async () => {
    // Stored shape is `{ hosts, ignoredCount }` — the worker keeps the count
    // alongside for the ack; only the hosts reach the shim.
    const world = makeWorld({ dialect, local: { disabledWebHosts: { hosts: ['chatgpt.com', 'perplexity.ai'], ignoredCount: 1 } } });
    await settle();

    const config = world.configs().at(-1)?.data?.config;
    assert.deepEqual(plain(config?.disabledWebHosts), ['chatgpt.com', 'perplexity.ai']);
    assert.equal('ignoredCount' in plain(config), false, 'the ack count is not the shim\'s business');
  });

  test(`content-script (${dialect}): nothing stored pushes no key, rather than an empty set`, async () => {
    const world = makeWorld({ dialect, local: {} });
    await settle();

    const config = world.configs().at(-1)?.data?.config;
    assert.equal('disabledWebHosts' in plain(config), false,
      'an absent key leaves the shim on its applied set; an empty one would re-scope a disabled surface');
  });

  test(`content-script (${dialect}): an admin policy cannot forge a disable set`, async () => {
    // storage.managed drives the shim's knobs, but not this: it is the desktop
    // app's state, and a policy that could switch screening off for a host
    // would be an admin-writable hole in what the extension screens.
    const world = makeWorld({ dialect, local: {}, managed: { disabledWebHosts: { hosts: ['chatgpt.com'], ignoredCount: 0 } } });
    await settle();

    const config = world.configs().at(-1)?.data?.config;
    assert.equal('disabledWebHosts' in plain(config), false);
  });
}

// ── the captured surface's identity ─────────────────────────────────────
//
// The shim resolves the catalog id and this hop only carries it. Without it
// the desktop app cannot say WHERE PII was caught, and every browser capture
// renders as "unknown".

test('content-script: the shim\'s provider claim is relayed to the worker', async () => {
  const world = makeWorld({});

  await settle();

  world.fromPage({ ...capture(11), provider: 'google' });
  await settle();

  assert.equal(world.relayed.length, 1);
  assert.deepEqual(plain(world.relayed[0]), {
    type: 'capture',
    requestB64: PAYLOAD_B64,
    provider: 'google'
  });
});

// Omitted rather than nulled: an unattributed capture is the exact message
// this hop sent before the field existed.
test('content-script: a capture with no provider relays no provider key', async () => {
  const world = makeWorld({});

  await settle();

  world.fromPage(capture(12));
  await settle();

  assert.deepEqual(plain(world.relayed[0]), { type: 'capture', requestB64: PAYLOAD_B64 });
});

// A page can post anything into this listener. A non-string claim is dropped
// rather than forwarded — the shape that reaches the worker stays the shim's.
test('content-script: a malformed provider claim is dropped, not relayed', async () => {
  const world = makeWorld({});

  for (const junk of [{ evil: true }, 42, '', null]) {
    world.relayed.length = 0;
    await settle();
    world.fromPage({ ...capture(13), provider: junk });
    await settle();
    assert.deepEqual(
      plain(world.relayed[0]),
      { type: 'capture', requestB64: PAYLOAD_B64 },
      `provider ${JSON.stringify(junk)} must not reach the worker`
    );
  }
});

// ── the coverage hint (the discovery gate) ──────────────────────────────
//
// The shim says how much of the capture decision the catalog already made;
// the guard screens `capture_path` regardless and classifies the rest. Only
// the three known words cross this hop — anything else is dropped, and an
// absent hint is read downstream as "screen regardless".

test('content-script: a known coverage word is relayed to the worker', async () => {
  const world = makeWorld({});
  for (const [i, coverage] of ['capture_path', 'catalog_host', 'open_web'].entries()) {
    world.relayed.length = 0;
    world.fromPage({ ...capture(20 + i), coverage });
    await settle();
    assert.deepEqual(plain(world.relayed[0]), { type: 'capture', requestB64: PAYLOAD_B64, coverage });
  }
});

test('content-script: an unknown coverage word is dropped, not relayed', async () => {
  const world = makeWorld({});
  for (const junk of ['everything', 'CAPTURE_PATH', { evil: true }, 42, '', null]) {
    world.relayed.length = 0;
    world.fromPage({ ...capture(30), coverage: junk });
    await settle();
    assert.deepEqual(plain(world.relayed[0]), { type: 'capture', requestB64: PAYLOAD_B64 },
      `coverage ${JSON.stringify(junk)} must not reach the worker`);
  }
});

for (const dialect of ['chromium', 'firefox']) {
  test(`content-script (${dialect}): unknown provider content never crosses the relay boundary`, async () => {
    const world = makeWorld({ dialect });
    const claims = ['synthetic@example.invalid', 'google\nsynthetic-secret', '未知の秘密', 'future-provider', 'Google'];
    for (const [index, provider] of claims.entries()) {
      await settle();
      world.fromPage({ ...capture(index + 20), provider });
      await settle();
      assert.deepEqual(plain(world.relayed[index]), {
        type: 'capture', requestB64: PAYLOAD_B64
      }, 'rejecting metadata must preserve the request to screen');
      assert.equal(world.verdicts()[index].data.verdict, VERDICT,
        'an unknown label must neither bypass screening nor discard its verdict');
      assert.ok(!JSON.stringify(world.logs).includes(provider), 'provider content must not be logged');
    }
  });

  test(`content-script (${dialect}): canonical identities for aliased and split hosts keep their labels`, async () => {
    const world = makeWorld({ dialect });
    for (const [index, provider] of ['openai', 'anthropic', 'duckduckgo', 'kagi', 'search'].entries()) {
      await settle();
      world.fromPage({ ...capture(index + 40), provider });
      await settle();
      assert.equal(world.relayed[index].provider, provider);
      assert.equal(world.relayed[index].requestB64, PAYLOAD_B64);
    }
  });
}

test('content consent gate starts closed, rejects forged captures, resumes and revokes without tab reload', async () => {
  const world = makeWorld({ dialect: 'firefox', consentRecord: null });
  world.fromPage(capture());
  await settle();
  assert.equal(world.relayed.length, 0);
  assert.equal(world.verdicts().at(-1).data.verdict.code, 'data-consent-required');
  assert.equal(world.configs().at(-1).data.config.dataSharingAllowed, false);
  world.changeConsent({ version: 1, granted: true, technical: false });
  await settle();
  world.fromPage(capture(2));
  await settle();
  assert.equal(world.relayed.length, 1);
  assert.equal(world.configs().at(-1).data.config.dataSharingAllowed, true);
  world.changeConsent({ version: 1, granted: false, technical: false });
  world.fromPage(capture(3)); // before the asynchronous config reread
  await settle();
  assert.equal(world.relayed.length, 1);
  assert.equal(world.verdicts().at(-1).data.verdict.code, 'data-consent-required');
});

// Chrome 153 exposes `browser.runtime` too. Reading that as "Firefox" left
// Chrome stuck in consent-required with every in-scope prompt blocked.
test('content consent: Chrome with a `browser` namespace needs no consent', async () => {
  const world = makeWorld({ dialect: 'chrome-with-browser', consentRecord: null,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36' });
  await settle();
  world.fromPage(capture());
  await settle();
  assert.equal(world.relayed.length, 1);
  assert.notEqual(world.configs().at(-1)?.data.config.dataSharingAllowed, false);
});

const EDGE_ADDONS_ID = 'lfmmhkkghindbnphkkfbhiinnanmmgjo';
const CHROME_STORE_ID = 'jkpchenllbgfknebokdncegdddknnbpp';
const EDGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0';

test('content consent: the Edge Add-ons copy still needs consent, whatever namespace it exposes', async () => {
  const world = makeWorld({ dialect: 'chrome-with-browser', consentRecord: null, extensionId: EDGE_ADDONS_ID,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0' });
  world.fromPage(capture());
  await settle();
  assert.equal(world.relayed.length, 0);
  assert.equal(world.verdicts().at(-1).data.verdict.code, 'data-consent-required');
});

test('content consent version cannot be bypassed by managed settings', async () => {
  const world = makeWorld({ dialect: 'firefox', consentRecord: { version: 0, granted: true }, managed: { dataSharingAllowed: true, dataSharingConsent: { version: 1, granted: true } } });
  await settle();
  world.fromPage(capture());
  await settle();
  assert.equal(world.relayed.length, 0);
  assert.equal(world.configs().at(-1).data.config.dataSharingAllowed, false);
});

// ── org-granted consent through the content-script hop ──────────────────────
//
// The consent record lives in storage.local, but an org grant lives only in
// storage.managed and leaves no local record. The page-side gate must honour it
// or every screened request is answered data-consent-required.

const FIREFOX_ORG = { dialect: 'firefox', consentRecord: null };
for (const [name, managed, allowed] of [
  ['true', { orgDataConsent: true }, true],
  ['DWORD 1', { orgDataConsent: 1 }, true],
  ['with a matching version', { orgDataConsent: true, orgDataConsentVersion: 1 }, true],
  ['false', { orgDataConsent: false }, false],
  ['string "true"', { orgDataConsent: 'true' }, false],
  ['number 2', { orgDataConsent: 2 }, false],
  ['too-old version', { orgDataConsent: true, orgDataConsentVersion: 0 }, false],
  ['absent', {}, false],
  ['no policy at all (managed.get throws)', null, false]
]) {
  test(`content consent (firefox): managed orgDataConsent ${name} ${allowed ? 'is relayed' : 'stays blocked'}`, async () => {
    const world = makeWorld({ ...FIREFOX_ORG, managed });
    await settle();
    world.fromPage(capture());
    await settle();
    assert.equal(world.relayed.length, allowed ? 1 : 0);
    assert.equal(world.configs().at(-1).data.config.dataSharingAllowed, allowed);
    if (!allowed) assert.equal(world.verdicts().at(-1).data.verdict.code, 'data-consent-required');
  });
}

test('content consent: a local pause does not override an org grant, and a local record cannot fake one', async () => {
  const paused = makeWorld({ dialect: 'firefox', consentRecord: { version: 1, granted: false }, managed: { orgDataConsent: true } });
  await settle();
  paused.fromPage(capture());
  await settle();
  assert.equal(paused.relayed.length, 1);
  const faked = makeWorld({ dialect: 'firefox', consentRecord: null, local: { orgDataConsent: true, settings: { orgDataConsent: true } }, managed: {} });
  await settle();
  faked.fromPage(capture());
  await settle();
  assert.equal(faked.relayed.length, 0);
});

test('content consent: the Chrome Web Store copy running in Edge needs no consent and screens normally', async () => {
  for (const extensionId of [CHROME_STORE_ID, 'abcdefghijklmnopabcdefghijklmnop', undefined]) {
    const world = makeWorld({ dialect: 'chrome-with-browser', consentRecord: null, extensionId, userAgent: EDGE_UA });
    await settle();
    world.fromPage(capture());
    await settle();
    assert.equal(world.relayed.length, 1, String(extensionId));
    assert.notEqual(world.configs().at(-1)?.data.config.dataSharingAllowed, false);
  }
});

test('content consent: Edge and Chrome never take the org path', async () => {
  const edge = makeWorld({ dialect: 'chrome-with-browser', consentRecord: null, managed: { orgDataConsent: true }, extensionId: EDGE_ADDONS_ID,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36 Edg/153.0.0.0' });
  await settle();
  edge.fromPage(capture());
  await settle();
  assert.equal(edge.relayed.length, 0, 'Edge keeps the click flow');
  assert.equal(edge.verdicts().at(-1).data.verdict.code, 'data-consent-required');
  const chrome = makeWorld({ dialect: 'chromium', consentRecord: null, managed: { orgDataConsent: false } });
  await settle();
  chrome.fromPage(capture());
  await settle();
  assert.equal(chrome.relayed.length, 1, 'Chrome never needed consent');
});

for (const dialect of ['chromium', 'firefox']) {
  test(`content-script (${dialect}): the highlighting switch is on unless the desktop app said off`, async () => {
    for (const [local, expected] of [[{}, true], [{ highlight: true }, true], [{ highlight: false }, false]]) {
      const world = makeWorld({ dialect, local });
      await settle();
      assert.equal(plain(world.configs().at(-1).data.config).highlight, expected, JSON.stringify(local));
    }
  });
}

// ── the desktop app's fail-open window ─────────────────────────────
//
// Desktop-owned, read from storage.session. Active only while the stored
// window is on AND unexpired; anything else pushes closed.

for (const dialect of ['chromium', 'firefox']) {
  test(`content-script (${dialect}): the fail-open window crosses only while active and unexpired`, async () => {
    const until = Date.now() + 60_000;
    const cases = [
      [{ failOpenWindow: { failOpen: true, untilMs: until } }, true],
      [{ failOpenWindow: { failOpen: true, untilMs: Date.now() - 1 } }, false],
      [{ failOpenWindow: { failOpen: false, untilMs: until } }, false],
      [{ failOpenWindow: { failOpen: true, untilMs: null } }, false],
      [{}, false]
    ];
    for (const [session, expected] of cases) {
      const world = makeWorld({ dialect, session });
      await settle();
      const config = plain(world.configs().at(-1).data.config);
      assert.equal(config.failOpenActive, expected, JSON.stringify(session));
      assert.equal(config.failOpenUntilMs, expected ? until : 0);
    }
  });
}

// ── the tab sweep ping (R14-1) ─────────────────────────────────────
//
// The service worker asks the top frame of every open tab "is the page script
// of this extension, from this run, alive here?" (shared/tab-sweep.js). A tab
// that does not answer is reloaded. Only the extension itself can ask, the
// answer is the run id it came with and nothing else, and a page cannot ask.

for (const dialect of ['chromium', 'firefox']) {
  test(`content-script (${dialect}): the sweep ping is answered with the same run id and nothing else`, () => {
    const world = makeWorld({ dialect, extensionId: 'locke-id' });
    assert.equal(world.runtimeListeners.length, 1);
    assert.deepEqual(world.fromWorker({ type: 'liveTabPing', run: 'abc123def456' }, { id: 'locke-id' }), [{ ok: true, run: 'abc123def456' }]);
  });

  test(`content-script (${dialect}): the sweep ping is ignored from any other sender, with a bad run id, or of another kind`, () => {
    const world = makeWorld({ dialect, extensionId: 'locke-id' });
    const none = (message, sender) => assert.deepEqual(world.fromWorker(message, sender), [], JSON.stringify([message, sender]));
    none({ type: 'liveTabPing', run: 'abc' }, { id: 'another-extension' });
    none({ type: 'liveTabPing', run: 'abc' }, {});
    none({ type: 'liveTabPing', run: 'abc' }, null);
    none({ type: 'liveTabPing', run: '' }, { id: 'locke-id' });
    none({ type: 'liveTabPing', run: 'x'.repeat(65) }, { id: 'locke-id' });
    none({ type: 'liveTabPing', run: 12 }, { id: 'locke-id' });
    none({ type: 'liveTabPing' }, { id: 'locke-id' });
    none({ type: 'capture', run: 'abc' }, { id: 'locke-id' });
    none(null, { id: 'locke-id' });
    none('liveTabPing', { id: 'locke-id' });
  });

  test(`content-script (${dialect}): a page cannot ask the ping or hear the answer: nothing listens on window`, () => {
    const world = makeWorld({ dialect, extensionId: 'locke-id' });
    world.fromWindow({ type: 'liveTabPing', run: 'abc' });
    assert.equal(world.windowListeners.length, 0);
    assert.equal(world.relayed.length, 0);
  });
}

// Google's page writes the question as typed into its own address, and every
// later request would carry that address to Google as its Referer (2026-12-29).
test('on www.google.com, and nowhere else, the page sends Google only its origin as Referer', () => {
  const policyOn = (hostname) => {
    const added = [];
    makeWorld({
      location: { hostname, origin: `https://${hostname}`, href: `https://${hostname}/` },
      document: {
        head: null,
        documentElement: { appendChild: (el) => { added.push(el); } },
        createElement: (tag) => ({ tag })
      }
    });
    return plain(added);
  };
  assert.deepEqual(policyOn('www.google.com'), [{ tag: 'meta', name: 'referrer', content: 'strict-origin' }]);
  for (const host of ['claude.ai', 'mail.google.com', 'www.google.com.example.net']) assert.deepEqual(policyOn(host), []);
});

// ── what the page shows (readPage) ───────────────────────────────────────

const element = ({ text = '', attrs = {}, size = [200, 40], inBox = false } = {}) => ({
  innerText: text,
  content: attrs.content,
  getAttribute: (name) => attrs[name] ?? null,
  getBoundingClientRect: () => ({ width: size[0], height: size[1] }),
  closest: () => (inBox ? {} : null)
});

function pageDocument(title, found) {
  const pick = (selector) => found[selector] || [];
  return {
    readyState: 'loading',
    title,
    addEventListener() {},
    querySelector: (selector) => pick(selector)[0] ?? null,
    querySelectorAll: pick
  };
}

const BOX = 'textarea,[contenteditable="true"],[role=textbox]';
const toolPage = () => pageDocument('Quillmoth 🦋', {
  [BOX]: [element({ text: 'MY TYPED SECRET', attrs: { placeholder: 'Ask me anything...' } })],
  'h1,h2': [
    element({ text: ' What can I help with? ' }),
    element({ text: 'MY TYPED SECRET', inBox: true }),
    element({ text: 'hidden', size: [0, 0] }),
    element({ text: `${'x'.repeat(119)}🦋` })
  ],
  'button,[role=button]': [element({ text: 'Send' })]
});
const toolLocation = { origin: 'https://quillmoth.dev', href: 'https://quillmoth.dev/?q=MY+TYPED+SECRET', hostname: 'quillmoth.dev', pathname: '/' };

test('content-script: a capture off the catalog carries what the page shows, never what was typed', async () => {
  const w = makeWorld({ location: toolLocation, document: toolPage() });
  await settle();
  w.fromPage({ ...capture(), coverage: 'open_web' });
  await settle();
  const { page } = plain(w.relayed[0]);
  assert.equal(page.site, 'quillmoth.dev');
  assert.equal(page.title, 'Quillmoth 🦋');
  assert.deepEqual(page.ph_big, ['Ask me anything...']);
  assert.deepEqual(page.btn, ['Send']);
  assert.equal(page.n_textarea, 1);
  // The last heading is cut through its emoji: no half of it is left, because
  // the desktop app would refuse the whole message.
  assert.deepEqual(page.h, ['What can I help with?', 'x'.repeat(119)]);
  assert.ok(!JSON.stringify(page).includes('SECRET'));
});

test('content-script: a page is sent only off the catalog, and one that cannot be read costs nothing', async () => {
  for (const coverage of ['capture_path', 'catalog_host', undefined]) {
    const w = makeWorld({ location: toolLocation, document: toolPage() });
    await settle();
    w.fromPage({ ...capture(), coverage });
    await settle();
    assert.ok(!('page' in w.relayed[0]), String(coverage));
  }
  const broken = { ...toolPage(), querySelectorAll() { throw new Error('no'); } };
  const w = makeWorld({ location: toolLocation, document: broken });
  await settle();
  w.fromPage({ ...capture(), coverage: 'open_web' });
  await settle();
  assert.equal(w.relayed.length, 1);
  assert.ok(!('page' in w.relayed[0]));
  assert.deepEqual(plain(w.verdicts()[0].data.verdict), VERDICT);
});
