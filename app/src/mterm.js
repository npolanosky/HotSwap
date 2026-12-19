// Phone extras for the Terminal tab (D45): an input line and quick keys under the terminal (a
// phone has no Esc, Tab, Ctrl or arrows), a finger-drag that scrolls tmux's history, and font
// buttons. Used only with body.mobile; term.js hands over the live view through `current()`.

// Always shown (two rows of five with "Live" and "More"), then the rare ones behind "More".
const KEYS = [
  ['Esc', '\x1b'], ['Tab', '\t'], ['^C', '\x03'], ['↑', '\x1b[A'], ['↓', '\x1b[B'],
  ['←', '\x1b[D'], ['→', '\x1b[C'], ['⏎', '\r'],
];
const MORE = [['^D', '\x04'], ['PgUp', '\x1b[5~'], ['PgDn', '\x1b[6~'], ['Home', '\x1b[H'], ['End', '\x1b[F']];
const WHEEL_UP = '\x1b[<64;1;1M', WHEEL_DOWN = '\x1b[<65;1;1M';
const mobile = () => document.body.classList.contains('mobile');

/** Scroll tmux by wheel events (its mouse mode turns them into copy-mode scrolling; reaching the
 *  bottom leaves it). Without mouse reporting, PgUp/PgDn. */
// How far each view is scrolled back (wheel steps): tmux sits in copy mode there, and typed
// text would go to it instead of the shell, so anything sent first scrolls back to the end.
const back = new WeakMap();
const isBack = (term) => (back.get(term) ?? 0) > 0;
function wheel(c, up, n) {
  back.set(c.term, Math.max(0, (back.get(c.term) ?? 0) + (up ? n : -n)));
  const mouse = c.term.modes.mouseTrackingMode !== 'none';
  c.send((mouse ? (up ? WHEEL_UP : WHEEL_DOWN) : (up ? '\x1b[5~' : '\x1b[6~')).repeat(n));
}

/** A finger dragging on the terminal scrolls its history (a swipe down reads older output). */
export function touchScroll(host, term, send) {
  let y0 = null, acc = 0;
  const step = () => (host.clientHeight / term.rows) || 16;
  host.addEventListener('touchstart', (e) => { y0 = e.touches.length === 1 ? e.touches[0].clientY : null; acc = 0; }, { passive: true });
  host.addEventListener('touchmove', (e) => {
    if (y0 === null || e.touches.length !== 1) return;
    const y = e.touches[0].clientY;
    acc += y - y0; y0 = y;
    const n = Math.trunc(acc / step());
    if (!n) return;
    acc -= n * step();
    wheel({ term, send }, n > 0, Math.min(Math.abs(n), 20));
    syncLive();
  }, { passive: true });
}

let bar = null, input = null, cur = null;

/** Show `data`: first leave copy mode if the view is scrolled back. */
function sendKeys(data) {
  if (!cur) return;
  if (isBack(cur.term)) { goLive(); setTimeout(() => cur?.send(data), 60); } else cur.send(data);
}
function goLive() {
  if (!cur) return;
  wheel(cur, false, 400);
  back.set(cur.term, 0);
  syncLive();
}
function syncLive() { const b = bar?.querySelector('.mtlive'); if (b) b.hidden = !(cur && isBack(cur.term)); }

function build() {
  bar = document.createElement('div');
  bar.id = 'mtermbar';
  bar.hidden = true;
  bar.innerHTML = `<button type="button" class="mtlive" data-act="live" hidden>Scrolled back · tap to go live ⇣</button>
    <form class="mtline"><input type="text" id="mtIn" enterkeyhint="send" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Type here, then Send (empty = Enter)" aria-label="Send text to the terminal"><button type="submit" class="primary">Send</button></form>
    <div class="mtkeys" role="toolbar" aria-label="Terminal keys">${KEYS.map(([l], i) => `<button type="button" class="xk" data-k="${i}">${l}</button>`).join('')}
      <button type="button" class="xk" data-act="live">Live ⇣</button><button type="button" class="xk" data-act="more" aria-expanded="false">More ▴</button></div>
    <div class="mtkeys mtmore" hidden>${MORE.map(([l], i) => `<button type="button" class="xk" data-m="${i}">${l}</button>`).join('')}
      <button type="button" class="xk" data-act="smaller" aria-label="Smaller text">A−</button><button type="button" class="xk" data-act="bigger" aria-label="Bigger text">A+</button></div>`;
  document.body.append(bar);
  input = bar.querySelector('#mtIn');
  bar.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    if (!cur) return;
    const t = input.value;
    sendKeys(t ? `${t}\r` : '\r');
    input.value = '';
  };
  // Keep focus where it is (the text box, so the keyboard stays up) while a key is tapped.
  bar.addEventListener('pointerdown', (e) => { if (e.target.closest('.xk')) e.preventDefault(); });
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !cur || b.type === 'submit') return;
    if (b.dataset.k) sendKeys(KEYS[b.dataset.k][1]);
    else if (b.dataset.m) sendKeys(MORE[b.dataset.m][1]);
    else if (b.dataset.act === 'live') goLive();
    else if (b.dataset.act === 'more') {
      const m = bar.querySelector('.mtmore');
      m.hidden = !m.hidden;
      b.setAttribute('aria-expanded', String(!m.hidden));
      b.textContent = m.hidden ? 'More ▴' : 'More ▾';
    } else cur.zoom(b.dataset.act === 'bigger' ? 1.1 : 1 / 1.1);
  });
}

/** Show the bar while a terminal is on the page; sit above the on-screen keyboard. */
function sync(current) {
  const dialog = document.querySelector('dialog.paneView[open]');
  const root = dialog ?? document.body;
  const c = mobile() && (dialog || root.classList.contains('mmodal') || root.classList.contains('pterm')) ? current(root) : null;
  if (c && !bar) build();
  if (!bar) return;
  if (bar.parentElement !== root) root.append(bar);
  cur = c;
  bar.hidden = !c;
  syncLive();
  document.body.classList.toggle('mterm', !!c);
  if (c) document.documentElement.style.setProperty('--mtb', `${bar.offsetHeight}px`);
}

export function initTermBar(current) {
  setInterval(() => sync(current), 400);
  // The keyboard covers the bottom of the layout viewport (iOS never shrinks it, Chrome only the
  // visual one): --kb is how much, so the modal and the bar end above it.
  const vv = window.visualViewport;
  if (!vv) return;
  const kb = () => {
    const k = mobile() ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    document.documentElement.style.setProperty('--kb', `${k}px`);
    document.body.classList.toggle('kbd', k > 80);
  };
  vv.addEventListener('resize', kb);
  vv.addEventListener('scroll', kb);
}
