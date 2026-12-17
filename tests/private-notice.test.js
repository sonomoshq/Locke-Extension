// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { MSG } from '../shared/constants.js';

// content/private-notice.js: the one small notice the extension draws in a page.
// The service worker decides whether to show it (tests/extension-live-worker.
// test.js); this file pins what the script does with that answer — only on a
// screened site, only the top frame, only the worker's yes, built from fixed
// text, in a shadow root the page cannot open.

const source = await readFile(new URL('../content/private-notice.js', import.meta.url), 'utf8');
const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));

function makeDom() {
  class Node {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.attrs = {}; this.listeners = {};
      this._text = ''; this.parent = null; this.shadow = null; this.shadowMode = null; this.className = '';
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v); }
    set innerHTML(_) { throw new Error('innerHTML must never be used'); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    appendChild(c) { c.parent = this; this.children.push(c); return c; }
    append(...cs) { for (const c of cs) this.appendChild(c); }
    addEventListener(type, fn) { this.listeners[type] = fn; }
    attachShadow({ mode }) { this.shadowMode = mode; this.shadow = new Node('#shadow'); return mode === 'closed' ? this.shadow : this.shadow; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
    texts() { return [this._text, ...this.children.flatMap((c) => c.texts()), ...(this.shadow ? this.shadow.texts() : [])].filter(Boolean); }
  }
  const documentElement = new Node('html');
  return { Node, documentElement, createElement: (tag) => new Node(tag) };
}

// Run the script as the browser would. `reply` stands in for the service worker.
async function run({ host = 'chatgpt.com', top = true, reply = () => ({ show: false }), style = 'chrome', webHosts = ['chatgpt.com', 'claude.ai', 'gemini.google.com'], dark = false } = {}) {
  const dom = makeDom();
  const asked = [];
  const win = { location: { hostname: host } };
  win.top = top ? win : {};
  const api = {
    runtime: {
      lastError: null,
      sendMessage: style === 'chrome'
        ? (message, cb) => { asked.push(message); Promise.resolve().then(() => reply(message)).then((r) => cb(r), () => { api.runtime.lastError = { message: 'gone' }; cb(undefined); api.runtime.lastError = null; }); }
        : (message) => { asked.push(message); return Promise.resolve().then(() => reply(message)); }
    }
  };
  const sandbox = {
    window: win,
    document: dom,
    matchMedia: () => ({ matches: dark }),
    globalThis: undefined
  };
  sandbox.globalThis = sandbox;
  sandbox.SONOMOS_WEB_HOSTS = webHosts;
  if (style === 'chrome') sandbox.chrome = api; else { sandbox.browser = api; sandbox.chrome = undefined; }
  win.document = dom;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  await new Promise((resolve) => setTimeout(resolve, 15));
  const holders = dom.documentElement.children;
  return { asked, holders, dom };
}

const cardOf = (holder) => holder.shadow.children.find((c) => c.className === 'card');

test('notice: on a screened site it asks the worker one question, with nothing from the page in it', async () => {
  const { asked } = await run();
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), [{ type: 'privateNotice' }]);
  assert.equal(MSG.PRIVATE_NOTICE, 'privateNotice');
  assert.ok(source.includes(`const PRIVATE_NOTICE = '${MSG.PRIVATE_NOTICE}';`),
    'the script keeps an inline copy of the shared word; the two must not drift');
});

test('notice: a "show" answer draws one card, in a closed shadow root, with the two steps for that browser', async () => {
  const expected = {
    chrome: [/Details/, /Allow in Incognito/],
    edge: [/Details/, /Allow in InPrivate/],
    firefox: [/Add-ons and themes/, /Run in Private Windows/]
  };
  for (const [browser, [first, second]] of Object.entries(expected)) {
    const { holders } = await run({ reply: () => ({ show: true, browser }) });
    assert.equal(holders.length, 1, browser);
    assert.equal(holders[0].shadowMode, 'closed', 'the page cannot read or reach what is inside');
    const text = holders[0].texts();
    assert.ok(text.some((t) => /private windows are not covered until Locke is allowed there/i.test(t)), 'says private windows are not covered');
    assert.ok(text.some((t) => /AI sites may not load properly in this browser until then/i.test(t)), 'says AI sites may not load');
    const items = cardOf(holders[0]).children.find((c) => c.tagName === 'ol').children.map((li) => li.textContent);
    assert.equal(items.length, 2, 'two steps');
    assert.match(items[0], first);
    assert.match(items[1], second);
  }
});

test('notice: an unknown browser word gets the Chrome steps, and the page text is never used', async () => {
  const { holders } = await run({ reply: () => ({ show: true, browser: '<img src=x onerror=alert(1)>' }) });
  const items = cardOf(holders[0]).children.find((c) => c.tagName === 'ol').children.map((li) => li.textContent);
  assert.match(items[1], /Allow in Incognito/);
  assert.equal(holders[0].texts().some((t) => t.includes('<img')), false);
});

test('notice: the button closes it', async () => {
  const { holders } = await run({ reply: () => ({ show: true, browser: 'chrome' }) });
  const button = cardOf(holders[0]).children.find((c) => c.tagName === 'button');
  assert.match(button.textContent, /got it/i);
  const root = holders[0].parent;
  button.listeners.click();
  assert.equal(root.children.length, 0);
});

test('notice: nothing is drawn unless the worker says show:true exactly', async () => {
  for (const answer of [{ show: false }, {}, undefined, null, { show: 'true' }, { show: 1 }, 'show']) {
    const { holders } = await run({ reply: () => answer });
    assert.equal(holders.length, 0, JSON.stringify(answer));
  }
});

test('notice: a worker that is gone, or errors, leaves the page alone and throws nothing', async () => {
  for (const style of ['chrome', 'browser']) {
    const { holders } = await run({ style, reply: () => { throw new Error('Extension context invalidated.'); } });
    assert.equal(holders.length, 0, style);
  }
});

test('notice: works in both API dialects', async () => {
  for (const style of ['chrome', 'browser']) {
    const { holders } = await run({ style, reply: () => ({ show: true, browser: 'firefox' }) });
    assert.equal(holders.length, 1, style);
  }
});

test('notice: a site that is not a screened AI site is never even asked', async () => {
  for (const host of ['example.com', 'chatgpt.com.evil.example', 'notchatgpt.com', '']) {
    const { asked, holders } = await run({ host, reply: () => ({ show: true, browser: 'chrome' }) });
    assert.equal(asked.length, 0, host);
    assert.equal(holders.length, 0, host);
  }
  // A subdomain of a screened site is one.
  const { asked } = await run({ host: 'www.chatgpt.com' });
  assert.equal(asked.length, 1);
});

test('notice: a sub-frame is never asked', async () => {
  const { asked, holders } = await run({ top: false, reply: () => ({ show: true, browser: 'chrome' }) });
  assert.equal(asked.length, 0);
  assert.equal(holders.length, 0);
});

test('notice: built with textContent only, with no network, no links, no storage and no page reads', () => {
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(source), false);
  assert.equal(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|<a |href|localStorage|sessionStorage|document\.cookie/.test(source), false);
});

test('notice: the manifest runs it in the top frame only, after load, next to the catalog it reads', () => {
  const entry = manifest.content_scripts.find((cs) => (cs.js || []).includes('content/private-notice.js'));
  assert.ok(entry, 'declared');
  assert.deepEqual(entry.js, ['content/web-surfaces.generated.js', 'content/private-notice.js']);
  assert.equal(entry.all_frames, false);
  assert.equal(entry.run_at, 'document_idle');
  assert.deepEqual(entry.matches, ['http://*/*', 'https://*/*']);
  assert.equal(entry.world, undefined, 'the isolated world, never the page\'s');
});
