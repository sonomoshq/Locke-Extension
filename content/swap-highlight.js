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
// While the person is still typing on an AI site, the same red and yellow show
// in the message box (see "while typing"). That part only paints.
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
    // A constructed sheet is CSSOM, not an inline <style>, so page CSP that
    // forbids inline styles does not stop it.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      `::highlight(${RED}){background-color:rgba(239,68,68,.35);text-decoration:underline wavy rgb(220,38,38);}` +
      `::highlight(${YELLOW}){background-color:rgba(250,204,21,.45);text-decoration:underline wavy rgb(202,138,4);}` +
      `::highlight(${LIVE_RED}){background-color:rgba(239,68,68,.35);text-decoration:underline wavy rgb(220,38,38);}` +
      `::highlight(${LIVE_YELLOW}){background-color:rgba(250,204,21,.45);text-decoration:underline wavy rgb(202,138,4);}` +
      `::highlight(${GREEN}){background-color:rgba(34,197,94,.35);}`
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
          height: q.height + 'px', borderRadius: '2px', boxSizing: 'border-box',
          background: green ? 'rgb(220,252,231)' : isYellow(h.pair.to) ? 'rgba(250,204,21,.45)' : 'rgba(239,68,68,.35)',
          borderBottom: green ? '0' : isYellow(h.pair.to) ? '2px solid rgb(202,138,4)' : '2px solid rgb(220,38,38)',
          font: h.font, lineHeight: q.height + 'px',
          color: 'rgb(21,128,61)', whiteSpace: 'nowrap', overflow: 'hidden',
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
        font: '600 11px/16px system-ui,sans-serif', padding: '0 6px', borderRadius: '4px',
        color: isYellow(h.pair.to) ? 'rgb(66,32,6)' : '#fff',
        background: isYellow(h.pair.to) ? 'rgb(250,204,21)' : 'rgb(220,38,38)', boxShadow: '0 1px 2px rgba(0,0,0,.25)',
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

  // ---- while typing: the same colours before Send ---------------------------
  //
  // On an AI site, once the person types or pastes into the message box (a
  // contenteditable or a <textarea>), its text goes to the desktop app in
  // pieces through `ask` (content/shim.js askLive, over the private port) and
  // the values that come back are painted red or yellow. Looking only: nothing
  // here writes in the box, and what is sent is still held and screened as
  // always, whatever was or was not painted. No answer means no paint.
  //
  // Answers are kept only for text still in the box, in memory; an empty box
  // forgets them all.
  const LIVE_RED = 'locke-live';
  const LIVE_YELLOW = 'locke-live-yellow';
  const LIVE_PAUSE_MS = 350;       // typing must stop this long before a check
  const LIVE_MAX_WAIT_MS = 1500;   // but someone who never stops still gets one
  const LIVE_PIECE_MIN = 1200;     // a piece ends at the first line end after this
  const LIVE_PIECE_MAX = 4000;
  const LIVE_MAX_TEXT = 60_000;    // a pasted book is not highlighted
  const LIVE_MAX_KNOWN = 200;
  const LIVE_RETRY_MS = 15_000;    // after a failure, doubling up to the next
  const LIVE_RETRY_MAX_MS = 300_000;
  const LIVE_UNSUPPORTED_MS = 600_000; // the installed desktop app is too old
  const BLOCK = /^(?:P|DIV|LI|UL|OL|PRE|BLOCKQUOTE|H[1-6]|TABLE|TR|TD|TH|SECTION|ARTICLE)$/;

  const live = { ask: null, box: null, observer: null, answers: objCreate(null), known: [], asking: false,
    timer: 0, firstEdit: 0, notBefore: 0, retryMs: LIVE_RETRY_MS, painting: 0, layer: null, boxKey: '', poll: 0, held: 0 };

  // The box's text, with where each text node of an editor starts in it.
  function readBox(el) {
    if (el.tagName === 'TEXTAREA') return { text: String(el.value || ''), nodes: null };
    let text = '';
    const nodes = [];
    const walk = (node) => {
      for (let c = node.firstChild; c && text.length <= LIVE_MAX_TEXT; c = c.nextSibling) {
        if (c.nodeType === 3) { put(nodes, { node: c, at: text.length }); text += c.data; continue; }
        if (c.nodeType !== 1) continue;
        if (c.tagName === 'BR') { text += '\n'; continue; }
        if (c.getAttribute('contenteditable') === 'false') { text += ' '; continue; }
        const block = BLOCK.test(c.tagName);
        if (block && text && text[text.length - 1] !== '\n') text += '\n';
        walk(c);
        if (block && text && text[text.length - 1] !== '\n') text += '\n';
      }
    };
    walk(el);
    return { text, nodes };
  }

  // Cut at line ends, so an edit re-checks its own piece and not the rest.
  function piecesOf(text) {
    const out = [];
    for (let at = 0; at < text.length;) {
      let end = text.length;
      if (end - at > LIVE_PIECE_MIN) {
        const line = indexOf(text, '\n', at + LIVE_PIECE_MIN);
        if (line !== -1) end = line + 1;
        if (end - at > LIVE_PIECE_MAX) {
          end = at + LIVE_PIECE_MAX;
          const space = text.lastIndexOf(' ', end);
          if (space > at + LIVE_PIECE_MIN) end = space + 1;
        }
      }
      put(out, { at, text: slice(text, at, end) });
      at = end;
    }
    return out;
  }

  // A piece not checked yet still shows the values already found, so an edit
  // does not blink every colour off until the next answer.
  function knownIn(text) {
    const out = [];
    for (let i = 0; i < live.known.length; i++) {
      const { from, to } = live.known[i];
      for (let at = indexOf(text, from); at !== -1; at = indexOf(text, from, at + from.length)) {
        if (isWord(text[at - 1]) && isWord(from[0])) continue;
        if (isWord(text[at + from.length]) && isWord(from[from.length - 1])) continue;
        put(out, { start: at, end: at + from.length, to });
      }
    }
    return out;
  }

  // The shim's answer, kept only where it fits the text it is about.
  function checkedSpans(spans, text) {
    const out = [];
    for (let i = 0; i < (isArray(spans) ? spans.length : 0); i++) {
      const s = spans[i];
      if (!isArray(s) || !(s[0] >= 0 && s[1] > s[0] && s[1] <= text.length) || !typeOf(s[2])) continue;
      put(out, { start: s[0], end: s[1], to: s[2] });
    }
    return out;
  }

  function clearLive() {
    try { CSS.highlights.delete(LIVE_RED); CSS.highlights.delete(LIVE_YELLOW); } catch { /* cosmetic only */ }
    live.layer?.remove();
    live.layer = null;
    live.boxKey = '';
  }
  function forgetLive() {
    clearLive();
    clearTimeout(live.timer);
    clearInterval(live.poll);
    live.timer = live.poll = live.firstEdit = 0;
    live.answers = objCreate(null);
    live.known = [];
  }

  // Two places in the box's text → a Range (a value may cross text nodes).
  function liveRange(nodes, start, end) {
    let a = null, b = null;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i], stop = n.at + n.node.data.length;
      if (!a && start >= n.at && start < stop) a = n;
      if (end > n.at && end <= stop) { b = n; break; }
    }
    if (!a || !b) return null;
    const r = document.createRange();
    r.setStart(a.node, start - a.at);
    r.setEnd(b.node, end - b.at);
    return r;
  }

  function paintLive() {
    const el = live.box;
    if (off || live.held || !el) return;
    if (!el.isConnected) { forgetLive(); return; }
    const { text, nodes } = readBox(el);
    if (!text.trim() || text.length > LIVE_MAX_TEXT) { forgetLive(); return; }
    const answers = objCreate(null), found = [];
    const pieces = piecesOf(text);
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (live.answers[p.text]) answers[p.text] = live.answers[p.text];
      const spans = live.answers[p.text] || knownIn(p.text);
      for (let j = 0; j < spans.length; j++) {
        put(found, { start: p.at + spans[j].start, end: p.at + spans[j].end, to: spans[j].to });
      }
    }
    live.answers = answers;
    if (!nodes) { paintLiveField(el, text, found); return; }
    const red = [], yellow = [];
    for (let i = 0; i < found.length; i++) {
      const r = liveRange(nodes, found[i].start, found[i].end);
      if (r) put(isYellow(found[i].to) ? yellow : red, r);
    }
    if (yellow.length) CSS.highlights.set(LIVE_YELLOW, new Highlight(...yellow)); else CSS.highlights.delete(LIVE_YELLOW);
    if (red.length) CSS.highlights.set(LIVE_RED, new Highlight(...red)); else CSS.highlights.delete(LIVE_RED);
  }

  // A <textarea> has no text nodes to paint, so it gets the tinted boxes, and
  // they are redrawn when it moves, scrolls or changes.
  function paintLiveField(el, text, found) {
    const r = el.getBoundingClientRect();
    const hidden = r.width <= 0 || r.height <= 0 || underDialog(el, r);
    const hits = [];
    for (let i = 0; !hidden && i < found.length; i++) {
      const rects = fieldRects(el, found[i].start, found[i].end - found[i].start);
      if (rects.length) put(hits, { rects, pair: { to: found[i].to }, font: '' });
    }
    const next = hits.length ? paintBoxes(hits, false) : null;
    live.layer?.remove();
    live.layer = next;
    live.boxKey = fieldKey(el);
    if (!live.poll) live.poll = setInterval(watchLiveField, FIELD_CHECK_MS);
  }
  // Our layer sits above everything: never paint over a dialog the page opened.
  function underDialog(el, r) {
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const dialog = top?.closest?.('dialog,[role="dialog"],[aria-modal="true"]');
    return !!dialog && !dialog.contains(el);
  }
  const fieldKey = (el) => {
    const r = el.getBoundingClientRect();
    return `${underDialog(el, r)}|${r.left}|${r.top}|${r.width}|${r.height}|${el.scrollTop}|${el.scrollLeft}|${el.value}`;
  };
  function watchLiveField() {
    try {
      const el = live.box;
      if (!el || el.tagName !== 'TEXTAREA') { clearInterval(live.poll); live.poll = 0; return; }
      if (live.held) return;
      if (el.isConnected && fieldKey(el) === live.boxKey) return;
      const typed = !live.boxKey.endsWith(`|${el.value}`);
      paintLive();
      if (typed && live.poll) scheduleLive();
    } catch { /* cosmetic only */ }
  }

  function onLiveEdit() {
    if (off) return;
    if (!live.painting) {
      live.painting = setTimeout(() => {
        live.painting = 0;
        try { paintLive(); } catch { /* cosmetic only */ }
      }, 30);
    }
    scheduleLive();
  }

  function scheduleLive() {
    const now = performance.now();
    if (!live.firstEdit) live.firstEdit = now;
    const at = Math.max(live.notBefore, Math.min(now + LIVE_PAUSE_MS, live.firstEdit + LIVE_MAX_WAIT_MS));
    clearTimeout(live.timer);
    live.timer = setTimeout(() => {
      live.timer = 0;
      try { checkLive(); } catch { /* cosmetic only */ }
    }, Math.max(0, at - now));
  }

  // One piece at a time, and never more than half the time: a slow computer
  // spends as long resting as it did checking.
  function checkLive() {
    if (off || live.asking || !live.box?.isConnected) return;
    if (live.held) { scheduleLive(); return; }
    live.firstEdit = 0;
    const { text } = readBox(live.box);
    if (!text.trim() || text.length > LIVE_MAX_TEXT) return;
    const pieces = piecesOf(text);
    let piece = null;
    for (let i = 0; i < pieces.length && !piece; i++) {
      if (pieces[i].text.trim() && !live.answers[pieces[i].text]) piece = pieces[i];
    }
    if (!piece) return;
    const asked = performance.now();
    live.asking = true;
    live.ask(piece.text, (answer) => {
      live.asking = false;
      try {
        const now = performance.now();
        if (answer?.refused) { forgetLive(); return; }   // not here, or not now
        if (!answer?.spans) {
          if (answer?.code === 'preview-busy') { live.notBefore = now + 1000; scheduleLive(); return; }
          live.notBefore = now + (answer?.code === 'preview-unsupported' ? LIVE_UNSUPPORTED_MS : live.retryMs);
          live.retryMs = Math.min(live.retryMs * 2, LIVE_RETRY_MAX_MS);
          return;
        }
        live.retryMs = LIVE_RETRY_MS;
        live.notBefore = now + (now - asked);
        // Sent or cleared while we waited: nothing to paint, nothing to keep.
        if (off || !live.box?.isConnected || !readBox(live.box).text.trim()) return;
        const spans = checkedSpans(answer.spans, piece.text);
        live.answers[piece.text] = spans;
        for (let i = 0; i < spans.length; i++) learn(slice(piece.text, spans[i].start, spans[i].end), spans[i].to);
        paintLive();
        scheduleLive();
      } catch { /* cosmetic only */ }
    });
  }
  function learn(from, to) {
    if (from.length < 2 || live.known.length >= LIVE_MAX_KNOWN) return;
    for (let i = 0; i < live.known.length; i++) if (live.known[i].from === from) return;
    put(live.known, { from, to });
  }

  // The message box an event happened in: the whole editor, not the paragraph.
  function boxOf(event) {
    let el = event.target;
    if (el?.nodeType === 3) el = el.parentElement;
    if (!el || el.nodeType !== 1) return null;
    if (el.tagName === 'TEXTAREA') return el;
    if (el.tagName === 'INPUT' || !el.isContentEditable) return null;
    while (el.parentElement?.isContentEditable) el = el.parentElement;
    return el;
  }

  function startLive(ask) {
    if (live.ask || !supported()) return;
    live.ask = ask;
    const onType = (event) => {
      try {
        if (off || event.isTrusted !== true) return; // the page's own events are not a person typing
        const el = boxOf(event);
        if (!el) return;
        if (el !== live.box) {
          forgetLive();
          live.observer?.disconnect();
          live.box = el;
          if (el.tagName !== 'TEXTAREA') {
            live.observer = live.observer || new MutationObserver(onLiveEdit);
            live.observer.observe(el, { childList: true, subtree: true, characterData: true });
          }
        }
        ensureStyle();
        onLiveEdit();
      } catch { /* cosmetic only */ }
    };
    addEventListener('input', onType, true);
    addEventListener('paste', onType, true);
    addEventListener('drop', onType, true);
  }

  // `done` tells the shim the show is over; it does not await our promise.
  async function showSwap(origBytes, newBytes, heldAt, guardSwaps, done) {
    let held = false;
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
      live.held++; // the show paints these values itself
      held = true;
      clearLive();
      if (hits.length) {
        const red = [], yellow = [];
        for (let i = 0; i < hits.length; i++) {
          put(isYellow(hits[i].pair.to) ? yellow : red, rangeOf(hits[i].node, hits[i].start, hits[i].pair.from.length));
        }
        // Red is set last, so it wins where the two overlap.
        if (yellow.length) CSS.highlights.set(YELLOW, new Highlight(...yellow));
        if (red.length) CSS.highlights.set(RED, new Highlight(...red));
      }
      let badges = null, boxes = null;
      try {
        const all = [];
        for (let i = 0; i < hits.length; i++) put(all, hits[i]);
        for (let i = 0; i < fields.length; i++) put(all, fields[i]);
        badges = showBadges(all);
        if (fields.length) boxes = paintBoxes(fields, false);
      } catch { /* cosmetic only */ }
      const sinceEnter = typeof heldAt === 'number' ? performance.now() - heldAt : 0;
      await sleep(Math.max(MIN_RED_MS, PACE.target - sinceEnter));
      CSS.highlights.delete(RED);
      CSS.highlights.delete(YELLOW);
      badges?.remove();
      boxes?.remove();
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
      if (held && --live.held === 0 && live.box) onLiveEdit();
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
  Object.defineProperty(globalThis, '__lockeLive', { value: startLive, configurable: true });
  // Off takes everything drawn down at once and forgets the values it would
  // have swapped again; text already swapped stays until the page redraws it.
  Object.defineProperty(globalThis, '__lockeSetHighlight', {
    value: (on) => {
      off = on === false;
      try {
        if (!off) { repaint?.(); return; }
        pinned.length = 0;
        forgetLive();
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
