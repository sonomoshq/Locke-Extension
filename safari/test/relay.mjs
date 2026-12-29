// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Compiles safari/LockeRelay.swift into a small command and checks what it does
// against a stand-in for the Locke app. Needs a Mac:  node safari/test/relay.mjs
import { execFileSync, spawn } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// Not os.tmpdir(): a Mac's is too long for a socket path.
const dir = mkdtempSync('/tmp/locke-');
const tool = join(dir, 'relay-check');
execFileSync('xcrun', ['swiftc', '-parse-as-library', '-o', tool,
  join(here, '..', 'LockeRelay.swift'), join(here, 'relay-check.swift')], { stdio: 'inherit' });

const frame = (value) => {
  const body = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
};

const ask = (socketPath, request, timeout = 5) => new Promise((resolve, reject) => {
  const child = spawn(tool, [socketPath, String(timeout)], { stdio: ['pipe', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', () => { try { resolve(JSON.parse(out)); } catch (e) { reject(e); } });
  child.stdin.end(typeof request === 'string' ? request : JSON.stringify(request));
});

let n = 0;
async function withApp(onRequest, run) {
  const path = join(dir, `${n++}.sock`);
  const server = createServer((socket) => {
    let got = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (d) => {
      got = Buffer.concat([got, d]);
      if (got.length >= 4 && got.length === 4 + got.readUInt32LE(0)) onRequest(socket, JSON.parse(got.subarray(4)));
    });
  });
  await new Promise((r) => server.listen(path, r));
  try { await run(path); } finally { server.close(); }
}

const capture = { type: 'capture', requestB64: 'x'.repeat(3_000_000), coverage: 'capture_path' };
const status = { type: 'status' };
try {
  await withApp((socket, request) => {
    assert.deepEqual(request, capture);
    // In pieces, the way a large answer arrives.
    const bytes = frame({ type: 'receipt', receipt: { decision: 'redact', requestB64: 'é'.repeat(200_000) } });
    socket.write(bytes.subarray(0, 3));
    setTimeout(() => socket.end(bytes.subarray(3)), 50);
  }, async (path) => {
    const reply = await ask(path, capture);
    assert.equal(reply.receipt.decision, 'redact');
    assert.equal(reply.receipt.requestB64.length, 200_000);
  });
  console.log('ok: a request and its answer arrive whole');

  // Fields this relay has never heard of included.
  const health = { type: 'status', connected: true, screening: 'ok', highlight: false, later: [1, null] };
  await withApp((socket) => socket.end(frame(health)), async (path) => {
    assert.deepEqual(await ask(path, status), health);
  });
  console.log('ok: a status answer arrives unchanged');

  const missing = join(dir, 'none.sock');
  assert.equal((await ask(missing, capture)).code, 'bridge-unreachable');
  assert.deepEqual({ ...(await ask(missing, status)), message: 0 },
    { type: 'status', connected: false, screening: 'unavailable', code: 'bridge-unreachable', message: 0 });
  console.log('ok: Locke not running holds the request');

  for (const [name, reply] of Object.entries({
    'closed without an answer': (s) => s.end(),
    'cut off': (s) => s.end(frame({ type: 'receipt' }).subarray(0, 9)),
    'not JSON': (s) => s.end(frame('allow')),
    'too long': (s) => { const h = Buffer.alloc(4); h.writeUInt32LE(0x7fffffff); s.end(h); }
  })) {
    await withApp(reply, async (path) => {
      const got = await ask(path, capture);
      assert.deepEqual([got.type, got.code], ['error', 'bridge-dropped'], name);
    });
  }
  console.log('ok: a broken answer holds the request');

  await withApp(() => {}, async (path) => {
    assert.equal((await ask(path, capture, 1)).code, 'screening-timeout');
  });
  console.log('ok: no answer in time holds the request');

  assert.equal((await ask(missing, '[1]')).code, 'bad-request');
  console.log('ok: a malformed request is refused');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
