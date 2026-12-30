// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { ext } from '../shared/browser.js';
import { CONNECTION, connectionFor } from '../shared/connection.js';
import { MSG } from '../shared/constants.js';

const CHECK_EVERY_MS = 2000;
const GIVE_UP_AFTER_MS = 3 * 60 * 1000;

// The app's own link. It starts Locke or brings it forward, and carries nothing.
location.href = document.getElementById('openApp').href;

const startedAt = Date.now();
async function check() {
  let state;
  try {
    ({ state } = await ext.runtime.sendMessage({ type: MSG.REQUEST_CHECK }));
  } catch { /* the background is restarting: ask again */ }
  if (state && connectionFor(state) === CONNECTION.CONNECTED) {
    document.getElementById('link').dataset.sign = 'ok';
    document.getElementById('openTitle').textContent = 'Connected to Locke';
    document.getElementById('openText').textContent = 'You can close this tab';
    document.getElementById('openActions').hidden = true;
    return;
  }
  if (Date.now() - startedAt < GIVE_UP_AFTER_MS) setTimeout(check, CHECK_EVERY_MS);
}
setTimeout(check, CHECK_EVERY_MS);
