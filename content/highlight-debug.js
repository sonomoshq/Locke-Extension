// Copyright © 2026 Sonomos, Inc. All rights reserved.
// DEV BUILDS ONLY. scripts/store-build.mjs drops this file and its manifest
// entry from every store/prod build; the highlight itself
// (content/swap-highlight.js) works the same without it.
//
// Runs in the page's MAIN world just before content/swap-highlight.js, which
// takes the hook below once and deletes the global.
(() => {
  let clipOf, typeOf, rangeOf;

  // `SONOMOS_DEBUG = true` in the page's console (the same switch shim.js
  // reads) logs one line per red hit: what element it is in and every
  // visibility signal we could have checked. Shapes only — never the value,
  // never the placeholder (shim.js "WHAT MAY BE LOGGED").
  const debugOn = () => globalThis.SONOMOS_DEBUG === true;

  function describe(el) {
    if (!el) return 'none';
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return (el.tagName || '?').toLowerCase() + (el.id ? `#${el.id}` : '') + (cls ? `.${cls}` : '');
  }

  function probe(kind, el, rect, pair, i) {
    const cs = getComputedStyle(el);
    const c = clipOf(el);
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    const top = document.elementFromPoint(cx, cy);
    let opacity = 1;
    for (let a = el; a && a.nodeType === 1; a = a.parentElement) opacity *= Number(getComputedStyle(a).opacity) || 0;
    return {
      kind, i, len: pair.from.length, type: typeOf(pair.to) || 'none',
      el: describe(el),
      rect: `${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
      checkVisibility: typeof el.checkVisibility === 'function'
        ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) : 'n/a',
      opacity: Math.round(opacity * 100) / 100,
      visibility: cs.visibility, display: cs.display,
      inClip: cx >= c.left && cx <= c.right && cy >= c.top && cy <= c.bottom,
      hitTest: !top ? 'miss' : (top === el || el.contains(top) || top.contains(el)) ? 'self' : `covered-by:${describe(top)}`,
      ariaHidden: !!el.closest('[aria-hidden="true"]'),
    };
  }

  function debugHits(hits, fields) {
    if (!debugOn()) return;
    try {
      const lines = [];
      hits.forEach((h, i) => {
        const r = rangeOf(h.node, h.start, h.pair.from.length).getClientRects()[0];
        if (r) lines.push(probe('text', h.node.parentElement, r, h.pair, i));
      });
      fields.forEach((h, i) => {
        if (h.el && h.rects[0]) lines.push(probe('field', h.el, h.rects[0], h.pair, i));
      });
      for (const f of lines) {
        let out = '[sonomos] reason=highlight-hit';
        for (const [k, v] of Object.entries(f)) out += ` ${k}=${/[\s"=]/.test(String(v)) ? JSON.stringify(String(v)) : v}`;
        console.debug(out);
      }
    } catch { /* debug only */ }
  }


  Object.defineProperty(globalThis, '__sonomosHighlightDebug', {
    configurable: true,
    value: (hits, fields, helpers) => {
      ({ clipOf, typeOf, rangeOf } = helpers);
      debugHits(hits, fields);
    }
  });
})();
