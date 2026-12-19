// Session links follow a pane ID, never the active split of its tmux window.
// Keep output as text so the browser handles selection, copying and wrapping.
import { api } from './api.js';
import { mountTerms, sweepTerms } from './term.js';

// Whoever owns run bookkeeping (main.js) hears of every confirmed close, from any button.
let closedHook = null;
export const onPaneClosed = (fn) => { closedHook = fn; };

export async function confirmPaneClose(pane, current, expected) {
  const { identity } = await api.capturePane(pane);
  if (!current() || (expected && identity !== expected)) throw new Error('Session left this pane');
  if (!confirm(`Close tmux pane ${pane}? This stops the shell or agent in that pane. Unsaved work may be lost.`)) return false;
  await api.closePane(pane, identity);
  try { await closedHook?.(pane); } catch (e) { console.warn('Pane close bookkeeping failed', e); }
  return true;
}

// Last text per pane, so an inline view redrawn with its list doesn't flash empty.
const lastText = new Map();

/** The viewer inside `dialog` (a node: `active()` says whether it should poll). `inline`: no
 *  close button, caps its height. Returns dispose. */
function fillPane(dialog, session, current, active, inline, onClose) {
  dialog.innerHTML = `
    <header>
      <div class="paneWho"><strong${inline ? '' : ' id="paneTitle"'}></strong><span class="dim small"></span></div>
      <div class="paneTools">
        <button data-action="smaller" aria-label="Smaller text">A−</button>
        <button data-action="larger" aria-label="Larger text">A+</button>
        <button data-action="wrap" aria-pressed="true">Wrap</button>
        <button data-action="pause">Pause</button>
      </div>
      ${inline ? '' : '<button data-action="close" aria-label="Dismiss viewer" title="Dismiss viewer (Esc)">✕</button>'}
    </header>
    <pre tabindex="0" aria-label="Pane output"${inline ? '' : ' autofocus'}></pre>
    <footer><span role="status"></span><span class="dim" data-mode>Read only</span>
      ${inline ? '' : `<button data-action="type" disabled>Enable typing</button>
        <button data-action="kill" disabled>Close pane</button>`}</footer>`;
  const output = dialog.querySelector('pre');
  const status = dialog.querySelector('[role=status]');
  const button = action => dialog.querySelector('[data-action="' + action + '"]');
  dialog.querySelector('strong').textContent = session.name || session.id;
  dialog.querySelector('.paneWho span').textContent = [session.agent, session.working_in || session.project, session.pane.target].filter(Boolean).join(' · ');
  let typing = false;
  let timer, identity, paused = false, ended = false, fetching = false;
  if (inline && lastText.has(session.pane.id)) output.textContent = lastText.get(session.pane.id);
  let size = Number(localStorage.getItem('hotswap.paneSize')) || 16;

  function zoom(delta) {
    size = Math.max(10, Math.min(32, size + delta));
    output.style.fontSize = size + 'px';
    button('smaller').disabled = size === 10;
    button('larger').disabled = size === 32;
    if (!paused) output.scrollTop = output.scrollHeight;
    if (delta) localStorage.setItem('hotswap.paneSize', String(size));
  }

  function pause(on) {
    if (ended || on === paused) return;
    paused = on;
    button('pause').textContent = on ? 'Resume' : 'Pause';
    status.textContent = on ? 'Paused' : 'Refreshing…';
    clearTimeout(timer);
    if (!on) {
      output.scrollTop = output.scrollHeight;
      refresh();
    }
  }

  function stop(message) {
    ended = true;
    status.textContent = message;
    button('pause').disabled = true;
    if (!inline) button('type').disabled = button('kill').disabled = true;
  }

  async function refresh() {
    if (typing || fetching || paused || ended || !active() || document.hidden) return;
    if (!current()) { stop('Session left this pane'); return; }
    fetching = true;
    try {
      const frame = await api.capturePane(session.pane.id);
      if (typing || ended || !active() || paused) return;
      if (!current() || (identity && identity !== frame.identity)) { stop('Session left this pane'); return; }
      identity = frame.identity;
      if (!inline) button('type').disabled = button('kill').disabled = false;
      if (output.textContent !== frame.text) {
        output.textContent = frame.text;
        lastText.set(session.pane.id, frame.text);
        output.scrollTop = output.scrollHeight;
      }
      status.textContent = frame.text ? 'Live' : 'Live · waiting for output';
    } catch (error) {
      if (typing || ended || !active() || paused) return;
      if (String(error).includes('no longer available')) stop('Pane closed');
      else status.textContent = 'Connection interrupted · retrying';
    } finally {
      fetching = false;
      if (!typing && active() && !paused && !ended) timer = setTimeout(refresh, 750);
    }
  }

  // Freeze the snapshot while reading scrollback or selecting text.
  output.onscroll = () => {
    if (output.scrollHeight - output.clientHeight - output.scrollTop > 8) pause(true);
  };
  const selection = () => {
    const sel = getSelection();
    if (sel && !sel.isCollapsed && output.contains(sel.anchorNode)) pause(true);
  };
  if (!inline) {
    button('close').onclick = onClose;
    button('kill').onclick = async () => {
      try {
        if (await confirmPaneClose(session.pane.id, current, identity)) onClose();
      } catch (error) { status.textContent = String(error); }
    };
    dialog.oncancel = e => { if (typing && dialog.querySelector('.term')?.contains(document.activeElement)) e.preventDefault(); };
    button('type').onclick = () => {
      if (!typing && !current()) { stop('Session left this pane'); return; }
      typing = !typing;
      clearTimeout(timer);
      output.hidden = dialog.querySelector('.paneTools').hidden = typing;
      dialog.querySelector('[data-mode]').textContent = typing ? 'Read/write' : 'Read only';
      button('type').textContent = typing ? 'Read only' : 'Enable typing';
      if (typing) {
        status.textContent = 'Typing into tmux · active split receives input';
        const host = document.createElement('div');
        host.dataset.term = 'fullscreen:' + session.pane.id;
        host.dataset.tpane = session.pane.id;
        output.after(host);
        mountTerms(dialog, host.dataset.term);
      } else {
        dialog.querySelector('.term')?.remove();
        sweepTerms();
        paused = false;
        button('pause').textContent = 'Pause';
        status.textContent = 'Refreshing…';
        output.focus();
        refresh();
      }
    };
  }
  button('pause').onclick = () => pause(!paused);
  button('larger').onclick = () => zoom(1);
  button('smaller').onclick = () => zoom(-1);
  button('wrap').onclick = () => {
    button('wrap').setAttribute('aria-pressed', String(!output.classList.toggle('nowrap')));
    if (!paused) output.scrollTop = output.scrollHeight;
  };
  dialog.onkeydown = e => e.stopPropagation();
  const visibility = () => {
    clearTimeout(timer);
    if (!document.hidden) refresh();
  };
  document.addEventListener('visibilitychange', visibility);
  document.addEventListener('selectionchange', selection);
  // Inline views poll only while on screen (a hidden tab or a scrolled-away pane is free).
  let seen = null;
  if (inline) {
    seen = new IntersectionObserver(() => { clearTimeout(timer); refresh(); });
    seen.observe(dialog);
  }
  zoom(0);
  status.textContent = 'Connecting…';
  queueMicrotask(refresh); // after a dialog's showModal(): refresh bails unless it's open
  return () => {
    ended = true;
    seen?.disconnect();
    document.removeEventListener('visibilitychange', visibility);
    document.removeEventListener('selectionchange', selection);
    clearTimeout(timer);
  };
}

export function showPane(session, current) {
  const dialog = document.createElement('dialog');
  dialog.className = 'paneView';
  dialog.setAttribute('aria-labelledby', 'paneTitle');
  document.body.append(dialog);
  const dispose = fillPane(dialog, session, current, () => dialog.open, false, () => dialog.close());
  dialog.onclose = () => { dispose(); dialog.remove(); sweepTerms(); };
  dialog.showModal();
}

/** Mount the same viewer inside `host` (a block element). Returns dispose. */
export function mountPane(host, session, current) {
  host.classList.add('paneView', 'inline');
  const visible = () => host.isConnected && host.offsetParent !== null && !host.closest('[hidden]');
  return fillPane(host, session, current, visible, true);
}
