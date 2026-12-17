// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// A "tripwire" for content/shim.js, run only by tests.
//
// WHY. The shim runs in the page's own JavaScript world, so a page can replace
// any built-in the shim calls AFTER the shim has loaded: `String.prototype.endsWith`,
// `Map.prototype.set`, `Array.prototype[Symbol.iterator]`, `Promise.prototype.then`,
// the getters on `URL.prototype`, `Function.prototype.call`, and so on. Review
// finding R12-2 showed that a replaced `endsWith` made every host look like one
// of Sonomos's own (nothing held) and a replaced `Map.prototype.set` handed the
// page the function that resolves a held request. Every decision the shim makes
// must therefore use the built-ins as they were at load (a private, captured
// copy), never a lookup that goes through something the page can change.
//
// HOW. After the shim has loaded in a vm context, this wraps every method,
// getter and setter on the built-ins and classes the shim can reach (and the
// hooks the language itself consults: the iterator protocol, `then`, species,
// `constructor`, RegExp symbols) with a function that works exactly like the
// original but writes down a violation when the CALLER is content/shim.js. The
// shim's captured copies are the originals themselves, so they never pass
// through a wrapper. A violation is therefore "the shim looked something up
// through a place a page could have changed".
//
// It only sees code that runs, so it is as good as the tests that drive the
// shim, which is why tests/shim.test.js runs under it.
import vm from 'node:vm';

const SHIM_FILE = 'content/shim.js';

// The names are for the report only.
const SCRIPT = `(function (wrap, wrapAccessor, wrapSymbol) {
  const names = (o) => Object.getOwnPropertyNames(o);
  const all = (o) => Reflect.ownKeys(o);
  const protos = {
    'String.prototype': String.prototype,
    'Array.prototype': Array.prototype,
    'Set.prototype': Set.prototype,
    'Map.prototype': Map.prototype,
    'WeakMap.prototype': WeakMap.prototype,
    'WeakSet.prototype': WeakSet.prototype,
    'RegExp.prototype': RegExp.prototype,
    'Object.prototype': Object.prototype,
    'Function.prototype': Function.prototype,
    'Promise.prototype': Promise.prototype,
    'Number.prototype': Number.prototype,
    'Boolean.prototype': Boolean.prototype,
    'Symbol.prototype': Symbol.prototype,
    'Error.prototype': Error.prototype,
    'Date.prototype': Date.prototype,
    'ArrayBuffer.prototype': ArrayBuffer.prototype,
    'DataView.prototype': DataView.prototype,
    'TypedArray.prototype': Object.getPrototypeOf(Uint8Array.prototype),
    'Uint8Array.prototype': Uint8Array.prototype,
    'ArrayIterator.prototype': Object.getPrototypeOf([][Symbol.iterator]()),
    'SetIterator.prototype': Object.getPrototypeOf(new Set()[Symbol.iterator]()),
    'MapIterator.prototype': Object.getPrototypeOf(new Map()[Symbol.iterator]()),
    'StringIterator.prototype': Object.getPrototypeOf(''[Symbol.iterator]()),
    'RegExpStringIterator.prototype': Object.getPrototypeOf(/x/[Symbol.matchAll]('x'))
  };
  const statics = {
    Object, Array, String, Number, Math, JSON, Reflect, Promise, Date, Symbol, ArrayBuffer, Uint8Array,
    Function, RegExp, Set, Map, WeakMap, Error, Boolean, DataView
  };
  const skip = new Set(['constructor', 'prototype', 'caller', 'callee', 'arguments', 'length', 'name']);
  const wrapOwn = (label, target, withSymbols, isProto) => {
    for (const key of (withSymbols ? all(target) : names(target))) {
      // length and name are plain data on a function but real getters on
      // %TypedArray%.prototype and the like, which is the case that matters.
      if (typeof key === 'string' && skip.has(key) && !(isProto && (key === 'length'))) continue;
      let d;
      try { d = Object.getOwnPropertyDescriptor(target, key); } catch { continue; }
      if (!d || !d.configurable) continue;
      const label2 = label + '.' + String(key);
      if ('value' in d) {
        if (typeof d.value === 'function') {
          try { Object.defineProperty(target, key, { ...d, value: wrap(label2, d.value) }); } catch { /* sealed */ }
        }
      } else {
        const next = { ...d };
        if (d.get) next.get = wrap(label2 + ' [get]', d.get);
        if (d.set) next.set = wrap(label2 + ' [set]', d.set);
        try { Object.defineProperty(target, key, next); } catch { /* sealed */ }
      }
    }
  };
  for (const [label, proto] of Object.entries(protos)) wrapOwn(label, proto, true, true);
  for (const [label, fn] of Object.entries(statics)) wrapOwn(label, fn, true);
  // Things the language reads without being asked.
  wrapSymbol('Object.prototype.then', Object.prototype, 'then');
  wrapSymbol('Promise.prototype.constructor', Promise.prototype, 'constructor');
  wrapSymbol('Array.prototype.constructor', Array.prototype, 'constructor');
  wrapSymbol('TypedArray.prototype.constructor', Object.getPrototypeOf(Uint8Array.prototype), 'constructor');
  wrapSymbol('Uint8Array.prototype.constructor', Uint8Array.prototype, 'constructor');
  wrapSymbol('ArrayBuffer.prototype.constructor', ArrayBuffer.prototype, 'constructor');
  wrapSymbol('RegExp.prototype.constructor', RegExp.prototype, 'constructor');
  wrapSymbol('Object.prototype.toJSON', Object.prototype, 'toJSON');
  for (const [name, fn] of [['Array', Array], ['Promise', Promise], ['RegExp', RegExp], ['ArrayBuffer', ArrayBuffer]]) {
    wrapSymbol(name + '[Symbol.species]', fn, Symbol.species);
  }
  // Indexed reads/writes that fall through to the prototype.
  for (const idx of ['0', '1', '2', '3']) {
    wrapSymbol('Object.prototype[' + idx + ']', Object.prototype, idx);
    wrapSymbol('Array.prototype[' + idx + ']', Array.prototype, idx);
  }
  void wrapAccessor;
})`;

// Every host-realm class prototype this module has wrapped, so the wrappers can
// be taken off again. The classes are shared by every test world: a shim that
// loads while the wrappers are on would capture a WRAPPER as its private copy
// and then report its own legitimate calls. Tests call removeClassTripwires()
// before loading a shim and installTripwires() after.
const wrappedClasses = [];
export function removeClassTripwires() {
  while (wrappedClasses.length > 0) {
    const { proto, key, original } = wrappedClasses.pop();
    try { Object.defineProperty(proto, key, original); } catch { /* not ours to change */ }
  }
}

// Wrap a host-realm class's prototype (URL, Headers, Request, Blob, ...): its
// methods AND getters, because a page can replace either.
function wrapClassPrototype(label, proto, wrap) {
  if (!proto) return;
  for (const key of Reflect.ownKeys(proto)) {
    if (key === 'constructor') continue;
    const d = Object.getOwnPropertyDescriptor(proto, key);
    if (!d || !d.configurable) continue;
    const name = `${label}.${String(key)}`;
    try {
      if ('value' in d) {
        if (typeof d.value === 'function') {
          Object.defineProperty(proto, key, { ...d, value: wrap(name, d.value) });
          wrappedClasses.push({ proto, key, original: d });
        }
      } else {
        const next = { ...d };
        if (d.get) next.get = wrap(`${name} [get]`, d.get);
        if (d.set) next.set = wrap(`${name} [set]`, d.set);
        Object.defineProperty(proto, key, next);
        wrappedClasses.push({ proto, key, original: d });
      }
    } catch { /* not ours to change */ }
  }
}

// `context` is the vm context the shim was loaded into; `classes` are the
// host-realm classes handed to it as globals. `report(violation)` gets
// { what, at } for each call the shim made through a replaceable built-in.
export function installTripwires(context, classes, report) {
  const callerIsShim = () => {
    // Structured frames (no string formatting): this runs on every call to a
    // wrapped built-in, so it has to be cheap.
    const keepPrepare = Error.prepareStackTrace;
    const keepLimit = Error.stackTraceLimit;
    Error.prepareStackTrace = (_, sites) => sites;
    Error.stackTraceLimit = 6;
    const holder = {};
    Error.captureStackTrace(holder, callerIsShim);
    const sites = holder.stack;
    Error.prepareStackTrace = keepPrepare;
    Error.stackTraceLimit = keepLimit;
    if (!Array.isArray(sites)) return null;
    // sites[0] is the wrapper, sites[1] whoever called it. A native built-in in
    // between (`Array.map`, which is where a getter the language reads for us is
    // called from) is skipped: the first frame with a source file decides.
    for (let i = 1; i < sites.length; i += 1) {
      const file = sites[i].getFileName();
      if (sites[i].isNative() || !file) continue;
      return file === SHIM_FILE ? `${SHIM_FILE}:${sites[i].getLineNumber()}` : null;
    }
    return null;
  };
  const wrap = (what, original) => {
    const wrapped = function (...args) {
      const at = callerIsShim();
      if (at !== null) report({ what, at });
      return new.target ? Reflect.construct(original, args, new.target) : Reflect.apply(original, this, args);
    };
    Object.defineProperty(wrapped, 'name', { value: original.name, configurable: true });
    return wrapped;
  };
  // A property the engine reads for us. Where the page could define it (a
  // getter on Object.prototype for `then`), a shim call that falls through to
  // it is reported.
  const wrapSymbol = (what, target, key) => {
    const d = Object.getOwnPropertyDescriptor(target, key);
    if (d && !d.configurable) return;
    const held = d;
    try {
      Object.defineProperty(target, key, {
        configurable: true,
        enumerable: d ? d.enumerable : false,
        get() {
          const at = callerIsShim();
          if (at !== null) report({ what: `${what} [read]`, at });
          if (held && 'value' in held) return held.value;
          if (held && held.get) return Reflect.apply(held.get, this, []);
          return undefined;
        },
        set(value) {
          const at = callerIsShim();
          if (at !== null) report({ what: `${what} [write]`, at });
          Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true });
        }
      });
    } catch { /* not changeable here */ }
  };
  vm.runInContext(SCRIPT, context)(wrap, () => {}, wrapSymbol);
  removeClassTripwires();
  for (const [label, cls] of Object.entries(classes || {})) {
    wrapClassPrototype(label, cls.prototype, wrap);
  }
}
