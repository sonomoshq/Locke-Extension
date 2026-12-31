// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Is the page behind the popup an AI site, and is our script in it?
//
// It asks the browser "is the tab in front on this site?", once per site in
// host_permissions, and never reads the tab's address. On any other site the
// browser answers no and the popup says nothing about the page. Then it sends
// the tab the same ping as the tab check (shared/tab-sweep.js): a page opened
// before the extension was last started has no live script and stays silent.
import { ext } from '../shared/browser.js';
import { AI_TAB_HOSTS } from '../shared/ai-tabs.js';
import { PAGE } from './copy.js';
import { DISABLED_WEB_HOSTS_KEY, MSG } from '../shared/constants.js';

export const SITE_NAMES = Object.freeze({
  'aistudio.google.com': 'Google AI Studio',
  'assistant.kagi.com': 'Kagi Assistant',
  'chat.deepseek.com': 'DeepSeek',
  'chat.mistral.ai': 'Mistral',
  'chat.openai.com': 'ChatGPT',
  'chat.qwen.ai': 'Qwen',
  'chatgpt.com': 'ChatGPT',
  'claude.ai': 'Claude',
  'claude.com': 'Claude',
  'console.anthropic.com': 'Claude Console',
  'console.x.ai': 'xAI Console',
  'copilot.microsoft.com': 'Microsoft Copilot',
  'duck.ai': 'Duck.ai',
  'gemini.google.com': 'Gemini',
  'grok.com': 'Grok',
  'meta.ai': 'Meta AI',
  'muse.ai': 'Muse',
  'perplexity.ai': 'Perplexity',
  'platform.openai.com': 'OpenAI Platform',
  'you.com': 'You.com'
});

const PING_TRIES = 3;
const PING_GAP_MS = 150;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function answers(id) {
  const run = 'popup';
  for (let i = 0; i < PING_TRIES; i += 1) {
    if (i > 0) await wait(PING_GAP_MS);
    try {
      const reply = await ext.tabs.sendMessage(id, { type: MSG.LIVE_PING, run }, { frameId: 0 });
      if (reply?.run === run) return true;
    } catch { /* nothing is listening there */ }
  }
  return false;
}

// { id, name, page } for an AI site, or null: not one, still loading, or no answer
// from the browser.
export async function checkPage() {
  try {
    const found = await Promise.all(AI_TAB_HOSTS.map(async (host) => {
      const [tab] = await ext.tabs.query({ active: true, currentWindow: true, url: `*://${host}/*` });
      return tab ? { host, tab } : null;
    }));
    const hit = found.find(Boolean);
    if (!hit || hit.tab.status === 'loading') return null;
    const site = hit.host.replace(/^www\./, '');
    const about = { id: hit.tab.id, name: SITE_NAMES[site] ?? site };
    const off = (await ext.storage.local.get(DISABLED_WEB_HOSTS_KEY))?.[DISABLED_WEB_HOSTS_KEY]?.hosts;
    if (Array.isArray(off) && off.some((o) => hit.host === o || hit.host.endsWith(`.${o}`))) return { ...about, page: PAGE.OFF };
    return { ...about, page: await answers(hit.tab.id) ? PAGE.ON : PAGE.SILENT };
  } catch {
    return null;
  }
}
