// The phone layout (D24): a list of groups and projects instead of the 3D board. Tapping a
// project opens its kanban board (the project modal), which gets the whole screen; the console
// is a sheet behind a button. Everything else is the normal app, restyled by `body.mobile`.
//
// Used when the window is narrow, or forced with `?m=1` (off: `?m=0`; remembered).

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const base = (name) => name.split('/').pop();
const byName = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());

/** Below this width the desktop layout is too cramped. It covers the desktop app's old
 *  900 px minimum width, so a browser, PWA or desktop window can all reach the phone app. */
export const MOBILE_MAX_WIDTH = 900;
export const MOBILE_QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`;

/** Phone layout on? `?m=1` / `?m=0` decide (and stick); else the window width. Pure, for tests. */
export function mobileLayout({ query = null, stored = null, narrow = false }) {
  if (query === '1' || query === '0') return query === '1';
  if (stored === '1' || stored === '0') return stored === '1';
  return !!narrow;
}

/** Phone layout on? `?m=1` / `?m=0` decide (and stick); else the window width. */
export function wantMobile() {
  const q = new URLSearchParams(location.search).get('m');
  let stored = null;
  try { stored = localStorage.getItem('hotswap.mobile'); } catch { /* private mode */ }
  if (q === '1' || q === '0') {
    try { if (stored !== q) localStorage.setItem('hotswap.mobile', q); } catch { /* private mode */ }
    stored = q;
  }
  return mobileLayout({ query: q, stored, narrow: matchMedia(MOBILE_QUERY).matches });
}

const collapsed = () => { try { return new Set(JSON.parse(localStorage.getItem('hotswap.mcollapsed') ?? '[]')); } catch { return new Set(); } };
const saveCollapsed = (s) => { try { localStorage.setItem('hotswap.mcollapsed', JSON.stringify([...s])); } catch { /* private mode */ } };

function row(c, selectedId, color) {
  const bits = [];
  if (c.case) bits.push('Sandbox · tap to open');
  else {
    if (c.active_phase) bits.push(esc(c.active_phase));
    if (c.open_items) bits.push(`${c.open_items} open`);
    if (c.git?.dirty && !c.git.plan_only) bits.push('uncommitted');
  }
  // The ⋯ is the board's right-click menu (colour, rename, hide, group…): no right-click on a phone.
  return `<div class="mwrap"><button class="mrow${c.id === selectedId ? ' on' : ''}" data-id="${esc(c.id)}">
    <i class="mchip" style="background:${color(c)}"></i>
    <span class="mname">${esc(base(c.name))}</span>
    <span class="mmeta">${bits.join(' · ')}</span>
    ${c.next_step ? `<span class="mnext">${esc(c.next_step)}</span>` : ''}</button>
    <button class="mmore" data-menu="${esc(c.id)}" aria-label="Menu for ${esc(base(c.name))}">⋯</button></div>`;
}

/** Fill `#mlist`. `onOpen(card)` is a tap on a project (null: back from the sandbox); `color(card)` a CSS colour. */
export function renderMobileList(el, opts) {
  const { cards, sandbox, query, selectedId, onOpen, color, within, onMenu } = opts;
  const q = (query ?? '').trim().toLowerCase();
  const all = [...cards.values()].filter((c) => !c.hidden);
  const inSandbox = (c) => c.group === sandbox;
  const projects = all.filter((c) => !c.is_group && (sandbox ? inSandbox(c) : !c.group));
  const groups = sandbox ? [] : all.filter((c) => c.is_group);
  const fresh = (c) => !within || (c.last_active ?? 0) >= Date.now() / 1000 - within;
  const match = (c) => fresh(c) && (!q || c.name.toLowerCase().includes(q) || (c.next_step ?? '').toLowerCase().includes(q));
  const shut = collapsed();

  const branch = (g, depth) => {
    const kids = groups.filter((x) => x.parent === g.name).sort(byName);
    const mine = projects.filter((c) => c.parent === g.name).sort(byName);
    const inner = kids.map((k) => branch(k, depth + 1)).join('') + mine.filter(match).map((c) => row(c, selectedId, color)).join('');
    if (!inner && (q || within)) return '';
    const open = q || !shut.has(g.name);
    return `<section class="mgroup d${depth}"><div class="mwrap"><button class="mghead" data-group="${esc(g.name)}" aria-expanded="${open}">
      <i class="mchip" style="background:${color(g)}"></i><span>${esc(base(g.name))}</span><span class="mcount">${mine.length + kids.length}</span><b>${open ? '▾' : '▸'}</b></button>
      <button class="mmore" data-menu="${esc(g.id)}" aria-label="Menu for ${esc(base(g.name))}">⋯</button></div>
      ${open ? `<div class="mbody">${inner || '<div class="dim small mempty">Empty</div>'}</div>` : ''}</section>`;
  };

  const top = groups.filter((g) => !g.parent).sort(byName).map((g) => branch(g, 0)).join('');
  const loose = projects.filter((c) => !c.parent).filter(match).sort(byName).map((c) => row(c, selectedId, color)).join('');
  el.innerHTML = `<div class="mtools"><button data-board-menu>＋ New project · board menu</button></div>${sandbox ? `<button class="mrow mback" data-back>← All projects</button>` : ''}${top}${loose ? `<section class="mgroup d0"><div class="mghead plain"><span>Projects</span></div><div class="mbody">${loose}</div></section>` : ''}
    ${!top && !loose ? '<div class="dim mempty">Nothing here.</div>' : ''}`;

  el.querySelectorAll('.mrow[data-id]').forEach((b) => { b.onclick = () => onOpen(cards.get(b.dataset.id)); });
  el.querySelectorAll('[data-group]').forEach((b) => {
    b.onclick = () => {
      const s = collapsed();
      s.has(b.dataset.group) ? s.delete(b.dataset.group) : s.add(b.dataset.group);
      saveCollapsed(s);
      renderMobileList(el, opts);
    };
  });
  el.querySelectorAll('[data-menu]').forEach((b) => {
    b.onclick = (e) => { e.stopPropagation(); const r = b.getBoundingClientRect(); onMenu?.([cards.get(b.dataset.menu)], r.right, r.bottom); };
  });
  el.querySelector('[data-board-menu]').onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); onMenu?.([], r.left, r.bottom); };
  // Long-press is the touch for right-click (iOS never sends contextmenu).
  el.querySelectorAll('.mwrap').forEach((w) => longPress(w, (x, y) => { const b = w.querySelector('[data-menu]'); onMenu?.([cards.get(b.dataset.menu)], x, y); }));
  el.querySelector('[data-back]')?.addEventListener('click', () => onOpen(null));
}

/** Call `fn(x, y)` when `el` is held ~0.5 s without moving (a scroll cancels it). */
function longPress(el, fn) {
  let t = null, x0 = 0, y0 = 0, fired = false;
  const stop = () => { clearTimeout(t); t = null; };
  el.addEventListener('touchstart', (e) => {
    const p = e.touches[0]; x0 = p.clientX; y0 = p.clientY; fired = false;
    t = setTimeout(() => { t = null; fired = true; navigator.vibrate?.(15); fn(x0, y0); }, 500);
  }, { passive: true });
  el.addEventListener('touchmove', (e) => { const p = e.touches[0]; if (Math.hypot(p.clientX - x0, p.clientY - y0) > 8) stop(); }, { passive: true });
  el.addEventListener('touchend', (e) => { stop(); if (fired && e.cancelable) e.preventDefault(); }); // no tap after the hold
  el.addEventListener('touchcancel', stop);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

/** The modal is up: the top bar drops its search row (body.mmodal) to leave room. */
export function mobileModal(open) {
  const was = document.body.classList.contains('mmodal');
  document.body.classList.toggle('mmodal', open && document.body.classList.contains('mobile'));
  if (open && !was) curCol = null; // a project opens on its first column
}

/** A count on the Queue button: questions agents are waiting on. */
export function setMobileBadge(n) {
  const b = document.getElementById('mConsoleBtn');
  if (!b) return;
  b.dataset.n = n > 0 ? String(n) : '';
}

let curCol = null;
/** The kanban on a phone: a strip of column tabs (the columns sit side by side, a swipe apart)
 *  and a ⋯ on every card that opens the card menu (long-press is not reliable on iOS). Runs after
 *  each redraw of the modal, so the column you were in is scrolled back to. */
export function decorateKanban(modal) {
  const kb = modal.querySelector('.kanban');
  modal.querySelectorAll('.mcolbar').forEach((x) => x.remove());
  if (!kb) return;
  const cols = [...kb.querySelectorAll(':scope > .col[data-col]')];
  if (!cols.length) return;
  const name = (c) => c.querySelector('h3').firstChild.textContent.trim();
  const count = (c) => c.querySelector('h3 .n')?.textContent ?? '';
  const bar = document.createElement('nav');
  bar.className = 'mcolbar';
  bar.setAttribute('aria-label', 'Columns');
  bar.innerHTML = cols.map((c) => `<button data-c="${c.dataset.col}">${esc(name(c))}${count(c) !== '0' ? ` <b>${esc(count(c))}</b>` : ''}</button>`).join('');
  kb.before(bar);
  const go = (col, smooth) => {
    const c = cols.find((x) => x.dataset.col === col) ?? cols[0];
    kb.scrollTo({ left: c.offsetLeft - cols[0].offsetLeft, behavior: smooth ? 'smooth' : 'instant' });
  };
  const mark = () => {
    const mid = kb.scrollLeft + kb.clientWidth / 2 - cols[0].offsetLeft;
    const at = cols.reduce((b, c) => (Math.abs(c.offsetLeft - cols[0].offsetLeft + c.offsetWidth / 2 - mid) < Math.abs(b.offsetLeft - cols[0].offsetLeft + b.offsetWidth / 2 - mid) ? c : b));
    curCol = at.dataset.col;
    bar.querySelectorAll('button').forEach((b) => {
      const on = b.dataset.c === curCol;
      b.classList.toggle('on', on);
      if (on && !bar.classList.contains('inline')) bar.scrollTo({ left: b.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2, behavior: 'instant' });
    });
  };
  bar.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.c) go(b.dataset.c, true);
    else if (b.classList.contains('madd')) { curCol = 'Ready'; kb.querySelector('[data-add]')?.click(); }
  };
  let raf = 0;
  kb.onscroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(mark); }; // one handler per kanban
  go(curCol, false);
  mark();
  // New card: the column headers are hidden on a phone, so the ＋ lives in the strip.
  if (kb.querySelector('[data-add]')) bar.insertAdjacentHTML('afterbegin', '<button class="madd" aria-label="New card">＋ Card</button>');
  // Landscape: one row for phases and columns.
  const ph = modal.querySelector('.phasetabs');
  if (ph && matchMedia('(orientation: landscape) and (max-height: 500px)').matches) { bar.classList.add('inline'); ph.append(bar); }
  // Add / Cancel under the new-card box, Save / Cancel under an edit: no Enter or Esc on every keyboard.
  const keyTo = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const form = kb.querySelector('form.adder');
  if (form && !form.querySelector('.mfb')) {
    form.insertAdjacentHTML('beforeend', '<div class="mfb"><button type="submit" class="primary">Add</button><button type="button" data-no>Cancel</button></div>');
    form.querySelector('[data-no]').onclick = () => keyTo(form.querySelector('input'), 'Escape');
  }
  const edit = kb.querySelector('textarea.cardedit');
  if (edit && !edit.parentElement.querySelector('.mfb')) {
    edit.insertAdjacentHTML('afterend', '<div class="mfb"><button type="button" class="primary" data-yes>Save</button><button type="button" data-no>Cancel</button></div>');
    const fb = edit.parentElement.querySelector('.mfb');
    fb.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the box focused: leaving it saves
    fb.querySelector('[data-yes]').onclick = () => keyTo(edit, 'Enter');
    fb.querySelector('[data-no]').onclick = () => keyTo(edit, 'Escape');
  }
  for (const li of kb.querySelectorAll('li.card[data-key], li.owner-task[data-owner-row]')) {
    if (li.querySelector('.mmore')) continue;
    const b = document.createElement('button');
    b.className = 'mmore';
    b.textContent = '⋯';
    b.setAttribute('aria-label', 'Card actions');
    b.onclick = (e) => {
      e.stopPropagation();
      const r = b.getBoundingClientRect();
      li.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.right, clientY: r.bottom }));
    };
    li.append(b);
  }
}

// ---- Back button (D45): each layer that opens over the list (project, queue sheet, settings,
// menu, dialog) pushes a history entry; Back closes the top one instead of leaving the app.
const LAYERS = [ // top first: how to tell it is open, how to close it
  ['#newProject:not([hidden])', (e) => { e.hidden = true; }],
  ['#ctxmenu:not([hidden])', (e) => { e.hidden = true; }],
  ['dialog[open]', (e) => e.close('cancel')],
  ['#settings:not([hidden])', () => document.getElementById('settingsClose')?.click()],
  ['#console.sheet', (e) => e.classList.remove('sheet')],
  ['#modal.open', () => document.getElementById('mClose')?.click()],
];
/** More layers, below the ones above (the phone app's sheet and screens, F1). */
export function addLayers(list) { LAYERS.push(...list); }
export function initBackStack() {
  let depth = 0, skip = 0, queued = false;
  const open = () => LAYERS.filter(([q]) => document.querySelector(q)).length;
  const sync = () => {
    queued = false;
    const n = document.body.classList.contains('mobile') ? open() : 0;
    while (depth < n) { history.pushState({ hs: depth + 1 }, ''); depth++; }
    while (depth > n) { depth--; skip++; history.back(); } // closed by a button: drop its entry
  };
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(sync); } };
  new MutationObserver(later).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
  addEventListener('popstate', () => {
    if (skip) { skip--; return; }
    if (!depth) return;
    depth--;
    for (const [q, close] of LAYERS) { const e = document.querySelector(q); if (e) { close(e); break; } }
    later();
  });
}
