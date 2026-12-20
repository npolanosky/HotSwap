// Cartridge logos (D125): a picture on a project's label, chosen in Project settings › Logo.
// It comes from the project folder, from the project's attachments (an upload lands on the
// `logo` pseudo-card), or from an image generator: Codex's built-in image tool (gpt-image,
// raster) or Claude (it draws an SVG). After a picture is made, what you type next is feedback on
// it, so each run revises the last one until you start over. A logo is saved as you pick it.
import { api, web } from './api.js';
import { human, pasteName, pickHostFile } from './assets.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;
const MAX = 6 * 1024 * 1024;
export const ENGINES = [
  ['codex', 'Codex · image (gpt-image)', 'a raster picture from Codex\'s built-in image tool, under your Codex login'],
  ['claude', 'Claude · SVG drawing', 'Claude has no image model; it draws a crisp vector mark'],
];

// ---------- the label's picture ----------

const cache = new Map(); // project id → { logo, img } (img null while loading or if it failed)

/** The loaded logo for `card`, or null; on first sight it starts loading and calls `done(id)`. */
export function logoImage(card, done) {
  const logo = card.settings?.logo;
  if (!logo) return null;
  const hit = cache.get(card.id);
  if (hit && hit.logo === logo) return hit.img;
  const entry = { logo, img: null };
  cache.set(card.id, entry);
  api.projectLogo(card.id).then((url) => {
    if (!url) return;
    const img = new Image();
    img.onload = () => { if (cache.get(card.id) === entry) { entry.img = img; done(card.id); } };
    img.src = sizedSvg(url);
  }).catch(() => { /* a missing file: the label just has no picture */ });
  return null;
}

/** Load it again next time (the same file may have new bytes). */
export function forgetLogo(id) { cache.delete(id); }

/** An SVG with only a viewBox has no size of its own, and a canvas draws it at 300×150; give it
 *  one from the viewBox so it keeps its shape. Other data URLs pass through. */
export function sizedSvg(url) {
  const m = /^data:image\/svg\+xml;base64,(.*)$/.exec(url);
  if (!m) return url;
  let text;
  try { text = new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))); } catch { return url; }
  const tag = /<svg\b[^>]*>/i.exec(text);
  if (!tag || /\swidth\s*=/.test(tag[0])) return url;
  const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag[0]);
  const [w, h] = vb ? [Number(vb[1]), Number(vb[2])] : [512, 512];
  const k = 512 / Math.max(w, h, 1);
  const sized = tag[0].replace(/^<svg/i, `<svg width="${Math.round(w * k)}" height="${Math.round(h * k)}"`);
  const out = text.replace(tag[0], sized);
  let bin = '';
  for (const b of new TextEncoder().encode(out)) bin += String.fromCharCode(b); // no spread: big SVGs overflow the call stack
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

// ---------- Project settings › Logo ----------

/** What each kept picture was asked for, by attachment id: the brief or the feedback, and the
 *  picture it revised. */
export function promptsById(history) {
  const by = new Map();
  for (const g of history ?? []) by.set(g.attachment, g);
  return by;
}

/** Mount into `el` for `card`. ctx = { toast, guard, changed } (`changed()` after the logo changes). */
export function mountLogo(el, card, ctx) {
  let logo = card.settings?.logo ?? null;
  let pics = [];           // the project's image attachments, newest first
  let files = null;        // project-folder images (loaded when that source is opened)
  let gens = new Map();    // attachment id → what it was asked for
  let job = null;          // the running or last generation
  let base = null;         // the picture the next generation revises
  let source = 'pictures';
  let engine = 'codex';
  let showAll = false;
  let poll = 0;
  const thumbs = new Map(); // key → data URL

  const thumb = (key, load) => {
    if (thumbs.has(key)) return thumbs.get(key);
    thumbs.set(key, null);
    load().then((url) => { thumbs.set(key, url ? sizedSvg(url) : ''); paint(); }).catch(() => { thumbs.set(key, ''); paint(); });
    return null;
  };
  const attThumb = (id) => thumb(`att:${id}`, () => api.attachmentPreview(id).then((p) => (p.kind === 'image' ? p.data : '')));
  const fileThumb = (path) => thumb(`file:${path}`, () => api.logoFilePreview(card.id, path));
  const current = () => (logo ? (logo.startsWith('att:') ? attThumb(logo.slice(4)) : fileThumb(logo.slice(5))) : null);

  const setLogo = async (next) => {
    try {
      await ctx.guard(api.setProjectLogo(card.id, next));
      logo = next;
      forgetLogo(card.id);
      ctx.changed?.();
      ctx.toast(next ? 'Logo set' : 'Logo removed');
    } catch { /* guard showed it */ }
    paint();
  };

  const reload = async () => {
    try {
      const [list, j] = await Promise.all([api.attachments(card.id), api.logoJobs(card.id)]);
      pics = list.filter((a) => IMAGE.test(a.name)).reverse();
      gens = promptsById(j.history);
      const was = job;
      job = j.jobs[0] ?? null;
      if (was?.state === 'running' && job?.id === was.id && job.state !== 'running') {
        if (job.state === 'done') { base = job.attachment; ctx.toast('New logo picture ready: Use it, or type what to change'); } else ctx.toast(`Logo generation failed: ${job.error ?? 'unknown error'}`);
      }
    } catch (e) { ctx.toast(String(e)); }
    paint();
    clearTimeout(poll);
    if (job?.state === 'running' && el.isConnected) poll = setTimeout(reload, 4000);
  };

  const upload = async (fs) => {
    let last = null;
    for (const f of fs) {
      if (!IMAGE.test(f.name) && !f.type.startsWith('image/')) { ctx.toast(`${f.name} isn't an image`); continue; }
      if (f.size > MAX) { ctx.toast(`${f.name} is over 6 MB`); continue; }
      try { last = await api.attachUpload(card.id, 'logo', pasteName(f), await f.arrayBuffer()); } catch (e) { ctx.toast(`${f.name}: ${e}`); }
    }
    if (last) { await reload(); await setLogo(`att:${last.id}`); }
  };

  const generate = async () => {
    const box = el.querySelector('#lgPrompt');
    const prompt = box.value.trim();
    if (!prompt) { box.focus(); ctx.toast(base ? 'Say what to change' : 'Describe the logo first'); return; }
    try {
      job = await ctx.guard(api.logoGenerate({ project_id: card.id, engine, prompt, base, context: card.description || null }));
      box.value = '';
      reload();
    } catch { /* guard showed it */ }
  };

  const tile = (key, url, title, extra = '') => `<li class="lgtile${logo === key ? ' on' : ''}${base && key === `att:${base}` ? ' base' : ''}">
      <button type="button" class="lgpick" data-use="${esc(key)}" title="${esc(title)}">${url ? `<img src="${url}" alt="">` : `<span class="dim small">${url === '' ? 'no preview' : '…'}</span>`}</button>${extra}</li>`;

  const picturesHtml = () => {
    if (!pics.length) return '<div class="dim small">No pictures yet: upload one, or generate one below.</div>';
    const shown = showAll ? pics : pics.slice(0, 12);
    return `<ul class="lggrid">${shown.map((a) => {
      const g = gens.get(a.id);
      const title = g ? `${g.engine}: ${g.prompt}` : `${a.name} · ${human(a.size)}`;
      return tile(`att:${a.id}`, attThumb(a.id), title, `<button type="button" class="small lgrev" data-rev="${esc(a.id)}" title="Make a new version of this picture from your feedback">Revise</button>`);
    }).join('')}</ul>${pics.length > 12 && !showAll ? `<button type="button" class="small" id="lgMore">Show all ${pics.length}</button>` : ''}`;
  };

  const filesHtml = () => {
    if (files === null) return '<div class="dim small">Looking for images in the project…</div>';
    if (!files.length) return '<div class="dim small">No images in the project folder.</div>';
    const shown = showAll ? files : files.slice(0, 12);
    return `<ul class="lggrid">${shown.map((p) => tile(`file:${p}`, fileThumb(p), p, `<div class="lgcap small dim" title="${esc(p)}">${esc(p.split('/').pop())}</div>`)).join('')}</ul>
      ${files.length > 12 && !showAll ? `<button type="button" class="small" id="lgMore">Show all ${files.length}</button>` : ''}`;
  };

  const paint = () => {
    if (!el.isConnected) return;
    const busy = job?.state === 'running';
    const cur = current();
    const baseUrl = base ? attThumb(base) : null;
    // Thumbnails and polls repaint; keep what's being typed.
    const was = el.querySelector('#lgPrompt'), typed = was?.value ?? '', focused = was && document.activeElement === was;
    el.innerHTML = `<div class="lgnow">
        <div class="lgcur">${logo ? (cur ? `<img src="${cur}" alt="Current logo">` : `<span class="dim small">${cur === '' ? 'missing' : '…'}</span>`) : '<span class="dim small">none</span>'}</div>
        <div><div class="small">${logo ? esc(logo.startsWith('file:') ? `From the project: ${logo.slice(5)}` : 'From the project\'s pictures') : 'No logo: the label shows text only.'}</div>
          ${logo ? '<button type="button" class="small" id="lgClear">Remove logo</button>' : ''}</div></div>
      <div class="row lgsrc"><label class="small"><input type="radio" name="lgSrc" value="pictures" ${source === 'pictures' ? 'checked' : ''}> Pictures &amp; uploads</label>
        <label class="small"><input type="radio" name="lgSrc" value="files" ${source === 'files' ? 'checked' : ''}> Project folder</label>
        <button type="button" class="small" id="lgUp" title="Upload an image (it's kept with the project's attachments)">Upload…</button>
        ${web ? '<button type="button" class="small" id="lgHost" title="Choose an image on the host computer">From host PC…</button>' : ''}
        <input type="file" id="lgFile" accept="image/*" hidden></div>
      <div class="lglist">${source === 'files' ? filesHtml() : picturesHtml()}</div>
      <div class="lggen">
        <div class="small"><b>Generate</b> <span class="dim">· click a picture to use it; Revise to change one</span></div>
        <div class="row"><label class="small">With <select id="lgEngine">${ENGINES.map(([v, l, t]) => `<option value="${v}" title="${esc(t)}" ${v === engine ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          ${base ? `<span class="lgbase small">Revising ${baseUrl ? `<img src="${baseUrl}" alt="">` : 'a picture'} <button type="button" class="small" id="lgFresh" title="Start a new design instead">Start over</button></span>` : ''}</div>
        <textarea id="lgPrompt" rows="3" placeholder="${base ? 'What to change: “bolder outline, swap the blue for orange, drop the shadow”…' : 'Describe the logo: “a fox head made of circuit lines, orange on dark”…'}" ${busy ? 'disabled' : ''}></textarea>
        <div class="row"><button type="button" class="primary small" id="lgGo" ${busy ? 'disabled' : ''}>${base ? 'Revise' : 'Generate'}</button>
          <span class="small dim" id="lgState">${busy ? `<span class="spin"></span> ${job.engine === 'codex' ? 'Codex is painting' : 'Claude is drawing'}… usually 1–4 minutes; you can close this and come back` : job?.state === 'failed' ? `<span class="warn">Last try failed: ${esc((job.error ?? '').slice(0, 300))}</span>` : ''}</span></div>
      </div>`;
    const box = el.querySelector('#lgPrompt');
    box.value = typed;
    if (focused) box.focus();
    el.querySelector('#lgClear')?.addEventListener('click', () => setLogo(null));
    el.querySelectorAll('[name=lgSrc]').forEach((r) => { r.onchange = () => { source = r.value; showAll = false; if (source === 'files' && files === null) api.logoCandidates(card.id).then((f) => { files = f; paint(); }).catch((e) => { files = []; ctx.toast(String(e)); paint(); }); paint(); }; });
    el.querySelector('#lgMore')?.addEventListener('click', () => { showAll = true; paint(); });
    el.querySelectorAll('[data-use]').forEach((b) => { b.onclick = () => setLogo(b.dataset.use); });
    el.querySelectorAll('[data-rev]').forEach((b) => { b.onclick = () => { base = b.dataset.rev; paint(); el.querySelector('#lgPrompt')?.focus(); }; });
    el.querySelector('#lgFresh')?.addEventListener('click', () => { base = null; paint(); });
    el.querySelector('#lgEngine').onchange = (e) => { engine = e.target.value; };
    el.querySelector('#lgGo').onclick = generate;
    el.querySelector('#lgPrompt').onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); generate(); } };
    el.querySelector('#lgUp').onclick = () => el.querySelector('#lgFile').click();
    el.querySelector('#lgFile').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; upload(fs); };
    el.querySelector('#lgHost')?.addEventListener('click', async () => {
      const p = await pickHostFile('');
      if (!p) return;
      try { const a = await ctx.guard(api.attachFromHost(card.id, 'logo', p)); await reload(); await setLogo(`att:${a.id}`); } catch { /* guard showed it */ }
    });
  };

  paint();
  reload();
  return () => clearTimeout(poll);
}
