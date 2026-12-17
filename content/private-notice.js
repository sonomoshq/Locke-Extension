// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Runs in the content-script isolated world, in the TOP frame of a page, once
// the page has loaded. It does one small thing: on an AI site that Locke
// screens, it may show the member ONE notice that private windows are not
// covered yet, with the two steps to fix it.
//
// It does not decide whether to show it. The service worker does (shown only
// on a team-locked PC, only when this extension is not allowed in private
// windows, and only once per browser session per site), and it reads the
// page's address itself. This script sends nothing but the question, and it
// reads nothing from the page.
//
// THIS IS THE ONE PLACE the extension draws anything in a page. Everything else
// writes nothing into the document (HONEST.md says why: a page can remove,
// restyle or imitate an element we draw). We accept that here because the
// notice is a hint, not a protection: if the page hides or fakes it, nothing
// is screened differently. The card sits in a closed shadow root, so page
// script cannot read what is in it or reach its button, and it is built with
// textContent only, never from page or network text.

(() => {
  'use strict';

  // Same value as shared/constants.js MSG.PRIVATE_NOTICE (a content script
  // cannot import a module; tests/private-notice.test.js pins the copy).
  const PRIVATE_NOTICE = 'privateNotice';

  // The two steps per browser, in the browser's own words.
  const STEPS = {
    chrome: ['Open Extensions, choose Locke, then Details.', 'Turn on "Allow in Incognito".'],
    edge: ['Open Extensions, choose Locke, then Details.', 'Turn on "Allow in InPrivate".'],
    firefox: ['Open Add-ons and themes, then choose Locke.', 'Next to "Run in Private Windows", choose Allow.']
  };
  const TITLE = 'Locke is not covering private windows yet';
  const BODY = 'Private windows are not covered until Locke is allowed there. ' +
    'AI sites may not load properly in this browser until then.';
  const HOW = 'To fix it:';
  const DISMISS = 'Got it';

  try {
    if (typeof window === 'undefined' || window.top !== window) return;
    const host = String(window.location && window.location.hostname || '').toLowerCase();
    // The generated catalog, loaded into this world before this script. Only a
    // screened AI site is even asked about.
    const screened = Array.isArray(globalThis.SONOMOS_WEB_HOSTS) ? globalThis.SONOMOS_WEB_HOSTS : [];
    if (!host || !screened.some((entry) => host === entry || host.endsWith('.' + entry))) return;

    const hasBrowserNs = typeof browser !== 'undefined' && !!browser.runtime;
    const api = hasBrowserNs ? browser : chrome;
    const ask = () => {
      const message = { type: PRIVATE_NOTICE };
      if (hasBrowserNs) return api.runtime.sendMessage(message);
      return new Promise((resolve, reject) => {
        api.runtime.sendMessage(message, (response) => {
          const err = api.runtime.lastError;
          if (err) reject(new Error(err.message || String(err))); else resolve(response);
        });
      });
    };

    Promise.resolve().then(ask).then((answer) => {
      if (answer && answer.show === true) show(answer.browser);
    }).catch(() => { /* no worker, no notice: nothing depends on it */ });
  } catch { /* never let a hint break a page */ }

  function show(browserName) {
    const steps = STEPS[browserName] || STEPS.chrome;
    const root = document.documentElement;
    if (!root) return;
    const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

    const holder = document.createElement('div');
    const shadow = holder.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .card {
        position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
        width: 320px; max-width: calc(100vw - 32px); box-sizing: border-box;
        padding: 18px 20px 16px; border-radius: 14px;
        font: 14px/1.45 'Poppins', system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif;
        background: ${dark ? '#2D2D2D' : '#FFFFFF'}; color: ${dark ? '#ECECEC' : '#1A1A1A'};
        box-shadow: 0 2px 12px rgba(0,0,0,${dark ? '0.25' : '0.12'}), 0 0 0 1px ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)'};
      }
      .title { margin: 0 0 6px; font: 600 15px/1.3 'Jost', system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; }
      p { margin: 0 0 8px; }
      ol { margin: 0 0 12px; padding-left: 20px; }
      li { margin: 0 0 4px; }
      button {
        font: inherit; font-weight: 600; cursor: pointer; border: 0; border-radius: 8px;
        padding: 6px 14px; background: ${dark ? '#ECECEC' : '#1A1A1A'}; color: ${dark ? '#1A1A1A' : '#FFFFFF'};
      }
    `;

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'status');

    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = TITLE;

    const body = document.createElement('p');
    body.textContent = BODY;

    const how = document.createElement('p');
    how.textContent = HOW;

    const list = document.createElement('ol');
    for (const text of steps) {
      const item = document.createElement('li');
      item.textContent = text;
      list.appendChild(item);
    }

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = DISMISS;
    button.addEventListener('click', () => { holder.remove(); });

    card.append(title, body, how, list, button);
    shadow.append(style, card);
    root.appendChild(holder);
  }
})();
