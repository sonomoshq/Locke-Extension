// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Loads the Safari build into Safari itself and checks what it does to real
// requests:  npm run package && sudo safaridriver --enable && node safari/test/browser.mjs
//
// It clicks Safari's website-access question, so it is for a hosted or spare
// Mac, not one somebody is using.
//
// One thing is a stand-in for the real one. Safari gives an extension loaded by its driver no
// containing app, so runtime.sendNativeMessage never answers. A copy of the
// build is loaded in which that one call goes to this script instead, over the
// loopback port the extension may already use. The Swift side of that call is
// what safari/test/relay.mjs checks.

import { execFileSync, spawn } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DRIVER = 4555;
const SITE = 8123;
const LOCKE = 18795;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const listen = (port, handler) => new Promise((resolve) => {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (d) => { body += d; });
    request.on('end', () => handler(request, response, body));
  });
  server.listen(port, '127.0.0.1', () => resolve(server));
});

// ── the website ──
const received = [];
const site = await listen(SITE, (request, response, body) => {
  if (request.method === 'POST') received.push(body);
  response.setHeader('content-type', 'text/html');
  response.end('<!doctype html><title>site</title>');
});

// ── the Locke app ──
const asked = [];
const origins = new Set();
const locke = await listen(LOCKE, (request, response, body) => {
  origins.add(request.headers.origin);
  response.setHeader('access-control-allow-origin', request.headers.origin ?? 'null');
  response.setHeader('access-control-allow-headers', 'content-type');
  if (request.method !== 'POST' || request.url !== '/native') { response.end(); return; }
  const message = JSON.parse(body);
  let answer = { type: 'status', connected: true, screening: 'unknown', disabledWebHosts: [] };
  if (message.type === 'capture') {
    const raw = Buffer.from(message.requestB64, 'base64').toString();
    asked.push(raw);
    const receipt = { decision: 'allow', reason: '', redactedCount: 0 };
    if (raw.includes('SECRET')) Object.assign(receipt, { decision: 'block', blockCause: 'policy', reason: 'policy' });
    else if (raw.includes('Jack')) {
      const [head, content] = raw.replace('Jack', 'NAME_1').split('\r\n\r\n');
      const rebuilt = `${head.replace(/content-length: \d+/i, `Content-Length: ${content.length}`)}\r\n\r\n${content}`;
      Object.assign(receipt, { decision: 'redact', redactedCount: 1, requestB64: Buffer.from(rebuilt).toString('base64') });
    }
    answer = { type: 'receipt', receipt };
  }
  response.end(JSON.stringify(answer));
});

// ── the extension, with the one stand-in ──
const extension = mkdtempSync(join(tmpdir(), 'locke-safari-'));
cpSync(join(root, 'dist', 'safari'), extension, { recursive: true });
const client = join(extension, 'shared', 'native-client.js');
const source = readFileSync(client, 'utf8');
const call = 'ext.runtime.sendNativeMessage(NATIVE_HOST, payload)';
assert.equal(source.split(call).length, 2, 'the native call this test replaces has moved');
writeFileSync(client, source.replace(call,
  `fetch('http://127.0.0.1:${LOCKE}/native', { method: 'POST', body: JSON.stringify(payload) }).then((r) => r.json())`));
// Safari only asks about website access when an extension reads a tab it may not
// see. The extension does that on its own, but not at a moment to rely on.
const background = join(extension, 'background', 'service-worker.js');
writeFileSync(background, `${readFileSync(background, 'utf8')}\nfor (let i = 1; i < 20; i++) setTimeout(() => ext.tabs.query({}), i * 1000);\n`);

// ── Safari ──
const driver = spawn('safaridriver', ['-p', String(DRIVER)], { stdio: 'inherit' });
async function wd(method, path, body) {
  const response = await fetch(`http://127.0.0.1:${DRIVER}${path}`, {
    method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(path === '/session' ? 60_000 : 20_000)
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${path}: ${value?.error} ${value?.message}`);
  return value;
}
// Safari asks once whether the extension may see websites. The question is a
// window or a sheet, and takes a moment to appear.
async function allowEverywhere() {
  for (let i = 0; i < 15; i++) {
    const clicked = execFileSync('osascript', ['-e', `tell application "System Events" to tell process "Safari"
      repeat with w in windows
        repeat with p in ({contents of w} & sheets of w)
          if exists button "Always Allow" of p then
            try
              click (first checkbox of p)
            end try
            click button "Always Allow" of p
            return "yes"
          end if
        end repeat
      end repeat
    end tell`], { encoding: 'utf8', timeout: 15_000 }).trim();
    if (clicked === 'yes') return;
    await sleep(1000);
  }
  execFileSync('screencapture', ['-x', '/tmp/s.png']);
  throw new Error('Safari never asked whether to allow the extension on websites');
}

let session;
const post = (text) => wd('POST', `${session}/execute/async`, {
  script: `const done = arguments[arguments.length - 1];
    fetch('/backend-api/conversation', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: arguments[0] }) })
      .then((r) => done('sent ' + r.status), (e) => done('held ' + e));`,
  args: [text]
});
const open = (url) => wd('POST', `${session}/url`, { url });

try {
  for (let i = 0; ; i++) {
    try { await wd('GET', '/status'); break; } catch (e) { if (i === 20) throw e; await sleep(250); }
  }
  session = `/session/${(await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', pageLoadStrategy: 'none' } } })).sessionId}`;
  await wd('POST', `${session}/webextension`, { type: 'path', path: extension, value: extension });
  await open(`http://127.0.0.1:${SITE}/`);
  await allowEverywhere();
  await sleep(1000);
  await open(`http://127.0.0.1:${SITE}/`);
  await sleep(1000);

  assert.equal(await post('my name is Jack'), 'sent 200');
  assert.deepEqual(received.splice(0), ['{"prompt":"my name is NAME_1"}']);
  console.log('ok: the site gets the masked prompt, not the original');

  assert.match(await post('SECRET'), /^held /);
  assert.deepEqual(received, []);
  console.log('ok: a blocked prompt never reaches the site');

  // Long enough for Safari to have put the background page to sleep.
  await open(`http://127.0.0.1:${SITE}/`);
  await sleep(45_000);
  assert.equal(await post('Jack again'), 'sent 200');
  assert.deepEqual(received.splice(0), ['{"prompt":"NAME_1 again"}']);
  console.log('ok: still works after the page sat idle');

  // Last, because the driver loses the window when Safari swaps the page for
  // the extension's own and back.
  asked.length = 0;
  await open('https://www.google.com/search?q=my+name+is+Jack&udm=50').catch(() => {});
  await sleep(6000);
  const searches = asked.map((raw) => raw.split('\r\n')[0]).filter((line) => line.startsWith('GET /search?'));
  assert.equal(searches[0], 'GET /search?q=my+name+is+Jack&udm=50 HTTP/1.1');
  assert.ok(searches.slice(1).every((line) => !line.includes('Jack')), searches.join('\n'));
  console.log('ok: a prompt in a Google AI Mode address is checked, once, before Google sees it');
} finally {
  console.log('extension origin:', [...origins].join(', '));
  await wd('DELETE', session).catch(() => {});
  driver.kill('SIGKILL');
  site.close();
  locke.close();
  rmSync(extension, { recursive: true, force: true });
}
process.exit(0);
