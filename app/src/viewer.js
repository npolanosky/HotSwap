// Artifact and file viewer (D136): what an agent writes out as a file, shown as what it is.
// Markdown is rendered with the same renderer as agent replies; HTML runs in a frame with
// scripts but no access to the app (no same-origin, no forms, no navigation of the app's page);
// SVG is an image (scripts in it never run); CSV/TSV is a table; JSON is pretty-printed. Every
// rich view has a Source toggle to see the raw text. Pure helpers first, so they are testable
// without a DOM; `openViewer` is the only part that touches the page.
import { renderMarkdown } from './markdown.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const EXT = {
  md: 'markdown', markdown: 'markdown',
  html: 'html', htm: 'html',
  svg: 'svg',
  csv: 'csv', tsv: 'tsv',
  json: 'json',
};
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif']);
const ROW_CAP = 500; // table rows shown; the rest stay in the source

/** The viewer's kind for a file name: markdown, html, svg, csv, tsv, json, image or text. */
export function kindOf(name) {
  const ext = String(name ?? '').includes('.') ? String(name).split('.').pop().toLowerCase() : '';
  if (IMAGE.has(ext)) return 'image';
  return EXT[ext] ?? 'text';
}

/** Rich kinds have a Source toggle (the others are shown as text already). */
export const hasRich = (kind) => ['markdown', 'html', 'svg', 'csv', 'tsv', 'json'].includes(kind);

/** RFC 4180-style split: quoted fields may hold the separator, quotes ("") and line breaks. */
export function parseDelimited(text, sep = ',') {
  const rows = [];
  let row = [], field = '', q = false;
  const s = String(text ?? '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"' && field === '') q = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  // A trailing newline is not a row of its own.
  return rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '' && s.endsWith('\n') ? rows.slice(0, -1) : rows;
}

function table(rows) {
  if (!rows.length) return '<p class="dim">Empty file.</p>';
  const width = Math.max(...rows.map((r) => r.length));
  const cell = (tag, c) => `<${tag}>${esc(c ?? '')}</${tag}>`;
  const [head, ...body] = rows;
  const shown = body.slice(0, ROW_CAP);
  const more = body.length > ROW_CAP ? `<p class="dim small">Showing ${ROW_CAP} of ${body.length} rows. The Source view has all of them.</p>` : '';
  const pad = (r) => Array.from({ length: width }, (_, k) => r[k]);
  return `<div class="vw-table"><table><thead><tr>${pad(head).map((c) => cell('th', c)).join('')}</tr></thead><tbody>${shown.map((r) => `<tr>${pad(r).map((c) => cell('td', c)).join('')}</tr>`).join('')}</tbody></table></div>${more}`;
}

/** The rendered view of a file's text, as HTML. `showSource` gives the raw text instead. */
export function viewerHtml(kind, text, { showSource = false, cut = false } = {}) {
  const note = cut ? '<p class="dim small">This file is longer than the viewer reads; the rest is not shown.</p>' : '';
  if (showSource || !hasRich(kind)) return `${note}<pre class="vw-source">${esc(text)}</pre>`;
  if (kind === 'markdown') return `${note}<div class="md vw-md">${renderMarkdown(text)}</div>`;
  if (kind === 'html') return `${note}<iframe class="vw-frame" sandbox="allow-scripts" title="HTML artifact" srcdoc="${esc(text)}"></iframe>`;
  if (kind === 'svg') return `${note}<div class="vw-svg"><img alt="" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}"></div>`;
  if (kind === 'csv' || kind === 'tsv') return note + table(parseDelimited(text, kind === 'tsv' ? '\t' : ','));
  if (kind === 'json') {
    try { return `${note}<pre class="vw-source">${esc(JSON.stringify(JSON.parse(text), null, 2))}</pre>`; }
    catch (e) { return `${note}<p class="dim small">Not valid JSON (${esc(e.message)}). Shown as text.</p><pre class="vw-source">${esc(text)}</pre>`; }
  }
  return `${note}<pre class="vw-source">${esc(text)}</pre>`;
}

/**
 * Open a dialog showing a file's text as its viewer kind. Source toggles the raw view.
 * `name` titles it; `cut` says the text is only the first part of the file.
 */
export function openViewer(name, text, { cut = false } = {}) {
  const kind = kindOf(name);
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg viewerbox';
  const rich = hasRich(kind);
  let source = !rich;
  dlg.innerHTML = `<form method="dialog"><h3>${esc(name)} <span class="dim small">${esc(kind)}</span>
      ${rich ? '<button type="button" class="small vw-toggle" aria-pressed="false">Source</button>' : ''}</h3>
    <div class="vw-body"></div>
    <div class="row"><button value="ok" class="primary">Close</button></div></form>`;
  const body = dlg.querySelector('.vw-body');
  const paint = () => { body.innerHTML = viewerHtml(kind, text, { showSource: source, cut }); };
  dlg.querySelector('.vw-toggle')?.addEventListener('click', (e) => {
    source = !source;
    e.currentTarget.setAttribute('aria-pressed', String(source));
    paint();
  });
  paint();
  document.body.append(dlg);
  dlg.onclose = () => dlg.remove();
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
  dlg.showModal();
  return dlg;
}
