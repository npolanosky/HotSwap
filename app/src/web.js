// Browser-only parts, for Hot Swap served by `hotswap-web`: the Settings › About "Server"
// section (installed release, updates, auto-update) and a banner when the server has been updated
// under an open page. Everything here is a no-op in the desktop app.
import { api, web } from './api.js';

let info = null;
let loaded = null; // the release this page was loaded from
let banner = null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

async function refresh() {
  info = await api.server().catch(() => null);
  if (info && loaded === null) loaded = info.release;
  if (info && loaded !== null && info.release !== loaded) showBanner();
  return info;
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

/** The Server section of Settings › About, or '' in the desktop app. */
export function serverSettingsHtml() {
  if (!web) return '';
  if (!info) return '<h3>Server</h3><div class="dim small">Checking…</div>';
  if (!info.installed) return `<h3>Server</h3><div class="small">Running from source (<code>${esc(info.release)}</code>), not an installed release: no updates here.</div>`;
  const rel = (r) => `<code>${esc(r.id)}</code> <span class="dim">${esc(when(r.built))}${r.note ? ` · ${esc(r.note)}` : ''}</span>`;
  const latest = info.latest;
  return `<h3>Server</h3>
    <div class="small">Running ${rel(info.releases.find((r) => r.id === info.release) ?? { id: info.release })}</div>
    ${info.update_available && latest ? `<div class="row"><span class="small">New release: ${rel(latest)}</span>
      <button class="small primary" id="srvInstall" data-id="${esc(latest.id)}" title="Agents keep running in tmux; open terminal views reconnect after the reload">Install and restart</button></div>` : '<div class="dim small">Up to date.</div>'}
    <label class="small"><input type="checkbox" id="srvAuto" ${info.auto_update ? 'checked' : ''}> Install new releases automatically</label>
    <details class="small"><summary>Releases on this server (${info.releases.length})</summary>
      ${info.releases.map((r) => `<div class="row">${rel(r)} ${r.id === info.release ? '<span class="okmark">running</span>' : `<button class="small" data-srv-switch="${esc(r.id)}">Switch to</button>`}</div>`).join('')}
    </details>
    <div class="dim small">Installed in ${esc(info.home)}. Publish a release from a checkout with <code>tools/web/publish.sh</code>.</div>`;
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
  root.querySelector('#srvInstall')?.addEventListener('click', (e) => { e.target.disabled = true; restart(e.target.dataset.id); });
  root.querySelectorAll('[data-srv-switch]').forEach((b) => b.addEventListener('click', () => { b.disabled = true; restart(b.dataset.srvSwitch); }));
  root.querySelector('#srvAuto')?.addEventListener('change', async (e) => {
    try { info = await api.serverAuto(e.target.checked); toast(e.target.checked ? 'New releases install automatically' : 'Automatic updates off'); } catch (err) { toast(String(err)); }
    rerender();
  });
}

async function waitAndReload() {
  for (let i = 0; i < 40; i++) {
    if (await api.server().catch(() => null)) { location.reload(); return; }
    await new Promise((r) => setTimeout(r, 500));
  }
  location.reload();
}
