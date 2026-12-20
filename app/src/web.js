// Browser-only parts, for Hot Swap served by `hotswap-web`: the Settings › About "Server"
// section (installed release, updates, auto-update) and a banner when the server has been updated
// under an open page. Everything here is a no-op in the desktop app.
import { api, web } from './api.js';
import { sec, row, check, wide } from './settings-ui.js';

let info = null;
let loaded = null; // the release this page was loaded from
let banner = null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

async function refresh() {
  info = await api.server().catch(() => null);
  if (info && loaded === null) loaded = info.release;
  if (info && loaded !== null && info.release !== loaded) showBanner();
  updateBadge();
  return info;
}

/** A button in the top bar while the server has a newer release than the one running; it opens
 *  Settings › About, where Install is (an event, so this file needn't know the settings code). */
function updateBadge() {
  const ready = !!(info?.installed && info.update_available && info.latest);
  let b = document.getElementById('updateBtn');
  if (!ready) { b?.remove(); return; }
  if (!b) {
    b = document.createElement('button');
    b.id = 'updateBtn';
    b.textContent = '⬆ Update';
    b.onclick = () => document.dispatchEvent(new CustomEvent('hotswap:open-settings', { detail: 'about' }));
    document.getElementById('settingsBtn')?.before(b);
  }
  b.title = `A new Hot Swap release is ready: ${info.latest.id}${info.latest.note ? ` (${info.latest.note})` : ''}. Click to install it.`;
}

function showBanner() {
  if (banner) return;
  banner = document.createElement('div');
  banner.className = 'webbanner';
  banner.innerHTML = `Hot Swap was updated to <b>${esc(info.release)}</b>. <button class="small primary">Reload</button>`;
  banner.querySelector('button').onclick = () => location.reload();
  document.body.append(banner);
}

/** Start watching the server (call once at startup). */
export function startWebWatch() {
  if (!web) return;
  refresh();
  setInterval(refresh, 15000);
}

/** Restart button; two clicks, like the other destructive Settings buttons. */
const restartHtml = (supervised) => check('<button class="small" id="srvRestart">Restart server</button>',
  supervised ? '' : 'Not running as a service: it won\'t come back by itself.');

const card = (body, head = '') => sec('sec-server', 'Server', body, { head });

/** The Server section of Settings › About, or '' in the desktop app. */
export function serverSettingsHtml() {
  if (!web) return '';
  if (!info) return card('<div class="dim small">Checking…</div>');
  if (!info.installed) return card(`<div class="sec-lead">Running from source (<code>${esc(info.release)}</code>), not an installed release: no updates here.</div>${restartHtml(false)}`);
  const rel = (r) => `<code>${esc(r.id)}</code> <span class="dim">${esc(when(r.built))}${r.note ? ` · ${esc(r.note)}` : ''}</span>`;
  const latest = info.latest;
  const update = info.update_available && latest;
  return card(`
    ${row('Running', rel(info.releases.find((r) => r.id === info.release) ?? { id: info.release }))}
    ${update ? row('New release', `${rel(latest)}
      <button class="small primary" id="srvInstall" data-id="${esc(latest.id)}" title="Agents keep running in tmux; open terminal views reconnect after the reload">Install and restart</button>`) : ''}
    ${check(`<label><input type="checkbox" id="srvAuto" ${info.auto_update ? 'checked' : ''}> Install new releases automatically</label>`)}
    ${wide(`<details class="small" id="srvReleases"><summary>Releases on this server (${info.releases.length})</summary>
      ${info.releases.map((r) => `<div class="row">${rel(r)} ${r.id === info.release ? '<span class="chip ok">running</span>' : `<button class="small" data-srv-switch="${esc(r.id)}">Switch to</button>`}</div>`).join('')}
    </details>`)}
    ${restartHtml(true)}
    <div class="set-help">Installed in ${esc(info.home)}. Publish a release from a checkout with <code>tools/web/publish.sh</code>.</div>`,
    update ? '<span class="chip warn">update available</span>' : '<span class="chip ok">✓ up to date</span>');
}

/** Wire the section's buttons after Settings renders; `rerender` draws Settings again. */
export function wireServerSettings(root, rerender, toast) {
  if (!web) return;
  if (!info) { refresh().then(() => rerender()); return; }
  const restart = async (id) => {
    try {
      await api.serverInstall(id);
      toast('Restarting on the new release…');
      setTimeout(waitAndReload, 1500);
    } catch (e) { toast(String(e)); }
  };
  const rb = root.querySelector('#srvRestart');
  rb?.addEventListener('click', async () => {
    if (!rb.dataset.armed) {
      rb.dataset.armed = '1';
      rb.textContent = 'Restart? Agents keep running';
      setTimeout(() => { if (rb.isConnected && rb.dataset.armed) { rb.dataset.armed = ''; rb.textContent = 'Restart server'; } }, 4000);
      return;
    }
    rb.disabled = true;
    try {
      const r = await api.serverRestart();
      toast(r.supervised ? 'Restarting…' : 'Server stopped: nothing will start it again');
      if (r.supervised) waitAndReload(true);
    } catch (e) { toast(String(e)); rb.disabled = false; }
  });
  root.querySelector('#srvInstall')?.addEventListener('click', (e) => { e.target.disabled = true; restart(e.target.dataset.id); });
  root.querySelectorAll('[data-srv-switch]').forEach((b) => b.addEventListener('click', () => { b.disabled = true; restart(b.dataset.srvSwitch); }));
  root.querySelector('#srvAuto')?.addEventListener('change', async (e) => {
    try { info = await api.serverAuto(e.target.checked); toast(e.target.checked ? 'New releases install automatically' : 'Automatic updates off'); } catch (err) { toast(String(err)); }
    rerender();
  });
}

// `wasUp`: the old process may still answer for a moment, so wait for the first failed poll
// (or ~3 s) before treating a success as the new process.
async function waitAndReload(wasUp = false) {
  for (let i = 0; wasUp && i < 6; i++) {
    if (!(await api.server().catch(() => null))) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  for (let i = 0; i < 40; i++) {
    if (await api.server().catch(() => null)) { location.reload(); return; }
    await new Promise((r) => setTimeout(r, 500));
  }
  location.reload();
}
