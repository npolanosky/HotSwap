// Assets tab (G10): files and images attached to cards, kept as references for the project.
// Four ways in: choose from this device, choose from the host's disk (a browser talks to the
// server's machine), paste from the clipboard, drag and drop. Thumbnails are minimal: an image
// scaled by CSS, a text file's first lines, else a type badge. Agents get the paths in their
// prompt (core/src/attach.rs). Module state survives the modal's redraws.
import { api, web } from './api.js';
import { openViewer } from './viewer.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX = 40 * 1024 * 1024; // same cap as the core

let target = ''; // card key the next attachment goes to; '' = the project
const previews = new Map(); // attachment id → { kind, data } (kept across redraws)
let pasteOff = null;

export const human = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const ext = (name) => (name.includes('.') ? name.split('.').pop().slice(0, 4).toUpperCase() : 'FILE');

/** Files from a drop or a paste → [File]; folders and non-files are skipped. */
export function filesOf(dt) {
  if (!dt) return [];
  const out = [];
  for (const it of dt.items ?? []) if (it.kind === 'file') { const f = it.getAsFile(); if (f) out.push(f); }
  return out.length ? out : [...(dt.files ?? [])];
}

/** A pasted screenshot has a generic name ("image.png"): give it one that sorts and says when. */
export function pasteName(f, now = new Date()) {
  if (f.name && !/^image\.\w+$/i.test(f.name)) return f.name;
  const t = now.toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-');
  return `pasted-${t}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*/, '')}`;
}

/** Group attachments for display: project-wide first, then each card that has any, plan order. */
export function groups(list, items) {
  const by = new Map();
  for (const a of list) { const k = a.item ?? ''; if (!by.has(k)) by.set(k, []); by.get(k).push(a); }
  const order = ['', ...items.map((i) => i.key)];
  const rest = [...by.keys()].filter((k) => !order.includes(k)); // a card since removed from the plan
  return [...order, ...rest].filter((k) => by.has(k)).map((k) => ({ key: k, title: k === '' ? 'Project' : k === 'logo' ? 'Logo pictures (Project settings › Logo)' : (items.find((i) => i.key === k)?.title ?? k), list: by.get(k) }));
}

export function lightbox(a, pv) {
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg assetbox';
  dlg.innerHTML = `<form method="dialog"><h3>${esc(a.name)} <span class="dim small">${human(a.size)}</span></h3>
    ${pv.kind === 'image' ? `<img src="${pv.data}" alt="${esc(a.name)}">` : `<pre>${esc(pv.data)}</pre>`}
    <div class="row"><button value="ok" class="primary">Close</button></div></form>`;
  document.body.append(dlg);
  dlg.onclose = () => dlg.remove();
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
  dlg.showModal();
}

/** A file picker over the host's disk (the server's, in a browser). Resolves to a path or null. */
export function pickHostFile(start = '') {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'prefdlg pickdlg';
    dlg.innerHTML = `<form method="dialog"><h3>Attach a file from the host</h3>
      <div class="row pickpath"><button type="button" data-up title="Up one folder">↑</button><input type="text" id="afPath" aria-label="Folder" spellcheck="false"><button type="button" data-go>Go</button></div>
      <div class="picklist" id="afList" tabindex="0"></div>
      <div class="row"><label class="small"><input type="checkbox" id="afHidden"> hidden files</label><span class="dim small" id="afErr"></span></div>
      <div class="row"><button value="ok" class="primary" id="afOk" disabled>Attach</button><button value="cancel" formnovalidate>Cancel</button></div></form>`;
    document.body.append(dlg);
    let cur = ''; let chosen = null;
    const ok = dlg.querySelector('#afOk');
    const go = async (path) => {
      try {
        const l = await api.browseFiles(path, dlg.querySelector('#afHidden').checked);
        cur = l.path; chosen = null; ok.disabled = true;
        dlg.querySelector('#afPath').value = l.path;
        dlg.querySelector('#afErr').textContent = '';
        dlg.querySelector('#afList').innerHTML = l.dirs.map((d) => `<button type="button" class="pickrow" data-d="${esc(d.path)}">▸ ${esc(d.name)}</button>`).join('')
          + (l.files ?? []).map((f) => `<button type="button" class="pickrow" data-f="${esc(f.path)}">${esc(f.name)} <span class="dim small">${human(f.size)}</span></button>`).join('')
          || '<div class="dim small">Nothing here.</div>';
        dlg.querySelectorAll('[data-d]').forEach((b) => { b.onclick = () => go(b.dataset.d); });
        dlg.querySelectorAll('[data-f]').forEach((b) => {
          b.onclick = () => { dlg.querySelectorAll('.pickrow.on').forEach((x) => x.classList.remove('on')); b.classList.add('on'); chosen = b.dataset.f; ok.disabled = false; };
          b.ondblclick = () => { chosen = b.dataset.f; ok.click(); };
        });
        dlg.querySelector('[data-up]').onclick = () => l.parent && go(l.parent);
      } catch (e) { dlg.querySelector('#afErr').textContent = String(e); }
    };
    dlg.querySelector('[data-go]').onclick = () => go(dlg.querySelector('#afPath').value);
    dlg.querySelector('#afPath').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.target.value); } };
    dlg.querySelector('#afHidden').onchange = () => go(cur);
    dlg.onclose = () => { const yes = dlg.returnValue === 'ok' && chosen; dlg.remove(); resolve(yes ? chosen : null); };
    go(start);
    dlg.showModal();
  });
}

/**
 * Fill `el` with the Assets tab for `project` (a card on the board). `items` = [{key, title}] of
 * its plan cards, for "attach to" and the grouping. `ctx` = { toast, guard, onChange }.
 */
export function mountAssets(el, project, items, ctx) {
  let list = null;
  const keys = new Set(items.map((i) => i.key));
  if (target && !keys.has(target)) target = '';
  const reload = async () => { try { list = await api.attachments(project.id); } catch (e) { ctx.toast(String(e)); list = list ?? []; } draw(); };

  const send = async (files) => {
    const ok = [];
    for (const f of files) {
      if (f.size > MAX) { ctx.toast(`${f.name} is over 40 MB`); continue; }
      if (!f.size) { ctx.toast(`${f.name} is empty`); continue; }
      try { await api.attachUpload(project.id, target, pasteName(f), await f.arrayBuffer()); ok.push(f); } catch (e) { ctx.toast(`${f.name}: ${e}`); }
    }
    if (ok.length) ctx.toast(`Attached ${ok.length === 1 ? pasteName(ok[0]) : `${ok.length} files`} to ${target ? (items.find((i) => i.key === target)?.title ?? target) : 'the project'}`);
    await reload();
  };

  const tile = (a) => `<li class="asset" data-id="${esc(a.id)}">
      <button class="athumb" data-open="${esc(a.id)}" title="Preview ${esc(a.name)}"><span class="abadge">${esc(ext(a.name))}</span></button>
      <div class="ameta"><div class="aname" title="${esc(a.name)}">${esc(a.name)}</div><div class="dim small">${human(a.size)} · ${esc(a.at.slice(0, 10))}</div></div>
      <div class="aact">
        <button class="small" data-path="${esc(a.id)}" title="Copy the file's path on the host, to give to an agent">Path</button>
        <select class="small" data-move="${esc(a.id)}" title="Move to another card" aria-label="Move ${esc(a.name)}"><option value="">Move…</option>${a.item ? '<option value="-">Project</option>' : ''}${items.filter((i) => i.key !== a.item).map((i) => `<option value="${esc(i.key)}">${esc(i.title.slice(0, 50))}</option>`).join('')}</select>
        <button class="small" data-del="${esc(a.id)}" title="Remove (deletes Hot Swap's copy; the original stays)">✕</button>
      </div></li>`;

  const draw = () => {
    if (!el.isConnected) return;
    const gs = list ? groups(list, items) : [];
    el.innerHTML = `<div class="assetbar">
        <label class="small">Attach to <select id="aTarget" aria-label="Attach to"><option value="">The project</option>${items.map((i) => `<option value="${esc(i.key)}" ${i.key === target ? 'selected' : ''}>${esc(i.title.slice(0, 60))}</option>`).join('')}</select></label>
        <button class="small primary" id="aChoose" title="Choose files from this device">Choose files…</button>
        ${web ? '<button class="small" id="aHost" title="Choose a file from the host computer (the machine running Hot Swap)">From host PC…</button>' : ''}
        <input type="file" id="aFile" multiple hidden>
        <span class="dim small">or drop files here, or paste an image or file (Ctrl+V)</span>
      </div>
      <div class="assetdrop" id="aDrop">${list === null ? '<div class="notice">Loading…</div>' : gs.length ? gs.map((g) => `<section><h3>${esc(g.title)} <span class="n">${g.list.length}</span>${g.key ? ` <span class="dim small">${esc(g.key.split('#').pop())}</span>` : ''}</h3><ul class="assets">${g.list.map(tile).join('')}</ul></section>`).join('') : '<div class="notice">No attachments yet. Drop files or images here, paste, or use the buttons above. Agents are told where attached files are when they start work on the card.</div>'}</div>`;
    const $ = (s) => el.querySelector(s);
    $('#aTarget').onchange = (e) => { target = e.target.value; };
    $('#aChoose').onclick = () => $('#aFile').click();
    $('#aFile').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; send(fs); };
    if ($('#aHost')) $('#aHost').onclick = async () => {
      const p = await pickHostFile('');
      if (!p) return;
      try { await ctx.guard(api.attachFromHost(project.id, target, p)); ctx.toast('Attached'); await reload(); } catch { /* guard showed it */ }
    };
    const drop = $('#aDrop');
    el.ondragover = (e) => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) { e.preventDefault(); el.classList.add('dropping'); } };
    el.ondragleave = (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('dropping'); };
    el.ondrop = (e) => { el.classList.remove('dropping'); const fs = filesOf(e.dataTransfer); if (fs.length) { e.preventDefault(); send(fs); } };
    el.querySelectorAll('[data-open]').forEach((b) => { b.onclick = async () => {
      const a = list.find((x) => x.id === b.dataset.open); const pv = previews.get(a.id);
      if (pv?.kind === 'image') return lightbox(a, pv);
      if (pv?.kind !== 'text') return ctx.toast(`${a.name}: no preview for this type (${human(a.size)})`);
      // Text is read whole for the viewer (markdown, HTML, CSV, JSON, or plain text).
      try { const full = await api.attachmentText(a.id); if (full.kind === 'none') return ctx.toast(`${a.name}: not a text file`); openViewer(a.name, full.data, { cut: full.kind === 'text_cut' }); }
      catch (e) { ctx.toast(`${a.name}: could not open (${e})`); }
    }; });
    el.querySelectorAll('[data-path]').forEach((b) => { b.onclick = async () => { const a = list.find((x) => x.id === b.dataset.path); try { await navigator.clipboard.writeText(a.path); ctx.toast('Path copied'); } catch { ctx.toast(a.path); } }; });
    el.querySelectorAll('[data-move]').forEach((s) => { s.onchange = async () => { if (!s.value) return; try { await ctx.guard(api.attachmentMove(s.dataset.move, s.value === '-' ? '' : s.value)); await reload(); } catch { /* guard showed it */ } }; });
    el.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = async () => {
        if (!b.classList.contains('armed')) { b.classList.add('armed'); b.textContent = 'Sure?'; setTimeout(() => { if (b.isConnected) { b.classList.remove('armed'); b.textContent = '✕'; } }, 3000); return; }
        try { await ctx.guard(api.attachmentRemove(b.dataset.del)); previews.delete(b.dataset.del); await reload(); } catch { /* guard showed it */ }
      };
    });
    // Thumbnails, one at a time so a big folder doesn't flood the server.
    (async () => {
      for (const a of list ?? []) {
        if (!el.isConnected) return;
        if (!previews.has(a.id)) { try { previews.set(a.id, await api.attachmentPreview(a.id)); } catch { previews.set(a.id, { kind: 'none', data: '' }); } }
        const pv = previews.get(a.id);
        const th = el.querySelector(`[data-open="${CSS.escape(a.id)}"]`);
        if (!th) continue;
        if (pv.kind === 'image') th.innerHTML = `<img src="${pv.data}" alt="" loading="lazy">`;
        else if (pv.kind === 'text') th.innerHTML = `<pre>${esc(pv.data.slice(0, 220))}</pre>`;
      }
    })();
  };

  // Paste anywhere on the tab (not into a text field): images from the clipboard, or copied files.
  pasteOff?.();
  const onPaste = (e) => {
    if (!el.isConnected) { pasteOff?.(); return; }
    const t = e.target;
    if (t?.closest?.('input[type=text], input:not([type]), textarea, [contenteditable=true], .term')) return;
    const fs = filesOf(e.clipboardData);
    if (fs.length) { e.preventDefault(); send(fs); }
  };
  document.addEventListener('paste', onPaste);
  pasteOff = () => { document.removeEventListener('paste', onPaste); pasteOff = null; };

  draw();
  reload();
}
