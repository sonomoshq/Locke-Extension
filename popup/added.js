// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { detectBrowser } from '../shared/browser-info.js';

const NAMES = { chrome: 'Chrome', brave: 'Brave', edge: 'Edge', opera: 'Opera', vivaldi: 'Vivaldi' };
const id = detectBrowser(navigator.userAgent, navigator);
if (NAMES[id]) document.getElementById('addedTitle').textContent = `Locke is in ${NAMES[id]}`;
if (id === 'chrome' || id === 'brave') document.getElementById('browserLogo').src = `../icons/browser-${id}.svg`;
