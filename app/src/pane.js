// Session links follow a pane ID, never the active split of its tmux window.
// Keep output as text so the browser handles selection, copying and wrapping.
import { api } from './api.js';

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
      ${inline ? '' : '<button data-action="close" aria-label="Close pane" title="Close (Esc)">✕</button>'}
    </header>
    <pre tabindex="0" aria-label="Pane output"${inline ? '' : ' autofocus'}></pre>
    <footer><span role="status"></span><span class="dim">Read only</span></footer>`;
  const output = dialog.querySelector('pre');
  const status = dialog.querySelector('[role=status]');
  const button = action => dialog.querySelector('[data-action="' + action + '"]');
  dialog.querySelector('strong').textContent = session.name || session.id;
  dialog.querySelector('.paneWho span').textContent = [session.agent, session.working_in || session.project, session.pane.target].filter(Boolean).join(' · ');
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
  }

  async function refresh() {
    if (fetching || paused || ended || !active() || document.hidden) return;
    if (!current()) { stop('Session left this pane'); return; }
    fetching = true;
    try {
      const frame = await api.capturePane(session.pane.id);
      if (!active() || paused) return;
      if (!current() || (identity && identity !== frame.identity)) { stop('Session left this pane'); return; }
      identity = frame.identity;
      if (output.textContent !== frame.text) {
        output.textContent = frame.text;
        lastText.set(session.pane.id, frame.text);
        output.scrollTop = output.scrollHeight;
      }
      status.textContent = frame.text ? 'Live' : 'Live · waiting for output';
    } catch (error) {
      if (!active() || paused) return;
      if (String(error).includes('no longer available')) stop('Pane closed');
      else status.textContent = 'Connection interrupted · retrying';
    } finally {
      fetching = false;
      if (active() && !paused && !ended) timer = setTimeout(refresh, 750);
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
  if (button('close')) button('close').onclick = onClose;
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
  dialog.onclose = () => { dispose(); dialog.remove(); };
  dialog.showModal();
}

/** Mount the same viewer inside `host` (a block element). Returns dispose. */
export function mountPane(host, session, current) {
  host.classList.add('paneView', 'inline');
  const visible = () => host.isConnected && host.offsetParent !== null && !host.closest('[hidden]');
  return fillPane(host, session, current, visible, true);
}
