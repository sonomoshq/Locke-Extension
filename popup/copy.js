// Copyright © 2026 Sonomos, Inc. All rights reserved.
// What the popup says, as pure functions of the background state, pinned by
// test. Two rules:
//
//   - Short. A title, one short line, and the button that fixes it. A second
//     short line only when the first is not the whole answer.
//   - Never more comfortable than the truth. "Connected" says the app is
//     reachable and nothing more; when a message was held, or went out
//     unchecked, the title says which.
import { CONNECTION, connectionFor, isDisconnected } from '../shared/connection.js';

// What page-check.js finds behind the popup when that is an AI site: our script
// answers there, nothing answers, or the site is switched off in the app.
export const PAGE = Object.freeze({ ON: 'on', SILENT: 'silent', OFF: 'off' });

// Fixed addresses, never derived from anything. OPEN goes through our own page
// because a popup closes the moment the browser asks "Open Locke?", and that
// page can also offer the download when nothing opens.
export const OPEN = Object.freeze({ label: 'Open Locke', href: 'open.html', icon: 'app' });
const HAVE_IT = Object.freeze({ label: 'I already have it', href: OPEN.href, icon: 'app' });
export const DOWNLOAD = Object.freeze({ label: 'Download Locke', href: 'https://sonomos.ai/downloads/', icon: 'download' });
export const ACCOUNT = Object.freeze({ label: 'My account', href: 'https://my.sonomos.ai/', icon: 'account' });
export const ALLOW = Object.freeze({ label: 'Review and allow', href: 'consent.html', icon: 'allow' });

// Not a link: the popup reloads the AI page behind it (popup.js).
export const RELOAD = Object.freeze({ label: 'Reload', reload: true });

const DISCONNECTED = 'Disconnected';
const NOT_SET_UP = 'Not set up';

// `status` is the word at the top right; the title says what to know or do.
const COPY = {
  [CONNECTION.CHECKING]: { status: '', title: 'Checking…', text: '', primary: OPEN },
  [CONNECTION.CONNECTED]: {
    status: 'Connected',
    title: 'Nothing masked yet',
    text: 'Works with your desktop app',
    primary: OPEN, secondary: ACCOUNT
  },
  [CONNECTION.NEW]: {
    status: NOT_SET_UP,
    title: 'Get the Locke app',
    text: 'This extension needs it to work',
    primary: DOWNLOAD, secondary: HAVE_IT
  },
  [CONNECTION.REMOVED]: {
    status: DISCONNECTED,
    title: 'Locke is gone',
    text: 'It’s no longer on this computer',
    primary: DOWNLOAD, secondary: OPEN
  },
  [CONNECTION.CLOSED]: {
    status: DISCONNECTED,
    title: 'Locke is closed',
    text: 'Open the app to reconnect',
    primary: OPEN, secondary: DOWNLOAD
  },
  [CONNECTION.STUCK]: {
    status: DISCONNECTED,
    title: 'Restart Locke',
    text: 'Quit the app, then open it again',
    primary: OPEN
  },
  [CONNECTION.APPROVE]: {
    status: DISCONNECTED,
    title: 'Allow this browser',
    text: 'Open Locke and select Allow',
    primary: OPEN
  },
  [CONNECTION.SIGNED_OUT]: {
    status: 'Signed out',
    title: 'Sign in to Locke',
    text: 'Open the app and sign in',
    primary: OPEN
  },
  [CONNECTION.UPDATE]: {
    status: DISCONNECTED,
    title: 'Update Locke',
    text: 'Then open the app again',
    primary: OPEN, secondary: DOWNLOAD
  },
  [CONNECTION.EXTENSION]: {
    status: DISCONNECTED,
    title: 'Please try again',
    text: 'Close this and open it again',
    primary: OPEN, note: 'Or reload this extension'
  }
};

const consentCopy = (notSetUp) => ({
  status: notSetUp ? NOT_SET_UP : DISCONNECTED,
  title: 'Allow Locke here',
  text: 'It needs your OK to check messages',
  primary: ALLOW,
  ...(notSetUp ? { secondary: DOWNLOAD } : {})
});

// This session's counts, in the order they are said. All five come from real
// answers by the app (shared/screening.js `tallyFromReceipt`). "Sent" and "held
// back" are opposite outcomes and never share a word.
const COUNTS = [
  ['redactedItems', 'masked'],
  ['blockedSends', 'blocked'],
  ['uncheckedSends', 'sent, not fully checked', 'warn'],
  ['pausedSends', 'sent while paused', 'warn'],
  ['withheldItems', 'held back (files)']
];
export function sessionFor(state) {
  return COUNTS.map(([key, label, sign = 'ok']) => ({ count: (Number(state?.[key]) || 0).toLocaleString(), label, sign }))
    .filter(({ count }) => count !== '0');
}

// What "Connected" goes on to say. First, something that just happened to one
// message: the code decides which way round it went, held or sent without a
// check. Then a page behind the popup that is cut off from the extension. Then
// this session's counts, the first one as the title.
function connectedCopy(state, page) {
  const failure = state?.lastCaptureFailure;
  if (failure && typeof failure === 'object' && typeof failure.at === 'number') {
    if (failure.code === 'sent-paused') {
      return { title: 'Locke is paused', text: 'A message was sent unchecked', sign: 'warn' };
    }
    if (failure.code === 'sent-unscreened') {
      return { title: 'Not fully checked', text: 'Locke let a message through anyway', sign: 'warn' };
    }
    return {
      title: 'Message not sent', text: 'Reload the page and try again', sign: 'warn',
      ...(page?.page === PAGE.SILENT ? { primary: RELOAD } : {})
    };
  }
  if (page?.page === PAGE.SILENT) {
    return { title: 'Reload this page', text: 'It isn’t connected to Locke yet', sign: 'warn', primary: RELOAD };
  }
  const [first, ...rest] = sessionFor(state);
  if (!first) return {};
  return {
    title: first.count,
    isCount: true,
    sign: first.sign,
    text: `${first.label} this session`,
    note: rest.map(({ count, label }) => `${count} ${label}`).join(' · ')
  };
}

// The row about the page behind the popup: only while Locke is connected, and
// only on an AI site. "Connected", again, and nothing more.
function pageRow(page) {
  if (!page || page.page === PAGE.SILENT) return null;
  return {
    name: page.name,
    page: page.page,
    text: page.page === PAGE.ON ? 'This page is connected' : 'Turned off in Locke'
  };
}

// The private-windows hint: on a team-locked PC where this extension is not
// allowed in private windows, those are not covered. Only the person can switch
// it on, so these are their browser's own words for the switch.
const PRIVATE_STEPS = {
  chrome: ['Extensions, then Locke, then Details', 'Turn on “Allow in Incognito”'],
  edge: ['Extensions, then Locke, then Details', 'Turn on “Allow in InPrivate”'],
  firefox: ['Add-ons and themes, then Locke', 'Next to “Run in Private Windows”, choose Allow']
};

export function privateHintFor(state) {
  const hint = state?.privateWindows;
  if (!hint || typeof hint !== 'object') return null;
  return {
    title: 'Private windows aren’t covered',
    body: 'AI sites may not load there until you allow Locke.',
    steps: PRIVATE_STEPS[hint.browser] ?? PRIVATE_STEPS.chrome
  };
}

// The colour of the dot and of the line under the title; `idle` is grey.
function signFor(connection, state) {
  if (connection === CONNECTION.CHECKING || connection === CONNECTION.NEW) return 'idle';
  if (connection === CONNECTION.CONSENT && state.notSetUp === true) return 'idle';
  return isDisconnected(connection) ? 'off' : 'ok';
}

// Everything the popup renders, from one state object and what page-check.js
// found behind the popup.
export function copyFor(state, page = null) {
  const connection = connectionFor(state);
  const connected = connection === CONNECTION.CONNECTED;
  return {
    connection,
    note: '',
    secondary: null,
    isCount: false,
    sign: signFor(connection, state),
    ...(connection === CONNECTION.CONSENT ? consentCopy(state.notSetUp === true) : COPY[connection]),
    ...(connected ? connectedCopy(state, page) : {}),
    page: connected ? pageRow(page) : null
  };
}
