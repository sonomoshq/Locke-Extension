// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { ext } from '../shared/browser.js';
import { MSG, SCREENING_KEY, STATE_KEY, STATUS } from '../shared/constants.js';
import { copyFor, privateHintFor } from './copy.js';
import { readDataConsent, requiresDataConsent } from '../shared/data-consent.js';

const el = {
  statusBadge: document.getElementById('statusBadge'),
  screeningValue: document.getElementById('screeningValue'),
  statusDetail: document.getElementById('statusDetail'),
  screeningNote: document.getElementById('screeningNote'),
  getAppLink: document.getElementById('getAppLink'),
  privateHint: document.getElementById('privateHint'),
  privateHintTitle: document.getElementById('privateHintTitle'),
  privateHintBody: document.getElementById('privateHintBody'),
  privateHintHow: document.getElementById('privateHintHow'),
  privateHintSteps: document.getElementById('privateHintSteps')
};

// All wording lives in copy.js, which is pure and pinned by test — the popup
// is the one place where a wrong sentence is itself the defect. Two rows,
// because the two facts are genuinely separate: whether the desktop app is
// reachable, and whether anything is actually screening.
function render(state) {
  const copy = copyFor(state);
  el.statusBadge.dataset.status = copy.view;
  el.statusBadge.textContent = copy.badge;
  el.screeningValue.dataset.screening = copy.screening;
  el.screeningValue.textContent = copy.screeningLabel;
  el.statusDetail.textContent = copy.detail;
  el.screeningNote.textContent = copy.note ?? '';
  el.screeningNote.hidden = copy.note === null;
  if (el.getAppLink) el.getAppLink.hidden = copy.getApp !== true;
  renderPrivateHint(privateHintFor(state));
}

// Fixed text only, set with textContent. Shown while the worker says the
// condition holds, gone the moment it stops.
function renderPrivateHint(hint) {
  if (!el.privateHint) return;
  el.privateHint.hidden = hint === null;
  if (hint === null) return;
  el.privateHintTitle.textContent = hint.title;
  el.privateHintBody.textContent = hint.body;
  el.privateHintHow.textContent = hint.how;
  el.privateHintSteps.replaceChildren(...hint.steps.map((text) => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
}

let pendingCheck = null;
let recheckRequested = false;
function requestCheck(invalidated = false) {
  if (pendingCheck) {
    if (invalidated) {
      // The running probe may already have read older capture evidence.
      recheckRequested = true;
      render({ status: STATUS.UNKNOWN });
    }
    return pendingCheck;
  }
  pendingCheck = checkWorker().finally(() => {
    pendingCheck = null;
    if (recheckRequested) {
      recheckRequested = false;
      return requestCheck();
    }
  });
  return pendingCheck;
}

async function checkWorker() {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('worker-timeout')), 10_000);
    });
    const resp = await Promise.race([
      ext.runtime.sendMessage({ type: MSG.REQUEST_CHECK }), timeout
    ]);
    if (!resp?.state) throw new Error('worker-empty');
    if (!recheckRequested) render(resp.state);
  } catch {
    render({ status: STATUS.UNKNOWN, error: 'worker-error' });
  } finally {
    clearTimeout(timer);
  }
}

const dataSharing = document.getElementById('dataSharingLink');
if (dataSharing) dataSharing.hidden = !requiresDataConsent();
// Where the org granted consent there is nothing for the user to toggle.
if (dataSharing && requiresDataConsent()) {
  readDataConsent().then(consent => {
    if (consent.org === true) dataSharing.textContent = 'Data sharing: granted by your organization';
  }).catch(() => {});
}

// ── Wire up ────────────────────────────────────────────────────

ext.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  if (changes[STATE_KEY]?.newValue) {
    if (!recheckRequested) render(changes[STATE_KEY].newValue);
    return;
  }
  // Capture evidence moved while this popup was open — a send just failed, or
  // just succeeded. The rendered state is derived from that evidence but is
  // not itself rewritten by the capture path (the held request is waiting on
  // that reply; evidence-keeping never gets a millisecond of it), so without
  // this the popup would go on showing the answer it computed when it opened
  // while the page behind it was being told something else. Re-derive instead
  // of guessing: `requestCheck` is the one path that runs the live probe and
  // the stored evidence through `screeningFor` together.
  if (changes[SCREENING_KEY]) requestCheck(true);
});

ext.runtime.onMessage.addListener((message) => {
  if (message?.type === MSG.STATE_UPDATE && message.state) {
    if (!recheckRequested) render(message.state);
  }
});

// Capture any CSP violations on extension pages and route them into the
// audit log. In practice the popup's CSP is strict enough that this should
// never fire — if it does, an auditor sees it in the background audit trail.
document.addEventListener('securitypolicyviolation', (e) => {
  try {
    ext.runtime.sendMessage({
      type: MSG.TELEMETRY,
      event: {
        kind: 'csp-violation',
        directive: e.violatedDirective,
        blockedURI: (e.blockedURI || '').slice(0, 200),
        documentURI: (e.documentURI || '').slice(0, 200),
        lineNumber: e.lineNumber,
        sourceFile: (e.sourceFile || '').slice(0, 200)
      }
    }).catch(() => { /* SW asleep */ });
  } catch { /* context invalidated */ }
});

// Cached connection/screening evidence may predate a worker or app restart.
// Ask now before displaying a positive status.
render({ status: STATUS.UNKNOWN });
requestCheck();
