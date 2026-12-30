// Copyright © 2026 Sonomos, Inc. All rights reserved.
// The pictures. render.mjs opens index.html?shot=<name>[&safari=1] for each.
const q = new URLSearchParams(location.search);
const safari = q.has('safari');

const MARK = (ink = '#1a1a1a', style = '') => `<svg style="${style}" viewBox="37.78 43.86 303.93 650.73"><g fill="${ink}"><path d="M 300.68 694.59 L 81.92 694.59 C 57.58 694.59 37.78 674.78 37.78 650.44 L 37.78 88.02 C 37.78 63.68 57.58 43.88 81.92 43.88 L 186.77 43.88 L 186.77 84.67 L 81.92 84.67 C 80.07 84.67 78.56 86.18 78.56 88.02 L 78.56 650.45 C 78.56 652.3 80.07 653.8 81.92 653.8 L 300.68 653.8 L 300.68 694.59 Z"/><path d="M 341.7 88.03 L 341.7 157.12 L 300.91 157.12 L 300.91 88.03 C 300.91 86.16 299.41 84.64 297.53 84.64 L 227.66 84.64 L 227.66 43.86 L 297.53 43.86 C 321.88 43.86 341.7 63.68 341.7 88.03 Z"/><path d="M 300.91 198.24 L 341.7 198.24 L 341.7 655.11 L 300.91 655.11 Z"/></g><circle cx="189.63" cy="194.72" r="72.51" fill="#ff3131"/><circle cx="189.63" cy="373.33" r="72.51" fill="#ffda43"/><circle cx="189.63" cy="551.93" r="72.51" fill="#06b45d"/></svg>`;
const BRAND = (style, ink = '#f3f4f1', cls = '') => `<p class="brand ${cls}" style="${style}">${MARK(ink)}<span>Locke</span></p>`;
const line = (d, size, color, w = 2) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

// One message, as typed and as sent. 4111 1111 1111 1111 is the card
// companies' own test number.
const SAY = (name, card) => `Email ${name} about the charge on ${card}.`;
const TYPED = SAY('<mark class="yellow">Maria Lopez</mark>', '<mark class="red">4111 1111 1111 1111</mark>');
const SENT = SAY('<mark>Name</mark>', '<mark>Card number</mark>');
/** The chat box with the message in it. `u` is its scale. */
const CHAT = (left, top, w, u) => `<div class="box" style="left:${left}px;top:${top}px;width:${w}px;padding:${34 * u}px ${40 * u}px ${98 * u}px;border-radius:${28 * u}px">
  <p class="words" style="font-size:${42 * u}px;line-height:1.52">${SENT}</p>
  <span class="clip" style="left:${38 * u}px;bottom:${32 * u}px">${line('<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>', 30 * u, '#7a8085', 1.8)}</span>
  <span class="send" style="right:${26 * u}px;bottom:${24 * u}px;width:${54 * u}px;height:${54 * u}px">${line('<path d="m5 12 7-7 7 7M12 19V5"/>', 28 * u, '#fff', 2.4)}</span></div>`;

const SHOTS = {
  // 1. What it is for.
  hide: [1280, 800, 'dawn', '--top:352px', () => `
    ${BRAND('top:64px', undefined, 'mid')}
    <h1 class="mid" style="top:124px;font-size:92px">Hide your secrets<br>from AI</h1>
    ${CHAT(200, 392, 880, 1)}
    <p class="mid sub" style="bottom:52px;font-size:28px;font-weight:600;color:#0a2f20">Needs the Locke app</p>`],

  // 2. The app comes first. The popup says so itself.
  app: [1280, 800, 'day', '', () => `
    <h1 style="left:86px;top:${safari ? 262 : 250}px;font-size:84px">First, get the<br>Locke app</h1>
    <p class="sub" style="left:90px;top:${safari ? 464 : 452}px;font-size:28px;color:var(--mute)">${safari ? 'This extension comes with it.' : 'This extension can’t work without it.<br>For Windows and Linux, at sonomos.ai'}</p>
    <div class="pop" style="left:682px;top:94px;width:320px;height:382px;transform:scale(1.6)"><iframe src="/popup/popup.html?art=${safari ? 'closed' : 'new'}" width="320" height="416"></iframe></div>`],

  // 3. What it does.
  sees: [1280, 800, 'day', '', () => `
    <div style="left:640px;top:0;width:640px;height:800px;background:#0b3b28"></div>
    <h1 style="left:70px;top:170px;font-size:80px">You type</h1>
    <h1 style="left:710px;top:170px;font-size:80px;color:#f3f4f1">AI sees</h1>
    ${[[72, TYPED], [712, SENT]].map(([x, t]) => `<div class="box" style="left:${x}px;top:304px;width:496px;height:280px;padding:38px 40px;border-radius:28px"><p class="words" style="font-size:42px;line-height:1.58">${t}</p></div>`).join('')}`],

  // 4. The app's own list.
  hid: [1280, 800, 'dawn', '--top:300px', () => `
    ${BRAND('top:64px', undefined, 'mid')}
    <h1 class="mid" style="top:124px;font-size:92px">See what it hid</h1>
    <img src="app-latest.png" style="left:120px;top:312px;width:1040px;border-radius:25px;box-shadow:0 24px 48px -32px rgb(4 40 26 / .55)">`],

  // The small tile, often seen at half this size.
  tile: [440, 280, 'dawn', '--top:196px;--k:.5;--r:620px', () => `
    ${BRAND('top:82px;font-size:74px;letter-spacing:-.04em', undefined, 'mid')}
    <p class="mid sub" style="top:164px;font-size:25px">Hide your secrets from AI</p>`],

  // The wide tile.
  wide: [1400, 560, 'dawn', '--top:440px;--k:.9;--r:2100px', () => `
    ${BRAND('left:80px;top:70px')}
    <h1 style="left:77px;top:138px;font-size:86px">Hide your<br>secrets<br>from AI</h1>
    <p class="sub" style="left:80px;top:432px;font-size:28px">Needs the Locke app</p>
    ${CHAT(680, 148, 640, .95)}`],

  // Listing icons.
  icon: [+q.get('size'), +q.get('size'), '', '', () => {
    const size = +q.get('size'), pad = +q.get('pad') || 0, box = size - 2 * pad;
    return `<div style="left:${pad}px;top:${pad}px;width:${box}px;height:${box}px;border-radius:${pad ? box * .22 : 0}px;background:#fff;display:grid;place-items:center">${MARK('#1a1a1a', `height:${box * (pad ? .8 : .74)}px`)}</div>`;
  }]
};

const [w, h, ground, vars, draw] = SHOTS[q.get('shot')];
const art = document.getElementById('art');
art.className = ground;
art.style.cssText = `width:${w}px;height:${h}px;${vars}`;
art.innerHTML = draw();
