// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Which state the person is told they are in, and the words for it. The words
// are pinned because a popup that is more comfortable than the truth is itself
// the defect.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';

globalThis.chrome ??= { runtime: {} };
const { connectionFor, isDisconnected } = await import('../shared/connection.js');
const { copyFor, sessionFor } = await import('../popup/copy.js');
const { isAppMissing } = await import('../shared/health-client.js');

const NOW = Date.now();
const factsOf = (state) => (copyFor(state).facts ?? []).map((f) => f.text).join(' | ');
const down = { status: 'disconnected', screening: 'unavailable' };
const noHost = { status: 'no-bridge', screening: 'unavailable' };
const up = { status: 'connected', screening: 'unconfirmed' };
const failed = (code) => ({ lastCaptureFailure: { code, at: NOW } });

const STATES = {
  new: { ...noHost, noBridgeKind: 'not-found', notSetUp: true, appMissing: true },
  removed: { ...noHost, noBridgeKind: 'not-found', notSetUp: false, appMissing: true },
  approve: { ...noHost, noBridgeKind: 'forbidden' },
  closed: down,
  stuck: { ...up, screening: 'unavailable' },
  'signed-out': { ...down, ...failed('locke-signed-out') },
  consent: { status: 'unknown', error: 'data-consent-required' },
  update: { ...down, error: 'bridge-protocol-mismatch' },
  extension: { status: 'unknown', error: 'worker-error' }
};

test('connection: every state that is not connected is told apart, and all of them raise the alert', () => {
  for (const [want, state] of Object.entries(STATES)) {
    assert.equal(connectionFor(state), want);
    assert.equal(isDisconnected(want), true, want);
  }
  assert.equal(connectionFor({ ...down, error: 'timeout' }), 'stuck');
  assert.equal(connectionFor({ ...noHost, noBridgeKind: 'not-found' }), 'closed', 'a connector that started and stopped');
});

test('connection: connected, starting and "no answer yet" raise no alert', () => {
  for (const state of [up, { ...up, status: 'warming' }, { ...up, ...failed('sent-unscreened') }, { ...up, ...failed('sent-paused') }]) {
    assert.equal(connectionFor(state), 'connected');
  }
  for (const state of [undefined, null, {}, { status: 'unknown' }]) assert.equal(connectionFor(state), 'checking');
  assert.equal(isDisconnected('connected'), false);
  assert.equal(isDisconnected('checking'), false);
});

test('connection: which browser errors mean the app is not on this computer', () => {
  for (const message of ['Specified native messaging host not found.', 'No such native application ai.sonomos.desktop', 'Failed to start native messaging host.']) {
    assert.equal(isAppMissing(message), true, message);
  }
  for (const message of ['Native host has exited.', 'Access to the specified native messaging host is forbidden.', '', undefined]) {
    assert.equal(isAppMissing(message), false, String(message));
  }
});

test('popup: the first button is the one that fixes it', () => {
  const buttons = (state) => { const c = copyFor(state); return [c.primary.label, c.secondary?.label]; };
  assert.deepEqual(buttons(STATES.new), ['Download Locke', 'Open Locke']);
  assert.deepEqual(buttons(STATES.removed), ['Download Locke', 'Open Locke']);
  assert.deepEqual(buttons(STATES.closed), ['Open Locke', 'Download Locke']);
  assert.deepEqual(buttons(up), ['Open Locke', 'My account']);
  assert.deepEqual(buttons(STATES.consent), ['Review and allow', undefined]);
  assert.deepEqual(buttons({ ...STATES.consent, notSetUp: true }), ['Review and allow', 'Download Locke']);
});

test('popup: a browser that never had Locke hears "not protected"; one that did hears "held"', () => {
  for (const state of [STATES.new, { ...STATES.consent, notSetUp: true }]) {
    assert.equal(factsOf(state), 'This browser isn’t protected', 'nothing is held in this state');
  }
  for (const key of ['removed', 'approve', 'closed', 'stuck', 'consent', 'update']) {
    assert.equal(factsOf(STATES[key]), 'AI messages are held | Some websites may not work', key);
  }
  // Signed out holds AI traffic only.
  assert.equal(factsOf(STATES['signed-out']), 'AI messages are held');
});

test('popup: "Locke is disconnected" is the title once Locke has been here', () => {
  for (const key of ['removed', 'approve', 'closed', 'stuck', 'update', 'extension']) {
    assert.equal(copyFor(STATES[key]).title, 'Locke is disconnected', key);
  }
});

test('popup: no blocks of text: one short line, then facts of a few words', () => {
  const recent = ['bridge-error', 'sent-unscreened', 'sent-paused'].map((code) => [code, { ...up, ...failed(code) }]);
  for (const [key, state] of [...Object.entries(STATES), ['connected', up], ...recent]) {
    const copy = copyFor(state);
    assert.ok(copy.text.length <= 36, `${key}: ${copy.text}`);
    for (const { text } of copy.facts) assert.ok(text.length <= 36, `${key}: ${text}`);
    assert.ok(copy.facts.length <= 2, key);
  }
});

test('popup: connected claims a connection, never protection', () => {
  const copy = copyFor({ ...up, screening: 'available' });
  assert.equal(copy.title, 'Connected to Locke');
  assert.doesNotMatch(`${copy.title} ${copy.text}`, /protect|safe|active/i);
  assert.equal(copy.facts, null);
  assert.deepEqual(copy.session, []);
});

test('popup: a message that was held and one that went out unchecked are opposite sentences', () => {
  assert.match(factsOf({ ...up, ...failed('bridge-error') }), /^Message not sent/);
  assert.match(factsOf({ ...up, ...failed('sent-unscreened') }), /^A message was not fully checked/);
  assert.match(factsOf({ ...up, ...failed('sent-paused') }), /^A message was sent unchecked.*paused/);
  for (const lastCaptureFailure of [null, undefined, {}, 'bridge-error', { code: 'x' }, 42]) {
    assert.equal(factsOf({ ...up, lastCaptureFailure }), 'Reload pages already open');
  }
});

test('popup: the session counts list only what happened, in plain counts', () => {
  assert.deepEqual(sessionFor({}), []);
  assert.deepEqual(sessionFor(null), []);
  const said = (state) => sessionFor(state).map(({ count, label }) => `${count} ${label}`);
  assert.deepEqual(said({ redactedItems: 1 }), ['1 masked']);
  assert.deepEqual(
    said({ blockedSends: 2, redactedItems: 3, uncheckedSends: 1, pausedSends: 4, withheldItems: 1 }),
    ['3 masked', '2 blocked', '1 sent, not fully checked', '4 sent while paused', '1 held back (files)']
  );
});

test('popup: the picture never looks better than the words', () => {
  assert.equal(copyFor(up).sign, 'ok');
  assert.equal(copyFor(null).sign, 'wait');
  for (const [key, state] of Object.entries(STATES)) {
    assert.equal(copyFor(state).sign, key === 'new' || key === 'removed' ? 'none' : 'off', key);
  }
});

test('pages: every one has the shared look', () => {
  for (const name of ['popup/popup.html', 'popup/open.html', 'popup/welcome.html', 'popup/added.html', 'popup/consent.html', 'screen/navigation.html']) {
    const html = readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
    assert.match(html, /shared\/theme\.css/, name);
    assert.match(html, /theme-init\.js/, name);
  }
});

test('popup: no page calls Locke free', () => {
  for (const name of ['popup.html', 'welcome.html', 'consent.html', 'open.html', 'added.html', 'copy.js']) {
    assert.doesNotMatch(readFileSync(new URL(`../popup/${name}`, import.meta.url), 'utf8'), /\bfree\b/i, name);
  }
});

test('popup: each page opens the app and links the fixed downloads page', () => {
  const page = (name) => readFileSync(new URL(`../popup/${name}`, import.meta.url), 'utf8');
  for (const name of ['popup.html', 'welcome.html', 'consent.html', 'open.html']) {
    assert.match(page(name), /href="https:\/\/sonomos\.ai\/downloads\/"/, name);
  }
  for (const name of ['popup.html', 'welcome.html']) assert.match(page(name), /href="open\.html"/, name);
  for (const address of ['support/ticket/', 'support/ticket/?about=missed', 'support/']) assert.ok(page('popup.html').includes(`href="https://sonomos.ai/${address}"`), address);
  for (const name of ['open.html', 'added.html']) assert.match(page(name), /href="sonomos:\/\/open"/, name);
  assert.match(page('popup.html'), /id="statusTitle"[^>]*>Checking…</, 'the placeholder claims nothing');
});
