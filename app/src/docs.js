// The Documents tab (D142): an Obsidian-like view of a project's documents and agent files.
// A file tree with search on the left, open documents as tabs in the middle (reading or editing
// view), outline and backlinks on the right. Pure helpers first, so they are testable without a
// DOM; `mountDocs` is the only part that touches the page.
//
// The project window is redrawn with innerHTML, so each project keeps one element of its own
// that is put back into the new window: open tabs and unsaved text survive.
import { renderMarkdown } from './markdown.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const isMarkdown = (path) => /\.(md|markdown|mdx|mdc)$/i.test(path);
const base = (path) => path.slice(path.lastIndexOf('/') + 1);
const stem = (path) => base(path).replace(/\.(md|markdown|mdx)$/i, '');
const dirOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const keyOf = (f) => `${f.scope}:${f.path}`;

/** Which files the tree shows: documents always, agent files and the rest by their switches. */
export function visible(files, { agent = true, other = false } = {}) {
  return files.filter((f) => (f.kind === 'agent' ? agent : f.kind === 'doc' && !f.hidden ? true : other));
}

/** Files as nested folders: { dirs: [{ name, path, dirs, files }], files }, names sorted. */
export function buildTree(files) {
  const root = { name: '', path: '', dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { name: parts[i], path: parts.slice(0, i + 1).join('/'), dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push(f);
  }
  const by = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const sorted = (n) => ({ name: n.name, path: n.path, dirs: [...n.dirs.values()].sort((a, b) => by(a.name, b.name)).map(sorted), files: n.files.sort((a, b) => by(base(a.path), base(b.path))) });
  return sorted(root);
}

/** A leading `---` block as [key, value] rows, and the text after it. */
export function splitFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!m) return { props: [], body: text };
  const props = [];
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w.-]+):\s*(.*)$/.exec(line);
    if (kv) props.push([kv[1], kv[2]]);
    else if (props.length && line.trim()) props[props.length - 1][1] += `${props[props.length - 1][1] ? ' ' : ''}${line.trim()}`;
  }
  return { props, body: text.slice(m[0].length) };
}

/** Headings outside code fences and frontmatter: { level, text, line } (line from 0). */
export function headings(text) {
  const skip = text.length - splitFrontmatter(text).body.length;
  const first = skip ? text.slice(0, skip).split('\n').length - 1 : 0;
  const out = [];
  let fence = null;
  text.split('\n').forEach((l, line) => {
    if (line < first) return;
    const f = /^\s*(```+|~~~+)/.exec(l);
    if (fence) { if (l.trim().startsWith(fence)) fence = null; return; }
    if (f) { fence = f[1]; return; }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (h) out.push({ level: h[1].length, text: h[2].replace(/[*`]/g, ''), line });
  });
  return out;
}

/** `[[target|label]]` pieces of a run of text: strings and { target, label }. */
export function wikiParts(s) {
  const out = [];
  let last = 0;
  for (const m of s.matchAll(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push({ target: m[1].trim(), label: (m[2] ?? m[1]).trim() });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

/**
 * The file a link in `from` points at: a relative path first, then (as Obsidian does) any file
 * of that name, the nearest to the top winning. Null for web addresses and unknown targets.
 */
export function resolveLink(from, target, files) {
  let t = String(target).split('#')[0].trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return null;
  try { t = decodeURIComponent(t); } catch { /* a literal % */ }
  if (!t) return files.find((f) => keyOf(f) === keyOf(from)) ?? null;
  const mine = files.filter((f) => f.scope === from.scope);
  const parts = [];
  for (const p of `${t.startsWith('/') ? '' : dirOf(from.path)}/${t}`.split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  const rel = parts.join('/').toLowerCase();
  const name = t.toLowerCase().replace(/^\.?\//, '');
  const is = (f, want) => [want, `${want}.md`, `${want}.markdown`].includes(f.path.toLowerCase());
  return mine.find((f) => is(f, rel))
    ?? mine.find((f) => is(f, name))
    ?? mine.filter((f) => [name, `${name}.md`].some((n) => f.path.toLowerCase().endsWith(`/${n}`))).sort((a, b) => a.path.length - b.path.length)[0]
    ?? null;
}

/** Search hits that are links to `file` (wiki or markdown links), one per source file. */
export function backlinks(file, hits, files) {
  const seen = new Set();
  return hits.filter((h) => {
    if (keyOf(h) === keyOf(file) || !h.line || seen.has(keyOf(h))) return false;
    const targets = [...h.text.matchAll(/\[\[([^\]|\n]+)(?:\|[^\]\n]+)?\]\]|\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? m[2]);
    const linked = targets.some((t) => { const f = resolveLink(h, t, files); return f && keyOf(f) === keyOf(file); });
    if (linked) seen.add(keyOf(h));
    return linked;
  });
}

// ---------- the view ----------

const states = new Map(); // project id → state
const LIST_MS = 15000, READ_MS = 4000;
const dirty = (t) => t.text !== t.saved;

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if ([...states.values()].some((s) => s.tabs.some(dirty))) { e.preventDefault(); e.returnValue = ''; }
  });
}

const stored = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } };

/** Put project `card`'s document view into `root`. `ctx` = { api, toast }. */
export function mountDocs(root, card, ctx) {
  if (!root) return;
  let s = states.get(card.id);
  if (!s) states.set(card.id, s = create(card.id));
  s.ctx = ctx;
  if (s.external !== !!card.external) { s.external = !!card.external; drawAll(s); }
  if (s.el.parentNode === root) return;
  root.replaceChildren(s.el);
  // A moved element forgets where it was scrolled.
  s.el.querySelector('.dv-tree').scrollTop = s.scroll.tree ?? 0;
  const page = s.el.querySelector('.dv-page, .dv-edit');
  if (page && s.active) page.scrollTop = s.active.scroll ?? 0;
  if (Date.now() - s.listed > 2000) refresh(s);
  clearInterval(s.timer);
  s.timer = setInterval(() => {
    if (!s.el.isConnected) { clearInterval(s.timer); return; }
    if (document.hidden) return;
    if (Date.now() - s.listed > LIST_MS) refresh(s);
    else follow(s);
  }, READ_MS);
}

function create(id) {
  const el = document.createElement('div');
  el.className = 'docs';
  const show = stored('hotswap.docsShow', { agent: true, other: false, info: true });
  const s = { id, el, files: null, error: '', truncated: false, listed: 0, tabs: [], active: null, shut: new Set(), query: '', hits: null, show, links: [], scroll: {}, external: false, browsing: true };
  el.innerHTML = `
    <div class="dv-side">
      <div class="dv-tools">
        <input type="text" class="dv-search" placeholder="Search (Ctrl+O)" aria-label="Search documents" autocomplete="off">
        <button type="button" class="small" data-new title="New document">＋</button>
        <button type="button" class="small" data-reload title="Read the folder again">⟳</button>
      </div>
      <div class="dv-switches small">
        <label title="CLAUDE.md, AGENTS.md, MCP configs, agent settings and memory"><input type="checkbox" data-show="agent"> Agent files</label>
        <label title="Settings files and hidden folders. Files holding keys or passwords are never shown."><input type="checkbox" data-show="other"> Hidden &amp; config</label>
      </div>
      <div class="dv-tree"></div>
    </div>
    <div class="dv-main">
      <div class="dv-tabs" role="tablist"></div>
      <div class="dv-bar"></div>
      <div class="dv-body"></div>
    </div>
    <div class="dv-info"></div>`;
  for (const b of el.querySelectorAll('[data-show]')) b.checked = !!s.show[b.dataset.show];
  wire(s);
  drawAll(s);
  return s;
}

async function refresh(s) {
  s.listed = Date.now();
  try {
    const l = await s.ctx.api.docsList(s.id);
    const changed = JSON.stringify(l.files.map(keyOf)) !== JSON.stringify(s.files?.map(keyOf)) || l.truncated !== s.truncated || s.error;
    s.files = l.files;
    s.truncated = l.truncated;
    s.error = '';
    if (changed) drawTree(s);
    if (!s.active && !s.tabs.length) {
      const top = l.files.filter((f) => f.scope === 'project');
      const first = ['readme.md', 'agents.md', 'claude.md'].map((n) => top.find((f) => f.path.toLowerCase() === n)).find(Boolean);
      // A phone starts on the file list.
      if (first && s.el.clientWidth > 640) await openFile(s, first);
    } else await follow(s);
  } catch (e) {
    s.error = String(e);
    drawTree(s);
  }
}

/** Keep a document that has no unsaved text in step with the file (agents write them). */
async function follow(s) {
  const t = s.active;
  if (!t || dirty(t) || t.saving) return;
  try {
    const doc = await s.ctx.api.docsRead(s.id, t.scope, t.path);
    if (t.gone) { t.gone = false; if (s.active === t) drawBar(s); }
    if (dirty(t) || t.saving || doc.version === t.version) return;
    take(t, doc);
    if (s.active === t) drawDoc(s);
  } catch {
    if (!t.gone) { t.gone = true; if (s.active === t) drawBar(s); }
  }
}

/** A text box only knows \n: remember the file's line endings for saving. */
function take(t, doc) {
  t.crlf = doc.text.includes('\r\n');
  t.saved = t.text = doc.text.replace(/\r\n/g, '\n');
  t.version = doc.version;
  t.readonly = doc.readonly;
  t.conflict = false;
}

async function openFile(s, file, { edit = false } = {}) {
  let t = s.tabs.find((x) => keyOf(x) === keyOf(file));
  if (!t) {
    let doc;
    try { doc = await s.ctx.api.docsRead(s.id, file.scope, file.path); } catch (e) { s.ctx.toast(String(e)); return; }
    t = s.tabs.find((x) => keyOf(x) === keyOf(file)); // opened twice while reading
    if (!t) {
      t = { scope: file.scope, path: file.path, mode: isMarkdown(file.path) ? 'read' : 'edit', scroll: 0 };
      take(t, doc);
      s.tabs.push(t);
    }
  }
  if (edit) t.mode = 'edit';
  s.active = t;
  s.browsing = false;
  s.links = [];
  drawAll(s);
  findBacklinks(s, t);
}

async function findBacklinks(s, t) {
  if (!isMarkdown(t.path)) return;
  try {
    const hits = await s.ctx.api.docsSearch(s.id, stem(t.path));
    if (s.active !== t) return;
    s.links = backlinks(t, hits, s.files ?? []);
    drawInfo(s);
  } catch { /* the outline still shows */ }
}

const locked = (s, t) => t.readonly || (s.external && t.scope === 'project');

async function save(s, t, { over = false } = {}) {
  if (!t || locked(s, t) || t.saving || (!dirty(t) && !over)) return;
  t.saving = true;
  const text = t.text;
  try {
    const at = over ? (await s.ctx.api.docsRead(s.id, t.scope, t.path)).version : t.version;
    t.version = await s.ctx.api.docsSave(s.id, t.scope, t.path, t.crlf ? text.replace(/\n/g, '\r\n') : text, at);
    t.saved = text;
    t.conflict = false;
    s.ctx.toast(`Saved ${base(t.path)}`);
  } catch (e) {
    if (String(e).includes('changed on disk')) t.conflict = true;
    s.ctx.toast(String(e));
  }
  t.saving = false;
  drawTabs(s);
  if (s.active === t) { drawBar(s); drawInfo(s); }
}

async function newFile(s) {
  if (s.external) { s.ctx.toast("External project: Hot Swap doesn't write to it"); return; }
  const from = s.active?.scope === 'project' && dirOf(s.active.path) ? `${dirOf(s.active.path)}/` : '';
  let path = await askPath(`${from}untitled.md`);
  if (!path) return;
  if (!/\.[^./]+$/.test(base(path))) path += '.md';
  try {
    await s.ctx.api.docsSave(s.id, 'project', path, isMarkdown(path) ? `# ${stem(path)}\n\n` : '', null);
  } catch (e) { s.ctx.toast(String(e)); return; }
  await refresh(s);
  await openFile(s, { scope: 'project', path }, { edit: true });
}

/** The new file's path, or '' when cancelled. A dialog: the desktop app's webview has no prompt(). */
function askPath(suggested) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'prefdlg';
    dlg.innerHTML = `<form method="dialog"><h3>New document</h3>
      <input type="text" aria-label="Path in the project" autocomplete="off">
      <div class="row"><button value="ok" class="primary">Create</button><button value="">Cancel</button></div></form>`;
    const input = dlg.querySelector('input');
    input.value = suggested;
    // Keys here are the dialog's: Esc must not also close the project window.
    dlg.onkeydown = (e) => e.stopPropagation();
    dlg.onclose = () => { dlg.remove(); resolve(dlg.returnValue === 'ok' ? input.value.trim() : ''); };
    document.body.append(dlg);
    dlg.showModal();
    input.setSelectionRange(suggested.lastIndexOf('/') + 1, suggested.lastIndexOf('.'));
  });
}

function close(s, t) {
  if (dirty(t) && !window.confirm(`Discard the unsaved changes to ${base(t.path)}?`)) return;
  const i = s.tabs.indexOf(t);
  s.tabs.splice(i, 1);
  if (s.active === t) { s.active = s.tabs[i] ?? s.tabs[i - 1] ?? null; s.links = []; if (s.active) findBacklinks(s, s.active); else s.browsing = true; }
  drawAll(s);
}

// ---------- drawing ----------

function drawAll(s) {
  drawTree(s);
  drawTabs(s);
  drawBar(s);
  drawDoc(s);
}

function fileRow(s, row) {
  const f = row.full ? { ...row, path: row.full } : row;
  const label = base(f.path);
  const t = s.tabs.find((x) => keyOf(x) === keyOf(f));
  return `<button type="button" class="dv-file k-${f.kind}${s.active && keyOf(s.active) === keyOf(f) ? ' on' : ''}" data-open="${esc(keyOf(f))}" title="${esc(f.path)}">${esc(isMarkdown(label) ? label.replace(/\.md$/i, '') : label)}${t && dirty(t) ? ' <i class="dv-dot">●</i>' : ''}</button>`;
}

function folder(s, scope, node) {
  const kids = node.dirs.map((d) => {
    const key = `${scope}:${d.path}`;
    // Home folders and hidden ones start closed.
    const open = s.shut.has(key) === (scope === 'home' || d.name.startsWith('.'));
    return `<button type="button" class="dv-dir" data-dir="${esc(key)}" aria-expanded="${open}">${esc(d.name)}</button>${open ? `<div class="dv-kids">${folder(s, scope, d)}</div>` : ''}`;
  }).join('');
  return kids + node.files.map((f) => fileRow(s, f)).join('');
}

function drawTree(s) {
  const tree = s.el.querySelector('.dv-tree');
  const note = (m) => `<div class="dim small dv-note">${m}</div>`;
  if (s.error) { tree.innerHTML = note(esc(s.error)); return; }
  if (!s.files) { tree.innerHTML = note('Loading…'); return; }
  if (s.query) {
    const hits = s.hits;
    tree.innerHTML = !hits ? note('Searching…') : !hits.length ? note('Nothing found.') : hits.map((h) => `<button type="button" class="dv-hit" data-open="${esc(keyOf(h))}" data-line="${h.line}"><b>${esc(h.path)}</b>${h.line ? `<span class="dim small">${h.line}: ${esc(h.text)}</span>` : ''}</button>`).join('');
    return;
  }
  const shown = visible(s.files, s.show);
  tree.innerHTML = [['project', 'Project'], ['home', 'Agents (home folder)']].map(([scope, label]) => {
    let files = shown.filter((f) => f.scope === scope);
    if (!files.length) return scope === 'project' ? note('No documents yet. ＋ makes one.') : '';
    // Home paths all start with `~/`; the heading says that already.
    if (scope === 'home') files = files.map((f) => ({ ...f, full: f.path, path: f.path.replace(/^~\//, '') }));
    const html = folder(s, scope, buildTree(files));
    return `<div class="dv-scope">${label}</div>${html}`;
  }).join('') + (s.truncated ? note('This project is large: not every file is listed.') : '');
}

function drawTabs(s) {
  s.el.classList.toggle('browsing', s.browsing);
  s.el.querySelector('.dv-tabs').innerHTML = s.tabs.map((t, i) => `<span class="dv-tab${t === s.active ? ' on' : ''}"><button type="button" role="tab" aria-selected="${t === s.active}" data-tab="${i}" title="${esc(t.path)}">${esc(base(t.path))}${dirty(t) ? ' <i class="dv-dot" title="Unsaved">●</i>' : ''}</button><button type="button" data-close="${i}" aria-label="Close ${esc(base(t.path))}">✕</button></span>`).join('');
}

function drawBar(s) {
  const bar = s.el.querySelector('.dv-bar');
  const t = s.active;
  if (!t) { bar.innerHTML = ''; return; }
  const ro = locked(s, t);
  bar.innerHTML = `<button type="button" class="small dv-back" data-browse>‹ Files</button>
    <span class="dv-crumbs" title="${esc(t.path)}">${t.path.split('/').map(esc).join(' <span class="dim">/</span> ')}</span>
    ${ro ? '<span class="tag">read only</span>' : ''}
    ${isMarkdown(t.path) ? `<button type="button" class="small" data-mode title="Ctrl+E">${t.mode === 'read' ? 'Edit' : 'Reading view'}</button>` : ''}
    ${ro ? '' : `<button type="button" class="small primary" data-save title="Ctrl+S" ${dirty(t) ? '' : 'disabled'}>Save</button>`}
    <button type="button" class="small dv-infobtn" data-info title="Outline and backlinks" aria-pressed="${!!s.show.info}">☰</button>
    ${t.gone ? '<div class="dv-warn">This file can no longer be read. It may have been moved or deleted.</div>' : ''}
    ${t.conflict ? '<div class="dv-warn">The file changed on disk after you opened it. <button type="button" class="small" data-theirs>Discard mine and reload</button> <button type="button" class="small" data-over>Overwrite with mine</button></div>' : ''}`;
}

/** Make relative links and [[wiki links]] in rendered markdown open in the tab. */
function linkUp(s, t, page) {
  const link = (el, target) => {
    const f = resolveLink(t, target, s.files ?? []);
    el.className = f ? 'md-link dv-link' : 'md-link dv-nolink';
    if (f) { el.dataset.open = keyOf(f); el.tabIndex = 0; el.setAttribute('role', 'link'); el.title = f.path; }
    else if (!/^[a-z]+:/i.test(target)) el.title = `Not found: ${target}`;
  };
  for (const a of page.querySelectorAll('.md-link')) link(a, a.getAttribute('title') ?? '');
  const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walk.nextNode()) if (walk.currentNode.data.includes('[[') && !walk.currentNode.parentElement.closest('code, pre')) texts.push(walk.currentNode);
  for (const node of texts) {
    node.replaceWith(...wikiParts(node.data).map((p) => {
      if (typeof p === 'string') return document.createTextNode(p);
      const span = document.createElement('span');
      span.textContent = p.label;
      link(span, p.target);
      return span;
    }));
  }
}

function drawDoc(s) {
  const body = s.el.querySelector('.dv-body');
  const t = s.active;
  if (!t) {
    body.innerHTML = '<div class="notice">Pick a document on the left, or make one with ＋.</div>';
  } else if (t.mode === 'edit') {
    let area = body.querySelector('textarea');
    if (!area || area.dataset.key !== keyOf(t)) {
      body.innerHTML = '<textarea class="dv-edit" aria-label="Document source" spellcheck="false"></textarea>';
      area = body.firstChild;
      area.dataset.key = keyOf(t);
      area.value = t.text;
      area.scrollTop = t.scroll;
    } else if (area.value !== t.text) area.value = t.text;
    area.readOnly = locked(s, t);
  } else {
    const { props, body: md } = splitFrontmatter(t.text);
    body.innerHTML = `<div class="dv-page"><div class="md">${props.length ? `<table class="dv-props">${props.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>` : ''}${renderMarkdown(md)}</div></div>`;
    linkUp(s, t, body.firstChild);
    body.firstChild.scrollTop = t.scroll;
  }
  drawInfo(s);
}

function drawInfo(s) {
  const info = s.el.querySelector('.dv-info');
  const t = s.active;
  s.el.classList.toggle('noinfo', !t || !s.show.info);
  if (!t || !isMarkdown(t.path)) { info.innerHTML = ''; return; }
  const hs = headings(t.text);
  info.innerHTML = `<h3>Outline</h3>${hs.length ? hs.map((h, i) => `<button type="button" class="dv-head" style="padding-left:${(h.level - 1) * 10 + 6}px" data-head="${i}">${esc(h.text)}</button>`).join('') : '<div class="dim small">No headings.</div>'}
    <h3>Backlinks</h3>${s.links.length ? s.links.map((h) => `<button type="button" class="dv-hit" data-open="${esc(keyOf(h))}"><b>${esc(base(h.path))}</b><span class="dim small">${esc(h.text)}</span></button>`).join('') : '<div class="dim small">Nothing links here.</div>'}`;
}

/** Scroll the open document to a heading (reading view) or a source line (editing). */
function goTo(s, line, index) {
  const area = s.el.querySelector('.dv-edit');
  if (area) {
    const at = area.value.split('\n').slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    area.blur();
    area.setSelectionRange(at, at);
    area.focus();
    return;
  }
  s.el.querySelectorAll('.dv-page > .md > .md-h')[index]?.scrollIntoView({ block: 'start' });
}

// ---------- events ----------

function wire(s) {
  const { el } = s;
  const find = (key) => {
    const i = key.indexOf(':');
    return { scope: key.slice(0, i), path: key.slice(i + 1) };
  };
  let timer = 0;

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button, .dv-link');
    if (!b || !el.contains(b)) return;
    const d = b.dataset, t = s.active;
    if (d.open) {
      const line = +d.line || 0;
      await openFile(s, find(d.open));
      if (line && s.active) {
        const before = headings(s.active.text).filter((h) => h.line < line).length - 1;
        goTo(s, line - 1, before);
      }
    } else if (d.dir) { if (!s.shut.delete(d.dir)) s.shut.add(d.dir); drawTree(s); }
    else if (d.tab) { s.active = s.tabs[+d.tab]; s.links = []; drawAll(s); findBacklinks(s, s.active); }
    else if (d.close) close(s, s.tabs[+d.close]);
    else if (d.head) goTo(s, headings(t.text)[+d.head].line, +d.head);
    else if ('new' in d) await newFile(s);
    else if ('reload' in d) await refresh(s);
    else if ('browse' in d) { s.browsing = true; drawTabs(s); }
    else if ('info' in d) { s.show.info = !s.show.info; store('hotswap.docsShow', s.show); drawBar(s); drawInfo(s); }
    else if ('mode' in d) toggleMode(s);
    else if ('save' in d) await save(s, t);
    else if ('over' in d) await save(s, t, { over: true });
    else if ('theirs' in d) {
      try { take(t, await s.ctx.api.docsRead(s.id, t.scope, t.path)); } catch (err) { s.ctx.toast(String(err)); return; }
      s.el.querySelector('.dv-edit')?.removeAttribute('data-key');
      drawAll(s);
    }
  });

  el.addEventListener('change', (e) => {
    const k = e.target.dataset?.show;
    if (!k) return;
    s.show[k] = e.target.checked;
    store('hotswap.docsShow', s.show);
    drawTree(s);
  });

  el.addEventListener('input', (e) => {
    const t = s.active;
    if (e.target.classList.contains('dv-edit') && t) {
      const was = dirty(t);
      t.text = e.target.value;
      if (was !== dirty(t)) {
        drawTabs(s);
        drawTree(s);
        const b = el.querySelector('[data-save]');
        if (b) b.disabled = !dirty(t);
      }
    } else if (e.target.classList.contains('dv-search')) {
      const q = e.target.value.trim();
      s.query = q;
      s.hits = null;
      drawTree(s);
      clearTimeout(timer);
      if (!q) return;
      timer = setTimeout(async () => {
        try {
          const hits = await s.ctx.api.docsSearch(s.id, q);
          if (s.query !== q) return;
          s.hits = hits;
        } catch (err) { s.ctx.toast(String(err)); s.hits = []; }
        drawTree(s);
      }, 250);
    }
  });

  el.addEventListener('scroll', (e) => {
    const t = e.target;
    if (t.classList.contains('dv-tree')) s.scroll.tree = t.scrollTop;
    else if (s.active && (t.classList.contains('dv-page') || t.classList.contains('dv-edit'))) s.active.scroll = t.scrollTop;
  }, true);

  el.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ['s', 'e', 'o'].includes(key)) {
      e.preventDefault();
      e.stopPropagation();
      if (key === 's') save(s, s.active);
      else if (key === 'e') toggleMode(s);
      else { s.browsing = true; drawTabs(s); el.querySelector('.dv-search').focus(); }
    } else if (e.key === 'Enter' && e.target.classList?.contains('dv-link')) {
      e.preventDefault();
      e.target.click();
    }
  });
}

function toggleMode(s) {
  const t = s.active;
  if (!t || !isMarkdown(t.path)) return;
  t.mode = t.mode === 'read' ? 'edit' : 'read';
  t.scroll = 0;
  drawBar(s);
  drawDoc(s);
  if (t.mode === 'edit') s.el.querySelector('.dv-edit').focus();
}
