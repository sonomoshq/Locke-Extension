// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Where this browser stands with the Locke app, as one word. The toolbar alert,
// the popup and the "Open Locke" page all read it from here, so they cannot
// tell the person different things.
//
// How "never had Locke", "had it" and "closed" are told apart, in every browser:
//   - the browser itself says whether Locke's connector is registered on this
//     computer (`appMissing`); it is, once Locke has been installed and opened;
//   - `notSetUp` is true until this browser profile first reaches Locke.
// Safari carries the extension inside the Locke app, so there the app always
// exists and only "closed" can happen.
import { SCREENING, STATUS } from './constants.js';

export const CONNECTION = Object.freeze({
  CHECKING: 'checking',     // no answer yet
  CONNECTED: 'connected',
  NEW: 'new',               // never had Locke here: download it
  REMOVED: 'removed',       // had Locke, and it is gone: download it again
  CLOSED: 'closed',         // Locke is on this computer but not running: open it
  STUCK: 'stuck',           // running, but not answering: restart it
  APPROVE: 'approve',       // running or not, it has not allowed this extension
  SIGNED_OUT: 'signed-out',
  CONSENT: 'consent',       // Firefox and Edge: data sharing not allowed yet
  UPDATE: 'update',         // app and extension versions do not match
  EXTENSION: 'extension'    // the extension itself did not answer
});

export function connectionFor(state) {
  const status = state?.status ?? STATUS.UNKNOWN;
  const error = state?.error;
  if (error === 'data-consent-required') return CONNECTION.CONSENT;
  if (error === 'worker-error') return CONNECTION.EXTENSION;
  if (error === 'bridge-protocol-mismatch') return CONNECTION.UPDATE;
  if (status === STATUS.UNKNOWN) return CONNECTION.CHECKING;
  if (status === STATUS.NO_BRIDGE) {
    if (state.notSetUp === true) return CONNECTION.NEW;
    if (state.appMissing === true) return CONNECTION.REMOVED;
    return state.noBridgeKind === 'forbidden' ? CONNECTION.APPROVE : CONNECTION.CLOSED;
  }
  if (state.lastCaptureFailure?.code === 'locke-signed-out') return CONNECTION.SIGNED_OUT;
  if (status === STATUS.CONNECTED || status === STATUS.WARMING) {
    return state.screening === SCREENING.UNAVAILABLE || error === 'bridge-error'
      ? CONNECTION.STUCK : CONNECTION.CONNECTED;
  }
  return error === 'timeout' ? CONNECTION.STUCK : CONNECTION.CLOSED;
}

// The one alert: everything except "connected" and "no answer yet".
export const isDisconnected = (connection) =>
  connection !== CONNECTION.CONNECTED && connection !== CONNECTION.CHECKING;
