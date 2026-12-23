// The phone app (F1): its own screens instead of the desktop board squeezed small. Four tabs:
// Inbox (what waits on you: questions, prompts, reviews, stalled runs, to-dos), Agents (every
// live session, its conversation and terminal), Tasks (what runs, the queue, projects
// and their cards) and More (usage, settings). Data and the queue runner stay in main.js: it
// hands over its state and actions through `initPhone(bridge)`; what is shown is worked out in
// phonemodel.js. Each tab keeps a stack of screens; Back (mobile.js) closes the top one.
import { api } from './api.js';
import { concernBanner, concernsOf, concernTag } from './concerns.js';
import { OWNER_COLUMNS, OWNER_STATUS_LABELS, ownerColumns, ownerStatus } from './ownerboard.js';
import { openViewer } from './viewer.js';
import { human, lightbox } from './assets.js';
import { openSupervisor } from './supervisor.js';
import { renderMarkdown, inline as inlineMd } from './markdown.js';
import { confirmPaneClose } from './pane.js';
import { mountTerms, sweepTerms } from './term.js';
import { addLayers } from './mobile.js';
import * as M from './phonemodel.js';
import { cardIdentity, creatorLabel, editIdentity } from './identity.js';
import './phone.css';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (s, n = 120) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s ?? '');
const base = (name) => String(name ?? '').split('/').pop();
const attr = (o) => Object.entries(o).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ');
const btn = (act, label, o = {}, cls = '') => `<button type="button" class="${cls}" data-act="${act}" ${attr(o)}>${label}</button>`;

let B = null; // main.js's state and actions
let root = null;
const TABS = [['inbox', 'Inbox'], ['agents', 'Agents'], ['tasks', 'Tasks'], ['more', 'More']];
const ui = {
  tab: 'inbox',
  stacks: { inbox: [{ kind: 'inbox' }], agents: [{ kind: 'agents' }], tasks: [{ kind: 'tasks' }], more: [{ kind: 'more' }] },
  drafts: {},          // half-typed text by data-k
  details: new Map(),  // project id → detail ({ records, history, owner_todos })
  detailAt: new Map(), // project id → when it was read (ms)
  detailReads: new Map(),
  cardWrites: new Set(),
  files: new Map(),    // project id → { at, list, loading }: attachments (D121, D136)
  showDoneTodos: false,
  snaps: new Map(),    // `${project}|${item}` → a Review item's run at its handoff (F7), null, or 'loading'
  allPhases: false,    // project screen: every phase, not just the active one
  showDone: false,
  showStale: false,
  armed: null,         // a delete waiting for its second tap
  sig: '',
};
const stack = () => ui.stacks[ui.tab];
const top = () => stack()[stack().length - 1];
const S = () => B.state;

// ---------- setup ----------

/** Called once by main.js. `on()` says whether the phone layout is on (it follows the screen). */
export function initPhone(bridge) {
  B = bridge;
  root = document.createElement('div');
  root.id = 'phone';
  root.hidden = true;
  root.innerHTML = `<div class="pstack"></div>
    <nav class="ptabs" aria-label="Sections">${TABS.map(([k, l]) => `<button type="button" data-tab="${k}"><i class="pico pico-${k}"></i><span>${l}</span><b class="pbadge"></b></button>`).join('')}</nav>`;
  document.body.append(root);
  root.addEventListener('click', onClick);
  root.addEventListener('input', (e) => {
    const k = e.target.dataset?.k;
    if (k) ui.drafts[k] = e.target.value;
    if (k === 'search:projects' || k?.startsWith('find:')) redraw();
  });
  root.addEventListener('submit', (e) => {
    e.preventDefault();
    const b = e.submitter ?? e.target.querySelector('[data-act]');
    if (b && !b.disabled) act(b.dataset.act, b.dataset, b);
  });
  root.addEventListener('keydown', (e) => {
    // Enter sends a one-line answer; Shift+Enter (or a long message) needs the button.
    if (e.key === 'Enter' && !e.shiftKey && e.target.matches('textarea[data-enter]')) {
      e.preventDefault();
      root.querySelector(`[data-act="${e.target.dataset.enter}"][data-for="${CSS.escape(e.target.dataset.k)}"]`)?.click();
    }
  });
  // Back closes a sheet, then the top screen (after main's own dialogs, menus and panels).
  addLayers([
    ['#phone:not([hidden]) .psheet', () => closeSheet()],
    ...[6, 5, 4, 3, 2].map((n) => [`#phone:not([hidden]) .pstack > .pscreen:nth-child(${n})`, () => back()]),
  ]);
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(true); });
}

/** Turn the phone layout on or off (main.js, when the screen or `?m=` changes). */
export function setPhone(on) {
  if (!root) return;
  document.body.classList.toggle('phone', on);
  root.hidden = !on;
  if (on) { build(); tick(true); } else { leaveLive(); closeSheet(); }
}
const on = () => root && !root.hidden;

// ---------- data ----------

async function loadDetail(id, force = false) {
  const at = ui.detailAt.get(id) ?? 0;
  if (!force && Date.now() - at < 25_000) return;
  ui.detailAt.set(id, Date.now());
  const read = api.detail(id);
  ui.detailReads.set(id, read);
  try {
    const detail = await read;
    if (ui.detailReads.get(id) === read) {
      ui.details.set(id, detail);
      ui.detailAt.set(id, Date.now());
    }
  } catch { /* keep the last one */ } finally {
    if (ui.detailReads.get(id) === read) ui.detailReads.delete(id);
  }
}

/** Plans the screens need: the open project's often, the inbox's busy projects now and then. */
async function fetchDetails() {
  if (document.hidden) return;
  const t = top();
  const ids = new Set(M.hotProjects(ctx()));
  if (t.kind === 'project' && Date.now() - (ui.detailAt.get(t.id) ?? 0) > 6000) {
    await loadDetail(t.id, true);
    redraw();
  }
  const due = [...ids].filter((id) => Date.now() - (ui.detailAt.get(id) ?? 0) > 30_000);
  if (due.length) { await Promise.all(due.map((id) => loadDetail(id, true))); redraw(); }
}

const ctx = () => ({ cards: S().cards, console: S().console, sessions: S().sessions, questions: S().questions, details: ui.details, review: S().review });

/** What the screens show, as one string: redraw when it changes. */
function signature() {
  const s = S();
  return JSON.stringify([
    s.console, top().kind === 'tasks' && s.console.queue.map(B.queuePick),
    s.questions.map((q) => q.id), s.review?.handoffs?.length, s.hookInstalled,
    s.sessions.map((x) => [x.session_id, x.agent, x.model_provider, x.ollama, x.status, x.updated, x.feed.length, x.needs, x.subagents, x.pane?.id, x.messages?.length]),
    [...s.cards.values()].map((c) => [c.id, c.name, c.case, c.group, c.hidden, c.last_active, c.open_items, c.next_step, c.active_phase]),
    [...ui.detailAt.values()], s.usage, s.ollamaConnection, s.limits?.guard, s.limits?.paused?.length, s.settings?.max_active, s.scheduler,
  ]);
}

let fetching = false;
function tick(force = false) {
  if (!on() || document.hidden) return;
  const sig = signature();
  if (force || sig !== ui.sig) { ui.sig = sig; redraw(); }
  if (!fetching) { fetching = true; fetchDetails().finally(() => { fetching = false; }); }
}

// ---------- screens ----------

function build() {
  const st = root.querySelector('.pstack');
  leaveLive();
  st.innerHTML = stack().map((sc, i) => `<section class="pscreen ${sc.kind}" data-i="${i}"><header class="phead"></header><div class="pseg"></div><div class="pbody"></div><div class="plive"></div><div class="pfoot"></div></section>`).join('');
  root.querySelectorAll('.ptabs [data-tab]').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === ui.tab);
    b.setAttribute('aria-current', b.dataset.tab === ui.tab ? 'page' : 'false');
  });
  redraw(true);
}

function push(sc) {
  stack().push(sc);
  build();
  const el = topEl();
  el?.querySelector('.pbody')?.scrollTo(0, 0);
}
function back() {
  if (stack().length <= 1) return;
  stack().pop();
  build();
}
function goTab(tab) {
  if (ui.tab === tab) { ui.stacks[tab] = [ui.stacks[tab][0]]; } // a second tap goes to the tab's top
  ui.tab = tab;
  closeSheet();
  build();
}
const topEl = () => root.querySelector('.pstack > .pscreen:last-child');

/** Set `el`'s HTML, keeping focus, cursor, scroll and half-typed text across the swap. */
function paint(el, html) {
  if (!el || el._html === html) return;
  const f = document.activeElement;
  const k = f && el.contains(f) ? f.dataset.k : null;
  const sel = k && typeof f.selectionStart === 'number' ? [f.selectionStart, f.selectionEnd] : null;
  const y = el.scrollTop;
  el.innerHTML = html;
  el._html = html;
  el.querySelectorAll('[data-k]').forEach((x) => {
    const value = ui.drafts[x.dataset.k];
    if (x instanceof HTMLSelectElement && !Array.from(x.options).some((option) => option.value === value)) return;
    if (value != null && 'value' in x && x.type !== 'checkbox') x.value = value;
  });
  if (k) {
    const n = el.querySelector(`[data-k="${CSS.escape(k)}"]`);
    n?.focus();
    if (sel && n?.setSelectionRange) n.setSelectionRange(...sel);
  }
  el.scrollTop = y;
}

const SCREENS = { inbox: inboxScreen, agents: agentsScreen, agent: agentScreen, tasks: tasksScreen, sandbox: sandboxScreen, project: projectScreen, more: moreScreen };

function redraw(fresh = false) {
  if (!on()) return;
  badges();
  const el = topEl();
  const sc = top();
  if (!el || !sc) return;
  const out = SCREENS[sc.kind](sc, fresh);
  const depth = stack().length > 1;
  paint(el.querySelector('.phead'), `${depth ? '<button type="button" class="pback" data-act="back" aria-label="Back">‹</button>' : ''}
    <div class="ptitle"><b>${out.title}</b>${out.sub ? `<small>${out.sub}</small>` : ''}</div>${out.tools ?? ''}`);
  paint(el.querySelector('.pseg'), out.seg ?? '');
  paint(el.querySelector('.pbody'), out.body ?? '');
  if (out.foot != null) paint(el.querySelector('.pfoot'), out.foot);
  el.querySelector('.pseg').hidden = !out.seg;
  el.querySelector('.pfoot').hidden = !out.foot;
  out.after?.(el);
}

function badges() {
  const box = M.inbox(ctx());
  const working = S().sessions.filter((s) => s.status === 'busy').length;
  const set = (tab, n, cls = '') => {
    const b = root.querySelector(`[data-tab="${tab}"] .pbadge`);
    b.textContent = n ? String(n) : '';
    b.className = `pbadge ${cls}`;
  };
  set('inbox', box.count, 'hot');
  set('agents', working);
  set('tasks', S().console.queue.length, 'dim');
  document.title = box.count ? `(${box.count}) HotSwap` : 'HotSwap';
}

// ---------- pieces ----------

const DOT = { blocked: 'wait', busy: 'busy', idle: 'idle', parked: 'idle', stale: 'gone' };
const dot = (st) => `<i class="pdot ${DOT[st] ?? 'gone'}"></i>`;
const nameOf = (id) => base(S().cards.get(id)?.name ?? '(gone)');
const sessionBy = (sid) => S().sessions.find((s) => s.session_id === sid);
const runLabel = (r) => r?.label ?? '';
const agentTitle = (a) => runLabel(a.run) || a.s.name || `${a.s.agent} session`;
/** Last thing the agent said (or the question it left), for a one-line preview. */
const lastSaid = (s) => s.needs ? (s.agent === 'codex' ? `waiting ${s.needs}` : s.needs)
  : ([...s.feed].reverse().find((f) => f.who === s.agent)?.text ?? s.feed[s.feed.length - 1]?.text ?? '');
const md = (t) => `<div class="md">${renderMarkdown(t ?? '')}</div>`;

function handoffs(list) {
  return list.map((h) => `<div class="phand"><div>${inlineMd(h.tried ?? '')}</div>${h.outcome ? `<div class="out">→ ${inlineMd(h.outcome)}</div>` : ''}${h.next ? `<div class="dim">Next: ${inlineMd(h.next)}</div>` : ''}</div>`).join('');
}
function reviewDetails(rv, flags = rv?.handoffs?.at(-1)?.concerns) {
  if (!rv) return '<div class="dim small">Nothing logged for this run.</div>';
  const n = (xs) => xs?.length ?? 0;
  return `${concernBanner(flags)}${n(rv.handoffs) ? handoffs(rv.handoffs) : '<div class="dim small">No handoff posted.</div>'}
    <div class="dim small">${n(rv.commits)} commit${n(rv.commits) === 1 ? '' : 's'} · ${n(rv.changes)} uncommitted file${n(rv.changes) === 1 ? '' : 's'}</div>
    ${n(rv.commits) || n(rv.changes) ? `<details class="small"><summary>Files and commits</summary><ul class="mono">${[...(rv.commits ?? []), ...(rv.changes ?? [])].map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}`;
}

/** A card's attachments and the results agents attached to it, read in the background. */
function cardFiles(pid, key) {
  let f = ui.files.get(pid);
  if (!f || (!f.loading && Date.now() - f.at > 20_000)) {
    f = { at: f?.at ?? 0, list: f?.list ?? [], loading: true };
    ui.files.set(pid, f);
    api.attachments(pid)
      .then((list) => ui.files.set(pid, { at: Date.now(), list }), () => ui.files.set(pid, { at: Date.now(), list: f.list }))
      .finally(() => {
        redraw();
        if (sheetEl?.dataset.item?.startsWith(`${pid}|`) && !sheetEl.querySelector('textarea:focus')) itemSheet(...sheetEl.dataset.item.split('|'));
      });
  }
  const xs = f.list.filter((a) => a.item === key);
  return xs.length ? `<div class="pfiles">${xs.map((a) => btn('file', `<span>${esc(a.name)}</span><small>${human(a.size)}</small>`, { p: pid, id: a.id })).join('')}</div>` : '';
}

async function openFile(pid, id) {
  const a = ui.files.get(pid)?.list.find((x) => x.id === id);
  if (!a) return;
  const pv = await api.attachmentPreview(id);
  if (pv.kind === 'image') return lightbox(a, pv);
  const full = pv.kind === 'text' ? await api.attachmentText(id) : pv;
  if (full.kind === 'text' || full.kind === 'text_cut') openViewer(a.name, full.data, { cut: full.kind === 'text_cut' });
  else toast(`${a.name}: no preview for this type`);
}

/** The code changes behind a review (D131): since the run started, else what's uncommitted. */
async function openDiff(pid, baseRev) {
  const diff = await api.reviewDiff(pid, baseRev || null);
  if (!diff) { toast('No changes'); return; }
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg reviewView';
  const cls = (l) => (/^(\+\+\+|---|diff )/.test(l) ? 'dh' : l.startsWith('+') ? 'da' : l.startsWith('-') ? 'dd' : l.startsWith('@@') ? 'dk' : '');
  dlg.innerHTML = `<form method="dialog"><h3>${baseRev ? 'Changes since the run started' : 'Uncommitted changes'}</h3>
    <pre class="diff mono">${diff.split('\n').map((l) => `<span class="${cls(l)}">${esc(l)}\n</span>`).join('')}</pre>
    <div class="row"><button value="ok" class="primary">Close</button></div></form>`;
  document.body.append(dlg);
  dlg.onclose = () => dlg.remove();
  dlg.showModal();
}

function questionCard(q) {
  const s = q.session_id && sessionBy(q.session_id);
  const k = `q:${q.id}`;
  return `<article class="pcard ask">
    <div class="pmeta">${dot('blocked')}<b>${esc(nameOf(q.project_id))}</b> · ${esc(q.actor)} · ${M.since(q.at)}${q.item_id ? ` · ${esc(q.item_id.split('#')[1])}` : ''}</div>
    ${md(q.text)}
    <form class="preply"><textarea rows="2" data-k="${esc(k)}" data-enter="answer" placeholder="Your answer…" aria-label="Answer"></textarea>
      <div class="prow">${btn('answer', 'Send', { q: q.id, for: k }, 'primary')}${btn('dismiss', 'Dismiss', { q: q.id })}${s ? btn('agent', 'Open agent', { sid: s.session_id }) : ''}</div></form>
  </article>`;
}

function agentRow(a) {
  const { s, run, card, need } = a;
  const said = lastSaid(s);
  return `<button type="button" class="prow-item agent" data-act="agent" data-sid="${esc(s.session_id)}">
    ${dot(need)}<span class="pmain"><b>${esc(short(agentTitle(a), 80))}</b>
      <small>${esc(card ? base(card.name) : (M.workingIn(s) ?? 'no project'))} · ${esc(s.model_provider ?? (s.ollama ? 'ollama' : s.agent))}${run?.run?.model ? ` / ${esc(run.run.model)}` : ''} · ${esc(need === 'blocked' && s.status !== 'blocked' ? 'asked you' : M.statusWord(s))}</small>
      ${said ? `<span class="psaid">${esc(short(said.replace(/\s+/g, ' '), 140))}</span>` : ''}</span>
    <span class="pwhen">${M.since(s.updated)}</span></button>`;
}

// ---------- your to-dos (D137, G9) ----------

/** Tick to finish; ⋯ to move it along, reword or delete it. */
function todoRow(card, t, where = '') {
  const st = ownerStatus(t);
  const sub = [where, t.item ?? t.phase, st === 'doing' || st === 'waiting' ? OWNER_STATUS_LABELS[st] : ''].filter(Boolean).join(' · ');
  const color = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(t.color ?? '') ? t.color : null;
  const tags = (t.tags ?? []).length ? `<span class="ptodo-tags">${t.tags.map((x) => `<span>#${esc(x)}</span>`).join('')}</span>` : '';
  const description = t.description ? `<small class="ptodo-desc">${esc(t.description)}</small>` : '';
  return `<li${color ? ` style="--todo-color:${color}"` : ''}><label><input type="checkbox" data-act="todo" ${attr({ p: card.id, t: t.id })}${st === 'done' ? ' checked' : ''}${card.external ? ' disabled' : ''}><span>${esc(t.title)}${sub ? `<small>${esc(sub)}</small>` : ''}${description}${tags}</span></label>
    ${card.external ? '' : btn('todomenu', '⋯', { p: card.id, t: t.id }, 'ptiny')}</li>`;
}

function todoSection(card, d, records, active) {
  const [todo, doing, waiting, done] = ownerColumns(d.owner_todos);
  const list = (c) => (c.items.length ? `<h4>${c.label} <b>${c.items.length}</b></h4><ul class="ptodos">${c.items.map((t) => todoRow(card, t)).join('')}</ul>` : '');
  const open = todo.items.length + doing.items.length + waiting.items.length;
  const k = `todoadd:${card.id}`;
  const phases = (records.phases ?? []).map((p) => p.name);
  const add = card.external ? '' : `<form class="ptodoadd">
    ${phases.length > 1 ? `<select name="phase" aria-label="Phase for the to-do" data-k="${esc(`${k}:phase`)}"><option value="">No phase</option>${phases.map((n) => `<option value="${esc(n)}"${n === active ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>` : `<input type="hidden" name="phase" value="${esc(phases[0] ?? '')}">`}
    <div class="padd"><input type="text" data-k="${esc(k)}" placeholder="New to-do for you" aria-label="New to-do for you" enterkeyhint="done" autocomplete="off" required>
    <button type="submit" data-act="addtodo" ${attr({ p: card.id, for: k })}${ui.cardWrites.has(card.id) ? ' disabled' : ''}>Add</button></div></form>`;
  return `<h3>Your to-dos <b>${open}</b></h3>${list(doing)}${list(waiting)}${list(todo)}${add}
    ${done.items.length ? (ui.showDoneTodos ? list(done) : `<button type="button" class="pmore" data-act="showdonetodos">Done to-dos <b>${done.items.length}</b> · show</button>`) : ''}`;
}

const todoOf = (pid, id) => (ui.details.get(pid)?.owner_todos ?? []).find((t) => t.id === id);

function todoSheet(pid, id, armed = false) {
  const t = todoOf(pid, id);
  if (!t) { closeSheet(); return; }
  const here = ownerStatus(t);
  openSheet(sheetMenu(esc(t.title), `${esc(nameOf(pid))} · ${esc(OWNER_STATUS_LABELS[here])}`, [
    ...OWNER_COLUMNS.filter(([k]) => k !== here).map(([k, l]) => ['todostatus', `Move to ${l}`, { p: pid, t: id, st: k }]),
    ['todoedit', 'Edit text', { p: pid, t: id }],
    ['tododelete', armed ? 'Tap again to delete' : 'Delete to-do', { p: pid, t: id, ...(armed && { sure: '1' }) }, armed ? 'danger' : ''],
  ]));
}

function todoEditSheet(pid, id) {
  const t = todoOf(pid, id);
  if (!t) return;
  const k = `todoedit:${pid}|${id}`;
  const editor = openSheet(`<div class="psheethead"><b>Edit to-do</b><small>${esc(nameOf(pid))}</small></div>
    <form class="preply"><textarea rows="3" data-k="${esc(k)}" aria-label="To-do text" required>${esc(t.title)}</textarea>
      <div class="prow"><button type="submit" class="primary" data-act="todosave" ${attr({ p: pid, t: id, for: k })}>Save</button>${btn('close-sheet', 'Cancel')}</div></form>`);
  editor.querySelector('textarea').focus();
}

/** Do a to-do write, then show the plan as it is now. */
async function writeTodo(pid, button, fn) {
  if (!S().cards.has(pid) || S().cards.get(pid).external) return;
  await writeCard(pid, button, async () => {
    try { await fn(); } finally { await loadDetail(pid, true); }
  });
}

// ---------- Inbox ----------

function inboxScreen() {
  const box = M.inbox(ctx());
  const parts = [];
  if (box.questions.length) parts.push(`<h3>Questions <b>${box.questions.length}</b></h3>${box.questions.map(questionCard).join('')}`);
  if (box.waiting.length) parts.push(`<h3>Waiting on you <b>${box.waiting.length}</b></h3>${box.waiting.map((w) => `<article class="pcard wait">
      <div class="pmeta">${dot('blocked')}<b>${esc(w.card ? base(w.card.name) : M.workingIn(w.s) ?? '')}</b> · ${esc(w.s.agent)} · ${M.since(w.s.updated)}</div>
      <div class="ptitle2">${esc(short(runLabel(w.run) || w.s.name || 'Agent session', 120))}</div>
      ${lastSaid(w.s) ? `<div class="psaid long">${esc(short(lastSaid(w.s), 400))}</div>` : ''}
      <div class="prow">${btn('agent', 'Open', { sid: w.s.session_id }, 'primary')}${w.s.pane ? btn('agent', 'Terminal', { sid: w.s.session_id, seg: 'term' }) : ''}</div></article>`).join('')}`);
  if (box.reviews.length) parts.push(`<h3>Ready for review <b>${box.reviews.length}</b></h3>${box.reviews.map(reviewCard).join('')}`);
  if (box.stalled.length) parts.push(`<h3>Quiet, no handoff <b>${box.stalled.length}</b></h3>${box.stalled.map((r) => `<article class="pcard quiet">
      <div class="pmeta">${dot('idle')}<b>${esc(nameOf(r.ref.project_id))}</b> · ${esc(r.ref.run.agent)} · idle ${M.since(r.session?.updated)}</div>
      <div class="ptitle2">${esc(short(r.ref.label, 120))}</div>
      ${lastSaid(r.session) ? `<div class="psaid long">${esc(short(lastSaid(r.session), 300))}</div>` : ''}
      <div class="prow">${btn('agent', 'Open', { sid: r.session.session_id })}${btn('nudge', 'Nudge to log', { sid: r.session.session_id })}</div></article>`).join('')}`);
  if (box.todos.length) parts.push(`<h3>Your to-dos <b>${box.todos.length}</b></h3><ul class="ptodos">${box.todos.map(({ card, todo }) => todoRow(card, todo, base(card.name))).join('')}</ul>`);
  const summary = `<div class="phone-services" aria-label="Service status">${B.serviceBarsHtml()}</div>
    ${S().console.queue.length ? `<div class="psum">${S().console.queue.length} queued</div>` : ''}`;
  return {
    title: 'Inbox',
    sub: box.count ? `${box.count} waiting on you` : 'All clear',
    body: summary + (parts.join('') || `<div class="pempty"><b>Nothing needs you.</b><p class="dim">Questions, permission prompts and finished runs land here.</p>${btn('tab', 'See agents', { tab: 'agents' })}</div>`),
  };
}

function reviewCard(r) {
  const k = `rv:${r.card?.id}|${r.ref?.item_id ?? M.itemKey(r.item ?? { source: '', id: '' })}`;
  let details, baseRev = null;
  if (r.kind === 'run') { details = reviewDetails(S().review); baseRev = S().review?.base; }
  else {
    const key = `${r.card.id}|${M.itemKey(r.item)}`;
    if (!ui.snaps.has(key)) {
      ui.snaps.set(key, 'loading');
      api.itemReview(r.card.id, M.itemKey(r.item)).then((s) => ui.snaps.set(key, s), () => ui.snaps.set(key, null)).finally(() => redraw());
    }
    const snap = ui.snaps.get(key);
    baseRev = snap?.review?.base;
    const history = ui.details.get(r.card.id)?.history;
    const last = history?.findLast((h) => h.item_id === M.itemKey(r.item) && h.actor !== 'me');
    details = snap === 'loading' ? '<div class="dim small">Loading…</div>' : snap ? `<div class="dim small">At its handoff, ${M.since(snap.at)} ago</div>${reviewDetails(snap.review, [])}` : last ? handoffs([last]) : '<div class="dim small">Nothing logged for this item.</div>';
    // From the project history, so a card with no saved review still shows its warnings (D134).
    details = concernBanner(concernsOf(history, M.itemKey(r.item))) + details;
  }
  const label = r.kind === 'item' ? M.itemLabel(r.item) : r.ref.label;
  const o = { kind: r.kind, p: r.card?.id ?? '', key: r.item ? M.itemKey(r.item) : r.ref?.item_id ?? '', for: k };
  return `<article class="pcard review">
    <div class="pmeta">${dot('idle')}<b>${esc(r.card ? base(r.card.name) : '')}</b>${r.ref?.run ? ` · ${esc(r.ref.run.agent)}` : ''}${r.session ? '' : r.kind === 'item' ? '' : ' · session ended'}</div>
    <div class="ptitle2">${esc(short(label, 160))}</div>
    ${details}
    ${r.card ? cardFiles(r.card.id, o.key) : ''}
    ${r.card?.git && !r.card.external ? btn('diff', 'Code changes', { p: r.card.id, base: baseRev ?? '' }, 'pdiff') : ''}
    <form class="preply"><textarea rows="2" data-k="${esc(k)}" placeholder="Note (needed to send back)" aria-label="Review note"></textarea>
      <div class="prow">${btn('accept', 'Accept', o, 'primary')}${btn('sendback', 'Send back', o)}${!r.card?.external && o.key && !r.ref?.squad ? btn('returnreview', 'Back to To do', o) : ''}${r.session ? btn('agent', 'Agent', { sid: r.session.session_id }) : ''}</div></form>
  </article>`;
}

// ---------- Agents ----------

function agentsScreen() {
  const list = M.agentList(ctx(), { stale: ui.showStale });
  const groups = [['blocked', 'Waiting on you'], ['busy', 'Working'], ['idle', 'Idle'], ['parked', 'Parked'], ['stale', 'Gone']];
  const body = groups.map(([k, l]) => {
    const xs = list.filter((a) => (k === 'idle' ? !['blocked', 'busy', 'parked', 'stale'].includes(a.need) : a.need === k));
    return xs.length ? `<h3>${l} <b>${xs.length}</b></h3><div class="plist">${xs.map(agentRow).join('')}</div>` : '';
  }).join('');
  return {
    title: 'Agents',
    sub: `${list.filter((a) => a.need === 'busy').length} working · ${list.length} live`,
    tools: btn('stale', ui.showStale ? 'Hide gone' : 'Show gone', {}, 'ptool'),
    body: body || '<div class="pempty"><b>No agents running.</b><p class="dim">Start a card from Tasks, or queue one.</p></div>',
  };
}

// Keep the terminal outside the redrawn body so refreshes do not tear it down.
let live = null; // { sid, pane, el }
function leaveLive() {
  if (!live) return;
  live.el.innerHTML = '';
  live = null;
  document.body.classList.remove('pterm');
  sweepTerms();
}

function agentScreen(sc, fresh) {
  const s = sessionBy(sc.sid);
  if (!s) {
    leaveLive();
    return { title: 'Agent', sub: 'session ended', body: `<div class="pempty"><b>This session has ended.</b>${btn('back', 'Back')}</div>`, foot: '' };
  }
  const a = M.agentList({ ...ctx(), sessions: [s] }, { stale: true })[0];
  const seg = s.pane ? sc.seg ?? 'chat' : 'chat';
  const segs = [['chat', 'Chat'], ...(s.pane ? [['term', 'Terminal']] : [])];
  const q = S().questions.filter((x) => x.session_id === s.session_id);
  const pending = (s.messages ?? []).filter((m) => !m.delivered_at && !m.delivered);
  const subs = s.subagents && (s.subagents.running || s.subagents.idle) ? ` · ${s.subagents.running ?? 0} subagent${s.subagents.running === 1 ? '' : 's'} running${s.subagents.idle ? `, ${s.subagents.idle} quiet` : ''}` : '';
  const out = {
    title: esc(short(agentTitle(a), 60)),
    sub: dot(a.need) + esc([a.card ? base(a.card.name) : M.workingIn(s), s.model_provider ?? (s.ollama ? 'ollama' : s.agent), M.statusWord(s)].filter(Boolean).join(' · ') + subs),
    tools: btn('agentmenu', '⋯', { sid: s.session_id }, 'ptool'),
    seg: segs.length > 1 ? `<div class="psegs" role="tablist">${segs.map(([k, l]) => `<button type="button" role="tab" data-act="seg" data-seg="${k}" aria-selected="${k === seg}" class="${k === seg ? 'on' : ''}">${l}</button>`).join('')}</div>` : '',
    body: seg === 'chat' ? `${q.map(questionCard).join('')}<ol class="pthread">${thread(s)}</ol>${pending.length ? `<div class="dim small ppending">${pending.length} message${pending.length === 1 ? '' : 's'} waiting to be delivered</div>` : ''}` : '',
    foot: seg === 'chat' ? composer(s) : '',
    after: (el) => {
      el.classList.toggle('live', seg !== 'chat');
      const body = el.querySelector('.pbody');
      if (seg === 'chat') {
        leaveLive();
        // Follow the conversation while you're at its end.
        if (fresh || body._atEnd !== false) body.scrollTop = body.scrollHeight;
        body.onscroll = () => { body._atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 40; };
        return;
      }
      const pane = s.pane.id;
      const host = el.querySelector('.plive');
      if (live?.sid === s.session_id && live.pane === pane && live.el === host) return;
      leaveLive();
      host.innerHTML = `<div data-term="phone:${esc(pane)}" data-tpane="${esc(pane)}"></div>`;
      document.body.classList.add('pterm');
      mountTerms(host);
      live = { sid: s.session_id, pane, el: host };
    },
  };
  return out;
}

/** The conversation, runs of tool calls folded to one line, the newest reply open. */
function thread(s) {
  const out = [];
  for (const f of s.feed) {
    const last = out[out.length - 1];
    if (f.who === 'tool') { if (last?.tools) last.tools.push(f.text); else out.push({ tools: [f.text] }); }
    else out.push(f);
  }
  return out.slice(-30).map((f) => f.tools
    ? `<li class="ptools"><details><summary>${f.tools.length} tool call${f.tools.length > 1 ? 's' : ''}</summary><ul class="mono">${f.tools.slice(-12).map((t) => `<li>${esc(short(t, 200))}</li>`).join('')}</ul></details></li>`
    : `<li class="pmsg ${f.who === 'you' ? 'you' : 'them'}"><span class="who">${f.who === 'you' ? 'you' : esc(s.agent)}${f.at ? ` · ${M.since(f.at)}` : ''}</span>${md(f.text)}</li>`).join('')
    || '<li class="dim">Nothing said yet.</li>';
}

/** How a message to this session will travel. */
function routeHint(s) {
  if (s.agent === 'codex' && s.kind === 'exec') return 'a codex exec run can’t take messages';
  if (s.agent === 'codex') return s.status === 'idle' ? 'Codex gets it right away' : 'queued in Codex for its next turn';
  if (s.status === 'idle' && s.kind === 'interactive' && s.pane) return 'typed into its pane right away';
  if (!S().hookInstalled) return 'waits until the inbox hook is installed';
  if (s.status === 'blocked') return 'a prompt is open: answer it in Terminal; messages wait';
  if (s.status === 'idle') return 'delivered with your next prompt there';
  return 'delivered at its next tool call';
}

function composer(s) {
  const k = `msg:${s.session_id}`;
  const quick = ['Continue', 'What’s your status?', 'Log your handoff with hotswap log, then stop.'];
  return `<div class="pquick">${quick.map((t) => `<button type="button" data-act="quick" data-sid="${esc(s.session_id)}" data-text="${esc(t)}">${esc(short(t, 24))}</button>`).join('')}</div>
    <form class="pcompose"><textarea rows="1" data-k="${esc(k)}" placeholder="Message · ${esc(routeHint(s))}" aria-label="Message to the agent"></textarea>
    ${btn('send', 'Send', { sid: s.session_id, for: k }, 'primary')}</form>`;
}

// ---------- Tasks ----------

function projectRows({ query, sandbox } = {}) {
  const con = S().console;
  const busy = new Set([...M.runsOf(con), ...con.queue].map((r) => r.project_id));
  for (const s of S().sessions) if (s.status !== 'stale') { const c = [...S().cards.values()].find((x) => x.name === M.workingIn(s)); if (c) busy.add(c.id); }
  return M.projectList(S().cards, { query, busy, sandbox }).map((c) => {
    const d = ui.details.get(c.id);
    const cols = d ? M.projectColumns(c, d, ctx()) : null;
    const tags = cols ? [['Decisions', 'needs you', 'hot'], ['InProgress', 'running', 'busy'], ['Review', 'review', 'warn'], ['Queued', 'queued', 'dim']]
      .filter(([k]) => cols[k].length).map(([k, l, cl]) => `<span class="ptag ${cl}">${cols[k].length} ${l}</span>`).join('') : '';
    return `<button type="button" class="prow-item proj" data-act="project" data-p="${esc(c.id)}">
      <span class="pmain"><b>${esc(base(c.name))}</b>${c.parent ? `<small class="dim">${esc(c.parent)}</small>` : ''}
      <small>${c.active_phase ? esc(short(c.active_phase, 50)) + ' · ' : ''}${c.open_items} open${c.git?.dirty && !c.git.plan_only ? ' · uncommitted' : ''}</small>
      ${tags ? `<span class="ptags">${tags}</span>` : ''}</span><span class="pwhen">${c.last_active ? M.since(c.last_active) : ''}</span></button>`;
  }).join('');
}

function tasksScreen() {
  const con = S().console;
  const runs = M.runsOf(con);
  const rows = projectRows({ query: ui.drafts['search:projects'] });
  const cases = [...S().cards.values()].filter((c) => c.case && !c.hidden).map((c) =>
    btn('sandbox', `<span class="pmain"><b>${esc(c.name)}</b><small>Experiments</small></span><span aria-hidden="true">›</span>`, { p: c.id }, 'prow-item')).join('');
  const cap = S().settings?.max_active || 4;
  const running = runs.map((r) => {
    const s = r.run.pane ? S().sessions.find((x) => x.pane?.id === r.run.pane) : null;
    return `<button type="button" class="prow-item" data-act="${s ? 'agent' : 'project'}" ${s ? `data-sid="${esc(s.session_id)}"` : `data-p="${esc(r.project_id)}"`}>
      ${dot(s?.status ?? 'stale')}<span class="pmain"><b>${esc(short(r.label, 90))}</b><small>${esc(nameOf(r.project_id))} · ${esc(r.run.agent)}${r.run.model ? ` / ${esc(r.run.model)}` : ''} · ${esc(s ? M.statusWord(s) : 'not running')}</small></span>
      <span class="pwhen">${M.since(r.run.started_at)}</span></button>`;
  }).join('');
  const queue = con.queue.map((r, i) => {
    const pick = B.queuePick(r);
    return `<div class="prow-item queued">
      <span class="pnum">${i + 1}</span><button type="button" class="pmain plain" data-act="qmenu" data-i="${i}"><b>${esc(short(r.label, 90))}</b><small>${esc(nameOf(r.project_id))}${r.feedback ? ' · sent back' : ''}</small>${pick ? `<small>${esc(pick)}</small>` : ''}</button>
      ${btn('qup', '↑', { i }, `ptiny${i === 0 ? ' off' : ''}`)}${btn('qmenu', '⋯', { i }, 'ptiny')}</div>`;
  }).join('');
  return {
    title: 'Tasks',
    sub: `${runs.length} running · ${con.queue.length} queued · up to ${cap} at once`,
    tools: btn('newproject', '＋', {}, 'ptool'),
    body: `<div class="plist">${btn('supervisor', '<span class="pmain"><b>Supervisor</b></span>', {}, 'prow-item')}${btn('scheduler', `<span class="pmain"><b>Scheduler</b><small>${esc(S().scheduler.label)}</small></span>`, {}, 'prow-item')}</div>
      ${runs.length ? `<h3>Running <b>${runs.length}</b></h3><div class="plist">${running}</div>` : ''}
      <h3>Up next <b>${con.queue.length}</b></h3>${queue ? `<div class="plist">${queue}</div>` : '<div class="dim small pnote">Queue a card from a project and it starts when there’s room.</div>'}
      <h3>Projects</h3><input type="search" class="psearch" data-k="search:projects" placeholder="Search projects" aria-label="Search projects" autocomplete="off">
      <div class="plist">${cases}${rows || '<div class="dim pnote">No projects match.</div>'}</div>`,
  };
}

function sandboxScreen({ id }) {
  const card = S().cards.get(id);
  if (!card?.case || card.hidden) return { title: 'Sandbox', body: '<div class="dim pnote">This Sandbox is unavailable.</div>' };
  return {
    title: esc(card.name),
    tools: btn('newexperiment', 'New experiment', { p: id }, 'ptool'),
    body: `<div class="plist">${projectRows({ sandbox: card.name }) || '<div class="dim pnote">No experiments yet.</div>'}</div>`,
  };
}

function addTargets(records) {
  const phases = (records.phases ?? []).map((p) => ({ phase: p.name, source: p.source }));
  const last = records.items.findLast((i) => !i.phase);
  if (last) phases.push({ phase: null, source: last.source });
  return phases;
}
const targetKey = (target) => JSON.stringify([target.source, target.phase]);

function addCardForm(card, records, active) {
  if (card.external) return '<div class="pnote warn small">External project · read-only plan</div>';
  const targets = addTargets(records);
  const fallback = targets.find((t) => t.phase === active) ?? targets.findLast((t) => t.phase) ?? targets[0];
  if (!fallback) return '<div class="pnote dim">Open the full board from the project menu to set up a plan before adding cards.</div>';
  const k = `add:${card.id}`;
  const phaseKey = `${k}:phase`;
  const creator = cardIdentity();
  return `<form>
    ${creator ? `<div class="small dim">Creating as ${esc(creatorLabel(creator))}</div>` : ''}
    ${targets.length > 1 ? `<label class="pcard-phase">Phase
      <select name="phase" aria-label="Phase" data-k="${esc(phaseKey)}">${targets.map((t) => `<option value="${esc(targetKey(t))}"${t === fallback ? ' selected' : ''}>${esc(t.phase ?? t.source)}</option>`).join('')}</select>
    </label>` : `<input type="hidden" name="phase" value="${esc(targetKey(fallback))}">`}
    <div class="padd"><input type="text" data-k="${esc(k)}" placeholder="New card title" aria-label="New card title" enterkeyhint="done" autocomplete="off" required>
    <button type="submit" class="primary" data-act="add" ${attr({ p: card.id, for: k })}${ui.cardWrites.has(card.id) ? ' disabled' : ''}>Add card</button></div>
  </form>`;
}

function projectScreen(sc) {
  const card = S().cards.get(sc.id);
  if (!card) return { title: 'Project', body: '<div class="pempty"><b>This project is gone.</b></div>' };
  const d = ui.details.get(card.id);
  if (!d) return { title: esc(base(card.name)), body: '<div class="pempty dim">Loading…</div>' };
  const r = d.records;
  const active = r.phases?.find((p) => p.active)?.name ?? r.active_phase;
  const cols = M.projectColumns(card, d, ctx());
  const fk = `find:${card.id}`;
  const query = (ui.drafts[fk] ?? '').trim();
  const found = query ? M.findCards(d, query) : null;
  const colOf = new Map(Object.entries(cols).flatMap(([k, xs]) => xs.map((i) => [i, k])));
  const inPhase = (i) => ui.allPhases || !active || !i.phase || i.phase === active;
  const sections = M.COLUMNS.map(([k, l]) => {
    let xs = cols[k];
    if (k === 'Ready') xs = xs.filter(inPhase);
    if (k === 'Done') { if (!ui.showDone) return xs.length ? `<button type="button" class="pmore" data-act="showdone">Done <b>${xs.length}</b> · show</button>` : ''; xs = xs.slice(0, 40); }
    if (!xs.length) return '';
    return `<h3 class="col-${k}">${l} <b>${xs.length}</b></h3><div class="plist">${xs.map((i) => itemRow(card, i, k, orphan(card, i, k))).join('')}</div>`;
  }).join('');
  return {
    title: esc(base(card.name)),
    sub: esc(active ? short(active, 60) : card.active_phase ?? ''),
    tools: btn('architect', 'Architect', { p: card.id }, 'ptool') + btn('projmenu', '⋯', { p: card.id }, 'ptool'),
    body: `${r.objective || card.next_step ? `<div class="pobj">${r.objective ? `<div>${inlineMd(short(r.objective, 300))}</div>` : ''}${card.next_step && card.next_step !== r.objective ? `<div class="dim small">Next: ${esc(short(card.next_step, 200))}</div>` : ''}</div>` : ''}
      ${addCardForm(card, r, active)}
      ${active && (r.phases?.length ?? 0) > 1 ? `<div class="pchips">${btn('phases', 'Active phase', { all: '' }, ui.allPhases ? '' : 'on')}${btn('phases', 'All phases', { all: '1' }, ui.allPhases ? 'on' : '')}</div>` : ''}
      <input type="search" class="psearch" data-k="${esc(fk)}" placeholder="Search cards and history" aria-label="Search cards and history" autocomplete="off">
      ${found ? `<h3>Found <b>${found.hits.length}</b></h3><div class="plist">${found.hits.slice(0, 40).map((i) => itemRow(card, i, colOf.get(i))).join('') || '<div class="dim pnote">No cards match.</div>'}</div>`
        : `${todoSection(card, d, r, active)}
      ${sections || '<div class="pempty dim">No cards in this plan yet.</div>'}`}`,
  };
}

/** Marked running, but no run of it in the console and no agent in the project (D40). */
function orphan(card, i, col) {
  if (col !== 'InProgress' || card.external || !S().sessionsLoaded) return false;
  if (M.runsOf(S().console).some((r) => r.project_id === card.id && r.item_id === M.itemKey(i))) return false;
  return !S().sessions.some((s) => ['busy', 'idle', 'blocked'].includes(s.status) && M.workingIn(s) === card.name);
}
const COLTAG = { Decisions: 'hot', InProgress: 'busy', Review: 'warn', Queued: 'dim', Ready: '', Done: 'dim' };
function itemRow(card, i, col, stray = false) {
  const id = /^h[0-9a-f]{8}/.test(i.id) ? '' : i.id;
  const title = id && i.title.startsWith(id) ? i.title.slice(id.length).trim() : i.title;
  const creator = ui.details.get(card.id)?.attribution?.[M.itemKey(i)];
  const pref = S().itemPrefs?.[`${card.id}|${M.itemKey(i)}`];
  const flag = col === 'Done' ? '' : concernTag(concernsOf(ui.details.get(card.id)?.history, M.itemKey(i)));
  return `<button type="button" class="prow-item item st-${col}" data-act="item" data-p="${esc(card.id)}" data-key="${esc(M.itemKey(i))}">
    <span class="pmain">${flag}<b>${id ? `<span class="pid">${esc(id)}</span> ` : ''}${inlineMd(short(title, 160))}</b>
    ${creator ? `<small class="dim">By ${esc(creatorLabel(creator))}</small>` : ''}
    ${i.status === 'Blocked' ? `<small class="bad">blocked${i.note ? `: ${esc(short(i.note, 80))}` : ''}</small>` : ''}
    ${pref?.agent ? `<small class="dim">▸ ${esc(pref.agent)}${pref.model ? ` · ${esc(pref.model)}` : ''}</small>` : ''}</span>
    ${stray ? '<span class="ptag warn">no agent</span>' : col !== 'Ready' ? `<span class="ptag ${COLTAG[col]}">${esc(M.COLUMNS.find(([k]) => k === col)[1])}</span>` : ''}</button>`;
}

// ---------- More ----------

function moreScreen() {
  const lim = S().limits;
  return {
    title: 'More',
    body: `<h3>Service status</h3><div class="phone-service-details">${B.serviceDetailsHtml()}</div>
      ${lim?.guard ? `<div class="dim small pnote">Limit guard ${lim.guard.enabled ? `on at ${lim.guard.threshold}%` : 'off'}${lim.paused?.length ? ` · ${lim.paused.length} paused` : ''}</div>` : ''}
      <h3>Hot Swap</h3><div class="plist">
        ${btn('settings', '<span class="pmain"><b>Settings</b><small>Agents, appearance, server</small></span>', {}, 'prow-item')}
        ${btn('unstick', '<span class="pmain"><b>Unstick now</b><small>Nudge idle runs, free stuck queue slots</small></span>', {}, 'prow-item')}
        ${btn('desktop', '<span class="pmain"><b>Desktop layout</b><small>The 3D board on this device (undo with ?m=1)</small></span>', {}, 'prow-item')}
      </div>`,
  };
}

// ---------- sheets ----------

let sheetEl = null;
function openSheet(html, onAct = null) {
  closeSheet();
  sheetEl = document.createElement('div');
  sheetEl.className = 'psheet';
  sheetEl.innerHTML = `<div class="pscrim" data-act="close-sheet"></div><div class="ppanel" role="dialog" aria-modal="true"><div class="pgrab"></div>${html}</div>`;
  sheetEl._act = onAct;
  root.append(sheetEl);
  sheetEl.querySelectorAll('[data-k]').forEach((x) => { if (ui.drafts[x.dataset.k] != null) x.value = ui.drafts[x.dataset.k]; });
  return sheetEl;
}
function closeSheet() { sheetEl?.remove(); sheetEl = null; }
const sheetMenu = (title, sub, entries) => `<div class="psheethead"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div>
  <div class="pmenu">${entries.filter(Boolean).map(([a, l, o = {}, cls = '']) => btn(a, l, o, cls)).join('')}</div>`;

function itemSheet(pid, key) {
  const card = S().cards.get(pid);
  const d = ui.details.get(pid);
  const items = d?.records?.items ?? [];
  const i = items.find((x) => M.itemKey(x) === key);
  if (!card || !i) { closeSheet(); return; }
  const col = M.columnOf(pid, i, items, ctx(), []);
  const spot = M.consoleSpot(pid, i, S().console);
  const run = M.runsOf(S().console).find((r) => r.project_id === pid && r.item_id === key);
  const s = run?.run.pane ? S().sessions.find((x) => x.pane?.id === run.run.pane) : null;
  const qs = M.questionsFor(pid, i, items, ctx());
  const ext = card.external;
  const o = { p: pid, key };
  const entries = [];
  if (s) entries.push(['agent', `Open agent · ${esc(M.statusWord(s))}`, { sid: s.session_id }, 'primary']);
  if (!ext && ['Ready', 'Queued'].includes(col) || (!ext && col === 'InProgress' && !run)) entries.push(['start', 'Start now', o, s ? '' : 'primary']);
  if (!ext && col === 'Ready') entries.push(['queue', 'Queue (last)', o], ['queuetop', 'Queue next', o]);
  if (!ext && col === 'Queued' && spot > 1) entries.push(['queuetop', 'Move to front of queue', o]);
  if (!ext && col === 'Queued') entries.push(['status', 'Back to To do', { ...o, st: 'Ready' }]);
  if (!ext && col === 'InProgress' && !run) entries.push(['status', 'Back to To do (nothing runs it)', { ...o, st: 'Ready' }]);
  if (!ext && ['Ready', 'Queued', 'InProgress'].includes(col) && !run) entries.push(['status', 'Mark done', { ...o, st: 'Done' }]);
  if (!ext && col === 'Done') entries.push(['status', 'Reopen (To do)', { ...o, st: 'Ready' }], ['status', 'Back to Review', { ...o, st: 'Review' }]);
  if (!ext && i.status === 'Ready') entries.push(['status', 'Mark blocked', { ...o, st: 'Blocked' }]);
  if (!ext && i.status === 'Blocked') entries.push(['status', 'Unblock', { ...o, st: 'Ready' }]);
  if (!ext && col !== 'InProgress' && !run) entries.unshift(['edit', 'Edit card', o]);
  if (!ext) entries.push(['pref', 'Description & agent…', o], ['attribution', 'Card attribution…', o]);
  if (!ext && !run) entries.push(['delete', ui.armed === key ? 'Tap again to delete' : 'Delete card', o, ui.armed === key ? 'danger' : '']);
  const creator = d.attribution?.[key];
  const pref = S().itemPrefs?.[`${pid}|${key}`];
  const reviewNote = i.status === 'Ready' && M.returnedReviewNote(d.history, key);
  const reviewBox = col === 'Review' && !ext ? reviewCard(run ? { kind: S().console.active && M.sameRef(S().console.active, run) ? 'run' : 'also', ref: run, card, item: i, session: s } : { kind: 'item', card, item: i }) : '';
  const hist = (d.history ?? []).filter((h) => h.item_id === key).slice(-8).reverse();
  openSheet(`<div class="psheethead"><b>${esc(M.itemLabel(i))}</b><small>${esc(base(card.name))} · ${esc(M.COLUMNS.find(([k]) => k === col)[1])} · ${esc(i.source)}:${i.line}${i.phase ? ` · ${esc(short(i.phase, 40))}` : ''}</small></div>
    ${creator ? `<div class="small dim">By ${esc(creatorLabel(creator))}</div>` : ''}
    ${pref?.detail ? `<details class="pdetail"><summary>Description</summary>${md(pref.detail)}</details>` : ''}
    ${reviewNote ? `<details class="pdetail"><summary>Review note</summary>${md(reviewNote)}</details>` : ''}
    ${qs.map(questionCard).join('')}${reviewBox || concernBanner(concernsOf(d.history, key)) + cardFiles(pid, key)}
    ${hist.length ? `<details class="pdetail"><summary>History <b>${hist.length}</b></summary>${hist.map((h) => `<div class="small dim">${esc(h.actor)} · ${M.since(h.at)}</div>${handoffs([h])}`).join('')}</details>` : ''}
    <div class="pmenu">${entries.map(([a, l, oo = {}, cls = '']) => btn(a, l, oo, cls)).join('')}</div>`);
  sheetEl.dataset.item = `${pid}|${key}`;
}

function editCardSheet(pid, key) {
  const i = itemOf(pid, key);
  if (!i || S().cards.get(pid)?.external) return;
  const k = `edit:${pid}|${key}`;
  const text = i.title.startsWith(`${i.id} `) ? i.title.slice(i.id.length).trim() : i.title;
  const data = { p: pid, key, for: k };
  const editor = openSheet(`<div class="psheethead"><b>Edit card</b><small>${esc(nameOf(pid))}${i.phase ? ` · ${esc(i.phase)}` : ''}</small></div>
    <form class="preply"><label for="phone-card-text">Card text</label><textarea id="phone-card-text" rows="4" data-k="${esc(k)}" required>${esc(text)}</textarea>
      <div class="prow"><button type="submit" class="primary" data-act="saveedit" ${attr(data)}>Save</button>${btn('canceledit', 'Cancel', data)}</div>
    </form>`);
  editor.originalTitle = i.title;
  editor.querySelector('.ppanel').setAttribute('aria-label', 'Edit card');
  const field = editor.querySelector('textarea');
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}

// ---------- actions ----------

function onClick(e) {
  const t = e.target.closest('[data-tab]');
  if (t && t.closest('.ptabs')) { goTab(t.dataset.tab); return; }
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  if (b.type === 'checkbox') { act(b.dataset.act, b.dataset, b); return; }
  if (b.type === 'submit') return;
  e.preventDefault();
  act(b.dataset.act, b.dataset, b);
}

const toast = (m) => B.toast(m);
async function busy(b, fn) {
  if (b) b.disabled = true;
  try { return await fn(); } catch (err) { toast(String(err?.message ?? err)); return undefined; } finally { if (b?.isConnected) b.disabled = false; }
}
async function writeCard(pid, button, fn) {
  if (!S().cards.has(pid) || S().cards.get(pid).external || ui.cardWrites.has(pid)) return;
  ui.cardWrites.add(pid);
  try { await busy(button, fn); } finally { ui.cardWrites.delete(pid); redraw(); }
}
const draft = (k) => (ui.drafts[k] ?? root.querySelector(`[data-k="${CSS.escape(k)}"]`)?.value ?? '').trim();
const clearDraft = (k) => { delete ui.drafts[k]; root.querySelectorAll(`[data-k="${CSS.escape(k)}"]`).forEach((x) => { x.value = ''; }); };
const itemOf = (pid, key) => (ui.details.get(pid)?.records?.items ?? []).find((x) => M.itemKey(x) === key);
const refOf = (pid, i) => ({ project_id: pid, item_id: M.itemKey(i), label: M.itemLabel(i) });

/** After a plan or console change: read the project's plan again and refresh both UIs. */
async function changed(pid) {
  if (pid) await loadDetail(pid, true);
  B.loadBoard();
  B.renderConsole();
  redraw();
  if (sheetEl?.dataset.item) { const [p, k] = sheetEl.dataset.item.split('|'); itemSheet(p, k); }
}

async function setStatus(pid, i, status) {
  await api.setItemStatus({ project_id: pid, source: i.source, item_id: i.id, line: i.line, status, note: null, reopened: i.status === 'Done' });
  toast(`${short(M.itemLabel(i), 50)} → ${{ Ready: 'To do', Blocked: 'blocked' }[status] ?? status}`);
}

/** Take a card out of the queue (and a docked, unstarted active slot). True if anything changed. */
function dequeue(ref) {
  const con = S().console;
  const n = con.queue.length;
  con.queue = con.queue.filter((r) => !M.sameRef(r, ref));
  let did = con.queue.length !== n;
  if (con.active && !con.active.run && M.sameRef(con.active, ref)) { con.active = null; did = true; }
  return did;
}

async function act(a, o, b) {
  const con = S().console;
  switch (a) {
    case 'supervisor':
      openSupervisor({ openProject: async (id) => {
        await B.loadBoard();
        push({ kind: 'project', id });
        loadDetail(id, true).then(() => redraw());
      } });
      return;
    case 'architect': {
      const project = S().cards.get(o.p);
      if (project) openSupervisor({ project });
      return;
    }
    case 'scheduler': B.openScheduler(); return;
    case 'back': back(); return;
    case 'tab': goTab(o.tab); return;
    case 'close-sheet': closeSheet(); return;
    case 'stale': ui.showStale = !ui.showStale; redraw(); return;
    case 'showdone': ui.showDone = true; redraw(); return;
    case 'phases': ui.allPhases = !!o.all; redraw(); return;
    case 'agent': closeSheet(); if (ui.tab !== 'agents') { ui.tab = 'agents'; ui.stacks.agents = [ui.stacks.agents[0]]; } push({ kind: 'agent', sid: o.sid, seg: o.seg }); return;
    case 'sandbox': push({ kind: 'sandbox', id: o.p }); return;
    case 'project': closeSheet(); push({ kind: 'project', id: o.p }); loadDetail(o.p, true).then(() => redraw()); return;
    case 'seg': top().seg = o.seg; redraw(true); return;
    case 'item': {
      ui.armed = null;
      const f = ui.files.get(o.p);
      if (f) f.at = 0; // opening a card reads its files again
      await loadDetail(o.p); itemSheet(o.p, o.key); return;
    }

    case 'answer': case 'dismiss': {
      const k = `q:${o.q}`;
      const text = a === 'answer' ? draft(k) : '';
      if (a === 'answer' && !text) { root.querySelector(`[data-k="${CSS.escape(k)}"]`)?.focus(); return; }
      await busy(b, async () => {
        const via = await api.answerQuestion(o.q, text);
        clearDraft(k);
        toast(!text ? 'Dismissed' : via ? 'Answer sent to the session' : 'Answer saved (no session to send it to)');
        S().questions = await api.questions();
        redraw();
      });
      return;
    }
    case 'send': case 'quick': {
      const k = `msg:${o.sid}`;
      const text = a === 'quick' ? o.text : draft(k);
      if (!text) return;
      await busy(b, async () => {
        const s = sessionBy(o.sid);
        const via = await api.sendMessage(o.sid, text, s?.agent ?? null);
        if (a === 'send') clearDraft(k);
        toast({ queue: 'Queued in Codex', 'queue-closed': 'Queued: that Codex session isn’t open', tmux: 'Typed into the session' }[via] ?? 'Message saved: it arrives at the agent’s next step');
        B.pollSessions();
      });
      return;
    }
    case 'nudge':
      await busy(b, async () => {
        await api.sendMessage(o.sid, 'Are you finished or stuck? Log your handoff with hotswap log (or ask with hotswap ask), then stop.', sessionBy(o.sid)?.agent ?? null);
        toast('Nudged');
      });
      return;
    case 'todo':
      await busy(b, async () => { await api.setOwnerDone(o.p, o.t, b.checked); await loadDetail(o.p, true); redraw(); });
      return;
    case 'todomenu': todoSheet(o.p, o.t); return;
    case 'todoedit': todoEditSheet(o.p, o.t); return;
    case 'tododelete':
      if (!o.sure) { todoSheet(o.p, o.t, true); return; }
      closeSheet();
      return writeTodo(o.p, b, async () => { await api.removeOwnerTodo(o.p, o.t); toast('To-do deleted'); });
    case 'todostatus':
      closeSheet();
      return writeTodo(o.p, b, async () => { await api.setOwnerStatus(o.p, o.t, o.st); toast(`Moved to ${OWNER_STATUS_LABELS[o.st]}`); });
    case 'todosave': {
      const text = draft(o.for).replace(/\s+/g, ' ');
      if (!text) return;
      return writeTodo(o.p, b, async () => { await api.setOwnerTitle(o.p, o.t, text); clearDraft(o.for); closeSheet(); toast('To-do saved'); });
    }
    case 'addtodo': {
      const text = b.form?.querySelector('input[type=text]')?.value.trim();
      if (!text) return;
      const phase = b.form.elements.phase.value || null;
      return writeTodo(o.p, b, async () => { toast(await api.addOwnerTodo(o.p, text, phase)); clearDraft(o.for); });
    }
    case 'showdonetodos': ui.showDoneTodos = true; redraw(); return;
    case 'file': await busy(b, () => openFile(o.p, o.id)); return;
    case 'diff': await busy(b, () => openDiff(o.p, o.base)); return;

    case 'accept': case 'sendback': return review(a === 'accept', o, b);
    case 'returnreview': return writeCard(o.p, b, async () => {
      const msg = await api.returnReview(o.p, o.key, draft(o.for));
      clearDraft(o.for);
      ui.snaps.delete(`${o.p}|${o.key}`);
      if (M.sameRef(S().console.active, { project_id: o.p, item_id: o.key })) B.resetReview();
      S().console = await api.getConsole();
      B.promoteRun();
      closeSheet();
      toast(msg);
      await changed(o.p);
    });

    // Queue
    case 'qup': { const i = +o.i; if (i > 0) { [con.queue[i - 1], con.queue[i]] = [con.queue[i], con.queue[i - 1]]; await busy(b, () => B.saveConsole()); redraw(); } return; }
    case 'qmenu': {
      const i = +o.i, r = con.queue[i];
      if (!r) return;
      openSheet(sheetMenu(esc(short(r.label, 80)), `${esc(nameOf(r.project_id))} · #${i + 1} in line${r.feedback ? ` · sent back: ${esc(short(r.feedback, 80))}` : ''}`, [
        ['qstart', 'Start now', { i }, 'primary'],
        i > 0 && ['qtop', 'Move to front', { i }],
        i < con.queue.length - 1 && ['qdown', 'Move down', { i }],
        ['project', 'Open project', { p: r.project_id }],
        ['qdrop', 'Remove from queue', { i }, 'danger'],
      ]));
      return;
    }
    case 'qtop': case 'qdown': case 'qdrop': {
      const i = +o.i;
      const [r] = con.queue.splice(i, 1);
      if (a === 'qtop') con.queue.unshift(r);
      if (a === 'qdown') con.queue.splice(i + 1, 0, r);
      closeSheet();
      await busy(b, () => B.saveConsole());
      redraw();
      return;
    }
    case 'qstart': { const r = con.queue[+o.i]; closeSheet(); if (r) await startNow(r, b); return; }

    // Items
    case 'start': { const i = itemOf(o.p, o.key); if (i) { closeSheet(); await startNow(refOf(o.p, i), b); await changed(o.p); } return; }
    case 'queue': case 'queuetop': {
      const i = itemOf(o.p, o.key);
      if (!i) return;
      const ref = refOf(o.p, i);
      await busy(b, async () => {
        dequeue(ref);
        if (a === 'queuetop') con.queue.unshift(ref); else con.queue.push(ref);
        await B.saveConsole();
        if (i.status === 'InProgress' || i.status === 'Blocked') await setStatus(o.p, i, 'Ready');
        toast(a === 'queuetop' ? 'Next in line' : `Queued · #${con.queue.length}`);
        closeSheet();
        await changed(o.p);
      });
      return;
    }
    case 'status': {
      const i = itemOf(o.p, o.key);
      if (!i) return;
      await busy(b, async () => {
        if (dequeue(refOf(o.p, i))) await B.saveConsole();
        if (i.status !== o.st) await setStatus(o.p, i, o.st);
        closeSheet();
        await changed(o.p);
      });
      return;
    }
    case 'edit': editCardSheet(o.p, o.key); return;
    case 'canceledit': clearDraft(o.for); itemSheet(o.p, o.key); return;
    case 'saveedit': {
      const editor = b.closest('.psheet');
      const i = itemOf(o.p, o.key);
      const text = b.form?.querySelector('textarea')?.value.trim().replace(/\s+/g, ' ');
      if (!text) return;
      if (!i || i.title !== editor?.originalTitle) {
        toast('This card changed. Reopen it to see the latest text.');
        return;
      }
      if (M.runsOf(con).some((r) => r.project_id === o.p && r.item_id === o.key)) {
        toast('This card is running. You can edit it after the run.');
        return;
      }
      await writeCard(o.p, b, async () => {
        let got;
        try {
          got = await api.setItemTitle({ project_id: o.p, source: i.source, item_id: i.id, line: i.line, title: text });
        } catch (err) {
          await loadDetail(o.p, true);
          throw err;
        }
        clearDraft(o.for);
        if (sheetEl === editor) closeSheet();
        toast('Card saved');
        const hasRef = [con.active, ...con.queue, ...(con.also ?? [])].some((r) => r?.project_id === o.p && r.item_id === o.key);
        await Promise.all([
          hasRef && api.getConsole().then((fresh) => { S().console = fresh; }),
          got.id !== i.id && B.loadItemPrefs(),
        ]).finally(() => changed(o.p));
      });
      return;
    }
    case 'attribution': {
      const expected = ui.details.get(o.p)?.attribution?.[o.key] ?? null;
      editIdentity({ title: 'Card attribution', creator: expected, save: async (creator) => {
        try { await api.setItemAttribution({ project_id: o.p, item_key: o.key, creator, expected }); }
        finally { await changed(o.p); }
      } });
      return;
    }
    case 'pref': { const i = itemOf(o.p, o.key); if (i) { closeSheet(); B.editItemPref(o.p, i); } return; }
    case 'delete': {
      const i = itemOf(o.p, o.key);
      if (!i) return;
      if (ui.armed !== o.key) { ui.armed = o.key; itemSheet(o.p, o.key); setTimeout(() => { if (ui.armed === o.key) { ui.armed = null; if (sheetEl?.dataset.item === `${o.p}|${o.key}`) itemSheet(o.p, o.key); } }, 4000); return; }
      ui.armed = null;
      await busy(b, async () => {
        await api.removeItem({ project_id: o.p, source: i.source, item_id: i.id, line: i.line });
        if (dequeue(refOf(o.p, i))) await B.saveConsole();
        closeSheet();
        toast(`Deleted ${i.id}`);
        await changed(o.p);
      });
      return;
    }
    case 'add': {
      const form = b.form;
      const text = form?.querySelector('input[type=text]')?.value.trim();
      const r = ui.details.get(o.p)?.records;
      if (!text || !r) return;
      const selection = form.elements.phase.value;
      const target = addTargets(r).find((t) => targetKey(t) === selection);
      if (!target) { toast('This phase changed. Choose a phase again.'); return; }
      const expect = r.items.filter((i) => i.source === target.source && (i.phase ?? null) === target.phase).length;
      await writeCard(o.p, b, async () => {
        const item = await api.addItem({ project_id: o.p, source: target.source, phase: target.phase, title: text, status: 'Ready', expect_items: expect, creator: cardIdentity() }).catch(async (error) => {
          await changed(o.p);
          throw error;
        });
        clearDraft(o.for);
        toast(`Added ${short(item.title, 50)}`);
        if (top().kind === 'project' && top().id === o.p && target.phase && target.phase !== (r.phases?.find((p) => p.active)?.name ?? r.active_phase)) {
          ui.allPhases = true;
        }
        await changed(o.p);
      });
      return;
    }

    // Menus
    case 'agentmenu': {
      const s = sessionBy(o.sid);
      if (!s) return;
      const a2 = M.agentList({ ...ctx(), sessions: [s] }, { stale: true })[0];
      openSheet(sheetMenu(esc(short(agentTitle(a2), 60)), `${esc(s.agent)}${s.pane ? ` · pane ${esc(s.pane.label ?? s.pane.id)}` : ''}`, [
        a2.card && ['project', `Open ${esc(base(a2.card.name))}`, { p: a2.card.id }],
        s.pane && ['fullpane', 'Full-screen terminal', { sid: s.session_id }],
        s.pane && ['closepane', 'Close pane (stops the agent)', { sid: s.session_id }, 'danger'],
      ]));
      return;
    }
    case 'fullpane': { const s = sessionBy(o.sid); closeSheet(); if (s?.pane) B.openPane(s.session_id, s.pane.id); return; }
    case 'closepane': {
      const s = sessionBy(o.sid);
      closeSheet();
      if (!s?.pane) return;
      await busy(b, async () => {
        const current = () => S().sessions.find((x) => x.session_id === s.session_id && x.pane?.id === s.pane.id);
        if (await confirmPaneClose(s.pane.id, current)) { toast('Pane closed'); leaveLive(); back(); B.pollSessions(); }
      });
      return;
    }
    case 'projmenu': {
      const card = S().cards.get(o.p);
      if (!card) return;
      const deploying = card.settings?.deploy_button && B.deployRunning(card);
      openSheet(sheetMenu(esc(base(card.name)), esc(card.path ?? ''), [
        card.settings?.commit_button && ['commitall', 'Commit all', { p: card.id }],
        card.settings?.deploy_button && !deploying && ['deploy', 'Deploy', { p: card.id }],
        deploying && ['viewdeploy', 'Deploying… open its terminal', { p: card.id }, 'primary'],
        deploying && ['abortdeploy', 'Abort the deploy', { p: card.id }, 'danger'],
        ['board', 'Full board (phases, drag, history)', { p: card.id }],
        ['ctx', 'Project menu (settings, colour, hide…)', { p: card.id }],
        ['refresh', 'Reload plan', { p: card.id }],
      ]));
      return;
    }
    case 'board': closeSheet(); B.openBoard(o.p); return;
    case 'commitall': case 'deploy': {
      const card = S().cards.get(o.p);
      const deploy = a === 'deploy';
      closeSheet();
      if (!card || (deploy && B.deployRunning(card))) return;
      if (deploy && !confirm(`Commit the uncommitted work and deploy ${card.name}?`)) return;
      await busy(b, () => B.skill(card, deploy));
      redraw();
      return;
    }
    case 'viewdeploy': case 'abortdeploy': {
      const card = S().cards.get(o.p);
      closeSheet();
      if (card) await (a === 'viewdeploy' ? B.viewDeploy(card) : B.abortDeploy(card));
      return;
    }
    case 'ctx': closeSheet(); B.projectMenu(o.p); return;
    case 'refresh': closeSheet(); await loadDetail(o.p, true); redraw(); return;
    case 'newproject': B.newProject(); return;
    case 'newexperiment': {
      const card = S().cards.get(o.p);
      if (card?.case && !card.hidden) B.newProject(card.name);
      return;
    }
    case 'settings': B.openSettings(); return;
    case 'unstick': await busy(b, async () => { const r = await api.unstick(); toast(typeof r === 'string' ? r : 'Unstick ran'); }); return;
    case 'desktop': location.search = '?m=0'; return;
    default: sheetEl?._act?.(a, o, b);
  }
}

/** Start a card now: it takes the active slot and an agent starts (a run there keeps going
 *  beside it). An agent already in the project comes back as an offer. */
async function startNow(ref, b, existing = null) {
  const res = await busy(b, () => B.startNow(ref, existing));
  if (res?.offer) {
    openSheet(sheetMenu(`${esc(res.offer.agent)} is already in ${esc(nameOf(ref.project_id))}`, esc(res.offer.target ?? ''), [
      ['offer', 'Give it this task', { how: 'send' }, 'primary'],
      ['offer', 'Start a new agent', { how: 'new' }],
    ]), async (a, o, bb) => { if (a === 'offer') { closeSheet(); await startNow(ref, bb, o.how); } });
  } else if (res?.run) redraw();
}

/** Accept or send back: the active run (decideRun), a run beside it (it takes the slot first),
 *  or a Review card with no run here (reviewItem: a send-back goes to the front of the queue). */
async function review(accept, o, b) {
  const note = draft(o.for);
  if (!accept && !note) { root.querySelector(`[data-k="${CSS.escape(o.for)}"]`)?.focus(); toast('Say what to change first'); return; }
  const con = S().console;
  await busy(b, async () => {
    if (o.kind === 'also') {
      const r = con.also.find((x) => x.project_id === o.p && x.item_id === o.key);
      if (r) B.focusRun(r);
      await B.loadReview();
    }
    if (o.kind === 'run' || o.kind === 'also') {
      const a = S().console.active;
      const s = a?.run?.pane ? S().sessions.find((x) => x.pane?.id === a.run.pane) : null;
      const msg = await api.decideRun({ accept, note, mark_done: true, session_id: accept ? null : s?.session_id ?? null });
      B.resetReview();
      S().console = await api.getConsole();
      B.promoteRun();
      toast(msg);
    } else {
      const i = itemOf(o.p, o.key);
      if (!i) return;
      const to = !accept && B.toLead(o.p) ? B.reviewTarget(o.p) : null;
      toast(await api.reviewItem({ project_id: o.p, source: i.source, item_id: i.id, line: i.line, accept, note, session_id: to?.session_id ?? null }));
      S().console = await api.getConsole();
      if (!S().console.active && (accept || to)) B.promoteRun();
      if (!accept && !to) {
        const ref = { ...refOf(o.p, i), feedback: note };
        S().console.queue = S().console.queue.filter((r) => !M.sameRef(r, ref));
        S().console.queue.unshift(ref);
        await B.saveConsole();
        setTimeout(B.pollSessions, 0);
      }
      ui.snaps.delete(`${o.p}|${o.key}`);
    }
    clearDraft(o.for);
    closeSheet();
    await changed(o.p);
  });
}
