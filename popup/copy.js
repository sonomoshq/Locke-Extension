// Copyright © 2026 Sonomos, Inc. All rights reserved.
// What the popup says, as pure functions of the background state, pinned by
// test. Two rules:
//
//   - Short. A title, one short line, the button that fixes it, and below that
//     what it means meanwhile, as separate facts of a few words. No paragraphs.
//   - Never more comfortable than the truth. "Connected" says the app is
//     reachable and nothing more; when requests are being held, or went out
//     unchecked, the text says which.
import { CONNECTION, connectionFor } from '../shared/connection.js';
import { SCREENING } from '../shared/constants.js';

// Fixed addresses, never derived from anything. OPEN goes through our own page
// because a popup closes the moment the browser asks "Open Locke?", and that
// page can also offer the download when nothing opens.
export const OPEN = Object.freeze({ label: 'Open Locke', href: 'open.html' });
export const DOWNLOAD = Object.freeze({ label: 'Download Locke', href: 'https://sonomos.ai/downloads/' });
export const ACCOUNT = Object.freeze({ label: 'My account', href: 'https://my.sonomos.ai/' });
export const ALLOW = Object.freeze({ label: 'Review and allow', href: 'consent.html' });

const DISCONNECTED = 'Locke is disconnected';

// A fact is a few words with a mark: `hold`, `warn`, `off` or `reload`
// (popup.css draws them).
const fact = (kind, text) => ({ kind, text });
const HELD = fact('hold', 'AI messages are held');
const facts = (label, ...items) => ({ label, items });
// Not "everything you send": an address-bar search still goes out (HONEST.md).
const UNTIL_THEN = facts('Until then', HELD, fact('warn', 'Some websites may not work'));
const UNPROTECTED = facts('Until then', fact('off', 'This browser isn’t protected'));

const COPY = {
  [CONNECTION.CHECKING]: { title: 'Checking…', text: '', primary: OPEN },
  [CONNECTION.CONNECTED]: {
    title: 'Connected to Locke',
    text: 'Works with your Locke desktop app.',
    primary: OPEN, secondary: ACCOUNT
  },
  [CONNECTION.NEW]: {
    title: 'Get the Locke app',
    text: 'This extension needs it to work.',
    primary: DOWNLOAD, secondary: OPEN, facts: UNPROTECTED
  },
  [CONNECTION.REMOVED]: {
    title: DISCONNECTED,
    text: 'It’s no longer on this computer.',
    primary: DOWNLOAD, secondary: OPEN, facts: UNTIL_THEN
  },
  [CONNECTION.CLOSED]: {
    title: DISCONNECTED,
    text: 'Open the app to reconnect.',
    primary: OPEN, secondary: DOWNLOAD, facts: UNTIL_THEN
  },
  [CONNECTION.STUCK]: {
    title: DISCONNECTED,
    text: 'Quit Locke, then open it again.',
    primary: OPEN, facts: UNTIL_THEN
  },
  [CONNECTION.APPROVE]: {
    title: DISCONNECTED,
    text: 'Open Locke and select Allow.',
    primary: OPEN, facts: UNTIL_THEN
  },
  // Ordinary websites are not held in this state, so it does not say they are.
  [CONNECTION.SIGNED_OUT]: {
    title: 'Locke is signed out',
    text: 'Open Locke and sign in.',
    primary: OPEN, facts: facts('Until then', HELD)
  },
  [CONNECTION.UPDATE]: {
    title: DISCONNECTED,
    text: 'Update Locke, then open it again.',
    primary: OPEN, secondary: DOWNLOAD, facts: UNTIL_THEN
  },
  [CONNECTION.EXTENSION]: {
    title: DISCONNECTED,
    text: 'Close this and open it again.',
    primary: OPEN, facts: facts('Still disconnected?', fact('reload', 'Reload this extension'))
  }
};

const consentCopy = (notSetUp) => ({
  title: 'Allow Locke to work here',
  text: 'It needs your OK to check messages.',
  primary: ALLOW,
  facts: notSetUp ? UNPROTECTED : UNTIL_THEN,
  ...(notSetUp ? { secondary: DOWNLOAD } : {})
});

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// This session's counts, one entry each; empty when nothing happened. All five come from real answers by the app
// (shared/screening.js `tallyFromReceipt`). "Sent" and "held back" are opposite
// outcomes and never share a word.
export function sessionFor(state) {
  const count = (key) => Number(state?.[key]) || 0;
  const parts = [];
  if (count('blockedSends')) parts.push(`${count('blockedSends')} blocked`);
  if (count('redactedItems')) parts.push(`${plural(count('redactedItems'), 'detail', 'details')} masked`);
  if (count('uncheckedSends')) parts.push(`${count('uncheckedSends')} sent without a full check`);
  if (count('pausedSends')) parts.push(`${count('pausedSends')} sent while Locke was paused`);
  if (count('withheldItems')) parts.push(`${plural(count('withheldItems'), 'attachment', 'attachments')} held back`);
  return parts;
}

// Something that just happened to one message, while Locke is connected. The
// code decides which way round it went: held, or sent without a check. With no
// such event and nothing checked yet, the standing advice: a page opened before
// the extension was last started is cut off from it until it is reloaded, and
// nothing here can see that page.
function recentFor(state) {
  const failure = state?.lastCaptureFailure;
  if (!failure || typeof failure !== 'object' || typeof failure.at !== 'number') {
    return state.screening === SCREENING.AVAILABLE
      ? null : facts('Pages already open?', fact('reload', 'Reload them once'));
  }
  if (failure.code === 'sent-paused') {
    return facts('A recent message', fact('warn', 'Sent without a check'), fact('hold', 'Locke is paused'));
  }
  if (failure.code === 'sent-unscreened') {
    return facts('A recent message', fact('warn', 'Sent without a full check'), fact('off', 'Locke is set to allow this'));
  }
  return facts('A recent message', fact('hold', 'Not sent: Locke couldn’t check it'), fact('reload', 'Reload the page and try again'));
}

// The private-windows hint: on a team-locked PC where this extension is not
// allowed in private windows, those are not covered. Only the person can switch
// it on, so these are their browser's own words for the switch.
const PRIVATE_STEPS = {
  chrome: ['Open Extensions, choose Locke, then Details.', 'Turn on “Allow in Incognito”.'],
  edge: ['Open Extensions, choose Locke, then Details.', 'Turn on “Allow in InPrivate”.'],
  firefox: ['Open Add-ons and themes, then choose Locke.', 'Next to “Run in Private Windows”, choose Allow.']
};

export function privateHintFor(state) {
  const hint = state?.privateWindows;
  if (!hint || typeof hint !== 'object') return null;
  return {
    title: 'Private windows aren’t covered yet',
    body: 'AI sites may not load properly until you allow Locke there.',
    steps: PRIVATE_STEPS[hint.browser] ?? PRIVATE_STEPS.chrome
  };
}

// Everything the popup renders, from one state object.
export function copyFor(state) {
  const connection = connectionFor(state);
  const copy = connection === CONNECTION.CONSENT ? consentCopy(state.notSetUp === true) : COPY[connection];
  return {
    connection,
    title: copy.title,
    text: copy.text,
    primary: copy.primary,
    secondary: copy.secondary ?? null,
    facts: connection === CONNECTION.CONNECTED ? recentFor(state) : copy.facts ?? null,
    session: sessionFor(state)
  };
}
