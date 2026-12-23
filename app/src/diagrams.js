// Project Diagrams tab (K1): a visual editor for Mermaid flowcharts and system block diagrams.
//
// Mermaid source is the source of truth. Small `%% hotswap-node` comments carry each node's
// description, tags, colour and todo flag, and `classDef hs_*` lines carry its colour into the
// rendered Mermaid diagram. The Rust store owns change detection and creates/refreshes owner
// to-dos from added or changed nodes.

const KEYWORDS = new Set(['flowchart', 'graph', 'subgraph', 'end', 'direction', 'classdef', 'class', 'style', 'linkstyle', 'click']);
const ARROWS = ['<-.->', '<-->', '<==>', '-.->', '<--', '<->', '==>', '-->', '---', '--o', '--x', '==o', '==x', '-.-', '==', '->', '--'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let mermaidPromise = null;
let renderSequence = 0;
const views = new Map();

function mermaidLib() {
  mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'dark',
      themeVariables: {
        darkMode: true,
        background: '#121418',
        primaryColor: '#20242c',
        primaryTextColor: '#d9dee7',
        primaryBorderColor: '#596273',
        secondaryColor: '#1a1d23',
        tertiaryColor: '#20242c',
        lineColor: '#7c8493',
        fontFamily: 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace',
        fontSize: '14px',
      },
      flowchart: { curve: 'basis', htmlLabels: true, useMaxWidth: false, padding: 18 },
    });
    return mermaid;
  });
  return mermaidPromise;
}

/** Normalise tags: trim leading #, lower-case, de-duplicate, safe characters only. */
export function cleanTags(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/);
  const seen = new Set();
  return raw
    .map((t) => String(t).trim().replace(/^#/, '').toLowerCase())
    .filter((t) => /^[a-z0-9][a-z0-9:._/-]{0,47}$/.test(t))
    .filter((t) => (seen.has(t) ? false : (seen.add(t), true)))
    .slice(0, 24);
}

/** Normalise a colour to #rgb/#rrggbb, or null when blank/invalid. */
export function cleanColor(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return null;
  const hex = raw.startsWith('#') ? raw.slice(1) : raw;
  if (/^[0-9a-f]{3}$/.test(hex) || /^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  return null;
}

function validId(id) {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(id) && !KEYWORDS.has(id.toLowerCase());
}

function isDirective(line) {
  const first = line.trim().split(/[\s;]/, 1)[0]?.toLowerCase() ?? '';
  return KEYWORDS.has(first);
}

function normalLabel(text) {
  return String(text ?? '')
    .replace(/<br\s*\/?>/gi, ' / ')
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function shapeLabel(raw) {
  let label = String(raw ?? '').trim();
  label = label.replace(/^[\[\](){}()\/\\]+/, '').replace(/[\[\](){}()\/\\]+$/, '').trim();
  if ((label.startsWith('"') && label.endsWith('"')) || (label.startsWith("'") && label.endsWith("'"))) label = label.slice(1, -1);
  return normalLabel(label);
}

/** Read a Mermaid node shape starting at `start`; returns end offset and its label. */
function readShape(line, start) {
  const opener = line[start];
  const close = opener === '[' || opener === '>' ? ']' : opener === '(' ? ')' : opener === '{' ? '}' : null;
  if (!close) return null;
  let i = start + 1;
  let depth = 1;
  let quote = null;
  while (i < line.length) {
    const c = line[i];
    if (quote) {
      if (c === quote && line[i - 1] !== '\\') quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === opener && opener !== '>') {
      depth++;
    } else if (c === close) {
      depth--;
      if (depth === 0) break;
    }
    i++;
  }
  if (i >= line.length) return null;
  return { end: i + 1, label: shapeLabel(line.slice(start + 1, i)) };
}

function readIdentifier(line, at) {
  if (!/[A-Za-z_]/.test(line[at] ?? '')) return null;
  let i = at + 1;
  while (i < line.length) {
    const c = line[i];
    if (/[A-Za-z0-9_.]/.test(c)) { i++; continue; }
    if (c === '-' && !/[-=>]/.test(line[i + 1] ?? '')) { i++; continue; }
    break;
  }
  return { end: i, id: line.slice(at, i) };
}

/** Read an arrow at `at`, including an inline `-- text -->` label or trailing `|label|`. */
function readArrow(line, at) {
  for (const arrow of ARROWS) {
    if (!line.startsWith(arrow, at)) continue;
    let end = at + arrow.length;
    let label = '';
    if ((arrow === '--' || arrow === '==') && end < line.length && !/[\s>.]/.test(line[end])) {
      const tail = line.slice(end);
      const hit = /^(.*?)(-->|---|==>|===)/.exec(tail);
      if (hit) {
        label = normalLabel(hit[1]);
        end += hit[0].length;
      }
    }
    let j = end;
    while (/\s/.test(line[j] ?? '')) j++;
    if (line[j] === '|') {
      const close = line.indexOf('|', j + 1);
      if (close !== -1) {
        label = normalLabel(line.slice(j + 1, close));
        end = close + 1;
      }
    }
    return { end, label };
  }
  return null;
}

function scanStatement(line, onNode, onEdge) {
  let i = 0;
  let pending = null;
  while (i < line.length) {
    const c = line[i];
    if (/\s/.test(c) || ';,&'.includes(c)) { i++; continue; }
    if (line.startsWith(':::', i)) {
      i += 3;
      while (/[A-Za-z0-9_-]/.test(line[i] ?? '')) i++;
      continue;
    }
    if (c === '|') {
      const close = line.indexOf('|', i + 1);
      i = close === -1 ? line.length : close + 1;
      continue;
    }
    const arrowHere = readArrow(line, i);
    if (arrowHere) {
      pending = { from: pending, label: arrowHere.label };
      i = arrowHere.end;
      continue;
    }
    const ident = readIdentifier(line, i);
    if (ident) {
      let j = ident.end;
      while (/\s/.test(line[j] ?? '')) j++;
      let label = '';
      if (j < line.length && '[( {>'.replace(' ', '').includes(line[j])) {
        const shape = readShape(line, j);
        if (shape) { label = shape.label; i = shape.end; }
        else i = ident.end;
      } else {
        i = ident.end;
      }
      const id = ident.id;
      if (!KEYWORDS.has(id.toLowerCase())) {
        onNode(id, label);
        if (pending?.from) onEdge(pending.from, id, pending.label ?? '');
        pending = id;
      }
      continue;
    }
    i++;
  }
}

function metadataFromComment(line) {
  const hit = /^%%\s*hotswap-node\s+([A-Za-z_][A-Za-z0-9_.-]*)\s+(.+)$/.exec(line.trim());
  if (!hit) return null;
  try { return { id: hit[1], meta: JSON.parse(hit[2]) }; } catch { return null; }
}

/**
 * Parse the subset of Mermaid flowcharts used by the editor: node ids/labels, edges and the
 * structured metadata comments. Rendering and full syntax validation stay with Mermaid.
 */
export function parseMermaid(source) {
  const metas = new Map();
  for (const line of String(source ?? '').split(/\r?\n/)) {
    const hit = metadataFromComment(line);
    if (hit && validId(hit.id)) metas.set(hit.id, hit.meta ?? {});
  }
  const order = [];
  const labels = new Map();
  const edges = [];
  const addNode = (id, label) => {
    if (!validId(id)) return;
    if (!labels.has(id)) { labels.set(id, id); order.push(id); }
    if (label) labels.set(id, label);
  };
  for (const raw of String(source ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('%%') || line.startsWith('#') || isDirective(line)) continue;
    scanStatement(line, addNode, (from, to, label) => { if (validId(from) && validId(to)) edges.push({ from, to, label }); });
  }
  const nodes = order.map((id) => {
    const meta = metas.get(id) ?? {};
    const tags = cleanTags(meta.tags ?? []);
    const todo = typeof meta.todo === 'boolean' ? meta.todo : !tags.some((t) => t === 'reference' || t === 'ignore');
    return {
      id,
      title: labels.get(id) || id,
      description: normalLabel(meta.description ?? ''),
      tags,
      color: cleanColor(meta.color),
      todo,
    };
  });
  return { nodes, edges };
}

function metaPayload(node) {
  const out = {};
  if (node.description) out.description = node.description;
  if (node.tags?.length) out.tags = cleanTags(node.tags);
  if (node.color) out.color = cleanColor(node.color);
  if (node.todo === false) out.todo = false;
  return out;
}

function metaLine(id, node) {
  const payload = metaPayload(node);
  return Object.keys(payload).length ? `%% hotswap-node ${id} ${JSON.stringify(payload)}` : '';
}

function stripMeta(source, id) {
  const re = new RegExp(`^\\s*%%\\s*hotswap-node\\s+${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
  return String(source ?? '').split(/\r?\n/).filter((line) => !re.test(line));
}

function stripManagedColorClasses(source) {
  return String(source ?? '').split(/\r?\n/).filter((line) => {
    const t = line.trim();
    if (/^classDef\s+hs_[A-Za-z0-9_]+\s+/i.test(t)) return false;
    if (/^class\s+\S+\s+hs_[A-Za-z0-9_]+\s*;?$/i.test(t)) return false;
    return true;
  });
}

function inkFor(color) {
  const c = cleanColor(color) ?? '#ffffff';
  const hex = c.length === 4 ? c.slice(1).split('').map((x) => x + x).join('') : c.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (r * 0.299 + g * 0.587 + b * 0.114) > 150 ? '#111418' : '#ffffff';
}

/** Remove our colour classes and regenerate one stable classDef per coloured node. */
export function syncColorClasses(source) {
  let lines = stripManagedColorClasses(source);
  while (lines.length && lines.at(-1).trim() === '') lines.pop();
  const { nodes } = parseMermaid(lines.join('\n'));
  const extra = [];
  for (const node of nodes) {
    if (!node.color) continue;
    const cls = `hs_${node.id.replace(/[^A-Za-z0-9_]/g, '_')}`;
    extra.push(`  classDef ${cls} fill:${node.color},stroke:${node.color},color:${inkFor(node.color)};`);
    extra.push(`  class ${node.id} ${cls};`);
  }
  return [...lines, ...extra].join('\n').replace(/\n*$/, '\n');
}

function escapeLabel(title) {
  return String(title || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\n/g, ' ');
}

function findNodeShape(line, id) {
  let i = 0;
  while (i < line.length) {
    if (line.startsWith(':::', i)) { i += 3; while (/[A-Za-z0-9_-]/.test(line[i] ?? '')) i++; continue; }
    if (line[i] === '|') { const close = line.indexOf('|', i + 1); i = close === -1 ? line.length : close + 1; continue; }
    if (readArrow(line, i)) { i = readArrow(line, i).end; continue; }
    const ident = readIdentifier(line, i);
    if (ident) {
      let j = ident.end;
      while (/\s/.test(line[j] ?? '')) j++;
      if (ident.id === id && j < line.length && '[( {>'.replace(' ', '').includes(line[j])) {
        const shape = readShape(line, j);
        if (shape) return { start: i, end: shape.end };
      }
      i = ident.end;
      continue;
    }
    i++;
  }
    return null;
}

/** Change a node's label while keeping the rest of the Mermaid source intact. */
export function replaceNodeLabel(source, id, title) {
  const lines = String(source ?? '').split(/\r?\n/);
  const label = escapeLabel(title || id);
  for (let n = 0; n < lines.length; n++) {
    if (lines[n].trim().startsWith('%%')) continue;
    const span = findNodeShape(lines[n], id);
    if (span) {
      lines[n] = `${lines[n].slice(0, span.start)}${id}["${label}"]${lines[n].slice(span.end)}`;
      return lines.join('\n');
    }
  }
  let at = lines.findIndex((line) => /^\s*(flowchart|graph)\b/i.test(line));
  at = at === -1 ? 0 : at + 1;
  lines.splice(at, 0, `  ${id}["${label}"]`);
  return lines.join('\n');
}

/** Set (or clear) a node's structured metadata and keep its Mermaid colour class in sync. */
export function setNodeMeta(source, id, patch) {
  const existing = parseMermaid(source).nodes.find((n) => n.id === id) ?? { id, title: id, description: '', tags: [], color: null, todo: true };
  const node = {
    ...existing,
    description: normalLabel(patch.description ?? existing.description),
    tags: cleanTags(patch.tags ?? existing.tags),
    color: patch.color === undefined ? existing.color : cleanColor(patch.color),
    todo: patch.todo === undefined ? existing.todo : !!patch.todo,
  };
  const lines = stripMeta(source, id);
  while (lines.length && lines.at(-1).trim() === '') lines.pop();
  const meta = metaLine(id, node);
  if (meta) lines.push(meta);
  return syncColorClasses(lines.join('\n'));
}

/** Add a new standalone node. The caller can then call setNodeMeta for its metadata. */
export function addNode(source, { id, title }) {
  const nodeId = String(id || '').trim();
  if (!validId(nodeId)) throw new Error('Node id must start with a letter or _, and use letters, numbers, _, . or -');
  if (parseMermaid(source).nodes.some((n) => n.id === nodeId)) throw new Error(`Node ${nodeId} already exists`);
  let out = String(source ?? '');
  if (out && !out.endsWith('\n')) out += '\n';
  out += `  ${nodeId}["${escapeLabel(title || nodeId)}"]\n`;
  return out;
}

/** Remove a node and its links while keeping any other nodes/links that shared a line. */
export function removeNode(source, id) {
  const out = [];
  for (const line of stripMeta(source, id)) {
    const t = line.trim();
    if (!t || t.startsWith('%%') || isDirective(t)) { out.push(line); continue; }
    const localNodes = [];
    const localEdges = [];
    scanStatement(t, (nodeId, label) => localNodes.push({ id: nodeId, label }), (from, to, label) => localEdges.push({ from, to, label }));
    if (!localNodes.some((n) => n.id === id)) { out.push(line); continue; }
    const keptEdges = localEdges.filter((e) => e.from !== id && e.to !== id);
    if (keptEdges.length) {
      out.push(...keptEdges.map((e) => `  ${e.from} -->${e.label ? `|${e.label}|` : ''} ${e.to}`));
    } else {
      for (const n of localNodes) if (n.id !== id) out.push(`  ${n.id}["${escapeLabel(n.label || n.id)}"]`);
    }
  }
  return syncColorClasses(out.join('\n'));
}

/** Append one connection to the source. */
export function addEdge(source, from, to, label = '') {
  if (!validId(from) || !validId(to)) throw new Error('Choose two nodes for the connection');
  let out = String(source ?? '');
  if (out && !out.endsWith('\n')) out += '\n';
  const text = normalLabel(label).replace(/\|/g, '/');
  out += `  ${from} -->${text ? `|${text}|` : ''} ${to}\n`;
  return out;
}

/** Remove the first matching connection, preserving other connections on the same line. */
export function removeEdge(source, from, to, label = '') {
  const lines = String(source ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('%%') || isDirective(t)) continue;
    const lineEdges = [];
    scanStatement(t, () => {}, (a, b, l) => lineEdges.push({ from: a, to: b, label: l }));
    const at = lineEdges.findIndex((e) => e.from === from && e.to === to && (!label || e.label === label));
    if (at === -1) continue;
    lineEdges.splice(at, 1);
    if (!lineEdges.length) { lines.splice(i, 1); i--; }
    else lines[i] = `  ${lineEdges.map((e) => `${e.from} -->${e.label ? `|${e.label}|` : ''} ${e.to}`).join('; ')}`;
  }
  return lines.join('\n');
}

/** Apply a node edit to a draft source: label, metadata, then colour classes. */
export function updateNode(source, id, node) {
  let out = replaceNodeLabel(source, id, node.title || id);
  out = setNodeMeta(out, id, node);
  return out;
}

function starter(kind) {
  return kind === 'block'
    ? 'flowchart LR\n  subgraph system["System"]\n    ui["UI"] --> api["API"]\n    api --> db[("Database")]\n  end\n'
    : 'flowchart LR\n  api["API"] --> db[("Database")]\n';
}

function uniqueTitle(library, base) {
  if (!library.some((d) => d.title === base)) return base;
  let n = 2;
  while (library.some((d) => d.title === `${base} ${n}`)) n++;
  return `${base} ${n}`;
}

function uniqueNodeId(nodes, base = 'node') {
  const used = new Set(nodes.map((n) => n.id));
  let n = nodes.length + 1;
  while (used.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

function editFields(diagram) {
  return {
    id: diagram.id || '',
    title: diagram.title || '',
    kind: diagram.kind === 'block' ? 'block' : 'mermaid',
    source: diagram.source ?? '',
    description: diagram.description ?? '',
    tags: cleanTags(diagram.tags ?? []),
    color: cleanColor(diagram.color),
    auto_todo: diagram.auto_todo !== false,
  };
}

function stateFor(projectId) {
  let s = views.get(projectId);
  if (!s) {
    s = {
      projectId,
      library: null,
      activeId: null,
      draft: null,
      selectedNode: null,
      dirty: false,
      loading: false,
      saving: false,
      error: '',
      savedNote: '',
      renderError: '',
      zoom: 1,
      codeOpen: false,
      tagFilter: '',
      renderSeq: 0,
      codeTimer: null,
    };
    views.set(projectId, s);
  }
  return s;
}

function selectDiagram(s, id) {
  const item = s.library?.find((d) => d.id === id);
  if (!item) return;
  s.activeId = id;
  s.draft = editFields(item);
  s.selectedNode = null;
  s.dirty = false;
  s.error = '';
  s.savedNote = '';
  s.renderError = '';
}

async function reload(root, s, ctx, keepDraft = false) {
  s.loading = true;
  if (!keepDraft) s.error = '';
  try {
    const list = await ctx.api.diagrams(s.projectId);
    s.library = list;
    if (keepDraft && s.draft?.id) {
      const fresh = list.find((d) => d.id === s.draft.id);
      if (fresh && !s.dirty) selectDiagram(s, fresh.id);
    } else if (!s.activeId || !list.some((d) => d.id === s.activeId)) {
      if (list.length) selectDiagram(s, list[0].id);
      else { s.activeId = null; s.draft = null; s.selectedNode = null; }
    }
  } catch (e) {
    s.error = String(e);
  } finally {
    s.loading = false;
    if (root.isConnected) draw(root, s, ctx);
  }
}

function saveNote(s) {
  if (s.error) return `<span class="diag-save err">${esc(s.error)}</span>`;
  if (s.savedNote) return `<span class="diag-save ok">${esc(s.savedNote)}</span>`;
  if (s.dirty) return '<span class="diag-save dirty">Unsaved changes</span>';
  return '<span class="diag-save">Saved</span>';
}

function nodeListHtml(s, nodes) {
  const q = s.tagFilter.trim().toLowerCase();
  const shown = nodes.filter((n) => !q || `${n.id} ${n.title} ${n.tags.join(' ')} ${n.description}`.toLowerCase().includes(q));
  if (!nodes.length) return '<div class="dim small">Add a node to start building the diagram.</div>';
  return `<div class="diag-node-list" id="diagNodeList">${shown.length ? shown.map((n) => `<button type="button" class="diag-node-row${s.selectedNode === n.id ? ' on' : ''}" data-diag-node="${esc(n.id)}" title="${esc(n.description || n.title)}">
      <i class="diag-dot" style="background:${n.color || 'var(--dim)'}"></i>
      <span class="diag-node-name"><b>${esc(n.title)}</b><small>${esc(n.id)}</small></span>
      <span class="diag-node-tags">${n.tags.slice(0, 3).map((t) => `<span>#${esc(t)}</span>`).join('')}${n.tags.length > 3 ? `<span>+${n.tags.length - 3}</span>` : ''}${n.todo ? '' : '<span title="Changes to this node do not create a to-do">no task</span>'}</span>
    </button>`).join('') : `<div class="dim small">No nodes match “${esc(s.tagFilter)}”.</div>`}</div>`;
}

function inspectorHtml(s, nodes, edges) {
  const selected = nodes.find((n) => n.id === s.selectedNode) ?? null;
  return `<div class="diag-inspector">
    <section class="diag-card">
      <h4>Selected node</h4>
      ${selected ? `<form data-diag-node-form>
        <label>Title<input type="text" name="title" required maxlength="160" value="${esc(selected.title)}"></label>
        <label>Description<textarea name="description" rows="3" placeholder="What it does and why it exists">${esc(selected.description)}</textarea></label>
        <label>Tags<input type="text" name="tags" value="${esc(selected.tags.join(', '))}" placeholder="backend, auth, owned-by-api"></label>
        <div class="diag-field-row"><label>Color<input type="text" name="color" value="${esc(selected.color ?? '')}" placeholder="#6fd3c4 or blank"></label><input type="color" value="${esc(selected.color || '#6fd3c4')}" data-diag-color-pick aria-label="Pick node color"></div>
        <label class="diag-check"><input type="checkbox" name="todo" ${selected.todo ? 'checked' : ''}> Create/refresh a to-do when this node changes</label>
        <div class="row"><button type="submit" class="primary">Apply node</button><button type="button" data-diag-delete-node>Delete node</button></div>
      </form>` : '<div class="dim small">Click a block in the chart, or choose a node below, to edit its title, description, tags and color.</div>'}
    </section>
    <section class="diag-card">
      <h4>Nodes <span class="n">${nodes.length}</span></h4>
      <input type="search" class="diag-filter" data-diag-filter placeholder="Filter nodes or tags" value="${esc(s.tagFilter)}" aria-label="Filter diagram nodes">
      ${nodeListHtml(s, nodes)}
    </section>
    <section class="diag-card">
      <h4>Connections <span class="n">${edges.length}</span></h4>
      <form class="diag-edge-form" data-diag-edge-form>
        <select name="from" aria-label="From node">${nodes.map((n) => `<option value="${esc(n.id)}">${esc(n.title)} (${esc(n.id)})</option>`).join('')}</select>
        <span>→</span>
        <select name="to" aria-label="To node">${nodes.map((n) => `<option value="${esc(n.id)}">${esc(n.title)} (${esc(n.id)})</option>`).join('')}</select>
        <input type="text" name="label" maxlength="120" placeholder="Label (optional)" aria-label="Connection label">
        <button type="submit" class="small" ${nodes.length ? '' : 'disabled'}>Add link</button>
      </form>
      <div class="diag-edge-list">${edges.length ? edges.map((e, i) => `<div class="diag-edge-row"><span><b>${esc(e.from)}</b> → <b>${esc(e.to)}</b>${e.label ? ` <span class="dim">${esc(e.label)}</span>` : ''}</span><button type="button" class="small" data-diag-edge="${i}" title="Remove this connection">✕</button></div>`).join('') : '<div class="dim small">No connections yet.</div>'}</div>
    </section>
  </div>`;
}

function diagramHtml(s) {
  const draft = s.draft;
  if (!draft) return '';
  const { nodes, edges } = parseMermaid(draft.source);
  const tags = [...new Set(nodes.flatMap((n) => n.tags))];
  const legend = tags.length ? `<div class="diag-legend"><span class="dim">Roles</span>${tags.slice(0, 18).map((t) => {
    const color = nodes.find((n) => n.tags.includes(t) && n.color)?.color;
    return `<span class="diag-legend-chip"><i class="diag-dot" style="background:${color || 'var(--dim)'}"></i>#${esc(t)}</span>`;
  }).join('')}</div>` : '';
  return `<header class="diag-toolbar">
      <input class="diag-title" type="text" data-diag-title maxlength="180" value="${esc(draft.title)}" placeholder="Diagram title" aria-label="Diagram title">
      <select class="small" data-diag-kind aria-label="Diagram kind"><option value="mermaid"${draft.kind === 'mermaid' ? ' selected' : ''}>Mermaid chart</option><option value="block"${draft.kind === 'block' ? ' selected' : ''}>Block diagram</option></select>
      ${saveNote(s)}
      <button type="button" class="primary" data-diag-save ${s.saving ? 'disabled' : ''}>${s.saving ? 'Saving…' : 'Save'}</button>
      <button type="button" class="small" data-diag-copy title="Copy the Mermaid source">Copy source</button>
      <button type="button" class="small" data-diag-export title="Download the rendered diagram as SVG">Export SVG</button>
      <button type="button" class="small danger" data-diag-delete-diagram title="Delete this diagram">Delete</button>
    </header>
    <div class="diag-canvas-wrap">
      <div class="diag-canvas-bar">
        <span class="dim small">${nodes.length} node${nodes.length === 1 ? '' : 's'} · ${edges.length} link${edges.length === 1 ? '' : 's'}</span>
        <span class="diag-zoom"><button type="button" class="small" data-diag-zoom="out" title="Zoom out">−</button><b>${Math.round(s.zoom * 100)}%</b><button type="button" class="small" data-diag-zoom="in" title="Zoom in">+</button><button type="button" class="small" data-diag-zoom="reset" title="Reset zoom">Fit</button></span>
      </div>
      <div class="diag-canvas" id="diagCanvas" tabindex="0" aria-label="Diagram preview"><div class="diag-rendering">Rendering…</div></div>
      <div class="diag-error" id="diagError" ${s.renderError ? '' : 'hidden'}>${esc(s.renderError)}</div>
      ${legend}
    </div>
    <details class="diag-code" ${s.codeOpen ? 'open' : ''}>
      <summary>Mermaid source <span class="dim small">edit directly or paste a chart</span></summary>
      <textarea id="diagSource" spellcheck="false" aria-label="Mermaid source">${esc(draft.source)}</textarea>
    </details>
    <div class="diag-lower">
      <section class="diag-card diag-diagram-info">
        <h4>Diagram</h4>
        <label>Description<textarea rows="2" data-diag-description placeholder="What this diagram explains">${esc(draft.description)}</textarea></label>
        <label>Tags<input type="text" data-diag-tags value="${esc(draft.tags.join(', '))}" placeholder="architecture, backend, roadmap"></label>
        <div class="diag-field-row"><label>Color<input type="text" data-diag-color value="${esc(draft.color ?? '')}" placeholder="#6fd3c4 or blank"></label><input type="color" value="${esc(draft.color || '#6fd3c4')}" data-diag-diagram-color aria-label="Pick diagram color"></div>
        <label class="diag-check"><input type="checkbox" data-diag-auto-todo ${draft.auto_todo ? 'checked' : ''}> Automatically create to-dos from node changes</label>
        <div class="row"><button type="button" class="small" data-diag-replace-source>Duplicate as new diagram</button></div>
      </section>
      ${inspectorHtml(s, nodes, edges)}
    </div>
    <section class="diag-card">
      <h4>Add node</h4>
      <form class="diag-add-node" data-diag-add-node>
        <input type="text" name="id" placeholder="id (optional)" maxlength="64" aria-label="New node id">
        <input type="text" name="title" placeholder="Title" required maxlength="160" aria-label="New node title">
        <input type="text" name="tags" placeholder="Tags (comma separated)" aria-label="New node tags">
        <div class="diag-field-row"><input type="text" name="description" placeholder="Description" aria-label="New node description"><input type="color" name="colorPicker" value="#6fd3c4" data-diag-color-pick aria-label="Pick new node color"><input type="text" name="color" placeholder="Color" aria-label="New node color"></div>
        <label class="diag-check"><input type="checkbox" name="todo" checked> Create a to-do when this node changes</label>
        <button type="submit" class="primary">＋ Add node</button>
      </form>
    </section>`;
}

function draw(root, s, ctx) {
  if (!root.isConnected) return;
  if (s.library === null) {
    root.innerHTML = `<div class="diag-shell"><aside class="diag-side"><div class="diag-side-head"><b>Diagrams</b></div><div class="dim small">Loading…</div></aside><section class="diag-work">${s.error ? `<div class="notice">${esc(s.error)}</div>` : '<div class="notice">Loading diagrams…</div>'}</section></div>`;
    return;
  }
  if (!s.library.length) {
    root.innerHTML = `<div class="diag-empty">
      <h3>System diagrams</h3>
      <p class="dim">Map a system as a Mermaid chart or block diagram, edit it visually, and turn changes into to-dos for yourself or an agent.</p>
      <div class="row"><button type="button" class="primary" data-diag-create="mermaid">＋ New Mermaid chart</button><button type="button" data-diag-create="block">＋ New block diagram</button></div>
      <p class="dim small">Mermaid source is stored in Hot Swap's project data, outside the repository. Agents can read and update it with <code>hotswap diagram list</code>, <code>hotswap diagram show ID</code> and <code>hotswap diagram set ID --source FILE</code>.</p>
      ${s.error ? `<div class="banner">${esc(s.error)}</div>` : ''}
    </div>`;
    return;
  }
  root.innerHTML = `<div class="diag-shell">
    <aside class="diag-side">
      <div class="diag-side-head"><b>Diagrams <span class="n">${s.library.length}</span></b><button type="button" class="small" data-diag-reload title="Read the diagrams again">↻</button></div>
      <ul class="diag-list">${s.library.map((d) => `<li><button type="button" class="${d.id === s.activeId ? 'on' : ''}" data-diag-open="${esc(d.id)}"><b>${esc(d.title)}</b><small>${d.kind === 'block' ? 'Block' : 'Mermaid'} · ${parseMermaid(d.source).nodes.length} nodes</small></button></li>`).join('')}</ul>
      <div class="diag-side-actions">
        <button type="button" class="small" data-diag-create="mermaid" title="Create a Mermaid chart">＋ Mermaid</button>
        <button type="button" class="small" data-diag-create="block" title="Create a block diagram">＋ Block</button>
      </div>
      <div class="diag-side-note">
        <button type="button" class="primary wide" data-diag-agent ${s.dirty || s.saving ? 'disabled' : ''} title="Runs an agent beside the current task: it inspects the repository and updates this diagram through the Hot Swap CLI">Update with agent</button>
        <button type="button" class="small wide" data-diag-brief title="Copy instructions for an agent that will update this diagram">Copy agent brief</button>
        <p class="dim small">Added or changed nodes create or refresh to-dos automatically when this diagram is saved.</p>
      </div>
      ${s.error ? `<div class="diag-side-error">${esc(s.error)}</div>` : ''}
    </aside>
    <section class="diag-work">
      ${diagramHtml(s)}
    </section>
  </div>`;
  renderCanvas(root, s);
}

function selectNode(root, s, id) {
  s.selectedNode = id;
  draw(root, s, s._ctx);
}

function applyZoom(root, s) {
  const svg = root.querySelector('#diagCanvas svg');
  if (svg) {
    svg.style.width = `${Math.round(s.zoom * 100)}%`;
    svg.style.height = 'auto';
    svg.style.maxWidth = 'none';
  }
  const label = root.querySelector('.diag-zoom b');
  if (label) label.textContent = `${Math.round(s.zoom * 100)}%`;
}

async function renderCanvas(root, s) {
  const canvas = root.querySelector('#diagCanvas');
  if (!canvas || !s.draft) return;
  const seq = ++s.renderSeq;
  const source = s.draft.source;
  const errEl = root.querySelector('#diagError');
  if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
  canvas.innerHTML = '<div class="diag-rendering">Rendering…</div>';
  try {
    const mermaid = await mermaidLib();
    const id = `hs-diagram-${++renderSequence}`;
    const { svg } = await mermaid.render(id, source);
    if (seq !== s.renderSeq || !canvas.isConnected) return;
    canvas.innerHTML = svg;
    s.renderError = '';
    const svgEl = canvas.querySelector('svg');
    if (svgEl) {
      svgEl.style.maxWidth = 'none';
      svgEl.style.height = 'auto';
      svgEl.style.width = `${Math.round(s.zoom * 100)}%`;
      const { nodes } = parseMermaid(source);
      for (const g of svgEl.querySelectorAll('g.node')) {
        const raw = g.getAttribute('data-id') || g.id || '';
        const node = nodes.find((n) => raw === n.id || raw.includes(`-${n.id}-`) || raw.endsWith(`-${n.id}`)) || nodes.find((n) => (g.textContent ?? '').trim() === n.title);
        if (!node) continue;
        g.dataset.nodeId = node.id;
        g.classList.add('diag-svg-node');
        if (node.id === s.selectedNode) g.classList.add('diag-selected');
        g.setAttribute('role', 'button');
        g.setAttribute('tabindex', '0');
        g.setAttribute('aria-label', `${node.title}. Select to edit.`);
        const choose = (ev) => { ev.preventDefault(); ev.stopPropagation(); selectNode(root, s, node.id); };
        g.addEventListener('click', choose);
        g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') choose(ev); });
      }
    }
  } catch (e) {
    if (seq !== s.renderSeq || !canvas.isConnected) return;
    s.renderError = String(e?.message ?? e).split('\n')[0] || 'Mermaid could not render this diagram';
    canvas.innerHTML = '<div class="diag-render-failed">The source has a Mermaid error.</div>';
    if (errEl) { errEl.hidden = false; errEl.textContent = s.renderError; }
  }
}

function refreshNodeList(root, s) {
  const holder = root.querySelector('#diagNodeList');
  if (!holder || !s.draft) return;
  const { nodes } = parseMermaid(s.draft.source);
  const replacement = document.createElement('div');
  replacement.innerHTML = nodeListHtml(s, nodes);
  const next = replacement.firstElementChild;
  if (next) holder.replaceWith(next);
}

function scheduleSourceRender(root, s, ctx) {
  clearTimeout(s.codeTimer);
  s.codeTimer = setTimeout(() => {
    if (!root.isConnected || !s.draft) return;
    refreshNodeList(root, s);
    renderCanvas(root, s);
  }, 400);
}

async function persist(root, s, ctx, { quiet = false } = {}) {
  if (!s.draft || s.saving) return false;
  if (!s.draft.title.trim()) { s.error = 'Give the diagram a title'; draw(root, s, ctx); return false; }
  s.saving = true;
  s.error = '';
  s.savedNote = '';
  draw(root, s, ctx);
  try {
    const reply = await ctx.api.saveDiagram(s.projectId, s.draft);
    const fresh = reply?.diagram;
    if (!fresh) throw new Error('Hot Swap did not return the saved diagram');
    const at = s.library.findIndex((d) => d.id === fresh.id);
    if (at === -1) s.library.push(fresh); else s.library[at] = fresh;
    s.activeId = fresh.id;
    s.draft = editFields(fresh);
    s.selectedNode = s.selectedNode && parseMermaid(s.draft.source).nodes.some((n) => n.id === s.selectedNode) ? s.selectedNode : null;
    s.dirty = false;
    const created = reply.created ?? 0;
    const updated = reply.updated ?? 0;
    s.savedNote = created || updated ? `Saved · ${created} to-do${created === 1 ? '' : 's'} created, ${updated} updated` : 'Saved · no node changes';
    if (!quiet) ctx.toast(s.savedNote);
    if (ctx.onSaved) await Promise.resolve(ctx.onSaved(reply)).catch(() => {});
    return true;
  } catch (e) {
    s.error = String(e);
    if (!quiet) ctx.toast(s.error);
    return false;
  } finally {
    s.saving = false;
    if (root.isConnected) draw(root, s, ctx);
  }
}

async function createDiagram(root, s, ctx, kind) {
  const title = uniqueTitle(s.library ?? [], kind === 'block' ? 'System block diagram' : 'System architecture');
  try {
    const reply = await ctx.api.saveDiagram(s.projectId, { id: '', title, kind, source: starter(kind), description: '', tags: [], color: null, auto_todo: true });
    s.library = [...(s.library ?? []), reply.diagram];
    selectDiagram(s, reply.diagram.id);
    ctx.toast(`Created ${title}`);
    draw(root, s, ctx);
  } catch (e) { s.error = String(e); ctx.toast(s.error); draw(root, s, ctx); }
}

async function deleteDiagram(root, s, ctx) {
  const d = s.draft;
  if (!d?.id || !window.confirm(`Delete diagram “${d.title}”? Its saved source will be removed.`)) return;
  try {
    await ctx.api.removeDiagram(s.projectId, d.id);
    s.library = s.library.filter((x) => x.id !== d.id);
    if (s.library.length) selectDiagram(s, s.library[0].id);
    else { s.activeId = null; s.draft = null; s.selectedNode = null; }
    ctx.toast('Diagram deleted');
    draw(root, s, ctx);
  } catch (e) { s.error = String(e); ctx.toast(s.error); draw(root, s, ctx); }
}

export function agentBrief(d) {
  return `Update Hot Swap diagram “${d.title}” (id ${d.id}) from this project's current structure.\n\n1. Read the current source with: hotswap diagram show ${d.id}\n2. Inspect the repository structure, inputs/outputs, components and data flows.\n3. Preserve intentional existing detail. Add/rename/reconnect nodes, subgraphs and flows where the code now differs.\n4. Add metadata comments for important nodes, for example:\n   %% hotswap-node api {"description":"Request entry point","tags":["backend","public"],"color":"#4f8cff"}\n5. Write the complete Mermaid source to /tmp/hotswap-diagram-${d.id}.mmd, then run:\n   hotswap diagram set ${d.id} --source /tmp/hotswap-diagram-${d.id}.mmd\n6. Do not modify project files. Saving the diagram automatically creates or refreshes one owner to-do per added or changed node (set "todo":false or tag a reference node to opt out).`;
}

function exportSvg(root, ctx) {
  const svg = root.querySelector('#diagCanvas svg');
  if (!svg) { ctx.toast('Nothing rendered yet'); return; }
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.style.width = '';
  clone.style.maxWidth = '';
  const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(root.querySelector('[data-diag-title]')?.value || 'diagram').replace(/[^\w.-]+/g, '-')}.svg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  ctx.toast('SVG exported');
}

/** Mount the Diagrams tab. `ctx` = { api, toast, guard, updateWithAgent, onSaved }. */
export function mountDiagrams(root, project, ctx) {
  if (!root) return;
  const s = stateFor(project.id);
  s._ctx = ctx;

  root.onclick = async (event) => {
    const t = event.target.closest?.('button, [data-diag-node]');
    if (!t || !root.contains(t)) return;
    if (t.dataset.diagOpen) {
      if (s.dirty && !window.confirm('Discard unsaved changes in the current diagram?')) return;
      selectDiagram(s, t.dataset.diagOpen);
      draw(root, s, ctx);
      return;
    }
    if (t.dataset.diagCreate) { await createDiagram(root, s, ctx, t.dataset.diagCreate); return; }
    if (t.hasAttribute('data-diag-reload')) { await reload(root, s, ctx, true); return; }
    if (t.hasAttribute('data-diag-save')) { await persist(root, s, ctx); return; }
    if (t.hasAttribute('data-diag-copy')) {
      try { await navigator.clipboard.writeText(s.draft?.source ?? ''); ctx.toast('Mermaid source copied'); }
      catch { ctx.toast('Could not access the clipboard'); }
      return;
    }
    if (t.hasAttribute('data-diag-export')) { exportSvg(root, ctx); return; }
    if (t.dataset.diagZoom) {
      s.zoom = t.dataset.diagZoom === 'reset' ? 1 : Math.max(0.5, Math.min(2.5, s.zoom + (t.dataset.diagZoom === 'in' ? 0.15 : -0.15)));
      applyZoom(root, s);
      return;
    }
    if (t.dataset.diagNode) { selectNode(root, s, t.dataset.diagNode); return; }
    if (t.dataset.diagEdge != null) {
      const edge = parseMermaid(s.draft.source).edges[Number(t.dataset.diagEdge)];
      if (!edge) return;
      s.draft.source = removeEdge(s.draft.source, edge.from, edge.to, edge.label);
      s.dirty = true;
      draw(root, s, ctx);
      return;
    }
    if (t.hasAttribute('data-diag-delete-node')) {
      if (!s.selectedNode) return;
      s.draft.source = removeNode(s.draft.source, s.selectedNode);
      s.selectedNode = null;
      s.dirty = true;
      draw(root, s, ctx);
      return;
    }
    if (t.hasAttribute('data-diag-brief')) {
      try { await navigator.clipboard.writeText(agentBrief(s.draft)); ctx.toast('Agent brief copied'); }
      catch { ctx.toast('Could not access the clipboard'); }
      return;
    }
    if (t.hasAttribute('data-diag-agent')) {
      if (!s.draft) return;
      if (s.dirty) { ctx.toast('Save your edits first, then start the agent'); return; }
      try {
        const msg = await ctx.updateWithAgent(s.draft);
        ctx.toast(msg || 'Agent started');
      } catch (e) { ctx.toast(String(e)); }
      return;
    }
    if (t.hasAttribute('data-diag-replace-source')) {
      if (!s.draft || !s.draft.id) return;
      try {
        const reply = await ctx.api.saveDiagram(s.projectId, { id: '', title: uniqueTitle(s.library, `${s.draft.title} copy`), kind: s.draft.kind, source: s.draft.source, description: s.draft.description, tags: s.draft.tags, color: s.draft.color, auto_todo: s.draft.auto_todo });
        s.library.push(reply.diagram);
        selectDiagram(s, reply.diagram.id);
        ctx.toast('Created a copy');
        draw(root, s, ctx);
      } catch (e) { ctx.toast(String(e)); }
      return;
    }
    if (t.hasAttribute('data-diag-delete-diagram')) { await deleteDiagram(root, s, ctx); }
  };

  root.oninput = (event) => {
    const t = event.target;
    if (!s.draft) return;
    if (t.matches('[data-diag-title]')) { s.draft.title = t.value; s.dirty = true; updateSaveLabel(root, s); }
    else if (t.matches('[data-diag-description]')) { s.draft.description = t.value; s.dirty = true; updateSaveLabel(root, s); }
    else if (t.matches('[data-diag-tags]')) { s.draft.tags = cleanTags(t.value); s.dirty = true; updateSaveLabel(root, s); }
    else if (t.matches('[data-diag-color]')) { s.draft.color = cleanColor(t.value); s.dirty = true; updateSaveLabel(root, s); }
    else if (t.matches('#diagSource')) {
      s.draft.source = t.value;
      s.dirty = true;
      updateSaveLabel(root, s);
      scheduleSourceRender(root, s, ctx);
    } else if (t.matches('[data-diag-filter]')) {
      s.tagFilter = t.value;
      const holder = root.querySelector('#diagNodeList');
      if (holder) {
        const replacement = document.createElement('div');
        replacement.innerHTML = nodeListHtml(s, parseMermaid(s.draft.source).nodes);
        const next = replacement.firstElementChild;
        if (next) holder.replaceWith(next);
      }
    }
  };

  root.onchange = (event) => {
    const t = event.target;
    if (!s.draft) return;
    if (t.matches('[data-diag-kind]')) { s.draft.kind = t.value; s.dirty = true; updateSaveLabel(root, s); }
    else if (t.matches('[data-diag-auto-todo]')) { s.draft.auto_todo = t.checked; s.dirty = true; updateSaveLabel(root, s); }
    else if (t.matches('[data-diag-color-pick]')) {
      const input = t.closest('form, .diag-field-row')?.querySelector('input[name="color"], [data-diag-color]');
      if (input) { input.value = t.value; input.dispatchEvent(new Event('input', { bubbles: true })); }
    } else if (t.matches('[data-diag-diagram-color]')) {
      const input = root.querySelector('[data-diag-color]');
      if (input) { input.value = t.value; input.dispatchEvent(new Event('input', { bubbles: true })); }
    }
  };

  root.onsubmit = async (event) => {
    const form = event.target;
    if (!form.matches('form[data-diag-node-form], form[data-diag-edge-form], form[data-diag-add-node]') || !s.draft) return;
    event.preventDefault();
    const fd = new FormData(form);
    try {
      if (form.matches('[data-diag-node-form]') && s.selectedNode) {
        const node = {
          title: String(fd.get('title') ?? '').trim() || s.selectedNode,
          description: String(fd.get('description') ?? '').trim(),
          tags: cleanTags(fd.get('tags') ?? ''),
          color: cleanColor(fd.get('color')),
          todo: fd.get('todo') === 'on',
        };
        s.draft.source = updateNode(s.draft.source, s.selectedNode, node);
        s.dirty = true;
        ctx.toast(`Updated ${node.title}`);
      } else if (form.matches('[data-diag-edge-form]')) {
        const { nodes } = parseMermaid(s.draft.source);
        const from = String(fd.get('from') ?? '');
        const to = String(fd.get('to') ?? '');
        if (!from || !to || !nodes.some((n) => n.id === from) || !nodes.some((n) => n.id === to)) throw new Error('Choose two existing nodes');
        s.draft.source = addEdge(s.draft.source, from, to, String(fd.get('label') ?? ''));
        s.dirty = true;
        ctx.toast('Connection added');
      } else if (form.matches('[data-diag-add-node]')) {
        const { nodes } = parseMermaid(s.draft.source);
        const id = String(fd.get('id') ?? '').trim() || uniqueNodeId(nodes);
        const title = String(fd.get('title') ?? '').trim() || id;
        let out = addNode(s.draft.source, { id, title });
        out = setNodeMeta(out, id, {
          description: String(fd.get('description') ?? '').trim(),
          tags: cleanTags(fd.get('tags') ?? ''),
          color: cleanColor(fd.get('color')),
          todo: fd.get('todo') === 'on',
        });
        s.draft.source = out;
        s.selectedNode = id;
        s.dirty = true;
        ctx.toast(`Added ${title}`);
      }
      draw(root, s, ctx);
    } catch (e) { ctx.toast(String(e)); }
  };

  root.onkeydown = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      persist(root, s, ctx);
    }
  };

  if (s.library === null) {
    draw(root, s, ctx);
    reload(root, s, ctx);
  } else {
    draw(root, s, ctx);
  }
}

function updateSaveLabel(root, s) {
  const label = root.querySelector('.diag-save');
  if (!label) return;
  label.className = 'diag-save dirty';
  label.textContent = 'Unsaved changes';
  const agent = root.querySelector('[data-diag-agent]');
  if (agent) agent.disabled = !!s.dirty || !!s.saving;
}
