// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// A stand-in for the browser's window / MessageChannel plumbing, so the real
// shim.js and content-script.js can be evaluated in a `vm` context and talk to
// each other (or to a test) the way they do in a page.
//
// The page ⇄ shim channel is a MessagePort handed over once in a window
// message (see content/shim.js, "the private channel"). Node's own MessagePort
// is a poor fit for a vm sandbox (brand checks, cross-realm events, no
// `source`), so these are small classes with the same surface the scripts use:
//
//   FakeWindow          addEventListener / removeEventListener, and a dispatch
//                       that honours capture order, stopImmediatePropagation
//                       and listener removal.
//   MessagePort         postMessage / onmessage / close, delivered
//                       SYNCHRONOUSLY. The test harnesses it replaces called the
//                       shim's listeners synchronously, and many assertions
//                       depend on config having landed by the time the world is
//                       returned.
//   MessageEvent        data / ports / source getters on the PROTOTYPE, like the
//                       real one, because the shim reads them through getters it
//                       captured at load.
//
// A real browser gives each JS world its own copy of these classes (so a page
// that rewrites `MessageEvent.prototype` does not touch the extension's
// isolated world). `makeBrowserClasses()` makes one set per world; a port
// transferred between worlds is re-wrapped in the receiving world's class with
// `MessagePort.adopt`. The default exports are one shared set for tests that
// only need a single world.
//
// Nothing here is shipped; it is only loaded by tests.
import vm from 'node:vm';

// Every port's state, shared by every world's class (a transferred port is the
// same endpoint wearing another world's wrapper).
const portStates = new WeakMap();
const newState = () => ({
  peer: null, onmessage: null, closed: false, realm: null, sendHook: null, sent: [], owner: null
});

// The browser classes, as a factory: one call per world.
export function makeBrowserClasses() {
  // `isTrusted`, the way a browser has it: an unforgeable accessor on every
  // event instance, ONE getter function shared by all of them, true only for an
  // event the browser itself made. A test says `{ trusted: true }` for the
  // content script's real window message (what `window.postMessage` produces);
  // an event built and dispatched by page code is never trusted.
  const trustedEvents = new WeakSet();
  const isTrustedGetter = function isTrusted() { return trustedEvents.has(this); };

  class TestEvent extends Event {
    #stopped = false;
    constructor(type, init = {}) {
      super(type);
      if (init && init.trusted === true) trustedEvents.add(this);
      Object.defineProperty(this, 'isTrusted', { get: isTrustedGetter, enumerable: true, configurable: false });
    }
    stopImmediatePropagation() { this.#stopped = true; }
    get immediateStopped() { return this.#stopped; }
  }

  class MessageEvent extends TestEvent {
    #init;
    constructor(type, init = {}) { super(type, init); this.#init = init; }
    get data() { return this.#init.data; }
    get ports() { return Object.freeze([...(this.#init.ports || [])]); }
    get source() { return this.#init.source ?? null; }
  }

  const stateOf = (port) => portStates.get(port);

  class MessagePort {
    static EventClass = MessageEvent;
    constructor(state = newState()) { portStates.set(this, state); state.owner = this; }
    static pair() {
      const a = new MessagePort();
      const b = new MessagePort();
      stateOf(a).peer = stateOf(b);
      stateOf(b).peer = stateOf(a);
      return [a, b];
    }
    // A transfer into this world: the same endpoint, wrapped in this world's class.
    static adopt(port) { return new MessagePort(stateOf(port)); }

    postMessage(data) {
      const state = stateOf(this);
      if (state.sendHook) state.sendHook(data);
      state.sent.push(data);
      const peer = state.peer;
      if (state.closed || !peer || peer.closed || typeof peer.onmessage !== 'function') return;
      const Event_ = peer.owner.constructor.EventClass;
      peer.onmessage(new Event_('message', { data: peer.realm ? peer.realm(data) : data }));
    }
    get onmessage() { return stateOf(this).onmessage; }
    set onmessage(fn) { stateOf(this).onmessage = typeof fn === 'function' ? fn : null; }
    close() { const s = stateOf(this); s.closed = true; s.onmessage = null; }

    // Test seams, not part of the browser's port:
    // messages arriving here are re-created in another realm (a structured
    // clone landing in the receiving global);
    receiveIn(cloner) { stateOf(this).realm = cloner; }
    // called with every message this port is asked to send, before delivery —
    // a hook that throws simulates a port the browser refuses;
    set sendHook(fn) { stateOf(this).sendHook = fn; }
    // and everything this port was asked to send, in order.
    get sent() { return stateOf(this).sent; }
    get closed() { return stateOf(this).closed; }
  }

  return { TestEvent, MessageEvent, MessagePort };
}

export const { TestEvent, MessageEvent, MessagePort } = makeBrowserClasses();

// Re-create `value` with the constructors of another realm (a vm context), the
// way a structured clone does. Preserves undefined, NaN and Infinity, which a
// JSON round trip would not.
// The realm's own Object and Array, read ONCE per context. A hostile page may
// replace the globals later; the harness must keep using the real ones.
const realmCtors = new WeakMap();
function ctorsOf(context) {
  let c = realmCtors.get(context);
  if (!c) {
    c = { O: vm.runInContext('Object', context), A: vm.runInContext('Array', context) };
    realmCtors.set(context, c);
  }
  return c;
}

export function cloneIntoRealm(context, value) {
  const { O, A } = ctorsOf(context);
  const walk = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) { const out = new A(); for (let i = 0; i < v.length; i++) out[i] = walk(v[i]); return out; }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const out = new O();
    for (const k of Object.keys(v)) out[k] = walk(v[k]);
    return out;
  };
  return walk(value);
}

export class FakeWindow {
  #listeners = [];
  // Every event this window was asked to dispatch, so a test can show what a
  // page would have seen.
  seen = [];
  constructor() {
    this.addEventListener = (type, fn, options) => {
      const capture = options === true || (options && options.capture === true);
      if (typeof fn === 'function') this.#listeners.push({ type, fn, capture });
    };
    this.removeEventListener = (type, fn, options) => {
      const capture = options === true || (options && options.capture === true);
      this.#listeners = this.#listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
    };
  }
  get listenerCount() { return this.#listeners.filter((l) => l.type === 'message').length; }
  // Dispatch like the browser: at the target, capture listeners first, then the
  // rest, each group in registration order; stopImmediatePropagation ends it.
  dispatch(event) {
    this.seen.push(event);
    const ordered = [...this.#listeners.filter((l) => l.capture), ...this.#listeners.filter((l) => !l.capture)];
    for (const l of ordered) {
      if (l.type !== event.type) continue;
      if (!this.#listeners.includes(l)) continue; // removed mid-dispatch
      l.fn(event);
      if (event.immediateStopped) break;
    }
  }
}
