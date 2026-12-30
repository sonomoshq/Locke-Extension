// Copyright © 2026 Sonomos, Inc. All rights reserved.
// The popup's look at the page behind it (popup/page-check.js).
import { test } from 'node:test';
import { strict as assert } from 'node:assert';

const asked = [];
let open;      // { host, tab }: the tab in front
let reply;     // what the page answers to the ping
let stored;
globalThis.chrome = {
  runtime: {},
  tabs: {
    query: async (query) => {
      asked.push(query);
      return open && query.url === `*://${open.host}/*` ? [open.tab] : [];
    },
    sendMessage: async (id, message, options) => reply(id, message, options)
  },
  storage: { local: { get: async () => stored } }
};
const { checkPage, SITE_NAMES } = await import('../popup/page-check.js');
const { AI_TAB_HOSTS } = await import('../shared/ai-tabs.js');

// Reading any of these would be reading what the person has open.
const tab = (status = 'complete') => {
  const it = { id: 7, status };
  for (const field of ['url', 'title', 'pendingUrl', 'favIconUrl']) {
    Object.defineProperty(it, field, { get() { throw new Error(`read ${field}`); } });
  }
  return it;
};
const alive = async (id, message) => ({ ok: true, run: message.run });
const nobody = async () => { throw new Error('Receiving end does not exist.'); };
const at = (host, { answer = alive, off, status } = {}) => {
  open = { host, tab: tab(status) };
  reply = answer;
  stored = off ? { disabledWebHosts: { hosts: off } } : {};
};

test('page check: an AI site whose script answers is on, without reading the address', async () => {
  at('chatgpt.com');
  assert.deepEqual(await checkPage(), { id: 7, name: 'ChatGPT', page: 'on' });
  assert.ok(asked.every((query) => query.active === true && query.currentWindow === true), 'only the tab in front');
});

test('page check: a page with no live script is silent, and one busy moment is not enough to say so', async () => {
  at('www.perplexity.ai', { answer: nobody });
  assert.deepEqual(await checkPage(), { id: 7, name: 'Perplexity', page: 'silent' });
  let tries = 0;
  at('claude.ai', { answer: (id, message) => (++tries < 3 ? nobody() : alive(id, message)) });
  assert.equal((await checkPage()).page, 'on');
});

test('page check: a site switched off in the app is off, not a page to reload', async () => {
  at('gemini.google.com', { answer: nobody, off: ['gemini.google.com'] });
  assert.deepEqual(await checkPage(), { id: 7, name: 'Gemini', page: 'off' });
  at('www.perplexity.ai', { off: ['perplexity.ai'] });
  assert.equal((await checkPage()).page, 'off', 'its www. name goes with it, as in content/shim.js');
});

test('page check: any other site, a loading page and a browser that refuses all say nothing', async () => {
  at('example.com');
  assert.equal(await checkPage(), null);
  at('claude.ai', { status: 'loading' });
  assert.equal(await checkPage(), null);
  at('claude.ai');
  const { query } = chrome.tabs;
  chrome.tabs.query = async () => { throw new Error('refused'); };
  assert.equal(await checkPage(), null);
  chrome.tabs.query = query;
});

test('page check: every AI site has a name', () => {
  for (const host of AI_TAB_HOSTS) assert.ok(SITE_NAMES[host.replace(/^www\./, '')], host);
});
