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

export function showPane(session, current) {
  const pane = session.pane.id;
  const key = 'fullscreen:' + pane;
  const dialog = document.createElement('dialog');
  dialog.className = 'paneView';
  dialog.setAttribute('aria-labelledby', 'paneTitle');
  dialog.innerHTML = `
    <header>
      <div class="paneWho"><strong id="paneTitle"></strong><span class="dim small"></span></div>
      <button data-action="close" aria-label="Dismiss terminal" autofocus>✕</button>
    </header>
    <div></div>
    <footer><span role="status"></span><button data-action="kill" disabled>Close pane</button></footer>`;
  dialog.querySelector('strong').textContent = session.name || session.id;
  dialog.querySelector('.paneWho span').textContent = [session.agent, session.working_in || session.project, session.pane.target].filter(Boolean).join(' · ');
  const host = dialog.querySelector(':scope > div');
  host.dataset.term = key;
  host.dataset.tpane = pane;
  const status = dialog.querySelector('[role=status]');
  const kill = dialog.querySelector('[data-action=kill]');
  const isCurrent = () => dialog.open && current();
  dialog.querySelector('[data-action=close]').onclick = () => dialog.close();
  dialog.oncancel = e => { if (dialog.querySelector('.term')?.contains(document.activeElement)) e.preventDefault(); };
  dialog.onkeydown = e => e.stopPropagation();
  dialog.onclose = () => { dialog.remove(); sweepTerms(); };
  document.body.append(dialog);
  dialog.showModal();
  mountTerms(dialog, document.body.classList.contains('mobile') ? null : key);
  // Remember the original pane identity so Close pane cannot kill a replacement.
  api.capturePane(pane).then(({ identity }) => {
    if (!isCurrent()) return;
    kill.disabled = false;
    kill.onclick = async () => {
      kill.disabled = true;
      try {
        if (await confirmPaneClose(pane, isCurrent, identity)) dialog.close();
      } catch (error) { status.textContent = String(error); }
      finally { kill.disabled = false; }
    };
  }).catch(error => { status.textContent = String(error); });
}
