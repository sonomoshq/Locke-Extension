// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { detectBrowser } from '../shared/browser-info.js';

const NAMES = { chrome: 'Chrome', brave: 'Brave', edge: 'Edge', opera: 'Opera', vivaldi: 'Vivaldi', firefox: 'Firefox', safari: 'Safari' };
const id = detectBrowser(navigator.userAgent, navigator);
if (NAMES[id]) document.getElementById('addedTitle').textContent = `Locke is in ${NAMES[id]}`;
if (id === 'chrome' || id === 'brave') {
  const logo = document.createElement('img');
  logo.src = `../shared/logos/${id}.svg`;
  logo.alt = '';
  document.getElementById('browserIcon').replaceWith(logo);
}
