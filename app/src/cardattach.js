// Attachments inside the card's Description dialog (D121): the Assets tab's files, for one card.
// Paste or drop on the description box, or Attach files…; each is uploaded at once (not on Save)
// and listed under the box. The Assets tab still shows and manages them all.
import { api, web } from './api.js';
import { filesOf, pasteName, human, pickHostFile } from './assets.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX = 40 * 1024 * 1024;

/** Mount into `el` (inside `dlg`); `box` = the description textarea. ctx = { toast, guard }. */
export function mountCardAttach(el, dlg, box, projectId, key, ctx) {
  let list = [];
  const draw = () => {
    el.innerHTML = `<div class="row"><button type="button" class="small" id="caChoose" title="Attach files or images to this card">Attach files…</button>
        ${web ? '<button type="button" class="small" id="caHost" title="Choose a file on the host computer">From host PC…</button>' : ''}
        <input type="file" id="caFile" multiple hidden>
        <span class="dim small">or paste / drop onto the description</span></div>
      ${list.length ? `<ul class="cattach">${list.map((a) => `<li>${esc(a.name)} <span class="dim small">${human(a.size)}</span> <button type="button" class="small" data-del="${esc(a.id)}" title="Remove">✕</button></li>`).join('')}</ul>` : ''}`;
    el.querySelector('#caChoose').onclick = () => el.querySelector('#caFile').click();
    el.querySelector('#caFile').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; send(fs); };
    const host = el.querySelector('#caHost');
    if (host) host.onclick = async () => {
      const p = await pickHostFile('');
      if (!p) return;
      try { await ctx.guard(api.attachFromHost(projectId, key, p)); await reload(); } catch { /* guard showed it */ }
    };
    el.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => { try { await ctx.guard(api.attachmentRemove(b.dataset.del)); await reload(); } catch { /* guard showed it */ } }; });
  };
  const reload = async () => {
    try { list = (await api.attachments(projectId)).filter((a) => a.item === key); } catch (e) { ctx.toast(String(e)); }
    if (el.isConnected) draw();
  };
  const send = async (files) => {
    let n = 0;
    for (const f of files) {
      if (f.size > MAX) { ctx.toast(`${f.name} is over 40 MB`); continue; }
      if (!f.size) { ctx.toast(`${f.name} is empty`); continue; }
      try { await api.attachUpload(projectId, key, pasteName(f), await f.arrayBuffer()); n++; } catch (e) { ctx.toast(`${f.name}: ${e}`); }
    }
    if (n) ctx.toast(`Attached ${n === 1 ? pasteName(files[0]) : `${n} files`} to this card`);
    await reload();
  };
  box.addEventListener('paste', (e) => { const fs = filesOf(e.clipboardData); if (fs.length) { e.preventDefault(); send(fs); } });
  box.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault(); });
  box.addEventListener('drop', (e) => { const fs = filesOf(e.dataTransfer); if (fs.length) { e.preventDefault(); send(fs); } });
  draw(); reload();
}
