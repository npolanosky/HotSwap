// Live terminals on the tmux windows agents run in (D38), drawn with xterm.js. Each is a proper
// tmux client: it fills the space it's given at the chosen font size (Ctrl +/−/0, Ctrl+wheel),
// and tmux redraws the window to fit it. A view is keyed by where it shows and which pane
// (`modalAgents:%12`) and outlives redraws of the panel around it: the panel renders a
// placeholder (`data-term`, `data-tpane`), and mountTerms swaps the view's element back in.
// sweepTerms closes views no longer on the page.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { ClipboardAddon } from '@xterm/addon-clipboard';
import '@xterm/xterm/css/xterm.css';
import { api } from './api.js';
import { initTermBar, touchScroll } from './mterm.js';
import { clipboardProvider } from './termclip.js';
import { fitOnLook } from './termfit.js';

const views = new Map();
// Told when a view's tmux client exits (its pane or window closed): `(pane)`. The page then
// decides what to show instead (F6: the project's shell again).
const endListeners = new Set();
export function onViewEnd(fn) { endListeners.add(fn); }
const BASE_FONT = 13;
// The view you're typing in. Redraws (status changes, a refreshed kanban) take its element off
// the page, which drops focus without focusing anything else, so it's given back on remount.
// Focusing anything outside a terminal clears it.
let typingIn = null;
document.addEventListener('focusin', (e) => {
  typingIn = e.target.closest?.('.termScreen')?.closest('.term')?.dataset.key ?? null;
});
let zoom = Number(localStorage.getItem('hotswap.termZoom')) || 1;
const fontSize = () => Math.round(Math.max(6, Math.min(40, BASE_FONT * zoom)) * 10) / 10;

/** Ctrl+= / Ctrl+− / Ctrl+0 and Ctrl+wheel: every view, remembered. */
function setZoom(z) {
  zoom = Math.max(0.5, Math.min(3, z));
  try { localStorage.setItem('hotswap.termZoom', String(zoom)); } catch { /* private mode */ }
  for (const v of views.values()) {
    v.term.options.fontSize = fontSize();
    refit(v);
  }
}

const claim = fitOnLook(() => views.values(), (id, d) => api.termWrite(id, d).catch(() => {}));

// The phone's quick keys (mterm.js) act on the view you can see.
initTermBar((root) => {
  const v = [...views.values()].reverse().find((x) => x.opened && x.id && !x.ended && root.contains(x.host) && x.host.offsetParent);
  return v && { term: v.term, send: (d) => api.termWrite(v.id, d).catch(() => {}), zoom: (f) => setZoom(zoom * f) };
});

function theme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  return { background: v('--bg', '#121418'), foreground: v('--ink', '#d9dee7'), cursor: v('--accent', '#6fd3c4'), selectionBackground: v('--line', '#2b3039') };
}

/** Fit the screen above the pan controls and pass its rows and columns to tmux. */
function refit(v) {
  if (v.opened && v.screen.clientWidth && v.screen.clientHeight) v.fit.fit();
}

function create(key, pane) {
  const host = document.createElement('div');
  host.className = 'term';
  host.dataset.key = key;
  host.innerHTML = `<div class="termScreen"></div>
    <div class="termPan" role="group" aria-label="Terminal viewport">
      <button type="button" data-pan="left" disabled>Pan left</button>
      <button type="button" data-pan="right" disabled>Pan right</button>
      <button type="button" data-pan="follow" disabled>Follow cursor</button>
      <span role="status"></span>
    </div>`;
  const screen = host.querySelector('.termScreen');
  const pan = host.querySelector('.termPan');
  const panButtons = pan.querySelectorAll('button');
  const panStatus = pan.querySelector('[role="status"]');
  const term = new Terminal({ fontFamily: 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace', fontSize: fontSize(), cursorBlink: true, scrollback: 0, theme: theme() });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new ClipboardAddon(undefined, clipboardProvider())); // tmux's drag-select copies by OSC 52: land it on the local clipboard (J8: empty selection)
  const v = { host, screen, term, fit, pane, id: null, opened: false, closed: false };
  pan.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-pan]');
    if (!button || !v.id || v.ended) return;
    panStatus.textContent = '';
    try {
      await api.termPan(v.id, button.dataset.pan);
    } catch (err) {
      panStatus.textContent = `Couldn't move terminal view: ${String(err)}`;
    }
  });
  const start = async () => {
    const { cols, rows } = term;
    try {
      const id = await api.termOpen(pane, cols, rows, (m) => {
        if (m instanceof Uint8Array) term.write(m);
        else if (m?.end) {
          term.write('\r\n\x1b[2m[the tmux view ended]\x1b[0m\r\n');
          v.ended = true; // the next mount makes a fresh view instead of reusing this one
          panButtons.forEach((button) => { button.disabled = true; });
          for (const fn of endListeners) fn(pane);
        }
      });
      if (v.closed) api.termClose(id).catch(() => {});
      else {
        v.id = id;
        if (!v.ended) panButtons.forEach((button) => { button.disabled = false; });
        // The panel can resize after sending termOpen, before onResize has a view id.
        if (term.cols !== cols || term.rows !== rows) api.termResize(id, term.cols, term.rows).catch(() => {});
        if (v.focusFrom && document.activeElement === v.focusFrom) term.focus();
        v.focusFrom = null;
      }
    } catch (e) {
      term.write(`\x1b[31m${String(e)}\x1b[0m\r\n`);
    }
  };
  // Drag-selecting copies at once (the usual terminal habit), where xterm does the selecting.
  term.onSelectionChange(() => { if (term.hasSelection()) navigator.clipboard?.writeText(term.getSelection()).catch(() => {}); });
  term.onData((d) => { if (v.id) api.termWrite(v.id, d).catch(() => {}); });
  term.onResize(({ cols, rows }) => { if (v.id) api.termResize(v.id, cols, rows).catch(() => {}); });
  // An image on the clipboard (a screenshot, a copied picture): xterm only takes text, so save it
  // to a temp file and paste its path; Claude Code and Codex attach an image path as an image.
  host.addEventListener('paste', async (e) => {
    const item = [...(e.clipboardData?.items ?? [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'));
    if (!item || e.clipboardData.getData('text/plain')) return; // text (or text + image) pastes as usual
    e.preventDefault();
    e.stopPropagation();
    const file = item.getAsFile();
    if (!file || !v.id) return;
    try {
      const ext = { 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[file.type] ?? 'png';
      term.paste(await api.savePastedImage(await file.arrayBuffer(), ext));
    } catch (err) {
      term.write(`\r\n\x1b[31mcouldn't paste the image: ${String(err)}\x1b[0m\r\n`);
    }
  }, true);
  screen.addEventListener('pointerdown', () => claim(v), true);
  if (document.body.classList.contains('mobile')) touchScroll(screen, term, (d) => { if (v.id) api.termWrite(v.id, d).catch(() => {}); });
  // Zoom keys are the view's, not the agent's.
  term.attachCustomKeyEventHandler((e) => {
    // Ctrl/Cmd+C with text selected (xterm's own selection) copies instead of sending ^C.
    if (e.type === 'keydown' && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'c' && (term.hasSelection() || (e.shiftKey && e.ctrlKey))) {
      if (term.hasSelection()) navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
      return false;
    }
    if (!e.ctrlKey || e.altKey || e.metaKey || e.type !== 'keydown') return true;
    if (e.key === '=' || e.key === '+') { setZoom(zoom * 1.1); e.preventDefault(); return false; }
    if (e.key === '-' || e.key === '_') { setZoom(zoom / 1.1); e.preventDefault(); return false; }
    if (e.key === '0') { setZoom(1); e.preventDefault(); return false; }
    return true;
  });
  screen.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
  }, { passive: false, capture: true });
  // xterm measures its font when opened, so open (and attach tmux) once the element is on the
  // page with a size; refit whenever that size changes.
  v.ro = new ResizeObserver(() => {
    if (!screen.isConnected || !screen.clientWidth || !screen.clientHeight) return;
    if (!v.opened) { v.opened = true; term.open(screen); }
    refit(v);
    if (!v.started) { v.started = true; start(); }
  });
  v.ro.observe(screen);
  views.set(key, v);
  return v;
}

/** Put each placeholder's live view in its place (made on first sight), focus back if you were
 *  typing in it (`focusKey`, or the one remembered across redraws). */
export function mountTerms(root, focusKey = null) {
  root.querySelectorAll('[data-term]').forEach((ph) => {
    const key = ph.dataset.term;
    const old = views.get(key);
    if (old?.ended) drop(key, old);
    const v = (!old?.ended && old) || create(key, ph.dataset.tpane);
    if (!v.opened && key === focusKey) v.focusFrom = document.activeElement;
    const had = typingIn;
    ph.replaceWith(v.host);
    const free = !document.activeElement || document.activeElement === document.body;
    if (v.opened && (key === focusKey || (key === had && free))) v.term.focus();
  });
}

/** The key of the view holding keyboard focus inside `root`, if any. */
export function focusedTerm(root) {
  const screen = document.activeElement?.closest('.termScreen');
  return screen && root.contains(screen) ? screen.closest('.term')?.dataset.key ?? null : null;
}

function drop(key, v) {
  views.delete(key);
  v.closed = true;
  v.ro.disconnect();
  if (v.id) api.termClose(v.id).catch(() => {});
  v.term.dispose();
}

/** Close every view of a pane (it moved to another session: the views followed Hot Swap's
 *  session, not the pane). The next mount attaches afresh where the pane is now. */
export function resetPane(pane) {
  for (const [key, v] of views) if (v.pane === pane) drop(key, v);
}

/** Close views that are no longer on the page (their tmux client and viewer session go too). */
export function sweepTerms() {
  for (const [key, v] of views) {
    if (v.host.isConnected) continue;
    drop(key, v);
  }
}
