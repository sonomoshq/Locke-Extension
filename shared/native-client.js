// Copyright © 2026 Sonomos, Inc. All rights reserved.
import { ext, isSafari } from './browser.js';
import { BRIDGE_MSG, NATIVE_HOST } from './constants.js';
import { consentIsCurrent, DATA_CONSENT_REQUIRED, requiresDataConsent, onDataConsentChanged, readDataConsent } from './data-consent.js';

// One port per request: closing it releases the browser's host process as
// well as our callbacks. Abandoning sendNativeMessage only releases neither.
// No shared connection survives a timeout, and no captured bytes are retried.
export function nativeRequest(payload, timeoutMs, timeoutCode) {
  if (isSafari()) return sendToContainingApp(payload, timeoutMs, timeoutCode);
  // Keep Chrome's synchronous port creation unchanged. Firefox and Edge check the
  // persisted choice at the LAST boundary before any native app receives data.
  if (!requiresDataConsent()) return connect(payload, timeoutMs, timeoutCode);
  return readDataConsent().then(consent => {
    if (!consent.granted || !consentIsCurrent(consent)) throw new Error(DATA_CONSENT_REQUIRED);
    // The disabled-sites acknowledgement is optional settings/interaction
    // metadata. Health and request screening still work without sending it.
    const outgoing = payload.type === 'status' && !consent.technical
      ? { type: 'status' } : payload;
    return connect(outgoing, timeoutMs, timeoutCode, consent);
  });
}

function connect(payload, timeoutMs, timeoutCode, consent) {
  return new Promise((resolve, reject) => {
    let port;
    let settled = false;
    let unsubscribe = () => {};
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      if (port) {
        port.onMessage.removeListener(onMessage);
        port.onDisconnect.removeListener(onDisconnect);
        try { port.disconnect(); } catch { /* already disconnected */ }
      }
      if (error) reject(error); else resolve(value);
    };
    const onMessage = (response) => finish(null, response);
    const onDisconnect = () => {
      // Chromium exposes lastError only inside this callback; Firefox uses
      // port.error. Consume it before cleanup so neither browser loses it.
      const error = ext.runtime.lastError || port?.error;
      finish(new Error(error?.message || 'Native host disconnected.'));
    };
    const timer = setTimeout(() => finish(new Error(timeoutCode)), timeoutMs);
    if (consent) {
      unsubscribe = onDataConsentChanged(() => finish(new Error(DATA_CONSENT_REQUIRED)));
      if (!consentIsCurrent(consent)) { finish(new Error(DATA_CONSENT_REQUIRED)); return; }
    }
    try {
      port = ext.runtime.connectNative(NATIVE_HOST);
      port.onMessage.addListener(onMessage);
      port.onDisconnect.addListener(onDisconnect);
      port.postMessage(payload);
    } catch (error) {
      finish(error instanceof Error ? error : new Error('native-error'));
    }
  });
}

// Safari has no registered native hosts. A message goes to the extension handler
// inside the app that carries this extension (safari/SafariWebExtensionHandler.swift),
// whatever name is given, and only sendNativeMessage returns that handler's
// answer: a connectNative port hears only what the app pushes on its own.
function sendToContainingApp(payload, timeoutMs, timeoutCode) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutCode)), timeoutMs);
    ext.runtime.sendNativeMessage(NATIVE_HOST, payload)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

// ── text being typed, for the highlight ─────────────────────────────
//
// The one request that shares a port: it comes every second or so while someone
// types, and a host process per pause would cost more than the check. The port
// closes after PREVIEW_IDLE_MS without a question. Any trouble closes it and
// fails what is waiting; nothing is retried here, and captures never use it.
const PREVIEW_TIMEOUT_MS = 10_000;
const PREVIEW_IDLE_MS = 30_000;
let preview = null; // { port, waiting: Map<callId, {resolve, reject, timer}>, idle }
let nextPreviewId = 1;

function closePreview(line, code) {
  if (preview === line) preview = null;
  clearTimeout(line.idle);
  for (const call of line.waiting.values()) { clearTimeout(call.timer); call.reject(new Error(code)); }
  line.waiting.clear();
  try { line.port.disconnect(); } catch { /* already gone */ }
}

function openPreview() {
  const line = { port: ext.runtime.connectNative(NATIVE_HOST), waiting: new Map(), idle: 0 };
  line.port.onMessage.addListener((reply) => {
    const call = line.waiting.get(reply?.callId);
    // A host that predates `preview` cannot read the message, so it cannot say
    // which call it is refusing.
    if (!call) { if (reply?.type === 'error') closePreview(line, 'preview-unsupported'); return; }
    line.waiting.delete(reply.callId);
    clearTimeout(call.timer);
    if (reply.type === BRIDGE_MSG.PREVIEW && Array.isArray(reply.spans)) call.resolve(reply.spans);
    else call.reject(new Error(typeof reply.code === 'string' ? reply.code : 'preview-failed'));
  });
  line.port.onDisconnect.addListener(() => {
    void ext.runtime.lastError; // read, or Chromium logs it as unchecked
    closePreview(line, 'preview-unavailable');
  });
  return line;
}

// Resolves with `[start, end, placeholder]` spans; rejects with a code.
export async function previewText(text) {
  // The consent those copies collect names requests that are sent, not text
  // still being typed (content/content-script.js relayPreview).
  if (requiresDataConsent()) throw new Error('preview-unsupported');
  const callId = nextPreviewId++;
  const payload = { type: BRIDGE_MSG.PREVIEW, callId, text };
  if (isSafari()) {
    const reply = await sendToContainingApp(payload, PREVIEW_TIMEOUT_MS, 'preview-timeout');
    if (reply?.type === BRIDGE_MSG.PREVIEW && Array.isArray(reply.spans)) return reply.spans;
    throw new Error(reply?.callId === callId && typeof reply.code === 'string' ? reply.code : 'preview-unsupported');
  }
  const line = preview || (preview = openPreview());
  clearTimeout(line.idle);
  line.idle = setTimeout(() => closePreview(line, 'preview-timeout'), PREVIEW_IDLE_MS);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => closePreview(line, 'preview-timeout'), PREVIEW_TIMEOUT_MS);
    line.waiting.set(callId, { resolve, reject, timer });
    try { line.port.postMessage(payload); } catch { closePreview(line, 'preview-unavailable'); }
  });
}
