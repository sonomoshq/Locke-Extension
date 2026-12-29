// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// content/swap-highlight.js is a MAIN-world classic script; load it into a
// bare context and pull the diff it exposes.
async function load() {
  const src = await readFile(new URL('../content/swap-highlight.js', import.meta.url), 'utf8');
  const ctx = { TextDecoder, TextEncoder, setTimeout, performance, URL, URLSearchParams, atob };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}
const bytes = (s) => new TextEncoder().encode(s);

test('JSON bodies diff to {from, to} per changed string leaf', async () => {
  const { __lockeDiffBodies: diff } = await load();
  const before = JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'email jane@acme.io and call Bob Smith now' }] });
  const after = JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'email [Email#a7f2] and call [Name#k3m9] now' }] });
  assert.deepEqual(JSON.parse(JSON.stringify(diff(bytes(before), bytes(after)))), [
    { from: 'jane@acme.io', to: '[Email#a7f2]' },
    { from: 'Bob Smith', to: '[Name#k3m9]' }
  ]);
});

test('identical bodies and unparseable noise produce nothing', async () => {
  const { __lockeDiffBodies: diff } = await load();
  assert.equal(diff(bytes('{"a":"same"}'), bytes('{"a":"same"}')).length, 0);
  assert.equal(diff(null, bytes('x')).length, 0);
});

test('non-JSON bodies fall back to a plain text diff', async () => {
  const { __lockeDiffBodies: diff } = await load();
  const out = diff(bytes('q=hello Bob Smith bye'), bytes('q=hello [Name#k3m9] bye'));
  assert.deepEqual(JSON.parse(JSON.stringify(out)), [{ from: 'Bob Smith', to: '[Name#k3m9]' }]);
});

test('a value repeated in history is reported once', async () => {
  const { __lockeDiffBodies: diff } = await load();
  const before = JSON.stringify({ messages: [{ content: 'hi Bob Smith' }, { content: 'bye Bob Smith' }] });
  const after = JSON.stringify({ messages: [{ content: 'hi [Name#k3m9]' }, { content: 'bye [Name#k3m9]' }] });
  assert.equal(diff(bytes(before), bytes(after)).length, 1);
});

test('the badge reads the type off the placeholder', async () => {
  const { __lockeTypeOf: typeOf } = await load();
  assert.equal(typeOf('[Email#a7f2]'), 'Email');
  assert.equal(typeOf('[PhoneNumber#x1]'), 'Phone Number');
  assert.equal(typeOf('not a token'), null);
});

// Every label is red unless listed yellow, so a new label is never quietly
// under-marked. This pins the red half: a label added to the vocab lands here
// and somebody has to choose. Keep in step with Proxy highlighting/src/severity.rs.
test('severity: what is red, what is yellow, and the more severe value decides', async () => {
  const { __lockeIsYellow: isYellow } = await load();
  const vocab = JSON.parse(await readFile(new URL('../shared/vocab.json', import.meta.url), 'utf8'));
  const labels = [...new Set(vocab.pii_placeholder_labels.map((p) => p[1]))];
  assert.deepEqual(labels.filter((l) => !isYellow(`[${l}#a7f2]`)).sort(), [
    'AWSKey', 'AccountNumber', 'ApiKey', 'AzureKey', 'BearerToken', 'CPTCode', 'CVV', 'Child', 'CreditCard',
    'DEANumber', 'DatabaseURL', 'DateOfBirth', 'DiscordToken', 'DriversLicense', 'EIN', 'ExchangeKey', 'GCPKey',
    'HCPCSCode', 'Health', 'HealthDate', 'HealthPlanID', 'IBAN', 'ICDCode', 'IFSC', 'ITIN', 'JWT',
    'LightningInvoice', 'MedicalRecord', 'NDCCode', 'NHSNumber', 'NINO', 'Passport', 'PrivateKey', 'RoutingNumber',
    'SIN', 'SSN', 'SWIFT', 'Secret', 'SeedPhrase', 'SortCode', 'WalletKey', 'XPub'
  ]);
  assert.equal(isYellow('[Name#k3m9] Doe'), true);
  assert.equal(isYellow('[Name#k3m9], [SSN#ow4z]'), false);
  assert.equal(isYellow('[BrandNew#a7f2]'), false);
  assert.equal(isYellow('[toString#a7f2]'), false);
  assert.equal(isYellow('not a token'), false);
});

test('the highlight timings come from the vendored vocab, and the generated file is current', async () => {
  const vocab = JSON.parse(await readFile(new URL('../shared/vocab.json', import.meta.url), 'utf8'));
  const gen = await readFile(new URL('../content/vocab.generated.js', import.meta.url), 'utf8');
  const ctx = {};
  vm.runInNewContext(gen, { globalThis: ctx });
  assert.deepEqual({ ...ctx.SONOMOS_HIGHLIGHT_MS }, vocab.redaction_highlight_ms,
    'content/vocab.generated.js is stale — run `npm run generate`');
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  for (const cs of manifest.content_scripts) {
    const at = cs.js.indexOf('content/swap-highlight.js');
    if (at !== -1) assert.ok(cs.js.indexOf('content/vocab.generated.js') === at - 1, 'timings must load right before swap-highlight.js');
  }
});

test('a prompt in a URL query or a form body diffs to the words, not their escapes', async () => {
  const { __lockeDiffBodies: diff } = await load();
  const q = diff(bytes('https://example.test/async/folif?q=call%20RRR%20SSS%20today&x=1'),
                 bytes('https://example.test/async/folif?q=call%20%5BName%23k3m9%5D%20today&x=1'));
  assert.deepEqual(JSON.parse(JSON.stringify(q)), [{ from: 'RRR SSS', to: '[Name#k3m9]' }]);
  const f = diff(bytes('f.req=' + encodeURIComponent(JSON.stringify([null, JSON.stringify([['mail QQQ111 now']])]))),
                 bytes('f.req=' + encodeURIComponent(JSON.stringify([null, JSON.stringify([['mail [Email#a7f2] now']])]))));
  assert.deepEqual(JSON.parse(JSON.stringify(f)), [{ from: 'QQQ111', to: '[Email#a7f2]' }]);
});

test('the guard positions resolve to values from our own copy, through any wrapping', async () => {
  const { __lockeResolveSwaps: resolve } = await load();
  const enc = new TextEncoder();
  // JSON with an escape.
  const j = '{"m":"hi \\"RRR SSS\\" ok"}';
  const leaf = 'hi \\"RRR SSS\\" ok';
  const at = j.indexOf(leaf);
  let got = resolve(enc.encode(j), [{ leaf: [at, at + leaf.length], codec: ['json'], at: [4, 11], to: '[Name#k3m9]' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(got)), [{ from: 'RRR SSS', to: '[Name#k3m9]' }]);
  // base64 inside JSON (a protobuf or file payload looks like this).
  const b64 = btoa('say RRR SSS');
  const j2 = `{"d":"${b64}"}`;
  const a2 = j2.indexOf(b64);
  got = resolve(enc.encode(j2), [{ leaf: [a2, a2 + b64.length], codec: ['json', 'base64'], at: [4, 11], to: '[Name#k3m9]' }]);
  assert.equal(got[0].from, 'RRR SSS');
  // form body.
  const f = 'f=call+RRR+SSS';
  got = resolve(enc.encode(f), [{ leaf: [2, f.length], codec: ['form'], at: [5, 12], to: '[Name#k3m9]' }]);
  assert.equal(got[0].from, 'RRR SSS');
  // Garbage positions are skipped, not thrown.
  assert.deepEqual(JSON.parse(JSON.stringify(resolve(enc.encode('x'), [{ leaf: [0, 9], codec: ['nope'], at: [0, 2], to: 'x' }]))), []);
});
