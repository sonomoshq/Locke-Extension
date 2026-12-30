// Copyright © 2026 Sonomos, Inc. All rights reserved.
// Runs in the page's MAIN world, before content/shim.js (manifest.json).
//
// Job: make a redaction VISIBLE. When the guard answers `redact`, the shim
// holds the request and hands us the body it captured and the body the guard
// rebuilt. We diff them into {from, to} pairs, paint every `from` on the page
// red or yellow by severity (YELLOW_LABELS below), hold for a beat so a human
// can actually see it, swap the text to `to`
// and paint it green — then the shim releases the rebuilt request.
//
// Painting uses the CSS Custom Highlight API: ranges over existing text nodes,
// no wrapper elements, so React / ProseMirror trees are never restructured.
// The one mutation is the swap itself (Text.replaceData on the matched span).
//
// Purely cosmetic and strictly best-effort: every path is try/caught and time-
// boxed, and nothing here can change a verdict or what gets sent. The worst
// case is "no highlight".
(() => {
  const RED = 'locke-pii';
  const YELLOW = 'locke-pii-yellow';
  const GREEN = 'locke-redacted';
  // Timings from sonomos-vocab (content/vocab.generated.js), shared with the
  // desktop Proxy. The fallbacks only matter if that file failed to load.
  const PACE = globalThis.SONOMOS_HIGHLIGHT_MS || { min_red: 1000, target: 2500, cap: 3500, linger: 3000 };
  // Red stays until PACE.target after Enter (a fast screening is padded up
  // to it), never under PACE.min_red (the badge always gets read).
  const MIN_RED_MS = PACE.min_red;
  const FOLLOW_MS = 50;        // how often red checks that what it marks is still there
  const FIELD_CHECK_MS = 200;  // how often a field's green boxes check the field is unchanged
  // The page may still be rendering the sent bubble (ChatGPT often takes
  // over a second). Wait for it as long as the cap allows while still
  // leaving the full red hold, so every send gets its red + badge pass.
  const FIND_WAIT_MS = Math.max(400, PACE.cap - PACE.target);
  // Placeholder labels painted yellow: they say who, where or which, but do
  // little harm on their own. Everything else is red (IDs, cards, bank details,
  // keys, health, birth dates, children), and so is a label we don't know.
  // Same list as the desktop highlighter, Proxy highlighting/src/severity.rs:
  // change both. `__proto__: null` so a page can't add to it.
  const YELLOW_LABELS = {
    __proto__: null,
    Name: 1, Email: 1, PhoneNumber: 1, Location: 1, ZipCode: 1, Coordinates: 1, Organization: 1,
    EmployeeID: 1, IPAddress: 1, MACAddress: 1, IMEI: 1, ICCID: 1, SerialNumber: 1, AndroidID: 1,
    DeviceUDID: 1, UUID: 1, VIN: 1, BitcoinAddress: 1, EthereumAddress: 1, MoneroAddress: 1,
    SolanaAddress: 1, RippleAddress: 1, TronAddress: 1, TransactionID: 1, NPI: 1, BarNumber: 1,
    PatentNumber: 1, DocketNumber: 1, CaseCaption: 1, LegalCitation: 1, ContractRef: 1, VATID: 1,
    CUSIP: 1, ISIN: 1,
  };
  const MAX_BODY = 2_000_000;  // bigger bodies (uploads) are not worth diffing
  const MAX_TOKENS = 6000;     // per string leaf; LCS is O(n*m)

  // Built-ins that see the original values or write the swap, as they are at
  // load (document_start), so a page that replaces one later is neither handed
  // an original nor able to change what is written. Lists of originals are
  // walked by index and appended with `put`: `for…of`, spread, `push`, `map`,
  // `filter` and `splice` all go through things a page can replace.
  const uncurry = Function.prototype.bind.bind(Function.prototype.call);
  const indexOf = uncurry(String.prototype.indexOf);
  const slice = uncurry(String.prototype.slice);
  const exec = uncurry(RegExp.prototype.exec);
  const sort = uncurry(Array.prototype.sort);
  const isArray = Array.isArray;
  const defineProperty = Object.defineProperty;
  const objCreate = Object.create;
  const apply = Reflect.apply;
  const replaceData = globalThis.CharacterData?.prototype.replaceData;
  const put = (a, v) => defineProperty(a, a.length, { __proto__: null, value: v, writable: true, enumerable: true, configurable: true });
  const write = (node, start, len, text) => {
    if (replaceData) apply(replaceData, node, [start, len, text]);
    else node.replaceData(start, len, text); // no CharacterData: not a browser
  };

  // ---- diff: original body vs rebuilt body → [{from, to}] ------------------

  const tokenize = (s) => s.match(/\s+|[\p{L}\p{N}_.@+\-]+|[^\s\p{L}\p{N}_.@+\-]/gu) || [];

  // Word-level LCS on one pair of strings; adjacent changed tokens merge into
  // one {from, to}. Leading/trailing whitespace is trimmed off each pair.
  function diffStrings(a, b) {
    if (a === b) return [];
    const x = tokenize(a), y = tokenize(b);
    if (x.length > MAX_TOKENS || y.length > MAX_TOKENS) return [];
    const n = x.length, m = y.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0, j = 0, from = '', to = '';
    const flush = () => {
      const f = from.trim(), t = to.trim();
      if (f && f !== t) out.push({ from: f, to: t });
      from = ''; to = '';
    };
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) { flush(); i++; j++; }
      else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) from += x[i++];
      else to += y[j++];
    }
    flush();
    return out;
  }

  // Walk two parsed JSON values in parallel; diff only the string leaves that
  // differ. That keeps the LCS small (one prompt, not a whole conversation)
  // and means JSON escaping never leaks into what we search the page for.
  function diffJson(a, b, out) {
    if (typeof a === 'string' && typeof b === 'string') { out.push(...diffStrings(a, b)); return; }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      for (const k of Object.keys(a)) if (k in b) diffJson(a[k], b[k], out);
    }
  }

  // Peel the layers a body or URL is wrapped in until the text a person
  // typed is a leaf string: JSON, a URL's query, a form body
  // (`f.req=[[…]]`, Gemini), and JSON nested inside any of those — so what
  // we search the page for is the prompt, not its percent-escaped spelling.
  function peel(s, depth = 0) {
    if (depth > 4 || typeof s !== 'string') return s;
    const t = s.trim();
    if ((t.startsWith('{') || t.startsWith('[')) && t.length > 1) {
      try { return deepPeel(JSON.parse(t), depth + 1); } catch { /* not JSON */ }
    }
    let params = null;
    if (/^https?:\/\//.test(t)) {
      try { params = new URL(t).searchParams; } catch { /* not a URL */ }
    } else if (/^[^\s=&]+=[^\s]*$/.test(t)) {
      try { params = new URLSearchParams(t); } catch { /* not a form */ }
    }
    if (params) {
      const o = {};
      for (const [k, v] of params) o[k] = peel(v, depth + 1);
      return o;
    }
    return s;
  }
  function deepPeel(v, depth) {
    if (typeof v === 'string') return peel(v, depth);
    if (isArray(v)) return v.map((x) => deepPeel(x, depth));
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v)) o[k] = deepPeel(v[k], depth);
      return o;
    }
    return v;
  }

  function diffBodies(origBytes, newBytes) {
    if (!origBytes || !newBytes) return [];
    if (origBytes.byteLength > MAX_BODY || newBytes.byteLength > MAX_BODY) return [];
    const dec = new TextDecoder('utf-8', { fatal: false });
    const a = dec.decode(origBytes), b = dec.decode(newBytes);
    const out = [];
    const pa = peel(a), pb = peel(b);
    if (typeof pa === 'object' && typeof pb === 'object') diffJson(pa, pb, out);
    else out.push(...diffStrings(a, b));
    const seen = objCreate(null);
    const unique = [];
    for (let i = 0; i < out.length; i++) {
      const p = out[i];
      if (p.from.length >= 2 && !seen[p.from]) { seen[p.from] = true; put(unique, p); }
    }
    return unique;
  }

  // ---- page: find, paint, swap ---------------------------------------------

  const supported = () => typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';

  // The user's switch in the desktop app, off only once the shim says so
  // (`__lockeSetHighlight`). While off nothing is drawn and no text is swapped.
  let off = false;
  let repaint = null; // the running watcher's pass, once there is one

  let styled = false;
  function ensureStyle() {
    if (styled) return;
    styled = true;
    // The Locke app's own three marks (its locke-tokens.css), with dark text so
    // they read on a dark page too. A constructed sheet is CSSOM, not an inline <style>, so page CSP that
    // forbids inline styles does not stop it.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      `::highlight(${RED}){background-color:#ffcfc9;color:#202327;}` +
      `::highlight(${YELLOW}){background-color:#ffe596;color:#202327;}` +
      `::highlight(${GREEN}){background-color:#b9ecca;color:#202327;}`
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }

  function visible(node) {
    const el = node.parentElement;
    if (!el || el.closest('script,style,noscript,template,head')) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  // The part of the viewport `el` can actually show: the intersection of
  // every overflow-clipping ancestor (from the old extension's
  // computeClipBounds). A chat transcript is a scroll box; a hit scrolled
  // out of it has client rects but nobody can see it.
  function clipOf(el) {
    let top = 0, left = 0, bottom = innerHeight, right = innerWidth;
    for (let a = el && el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (!/(auto|scroll|hidden|clip)/.test(cs.overflow + cs.overflowX + cs.overflowY)) continue;
      const r = a.getBoundingClientRect();
      top = Math.max(top, r.top); left = Math.max(left, r.left);
      bottom = Math.min(bottom, r.bottom); right = Math.min(right, r.right);
    }
    return { top, left, bottom, right };
  }

  function onScreen(node, start, len) {
    const c = clipOf(node.parentElement);
    for (const r of rangeOf(node, start, len).getClientRects()) {
      if (Math.min(c.right, r.right) > Math.max(c.left, r.left) &&
          Math.min(c.bottom, r.bottom) > Math.max(c.top, r.top)) return true;
    }
    return false;
  }

  // Every visible occurrence of each `from`, as {node, start, pair}.
  function findHits(pairs) {
    const hits = [];
    if (!document.body) return hits;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data;
      if (!text || text.length < 2) continue;
      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i];
        let at = indexOf(text, pair.from);
        while (at !== -1) {
          if (visible(node) && onScreen(node, at, pair.from.length)) put(hits, { node, start: at, pair });
          at = indexOf(text, pair.from, at + pair.from.length);
        }
      }
    }
    return hits;
  }

  // ---- textarea / input: the mirror trick ---------------------------------
  //
  // Text inside a <textarea>/<input> has no DOM nodes, so neither the
  // Highlight API nor Range can reach it. Grammarly and the old extension
  // (overlay.js renderInput) both measure it the same way: an invisible
  // copy of the field — same font, padding, width, wrapping — laid at the
  // field's spot, where the text IS a node and Range.getClientRects works.
  // The copy lives only for the measurement; what the user sees is boxes in
  // a body-level fixed layer, never anything inside the page's own tree.

  const MIRRORED = ['font', 'fontKerning', 'letterSpacing', 'wordSpacing', 'lineHeight', 'textTransform',
    'textIndent', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth',
    'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'boxSizing', 'tabSize', 'direction'];

  function fieldRects(el, start, len) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const m = document.createElement('div');
    for (const k of MIRRORED) m.style[k] = cs[k];
    Object.assign(m.style, {
      position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px',
      height: r.height + 'px', overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none',
      borderColor: 'transparent',
      whiteSpace: el.tagName === 'INPUT' ? 'pre' : 'pre-wrap',
      overflowWrap: el.tagName === 'INPUT' ? 'normal' : 'break-word',
    });
    // A trailing newline renders one line taller in a textarea than in a div.
    const text = document.createTextNode(el.value + (el.value.endsWith('\n') ? ' ' : ''));
    m.appendChild(text);
    document.body.appendChild(m);
    try {
      m.scrollTop = el.scrollTop;
      m.scrollLeft = el.scrollLeft;
      const box = { top: r.top, left: r.left, bottom: r.bottom, right: r.right };
      return [...rangeOf(text, start, len).getClientRects()]
        .map((q) => ({ left: q.left, top: q.top, width: q.width, height: q.height }))
        .filter((q) => q.left < box.right && q.left + q.width > box.left &&
                       q.top < box.bottom && q.top + q.height > box.top);
    } finally {
      m.remove();
    }
  }

  // Every visible occurrence of each `from` in a text field, as
  // {rects, pair}. Fields are not swapped (writing the app's input would
  // fight its own state); the green pass draws the placeholder over them.
  function findFieldHits(pairs) {
    const hits = [];
    for (const el of document.querySelectorAll('textarea, input:not([type]), input[type=text], input[type=search], input[type=email], input[type=tel]')) {
      const v = el.value;
      if (!v || v.length < 2) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i];
        for (let at = indexOf(v, pair.from); at !== -1; at = indexOf(v, pair.from, at + pair.from.length)) {
          const rects = fieldRects(el, at, pair.from.length);
          if (rects.length) put(hits, { rects, pair, font: getComputedStyle(el).font, at, el });
        }
      }
    }
    return hits;
  }

  // Tinted boxes in one body-level fixed layer; `label` text drawn in them
  // on the green pass so the field reads as the placeholder.
  function paintBoxes(fieldHits, green) {
    const layer = document.createElement('div');
    layer.setAttribute('data-locke-fields', '');
    Object.assign(layer.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483646' });
    for (let n = 0; n < fieldHits.length; n++) {
      const h = fieldHits[n];
      h.rects.forEach((q, i) => {
        const b = document.createElement('div');
        Object.assign(b.style, {
          position: 'fixed', left: q.left + 'px', top: q.top + 'px', minWidth: q.width + 'px',
          height: q.height + 'px', borderRadius: '4px', boxSizing: 'border-box',
          background: green ? '#b9ecca' : isYellow(h.pair.to) ? 'rgba(233,185,47,.45)' : 'rgba(226,96,79,.38)',
          font: h.font, lineHeight: q.height + 'px',
          color: '#202327', whiteSpace: 'nowrap', overflow: 'hidden',
        });
        if (green && i === 0) b.textContent = h.pair.to;
        layer.appendChild(b);
      });
    }
    document.body.appendChild(layer);
    return layer;
  }

  function rangeOf(node, start, len) {
    const r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, start + len);
    return r;
  }

  // `[Email#a7f2]` → `Email`, `[PhoneNumber#…]` → `Phone Number`. Found
  // anywhere in the replacement: the diff can merge a neighbouring word into
  // a pair (`[Name#k3m9] Doe`), and that still deserves its badge.
  const typeOf = (to) => {
    const m = /\[([A-Za-z]+)#[a-z0-9]{2,16}\]/.exec(String(to || ''));
    return m ? m[1].replace(/([a-z])([A-Z])/g, '$1 $2') : null;
  };

  // Yellow only if every placeholder in the replacement is: the diff can merge
  // two values into one pair, and the more severe one decides.
  function isYellow(to) {
    const re = /\[([A-Za-z]+)#[a-z0-9]{2,16}\]/g;
    let any = false;
    for (let m = exec(re, String(to || '')); m; m = exec(re, String(to || ''))) {
      if (!YELLOW_LABELS[m[1]]) return false;
      any = true;
    }
    return any;
  }

  // A small tag above each hit naming what was found (the old extension's
  // typescan-tag). position:fixed in one body-level layer, pointer-events
  // none: it never touches the page's own tree or catches a click.
  function showBadges(hits) {
    const layer = document.createElement('div');
    layer.setAttribute('data-locke-badges', '');
    Object.assign(layer.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483646' });
    for (let n = 0; n < hits.length; n++) {
      const h = hits[n];
      const label = typeOf(h.pair.to);
      const r = h.rects ? h.rects[0] : rangeOf(h.node, h.start, h.pair.from.length).getClientRects()[0];
      if (!label || !r) continue;
      const tag = document.createElement('div');
      tag.textContent = label;
      Object.assign(tag.style, {
        position: 'fixed', left: r.left + 'px', top: Math.max(0, r.top - 20) + 'px',
        font: '600 11px/16px system-ui,sans-serif', padding: '0 7px', borderRadius: '999px',
        color: isYellow(h.pair.to) ? '#202327' : '#fff',
        background: isYellow(h.pair.to) ? '#e9b92f' : '#b3342b', boxShadow: '0 1px 2px rgba(0,0,0,.25)',
      });
      layer.appendChild(tag);
    }
    document.body.appendChild(layer);
    return layer;
  }

  // Dev builds only: content/highlight-debug.js (dropped from every store
  // build, scripts/store-build.mjs) leaves a probe hook for us. Read once
  // here, at document_start before any page script runs, and removed from
  // the page's global so the page can never plant or call one.
  const debugHook = globalThis.__sonomosHighlightDebug;
  try { delete globalThis.__sonomosHighlightDebug; } catch { /* absent */ }
  function debugHits(hits, fields) {
    if (typeof debugHook !== 'function') return;
    try { debugHook(hits, fields, { clipOf, typeOf, rangeOf }); } catch { /* debug only */ }
  }

  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

  // Rule: a value already shown green is left alone (same rule as the
  // desktop Proxy, highlight::claim). A chat often sends several requests
  // per prompt; each used to re-run red over the last green. Claimed at the
  // start so a request landing mid-show does not start a second red pass;
  // released if nothing was drawn. In-memory only, values never stored
  // beyond this page.
  const GREEN_TTL_MS = 60_000;
  const greenAt = objCreate(null); // value → when claimed
  function claimGreen(pairs) {
    const now = performance.now();
    for (const k in greenAt) if (now - greenAt[k] > GREEN_TTL_MS) delete greenAt[k];
    const out = [];
    for (let i = 0; i < pairs.length; i++) {
      if (greenAt[pairs[i].from] !== undefined) continue;
      greenAt[pairs[i].from] = now;
      put(out, pairs[i]);
    }
    return out;
  }
  const releaseGreen = (pairs) => {
    for (let i = 0; i < pairs.length; i++) delete greenAt[pairs[i].from];
  };

  // Swap right-to-left within each node so earlier offsets stay valid.
  // Both callers collect hits one text node at a time, so a node's hits are
  // adjacent.
  function swap(hits) {
    const green = [];
    for (let from = 0, to = 0; from < hits.length; from = to) {
      const node = hits[from].node;
      const list = [];
      for (to = from; to < hits.length && hits[to].node === node; to++) put(list, hits[to]);
      sort(list, (p, q) => q.start - p.start);
      const placed = [];
      for (let i = 0; i < list.length; i++) {
        const h = list[i];
        if (slice(node.data, h.start, h.start + h.pair.from.length) !== h.pair.from) continue;
        write(node, h.start, h.pair.from.length, h.pair.to);
        put(placed, { start: h.start, len: h.pair.to.length, delta: h.pair.to.length - h.pair.from.length });
      }
      // Offsets of earlier (left) spans are unaffected; later ones moved by
      // the deltas of spans to their left, which we replaced after them.
      let shift = 0;
      for (let i = placed.length - 1; i >= 0; i--) {
        put(green, rangeOf(node, placed[i].start + shift, placed[i].len));
        shift += placed[i].delta;
      }
    }
    return green;
  }

  // Every placeholder on the page stays green, for good: the one just
  // swapped in, ones in a reloaded conversation, and ones the AI echoes back.
  // Pages re-render chat bubbles constantly (ChatGPT replaces the sent bubble
  // with the server's copy), which drops highlight ranges with their old text
  // nodes, so a MutationObserver re-scans on change, batched to one pass per
  // frame. Only `[Label#hash]` with a label from sonomos-vocab counts.
  // Started on the first redaction, so pages Locke never redacted on pay
  // nothing. When rehydration lands (real values back in the reply), this is
  // where the "it was redacted" marking will have to learn the new shape.
  const LABELS = globalThis.SONOMOS_PLACEHOLDER_LABELS || [];
  const TOKEN_RE = LABELS.length ? new RegExp(`\\[(?:${LABELS.join('|')})#[a-z0-9]{2,16}\\]`, 'g') : null;
  function placeholderRanges(root) {
    const out = [];
    if (!TOKEN_RE || !root) return out;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data;
      if (!text || text.indexOf('#') === -1 || !visible(node)) continue;
      TOKEN_RE.lastIndex = 0;
      for (let m = TOKEN_RE.exec(text); m; m = TOKEN_RE.exec(text)) out.push(rangeOf(node, m.index, m[0].length));
    }
    return out;
  }
  // Swaps the page may put the original back for: a re-render from the
  // app's own state (not the server's redacted copy) restores the PII, so
  // every watcher pass swaps it out again. A page that updates to the
  // placeholder on its own just has nothing left to swap. Never inside an
  // editable (the composer): rewriting what the user is typing fights them.
  const MAX_PINNED = 64;
  const pinned = [];
  function pin(pairs) {
    for (let i = 0; i < pairs.length; i++) {
      const p = pairs[i];
      let known = p.from.length < 2;
      for (let j = 0; !known && j < pinned.length; j++) known = pinned[j].from === p.from && pinned[j].to === p.to;
      if (!known) put(pinned, { from: p.from, to: p.to });
    }
    while (pinned.length > MAX_PINNED) {
      for (let j = 1; j < pinned.length; j++) pinned[j - 1] = pinned[j];
      pinned.length -= 1;
    }
  }
  // Whole words only: a swap of "paul" must not rewrite "pauline".
  const WORD = /[\p{L}\p{N}_]/u;
  const isWord = (c) => exec(WORD, c || '') !== null;
  function reswap(root) {
    if (!pinned.length || !root) return;
    const hits = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data;
      if (!text || !visible(node) || node.parentElement.closest('[contenteditable=""],[contenteditable="true"],textarea,input')) continue;
      for (let i = 0; i < pinned.length; i++) {
        const pair = pinned[i];
        for (let at = indexOf(text, pair.from); at !== -1; at = indexOf(text, pair.from, at + pair.from.length)) {
          if (isWord(text[at - 1]) && isWord(pair.from[0])) continue;
          if (isWord(text[at + pair.from.length]) && isWord(pair.from[pair.from.length - 1])) continue;
          put(hits, { node, start: at, pair });
        }
      }
    }
    if (hits.length) swap(hits);
  }
  let watching = false;
  function watchPlaceholders() {
    if (watching || !TOKEN_RE) return;
    watching = true;
    const paint = () => {
      if (off) return;
      try { reswap(document.body); } catch { /* cosmetic only */ }
      try {
        const ranges = placeholderRanges(document.body);
        if (ranges.length) CSS.highlights.set(GREEN, new Highlight(...ranges));
        else CSS.highlights.delete(GREEN);
      } catch { /* cosmetic only */ }
    };
    // At most one full scan per SCAN_MS: a streaming reply mutates the page
    // dozens of times a second, and each scan walks every text node.
    const SCAN_MS = 250;
    let timer = 0;
    new MutationObserver(() => {
      if (timer) return;
      timer = setTimeout(() => { timer = 0; paint(); }, SCAN_MS);
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    repaint = paint;
    paint();
  }

  // The shim's one entry point. Resolves when it is OK to release the request.
  // ---- the guard's positions → {from, to} -------------------------------
  //
  // `swaps` from the verdict say WHERE each replacement sits in the request
  // we hold — the leaf's byte range, how it is wrapped, the value's range
  // inside the decoded leaf — never what was there. We slice our own copy.
  // Every format the guard reads (JSON, URL/form, protobuf, base64 inside
  // any of them) resolves the same way, so no per-site parsing here.
  function undoLayer(layer, b) {
    if (layer === 'raw') return b;
    if (layer === 'json') {
      const s = JSON.parse('"' + new TextDecoder().decode(b) + '"');
      return new TextEncoder().encode(s);
    }
    if (layer === 'base64' || layer === 'base64url') {
      let s = new TextDecoder().decode(b).replace(/\s+/g, '');
      if (layer === 'base64url') s = s.replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      const bin = atob(s);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (layer === 'url' || layer === 'form') {
      let s = new TextDecoder().decode(b);
      if (layer === 'form') s = s.replace(/\+/g, ' ');
      const bytes = [];
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '%' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
        else for (const x of new TextEncoder().encode(s[i])) bytes.push(x);
      }
      return new Uint8Array(bytes);
    }
    if (layer === 'envelope') return b.subarray(5);
    const m = /^slice:(\d+)-(\d+)$/.exec(layer);
    if (m) return b.subarray(Number(m[1]), Number(m[2]));
    throw new Error('unknown layer');
  }
  function resolveSwaps(origBytes, swaps) {
    const out = [];
    const seen = objCreate(null);
    const dec = new TextDecoder('utf-8', { fatal: true });
    for (let i = 0; i < (swaps ? swaps.length : 0); i++) {
      try {
        const s = swaps[i];
        let cur = origBytes.subarray(s.leaf[0], s.leaf[1]);
        for (const layer of s.codec || []) cur = undoLayer(layer, cur);
        const from = dec.decode(cur.subarray(s.at[0], s.at[1]));
        if (from.length >= 2 && !seen[from]) { seen[from] = true; put(out, { from, to: s.to }); }
      } catch { /* that value just isn't highlighted */ }
    }
    return out;
  }

  // The green boxes over a field follow the original, not a timer: while a
  // field still holds it they are redrawn wherever it now sits (scroll,
  // resize, edits around it); once no field holds it (the app cleared or
  // updated the field on its own) they go. A field the app never clears
  // would otherwise show the PII again.
  function keepUntilRedrawn(layer, pairs) {
    const key = (hits) => {
      const out = [];
      for (let i = 0; i < hits.length; i++) put(out, [hits[i].at, hits[i].rects.map((q) => [q.left, q.top, q.width])]);
      return JSON.stringify(out);
    };
    let last = key(findFieldHits(pairs));
    const t = setInterval(() => {
      try {
        const hits = off ? [] : findFieldHits(pairs);
        if (!hits.length) throw 0;
        const k = key(hits);
        if (k === last) return;
        last = k;
        const next = paintBoxes(hits, true);
        layer.remove();
        layer = next;
        return;
      } catch { /* gone or unreadable: stop */ }
      clearInterval(t);
      layer.remove();
    }, FIELD_CHECK_MS);
  }

  // Paints red or yellow and the badges over what was found; returns the undo.
  function drawFound(hits, fields) {
    const red = [], yellow = [];
    for (let i = 0; i < hits.length; i++) {
      put(isYellow(hits[i].pair.to) ? yellow : red, rangeOf(hits[i].node, hits[i].start, hits[i].pair.from.length));
    }
    // Red is set last, so it wins where the two overlap.
    if (yellow.length) CSS.highlights.set(YELLOW, new Highlight(...yellow));
    if (red.length) CSS.highlights.set(RED, new Highlight(...red));
    let badges = null, boxes = null;
    try {
      const all = [];
      for (let i = 0; i < hits.length; i++) put(all, hits[i]);
      for (let i = 0; i < fields.length; i++) put(all, fields[i]);
      badges = showBadges(all);
      if (fields.length) boxes = paintBoxes(fields, false);
    } catch { /* cosmetic only */ }
    return () => {
      CSS.highlights.delete(RED);
      CSS.highlights.delete(YELLOW);
      badges?.remove();
      boxes?.remove();
    };
  }

  // Whether everything drawn is still where it was drawn. Nothing drawn is
  // never in place: the value may be back.
  function inPlace(hits, fields) {
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      if (!h.node.isConnected || slice(h.node.data, h.start, h.start + h.pair.from.length) !== h.pair.from) return false;
      const r = rangeOf(h.node, h.start, h.pair.from.length).getClientRects()[0];
      if (!r) return false;
      h.top ??= r.top;
      h.left ??= r.left;
      if (r.top !== h.top || r.left !== h.left || !r.width) return false;
    }
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (!f.el.isConnected || slice(f.el.value, f.at, f.at + f.pair.from.length) !== f.pair.from) return false;
    }
    return hits.length + fields.length > 0;
  }

  // `done` tells the shim the show is over; it does not await our promise.
  async function showSwap(origBytes, newBytes, heldAt, guardSwaps, done) {
    try {
      if (off || !supported()) return;
      // The guard's positions when it sent them; our own diff otherwise.
      let pairs = isArray(guardSwaps) && guardSwaps.length ? resolveSwaps(origBytes, guardSwaps) : [];
      if (!pairs.length) pairs = diffBodies(origBytes, newBytes);
      pairs = claimGreen(pairs);
      if (!pairs.length) return;
      ensureStyle();
      // Waited for here, not in an async helper: resolving a promise with the
      // hits would look up `then` on them.
      const until = performance.now() + FIND_WAIT_MS;
      let hits = findHits(pairs);
      while (!hits.length && performance.now() < until) {
        await sleep(50);
        hits = findHits(pairs);
      }
      let fields = [];
      try { fields = findFieldHits(pairs); } catch { /* cosmetic only */ }
      if (!hits.length && !fields.length) { releaseGreen(pairs); return; }
      debugHits(hits, fields);
      let undraw = drawFound(hits, fields);
      const sinceEnter = typeof heldAt === 'number' ? performance.now() - heldAt : 0;
      const start = performance.now();
      const latest = start + Math.max(MIN_RED_MS, PACE.cap - sinceEnter);
      let end = start + Math.max(MIN_RED_MS, PACE.target - sinceEnter);
      // A chat clears its message box and draws the sent bubble while red is
      // up, which takes the marked text away and leaves the badge over nothing.
      // So red moves to wherever the value is now, and still gets its time.
      while (!off && performance.now() < end) {
        await sleep(Math.min(FOLLOW_MS, Math.max(0, end - performance.now())));
        if (inPlace(hits, fields)) continue;
        const before = hits.length + fields.length;
        hits = findHits(pairs);
        try { fields = findFieldHits(pairs); } catch { fields = []; }
        undraw();
        undraw = drawFound(hits, fields);
        if (!before && hits.length + fields.length) end = Math.min(latest, Math.max(end, performance.now() + MIN_RED_MS));
      }
      undraw();
      if (off) { releaseGreen(pairs); return; } // switched off mid-show
      pin(pairs);
      const green = swap(hits);
      if (green.length) CSS.highlights.set(GREEN, new Highlight(...green));
      watchPlaceholders();
      if (fields.length) {
        keepUntilRedrawn(paintBoxes(fields, true), pairs);
      }
    } catch {
      try { CSS.highlights.delete(RED); CSS.highlights.delete(YELLOW); } catch { /* cosmetic only */ }
      try { document.querySelectorAll('[data-locke-badges],[data-locke-fields]').forEach((n) => n.remove()); } catch { /* cosmetic only */ }
    } finally {
      if (typeof done === 'function') done();
    }
  }

  // configurable: content/shim.js takes or drops all of these at load.
  Object.defineProperty(globalThis, '__lockeShowSwap', { value: showSwap, configurable: true });
  Object.defineProperty(globalThis, '__lockeDiffBodies', { value: diffBodies, configurable: true });
  Object.defineProperty(globalThis, '__lockeResolveSwaps', { value: resolveSwaps, configurable: true });
  Object.defineProperty(globalThis, '__lockeTypeOf', { value: typeOf, configurable: true });
  Object.defineProperty(globalThis, '__lockeIsYellow', { value: isYellow, configurable: true });
  Object.defineProperty(globalThis, '__lockeMarkAiPage', {
    value: () => { try { if (supported() && window.top === window.self && document.body) { ensureStyle(); watchPlaceholders(); } } catch { /* cosmetic only */ } },
    configurable: true,
  });
  // Off takes everything drawn down at once and forgets the values it would
  // have swapped again; text already swapped stays until the page redraws it.
  Object.defineProperty(globalThis, '__lockeSetHighlight', {
    value: (on) => {
      off = on === false;
      try {
        if (!off) { repaint?.(); return; }
        pinned.length = 0;
        if (!supported()) return;
        CSS.highlights.delete(RED);
        CSS.highlights.delete(YELLOW);
        CSS.highlights.delete(GREEN);
        document.querySelectorAll('[data-locke-badges],[data-locke-fields]').forEach((n) => n.remove());
      } catch { /* cosmetic only */ }
    },
    configurable: true,
  });
  // Watch from the start, on every page: chat sites load the conversation
  // well after `load`, so a one-time check for tokens misses a reloaded
  // conversation's placeholders. Only the top frame — chat UIs render there.
  // Only on AI pages. Two triggers: the page is a known AI site at load
  // (shared/ai-surfaces.json → SONOMOS_WEB_HOSTS, the same host rule as
  // shim.js `isAiHost`), so a reopened conversation greens at once; or the
  // shim screens a request here (`__lockeMarkAiPage`), which covers any AI
  // page Locke screens, listed or not. A placeholder on any other page is not
  // ours to mark.
  const onAiSite = () => {
    const h = String(location.hostname || '').replace(/\.+$/, '').toLowerCase();
    return !!h && (globalThis.SONOMOS_WEB_HOSTS || []).some((k) => {
      const known = String(k).replace(/\.+$/, '').toLowerCase();
      return h === known || h.endsWith(`.${known}`);
    });
  };
  if (supported() && window.top === window.self && onAiSite()) {
    const start = () => { try { ensureStyle(); watchPlaceholders(); } catch { /* cosmetic only */ } };
    if (document.body) start();
    else addEventListener('DOMContentLoaded', start, { once: true });
  }
})();
