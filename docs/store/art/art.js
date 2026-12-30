// Copyright © 2026 Sonomos, Inc. All rights reserved.
// The pictures. render.mjs opens index.html?shot=<name>[&safari=1] for each.
const q = new URLSearchParams(location.search);
const safari = q.has('safari');

const MARK = (height, ink = '#1a1a1a', style = '') => `<svg class="mark" style="height:${height}px;${style}" viewBox="37.78 43.86 303.93 650.73"><g fill="${ink}"><path d="M 300.68 694.59 L 81.92 694.59 C 57.58 694.59 37.78 674.78 37.78 650.44 L 37.78 88.02 C 37.78 63.68 57.58 43.88 81.92 43.88 L 186.77 43.88 L 186.77 84.67 L 81.92 84.67 C 80.07 84.67 78.56 86.18 78.56 88.02 L 78.56 650.45 C 78.56 652.3 80.07 653.8 81.92 653.8 L 300.68 653.8 L 300.68 694.59 Z"/><path d="M 341.7 88.03 L 341.7 157.12 L 300.91 157.12 L 300.91 88.03 C 300.91 86.16 299.41 84.64 297.53 84.64 L 227.66 84.64 L 227.66 43.86 L 297.53 43.86 C 321.88 43.86 341.7 63.68 341.7 88.03 Z"/><path d="M 300.91 198.24 L 341.7 198.24 L 341.7 655.11 L 300.91 655.11 Z"/></g><circle cx="189.63" cy="194.72" r="72.51" fill="#ff3131"/><circle cx="189.63" cy="373.33" r="72.51" fill="#ffda43"/><circle cx="189.63" cy="551.93" r="72.51" fill="#06b45d"/></svg>`;
const MESSAGE = (style) => `<p class="bubble" style="${style}">I’m <b>Name</b> and my<br>card is <b>Card number</b></p>`;

const SHOTS = {
  // 1. What it is for.
  hide: [1280, 800, 'dark', () => `
    <h1 class="mid" style="top:92px;font-size:112px">Hide your secrets<br>from AI.</h1>
    ${MESSAGE('left:270px;top:384px;width:740px;padding:34px 56px;font-size:60px;line-height:1.72')}
    <p class="mid sub" style="bottom:50px;font-size:34px">Needs the Locke app</p>`],

  // 2. The app comes first.
  both: [1280, 800, 'pale', () => `
    <h1 class="mid" style="top:84px;font-size:112px">You need both.</h1>
    <svg style="left:0;top:0" width="1280" height="800" fill="none">
      <path d="M430 400H850" stroke="#0c7146" stroke-width="16"/>
      <path d="M578 352h34a14 14 0 0 1 14 14v68a14 14 0 0 1-14 14h-34a22 22 0 0 1-22-22v-52a22 22 0 0 1 22-22z" fill="#14181a"/>
      <path d="M626 380h26M626 420h26" stroke="#14181a" stroke-width="11"/>
      <path d="M660 352h42a22 22 0 0 1 22 22v52a22 22 0 0 1-22 22h-42a14 14 0 0 1-14-14v-68a14 14 0 0 1 14-14z" fill="#06b45d"/>
    </svg>
    <div class="tile" style="left:190px;top:270px;width:260px;height:260px;border-radius:58px">${MARK(196)}</div>
    <div class="tile" style="left:830px;top:270px;width:260px;height:260px;border-radius:58px"><svg width="160" height="160" viewBox="0 0 24 24" fill="none" stroke="#14181a" stroke-width="1.6" stroke-linejoin="round"><rect x="2" y="3.5" width="20" height="17" rx="3"/><path d="M2 8.6h20"/><g stroke="none"><circle cx="5.2" cy="6.1" r=".85" fill="#ff3131"/><circle cx="7.8" cy="6.1" r=".85" fill="#f2c714"/><circle cx="10.4" cy="6.1" r=".85" fill="#06b45d"/></g></svg></div>
    <div style="left:60px;top:566px;width:520px;text-align:center"><h1 style="font-size:50px">The Locke app</h1><p class="sub" style="margin-top:12px;font-size:32px;color:var(--mute)">on your computer</p></div>
    <div style="left:700px;top:566px;width:520px;text-align:center"><h1 style="font-size:50px">This extension</h1><p class="sub" style="margin-top:12px;font-size:32px;color:var(--mute)">in your browser</p></div>
    <p class="mid sub" style="bottom:36px;font-size:26px;color:var(--mute)">${safari ? 'The extension comes with the app' : 'Get the app at sonomos.ai, for Windows and Linux'}</p>`],

  // 3. How it works. The words sit beside the lights.
  light: [1280, 800, 'night', () => {
    const say = (y, color, word, text) => `<div style="left:600px;top:${y - 78}px"><h1 style="font-size:104px;color:${color}">${word}</h1><p class="sub" style="margin-top:6px;font-size:36px">${text}</p></div>`;
    return `${MARK(680, '#fff', 'left:196px;top:60px')}
      ${say(218, '#ff5a52', 'Stop.', 'Locke catches your message')}
      ${say(404, '#ffda43', 'Mask.', 'Locke hides what’s private')}
      ${say(591, '#2fd07f', 'Go.', 'The AI gets the rest')}`;
  }],

  // 4. The real popup.
  count: [1280, 800, 'dark', () => `
    <h1 class="mid" style="top:84px;font-size:112px">See it working.</h1>
    <div class="pop" style="left:352px;top:262px;width:320px;height:330px;transform:scale(1.8)"><iframe src="/popup/popup.html?art=masked" width="320" height="460"></iframe></div>`],

  // The small tile, often seen at half this size.
  tile: [440, 280, 'dark', () => `
    <div class="tile" style="left:36px;top:44px;width:112px;height:192px;border-radius:28px">${MARK(152)}</div>
    <div style="left:178px;top:72px"><h1 style="font-size:72px">Locke</h1><p class="sub" style="margin-top:12px;font-size:25px;line-height:1.2">Hide your secrets<br>from AI</p></div>`],

  // The wide tile.
  wide: [1400, 560, 'dark', () => `
    <h1 style="left:80px;top:112px;font-size:104px">Hide your<br>secrets<br>from AI.</h1>
    <p class="sub" style="left:86px;bottom:66px;font-size:30px">Needs the Locke app</p>
    ${MESSAGE('left:700px;top:152px;width:620px;padding:34px 48px;font-size:50px;line-height:1.76')}`],

  // Listing icons.
  icon: [+q.get('size'), +q.get('size'), '', () => {
    const size = +q.get('size'), pad = +q.get('pad') || 0, box = size - 2 * pad;
    return `<div style="left:${pad}px;top:${pad}px;width:${box}px;height:${box}px;border-radius:${pad ? box * .22 : 0}px;background:#fff;display:grid;place-items:center">${MARK(box * (pad ? .8 : .74))}</div>`;
  }]
};

const [w, h, ground, draw] = SHOTS[q.get('shot')];
const art = document.getElementById('art');
art.className = ground;
art.style.cssText = `width:${w}px;height:${h}px`;
art.innerHTML = draw();
