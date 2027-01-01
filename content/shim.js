// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Runs in the page's MAIN world at document_start (declared in manifest.json).
//
// Job: intercept outbound `fetch` / `XMLHttpRequest` calls on every web page,
// HOLD each bodied request, send it to the Locke desktop app — whose guard
// first CLASSIFIES it (is this AI traffic?) and screens it when it is — get
// the verdict back, and act on it before anything leaves.
//
// v3 wire (the parse-and-reconstruct redesign): the shim parses NOTHING. It
// captures the exact body bytes the page is about to send, SYNTHESIZES a raw
// HTTP/1.1 request (request line + Host + the headers the page set + body) and
// ships those bytes — base64, because the message chain crosses a MessagePort /
// runtime messaging. The verdict comes back as a receipt:
//   allow  → release the held request unchanged
//   redact → the receipt carries a WHOLE rebuilt raw request; we split it at
//            the first CRLFCRLF and re-issue the held call with the rebuilt
//            body BYTES (and its Content-Type, whose fresh multipart boundary
//            must match those bytes byte-for-byte)
//   block  → the request never leaves
//
// This ENFORCES: the page's request is blocked until we have a verdict. The
// extension does no redaction itself — the desktop app rebuilds the request;
// the shim only substitutes it in (or blocks). See decide() for the verdict →
// action map.
//
// FAIL CLOSED: if we ever can't get a clean allow/redact verdict — timeout, no
// bridge, an unreadable/uncapturable body, an unresolvable target, a transport
// we cannot hold, a `block` decision, a missing or unrecognised decision, or
// any error in our own logic once a request is in scope — we BLOCK the request
// and never let the original unscreened body reach the provider. The one way
// content leaves this machine unscreened is the user's own explicit,
// time-boxed fail-open window, which the Locke desktop app applies and is
// never a decision the extension makes; when it is exercised, the verdict says
// so (`unchecked`) and we say so too.
//
// NOT SET UP IS NOT SCREENING AT ALL. While this browser profile has never
// reached the Locke desktop app and IT did not install the extension, the
// extension screens nothing: with the worker's `lockeNotSetUp` flag every hook
// hands the request to the browser untouched, and a `locke-not-set-up` relay
// answer (a request made before the flag arrived) is sent as
// `locke-not-set-up-pass` — AI hosts included. The popup says Locke is not
// connected and links to the app. Once Locke has been reached, this never
// applies again in this profile; everything below is the posture from then on.
//
// THE ONE NARROW EXCEPTION, and it is not a fail-open window: when Locke is
// DELIBERATELY SIGNED OUT, the original request goes out, as
// `locke-unreachable-unclassified`. The relay code for that is
// `locke-signed-out` (UNREACHABLE_RELAY_CODES) and nothing else.
// `locke-signed-out`: the native host emits it only
// when it could not connect to Locke AND the desktop app's capture lease says
// the user signed out AND the machine has no team lock. `no-bridge` and
// `bridge-unreachable` are NOT it: "unreachable" cannot be told from "Locke
// crashed mid-screen", and passing on it leaks uncataloged AI. They block.
// Even on `locke-signed-out` the request goes out only when ALL of these hold
// (see unreachableMayPass()): the capture is `open_web` (not a catalog web
// host), the generated API-host list loaded and the destination is not on it
// (api.openai.com, openrouter.ai, ...), the PAGE has a readable host and is
// not an AI surface or an API host and has no AI-surface ancestor frame (an
// AI page, or its artifact/sandbox frame, could hand a prompt to any host:
// Sentry, Segment, S3, AI Studio's clients6 RPC), the target is not loopback,
// private or a local-network name (a self-hosted model such as Ollama :11434),
// and the scope is not an upload. Since super PR #15 every bodied request on
// every site is held, so with Locke signed out the unconditional block above
// took down every login, form and POST on the web — including Clerk's sign-in
// call, which is how the user signs back in. This mirrors the proxy shim,
// which with capture down fails open for non-AI hosts and CLOSED for every AI
// host: a catalog host is an AI host, so `catalog_host` and `capture_path`
// (and SCOPE.UPLOAD) still block, even off the prompt paths — chatgpt.com's
// audio and image uploads, for one, must never leave unscreened. See decide().
//
// Hard rule: out-of-scope requests (a host the user switched off, or no body
// to scan) must pass through untouched — every hook wraps its scoping work in
// try/catch and only ever alters requests it has deliberately committed to
// enforcing.
//
// SCOPE is every bodied http(s) request on every page (super PR #15, the
// discovery gate). The extension no longer decides what counts as AI traffic:
// the guard's classifier does, the same one the Proxy now defers to. What the
// extension still knows, and the classifier cannot, is WHERE a request sits
// relative to the catalog, so every capture carries a `coverage` hint (see
// coverageFor) that tells the guard how much to trust its own classification:
//
//   capture_path — a catalog host on a path its allow-list names as carrying a
//                  prompt (today's screened set), or a cross-origin upload a
//                  catalog surface initiated (SCOPE.UPLOAD below): screened
//                  whatever the classifier says, exactly as before.
//   catalog_host — a catalog host, off its capture paths (sign-in, billing,
//                  telemetry): classified, screened only if it looks like AI.
//   open_web     — anything else: classified, screened only if it looks like
//                  AI. A request classified not-AI comes back a plain allow.
//
// The catalog still bounds the two places the extension acts on its own:
// SCOPE.UPLOAD (initiated BY a catalog surface) and the unholdable transports
// (sendBeacon / fetchLater), which are refused only on capture paths — they
// cannot be classified, and refusing them on every site would break the web.
//
// TRANSPORTS: `fetch`, `XMLHttpRequest` and outgoing `WebSocket` frames
// (`WebSocket.prototype.send`, see the WebSocket hook at the end) are held and
// screened.
// `navigator.sendBeacon` and `fetchLater()` cannot be held at all (both answer
// synchronously and the browser sends on its own schedule), so an in-scope
// call carrying data is REFUSED rather than let through — the beacon by its
// own `false`, the deferred fetch by a throw, each being the failure signal
// that API's callers already handle. Incoming WebSocket frames, `EventSource`,
// `WebTransport` and Background Fetch are not hooked; see HONEST.md for those
// residuals and the rest.
//
// SELF-DIAGNOSING: every branch that ends in a block, that ships something
// unscreened, or that lets a request through, names itself on the console with
// a stable `reason=` string, and every block also carries its refusal `kind=`
// (policy | unavailable | too-large | unsupported — see BLOCK_KIND). Fail
// closed plus silence is the worst combination a privacy tool can ship: the
// user sees only the AI site's own generic "Something went wrong", and cannot
// tell "we caught PII" from "nothing ever answered". So the reason travels
// on the thrown error too, not only on the console — and on the XHR object,
// which has no thrown error to carry it. See the diagnostics block below for
// the vocabulary and the strict no-content rule, and `blockMessage` for the
// per-transport channels.

(() => {
  'use strict';

  // ── the page must not be able to give this script orders ────────────────
  //
  // This script runs in the page's own JavaScript world, so anything the page
  // does (a site script, a bookmarklet, the DevTools console) shares its
  // globals. Two things follow, and this block is the answer to both. It runs
  // first, at document_start, before any page code exists.
  //
  // 1. NOTHING THAT WEAKENS SCREENING IS ACCEPTED FROM THE PAGE. Settings,
  //    verdicts and "unchecked" tallies used to travel on `window.postMessage`,
  //    which every script in the page can call, so a page could post
  //    `SONOMOS_CONFIG` and switch screening off for its own tab (review
  //    finding R9-1). They now travel over a MessagePort that the content
  //    script hands us ONCE, below (see "the private channel"). The port is
  //    held in a closure; there is no global, DOM attribute or event the page
  //    could reach it by.
  // 2. THE FUNCTIONS THE CHANNEL USES ARE CAPTURED NOW. A page can replace
  //    `window.addEventListener`, `MessagePort.prototype.postMessage`, the
  //    getters on `MessageEvent.prototype` (the way a forged `data` would be
  //    slipped in under a real port message), `JSON`, `setTimeout`, `btoa` and
  //    so on. The names below shadow the globals for the whole file, so every
  //    later use is the browser's own function as it was at document_start.
  //
  // 3. THE DECISIONS USE THE SAME KIND OF COPIES (review finding R12-2). A page
  //    that replaced `String.prototype.endsWith` after we loaded made every
  //    host look like one of Sonomos's own, so nothing was held; one that
  //    replaced `Map.prototype.set` was handed the function that resolves a
  //    held request. So everything that decides anything (which host and path
  //    are screened, the table of held requests and how a verdict is applied,
  //    how a body is read and whether there is anything to screen) uses the
  //    copies taken here, never a lookup through a prototype: no `for…of` or
  //    spread (those call the replaceable iterator), no `.then` or `await` on
  //    anything but a promise we made, no `instanceof`, no `Map`/`Set` (plain
  //    tables with no prototype instead), no regular expression run through
  //    `RegExp.prototype`. Everything the file uses after the line marked
  //    @@PRIMORDIALS-END@@ is a name from this block; tests/helpers/tripwire.js
  //    watches every call the shim makes through a built-in and tests/shim.test.js
  //    replaces each of them after load.
  //
  // 4. EVERY PAGE-SUPPLIED VALUE IS READ ONCE (review finding R15-1). Copies of
  //    the built-ins do not help if the shim reads the page's own VALUE twice:
  //    an object whose `toString` or getter answers "clean" the first time and
  //    "BLOCKME" the second was screened clean and then handed to the browser,
  //    which read it again. So each hook converts each argument once, at the
  //    call (URL and method to strings, headers into a Headers the shim builds,
  //    the body into one inert value and a copy, see `freezeFetchCall`,
  //    `lightFetchCall`, `freezeBody`), decides on that snapshot, and hands
  //    the browser that same snapshot (the URL as the absolute URL it was
  //    scoped as) or the bytes screened from it. The page's arguments are
  //    never passed on after a decision.
  //
  // WHAT THIS DOES NOT DO, and it must not be read as more: it is only as
  // complete as the tests that drive the shim (a code path no test runs could
  // still read something a page planted on `Object.prototype`); the hooks on
  // `fetch` / `XMLHttpRequest` / `WebSocket` can still be walked around by a
  // page that takes a pristine copy from a fresh iframe, and Workers and
  // service workers are not hooked at all. That has always been so; HONEST.md
  // says it. Code run from DevTools in the EXTENSION's own context, or a paused
  // script, is out of reach of anything here too. If something here goes wrong
  // the answer is always "keep screening": a missing channel holds and then
  // blocks, never "off".
  const PRIM = (() => {
    const g = globalThis;
    const w = g.window || g;
    const bindFn = Function.prototype.bind;
    // uncurry(f)(thisArg, ...args) === f.call(thisArg, ...args), through the
    // internal [[Call]] of the functions captured here — not through the
    // `call` / `apply` / `bind` PROPERTIES a page could later replace.
    const uncurry = bindFn.bind(Function.prototype.call);
    const rApply = g.Reflect.apply;
    const descriptor = (proto, name) => {
      try { return Object.getOwnPropertyDescriptor(proto, name) || null; } catch { return null; }
    };
    const getterOf = (proto, name) => { const d = descriptor(proto, name); return d && d.get; };
    const dateNow = g.Date.now;
    const out = {
      setTimeout: g.setTimeout,
      clearTimeout: g.clearTimeout,
      Date: Object.freeze({ now: () => dateNow() }),
      JSON: Object.freeze({ parse: g.JSON.parse, stringify: g.JSON.stringify }),
      btoa: g.btoa,
      atob: g.atob,
      reflectApply: rApply,
      isArray: Array.isArray,
      ownProp: uncurry(Object.prototype.hasOwnProperty),
      keysOf: Object.keys,
      objectCreate: Object.create,
      weakGet: uncurry(WeakMap.prototype.get),
      weakSet: uncurry(WeakMap.prototype.set),
      channelUsable: false
    };
    // The page-facing channel pieces. All of them exist in every browser that
    // can run this extension; if one does not, `channelUsable` stays false, no
    // port is ever accepted, and every held request is blocked — the failure is
    // closed, not open.
    try {
      const add = w.addEventListener;
      const remove = w.removeEventListener;
      const stop = g.Event.prototype.stopImmediatePropagation;
      const dataGet = getterOf(g.MessageEvent.prototype, 'data');
      const portsGet = getterOf(g.MessageEvent.prototype, 'ports');
      const sourceGet = getterOf(g.MessageEvent.prototype, 'source');
      // `isTrusted` is true only for an event the BROWSER made. A page can build
      // and dispatch `new MessageEvent('message', { source: window, ports })`,
      // but it can never make that true. Browsers put the getter on each event
      // instance (an unforgeable own property, shared function), older code on
      // the prototype; ask a throw-away event for it now, before any page code.
      const probe = new g.Event('probe');
      const trustedGet = (descriptor(probe, 'isTrusted') && descriptor(probe, 'isTrusted').get) ||
        getterOf(g.Event.prototype, 'isTrusted');
      const portProto = g.MessagePort.prototype;
      const post = portProto.postMessage;
      const close = portProto.close;
      const setOnMessage = descriptor(portProto, 'onmessage') && descriptor(portProto, 'onmessage').set;
      if ([add, remove, stop, dataGet, portsGet, sourceGet, trustedGet, post, close, setOnMessage].every((f) => typeof f === 'function')) {
        out.listen = (type, fn, capture) => rApply(add, w, [type, fn, capture === true]);
        out.unlisten = (type, fn, capture) => rApply(remove, w, [type, fn, capture === true]);
        out.stopEvent = (event) => rApply(stop, event, []);
        out.eventData = (event) => rApply(dataGet, event, []);
        out.eventPorts = (event) => rApply(portsGet, event, []);
        out.eventSource = (event) => rApply(sourceGet, event, []);
        out.eventTrusted = (event) => rApply(trustedGet, event, []) === true;
        out.portSend = (port, message) => rApply(post, port, [message]);
        out.portListen = (port, fn) => rApply(setOnMessage, port, [fn]);
        out.portClose = (port) => rApply(close, port, []);
        out.channelUsable = true;
      }
    } catch { /* leave channelUsable false */ }
    // ── the rest of the language, as it is at load ─────────────────────────
    //
    // Everything below is a function taken from a built-in NOW, so that a page
    // which replaces the built-in later (review finding R12-2: a replaced
    // `String.prototype.endsWith` made every host look like Sonomos's own, and a
    // replaced `Map.prototype.set` handed the page the function that resolves a
    // held request) changes nothing here. The shim's decisions call these and
    // never a method looked up on a value. `uncurry(f)(self, ...args)` is
    // `f.call(self, ...args)` without the `call` lookup.
    //
    // What is deliberately NOT used on the decision paths, because a page can
    // hook it without replacing any function the shim captured: the iterator
    // protocol (`for…of`, spread and array destructuring look up
    // `Symbol.iterator` and `next`), the thenable protocol (`await` or
    // `resolve()` on a plain object looks up `then`, and on a promise looks up
    // `constructor`), species (`map`, `filter`, `slice`, `subarray` read
    // `constructor`), RegExp's `exec` and `Symbol.replace/split` (so regular
    // expressions are run through the captured `RegExp.prototype.exec`), and
    // `String.prototype.split/replace` with a string argument (they look up
    // `Symbol.split`/`Symbol.replace` on that string). Index loops, own helpers
    // and null-prototype records are used instead.
    // Late-bound lookups (`Object.keys`, `Array.isArray`, `new Uint8Array`) are
    // spelled with these locals inside every function below.
    const objCreate = Object.create;
    const objKeys = Object.keys;
    const isArr = Array.isArray;
    const U8 = Uint8Array;
    const URLCtor = g.URL;
    const mathFloor = Math.floor;
    const mathCeil = Math.ceil;
    const strSlice = uncurry(String.prototype.slice);
    const strIndexOf = uncurry(String.prototype.indexOf);
    const arrIndexOf = uncurry(Array.prototype.indexOf);
    const arrIncludes = uncurry(Array.prototype.includes);
    const strIncludes = uncurry(String.prototype.includes);
    const reExec = uncurry(RegExp.prototype.exec);
    const reGlobal = getterOf(RegExp.prototype, 'global');
    const TypedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
    const taLength = getterOf(TypedArrayProto, 'length');
    const taByteLength = getterOf(TypedArrayProto, 'byteLength');
    const taByteOffset = getterOf(TypedArrayProto, 'byteOffset');
    const taBuffer = getterOf(TypedArrayProto, 'buffer');
    const abByteLength = getterOf(ArrayBuffer.prototype, 'byteLength');
    const dvByteLength = getterOf(DataView.prototype, 'byteLength');
    const PromiseCtor = Promise;
    const defineProperty = Object.defineProperty;
    // Append to an array with CreateDataProperty semantics. `a[a.length] = v`
    // and `push` are [[Set]], which walks to Array.prototype and calls a setter
    // a page has planted on an index there.
    const put = (a, v) => {
      const d = objCreate(null);
      d.value = v; d.writable = true; d.enumerable = true; d.configurable = true;
      defineProperty(a, a.length, d);
    };
    const toInt = (v, dflt) => {
      if (v === undefined) return dflt;
      const n = +v;
      if (n !== n) return 0;
      return n < 0 ? mathCeil(n) : mathFloor(n);
    };
    const clampIndex = (v, len, dflt) => {
      const n = toInt(v, dflt);
      if (n < 0) return len + n < 0 ? 0 : len + n;
      return n > len ? len : n;
    };
    // [from, to) of something with a length, the way `slice` reads its arguments.
    const range = (len, from, to) => [clampIndex(from, len, 0), clampIndex(to, len, len)];
    Object.assign(out, {
      // strings
      StrSlice: strSlice,
      StrIndexOf: strIndexOf,
      StrIncludes: strIncludes,
      StrStartsWith: uncurry(String.prototype.startsWith),
      StrEndsWith: uncurry(String.prototype.endsWith),
      StrLower: uncurry(String.prototype.toLowerCase),
      StrUpper: uncurry(String.prototype.toUpperCase),
      StrTrim: uncurry(String.prototype.trim),
      StrTrimStart: uncurry(String.prototype.trimStart),
      StrCharCode: uncurry(String.prototype.charCodeAt),
      StrFromCharCode: String.fromCharCode,
      // arrays
      ArrPush: (a, ...vals) => { for (let i = 0; i < vals.length; i++) put(a, vals[i]); return a.length; },
      ArrPop: uncurry(Array.prototype.pop),
      ArrShift: uncurry(Array.prototype.shift),
      ArrJoin: uncurry(Array.prototype.join),
      ArrEvery: uncurry(Array.prototype.every),
      ArrSome: uncurry(Array.prototype.some),
      ArrFind: uncurry(Array.prototype.find),
      ArrForEach: uncurry(Array.prototype.forEach),
      ArrFill: uncurry(Array.prototype.fill),
      NumToString: uncurry(Number.prototype.toString),
      // statics
      ObjKeys: Object.keys,
      ObjFreeze: Object.freeze,
      ObjDefine: defineProperty,
      ObjDefineAll: Object.defineProperties,
      ObjDescriptor: Object.getOwnPropertyDescriptor,
      ObjEntries: Object.entries,
      NumIsFinite: Number.isFinite,
      NumIsInteger: Number.isInteger,
      NumIsNaN: Number.isNaN,
      MathFloor: mathFloor,
      MathMin: Math.min,
      MathMax: Math.max,
      MathRound: Math.round,
      IsView: ArrayBuffer.isView,
      // regular expressions: the captured `exec`, never `.test` / `Symbol.*`
      ReExec: (re, s) => reExec(re, s),
      ReTest: (re, s) => reExec(re, s) !== null,
      // text and bytes
      TextEnc: uncurry(TextEncoder.prototype.encode),
      TextDec: uncurry(TextDecoder.prototype.decode),
      DvGetUint32: uncurry(DataView.prototype.getUint32),
      TaLength: (x) => rApply(taLength, x, []),
      TaByteLength: (x) => rApply(taByteLength, x, []),
      TaByteOffset: (x) => rApply(taByteOffset, x, []),
      TaBuffer: (x) => rApply(taBuffer, x, []),
      TaSet: uncurry(TypedArrayProto.set)
    });
    // Typed arrays walked by index, with the length read off the captured getter.
    out.TaEvery = (x, f) => {
      const n = rApply(taLength, x, []);
      for (let i = 0; i < n; i++) if (!f(x[i], i, x)) return false;
      return true;
    };
    // Element `i` of an array, or undefined when it has none (a missing index
    // would otherwise be looked up on Array.prototype).
    out.At = (a, i) => (out.ownProp(a, i) ? a[i] : undefined);
    // A Uint8Array from a plain list of numbers, with no iterator involved
    // (`new Uint8Array(list)` walks `list[Symbol.iterator]`).
    out.BytesFrom = (list) => {
      const r = new U8(list.length);
      for (let i = 0; i < list.length; i++) r[i] = list[i];
      return r;
    };
    // `byteLength` of a typed array, an ArrayBuffer or a DataView.
    out.ByteLength = (x) => {
      if (out.IsView(x)) {
        try { return rApply(taByteLength, x, []); } catch { return rApply(dvByteLength, x, []); }
      }
      return rApply(abByteLength, x, []);
    };
    // A "set" of strings is a null-prototype record, key → true. There is no
    // prototype to consult, no iterator to hook and no `has` to replace.
    out.newSet = (list) => {
      const s = objCreate(null);
      if (list) for (let i = 0; i < list.length; i++) s[list[i]] = true;
      return s;
    };
    out.SetHas = (s, k) => s[k] === true;
    out.SetAdd = (s, k) => { s[k] = true; return s; };
    out.SetKeys = (s) => objKeys(s);
    out.SetSize = (s) => objKeys(s).length;
    // slice / indexOf / includes: string, array or typed array. The type is
    // read with `typeof` and `isArray`, which no page can change.
    out.Slice = (x, from, to) => {
      if (typeof x === 'string') return strSlice(x, from, to);
      if (isArr(x)) {
          const se = range(x.length, from, to);
        const s = se[0], e = se[1];
        const r = [];
        for (let i = s; i < e; i++) put(r, x[i]);
        return r;
      }
      const len = rApply(taLength, x, []);
      const se = range(len, from, to);
      const s = se[0], e = se[1];
      const r = new U8(e > s ? e - s : 0);
      for (let i = s, j = 0; i < e; i++, j++) r[j] = x[i];
      return r;
    };
    out.IndexOf = (x, v, from) => (typeof x === 'string' ? strIndexOf(x, v, from) : arrIndexOf(x, v, from));
    out.Includes = (x, v, from) => (typeof x === 'string' ? strIncludes(x, v, from) : arrIncludes(x, v, from));
    // `subarray`: a view over the same bytes, built with the constructor (which
    // reads nothing off the page), not with the species lookup `subarray` does.
    out.Subarray = (x, from, to) => {
      const se = range(rApply(taLength, x, []), from, to);
      const s = se[0], e = se[1];
      return new U8(rApply(taBuffer, x, []), rApply(taByteOffset, x, []) + s, e > s ? e - s : 0);
    };
    // map / filter without species.
    out.ArrMap = (a, f) => {
      const n = a.length;
      const r = [];
      for (let i = 0; i < n; i++) put(r, f(a[i], i, a));
      return r;
    };
    out.ArrFilter = (a, f) => {
      const n = a.length;
      const r = [];
      for (let i = 0; i < n; i++) if (f(a[i], i, a)) put(r, a[i]);
      return r;
    };
    // `split` and `replace` run no hook on a string separator or a RegExp
    // (the built-ins consult `Symbol.split` / `Symbol.replace` first).
    out.StrSplit = (s, sep, limit) => {
      const lim = limit === undefined ? 4294967295 : limit >>> 0;
      const res = [];
      if (lim === 0) return res;
      if (sep === undefined) { put(res, s); return res; }
      if (typeof sep === 'string') {
        if (sep === '') {
          for (let i = 0; i < s.length && res.length < lim; i++) put(res, strSlice(s, i, i + 1));
          return res;
        }
        let pos = 0;
        for (;;) {
          const i = strIndexOf(s, sep, pos);
          if (i < 0) { put(res, strSlice(s, pos)); return res; }
          put(res, strSlice(s, pos, i));
          if (res.length >= lim) return res;
          pos = i + sep.length;
        }
      }
      // A RegExp separator that never matches the empty string.
      let rest = s;
      for (;;) {
        const m = reExec(sep, rest);
        if (m === null || m[0].length === 0) { put(res, rest); return res; }
        put(res, strSlice(rest, 0, m.index));
        if (res.length >= lim) return res;
        rest = strSlice(rest, m.index + m[0].length);
      }
    };
    // A string or RegExp pattern; a string replacement is literal (no `$`
    // forms), a function gets the matched text.
    out.StrReplace = (s, pattern, replacement) => {
      const swap = (matched) => (typeof replacement === 'function' ? replacement(matched) : replacement);
      if (typeof pattern === 'string') {
        const i = strIndexOf(s, pattern);
        return i < 0 ? s : strSlice(s, 0, i) + swap(pattern) + strSlice(s, i + pattern.length);
      }
      const all = rApply(reGlobal, pattern, []) === true;
      if (all) pattern.lastIndex = 0;
      let result = '';
      let last = 0;
      for (;;) {
        const m = reExec(pattern, s);
        if (m === null) break;
        const at = m.index;
        const matched = m[0];
        result += strSlice(s, last, at) + swap(matched);
        last = at + matched.length;
        if (!all) break;
        if (matched.length === 0) pattern.lastIndex = at + 1;
      }
      return result + strSlice(s, last);
    };
    // Promises. `await p` reads `p.constructor` and, if the page has changed it,
    // calls `p.then`: so a promise the shim awaits is given its OWN
    // `constructor` first. A value passed to `resolve()` is looked at for a
    // `then`, so only primitives and null-prototype records are resolved.
    out.pin = (p) => {
      const d = objCreate(null);
      d.value = PromiseCtor; d.writable = true; d.configurable = true;
      defineProperty(p, 'constructor', d);
      return p;
    };
    out.NewPromise = (executor) => out.pin(new PromiseCtor(executor));
    out.resolved = (value) => out.NewPromise((resolve) => resolve(value));
    out.rec = (o) => {
      const r = objCreate(null);
      const keys = objKeys(o);
      for (let i = 0; i < keys.length; i++) r[keys[i]] = o[keys[i]];
      return r;
    };
    // Brand checks. `x instanceof Blob` asks `Blob[Symbol.hasInstance]`, which a
    // page can replace, and says no for a Blob from another frame. A captured
    // getter or method throws for anything that is not the real thing, in any
    // realm, and nothing the page does changes what it answers.
    // The descriptor of `name` on the class's prototype or the nearest
    // prototype above it (a subclass of a platform class owns none of these).
    const chainDescriptor = (proto, name) => {
      for (let p = proto; p; p = Object.getPrototypeOf(p)) {
        const d = descriptor(p, name);
        if (d) return d;
      }
      return null;
    };
    const brand = (Ctor, name, asMethod) => {
      const d = Ctor && Ctor.prototype ? chainDescriptor(Ctor.prototype, name) : null;
      const f = d ? (asMethod ? d.value : d.get) : null;
      if (typeof f !== 'function') return () => false;
      return (v) => {
        try { rApply(f, v, asMethod ? ['x'] : []); return true; } catch { return false; }
      };
    };
    out.brandBlob = brand(g.Blob, 'size', false);
    const fileBrand = brand(g.File, 'name', false);
    out.brandFile = (v) => out.brandBlob(v) && fileBrand(v);
    out.brandForm = brand(g.FormData, 'has', true);
    out.brandStream = brand(g.ReadableStream, 'locked', false);
    out.brandReq = brand(g.Request, 'url', false);
    out.brandHeaders = brand(g.Headers, 'has', true);
    out.brandParams = brand(g.URLSearchParams, 'has', true);
    out.brandBuffer = brand(g.ArrayBuffer, 'byteLength', false);
    out.brandMap = brand(g.Map, 'has', true);
    out.ObjToString = Object.prototype.toString;
    // Getters and methods of the platform classes, uncurried, by name.
    const accessors = (Ctor, names) => {
      const t = objCreate(null);
      for (let i = 0; i < names.length; i++) {
        const d = Ctor && Ctor.prototype ? chainDescriptor(Ctor.prototype, names[i]) : null;
        if (d && typeof d.get === 'function') t[names[i]] = d.get;
      }
      return (obj, name) => rApply(t[name], obj, []);
    };
    const methods = (Ctor, names) => {
      const t = objCreate(null);
      for (let i = 0; i < names.length; i++) {
        const d = Ctor && Ctor.prototype ? chainDescriptor(Ctor.prototype, names[i]) : null;
        if (d && typeof d.value === 'function') t[names[i]] = d.value;
      }
      return (obj, name, args) => rApply(t[name], obj, args || []);
    };
    out.UrlGet = accessors(g.URL, ['href', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'origin']);
    out.ReqGet = accessors(g.Request, ['url', 'method', 'headers', 'body', 'bodyUsed', 'credentials', 'mode',
      'cache', 'redirect', 'referrer', 'referrerPolicy', 'integrity', 'keepalive', 'signal']);
    out.RespGet = accessors(g.Response, ['headers']);
    out.NodeGet = accessors(g.Node, ['baseURI', 'nodeType']);
    out.DvGet = accessors(g.DataView, ['buffer', 'byteOffset', 'byteLength']);
    out.ReqCall = methods(g.Request, ['clone', 'arrayBuffer']);
    // Firefox does not implement `Request.prototype.body`; whether it is there
    // is decided now, not by a later `'body' in request`.
    out.reqBodyImplemented = !!(g.Request && g.Request.prototype && chainDescriptor(g.Request.prototype, 'body'));
    // A typed array's or DataView's buffer, offset and length, off the getters
    // taken now (a DataView has its own set).
    out.ViewBuffer = (x) => { try { return rApply(taBuffer, x, []); } catch { return out.DvGet(x, 'buffer'); } };
    out.ViewOffset = (x) => { try { return rApply(taByteOffset, x, []); } catch { return out.DvGet(x, 'byteOffset'); } };
    out.ViewLength = (x) => { try { return rApply(taByteLength, x, []); } catch { return out.DvGet(x, 'byteLength'); } };
    out.RespCall = methods(g.Response, ['arrayBuffer']);
    out.BlobGet = accessors(g.Blob, ['size', 'type']);
    out.BlobCall = methods(g.Blob, ['arrayBuffer', 'slice']);
    out.HdrCall = methods(g.Headers, ['get', 'has', 'set', 'append', 'forEach']);
    out.FormCall = methods(g.FormData, ['forEach', 'get', 'has', 'append']);
    out.ParamsCall = methods(g.URLSearchParams, ['toString']);
    // A URL, parsed once: a record of plain strings, so nothing later asks the
    // page-replaceable `URL.prototype` getters again.
    const URL_FIELDS = ['href', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'origin'];
    out.parseUrl = (raw, base) => {
      const u = base === undefined ? new URLCtor(raw) : new URLCtor(raw, base);
      const r = objCreate(null);
      for (let i = 0; i < URL_FIELDS.length; i++) r[URL_FIELDS[i]] = out.UrlGet(u, URL_FIELDS[i]);
      return r;
    };
    // Headers and Map walked without the iterator protocol.
    out.HeadersEach = (h, cb) => out.HdrCall(h, 'forEach', [(value, name) => cb(name, value)]);
    const mapForEach = Map.prototype.forEach;
    out.MapEach = (m, cb) => rApply(mapForEach, m, [(value, key) => cb(key, value)]);
    // The constructors and functions the shim names at run time, as they were.
    // The inner function below shadows the globals with these.
    Object.assign(out, {
      Object, Array, String, Number, Boolean, Symbol, Math, Set, Map, WeakMap, Promise, Error, TypeError,
      Function, ArrayBuffer, DataView, Uint8Array, TextEncoder, TextDecoder,
      parseInt: g.parseInt,
      DOMException: g.DOMException,
      Event: g.Event,
      ProgressEvent: g.ProgressEvent,
      URL: g.URL,
      URLSearchParams: g.URLSearchParams,
      Headers: g.Headers,
      Request: g.Request,
      Response: g.Response,
      FormData: g.FormData,
      Blob: g.Blob,
      File: g.File,
      ReadableStream: g.ReadableStream,
      Navigator: g.Navigator
    });
    // ── the red→green highlight (content/swap-highlight.js) ───────────────
    // Loaded just before this file. Its two entry points are taken here and
    // removed from the page's global, so page code can neither swap them nor
    // call them. The clock, focus check and frame check are taken too.
    const perf = g.performance;
    const perfNow = perf && perf.now;
    const doc = g.document;
    const hasFocus = doc && doc.hasFocus;
    out.perfNow = () => (typeof perfNow === 'function' ? rApply(perfNow, perf, []) : undefined);
    out.hasFocus = () => typeof hasFocus === 'function' && rApply(hasFocus, doc, []) === true;
    out.topFrame = w.top === w.self;
    out.swapCapMs = (g.SONOMOS_HIGHLIGHT_MS && g.SONOMOS_HIGHLIGHT_MS.cap) || 3500;
    out.showSwapFn = g.__lockeShowSwap;
    out.markAiFn = g.__lockeMarkAiPage;
    out.setHighlightFn = g.__lockeSetHighlight;
    try {
      delete g.__lockeShowSwap; delete g.__lockeMarkAiPage; delete g.__lockeSetHighlight;
      // Test seams of the highlight; nothing here calls them.
      delete g.__lockeDiffBodies; delete g.__lockeResolveSwaps; delete g.__lockeTypeOf; delete g.__lockeIsYellow;
    } catch { /* absent */ }
    const refuse = () => { throw new Error('private channel unavailable'); };
    for (const name of ['listen', 'unlisten', 'stopEvent', 'eventData', 'eventPorts', 'eventSource', 'eventTrusted',
      'portSend', 'portListen', 'portClose']) {
      if (typeof out[name] !== 'function') out[name] = refuse;
    }
    return out;
  })();
  const {
    setTimeout, clearTimeout, Date, JSON, btoa, atob,
    reflectApply, isArray, ownProp, keysOf, objectCreate, weakGet, weakSet,
    listen, unlisten, stopEvent, eventData, eventPorts, eventSource,
    eventTrusted, portSend, portListen, portClose, channelUsable
  } = PRIM;
  // Everything after this line is one inner function whose first statement
  // shadows every global the shim relies on with the copy taken above. A page
  // that does `window.URL = Evil` or replaces `Object.keys` afterwards is
  // not seen by any code below.
  (() => {
  const {
    Object, Array, String, Number, Boolean, Symbol, Math, Set, Map, WeakMap, Promise, Error, TypeError,
    DOMException, Function, ArrayBuffer, DataView, Uint8Array, URL, URLSearchParams, Headers, Request,
    Response, FormData, Blob, File, ReadableStream, Event, ProgressEvent, TextEncoder, TextDecoder,
    Navigator, parseInt,
    StrSlice, StrIndexOf, StrIncludes, StrStartsWith, StrEndsWith, StrLower, StrUpper, StrTrim,
    StrTrimStart, StrCharCode, StrFromCharCode, StrSplit, StrReplace,
    ArrPush, ArrPop, ArrShift, ArrJoin, ArrEvery, ArrSome, ArrFind, ArrForEach, ArrMap, ArrFilter,
    ObjKeys, ObjFreeze, ObjDefine, ObjDefineAll, ObjDescriptor, ObjEntries,
    NumIsFinite, NumIsInteger, NumIsNaN, MathFloor, MathMin, MathMax, MathRound, IsView,
    ReExec, ReTest, TextEnc, TextDec, DvGetUint32,
    TaLength, TaByteLength, TaByteOffset, TaBuffer, TaSet, ByteLength,
    SetHas, SetAdd, SetSize, SetKeys, newSet, Slice, IndexOf, Includes, Subarray,
    ArrFill, NumToString, brandBlob, brandFile, brandForm, brandStream, brandReq, brandHeaders, brandParams, brandBuffer, brandMap,
    ObjToString, UrlGet, ReqGet, ReqCall, RespCall, BlobGet, BlobCall, HdrCall, FormCall, ParamsCall,
    parseUrl, HeadersEach, MapEach, RespGet, NodeGet, DvGet, reqBodyImplemented, ViewBuffer, ViewOffset, ViewLength,
    TaEvery, BytesFrom, At,
    pin, NewPromise, resolved, rec,
    perfNow, hasFocus, topFrame, swapCapMs, showSwapFn, markAiFn, setHighlightFn
  } = PRIM;
  // @@PRIMORDIALS-END@@

  // Red→green redaction swap (content/swap-highlight.js). Cosmetic only: capped
  // so a slow page can never hold a screened request longer than the cap, and
  // any failure in it is swallowed — the release happens regardless.
  // The highlight runs built-ins the page can replace, so it is handed COPIES
  // of the bytes, never the arrays that are about to be sent, and it reports
  // back through `done` (no promise of its own is awaited or looked into).
  //
  // This page sends AI traffic we screen: start keeping its placeholders
  // green. The trigger is "Locke screened a request here", not a site list, so
  // any AI page we screen is covered.
  //
  // It runs code the page can replace (getters on CSS, document, self), so it
  // is only ever scheduled, once the request has been released or refused:
  // nothing of the page's runs between screening and release on its account.
  function markAiPage() {
    try { if (typeof markAiFn === 'function') markAiFn(); } catch { /* cosmetic only */ }
  }
  function markAiPageSoon() {
    try { setTimeout(markAiPage, 0); } catch { /* cosmetic only */ }
  }

  // The user's highlighting switch in the desktop app, from the config push.
  // Off: a redacted request is not held for the show, and nothing is drawn.
  // It never changes what is masked. Scheduled for the reason markAiPage is.
  let highlightOn = true;
  function setHighlight(on) {
    if (on === highlightOn) return;
    highlightOn = on;
    try {
      setTimeout(() => {
        try { if (typeof setHighlightFn === 'function') setHighlightFn(highlightOn); } catch { /* cosmetic only */ }
      }, 0);
    } catch { /* cosmetic only */ }
  }

  // The guard's positions of what it replaced (never values), read once and
  // only as the receipt's own member.
  function swapsOf(receipt) {
    return (ownProp(receipt, 'swaps') && receipt.swaps) || null;
  }

  // `heldAt`: perfNow() when the request was held (≈ Enter), so the red can be
  // padded to the same total time after Enter on every send.
  function showRedactionSwap(origBytes, newBytes, heldAt, guardSwaps) {
    try {
      if (!highlightOn || typeof showSwapFn !== 'function' || (!topFrame && !hasFocus())) return resolved();
      const before = Slice(origBytes);
      const after = Slice(newBytes);
      return NewPromise((done) => {
        setTimeout(done, swapCapMs);
        try { showSwapFn(before, after, heldAt, guardSwaps, () => done()); } catch { done(); }
      });
    } catch { return resolved(); }
  }

  // Web surfaces to capture, from shared/ai-surfaces.json (→ web_hosts) — our
  // vendored copy of the shared surface catalog — injected as globals by
  // content/web-surfaces.generated.js: this MAIN-world
  // shim is a classic content script and can't import ES modules. Run
  // `npm run generate` to refresh.
  //
  // READ ONCE, THEN REMOVED. These globals live in the page's world, so a page
  // could otherwise rewrite them later (empty the capture-path table, say, and
  // so change what each request is treated as). Everything below uses these
  // private copies; the globals are deleted at the end of the snapshot. The
  // isolated-world content script loads its own copy of the file and is not
  // affected.
  const CATALOG = (() => {
    const g = globalThis;
    const copy = (v, fallback) => {
      try { return v === undefined ? fallback : JSON.parse(JSON.stringify(v)); } catch { return fallback; }
    };
    const snap = {
      hosts: copy(g.SONOMOS_WEB_HOSTS, []),
      providers: copy(g.SONOMOS_WEB_PROVIDERS, {}),
      capturePaths: copy(g.SONOMOS_CAPTURE_PATHS, {}),
      skipSegments: copy(g.SONOMOS_SKIP_PATH_SEGMENTS, []),
      apiHosts: copy(g.SONOMOS_API_HOSTS, undefined),
      sealedHosts: copy(g.SONOMOS_SEALED_HOSTS, [])
    };
    for (let _i1 = 0, _a1 = ['SONOMOS_WEB_HOSTS', 'SONOMOS_WEB_PROVIDERS', 'SONOMOS_CAPTURE_PATHS',
      'SONOMOS_SKIP_PATH_SEGMENTS', 'SONOMOS_API_HOSTS', 'SONOMOS_SEALED_HOSTS']; _i1 < _a1.length; _i1++) { const name = _a1[_i1];
      try { delete g[name]; } catch { /* non-configurable: the private copy is what we use */ }
     }
    return snap;
  })();

  const AI_HOSTS = newSet(
    ArrMap(CATALOG.hosts || [], (h) => StrLower(StrReplace(String(h), /\.+$/, '')))
  );

  // The ONE definition of "the same host", inline — duplicated here because a
  // MAIN-world classic script cannot import an ES module. shared/constants.js
  // `hostMatches` is the same rule; tests/shim.test.js drives the spelling
  // matrix through this copy.
  //
  // Trailing dots come off BOTH sides. `chatgpt.com.` is a legal absolute
  // spelling of `chatgpt.com`, not a different host, and treating it as one is
  // how a captured surface turns into an uncaptured one — a regression that has
  // shipped before, on exactly that point. The `.`-boundary on the suffix is
  // what keeps `notchatgpt.com` out.
  function isAiHost(host) {
    const h = StrLower(StrReplace(String(host || ''), /\.+$/, ''));
    if (h === '') return false;
    if (SetHas(AI_HOSTS, h)) return true;
    const known = SetKeys(AI_HOSTS);
    for (let i = 0; i < known.length; i++) {
      if (StrEndsWith(h, `.${known[i]}`)) return true;
    }
    return false;
  }

  // ── path scoping: which paths on a screened host actually carry a prompt ──
  //
  // The catalog's path half, inline for the same reason `isAiHost` is: a
  // MAIN-world classic script cannot import a module. The composition is the
  // catalog's, verbatim:
  //
  //     screen = allowlistAdmits(host, path) && !skipsPath(path)
  //
  // Both, never either — the deny-list wins, so a provider cannot re-admit
  // telemetry by naming it in its allow-list.
  //
  // ## Why the shim needs this at all
  //
  // A `web_host` is injected wholesale. Without path scoping the shim held
  // EVERY request on the host, which is survivable only where the whole
  // hostname carries prompts. `chatgpt.com` also serves sign-in, billing,
  // telemetry and sentinel proof-of-work; the on-device screener cannot examine
  // sentinel's opaque payload, fails closed, and the page — denied its
  // chat-requirements token — reports itself unreachable while the popup still
  // reads Connected.
  //
  // ## Which way it fails
  //
  // A host with NO allow-list keeps capture-everything: absence must never
  // quietly stop screening a surface that was never narrowed. Within a host
  // that HAS one, an unmatched or malformed pattern falls to passthrough, not
  // to capture — on a host narrowed for this reason, "capture everything" is
  // precisely the sign-in-breaking behaviour.
  function pathSegments(path) {
    return ArrMap(ArrFilter(StrSplit(StrSplit(String(path || ''), /[?#]/)[0], '/'), (s) => s !== ''), (s) => StrLower(s));
  }

  // A '*' stands for ONE WHOLE segment. Segment counts must be equal, so a
  // pattern can never act as a prefix: `/a/b` must not admit `/a/b/c`, or the
  // 3-segment reads and side-ops beside a 2-segment prompt POST come with it.
  // A partial-segment wildcard (`chat_*`) is malformed and matches nothing —
  // the naive-substring bug through the other door.
  // The `key=value` pairs of a target's query, as sent (no decoding).
  function queryPairs(path) {
    const s = String(path || '');
    const i = IndexOf(s, '?');
    if (i < 0) return [];
    return ArrFilter(StrSplit(StrSplit(Slice(s, i + 1), '#')[0], '&'), (p) => p !== '');
  }

  // A pattern may carry a `?k=v&…` qualifier naming one mode of a path —
  // Google serves search and AI Mode both on `/search`, told apart only by
  // `udm=50`. Every qualifier pair must be in the request's query; a caller
  // that passes a bare path never matches one. Same rule as sonomos-vocab's
  // `target_matches_pattern`.
  function patternAdmits(segments, pattern, query = []) {
    const _d2 = StrSplit(String(pattern || ''), '?', 2), pathPart = At(_d2, 0), qualifier = At(_d2, 1);
    if (!pathAdmits(segments, pathPart)) return false;
    if (qualifier === undefined) return true;
    const want = StrSplit(qualifier, '&');
    return want.length > 0 && ArrEvery(want, (w) => {
      const eq = IndexOf(w, '=');
      return eq > 0 && Includes(query, w);
    });
  }

  function pathAdmits(segments, pattern) {
    const want = ArrFilter(StrSplit(String(pattern || ''), '/'), (s) => s !== '');
    if (want.length === 0 || want.length !== segments.length) return false;
    return ArrEvery(want, (w, i) => {
      if (w === '*') return true;
      if (Includes(w, '*')) return false;
      return StrLower(w) === segments[i];
    });
  }

  // Most-specific entry wins, matched with the same host rule as everything
  // else here, so a narrowed apex cannot be dodged via a subdomain.
  function allowlistFor(host) {
    const table = CATALOG.capturePaths || {};
    const h = StrLower(StrReplace(String(host || ''), /\.+$/, ''));
    let best = null;
    let bestLen = -1;
    for (let _i3 = 0, _a3 = ObjKeys(table); _i3 < _a3.length; _i3++) { const entry = _a3[_i3];
      const matches = h === entry || StrEndsWith(h, `.${entry}`);
      if (matches && entry.length > bestLen) {
        best = table[entry];
        bestLen = entry.length;
      }
     }
    return best;
  }

  // The global deny-list, matched as complete segment RUNS rather than as
  // substrings, so `/v1/models` is skipped and `/v1/models-and-prompts` is not.
  function skipsPath(segments) {
    const runs = CATALOG.skipSegments || [];
    return ArrSome(runs, (needle) => {
      if (!isArray(needle) || needle.length === 0) return false;
      if (needle.length > segments.length) return false;
      for (let i = 0; i + needle.length <= segments.length; i++) {
        let hit = true;
        for (let j = 0; j < needle.length; j++) {
          if (segments[i + j] !== StrLower(String(needle[j]))) { hit = false; break; }
        }
        if (hit) return true;
      }
      return false;
    });
  }

  // ── a host narrowed to NOTHING: the catalog's `web_screening: "none"` ──
  //
  // The generator emits an EMPTY allow-list for every web_host of a provider
  // the catalog declares `web_screening: "none"` — the `search` entry:
  // www.google.com, www.bing.com, search.brave.com, duckduckgo.com, you.com
  // (kagi.com is in that entry too but is deliberately left un-narrowed, see
  // scripts/lib/capture-paths.mjs: assistant.kagi.com, a screened chat, sits
  // under it and would inherit the empty list). Those surfaces have no
  // screened submission path at all: what a user types there leaves as a
  // top-level navigation this shim never sees.
  // Yet the shim used to hold EVERY bodied request on them — Maps, Flights,
  // account XHRs, every telemetry beacon — each one a native-host round trip
  // when the desktop app was running and a BLOCK when it was not. An empty
  // list reads as "narrowed to nothing", NOT as "not narrowed": `[]` is truthy,
  // so it never takes the capture-everything branch above, and `some()` over
  // it admits no path. The explicit branch below exists for the one thing an
  // empty list must do differently from a short one.
  //
  // ## Why the empty list counts only on the unscreened surface's own pages
  //
  // `web_hosts` is the shim's request-TARGET scope set, not just the injection
  // list, and the catalog keeps duckduckgo.com and kagi.com in it for exactly
  // that reason: duck.ai's chat XHRs target duckduckgo.com (verified upstream —
  // `POST duckduckgo.com/duckchat/v1/chat`), so a `[]` on duckduckgo.com that
  // applied to every request would silently stop screening Duck.ai's chat, a
  // bodied surface the catalog says is screened. `web_screening` is a
  // property of the page the user is TYPING ON, so that is the axis the empty
  // list is honoured on: a request from a page that is itself an unscreened
  // surface passes; the same request from a screened page (duck.ai) or from a
  // page whose host we cannot read is held, as before. Wrong only in the
  // direction that costs a held request, never in the direction that lets a
  // body out.
  //
  // PAGE_HOST is defined further down (it needs resolveUrl); it is a `const`
  // in this same scope and is initialised long before any hook can fire, which
  // is the only time this runs.
  function isUnscreenedSurface(host) {
    const allow = allowlistFor(host);
    return isArray(allow) && allow.length === 0;
  }

  // `null` when the request is screened; otherwise WHICH rule declined it,
  // because the three read identically from outside and are answered
  // differently: `deny-list` is the global skip_path_segments floor; `paths`
  // is a screened host whose allow-list did not admit this path (fix: the
  // catalog's allow-list); `unscreened` is a surface the catalog says screens
  // nothing (fix: none — that is the catalog's statement, and this is it
  // working).
  function pathDeclinedBy(host, path) {
    const segments = pathSegments(path);
    if (skipsPath(segments)) return 'deny-list';
    const allow = allowlistFor(host);
    if (!allow) return null; // not narrowed — capture-everything, as before
    if (allow.length === 0) return isUnscreenedSurface(PAGE_HOST) ? 'unscreened' : null;
    const query = queryPairs(path);
    return ArrSome(allow, (pattern) => patternAdmits(segments, pattern, query)) ? null : 'paths';
  }

  function isScreenedPath(host, path) {
    return pathDeclinedBy(host, path) === null;
  }

  // The request-level gate: every http(s) request to a host still in scope.
  // Path no longer decides whether a request is HELD — the guard's classifier
  // does that now, and the path's say travels as the `coverage` hint instead
  // (coverageFor). Holding sentinel and sign-in again is safe for that reason:
  // they arrive as `catalog_host`, classify not-AI, and come back a plain
  // allow without ever being screened.
  function isScreenedUrl(url) {
    try {
      if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return false;
      return isScreenedHost(url.hostname);
    } catch {
      return false;
    }
  }

  // The OLD request-level gate — catalog host AND capture path — kept for the
  // one place it still decides: the transports that cannot be held
  // (sendBeacon, fetchLater) and so cannot be classified either. Refusing
  // those on a capture path is what this file always did; refusing them on
  // every site would break analytics and unload saves across the whole web.
  //
  // ## Why the narrowed case is logged
  //
  // A beacon the allow-list declines never leaves the browser for screening,
  // so it appears in NO file log anywhere. From every log an operator can read,
  // "we deliberately did not refuse this path" and "this was never our host"
  // are the same silence — so the narrowing says so, only for a catalog host
  // (an ordinary third-party beacon must stay silent), path only, never
  // `url.search`: a query string can carry the prompt itself. `by` names the
  // rule that declined it — see pathDeclinedBy.
  function isCapturePathUrl(url) {
    try {
      if (!url || !isCatalogSurface(url.hostname)) return false;
      const declined = pathDeclinedBy(url.hostname, url.pathname);
      if (declined === null) return true;
      debug('path-not-screened', { host: url.hostname, path: url.pathname, by: declined });
      return false;
    } catch {
      return false;
    }
  }

  // A beacon to a screened AI host, off its capture paths: not refused, and not
  // let through unread either. See the beacon hook's RE-SENT note. Only the
  // allow-list's own "not this path" counts: the deny-list (sign-in, telemetry
  // segments) and a surface the catalog screens nothing on stay as they were.
  function isOffPathAiUrl(url) {
    try {
      return !!url && (url.protocol === 'https:' || url.protocol === 'http:') &&
        isCatalogSurface(url.hostname) && isScreenedHost(url.hostname) &&
        pathDeclinedBy(url.hostname, url.pathname) === 'paths';
    } catch {
      return false;
    }
  }

  // ── which surface a capture belongs to ──────────────────────────────────
  //
  // The catalog id ("google", "anthropic", …) for a host, from the same
  // generated file and the same host-matching rule as AI_HOSTS. This is the
  // identity captured evidence is grouped by; without it every browser capture
  // arrives unattributed and renders as "unknown".
  //
  // We send the CATALOG ID and never a nickname or a bare hostname. Two
  // spellings of one provider would split it into two rows — which is exactly
  // what happened: the receiving end used to answer from a hand-maintained host
  // table that said "claude" and "gemini" where the catalog says "anthropic"
  // and "google", so one provider's traffic was filed under two names. That
  // table is gone; both ends read the catalog now, so they agree by
  // construction rather than by two people keeping two lists in step.
  const AI_PROVIDERS = ArrMap(ObjEntries(CATALOG.providers || {}), (pair) => [StrLower(StrReplace(String(pair[0]), /\.+$/, '')), String(pair[1])]);

  // The LONGEST matching catalog entry wins. The catalog lists both
  // `www.google.com` (search) and `gemini.google.com` (google), so a
  // shortest-match rule would file Gemini under whichever entry happened to be
  // tried first. Most-specific-wins is the only reading that survives one
  // company owning several surfaces.
  function providerForHost(host) {
    const h = StrLower(StrReplace(String(host || ''), /\.+$/, ''));
    if (h === '') return null;
    let best = null;
    for (let i = 0; i < AI_PROVIDERS.length; i++) {
      const known = AI_PROVIDERS[i][0];
      const id = AI_PROVIDERS[i][1];
      if (h === known || StrEndsWith(h, `.${known}`)) {
        if (!best || known.length > best.known.length) best = { known, id };
      }
    }
    return best ? best.id : null;
  }

  // The surface to attribute one captured request to.
  //
  // Normally the request's own target. The exception is the cross-origin
  // upload path: those go to S3/GCS/Azure, which are in nobody's catalog, so
  // the target names no provider. Falling back to the page we are running in
  // is not a guess there — SCOPE.UPLOAD only ever fires on a catalog page, so
  // the page IS the surface the user is sending to, and an attachment to a
  // Claude conversation belongs on the same row as the prompt it went with.
  // ONLY there: now that every request is captured, a chatgpt.com page's
  // analytics POST to a third party is not OpenAI traffic, and filing it under
  // "openai" would be inventing a provider. `null` when nothing resolves:
  // absent is honest, and the receiver renders it as "unknown".
  function providerFor(url, scope) {
    let host = null;
    try { host = url && url.hostname; } catch { host = null; }
    return providerForHost(host) ||
      (scope === SCOPE.UPLOAD ? providerForHost(location.hostname) : null) || null;
  }

  // ── how much of a capture decision the catalog already made ─────────────
  //
  // The `coverage` hint every capture carries to the guard (see the header).
  // Computed from the catalog only — host and path, never the body — so a
  // hostile page cannot talk its own request down a tier by shaping it: the
  // most it can do is be ordinary open-web traffic, which the classifier
  // still sees in full. An upload a catalog surface initiated is a capture
  // path by definition: attachment bytes do not look like an AI request, so
  // left to the classifier they would go unscreened, which is the exact gap
  // SCOPE.UPLOAD exists to close.
  const COVERAGE = ObjFreeze({
    CAPTURE_PATH: 'capture_path',
    CATALOG_HOST: 'catalog_host',
    OPEN_WEB: 'open_web'
  });

  function coverageFor(url, scope) {
    try {
      if (scope === SCOPE.UPLOAD) return COVERAGE.CAPTURE_PATH;
      if (!url || !isAiHost(url.hostname)) return COVERAGE.OPEN_WEB;
      return isScreenedPath(url.hostname, url.pathname + url.search)
        ? COVERAGE.CAPTURE_PATH : COVERAGE.CATALOG_HOST;
    } catch {
      // Can't tell: claim the most, so the guard screens regardless. A wrong
      // `capture_path` costs a screen; a wrong `open_web` could cost one.
      return COVERAGE.CAPTURE_PATH;
    }
  }

  // ── surfaces the user switched off ──────────────────────────────────────
  //
  // Pushed in SONOMOS_CONFIG from the desktop app's own settings, by way of
  // native host → service worker → content script. Empty until that arrives,
  // which is the fully-screening state: config never gates enforcement here,
  // it only ever removes a host from it.
  //
  // SUBTRACTIVE: nothing in this set can put a host INTO scope — every host
  // already is — so the worst a config can do is switch screening off for a
  // surface, which only the desktop app's own settings can reach. The config
  // arrives over the private channel (see "the private channel" below), which
  // page code cannot post to; a `SONOMOS_CONFIG` posted to `window` by a page
  // is not listened for.
  let disabledHosts = newSet([]);

  // Same rule as isAiHost — an entry means itself and every subdomain of
  // itself — so switching off `perplexity.ai` also covers `www.perplexity.ai`.
  // Two matchers that disagree about what one host means is exactly how a
  // surface the user disabled keeps getting screened, or worse.
  function isDisabledHost(host) {
    if (SetSize(disabledHosts) === 0) return false;
    const h = StrLower(StrReplace(String(host || ''), /\.+$/, ''));
    if (h === '') return false;
    if (SetHas(disabledHosts, h)) return true;
    const offs = SetKeys(disabledHosts);
    for (let i = 0; i < offs.length; i++) {
      if (StrEndsWith(h, `.${offs[i]}`)) return true;
    }
    return false;
  }

  // ── surfaces an ADMIN policy excluded ───────────────────────────────────
  //
  // `allowedProviders` from managed storage (managed-schema.json), pushed the
  // same way `disabledWebHosts` is. A non-empty list means "screen only these
  // catalog providers"; empty or absent means every catalog surface, which is
  // the default and the only safe reading of a policy nobody set.
  //
  // `null` — not an empty Set — is the no-restriction state, because an empty
  // allowlist and an absent one have to mean the same thing here ("everything")
  // while an empty *disable* set means the opposite ("nothing is off"). One
  // Set with two readings is how a policy ends up screening nothing.
  //
  // Values are CATALOG IDS (`openai`, `anthropic`, `google`, …) matched against
  // SONOMOS_WEB_PROVIDERS, not hostnames and not product nicknames. An id the
  // catalog does not know matches nothing, so a typo'd policy narrows scope
  // rather than widening it.
  //
  // Be clear about what that costs, because it is the sharp edge of this knob:
  // a narrowed surface is not screened AT ALL, so prompts to it leave the
  // machine unexamined, and NOTHING SURFACES THAT. The popup reports whether
  // the desktop app is reachable and whether screening is answering; it has no
  // notion of scope, so a policy that excluded every provider looks exactly
  // like a healthy one. The only signal is the `config-applied` debug line
  // below, which names the applied ids rather than counting them — and that
  // line needs `debugLogging`. `managed-schema.json` pins the enum to the
  // catalog and tests/shim.test.js pins the two together, which is where a
  // typo is meant to be caught: before it is deployed, not after.
  //
  // SUBTRACTIVE, and that is the whole security story, exactly as it is for
  // disabledHosts above: this can only ever remove a host from scope. AI_HOSTS
  // is generated into the package at build time and the manifest only injects
  // us on those hosts, so no value here reaches a host that was not already in
  // both. That is why it must only ever arrive over the private channel: a
  // forged `SONOMOS_CONFIG` on `window` is ignored.
  let allowedProviders = null;

  // Mirrors `maxItems` on the same key in managed-schema.json, and sits well
  // above the catalog's provider count: a policy naming more providers than
  // exist is not a policy, it is a paste accident.
  const MAX_ALLOWED_PROVIDERS = 64;

  function isProviderAllowed(host) {
    if (allowedProviders === null) return true;
    const id = providerForHost(host);
    // A host we cannot attribute stays IN scope. An allowlist may only exclude
    // what it can name, so an unattributable host — a catalog entry added
    // without a provider mapping — keeps being screened rather than silently
    // dropping out of it. Wrong in the direction that costs a held request,
    // never in the direction that lets a body out.
    if (id === null) return true;
    return SetHas(allowedProviders, id);
  }

  // Every host is screened; the user's own settings and an admin's policy can
  // each take one back out. Every scope decision goes through here, so there
  // is one place where "in scope" is decided. An empty host (an opaque URL) is
  // not a host at all.
  function isScreenedHost(host) {
    const h = StrReplace(String(host || ''), /\.+$/, '');
    return h !== '' && !isSonomosHost(h) && !isDisabledHost(h) && isProviderAllowed(h);
  }

  // Sonomos's own sites (`sonomos.ai` and every subdomain: Clerk's sign-in at
  // clerk.sonomos.ai, the account portal, the website) are never held. They
  // are how a user gets Locke working again, and when Locke was off or still
  // starting every POST to them was blocked as `bridge-unreachable` — Clerk's
  // sign-in included, so the user could not sign in to the very app that
  // would unblock it. Nobody sends an AI prompt to these hosts.
  function isSonomosHost(host) {
    const h = StrLower(StrReplace(String(host || ''), /\.+$/, ''));
    return h === 'sonomos.ai' || StrEndsWith(h, '.sonomos.ai');
  }

  // A catalog surface still in scope: the bound on the two decisions the
  // extension still makes on its own (SCOPE.UPLOAD and the unholdable
  // transports — see the header).
  function isCatalogSurface(host) {
    return isAiHost(host) && isScreenedHost(host);
  }

  // ── the page-start race for the disable set ─────────────────────────────
  //
  // We run at document_start; SONOMOS_CONFIG cannot. content-script.js has to
  // read chrome.storage first (see its pushConfig), so for the first moments of
  // a page load `disabledHosts` is empty, `allowedProviders` is unrestricted,
  // and isScreenedHost() answers for a surface the user switched OFF — or one
  // an admin policy excluded — exactly as it would for one still in scope. The
  // concrete failure: the page's first chat POST on a disabled surface gets
  // HELD and screened, and with the desktop app down it is BLOCKED — the site breaks
  // in the one configuration where the user told us to leave it alone.
  //
  // So an in-scope request may wait, once, for the first config to land. The
  // rule above the enforce timeout still holds and is not weakened here: the
  // shim never waits on config in order to ENFORCE. Running out of this bound
  // resolves to "in scope" and the request is screened exactly as it is today
  // — the wait can only ever remove a host from scope, never add one, and
  // never let an unscreened body out.
  //
  // 250 ms, measured from document_start rather than from the request. What we
  // are waiting on is the isolated world getting injected and reading
  // storage.local plus storage.managed — single-digit ms on a warm profile, and
  // the managed read is the slow leg on a policy-managed browser — so 250 ms
  // clears it with room while staying under any bound a person could perceive.
  // Anchoring it to load is what keeps it a page-start race and not a permanent
  // tax: a page whose content script never answers pays it in the opening
  // quarter-second and never again, however long it stays open.
  //
  // In practice the wait is invisible even when it is taken in full, because
  // the only requests that take it are bodied ones about to be held for
  // screening against a 200 s enforce ceiling (DEFAULT_ENFORCE_TIMEOUT_MS
  // below). Every host is in scope now, so every page pays it — but only for a
  // bodied request in its opening quarter-second, which is a handful of
  // requests on any page and none on most.
  //
  // SCOPE.UPLOAD deliberately takes no wait. Its disable question is about the
  // PAGE's host, and the page is a catalog surface by construction — so waiting
  // on it would mean waiting on every cross-origin request the page makes,
  // out-of-scope ones included, which is the one thing this must not do. It
  // costs nothing: a delegated object write follows a user attaching a file,
  // which is many seconds into a page's life and long past this window, by
  // which time pageIsAiSurface() is reading a config that has arrived.
  const CONFIG_WAIT_MS = 250;
  const CONFIG_DEADLINE = Date.now() + CONFIG_WAIT_MS;

  let configArrived = false;
  let configWaiters = [];

  // Resolves when the first config lands, or when the page-start window
  // closes, whichever comes first. Callers re-read isDisabledHost() after it
  // settles; a timeout leaves the set empty, i.e. fully screening.
  function waitForFirstConfig() {
    if (configArrived) return resolved(undefined);
    const remaining = CONFIG_DEADLINE - Date.now();
    if (remaining <= 0) return resolved(undefined);
    return NewPromise((resolve) => {
      ArrPush(configWaiters, resolve);
      // Never reject. A rejection here would leave the fetch hook's catch with
      // committed still false — i.e. an in-scope request passing through
      // UNSCREENED, which is the one outcome this file does not have. A page
      // that has broken its own setTimeout gets no wait instead.
      try { setTimeout(resolve, remaining); } catch { resolve(); }
    });
  }

  function noteConfigArrived() {
    configArrived = true;
    const waiters = configWaiters;
    configWaiters = [];
    for (let i = 0; i < waiters.length; i++) waiters[i]();
  }

  // The frame's base URL, or '' if there is none to read. Read fresh on every
  // call rather than cached: a `<base>` element can be parsed after
  // document_start, and the browser resolves against whatever is current.
  function currentBaseURI() {
    try {
      if (typeof document === 'undefined' || !document) return '';
      let base;
      try { base = NodeGet(document, 'baseURI'); } catch { base = document.baseURI; }
      return typeof base === 'string' ? base : '';
    } catch {
      return '';
    }
  }

  // ── where is this request actually going? ───────────────────────────────
  //
  // THE BROWSER'S OWN BASE FIRST, AND THE BROWSER IS HANDED THE RESULT.
  //
  // This used to try `location.href` first and `document.baseURI` only when
  // that threw, on the reasoning that a page whose `<base href>` points
  // elsewhere should be scoped by its location. But the hooks then passed the
  // page's RELATIVE string on, and the browser resolved it against `<base>`:
  // the request was screened as one URL and sent to another (R15-1). Now the
  // URL is resolved the way the browser resolves it, and the absolute result
  // is what the browser gets, so a `<base>` tag moves the request and the
  // screening together. `document.baseURI` is also what an `about:blank`,
  // `about:srcdoc` or `blob:` frame inherits from the page that made it (see
  // the manifest's `match_origin_as_fallback`); `location.href` is the fallback
  // for a realm with no document. Absolute URLs resolve the same against any
  // base.
  //
  // ONE STRING, READ ONCE (review finding R15-1). `input` is a string the hook
  // has already made from the page's argument (`String(x)` once, the same
  // conversion the browser does), or a real Request, whose URL is read off its
  // internal slot by the getter captured at load. Nothing here asks the page
  // anything: the old `input.url` shortcut read a property the browser never
  // reads (it converts a non-Request object with `toString`), so
  // `{ url: <Sonomos>, toString() { return <anywhere> } }` was screened as one
  // URL and sent to another. A hook then hands the browser the ABSOLUTE `href`
  // resolved here, so the browser cannot resolve the string differently (a
  // `<base>` tag changed during a hold, say) from the way it was screened.
  //
  // The base, in order: the document's base URL (what the browser resolves a
  // relative URL against, `<base href>` included), then `location.href`. The
  // two are the same on a page without `<base>`. Since the hooks pass the
  // absolute URL on, the request goes exactly where it was scoped.
  function resolveUrl(input) {
    let raw;
    try {
      if (typeof input === 'string') raw = input;
      else if (brandReq(input)) raw = ReqGet(input, 'url');
      else return null; // the hooks convert first; anything else is a bug → unresolvable → fail closed
    } catch {
      return null;
    }
    const base = currentBaseURI();
    if (base) {
      try { return parseUrl(raw, base); } catch { /* no usable base — try the location */ }
    }
    try {
      return parseUrl(raw, location.href);
    } catch {
      return null;
    }
  }

  // The page's RequestInfo argument, converted ONCE: a real Request stays as
  // it is (every later read goes through captured getters to its internal
  // slots); anything else becomes the string the browser itself would make of
  // it. A conversion that throws throws to the page, as the native call does.
  function requestInfoOnce(input) {
    if (typeof input === 'string' || brandReq(input)) return input;
    return String(input);
  }

  // The host a URL names, or '' — with the one indirection a `blob:` URL
  // needs. `blob:https://claude.ai/uuid` has an opaque path, so `hostname` is
  // empty, but the URL spec still resolves its `origin` to the creating
  // origin. `about:` has neither and answers ''.
  function hostOfHref(href) {
    if (typeof href !== 'string' || href === '') return '';
    let u;
    try { u = parseUrl(href); } catch { return ''; }
    if (u.hostname) return StrLower(u.hostname);
    try {
      if (u.origin && u.origin !== 'null') return StrLower(parseUrl(u.origin).hostname);
    } catch { /* not an origin we can parse */ }
    return '';
  }

  // ── the page we are running in ──────────────────────────────────────────
  //
  // No longer true by construction: the shim is injected on every page now,
  // so this is the ONLY thing standing between SCOPE.UPLOAD and every
  // cross-origin PUT on the web being screened as an attachment. The upload
  // scope acts only on requests a known AI surface initiated; everything else
  // is ordinary capture, classified like any other request.
  //
  // The same two sources as resolveUrl, in the OTHER order: this is the page's
  // own identity, not where a request goes, so a `<base>` tag must not change
  // it. `location.href` answers for every ordinary frame. It answers '' for `about:blank` and
  // `about:srcdoc` — frames that have no host of their own but were created BY
  // one — and only those fall through to the inherited base. (A `blob:` frame
  // needs neither fallback: hostOfHref reads the creating origin straight off
  // the blob URL.) Strictly additive: a frame that had a host keeps it, and
  // one that had '' — and therefore no upload scope at all — gets the surface
  // that made it, which is precisely the initiator that scope is defined on.
  const PAGE_HOST = (() => {
    let host = '';
    try { host = hostOfHref(location.href); } catch { /* no location in this realm */ }
    return host || hostOfHref(currentBaseURI());
  })();
  // A function, not the constant this used to be: the disable set arrives
  // after document_start, so a value computed once at load would keep the
  // cross-origin upload scope attached to a surface the user had switched off.
  function pageIsAiSurface() { return isCatalogSurface(PAGE_HOST); }

  // ── scope, part two: the attachment that never goes to the AI host ──────
  //
  // Scoping on the request's HOST alone misses the densest PII on the page.
  // Several AI web apps do not POST attachment bytes to their own origin: the
  // page asks its API for a pre-signed URL and then `PUT`s the file straight
  // to object storage on an unrelated host — S3, GCS, Azure Blob, R2, a
  // provider CDN. `chatgpt.com` does exactly this. Those bytes are a CV, a
  // contract, a spreadsheet of customers, and today they leave unseen while
  // the user believes attachments are screened.
  //
  // ## Why we do NOT fix this by adding storage hosts to the catalog
  //
  // Because those hosts serve the entire internet. `s3.amazonaws.com` in the
  // catalog would put every bucket every application on the machine talks to in
  // scope. Adding a host to the catalog is a release event, and nothing
  // user-supplied may ever add one. The catalog stays exactly as it is; this
  // file does not touch it.
  //
  // ## What the extension knows that the network layer cannot
  //
  // We are inside the page. The request's INITIATOR is not something we infer
  // from a packet — it is the document we were injected into, and
  // pageIsAiSurface() says whether that document is a catalog surface. So the question is not
  // "is this host an AI host" (it is not, and never will be) but "did an AI
  // surface just hand this file to somebody". That is answerable here and only
  // here.
  //
  // ## The signals, and why each one
  //
  // Conjunctive, and deliberately narrow — the failure we are avoiding is
  // holding traffic we had no business holding:
  //
  //   1. the initiating page is a catalog AI surface (pageIsAiSurface());
  //   2. the destination is https and is NOT itself a catalog host (a catalog
  //      host is ordinary scope, with its own capture paths);
  //   3. the request carries a body — a bodyless PUT/POST is a protocol step,
  //      not an upload;
  //   4. and it is shaped like a delegated object write:
  //        • the method is PUT — a cross-origin PUT from a web page is very
  //          nearly only ever a write to storage. Everything a page does to a
  //          third party in the normal course — analytics, error reporting,
  //          feature flags, auth, payments — is a POST. That asymmetry is what
  //          makes PUT usable as a signal at all.
  //        • or the page itself DECLARED an object write in a request header:
  //          `x-goog-upload-*` (the resumable protocol Gemini's attachment
  //          path uses, which is a POST), `x-ms-blob-*`, the S3 object-write
  //          headers, Backblaze's `x-bz-file-name`. These are the page saying
  //          "these bytes are an object" in its own words.
  //        • or (POST or PATCH, on a page that is a SCREENED surface) the
  //          request's own BODY says "file": the body is a `File`, a
  //          `FormData` with a `File`/`Blob` entry, a `Blob` whose type is a
  //          file media type, or a stream we cannot look inside; or the
  //          request declares a multipart or file media type in its
  //          Content-Type. This is the S3 POST-policy form (Perplexity's
  //          documents go to `ppl-ai-file-upload.s3.amazonaws.com`, its images
  //          to Cloudinary, both as a multipart POST of signing fields plus
  //          the file), the tus `PATCH` of `application/offset+octet-stream`,
  //          and an upload to the AI host ITSELF on a path its capture-path
  //          allow-list does not name. None of them declares anything in a
  //          header, which is why they used to leave unscreened. Telemetry
  //          does not put a user's file in its body, so the false-positive
  //          floor below still holds: a JSON, text or form-encoded POST is
  //          left alone. (Added 2026-10-06.)
  //
  // Header NAMES only, and only ones that mean "object write". `x-amz-date`,
  // `x-amz-content-sha256` and `authorization` are deliberately NOT in that
  // list: SigV4 signs every AWS call, analytics included, so they say "signed",
  // not "object write". (`x-amz-content-sha256` does appear below, in
  // declaresBodyIntegrity, where "signed" is exactly what is being asked.)
  //
  // ## Which way each decision fails
  //
  // A request that matches is HELD and screened, and every existing
  // fail-closed branch then applies to it — including "the desktop app is down,
  // so this upload is blocked". That is a real availability cost on a path that
  // used to always succeed, and it is the direction the product fails in
  // everywhere else.
  //
  // A request that does not match is ordinary open-web capture: still held,
  // still classified, but screened only if it looks like AI. So a POST-shaped
  // upload we did not recognise is a classifier call rather than a guaranteed
  // screen, while a mis-recognised payment or telemetry POST would be screened
  // as an attachment regardless — the worse direction. The predicate is biased
  // accordingly, and still keys on what only an upload carries. But a request
  // that DOES carry a file and that we cannot see into (a stream body, a
  // FormData we cannot enumerate) is in upload scope, not left to the
  // classifier: on an AI surface an upload we cannot tell apart is a "couldn't
  // check", and every couldn't-check here fails closed. The residuals are in
  // HONEST.md, among them a raw POST of file bytes that declares no type at
  // all (an untyped ArrayBuffer or a plain string), which is indistinguishable
  // from telemetry by anything the page hands us.
  const SCOPE = ObjFreeze({ AI: 'ai', UPLOAD: 'upload' });

  // Header-name prefixes by which a page declares "these bytes are an object
  // being written to storage". Matched as prefixes on the lowercased name;
  // values are never read and never logged.
  const OBJECT_WRITE_HEADERS = [
    'x-goog-upload-',              // Google resumable upload protocol
    'x-goog-resumable',            // GCS resumable initiation
    'x-upload-content-',           // the resumable initiation pair (type/length)
    'x-ms-blob-',                  // Azure Blob write (x-ms-blob-type: BlockBlob)
    'x-amz-acl',
    'x-amz-storage-class',
    'x-amz-server-side-encryption',
    'x-amz-meta-',
    'x-bz-file-name'               // Backblaze B2
  ];

  // Headers by which the request commits to the body's exact bytes. If the
  // screener rewrites the body, these no longer describe it, and the storage
  // service answers with a signature/checksum error the user cannot read as
  // anything but "upload broken". See uploadRedactVeto.
  const INTEGRITY_HEADERS = ['content-md5', 'x-goog-hash', 'content-digest', 'digest',
    'x-ms-blob-content-md5', 'x-ms-content-crc64', 'x-bz-content-sha1'];

  // `x-amz-content-sha256` is an integrity commitment only when it carries a
  // real hash; SigV4 also sends the literal `UNSIGNED-PAYLOAD`, which commits
  // to nothing. Read, compared, never logged.
  const UNSIGNED_PAYLOAD = 'unsigned-payload';

  function anyHeaderStartsWith(headers, prefixes) {
    const names = ObjKeys(headers);
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (ArrSome(prefixes, (prefix) => StrStartsWith(name, prefix))) return true;
    }
    return false;
  }

  // Pre-consent scope needs only a small, fixed set of upload header NAMES.
  // Never read values (even Authorization getters), and retain canonical
  // markers rather than page-chosen header names. Unreadable input stays in
  // scope conservatively instead of becoming an unscreened upload.
  function markUploadHeader(out, name) {
    const lower = StrLower(String(name));
    const marker = ArrFind(OBJECT_WRITE_HEADERS, prefix => StrStartsWith(lower, prefix));
    if (marker) out[marker] = '';
  }
  //
  // `headers` is the HeadersInit value as the hook read it (once) off the
  // page's init, or a Headers the shim owns. A read here can only ever REFUSE
  // a request: whatever is finally sent is decided again on the shim's own
  // copy of the headers (see `copyFetchCall`), because a page object can name
  // one set of headers to this walk and another to the copy (R15-1).
  function readUploadHeaderMarkers(headers) {
    const out = objectCreate(null);
    try {
      if (brandHeaders(headers)) {
        HeadersEach(headers, (name) => markUploadHeader(out, name));
      } else if (isArray(headers)) {
        for (let i = 0; i < headers.length; i++) {
          const pair = headers[i];
          if (!isArray(pair)) throw new Error('unknown header pair');
          markUploadHeader(out, pair[0]);
        }
      } else if (headers != null && typeof headers[Symbol.iterator] === 'function') {
        // Map's intrinsic keys() does not consume its entries iterator and
        // brand-checks even a cross-realm Map. Other iterables may be one-shot:
        // do not consume them and silently strip the original call's headers.
        // The catch keeps unknown iterables conservatively in upload scope.
        MapEach(headers, (name) => markUploadHeader(out, name));
      } else {
        { const names = ObjKeys(headers || {}); for (let i = 0; i < names.length; i++) markUploadHeader(out, names[i]); }
      }
    } catch {
      out[OBJECT_WRITE_HEADERS[0]] = '';
    }
    return out;
  }

  function declaresBodyIntegrity(headers) {
    try {
      const h = headers || {};
      if (ArrSome(INTEGRITY_HEADERS, (name) => typeof h[name] === 'string' && h[name] !== '')) return true;
      const amz = h['x-amz-content-sha256'];
      return typeof amz === 'string' && amz !== '' && StrLower(amz) !== UNSIGNED_PAYLOAD;
    } catch {
      // Unreadable headers on a request we are about to rewrite: assume the
      // commitment exists. The cost is a block; the alternative is a corrupted
      // upload nobody can explain.
      return true;
    }
  }

  // ── a body that says "file" ─────────────────────────────────────────────
  //
  // Media types that describe a user's file and never a telemetry payload.
  // Deliberately NOT here: text/plain, application/json, form-encoded and every
  // `+json`/`+xml` dialect — those are what analytics and error reporting
  // send, and holding them is the failure the predicate is biased against.
  // A text file a page uploads still gets caught, by its FILE object (below),
  // not by its type.
  const FILE_MEDIA_TYPES = newSet([
    'multipart/form-data', 'multipart/mixed', 'multipart/related',
    'application/octet-stream', 'application/offset+octet-stream', // raw bytes; tus PATCH
    'application/pdf', 'application/rtf', 'text/rtf', 'text/csv',
    'application/zip', 'application/x-zip-compressed', 'application/gzip', 'application/x-gzip',
    'application/x-tar', 'application/x-7z-compressed', 'application/vnd.rar', 'application/x-rar-compressed',
    'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint',
    'application/vnd.ms-outlook', 'application/vnd.sqlite3', 'application/x-sqlite3'
  ]);
  const FILE_MEDIA_PREFIXES = ['image/', 'audio/', 'video/', 'font/', 'model/',
    'application/vnd.openxmlformats-officedocument.', 'application/vnd.oasis.opendocument.',
    'application/vnd.apple.', 'application/vnd.ms-word.', 'application/vnd.ms-excel.',
    'application/vnd.ms-powerpoint.'];

  function isFileMediaType(ct) {
    const mt = mediaType(ct);
    if (!mt) return false;
    return SetHas(FILE_MEDIA_TYPES, mt) || ArrSome(FILE_MEDIA_PREFIXES, (p) => StrStartsWith(mt, p));
  }

  // Branded by the platform's own getter (taken at load), in ANY realm: a File
  // or FormData made in another frame of the same page is not an instance of
  // THIS realm's class, and missing it would pass a user's file through
  // untouched. Not by `instanceof` (a page can replace `Symbol.hasInstance`) and
  // not by `Object.prototype.toString` (a page can replace a class's tag).
  function isFileObject(v) {
    return brandFile(v);
  }
  function isBlobObject(v) {
    return brandBlob(v);
  }

  // The realm's own FormData iterator, taken before any page script runs
  // (this file runs at document_start). Calling it rather than `body.forEach`
  // means a page-defined FormData subclass's overrides never run on our
  // behalf: the entry list is walked by the platform, and only each entry's
  // TYPE is looked at.
  const FORMDATA_FOREACH = (typeof FormData !== 'undefined' && FormData.prototype &&
    typeof FormData.prototype.forEach === 'function') ? FormData.prototype.forEach : null; // read at load

  // Does this body carry a user's file? Reads TYPES only — never a string
  // value, never a byte, never a field name — and serializes nothing, so it is
  // safe to ask before consent, like the header NAMES readUploadHeaderMarkers
  // reads. Unsure answers `true`: a body we cannot see into on an AI surface
  // is a couldn't-check, never a pass.
  function bodyCarriesFile(body) {
    if (body == null || typeof body === 'string') return false;
    if (isFileObject(body)) return true;
    if (brandForm(body)) {
      try {
        if (!FORMDATA_FOREACH) return true;
        let found = false;
        reflectApply(FORMDATA_FOREACH, body, [(value) => { if (!found && isBlobObject(value)) found = true; }]);
        return found;
      } catch {
        return true;
      }
    }
    if (isBlobObject(body)) {
      try { return isFileMediaType(BlobGet(body, 'type')); } catch { return true; }
    }
    // A stream can only be read by consuming it, so nobody can say what is in
    // it. A streamed upload is held and then refused as uncapturable.
    if (brandStream(body)) {
      return true;
    }
    return false;
  }

  // Is this a cross-origin object write initiated by an AI surface — or, since
  // 2026-10-06, any POST/PATCH from one whose body or Content-Type says
  // "file"? Total by construction — every failure answers `false`, which
  // leaves the request as ordinary capture, so a bug here can never take a
  // request OUT of scope. `bodyOf` returns the body the page handed us
  // (undefined for a Request object, whose own Content-Type stands in for it).
  function isUploadScope(url, method, headersOf, hasBody, bodyOf) {
    try {
      if (!pageIsAiSurface()) return false;
      if (!url || url.protocol !== 'https:') return false;
      // A catalog host's listed paths are ordinary scope: the allow-list
      // already screens them. A file-bearing POST to a catalog host on a
      // path the list does NOT name falls through to the body and type
      // tests below — the header comment has promised that since
      // 2026-10-06, and until 2026-10-16 this line returned early instead:
      // claude.ai moved its attachment upload to
      // /api/organizations/{org}/conversations/{conv}/wiggle/upload-file,
      // the list still said /api/{org}/upload, so the upload went out as
      // `catalog_host`, the classifier read a 300-byte multipart as not-AI,
      // and every .txt attachment reached Anthropic unredacted (SP14,
      // Windows). A rename now degrades to "screened by the body rule".
      if (isAiHost(url.hostname) && isScreenedPath(url.hostname, url.pathname)) return false;
      if (!hasBody()) return false;
      const verb = StrUpper(String(method || 'GET'));
      if (verb === 'PUT') return true;
      if (verb !== 'POST' && verb !== 'PATCH') return false;
      const headers = headersOf() || {};
      if (verb === 'POST' && anyHeaderStartsWith(headers, OBJECT_WRITE_HEADERS)) return true;
      // The body test is for the surfaces that screen something. A search
      // page the catalog marks `web_screening: "none"` holds nothing of its
      // own (its prompts leave by navigation); its PUTs and declared object
      // writes are still held above, as before.
      if (isUnscreenedSurface(PAGE_HOST)) return false;
      if (typeof headers['content-type'] === 'string' && isFileMediaType(headers['content-type'])) {
        return true;
      }
      return typeof bodyOf === 'function' && bodyCarriesFile(bodyOf());
    } catch {
      return false;
    }
  }

  // ── tunables ────────────────────────────────────────────────────────────
  // This is a MAIN-world script: no chrome.* APIs, so it cannot read its own
  // settings. content-script.js (isolated world) reads them with the service
  // worker's precedence — DEFAULTS < storage.local < storage.managed — and
  // posts them over as SONOMOS_CONFIG, re-posting on every change. Until that
  // lands (and if it never does) these defaults hold: the shim must never wait
  // on config to enforce.

  // How long we hold the page's request waiting for a verdict before failing
  // closed. Whatever sits here is what a user experiences as "Sonomos gave up",
  // and a give-up is a BLOCK.
  //
  // HOW THIS NUMBER GOT HERE, because it moved three times and each move is
  // the reason the next one was needed. It began at 45 s, chosen to match the
  // Locke desktop app's own verdict ceiling so the two surfaces agreed on when
  // a screen counts as hung. The v3 raw-relay rewrite silently dropped it to
  // 5 s with no rationale recorded; 45 s was restored. On 2026-09-07 the whole
  // chain was raised and this became 200 s — see the value below.
  //
  // The reasoning never changed, only what it is set against: this is still
  // "sit behind the deadline below you so the specific diagnosis fires first",
  // and the deadline below is now the native host's 180 s CAPTURE_DEADLINE and
  // the worker's 190 s NATIVE_CALL_TIMEOUT_MS, not the desktop app's old 45 s.
  //
  // 5 s was under the floor, not near it: a single large, agent-shaped request
  // can take several seconds to screen, and concurrency makes it worse. So a
  // perfectly healthy chain was blocking sends purely because the shim gave up
  // first — and because a timeout resolves to `null`, which decide() maps to
  // block, the user saw the same symptom as a genuine PII block. Waiting longer
  // costs a slow spinner; waiting too little costs a send the user cannot make
  // at all.
  //
  // WHERE THIS SITS NOW. It used to be the controlling ceiling because no hop
  // below had one. It no longer is, and that is deliberate. The desktop app
  // runs its own, shorter deadline and reports a hung screen as
  // `screening-timeout` — an outage, with retry advice — and the browser's MV3
  // worker has its own 30 s idle-termination window that we do not set. This
  // ceiling is the last resort, for a channel that answers nothing at all.
  //
  // The ordering is the point. A ceiling here that fired FIRST would replace
  // every specific diagnosis below it with one generic "gave up".
  // 200 s: outlasts the native host's 180 s CAPTURE_DEADLINE and the
  // worker's 190 s NATIVE_CALL_TIMEOUT_MS, so every specific diagnosis below
  // it fires first. Raised from 45 s on 2026-09-07 with the rest of the
  // chain, so one cold pass over a long conversation can finish.
  const DEFAULT_ENFORCE_TIMEOUT_MS = 200_000;
  // Clamp bounds for a pushed value. The value comes from the extension over
  // the private channel, so this is only a sanity range for a bad setting:
  // too short blocks everything, too long hangs a send for minutes.
  const MIN_ENFORCE_TIMEOUT_MS = 1_000;
  const MAX_ENFORCE_TIMEOUT_MS = 300_000;
  // Matches shared/constants.js MAX_DISABLED_WEB_HOSTS and the caps the native
  // host and the desktop writer apply. A MAIN-world script cannot import it.
  const MAX_DISABLED_HOSTS = 64;

  let enforceTimeoutMs = DEFAULT_ENFORCE_TIMEOUT_MS;
  let debugSetting = false;
  // Browser scoping here prevents pre-consent body snapshots. This MAIN-world
  // flag is only an early privacy guard, never authorization: the isolated
  // relay and native boundary independently verify extension-owned storage.
  // The desktop app's fail-open window, learned ONLY from the config push (the
  // service worker reads it off the native host's status reply). The extension
  // has no setting of its own and never asks the user. Closed unless the push
  // says active AND the expiry is still in the future, re-judged on every use
  // so a window that lapses between pushes closes by itself.
  let failOpenFlag = false;
  let failOpenUntilMs = 0;
  function failOpenActive() {
    return failOpenFlag === true && NumIsFinite(failOpenUntilMs) && Date.now() < failOpenUntilMs;
  }
  // Tell the content script (→ service worker) that a request just left
  // unscreened, so it lands in the same tally an `unchecked` receipt does.
  // Content-free: only our own closed cause string.
  function noteUncheckedSend(cause) {
    try {
      // Over the private channel, like everything else. With no channel the
      // tally is simply not told; the send itself is unaffected.
      if (workerPort !== null) portSend(workerPort, { type: 'SONOMOS_UNCHECKED', cause: Slice(String(cause), 0, 64) });
    } catch { /* page gone — the send itself is unaffected */ }
  }
  // Consent is decided by the content script (shared/data-consent.js rules,
  // keyed on the extension copy) and always pushed here as an explicit boolean.
  // The shim must not guess it from the user agent: Edge in particular runs
  // both the Edge Add-ons copy (needs the extra consent) and the Chrome Web
  // Store copy (does not), and a user agent cannot tell them apart. Only
  // Firefox, where every copy needs consent, starts closed before the first
  // push; the content script and worker still refuse every transfer until
  // consent is real, so a not-yet-pushed value never opens anything.
  const DEFAULT_DATA_SHARING_ALLOWED = !ReTest(/Firefox\//, globalThis.navigator?.userAgent || '');
  let dataSharingAllowed = DEFAULT_DATA_SHARING_ALLOWED;
  // LOCKE NOT SET UP: this browser has never reached the Locke desktop app
  // (and IT did not install the extension). Until it does, the extension
  // screens NOTHING — every hook below hands the request to the browser
  // untouched, AI traffic included — and the popup says Locke is not
  // connected, with a link to the app. Set only by the worker's
  // `lockeNotSetUp` flag via the content script; defaults to false, so a
  // missing or unreadable flag screens as usual. It arrives only over the
  // private channel (see "the private channel" below): a page cannot post it.
  let lockeNotSetUp = false;
  let dataConsentGeneration = 0;

  // `SONOMOS_DEBUG = true` in this page's devtools console turns the debug
  // lines on for the current page without touching settings — the fastest path
  // when someone is already staring at a blocked send. This is the one global
  // the page can still set, and it only turns on log lines: it changes no
  // screening decision. The lines describe the page's OWN requests, in shapes
  // it already knows, and console output is not readable from script.
  function debugEnabled() {
    return debugSetting === true || globalThis.SONOMOS_DEBUG === true;
  }

  // ── diagnostics ─────────────────────────────────────────────────────────
  //
  // WHAT MAY BE LOGGED: shapes only. Host, path (never `url.search` — a query
  // string can carry the prompt itself), method, byte counts, media types, the
  // decision, elapsed ms, and the branch's own reason. The request body and
  // every header VALUE are radioactive and never appear here, not truncated,
  // not hashed, not "just this once". A diagnostic that leaks the thing we
  // protect is worse than no diagnostic at all.
  //
  // LEVELS: console.warn for anything that blocks or would ship unscreened —
  // always on, because that is the case that needs explaining. Everything on
  // the healthy path is console.debug and off unless debugEnabled(), so a
  // working install stays silent (a busy chat page issues hundreds of
  // requests, and noise that everyone learns to ignore is not a diagnostic).
  //
  // FORMAT: logfmt — the same `key=value` shape the desktop app's own logs use,
  // so a pasted console line and a line from those logs read alike.
  const LOG_PREFIX = '[sonomos]';

  function logfmt(fields) {
    let out = '';
    for (let _i4 = 0, _a4 = ObjKeys(fields); _i4 < _a4.length; _i4++) { const key = _a4[_i4];
      const value = fields[key];
      if (value === undefined || value === null) continue;
      const s = String(value);
      out += ` ${key}=${ReTest(/[\s"=]/, s) ? JSON.stringify(s) : s}`;
     }
    return out;
  }

  function warn(reason, fields) {
    try { console.warn(`${LOG_PREFIX} reason=${reason}${logfmt(fields)}`); } catch { /* no console */ }
  }

  function debug(reason, fields) {
    if (!debugEnabled()) return;
    try { console.debug(`${LOG_PREFIX} reason=${reason}${logfmt(fields)}`); } catch { /* no console */ }
  }

  // A Content-Type's media type only. Parameters are dropped — a multipart
  // boundary is browser-generated noise, and cutting at the first ';' means no
  // header value can reach the console whole by accident.
  function mediaType(ct) {
    if (typeof ct !== 'string') return null;
    const i = IndexOf(ct, ';');
    return StrLower(StrTrim(i < 0 ? ct : Slice(ct, 0, i))) || null;
  }

  // Strings that originated OUTSIDE this file — the screener's reason, a
  // native-messaging error, a decision from a forged verdict — are clipped
  // before they reach the console, so nothing upstream can turn a one-line
  // diagnostic into a dump.
  function clip(s, max = 120) {
    if (typeof s !== 'string') return null;
    return s.length > max ? `${Slice(s, 0, max)}…` : s;
  }

  // Reasons that must be heard even with debugLogging off, although the
  // request was NOT blocked. Two things belong here and nothing else: a send
  // that went out without a complete screen, and a send whose attachment was
  // dropped on the way. Both are "you need to know this happened", and
  // neither may depend on someone having flipped a flag first.
  // Exact reason extension-bridge uses for a capture answered during the
  // user's Locke pause. Keep equal to shared/constants.js PAUSED_REASON
  // (Bridge src/capture_pause.rs). A paused send is not the fail-open window.
  const PAUSED_REASON = 'protection paused by the user';

  const LOUD = newSet(['unchecked-fail-open', 'allow-unchecked', 'redact-unchecked', 'redact-withheld']);

  function levelFor(action, reason) {
    return action === 'block' || SetHas(LOUD, reason) ? 'warn' : 'debug';
  }

  // Cap on the body we copy out, so a giant upload can't balloon memory or
  // overflow the native-messaging frame downstream (the host's ceiling is
  // 16 MiB; 8 MiB of body survives base64 expansion within it). An oversized
  // body is in scope but uncapturable → fail closed.
  const MAX_BODY = 8 * 1024 * 1024;

  // ── the OTHER cap, the one on the way back ──────────────────────────────
  //
  // MAX_BODY governs what we can send OUT for screening. A different,
  // ten-times smaller cap governs what can come BACK: Chrome limits a
  // native-messaging host→browser reply to 1 MB, and a `redact` reply carries
  // the whole rebuilt request, base64, inside a JSON envelope. So the largest
  // ORIGINAL body whose redacted twin can still get home is about three
  // quarters of that, less the envelope — the number below.
  //
  // WE DO NOT REFUSE ON IT UP FRONT, and that is a deliberate answer to the
  // obvious question. This ceiling only binds when the screener actually
  // rewrites the request. An `allow` reply is a few hundred bytes whatever the
  // body weighed, so refusing every body over ~780 KB before the round trip would
  // block the clean 2 MB attachment that sails through today in order to save
  // a wait on the dirty one — trading a real regression for latency, in a
  // product whose whole claim is that it does not break the sites it protects.
  // Fail-closed is unaffected either way: nothing unscreened leaves in either
  // design.
  //
  // What we DO owe the user is a number. "Send a smaller attachment" with no
  // ceiling named is unactionable advice — see `blockMessage`'s
  // `receipt-too-large` branch, which names both this limit and what they
  // actually sent.
  const REDACT_REPLY_BODY_LIMIT = MathFloor((1024 * 1024 * 3) / 4) - 4096;

  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();

  // ── bytes ⇄ base64 ──────────────────────────────────────────────────────
  // The raw request crosses postMessage + runtime messaging as JSON, so it
  // travels base64 from this boundary on. Chunked so an 8 MiB body doesn't
  // blow the argument-spread limit.
  const B64_CHUNK = 0x8000;

  function b64FromBytes(bytes) {
    const n = TaLength(bytes);
    let bin = '';
    for (let i = 0; i < n; i++) bin += StrFromCharCode(bytes[i]);
    return btoa(bin);
  }

  function bytesFromB64(s) {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = StrCharCode(bin, i);
    return out;
  }

  // ── the private channel to the content script ───────────────────────────
  //
  // Everything between this script and the content script (isolated world)
  // travels over ONE MessagePort that only the two of them hold:
  //
  //   shim → content script   SONOMOS_CAPTURE (the held request, base64)
  //                           SONOMOS_UNCHECKED (a content-free tally)
  //   content script → shim   SONOMOS_VERDICT (the answer to a capture)
  //                           SONOMOS_CONFIG   (settings, consent, "not set up")
  //
  // HOW THE PORT GETS HERE. At document_start — before any page script exists
  // — the content script posts ONE window message, SONOMOS_PORT_OFFER, with the
  // other end of a fresh MessageChannel transferred along with it. The
  // listener below was registered before any page code could register one, in
  // the capture phase, and it calls stopImmediatePropagation(), so no page
  // listener ever sees the offer or the port. We keep the first offer and
  // then REMOVE the listener: from that moment this script has no window
  // `message` listener at all, so there is nothing on `window` for a page to
  // post a forged config, verdict or "off" to. (A page can still post to the
  // window; nothing here is listening.)
  //
  // The port lives in a closure (`workerPort`). It is not a global, a DOM
  // attribute, or an event the page can see, and the functions used on it were
  // captured at the top of this file, so replacing `MessagePort.prototype`
  // later changes nothing.
  //
  // WHAT THIS RELIES ON: the browser running document_start content scripts
  // before page scripts. That is what "document_start" means, in both
  // Chromium and Firefox. It does NOT hold for a frame the page itself creates
  // and scripts before this extension has been injected into it; there the page
  // already holds the frame's pristine `fetch`, which HONEST.md names.
  //
  // FAIL CLOSED. Until a port is bound nothing can be screened, and nothing
  // is sent: a held request waits for the port (up to BIND_WAIT_MS) and then
  // blocks as `verdict-channel-failed`. A config that never arrives leaves the
  // defaults, which screen everything. Nothing about a missing or broken
  // channel ever turns screening off.
  //
  // Every message that arrives on the port is first copied into fresh objects
  // with no prototype (`scrub`), so a page that has put properties on
  // `Object.prototype` cannot make a missing field of a real message read as
  // something it chose.
  let nextCallId = 1;
  const pending = Object.create(null); // callId → resolve(verdict|null); no prototype to consult

  const PORT_OFFER = 'SONOMOS_PORT_OFFER';
  const PORT_BOUND = 'SONOMOS_BOUND';
  const PORT_GIVE_UP = 'SONOMOS_GIVE_UP';
  // How long a held request waits for the handshake before it is refused. The
  // handshake is a couple of event-loop turns at document_start, so this is
  // only ever reached when the content script is not running in this frame.
  const BIND_WAIT_MS = 10_000;
  let workerPort = null;
  let bindWaiters = [];
  // Set when the content script says it never got an answer on any port it
  // offered while we hold one. Never cleared: the page stays blocked until it
  // is reloaded.
  let distrusted = false;

  // A structured-cloned message, copied into objects that inherit from nothing.
  function scrub(value, depth) {
    if (value === null || typeof value !== 'object') {
      return typeof value === 'function' || typeof value === 'symbol' ? undefined : value;
    }
    if (depth > 16) return undefined;
    if (isArray(value)) {
      const copy = [];
      const n = value.length;
      for (let i = 0; i < n; i++) ArrPush(copy, scrub(value[i], depth + 1));
      return copy;
    }
    const copy = objectCreate(null);
    const names = keysOf(value);
    for (let i = 0; i < names.length; i++) copy[names[i]] = scrub(value[names[i]], depth + 1);
    return copy;
  }

  // The port we hold is not the content script's. Whatever that port already
  // told us ("Locke is not set up", "this site is off", a fail-open window, a
  // consent answer) came from someone else, so it is all thrown away and the
  // defaults, which screen everything, apply. From here on nothing is read from
  // the port, and every in-scope request is refused as a channel failure.
  function distrust() {
    distrusted = true;
    lockeNotSetUp = false;
    failOpenFlag = false;
    failOpenUntilMs = 0;
    disabledHosts = newSet([]);
    allowedProviders = null;
    dataSharingAllowed = DEFAULT_DATA_SHARING_ALLOWED;
    dataConsentGeneration++;
    // Anything already waiting on that port will not be answered by it.
    { const ids = ObjKeys(pending); for (let i = 0; i < ids.length; i++) pending[ids[i]](null, true); }
  }

  function onPortMessage(event) {
    if (distrusted) return;           // not the content script's port: believe nothing
    let d;
    try { d = scrub(eventData(event), 0); } catch { return; }
    if (!d || typeof d !== 'object') return;
    if (d.type === 'SONOMOS_CONFIG') { applyConfig(d.config); return; }
    if (d.type !== 'SONOMOS_VERDICT' || typeof d.callId !== 'number') return;
    const resolve = pending[d.callId];
    if (resolve) resolve(d.verdict ?? null);
  }

  function bindPort(port) {
    workerPort = port;
    portListen(port, onPortMessage);
    // Tell the content script this is the port that counts; it then sends the
    // current settings.
    try { portSend(port, { type: PORT_BOUND }); } catch { /* it will offer again */ }
    const waiters = bindWaiters;
    bindWaiters = [];
    for (let i = 0; i < waiters.length; i++) waiters[i]();
  }

  // The ONLY window message listener this script ever registers, in the capture
  // phase, before any page code exists. It knows two messages, both from this
  // window, and swallows both so no page listener ever sees them:
  //
  //   SONOMOS_PORT_OFFER   the first one that is a REAL browser event
  //                        (`isTrusted`) carrying exactly one port is bound.
  //                        Anything else is ignored: a forged event, a second
  //                        port, an offer once bound. The listener stays after
  //                        binding, on purpose: the content script repeats its
  //                        offer a few times while it waits for our answer, and
  //                        a late repeat must be swallowed here, not fall
  //                        through to a page listener with a live port on it.
  //   SONOMOS_GIVE_UP      the content script saying "I offered a port and was
  //                        never answered". If we ARE bound, the port we hold
  //                        is not the content script's: from then on every
  //                        in-scope request is blocked (`distrusted`). That can
  //                        only tighten, so it needs no proof of who sent it.
  //
  // What makes an offer believable is that it is the FIRST trusted one: the
  // content script posts it at document_start, before any page script can run,
  // so a page's own `window.postMessage` (the one way to make a trusted
  // message event) is always queued behind it. There is no secret to check:
  // anything the content script could tell us, the page could copy, because
  // both are in the same world's reach. A frame the page scripts before this
  // extension is injected into it is the exception, and the give-up message is
  // the net for it.
  function onWindowMessage(event) {
    try {
      if (eventSource(event) !== window) return;
      const d = eventData(event);
      if (!d || typeof d !== 'object' || !ownProp(d, 'type')) return;
      const kind = d.type;
      if (kind === PORT_GIVE_UP) {
        stopEvent(event);
        if (eventTrusted(event) && workerPort !== null && !distrusted) distrust();
        return;
      }
      if (kind !== PORT_OFFER) return;
      stopEvent(event);
      if (workerPort !== null || !eventTrusted(event)) return;
      const ports = eventPorts(event);
      if (!ports || ports.length !== 1 || !ports[0]) return;
      bindPort(ports[0]);
    } catch { /* not ours, or the browser refused: stay unbound — closed */ }
  }

  if (channelUsable) {
    try { listen('message', onWindowMessage, true); } catch { /* no listener: never binds — closed */ }
  }

  function applyConfig(config) {
    // `config` came through `scrub`: own properties only, no prototype.
    if (!config || typeof config !== 'object') return;
    if (typeof config.dataSharingAllowed === 'boolean') {
      dataSharingAllowed = config.dataSharingAllowed;
      if (!dataSharingAllowed) {
        dataConsentGeneration++;
        // A late native allow must not release a request held across revoke.
        { const ids = ObjKeys(pending); for (let i = 0; i < ids.length; i++) pending[ids[i]]({ ok: false, code: 'data-consent-required' }); }
      }
    }
    if (typeof config.lockeNotSetUp === 'boolean') lockeNotSetUp = config.lockeNotSetUp;
    if (typeof config.highlight === 'boolean') setHighlight(config.highlight);
    if (typeof config.failOpenActive === 'boolean') {
      failOpenFlag = config.failOpenActive;
      failOpenUntilMs = typeof config.failOpenUntilMs === 'number' ? config.failOpenUntilMs : 0;
    }
    const t = config.enforceTimeoutMs;
    if (typeof t === 'number' && NumIsFinite(t)) {
      enforceTimeoutMs = MathMin(MathMax(MathRound(t), MIN_ENFORCE_TIMEOUT_MS), MAX_ENFORCE_TIMEOUT_MS);
    }
    if (typeof config.debugLogging === 'boolean') debugSetting = config.debugLogging;
    // Only an actual array replaces the set. An absent key leaves it alone, so
    // a config push that could not read storage cannot put a surface the user
    // switched off back into scope; an empty array is a real answer ("nothing
    // is off") and does clear it.
    if (isArray(config.disabledWebHosts)) {
      const next = newSet([]);
      const list = config.disabledWebHosts;
      for (let i = 0; i < list.length && i < MAX_DISABLED_HOSTS; i++) {
        const entry = list[i];
        if (typeof entry !== 'string') continue;
        const host = StrLower(StrReplace(entry, /\.+$/, ''));
        if (host !== '') SetAdd(next, host);
      }
      disabledHosts = next;
    }
    // Same rule, opposite polarity. An absent key leaves the current policy
    // alone; an array replaces it — and an EMPTY array is a real answer that
    // means "no restriction", so it clears the allowlist rather than screening
    // nothing. Reading an empty allowlist as "screen nothing" would turn a
    // cleared policy into a silent, total loss of coverage.
    if (isArray(config.allowedProviders)) {
      const next = newSet([]);
      const list = config.allowedProviders;
      for (let i = 0; i < list.length && i < MAX_ALLOWED_PROVIDERS; i++) {
        const entry = list[i];
        if (typeof entry !== 'string') continue;
        const id = StrLower(StrTrim(entry));
        if (id !== '') SetAdd(next, id);
      }
      allowedProviders = SetSize(next) > 0 ? next : null;
    }
    // The channel has answered, so nothing waits on it again — including a
    // push that carried no disabledWebHosts key. "Arrived" is about the
    // config, not about its contents: a later push still replaces the set,
    // it just no longer has anyone holding a request for it.
    noteConfigArrived();
    debug('config-applied', {
      enforceTimeoutMs,
      debugLogging: debugSetting,
      disabledHosts: SetSize(disabledHosts),
      // `all` rather than 0, so a policy that excluded every provider is not
      // rendered the same way as no policy at all.
      allowedProviders: allowedProviders === null ? 'all' : ArrJoin(SetKeys(allowedProviders), ',')
    });
  }

  // ── enforce round-trip ──────────────────────────────────────────────────
  // Send the synthesized raw request (base64) to the content script (isolated
  // world) over the private port and wait for the verdict to come back on it.
  // It is tagged with a monotonic callId; the verdict returns matched by that
  // id. capture()/XHR resolve with the verdict object (the SW's reply) or null
  // on timeout — decide() turns that into send | redact | block.
  //
  // The page cannot forge a verdict: the port is not reachable from page code
  // (see "the private channel" above), and nothing listens on `window`.

  // Post the raw request (base64) and resolve with the round-trip's OUTCOME,
  // not just its verdict — `timeout` and `channel-failed` both used to collapse
  // into a bare null, which is precisely the ambiguity that made a blocked send
  // unexplainable. Shape:
  //   { outcome: 'verdict' | 'timeout' | 'channel-failed',
  //     verdict, elapsedMs, timeoutMs }
  function enforce(requestB64, provider, consentGeneration, coverage) {
    if (!dataSharingAllowed || consentGeneration !== dataConsentGeneration) return resolved(rec({ outcome: 'verdict', verdict: { ok: false, code: 'data-consent-required' }, elapsedMs: 0, timeoutMs: enforceTimeoutMs }));
    // The port we hold is not the content script's: nothing is asked, nothing
    // is believed, and the request is refused as a channel failure.
    if (distrusted) return resolved(rec({ outcome: 'channel-failed', verdict: null, elapsedMs: 0, timeoutMs: enforceTimeoutMs }));
    return NewPromise((resolve) => {
      const callId = nextCallId++;
      const startedAt = Date.now();
      // Snapshot the ceiling: a config push mid-flight must not move the
      // deadline this call is already being judged against.
      const timeoutMs = enforceTimeoutMs;
      let settled = false;
      let bindTimer = null;
      const finish = (outcome, verdict) => {
        if (settled) return;
        settled = true;
        delete pending[callId];
        clearTimeout(timer);
        if (bindTimer !== null) clearTimeout(bindTimer);
        resolve(rec({ outcome, verdict: verdict ?? null, elapsedMs: Date.now() - startedAt, timeoutMs }));
      };
      const timer = setTimeout(() => finish('timeout', null), timeoutMs);
      pending[callId] = (verdict, failed) => (failed === true ? finish('channel-failed', null) : finish('verdict', verdict));
      const post = () => {
        if (settled) return;
        try {
          portSend(workerPort, {
            type: 'SONOMOS_CAPTURE', callId, requestB64, provider: provider || null,
            coverage: coverage || COVERAGE.CAPTURE_PATH
          });
        } catch {
          finish('channel-failed', null); // channel gone → no verdict → fail closed
        }
      };
      if (workerPort !== null) { post(); return; }
      // No port yet: wait for the handshake, but not forever. A frame the
      // content script never reached would otherwise hold the request for the
      // whole enforce ceiling and then blame the desktop app.
      ArrPush(bindWaiters, post);
      bindTimer = setTimeout(() => finish('channel-failed', null), MathMin(BIND_WAIT_MS, timeoutMs));
    });
  }

  // ── unchecked / unscreened / withheld ───────────────────────────────────
  //
  // The desktop app's own vocabulary, verbatim, relayed to us through the
  // native messaging host. We do not coin our own names for these:
  //
  //   unchecked  — this request shipped WITHOUT a complete screen. Reachable
  //                only under the user's explicit, time-boxed fail-open
  //                window, which the desktop app applies. Never a decision the
  //                extension makes.
  //   unscreened — the items the screener could not examine, as
  //                { kind, media_type?, reason }. Metadata by construction:
  //                the vocabulary has no field that could carry a filename or
  //                any content.
  //
  // The PAIRING carries the meaning, and it is the screener's own:
  //
  //   unchecked=false + unscreened non-empty ⇒ WITHHELD — "we couldn't look,
  //     so we didn't send it". The bytes stayed on this machine; the rebuilt
  //     request carries an inert placeholder in their place, and the rest of
  //     the prompt was screened and redacted normally.
  //   unchecked=true ⇒ "we couldn't look and sent it anyway" — the user's
  //     fail-open window, the one sanctioned way content leaves unscreened.
  //
  // Why an `allow` is read differently from a `redact`: withholding rebuilds
  // the request, so a withhold is ALWAYS a `redact`. An `allow` carrying
  // unscreened items therefore shipped them, whatever `unchecked` says — and
  // that inference is what keeps this honest against a sender too old to send
  // the flag at all.
  function unscreenedList(receipt) {
    return isArray(receipt.unscreened) ? receipt.unscreened : [];
  }

  // `file: application/pdf, text` — the screener's own kind list, rebuilt here
  // because the shim gets the array rather than the rendered string.
  // Kinds and media types only; both are classes of thing, and clipped
  // because they arrive from off-file.
  function summarizeUnscreened(items) {
    const parts = [];
    for (let _i5 = 0, _a5 = items; _i5 < _a5.length; _i5++) { const item = _a5[_i5];
      if (!item || typeof item !== 'object') { ArrPush(parts, 'unknown'); continue; }
      const kind = clip(String(item.kind ?? 'unknown'), 24);
      const mediaType = typeof item.media_type === 'string' ? clip(item.media_type, 64) : null;
      const one = mediaType ? `${kind}: ${mediaType}` : kind;
      if (!Includes(parts, one)) ArrPush(parts, one);
     }
    return ArrJoin(parts, ', ');
  }

  // ── infrastructure vs policy ────────────────────────────────────────────
  //
  // The whole chain fails CLOSED, so "screening was down" and "your content was
  // refused" both arrive as `decision: block`. That difference is the entire
  // message the user gets: an outage is transient and retrying is the right
  // advice; a policy refusal is terminal and the user must change what they
  // are sending. Telling somebody the second when the first is true sends
  // them hunting for PII they never sent — which is how a privacy tool loses
  // their trust.
  //
  // `blockCause` is a wire-level field on every verdict, carried here as
  // `r.blockCause` (camelCase). `isInfrastructureBlock` below is the
  // classifier: cause first, the string set only as the TRANSITIONAL FALLBACK
  // for a sender that predates the field or hasn't set it. Do not extend the
  // string set; do not delete it yet — the desktop app and this extension ship
  // on separate schedules, so a mixed-version window is real.
  //
  // These fragments are matched as substrings against text the desktop app
  // authors, so they must stay in step with what it emits; each one names an
  // OUTAGE rather than a policy refusal.
  //
  // NOT on this list, deliberately: the screener's own capacity refusals —
  // `request exceeds the size cap`, `over the … cap`, `unparseable request`
  // — which really are infrastructure (it declined to LOOK, on a byte
  // count, a field count, or a parse failure) but were never enumerated
  // here. Read through the string fallback alone, they used to fall through
  // to the policy default and show the user "screening stopped this
  // request" on a prompt with nothing sensitive in it.
  // `isInfrastructureBlock` fixes that by reading `blockCause` first.
  //
  // Duplicated from shared/constants.js because a MAIN-world classic script
  // cannot import an ES module; tests/constants.test.js fails if they drift.
  //
  // The sixth fragment, `bridge protocol failure`, is what the relay emits
  // when it receives a frame it cannot decode at all (wire-version mismatch,
  // not a policy decision) — still `decision: block`, correctly, but without
  // this fragment it read here as a policy refusal instead of an outage.
  const INFRASTRUCTURE_REASONS = [
    'engine unavailable',
    'guard unreachable',
    'engine saturated',
    'rate limit exceeded',
    'engine protocol failure',
    'bridge protocol failure'
  ];

  function isInfrastructureReason(reason) {
    return typeof reason === 'string' &&
      ArrSome(INFRASTRUCTURE_REASONS, (fragment) => Includes(reason, fragment));
  }

  // THE REAL CLASSIFIER — matches shared/constants.js::isInfrastructureBlock
  // (inlined here for the same reason as the rest of this block: a MAIN-world
  // classic script cannot import an ES module). `r.blockCause` is
  // authoritative when the sender set it; `isInfrastructureReason` is the
  // fallback for `unspecified`, absent, or an unrecognised value.
  function isInfrastructureBlock(r) {
    const cause = r && typeof r === 'object' ? r.blockCause : undefined;
    if (cause === 'infrastructure') return true;
    if (cause === 'policy') return false;
    return isInfrastructureReason(r && r.reason);
  }

  // Relay-failure code (from the service worker, `background/service-worker.js`
  // `captureViaHost`) → the block reason whose sentence in BLOCK_KIND is true
  // of it. A code absent here falls back to `native-call-failed`; see the
  // reasoning in `decide` for which codes belong where and why the fallback
  // was the bug. Every entry blocks — this table only ever chooses WORDS.
  const RELAY_BLOCK_REASON = {
    'data-consent-required': 'data-consent-required',
    'screening-timeout': 'screening-timeout',
    'bridge-unreachable': 'bridge-unreachable',
    // Locke WAS reached and the exchange failed mid-way (the host's own
    // `bridge-dropped`, which used to ride `bridge-unreachable`): same copy.
    'bridge-dropped': 'bridge-dropped',
    // Deliberately signed out. Blocks wherever the open-web pass (see
    // `decide()`) does not apply — AI hosts, uploads, local targets.
    'locke-signed-out': 'locke-signed-out',
    // This browser has never reached the Locke desktop app and IT did not
    // install the extension (background/service-worker.js noBridgeCode).
    // Blocks wherever the open-web pass does not apply, with the one fix:
    // get the app.
    'locke-not-set-up': 'locke-not-set-up',
    'receipt-too-large': 'receipt-too-large',
    'no-bridge': 'connector-not-started',
    'bridge-empty': 'bridge-unreadable-reply',
    'bridge-unknown-response': 'bridge-unreadable-reply',
    'capture-error': 'relay-error',
    'bad-request': 'relay-rejected',
    // The one entry here that does NOT come from the service worker: the
    // content script sets it itself when its own channel is dead
    // (content/content-script.js `DEAD_CHANNEL`), because that failure never
    // reaches the worker at all. It rides this table because this table is
    // where a relay failure is turned into words, and because every entry in
    // it blocks — so routing a content-script cause through it cannot widen
    // what gets sent.
    'extension-reloaded': 'extension-reloaded',
    // `[added 2026-09-08]` Both were falling through to `native-call-failed`,
    // whose sentence is "the Locke desktop app could not be reached. Start it."
    // Nothing was unreachable in either case — see the notes in `decide()`.
    'host-panic': 'connector-crashed',
    'bridge-protocol-mismatch': 'bridge-version-mismatch',
    // Found by the drift pin added with the two above: `native-timeout` was
    // falling back too. "Could not be reached" is nearly true of a 190 s hang,
    // but "Start it" is not — the browser DID start the host; it is stuck.
    'native-timeout': 'connector-no-answer'
  };

  // Map the round-trip result → what we do with the page's request, AND the
  // reason string that explains it. FAIL CLOSED: anything that isn't a clean
  // allow, or a redact carrying a rebuilt request, blocks — exactly as before;
  // the only change is that each way of failing now has its own name.
  //
  // Verdict shape (the SW's reply): { ok, receipt: { decision, reason,
  // redactedCount, unchecked, unscreened, requestB64?, … } }, or
  // { ok: false, code, message } when the relay itself failed.
  // Reason for a block that fail-open would otherwise have released.
  const FILE_HELD = 'fail-open-file-held';
  // Exactly what the native host / bridge puts in the receipt (blockCause
  // 'infrastructure') it answers a not-releasable capture with under fail-open
  // (em dash U+2014). A block receipt carrying it maps to FILE_HELD.
  const FILE_HELD_REASON = 'Locke could not screen this request and it is not a plain chat message — held back (fail-open only sends recognised prompt-only chat messages unchecked)';

  // Relay codes that mean "screening could not complete" (an outage), as
  // opposed to a malformed answer (our/guard bug) or consent. Under the
  // desktop app's fail-open window these send the original (known chat turns only — see FILE_HELD); otherwise they
  // block as before. Absent codes fall to `native-call-failed` = unavailable.
  const RELAY_CODES_KEEP_BLOCKING = newSet([
    'data-consent-required', 'bridge-empty', 'bridge-unknown-response',
    'bridge-protocol-mismatch', 'capture-error', 'bad-request',
    // A host that ever sends the file-held answer as a code: never a release.
    FILE_HELD
  ]);
  // Is the request a redaction rebuilt (base64) one a fail-open window may send?
  function rebuiltReleasable(b64) {
    try { return releasableUnderFailOpen(bytesFromB64(b64)); } catch { return false; }
  }
  function failOpenSend(cause, waitedMs) {
    noteUncheckedSend(cause);
    return {
      action: 'send',
      reason: 'unchecked-fail-open',
      fields: { waitedMs, cause, because: 'user-fail-open-window' }
    };
  }

  // ── fail-open is default deny (zh#370) ───────────────────────────────────
  //
  // The fail-open window lets a KNOWN, PROMPT-ONLY CHAT TURN out when
  // screening cannot answer. Everything else is held on every fail-open path,
  // with its own reason so the user is told why. The rule is stated once per
  // component (Proxy and Bridge fail_open_shape.rs, this function); change all
  // three together. No hop trusts an "unchecked" allow it is handed: decide()
  // re-applies the rule to it.
  //
  // <releasableUnderFailOpen>
  // Standard base64, padded to a multiple of 4, canonical.
  const FAIL_OPEN_B64 = (x) => {
    if (x.length % 4 !== 0) return undefined;
    const val = (c) => {
      const n = StrCharCode(c, 0);
      if (n >= 65 && n <= 90) return n - 65;
      if (n >= 97 && n <= 122) return n - 71;
      if (n >= 48 && n <= 57) return n + 4;
      if (c === '+') return 62;
      if (c === '/') return 63;
      return undefined;
    };
    const quads = x.length / 4;
    const out = [];
    for (let qi = 0; qi < quads; qi++) {
      const q = Slice(x, qi * 4, qi * 4 + 4);
      let pad = 0;
      while (pad < 4 && q[3 - pad] === '=') pad++;
      if (pad > 2 || (pad > 0 && qi + 1 !== quads)) return undefined;
      let n = 0;
      for (let j = 0; j < 4; j++) {
        const v = j >= 4 - pad ? 0 : val(q[j]);
        if (v === undefined) return undefined;
        n = n * 64 + v;
      }
      if ((pad === 1 && n % 256 !== 0) || (pad === 2 && n % 65536 !== 0)) return undefined;
      const bytes = [MathFloor(n / 65536) % 256, MathFloor(n / 256) % 256, n % 256];
      for (let b = 0; b < 3 - pad; b++) ArrPush(out, bytes[b]);
    }
    return BytesFrom(out);
  };

  // claude.ai Connect RPC message schemas, field by field as seen on the wire
  // (LibreWolf HAR, 2026-11-22): [number, kind, repeated]. Proxy and Bridge
  // fail_open_shape.rs state the same table (claude_ai_rpc_schemas_are_pinned).
  const FAIL_OPEN_RPC = (() => {
    const one = (pairs) => ArrMap(pairs, (pr) => [pr[0], pr[1], false]);
    const CAI_MUTATION = one([[1, 'word'], [2, 'count']]);
    const CAI_CAPABILITIES = one(ArrMap([1, 2, 3, 6, 8, 10, 22, 24, 28, 33, 57], (n) => [n, 'flag']));
    const CAI_HEADER = one([[1, CAI_MUTATION], [2, 'word'], [3, 'small'], [7, CAI_CAPABILITIES], [14, 'word'],
      [15, 'nonce'], [19, 'flag']]);
    const CAI_MODEL = one([[2, 'word']]);
    const CAI_TOOL = one([[1, 'toolKey'], [2, 'flag']]);
    const CAI_TOOLS = [[1, CAI_TOOL, true]];
    const CAI_SETTINGS = one([[1, 'flag'], [7, 'flag'], [8, CAI_TOOLS], [10, 'small'], [14, 'small'], [16, 'word'],
      [17, 'word']]);
    const CAI_SETTINGS_UPDATE = one([[1, CAI_SETTINGS]]);
    const CAI_SEND = one([[1, 'word'], [2, 'word'], [3, 'text'], [7, CAI_MODEL], [8, CAI_SETTINGS_UPDATE],
      [12, 'zone'], [13, 'word'], [18, 'small'], [21, 'small'], [54, 'flag'], [57, CAI_MODEL], [59, 'flag']]);
    const CAI_LOCALE = one([[12, 'zone'], [13, 'word'], [18, 'small']]);
    const CAI_LOCALE_ACTION = one([[1, CAI_LOCALE]]);
    const CAI_PERFORM = one([[1, CAI_HEADER], [2, CAI_SEND], [15, CAI_LOCALE_ACTION]]);
    const CAI_CURSOR = one([[1, 'word']]);
    const CAI_TIMELINE_CAPABILITIES = one(ArrMap([6, 22, 24, 28, 33, 46, 47, 61], (n) => [n, 'small']));
    const CAI_TIMELINE = one([[1, 'word'], [2, CAI_CURSOR], [3, 'small'], [4, CAI_TIMELINE_CAPABILITIES],
      [5, 'word'], [6, 'small'], [8, 'zone'], [15, 'small']]);
    const CAI_REPORT_VIEWING = one([[1, 'word'], [2, 'word'], [3, 'flag']]);
    const CAI_CREDENTIALS = one([[1, 'word']]);
    const GPS_ONE = one([[1, 'small']]);
    // 2 is an id: empty in the HAR's sends, 16 letters and digits in dev.30's
    // hold lines (2026-11-23).
    const GPS_META = one([[1, 'small'], [2, 'optWord'], [3, 'word'], [4, 'word']]);
    const GPS_PROMPT = one([[1, 'text'], [2, 'small'], [7, 'small']]);
    const GPS_LANGUAGE = one([[1, 'word']]);
    const GPS_NESTED_ONE = one([[1, GPS_ONE]]);
    // 8 is the server's context token: base64, so it may hold `+`, `/`, `=`.
    const GPS_CONVERSATION = one([[1, 'word'], [8, 'token']]);
    const GPS_TURN = one([[1, GPS_PROMPT], [2, GPS_LANGUAGE], [4, 'attest'], [5, 'word'], [7, GPS_ONE], [8, 'small'],
      [11, 'small'], [12, 'small'], [18, GPS_NESTED_ONE], [19, 'small'], [28, 'small'], [31, 'nonce'], [42, GPS_ONE],
      [50, 'small'], [54, 'small'], [60, 'word'], [62, 'empty'], [68, 'small'], [69, 'small'], [72, GPS_CONVERSATION],
      [92, 'small'], [97, 'small'], [99, 'small']]);
    const GPS_INNER = one([[1, GPS_TURN], [4, 'small']]);
    const GPS_OUTER = one([[5, GPS_INNER]]);
    const GPS_REQUEST = one([[1, GPS_META], [2, 'small'], [8, GPS_OUTER]]);
    const GPS_ECHO = one([[1, 'small'], [9, one([[1, 'text']])]]);
    const GPS_FRAME = one([[1, GPS_REQUEST], [2, GPS_ECHO], [4, GPS_ONE]]);
    return { CAI_PERFORM, CAI_TIMELINE, CAI_REPORT_VIEWING, CAI_CREDENTIALS, GPS_FRAME };
  })();

  // May the user's fail-open window send this raw request (head, CRLFCRLF,
  // body — the synthesizeRequest output) unscreened? DEFAULT DENY: true only
  // for a known, prompt-only chat turn (catalogued host + route, body parses
  // into that surface's chat schema, no attachment anywhere). A port of
  // Proxy src/fail_open_shape.rs `releasable` and Bridge's copy — one rule,
  // three copies; change all together. The generic checks (opaque, denyKey)
  // can only turn a release into a hold.
  function releasableUnderFailOpen(raw) {
    const MAX_RELEASABLE_BODY = 6 * 1024 * 1024;
    const MAX_OPAQUE_STRING = 4096;
    const MAX_OPAQUE_ARRAY = 64;
    const MAX_OPAQUE_TOTAL = 8 * 1024;
    const MAX_ITEM_OPAQUE = 4 * 1024;
    const MAX_OPAQUE_BASE64 = 512;
    const MAX_MODEL_TOKEN = 256 * 1024;
    const MAX_AUTHORED = 1024 * 1024;
    const MAX_QUERY = 2048;
    const ANTHROPIC_PARAMS = [
      'model', 'messages', 'system', 'max_tokens', 'metadata', 'stop_sequences', 'stream',
      'temperature', 'top_k', 'top_p', 'tools', 'tool_choice', 'thinking', 'context_management',
      'output_config', 'output_format', 'service_tier', 'safeguards', 'thread', 'diagnostics'
    ];
    const CHAT_PARAMS = [
      'model', 'messages', 'stream', 'stream_options', 'temperature', 'top_p', 'n', 'stop',
      'max_tokens', 'max_completion_tokens', 'presence_penalty', 'frequency_penalty', 'logit_bias',
      'logprobs', 'top_logprobs', 'user', 'seed', 'tools', 'tool_choice', 'parallel_tool_calls',
      'response_format', 'reasoning_effort', 'metadata', 'store', 'service_tier', 'functions',
      'function_call', 'verbosity', 'safety_identifier', 'prompt_cache_key'
    ];
    const RESPONSES_PARAMS = [
      'type', 'model', 'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls',
      'reasoning', 'store', 'include', 'prompt_cache_key', 'prompt_cache_retention', 'text',
      'stream', 'generate', 'client_metadata', 'access_programs', 'previous_response_id',
      'temperature', 'top_p', 'max_output_tokens', 'max_tool_calls', 'metadata', 'service_tier',
      'truncation', 'user', 'safety_identifier', 'background', 'top_logprobs'
    ];
    const GEMINI_PARAMS = [
      'contents', 'systemInstruction', 'tools', 'toolConfig', 'generationConfig', 'safetySettings',
      'labels'
    ];
    const DENY = ['attach', 'file', 'image', 'upload', 'extracted', 'inline', 'document', 'blob',
      'audio', 'video', 'media', 'base64', 'dataurl', 'data_url', 'asset_pointer', 'selected_sources'];
    const INLINE = ['inlinedata', 'inline_data', 'filedata', 'file_data', 'image_url', 'imageurl',
      'input_image', 'input_file', 'input_audio', 'b64_json'];
    const MIME = ['mimetype', 'mime_type', 'media_type', 'mediatype'];
    const MIME_TOPS = ['application/', 'image/', 'text/', 'audio/', 'video/', 'font/', 'model/'];
    const GEMINI_PATH = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate';
    const fatal = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const hasOwn = (o, k) => ownProp(o, k);

    // Budgets. `opaque` is what is left of the settings budget (the whole
    // request, or the one message/block/item under judgement); `authored` is
    // what is left for the authored JSON value being walked.
    const opaqueB = { left: MAX_OPAQUE_TOTAL };
    const authoredB = { left: 0 };
    const take = (cell, n) => {
      if (n > cell.left) return false;
      cell.left -= n;
      return true;
    };
    const spend = (n) => take(opaqueB, n);
    // Run f with a fresh budget of n in cell, then restore the outer one.
    const within = (cell, n, f) => {
      const outer = cell.left;
      cell.left = n;
      let ok;
      try { ok = f(); } finally { cell.left = outer; }
      return ok;
    };
    const item = (f) => within(opaqueB, MAX_ITEM_OPAQUE, f);

    // UTF-8 byte length (Rust's str::len) of a well-formed string.
    const utf8Len = (s) => {
      let n = 0;
      for (let i = 0; i < s.length; i++) {
        const c = StrCharCode(s, i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
        else n += 3;
      }
      return n;
    };
    const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    // What serde_json would accept: depth under its 128 recursion limit, no
    // lone-surrogate escape, no number that overflows a double.
    const sane = (v, depth) => {
      if (typeof v === 'string') return !ReTest(LONE_SURROGATE, v);
      if (typeof v === 'number') return NumIsFinite(v);
      if (v === null || typeof v !== 'object') return true;
      if (depth + 1 >= 128) return false;
      if (isArray(v)) return ArrEvery(v, (x) => sane(x, depth + 1));
      return ArrEvery(ObjKeys(v), (k) => !ReTest(LONE_SURROGATE, k) && sane(v[k], depth + 1));
    };
    // A repeated key in any object of already-valid JSON text. JSON.parse keeps
    // the last one and cannot see it; the Rust reader refuses it, so must this.
    const hasDuplicateKey = (text) => {
      const stack = [];
      let prev = '';
      const re = /"(?:[^"\\]|\\[\s\S])*"|[{}[\],]/g;
      let m;
      while ((m = ReExec(re, text)) !== null) {
        const t = m[0];
        if (t === '{') ArrPush(stack, newSet([]));
        else if (t === '[') ArrPush(stack, null);
        else if (t === '}' || t === ']') ArrPop(stack);
        else if (t[0] === '"') {
          const top = stack[stack.length - 1];
          if (top && (prev === '{' || prev === ',')) {
            const key = JSON.parse(t);
            if (SetHas(top, key)) return true;
            SetAdd(top, key);
          }
        }
        prev = t[0] === '"' ? '"' : t;
      }
      return false;
    };
    const parseJson = (text) => {
      let v;
      try { v = JSON.parse(text); } catch { return undefined; }
      if (hasDuplicateKey(text)) return undefined;
      return sane(v, 0) ? { v } : undefined;
    };

    const isObj = (v) => v !== null && typeof v === 'object' && !isArray(v);
    const get = (o, k) => (hasOwn(o, k) ? o[k] : undefined);
    const isStr = (v) => typeof v === 'string';
    const strOrAbsent = (v) => v === undefined || v === null || typeof v === 'string';
    const asStr = (v) => (typeof v === 'string' ? v : undefined);
    const noneOr = (v, f) => v === undefined || f(v);
    const lower = (s) => StrReplace(s, /[A-Z]/g, (c) => StrFromCharCode(StrCharCode(c, 0) + 32));
    const isAscii = (s) => ReTest(/^[\x00-\x7f]*$/, s);
    // Keys on these surfaces are ASCII; one that is not could fold to an
    // attachment key somewhere this rule does not look, so it counts as one.
    const denyKey = (key) => {
      if (!isAscii(key)) return true;
      const k = lower(key);
      return ArrSome(DENY, (d) => Includes(k, d));
    };
    const empty = (v) => {
      if (v === null || v === false) return true;
      if (typeof v === 'string') return v.length === 0;
      if (isArray(v)) return v.length === 0;
      if (isObj(v)) return ObjKeys(v).length === 0;
      return false;
    };
    const emptyOrAbsent = (v) => v === undefined || empty(v);
    const onlyKeys = (o, allowed) => ArrEvery(ObjKeys(o), (k) => Includes(allowed, k));

    // Rust's char::is_whitespace (Unicode White_Space; not JS's, which adds U+FEFF and drops U+0085).
    const isWs = (c) => (c >= 9 && c <= 13) || c === 32 || c === 0x85 || c === 0xa0 || c === 0x1680 ||
      (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
    const rtrim = (s) => {
      let a = 0;
      let b = s.length;
      while (a < b && isWs(StrCharCode(s, a))) a++;
      while (b > a && isWs(StrCharCode(s, b - 1))) b--;
      return Slice(s, a, b);
    };
    const trimStart = (s) => {
      let a = 0;
      while (a < s.length && isWs(StrCharCode(s, a))) a++;
      return Slice(s, a);
    };

    // `data:<type>;base64,…`
    const dataUri = (s) => {
      const t = trimStart(s);
      return lower(Slice(t, 0, 5)) === 'data:' && Includes(lower(t), ';base64,');
    };
    // At least `min` bytes of only the base64 alphabets (standard and URL-safe, padded).
    const base64Run = (s, min) => s.length >= min && ReTest(/^[A-Za-z0-9+/\-_=]*$/, s);
    // A settings string: short, not a data URI, not a long bare base64 run.
    const opaqueStringOk = (s) => utf8Len(s) <= MAX_OPAQUE_STRING && !dataUri(s) && !base64Run(s, MAX_OPAQUE_BASE64);

    // Settings, ids and metadata: short strings, short arrays, no attachment key.
    const opaque = (v) => {
      if (typeof v === 'string') return opaqueStringOk(v) && spend(utf8Len(v));
      if (isArray(v)) return v.length <= MAX_OPAQUE_ARRAY && ArrEvery(v, opaque);
      if (isObj(v)) {
        return ArrEvery(ObjKeys(v), (k) => (!denyKey(k) || empty(v[k])) && spend(utf8Len(k)) && opaque(v[k]));
      }
      return spend(8);
    };

    // JSON the model or the client wrote as structure (a tool call's input, a
    // Gemini function call or response, tool definitions): free keys and text,
    // but no inline-data container, no {mime type, data} blob, no data URI, no
    // long bare base64, no non-ASCII key; bounded by MAX_AUTHORED.
    const authoredWalk = (v) => {
      if (typeof v === 'string') return !dataUri(v) && !base64Run(v, MAX_OPAQUE_STRING) && take(authoredB, utf8Len(v));
      if (isArray(v)) return ArrEvery(v, authoredWalk);
      if (isObj(v)) {
        const keys = ObjKeys(v);
        const dataV = get(v, 'data');
        const blob = ArrSome(keys, (k) => Includes(MIME, lower(k)) && typeof v[k] === 'string') &&
          typeof dataV === 'string' && dataV !== '';
        return !blob && ArrEvery(keys, (k) => isAscii(k) &&
          (!Includes(INLINE, lower(k)) || empty(v[k])) && take(authoredB, utf8Len(k)) && authoredWalk(v[k]));
      }
      return take(authoredB, 8);
    };
    const authored = (v) => within(authoredB, MAX_AUTHORED, () => authoredWalk(v));
    // A tool's output text (zh#370 round 3): free text, but no data URI and no
    // bare base64 run of MAX_OPAQUE_STRING or more — authored()'s string checks.
    // EncodedRun (Rust): one linear scan over every tool output in the
    // request for the longest base64/hex run anywhere. Whitespace inside a run
    // (wrapped output) continues it; any other character ends it; a line of
    // MIN_WRAPPED_LINE or more carries it on; the run carries across outputs.
    const MIN_WRAPPED_LINE = 16;
    const MAX_LINE_SHORT = 4;
    const encRun = { run: 0, open: false, token: 0, lines: 0, longest: 0 };
    // The line view (Rust `EncodedRun::line`): lines split at a newline or a
    // literal backslash-n; a leading line number (spaces, digits, then a tab
    // or an arrow) dropped; quotes, commas, pipes and backslashes are
    // wrappers. An encoded line adds to the line run, a short line with no
    // encoded token leaves it, anything else (or PEM armour) ends it.
    const isWrapper = (c) => c === 32 || c === 9 || c === 13 || c === 34 || c === 39 || c === 44 ||
      c === 124 || c === 92;
    const isTrimSpace = (c) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
    const encLine = (s, from, to) => {
      let i = from;
      while (i < to && StrCharCode(s, i) === 32) i++;
      let j = i;
      while (j < to && StrCharCode(s, j) >= 48 && StrCharCode(s, j) <= 57) j++;
      if (j > i && j < to && (StrCharCode(s, j) === 9 || StrCharCode(s, j) === 0x2192)) from = j + 1;
      while (from < to && isTrimSpace(StrCharCode(s, from))) from++;
      let encoded = 0, short = 0, other = 0, token = 0;
      const end = () => {
        if (token >= MIN_WRAPPED_LINE) encoded += token; else short += token;
        token = 0;
      };
      for (let k = from; k < to; k++) {
        const c = StrCharCode(s, k);
        if (isB64(c)) { token++; continue; }
        end();
        // Rust counts bytes: a non-ASCII character is 2-4 'other' bytes.
        if (!isWrapper(c)) other += c < 0x80 ? 1 : c < 0x800 || (c >= 0xD800 && c <= 0xDFFF) ? 2 : 3;
      }
      end();
      if (StrStartsWith(s, '-----', from) && from + 5 <= to) {
        encRun.lines = 0;
      } else if (encoded > 0 && other === 0 && short <= MAX_LINE_SHORT) {
        encRun.lines += encoded;
        if (encRun.lines > encRun.longest) encRun.longest = encRun.lines;
      } else if (encoded > 0 || other + short > MAX_LINE_SHORT) {
        encRun.lines = 0;
      }
    };
    const encLines = (s) => {
      let start = 0;
      for (let i = 0; i < s.length; i++) {
        const c = StrCharCode(s, i);
        if (c === 10) { encLine(s, start, i); start = i + 1; } else if (c === 92 && StrCharCode(s, i + 1) === 110) {
          encLine(s, start, i); i++; start = i + 1;
        }
      }
      encLine(s, start, s.length);
    };
    const endToken = () => {
      const len = encRun.token;
      encRun.token = 0;
      if (len === 0) return;
      if (!encRun.open) encRun.run = 0;
      encRun.run += len;
      encRun.open = len >= MIN_WRAPPED_LINE;
      if (encRun.run > encRun.longest) encRun.longest = encRun.run;
    };
    const isB64 = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
      c === 43 || c === 47 || c === 45 || c === 95 || c === 61;
    const toolTextOk = (s) => {
      encLines(s);
      for (let i = 0; i < s.length; i++) {
        const c = StrCharCode(s, i);
        if (isB64(c)) {
          encRun.token++;
        } else {
          endToken();
          if (!(c === 32 || c === 9 || c === 13 || c === 10)) encRun.open = false;
        }
      }
      endToken();
      return encRun.longest < MAX_OPAQUE_STRING;
    };
    const toolText = (v) => typeof v === 'string' && toolTextOk(v);
    // A provider-minted token (signature, encrypted reasoning): a string, not past MAX_MODEL_TOKEN.
    const modelToken = (v) => v === undefined || v === null || (typeof v === 'string' && utf8Len(v) <= MAX_MODEL_TOKEN);

    const restOpaque = (o, skip) => ArrEvery(ArrFilter(ObjKeys(o), (k) => !Includes(skip, k)), (k) => (!denyKey(k) || empty(o[k])) && spend(utf8Len(k)) && opaque(o[k]));

    // ── Anthropic API ──
    const textBlock = (b) => item(() => isObj(b) && get(b, 'type') === 'text' && isStr(get(b, 'text')) &&
      onlyKeys(b, ['type', 'text', 'cache_control', 'citations']) &&
      noneOr(get(b, 'cache_control'), opaque) && noneOr(get(b, 'citations'), opaque));
    const toolReference = (b) => isObj(b) && onlyKeys(b, ['type', 'tool_name']) &&
      get(b, 'type') === 'tool_reference' && isStr(get(b, 'tool_name')) && utf8Len(get(b, 'tool_name')) <= 256;
    const anthropicBlock = (b) => item(() => {
      if (!isObj(b)) return false;
      switch (asStr(get(b, 'type'))) {
        case 'text': return textBlock(b);
        case 'thinking':
          return onlyKeys(b, ['type', 'thinking', 'signature', 'cache_control']) &&
            isStr(get(b, 'thinking')) && modelToken(get(b, 'signature')) &&
            noneOr(get(b, 'cache_control'), opaque);
        case 'redacted_thinking':
          return onlyKeys(b, ['type', 'data', 'cache_control']) &&
            isStr(get(b, 'data')) && modelToken(get(b, 'data')) &&
            noneOr(get(b, 'cache_control'), opaque);
        case 'tool_use':
        case 'server_tool_use':
          return onlyKeys(b, ['type', 'id', 'name', 'input', 'cache_control', 'caller']) &&
            isStr(get(b, 'name')) && isObj(get(b, 'input')) && authored(get(b, 'input')) &&
            restOpaque(b, ['name', 'input']);
        case 'tool_result': {
          if (!onlyKeys(b, ['type', 'tool_use_id', 'content', 'is_error', 'cache_control'])) return false;
          const c = get(b, 'content');
          const contentOk = c === undefined || (typeof c === 'string' && toolTextOk(c)) ||
            (isArray(c) && ArrEvery(c, (p) => (textBlock(p) && toolText(get(p, 'text'))) || toolReference(p)));
          return contentOk && restOpaque(b, ['content']);
        }
        default: return false;
      }
    });
    const anthropicMessage = (m) => item(() => {
      if (!isObj(m)) return false;
      const role = asStr(get(m, 'role'));
      if (!(role === 'user' || role === 'assistant' || role === 'system')) return false;
      const c = get(m, 'content');
      const contentOk = typeof c === 'string' || (isArray(c) && ArrEvery(c, anthropicBlock));
      return contentOk && restOpaque(m, ['role', 'content']);
    });
    const anthropic = (o) => {
      if (!isObj(o)) return false;
      const msgs = get(o, 'messages');
      if (!isArray(msgs)) return false;
      const sys = get(o, 'system');
      const systemOk = sys === undefined || sys === null || typeof sys === 'string' ||
        (isArray(sys) && ArrEvery(sys, textBlock));
      return systemOk && onlyKeys(o, ANTHROPIC_PARAMS) && ArrEvery(msgs, anthropicMessage) &&
        noneOr(get(o, 'tools'), authored) && noneOr(get(o, 'tool_choice'), authored) &&
        restOpaque(o, ['messages', 'system', 'tools', 'tool_choice']);
    };

    // ── claude.ai ──
    const claudeAiRoute = (p) => {
      const pre = '/api/organizations/';
      if (!StrStartsWith(p, pre)) return null;
      const seg = StrSplit(Slice(p, pre.length), '/');
      if (seg.length !== 4) return null;
      const _d6 = seg, org = At(_d6, 0), cc = At(_d6, 1), conv = At(_d6, 2), leaf = At(_d6, 3);
      if (org === '' || conv === '' || cc !== 'chat_conversations') return null;
      if (leaf === 'completion' || leaf === 'retry_completion' || leaf === 'title') return leaf;
      return null;
    };
    const claudeAi = (route, o) => {
      if (!isObj(o)) return false;
      if (route === 'title') {
        return onlyKeys(o, ['message_content', 'recent_titles']) && isStr(get(o, 'message_content')) &&
          noneOr(get(o, 'recent_titles'), (t) => isArray(t) && t.length <= MAX_OPAQUE_ARRAY && ArrEvery(t, isStr));
      }
      const promptOk = route === 'completion' ? isStr(get(o, 'prompt')) : strOrAbsent(get(o, 'prompt'));
      return promptOk && emptyOrAbsent(get(o, 'sync_sources')) && noneOr(get(o, 'tools'), authored) &&
        restOpaque(o, ['prompt', 'tools']);
    };

    // ── ChatGPT web ──
    const chatgptMessage = (m) => item(() => {
      if (!isObj(m)) return false;
      const c = get(m, 'content');
      if (!isObj(c)) return false;
      const contentOk = onlyKeys(c, ['content_type', 'parts']) && get(c, 'content_type') === 'text' &&
        isArray(get(c, 'parts')) && ArrEvery(get(c, 'parts'), isStr);
      return contentOk && restOpaque(m, ['content']);
    });
    const chatgpt = (o, send) => {
      if (!isObj(o)) return false;
      if (!send) return !hasOwn(o, 'messages') && restOpaque(o, []);
      const msgs = get(o, 'messages');
      if (!isArray(msgs)) return false;
      return msgs.length > 0 && ArrEvery(msgs, chatgptMessage) && restOpaque(o, ['messages']);
    };

    // ── Gemini web ──
    // application/x-www-form-urlencoded decoding; undefined on a bad escape or
    // non-UTF-8 result. Byte-wise, as the Rust is (a "%+f" escape included).
    const formDecode = (s) => {
      const b = TextEnc(new TextEncoder(), s);
      const out = [];
      const hexv = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1);
      for (let i = 0; i < b.length; i++) {
        if (b[i] === 0x2b) ArrPush(out, 0x20);
        else if (b[i] === 0x25) {
          if (i + 3 > b.length) return undefined;
          const x = b[i + 1];
          const y = b[i + 2];
          let v;
          // u8::from_str_radix accepts one leading '+'.
          if (x === 0x2b) { const d = hexv(y); if (d < 0) return undefined; v = d; }
          else { const h = hexv(x); const l = hexv(y); if (h < 0 || l < 0) return undefined; v = h * 16 + l; }
          ArrPush(out, v);
          i += 2;
        } else ArrPush(out, b[i]);
      }
      try { return TextDec(fatal, BytesFrom(out)); } catch { return undefined; }
    };
    // An uploaded file's reference: its upload path (`/…`) or its MIME type.
    const geminiUploadRef = (v) => {
      if (typeof v === 'string') {
        return StrStartsWith(v, '/') || ArrSome(MIME_TOPS, (t) => StrStartsWith(lower(v), t));
      }
      if (isArray(v)) return ArrSome(v, geminiUploadRef);
      if (isObj(v)) return ArrSome(ObjKeys(v), (k) => geminiUploadRef(v[k]));
      return false;
    };
    // A Gemini web form: `f.req` once and `at` (the page's own token), nothing
    // else; the `f.req` text, or undefined.
    const geminiForm = (body) => {
      let freq;
      let at = false;
      // The page ends its form with `&` (2026-11): an empty pair is no field.
      // Each field at most once: a repeated `at` would be an unbounded channel.
      for (let _i7 = 0, _a7 = ArrFilter(StrSplit(body, '&'), (x) => x !== ''); _i7 < _a7.length; _i7++) { const pair = _a7[_i7];
        const eq = IndexOf(pair, '=');
        const k = formDecode(eq < 0 ? pair : Slice(pair, 0, eq));
        const v = formDecode(eq < 0 ? '' : Slice(pair, eq + 1));
        if (k === 'f.req' && v !== undefined && freq === undefined) freq = v;
        else if (k === 'at' && v !== undefined && !at && utf8Len(v) <= MAX_OPAQUE_STRING) at = true;
        else return undefined;
       }
      return freq;
    };
    const geminiWeb = (body) => {
      const freq = geminiForm(body);
      if (freq === undefined) return false;
      const po = parseJson(freq);
      if (!po || !isArray(po.v) || po.v.length < 2) return false;
      const _d8 = po.v, first = At(_d8, 0), inner = At(_d8, 1), rest = Slice(_d8, 2);
      if (first !== null || !ArrEvery(rest, opaque)) return false;
      if (typeof inner !== 'string') return false;
      const pi = parseJson(inner);
      if (!pi || !isArray(pi.v) || pi.v.length < 1) return false;
      const _d9 = pi.v, turn = At(_d9, 0), others = Slice(_d9, 1);
      const turnOk = isArray(turn) && turn.length >= 1 && typeof turn[0] === 'string' &&
        ArrEvery(Slice(turn, 1), (x) => x === null || typeof x === 'boolean' || typeof x === 'number');
      return turnOk && ArrEvery(others, (x) => opaque(x) && !geminiUploadRef(x));
    };

    // ── duck.ai ──
    const duck = (o) => {
      if (!isObj(o)) return false;
      const msgs = get(o, 'messages');
      if (!isArray(msgs)) return false;
      return ArrEvery(msgs, (m) => {
        if (!isObj(m) || !onlyKeys(m, ['role', 'content'])) return false;
        const role = asStr(get(m, 'role'));
        if (!(role === 'user' || role === 'assistant')) return false;
        const c = get(m, 'content');
        if (typeof c === 'string') return true;
        return isArray(c) && ArrEvery(c, (p) => isObj(p) && onlyKeys(p, ['type', 'text']) &&
          get(p, 'type') === 'text' && isStr(get(p, 'text')));
      }) && restOpaque(o, ['messages']);
    };

    // ── OpenAI chat completions ──
    const toolCallsOk = (v) => isArray(v) && ArrEvery(v, (c) => isObj(c) &&
      onlyKeys(c, ['id', 'type', 'function', 'custom']) &&
      ArrEvery(['function', 'custom'], (k) => noneOr(get(c, k), (f) => isObj(f) &&
        onlyKeys(f, ['name', 'arguments', 'input']) && ArrEvery(ObjKeys(f), (x) => isStr(f[x])))));
    const chatPart = (p) => {
      if (!isObj(p)) return false;
      const t = asStr(get(p, 'type'));
      if (t === 'text') return onlyKeys(p, ['type', 'text']) && isStr(get(p, 'text'));
      if (t === 'refusal') return onlyKeys(p, ['type', 'refusal']) && isStr(get(p, 'refusal'));
      return false;
    };
    const chatCompletions = (o) => {
      if (!isObj(o)) return false;
      const msgs = get(o, 'messages');
      if (!isArray(msgs)) return false;
      return ArrEvery(msgs, (m) => item(() => {
        if (!isObj(m)) return false;
        if (!onlyKeys(m, ['role', 'content', 'name', 'tool_calls', 'tool_call_id', 'refusal'])) return false;
        if (!isStr(get(m, 'role'))) return false;
        const c = get(m, 'content');
        const contentOk = c === undefined || c === null || typeof c === 'string' ||
          (isArray(c) && ArrEvery(c, chatPart));
        // A tool-role message is a tool's output.
        const role = get(m, 'role');
        const toolOk = !(role === 'tool' || role === 'function') ||
          (typeof c === 'string' ? toolTextOk(c)
            : isArray(c) ? ArrEvery(c, (p) => get(p, 'type') !== 'text' || toolText(get(p, 'text')))
              : true);
        return contentOk && restOpaque(m, ['content', 'tool_calls']) && noneOr(get(m, 'tool_calls'), toolCallsOk) &&
          toolOk;
      })) && onlyKeys(o, CHAT_PARAMS) &&
        ArrEvery(['tools', 'functions', 'tool_choice'], (k) => noneOr(get(o, k), authored)) &&
        restOpaque(o, ['messages', 'tools', 'functions', 'tool_choice']);
    };

    // ── OpenAI Responses / Codex ──
    const inputTextParts = (v) => {
      if (typeof v === 'string') return true;
      if (!isArray(v)) return false;
      return ArrEvery(v, (p) => {
        if (!isObj(p) || !onlyKeys(p, ['type', 'text', 'annotations', 'logprobs'])) return false;
        const t = asStr(get(p, 'type'));
        return (t === 'input_text' || t === 'output_text' || t === 'text' || t === 'summary_text') &&
          isStr(get(p, 'text')) && noneOr(get(p, 'annotations'), opaque) && noneOr(get(p, 'logprobs'), opaque);
      });
    };
    // inputTextParts for a tool's output: each text is toolTextOk.
    const outputTextParts = (v) => {
      if (typeof v === 'string') return toolTextOk(v);
      if (isArray(v)) return inputTextParts(v) && ArrEvery(v, (p) => toolText(get(p, 'text')));
      return false;
    };
    const responseItem = (o) => item(() => {
      if (!isObj(o)) return false;
      switch (asStr(get(o, 'type'))) {
        case 'message':
        case undefined:
          return onlyKeys(o, ['type', 'id', 'role', 'content', 'status', 'phase',
            'internal_chat_message_metadata_passthrough']) && isStr(get(o, 'role')) &&
            inputTextParts(get(o, 'content')) && restOpaque(o, ['content']);
        case 'configuration_update':
          return onlyKeys(o, ['type', 'id', 'reasoning']) && restOpaque(o, []);
        case 'reasoning':
          return onlyKeys(o, ['type', 'id', 'summary', 'encrypted_content', 'content', 'status']) &&
            noneOr(get(o, 'summary'), inputTextParts) &&
            noneOr(get(o, 'content'), (c) => c === null || inputTextParts(c)) &&
            modelToken(get(o, 'encrypted_content')) &&
            restOpaque(o, ['summary', 'content', 'encrypted_content']);
        case 'function_call':
        case 'custom_tool_call':
        case 'local_shell_call':
          return onlyKeys(o, ['type', 'id', 'call_id', 'name', 'arguments', 'input', 'action', 'status']) &&
            ArrEvery(ArrFilter(ObjKeys(o), (k) => k !== 'action'), (k) => typeof o[k] === 'string' || o[k] === null) &&
            noneOr(get(o, 'action'), opaque);
        case 'function_call_output':
        case 'custom_tool_call_output':
        case 'local_shell_call_output':
          return onlyKeys(o, ['type', 'id', 'call_id', 'output', 'status',
            'internal_chat_message_metadata_passthrough']) &&
            outputTextParts(get(o, 'output')) && restOpaque(o, ['output']);
        case 'additional_tools':
          return onlyKeys(o, ['type', 'id', 'role', 'tools']) && noneOr(get(o, 'tools'), authored) &&
            restOpaque(o, ['tools']);
        default: return false;
      }
    });
    const responses = (o, ws) => {
      if (!isObj(o)) return false;
      if (ws && get(o, 'type') !== 'response.create') return false;
      const input = get(o, 'input');
      const inputOk = typeof input === 'string' || (isArray(input) && ArrEvery(input, responseItem));
      return inputOk && onlyKeys(o, RESPONSES_PARAMS) && strOrAbsent(get(o, 'instructions')) &&
        noneOr(get(o, 'tools'), authored) && noneOr(get(o, 'tool_choice'), authored) &&
        restOpaque(o, ['input', 'instructions', 'tools', 'tool_choice']);
    };

    // ── Gemini API ──
    const geminiApiRoute = (p) => {
      if (!StrStartsWith(p, '/')) return false;
      const seg = StrSplit(Slice(p, 1), '/');
      if (seg.length !== 3 || seg[1] !== 'models') return false;
      const model = seg[2];
      const c = IndexOf(model, ':');
      if (!StrStartsWith(seg[0], 'v') || c < 0) return false;
      const verb = Slice(model, c + 1);
      return c > 0 && (verb === 'generateContent' || verb === 'streamGenerateContent' || verb === 'countTokens');
    };
    // {name, args, id}: the model's call; its args walked as authored JSON.
    const geminiFunctionCall = (f) => isObj(f) && onlyKeys(f, ['name', 'args', 'id']) &&
      isStr(get(f, 'name')) && strOrAbsent(get(f, 'id')) &&
      noneOr(get(f, 'args'), (a) => isObj(a) && authored(a));
    // {name, response, id, parts, …}: the tool's answer; parts may only be text.
    const geminiFunctionResponse = (f) => item(() => isObj(f) &&
      onlyKeys(f, ['name', 'response', 'id', 'parts', 'willContinue', 'scheduling']) &&
      isStr(get(f, 'name')) &&
      noneOr(get(f, 'response'), (r) => isObj(r) && authored(r)) &&
      noneOr(get(f, 'parts'), (parts) => isArray(parts) &&
        ArrEvery(parts, (p) => isObj(p) && onlyKeys(p, ['text']) && toolText(get(p, 'text')))) &&
      restOpaque(f, ['name', 'response', 'parts']));
    const geminiApi = (o) => {
      if (!isObj(o)) return false;
      const contents = get(o, 'contents');
      if (!isArray(contents)) return false;
      const contentOk = (c) => isObj(c) && onlyKeys(c, ['role', 'parts']) && strOrAbsent(get(c, 'role')) &&
        isArray(get(c, 'parts')) && ArrEvery(get(c, 'parts'), (p) => isObj(p) && ObjKeys(p).length > 0 &&
          onlyKeys(p, ['text', 'thought', 'thoughtSignature', 'functionCall', 'functionResponse']) &&
          strOrAbsent(get(p, 'text')) && modelToken(get(p, 'thoughtSignature')) &&
          noneOr(get(p, 'thought'), (t) => typeof t === 'boolean') &&
          noneOr(get(p, 'functionCall'), geminiFunctionCall) &&
          noneOr(get(p, 'functionResponse'), geminiFunctionResponse));
      return ArrEvery(contents, contentOk) && noneOr(get(o, 'systemInstruction'), contentOk) &&
        onlyKeys(o, GEMINI_PARAMS) && noneOr(get(o, 'tools'), authored) &&
        restOpaque(o, ['contents', 'systemInstruction', 'tools']);
    };

    // ── content-free page calls (round 4) ──
    // Calls a chat page or client makes around a send that carry no user
    // content (anti-abuse tokens, ids, settings), read off real traffic. Each
    // exact: one host and route, a closed key list, every value a setting or a
    // token of a fixed alphabet and a bounded size. The tokens are opaque, so
    // each is a bounded side channel, at most its cap per call.
    const SENTINEL_P = 2048;
    const SENTINEL_PREPARE_TOKEN = 12 * 1024;
    const SENTINEL_POW = 2048;
    const SENTINEL_TURNSTILE = 12 * 1024;
    const MAX_WORD = 64;
    const MAX_RPC_ARGS = 2048;
    const MAX_RPC_CALLS = 16;
    const MAX_SHORT_LIST = 16;
    // FQjvN, UQJUK, Ub3MPb, VVSn5c and VxUbXb: by name only, from the hold
    // lines of a page load (dev.30, 2026-11-23). A listed call still carries
    // settings only.
    const GEMINI_RPCS = [
      'CNgdBe', 'DYBcR', 'ESY5D', 'FQjvN', 'GPRiHf', 'I4z33b', 'K4WWud', 'L5adhe', 'MaZiqc',
      'PCck7e', 'Te6DCf', 'UQJUK', 'Ub3MPb', 'VVSn5c', 'VxUbXb', 'aPya6c', 'cCSu7', 'cYRIkd',
      'ku4Jyf', 'maGuAc', 'o30O0e', 'otAQ7b', 'ozz5Z', 'sJBwce', 'whPPme'
    ];
    const absentNullOr = (v, f) => v === undefined || v === null || f(v);
    // An anti-abuse token: base64 (standard or URL-safe), padding, `~`.
    const tokenOk = (v, max) => typeof v === 'string' && v.length <= max && ReTest(/^[A-Za-z0-9+/=_~-]+$/, v);
    // A short id or setting word: letters, digits, `-`, `_`, `.` (a timezone
    // also `/` and `+`); at most MAX_WORD bytes.
    const wordOk = (v, tz) => typeof v === 'string' && v.length <= MAX_WORD &&
      ReTest(tz ? /^[A-Za-z0-9._/+-]+$/ : /^[A-Za-z0-9._-]+$/, v);
    const word = (v) => wordOk(v, false);
    // A short opaque token the server minted: a word that may also hold
    // standard base64's `+`, `/` and `=`.
    const tokenWordOk = (v) => typeof v === 'string' && v.length <= MAX_WORD && ReTest(/^[A-Za-z0-9._+/=-]+$/, v);
    const sentinelPrepare = (v) => isObj(v) && onlyKeys(v, ['p']) && tokenOk(get(v, 'p'), SENTINEL_P);
    const sentinelFinalize = (v) => isObj(v) &&
      onlyKeys(v, ['prepare_token', 'proofofwork', 'turnstile']) &&
      tokenOk(get(v, 'prepare_token'), SENTINEL_PREPARE_TOKEN) &&
      absentNullOr(get(v, 'proofofwork'), (x) => tokenOk(x, SENTINEL_POW)) &&
      absentNullOr(get(v, 'turnstile'), (x) => tokenOk(x, SENTINEL_TURNSTILE));
    const chatgptInit = (v) => isObj(v) &&
      onlyKeys(v, ['conversation_id', 'conversation_origin', 'gizmo_id', 'requested_default_model',
        'system_hints', 'timezone', 'timezone_offset_min']) &&
      absentNullOr(get(v, 'conversation_id'), word) &&
      absentNullOr(get(v, 'conversation_origin'), word) &&
      absentNullOr(get(v, 'gizmo_id'), word) &&
      absentNullOr(get(v, 'requested_default_model'), word) &&
      absentNullOr(get(v, 'system_hints'), (x) => isArray(x) && x.length <= MAX_SHORT_LIST && ArrEvery(x, word)) &&
      absentNullOr(get(v, 'timezone'), (x) => wordOk(x, true)) &&
      absentNullOr(get(v, 'timezone_offset_min'), (x) => typeof x === 'number');
    // ChatGPT's live-update socket: /ws/user/<id>, or behind one shard segment.
    const chatgptWsRoute = (p) => {
      const seg = StrSplit(p, '/');
      const tail = seg.length === 5 && word(seg[1]) ? Slice(seg, 2) : Slice(seg, 1);
      return seg[0] === '' && tail.length === 3 && tail[0] === 'ws' && tail[1] === 'user' && word(tail[2]);
    };
    const presenceState = (x) => x === 'foreground' || x === 'background';
    const chatgptWs = (v) => isArray(v) && v.length > 0 && v.length <= MAX_SHORT_LIST && ArrEvery(v, (c) => {
      if (!isObj(c)) return false;
      const cmd = get(c, 'command');
      if (!isObj(cmd)) return false;
      const type = get(cmd, 'type');
      return onlyKeys(c, ['command', 'id']) && typeof get(c, 'id') === 'number' &&
        onlyKeys(cmd, ['type', 'state', 'presence', 'topic_id', 'metadata']) &&
        (type === 'connect' || type === 'subscribe' || type === 'unsubscribe' || type === 'presence') &&
        absentNullOr(get(cmd, 'state'), presenceState) &&
        absentNullOr(get(cmd, 'topic_id'), word) &&
        absentNullOr(get(cmd, 'presence'), (pr) => isObj(pr) && onlyKeys(pr, ['state', 'type']) &&
          absentNullOr(get(pr, 'state'), presenceState) && absentNullOr(get(pr, 'type'), (t) => t === 'presence')) &&
        absentNullOr(get(cmd, 'metadata'), (m) => isObj(m) &&
          onlyKeys(m, ['codex_usage_push', 'codex_usage_client']) &&
          absentNullOr(get(m, 'codex_usage_push'), (x) => typeof x === 'boolean') &&
          absentNullOr(get(m, 'codex_usage_client'), word));
    });
    // Nulls, booleans, numbers and short words, in arrays.
    const settingsTree = (v) => {
      if (v === null || typeof v === 'boolean' || typeof v === 'number') return true;
      if (typeof v === 'string') return word(v);
      if (isArray(v)) return ArrEvery(v, settingsTree);
      return false;
    };
    // Gemini web's listed settings RPCs: f.req=[[[rpcid, "<args>", null, "generic"], …]].
    const geminiBatch = (body) => {
      const freq = geminiForm(body);
      if (freq === undefined) return false;
      const po = parseJson(freq);
      if (po === undefined) return false;
      const outer = po.v;
      if (!isArray(outer) || outer.length !== 1 || !isArray(outer[0])) return false;
      const calls = outer[0];
      return calls.length > 0 && calls.length <= MAX_RPC_CALLS && ArrEvery(calls, (c) => {
        if (!isArray(c) || c.length !== 4) return false;
        const id = c[0];
        const args = c[1];
        const tag = c[3];
        if (!Includes(GEMINI_RPCS, id) || typeof args !== 'string' || c[2] !== null || typeof tag !== 'string') return false;
        if (!(tag === 'generic' || ReTest(/^[0-9]{1,4}$/, tag))) return false;
        if (utf8Len(args) > MAX_RPC_ARGS) return false;
        const pa = parseJson(args);
        return pa !== undefined && settingsTree(pa.v);
      });
    };
    // Gemini web's attestation handshake: ["<client id>"].
    const waaCreate = (body) => {
      const r = parseJson(body);
      return r !== undefined && isArray(r.v) && r.v.length === 1 && tokenOk(r.v[0], MAX_WORD);
    };
    // Google's cookie rotation: [<n>, "<digits>"].
    const rotateCookies = (v) => isArray(v) && v.length === 2 && typeof v[0] === 'number' &&
      typeof v[1] === 'string' && v[1].length <= 32 && ReTest(/^[0-9-]+$/, v[1]);
    // Claude Code's bodyless configuration reads (the proxy's; parity only).
    const claudeCodeConfigRoute = (p) => {
      if (p === '/api/claude_cli/bootstrap' || p === '/api/claude_code/policy_limits' ||
        p === '/api/claude_code/settings' || p === '/api/claude_code_penguin_mode') return true;
      const seg = StrSplit(p, '/');
      return seg.length === 6 && seg[0] === '' && seg[1] === 'api' && seg[2] === 'organizations' &&
        word(seg[3]) && seg[4] === 'model_selector' && seg[5] === 'cc';
    };

    // ── claude.ai Connect RPC (since 2026-11-11) ──
    // A protobuf PerformActionRequest, its reply over StreamTimeline. Every
    // field is one seen on the wire (LibreWolf HAR, 2026-11-22): a message
    // holds only its listed fields, each once (a repeated one at most
    // MAX_RPC_REPEATED times), with its kind's wire type and value. A field
    // nobody listed — sendMessage field 15, the attachment — holds it.
    const MAX_RPC_REPEATED = 256;
    const MAX_TOOL_KEY = 160;
    const MAX_RPC_NONCE = 64;
    // A canonical varint of at most 5 bytes and 2^32-1.
    const pbVarint = (b, st) => {
      let x = 0;
      for (let k = 0; k < 5; k++) {
        if (st.i >= TaLength(b)) return undefined;
        const c = b[st.i++];
        x += (c & 0x7f) * 2 ** (7 * k);
        if ((c & 0x80) === 0) return (k === 0 || c !== 0) && x <= 0xffffffff ? x : undefined;
      }
      return undefined;
    };
    // A message's fields; undefined for anything but well-formed varint and
    // length-delimited fields numbered from 1.
    const pbFields = (b) => {
      const out = [];
      const st = { i: 0 };
      const blen = TaLength(b);
      while (st.i < blen) {
        const tag = pbVarint(b, st);
        if (tag === undefined) return undefined;
        const field = MathFloor(tag / 8);
        const wire = tag % 8;
        if (field === 0) return undefined;
        if (wire === 0) {
          const v = pbVarint(b, st);
          if (v === undefined) return undefined;
          ArrPush(out, [field, 'v', v]);
        } else if (wire === 2) {
          const n = pbVarint(b, st);
          if (n === undefined || st.i + n > blen) return undefined;
          ArrPush(out, [field, 'l', Subarray(b, st.i, st.i + n)]);
          st.i += n;
        } else return undefined;
      }
      return out;
    };
    const utf8 = (b) => { try { return TextDec(fatal, b); } catch { return undefined; } };
    const TOOL_KEY_BYTE = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
      c === 45 || c === 95 || c === 46 || c === 58;
    const pbKindOk = (kind, w, v) => {
      if (kind === 'flag') return w === 'v' && v <= 1;
      if (kind === 'small') return w === 'v' && v <= 1023;
      if (kind === 'count') return w === 'v';
      if (w !== 'l') return false;
      if (kind === 'word') return wordOk(utf8(v), false);
      if (kind === 'zone') return wordOk(utf8(v), true);
      if (kind === 'token') return tokenWordOk(utf8(v));
      if (kind === 'text') return utf8(v) !== undefined;
      if (kind === 'nonce') return TaLength(v) > 0 && TaLength(v) <= MAX_RPC_NONCE;
      if (kind === 'toolKey') return TaLength(v) > 0 && TaLength(v) <= MAX_TOOL_KEY && TaEvery(v, TOOL_KEY_BYTE);
      if (kind === 'empty') return TaLength(v) === 0;
      if (kind === 'optWord') return TaLength(v) === 0 || wordOk(utf8(v), false);
      if (kind === 'attest') return TaLength(v) > 0 && TaLength(v) <= MAX_ATTEST && TaEvery(v, ATTEST_BYTE);
      return isArray(kind) && pbMsg(v, kind) !== undefined;
    };
    // `b` is a message of `schema`'s fields ([number, kind, repeated]); the
    // field numbers it holds.
    const pbMsg = (b, schema) => {
      const fs = pbFields(b);
      if (fs === undefined) return undefined;
      const seen = [];
      for (let _i10 = 0, _a10 = fs; _i10 < _a10.length; _i10++) { const _e10 = _a10[_i10]; const n = At(_e10, 0), w = At(_e10, 1), v = At(_e10, 2);
        const f = ArrFind(schema, (x) => x[0] === n);
        if (!f) return undefined;
        const times = ArrFilter(seen, (x) => x === n).length;
        if (times >= (f[2] ? MAX_RPC_REPEATED : 1)) return undefined;
        if (!pbKindOk(f[1], w, v)) return undefined;
        ArrPush(seen, n);
       }
      return seen;
    };
    const { CAI_PERFORM, CAI_TIMELINE, CAI_REPORT_VIEWING, CAI_CREDENTIALS } = FAIL_OPEN_RPC;
    const CAI_RPC = '/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/';
    const CAI_CREDENTIALS_ROUTE = '/claudeai-rpc/anthropic.claudeai_b2b.v1.ConsoleService/ListAgentCredentialApprovalRequests';
    // A Connect streaming request's one message: one envelope, flags 0, its
    // length exactly the rest.
    const connectMessage = (b) => {
      if (TaLength(b) < 5) return undefined;
      const len = DvGetUint32(new DataView(TaBuffer(b), TaByteOffset(b), TaByteLength(b)), 1);
      return b[0] === 0 && len === TaLength(b) - 5 ? Subarray(b, 5) : undefined;
    };
    // A claude.ai Connect RPC request: true/false on one of its routes,
    // undefined on any other. Only protobuf is read: the browser sends JSON
    // only as a retry after a protobuf send the server refused.
    const claudeRpc = (method, host, path, media, bytes) => {
      if (method !== 'POST' || host !== 'claude.ai') return undefined;
      const proto = media === 'application/proto';
      if (path === CAI_CREDENTIALS_ROUTE) {
        const f = pbMsg(bytes, CAI_CREDENTIALS);
        return proto && f !== undefined && f.length === 1 && f[0] === 1;
      }
      if (!StrStartsWith(path, CAI_RPC)) return undefined;
      const m = Slice(path, CAI_RPC.length);
      if (m === 'PerformAction') {
        if (!proto) return false;
        const f = pbMsg(bytes, CAI_PERFORM);
        return f !== undefined && Includes(f, 1) && (Includes(f, 2) !== Includes(f, 15));
      }
      if (m === 'StreamTimeline') {
        if (media !== 'application/connect+proto') return false;
        const msg = connectMessage(bytes);
        return msg !== undefined && pbMsg(msg, CAI_TIMELINE) !== undefined;
      }
      if (m === 'GetNewConversationDefaults') return proto && TaLength(bytes) === 0;
      if (m === 'ReportViewing') return proto && pbMsg(bytes, CAI_REPORT_VIEWING) !== undefined;
      return false;
    };

    // ── Gemini web over WebChannel (since 2026-11) ──
    // A WebChannel form to geminiweb-pa …/v1/processSession whose frames are
    // base64 protobuf (FAIL_OPEN_RPC.GPS_FRAME): request, prompt echo,
    // acknowledgement. The prompt is the only free text; an unlisted field —
    // where a file or image reference would ride — holds it.
    const GEMINI_PS_HOST = 'geminiweb-pa.clients6.google.com';
    const GEMINI_PS_ROUTE = '/v1/processSession';
    const SIGNALER_HOST = 'signaler-pa.clients6.google.com';
    const MAX_WEBCHANNEL_QUERY = 4096;
    const MAX_WC_FRAMES = 16;
    const MAX_ATTEST = 8192;
    const ATTEST_BYTE = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
      c === 33 || c === 45 || c === 95;
    // A WebChannel POST form: count, optionally ofs, req<i>___data__ for every
    // i below count, each read by `frame`; an empty pair is no field.
    const webchannelForm = (formBody, frame) => {
      const digits = (x, max) => x.length <= max && ReTest(/^[0-9]+$/, x);
      let count;
      let ofs = false;
      const frames = [];
      for (let _i11 = 0, _a11 = ArrFilter(StrSplit(formBody, '&'), (x) => x !== ''); _i11 < _a11.length; _i11++) { const pair = _a11[_i11];
        const eq = IndexOf(pair, '=');
        const k = formDecode(eq < 0 ? pair : Slice(pair, 0, eq));
        const v = formDecode(eq < 0 ? '' : Slice(pair, eq + 1));
        if (k === undefined || v === undefined) return false;
        if (k === 'count' && count === undefined && digits(v, 2)) { count = Number(v); continue; }
        if (k === 'ofs' && !ofs && digits(v, 9)) { ofs = true; continue; }
        const mm = ReExec(/^req(.*)___data__$/, k);
        if (!mm || !digits(mm[1], 2)) return false;
        const i = Number(mm[1]);
        if (ArrSome(frames, (f) => f[0] === i)) return false;
        ArrPush(frames, [i, v]);
       }
      return count !== undefined && count <= MAX_WC_FRAMES && frames.length === count &&
        ArrEvery(frames, (f) => f[0] < count && frame(f[1]));
    };
    const geminiPsFrame = (v) => {
      const b = FAIL_OPEN_B64(v);
      if (b === undefined) return false;
      const f = pbMsg(b, FAIL_OPEN_RPC.GPS_FRAME);
      return f !== undefined && f.length === 1;
    };
    // A push-channel frame or body: settings-only JSON.
    const signalerFrame = (v) => {
      if (utf8Len(v) > MAX_RPC_ARGS) return false;
      const r = parseJson(v);
      return r !== undefined && settingsTree(r.v);
    };

    // The query string is settings too: short, each value a setting, no
    // parameter named for an attachment.
    const queryOk = (query, max) => {
      const q = StrSplit(query, '#')[0];
      return utf8Len(q) <= max && ArrEvery(ArrFilter(StrSplit(q, '&'), (p) => p !== ''), (pair) => {
        const eq = IndexOf(pair, '=');
        const k = formDecode(eq < 0 ? pair : Slice(pair, 0, eq));
        const v = formDecode(eq < 0 ? '' : Slice(pair, eq + 1));
        if (k === undefined || v === undefined) return false;
        return (!denyKey(k) || v === '') && opaqueStringOk(v);
      });
    };

    // ── framing: any doubt is a hold ──
    const releasable = () => {
      opaqueB.left = MAX_OPAQUE_TOTAL;
      if (raw == null || !IsView(raw)) return false;
      const rawLen = TaLength(raw);
      let split = -1;
      for (let i = 0; i + 3 < rawLen; i++) {
        if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) { split = i; break; }
      }
      if (split < 0) return false;
      const head = TextDec(fatal, Subarray(raw, 0, split));
      if (rawLen - (split + 4) > MAX_RELEASABLE_BODY) return false;
      const bytes = Subarray(raw, split + 4);
      // The body as text; undefined when it is not UTF-8 (only a protobuf
      // route reads such a body — every other shape holds it).
      let body;
      try { body = TextDec(fatal, bytes); } catch { body = undefined; }
      const lines = StrSplit(head, '\r\n');
      const parts = StrSplit(lines[0], ' ');
      if (parts.length !== 3) return false;
      const _d12 = parts, method = At(_d12, 0), target = At(_d12, 1), version = At(_d12, 2);
      if (version !== 'HTTP/1.1' || !StrStartsWith(target, '/')) return false;
      const qi = IndexOf(target, '?');
      const path = StrSplit(qi < 0 ? target : Slice(target, 0, qi), '#')[0];
      let host;
      let ct;
      let ce = false;
      for (let _i13 = 0, _a13 = Slice(lines, 1); _i13 < _a13.length; _i13++) { const line = _a13[_i13];
        if (Includes(line, '\n') || Includes(line, '\r')) return false;
        const c = IndexOf(line, ':');
        if (c < 0) return false;
        const name = Slice(line, 0, c);
        if (!ReTest(/^[A-Za-z0-9-]+$/, name)) return false;
        const value = lower(rtrim(Slice(line, c + 1)));
        switch (lower(name)) {
          case 'host': if (host !== undefined) return false; host = value; break;
          case 'content-type': if (ct !== undefined) return false; ct = value; break;
          case 'content-encoding': ce = ce || (value !== '' && value !== 'identity'); break;
          case 'transfer-encoding': return false;
          default:
        }
       }
      if (ce || host === undefined) return false;
      if (StrEndsWith(host, ':443')) host = Slice(host, 0, -4);
      if (host === '' || Includes(host, ':')) return false;
      // Gemini's WebChannel handshake carries its auth headers in the query.
      const maxQuery = `${host}${path}` === GEMINI_PS_HOST + GEMINI_PS_ROUTE ? MAX_WEBCHANNEL_QUERY : MAX_QUERY;
      if (!queryOk(qi < 0 ? '' : Slice(target, qi + 1), maxQuery)) return false;
      let media;
      if (ct !== undefined) {
        const it = StrSplit(ct, ';');
        media = rtrim(it[0]);
        for (let _i14 = 0, _a14 = ArrMap(Slice(it, 1), rtrim); _i14 < _a14.length; _i14++) { const param = _a14[_i14];
          if (param === '' || param === 'charset=utf-8' || param === 'charset="utf-8"') continue;
          return false;
         }
      }
      // claude.ai's Connect RPC reads bytes; every other route reads text.
      const rpc = claudeRpc(method, host, path, media, bytes);
      if (rpc !== undefined) return rpc;
      if (body === undefined) return false;
      const json = () => {
        let declared;
        if (media !== undefined) declared = media === 'application/json';
        else declared = method === 'WS-SEND';
        if (!declared) return undefined;
        const r = parseJson(body);
        return r ? r.v : undefined;
      };
      const j = (f) => { const v = json(); return v !== undefined && f(v); };
      const h = host;
      const p = path;
      if (method === 'POST' && h === 'api.anthropic.com' && (p === '/v1/messages' || p === '/v1/messages/count_tokens')) {
        return j(anthropic);
      }
      if (method === 'POST' && h === 'claude.ai') {
        const route = claudeAiRoute(p);
        return route !== null && j((v) => claudeAi(route, v));
      }
      if (method === 'POST' && (h === 'chatgpt.com' || h === 'chat.openai.com')) {
        if (p === '/backend-api/codex/responses') return j((v) => responses(v, false));
        // Logged in (/backend-api) and logged out (/backend-anon) send the same calls.
        let route;
        if (StrStartsWith(p, '/backend-api')) route = Slice(p, '/backend-api'.length);
        else if (StrStartsWith(p, '/backend-anon')) route = Slice(p, '/backend-anon'.length);
        else return false;
        if (route === '/conversation' || route === '/f/conversation') return j((v) => chatgpt(v, true));
        if (route === '/conversation/prepare' || route === '/f/conversation/prepare') return j((v) => chatgpt(v, false));
        if (route === '/conversation/init') return j(chatgptInit);
        if (route === '/sentinel/chat-requirements/prepare') return j(sentinelPrepare);
        if (route === '/sentinel/chat-requirements/finalize') return j(sentinelFinalize);
        return false;
      }
      if (method === 'WS-SEND' && h === 'chatgpt.com' && p === '/backend-api/codex/responses') {
        return j((v) => responses(v, true));
      }
      if (method === 'WS-SEND' && h === 'ws.chatgpt.com' && chatgptWsRoute(p)) {
        return j(chatgptWs);
      }
      if (method === 'POST' && h === 'gemini.google.com') {
        const form = media === 'application/x-www-form-urlencoded';
        if (p === GEMINI_PATH) return form && geminiWeb(body);
        if (p === '/_/BardChatUi/data/batchexecute') return form && geminiBatch(body);
        return false;
      }
      if (method === 'POST' && h === GEMINI_PS_HOST && p === GEMINI_PS_ROUTE) {
        return media === 'application/x-www-form-urlencoded' && webchannelForm(body, geminiPsFrame);
      }
      if (method === 'POST' && h === SIGNALER_HOST) {
        if (p === '/punctual/multi-watch/channel') {
          return media === 'application/x-www-form-urlencoded' && webchannelForm(body, signalerFrame);
        }
        if (p === '/punctual/v1/chooseServer' || p === '/punctual/v1/refreshCreds') {
          return media === 'application/json+protobuf' && signalerFrame(body);
        }
        return false;
      }
      if (method === 'POST' && h === 'waa-pa.clients6.google.com' && p === '/$rpc/google.internal.waa.v1.Waa/Create') {
        return media === 'application/json+protobuf' && waaCreate(body);
      }
      if (method === 'POST' && h === 'accounts.google.com' && p === '/RotateCookies') {
        return j(rotateCookies);
      }
      if (method === 'GET' && h === 'api.anthropic.com') {
        return body === '' && claudeCodeConfigRoute(p);
      }
      if (method === 'POST' && (h === 'duck.ai' || h === 'duckduckgo.com') && p === '/duckchat/v1/chat') {
        return j(duck);
      }
      if (method === 'POST' && h === 'api.openai.com') {
        if (p === '/v1/chat/completions') return j(chatCompletions);
        if (p === '/v1/responses') return j((v) => responses(v, false));
        return false;
      }
      if (method === 'POST' && h === 'generativelanguage.googleapis.com' && geminiApiRoute(p)) {
        return j(geminiApi);
      }
      return false;
    };
    try { return releasable(); } catch { return false; }
  }

  // The rule's own name for a route it reads — its template, the segments it
  // matches by wildcard as `:x` — else '-'. Built only from the rule's
  // literals: nothing of the path (an e-mail address, a file name, an id, a
  // search term) ever comes out. For a fail-open hold's log line. A port of
  // Proxy src/fail_open_shape.rs `route_template`.
  function failOpenRouteTemplate(method, host, path) {
    const m = String(method || '');
    let h = StrLower(StrTrim(String(host || '')));
    if (StrEndsWith(h, ':443')) h = Slice(h, 0, -4);
    const p = String(path || '');
    const seg = StrSplit(p, '/');
    const word = (s) => typeof s === 'string' && s.length <= 64 && ReTest(/^[A-Za-z0-9._-]+$/, s);
    if (m === 'POST' && h === 'api.anthropic.com') {
      if (p === '/v1/messages') return '/v1/messages';
      if (p === '/v1/messages/count_tokens') return '/v1/messages/count_tokens';
      return '-';
    }
    if (m === 'GET' && h === 'api.anthropic.com') {
      for (let _i15 = 0, _a15 = ['/api/claude_cli/bootstrap', '/api/claude_code/policy_limits', '/api/claude_code/settings',
        '/api/claude_code_penguin_mode']; _i15 < _a15.length; _i15++) { const r = _a15[_i15];
        if (p === r) return r;
       }
      if (seg.length === 6 && seg[0] === '' && seg[1] === 'api' && seg[2] === 'organizations' && word(seg[3]) &&
        seg[4] === 'model_selector' && seg[5] === 'cc') return '/api/organizations/:x/model_selector/cc';
      return '-';
    }
    if (m === 'POST' && h === 'claude.ai') {
      const cred = '/claudeai-rpc/anthropic.claudeai_b2b.v1.ConsoleService/ListAgentCredentialApprovalRequests';
      if (p === cred) return cred;
      const rpcBase = '/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/';
      for (let _i16 = 0, _a16 = ['PerformAction', 'StreamTimeline', 'GetNewConversationDefaults', 'ReportViewing']; _i16 < _a16.length; _i16++) { const r = _a16[_i16];
        if (p === rpcBase + r) return rpcBase + r;
       }
      if (seg.length === 7 && seg[0] === '' && seg[1] === 'api' && seg[2] === 'organizations' && seg[3] !== '' &&
        seg[4] === 'chat_conversations' && seg[5] !== '') {
        for (let _i17 = 0, _a17 = ['completion', 'retry_completion', 'title']; _i17 < _a17.length; _i17++) { const leaf = _a17[_i17];
          if (seg[6] === leaf) return `/api/organizations/:x/chat_conversations/:x/${leaf}`;
         }
      }
      return '-';
    }
    if (m === 'POST' && (h === 'chatgpt.com' || h === 'chat.openai.com')) {
      if (p === '/backend-api/codex/responses') return '/backend-api/codex/responses';
      for (let _i19 = 0, _a19 = ['/backend-api', '/backend-anon']; _i19 < _a19.length; _i19++) { const prefix = _a19[_i19];
        for (let _i30 = 0, _a30 = ['/conversation', '/f/conversation', '/conversation/prepare', '/f/conversation/prepare',
          '/conversation/init', '/sentinel/chat-requirements/prepare', '/sentinel/chat-requirements/finalize']; _i30 < _a30.length; _i30++) { const r = _a30[_i30];
          if (p === prefix + r) return prefix + r;
         }
       }
      return '-';
    }
    if (m === 'WS-SEND' && h === 'chatgpt.com' && p === '/backend-api/codex/responses') return '/backend-api/codex/responses';
    if (m === 'WS-SEND' && h === 'ws.chatgpt.com') {
      const sharded = seg.length === 5 && word(seg[1]);
      const tail = sharded ? Slice(seg, 2) : Slice(seg, 1);
      if (seg[0] === '' && tail.length === 3 && tail[0] === 'ws' && tail[1] === 'user' && word(tail[2])) {
        return sharded ? '/:x/ws/user/:x' : '/ws/user/:x';
      }
      return '-';
    }
    if (m === 'POST' && h === 'gemini.google.com') {
      for (let _i20 = 0, _a20 = ['/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate', '/_/BardChatUi/data/batchexecute']; _i20 < _a20.length; _i20++) { const r = _a20[_i20];
        if (p === r) return r;
       }
      return '-';
    }
    if (m === 'POST' && h === 'waa-pa.clients6.google.com' && p === '/$rpc/google.internal.waa.v1.Waa/Create') {
      return '/$rpc/google.internal.waa.v1.Waa/Create';
    }
    if (m === 'POST' && h === 'accounts.google.com' && p === '/RotateCookies') return '/RotateCookies';
    if (m === 'POST' && h === 'geminiweb-pa.clients6.google.com' && p === '/v1/processSession') return '/v1/processSession';
    if (m === 'POST' && h === 'signaler-pa.clients6.google.com') {
      for (let _i21 = 0, _a21 = ['/punctual/multi-watch/channel', '/punctual/v1/chooseServer', '/punctual/v1/refreshCreds']; _i21 < _a21.length; _i21++) { const r = _a21[_i21];
        if (p === r) return r;
       }
      return '-';
    }
    if (m === 'POST' && (h === 'duck.ai' || h === 'duckduckgo.com') && p === '/duckchat/v1/chat') return '/duckchat/v1/chat';
    if (m === 'POST' && h === 'api.openai.com') {
      if (p === '/v1/chat/completions') return '/v1/chat/completions';
      if (p === '/v1/responses') return '/v1/responses';
      return '-';
    }
    if (m === 'POST' && h === 'generativelanguage.googleapis.com' && seg.length === 4 && seg[0] === '' &&
      StrStartsWith(seg[1], 'v') && seg[2] === 'models') {
      const i = IndexOf(seg[3], ':');
      if (i > 0) {
        const verb = Slice(seg[3], i + 1);
        for (let _i22 = 0, _a22 = ['generateContent', 'streamGenerateContent', 'countTokens']; _i22 < _a22.length; _i22++) { const v = _a22[_i22];
          if (verb === v) return `/:x/models/:x:${v}`;
         }
      }
    }
    return '-';
  }
  // </releasableUnderFailOpen>

  // The ONE relay code that lets a request through: `locke-signed-out`. The
  // native host sends it only when its connection to Locke failed AND the
  // desktop app's capture lease (`~/.sonomos/capture-lease.json`) says the user
  // signed out AND there is no team-lock record on the machine. The user did
  // that on purpose, and without this pass they could not reach Clerk to sign
  // back in.
  //
  // NOT here, on purpose, and each of these blocks:
  //   `no-bridge`          — the browser could not START the native host. Locke
  //     may be uninstalled, crashed or signed out; the extension cannot tell.
  //   `bridge-unreachable` — the host could not connect to Locke and no lease
  //     says signed out. Indistinguishable from a Locke that crashed
  //     mid-screen, and a passthrough keyed on it leaks uncataloged AI.
  //   `bridge-dropped`     — Locke WAS reached and failed mid-exchange.
  //   `screening-timeout`, `native-timeout`, a plain verdict timeout,
  //   `bridge-error` (the worker's own catch-all), `receipt-too-large`,
  //   `host-panic`, `bridge-protocol-mismatch`, `extension-reloaded`,
  //   malformed or unknown replies, consent, and any real receipt including a
  //   guard block. An unknown code blocks. The cost of a wrong entry is an
  //   unscreened AI prompt; the cost of a missing one is a blocked request
  //   with an honest reason.
  //
  // `locke-not-set-up` is NOT on this list: it never reaches this rule.
  // decide() sends it, whatever the target, before anything else runs — see
  // "NOT SET UP IS NOT SCREENING AT ALL" at the top of this file.
  const UNREACHABLE_RELAY_CODES = newSet(['locke-signed-out']);

  // Locke being signed out lets a request through only under the whole rule in
  // unreachableMayPass() below (open_web, API list loaded and not an AI API
  // host, a readable page that is not an AI surface/API host and has no AI
  // ancestor frame, not loopback/private/local, not an upload). The first condition: its host is
  // not in the catalog at all (`open_web`). This mirrors the proxy shim, which
  // on "capture DOWN" fails open for non-AI hosts and CLOSED for every AI
  // host. A catalog host is an AI host even off its prompt paths (sign-in,
  // billing, but also audio and image uploads such as chatgpt.com's
  // /backend-api/transcribe, which the path list does not name), so
  // `catalog_host` keeps blocking along with `capture_path`. SCOPE.UPLOAD (a
  // catalog surface's attachment) keeps blocking too; it is checked
  // explicitly although coverageFor already makes every upload a
  // capture_path, so a change to one cannot quietly loosen the other. An
  // absent `coverage` (a caller that did not say) is not open: it blocks.
  // Catalog `api_hosts` (api.openai.com, openrouter.ai, *-aiplatform...):
  // AI hosts the proxy fails CLOSED on, though they are not web surfaces and
  // so read `open_web` here. Same label-wise `*` rule as shared/constants.js.
  // If the generated list did not load (or is empty) the filter cannot be
  // trusted, and unreachableMayPass() refuses: no list, no pass.
  const API_HOSTS_LOADED = isArray(CATALOG.apiHosts)
    && CATALOG.apiHosts.length > 0;
  const API_HOSTS = ArrFilter(ArrMap(API_HOSTS_LOADED ? CATALOG.apiHosts : [], (h) => StrLower(StrReplace(String(h), /\.+$/, ''))), Boolean);
  function apiLabelMatches(p, l) {
    const star = IndexOf(p, '*');
    if (star === -1) return p === l;
    const pre = Slice(p, 0, star); const suf = Slice(p, star + 1);
    if (Includes(suf, '*')) return false;
    return l.length > pre.length + suf.length && StrStartsWith(l, pre) && StrEndsWith(l, suf);
  }
  function isCatalogApiHost(host) {
    const h = StrLower(StrReplace(String(host || ''), /\.+$/, ''));
    if (h === '') return false;
    const hl = StrSplit(h, '.');
    return ArrSome(API_HOSTS, (e) => {
      if (!Includes(e, '*')) return h === e || StrEndsWith(h, `.${e}`);
      const el = StrSplit(e, '.');
      if (hl.length < el.length) return false;
      const tail = Slice(hl, hl.length - el.length);
      return ArrEvery(el, (p, i) => apiLabelMatches(p, tail[i]));
    });
  }

  // Loopback, private, link-local and local-network targets: a self-hosted
  // model (Ollama on :11434, llama.cpp, vLLM, LM Studio) is an AI host no
  // catalog can name, so these stay closed. The URL parser has already
  // normalised the host to dotted-decimal IPv4 or a bracketed, compressed IPv6.
  // Besides the private ranges this covers CGNAT 100.64/10 (Tailscale), a
  // single-label name (a LAN box such as `gpu-box`) and the names a LAN, a VPN
  // or mDNS gives its machines: .local .lan .internal .intranet .localdomain
  // .home.arpa .ts.net .corp .home .private. A public name that merely resolves
  // to a private address (127.0.0.1.nip.io) cannot be seen from here.
  //
  // IPv6, exactly: loopback/unspecified (::1, ::), ULA fc00::/7, link-local
  // fe80::/10, site-local fec0::/10, NAT64 64:ff9b::/96 and the RFC 8215
  // local-use 64:ff9b:1::/48 (both wholly private), and the forms that embed an
  // IPv4 address, judged by that address: ::a.b.c.d (compatible), ::ffff:a.b.c.d
  // (mapped), ::ffff:0:a.b.c.d (SIIT) and 2002::/16 (6to4).
  const LOCAL_NAME_SUFFIXES = ['.localhost', '.local', '.lan', '.internal', '.intranet',
    '.localdomain', '.home.arpa', '.ts.net', '.corp', '.home', '.private'];
  function isPrivateV4(a, b) {
    return a === 0 || a === 127 || a === 10 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127);
  }
  // An IPv6 literal (no brackets) as eight 16-bit groups, or null if unreadable.
  function v6Groups(h) {
    let text = h;
    const tail = ReExec(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/, text);
    if (tail) {
      const _d23 = ArrMap(Slice(tail, 1), Number), x = At(_d23, 0), y = At(_d23, 1), z = At(_d23, 2), w = At(_d23, 3);
      text = `${Slice(text, 0, tail.index)}${NumToString((x << 8) | y, 16)}:${NumToString((z << 8) | w, 16)}`;
    }
    const halves = StrSplit(text, '::');
    if (halves.length > 2) return null;
    const head = halves[0] === '' ? [] : StrSplit(halves[0], ':');
    const rest = halves.length === 2 ? (halves[1] === '' ? [] : StrSplit(halves[1], ':')) : [];
    if (halves.length === 1 && head.length !== 8) return null;
    const fill = 8 - head.length - rest.length;
    if (fill < (halves.length === 2 ? 1 : 0)) return null;
    const all = [];
    for (let i = 0; i < head.length; i++) ArrPush(all, head[i]);
    for (let i = 0; i < (halves.length === 2 ? fill : 0); i++) ArrPush(all, '0');
    for (let i = 0; i < rest.length; i++) ArrPush(all, rest[i]);
    const groups = ArrMap(all, (g) => (ReTest(/^[0-9a-f]{1,4}$/, g) ? parseInt(g, 16) : NaN));
    return groups.length === 8 && ArrEvery(groups, (g) => !NumIsNaN(g)) ? groups : null;
  }
  function isLoopbackOrPrivateHost(host) {
    let h = StrLower(StrReplace(String(host || ''), /\.+$/, ''));
    if (h === '' ) return true; // nothing to judge: do not pass it
    if (h === 'localhost' || ArrSome(LOCAL_NAME_SUFFIXES, (x) => StrEndsWith(h, x))) return true;
    const m4 = ReExec(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/, h);
    if (m4) return isPrivateV4(Number(m4[1]), Number(m4[2]));
    if (StrStartsWith(h, '[') && StrEndsWith(h, ']')) h = Slice(h, 1, -1);
    if (!Includes(h, ':')) return !Includes(h, '.'); // a single-label name is a LAN box
    const g = v6Groups(h);
    if (!g) return true; // not an address we can read: do not pass it
    const first = g[0];
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xffc0) === 0xfec0) return true;                  // fec0::/10 (site-local)
    const embedded = () => isPrivateV4(g[6] >> 8, g[6] & 0xff);
    const zeros = (n) => ArrEvery(Slice(g, 0, n), (x) => x === 0);
    if (zeros(5) && g[5] === 0xffff) return embedded();            // ::ffff:a.b.c.d (mapped)
    if (zeros(4) && g[4] === 0xffff && g[5] === 0) return embedded(); // ::ffff:0:a.b.c.d (SIIT)
    if (zeros(6)) return g[6] === 0 && g[7] <= 1 ? true : embedded(); // ::, ::1, ::a.b.c.d (compatible)
    if (g[0] === 0x64 && g[1] === 0xff9b && ArrEvery(Slice(g, 2, 6), (x) => x === 0)) return embedded(); // NAT64
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // 64:ff9b:1::/48 (RFC 8215, local-use)
    if (g[0] === 0x2002) return isPrivateV4(g[1] >> 8, g[1] & 0xff); // 6to4
    return false;
  }

  // Does any ancestor frame belong to an AI surface or API host? Two sources.
  //
  // Where the browser has `location.ancestorOrigins` (Chrome, Edge, Safari) it is
  // the whole chain. An ancestor whose origin cannot be read (a sandboxed frame
  // reads "null") is treated as one: we cannot rule it out.
  //
  // Firefox has no such list. There, a frame is told from a top-level page by
  // `window.top !== window` (an access that throws counts as framed), and the
  // only thing it can say about its parent is `document.referrer`, whose host is
  // the embedding page's (even when the referrer policy trims it to an origin).
  // A framed page with no readable referrer cannot be ruled out, so it is
  // treated as an AI ancestor too. A top-level page needs none of this and is
  // judged by its own host alone.
  function ancestorHostIsAi(host) {
    if (host === '') return true;
    if (isCatalogApiHost(host)) return true;
    return isCatalogSurface(host) && !isUnscreenedSurface(host);
  }
  function isFramed() {
    try { return typeof window !== 'undefined' && window.top !== window; } catch { return true; }
  }
  function ancestorIsAiSurface() {
    let origins = null;
    try { origins = location.ancestorOrigins; } catch { /* fall through to the referrer */ }
    if (origins && typeof origins.length === 'number') {
      for (let i = 0; i < origins.length; i++) {
        if (ancestorHostIsAi(hostOfHref(String(origins[i])))) return true;
      }
      return false;
    }
    // No ancestor list (older Firefox): the referrer names only the direct
    // parent, and a nested or self-navigated frame inside an AI page shows an
    // ordinary referrer. Without the full chain we can't prove no AI page is
    // above us, so any framed page refuses the pass. Only reachable while
    // Locke is signed out; a top-level page is unaffected.
    return isFramed();
  }

  function unreachableMayPass(coverage, scope, url) {
    if (scope === SCOPE.UPLOAD || coverage !== COVERAGE.OPEN_WEB) return false;
    // No API-host list, no pass: the filter below cannot be trusted.
    if (!API_HOSTS_LOADED) return false;
    let host = '';
    try { host = url ? url.hostname : ''; } catch { return false; }
    if (host === '' || isCatalogApiHost(host) || isLoopbackOrPrivateHost(host)) return false;
    // Initiator, not just target. A page whose host we cannot read (an opaque
    // `data:` frame) is unknown; a page that is itself an API host
    // (openrouter.ai/chat) is an AI page; a catalog surface (chatgpt.com,
    // claude.ai, aistudio.google.com) can hand a prompt to a host the catalog
    // does not name; and so can the artifact or sandbox frame one of them
    // embeds. All refuse.
    if (PAGE_HOST === '' || isCatalogApiHost(PAGE_HOST)) return false;
    if (pageIsAiSurface() && !isUnscreenedSurface(PAGE_HOST)) return false;
    if (ancestorIsAiSurface()) return false;
    return true;
  }

  // `releasable`: may this request go out unscreened (releasableUnderFailOpen on
  // its raw bytes, never for an upload scope). Under fail-open anything not
  // releasable is HELD; an unchecked pass from a receipt is judged too. Defaults
  // to false so a caller that forgets it holds. `bodyless` is the URL-query
  // path only: no body can ride a query, it sends on our own failure as it
  // always has, and a redaction there is a rewritten request line.
  function decide(res, coverage, scope, url, releasable = false, bodyless = false) {
    const waitedMs = res.elapsedMs;
    const held = (cause) => ({ action: 'block', reason: FILE_HELD, fields: { waitedMs, cause } });
    // Locke has never been set up in this browser: nothing screens yet, so
    // nothing is held — AI hosts, uploads and local targets included. This
    // covers requests made before the `lockeNotSetUp` flag reached this page;
    // once it has, the hooks pass requests through without asking at all.
    if (res.outcome === 'verdict' && res.verdict && res.verdict.ok !== true &&
        res.verdict.code === 'locke-not-set-up') {
      return {
        action: 'send',
        reason: 'locke-not-set-up-pass',
        fields: { waitedMs, code: 'locke-not-set-up', because: 'desktop-app-not-installed' }
      };
    }
    if (bodyless) releasable = true;
    if (res.outcome === 'timeout' && failOpenActive()) {
      return releasable ? failOpenSend('verdict-timeout', waitedMs) : held('verdict-timeout');
    }
    if (res.outcome === 'channel-failed' && failOpenActive()) {
      return releasable ? failOpenSend('verdict-channel-failed', waitedMs) : held('verdict-channel-failed');
    }
    if (res.outcome === 'verdict' && failOpenActive()) {
      const v0 = res.verdict;
      if (!v0) return releasable ? failOpenSend('verdict-missing', waitedMs) : held('verdict-missing');
      if (v0.ok !== true && !SetHas(RELAY_CODES_KEEP_BLOCKING, v0.code)) {
        const cause = `relay-${clip(v0.code) || 'unknown'}`;
        return releasable ? failOpenSend(cause, waitedMs) : held(cause);
      }
    }
    if (res.outcome === 'timeout') {
      // The single most important line in this file. A timeout is NOT a
      // finding: no verdict arrived, so we blocked on principle rather than on
      // evidence. Say so in those words — "your privacy tool is working" and
      // "your privacy tool is broken" look identical from the page.
      return {
        action: 'block',
        reason: 'verdict-timeout',
        fields: { waitedMs, timeoutMs: res.timeoutMs, blockedBecause: 'no-verdict-arrived-not-pii' }
      };
    }
    if (res.outcome === 'channel-failed') {
      return { action: 'block', reason: 'verdict-channel-failed', fields: { waitedMs } };
    }
    const v = res.verdict;
    // The content script answers null when it cannot reach the service worker
    // at all (extension reloaded, SW restarting, context torn down).
    if (!v) return { action: 'block', reason: 'verdict-missing', fields: { waitedMs } };
    if (v.ok !== true) {
      // The service worker's own relay failure — no-bridge, bridge-error,
      // bridge-empty, bridge-unknown-response, capture-error — carrying the
      // native-messaging error text, which names hosts and shapes, never
      // request content.
      //
      // `screening-timeout` is pulled out because it is a different fact with
      // different advice. It means the native messaging host ran out its own
      // deadline waiting on the screener: the desktop app answered us, so
      // telling the user to start it is wrong and sends them looking in the
      // wrong place.
      //
      // `bridge-unreachable` is pulled out for the same reason, one hop
      // earlier. It means the host DID launch and DID answer the browser; it
      // only failed to reach the screening service beneath it. Collapsing the
      // two used to tell a user whose desktop app just replied to them to go
      // "start" it — while the popup's own Status row, fed by that same
      // reachable host, could be reading Online at that very moment. See
      // `BLOCK_KIND['bridge-unreachable']`.
      //
      // `receipt-too-large` is the same class of miscue, one layer further
      // in: the host answered, the screener answered, a redaction was even
      // found — the ONLY problem is that the rebuilt body is too big for the
      // native-messaging reply cap (1 MB). Left uncaught here it fell to the same
      // `native-call-failed` bucket and told the user to "start" an app that
      // had just fully screened their request — the exact wrong-advice shape
      // `bridge-unreachable` above was already pulled out to fix, recurring
      // through an uncaught code.
      //
      // The remaining four are the same defect once more, and the reason this
      // is now a table rather than an if-chain: "the Locke desktop app could
      // not be reached. Start it" was the default, so every code we had not
      // thought about inherited advice that is wrong for most of them.
      //
      //   `no-bridge`               — the browser could not START our
      //     native-messaging host: no manifest for us, a manifest that omits
      //     this extension id, or a host that exited immediately (a missing
      //     or broken binary). The BROWSER launches that process, from that
      //     manifest, per message — so a merely-running app used to change
      //     nothing, and this copy used to send people to run the native
      //     messaging host's installer script by hand. The app
      //     is in the loop now: on this same failure the worker asks it to
      //     repair the registration (background/service-worker.js
      //     `requestHostRegistration`), which re-runs the installer itself —
      //     silently for an already-authorised id, behind one Allow click
      //     for an unpacked load's path-derived id. So "open the app"
      //     is where the fix is actually waiting, with the Settings →
      //     Locke Extension paste field as the manual fallback. The wording
      //     still describes what we OBSERVED (the connector did not start)
      //     rather than guessing which cause it was — they arrive as
      //     browser-authored strings we cannot tell apart with confidence
      //     (shared/health-client.js `NO_HOST_PATTERNS`). Same sentence as
      //     `popup/copy.js`'s STATUS.NO_BRIDGE branch — one problem, one fix,
      //     on both surfaces.
      //   `bridge-empty` / `bridge-unknown-response` — the host answered, so
      //     it is running; we could not read the answer. A frame type we do
      //     not know is a version skew, not an outage.
      //   `capture-error`           — OUR OWN service worker threw while
      //     relaying. Nothing about the desktop app is implicated, and
      //     "restart Locke" sends the user to fix the one component that was
      //     working. Reloading the page re-establishes the content-script
      //     channel this failed on.
      //   `bad-request`             — the host rejected our frame as
      //     malformed. Also ours, and also a version skew.
      //   `extension-reloaded`      — the only code here the SERVICE WORKER
      //     never sends, because this failure never reaches it: the content
      //     script's own channel died when the extension was reloaded or
      //     updated, and it sets the code itself
      //     (content/content-script.js `DEAD_CHANNEL`). The block is the same
      //     one a null verdict already produced; what is new is that it names
      //     a cause whose remedy — reload THIS page — is the one thing the
      //     generic "the extension restarted, try again" never told anyone.
      //   `host-panic`              — a handler inside our native-messaging
      //     host PANICKED on this request. Our component, crashed. The desktop
      //     app may be entirely healthy; we died before we could ask it. The
      //     default sentence told the user to start an app that was very likely
      //     already running, which is the wrong-advice shape three of the codes
      //     above were already pulled out to stop.
      //   `bridge-protocol-mismatch` — the bridge answered a wire-version
      //     mismatch and the host surfaced it under this code. A skew between
      //     installed Locke components; retrying the same request cannot clear
      //     it, and again nothing was unreachable.
      //
      // Both of those last two are recent host additions that landed here with
      // no entry, which is the whole reason this is a table with a documented
      // fallback rather than an if-chain — and why the fallback's sentence being
      // wrong for an unlisted code is a bug and not a cosmetic issue.
      //
      // `bridge-error` (native messaging itself failed — the port died, the
      // host exited) keeps `native-call-failed`: there the app really is the
      // thing that is not answering.
      //
      // THE EXCEPTION (the bug this fixes): Locke deliberately SIGNED OUT
      // (`locke-signed-out`, and only that) on a request to a host the catalog
      // names nowhere (`open_web`, not a catalog API host), from a page that is
      // not an AI surface, to a target that is not loopback, private or local
      // (see unreachableMayPass). The page's own request goes out untouched. It is distinguishable from a screened `allow` and from the
      // user's fail-open window (`unchecked-fail-open`) by its reason, and it
      // is not tallied as an unchecked send: it is not an AI host.
      if (SetHas(UNREACHABLE_RELAY_CODES, v.code) && unreachableMayPass(coverage, scope, url)) {
        return {
          action: 'send',
          reason: 'locke-unreachable-unclassified',
          fields: {
            waitedMs,
            code: clip(v.code),
            coverage,
            because: 'locke-signed-out-not-ai'
          }
        };
      }
      const reason = RELAY_BLOCK_REASON[v.code] ?? 'native-call-failed';
      return {
        action: 'block',
        reason,
        fields: { waitedMs, code: clip(v.code) || 'unknown', detail: clip(v.message) }
      };
    }
    if (!v.receipt || typeof v.receipt !== 'object') {
      return { action: 'block', reason: 'verdict-malformed', fields: { waitedMs } };
    }
    const r = v.receipt;
    if (r.decision === 'allow' && r.unchecked === true && r.reason === PAUSED_REASON &&
        unscreenedList(r).length === 0) {
      return { action: 'send', reason: 'allow-paused', fields: { waitedMs, guardReason: clip(r.reason), because: 'user-paused' } };
    }
    if (r.decision === 'allow') {
      const unscreened = unscreenedList(r);
      // An allow can never be a withhold, so unscreened items on an allow
      // SHIPPED. Either signal — the flag or the items — means unchecked.
      if (r.unchecked === true || unscreened.length > 0) {
        // Never trust an unchecked pass (mixed versions): a host that has not
        // learned the rule may have let an upload through. Judged here, with
        // or without a fail-open window.
        if (!releasable) return held('unchecked-pass');
        return {
          action: 'send',
          reason: 'allow-unchecked',
          fields: {
            waitedMs,
            guardReason: clip(r.reason),
            sentUnscreened: unscreened.length || null,
            unscreenedKinds: summarizeUnscreened(unscreened) || null,
            because: 'user-fail-open-window'
          }
        };
      }
      return { action: 'send', reason: 'allow', fields: { waitedMs, guardReason: clip(r.reason) } };
    }
    if (r.decision === 'redact') {
      if (typeof r.requestB64 !== 'string') {
        return { action: 'block', reason: 'redact-missing-request', fields: { waitedMs } };
      }
      const unscreened = unscreenedList(r);
      const base = { waitedMs, redactedCount: r.redactedCount ?? null, guardReason: clip(r.reason) };
      if (r.unchecked === true) {
        // The same, on the request that would go out: the rebuilt bytes.
        if (!bodyless && !rebuiltReleasable(r.requestB64)) return held('unchecked-pass');
        return {
          action: 'redact',
          reason: 'redact-unchecked',
          fields: {
            ...base,
            sentUnscreened: unscreened.length || null,
            unscreenedKinds: summarizeUnscreened(unscreened) || null,
            because: 'user-fail-open-window'
          }
        };
      }
      if (unscreened.length > 0) {
        // The good kind of "couldn't examine": nothing left the machine. Say
        // it anyway — the user's prompt now refers to an attachment the model
        // will not be able to see, and that is worth knowing before the reply
        // comes back confused.
        return {
          action: 'redact',
          reason: 'redact-withheld',
          fields: { ...base, withheld: unscreened.length, withheldKinds: summarizeUnscreened(unscreened) }
        };
      }
      return { action: 'redact', reason: 'redact', fields: base };
    }
    if (r.decision === 'block') {
      // CLASSIFY BEFORE SHOWING IT. Both an outage and a refusal arrive here as
      // `block`; `blockCause` tells them apart (falling back to the reason
      // string only when it's unset — see isInfrastructureBlock above), and
      // the two need opposite sentences. An unrecognised/unspecified cause
      // whose reason also matches nothing falls through to the policy
      // wording, which still blocks.
      const fields = { waitedMs, guardReason: clip(r.reason) };
      if (r.reason === FILE_HELD_REASON) return { action: 'block', reason: FILE_HELD, fields: { waitedMs, cause: 'host-receipt' } };
      return isInfrastructureBlock(r)
        ? { action: 'block', reason: 'screening-unavailable', fields }
        : { action: 'block', reason: 'decision-block', fields };
    }
    if (r.decision === undefined) {
      // A half-parsed receipt. The host already defaults a missing decision to
      // block; this is the belt to that braces.
      return { action: 'block', reason: 'decision-missing', fields: { waitedMs } };
    }
    return {
      action: 'block',
      reason: 'decision-unknown',
      fields: { waitedMs, decision: clip(String(r.decision)) }
    };
  }

  // ── the upload path's two extra refusals ────────────────────────────────
  //
  // A `redact` means the screener rebuilt the request and we substitute its
  // bytes for the page's. On an ordinary AI-host request that is the whole design.
  // On a raw object write it can produce an upload that SUCCEEDS and is wrong,
  // which is worse than a refusal because nobody is told:
  //
  //   • WITHHELD. Withholding replaces an unexaminable attachment with an
  //     inert placeholder so the rest of the prompt still ships. In a
  //     multipart chat POST that is
  //     strictly better than blocking. Here the attachment IS the whole body,
  //     so "the rest of the request" is nothing at all: we would PUT a 69-byte
  //     1×1 image into the bucket, the AI site would record a successful
  //     upload of the user's CV, and the model would be shown a blank square.
  //     The user is never told, and the file they think they sent is gone.
  //     So on this path a withhold means block — nothing left the machine
  //     either way, and this way we can say so.
  //
  //   • INTEGRITY. A pre-signed write may commit to the body's exact bytes
  //     (`Content-MD5`, a real `x-amz-content-sha256`, `x-goog-hash`). We
  //     cannot recompute those, and shipping rebuilt bytes under the old
  //     checksum earns the storage provider's own error, which reads to the
  //     user as "the site is broken". Refuse instead, and say why. Note this
  //     only ever fires when the screener actually FOUND something — a clean
  //     `allow` ships the original bytes untouched, checksum intact.
  //
  // Both are strictly more closed than the branch they replace: the page's
  // original unscreened bytes were never sendable here, and now the rebuilt
  // ones are not either. Returns the block reason, or null to leave the
  // verdict alone.
  //
  //   • SIGNED FORM. A storage provider's signed POST form (an S3 POST
  //     policy, a Cloudinary or GCS signed upload) carries its credential and
  //     signature as FORM FIELDS, and the provider checks the form's fields
  //     against them. Those fields are screened out of the request we send
  //     (see unsignedFormCopy), so a rebuilt body would lack them, and the
  //     page's original fields beside a rewritten file is a body nobody
  //     screened as a whole. So a `redact` here is a block too
  //     (`upload-signed-form`); a clean `allow` ships the page's own form.
  function uploadRedactVeto(reason, headers, signedForm = false) {
    if (reason === 'redact-withheld') return 'upload-withheld';
    if (signedForm) return 'upload-signed-form';
    if (declaresBodyIntegrity(headers)) return 'upload-integrity-locked';
    return null;
  }

  // ── signed upload forms: the credential does not cross the seam ─────────
  //
  // The form-field twin of the pre-signed URL's query string (synthesizeRequest
  // `dropQuery`). An S3 POST policy hands the page `x-amz-credential`,
  // `x-amz-security-token`, `policy` and `x-amz-signature` (or the SigV2
  // `AWSAccessKeyId`/`signature`); Cloudinary hands it `api_key`, `timestamp`
  // and `signature`. They are minted by the AI site's server for this one
  // upload, they carry nothing the user wrote, and they are exactly the
  // shapes the screener masks: an access key id reads as a key, a bare
  // 10- or 15-digit number as an identifier. Screened as they are, every
  // clean upload came back `redact` with its credential masked, and the
  // storage provider refused it — Perplexity's attachments, every time.
  //
  // So the copy we SCREEN leaves these fields out, by NAME (field names are
  // protocol, like header names; no value is read to decide). Everything
  // else in the form — the file, its filename, the object `key` (which very
  // often contains the filename), any metadata field — is screened. Only
  // ever applied on the upload path, never to an AI host's own request.
  const SIGNED_FORM_FIELDS = newSet([
    'policy', 'signature', 'signature_algorithm', 'api_key', 'timestamp',
    'awsaccesskeyid', 'x-amz-signature', 'x-amz-credential', 'x-amz-security-token',
    'x-amz-algorithm', 'x-amz-date',
    'googleaccessid', 'x-goog-signature', 'x-goog-credential', 'x-goog-algorithm', 'x-goog-date'
  ]);

  // What makes a form SIGNED: a signature field. Without one, no field is
  // left out, whatever it is called — a form that merely has a `timestamp`
  // is screened whole, as before.
  const FORM_SIGNATURE_FIELDS = newSet(['signature', 'x-amz-signature', 'x-goog-signature']);

  // A copy of `form` without its signing fields, or null when the body is not
  // a FormData or is not a signed form (the caller then screens it as it is).
  function unsignedFormCopy(form) {
    if (!FORMDATA_FOREACH || form == null || typeof form !== 'object') return null;
    if (!brandForm(form)) return null;
    let signed = false;
    const copy = new FormData();
    reflectApply(FORMDATA_FOREACH, form, [(value, name) => {
      const lower = StrLower(String(name));
      if (SetHas(FORM_SIGNATURE_FIELDS, lower)) signed = true;
      if (!SetHas(SIGNED_FORM_FIELDS, lower)) FormCall(copy, 'append', [name, value]);
    }]);
    return signed ? copy : null;
  }

  // ── the message a human sees ────────────────────────────────────────────
  //
  // A blocked send reaches the user as whatever the AI site does with a failed
  // request — usually its own generic "Something went wrong". A reason that
  // lives only on the devtools console is a reason nobody reads, and a privacy
  // tool that silently breaks sends is a privacy tool that gets turned off. So
  // the reason travels ON the rejection too: `fetch` rejects with this text,
  // and any site that surfaces the error shows something a person can act on.
  //
  // ## Every transport carries it, by the only channel each one has
  //
  //   fetch       — the rejection's `TypeError` message (a site that renders
  //                 the error renders ours).
  //   fetchLater  — the same, for the same reason.
  //   XHR         — `sonomosBlocked` / `sonomosBlockReason` /
  //                 `sonomosBlockKind` / `sonomosBlockMessage`, own properties
  //                 stamped on the object before the `error` event fires. An
  //                 event carries no message, and this is the only surface an
  //                 XHR has that a handler can still read. See `blockXhr`.
  //   sendBeacon  — nothing. The API's only signal is `false`, and there is no
  //                 object to stamp. The console line below is all it has.
  //
  // And on ALL of them, unconditionally, the console line `reporter` emits —
  // because every channel above depends on the page choosing to surface what
  // it was handed, and most do not. There is deliberately no in-page surface:
  // this extension hooks four APIs and writes nothing into the document, which
  // is what makes it auditable, and a banner injected into someone else's page
  // is removable, restylable and forgeable by that page. An unattributable
  // block is a real cost; a Sonomos-shaped element the page can fake is a
  // worse one.
  //
  // ## The classes, and why the split is load-bearing
  //
  // "We refused your content" and "our screener is down" are different
  // sentences, and telling a user the first when the second is true is how a
  // privacy tool loses their trust — they go hunting for PII they never sent.
  // So a refusal carries a class, and the four are kept apart:
  //
  //   policy      — the screener looked and said no. Terminal.
  //   unavailable — screening never happened; the chain
  //                 failed or answered unintelligibly. Retryable.
  //   too-large   — over the screening size limit. NOT a
  //                 sensitive-data block. Terminal.
  //   unsupported — this request cannot be screened by
  //                 THIS surface at all: a body we can't
  //                 read without consuming it, or a
  //                 transport we cannot hold. Terminal
  //                 and not retryable. Calling these
  //                 `unavailable` would tell the user to
  //                 retry something that can never work.
  //
  // Every class is fail-CLOSED. The class says what happened, not whether the
  // content left — nothing here ever leaves.
  //
  // Content-free by construction: our own fixed strings plus the screener's
  // `reason`, which the vocabulary defines as short, non-sensitive and safe to
  // surface. Never a body, never a header, never a URL.
  const BLOCK_KIND = {
    'data-consent-required': ['unavailable',
      'Locke needs your permission before sending request data to the local desktop app. Open the Locke toolbar popup and choose Data sharing. To continue without Locke, uninstall or disable it, then reload this page.'],
    'decision-block': ['policy',
      'screening stopped this request.'],

    // The desktop app itself said screening could not happen
    // (INFRASTRUCTURE_REASONS). Same `decision: block` as a refusal, opposite
    // meaning — so it gets the outage sentence and the retry advice, never the
    // "we found something" one.
    'screening-unavailable': ['unavailable',
      'screening is unavailable, so this request could not be checked — this is NOT a sensitive-data block. Check that the Locke desktop app is running, then try again.'],
    // The native messaging host's own deadline expired waiting on the screener.
    // The desktop app answered us, so "start it" would be the wrong advice.
    'screening-timeout': ['unavailable',
      'the on-device screener did not finish in time, so nothing was checked — this is NOT a sensitive-data block. Try again; if it keeps happening, check the Locke desktop app.'],

    // Fail-open lets plain text through when screening is down; a request that
    // may carry a file is held instead (zh#370). Nothing was sent.
    'fail-open-file-held': ['unavailable',
      'Locke couldn’t screen this request. With fail-open on, Locke only sends plain chat messages to AI sites it recognizes, so this one was held. Remove any attachment to send now, or wait until screening is back.'],

    'verdict-timeout': ['unavailable',
      'the on-device screener did not answer in time, so nothing was checked — this is NOT a sensitive-data block. Check that the Locke desktop app is running, then try again.'],
    'verdict-channel-failed': ['unavailable',
      'the page could not reach the Locke extension. Reload the page and try again.'],
    'verdict-missing': ['unavailable',
      'the Locke extension restarted while this request was waiting. Reload the page and try again.'],
    // The sharpest version of the line above, and the reason it was worth
    // splitting out. `verdict-missing` covers every way the content script
    // could fail to answer, most of which clear themselves: a service worker
    // that was asleep wakes on the next send, so "try again" is honest advice.
    // This one never clears. An extension reload, update or re-enable orphans
    // the content script in every tab that was already open: the tab keeps
    // relaying on a channel belonging to an extension generation that no
    // longer exists, so EVERY in-scope request in it blocks until the page is
    // reloaded — correctly, fail-closed, and indistinguishably from Locke
    // being broken. That is the whole defect: a working install reads as a
    // broken one, and the user's own remedy (retry, restart the app, reinstall
    // the extension — which orphans more tabs) makes it worse.
    //
    // So this sentence does three things the generic one did not: it names the
    // cause, it says the block is not about their content, and it gives the
    // one action that works. "This page" and not "the page", because a user
    // with several tabs open needs to know it is per-tab.
    'extension-reloaded': ['unavailable',
      'Locke was reloaded or updated after this page was opened, so this page’s screening channel is no longer connected — this is NOT a sensitive-data block, and nothing was sent. Reload this page to restore screening, then retry. Retrying without reloading will keep failing.'],
    'native-call-failed': ['unavailable',
      'the Locke desktop app could not be reached. Start it, then try again.'],
    // The browser could not start our native-messaging host at all — see the
    // `no-bridge` note in `decide()`. Says what we observed, not which of the
    // three causes it was, and names the one fix that covers all of them.
    'connector-not-started': ['unavailable',
      'Locke’s browser connector didn’t start, so nothing could be screened — this is NOT a sensitive-data block. Open the Locke desktop app and click Allow when it asks to connect this extension (or add this extension’s ID under Settings → Locke Extension), then retry.'],
    // The host answered — so it IS running — with a reply we could not read,
    // or a frame type this build does not know. Version skew or a truncated
    // frame; telling the user to start what just answered them is the same
    // wrong turn `bridge-unreachable` exists to avoid.
    'bridge-unreadable-reply': ['unavailable',
      'the Locke desktop app answered in a way this version of the extension could not read, so nothing was screened — this is NOT a sensitive-data block. Try again; if it keeps happening, update Locke.'],
    // OUR OWN service worker threw while relaying. Nothing about the desktop
    // app is implicated, and "restart Locke" would send the user to fix the
    // component that was working.
    'relay-error': ['unavailable',
      'the Locke extension hit an error passing this request on, so nothing was screened — this is NOT a sensitive-data block. Reload the page and try again.'],
    // The host rejected our frame as malformed. Also ours, also a version
    // skew — and not something retrying the same request will clear.
    'relay-rejected': ['unavailable',
      'the Locke desktop app rejected this request as malformed, so nothing was screened — this is NOT a sensitive-data block. Update Locke; report this if it persists.'],
    // A handler inside Locke's own native-messaging host PANICKED on this
    // request. Emphatically not "the app could not be reached", which is what
    // this used to say: the host was reached, it ran, and it crashed. There is
    // nothing for the user to start and nothing they did wrong, so the copy says
    // it is a fault in Locke and asks them to report it — with the wire code,
    // which `blockMessage` interpolates because it is the one thing a bug report
    // actually needs.
    'connector-crashed': ['unavailable',
      'Locke’s browser connector failed while handling this request, so nothing was screened — this is NOT a sensitive-data block, and nothing was sent. This is a fault in Locke itself, not something you can fix: retry, and report it if it keeps happening.'],
    // The installed Locke components disagree about their message format
    // (the bridge's extension-seam wire version vs the host's). Same "nothing was
    // unreachable" point as the crash above, but a different fix: retrying the
    // same request cannot clear a skew, so the advice is to update or repair.
    'bridge-version-mismatch': ['unavailable',
      'the installed Locke components disagree about their message format, so this request could not be screened — this is NOT a sensitive-data block, and nothing was sent. Update or repair the Locke desktop app, then retry; report it if it persists.'],
    // The service worker's own NATIVE_CALL_TIMEOUT_MS (190 s) expired: the host
    // was started and then neither answered nor exited. Distinct from
    // `native-call-failed` in the one way that matters to the user — the process
    // exists, so "Start it" is wrong advice — and distinct from
    // `verdict-timeout`, which is the shim's ceiling one hop further out. Same
    // observation, different hop, and the reason string has to say which so a
    // support log can tell them apart.
    'connector-no-answer': ['unavailable',
      'the Locke desktop app did not answer in time, so nothing was screened — this is NOT a sensitive-data block, and nothing was sent. Check that the Locke desktop app is running and not busy, then try again.'],
    // The native host DID answer the browser — this is NOT "no-bridge" — it
    // only failed to reach the screening service beneath it. Telling the user to
    // "start" an app that just replied to them is wrong, and it is exactly
    // the sentence that used to sit next to a popup reading Online at the
    // same moment. See the branch in `decide()` above for the reasoning.
    // The host started but could NOT connect to Locke's screening service, and
    // the desktop app's lease does not say Locke is signed out. That is a Locke
    // that is not running, still starting, or signed in but unable to open its
    // sign-in, so the text must not claim the desktop app answered (that is
    // `bridge-dropped`, where Locke WAS reached).
    'bridge-unreachable': ['unavailable',
      'the Locke browser connector could not connect to Locke’s screening service, so this request could not be screened — this is NOT a sensitive-data block, and nothing was sent. Make sure the Locke desktop app is running and signed in, then try again; if it keeps happening, restart Locke.'],
    // The host reached Locke and the exchange failed after that (dropped
    // mid-screen, unreadable reply): the same words `bridge-unreachable` used
    // to carry for it (470d493), since the request may have been mid-screen.
    'bridge-dropped': ['unavailable',
      'the Locke desktop app answered, but it could not reach its screening service — this is NOT a sensitive-data block. Try again shortly; if it keeps happening, restart Locke.'],
    // The user signed out of Locke on purpose. Only reached for a request the
    // open-web pass does not cover (an AI host or page, an upload, a local
    // model): those stay closed, and the one fix is to sign in.
    'locke-signed-out': ['unavailable',
      'Locke is signed out, so this request could not be screened — this is NOT a sensitive-data block. Sign in to the Locke desktop app, then try again.'],
    // A fresh install with no desktop app behind it. Only reached for AI
    // traffic (the open-web pass covers the rest), so the sentence names the
    // missing piece and where to get it.
    'locke-not-set-up': ['unavailable',
      'Locke isn’t set up in this browser yet, so this AI request was held back — this is NOT a sensitive-data block. The Locke Extension needs the Locke desktop app: get it at sonomos.ai/downloads, sign in, then try again.'],
    // The host and the screener both answered — a redaction was even found —
    // but the rebuilt body was too big for the native-messaging reply cap
    // (1 MB) and the host
    // failed closed rather than send a reply Chrome would silently drop.
    // `too-large`, not `unavailable`: telling the user to "start" or "retry"
    // an app that just fully screened their request is the same wrong-advice
    // shape `bridge-unreachable` above exists to avoid, and retrying the same
    // content reproduces the identical cap. Send less at once instead.
    'receipt-too-large': ['too-large',
      'this request’s screened content is too large for Locke to send back to the browser. This is a size limit, NOT a sensitive-data block — send a shorter request or a smaller attachment.'],
    'verdict-malformed': ['unavailable',
      'the screener returned an answer this version of the extension does not understand. Update Locke.'],
    'decision-missing': ['unavailable',
      'the screener returned an answer with no decision in it. Update Locke, or report this if it persists.'],
    'decision-unknown': ['unavailable',
      'the screener returned a decision this version of the extension does not understand. Update Locke.'],
    'redact-missing-request': ['unavailable',
      'the screener redacted this request but sent no rebuilt version of it. Try again; report this if it persists.'],
    'redact-undecodable': ['unavailable',
      'the rebuilt, redacted request could not be decoded. Try again; report this if it persists.'],
    'redact-malformed': ['unavailable',
      'the rebuilt, redacted request was malformed. Try again; report this if it persists.'],
    'redact-ct-conflict': ['unavailable',
      'the redacted request could not be re-sent with the right content type. Try again; report this if it persists.'],
    'redact-ct-set-failed': ['unavailable',
      'the redacted request could not be re-sent with the right content type. Try again; report this if it persists.'],
    'internal-error': ['unavailable',
      'the Locke extension hit an internal error while screening. Reload the page; report this if it persists.'],

    'uncapturable-oversize': ['too-large',
      'this request is larger than the screening limit. This is a size limit, NOT a sensitive-data block — send a smaller attachment.'],

    // ── the cross-origin upload path (SCOPE.UPLOAD) ────────────────────
    //
    // Both of these turn a `redact` into a block, and both exist so the user
    // is told something TRUE. The alternative in each case is an upload that
    // appears to succeed and is silently wrong — a 1×1 placeholder sitting in
    // the bucket the chat will now show them, or a checksum mismatch surfacing
    // as the storage provider's own opaque error.
    //
    // A withhold only ever happens to an image (png/jpeg/gif/webp) — every
    // other unexaminable item is a refusal — so this is the image notice, in
    // the desktop app's words (Desktop-Frontend src/hooks/use-detection-toasts.ts).
    // Images are V1.X (2026-10-06): image screening is dormant, so an image is
    // only ever withheld because the file-type setting says Block (it used to
    // be D-30's "too large to screen"). The app's second
    // sentence ("the rest of your message was screened and sent") is not
    // true here: on a raw upload the image IS the whole request.
    'upload-withheld': ['unsupported',
      'this image was blocked by your file-type setting, so it was not sent. Nothing left your machine — change the setting in Locke, or send the details as text.'],
    'upload-integrity-locked': ['unsupported',
      'Locke found something in this file that needed removing, but the upload commits to the original bytes with a checksum, so the screened version could not be sent in its place. Nothing left your machine.'],
    'upload-signed-form': ['unsupported',
      'Locke found something in this upload that needed removing, but the upload is a signed form, so a screened version could not be sent in its place. Nothing left your machine — remove the sensitive details from the file (or its name) and attach it again, or send them as text.'],

    'uncapturable-stream': ['unsupported',
      'this request streams its body, which cannot be read for screening before it is sent.'],
    'uncapturable-document': ['unsupported',
      'this request sends a document body, which cannot be read for screening before it is sent.'],
    'uncapturable-unreadable': ['unsupported',
      'this request’s body could not be read for screening.'],
    'uncapturable-request-clone': ['unsupported',
      'this request’s body could not be copied for screening.'],
    'uncapturable-sync-xhr': ['unsupported',
      'this request is sent synchronously and cannot be held for screening.'],
    'uncapturable-beacon': ['unsupported',
      'this request is sent as a background beacon, which cannot be held for screening.'],
    'uncapturable-deferred-fetch': ['unsupported',
      'this request is queued to be sent later in the background, which cannot be held for screening. Send it normally instead.'],
    'scope-unresolvable': ['unsupported',
      'this request’s destination could not be determined, so it could not be screened.']
  };

  // The refusal class for a reason. Unknown reasons are `unavailable`: a
  // branch we forgot to classify is our fault, and blaming the user's content
  // for it is the one answer that is certainly wrong.
  function blockKind(reason) {
    const entry = BLOCK_KIND[reason];
    return entry ? entry[0] : 'unavailable';
  }

  function blockMessage(reason, fields) {
    const f = fields || {};
    const entry = BLOCK_KIND[reason];
    let help = entry ? entry[1] : 'this request could not be screened before sending.';
    // Three branches can say something sharper than the fixed text, because
    // they know a number or carry the screener's own words.
    if (reason === 'decision-block' && f.guardReason) {
      help = `screening stopped this request — ${f.guardReason}.`;
    } else if (reason === 'screening-unavailable' && f.guardReason) {
      // Deliberately worded so it cannot be misread as the line above: the
      // screener's reason appears, but framed as the outage it describes.
      help = `screening is unavailable, so this request could not be checked (${f.guardReason}). This is NOT a sensitive-data block — try again shortly.`;
    } else if (reason === 'native-call-failed' && f.code) {
      help = `the Locke desktop app could not be reached (${f.code}). Start it, then try again.`;
    } else if (reason === 'connector-crashed' && f.code) {
      // The code is the only part of this a bug report needs and the only part
      // the fixed sentence cannot carry, so it is named inline — same shape as
      // the `native-call-failed` branch above.
      help = `Locke’s browser connector failed while handling this request (${f.code}), so nothing was screened — this is NOT a sensitive-data block, and nothing was sent. This is a fault in Locke itself, not something you can fix: retry, and report it with that code if it keeps happening.`;
    } else if (reason === 'bridge-version-mismatch' && f.code) {
      help = `the installed Locke components disagree about their message format (${f.code}), so this request could not be screened — this is NOT a sensitive-data block, and nothing was sent. Update or repair the Locke desktop app, then retry; report it with that code if it persists.`;
    } else if (reason === 'receipt-too-large' && f.bytes) {
      // The whole point of naming both numbers: the user is being asked to
      // send less, and until this line existed nobody could tell them how much
      // less. The limit is the one on the REPLY (see REDACT_REPLY_BODY_LIMIT),
      // which is why it is smaller than the screening limit quoted below for
      // an oversize body — two different caps, in two different directions,
      // and a user who hits both deserves to be told they are not the same.
      help = `this request is ${f.bytes} bytes. Locke screened it and found something to remove, but the screened version is too large to hand back to the browser — the limit is about ${REDACT_REPLY_BODY_LIMIT} bytes. This is a size limit, NOT a sensitive-data block — send a smaller attachment.`;
    } else if (reason === 'uncapturable-oversize' && f.bytes) {
      // Exact bytes — "9 MB, over the 8 MB limit" for a body one byte over
      // reads as a bug in the tool rather than a limit.
      help = `this request is ${f.bytes} bytes, over Locke’s ${MAX_BODY} byte screening limit. This is a size limit, NOT a sensitive-data block — send a smaller attachment.`;
    }
    return `Request blocked by Sonomos: ${help} [kind=${blockKind(reason)} reason=${reason}]`;
  }

  // Decode + split the rebuilt raw request. A base64 that won't decode
  // and a request with no header/body split are different bugs and must not
  // share a reason string. Returns { rebuilt, reason } — rebuilt null ⇒ block.
  function rebuildFrom(requestB64) {
    let bytes;
    try {
      bytes = bytesFromB64(requestB64);
    } catch {
      return { rebuilt: null, reason: 'redact-undecodable' };
    }
    const rebuilt = splitRebuilt(bytes);
    if (!rebuilt) return { rebuilt: null, reason: 'redact-malformed' };
    return { rebuilt, reason: 'redact' };
  }

  // Split a rebuilt raw request at the first CRLFCRLF into the body BYTES and
  // the rebuilt Content-Type header value. Byte-level scan — the body is
  // binary and must never round-trip through a string. Returns null on a
  // malformed request (no header/body split) → the caller blocks.
  function splitRebuilt(bytes) {
    const blen = TaLength(bytes);
    for (let i = 0; i + 3 < blen; i++) {
      if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) {
        const head = TextDec(textDecoder, Subarray(bytes, 0, i));
        let contentType = null;
        for (let _i24 = 0, _a24 = Slice(StrSplit(head, '\r\n'), 1); _i24 < _a24.length; _i24++) { const line = _a24[_i24];
          const m = ReExec(/^content-type\s*:\s*(.*)$/i, line);
          if (m) { contentType = StrTrim(m[1]); break; }
         }
        return { body: Subarray(bytes, i + 4), contentType };
      }
    }
    return null;
  }

  // ── one snapshot of everything a call said (review finding R15-1) ──────
  //
  // Every value the page hands a hooked call is read ONCE, here, and turned
  // into something no page code can change: a string, a boolean, a Headers the
  // shim built, a copy of the body. That one snapshot is what is screened AND
  // what is handed to the browser. The page keeps its own objects; nothing it
  // does to them afterwards reaches the request, and nothing it would answer
  // on a second read is ever asked, because there is no second read.
  //
  // Why: a value can be an object whose `toString`, `valueOf`,
  // `Symbol.toPrimitive` or getter answers differently each time, or a Proxy
  // that does the same for every property. Reading it for the decision and
  // then passing the ORIGINAL to the browser let a page show the screener
  // "hello" and the network "BLOCKME" (R15-1: an XHR URL object, an XHR body,
  // fetch headers and an XHR header value all reached a real sink that way).
  //
  // It is also taken before the hook's first `await`: `init` is an object the
  // page still holds, and a FormData, a URLSearchParams or a typed array can be
  // changed in place while the verdict is awaited. Both specs extract the
  // request synchronously at the call (Fetch §5.4, XHR §3.5.6); this puts the
  // extraction back where they have it.
  //
  // How each RequestInit member is taken: one [[Get]], the way the browser
  // reads a dictionary (`undefined` means absent), then
  //   method, referrer, referrerPolicy, mode, credentials, cache, redirect,
  //   integrity, duplex, priority      → one `String(v)` (the browser's own
  //                                      conversion for these types)
  //   keepalive, browsingTopics        → `!!v` (runs no page code)
  //   activateAfter (fetchLater)       → one `Number(v)`
  //   attributionReporting             → a record of its two booleans
  //   headers                          → a Headers the shim builds (makeHeaders)
  //   body                             → inertBody / freezeBody
  //   signal, window                   → as given: an AbortSignal is a platform
  //                                      object the browser brand-checks (its
  //                                      only state is the page's own abort),
  //                                      and `window` may only be null.
  // A member not in the list is not passed on at all.
  const FETCH_INIT_MEMBERS = ObjFreeze([
    'method', 'headers', 'body', 'referrer', 'referrerPolicy', 'mode',
    'credentials', 'cache', 'redirect', 'integrity', 'keepalive', 'signal',
    'window', 'duplex', 'priority', 'attributionReporting', 'browsingTopics'
  ]);
  const FETCH_LATER_MEMBERS = ObjFreeze([
    'method', 'headers', 'body', 'referrer', 'referrerPolicy', 'mode',
    'credentials', 'cache', 'redirect', 'integrity', 'keepalive', 'signal',
    'window', 'duplex', 'priority', 'attributionReporting', 'browsingTopics',
    'activateAfter'
  ]);
  const STRING_MEMBERS = newSet(['method', 'referrer', 'referrerPolicy', 'mode', 'credentials',
    'cache', 'redirect', 'integrity', 'duplex', 'priority']);
  const BOOLEAN_MEMBERS = newSet(['keepalive', 'browsingTopics']);
  const SYM_ITERATOR = Symbol.iterator;

  const isObjectLike = (v) => v !== null && (typeof v === 'object' || typeof v === 'function');

  function memberOnce(name, v) {
    if (SetHas(STRING_MEMBERS, name)) return String(v);
    if (SetHas(BOOLEAN_MEMBERS, name)) return !!v;
    if (name === 'activateAfter') return Number(v);
    if (name === 'attributionReporting' && isObjectLike(v)) {
      const r = objectCreate(null);
      const source = v.eventSourceEligible;
      const trigger = v.triggerEligible;
      if (source !== undefined) r.eventSourceEligible = !!source;
      if (trigger !== undefined) r.triggerEligible = !!trigger;
      return r;
    }
    return v; // signal, window; headers and body are taken by their own functions
  }

  // The page's init as a null-prototype record: each member read once, the
  // scalar ones already converted. `headers` and `body` are the page's values
  // still, for the caller to snapshot (or, before consent, to look at only
  // as far as it needs to refuse).
  function snapshotInit(init, members) {
    const out = objectCreate(null);
    if (init == null) return out;
    if (!isObjectLike(init)) throw new TypeError("Failed to execute 'fetch' on 'Window': The provided value is not of type 'RequestInit'.");
    for (let i = 0; i < members.length; i++) {
      const name = members[i];
      const v = init[name];
      if (v === undefined) continue;
      out[name] = name === 'headers' || name === 'body' ? v : memberOnce(name, v);
    }
    return out;
  }

  // The page's HeadersInit copied ONCE into a Headers the shim owns, without
  // the iterator protocol for the shapes that have a platform walk (a Headers,
  // a Map, an array of pairs walked by index). Each name and value is
  // converted once, by the platform's own `append`. A plain object (or a Proxy)
  // is read as a record, one [[Get]] per own enumerable key, as the browser
  // reads it. Any other iterable (a generator, a Set of pairs) is walked once
  // through its own iterator, because that is the only way to read it; the copy
  // is what is screened and sent, so what the walk yields is what leaves.
  // Something that is not a valid HeadersInit throws the browser's TypeError,
  // and nothing is sent. The page's object is never read a second time.
  function badHeaders() {
    return new TypeError("Failed to construct 'Headers': The provided value is not a valid HeadersInit.");
  }
  function addPair(add, pair) {
    if (!isArray(pair)) throw badHeaders();
    const n = pair.length;
    if (n !== 2) throw badHeaders();
    add(pair[0], pair[1]);
  }
  function makeHeaders(src) {
    const h = new Headers();
    if (src === undefined) return h;
    if (!isObjectLike(src)) throw badHeaders();
    const add = (k, v) => { HdrCall(h, 'append', [k, v]); };
    if (brandHeaders(src)) { HeadersEach(src, add); return h; }
    if (brandMap(src)) { MapEach(src, add); return h; }
    if (isArray(src)) {
      const n = src.length;
      for (let i = 0; i < n; i++) addPair(add, src[i]);
      return h;
    }
    const iter = src[SYM_ITERATOR];
    if (iter !== undefined && iter !== null) {
      if (typeof iter !== 'function') throw badHeaders();
      const it = reflectApply(iter, src, []);
      if (!isObjectLike(it)) throw badHeaders();
      const next = it.next;
      if (typeof next !== 'function') throw badHeaders();
      for (;;) {
        const step = reflectApply(next, it, []);
        if (!isObjectLike(step)) throw badHeaders();
        if (step.done) break;
        addPair(add, step.value);
      }
      return h;
    }
    const keys = ObjKeys(src);
    for (let i = 0; i < keys.length; i++) add(keys[i], src[keys[i]]);
    return h;
  }
  // The name → value record the screener and the scope rules read, from a
  // Headers the shim owns (lowercase names, values as the platform joined
  // them). Never from the page's object.
  function headerMapOf(h) {
    const out = objectCreate(null);
    if (h) HeadersEach(h, (name, value) => { out[name] = value; });
    return out;
  }
  // A document body (legacy XHR): only a real Node answers `nodeType`.
  function isDocument(body) {
    try { return NodeGet(body, 'nodeType') === 9; } catch { return false; }
  }
  // A new null-prototype record holding `a`'s own properties then `b`'s.
  function mergeInit(a, b) {
    const out = objectCreate(null);
    const ka = ObjKeys(a || {});
    for (let i = 0; i < ka.length; i++) out[ka[i]] = a[ka[i]];
    const kb = ObjKeys(b || {});
    for (let i = 0; i < kb.length; i++) out[kb[i]] = b[kb[i]];
    return out;
  }

  // The fetch snapshot, with consent: everything copied, before the first wait.
  function freezeFetchCall(input, init) {
    const info = requestInfoOnce(input);
    const frozenInit = snapshotInit(init, FETCH_INIT_MEMBERS);
    const hasInitBody = ownProp(frozenInit, 'body');
    if (hasInitBody) frozenInit.body = freezeBody(frozenInit.body, false);
    if (ownProp(frozenInit, 'headers')) frozenInit.headers = makeHeaders(frozenInit.headers);

    if (brandReq(info)) {
      // The Request constructor reads the page's Request by its internal
      // slots (no getter the page can replace, no subclass override), and the
      // body moves into the shim's Request, as native fetch would move it.
      const request = new Request(info, frozenInit);
      const headers = makeHeaders(ReqGet(request, 'headers'));
      return {
        input: request,
        isRequest: true,
        url: resolveUrl(request),
        init: objectCreate(null),
        headers,
        headerMap: headerMapOf(headers),
        hasInitBody: false,
        body: undefined,
        uncapturableBody: hasInitBody && brandStream(frozenInit.body) ? frozenInit.body : null
      };
    }

    // The browser is handed the absolute URL this resolved to (see resolveUrl).
    const url = resolveUrl(info);
    const headers = ownProp(frozenInit, 'headers') ? frozenInit.headers : new Headers();
    frozenInit.headers = headers;
    return {
      input: url ? url.href : info, isRequest: false, url, init: frozenInit, headers,
      headerMap: headerMapOf(headers), hasInitBody, body: hasInitBody ? frozenInit.body : undefined,
      uncapturableBody: null
    };
  }

  // ── calls decided on metadata alone: fetch before consent, fetchLater ────
  //
  // These look only at where a request goes, its method, header NAMES and the
  // body's TYPE, and either refuse the call or hand it to the browser at once.
  // Before consent the header VALUES are not read and the body is not copied or
  // serialized, so the work is split in two:
  //
  //   1. `lightFetchCall` takes the URL, the method and the other scalar
  //      members once, and keeps the page's headers and body values as they
  //      were handed over. A decision made from these can only REFUSE.
  //   2. `completeLight` (only for a call that was not refused) copies the
  //      headers into a Headers the shim owns, turns the body into one inert
  //      value, and builds the shim's own Request for a Request input. The
  //      decision is then made AGAIN, on exactly that copy, with no page code
  //      left to run before the browser is called with it.
  //
  // So a page that names one set of headers to step 1 and another to step 2
  // is judged on the second, which is the set that is sent.
  function lightFetchCall(input, init, members) {
    const info = requestInfoOnce(input);
    const frozenInit = snapshotInit(init, members);
    return rec({ info, init: frozenInit, isRequest: brandReq(info) });
  }
  // What a light call looks like to the scope rules, from either step.
  function lightFacts(info, init, isRequest, headers, request) {
    const req = request || (isRequest ? info : null);
    const hasInitBody = ownProp(init, 'body');
    const body = hasInitBody ? init.body : undefined;
    const method = ownProp(init, 'method') ? init.method
      : (req ? ReqGet(req, 'method') : 'GET');
    return rec({
      url: resolveUrl(req || info),
      method,
      hasBody: hasInitBody && body !== null ? body !== '' : (!!req && requestMayHaveBody(req)),
      markers: readUploadHeaderMarkers(headers !== undefined ? headers : (req ? ReqGet(req, 'headers') : undefined)),
      body
    });
  }
  // `copyBody` (fetchLater) also copies a mutable body, because a diagnostic
  // line runs between that hook's decision and its call; before consent the
  // fetch hook calls the browser straight after deciding, with no page code in
  // between, and so leaves the body uncopied, as consent requires.
  function completeLight(light, copyBody) {
    const init = light.init;
    if (ownProp(init, 'headers')) init.headers = makeHeaders(init.headers);
    if (ownProp(init, 'body')) init.body = copyBody ? freezeBody(init.body, false) : inertBody(init.body, false);
    if (light.isRequest) {
      const request = new Request(light.info, init);
      return rec({ args: [request], facts: lightFacts(light.info, init, true, ReqGet(request, 'headers'), request) });
    }
    const facts = lightFacts(light.info, init, false, ownProp(init, 'headers') ? init.headers : undefined, null);
    return rec({ args: [facts.url ? facts.url.href : light.info, init], facts });
  }

  // ── a prompt carried in the URL ─────────────────────────────────────────
  //
  // A bodyless request with a query goes to the guard as it is, empty body
  // and all; the guard alone decides whether its query is a prompt (it lifts
  // the query into a form body when the catalog names the path, or a value
  // reads like prose) and hands back the rebuilt request. This file decides
  // nothing about it: it applies the guard's rewritten request line, or
  // passes the request as it always has.
  //
  // Failure posture: these requests were never screened before this existed,
  // and every page's GETs come through here, so a failure of OURS (guard
  // unreachable, a malformed reply, a throw) sends the request as today. Only
  // two answers stop it: the guard's own content block, and a redaction this
  // file cannot apply (PII was found — releasing the original would leak it).
  async function screenBodylessQuery(method, url, headers, scope, say, consentGeneration) {
    try {
      const raw = synthesizeRequest(method, url, headers, null, new Uint8Array(0), false);
      const coverage = coverageFor(url, scope);
      const res = await pin(enforce(b64FromBytes(raw), providerFor(url, scope), consentGeneration, coverage));
      const d = decide(res, coverage, scope, url, false, true); // bodyless: no file can ride a query
      if (d.action === 'redact') {
        const target = rebuiltTarget(res.verdict.receipt.requestB64);
        const next = target ? sameEndpoint(url, target) : null;
        if (!next) {
          say('warn', 'redact-malformed', { action: 'block', scope: 'url-query' });
          return rec({ block: 'redact-malformed' });
        }
        say(levelFor('redact', d.reason), d.reason, { action: 'redact', ...d.fields, scope: 'url-query' });
        return rec({ url: next });
      }
      if (d.action === 'block' && d.reason === 'decision-block') {
        say(levelFor('block', d.reason), d.reason, { action: 'block', ...d.fields, scope: 'url-query' });
        return rec({ block: d.reason, fields: d.fields });
      }
      say('debug', 'url-query-pass', { action: 'send', guard: d.reason });
      return rec({});
    } catch (e) {
      say('debug', 'url-query-pass', { action: 'send', detail: clip(e && e.message) });
      return rec({});
    }
  }

  // The request target of the guard's rebuilt request (`GET <target> HTTP/1.1`).
  function rebuiltTarget(requestB64) {
    try {
      const bytes = bytesFromB64(requestB64);
      let end = 0;
      const blen = TaLength(bytes);
      while (end + 1 < blen && !(bytes[end] === 13 && bytes[end + 1] === 10)) end++;
      const parts = StrSplit(TextDec(textDecoder, Subarray(bytes, 0, end)), ' ');
      return parts.length === 3 ? parts[1] : null;
    } catch {
      return null;
    }
  }

  // The rewritten URL, only if it is the SAME endpoint with a new query: a
  // rebuilt target may change the query and nothing else.
  function sameEndpoint(url, target) {
    try {
      const next = parseUrl(target, url.href);
      if (next.origin !== url.origin || next.pathname !== url.pathname) return null;
      // Same endpoint, the page's own fragment back on.
      return parseUrl(StrSplit(next.href, '#')[0] + url.hash);
    } catch {
      return null;
    }
  }

  // releaseFrozenFetch at a different URL: the snapshot's every other field.
  // For a Request snapshot those fields are read off the shim's own Request
  // through the getters captured at load. `new Request(url, request)` would
  // read them as a dictionary, through `Request.prototype` getters a page can
  // replace after load, and so send a method or credentials nobody screened.
  const REQUEST_INIT_FIELDS = ObjFreeze(['method', 'credentials', 'mode', 'cache', 'redirect', 'referrer',
    'referrerPolicy', 'integrity', 'keepalive', 'signal']);
  function initFromRequest(request) {
    const out = objectCreate(null);
    for (let i = 0; i < REQUEST_INIT_FIELDS.length; i++) {
      const name = REQUEST_INIT_FIELDS[i];
      let v;
      try { v = ReqGet(request, name); } catch { continue; } // not in this browser
      if (v === undefined) continue;
      // `navigate` is a mode only the browser may set; a fetch() Request never has it.
      if (name === 'mode' && v === 'navigate') continue;
      out[name] = v;
    }
    out.headers = makeHeaders(ReqGet(request, 'headers'));
    return out;
  }
  function releaseFetchAt(frozen, nextUrl) {
    if (frozen.isRequest) return reflectApply(origFetch, window, [new Request(nextUrl.href, initFromRequest(frozen.input))]);
    return reflectApply(origFetch, window, [nextUrl.href, frozen.init]);
  }

  function releaseFrozenFetch(frozen) {
    if (frozen.isRequest) return reflectApply(origFetch, window, [frozen.input]);
    return reflectApply(origFetch, window, [frozen.input, frozen.init]);
  }

  // Re-issue a fetch from the snapshot, with the approved body as BYTES — never
  // a string, and never the page's own object: the Content-Type may carry a
  // multipart boundary that has to match the body byte-for-byte, and the only
  // body that does is the one those bytes came from. A clean allow goes out
  // through here for the same reason a redaction does — releasing `arguments`
  // would give the page a second, unscreened say in what actually left.
  //
  // Everything else about the call — url, method, credentials, mode, cache,
  // redirect, referrer, integrity, keepalive, signal — is the page's, carried
  // by the init copy and, for a Request input, by the Request constructor,
  // which copies exactly those fields off the input. The browser recomputes
  // framing (Content-Length).
  function releaseFetch(frozen, bodyBytes, contentType) {
    const headers = makeHeaders(frozen.headers);
    if (contentType) HdrCall(headers, 'set', ['content-type', contentType]);
    const init = mergeInit(frozen.init, { body: bodyBytes, headers });
    if (frozen.isRequest) {
      // `init` still applies when `input` is a Request — it overrides the
      // Request's own fields, and fetch(new Request(url), { method: 'POST',
      // body }) is a legal call shape. Dropping it here rebuilt a GET with a
      // body, which throws before any [sonomos] line could name the block,
      // and silently lost the page's signal/credentials/mode on the resend.
      return reflectApply(origFetch, window, [new Request(frozen.input, init)]);
    }
    return reflectApply(origFetch, window, [frozen.input, init]);
  }

  // Fail-closed block for an in-scope XHR: cancel it rather than let an
  // unscreened body out. abort() is the standard "this request is not
  // happening" signal.
  //
  // abort() ALONE is not enough here, and the difference matters. We never
  // forwarded the page's send(), so the XHR's send() flag is unset — and
  // abort() on an XHR in that state fires no events at all (XHR spec: the
  // error steps run only from opened-with-send-flag-set, headers-received or
  // loading). The page would sit on a request that never completes and never
  // fails: a spinner forever, with the explanation only on a console nobody
  // has open. That is the worst possible shape for a fail-closed branch. So
  // we raise the failure ourselves, the way a network error would, and every
  // caller that handles `onerror` / `onloadend` sees it.
  //
  // ## Why the reason is stamped on the object
  //
  // `error` on its own is exactly what a dropped connection looks like, so an
  // XHR block reached the user as the site's own network-failure copy and our
  // refusal was indistinguishable from ChatGPT being down. A
  // `fetch` block does not have that problem: it rejects with a `TypeError`
  // whose message says who refused and why.
  //
  // XHR has no equivalent channel — no message rides an event — so the
  // message goes on the OBJECT, as own properties under a `sonomos` prefix,
  // set before the event fires so a handler reading `event.target` finds them
  // already there. That is the only surface an XHR has that outlives the
  // event, and it is additive: nothing standard is overwritten, so no page
  // that ignores it can be broken by it.
  //
  // NOT DONE, deliberately: synthesizing a `status` / `statusText` /
  // `responseText`, which would make the block look like a response from the
  // site's own server. That is worse than saying nothing — it attributes our
  // refusal to them, in a form their own error handling will render as their
  // outage. The properties below can only ever be read as ours.
  //
  // The values are our closed-set reason and kind plus `blockMessage`'s fixed
  // sentence. No body, no header, no URL — the same rule as every console
  // line in this file.
  // Every own property blockXhr stamps on a refused XHR, named once so the
  // `open` wrapper can clear exactly these and nothing else. See the reuse note
  // there for why clearing them is not optional.
  const BLOCK_PROPS = ObjFreeze([
    'readyState',
    'sonomosBlocked',
    'sonomosBlockReason',
    'sonomosBlockKind',
    'sonomosBlockMessage'
  ]);

  // ── who owns the completion of a held XHR ───────────────────────────────
  //
  // Between our `send()` wrapper deferring and the branch that finally
  // forwards or refuses the request, the underlying XHR has never had its send
  // flag set. Two things follow, and both are load-bearing:
  //
  //   • the page's own `abort()` fires NOTHING and leaves readyState at OPENED
  //     (the same spec corner `blockXhr` documents), so a page that cancels a
  //     held request and waits for `abort`/`loadend` waits forever;
  //   • and nothing stops us forwarding, moments later, a request the page has
  //     already cancelled — which sends content the user just told the page not
  //     to send.
  //
  // The state's `held` flag marks the window in which those are true. It is set as the
  // deferred branch begins and cleared by `releaseXhr` the instant the request
  // stops being ours — forwarded, refused, or cancelled — so exactly one of us
  // ever answers a given send.
  // Per-request state for the XHR hook, kept where the page cannot reach it.
  // It used to be a property (`xhr.__sonomos`) on the page's own XHR object,
  // which any script could read or rewrite between open() and send() — to
  // change the recorded URL or switch the consent flag, for example.
  const xhrStates = new WeakMap();
  function releaseXhr(xhr) {
    try { const st = xhr ? weakGet(xhrStates, xhr) : null; if (st) st.held = false; } catch { /* ignore */ }
  }

  // The DOMException a native XHR throws for a call made at the wrong time.
  // Built as a real DOMException where the realm has one, so `instanceof` and
  // `code` behave; a plain Error carrying the same `name` otherwise, because
  // the name is what callers actually test.
  function invalidState(method) {
    const message = `Failed to execute '${method}' on 'XMLHttpRequest': The object's state must be OPENED.`;
    try {
      if (typeof DOMException === 'function') return new DOMException(message, 'InvalidStateError');
    } catch { /* not constructible here */ }
    const err = new Error(message);
    err.name = 'InvalidStateError';
    return err;
  }

  // The page aborted a request we were still holding.
  //
  // What a real aborted XHR presents is readyState 4 with status 0, then
  // `readystatechange`, then `abort`, then `loadend`. That is what we present,
  // for the same reason `blockXhr` synthesizes the error sequence: the real
  // `abort()` cannot, because we never forwarded the send.
  //
  // Deliberately NOT `error`, and deliberately no `sonomos*` properties. This
  // is the page's own cancellation, not our refusal, and stamping a Locke block
  // on it would put our name on a request the user chose not to make — in a
  // support log, months later, indistinguishable from one we stopped.
  function abortHeldXhr(xhr) {
    try {
      ObjDefine(xhr, 'readyState', {
        value: 4, writable: false, enumerable: true, configurable: true
      });
    } catch { /* a frozen or exotic XHR — the events below still stand */ }
    let make = null;
    let plain = null;
    try {
      if (typeof xhr.dispatchEvent !== 'function') return;
      make = typeof ProgressEvent === 'function'
        ? (type) => new ProgressEvent(type)
        : typeof Event === 'function' ? (type) => new Event(type) : null;
      if (!make) return;
      plain = typeof Event === 'function' ? (type) => new Event(type) : make;
    } catch { return; /* events are unavailable in this realm */ }
    // One try per dispatch, for the reason spelled out in `blockXhr`: a page
    // handler that throws on the first event must not swallow the two that
    // actually release a waiting page.
    const fire = (factory, type) => {
      try { xhr.dispatchEvent(factory(type)); }
      catch { /* the page's own handler threw — the remaining events still fire */ }
    };
    fire(plain, 'readystatechange');
    fire(make, 'abort');
    fire(make, 'loadend');
  }

  function blockXhr(xhr, reason, fields) {
    // We are answering this request ourselves, so it stops being held here: the
    // `abort()` below runs through our own wrapper, and without this it would
    // read as the page cancelling a request we were still sitting on and fire a
    // second completion sequence on top of ours.
    releaseXhr(xhr);
    try { xhr.abort(); } catch { /* nothing more we can safely do */ }
    try {
      // Enumerable on purpose: a support engineer typing the object into a
      // console, or a tester pasting what they see, should find these without
      // knowing the names in advance. Non-writable so the page cannot rewrite
      // our account of why we refused it.
      const own = { enumerable: true, configurable: true, writable: false };
      ObjDefineAll(xhr, {
        sonomosBlocked: { ...own, value: true },
        sonomosBlockReason: { ...own, value: reason },
        sonomosBlockKind: { ...own, value: blockKind(reason) },
        sonomosBlockMessage: { ...own, value: blockMessage(reason, fields) }
      });
    } catch { /* a frozen or exotic XHR — the console line still stands */ }

    // ── readyState must reach DONE, or an `onreadystatechange` page hangs ──
    //
    // `abort()` before `send()` was ever forwarded is a no-op in both the ways
    // that matter here: per spec it fires nothing, AND it leaves `readyState`
    // at OPENED (1). Dispatching `error` + `loadend` served the page that
    // listens for events. It did nothing for the page whose only completion
    // signal is `onreadystatechange` testing `xhr.readyState === 4` — the
    // older of the two XHR idioms, and still the common one in hand-rolled
    // wrappers and older libraries. Those pages waited forever on a request we
    // had already refused: the exact hang the error dispatch was added to fix,
    // surviving untouched in the half of the API it did not reach.
    //
    // What a network-failed XHR presents is readyState 4 with status 0, then
    // `readystatechange`, then `error`, then `loadend`. That is what we
    // present. `readyState` is an accessor on XMLHttpRequest.prototype, so an
    // own data property on the instance shadows it; non-writable for the same
    // reason the reason properties above are, and enumerable to match the
    // prototype attribute it stands in for.
    //
    // Set BEFORE the dispatch guard below, and in its own try: a page that
    // polls `xhr.readyState` on a timer is stuck for exactly the same reason
    // as one using the handler, and it must be freed even on an XHR whose
    // events we cannot fire at all.
    try {
      ObjDefine(xhr, 'readyState', {
        value: 4, writable: false, enumerable: true, configurable: true
      });
    } catch { /* a frozen or exotic XHR — the events below still stand */ }

    let make = null;
    let plain = null;
    try {
      if (typeof xhr.dispatchEvent !== 'function') return;
      make = typeof ProgressEvent === 'function'
        ? (type) => new ProgressEvent(type)
        : typeof Event === 'function' ? (type) => new Event(type) : null;
      if (!make) return;
      // `readystatechange` is a plain Event on a real XHR, never a
      // ProgressEvent.
      plain = typeof Event === 'function' ? (type) => new Event(type) : make;
    } catch { return; /* events are unavailable in this realm */ }

    // ONE TRY PER DISPATCH, and this is load-bearing rather than tidy.
    //
    // The three used to share a single try. That was survivable while `error`
    // came first; it stopped being survivable the moment `readystatechange` was
    // put in front of it, because a page handler that throws on the FIRST event
    // then swallowed `error` AND `loadend` — the two events that actually
    // release a waiting page. A handler that throws is the page's own bug; a
    // page left hanging because of it is ours, and it is the very hang this
    // whole sequence exists to prevent.
    //
    // The order still matters: a handler reading `readyState` must find 4
    // already there (set above), and `error` must not arrive ahead of the state
    // change that accounts for it. Isolating the failures does not reorder
    // them — every event still fires, in sequence, whatever any handler does.
    const fire = (factory, type) => {
      try { xhr.dispatchEvent(factory(type)); }
      catch { /* the page's own handler threw — the remaining events still fire */ }
    };
    fire(plain, 'readystatechange');
    fire(make, 'error');
    fire(make, 'loadend');
  }

  // The headers that go into the synthesized raw request are the page/API
  // caller's own (sensitive, screened downstream, never logged), read from the
  // Headers the snapshot built (`headerMapOf`), never from the page's object.
  // The browser's network-layer headers (cookies, sec-fetch-*, UA) are added
  // after our reach and are not part of the capture.
  //
  // `init.headers` REPLACES a Request input's own headers; it does not merge
  // with them. That is the Request constructor's own rule (Fetch §5.4), and
  // the snapshot gets it for free by building the shim's Request with the
  // Request constructor.

  // ── body capture: exact bytes ───────────────────────────────────────────
  // Capture the EXACT bytes the page is about to send. Strings encode as
  // UTF-8 directly; Blob / ArrayBuffer / TypedArray / URLSearchParams /
  // FormData serialize once via `new Response(body)` — which for FormData
  // fixes the generated multipart boundary, so we also take the matching
  // Content-Type from that same Response when the caller didn't set one
  // (`effectiveCt`). What we screen is byte-for-byte what would leave.
  //
  // Returns { hadBody, bytes, effectiveCt, reason }: hadBody:false → out of
  // scope (nothing to scan); bytes:null with hadBody:true → in scope but
  // uncapturable → the caller fails closed. `reason` names WHICH kind of
  // uncapturable, because "blocked" on its own has never been enough to debug
  // from — a streamed body, an oversized one and an unreadable one are three
  // different bugs with three different fixes.
  const NO_BODY = ObjFreeze(rec({ hadBody: false, bytes: null, effectiveCt: null, reason: 'no-body' }));

  function uncapturable(reason) {
    return rec({ hadBody: true, bytes: null, effectiveCt: null, reason });
  }

  function capped(bytes, effectiveCt) {
    if (TaByteLength(bytes) > MAX_BODY) {
      // Oversize → fail closed. Carry the length so the line can say how far
      // over the cap it went, rather than just that it was over.
      const over = uncapturable('uncapturable-oversize');
      over.byteLength = TaByteLength(bytes);
      return over;
    }
    return rec({ hadBody: true, bytes, effectiveCt: effectiveCt || null, reason: null });
  }

  // ── a body, as one value no page code can change (R15-1) ─────────────
  //
  // `inertBody` is the conversion the browser itself does to a body argument,
  // done once: a platform body type (Blob/File, FormData, URLSearchParams,
  // ArrayBuffer or a view on one, ReadableStream, and for XHR a real
  // Document) is recognised by the platform's own brand check, and anything
  // else (a plain object, a Proxy, an object with a lying `toString`, a
  // number) becomes the string `String(x)` makes of it, which is what the
  // browser would send. The page's `toString` runs exactly once.
  //
  // `freezeBody` then makes the mutable platform types the shim's own:
  //   string                 → as is (a primitive)
  //   Blob / File            → as is: its bytes cannot change, and the shim and
  //                            the browser both read them through the
  //                            platform, never through a `stream()` or
  //                            `arrayBuffer()` a page put on the object
  //   FormData               → a new FormData with the same entries (each entry
  //                            is a string or a Blob, both immutable)
  //   URLSearchParams        → a new one from its serialization
  //   ArrayBuffer, any view  → a copy of the bytes
  //   a view on a SharedArrayBuffer → the TypeError the browser throws for it
  //                            (another thread could change it at any moment)
  //   ReadableStream         → as is: it can be read only once, so it cannot be
  //                            screened; every hook that would have to screen
  //                            it refuses it
  //   XHR Document           → as is, and refused when it would be screened
  // A copy that fails throws, so the call fails and nothing is sent.
  function inertBody(body, xhr) {
    if (body == null || typeof body === 'string') return body;
    if (isObjectLike(body)) {
      if (brandBlob(body) || brandForm(body) || brandParams(body) || brandBuffer(body) || brandStream(body)) return body;
      if (IsView(body)) {
        if (!brandBuffer(ViewBuffer(body))) {
          throw new TypeError('The provided ArrayBufferView value must not be shared.');
        }
        return body;
      }
      if (xhr && isDocument(body)) return body;
    }
    return String(body);
  }
  function freezeBody(body, xhr) {
    const b = inertBody(body, xhr);
    if (b == null || typeof b === 'string') return b;
    if (brandForm(b)) {
      const copy = new FormData();
      FormCall(b, 'forEach', [(value, name) => { FormCall(copy, 'append', [name, value]); }]);
      return copy;
    }
    if (brandParams(b)) return new URLSearchParams(ParamsCall(b, 'toString'));
    // Byte-exact whatever the view's element type is, and off the page's
    // buffer: a DataView or an Int32Array shares memory the same way a
    // Uint8Array does.
    if (IsView(b)) return Slice(new Uint8Array(ViewBuffer(b), ViewOffset(b), ViewLength(b)));
    if (brandBuffer(b)) {
      const copy = new Uint8Array(ByteLength(b));
      if (TaLength(copy) > 0) TaSet(copy, new Uint8Array(b));
      return TaBuffer(copy);
    }
    return b;
  }

  async function captureBodyBytes(body) {
    if (body == null) return NO_BODY;
    if (typeof body === 'string') {
      if (body.length === 0) return NO_BODY;
      // Exact UTF-8 bytes; the browser's default Content-Type for a string
      // body when the caller sets none.
      return capped(TextEnc(textEncoder, body), 'text/plain;charset=UTF-8');
    }
    try {
      // A ReadableStream can only be read by consuming it — capturing would
      // eat the page's body. In scope, uncapturable → fail closed.
      if (brandStream(body)) {
        return uncapturable('uncapturable-stream');
      }
      // A Document body (legacy XHR) is serialized by the XHR machinery in
      // ways Response won't reproduce — fail closed rather than screen the
      // wrong bytes.
      if (typeof body === 'object' && isDocument(body)) return uncapturable('uncapturable-document');
      // Blob / ArrayBuffer / TypedArray / URLSearchParams / FormData:
      // serialize exactly once. For FormData this fixes the multipart
      // boundary; the matching Content-Type comes from the same Response.
      const resp = new Response(body);
      const effectiveCt = HdrCall(RespGet(resp, 'headers'), 'get', ['content-type']);
      const buf = await pin(RespCall(resp, 'arrayBuffer'));
      return capped(new Uint8Array(buf), effectiveCt);
    } catch {
      return uncapturable('uncapturable-unreadable'); // in scope, fail closed
    }
  }

  // The shape fields every diagnostic line for one intercepted call carries.
  // `path` deliberately excludes url.search: a query string can carry the
  // prompt itself, and this file never logs content.
  function newShape(via) {
    return { via, scope: null, host: null, path: null, method: null, bytes: null, ct: null };
  }

  function fillUrl(shape, url) {
    if (!url) return;
    shape.host = url.hostname;
    shape.path = url.pathname;
  }

  // Mark a line as the cross-origin upload path AND drop the path from it. On
  // a pre-signed URL the path is the object key, which is very often the
  // user's own filename — and a filename is content by the same rule that
  // keeps bodies and query strings off the console. `scope=upload` plus the
  // host is everything an operator needs to recognise the line; the rest of
  // the URL is exactly what they must not be handed.
  function markUpload(shape) {
    shape.scope = SCOPE.UPLOAD;
    shape.path = null;
  }

  // One reporter per intercepted call: merges the running shape, the branch's
  // own fields, and the total elapsed ms into a single logfmt line.
  //
  // Every blocked line also carries its refusal CLASS, in one place so a
  // console line and the page-visible error can never disagree about whose
  // fault the block was.
  //
  // A BLOCK ALSO EMITS THE HUMAN SENTENCE, and that is not redundancy with the
  // logfmt line above it. The two lines are for two readers. `reason=… kind=…
  // ms=…` is for whoever is grepping a console dump next to a desktop-app log;
  // `blockMessage` is the same sentence the `fetch` hook throws — the one that
  // says whether we found something or never looked, and what to do about it.
  //
  // It is emitted HERE, once, rather than at each transport, because only the
  // `fetch` hook ever had a channel for it. A rejected `fetch` carries the
  // sentence in its `TypeError`; an XHR block, a refused beacon and a refused
  // `fetchLater` had nothing but a bare failure the site renders in its OWN
  // words, so our refusal was indistinguishable from the site breaking. And
  // even on `fetch` the throw is not
  // reliable evidence: a site that catches its own rejection and renders
  // "Something went wrong" swallows the sentence whole. Logging it
  // unconditionally means every refusal this file makes is attributable to
  // Sonomos, on every transport, whatever the page does with the failure.
  function reporter(shape, startedAt) {
    return (level, reason, extra) => {
      const line = { ...shape, ...(extra || {}), ms: Date.now() - startedAt };
      // A fail-open hold names its route only as the rule's own template, `-`
      // for one the rule does not read (zh#370) — never the path's own text.
      if (reason === FILE_HELD) {
        line.route = shape.path == null ? '-' : failOpenRouteTemplate(shape.method, shape.host, shape.path);
      }
      if (line.action === 'block') line.kind = blockKind(reason);
      (level === 'warn' ? warn : debug)(reason, line);
      // The MERGED line, not just `extra`: the shape carries `bytes`, and the
      // size-limit sentences are the ones that most need a real number.
      if (line.action === 'block') announceBlock(reason, line);
    };
  }

  // The human sentence for a refusal, on the page's own console.
  //
  // Always emitted, never gated on debugEnabled(): a block is the case that
  // needs explaining, and "fail closed plus silence" is the combination this
  // file exists to avoid. Content-free by the same rule as every other line
  // here — `blockMessage` composes our own fixed strings with the screener's
  // short `reason` and byte counts, and nothing else.
  function announceBlock(reason, fields) {
    try { console.warn(`${LOG_PREFIX} ${blockMessage(reason, fields)}`); } catch { /* no console */ }
  }

  // Both hooks report an uncapturable body identically — the reason travels on
  // the capture result, and the oversize case additionally names the cap it
  // exceeded.
  function sayUncapturable(say, cap, reason = cap.reason) {
    say('warn', reason, {
      action: 'block',
      bytes: cap.byteLength ?? null,
      capBytes: cap.reason === 'uncapturable-oversize' ? MAX_BODY : null,
      ...(reason !== cap.reason ? { cause: cap.reason } : {})
    });
  }
  // The reason an unreadable body is refused under: while the fail-open window
  // is open it cannot be proven file-free, so it is HELD (FILE_HELD) rather than
  // released as it was before zh#370; otherwise its own uncapturable reason.
  function uncapturableReason(cap) {
    return failOpenActive() ? FILE_HELD : cap.reason;
  }

  // ── raw request synthesis ───────────────────────────────────────────────
  // Assemble the raw HTTP/1.1 request that gets screened:
  //   <METHOD> <path+query> HTTP/1.1\r\nHost: <host>\r\n<page headers>\r\n\r\n<body>
  // Only the headers the page/API caller provided plus Host and the effective
  // Content-Type — the browser's network-layer headers are out of reach and
  // not needed. Host/Content-Length are dropped from the page set (Host is
  // ours to write once; the browser recomputes framing). Binary-safe: header
  // text encodes to bytes and concatenates with the body bytes untouched.
  //
  // `dropQuery` is set on the cross-origin upload path, where the query string
  // is not addressing — it IS the credential. A pre-signed URL's
  // `X-Amz-Signature` / `X-Goog-Signature` / Azure `sig=` is a bearer
  // capability to write that object, and it carries no screening value: the
  // screener scans the body, and it strips the query before it looks at a path
  // anyway. Sending it would put a live
  // credential into a subsystem that logs, caches and meters requests, for
  // nothing. Enforcement is unaffected — a release or a re-issue always goes
  // out on the page's own original URL, which this file never modifies.
  function synthesizeRequest(method, url, headers, effectiveCt, bodyBytes, dropQuery) {
    const lines = [
      `${StrUpper(String(method || 'GET'))} ${url.pathname}${dropQuery ? '' : url.search} HTTP/1.1`,
      `Host: ${url.host}`
    ];
    for (let _i28 = 0, _a28 = ObjKeys(headers); _i28 < _a28.length; _i28++) { const name = _a28[_i28];
      if (name === 'host' || name === 'content-length') continue;
      ArrPush(lines, `${name}: ${headers[name]}`);
     }
    if (!headers['content-type'] && effectiveCt) {
      ArrPush(lines, `content-type: ${effectiveCt}`);
    }
    const head = TextEnc(textEncoder, ArrJoin(lines, '\r\n') + '\r\n\r\n');
    const raw = new Uint8Array(TaByteLength(head) + TaByteLength(bodyBytes));
    TaSet(raw, head, 0);
    TaSet(raw, bodyBytes, TaByteLength(head));
    return raw;
  }

  // Can this Request object carry a body? `request.body` is the obvious test,
  // but Firefox does not implement `Request.prototype.body` at all — it reads
  // `undefined` for every Request, body or not. Gemini web sends each prompt as
  // `fetch(new Request(url, { method: 'POST', body }))`, so on Firefox every
  // prompt read as "no body" and went out unscreened. Where `body` is not
  // implemented, any method that may carry one counts as maybe-bodied, and the
  // capture below reads the clone to find out.
  function requestMayHaveBody(req) {
    if (!req || typeof req !== 'object') return false;
    // Not a platform Request: only the page's own object says what it carries,
    // and any claim of a body counts (the call will fail natively anyway).
    if (!brandReq(req)) return req.body != null;
    if (reqBodyImplemented) return ReqGet(req, 'body') != null; // implemented and null → truly no body
    const m = StrUpper(String(ReqGet(req, 'method') || 'GET'));
    return m !== 'GET' && m !== 'HEAD';
  }

  // Does this fetch carry a body at all? Existence only — no capture, no
  // consumption. Used to decide whether an UNRESOLVABLE target is a "couldn't
  // check" state worth blocking or just a bodyless call to ignore. If we
  // cannot even tell, say yes: an unknown target plus an unknown body is the
  // definition of unscreenable.
  function hasFetchBody(input, init) {
    try {
      if (init && 'body' in init) return init.body != null && init.body !== '';
      return requestMayHaveBody(input);
    } catch {
      return true;
    }
  }

  // ── fetch hook ──────────────────────────────────────────────────────────
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function (input, init) {
      if (lockeNotSetUp) return reflectApply(origFetch, this, arguments);
      if (!dataSharingAllowed) {
        // Route using metadata only. Do not freeze/clone/serialize the body,
        // and do not inspect out-of-scope content while consent is absent.
        //
        // Refused only where the CATALOG already says a prompt travels (a
        // capture path, a catalog page's upload, or an unresolvable target on
        // a catalog page) — the old scope. Everything the discovery gate added
        // (catalog_host, open_web) passes untouched without consent: it can't
        // be classified without sending it to the desktop app, which is what
        // the user hasn't agreed to, and refusing it would break every site.
        //
        // Decided twice, on the two steps described at `lightFetchCall`: the
        // first look may only refuse; what is sent is decided again on the
        // shim's own copy, and that copy is what the browser is handed. The
        // page's arguments are never passed on (R15-1).
        const refuses = (f) => f.hasBody && (!f.url ? pageIsAiSurface() : (isCapturePathUrl(f.url) ||
          isUploadScope(f.url, f.method, () => f.markers, () => true, () => f.body)));
        const light = lightFetchCall(input, init, FETCH_INIT_MEMBERS);
        if (refuses(lightFacts(light.info, light.init, light.isRequest,
          ownProp(light.init, 'headers') ? light.init.headers : undefined, null))) {
          throw new TypeError(blockMessage('data-consent-required'));
        }
        const call = completeLight(light, false);
        if (refuses(call.facts)) throw new TypeError(blockMessage('data-consent-required'));
        return reflectApply(origFetch, this, call.args);
      }
      const consentGeneration = dataConsentGeneration;
      const heldAt = perfNow();
      const frozen = freezeFetchCall(input, init);
      let action = 'send';   // out-of-scope / no-body → release the frozen call
      let rebuilt = null;    // redact: { body: Uint8Array, contentType }
      let screenedBytes = null; // redact: the bytes the guard screened (for the red→green swap)
      let screenedSwaps = null; // redact: the guard's positions of what it replaced (never values)
      let requeryUrl = null; // a bodyless request's guard-rewritten URL (screenBodylessQuery)
      let committed = false; // did we enter enforcement scope for this request?
      let screening = false; // a body went to screening: mark the page afterwards
      // Which branch blocked, so the rejection can say so rather than shrug.
      let blockReason = 'internal-error';
      let blockFields = null;
      let approved = null;    // the exact bytes/Content-Type an allow releases
      const shape = newShape('fetch');
      const say = reporter(shape, Date.now());
      try {
        const url = frozen.url;
        fillUrl(shape, url);
        const reqObj = frozen.isRequest ? frozen.input : null;
        const method = frozen.isRequest
          ? ReqGet(frozen.input, 'method')
          : (frozen.init.method || 'GET');
        // Headers are read at most once, and only when something asks — the
        // upload test consults them only for a cross-origin bodied POST, so a
        // busy chat page's hundreds of ordinary requests never pay for it.
        let headerCache = null;
        const headersOf = () => (headerCache ??= frozen.headerMap);
        // The upload test goes FIRST now that every host is in scope: it is
        // the narrower claim (a catalog page's attachment, screened whatever
        // the classifier says), and isUploadScope is total and only ever
        // answers for a host the catalog does NOT contain. Everything it
        // declines falls to ordinary capture, never out of scope.
        let scope = null;
        if (url && isUploadScope(url, method, headersOf, () => hasFetchBody(frozen.input, frozen.init),
          () => (frozen.hasInitBody ? frozen.body : (frozen.uncapturableBody || undefined)))) {
          scope = SCOPE.UPLOAD;
        } else if (isScreenedUrl(url)) scope = SCOPE.AI;
        // Decided before the disable set could arrive: give the config its
        // page-start window and ask again. On timeout the set is still empty
        // and the request stays in scope, which is today's behaviour exactly.
        // Bodied requests only: every host is in scope now, so waiting on a
        // bodyless one would put a page-start pause on every GET a page makes
        // while loading — for a request that is about to pass untouched.
        //
        // The wait now covers EVERY in-scope bodied request, not only AI-host
        // ones: until the first config lands the consent value is only a
        // default, and a copy that needs consent (the Edge Add-ons copy) must
        // not capture, header-copy or post a body before it knows. The body is
        // already frozen privately above (that ordering is deliberate: the page
        // cannot mutate it while we wait); nothing leaves this closure until
        // the consent check below has run against the real value.
        if (scope && !configArrived && hasFetchBody(frozen.input, frozen.init)) {
          await pin(waitForFirstConfig());
          // Re-ask the WHOLE chokepoint, not just the disable set: the admin
          // allowlist arrives in the same config and is just as subtractive.
          if (scope === SCOPE.AI && !isScreenedHost(url.hostname)) scope = null;
        }
        // Consent went away while we waited: refuse the old scope (capture
        // path), release everything the discovery gate added — same rule as
        // the no-consent fast path above.
        if (scope && (!dataSharingAllowed || consentGeneration !== dataConsentGeneration) &&
            coverageFor(url, scope) !== COVERAGE.CAPTURE_PATH) {
          scope = null;
        }
        if (scope && (!dataSharingAllowed || consentGeneration !== dataConsentGeneration) && hasFetchBody(frozen.input, frozen.init)) {
          committed = true;
          action = 'block';
          blockReason = 'data-consent-required';
        } else if (scope) {
          if (scope === SCOPE.UPLOAD) markUpload(shape);
          shape.method = StrUpper(String(method));
          const headers = headersOf();
          shape.ct = mediaType(headers['content-type']);
          const initBody = frozen.hasInitBody ? frozen.body : undefined;
          let cap;
          if (frozen.uncapturableBody) {
            cap = await pin(captureBodyBytes(frozen.uncapturableBody));
          } else if (initBody !== undefined && initBody !== null) {
            cap = await pin(captureBodyBytes(initBody));
          } else if (reqObj && requestMayHaveBody(reqObj)) {
            // Body carried on the Request object — clone so the held original
            // stays sendable, and read the exact bytes (binary-safe). A
            // Request's body is immutable once constructed, so this one needs
            // no freezing; its Content-Type does travel with it, and is the
            // effective one whenever `init.headers` replaced the set that
            // carried it.
            try {
              let reqCt = null;
              try { reqCt = HdrCall(ReqGet(reqObj, 'headers'), 'get', ['content-type']); } catch { /* no readable headers */ }
              const bytes = new Uint8Array(await pin(ReqCall(ReqCall(reqObj, 'clone'), 'arrayBuffer')));
              // Firefox (no `Request.body`): a bodyless POST reads zero bytes.
              cap = TaByteLength(bytes) === 0 && !reqBodyImplemented ? NO_BODY : capped(bytes, reqCt);
            } catch {
              cap = uncapturable('uncapturable-request-clone'); // in scope, fail closed
            }
          } else {
            cap = NO_BODY;
          }
          if (!dataSharingAllowed || consentGeneration !== dataConsentGeneration) {
            committed = true; action = 'block'; blockReason = 'data-consent-required';
          } else if (!cap.hadBody) {
            if (url && url.search.length > 1) {
              // Bodyless with a query: the prompt can ride in the URL (Google
              // AI Mode sends `GET /async/folif?…&q=<prompt>`). The guard
              // decides; see screenBodylessQuery.
              const q = await pin(screenBodylessQuery(method, url, headers, scope, say, consentGeneration));
              if (q.block) {
                committed = true; action = 'block'; blockReason = q.block; blockFields = q.fields || {};
              } else if (q.url) {
                requeryUrl = q.url;
              }
            } else {
              say('debug', 'no-body', { action: 'send' });
            }
          } else {
            // In scope: this request carries a body, so it must be screened
            // before it can leave. From here we NEVER send the original
            // unscreened body.
            committed = true;
            screening = true;
            if (cap.bytes == null) {
              action = 'block'; // uncapturable body → fail closed, no round-trip
              blockReason = uncapturableReason(cap); // fail-open holds it too (zh#370)
              blockFields = { bytes: cap.byteLength ?? null, ...(blockReason !== cap.reason ? { cause: cap.reason } : {}) };
              sayUncapturable(say, cap, blockReason);
            } else {
              shape.bytes = TaByteLength(cap.bytes);
              if (!shape.ct) shape.ct = mediaType(cap.effectiveCt);
              // What a clean allow releases: these bytes, under the same
              // Content-Type they are screened under — the one the page set, or
              // the one the serialization minted for it (a multipart boundary
              // is only correct beside the bytes it was generated with).
              approved = {
                body: cap.bytes,
                contentType: headers['content-type'] ? null : cap.effectiveCt
              };
              // A signed upload form is screened without its signing fields
              // (see unsignedFormCopy); an allow still releases the page's own
              // form above, byte for byte.
              const unsigned = scope === SCOPE.UPLOAD ? unsignedFormCopy(initBody) : null;
              const screen = unsigned ? await pin(captureBodyBytes(unsigned)) : cap;
              if (screen.bytes == null) throw new Error('signed form copy was not capturable');
              const raw = synthesizeRequest(method, url, headers, screen.effectiveCt, screen.bytes,
                scope === SCOPE.UPLOAD);
              const res = await enforce(b64FromBytes(raw), providerFor(url, scope), consentGeneration,
                coverageFor(url, scope));
              const d = decide(!dataSharingAllowed || consentGeneration !== dataConsentGeneration
                ? { outcome: 'verdict', verdict: { ok: false, code: 'data-consent-required' } } : res,
              coverageFor(url, scope), scope, url, scope !== SCOPE.UPLOAD && releasableUnderFailOpen(raw));
              action = d.action;
              let reason = d.reason;
              let extra = d.fields;
              if (action === 'redact' && scope === SCOPE.UPLOAD) {
                const veto = uploadRedactVeto(reason, headers, unsigned != null);
                if (veto) { action = 'block'; reason = veto; }
              }
              if (action === 'redact') {
                const built = rebuildFrom(res.verdict.receipt.requestB64);
                if (built.rebuilt) {
                  rebuilt = built.rebuilt;
                  screenedBytes = screen.bytes;
                  screenedSwaps = swapsOf(res.verdict.receipt);
                  extra = { ...extra, rebuiltCt: mediaType(built.rebuilt.contentType), rebuiltBytes: TaByteLength(built.rebuilt.body) };
                } else {
                  action = 'block'; // malformed rebuild → fail closed
                  reason = built.reason;
                }
              }
              if (action === 'block') { blockReason = reason; blockFields = extra; }
              say(levelFor(action, reason), reason, { action, ...extra });
            }
          }
        } else if (!url && hasFetchBody(frozen.input, frozen.init)) {
          // Every page is in scope, so a bodied request whose target we cannot
          // even resolve is a "couldn't check" state, not somebody else's
          // traffic. Fail closed.
          committed = true;
          action = 'block';
          blockReason = 'scope-unresolvable';
          say('warn', 'scope-unresolvable', { action: 'block' });
        } else {
          say('debug', 'not-in-scope', { action: 'send' });
        }
      } catch (e) {
        // An error in our own scoping/enforce logic must not leak the body: once
        // committed we fail closed; if we never entered scope, pass through.
        if (committed) {
          action = 'block';
          blockReason = 'internal-error';
          say('warn', 'internal-error', { action: 'block', detail: clip(e && e.message) });
        } else {
          say('debug', 'internal-error-out-of-scope', { action: 'send', detail: clip(e && e.message) });
        }
      }
      try {
        if (action === 'block') {
          // `shape.bytes` merged in for the same reason `reporter` merges it:
          // the thrown sentence and the logged one must be the same sentence.
          throw new TypeError(blockMessage(blockReason, { bytes: shape.bytes, ...blockFields }));
        }
        if (requeryUrl) {
          // A prompt carried in the URL (Google AI Mode): the same red→green,
          // diffing the URL as sent against the guard's rewrite.
          const sent = frozen.url ? frozen.url.href : '';
          if (sent) {
            await showRedactionSwap(TextEnc(textEncoder, sent), TextEnc(textEncoder, requeryUrl.href), heldAt);
          }
          return releaseFetchAt(frozen, requeryUrl);
        }
        if (action === 'redact') {
          await showRedactionSwap(screenedBytes, rebuilt.body, heldAt, screenedSwaps);
          return releaseFetch(frozen, rebuilt.body, rebuilt.contentType);
        }
        // A screened allow is re-issued from the snapshot, not from `arguments`.
        // Calls that waited only for configuration also use the snapshot: an
        // initially bodyless call must not gain an unscreened body in that wait.
        if (approved) return releaseFetch(frozen, approved.body, approved.contentType);
        return releaseFrozenFetch(frozen);
      } finally {
        if (screening) markAiPageSoon();
      }
    };
  }

  // ── XMLHttpRequest hook ─────────────────────────────────────────────────
  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const origOpen = XHR.prototype.open;
    const origSetHeader = XHR.prototype.setRequestHeader;
    const origSend = XHR.prototype.send;
    const origAbort = typeof XHR.prototype.abort === 'function' ? XHR.prototype.abort : null;

    XHR.prototype.open = function (method, url) {
      // Fewer than two arguments: the browser's own TypeError, nothing to record.
      if (arguments.length < 2) return reflectApply(origOpen, this, arguments);
      // Every argument converted ONCE, here, and the converted values are what
      // the browser's open() is handed (R15-1). The page's `url` used to be
      // read twice: as `url.url` for the decision and with `toString()` by the
      // browser, so `{ url: <Sonomos>, toString() { return <anywhere> } }` was
      // screened as one and sent to the other. A conversion that throws
      // throws to the page, as the native open() would, and opens nothing.
      const verb = String(method);
      const target = String(url);
      // Only the async flag's truthiness counts, as for the native open():
      // `open(m, u, undefined)` is a SYNCHRONOUS request. (This used to test
      // `=== false`, so `0`, `null` or `undefined` were held as async while the
      // browser ran them synchronously.)
      const isAsync = arguments.length > 2 ? !!arguments[2] : true;
      const credential = (v) => (v == null ? v : String(v));
      const args = [verb, target];
      if (arguments.length > 2) ArrPush(args, isAsync);
      if (arguments.length > 3) ArrPush(args, credential(arguments[3]));
      if (arguments.length > 4) ArrPush(args, credential(arguments[4]));
      // A refused XHR is not necessarily a dead one. `open()` on a used object
      // is precisely how a page RESTARTS an XHR — jQuery-era wrappers and retry
      // loops do it routinely — and blockXhr leaves own properties behind: a
      // non-writable `readyState` of 4 shadowing the prototype accessor, plus
      // the four `sonomos*` reason fields.
      //
      // Reused, that object lies twice. It reports DONE while the real request
      // sits at OPENED, so a page waiting on `readyState === 4` sees completion
      // that has not happened and reads the next LEGITIMATE response as empty;
      // and it still carries our reason for a request we never refused, so a
      // support engineer reading the object is told about the wrong send.
      //
      // Cleared here rather than in blockXhr on purpose: the reason properties
      // must outlive the events — that is their entire job, since an XHR has no
      // other channel that survives a dispatch — and `open()` is the exact
      // moment the object stops describing the refused request and starts
      // describing a new one. Before origOpen, so nothing observes the stale
      // pair even briefly.
      for (let _i29 = 0, _a29 = BLOCK_PROPS; _i29 < _a29.length; _i29++) { const prop = _a29[_i29];
        try { delete this[prop]; } catch { /* non-configurable — nothing we can undo */ }
       }
      let routed = null;
      try {
        // A FRESH state object every time, and its identity is this request's
        // generation — the thing a deferred branch checks to find out whether
        // the object it is holding still describes the request it screened. See
        // the `abandoned` guard in `send`.
        //
        // Only a synchronous XHR cannot be deferred (see send), and it is
        // therefore refused when it carries a body in scope.
        routed = resolveUrl(target);
        // The browser opens the absolute URL that was scoped (see resolveUrl).
        if (routed) args[1] = routed.href;
        const kept = routed ? rec(routed) : null;
        if (!dataSharingAllowed && kept) {
          // Classification needs protocol/host/path, never query credentials
          // or URL userinfo for a request we cannot screen without consent.
          kept.search = ''; kept.hash = ''; kept.username = ''; kept.password = '';
        }
        weakSet(xhrStates, this, { method: verb, url: kept, headers: objectCreate(null), consentMissing: !dataSharingAllowed, consentGeneration: dataConsentGeneration, async: isAsync });
      } catch { /* ignore */ }
      return reflectApply(origOpen, this, args);
    };

    XHR.prototype.setRequestHeader = function (name, value) {
      let s = null;
      try { s = weakGet(xhrStates, this); } catch { /* ignore */ }
      // While we hold the request, the page's own send() has happened as far as
      // the page is concerned, and XHR §3.5.2 makes a header set with the
      // send() flag set an InvalidStateError. Native behaviour and the honest
      // answer are the same one here: this header was not part of what we
      // captured, and quietly appending it would put an unscreened header on a
      // request that has already been screened.
      if (s && s.held === true) throw invalidState('setRequestHeader');
      if (arguments.length < 2) return reflectApply(origSetHeader, this, arguments);
      // Name and value converted ONCE; the strings are both what is recorded
      // for screening and what the browser is handed (R15-1). The browser used
      // to convert the page's value a second time, so an object whose
      // `toString` answered "clean" then "BLOCKME" was screened clean and sent
      // dirty. The browser's own checks run first: a header it refuses is
      // never recorded.
      const n = String(name);
      const v = String(value);
      const result = reflectApply(origSetHeader, this, [n, v]);
      try {
        if (s) {
          if (dataSharingAllowed && !s.consentMissing && s.consentGeneration === dataConsentGeneration) {
            const key = StrLower(n);
            // Repeated names are comma-joined, as the browser joins them.
            s.headers[key] = ownProp(s.headers, key) ? `${s.headers[key]}, ${v}` : v;
          } else markUploadHeader(s.headers, n);
        }
      } catch { /* ignore */ }
      return result;
    };

    // ── abort ───────────────────────────────────────────────────────────────
    //
    // The one page-facing XHR call that had no wrapper, and it needed one for a
    // reason that is not cosmetic: while we hold a request, `abort()` is a
    // no-op at both ends. The real one fires nothing (our `send()` wrapper never
    // forwarded the page's send, so the send flag is unset) and it does not stop
    // us — the deferred branch went on to forward the request moments later.
    // Together those are the worst pairing available here: the user pressed
    // stop, the page reported nothing, and the prompt was sent anyway.
    //
    // So the flag is recorded before delegating — the deferred branch re-reads
    // it after every `await` and declines to send — and, when the request was
    // still ours, the completion the page is owed is raised here, because the
    // real `abort()` cannot raise it.
    //
    // Nothing about an ordinary abort changes: an XHR we never held, or one we
    // have already forwarded, is delegated untouched and answered by the browser
    // exactly as before.
    if (origAbort) {
      XHR.prototype.abort = function () {
        let held = false;
        try {
          const s = weakGet(xhrStates, this);
          if (s) { held = s.held === true; s.aborted = true; s.held = false; }
        } catch { /* ignore */ }
        const result = reflectApply(origAbort, this, arguments);
        if (held) abortHeldXhr(this);
        return result;
      };
    }

    // `withCredentials` decides whether cookies ride the request. The browser
    // refuses a change once send() has been called (XHR §3.5.4,
    // InvalidStateError); while we hold a request the browser's send() has not
    // run yet, so without this the page could change it during the hold and
    // send with credentials it did not have when it called send(). The native
    // rule, applied to the held window.
    try {
      const wc = ObjDescriptor(XHR.prototype, 'withCredentials');
      if (wc && typeof wc.set === 'function' && typeof wc.get === 'function' && wc.configurable) {
        const origWcSet = wc.set;
        ObjDefine(XHR.prototype, 'withCredentials', {
          get: wc.get,
          set: function withCredentials(v) {
            let st = null;
            try { st = weakGet(xhrStates, this); } catch { /* ignore */ }
            if (st && st.held === true) throw invalidState('withCredentials');
            return reflectApply(origWcSet, this, [v]);
          },
          enumerable: wc.enumerable,
          configurable: true
        });
      }
    } catch { /* not redefinable here — the request itself is still screened */ }

    // Re-issue a held XHR with the screener's rebuilt body BYTES. XHR headers are
    // append-only (a second setRequestHeader comma-joins), so the rebuilt
    // Content-Type can only be applied when the page never set one (the
    // FormData case — the fresh boundary must match the bytes). A page-set
    // Content-Type that matches the rebuilt one needs no touch; one that
    // *differs* can't be overridden without corrupting the header → fail
    // closed.
    function resendXhr(xhr, pageCt, rebuilt, say, reason, extra) {
      // Every branch below either forwards or refuses, so the request stops
      // being ours here. (blockXhr does this too; doing it once up front covers
      // the origSend arms as well.)
      releaseXhr(xhr);
      const rebuiltCt = mediaType(rebuilt.contentType);
      const level = levelFor('redact', reason);
      if (!rebuilt.contentType || rebuilt.contentType === pageCt) {
        say(level, reason, { action: 'redact', ...extra });
        reflectApply(origSend, xhr, [rebuilt.body]);
      } else if (!pageCt) {
        try {
          reflectApply(origSetHeader, xhr, ['Content-Type', rebuilt.contentType]);
        } catch {
          say('warn', 'redact-ct-set-failed', { action: 'block', rebuiltCt });
          blockXhr(xhr, 'redact-ct-set-failed');
          return;
        }
        say(level, reason, { action: 'redact', ...extra, rebuiltCt });
        reflectApply(origSend, xhr, [rebuilt.body]);
      } else {
        say('warn', 'redact-ct-conflict', {
          action: 'block',
          pageCt: mediaType(pageCt),
          rebuiltCt,
          // Same media type but different parameters — i.e. the screener minted a
          // fresh multipart boundary the page-set header can no longer name —
          // is the usual shape of this conflict. Worth calling out: it points
          // at the boundary, not at a genuine type disagreement.
          paramsDifferOnly: mediaType(pageCt) === rebuiltCt
        });
        blockXhr(xhr, 'redact-ct-conflict');
      }
    }

    // Release an allowed XHR with exactly what was screened (R15-1). A string
    // body is a primitive and goes as it is: its UTF-8 bytes are the bytes that
    // were screened, and the browser's own charset handling still applies.
    // Every other body goes as the screened BYTES. Its Content-Type is the one
    // the page set, or, when it set none, the one the screened serialization
    // carried (a Blob's type, the form-encoded type, a multipart boundary that
    // must match these bytes), set the way resendXhr sets a rebuilt one.
    function sendScreenedXhr(xhr, frozen, cap, pageCt, say, reason, fields) {
      releaseXhr(xhr);
      if (typeof frozen === 'string') {
        say(levelFor('send', reason), reason, { action: 'send', ...fields });
        reflectApply(origSend, xhr, [frozen]);
        return;
      }
      if (!pageCt && cap.effectiveCt) {
        try {
          reflectApply(origSetHeader, xhr, ['Content-Type', cap.effectiveCt]);
        } catch {
          say('warn', 'redact-ct-set-failed', { action: 'block', ...fields });
          blockXhr(xhr, 'redact-ct-set-failed');
          return;
        }
      }
      say(levelFor('send', reason), reason, { action: 'send', ...fields });
      reflectApply(origSend, xhr, [cap.bytes]);
    }

    XHR.prototype.send = function (body) {
      let s = null;
      try { s = weakGet(xhrStates, this); } catch { /* ignore */ }
      // A second send() on a request we are still holding. XHR §3.5.6 throws
      // InvalidStateError when the send() flag is set, and that is exactly the
      // state the page is in: it called send(), we took the request, and it has
      // not been answered yet. Letting the second one through would start a
      // second screening round trip against the same object, after which
      // whichever verdict landed last would answer for a request it never saw.
      if (s && s.held === true) throw invalidState('send');
      if (lockeNotSetUp) return reflectApply(origSend, this, arguments);
      // The body, converted and copied ONCE (R15-1): see `freezeBody`. Every
      // branch below decides on THIS value and hands the browser this value or
      // the bytes screened from it, never the page's argument, whose
      // `toString` could answer differently the second time. A copy, not the
      // page's object, even on the branches that send at once: a diagnostic
      // line runs before the send, and a page can hook the console.
      const b = freezeBody(body, true);
      // Same two-step scope as the fetch hook, in the same order: the
      // cross-origin object-write test first, ordinary capture for everything
      // it declines. `body` is not consulted here — the bodyless case is
      // answered below, before scope is used.
      let scope = null;
      try {
        if (s && s.url) {
          scope = isUploadScope(s.url, s.method, () => s.headers, () => b != null && b !== '',
            () => b)
            ? SCOPE.UPLOAD
            : isScreenedUrl(s.url) ? SCOPE.AI : null;
        }
      } catch { /* ignore */ }

      const shape = newShape('xhr');
      try {
        fillUrl(shape, s && s.url);
        if (scope === SCOPE.UPLOAD) markUpload(shape);
        if (s) {
          shape.method = StrUpper(String(s.method || 'GET'));
          shape.ct = mediaType(s.headers && s.headers['content-type']);
        }
      } catch { /* diagnostics must never be the thing that throws */ }
      const say = reporter(shape, Date.now());

      if (b == null || b === '') { // nothing to scan → untouched
        say('debug', 'no-body', { action: 'send' });
        return reflectApply(origSend, this, [b]);
      }
      // A bodied send whose target we could not record or resolve — open()
      // never ran through our wrapper, or the URL would not parse. Every page
      // is in scope, so that is a "couldn't check" state, not out-of-scope
      // traffic: fail closed, exactly as the fetch hook does.
      if (!s || !s.url) {
        say('warn', 'scope-unresolvable', { action: 'block' });
        blockXhr(this, 'scope-unresolvable');
        return;
      }
      if (!scope) { // a host the user switched off, or not http(s) → untouched
        say('debug', 'not-in-scope', { action: 'send' });
        return reflectApply(origSend, this, [b]);
      }

      // Two refusals that only the old scope (a capture path) earns. Without
      // consent, and for a synchronous XHR that cannot be held, the request
      // cannot reach the classifier — so a catalog_host / open_web send is
      // released untouched, as it was before the discovery gate, rather than
      // breaking every site that still uses either. Same rule as the fetch
      // hook's consent path and the beacon.
      const capturePath = coverageFor(s.url, scope) === COVERAGE.CAPTURE_PATH;
      const consentMissing = !dataSharingAllowed || s.consentMissing ||
        s.consentGeneration !== dataConsentGeneration;
      if ((consentMissing || !s.async) && !capturePath) {
        say('debug', 'not-in-scope', { action: 'send' });
        return reflectApply(origSend, this, [b]);
      }
      if (consentMissing) {
        blockXhr(this, 'data-consent-required');
        return;
      }

      // In scope with a body: hold it. A sync XHR can't be deferred → fail
      // closed before we spend anything on capture.
      const xhr = this;
      if (!s.async) {
        // Cannot be held or read, so cannot be proven file-free: refused even
        // in the fail-open window, under its own reason there (zh#370).
        const syncReason = failOpenActive() ? FILE_HELD : 'uncapturable-sync-xhr';
        say('warn', syncReason, { action: 'block', ...(syncReason !== 'uncapturable-sync-xhr' ? { cause: 'uncapturable-sync-xhr' } : {}) });
        blockXhr(xhr, syncReason);
        return;
      }

      // The body was frozen at the top of send(), which is where XHR §3.5.6
      // extracts it. Both what we screen and what we release are that copy.
      // The page keeps its own object and may do as it likes with it; nothing
      // it does can reach the request any more.
      const frozen = b;

      // From here the request is ours until one of the branches below forwards
      // or refuses it. See `releaseXhr` for what this window means.
      try { s.held = true; } catch { /* ignore */ }

      // Has this request stopped being ours? Re-asked after every await and in
      // the catch, because each of those is a place the page can take the
      // object back.
      //
      // TWO WAYS, and they are not the same event.
      //
      // `abort()` CANCELS this request. The page has already been answered by
      // the abort wrapper, so neither sending nor refusing is ours to do —
      // raising a Locke block on top would put our refusal in the log for
      // something the user did.
      //
      // `open()` REPLACES it. Reusing one XHR object is ordinary — retry loops
      // and jQuery-era wrappers do it routinely — and the open wrapper hands
      // the successor a fresh state object, so `s` is then the PREVIOUS
      // request's. Answering with it answers the wrong send, in both
      // directions: a stale allow releases the successor's body without the
      // verdict the successor is still waiting for, and a stale block aborts a
      // request nobody has screened yet. Identity of the state object is that
      // generation, and comparing it is the whole check.
      //
      // Dropping the stale branch silently is what the object already promises:
      // XHR §3.5.1 has open() terminate the fetch it replaces and fire nothing
      // for it.
      const superseded = () => {
        try { return weakGet(xhrStates, xhr) !== s; } catch { return true; }
      };
      const abandoned = () => {
        if (superseded()) {
          say('debug', 'superseded-while-held', { action: 'drop' });
          return true;
        }
        // Aborted before consent: a request the user cancelled gets no Locke refusal.
        if (s.aborted === true) {
          say('debug', 'aborted-while-held', { action: 'drop' });
          return true;
        }
        if (!dataSharingAllowed || s.consentGeneration !== dataConsentGeneration) {
          blockXhr(xhr, 'data-consent-required');
          return true;
        }
        return false;
      };

      const heldAt = perfNow();
      (async () => {
      let screening = false; // a body went to screening: mark the page afterwards
      try {
        // The same page-start race the fetch hook handles: the disable set
        // had not arrived when send() ran. It can
        // only be asked here, after the synchronous branches above — a sync
        // XHR cannot be deferred at all and is already refused, and an
        // out-of-scope or bodyless send has already gone out untouched, so
        // neither ever waits.
        // Every scope waits, not just AI: until the first config lands consent
        // is only a default (see the fetch hook). `abandoned()` re-reads it.
        if (!configArrived) {
          await waitForFirstConfig();
          // Consent turned out to be missing while we waited: treat the request
          // exactly as send() does when it is missing up front (and as the fetch
          // hook does) — only a capture path is refused, everything else is
          // released untouched. Without this a plain site's XHR sent before the
          // first config was blocked on a copy that needs consent, while the
          // same request after the config went through.
          //
          // ORDER MATTERS: a request the page replaced (open() again on the same
          // object) or cancelled is not ours to release or refuse, and `s.url`
          // here is the OLD request's. Only a request that is still this one
          // may take this release path; anything else is dropped silently
          // before any release decision, never sent to whatever the object now
          // points at.
          if (superseded()) {
            say('debug', 'superseded-while-held', { action: 'drop' });
            return;
          }
          if (s.aborted === true) {
            say('debug', 'aborted-while-held', { action: 'drop' });
            return;
          }
          if ((!dataSharingAllowed || s.consentGeneration !== dataConsentGeneration) &&
              coverageFor(s.url, scope) !== COVERAGE.CAPTURE_PATH) {
            say('debug', 'not-in-scope', { action: 'send' });
            releaseXhr(xhr);
            reflectApply(origSend, xhr, [frozen]);
            return;
          }
          if (abandoned()) return;
          if (scope === SCOPE.AI && !isScreenedHost(s.url.hostname)) { // switched off or policy-excluded after all
            say('debug', 'not-in-scope', { action: 'send' });
            releaseXhr(xhr);
            reflectApply(origSend, xhr, [frozen]);
            return;
          }
        }
        const cap = await pin(captureBodyBytes(frozen));
        if (abandoned()) return;
        if (!cap.hadBody) { // empty after all → untouched
          say('debug', 'no-body', { action: 'send' });
          releaseXhr(xhr);
          reflectApply(origSend, xhr, [frozen]);
          return;
        }
        if (cap.bytes == null) { // uncapturable → fail closed (fail-open holds it too, zh#370)
          const why = uncapturableReason(cap);
          sayUncapturable(say, cap, why);
          blockXhr(xhr, why, { bytes: cap.byteLength ?? null });
          return;
        }
        shape.bytes = TaByteLength(cap.bytes);
        if (!shape.ct) shape.ct = mediaType(cap.effectiveCt);
        // A signed upload form is screened without its signing fields; an
        // allow still sends the page's own (frozen) form.
        const unsigned = scope === SCOPE.UPLOAD ? unsignedFormCopy(frozen) : null;
        const screen = unsigned ? await pin(captureBodyBytes(unsigned)) : cap;
        screening = true;
        if (abandoned()) return;
        if (screen.bytes == null) throw new Error('signed form copy was not capturable');
        const raw = synthesizeRequest(s.method, s.url, s.headers, screen.effectiveCt, screen.bytes,
          scope === SCOPE.UPLOAD);
        const res = await enforce(b64FromBytes(raw), providerFor(s.url, scope), s.consentGeneration,
          coverageFor(s.url, scope));
        if (abandoned()) return;
        const d = decide(res, coverageFor(s.url, scope), scope, s.url, scope !== SCOPE.UPLOAD && releasableUnderFailOpen(raw));
        const veto = (d.action === 'redact' && scope === SCOPE.UPLOAD)
          ? uploadRedactVeto(d.reason, s.headers, unsigned != null) : null;
        if (veto) {
          say('warn', veto, { action: 'block', ...d.fields });
          blockXhr(xhr, veto, { bytes: shape.bytes, ...d.fields });
        } else if (d.action === 'send') {
          // The screened bytes themselves (R15-1), under the Content-Type they
          // were screened with; see `sendScreenedXhr`.
          sendScreenedXhr(xhr, frozen, cap, s.headers['content-type'] || null, say, d.reason, d.fields);
        } else if (d.action === 'redact') {
          const built = rebuildFrom(res.verdict.receipt.requestB64);
          if (!built.rebuilt) { // malformed rebuild → fail closed
            say('warn', built.reason, { action: 'block', ...d.fields });
            blockXhr(xhr, built.reason, { bytes: shape.bytes, ...d.fields });
            return;
          }
          await showRedactionSwap(screen.bytes, built.rebuilt.body, heldAt, swapsOf(res.verdict.receipt));
          if (abandoned()) return;
          resendXhr(xhr, s.headers['content-type'] || null, built.rebuilt, say, d.reason, {
            ...d.fields,
            rebuiltBytes: TaByteLength(built.rebuilt.body)
          });
        } else {
          say('warn', d.reason, { action: 'block', ...d.fields });
          blockXhr(xhr, d.reason, { bytes: shape.bytes, ...d.fields });
        }
      } catch (e) {
        // Even our own failure must not answer for a request that stopped being
        // ours: blocking here would abort a successor the page has already
        // opened, or stamp a Locke refusal on a send the user cancelled.
        if (abandoned()) return;
        say('warn', 'internal-error', { action: 'block', detail: clip(e && e.message) });
        blockXhr(xhr, 'internal-error');
      } finally {
        if (screening) markAiPageSoon();
      }
      })();
    };
  }

  // ── navigator.sendBeacon hook ───────────────────────────────────────────
  //
  // A beacon cannot be held. `sendBeacon` answers true/false synchronously and
  // the browser then sends it on its own schedule — there is no point at which
  // a verdict could be applied, and no way to substitute a rebuilt body. That
  // makes an in-scope beacon carrying data exactly the synchronous-XHR case:
  // in scope, unholdable, therefore unscreenable. It gets the same answer —
  // refuse it.
  //
  // `false` is the API's own "the user agent could not queue this transfer",
  // which every caller already has to handle, and the return value is the only
  // signal the API has. The alternative is a body reaching an AI surface with
  // no screening at all, which is the thing this file exists to prevent.
  //
  // ONLY ON A CAPTURE PATH (isCapturePathUrl). Every other request is held and
  // handed to the guard's classifier, but a beacon cannot be held, so it
  // cannot be classified either — and refusing every data-bearing beacon on
  // every site would break analytics and unload-saves across the whole web.
  // So a beacon to any other site is a residual (HONEST.md), as it always was.
  //
  // RE-SENT, NOT REFUSED, off the capture paths of a screened AI host. Those
  // used to be let through unread, and Perplexity copies the typed prompt into
  // a beacon to `/rest/event/analytics`: the chat left masked and the copy left
  // readable (seen 2026-12-31). Refusing them all would drop every telemetry
  // beacon an AI page sends, so the data goes out through this file's own
  // `fetch` hook instead, which holds it, screens it and sends the masked body.
  // The page gets `true`, the API's "queued", because the answer is not known
  // yet. The cost: a beacon fired as the page closes can be lost, because the
  // page that would send it is gone before the verdict. Lost, never readable.
  //
  // Bodyless beacons (a bare ping) are delegated untouched —
  // the hard rule about out-of-scope traffic applies here as everywhere. A beacon is always a POST
  // and cannot carry a request header, so it can never be a DECLARED object
  // write, and refusing every beacon would refuse the ordinary third-party
  // telemetry every AI page sends. The one upload shape a beacon CAN carry is a
  // file in its data (a File, or a FormData holding one); since 2026-10-06 that
  // is refused on an AI surface, wherever it is aimed, by the same body test
  // the fetch and XHR hooks use.
  const beaconOwner =
    (typeof Navigator !== 'undefined' && Navigator.prototype &&
      typeof Navigator.prototype.sendBeacon === 'function') ? Navigator.prototype
      : (typeof navigator !== 'undefined' && navigator &&
        typeof navigator.sendBeacon === 'function') ? navigator
        : null;
  if (beaconOwner) {
    const origSendBeacon = beaconOwner.sendBeacon;
    // The hook installed above, kept now: a page that replaces `window.fetch`
    // later does not get these. Null when it could not be installed.
    const screenedFetch = typeof origFetch === 'function' && window.fetch !== origFetch ? window.fetch : null;
    // What a beacon is on the wire: a credentialed POST nobody reads the answer
    // to. Across origins, `no-cors` for the three form types, as a beacon does;
    // any other type needs `cors`, or the browser drops its Content-Type.
    const sendBeaconScreened = async (href, payload, target) => {
      try {
        const init = { method: 'POST', body: payload, credentials: 'include' };
        if (target.origin !== location.origin) {
          let type = '';
          if (typeof Blob === 'function' && payload instanceof Blob) type = StrLower(String(payload.type));
          init.mode = type === '' || /^(?:text\/plain|application\/x-www-form-urlencoded|multipart\/form-data)\b/.test(type)
            ? 'no-cors' : 'cors';
        }
        // `keepalive` lets the released request outlive the page, and the
        // browser refuses it above 64 KB. Above a safe size it goes without.
        const size = typeof payload === 'string' ? payload.length * 3
          : (payload.size ?? payload.byteLength ?? Infinity);
        if (size <= 48 * 1024) init.keepalive = true;
        await reflectApply(screenedFetch, window, [href, init]);
      } catch { /* blocked or failed: the fetch hook has said why, and a beacon has no reader */ }
    };
    try {
      beaconOwner.sendBeacon = function (url, data) {
        if (lockeNotSetUp || arguments.length === 0) return reflectApply(origSendBeacon, this, arguments);
        // The URL and the data, each converted ONCE (R15-1). The decision below
        // is made on these values and the browser is handed these values (the
        // URL as the absolute one it was scoped as), never the page's
        // arguments, whose `toString` could answer differently the second time.
        const urlText = String(url);
        // A copy (see `freezeBody`): a diagnostic line runs between the
        // decision and the send, and a page can hook the console.
        const payload = arguments.length > 1 ? freezeBody(data, false) : undefined;
        const shape = newShape('beacon');
        shape.method = 'POST'; // sendBeacon is always a POST
        let target = null;
        try {
          target = resolveUrl(urlText);
          fillUrl(shape, target);
        } catch { /* diagnostics must never be the thing that throws */ }
        const args = [target ? target.href : urlText];
        if (arguments.length > 1) ArrPush(args, payload);
        const say = reporter(shape, Date.now());
        const hasData = payload != null && payload !== '';
        if (hasData) {
          let inScope = false;
          // isCapturePathUrl (catalog surface + capture-path), not
          // isScreenedUrl: a beacon cannot be held, so it cannot be
          // classified either, and refusing every data-bearing beacon on every
          // site would break the web. Not isAiHost either:
          // a surface the user switched off in the desktop app is out of
          // scope, and a beacon is not the one request type that ignores
          // their setting — nor the one that ignores a host's capture-path
          // allow-list (chatgpt.com telemetry beacons must not be refused
          // just for being beacons). Reading the catalog
          // directly here meant a disabled host still had every beacon
          // refused — enforcement the user had explicitly turned off, on the
          // one transport that cannot be released later.
          //
          // No config wait, deliberately, and for the same reason the fetch
          // and XHR hooks do not take one on their synchronous branches:
          // `sendBeacon` answers synchronously, so there is nothing to wait
          // WITH. During the page-start quarter-second the disable set may not
          // have landed yet and this reads as in scope — fail-closed, exactly
          // as before, and the window is the one it always was.
          inScope = isCapturePathUrl(target);
          if (inScope) {
            // Cannot be held or read, so cannot be proven file-free: refused
            // even in the fail-open window, under its own reason there (zh#370).
            const bReason = failOpenActive() ? FILE_HELD : 'uncapturable-beacon';
            say('warn', bReason, { action: 'block', ...(bReason !== 'uncapturable-beacon' ? { cause: 'uncapturable-beacon' } : {}) });
            return false;
          }
          // A beacon whose data is a user's FILE (a File, or a FormData
          // carrying one) is an upload on the one transport that cannot be
          // held, wherever it is aimed: a screened catalog host off its
          // capture paths, or cross-origin from an AI surface (isUploadScope).
          // Telemetry beacons carry strings and JSON/text Blobs, which
          // bodyCarriesFile leaves alone.
          if (target && ((isScreenedUrl(target) && bodyCarriesFile(payload)) ||
              isUploadScope(target, 'POST', () => ({}), () => true, () => payload))) {
            markUpload(shape);
            say('warn', 'uncapturable-beacon', { action: 'block' });
            return false;
          }
          if (!target && pageIsAiSurface()) {
            // Same rule as fetch/XHR, on the pages this hook still acts on: a
            // bodied request we cannot even address is a "couldn't check"
            // state.
            say('warn', 'scope-unresolvable', { action: 'block' });
            return false;
          }
          // Without data-sharing consent nothing off a capture path is relayed,
          // here as in the fetch hook: it is sent as it is.
          if (screenedFetch && dataSharingAllowed && isOffPathAiUrl(target)) {
            say('debug', 'beacon-rescreened', { action: 'hold' });
            sendBeaconScreened(args[0], payload, target);
            return true;
          }
        }
        say('debug', hasData ? 'not-in-scope' : 'no-body', { action: 'send' });
        return reflectApply(origSendBeacon, this, args);
      };
    } catch { /* sendBeacon not writable here — nothing to install */ }
  }

  // ── fetchLater() hook (the Deferred Fetch API) ──────────────────────────
  //
  // `fetchLater()` queues a request the page does not have to stay alive for:
  // the browser sends it on its own schedule — after `activateAfter`, or when
  // the document is discarded — and throws the response away. It answers
  // synchronously with a `FetchLaterResult` whose only property is `activated`.
  // So there is no point at which a verdict could be applied, and no way to
  // substitute a rebuilt body.
  //
  // That is `navigator.sendBeacon`'s situation exactly, one API later: in
  // scope, unholdable, therefore unscreenable. It gets the same answer —
  // refuse it. A transport we cannot hold is the one case where "we did not
  // look" and "it left anyway" would be the same event, which is precisely
  // what this file exists to prevent.
  //
  // WE REFUSE BY THROWING, where the beacon returns `false`, because each
  // API's own callers are already written for its own failure signal.
  // `fetchLater` throws for a `ReadableStream` body, an untrustworthy url and
  // an exceeded quota, so a `TypeError` carrying our reason is a shape callers
  // handle — and it is what the `fetch` hook does. A silent drop is the one
  // answer that would be unacceptable.
  //
  // SCOPE IS THE FULL TWO-PART SCOPE HERE, unlike the beacon's. A beacon is
  // always a POST and cannot carry a request header, so it can never be a
  // delegated object write, and applying the upload scope there would have
  // refused the ordinary third-party telemetry every AI page sends.
  // `fetchLater` takes the same `input`/`init` as `fetch`: it can be a `PUT`
  // and it can carry the headers by which a page declares an object write. So
  // isUploadScope is meaningful, and its deliberately narrow predicate still
  // leaves telemetry POSTs alone.
  //
  // Bodyless deferred fetches, and ones aimed anywhere else, are delegated
  // untouched — the hard rule about out-of-scope traffic applies here as
  // everywhere.
  const origFetchLater = typeof globalThis.fetchLater === 'function' ? globalThis.fetchLater : null;
  if (origFetchLater) {
    try {
      window.fetchLater = function (input, init) {
        if (lockeNotSetUp) return reflectApply(origFetchLater, this, arguments);
        const shape = newShape('fetch-later');
        // One snapshot (R15-1), in the two steps `lightFetchCall` describes:
        // the first look may only refuse; a call that is not refused is
        // decided again on the shim's own copy of its headers and body, and
        // that copy is what the browser is handed. A conversion the page's
        // values make throw is thrown to the page, as the native call would.
        const light = lightFetchCall(input, init, FETCH_LATER_MEMBERS);
        const judge = (f) => {
          fillUrl(shape, f.url);
          shape.method = StrUpper(f.method);
          if (!f.hasBody) return null;
          // isCapturePathUrl — same rule as the beacon hook above, one API
          // later: unholdable, so unclassifiable, so refused only where the
          // catalog already says a prompt travels.
          if (isCapturePathUrl(f.url)) {
            shape.scope = SCOPE.AI;
            return 'uncapturable-deferred-fetch';
          }
          if (f.url && isUploadScope(f.url, f.method, () => f.markers, () => true, () => f.body)) {
            markUpload(shape);
            return 'uncapturable-deferred-fetch';
          }
          // Same rule as the beacon: on a catalog surface, a bodied request we
          // cannot even address is a "couldn't check" state.
          if (!f.url && pageIsAiSurface()) return 'scope-unresolvable';
          return null;
        };
        let refuse = null;
        let scopingError = null;
        try {
          refuse = judge(lightFacts(light.info, light.init, light.isRequest,
            ownProp(light.init, 'headers') ? light.init.headers : undefined, null));
        } catch (e) { scopingError = e; }
        let call = null;
        if (!refuse) {
          call = completeLight(light, true);
          try { refuse = judge(call.facts); } catch (e) { scopingError = e; }
        }
        const say = reporter(shape, Date.now());
        if (refuse) {
          // A deferred fetch cannot be held or read, so it cannot be proven
          // file-free: refused even in the fail-open window (zh#370).
          const dReason = refuse === 'uncapturable-deferred-fetch' && failOpenActive() ? FILE_HELD : refuse;
          say('warn', dReason, { action: 'block', ...(dReason !== refuse ? { cause: refuse } : {}) });
          throw new TypeError(blockMessage(dReason, null));
        }
        // Our own scoping threw: we never held anything, so this follows the
        // fetch hook's uncommitted branch and sends, but the snapshot, never
        // the page's arguments.
        if (scopingError) say('debug', 'internal-error-out-of-scope', { action: 'send', detail: clip(scopingError && scopingError.message) });
        else say('debug', 'not-in-scope', { action: 'send' });
        return reflectApply(origFetchLater, this, call.args);
      };
    } catch { /* fetchLater not writable here — nothing to install */ }
  }

  // ── pages that encrypt their own requests ───────────────────────────────
  //
  // Muse (catalog `web_screening: "sealed"`) runs its whole API over one
  // WebSocket and encrypts every frame in the page (Noise, AES-GCM through
  // WebCrypto), so the fetch and WebSocket hooks see only ciphertext. The one
  // place its requests can be read is the page's own `crypto.subtle.encrypt`
  // call. On a sealed page that call is held: a request the catalog's
  // capture path names goes to the guard as an ordinary POST to the page's
  // host, and the page then encrypts the answer. Everything else in the
  // channel (history, settings, uploads) is encrypted as the page wrote it.
  //
  // THE FRAME, protobuf (public client code: nikships/muse-cli PROTOCOL.md,
  // gpt4free Muse.py). Field numbers in brackets:
  //   transport { chunk id [1], index [2], total [3], payload [4] }
  //     payload = service { service [1], frame [2] }
  //       frame = { stream id [1], request [2] }
  //         request = { verb [1], path [2], header [3]*, body [4], end [5] }
  //
  // FAIL CLOSED, three ways. A refused request is sent with an EMPTY body, so
  // Muse answers it with an error and the channel stays usable. A named
  // request this cannot read (the frame changed shape, or was split because it
  // is over 64 KB) is refused by failing the encryption. And a large frame on
  // the encrypted channel that did not come out of this hook is refused in the
  // WebSocket hook below: Muse would have moved its encryption out of reach.
  //
  // ORDER. The receiver decrypts frames strictly in order, so calls on one key
  // finish in the order they were made, however long one is held.
  const SEALED_PAGE = ArrSome(CATALOG.sealedHosts, (h) => PAGE_HOST === h || StrEndsWith(PAGE_HOST, `.${h}`));
  const SEALED_CHANNEL = /\/noise$/;
  // Above the handshake's own messages, which this hook need not have seen.
  const SEALED_FRAME_MIN = 256;
  const SEALED_TAGS_KEPT = 512;
  const sealedTags = [];

  // The last 16 bytes of a sealed frame: AES-GCM's tag, unique per frame.
  function sealedTagOf(bytes) {
    let tag = '';
    const size = TaByteLength(bytes);
    for (let i = MathMax(0, size - 16); i < size; i++) tag += `${bytes[i]}.`;
    return tag;
  }

  function isSealedFrame(url, snap) {
    return SEALED_PAGE && snap.bytes !== null && snap.text === null && snap.size > 16 &&
      ReTest(SEALED_CHANNEL, url.pathname) && Includes(sealedTags, sealedTagOf(snap.bytes));
  }

  function isUnseenSealedFrame(url, snap) {
    return SEALED_PAGE && snap.text === null && snap.size >= SEALED_FRAME_MIN &&
      isScreenedHost(PAGE_HOST) && ReTest(SEALED_CHANNEL, url.pathname) && !isSealedFrame(url, snap);
  }

  // One protobuf message in b[from, to), as a list of fields, or null when it
  // is not one. `at` is the field's first byte, `len` its length prefix (wire
  // type 2), [from, to) its value.
  function pbFields(b, from, to) {
    const out = [];
    let i = from;
    const varint = () => {
      let v = 0;
      for (let n = 0, scale = 1; n < 10 && i < to; n++, scale *= 128) {
        const byte = b[i++];
        v += (byte & 127) * scale;
        if (byte < 128) return v;
      }
      return -1;
    };
    while (i < to) {
      const at = i;
      const key = varint();
      if (key < 8) return null;
      const wire = key % 8;
      const f = rec({ no: (key - wire) / 8, wire, at, len: i, from: i, to: i, value: 0 });
      if (wire === 0) {
        f.value = varint();
        if (f.value < 0) return null;
      } else if (wire === 1 || wire === 5) {
        i += wire === 1 ? 8 : 4;
      } else if (wire === 2) {
        const n = varint();
        if (n < 0) return null;
        f.from = i;
        i += n;
      } else {
        return null;
      }
      if (i > to) return null;
      f.to = i;
      ArrPush(out, f);
    }
    return out;
  }

  function pbField(fields, no, wire) {
    if (fields) for (let i = 0; i < fields.length; i++) if (fields[i].no === no && fields[i].wire === wire) return fields[i];
    return null;
  }

  // `b` with the value of the innermost field of `chain` replaced and every
  // enclosing length corrected.
  function pbReplace(b, chain, value) {
    let inner = value;
    for (let c = chain.length - 1; c >= 0; c--) {
      const f = chain[c];
      const from = c > 0 ? chain[c - 1].from : 0;
      const to = c > 0 ? chain[c - 1].to : TaByteLength(b);
      const len = [];
      let n = TaByteLength(inner);
      while (n > 127) { ArrPush(len, (n % 128) + 128); n = MathFloor(n / 128); }
      ArrPush(len, n);
      const head = f.len - from;
      const next = new Uint8Array(head + len.length + TaByteLength(inner) + (to - f.to));
      TaSet(next, Subarray(b, from, f.len), 0);
      TaSet(next, BytesFrom(len), head);
      TaSet(next, inner, head + len.length);
      TaSet(next, Subarray(b, f.to, to), head + len.length + TaByteLength(inner));
      inner = next;
    }
    return inner;
  }

  // Does b[from, to) hold the text of a path the catalog names?
  function namesSealedPath(b, from, to) {
    const text = TextDec(textDecoder, Subarray(b, from, to));
    return ArrSome(allowlistFor(PAGE_HOST) || [], (p) => Includes(text, p));
  }

  // What one plaintext frame is: null (nothing to screen), { refuse } or the
  // request { path, headers, body, chain }.
  const sealedSplit = newSet([]);
  function sealedRequest(b) {
    const size = TaByteLength(b);
    const outer = pbFields(b, 0, size);
    const payload = pbField(outer, 4, 2);
    const total = pbField(outer, 3, 0);
    if (payload && total && total.value > 1) {
      const id = pbField(outer, 1, 0);
      const key = `c${id ? id.value : 0}`;
      const first = pbField(outer, 2, 0);
      if ((!first || first.value === 0) && namesSealedPath(b, payload.from, payload.to)) SetAdd(sealedSplit, key);
      return SetHas(sealedSplit, key) ? rec({ refuse: 'uncapturable-oversize' }) : null;
    }
    const frame = payload && pbField(pbFields(b, payload.from, payload.to), 2, 2);
    const request = frame && pbField(pbFields(b, frame.from, frame.to), 2, 2);
    const fields = request && pbFields(b, request.from, request.to);
    const path = pbField(fields, 2, 2);
    if (!path) return namesSealedPath(b, 0, size) ? rec({ refuse: 'uncapturable-unreadable' }) : null;
    const target = TextDec(textDecoder, Subarray(b, path.from, path.to));
    let url = null;
    try { url = parseUrl(target, location.href); } catch { /* not a path */ }
    if (!url || !isScreenedPath(PAGE_HOST, url.pathname)) return null;
    const body = pbField(fields, 4, 2);
    if (!body || body.from === body.to) return rec({ refuse: 'uncapturable-unreadable' });
    const headers = {};
    for (let i = 0; i < fields.length; i++) {
      const h = fields[i];
      if (h.no !== 3 || h.wire !== 2) continue;
      const pair = pbFields(b, h.from, h.to);
      const name = pbField(pair, 1, 2);
      const value = pbField(pair, 2, 2);
      if (!name || !value) continue;
      const k = StrLower(TextDec(textDecoder, Subarray(b, name.from, name.to)));
      if (k === 'content-type' || k === 'content-encoding') headers[k] = TextDec(textDecoder, Subarray(b, value.from, value.to));
    }
    const bytes = Slice(b, body.from, body.to);
    // Half a body would leave the rest to a frame with nothing to know it by.
    if (!headers['content-encoding']) {
      try { JSON.parse(TextDec(textDecoder, bytes)); } catch { return rec({ refuse: 'uncapturable-unreadable' }); }
    }
    return rec({ refuse: null, url, headers, body: bytes, chain: [payload, frame, request, body] });
  }

  // The bytes to encrypt in place of `b`. Mirrors the fetch hook; see there
  // for the reasoning. Throws when the frame must not be encrypted at all.
  async function sealedScreen(b, req) {
    const shape = newShape('sealed');
    shape.host = PAGE_HOST;
    shape.method = 'POST';
    shape.bytes = TaByteLength(b);
    const say = reporter(shape, Date.now());
    if (!configArrived) {
      await waitForFirstConfig();
      if (lockeNotSetUp || !isScreenedHost(PAGE_HOST)) return b;
    }
    if (req.refuse) {
      say('warn', req.refuse, { action: 'block' });
      throw new TypeError(blockMessage(req.refuse, null));
    }
    fillUrl(shape, req.url);
    shape.bytes = TaByteLength(req.body);
    const consentGeneration = dataConsentGeneration;
    const consentGone = () => !dataSharingAllowed || consentGeneration !== dataConsentGeneration;
    let action = 'block';
    let reason = 'data-consent-required';
    let extra = {};
    let out = null;
    try {
      if (!consentGone()) {
        const heldAt = perfNow();
        const raw = synthesizeRequest('POST', req.url, req.headers, 'application/json', req.body, false);
        const coverage = coverageFor(req.url, SCOPE.AI);
        const res = await enforce(b64FromBytes(raw), providerFor(req.url, SCOPE.AI), consentGeneration, coverage);
        const d = decide(consentGone()
          ? { outcome: 'verdict', verdict: { ok: false, code: 'data-consent-required' } } : res,
        coverage, SCOPE.AI, req.url, releasableUnderFailOpen(raw));
        action = d.action;
        reason = d.reason;
        extra = d.fields;
        if (action !== 'block' && action !== 'redact') out = b;
        if (action === 'redact') {
          const built = rebuildFrom(res.verdict.receipt.requestB64);
          if (built.rebuilt) {
            await showRedactionSwap(req.body, built.rebuilt.body, heldAt, swapsOf(res.verdict.receipt));
            out = pbReplace(b, req.chain, Slice(built.rebuilt.body));
          } else {
            action = 'block';
            reason = built.reason;
          }
        }
      }
    } catch (e) {
      out = null;
      action = 'block';
      reason = 'internal-error';
      extra = { detail: clip(e && e.message) };
    }
    say(levelFor(action, reason), reason, { action, ...extra });
    return out || pbReplace(b, req.chain, new Uint8Array(0));
  }

  const subtleProto = SEALED_PAGE && typeof window.SubtleCrypto === 'function' ? window.SubtleCrypto.prototype : null;
  if (subtleProto && typeof subtleProto.encrypt === 'function') {
    const origEncrypt = subtleProto.encrypt;
    const lastByKey = new WeakMap();
    // Copies, as the browser takes them: the page may reuse its buffers while
    // this call is held.
    const copyOf = (data) => {
      if (!IsView(data)) return Slice(new Uint8Array(data));
      return Slice(new Uint8Array(ViewBuffer(data), ViewOffset(data), ViewLength(data)));
    };
    subtleProto.encrypt = function encrypt(algorithm, key, data) {
      if (!algorithm || StrUpper(String(algorithm.name)) !== 'AES-GCM' || !key || typeof key !== 'object') {
        return reflectApply(origEncrypt, this, arguments);
      }
      let alg;
      let bytes;
      try {
        alg = { name: 'AES-GCM', iv: copyOf(algorithm.iv) };
        if (algorithm.additionalData !== undefined) alg.additionalData = copyOf(algorithm.additionalData);
        if (algorithm.tagLength !== undefined) alg.tagLength = algorithm.tagLength;
        bytes = copyOf(data);
      } catch {
        return reflectApply(origEncrypt, this, arguments); // the browser's own error
      }
      const subtle = this;
      const before = weakGet(lastByKey, key);
      let held = null;
      if (!lockeNotSetUp && isScreenedHost(PAGE_HOST)) {
        const req = sealedRequest(bytes);
        if (req) held = sealedScreen(bytes, req);
      }
      const run = (async () => {
        try {
          if (held) bytes = await pin(held);
        } finally {
          if (before) await pin(before);
        }
        const sealed = await pin(reflectApply(origEncrypt, subtle, [alg, key, bytes]));
        if (sealedTags.length >= SEALED_TAGS_KEPT) ArrShift(sealedTags);
        ArrPush(sealedTags, sealedTagOf(new Uint8Array(sealed)));
        return sealed;
      })();
      weakSet(lastByKey, key, (async () => { try { await pin(run); } catch { /* the page's to handle */ } })());
      return run;
    };
  }

  // ── WebSocket hook (outgoing frames) ────────────────────────────────────
  //
  // Grok web sends every chat prompt as a WebSocket TEXT FRAME on
  // `wss://grok.com/ws/mgw/`, so a shim that held only fetch and XHR let those
  // prompts out unscreened. Each outgoing frame is now screened like a fetch
  // body: same scope (every host the fetch hook holds, `dataSharingAllowed`
  // and the consent generation included), same `enforce` round trip, same
  // `decide` — so the fail-open window, the signed-out pass and every relay
  // code behave exactly as they do for fetch. The extension adds no policy of
  // its own: the guard classifies the frame and answers allow / redact / block.
  //
  // WIRE SHAPE. A frame goes to the guard as a raw request whose METHOD is
  // `WS-SEND` — the guard's own name for an outgoing WebSocket frame (its
  // classifier's `transport_ws` feature keys on exactly that method):
  //   WS-SEND <path+query of the socket URL> HTTP/1.1\r\nHost: <host>\r\n\r\n<frame bytes>
  // No content-type: a frame has none, and inventing one would tell the
  // screener something the page never said.
  //
  // ORDER. `send()` is synchronous and frames on one socket are ordered, so
  // each socket keeps a FIFO. Every frame starts its screen the moment it is
  // sent (frames are screened concurrently), but is released only after every
  // frame before it has been released or refused. While anything is queued,
  // later frames — screened or not — queue behind it rather than overtake it.
  //
  // WHAT THE PAGE SEES. `bufferedAmount` counts the held bytes. `close()` with
  // frames still held reports CLOSING at once and closes for real after the
  // last held frame is released, the order a native socket keeps. A refused
  // frame cannot be reported through `send()` (it already returned), so the
  // socket fires `error` and is closed with WS_BLOCK_CLOSE_CODE and the reason
  // `blocked by Sonomos`; frames held behind it are dropped with it, as a
  // native socket drops what it had not sent when it fails. The refusal reason
  // is stamped on the socket (`sonomosBlockReason` etc.), as on a refused XHR.
  //
  // Incoming frames, EventSource and WebTransport are not hooked (HONEST.md).
  const WS = window.WebSocket;
  if (typeof WS === 'function' && WS.prototype && typeof WS.prototype.send === 'function') {
    const wsProto = WS.prototype;
    const origWsSend = wsProto.send;
    const origWsClose = typeof wsProto.close === 'function' ? wsProto.close : null;
    const wsAccessor = (name) => {
      try {
        const d = ObjDescriptor(wsProto, name);
        return d && typeof d.get === 'function' ? d : null;
      } catch { return null; }
    };
    const wsUrlDesc = wsAccessor('url');
    const wsReadyDesc = wsAccessor('readyState');
    const wsBufferedDesc = wsAccessor('bufferedAmount');
    const WS_OPEN = 1;
    const WS_CLOSING = 2;
    // 4000–4999 is the range RFC 6455 leaves to applications; a client may
    // only close with 1000 or 3000–4999. 4403 reads as "forbidden".
    const WS_BLOCK_CLOSE_CODE = 4403;
    const WS_BLOCK_CLOSE_REASON = 'blocked by Sonomos';
    const wsStates = new WeakMap();

    const wsReady = (sock) => (wsReadyDesc ? reflectApply(wsReadyDesc.get, sock, []) : sock.readyState);
    const wsStateOf = (sock) => {
      let st = weakGet(wsStates, sock);
      if (!st) {
        st = { queue: [], queuedBytes: 0, discardedBytes: 0, pumping: false, closeArgs: null, refused: false };
        weakSet(wsStates, sock, st);
      }
      return st;
    };

    // The socket URL as the http(s) URL the scope helpers understand: the
    // catalog, the disable set and the allowlists are all keyed on host and
    // path, and `wss:` is to `https:` what `ws:` is to `http:`.
    const wsHttpUrl = (sock) => {
      const raw = wsUrlDesc ? reflectApply(wsUrlDesc.get, sock, []) : sock.url;
      const u = parseUrl(String(raw));
      const scheme = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:'
        : (u.protocol === 'ws:' || u.protocol === 'http:' ? 'http:' : null);
      if (!scheme) return null;
      return parseUrl(`${scheme}//${u.host}${u.pathname}${u.search}`);
    };

    // A synchronous copy of what the page sent: a native socket copies the
    // bytes at send() time, so a buffer the page reuses afterwards must not
    // change what we screen or release. A Blob is immutable and is read later.
    // A view on a SharedArrayBuffer is refused with the browser's own error.
    const wsSnapshot = (data) => {
      if (IsView(data) && !brandBuffer(ViewBuffer(data))) {
        throw new TypeError("Failed to execute 'send' on 'WebSocket': The provided ArrayBufferView value must not be shared.");
      }
      if (brandBuffer(data)) {
        const bytes = new Uint8Array(ByteLength(data));
        TaSet(bytes, new Uint8Array(data));
        return { text: null, bytes, blob: null, size: TaByteLength(bytes) };
      }
      if (IsView(data)) {
        const bytes = new Uint8Array(ViewLength(data));
        TaSet(bytes, new Uint8Array(ViewBuffer(data), ViewOffset(data), ViewLength(data)));
        return { text: null, bytes, blob: null, size: TaByteLength(bytes) };
      }
      if (isBlobObject(data)) return { text: null, bytes: null, blob: data, size: Number(BlobGet(data, 'size')) || 0 };
      const text = String(data);
      const bytes = TextEnc(textEncoder, text);
      return { text, bytes, blob: null, size: TaByteLength(bytes) };
    };

    // What an allow releases: the snapshot (see wsSnapshot). For a text frame
    // that is the string `String()` made of the page's value once; for a Blob,
    // the Blob; for a buffer, the copy.
    const wsOriginal = (snap) => (snap.text !== null ? snap.text : (snap.blob || TaBuffer(snap.bytes)));

    const wsDomError = (name, message) => {
      try { if (typeof DOMException === 'function') return new DOMException(message, name); } catch { /* fall through */ }
      const e = new Error(message);
      e.name = name;
      return e;
    };

    function wsRefuse(sock, st, reason, fields) {
      st.refused = true;
      try {
        const own = { enumerable: true, configurable: true, writable: false };
        ObjDefineAll(sock, {
          sonomosBlocked: { ...own, value: true },
          sonomosBlockReason: { ...own, value: reason },
          sonomosBlockKind: { ...own, value: blockKind(reason) },
          sonomosBlockMessage: { ...own, value: blockMessage(reason, fields) }
        });
      } catch { /* exotic socket — the console line still stands */ }
      try { sock.dispatchEvent(new Event('error')); } catch { /* no events here */ }
      try { if (origWsClose) reflectApply(origWsClose, sock, [WS_BLOCK_CLOSE_CODE, WS_BLOCK_CLOSE_REASON]); } catch { /* already closed */ }
    }

    // Screen one frame. Resolves { action: 'send' | 'block', payload, reason, fields }.
    // Mirrors the fetch hook branch for branch; see there for the reasoning.
    async function wsScreen(url, snap, consentGeneration, say) {
      if (!configArrived) {
        await waitForFirstConfig();
        if (!isScreenedHost(url.hostname)) return rec({ action: 'send', payload: wsOriginal(snap) });
      }
      const consentGone = () => !dataSharingAllowed || consentGeneration !== dataConsentGeneration;
      if (consentGone()) {
        if (coverageFor(url, SCOPE.AI) !== COVERAGE.CAPTURE_PATH) return rec({ action: 'send', payload: wsOriginal(snap) });
        return rec({ action: 'block', reason: 'data-consent-required' });
      }
      let cap;
      if (snap.blob) {
        try { cap = capped(new Uint8Array(await pin(BlobCall(snap.blob, 'arrayBuffer'))), null); } catch { cap = uncapturable('uncapturable-unreadable'); }
      } else {
        cap = capped(snap.bytes, null);
      }
      if (cap.bytes != null && TaByteLength(cap.bytes) === 0) {
        say('debug', 'no-body', { action: 'send' });
        return rec({ action: 'send', payload: wsOriginal(snap) });
      }
      if (consentGone()) return rec({ action: 'block', reason: 'data-consent-required' });
      if (cap.bytes == null) {
        const why = uncapturableReason(cap); // fail-open holds it too (zh#370)
        sayUncapturable(say, cap, why);
        return rec({ action: 'block', reason: why, fields: { bytes: cap.byteLength ?? null } });
      }
      const wsHeldAt = perfNow();
      const raw = synthesizeRequest('WS-SEND', url, {}, null, cap.bytes, false);
      const coverage = coverageFor(url, SCOPE.AI);
      const res = await enforce(b64FromBytes(raw), providerFor(url, SCOPE.AI), consentGeneration, coverage);
      const d = decide(consentGone()
        ? { outcome: 'verdict', verdict: { ok: false, code: 'data-consent-required' } } : res,
      coverage, SCOPE.AI, url, releasableUnderFailOpen(raw));
      let { action, reason } = d;
      let extra = d.fields;
      let payload = wsOriginal(snap);
      if (action === 'redact') {
        const built = rebuildFrom(res.verdict.receipt.requestB64);
        if (built.rebuilt) {
          await showRedactionSwap(cap.bytes, built.rebuilt.body, wsHeldAt, swapsOf(res.verdict.receipt));
          const body = Slice(built.rebuilt.body);
          // A text frame stays a text frame: the page's protocol expects one.
          payload = snap.text !== null ? TextDec(textDecoder, body) : TaBuffer(body);
          extra = { ...extra, rebuiltBytes: TaByteLength(body) };
          action = 'send';
        } else {
          action = 'block';
          reason = built.reason;
        }
      }
      say(levelFor(d.action, reason), reason, { action: d.action === 'redact' && action === 'send' ? 'redact' : action, ...extra });
      return action === 'block' ? rec({ action, reason, fields: { bytes: TaByteLength(cap.bytes), ...extra } }) : rec({ action: 'send', payload });
    }

    // Release the queue head-first, each frame only once its verdict is in.
    function wsPump(sock, st) {
      if (st.pumping) return;
      st.pumping = true;
      (async () => {
        while (st.queue.length > 0) {
          const item = st.queue[0];
          let d;
          try { d = await pin(item.decision); } catch { d = { action: 'block', reason: 'internal-error' }; }
          ArrShift(st.queue);
          st.queuedBytes -= item.size;
          if (st.refused) continue;
          if (d.action === 'block') {
            wsRefuse(sock, st, d.reason, d.fields);
            continue;
          }
          // A socket the server closed meanwhile discards this, as it would
          // have discarded the page's own late send.
          try { reflectApply(origWsSend, sock, [d.payload]); } catch { /* socket gone */ }
        }
        st.pumping = false;
        if (st.closeArgs && !st.refused) {
          const args = st.closeArgs;
          st.closeArgs = null;
          try { if (origWsClose) reflectApply(origWsClose, sock, args); } catch { /* already closed */ }
        }
      })();
    }

    wsProto.send = function send(data) {
      let st;
      try { st = weakGet(wsStates, this) || null; } catch { st = null; }
      let ready;
      try { ready = wsReady(this); } catch { return reflectApply(origWsSend, this, arguments); }
      // We already told the page this socket is closing (a deferred close or a
      // refusal): a native CLOSING socket discards and counts, never throws.
      if (st && (st.closeArgs || st.refused) && ready <= WS_OPEN) {
        try { st.discardedBytes += wsSnapshot(data).size; } catch { /* uncountable */ }
        return undefined;
      }
      // CONNECTING throws InvalidStateError and CLOSING/CLOSED discard: the
      // platform's own answers, untouched.
      if (ready !== WS_OPEN || arguments.length === 0) return reflectApply(origWsSend, this, arguments);
      const queued = st !== null && st.queue.length > 0;
      // The frame, read ONCE (R15-1): a buffer or view is copied, a Blob kept
      // (its bytes cannot change), anything else converted with `String()`
      // once. Every branch below decides on this snapshot and sends it, never
      // `data`: an object whose `toString` answered "" (so: nothing to screen)
      // and then "BLOCKME" used to be passed to the browser as itself. A
      // conversion that throws throws to the page, as the native send would.
      const snap = wsSnapshot(data);
      let decision = null;
      try {
        let url = null;
        try { url = wsHttpUrl(this); } catch { url = null; }
        if (lockeNotSetUp) {
          // Not set up: nothing to screen. `decision` stays null, so the frame
          // goes out directly, or behind any frames already queued, in order.
        } else if (!dataSharingAllowed) {
          // Same as fetch without consent: refuse only where the catalog
          // already says a prompt travels; everything else passes untouched.
          if (snap.size > 0 && (!url ? pageIsAiSurface() : isCapturePathUrl(url))) {
            decision = resolved(rec({ action: 'block', reason: 'data-consent-required' }));
          }
        } else if (!url) {
          if (snap.size > 0) {
            warn('scope-unresolvable', { via: 'websocket', action: 'block' });
            decision = resolved(rec({ action: 'block', reason: 'scope-unresolvable' }));
          }
        } else if (isSealedFrame(url, snap)) {
          // Screened before the page encrypted it: nothing readable is left.
        } else if (isUnseenSealedFrame(url, snap)) {
          warn('uncapturable-unreadable', { via: 'websocket', host: url.hostname, action: 'block' });
          announceBlock('uncapturable-unreadable', {});
          decision = resolved(rec({ action: 'block', reason: 'uncapturable-unreadable' }));
        } else if (isScreenedUrl(url) && snap.size > 0) {
          const shape = newShape('websocket');
          fillUrl(shape, url);
          shape.method = 'WS-SEND';
          shape.bytes = snap.blob ? null : snap.size;
          const say = reporter(shape, Date.now());
          const consentGeneration = dataConsentGeneration;
          decision = (async () => {
            try {
              return await pin(wsScreen(url, snap, consentGeneration, say));
            } catch (e) {
              say('warn', 'internal-error', { action: 'block', detail: clip(e && e.message) });
              return rec({ action: 'block', reason: 'internal-error' });
            }
          })();
        }
      } catch (e) {
        debug('internal-error-out-of-scope', { via: 'websocket', action: 'send', detail: clip(e && e.message) });
        decision = null;
      }
      if (decision === null && !queued) return reflectApply(origWsSend, this, [wsOriginal(snap)]);
      st = st || wsStateOf(this);
      const item = {
        size: snap.size,
        decision: decision || resolved(rec({ action: 'send', payload: wsOriginal(snap) }))
      };
      ArrPush(st.queue, item);
      st.queuedBytes += item.size;
      wsPump(this, st);
      return undefined;
    };

    if (origWsClose) {
      wsProto.close = function close(code, reason) {
        let st;
        try { st = weakGet(wsStates, this) || null; } catch { st = null; }
        if (!st || st.refused || st.queue.length === 0) return reflectApply(origWsClose, this, arguments);
        if (st.closeArgs) return undefined; // second close() while closing: a no-op
        // The checks a native close() makes synchronously, made here because
        // the real call is deferred until the held frames are released.
        if (code !== undefined) {
          const n = Number(code);
          if (!NumIsInteger(n) || (n !== 1000 && (n < 3000 || n > 4999))) {
            throw wsDomError('InvalidAccessError', `Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999. ${code} is neither.`);
          }
        }
        if (reason !== undefined && TaByteLength(TextEnc(textEncoder, String(reason))) > 123) {
          throw wsDomError('SyntaxError', "Failed to execute 'close' on 'WebSocket': The close reason must not be greater than 123 UTF-8 bytes.");
        }
        st.closeArgs = [];
        for (let i = 0; i < arguments.length; i++) st.closeArgs[i] = arguments[i];
        return undefined;
      };
    }

    try {
      if (wsReadyDesc) {
        ObjDefine(wsProto, 'readyState', {
          ...wsReadyDesc,
          get: function readyState() {
            const r = reflectApply(wsReadyDesc.get, this, []);
            const st = weakGet(wsStates, this);
            return st && st.closeArgs && r <= WS_OPEN ? WS_CLOSING : r;
          }
        });
      }
      if (wsBufferedDesc) {
        ObjDefine(wsProto, 'bufferedAmount', {
          ...wsBufferedDesc,
          get: function bufferedAmount() {
            const n = reflectApply(wsBufferedDesc.get, this, []);
            const st = weakGet(wsStates, this);
            return st ? n + st.queuedBytes + st.discardedBytes : n;
          }
        });
      }
    } catch { /* non-configurable accessors — send/close still hold frames */ }
  }
  })();
})();
