// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Classifies the running browser from its user-agent string (plus the
// `navigator.brave` object, the only reliable Brave signal — Brave ships a
// stock Chrome UA). The id feeds the presence heartbeat to the Locke desktop
// app so its UI can say which browsers are connected; it is a display hint,
// never a security decision.
//
// Token order matters: Edge, Opera, and Vivaldi all embed `Chrome/` in their
// UAs, so their own tokens must be checked before the generic Chrome match.

/**
 * @param {string} userAgent - navigator.userAgent (or any UA string).
 * @param {object} [nav] - navigator-like object; only `.brave` is consulted.
 * @returns {'chrome'|'edge'|'firefox'|'opera'|'vivaldi'|'brave'|'safari'|'other'}
 */
export function detectBrowser(userAgent, nav) {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  if (ua.includes('Firefox/')) return 'firefox';
  if (ua.includes('Edg/')) return 'edge';
  if (ua.includes('OPR/')) return 'opera';
  if (ua.includes('Vivaldi/')) return 'vivaldi';
  if (nav && nav.brave) return 'brave';
  if (ua.includes('Chrome/')) return 'chrome';
  // Last: every Chromium UA above also says `Safari/`. `Version/` is Safari's own.
  if (ua.includes('Version/') && ua.includes('Safari/')) return 'safari';
  return 'other';
}

/**
 * The browser name the native host's `extension-live` message carries: exactly
 * one of 'chrome' | 'edge' | 'firefox'.
 *
 * Firefox is told by the build (the Firefox build is the one whose runtime has
 * `getBrowserInfo`), not by the user-agent. Chrome and Edge run the SAME
 * chromium build, so the build cannot tell them apart: the Edge Add-ons copy
 * is known by its store id, and a Chrome Web Store copy running in Edge (which
 * is how a fleet is advised to install it) only by the `Edg/` token. Every
 * other Chromium browser (Brave, Opera, Vivaldi ...) says 'chrome', which is
 * what its engine is; the proxy matches the browser's own image name, so a
 * browser that is not Chrome, Edge or Firefox never matches and is not handed
 * anything.
 *
 * @param {{ firefox: boolean, edgeAddonsCopy: boolean, userAgent?: string, nav?: object }} how
 * @returns {'chrome'|'edge'|'firefox'}
 */
export function liveBrowserName({ firefox, edgeAddonsCopy, userAgent, nav }) {
  if (firefox) return 'firefox';
  if (edgeAddonsCopy || detectBrowser(userAgent, nav) === 'edge') return 'edge';
  return 'chrome';
}
