// Copyright © 2026 Sonomos, Inc. All rights reserved.

// The landing page of a screened navigation (background/navigation-screen.js).
// The original URL rides in the fragment, which never leaves the browser. The
// service worker screens it and answers where to go; this page only follows.

import { ext } from '../shared/browser.js';
import { MSG } from '../shared/constants.js';

// Nothing left the browser: say so, and why.
function stop(title, text) {
  document.getElementById('card').dataset.sign = 'off';
  document.getElementById('status').textContent = title;
  const detail = document.getElementById('detail');
  detail.textContent = text;
  detail.hidden = !text;
}
// Not decoded: the fragment is the URL exactly as requested, query encoding
// and all.
const original = location.hash.slice(1);
// Keep the prompt out of this page's own history entry.
history.replaceState(null, '', location.pathname);

async function run() {
  if (!original) {
    stop('Nothing to check', '');
    return;
  }
  let reply = null;
  try {
    reply = await ext.runtime.sendMessage({ type: MSG.SCREEN_NAVIGATION, url: original });
  } catch {
    reply = null;
  }
  if (reply && typeof reply.go === 'string') {
    location.replace(reply.go);
    return;
  }
  if (reply && reply.block) {
    stop('Search not sent', reply.block === 'decision-block'
      ? 'Your settings don’t allow something in it'
      : 'Locke found personal information it couldn’t mask');
    return;
  }
  // The service worker did not answer. Only it can let the URL past the
  // redirect rule, so going there would land right back here: say so instead.
  stop('Search not sent', 'Locke couldn’t check it. Reload to try again.');
}

run();
