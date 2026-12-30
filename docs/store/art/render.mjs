// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Draws every store picture into docs/store/assets/. See README.md.
//   node docs/store/art/render.mjs [text in the file name]
// Playwright is not a dependency of this repository: it is found where it is
// installed globally, or through NODE_PATH.
import { createServer } from 'node:http';
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const OUT = join(ROOT, 'docs/store/assets');
const require = createRequire(join(process.env.NODE_PATH || execSync('npm root -g').toString().trim(), 'x.js'));
const { chromium } = require('playwright');

const SHOTS = { hide: '1-hide-your-secrets', app: '2-get-the-app', sees: '3-what-ai-sees', hid: '4-see-what-it-hid' };
const JOBS = [
  // Chrome, Edge and Firefox take the same pictures. App Store Connect takes
  // 2880x1800.
  ...Object.entries(SHOTS).map(([shot, name]) => ({ file: `chrome-edge-firefox/${name}.png`, query: `shot=${shot}` })),
  ...Object.entries(SHOTS).map(([shot, name]) => ({ file: `safari/${name}.png`, query: `shot=${shot}&safari=1`, scale: 2.25 })),
  { file: 'chrome-edge-firefox/promo-small-440x280.png', query: 'shot=tile' },
  { file: 'chrome-edge-firefox/promo-large-1400x560.png', query: 'shot=wide' },
  // Chrome asks for 96 px of art with a clear edge; the others take no edge.
  { file: 'icons/chrome-128.png', query: 'shot=icon&size=128&pad=16', clear: true },
  { file: 'icons/firefox-128.png', query: 'shot=icon&size=128' },
  { file: 'icons/edge-300.png', query: 'shot=icon&size=300' },
  { file: 'icons/safari-1024.png', query: 'shot=icon&size=1024' }
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  try {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const body = readFileSync(join(ROOT, path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}/docs/store/art/index.html`;

// The popup's own code draws the popup. Only what the browser and the Locke app
// would answer is supplied: Locke was never on this computer, or is closed.
function answers(version) {
  const art = new URLSearchParams(location.search).get('art');
  if (!art) return;
  const state = art === 'new' ? { status: 'no-bridge', notSetUp: true } : { status: 'no-bridge' };
  const none = { addListener() {}, removeListener() {} };
  const area = { get: async () => ({}), set: async () => {} };
  globalThis.chrome = {
    runtime: { id: 'art', getURL: (p) => `/${p}`, getManifest: () => ({ version }), sendMessage: async () => ({ state }), onMessage: none },
    storage: { onChanged: none, local: area, session: area, managed: area },
    tabs: { query: async () => [] }
  };
}

const only = process.argv[2] || '';
const { version } = JSON.parse(readFileSync(join(ROOT, 'manifest.json')));
const jobs = JOBS.filter((j) => j.file.includes(only));
const browser = await chromium.launch();
async function draw(job) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1024 }, deviceScaleFactor: job.scale || 1, colorScheme: 'light', reducedMotion: 'reduce' });
  await context.addInitScript(answers, version);
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw new Error(`${job.file}: ${e.message}`); });
  await page.goto(`${base}?${job.query}`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700); // the popup fades in
  mkdirSync(dirname(join(OUT, job.file)), { recursive: true });
  await page.locator('#art').screenshot({ path: join(OUT, job.file), omitBackground: job.clear === true });
  await context.close();
  console.log(job.file);
}
const queue = [...jobs];
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await draw(queue.shift()); }));
await browser.close();
server.close();
