// Desktop front end: the 3D board in the middle, the selected project on the left, the console
// on the right, and a kanban modal for one project. All data goes through api.js.
import '@fontsource/audiowide/latin-400.css'; // the title's face, bundled with the app
import { renderMarkdown, inline as inlineMd } from './markdown.js';
import { schedulerRuns, schedulerView } from './scheduler.js';
import { chatView } from './chatview.js';
import { openSupervisor } from './supervisor.js';
import { findSimilar } from './similar.js';
import { chooseNext, ORDERS } from './order.js';
import { clean as cleanPage, same as samePage, mouseStep } from './nav.js';
import { route, capacity, preview, selection, assigned, waitReason, warmSessions, projectHasRoom, squadBatch, DEFAULT_MAX_ACTIVE } from './router.js';
import { GROUP_BY, dateGroups, isVirtual } from './datebands.js';
import { readyAdmin, updateDeploy, deploySessionFor, hierarchyHtml, readRow, levels, describe, ROWS } from './hierarchy.js';
import { modelExclusionsHtml } from './model-exclusions.js';
import { sec, group, row, check, wide, more, chip, keepOpen, keepScroll } from './settings-ui.js';
import { projectWaits, waitSignature } from './decisions.js';
import { needsYou, needsSignature, NEEDS_LABEL } from './needs.js';
import { CONCERN, concernBanner, concernsOf, concernTag } from './concerns.js';
import { api } from './api.js';
import { cardIdentity, creatorLabel, editIdentity, saveCardIdentity } from './identity.js';
import { reassign } from './reassign.js';
import { neighbours, tree as linkTree } from './links.js';
import { showPane, confirmPaneClose, onPaneClosed } from './pane.js';
import { handedOff, returnedReviewNote } from './phonemodel.js';
import { MOBILE_QUERY, wantMobile, renderMobileList, decorateKanban, setMobileBadge, mobileModal, initBackStack } from './mobile.js';
import { initPhone, setPhone } from './phone.js';
import { startWebWatch, serverSettingsHtml, wireServerSettings } from './web.js';
import { mountAssets } from './assets.js';
import { mountDocs } from './docs.js';
import { mountDiagrams, agentBrief, projectImportBrief } from './diagrams.js';
import { sideRunRow, sideRunSignature } from './sideruns.js';
import { logoImage, mountLogo } from './logo.js';
import { mountCardAttach } from './cardattach.js';
import { mcpSettingsHtml, wireMcpSettings, mountMcpProject } from './mcp.js';
import { mountTerms, focusedTerm, sweepTerms, onViewEnd, resetPane } from './term.js';
import { Board, SHELL_COLORS, DEFAULT_VIEW, TILT } from './board.js';
import { search, cardText, historyText } from './cardsearch.js';
import { OWNER_COLUMNS, OWNER_STATUS_LABELS, ownerColumns, ownerInPhase, ownerOpenCount, ownerStatus, ownerStatusLabel } from './ownerboard.js';
import { mountMultiSelect, paintSelection, cardKeys, inOrder } from './multisel.js';
import { THEMES, themeById, applyTheme } from './themes.js';
import { ACTIONS, MOUSE, combo, bindings, keymap, overridesFrom, pretty } from './keys.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const short = (s, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Kanban columns (D44). Queued isn't a plan status: it's the console queue (and an active slot
// not started yet), in its order. Running is `(doing)`, which Start sets and the agent's
// handoff moves on to Review. Blocked is a red tag on the card, wherever it is.
const COLUMNS = [
  ['Ready', 'To do'],
  ['Queued', 'Queued'],
  ['InProgress', 'Running'],
  ['Decisions', 'Decisions'], // unanswered questions and live agents waiting for input
  ['Review', 'Review'],
  ['Done', 'Done'],
];
/** Columns a card can't be dropped into: only an agent puts a card there. */
const AGENT_COLUMNS = ['InProgress', 'Decisions', 'Review'];
/** Special phase filter: the consolidated board of owner to-dos (D137). */
const OWNER_FILTER = '@you';
// Panel widths (px), resizable by dragging their edge; double-click an edge resets it.
const SIZES = { left: ['--left-w', 360, 280, 0.5], console: ['--console-w', 340, 260, 0.45] };

const state = {
  sandbox: null, // the Sandbox case whose board is open (F1), or null on the main board
  cards: new Map(),     // id → card
  console: { queue: [], active: null, also: [] }, // also: runs going beside the active slot (D30)
  selected: null,       // card
  detail: null,         // { records, history } of the selected card
  links: [],            // linked cards (D87): { project_id, child, parent } from get_links
  modal: false,         // kanban open for the selected card
  phaseFilter: 'active',
  settings: { theme: localStorage.getItem('hotswap.theme') ?? 'hotswap', sound: true },
  paths: { root: '', data_dir: '' },
  deps: null,           // tmux/git/agent check (H1)
  models: { claude: [], codex: [], ollama: [], subq: [] }, // what each agent can be started with (Settings and Start pickers)
  scheduler: { label: 'Checking', tone: 'idle' },
  sessions: [],         // live agent sessions (Claude Code and Codex)
  questions: [],        // unanswered `hotswap ask` questions
  paneClosed: new Set(), // Terminal tab: sessions whose pane view is folded
  openSession: null,    // session id whose feed is expanded in the left panel
  focusKey: null,       // kanban card to keep focused across re-renders
  histFocus: null,      // card key whose History entries are marked (D115)
  leftTab: 'agents',    // left panel tab: agents | overview | squad
  squad: null,          // the selected project's Squad: { id, tickets, events }
  queueOpenOnly: localStorage.getItem('hotswap.queueOpenOnly') === '1', // queue list: open project only (D89)
  doneAsc: localStorage.getItem('hotswap.doneAsc') === '1',  // Done column oldest first (D29)
  expanded: new Set(),  // work-item cards opened to their full text (item keys)
  showHidden: false,
  sizes: JSON.parse(localStorage.getItem('hotswap.sizes') ?? '{}'),
  noteOpen: false,      // kanban History tab: notes form shown
  unfolded: new Set(),  // agent thread messages whose fold was toggled (session|at|length)
  modalQuery: '',       // D120: search in the project window (cards and history)
  modalMore: false,     // D120: "More results": any word counts, not all
  msel: new Set(),      // kanban cards picked together (D123): item keys
  mselProject: null,    // the project those keys belong to
  modalTab: 'board',    // kanban window tab: board | documents | diagrams | history | assets | agents
  ownerAdding: false,   // D137: the add form on the For you board
  ownerAddDraft: '',
  drafts: JSON.parse(localStorage.getItem('hotswap.drafts') ?? '{}'), // unsent messages per session
};

// ---------- helpers ----------

let toastTimer;
let viewTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

async function guard(p) {
  try { return await p; } catch (e) { toast(String(e)); throw e; }
}

const savePositions = (positions) => {
  const real = positions.filter((p) => !String(p.id).startsWith('tour:') && !isVirtual(p.id)); // the tour's sample cards aren't saved
  return real.length && guard(api.saveLayout(real));
};
const itemKey = (i) => `${i.source}#${i.id}`;
const isHashId = (id) => /^h[0-9a-f]{8}(~\d+)?$/.test(id);
const itemLabel = (i) => isHashId(i.id) || i.title.startsWith(i.id) ? i.title : `${i.id} ${i.title}`;
const items = () => state.detail?.records.items ?? [];
const itemByKey = (key) => items().find((i) => itemKey(i) === key);
const leftCard = () => (state.multi?.length ?? 0) > 1 ? null : state.selected;

// ---------- board ----------

function renderCount() {
  const c = state.counts;
  if (!c) return;
  const base = c.matched === c.shown ? `${c.shown} of ${c.total} folders` : `${c.matched} match · ${c.shown} shown · ${c.total} folders`;
  const n = state.multi?.length ?? 0;
  $('#count').textContent = n > 1 ? `${n} selected · ${base}` : base;
}

/** Queue several projects at once (skipping ones already in the console). */
function queueMany(cards) {
  let added = 0;
  for (const card of cards) {
    const ref = makeRef(card);
    if (inConsole(ref)) continue;
    state.console.queue.push(ref);
    added++;
  }
  if (!cards.length) return;
  saveConsole();
  toast(added === cards.length ? `Queued ${added} project${added > 1 ? 's' : ''}` : `Queued ${added}; ${cards.length - added} already in the console`);
}

const board = new Board($('#stage'), {
  logo: logoImage, // D125: the label's picture, loaded on first sight
  onSelect: (card) => {
    const changed = card?.id !== state.selected?.id;
    state.selected = card;
    if (changed) {
      state.detail = null;
      restoreProjectView(card);
      state.leftTab = 'agents';
      renderAll();
      loadDetail();
    }
    notePage();
  },
  onOpen: (card) => {
    if (card.case) { openSandbox(card.name); return; }
    if (state.selected?.id !== card.id) board.select(card.id);
    openModal();
  },
  onMoved: savePositions,
  // A shelf's cells were reordered by a drop (D22): keep the card's copy and save it.
  onLayout: (card, layout) => {
    const mine = state.cards.get(card.id);
    if (mine) mine.layout = layout;
    if (isVirtual(card.id)) return; // a date shelf (D127): its order follows the dates
    api.setGroupLayout(card.id, layout).catch(() => toast('Could not save the shelf layout'));
  },
  onStats: ({ hz, fps, ms, calls, idle }) => {
    const el = $('#fps');
    el.hidden = localStorage.getItem('hotswap.fps') !== '1';
    const loop = `${Math.round(hz)} Hz loop`;
    el.textContent = idle ? `idle · ${loop} · ${calls} draws` : `${Math.round(fps)} fps · ${loop} · ${ms.toFixed(1)} ms · ${calls} draws`;
    el.classList.toggle('slow', !idle && fps < 40);
  },
  onView: (v) => {
    state.settings.camera = [Math.round(v.az * 10) / 10, Math.round(v.el * 10) / 10];
    clearTimeout(viewTimer);
    viewTimer = setTimeout(saveSettings, 600);
  },
  // A cartridge dragged off the board: dropping it on the console queues (or docks) the project.
  onDragOver: (card, el) => {
    const over = card && el?.closest?.('#console');
    $('#console').classList.toggle('over', !!over);
    $('#active').classList.toggle('over', !!(card && el?.closest?.('#active')));
  },
  // `cards`: the dragged cart, or the whole selection if it was part of one.
  onDropOut: (cards, el) => {
    if (!el.closest('#console')) return false;
    let rest = cards;
    if (el.closest('#active')) { dockRef(makeRef(cards[0])); rest = cards.slice(1); }
    queueMany(rest);
    return true;
  },
  onMulti: (cards) => {
    const wasMulti = (state.multi?.length ?? 0) > 1;
    state.multi = cards;
    renderCount();
    if (wasMulti !== (cards.length > 1)) renderLeft();
  },
  onContext: ({ cards, x, y }) => openContext(cards, x, y),
  // A group's name tab: select every cart in it, subgroups too (Ctrl adds to the selection).
  onGroupPick: (group, add) => {
    const ids = [...state.cards.values()].filter((c) => !c.is_group && (c.parent === group.name || c.parent?.startsWith(`${group.name}/`))).map((c) => c.id);
    board.setSelection(add ? [...new Set([...board.multi, ...ids])] : ids);
  },
  onHover: (card, x, y) => {
    const tip = $('#tip');
    if (!card) { tip.hidden = true; return; }
    tip.innerHTML = `<b>${esc(card.name)}</b>${card.active_phase ? `<br><span class="dim">${esc(short(card.active_phase, 80))}</span>` : ''}
      <br>${card.next_step ? esc(short(card.next_step, 200)) : '<span class="dim">No next step yet</span>'}`;
    tip.style.left = x + 14 + 'px';
    tip.style.top = y + 14 + 'px';
    tip.hidden = false;
  },
  onCount: (c) => { state.counts = c; renderCount(); },
});
const storageStyles = [['racks', 'Racks'], ['case', 'Travel cases'], ['dock', 'Console docks'], ['arcade', 'Arcade cabinets'], ['zones', 'Floor areas']];
board.setGroupStyle(localStorage.getItem('hotswap.groupStyle') === 'zones' ? 'zones' : 'racks', localStorage.getItem('hotswap.groupModel') || 'racks'); // Settings › Appearance
board.setGroupSizing(localStorage.getItem('hotswap.groupSizing') !== 'full');
board.setRandomColors(localStorage.getItem('hotswap.randomColors') === '1'); // Settings › Appearance
if (localStorage.getItem('hotswap.groupsHidden') === '1') board.setGroupStyle('none'); // the g key

/** The cards the board shows (F1): the main board's folders, with the Sandbox case listing its
 *  experiments, or, inside the sandbox, just its mini projects. `state.cards` keeps them all. */
function boardCards(list) {
  // Group folders are drawn as areas, not carts (groups.js); the board gets them from here.
  let groups = [...state.cards.values()].filter((c) => c.is_group);
  board.setGroups(state.sandbox ? [] : groups);
  if (state.sandbox) return list.filter((c) => c.group === state.sandbox);
  // A hidden group hides what's in it.
  const hiddenGroups = new Set(groups.filter((g) => g.hidden).map((g) => g.name));
  const inHidden = (c) => [...hiddenGroups].some((g) => c.parent === g || c.parent?.startsWith(`${g}/`));
  const cards = list.filter((c) => !c.group && !c.is_group).map((c) => (c.case
    ? { ...c, minis: [...state.cards.values()].filter((m) => m.group === c.name).map((m) => m.name.slice(c.name.length + 1)) }
    : !c.hidden && inHidden(c) ? { ...c, hidden: true } : c));
  if (state.groupBy === 'folder') return cards;
  // D127: shelves by age instead of by folder; the folder groups stay as they are on disk.
  const dated = dateGroups(cards, state.groupBy);
  board.setGroups(dated.groups);
  return dated.cards;
}

/** Whether a folder can be made a group: a top-level folder, or one directly in a group. */
function canGroup(c) {
  return !c.case && !c.group && !c.is_group && (!c.parent || !c.parent.includes('/'));
}

/** Make a folder a group (its subfolders become the projects) or back into one project. */
async function toggleGroup(card) {
  const on = !card.is_group;
  await guard(api.setGroup(card.id, on));
  await loadBoard();
  const inside = [...state.cards.values()].filter((c) => c.parent === card.name).length;
  toast(on ? `${card.name} is a group: ${inside} folder${inside === 1 ? '' : 's'} inside. Tidy (T) packs groups neatly` : `${card.name} is a project again`);
}

/** Open the sandbox board for a case (`null`: back to the main board). */
function openSandbox(name) {
  if ((state.sandbox ?? null) === (name ?? null)) return;
  const from = state.sandbox;
  board.select(null);
  closeModal();
  state.sandbox = name ?? null;
  board.setSandbox(!!state.sandbox);
  board.setCards(boardCards([...state.cards.values()]));
  board.fit(false);
  const back = $('#backBtn');
  back.hidden = !state.sandbox;
  $('#sandboxBtn').hidden = !!state.sandbox;
  document.body.classList.toggle('sandbox', !!state.sandbox);
  // Coming back, the case stays selected so it's easy to find again.
  if (!state.sandbox && from) {
    const box = [...state.cards.values()].find((c) => c.case && c.name === from);
    if (box) board.select(box.id);
  }
  renderAll();
  notePage();
}

async function loadBoard() {
  const stage = $('#stage');
  const loading = document.createElement('div');
  loading.id = 'loading';
  loading.textContent = 'Scanning projects…';
  if (!state.cards.size) stage.appendChild(loading);
  try {
    const reply = await guard(api.board());
    state.cards = new Map(reply.cards.map((c) => [c.id, c]));
    if (state.sandbox && !reply.cards.some((c) => c.case && c.name === state.sandbox)) openSandbox(null); // the case folder went away
    await savePositions(board.setCards(boardCards(reply.cards)));
    if (state.selected) {
      state.selected = state.cards.get(state.selected.id) ?? null;
      if (!state.selected) { board.select(null); closeModal(); }
    }
    state.paths = { root: reply.root, data_dir: reply.data_dir };
    renderAll();
    document.title = `HotSwap · ${reply.root}`;
  } finally {
    loading.remove();
  }
}

/** G11: background redraws wait while a drag is under way or a text field has focus, so they
 *  never eat keystrokes or drop a dragged card. What was skipped is still different from what is
 *  shown, so the next poll (or the blur below) redraws it. */
const typing = () => { const e = document.activeElement; return !!e && (e.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, select, [contenteditable]') ?? false); };
const uiBusy = () => !!drag || typing();
const detailBusy = () => uiBusy() || state.editing || state.adding || state.phaseEdit;
document.addEventListener('focusout', () => setTimeout(() => {
  if (uiBusy()) return;
  refreshOpenPlan();
  pollSessions();
}, 250));

/** Background refresh (D19): commits, plan edits and new folders made outside Hot Swap. Only
 *  the cartridges whose data changed are redrawn; a folder added or removed reloads the board. */
async function refreshBoard() {
  if (uiBusy() || state.editing || document.hidden || state.touring) return;
  let reply;
  try { reply = await api.board(); } catch { return; }
  const same = (a, b) => JSON.stringify({ ...a, pos: 0, pose: 0 }) === JSON.stringify({ ...b, pos: 0, pose: 0 });
  if (reply.cards.length !== state.cards.size || reply.cards.some((c) => !state.cards.has(c.id))) { loadBoard(); return; }
  // The open kanban rereads its plan every round: a status edit doesn't always change the card
  // (an already-dirty PLAN.md stays dirty), and the board must show what agents write.
  if (state.modal && state.selected) loadDetail(true);
  const changed = reply.cards.filter((c) => !same(c, state.cards.get(c.id)));
  if (!changed.length) return;
  for (const c of changed) state.cards.set(c.id, c);
  board.updateCards(boardCards(state.sandbox ? changed : [...state.cards.values()].filter((c) => c.case || changed.includes(c))));
  if (state.selected && changed.some((c) => c.id === state.selected.id)) {
    state.selected = state.cards.get(state.selected.id);
    renderLeft();
    if (!state.modal) loadDetail(true);
  }
}

function refreshOpenPlan() {
  if (state.modal && state.modalTab === 'board' && !document.hidden && !state.touring && !detailBusy()) {
    loadDetail(true, true);
  }
}

let detailRead = null;
/** Read the selected project's plan and history. `quiet`: a background refresh that keeps the
 *  current view until the new data is in (no "Loading…" flash, nothing redrawn if unchanged). */
async function loadDetail(quiet = false, onlyChangedRecords = false) {
  const card = state.selected;
  if (!card) return;
  if (card.id.startsWith('tour:')) { state.detail = tourDetail(); renderAll(); return; } // sample project, nothing on disk
  if (quiet && detailRead?.id === card.id) return;
  const request = detailRead = { id: card.id };
  try {
    const read = api.detail(card.id, onlyChangedRecords ? state.detail?.records_revision : null);
    const [detail, links] = await Promise.all([
      quiet ? read.catch(() => null) : guard(read),
      onlyChangedRecords ? null : api.getLinks().catch(() => state.links),
    ]);
    if (!detail || detailRead !== request || state.selected?.id !== card.id || (quiet && detailBusy())) return;
    const sameLinks = links === null || JSON.stringify(links) === JSON.stringify(state.links);
    if (quiet && sameLinks && JSON.stringify(detail) === JSON.stringify(state.detail)) return;
    if (links !== null) state.links = links;
    state.detail = detail;
    // Background refresh while someone is working in the diagram editor would replace the
    // focused input. Keep the draft on screen; the refreshed detail is still in state.
    if (quiet && state.modalTab === 'diagrams' && document.activeElement?.closest?.('#modalDiagrams')) return;
    renderAll();
  } finally {
    if (detailRead === request) detailRead = null;
  }
}

function renderAll() {
  renderLeft();
  if (state.modal) renderModal();
  renderConsole();
  renderMobile();
}

// ---------- phone layout (D24) ----------

const mobileOn = () => document.body.classList.contains('mobile');
function renderMobile() {
  if (!mobileOn()) return;
  renderMobileList($('#mlist'), {
    cards: state.cards, sandbox: state.sandbox, query: $('#search').value, selectedId: state.selected?.id, within: state.within,
    color: (c) => `#${(SHELL_COLORS[c.shell] ?? SHELL_COLORS.neutral).toString(16).padStart(6, '0')}`,
    onMenu: (cards, x, y) => openContext(cards, x, y),
    onOpen: (card) => {
      if (!card) { openSandbox(null); renderMobile(); return; }
      if (card.case) { openSandbox(card.name); renderMobile(); return; }
      if (state.selected?.id !== card.id) board.select(card.id);
      openModal();
    },
  });
}
function applyMobile() {
  const on = wantMobile();
  document.body.classList.toggle('mobile', on);
  $('#mlist').hidden = !on;
  $('#mConsoleBtn').hidden = !on;
  $('#search').placeholder = on ? 'Search projects' : 'Search  ( / )';
  if (!on) $('#console').classList.remove('sheet');
  setPhone(on); // the phone app (F1) over the restyled desktop: main's dialogs still open over it
  renderMobile();
}

// Keep the layout in step with the window: the media query is the trigger, and a resize check
// covers webviews where its change event is late or missing (only redraws when the answer changes).
const onMobileQuery = () => { if (wantMobile() !== mobileOn()) applyMobile(); };
const mobileQuery = matchMedia(MOBILE_QUERY);
if (mobileQuery.addEventListener) mobileQuery.addEventListener('change', onMobileQuery);
else mobileQuery.addListener?.(onMobileQuery);
window.addEventListener('resize', onMobileQuery);
initBackStack();
matchMedia('(orientation: landscape) and (max-height: 500px)').addEventListener('change', () => { if (mobileOn() && state.modal) renderModal(); });
$('#mConsoleBtn').onclick = () => $('#console').classList.toggle('sheet');
$('#mSheetClose').onclick = () => $('#console').classList.remove('sheet');

// ---------- shared pieces ----------

function gitTags(card) {
  const g = card.git;
  const tags = g.is_checkout
    ? [`<span class="tag">⎇ ${esc(g.branch ?? '?')}</span>`,
       `<span class="tag">${esc(g.last_commit ?? 'no commits')}</span>`,
       g.dirty && !g.plan_only ? '<span class="tag warn">uncommitted</span>' : '<span class="tag ok">clean</span>', // plan/ edits alone don't count (D48)
       g.linked_worktree ? '<span class="tag">worktree</span>' : '']
    : ['<span class="tag">no git</span>'];
  if (card.external) tags.push('<span class="tag ext" title="Not yours: Hot Swap does not write to it, and agents started here follow its own conventions">external</span>');
  if (card.hidden) tags.push('<span class="tag">hidden</span>');
  return `<div class="tags">${tags.join('')}</div>`;
}

function titleRow(card, buttons = '') {
  return `<div class="title"><span class="swatch" style="background:${hex(SHELL_COLORS[card.shell] ?? SHELL_COLORS.neutral)}"></span>
    <h2>${esc(card.name)}</h2>${buttons}</div>`;
}

function activePhase(r) {
  return r?.phases.find((p) => p.active) ?? null;
}

// A project's console view (tab and board phase) follows that project between openings.
const projectViews = () => {
  try { const v = JSON.parse(localStorage.getItem('hotswap.projectViews') ?? '{}'); return v && typeof v === 'object' ? v : {}; }
  catch { return {}; }
};
function restoreProjectView(card) {
  const saved = card ? projectViews()[card.id] : null;
  state.modalTab = ['board', 'documents', 'diagrams', 'history', 'assets', 'agents'].includes(saved?.tab) ? saved.tab : 'board';
  state.phaseFilter = typeof saved?.phase === 'string' ? saved.phase : 'active';
}
function saveProjectView() {
  const id = state.selected?.id;
  if (!id) return;
  try {
    const views = projectViews();
    views[id] = { tab: state.modalTab, phase: state.phaseFilter };
    localStorage.setItem('hotswap.projectViews', JSON.stringify(views));
  } catch { /* storage unavailable */ }
}

function phaseBlock(r) {
  if (!r) return '<div class="dim">Loading…</div>';
  const p = activePhase(r);
  if (!p && !r.active_phase && !r.objective) {
    return `<div class="dim small">No plan found. Add <code>plan/PLAN.md</code> (template: HotSwap/docs/plan-template.md).</div>`;
  }
  const name = p?.name ?? r.active_phase;
  const total = p ? p.open + p.done : 0;
  return `<div class="phase">
    ${name ? `<div class="name">${esc(name)}</div>` : ''}
    ${r.objective ? `<div>${esc(r.objective)}</div>` : ''}
    ${p?.done_when ? `<div class="dim small">Done when: ${esc(p.done_when)}</div>` : ''}
    ${total ? `<div class="meter"><i style="width:${Math.round((100 * p.done) / total)}%"></i></div>
      <div class="dim small">${p.done} of ${total} done · ${esc(p.source)}</div>` : ''}
  </div>`;
}

/** An expanded card's detail: sentences and `;` clauses as separate lines (never inside
 *  parentheses), parenthetical asides dimmed. */
function detailHtml(rest) {
  const parts = [];
  let depth = 0, cur = '';
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];
    depth += c === '(' ? 1 : c === ')' && depth ? -1 : 0;
    cur += c;
    const sentence = endsSentence(rest, i);
    if (!depth && (c === ';' || sentence) && rest[i + 1] === ' ') { parts.push(cur.replace(/;$/, '')); cur = ''; i++; }
  }
  parts.push(cur);
  return `<ul class="detail">${parts.map((p) => p.trim()).filter(Boolean).map((p) => `<li>${inlineMd(p).replace(/\(([^()]+)\)/g, '<span class="aside">($1)</span>')}</li>`).join('')}</ul>`;
}

/** A sentence ends at `.`, `?` or `!` followed by a space and a capital, digit, quote or
 *  backtick ("v2. Next" yes, "e.g. this" no). */
const endsSentence = (t, i) => /[.?!]/.test(t[i]) && t[i + 1] === ' ' && /[A-Z0-9"'`*]/.test(t[i + 2] ?? '');

/** A card's title and the rest (D20): the first sentence is the title and every further
 *  sentence a bullet. A first sentence too long for a title means none was given: the title is
 *  its first words with "…" and the whole text goes in the bullets, so nothing is lost. */
const TITLE_MAX = 120;
function splitTitle(t) {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    depth += t[i] === '(' ? 1 : t[i] === ')' && depth ? -1 : 0;
    if (!depth && endsSentence(t, i)) {
      if (i + 1 > TITLE_MAX) break;
      return { head: t.slice(0, t[i] === '.' ? i : i + 1), rest: t.slice(i + 2).trim() };
    }
  }
  if (t.length <= TITLE_MAX) return { head: t.replace(/\.$/, ''), rest: '' };
  const words = t.split(/\s+/);
  return { head: `${words.slice(0, 8).join(' ')}…`, rest: t, cut: true };
}

// ---------- Card description, agent and model (D15) ----------
// Kept in Hot Swap's data (not the plan), so it works for external projects too.
const prefKey = (projectId, key) => `${projectId}|${key}`;
const prefOf = (item) => state.itemPrefs?.[prefKey(state.selected?.id, itemKey(item))];
const prefOfRef = (ref) => ref?.item_id ? state.itemPrefs?.[prefKey(ref.project_id, ref.item_id)] : null;
async function loadItemPrefs() { try { state.itemPrefs = await api.getItemPrefs(); } catch { state.itemPrefs ??= {}; } }

function editCardAttribution(item) {
  const projectId = state.selected.id;
  const key = itemKey(item);
  const expected = state.detail?.attribution?.[key] ?? null;
  editIdentity({ title: 'Card attribution', creator: expected, save: async (creator) => {
    try { await api.setItemAttribution({ project_id: projectId, item_key: key, creator, expected }); }
    finally { if (state.selected?.id === projectId) await loadDetail(); }
  } });
}

/** A card's title without the id in front of it: what editing shows. */
const cardTitle = (item) => (!isHashId(item.id) && item.title.startsWith(item.id) ? item.title.slice(item.id.length).trim() : item.title);

/** A card's text is its plan line, editable only before work starts (D46). A card in Decisions
 *  counts if its line still says so. */
function canRename(item) {
  if (state.selected?.external) return false;
  const col = columnOf(item, ticketFor(squadOf(state.selected), item));
  return ['Ready', 'Queued'].includes(col === 'Decisions' ? item.status : col);
}

/** Rewrite a card's line in its plan file. Resolves to the item (a hash id changes with the text). */
async function renameCard(projectId, item, title) {
  const got = await guard(api.setItemTitle({ project_id: projectId, source: item.source, item_id: item.id, line: item.line, title }));
  if ([...state.console.queue, state.console.active, ...(state.console.also ?? [])].some(q => q?.project_id === projectId && q.item_id === itemKey(item))) {
    state.console = await api.getConsole();
    renderConsole();
  }
  if (got.id !== item.id) await loadItemPrefs();
  return got;
}

/** Double-click a card (or right-click › Description & agent): its title, a long (Markdown)
 *  description, and the agent and model Start picks for it. */
function editItemPref(item) {
  const pref = prefOf(item) ?? {};
  const projectId = state.selected.id, title = cardTitle(item);
  const renamable = canRename(item);
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg';
  const agents = [['', 'default'], ...Object.entries(AGENT_NAMES)];
  dlg.innerHTML = `<form method="dialog">
    <h3>${esc(isHashId(item.id) ? 'Card' : item.id)}</h3>
    <label class="small">Title${renamable ? '' : ` <span class="dim">(${state.selected.external ? 'external project: read-only' : 'can only change while the card is in To do or Queued'})</span>`}
      <textarea id="prefTitle" rows="2" required ${renamable ? '' : 'readonly'}>${esc(title)}</textarea></label>
    <label class="small">Description (Markdown), sent to the agent with the card
      <textarea id="prefDetail" rows="10" placeholder="Context, constraints, links, acceptance criteria…">${esc(pref.detail ?? '')}</textarea></label>
    <div class="cattachbox" id="prefAttach"></div>
    <div class="row"><label class="small">Agent <select id="prefAgent">${agents.map(([v, l]) => `<option value="${v}" ${v === (pref.agent ?? '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="small">Model <select id="prefModel">${modelOptions(pref.agent ?? '', pref.model ?? '', true)}</select></label></div>
    ${state.selected?.external || !state.selected?.settings?.deploy_button ? '' : `<label class="small"><input type="checkbox" id="prefDeploy" ${pref.deploy_after ? 'checked' : ''}> Deploy after complete: start the project's Deploy once this card is accepted</label>`}
    <div class="row"><button value="save" class="primary">Save</button><button value="cancel" formnovalidate>Cancel</button></div></form>`;
  document.body.append(dlg);
  const agent = dlg.querySelector('#prefAgent'), model = dlg.querySelector('#prefModel');
  agent.onchange = () => { model.innerHTML = modelOptions(agent.value, '', true); };
  mountCardAttach(dlg.querySelector('#prefAttach'), dlg, dlg.querySelector('#prefDetail'), projectId, itemKey(item), { toast, guard });
  const titleBox = dlg.querySelector('#prefTitle');
  titleBox.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); dlg.querySelector('button[value="save"]').click(); } };
  dlg.onclose = async () => {
    const save = dlg.returnValue === 'save';
    const newTitle = titleBox.value.replace(/\s+/g, ' ').trim();
    const next = { detail: dlg.querySelector('#prefDetail').value, agent: agent.value || null, model: agent.value ? model.value || null : null, deploy_after: !!dlg.querySelector('#prefDeploy')?.checked };
    dlg.remove();
    if (!save) return;
    try {
      await guard(api.setItemPref(projectId, itemKey(item), next));
      await loadItemPrefs();
      // After the pref: the rename carries it to the new id.
      if (renamable && newTitle && newTitle !== title) {
        const now = state.selected?.id === projectId ? itemByKey(itemKey(item)) : null; // its line may have moved
        state.focusKey = itemKey(await renameCard(projectId, now ?? item, newTitle));
        if (state.selected?.id === projectId) await loadDetail();
        loadBoard();
      }
      renderModal(); renderConsole();
    } catch { /* guard showed it */ }
  };
  dlg.showModal();
  dlg.querySelector('#prefDetail').focus();
}

/** Right-click a project › Project settings (D20): instructions for every run, the agent and
 *  model it starts with, and how many agents may run at once. A card's own choice wins. */
function editProjectSettings(card) {
  const st = card.settings ?? {};
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg';
  const agents = [['', 'your default'], ...Object.entries(AGENT_NAMES)];
  dlg.innerHTML = `<form method="dialog">
    <h3>${esc(card.name)} · project settings</h3>
    <div class="small">Logo on the cartridge label <span class="dim">(saved as you pick)</span></div>
    <div class="lgbox" id="psLogo"></div>
    <label class="small">Instructions (Markdown), added to every run's prompt here
      <textarea id="psInstr" rows="8" placeholder="Conventions, what not to touch, how to test…">${esc(st.instructions ?? '')}</textarea></label>
    <div class="row"><label class="small">Agent <select id="psAgent">${agents.map(([v, l]) => `<option value="${v}" ${v === (st.agent ?? '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="small">Model <select id="psModel">${modelOptions(st.agent ?? '', st.model ?? '')}</select></label>
      <label class="small">Max agents at once <input id="psMax" type="number" min="1" max="20" style="width:5em" value="${st.max_agents ?? ''}" placeholder="no limit"></label></div>
    <div class="small">Board buttons (next to History and Terminal; each starts an agent on a skill)</div>
    <div class="row"><label class="small"><input type="checkbox" id="psCommit" ${st.commit_button ? 'checked' : ''}> Commit all</label>
      <label class="small"><input type="checkbox" id="psDeploy" ${st.deploy_button ? 'checked' : ''}> Deploy</label></div>
    <div class="small">MCP servers for runs here <span class="dim">(saved as you tick; Settings › MCP sets them up)</span></div>
    <div class="dim small" id="psMcp">Reading MCP servers…</div>
    <div class="row"><button value="save" class="primary">Save</button><button value="cancel" formnovalidate>Cancel</button></div></form>`;
  document.body.append(dlg);
  mountMcpProject(dlg.querySelector('#psMcp'), card.id, toast);
  mountLogo(dlg.querySelector('#psLogo'), card, { toast, guard, changed: () => loadBoard() });
  const agent = dlg.querySelector('#psAgent'), model = dlg.querySelector('#psModel');
  agent.onchange = () => { model.innerHTML = modelOptions(agent.value, ''); };
  dlg.onclose = async () => {
    const save = dlg.returnValue === 'save';
    const n = parseInt(dlg.querySelector('#psMax').value, 10);
    const next = { instructions: dlg.querySelector('#psInstr').value, agent: agent.value || null, model: agent.value ? model.value || null : null, max_agents: n > 0 ? n : null, commit_button: dlg.querySelector('#psCommit').checked, deploy_button: dlg.querySelector('#psDeploy').checked };
    dlg.remove();
    if (!save) return;
    try { await guard(api.setProjectSettings(card.id, next)); await loadBoard(); toast('Project settings saved'); } catch { /* guard showed it */ }
  };
  dlg.showModal();
  dlg.querySelector('#psInstr').focus();
}

/** Right-click a group › Shelf grid size (D22): columns (a top-level group's shelf shares them
 *  across its tiers) and rows, so the shelf can be wide or tall and keep empty cells. Blank =
 *  automatic. Where the carts stand is set by dragging them on the shelf. */
function editShelfGrid(card) {
  const lay = card.layout ?? {};
  const members = [...state.cards.values()].filter((c) => !c.is_group && c.parent === card.name).length;
  // Columns belong to the top-level group; a subgroup shows (and can't change) its shelf's.
  const top = card.parent ? [...state.cards.values()].find((c) => c.is_group && c.name === card.parent.split('/')[0]) : card;
  const autoCols = (n) => (n <= 8 ? Math.max(n, 1) : Math.ceil(n / Math.ceil(n / 8)));
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg';
  dlg.innerHTML = `<form method="dialog">
    <h3>${esc(card.name)} · shelf grid</h3>
    <div class="row">
      ${card.parent ? '' : `<label class="small">Columns <input id="gCols" type="number" min="1" max="20" style="width:5em" value="${lay.cols ?? ''}" placeholder="auto"></label>`}
      <label class="small">Rows <input id="gRows" type="number" min="1" max="20" style="width:5em" value="${lay.rows ?? ''}" placeholder="auto"></label></div>
    <div class="gridpick" id="gPick" role="group" aria-label="Pick a grid size"></div>
    <div class="small" id="gInfo"></div>
    <div class="dim small">Click a size, or type it above. Filled cells hold a project each; the grid can't be smaller than the ${members} project${members === 1 ? '' : 's'} here.${card.parent ? ' Columns are the top-level group\'s.' : ''}</div>
    <div class="row"><button value="save" class="primary" id="gSave">Save</button><button value="auto" formnovalidate>Back to automatic</button><button value="cancel" formnovalidate>Cancel</button></div></form>`;
  document.body.append(dlg);
  const colsIn = dlg.querySelector('#gCols'), rowsIn = dlg.querySelector('#gRows'), pick = dlg.querySelector('#gPick'), info = dlg.querySelector('#gInfo'), save = dlg.querySelector('#gSave');
  const num = (el) => { const n = parseInt(el?.value, 10); return n > 0 ? Math.min(n, 20) : null; };
  const colsNow = () => (card.parent ? top?.layout?.cols : num(colsIn)) || autoCols(members);
  const rowsNow = () => num(rowsIn) || Math.max(1, Math.ceil(members / colsNow()));
  const PC = 12, PR = 8;
  const draw = (hc = 0, hr = 0) => {
    const c = colsNow(), r = rowsNow(), shown = hc ? [hc, hr] : [c, r];
    const cols = Math.max(PC, c), rows = Math.max(PR, r);
    if (pick.dataset.dim !== `${cols}x${rows}`) { // cells are built once per size, so hovering doesn't replace what's under the pointer
      pick.dataset.dim = `${cols}x${rows}`;
      pick.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
      pick.innerHTML = Array.from({ length: cols * rows }, (_, i) => `<i data-c="${i % cols + 1}" data-r="${Math.floor(i / cols) + 1}"></i>`).join('');
    }
    for (const el of pick.children) {
      const x = +el.dataset.c, y = +el.dataset.r, inShape = x <= shown[0] && y <= shown[1];
      el.className = (inShape ? ((y - 1) * shown[0] + x <= members ? 'on' : 'free') : '') + (hc && inShape ? ' hov' : '');
    }
    const slots = shown[0] * shown[1], bad = slots < members;
    info.className = `small${bad ? ' bad' : ''}`;
    info.textContent = `${shown[0]} × ${shown[1]} = ${slots} slots · ${members} project${members === 1 ? '' : 's'} in it · ${bad ? `${members - slots} too few` : `${slots - members} free`}`;
    save.disabled = colsNow() * rowsNow() < members;
  };
  pick.onmouseover = (e) => { const t = e.target.closest('i'); if (t) draw(card.parent ? colsNow() : +t.dataset.c, +t.dataset.r); };
  pick.onmouseleave = () => draw();
  pick.onclick = (e) => {
    const t = e.target.closest('i');
    if (!t) return;
    const c = card.parent ? colsNow() : +t.dataset.c, r = +t.dataset.r;
    if (c * r < members) { info.textContent = `${c} × ${r} is too small for ${members} projects`; return; }
    if (colsIn) colsIn.value = c;
    rowsIn.value = r;
    draw();
  };
  colsIn?.addEventListener('input', () => draw());
  rowsIn.addEventListener('input', () => draw());
  draw();
  dlg.onclose = async () => {
    const v = dlg.returnValue;
    let cols = card.parent ? lay.cols ?? null : num(colsIn), rows = num(rowsIn);
    if (cols && rows && cols * rows < members) rows = Math.ceil(members / cols); // never fewer slots than projects
    const next = v === 'auto' ? { cols: null, rows: null, order: [] } : { ...lay, cols, rows, order: lay.order ?? [] };
    dlg.remove();
    if (v !== 'save' && v !== 'auto') return;
    try { await guard(api.setGroupLayout(card.id, next)); await loadBoard(); } catch { /* guard showed it */ }
  };
  dlg.showModal();
}

/** One work item as a card: headline, detail, blocked reason, its id in the top-right corner.
 *  Drag it to the console, a column or a phase tab. */
function itemCard(item, { edit = false, ticket = null, kanban = false, fresh = false } = {}) {
  const key = esc(itemKey(item));
  const id = isHashId(item.id) ? '' : item.id;
  const title = id && item.title.startsWith(id) ? item.title.slice(id.length).trim() : item.title;
  // Being edited (right-click › Edit text, D17): a text box in its place.
  if (kanban && state.editing === itemKey(item)) {
    return `<li data-key="${key}" class="card st-${item.status} editing${id ? ' has-id' : ''}">${id ? `<div class="ch"><span class="hd"></span><span class="cid">${esc(id)}</span></div>` : ''}
      <textarea class="cardedit" rows="3" maxlength="300" aria-label="Card text">${esc(state.editDraft ?? title)}</textarea>
      <div class="dim small">Enter saves · Esc cancels</div></li>`;
  }
  const { head, rest, cut } = splitTitle(title);
  const open = state.expanded.has(itemKey(item));
  // Waiting for review: double-click reviews it in the console; no edit, no drag until decided.
  // The column it shows in: a merged (done) ticket leaves it to the plan line, so go by that.
  const inReview = kanban && columnOf(item, ticket) === 'Review';
  const reviewNote = kanban && item.status === 'Ready' && returnedReviewNote(state.detail?.history, itemKey(item));
  return `<li tabindex="0" data-key="${key}" class="card st-${item.status}${open ? ' open' : ''}${id ? ' has-id' : ''}${inReview ? ' inreview' : ''}${fresh ? ' fresh' : ''}" ${fresh && !inReview ? 'title="Finished since the last commit"' : ''} aria-expanded="${open}" ${inReview ? `title="${ticket?.stage === 'review' ? 'Click to review this ticket' : 'Double-click to review it in the console'}"` : ''}>
    <div class="ch"><span class="hd">${inlineMd(head)}</span>${edit ? '<button class="small" data-edit-next title="Set your own next step (N)">✎</button>' : ''}${id ? `<span class="cid">${esc(id)}</span>` : ''}</div>
    ${state.detail?.attribution?.[itemKey(item)] ? `<div class="small dim">By ${esc(creatorLabel(state.detail.attribution[itemKey(item)]))}</div>` : ''}
    ${inReview ? concernTag(concernsOf(state.detail?.history, itemKey(item))) : ''}
    ${rest && !cut ? `<div class="rest">${inlineMd(rest)}</div>` : ''}
    ${state.settings.auto_route && kanban && columnOf(item, ticket) === 'Ready' ? '<div class="small dim">Estimate · ' + esc(preview({ label: item.title }, prefOf(item), state.selected?.settings, state.models, state.settings.hierarchy, state.settings.excluded_auto_models)) + '</div>' : ''}
    ${kanban ? linkBadge(item) : ''}
    ${reviewNote ? `<div class="note"><b>Review note</b> ${open ? renderMarkdown(reviewNote) : esc(short(reviewNote, 100))}</div>` : ''}
    ${prefOf(item)?.agent ? `<div class="small dim prefbadge">▸ ${esc(prefOf(item).agent)}${prefOf(item).model ? ` · ${esc(prefOf(item).model)}` : ''}</div>` : ''}
    <div class="full">${rest ? detailHtml(rest) : ''}${prefOf(item)?.detail ? `<div class="md prefdetail">${renderMarkdown(prefOf(item).detail)}</div>` : ''}<div class="src">${esc(item.source)}:${item.line}${item.phase ? ` · ${esc(short(item.phase, 60))}` : ''}</div>${kanban && ['Done', 'Review'].includes(item.status) && !state.selected?.external ? `<button class="small followup" data-follow="${key}" title="New To do card that follows this one: its run starts with this card's work as context">↳ Follow up…</button>` : ''}${ticket && kanban && state.selected ? decideBox(ticket, state.selected) : ''}</div>
    ${kanban && orphaned(item, ticket) ? `<div class="note"><span class="tag bad">no agent</span> marked running, but no agent is working on it <button class="small" data-unstick="${key}" title="Put it back in To do">Back to To do</button></div>` : ''}
    ${item.status === 'Blocked' ? `<div class="note"><span class="tag bad">blocked</span>${item.note ? ` ${esc(item.note)}` : ''}</div>` : item.note ? `<div class="note">${esc(item.note)}</div>` : ''}
    ${kanban && columnOf(item, ticket) === 'Decisions' ? waitsFor(item).map(waitNotice).join('') : ''}
    ${kanban && state.selected ? questionsFor(item).map((q) => questionForm(q, true)).join('') : ''}
    ${ticket ? `<div class="squadtag"><span class="tag ${SQUAD_TAG[ticket.stage] ?? ''}">${esc(ticket.worker)} · ${esc(ticket.stage)}</span> <span class="dim">${esc(ticket.job)}</span>${ticket.stage === 'review' || ticket.stage === 'failed' ? ' <span class="dim reviewhint">· click to review</span>' : ''}</div>` : ''}
  </li>`;
}

// ---------- Linked cards (D87) ----------

/** `D19` (or the title, for a hash id) of an item key in the open project. */
function linkLabel(key) {
  const it = itemByKey(key);
  const id = key.split('#').pop();
  if (!it) return id;
  return isHashId(it.id) ? short(it.title, 30) : id;
}

/** On a card: one link is a chip that goes to the other card, plus the chain; more is a chain icon. */
function linkBadge(item) {
  const pid = state.selected?.id;
  if (!pid || !state.links?.length) return '';
  const key = itemKey(item);
  const { parents, children } = neighbours(state.links, pid, key);
  const n = parents.length + children.length;
  if (!n) return '';
  const chain = `<button class="small linkchip chain" data-chain="${esc(key)}" title="Linked cards: show the chain">🔗${n > 1 ? ` ${n}` : ''}</button>`;
  if (n > 1) return `<div class="links">${chain}</div>`;
  const [other, word, arrow] = parents.length ? [parents[0], 'Follows', '↰'] : [children[0], 'Followed up by', '↳'];
  const t = itemByKey(other)?.title ?? 'a card no longer in the plan';
  return `<div class="links"><button class="small linkchip" data-goto="${esc(other)}" title="${word} ${esc(short(t, 80))}: click to go to it">${arrow} ${esc(linkLabel(other))}</button>${chain}</div>`;
}

/** Show a card on the Board tab: its phase, opened, focused. */
/** D115: a done card opens the History tab, with its own entries marked and the first in view. */
function openCardHistory(key) {
  state.modalTab = 'history';
  state.histFocus = key;
  renderModal();
  $('#modal')?.querySelector('.log li.histhl')?.scrollIntoView({ block: 'center' });
  state.histFocus = null;
}

function goToCard(key) {
  const it = itemByKey(key);
  if (!it) { toast(`${key.split('#').pop()} is no longer in the plan`); return; }
  state.modalTab = 'board';
  const p = activePhase(state.detail?.records);
  const f = state.phaseFilter;
  if (f !== 'all' && it.phase !== (f === 'active' ? p?.name : f)) state.phaseFilter = 'all';
  state.expanded.add(key);
  state.focusKey = key;
  renderModal();
  const li = $('#modal')?.querySelector(`li.card[data-key="${CSS.escape(key)}"]`);
  if (li) li.scrollIntoView({ block: 'center' }); else toast(`${linkLabel(key)} isn't in the shown cards (Done shows the latest 40)`);
}

/** A follow-up of a done or reviewed card: a To do card linked to it (the adder, prefilled). */
function followUp(key) {
  state.modalTab = 'board';
  const it = itemByKey(key);
  const p = activePhase(state.detail?.records);
  // The new card lands in the phase on screen: keep the original's phase when it's a real one.
  if (it?.phase && state.detail?.records?.phases?.some((x) => x.name === it.phase && !/\(archived\)/i.test(x.name)) && it.phase !== p?.name) state.phaseFilter = it.phase;
  openAdder('Ready', key);
}

/** The flowchart of every card linked with `key`: a tree whose branches are the follow-ups made
 *  from one card. Click a card to go to it. */
function openChain(key) {
  const pid = state.selected?.id;
  if (!pid) return;
  document.querySelector('dialog.chainView')?.remove();
  const COL = Object.fromEntries(COLUMNS);
  const node = (n, parent) => {
    const it = itemByKey(n.key);
    const id = n.key.split('#').pop();
    const title = it ? (it.title.startsWith(id) ? it.title.slice(id.length).trim() : it.title) : 'no longer in the plan';
    const st = it ? (COL[it.status] ?? it.status) : '';
    return `<li><div class="cnode st-${it?.status ?? 'gone'}${n.key === key ? ' here' : ''}">
        <button class="cgo" data-goto="${esc(n.key)}" title="${esc(it?.title ?? n.key)}"><span class="cid">${esc(isHashId(id) ? '' : id)}</span> <span>${esc(short(title, 70))}</span></button>
        <div class="small dim">${esc(st)}${n.also.length ? ` · also follows ${n.also.map((a) => esc(linkLabel(a))).join(', ')}` : ''}${parent && !state.selected.external ? ` <button class="small cun" data-unlink="${esc(n.key)}|${esc(parent)}" title="Remove the link to ${esc(linkLabel(parent))}">unlink</button>` : ''}</div>
      </div>${n.children.length ? `<ul>${n.children.map((c) => node(c, n.key)).join('')}</ul>` : ''}</li>`;
  };
  const dlg = document.createElement('dialog');
  dlg.className = 'chainView';
  const draw = () => {
    const forest = linkTree(state.links, pid, key);
    dlg.innerHTML = `<div class="row"><h3>Linked cards</h3><span class="dim small">earlier above, follow-ups below; a split is a branch</span><button class="icon" data-close title="Close (Esc)">✕</button></div>
      <div class="chart"><ul class="ctree">${forest.map((n) => node(n, null)).join('')}</ul></div>`;
  };
  draw();
  dlg.onclick = async (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) { dlg.close(); return; }
    const go = e.target.closest('[data-goto]');
    if (go) { dlg.close(); goToCard(go.dataset.goto); return; }
    const un = e.target.closest('[data-unlink]');
    if (un) {
      const [child, parent] = un.dataset.unlink.split('|');
      try { await guard(api.linkItems(pid, child, parent, true)); state.links = await api.getLinks(); draw(); renderModal(); } catch { /* guard showed it */ }
    }
  };
  dlg.onclose = () => dlg.remove();
  document.body.append(dlg);
  dlg.showModal();
}

// ---------- Squad (decision 0013) ----------

// A merged (done) ticket leaves its card to the plan line: the lead's merge puts it in Review.
const SQUAD_COLUMN = { planned: 'Queued', running: 'InProgress', review: 'Review', failed: 'Ready' };

/** The unanswered `hotswap ask` questions on a card of the open project (D36): the ones tied to it
 *  by the agent's item, and, for older ones with no item, the project's single running card. */
function questionsFor(item) {
  const pid = state.selected?.id;
  if (!pid || !state.questions.length) return [];
  const key = itemKey(item);
  return state.questions.filter((q) => {
    if (q.project_id !== pid) return false;
    if (q.item_id) return q.item_id === key;
    const running = (state.detail?.records?.items ?? []).filter((i) => consoleSpot(i) === 'running');
    return running.length === 1 && itemKey(running[0]) === key;
  });
}

/** Where an item sits in the console for the open project: 'running' (the active slot with a
 *  run), its place in line (0 = active slot not started, 1… = the queue), or null. */
function consoleSpot(item) {
  const ref = { project_id: state.selected?.id, item_id: itemKey(item) };
  const a = state.console.active;
  if (a && sameRef(a, ref)) return a.run ? 'running' : 0;
  if (state.console.also?.some((r) => sameRef(r, ref))) return 'running';
  const i = state.console.queue.findIndex((r) => sameRef(r, ref));
  return i < 0 ? null : i + 1;
}

/** A card the plan marks running (InProgress) that nothing is running: not in the console, no
 *  squad ticket, and no live agent in its project. An agent that exited or died without a handoff
 *  leaves it so (D40, D43); the card offers to go back to To do. Only once the sessions have loaded. */
function orphaned(item, ticket = null) {
  const card = state.selected;
  if (!card || card.external || ticket || item.status !== 'InProgress' || !state.sessionsLoaded) return false;
  return consoleSpot(item) == null && !liveHere(card.id);
}

function waitsFor(item) {
  return (state.modalWaits ?? []).filter(w => w.key === itemKey(item));
}

function waitNotice({ session: s }) {
  return `<div class="note"><span class="tag warn">${esc(sessionService(s))} · waiting on you</span>
    ${s.pane ? paneButton(s) : `<button class="small" data-wait-session="${esc(s.session_id)}">Open session</button>`}
    ${s.needs ? `<div>${esc(s.needs)}</div>` : ''}</div>`;
}

function waitCard(wait) {
  return `<li class="card squadcard">
    <div class="ch"><span class="hd">${esc(wait.session.name || wait.key || wait.session.agent)}</span></div>
    ${waitNotice(wait)}</li>`;
}

/** The kanban column an item shows in (D44). */
function columnOf(item, ticket = null) {
  const st = ticket && SQUAD_COLUMN[ticket.stage] ? SQUAD_COLUMN[ticket.stage] : item.status;
  if (st !== 'Done' && st !== 'Queued' && (questionsFor(item).length || waitsFor(item).length)) return 'Decisions';
  if (st === 'Done' || st === 'Review' || st === 'Queued') return st;
  const spot = consoleSpot(item);
  if (spot === 'running') return 'InProgress';
  if (spot != null) return 'Queued'; // waiting in line (also a sent-back run waiting for Start)
  return st === 'InProgress' ? 'InProgress' : 'Ready';
}
const SQUAD_TAG = { running: 'ok', review: 'warn', failed: 'warn', done: 'dim' };
const squadOf = (card) => (card && state.squad?.id === card.id && (state.squad.tickets.length || state.squad.events.length) ? state.squad : null);
/** The squad ticket working on a plan item (`plan/PLAN.md#D9c`, or just `D9c`), newest first. */
const ticketFor = (squad, item) => squad?.tickets.find((tk) => tk.item_id && (tk.item_id === itemKey(item) || tk.item_id === item.id || tk.item_id.endsWith(`#${item.id}`))) ?? null;

/** A ticket with no plan item, as a card of its own (not draggable: its stage is the worker's). */
function ticketCard(tk) {
  return `<li class="card squadcard st-${SQUAD_COLUMN[tk.stage] ?? 'Done'}" title="${esc(`${tk.title}\n${tk.branch ?? ''}`)}">
    <div class="ch"><span class="hd">${esc(tk.title)}</span></div>
    ${tk.last ? `<div class="rest">${esc(short(tk.last, 120))}</div>` : ''}
    <div class="squadtag"><span class="tag ${SQUAD_TAG[tk.stage] ?? ''}">${esc(tk.worker)} · ${esc(tk.stage)}</span> <span class="dim">${esc(tk.job)}</span></div>
  </li>`;
}

/** Live agents of the open project that no Running card stands for (D72): side tasks, a second
 *  agent on one item, an agent whose item is no longer `(doing)`. Panes the console started are
 *  matched exactly; each `(doing)` card with no console run or squad ticket, and each running
 *  squad ticket, accounts for one more session (they carry no pane link). The rest get a card. */
function strayAgents(squad, deploy) {
  const card = state.selected;
  if (!card || !state.sessionsLoaded) return [];
  const runs = [state.console.active, ...(state.console.also ?? []), ...(state.console.side_runs ?? [])].filter((r) => r?.run?.pane);
  const panes = new Set(runs.map((r) => r.run.pane));
  const rerun = runs.filter((r) => r.project_id === card.id).map((r) => r.item_id?.split('#')[1]).filter(Boolean);
  const name = card.name;
  const items = state.detail?.records?.items ?? [];
  const live = state.sessions.filter((s) => s.pane && ['busy', 'idle', 'blocked'].includes(s.status) && workingIn(s) === name &&
    !panes.has(s.pane.id) && !deploy?.finished?.includes(s.session_id) && !handedOff(s, items, rerun));
  const activeDeploy = deploySessionFor(deploy?.run, live);
  const loose = items.filter((i) => i.status === 'InProgress' && consoleSpot(i) == null && !ticketFor(squad, i)).length;
  const tickets = (squad?.tickets ?? []).filter((tk) => tk.stage === 'running').length;
  const strays = live.filter(s => s !== activeDeploy).slice(loose + tickets).filter(s => s.status !== 'blocked');
  return activeDeploy && activeDeploy.status !== 'blocked' ? [activeDeploy, ...strays] : strays;
}

// Track the launched pane. Other idle agents can outlive a failed deploy.
const deployRec = () => { try { return JSON.parse(localStorage.getItem('hotswap.deploys') || '{}'); } catch { return {}; } };
function saveDeploy(card, entry) {
  localStorage.setItem('hotswap.deploys', JSON.stringify({ ...deployRec(), [card.id]: entry }));
}

function deployState(card) {
  const entry = deployRec()[card?.id];
  if (!entry) return {};
  // Migrate the old pane/time record on its next update.
  const current = entry.finished ? entry : { run: entry, finished: [] };
  if (!state.sessionsLoaded) return current;
  const history = state.selected?.id === card.id ? state.detail?.history : undefined;
  const updated = updateDeploy(current, state.sessions, Date.now(), history, state.questions);
  if (updated !== current) saveDeploy(card, updated);
  return updated;
}
const deployRunning = card => !!deployState(card).run;

function deploySignature(deploy) {
  const session = deploySessionFor(deploy.run, state.sessions);
  return JSON.stringify([!!deploy.run, session?.session_id, session?.status, deploy.finished]);
}

/** Start an agent on Commit all or Deploy (D41); Deploy is tracked so its card shows it running. */
async function launchSkill(card, deploy) {
  const prefer = card.settings?.agent || startPick().agent;
  const inv = await guard(loadInventory(state.settings, true));
  const pick = await guard(readyAdmin(state.settings.hierarchy, { ...inv, ollamaModel: modelFor('ollama') }, prefer, api.ollamaReady));
  if (!pick) return toast('No enabled provider is ready for this task. Check the scheduler hierarchy and model server.');
  const { agent, model } = pick;
  const started = await guard(api.startSide({ project_id: card.id, agent, model: model || null, track: deploy, workflow: deploy ? 'deploy' : 'commit', mode: modeFor(agent), objective: deploy
    ? 'Deploy this project: commit any uncommitted work first, then follow the hotswap-deploy skill (if you do not have it, read {deploy_skill}).'
    : 'Commit all the uncommitted work in this project: follow the hotswap-commit-all skill (if you do not have it, read {commit_skill}). Do not push.' }));
  toast((pick.localFailed ? 'Ollama inference unavailable. ' : '') + (started.message ?? started));
  if (deploy) {
    const finished = deployState(card).finished ?? [];
    saveDeploy(card, { run: { pane: started.pane, item: started.item, at: Date.now() }, finished });
    renderModal();
  }
  setTimeout(pollSessions, 2500);
}

/** Start a diagram side task, persist its console row, and refresh the console immediately. */
async function startDiagramAgent(card, diagram, objective) {
  const agent = card.settings?.agent || startPick().agent || 'claude';
  const started = await api.startSide({
    project_id: card.id,
    agent,
    mode: modeFor(agent),
    objective,
    console_label: `Diagram · ${diagram.title || 'Untitled diagram'}`,
  });
  try {
    state.console = await api.getConsole();
    state.sideSig = sideRunSignature(state.console.side_runs, state.sessions);
    renderConsole();
  } catch { /* the agent started; the next poll will pick the console row up */ }
  setTimeout(pollSessions, 1200);
  return started?.message ?? started;
}

/** H11: a card marked "Deploy after complete" starts the project's Deploy once it is accepted.
 *  The mark is cleared first, so a failed or repeated accept never deploys twice. */
async function deployAfterAccept(projectId, itemKey) {
  const pref = state.itemPrefs?.[prefKey(projectId, itemKey)];
  if (!pref?.deploy_after) return;
  try {
    await api.setItemPref(projectId, itemKey, { ...pref, deploy_after: false });
    await loadItemPrefs();
    const card = state.cards.get(projectId);
    if (!card) return;
    if (deployRunning(card)) return toast(`${card.name} is already deploying`);
    toast(`Deploying ${card.name}: ${itemKey} was accepted`);
    await launchSkill(card, true);
  } catch (e) { toast(`Deploy after complete failed: ${e}`); }
}

function deployBtn(run) {
  // While deploying, the button opens the deploy's terminal and the X aborts it (G8).
  const main = `<button class="act${run ? ' running' : ''}" data-act="deploy" title="${run ? 'Deploying: click to open its terminal' : 'An agent commits the uncommitted work, then deploys the project the way its docs say, following the hotswap-deploy skill'}">${run ? '<span class="spin"></span>Deploying…' : 'Deploy'}</button>`;
  return run ? `${main}<button class="act" data-deploy-abort title="Abort the deploy and close its session">✕</button>` : main;
}

const deploySession = card => deploySessionFor(deployState(card).run, state.sessions);
function viewDeploy(card) {
  const s = deploySession(card);
  if (s) openSessionPane(s.session_id, s.pane.id); else toast('The deploy session is still starting');
}
async function abortDeploy(card) {
  const s = deploySession(card);
  if (!s) { toast('The deploy session is still starting'); return; }
  try {
    if (!(await confirmPaneClose(s.pane.id, () => deploySession(card)?.session_id === s.session_id))) return;
    const { run, finished } = deployState(card);
    if (run?.sessionId === s.session_id) saveDeploy(card, { run: null, finished: [...finished, s.session_id] });
    toast('Deploy aborted');
    if (state.modal) renderModal();
    setTimeout(pollSessions, 1000);
  } catch (err) { toast(String(err)); }
}

function strayCard(s, deploy) {
  const said = lastSaid(s);
  return `<li class="card squadcard st-InProgress" data-stray="${esc(s.session_id)}" ${deploy ? 'data-deploy' : ''} data-stray-pane="${esc(s.pane.id)}" title="A live agent with no plan card (a side task, or its card has moved on). Click to open its pane.">
    <div class="ch"><span class="hd">${deploy ? '<span class="spin"></span>Deploy' : esc(s.name || s.session_id.slice(0, 8))}</span></div>
    ${said ? `<div class="rest">${esc(short(String(said.text ?? ''), 120))}</div>` : ''}
    <div class="squadtag"><span class="tag ${s.status === 'blocked' ? 'warn' : 'ok'}">${esc(s.agent)} · ${esc(statusWord(s))}</span> <span class="dim">no plan card</span></div>
  </li>`;
}

async function loadSquad() {
  const card = state.selected;
  if (!card) { state.squad = null; return; }
  let v = null;
  try { v = await api.squad(card.id); } catch { v = null; }
  if (state.selected?.id !== card.id) return;
  const next = { id: card.id, tickets: v?.tickets ?? [], events: v?.events ?? [] };
  const key = JSON.stringify(next);
  if (state.squad?.key === key) return;
  const had = !!squadOf(card);
  state.squad = { ...next, key };
  if (had !== !!squadOf(card)) renderLeft(); else renderSquad();
  if (state.modal) renderModal();
}

/** The lead: the active run's live session when the active item is in this project. */
function squadLead(card) {
  const a = state.console.active;
  if (!a?.run || a.project_id !== card.id) return null;
  return runState(a)?.session ?? null;
}

const localTime = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toTimeString().slice(0, 5); };

/** Accept and merge / Send back / Discard for a ticket in review (or failed): in the Squad tab,
 *  and on its kanban card when opened, so a squad item is reviewed where it shows. */
function decideBox(tk, card) {
  return tk.stage === 'review' || tk.stage === 'failed' ? `<div class="tdecide" data-job="${esc(tk.job)}">
        <textarea rows="2" placeholder="Note (required to send back)" aria-label="Note for ${esc(tk.job)}">${esc(state.squadNotes?.[tk.job] ?? '')}</textarea>
        ${tk.stage === 'review' && tk.item_id && !card.external ? `<label class="small"><input type="checkbox" data-done checked> mark ${esc(tk.item_id.split('#').pop())} done in the plan</label>` : ''}
        <div class="row">
          ${tk.stage === 'review' && !card.external ? '<button class="primary" data-act="accept" title="Commit the worktree on its branch and merge it into the checkout (only if the checkout has no uncommitted changes)">Accept and merge</button>' : ''}
          <button data-act="back" title="Rerun the worker in the same worktree with your note">Send back</button>
          ${tk.worktree ? '<button data-act="clean" title="Delete its worktree and branch (the work is lost)">Discard</button>' : ''}
        </div></div>` : '';
}

function wireDecide(root, card) {
  root.querySelectorAll('.tdecide').forEach((box) => {
    const job = box.dataset.job;
    const note = box.querySelector('textarea');
    note.oninput = () => { (state.squadNotes ??= {})[job] = note.value; };
    box.querySelectorAll('button[data-act]').forEach((b) => {
      b.onclick = async () => {
        const action = b.dataset.act;
        if (action === 'back' && !note.value.trim()) { note.focus(); toast('Say what to change first'); return; }
        b.disabled = true;
        try {
          const msg = await api.squadDecide({ id: card.id, job, action, note: note.value, mark_done: !!box.querySelector('[data-done]')?.checked });
          if (state.squadNotes) delete state.squadNotes[job];
          toast(msg);
          await loadSquad();
          if (action === 'accept') {
            await loadDetail(); loadBoard();
            const tk = state.squad?.tickets.find((t) => t.job === job);
            if (tk?.item_id && box.querySelector('[data-done]')?.checked) deployAfterAccept(card.id, tk.item_id);
          }
        } catch (err) { toast(String(err)); b.disabled = false; }
      };
    });
  });
}

/** The Squad tab: tickets, the log as one thread, and a message box to the lead. */
function renderSquad(force = false) {
  withKept($('#leftSquad'), () => renderSquadNow(force));
}

function renderSquadNow(force) {
  const el = $('#leftSquad');
  const card = state.selected;
  const tab = $('#squadTab');
  const sq = squadOf(card);
  if (tab) {
    const live = sq?.tickets.filter((tk) => tk.stage === 'running').length ?? 0;
    const waiting = sq?.tickets.filter((tk) => tk.stage === 'review').length ?? 0;
    const failed = sq?.tickets.filter((tk) => tk.stage === 'failed').length ?? 0;
    tab.innerHTML = `Squad${live || waiting || failed ? ` <span class="n ${waiting || failed ? 'warn' : ''}">${live + waiting + failed}</span>` : ''}`;
  }
  if (!el || !card || el.hidden) return;
  if (!sq) { el.innerHTML = '<div class="dim small pad"><b>No squad on this project yet.</b><br>A squad splits several plan items between agents (Codex or Claude), each in its own git worktree; a lead merges the results for your review.<br><br>To start one: put two or more of this project\'s items in the console Queue, click them to select, pick a worker for each, then press <b>Start squad</b>. Needs a git repo with at least one commit; uncommitted changes are not copied into the worktrees.</div>'; return; }
  if (!force && el.dataset.key === sq.key) return;
  el.dataset.key = sq.key;
  const log = el.querySelector('.gfeed');
  const atEnd = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 4;
  const prevTop = log?.scrollTop ?? 0;
  const open = new Set([...el.querySelectorAll('details[open]')].map((d) => d.dataset.job));
  const draft = el.querySelector('textarea')?.value ?? state.squadDraft ?? '';
  const lead = squadLead(card);
  const ticket = (tk) => `<li><details data-job="${esc(tk.job)}" ${open.has(tk.job) ? 'open' : ''}>
      <summary><span class="tag ${SQUAD_TAG[tk.stage] ?? ''}">${esc(tk.stage)}</span> <b>${esc(tk.job)}</b> <span class="dim">${esc(tk.worker)}</span> ${esc(tk.title)}</summary>
      ${[tk.item_id && `<div class="dim">for ${esc(tk.item_id)}</div>`, tk.note && `<div>${esc(tk.note)}</div>`, tk.last && `<div class="dim">${esc(tk.last)}</div>`,
        tk.branch && `<div class="mono">${esc(tk.branch)}${tk.base ? ` from ${esc(tk.base.slice(0, 7))}` : ''}</div>`,
        tk.diffstat && `<pre class="mono">${esc(tk.diffstat)}</pre>`].filter(Boolean).join('') || '<div class="dim">No details yet</div>'}
      ${decideBox(tk, card)}</details></li>`;
  el.innerHTML = `<div class="squadview">
    ${sq.tickets.length ? `<ul class="gtickets">${sq.tickets.map(ticket).join('')}</ul>` : ''}
    <ol class="gfeed">${sq.events.map((e) => `<li class="k-${esc(e.kind)}${e.agent === 'you' ? ' you' : ''}" title="${esc(e.at)}">
      <span class="ts">${esc(localTime(e.at))}</span> <span class="who">&lt;${esc(e.agent)}&gt;</span>${e.job ? ` <span class="job">[${esc(e.job)}]</span>` : ''} ${esc(e.text)}</li>`).join('') || '<li class="dim">Nothing logged yet.</li>'}</ol>
    <form class="squadsay"><textarea rows="2" maxlength="4000" placeholder="Message the lead${lead ? ` (${esc(lead.name ?? lead.agent)})` : ''}…" aria-label="Message to the squad lead"></textarea>
      <button type="submit" class="primary">Send</button></form>
  </div>`;
  const nl = el.querySelector('.gfeed');
  nl.scrollTop = atEnd ? nl.scrollHeight : prevTop;
  wireDecide(el, card);
  const f = el.querySelector('form.squadsay');
  const ta = f.querySelector('textarea');
  ta.value = draft;
  ta.oninput = () => { state.squadDraft = ta.value; };
  ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); f.requestSubmit(); } };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) return;
    try {
      const via = await api.squadSay(card.id, text, lead?.session_id ?? null);
      ta.value = ''; state.squadDraft = '';
      toast(via ? `Sent to the lead (${via})` : 'Posted to the squad log (the lead reads it with squad inbox)');
      await loadSquad();
    } catch (err) { toast(String(err)); }
  };
}


function logList(r, card, limit) {
  const entries = (r?.log ?? []).slice(0, limit);
  if (!entries.length && card.last_handoff) {
    const h = card.last_handoff;
    return `<ul class="log"><li><div class="when">${esc(h.at.slice(0, 10))} · ${esc(h.actor)}</div><div>${esc(h.tried)}</div>
      ${h.outcome ? `<div class="body">→ ${esc(h.outcome)}</div>` : ''}${h.next ? `<div class="body">Next: ${esc(h.next)}</div>` : ''}</li></ul>`;
  }
  if (!entries.length) return '<div class="dim small">No log yet.</div>';
  return `<ul class="log">${entries.map((e) => `<li>
      <div class="when">${esc(e.date ?? '')}${e.has_handoff ? ' · handoff' : ''}</div>
      <div>${esc(e.title)}</div>
      <div class="body">${e.lines.slice(0, 3).map((l) => esc(short(l, 180))).join('<br>')}</div>
    </li>`).join('')}</ul>`;
}

// ---------- left panel ----------

function renderLeft() {
  const card = leftCard();
  const opening = !!card && !$('#layout').classList.contains('has-left');
  $('#layout').classList.toggle('has-left', !!card);
  board.setLeftInset(card ? size('left') : 0);
  const el = $('#left');
  // Just opened by a click on a cartridge it may now cover: let clicks through for a
  // double-click's time, so the second click still reaches the cartridge and opens it (D39).
  if (opening) {
    el.classList.add('passthru');
    clearTimeout(el._passthru);
    el._passthru = setTimeout(() => el.classList.remove('passthru'), 450);
  }
  if (!card) { el.innerHTML = ''; return; }
  const r = state.detail?.records;
  const all = r?.items ?? [];
  const p = activePhase(r);
  const doing = all.filter((i) => i.status === 'InProgress');
  const ready = all.filter((i) => i.status === 'Ready');
  const inPhase = p ? ready.filter((i) => i.phase === p.name) : [];
  const blocked = all.filter((i) => i.status === 'Blocked');
  const review = all.filter((i) => i.status === 'Review');
  const manual = card.next_source === 'manual' ? card.next_step : '';
  // The plan item the suggested next step came from, so it can be a full card.
  const nextItem = !manual && card.next_step ? all.find((i) => card.next_step.includes(i.title)) : null;
  const upNext = (inPhase.length ? inPhase : ready).filter((i) => i !== nextItem);
  const LIMIT = 4;
  const section = (title, list) => list.length
    ? `<h3>${title} <span class="n">${list.length}</span></h3>
       <ul class="items">${list.slice(0, LIMIT).map((i) => itemCard(i)).join('')}</ul>
       ${list.length > LIMIT ? `<button class="more" data-open>+${list.length - LIMIT} more on the board</button>` : ''}`
    : '';
  const log = r?.log[0];
  const nextCard = nextItem ? `<ul class="items">${itemCard(nextItem, { edit: true })}</ul>`
    : `<div class="card next ${card.next_step ? '' : 'none'}" id="nextShow" tabindex="0" title="Click to set your own (N)">
        <div class="ch"><span class="hd">${esc(card.next_step ?? 'No next step yet')}</span></div>
        <div class="rest">${manual ? 'Set in Hot Swap' : card.next_step ? 'From the plan' : 'Click to set one'}</div></div>`;

  el.innerHTML = `<div class="resizer" data-resize="left" title="Drag to resize · double-click to reset"></div>
  <div class="inner">
    ${titleRow(card, `${card.open_items + card.done_items ? '' : `<button class="icon" data-q-project title="Queue its next step (Q)">＋</button>`}
      <button class="icon" data-open title="Open board (Enter or double-click)">⤢</button>
      <button class="icon" id="leftClose" title="Close (Esc)">✕</button>`)}
    ${card.description ? `<div class="desc clamp" title="${esc(card.description)}">${esc(card.description)}</div>` : ''}
    ${gitTags(card)}
    <nav class="ltabs">
      <button data-ltab="agents" id="agentsTab" class="${state.leftTab === 'agents' ? 'on' : ''}">Agents</button>
      <button data-ltab="overview" class="${state.leftTab === 'overview' ? 'on' : ''}">Overview</button>
      <button data-ltab="squad" id="squadTab" class="${state.leftTab === 'squad' ? 'on' : ''}">Squad</button>
    </nav>
    <div id="leftOverview" ${state.leftTab === 'overview' ? '' : 'hidden'}>
      ${startBox(card, nextItem)}
      <h3>Now</h3>
      ${phaseBlock(r)}
      <h3>Next step</h3>
      ${nextCard}
      <form class="row" id="nextForm" hidden>
        <input type="text" id="nextInput" placeholder="One-line next step" value="${esc(manual)}" maxlength="300">
        <button type="submit">Set</button>
        ${manual ? '<button type="button" id="nextClear" title="Use the plan\'s suggestion again">Clear</button>' : ''}
      </form>
      ${!r ? '' : section('Running', doing) + section('Up next', upNext) + section('Blocked', blocked) + section('Review', review)}
      ${log ? `<h3>Latest log</h3><div class="oneline" title="${esc([log.title, ...log.lines].join('\n'))}"><span class="dim">${esc(log.date ?? '')}</span> ${esc(log.title)}</div>` : ''}
    </div>
    <div id="leftAgents" ${state.leftTab === 'agents' ? '' : 'hidden'}></div>
    <div id="leftSquad" ${state.leftTab === 'squad' ? '' : 'hidden'}></div>
  </div>`;

  const sb = $('#leftStart');
  if (sb) {
    const ta = sb.querySelector('textarea');
    ta.oninput = () => { state.leftDraft = { id: card.id, text: ta.value }; };
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sb.requestSubmit(); } };
    sb.querySelectorAll('select').forEach((s) => { s.onchange = (e) => { pickChanged($('#leftAgent'), $('#leftMode'), e); renderConsole(); }; });
    sb.onsubmit = (e) => { e.preventDefault(); startFromLeft(card, ta.value, nextItem, sb.querySelector('button')); };
  }
  $('#leftClose').onclick = () => board.select(null);
  $('#nextShow')?.addEventListener('click', () => editNext());
  el.querySelectorAll('[data-ltab]').forEach((b) => { b.onclick = () => { state.leftTab = b.dataset.ltab; renderLeft(); }; });
  $('#nextForm').onsubmit = async (e) => {
    e.preventDefault();
    await guard(api.setNextStep(card.id, $('#nextInput').value));
    await loadBoard();
    toast('Next step saved');
  };
  $('#nextClear')?.addEventListener('click', async () => {
    await guard(api.setNextStep(card.id, null));
    await loadBoard();
  });
  renderLeftAgents();
  renderSquad(true);
  if (state.squad?.id !== card.id) loadSquad();
}

/** The Start box at the top of the Overview tab, prefilled with the next step. */
function startBox(card, item) {
  const pick = selection(item && prefOf(item), card.settings, state.settings, startPick().agent);
  const text = state.leftDraft?.id === card.id ? state.leftDraft.text : (card.next_step ?? '');
  const busy = false; // runs go on side by side (D30)
  return `<form id="leftStart" class="startbox">
    <textarea rows="2" maxlength="4000" placeholder="What should the agent do in ${esc(card.name)}?" aria-label="Task for a new agent">${esc(text)}</textarea>
    <div class="row">
      <select id="leftAgent" class="small" aria-label="Agent">${agentOptions(pick.agent)}</select>
      <select id="leftMode" class="small" aria-label="Permissions"><option value="default" ${pick.mode === 'default' ? 'selected' : ''}>your defaults</option><option value="auto" ${pick.mode === 'auto' ? 'selected' : ''}>auto</option><option value=\"full\" ${pick.mode === 'full' ? 'selected' : ''}>full access</option></select>
      <button type="submit" class="primary" ${busy ? 'disabled' : ''} title="Put this in the active slot and start an agent on it (a run already going stays beside it)">Start ▸</button>
    </div>
  </form>`;
}

function editNext() {
  if (state.leftTab !== 'overview') { state.leftTab = 'overview'; renderLeft(); }
  const form = $('#nextForm');
  if (!form) return;
  form.hidden = false;
  const shown = $('#nextShow') ?? form.previousElementSibling;
  if (shown) shown.hidden = true;
  $('#nextInput').focus();
  $('#nextInput').select();
}

// ---------- kanban modal ----------

function openModal() {
  if (!state.selected) return;
  saveProjectView();
  state.modalQuery = '';
  state.modalMore = false;
  state.shellPanes = {}; // ask again: a shell you exited is gone, and its window may have moved
  state.modal = true;
  $('#modal').classList.add('open');
  mobileModal(true);
  $('#modal').setAttribute('aria-hidden', 'false');
  $('#tip').hidden = true;
  renderModal();
  refreshOpenPlan();
  notePage();
}

function closeModal() {
  saveProjectView();
  state.modal = false;
  state.msel = new Set();
  $('#modal').classList.remove('open');
  mobileModal(false);
  $('#modal').setAttribute('aria-hidden', 'true');
  $('#stage').focus();
  notePage();
  // Once it has slid away, empty it: its terminal views close (their tmux clients detach).
  setTimeout(() => { if (!state.modal) { $('#modal').innerHTML = ''; sweepTerms(); } }, 250);
}

function renderModal() {
  notePage();
  withKept($('#modal'), renderModalNow);
  const architect = $('#modal [data-architect]');
  if (architect) architect.onclick = () => openSupervisor({ project: state.selected });
  if (mobileOn()) decorateKanban($('#modal'));
}

/** One owner to-do. In the For you board it can be dragged between columns and carries its
 *  phase; in a phase board it stays in To do / Done as before. */
function ownerTask(t, { board = false } = {}) {
  const status = ownerStatus(t), done = status === 'done';
  const tag = !done && status !== 'todo' ? `<span class="tag owner-status">${esc(ownerStatusLabel(t))}</span>` : '';
  const phase = board && t.phase
    ? `<button type="button" class="small linkchip owner-phase" data-owner-phase="${esc(t.phase)}" title="Open ${esc(t.phase)}">${esc(short(t.phase, 28))}</button>`
    : (board ? '<span class="dim">Project</span>' : '');
  const item = t.item ? `<small class="dim">${esc(t.item)}</small>` : '';
  const meta = phase || tag || item ? `<small class="owner-meta">${phase}${tag}${item}</small>` : '';
  const color = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(t.color ?? '') ? t.color : null;
  const description = t.description ? `<div class="owner-desc">${esc(t.description)}</div>` : '';
  const tags = (t.tags ?? []).length ? `<div class="owner-tags">${t.tags.map((x) => `<span>#${esc(x)}</span>`).join('')}</div>` : '';
  return `<li class="owner-task${board ? ' owner-board-task' : ''}${color ? ' owner-colored' : ''}"${color ? ` style="--owner-color:${color}"` : ''} data-owner-row="${esc(t.id)}" data-owner-status="${esc(status)}"${board ? ' data-owner-drag="1"' : ''}><div>
      <input type="checkbox" data-owner="${esc(t.id)}" ${done ? 'checked' : ''} title="${done ? 'Untick to move it back to To do' : 'Tick when done: it moves to Done'}" aria-label="Done">
      <div class="owner-task-copy">${state.ownerEditing === t.id ? `<textarea class="cardedit" data-owner-edit rows="1">${esc(state.ownerDraft ?? t.title)}</textarea>` : ''}<span${state.ownerEditing === t.id ? ' hidden' : ''}>${esc(t.title)}${meta}</span>${description}${tags}</div>
    </div></li>`;
}

// Owner actions in a phase board have no plan status, drag handles or console controls.
function ownerRows(todos, showPhase) {
  const groups = new Map();
  for (const t of todos) {
    const key = showPhase ? t.phase : null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  return [...groups].map(([phase, tasks]) => `
    <li class="owner-divider">For you${phase ? ' · ' + esc(phase) : ''}</li>
    ${tasks.map((t) => ownerTask(t)).join('')}`).join('');
}

/** Move one of the owner's own to-dos between the For you board's columns. */
async function changeOwnerStatus(todo, status) {
  const card = state.selected;
  if (!card || !todo || !OWNER_STATUS_LABELS[status] || ownerStatus(todo) === status) return;
  if (card.external) { toast(`${card.name} is external: Hot Swap won't write to it`); return; }
  try {
    await api.setOwnerStatus(card.id, todo.id, status);
    toast(`${short(todo.title, 46)} → ${OWNER_STATUS_LABELS[status]}`);
    if (state.selected?.id === card.id) await loadDetail();
  } catch (err) { toast(String(err)); }
}

function renderModalNow() {
  const card = state.selected;
  const m = $('#modal');
  if (!card) { closeModal(); return; }
  const d = state.detail, r = d?.records;
  const all = r?.items ?? [];
  const p = activePhase(r);
  const archived = r?.archived ?? [];
  if (state.phaseFilter === 'archived' && !archived.length) state.phaseFilter = 'active';
  const filter = state.phaseFilter === 'active' && !p ? 'all' : state.phaseFilter;
  const ownerBoard = filter === OWNER_FILTER;
  state.modalWaits = projectWaits(card, state.sessions, state.console);
  const deploy = deployState(card);
  const deployAgent = deploySessionFor(deploy.run, state.sessions);
  state.modalDeploy = deploySignature(deploy);
  const squad = squadOf(card);
  // Decisions remain visible across phase filters. A missing or retired item
  // leaves its waiting session a standalone card instead of hiding the prompt.
  const mq = state.modalQuery;
  const owners = d?.owner_todos ?? [];
  const phases = r?.phases ?? [];
  const ownerHits = ownerColumns(owners, mq);
  const ownerMatches = ownerHits.flatMap((c) => c.items);
  // Searching looks across every phase; Decisions stay visible as always.
  const cs = search(all, (i) => cardText(i, itemKey(i), d?.history), mq, state.modalMore);
  const hs = search([...(d?.history ?? [])].reverse(), historyText, mq, state.modalMore);
  const hits = new Set(cs.hits);
  const shown = all.filter((i) => columnOf(i, ticketFor(squad, i)) === 'Decisions' || (mq ? hits.has(i) : filter === 'all' || i.phase === (filter === 'active' ? p.name : filter)));
  const live = state.modalTab === 'history' ? hs : ownerBoard ? { hits: ownerMatches, broad: false, canMore: false } : cs;
  const locked = card.external;
  const target = addTarget(r, filter, p);

  // Owner to-dos stay visible when the plan advances past a phase with no open cards.
  const visible = ownerBoard ? owners : ownerInPhase(owners, filter, p?.name ?? null, phases);
  const unlinked = state.modalWaits.filter(w => !w.key || !shown.some(i =>
    itemKey(i) === w.key && columnOf(i, ticketFor(squad, i)) === 'Decisions'));
  // H12: a question whose item matches no card (a short or retired id, or none with several runs
  // going) still needs its own Decisions card, or it only shows in the Waiting-on-you panel.
  const strayQs = state.questions.filter((q) => q.project_id === card.id && !all.some((i) => questionsFor(i).includes(q)));
  const col = ([status, label]) => {
    let list = shown.filter((i) => columnOf(i, ticketFor(squad, i)) === status);
    // Queued is in line order: the active slot first, then the queue.
    if (status === 'Queued') list.sort((a, b) => (consoleSpot(a) ?? 1e9) - (consoleSpot(b) ?? 1e9));
    const mine = visible.filter(t => status === (ownerStatus(t) === 'done' ? 'Done' : 'Ready'));
    const groupOwners = filter === 'all' || (filter === 'active' && mine.some(t => t.phase !== (p?.name ?? null)));
    // J5: agents no card stands for belong to no phase: Running shows them only under All phases (the console panel lists every live session).
    const strays = status === 'InProgress' && filter === 'all' ? strayAgents(squad, deploy) : [];
    const waiting = status === 'Decisions' ? unlinked : [];
    const asks = status === 'Decisions' ? strayQs : [];
    const total = list.length + strays.length + waiting.length + asks.length;
    // Done is in the order items were ticked (D29), newest first unless flipped; never by hand.
    if (status === 'Done') {
      const at = (i) => d?.done_at?.[itemKey(i)] ?? 0;
      list = list.map((i, n) => [i, n]).sort(([a, x], [b, y]) => at(b) - at(a) || y - x).map(([i]) => i).slice(0, 40);
      if (state.doneAsc) list.reverse();
    }
    // Done since the last real commit (D105): not yet committed or deployed.
    const since = d?.work_commit_at;
    const isFresh = (i) => status === 'Done' && since != null && (d?.done_at?.[itemKey(i)] ?? 0) > since;
    const canAdd = !locked && status === 'Ready' && target; // new cards start in To do (D42, D44)
    return `<div class="col drop" data-col="${status}">
      <h3>${label} <span class="n">${total + mine.length}</span>${status === 'Done' && total > 1 ? `<button class="small addcard" id="doneOrder" title="${state.doneAsc ? 'Oldest first: show newest first' : 'Newest first: show oldest first'} (by when each was ticked)">${state.doneAsc ? '↑' : '↓'}</button>` : ''}${canAdd ? `<button class="small addcard" data-add="${status}" title="New card in ${esc(label)}">＋</button>` : ''}</h3>
      ${state.adding === status && canAdd ? `<form class="adder">${cardIdentity() ? `<div class="small dim">Creating as ${esc(creatorLabel(cardIdentity()))}</div>` : ''}${state.addFollows ? `<div class="small follows">↳ follows ${esc(linkLabel(state.addFollows))} <button type="button" class="small" data-unfollow title="Make it a plain card">✕</button></div>` : ''}<input type="text" placeholder="Title. Then details, a sentence each…" title="New card in ${esc(short(target.phase ?? target.source, 40))}: the first sentence is its title, each further sentence a bullet" maxlength="300" autocomplete="off" aria-label="New card title"></form>` : ''}
      <ul class="items">${list.map((i) => itemCard(i, { ticket: ticketFor(squad, i), kanban: true, fresh: isFresh(i) })).join('')}${waiting.map(waitCard).join('')}${asks.map((q) => `<li class="card"><div class="ch"><span class="hd">${esc(q.actor)} asks</span></div>${questionForm(q, true)}</li>`).join('')}${strays.map(s => strayCard(s, s === deployAgent)).join('')}${(squad?.tickets ?? []).filter((tk) => !tk.item_id && !(status === 'InProgress' && filter !== 'all') && (SQUAD_COLUMN[tk.stage] ?? (tk.worktree ? 'Done' : null)) === status).map(ticketCard).join('')}${ownerRows(mine, groupOwners)}</ul>
      ${status === 'Done' && total > list.length ? `<div class="dim small">latest ${list.length} shown</div>` : ''}
    </div>`;
  };

  const ownerCol = ({ key, label, items }) => {
    const canAdd = !locked && key === 'todo';
    const phasePick = phases.length
      ? `<select class="small owner-phase-pick" aria-label="Phase for the new to-do">${phases.map((x) => `<option value="${esc(x.name)}"${x.name === p?.name ? ' selected' : ''}>${esc(short(x.name, 30))}</option>`).join('')}</select>`
      : `<span>${esc(r?.active_phase ?? 'the project')}</span>`;
    return `<div class="col drop owner-col" data-col="${key}" data-owner-col="${key}">
      <h3>${label} <span class="n">${items.length}</span>${canAdd ? '<button class="small addcard" data-owner-add title="New to-do for yourself">＋</button>' : ''}</h3>
      ${canAdd && state.ownerAdding ? `<form class="adder owner-adder">
        <div class="small dim">Adds to ${phasePick}</div>
        <input type="text" maxlength="1024" placeholder="A task only you can do…" value="${esc(state.ownerAddDraft ?? '')}" autocomplete="off" aria-label="New to-do title">
      </form>` : ''}
      <ul class="items">${items.map((t) => ownerTask(t, { board: true })).join('')}</ul>
    </div>`;
  };

  const elsewhere = filter === 'all' ? 0
    : all.length - (ownerBoard ? 0 : shown.length) + owners.length - (ownerBoard ? ownerMatches.length : visible.length);
  m.innerHTML = `
    <div class="mhead">
      ${titleRow(card)}
      <nav class="ltabs mtabs">
        <button data-mtab="board" class="${state.modalTab === 'board' ? 'on' : ''}">Board</button>
        <button data-mtab="documents" class="${state.modalTab === 'documents' ? 'on' : ''}" title="Markdown documents and agent files, to read and edit">Documents</button>
        <button data-mtab="diagrams" class="${state.modalTab === 'diagrams' ? 'on' : ''}" title="Mermaid charts and system block diagrams">Diagrams</button>
        <button data-mtab="history" class="${state.modalTab === 'history' ? 'on' : ''}">History</button>
        <button data-mtab="assets" class="${state.modalTab === 'assets' ? 'on' : ''}" title="Files and images attached to cards, for reference">Assets</button>
        <button data-mtab="agents" id="modalAgentsTab" class="${state.modalTab === 'agents' ? 'on' : ''}">Terminal</button>
        ${state.modalTab === 'board' || state.modalTab === 'history' ? `<input type="search" id="mSearch" class="msearch" placeholder="Search cards and history" value="${esc(mq)}" autocomplete="off" aria-label="Search cards and history">${mq && live.broad ? `<span class="msearchnote small dim" title="Nothing or little matched every word, so cards with any of them are shown, best first">${live.hits.length ? 'any word' : 'no matches'}</span>` : ''}${mq && live.canMore ? '<button type="button" class="small" id="mMore" title="Also show cards that match only some of the words">More results</button>' : ''}` : ''}
        ${!card.case && !card.is_group && !card.id.startsWith('tour:') ? '<button type="button" data-architect>Architect</button>' : ''}
        ${card.settings?.commit_button ? '<button class="act" data-act="commit" title="An agent commits all the uncommitted work, following the hotswap-commit-all skill (never pushes)">Commit all</button>' : ''}${card.settings?.deploy_button ? deployBtn(deploy.run) : ''}${locked ? '' : '<button class="act" data-qall title="Queue every To do item, then a lightweight agent orders them so tasks do not step on each other: what must run in sequence and what can run in parallel">Add all to queue</button>'}
      </nav>
      <button class="icon" id="mClose" title="Close (Esc)">✕</button>
    </div>
    ${state.modalTab === 'board' && (phases.length || archived.length || owners.length) ? phaseTabs(phases, p, filter, elsewhere, locked, archived.length, owners) : ''}
    ${locked ? '<div class="banner">External project: read-only here. Items can still go to the console.</div>' : ''}
    ${d?.owner_error ? `<div class="banner">Could not load owner tasks · ${esc(d.owner_error)}</div>` : ''}
    ${state.modalTab === 'board' ? `<div class="mbody">
      ${!r ? '<div class="notice">Loading…</div>'
        : filter === 'archived' ? archivedView(r, locked)
        : ownerBoard ? ''
        : all.length ? ''
        : `<div class="notice">No checklist found in this project.
            ${locked ? '' : `<div class="row"><select id="setupAgent" class="small" aria-label="Agent">${agentOptions(startPick().agent)}</select>
              <button class="primary" id="setupPlan" title="Start an agent that looks at what's in the project and writes plan/PLAN.md in Hot Swap's format. It runs alongside the active item, without a Review.">Set up a plan ▸</button></div>`}
            <div class="dim small">Or write <code>plan/PLAN.md</code> yourself: phases as <code>##</code> headings, items as <code>- [ ]</code> lines (HotSwap/docs/plan-template.md).</div></div>`}
      ${r && filter !== 'archived' ? (ownerBoard
        ? `<div class="kanban ownerboard">${ownerHits.map(ownerCol).join('')}</div>`
        : (all.length || owners.length || unlinked.length ? `<div class="kanban">${COLUMNS.map(col).join('')}</div>` : '')) : ''}
    </div>` : state.modalTab === 'agents' ? '<div id="modalAgents"></div>' : state.modalTab === 'assets' ? '<div id="modalAssets" class="massets"></div>' : state.modalTab === 'diagrams' ? '<div id="modalDiagrams" class="mdiagrams"></div>' : state.modalTab === 'documents' ? '<div id="modalDocs" class="mdocs"></div>' : `<div class="mhist">
      <section>
        <h3>Plan log ${r?.log_source ? `<span class="dim">${esc(r.log_source)}</span>` : ''}</h3>
        ${logList(r, card, 30)}
      </section>
      <section>
        <h3>Hot Swap notes <button class="more" id="noteToggle">${state.noteOpen ? 'cancel' : '+ note'}</button></h3>
        <form class="hist" id="histForm" ${state.noteOpen ? '' : 'hidden'}>
          <textarea id="hTried" placeholder="What was tried or changed" required></textarea>
          <input type="text" id="hOutcome" placeholder="Outcome (e.g. failed: iOS blocked the first tap)">
          <input type="text" id="hNext" placeholder="Next">
          <div class="row">
            <select id="hActor"><option>me</option><option>claude</option><option>codex</option><option>squad</option></select>
            <button type="submit">Log</button>
          </div>
        </form>
        ${d?.history.length ? `<ul class="log">${hs.hits.map((h) => {
          const failed = /^(fail|didn.?t|broke|no luck)/i.test(h.outcome);
          const hl = state.histFocus && h.item_id && (h.item_id === state.histFocus || h.item_id.endsWith(`#${state.histFocus.split('#').pop()}`)); // D115
          return `<li${hl ? ' class="histhl"' : ''}><div class="when">${esc(h.at.replace('T', ' ').slice(0, 16))} · ${esc(h.actor)} ${concernTag(h.concerns)}</div><div>${esc(h.tried)}</div>
            ${h.outcome ? `<div class="out ${failed ? 'failed' : ''}">→ ${esc(h.outcome)}</div>` : ''}${h.next ? `<div class="body">Next: ${esc(h.next)}</div>` : ''}${h.item_id && !locked && itemByKey(h.item_id) ? `<div class="histlink"><button class="small linkchip" data-chain="${esc(h.item_id)}" title="Show its card">${esc(linkLabel(h.item_id))}</button> <button class="small followup" data-follow="${esc(h.item_id)}" title="New To do card that follows this one: its run starts with this card's work as context">↳ Follow up…</button></div>` : ''}</li>`;
        }).join('')}</ul>` : '<div class="dim small">None yet.</div>'}
      </section>
      <section>
        ${card.description ? `<div class="desc">${esc(card.description)}</div>` : ''}
        ${gitTags(card)}
        <h3>Now</h3>${phaseBlock(r)}
        ${r?.decisions.length ? `<h3>Decisions <span class="n">${r.decisions.length}</span></h3>
          <ul class="plain small">${r.decisions.map((x) => `<li>${esc(x.title)}${x.status ? ` <span class="dim">· ${esc(x.status)}</span>` : ''}</li>`).join('')}</ul>` : ''}
        <h3>Project</h3>
        <div class="row">
          <button id="mHide">${card.hidden ? 'Unhide' : 'Hide from the board'}</button>
          <label class="small" title="External = not yours: Hot Swap does not write to it, and agents started here follow its own conventions"><input type="checkbox" id="mExt" ${card.external ? 'checked' : ''}> external</label>
        </div>
      </section>
    </div>`}`;

  renderModalAgents();
  if (state.modalTab === 'assets') mountAssets($('#modalAssets'), card, all.map((i) => ({ key: itemKey(i), title: `${i.id} ${i.title}` })), { toast, guard });
  if (state.modalTab === 'documents') mountDocs($('#modalDocs'), card, { api, toast });
  if (state.modalTab === 'diagrams') mountDiagrams($('#modalDiagrams'), card, {
    api, toast, guard,
    updateWithAgent: (diagram) => startDiagramAgent(card, diagram, agentBrief(diagram)),
    createFromProject: (diagram) => startDiagramAgent(card, diagram, projectImportBrief(diagram)),
    onSaved: () => loadDetail(true),
  });
  if (state.focusKey && !state.adding && !state.editing) m.querySelector(`li[data-key="${CSS.escape(state.focusKey)}"]`)?.focus();
  wireCardEdit(m);
  syncSelection(m, card, locked);
  wireDecide(m, card);
  wireQuestions(m);
  // No plan yet (D31): an agent surveys the project and writes one (the skill's "Setting up a plan").
  // It runs beside the active slot (one active run doesn't block it), so pick any agent.
  $('#setupPlan')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      toast(await guard(api.startSide({ project_id: card.id, agent: $('#setupAgent').value, mode: modeFor($('#setupAgent').value), objective: 'Set up a Hot Swap plan: survey what exists, then write plan/PLAN.md as a checklist Hot Swap can read: `## Phase …` headings, items as `- [ ] A1 title` lines (one letter per phase), an `Active phase:` line. Format: {template}' })));
      setTimeout(pollSessions, 2500);
    } catch { /* guard showed it */ }
    e.target.disabled = false;
  });
  // Commit all / Deploy (D41, off by default per project): start an agent on the matching skill.
  // Deploy commits the uncommitted work first (D55), so its objective names both skills.
  m.querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = async () => {
      const deploy = b.dataset.act === 'deploy';
      if (deploy && deployRunning(card)) return viewDeploy(card);
      if (deploy && !confirm(`Commit the uncommitted work and deploy ${card.name}?`)) return;
      b.disabled = true;
      try { await launchSkill(card, deploy); } catch { /* guard showed it */ }
      finally { if (!deploy || !deployRunning(card)) b.disabled = false; }
    };
  });
  m.querySelectorAll('[data-deploy-abort]').forEach((b) => { b.onclick = () => abortDeploy(card); });
  // Right-click the running deploy's card: view its terminal or abort it (G8).
  m.querySelectorAll('li[data-deploy]').forEach((li) => {
    li.oncontextmenu = (e) => {
      e.preventDefault();
      openMenu('Deploy', [['view', 'View terminal'], ['abort', 'Abort deploy']], e.clientX, e.clientY, (cmd) => (cmd === 'abort' ? abortDeploy(card) : viewDeploy(card)));
    };
  });
  m.querySelectorAll('[data-qall]').forEach((b) => { b.onclick = async () => { b.disabled = true; try { await queueAllOrdered(card); } finally { b.disabled = false; } }; });
  m.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => openAdder(b.dataset.add); });
  $('#doneOrder')?.addEventListener('click', () => {
    state.doneAsc = !state.doneAsc;
    localStorage.setItem('hotswap.doneAsc', state.doneAsc ? '1' : '');
    renderModal();
  });
  // Right-click (or the menu key) on a card: move or delete it;
  // anywhere in a column: a new card there.
  if (!locked) m.querySelectorAll('.col[data-col]:not([data-owner-col])').forEach((c) => {
    c.oncontextmenu = (e) => {
      const li = e.target.closest('li[data-key]');
      const item = li && itemByKey(li.dataset.key);
      const entries = [];
      // D123: right-click inside a multi-selection acts on the whole group.
      if (item && state.msel.size > 1 && state.msel.has(li.dataset.key)) {
        e.preventDefault();
        openMenu(`${state.msel.size} cards`, [['g:Ready', 'Move to To do'], ['g:Queued', 'Queue them'], ['g:Done', 'Mark done'], ['g:delete', 'Delete cards'], ['g:clear', 'Clear selection']], e.clientX, e.clientY, (cmd) => groupCmd(cmd.slice(2)));
        return;
      }
      if (item) phases.filter((x) => x.source === item.source && x.name !== item.phase).forEach((x) => entries.push([`phase:${x.name}`, `Move to ${short(x.name, 40)}`]));
      if (item && ['Ready', 'Blocked'].includes(item.status)) entries.push(item.status === 'Blocked' ? ['unblock', 'Unblock'] : ['block', 'Mark blocked']);
      // D86: edit the card's text in place (To do and Queued only).
      if (item && canRename(item)) entries.push(['edit', 'Edit text']);
      if (item && reviewDraggable(item)) entries.push(['return-review', 'Back to To do…']);
      if (item) entries.push(['pref', prefOf(item) ? 'Description & agent…' : 'Add description & agent…']);
      if (item && mobileOn()) entries.unshift(...mobileCardEntries(item, columnOf(item, ticketFor(squad, item))));
      if (item) entries.push(['attribution', 'Card attribution…'], ['delete', 'Delete card']);
      if (target && c.dataset.col === 'Ready') entries.push(['newcard', 'New card here']);
      if (!entries.length) return;
      e.preventDefault();
      const head = item ? short(item.title, 40) : COLUMNS.find(([v]) => v === c.dataset.col)[1];
      const r = li?.getBoundingClientRect();
      const x = e.clientX || r?.left || 0, y = e.clientY || r?.bottom || 0;
      openMenu(head, entries, x, y, (cmd) => {
        if (cmd === 'newcard') openAdder(c.dataset.col);
        else if (cmd === 'delete') confirmDelete(item, x, y);
        else if (cmd === 'pref') editItemPref(item);
        else if (cmd === 'attribution') editCardAttribution(item);
        else if (cmd === 'edit') editCard(itemKey(item));
        else if (cmd === 'return-review') openItemReview(item, true);
        else if (cmd.startsWith('m:')) mobileCardCmd(cmd.slice(2), item);
        else if (cmd === 'block') changeStatus(item, 'Blocked');
        else if (cmd === 'unblock') changeStatus(item, 'Ready');
        else moveToPhase(item, cmd.slice(6));
      });
    };
  });
  const adder = m.querySelector('form.adder:not(.owner-adder)');
  if (adder) {
    const input = adder.querySelector('input');
    input.value = state.addDraft ?? '';
    input.focus();
    input.oninput = () => { state.addDraft = input.value; };
    // D114: Tab saves the title and goes on to the description/agent/model dialog.
    input.onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeAdder(); }
      else if (e.key === 'Tab' && !e.shiftKey && input.value.trim()) { e.preventDefault(); addCard(state.adding, input.value, target, all, true); }
    };
    adder.onsubmit = (e) => { e.preventDefault(); addCard(state.adding, input.value, target, all); };
    adder.querySelector('[data-unfollow]')?.addEventListener('click', () => { state.addFollows = null; renderModal(); });
  }
  m.querySelectorAll('[data-owner-add]').forEach((b) => {
    b.onclick = () => { state.ownerAdding = true; state.ownerAddDraft = ''; renderModal(); };
  });
  const ownerAdder = m.querySelector('form.owner-adder');
  if (ownerAdder) {
    const input = ownerAdder.querySelector('input');
    input.focus();
    input.oninput = () => { state.ownerAddDraft = input.value; };
    input.onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); state.ownerAdding = false; state.ownerAddDraft = ''; renderModal(); }
    };
    ownerAdder.onsubmit = async (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      input.disabled = true;
      try {
        const phase = ownerAdder.querySelector('select')?.value || null;
        const msg = await api.addOwnerTodo(card.id, title, phase);
        state.ownerAdding = false;
        state.ownerAddDraft = '';
        toast(msg);
        if (state.selected?.id === card.id) await loadDetail();
      } catch (err) { toast(String(err)); input.disabled = false; }
    };
  }
  m.querySelectorAll('[data-owner]').forEach(box => {
    box.onchange = async () => {
      box.disabled = true;
      try {
        await api.setOwnerDone(card.id, box.dataset.owner, box.checked);
        toast(box.checked ? 'To-do moved to Done (untick it there to bring it back)' : 'To-do back in To do');
        if (state.selected?.id === card.id) await loadDetail();
      } catch (e) {
        box.checked = !box.checked;
        toast(String(e));
      } finally { box.disabled = false; }
    };
  });
  // G9: "For you" to-dos edit (double-click, or right-click) and delete like other cards.
  const ownerTodo = (id) => (state.detail?.owner_todos ?? []).find(t => t.id === id);
  m.querySelectorAll('li[data-owner-row]').forEach(li => {
    const id = li.dataset.ownerRow;
    li.ondblclick = (e) => { if (!e.target.closest('input,textarea,button') && !locked) { state.ownerEditing = id; state.ownerDraft = null; renderModal(); } };
    li.oncontextmenu = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (locked) { toast(`${card.name} is external: Hot Swap won't write to it`); return; }
      const t = ownerTodo(id); if (!t) return;
      const here = ownerStatus(t);
      const entries = [
        ...OWNER_COLUMNS.filter(([key]) => key !== here).map(([key, label]) => [`status:${key}`, `Move to ${label}`]),
        ['edit', 'Edit text'], ['delete', 'Delete to-do'],
      ];
      openMenu(short(t.title, 40), entries, e.clientX, e.clientY, async (cmd) => {
        if (cmd.startsWith('status:')) { await changeOwnerStatus(t, cmd.slice(7)); return; }
        if (cmd === 'edit') { state.ownerEditing = id; state.ownerDraft = null; renderModal(); return; }
        const projectId = card.id, run = async (c) => {
          if (c !== 'confirm-delete' || state.selected?.id !== projectId) return;
          try { await api.removeOwnerTodo(projectId, id); toast('To-do deleted'); await loadDetail(); } catch (err) { toast(String(err)); }
        };
        openMenu(short(t.title, 40), [['confirm-delete', 'Click again to delete']], e.clientX, e.clientY, run);
        setTimeout(() => { if ($('#ctxmenu')._run === run) closeContext(); }, 4000);
      });
    };
  });
  m.querySelectorAll('[data-owner-phase]').forEach((b) => {
    b.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();
      const name = b.dataset.ownerPhase;
      state.phaseFilter = phases.some((x) => x.name === name) ? name : 'archived';
      state.ownerAdding = false;
      saveProjectView(); renderModal();
    };
  });
  const ownerBox = m.querySelector('textarea[data-owner-edit]');
  if (ownerBox) {
    const id = state.ownerEditing;
    const fit = () => { ownerBox.style.height = 'auto'; ownerBox.style.height = `${ownerBox.scrollHeight}px`; };
    fit(); ownerBox.focus(); ownerBox.setSelectionRange(ownerBox.value.length, ownerBox.value.length);
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true;
      const text = ownerBox.value.replace(/\s+/g, ' ').trim(), before = ownerTodo(id)?.title;
      state.ownerEditing = null; state.ownerDraft = null;
      try { if (save && text && text !== before) { await api.setOwnerTitle(card.id, id, text); await loadDetail(); return; } } catch (e) { toast(String(e)); }
      renderModal();
    };
    ownerBox.oninput = () => { state.ownerDraft = ownerBox.value; fit(); };
    ownerBox.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
    };
    ownerBox.onblur = () => { if (ownerBox.isConnected) finish(true); };
  }
  $('#mClose').onclick = closeModal;
  const ms = $('#mSearch');
  if (ms) ms.oninput = () => {
    state.modalQuery = ms.value;
    state.modalMore = false;
    renderModal();
    const n = $('#mSearch'); // the window was redrawn: keep typing in the new box
    if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
  };
  $('#mMore')?.addEventListener('click', () => { state.modalMore = true; renderModal(); });
  m.querySelectorAll('[data-mtab]').forEach((b) => { b.onclick = () => { state.modalTab = b.dataset.mtab; saveProjectView(); renderModal(); }; });
  m.querySelectorAll('[data-pf]').forEach((b) => { b.onclick = () => { state.phaseFilter = b.dataset.pf; if (b.dataset.pf !== OWNER_FILTER) state.ownerAdding = false; saveProjectView(); renderModal(); }; });
  // Right-click a phase tab to set it active, edit it, archive it or delete it.
  if (!locked) m.querySelectorAll('.ptab[data-phase]').forEach((b) => {
    const x = phases.find((ph) => ph.name === b.dataset.phase && ph.source === b.dataset.source);
    if (!x) return;
    b.oncontextmenu = (e) => {
      e.preventDefault();
      const r = b.getBoundingClientRect();
      const entries = [];
      if (x !== p) entries.push(['active', 'Set as active phase']);
      entries.push(['rename', 'Rename…'], ['add', 'Add phase after…']);
      if (x.open === 0 && x.done) entries.push(['remove', 'Archive phase']);
      entries.push(['delete', 'Delete phase…']);
      openMenu(short(x.name, 40), entries, e.clientX || r.left, e.clientY || r.bottom, async (cmd) => {
        if (cmd === 'rename' || cmd === 'add') { state.phaseEdit = { mode: cmd, phase: x.name, source: x.source }; renderModal(); return; }
        if (cmd === 'delete') { confirmPhaseDeletion(card, d, x); return; }
        if (cmd === 'remove') {
          const how = await guard(api.editPhase('remove', { project_id: card.id, source: x.source, phase: x.name }));
          if (state.phaseFilter === x.name) state.phaseFilter = 'active';
          toast(how === 'archived' ? `Archived ${short(x.name, 40)}: hidden here, kept in the plan` : `Removed ${short(x.name, 40)}`);
          await loadDetail();
          return;
        }
        await guard(api.setActivePhase({ project_id: card.id, source: x.source, phase: x.name }));
        if (state.phaseFilter === x.name) state.phaseFilter = 'active';
        toast(x.open || !x.done ? `${short(x.name, 40)} is the active phase` : `${short(x.name, 40)} is complete: the next phase with open cards is active`);
        await loadDetail();
        loadBoard();
      });
    };
  });
  m.querySelectorAll('[data-delete-phase]').forEach((b) => {
    b.onclick = () => {
      const phase = archived.find(x => x.name === b.dataset.deletePhase && x.source === b.dataset.source);
      if (phase) confirmPhaseDeletion(card, d, phase);
    };
  });
  m.querySelectorAll('[data-restore]').forEach((b) => {
    b.onclick = async () => {
      const name = b.dataset.restore.replace(/\s*\(archived\)\s*$/i, '');
      await guard(api.editPhase('rename', { project_id: card.id, source: b.dataset.source, phase: b.dataset.restore, name }));
      state.phaseFilter = name;
      toast(`Restored ${short(name, 40)}`);
      await loadDetail();
    };
  });
  if ($('#addPhase')) $('#addPhase').onclick = () => {
    const last = phases[phases.length - 1];
    state.phaseEdit = { mode: 'add', phase: last.name, source: last.source };
    renderModal();
  };
  const pedit = m.querySelector('form.pedit');
  if (pedit && state.phaseEdit) {
    const ed = state.phaseEdit;
    const input = pedit.querySelector('input');
    input.focus();
    input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      state.phaseEdit = null;
      if (!save || !name || (ed.mode === 'rename' && name === ed.phase)) { renderModal(); return; }
      try {
        await api.editPhase(ed.mode, { project_id: card.id, source: ed.source, phase: ed.phase, name });
        if (ed.mode === 'add' || state.phaseFilter === ed.phase) state.phaseFilter = name;
        toast(ed.mode === 'add' ? `Added ${short(name, 40)}` : `Renamed to ${short(name, 40)}`);
      } catch (err) { toast(String(err)); }
      await loadDetail();
    };
    pedit.onsubmit = (e) => { e.preventDefault(); finish(true); };
    input.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } };
    input.onblur = () => finish(true);
  }
  if ($('#noteToggle')) $('#noteToggle').onclick = () => { state.noteOpen = !state.noteOpen; renderModal(); if (state.noteOpen) $('#hTried').focus(); };
  if ($('#mHide')) $('#mHide').onclick = () => toggleHidden(card);
  if ($('#mExt')) $('#mExt').onchange = async (e) => {
    await guard(api.setExternal(card.id, e.target.checked));
    await loadBoard();
  };
  if ($('#histForm')) $('#histForm').onsubmit = async (e) => {
    e.preventDefault();
    await guard(api.addHistory({
      actor: $('#hActor').value, project_id: card.id, item_id: null,
      tried: $('#hTried').value, outcome: $('#hOutcome').value, next: $('#hNext').value, link: null,
    }));
    state.noteOpen = false;
    await loadBoard();
    await loadDetail();
    toast('Logged');
  };
}

function confirmPhaseDeletion(project, detail, phase) {
  const { records, owner_todos: todos } = detail;
  if (detail.owner_error) { toast(detail.owner_error); return; }
  const items = [...records.items, ...records.archived_items];
  const cards = items.filter(i => i.phase === phase.name && i.source === phase.source);
  const sharedName = [...records.phases, ...records.archived].some(p => p.name === phase.name && p.source !== phase.source);
  const owners = todos.filter(t => {
    const linked = t.item && items.find(i => itemKey(i) === t.item);
    return linked ? cards.includes(linked) : !sharedName && t.phase === phase.name;
  });
  const count = cards.length + owners.length;
  const label = `${count} card${count === 1 ? '' : 's'}`;
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg';
  dlg.innerHTML = `<form method="dialog">
    <h3>Delete ${esc(phase.name)}?</h3>
    ${count ? `<label><input type="radio" name="cards" value="keep" checked> Keep ${label} and move to another phase</label>
      <label><input type="radio" name="cards" value="delete"> Permanently delete ${label}</label>` : ''}
    <div class="row"><button value="cancel" autofocus>Cancel</button><button value="delete">Delete phase</button></div>
    </form>`;
  document.body.append(dlg);
  const submit = dlg.querySelector('button[value="delete"]');
  dlg.onchange = () => {
    submit.textContent = dlg.querySelector('input:checked')?.value === 'delete' ? 'Delete phase and cards' : 'Delete phase';
  };
  dlg.onclose = async () => {
    const keepCards = dlg.querySelector('input:checked')?.value !== 'delete';
    const confirmed = dlg.returnValue === 'delete';
    dlg.remove();
    if (!confirmed || state.selected?.id !== project.id) return;
    try {
      const destination = await api.editPhase('delete', {
        project_id: project.id, source: phase.source, phase: phase.name,
        deletion: { keep_cards: keepCards, cards: cards.map(i => i.id), owner_todos: owners.map(t => t.id) },
      });
      if (state.selected?.id === project.id) {
        if (state.phaseFilter === phase.name || state.phaseFilter === 'archived') {
          state.phaseFilter = keepCards && destination ? destination : 'active';
        }
        await loadDetail();
      }
      loadBoard();
      toast(keepCards && count && destination ? `Moved ${label} to ${destination}` : `Deleted ${phase.name}`);
    } catch (err) {
      toast(String(err));
      if (state.selected?.id === project.id) await loadDetail();
    }
  };
  dlg.showModal();
}

// ---------- Reviewing a card in Review (a squad item the lead merged) ----------
// Double-click it in the kanban: the active slot shows it for review until decided or closed;
// whatever is in the active slot stays there underneath.

function openItemReview(item, returnToTodo = false) {
  const card = state.selected;
  if (!card) return;
  if (card.external) { toast(`${card.name} is external: Hot Swap won't write to it`); return; }
  const rv = state.reviewItem = { project_id: card.id, key: itemKey(item), item, note: '', snap: undefined, returnToTodo };
  drawItemReview(rv);
  // Its run as it was at its handoff (F7); the dialog redraws once it's in.
  api.itemReview(card.id, rv.key)
    .then((s) => { rv.snap = s; }, () => { rv.snap = null; })
    .finally(() => { if (state.reviewItem === rv) drawItemReview(rv); });
}

// D131: a review (or a question) opens in a centred dialog, not in the console's slot: room for
// the handoff, the code delta, preset replies and a direct line to the agent.
function reviewDialog() {
  let dlg = $('#reviewDlg');
  if (dlg) return dlg;
  dlg = document.createElement('dialog');
  dlg.id = 'reviewDlg';
  dlg.className = 'reviewView';
  dlg.addEventListener('close', () => { state.reviewItem = null; });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  return dlg;
}

function drawItemReview(rv) {
  const dlg = reviewDialog();
  const keep = dlg.open ? dlg.querySelector('.rvbody')?.scrollTop : 0;
  dlg.innerHTML = itemReviewSlot(rv);
  wireItemReview(rv);
  if (!dlg.open) dlg.showModal();
  const body = dlg.querySelector('.rvbody');
  if (body && keep) body.scrollTop = keep;
  if (!rv.focused) { rv.focused = true; $('#irNote')?.focus(); }
}

function closeItemReview() {
  state.reviewItem = null;
  $('#reviewDlg')?.close();
}

/** Preset replies: one click puts the words in the note (added to what is there). */
const REVIEW_PRESETS = ['Add or update tests for this', 'Run the build and the tests, and show the output', 'Smaller change: keep only what the card asked for', 'Explain what changed and why', 'Also update the docs and plan'];
const QUESTION_PRESETS = ['Yes, go ahead', 'No', 'Your call, pick the simplest', 'Skip it and move on'];

/** Direct line to an agent working now: goes to its session, not the queue. */
function liveLine(to, id = 'rvLive') {
  return to ? `<div class="rvlive"><div class="slotlabel">MESSAGE ${esc(to.agent)} NOW · skips the queue</div>
    <div class="row"><input type="text" id="${id}" placeholder="Quick feedback to the running agent…" autocomplete="off" maxlength="4000"><button type="button" id="${id}Send">Send now</button></div></div>` : '';
}

function wireLiveLine(to, id = 'rvLive') {
  const input = $(`#${id}`);
  const btn = $(`#${id}Send`);
  if (!input || !to) return;
  const send = async () => {
    const text = input.value.trim();
    if (!text) return;
    btn.disabled = true;
    try {
      const r = await api.sendMessage(to.session_id, text, to.agent || null);
      input.value = '';
      toast(r?.via === 'tmux' ? `Sent to ${to.agent}` : 'Saved for the agent (no live pane to type into)');
    } catch (err) { toast(String(err)); }
    btn.disabled = false;
  };
  btn.onclick = send;
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } };
}

function diffHtml(text) {
  return text.split('\n').map((l) => `<span class="${l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') ? 'dh' : l.startsWith('+') ? 'da' : l.startsWith('-') ? 'dd' : l.startsWith('@@') ? 'dk' : ''}">${esc(l)}\n</span>`).join('');
}

/** A question in the dialog: its text, preset answers, the answer box, and a direct line. */
function openQuestionDialog(qid) {
  const q = state.questions.find((x) => x.id === qid);
  if (!q) return;
  const dlg = reviewDialog();
  const to = liveHere(q.project_id);
  dlg.innerHTML = `<div class="rvhead"><div class="slotlabel">DECISION · ${esc(nameOf(q.project_id))}</div><button type="button" id="rvClose" aria-label="Close" title="Close">✕</button></div>
    <div class="rvbody">
      <div class="dim small">${esc(q.actor)} · ${since(q.at)}</div>
      ${questionForm(q, true, true)}
      <div class="rvpresets">${QUESTION_PRESETS.map((t) => `<button type="button" class="small" data-preset="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      ${liveLine(to)}
    </div>`;
  wireQuestions(dlg, undefined, () => dlg.close());
  const input = dlg.querySelector('form.question input');
  dlg.querySelectorAll('[data-preset]').forEach((b) => { b.onclick = () => { input.value = b.dataset.preset; input.dispatchEvent(new Event('input')); input.focus(); }; });
  $('#rvClose').onclick = () => dlg.close();
  wireLiveLine(to);
  if (!dlg.open) dlg.showModal();
  input.focus();
}

/** Who a send-back goes to: the active run's agent in this project (a squad's lead), else an
 *  agent working there now. None: the item is queued with the note for the next Start. */
function reviewTarget(projectId) {
  const a = state.console.active;
  const lead = a?.run && a.project_id === projectId ? runState(a)?.session : null;
  return lead ?? liveHere(projectId);
}

function itemReviewSlot(rv) {
  const { item } = rv;
  const here = state.selected?.id === rv.project_id;
  const tk = here ? state.squad?.tickets.find((t) => t.item_id && (t.item_id === rv.key || t.item_id.endsWith(`#${item.id}`))) : null;
  const hist = here ? (state.detail?.history ?? []).filter((h) => h.item_id === rv.key || h.item_id?.endsWith(`#${item.id}`)).slice(-3) : [];
  // Nothing in Hot Swap's history (it's per machine: work done elsewhere, or by a squad whose
  // ticket is gone): fall back to the newest plan log entry whose heading names the item.
  const idRe = new RegExp(`(^|[^A-Za-z0-9])${item.id.replace(/[^A-Za-z0-9]/g, '')}([^A-Za-z0-9]|$)`);
  const snap = rv.snap;
  const logged = here && !tk && !hist.length && !snap && !isHashId(item.id) ? (state.detail?.records?.log ?? []).find((e) => idRe.test(e.title)) : null;
  const to = reviewTarget(rv.project_id);
  const base = snap?.review?.base ?? null;
  return `<div class="rvhead"><div><div class="slotlabel">REVIEW · ${esc(nameOf(rv.project_id))}</div><div class="rvtitle">${esc(itemLabel(item))}</div></div><button type="button" id="irX" aria-label="Close" title="Close">✕</button></div>
    <div class="review rvbody">
      ${tk ? `<div class="small"><span class="tag">${esc(tk.worker)}</span> ${esc(tk.job)}${tk.note ? ` · ${esc(tk.note)}` : ''}</div>${tk.last ? `<div class="handoff md dim">${inlineMd(short(tk.last, 400))}</div>` : ''}` : ''}
      ${concernBanner(concernsOf(state.detail?.history, here ? rv.key : null))}
      ${snap ? `<div class="dim small">As of its handoff, ${esc(hhmmOrDate(snap.at))}</div>${reviewDetails(snap.review, ' at handoff', [])}`
        : snap === undefined ? '<div class="dim small">Loading…</div>'
        : hist.map((h) => `<div class="handoff md"><div>${inlineMd(h.tried)}</div>${h.outcome ? `<div class="out">→ ${inlineMd(h.outcome)}</div>` : ''}${h.next ? `<div class="dim">Next: ${inlineMd(h.next)}</div>` : ''}</div>`).join('')}
      ${logged ? `<div class="handoff md"><div class="dim small">From ${esc(state.detail.records.log_source ?? 'the plan log')}${logged.date ? ` · ${esc(logged.date)}` : ''}: ${esc(logged.title)}</div>${logged.lines.slice(0, 4).map((l) => `<div>${inlineMd(l)}</div>`).join('')}</div>` : ''}
      ${!tk && !hist.length && !logged && snap === null ? '<div class="dim small">Nothing logged for this item.</div>' : ''}
      <details id="irDiff" data-base="${esc(base ?? '')}"><summary class="small">Code changes${base ? ' since the run started' : ' (uncommitted)'}</summary><pre class="diff mono" id="irDiffOut">${rv.diff === undefined ? 'Loading…' : rv.diff ? diffHtml(rv.diff) : 'No changes.'}</pre></details>
      <div class="rvpresets">${REVIEW_PRESETS.map((t) => `<button type="button" class="small" data-preset="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <textarea id="irNote" rows="4" aria-label="Review note" placeholder="${rv.returnToTodo ? 'Note for the next run (optional)' : 'Note (required to send back)'}">${esc(rv.note)}</textarea>
      <div class="row">
        ${rv.returnToTodo ? '' : `<button id="irAccept" class="primary" title="Mark ${esc(item.id)} done in the plan and commit that line">Accept</button>
        <button id="irBack" title="${toLead(rv) ? `Send the note to the squad lead (${esc(to.name ?? to.agent)})` : 'Back to the front of the queue with the note: the agent picks it up next (D45)'}">Send back${toLead(rv) ? ` to ${esc(to.agent)}` : ''}</button>`}
        <button id="irTodo" class="${rv.returnToTodo ? 'primary' : ''}" title="Save the note for the next run and leave the card in To do">Back to To do</button>
        <button id="irClose">Close</button>
      </div>
      ${liveLine(to)}
    </div>`;
}

/** Whether a review's send-back goes to a running squad's lead rather than the queue. */
const toLead = (rv) => !!state.console.active?.squad && state.console.active.project_id === rv.project_id && !!state.console.active.run;

async function returnReview(projectId, key, note, button) {
  const buttons = [...button.parentElement.querySelectorAll('button')].filter((b) => !b.disabled);
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const msg = await guard(api.returnReview(projectId, key, note));
    closeItemReview();
    if (sameRef(state.console.active, { project_id: projectId, item_id: key })) resetReview();
    state.console = await api.getConsole();
    promoteRun();
    renderConsole();
    toast(msg);
    await loadDetail();
    loadBoard();
  } catch {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

function wireItemReview(rv) {
  const note = $('#irNote');
  note.oninput = () => { rv.note = note.value; };
  $('#irClose').onclick = closeItemReview;
  $('#irX').onclick = closeItemReview;
  document.querySelectorAll('#reviewDlg [data-preset]').forEach((b) => {
    b.onclick = () => { note.value = note.value.trim() ? `${note.value.trim()}\n${b.dataset.preset}` : b.dataset.preset; rv.note = note.value; note.focus(); };
  });
  const dd = $('#irDiff');
  dd.ontoggle = async () => {
    if (!dd.open || rv.diff !== undefined) return;
    try { rv.diff = await api.reviewDiff(rv.project_id, dd.dataset.base || null); } catch (err) { rv.diff = `Could not read the diff: ${err}`; }
    const out = $('#irDiffOut');
    if (out) out.innerHTML = rv.diff ? diffHtml(rv.diff) : 'No changes.';
  };
  wireLiveLine(reviewTarget(rv.project_id));
  const decide = async (accept, btn) => {
    if (!accept && !note.value.trim()) { note.focus(); toast('Say what to change first'); return; }
    // A squad's item goes back to its lead; any other goes to the front of the queue with the
    // note, and starts now if nothing is running (D45).
    const to = !accept && toLead(rv) ? reviewTarget(rv.project_id) : null;
    btn.disabled = true;
    try {
      const held = state.console.active?.item_id === rv.key && state.console.active.project_id === rv.project_id;
      toast(await guard(api.reviewItem({ project_id: rv.project_id, source: rv.item.source, item_id: rv.item.id, line: rv.item.line, accept, note: note.value, session_id: to?.session_id ?? null })));
      state.console = await api.getConsole(); // the core frees the active slot if it held this item
      if (accept && held && !state.console.active) { state.undoAccept = true; state.acceptedAt = Date.now(); }
      if (!state.console.active && !(!accept && !to)) promoteRun();
      if (!accept && !to) {
        const ref = { project_id: rv.project_id, item_id: rv.key, label: itemLabel(rv.item), feedback: note.value.trim() };
        state.console.queue = state.console.queue.filter((r) => !sameRef(r, ref));
        state.console.queue.unshift(ref);
        await saveConsole();
        setTimeout(pollSessions, 0);
      }
      closeItemReview();
      renderConsole();
      await loadDetail();
      loadBoard();
      if (accept) deployAfterAccept(rv.project_id, rv.key);
    } catch { btn.disabled = false; }
  };
  $('#irAccept')?.addEventListener('click', (e) => decide(true, e.target));
  $('#irBack')?.addEventListener('click', (e) => decide(false, e.target));
  $('#irTodo').onclick = (e) => returnReview(rv.project_id, rv.key, note.value, e.currentTarget);
}

// ---------- Run together (D5, D32) ----------
// Select two or more queue rows (click to toggle) and the active slot becomes the squad form:
// the selected items in the order picked (the first is the primary objective), a worker each,
// the base commit every worktree starts from (and what it won't include, D4), then one lead.

/** The selected queue refs still in the queue, in pick order. */
function queueSel() {
  state.qsel = (state.qsel ?? []).filter((r) => state.console.queue.some((q) => sameRef(q, r)));
  return state.qsel;
}

function toggleQueueSel(ref) {
  const sel = queueSel();
  state.qsel = sel.some((r) => sameRef(r, ref)) ? sel.filter((r) => !sameRef(r, ref)) : [...sel, ref];
  renderConsole();
}

/** Why the selection can't run as one squad, or null. */
function togetherProblem(sel) {
  if (sel.some((r) => !r.item_id || r.squad)) return 'Only plan items can run together: deselect the project steps.';
  if (new Set(sel.map((r) => r.project_id)).size > 1) return 'A squad works in one project: select items from the same one.';
  return null;
}

/** The base commit for the selection's project, read once per project. */
function togetherBase(project) {
  if (state.qbase?.project === project) return state.qbase.base;
  state.qbase = { project, base: undefined };
  api.base(project).catch(() => null).then((base) => {
    if (state.qbase?.project === project) { state.qbase.base = base; renderConsole(); }
  });
  return undefined;
}

function togetherSlot(sel) {
  const problem = togetherProblem(sel);
  const b = problem ? null : togetherBase(sel[0].project_id);
  const n = b?.uncommitted_total ?? 0;
  const pick = startPick();
  const busy = false;
  const workers = (state.qworkers ??= {});
  const row = (r, at) => `<li class="on"><span class="ord">${at + 1}</span>
      <span class="t" title="${esc(r.label)}">${esc(r.label)}</span>
      <select class="small" data-tw="${esc(r.item_id)}" aria-label="Worker"><option value="codex" ${(workers[r.item_id] ?? 'codex') === 'codex' ? 'selected' : ''}>Codex</option><option value="claude" ${workers[r.item_id] === 'claude' ? 'selected' : ''}>Claude</option></select></li>`;
  return `<div class="slotlabel">RUN AS SQUAD · ${esc(nameOf(sel[0].project_id))}</div>
    <div class="together">
    <ul class="tlist">${sel.map(row).join('')}</ul>
    ${problem ? `<div class="small warn">${esc(problem)}</div>` : `<div class="tbase small">${b === undefined ? '<span class="dim">Reading git…</span>'
      : !b ? '<span class="warn">Not a git checkout with a commit: workers need worktrees, so a squad can\'t run here.</span>'
      : `Worktrees start at <span class="mono">${esc(b.branch ?? 'detached')} @ ${esc(b.short)}</span> <span class="dim">${esc(short(b.subject, 70))} · ${esc(b.date)}</span>
        ${n ? `<details><summary class="warn">⚠ ${n} uncommitted file${n === 1 ? '' : 's'} won't be in them</summary><ul class="plain mono">${b.uncommitted.map((l) => `<li>${esc(l)}</li>`).join('')}${n > b.uncommitted.length ? `<li class="dim">+${n - b.uncommitted.length} more</li>` : ''}</ul></details>` : ''}`}</div>`}
    ${busy ? '<div class="small warn">A run is active: finish or send it back first.</div>' : ''}
    <div class="row">
      <span class="small dim">Lead</span>
      <select id="tgAgent" class="small" aria-label="Lead agent"><option value="claude" ${pick.agent === 'claude' ? 'selected' : ''}>Claude</option><option value="codex" ${pick.agent === 'codex' ? 'selected' : ''}>Codex</option></select>
      <select id="tgMode" class="small" aria-label="Lead permissions"><option value="default" ${pick.mode === 'default' ? 'selected' : ''}>your defaults</option><option value="auto" ${pick.mode === 'auto' ? 'selected' : ''}>auto</option><option value="full" ${pick.mode === 'full' ? 'selected' : ''}>full access</option></select>
    </div>
    <div class="row">
      <button id="tgStart" class="primary" ${!problem && b && !busy ? '' : 'disabled'} title="Hand these items to a squad lead, each with its own worker and worktree">Start squad (${sel.length}) ▸</button>
      <button id="tgCancel">Cancel</button>
    </div>
  </div>`;
}

function wireTogether(sel) {
  const a = $('#active');
  a.querySelectorAll('[data-tw]').forEach((s) => { s.onchange = () => { state.qworkers[s.dataset.tw] = s.value; }; });
  $('#tgCancel').onclick = () => { state.qsel = []; renderConsole(); };
  [$('#tgAgent'), $('#tgMode')].forEach((s) => { s.onchange = (e) => pickChanged($('#tgAgent'), $('#tgMode'), e); });
  $('#tgStart').onclick = async (e) => {
    const batch = { items: sel.map((r) => ({ item_id: r.item_id, label: r.label, worker: state.qworkers[r.item_id] ?? 'codex' })), base: state.qbase?.base?.head ?? null };
    const ref = { project_id: sel[0].project_id, item_id: sel[0].item_id, label: `Squad: ${sel[0].label}${sel.length > 1 ? ` (+${sel.length - 1})` : ''}`, squad: batch };
    state.console.queue = state.console.queue.filter((q) => !sel.some((r) => sameRef(q, r)));
    park();
    state.console.active = ref;
    state.qsel = [];
    state.offer = null;
    resetReview();
    e.target.disabled = true;
    try {
      const { offer } = await startActive($('#tgAgent').value, $('#tgMode').value);
      if (offer) toast(`${offer.agent} is already running in ${nameOf(ref.project_id)}: choose in the console`);
    } catch { e.target.disabled = false; }
  };
}

/** "Phase 2.5: UI cleanup" → { num: '2.5', label: 'UI cleanup' }; a name without a number is all label. */
function phaseParts(name) {
  const m = name.match(/^(?:phase|milestone|stage|step)?\s*(\d+(?:\.\d+)?)\s*[:.\-–—]?\s*(.*)$/i);
  return m ? { num: m[1], label: m[2] } : { num: '', label: name };
}

/** The phase picker: one tab per phase (the active one marked ●) and All. Click to view a
 *  phase; drop a card on a tab to move it there (D13). */
function phaseTabs(phases, active, filter, elsewhere, locked, archived = 0, owners = []) {
  const ed = state.phaseEdit;
  const input = (value, label) => `<form class="ptab pedit"><input type="text" value="${esc(value)}" maxlength="120" size="${Math.max(14, value.length + 2)}" autocomplete="off" aria-label="${label}" placeholder="Phase name"></form>`;
  const tab = (x) => {
    if (ed?.mode === 'rename' && ed.phase === x.name && ed.source === x.source) return input(x.name, 'Phase name');
    const after = ed?.mode === 'add' && ed.phase === x.name && ed.source === x.source ? input('', 'New phase name') : '';
    return plainTab(x) + after;
  };
  const plainTab = (x) => {
    const { num, label } = phaseParts(x.name);
    const value = x === active ? 'active' : x.name;
    const on = filter === value || (filter === x.name);
    return `<button class="ptab drop ${on ? 'on' : ''}" data-pf="${esc(value)}" data-phase="${esc(x.name)}" data-source="${esc(x.source)}" title="${esc(x.name)}${x.done_when ? `\nDone when: ${esc(x.done_when)}` : ''}">
      ${x === active ? '<span class="cur">●</span>' : ''}${num ? `<span class="num">${esc(num)}</span>` : ''}<span class="lbl">${esc(short(label, 28))}</span><span class="n">${x.open + owners.filter(t => !t.done && t.phase === x.name).length}</span></button>`;
  };
  const last = phases[phases.length - 1];
  const plus = locked || !last ? '' : `<button class="ptab" id="addPhase" title="New phase">＋</button>`;
  const openOwners = ownerOpenCount(owners);
  return `<nav class="phasetabs" aria-label="Phases"><button class="ptab owner-tab ${filter === OWNER_FILTER ? 'on' : ''}" data-pf="${OWNER_FILTER}" title="Every task for you, across phases">For you${openOwners ? ` <span class="n">${openOwners}</span>` : ''}</button>${phases.map(tab).join('')}${plus}
    <button class="ptab ${filter === 'all' ? 'on' : ''}" data-pf="all" title="Every phase">All${elsewhere ? ` <span class="n">+${elsewhere}</span>` : ''}</button>${archived ? `
    <button class="ptab ${filter === 'archived' ? 'on' : ''}" data-pf="archived" title="Phases archived once all their cards were done">Archived <span class="n">${archived}</span></button>` : ''}</nav>`;
}

/** The Archived tab (D34): each archived phase with its cards, read-only, and Restore. */
function archivedView(r, locked) {
  return `<div class="archived">${r.archived.map((x) => {
    const cards = r.archived_items.filter((i) => i.phase === x.name && i.source === x.source);
    return `<section><h3>${esc(x.name.replace(/\s*\(archived\)\s*$/i, ''))} <span class="n">${cards.length}</span>
      ${locked ? '' : `<button class="small" data-restore="${esc(x.name)}" data-source="${esc(x.source)}">Restore</button>
      <button class="small" data-delete-phase="${esc(x.name)}" data-source="${esc(x.source)}">Delete phase…</button>`}</h3>
      <ul class="plain small">${cards.map((i) => `<li><span class="dim">${esc(isHashId(i.id) ? '' : i.id)}</span> ${esc(i.title.replace(/^\S+\s+/, (m) => (m.trim() === i.id ? '' : m)))}</li>`).join('')}</ul></section>`;
  }).join('')}</div>`;
}

/** Where a new card goes: the phase on screen (the active one under "All phases"), in its file. */
function addTarget(r, filter, p) {
  if (!r?.items.length) return null;
  const phases = r.phases ?? [];
  const name = filter === 'all' || filter === 'active' ? (p ?? phases[phases.length - 1])?.name : filter;
  const phase = phases.find((x) => x.name === name);
  if (phase) return { phase: phase.name, source: phase.source };
  const last = [...r.items].reverse().find((i) => !i.phase); // a checklist without phases
  return last ? { phase: null, source: last.source } : null;
}

function openAdder(status, follows = null) { state.adding = status; state.addDraft = ''; state.addFollows = follows; renderModal(); }
function closeAdder() { if (!state.adding) return; state.adding = null; state.addDraft = ''; state.addFollows = null; renderModal(); }

async function addCard(status, title, target, all, thenDetails = false) {
  const card = state.selected;
  title = title.trim();
  if (!card || !target || !title) return;
  const expect = all.filter((i) => i.source === target.source && (i.phase ?? null) === target.phase).length;
  let item;
  try {
    const follows = status === 'Ready' ? state.addFollows : null;
    item = await api.addItem({ project_id: card.id, source: target.source, phase: target.phase, title, status, expect_items: expect, follows, creator: cardIdentity() });
    state.adding = null; state.addDraft = ''; state.addFollows = null;
    state.focusKey = itemKey(item);
    toast(`Added ${short(item.title, 50)}  (${item.source})`);
  } catch (err) { toast(String(err)); await loadDetail(); return; }
  await loadDetail();
  loadBoard();
  if (thenDetails) { const made = itemByKey(itemKey(item)); if (made) editItemPref(made); }
}

async function changeStatus(item, status) {
  const card = state.selected;
  if (!card || !item || item.status === status) return;
  if (card.external) { toast(`${card.name} is external: Hot Swap won't write to it`); return; }
  await guard(api.setItemStatus({
    project_id: card.id, source: item.source, item_id: item.id, line: item.line, status, note: null, reopened: item.status === 'Done',
  }));
  const label = { Blocked: 'blocked', Ready: 'To do' }[status] ?? COLUMNS.find(([v]) => v === status)?.[1] ?? status;
  toast(`${short(item.title, 50)} → ${label}  (${item.source})`);
  await loadDetail();
  loadBoard();
}

async function moveToPhase(item, phase) {
  const card = state.selected;
  if (!card || !item || item.phase === phase) return;
  const moved = await guard(api.moveItem({ project_id: card.id, source: item.source, item_id: item.id, line: item.line, to_phase: phase }));
  // The view stays where it is: in a one-phase view the card leaves it.
  if (state.phaseFilter === 'all') state.focusKey = itemKey(moved);
  toast(`${item.id}${moved.id !== item.id ? ` → ${moved.id}` : ''}: ${short(phase, 40)}  (${item.source})`);
  if (moved.id !== item.id) { state.console = await api.getConsole(); await loadItemPrefs(); renderConsole(); }
  await loadDetail();
  loadBoard();
}

function confirmDelete(item, x, y) {
  if (state.selected?.external) { toast(`${state.selected.name} is external: Hot Swap won't write to it`); return; }
  const projectId = state.selected?.id;
  const run = (cmd) => { if (cmd === 'confirm-delete' && state.selected?.id === projectId) deleteCard(item); };
  openMenu(short(item.title, 40), [['confirm-delete', 'Click again to delete']], x, y, run);
  setTimeout(() => { if ($('#ctxmenu')._run === run) closeContext(); }, 4000);
}

async function deleteCard(item) {
  const card = state.selected;
  if (!card || !item) return;
  if (card.external) { toast(`${card.name} is external: Hot Swap won't write to it`); return; }
  await guard(api.removeItem({ project_id: card.id, source: item.source, item_id: item.id, line: item.line }));
  const ref = { project_id: card.id, item_id: itemKey(item) };
  const queue = state.console.queue.filter((r) => !sameRef(r, ref));
  const queueChanged = queue.length !== state.console.queue.length;
  if (queueChanged) state.console.queue = queue;
  if (state.focusKey === itemKey(item)) state.focusKey = null;
  toast(`Deleted ${item.id}`);
  await loadDetail();
  loadBoard();
  if (queueChanged) await saveConsole();
}

// ---------- multi-select (D123) ----------

/** Replace the selection, repaint the cards and the action bar. */
function setSel(next) {
  state.msel = next;
  const m = $('#modal');
  syncSelection(m, state.selected, !!state.selected?.external);
}

/** After each render: forget another project's picks, wire the box once, paint, show the bar. */
function syncSelection(m, card, locked) {
  if (state.mselProject !== card.id) { state.msel = new Set(); state.mselProject = card.id; }
  mountMultiSelect(m, { get: () => state.msel, set: setSel, enabled: () => state.modal && state.modalTab === 'board' });
  state.msel = paintSelection(m, state.msel);
  m.querySelector('.msbar')?.remove();
  const n = state.msel.size;
  if (!n) return;
  const bar = document.createElement('div');
  bar.className = 'msbar';
  bar.innerHTML = `<span>${n} selected</span>${locked ? '' : `<button class="small" data-g="Ready">To do</button><button class="small" data-g="Queued">Queue</button><button class="small" data-g="Done">Done</button><button class="small" data-g="delete">Delete</button>`}<button class="small" data-g="clear" title="Esc">Clear</button>`;
  bar.onclick = (e) => { const b = e.target.closest('[data-g]'); if (b) groupCmd(b.dataset.g); };
  m.appendChild(bar);
}

/** Do one thing to every selected card, in on-screen order. `cmd` is a column, delete or clear. */
async function groupCmd(cmd) {
  if (cmd === 'clear') { setSel(new Set()); return; }
  const card = state.selected;
  if (!card) return;
  if (card.external) { toast(`${card.name} is external: Hot Swap won't write to it`); return; }
  if (AGENT_COLUMNS.includes(cmd)) { toast(cmd === 'Review' ? 'Review is where an agent\'s handoff puts a card' : 'Running is where Start puts a card'); return; }
  const keys = inOrder(state.msel, cardKeys($('#modal')));
  const projectId = card.id;
  if (cmd === 'delete') {
    if (!keys.length || !confirm(`Delete ${keys.length} card${keys.length === 1 ? '' : 's'} from ${card.name}?`)) return;
    for (const k of keys) {
      if (state.selected?.id !== projectId) break;
      const it = itemByKey(k);
      if (it && consoleSpot(it) !== 'running') await deleteCard(it); // it may be a running card's line: leave those
    }
    setSel(new Set());
    return;
  }
  let skipped = 0;
  for (const k of keys) {
    if (state.selected?.id !== projectId) break;
    const it = itemByKey(k); // re-read: each move reloads the plan
    if (!it) continue;
    if (it.status === 'Review' || (cmd === 'Queued' && it.status === 'Done') || consoleSpot(it) === 'running' || columnOf(it, ticketFor(squadOf(state.selected), it)) === cmd) { skipped++; continue; }
    await toColumn(it, cmd);
  }
  if (skipped) toast(`${skipped} card${skipped === 1 ? '' : 's'} left where ${skipped === 1 ? 'it is' : 'they are'} (running, in Review, or already there)`);
  setSel(new Set());
}

/** Move a card to a kanban column (D44), by drag (onto the column, or next to `target`) or
 *  the [ ] keys. To do: out of the queue, back to a plain open item. Queued: into the console
 *  queue, at the target's place. Done: ticked, out of the queue. Running and Review: only an
 *  agent puts a card there. */
async function toColumn(item, col, { target = null, after = false } = {}) {
  const card = state.selected;
  if (!card || !item) return;
  if (col === 'Ready' && item.status === 'Review') {
    if (reviewDraggable(item)) openItemReview(item, true);
    return;
  }
  // A done card can be taken back to Review (D19); the review box then sends it back with a note.
  if (col === 'Review' && item.status === 'Done') { await changeStatus(item, 'Review'); return; }
  if (AGENT_COLUMNS.includes(col)) { toast(col === 'Review' ? 'Review is where an agent\'s handoff puts a card' : col === 'Decisions' ? 'Decisions shows agents waiting for your input' : 'Running is where Start puts a card'); return; }
  const ref = makeRef(card, item);
  const spot = consoleSpot(item);
  const dequeue = () => {
    const before = state.console.queue.length;
    state.console.queue = state.console.queue.filter((r) => !sameRef(r, ref));
    let changed = state.console.queue.length !== before;
    if (spot === 0) { state.console.active = null; changed = true; } // docked but never started
    return changed;
  };
  if (col === 'Queued') {
    if (spot === 'running') { toast('It\'s running: finish or send it back first'); return; }
    const at = target ? state.console.queue.findIndex((r) => sameRef(r, makeRef(card, target))) : -1;
    if (spot != null) dequeue();
    const index = at < 0 ? state.console.queue.length : Math.min(at + (after ? 1 : 0), state.console.queue.length);
    state.console.queue.splice(index, 0, ref);
    await saveConsole();
    renderConsole();
    if (item.status === 'InProgress' || item.status === 'Blocked') await changeStatus(item, 'Ready');
    else renderModal();
    toast(`Queued: ${short(item.title, 60)}`);
    return;
  }
  if (spot === 'running') { toast('It\'s running: finish or send it back first'); return; }
  if (dequeue()) { await saveConsole(); renderConsole(); }
  const status = col === 'Done' ? 'Done' : 'Ready';
  if (target && target.source === item.source && columnOf(target) === col) await reorderCard(item, target, after, status);
  else if (item.status !== status) await changeStatus(item, status);
  else renderModal();
}

/** Drop a card above or below another (D23): `after` is in file order (Done lists newest first).
 *  A drop in another column also sets that status; next to a card of another phase, it joins it. */
async function reorderCard(item, target, after, col) {
  const card = state.selected;
  if (!card || !item || itemKey(item) === itemKey(target)) return;
  const status = col !== item.status ? col : null;
  const moved = await guard(api.reorderItem({ project_id: card.id, source: item.source, item_id: item.id, line: item.line, target_id: target.id, target_line: target.line, after, status }));
  state.focusKey = itemKey(moved);
  if (moved.id !== item.id) { toast(`${item.id} → ${moved.id}: ${short(moved.phase ?? '', 40)}`); state.console = await api.getConsole(); await loadItemPrefs(); renderConsole(); }
  await loadDetail();
  loadBoard();
}

/** A running card opens its exact pane. Only cards without a pane link
 *  fall back to the project Terminal tab. */
function openRunningTerminal(item) {
  const a = [state.console.active, ...state.console.also].find(r => sameRef(r, { project_id: state.selected?.id, item_id: itemKey(item) }));
  const pane = a?.run?.pane;
  if (pane) {
    const session = state.sessions.find(s => s.pane?.id === pane);
    if (session) openSessionPane(session.session_id, pane);
    else toast('That session is no longer in this pane');
    return;
  }
  const session = liveHere(state.selected?.id);
  if (session) state.openSession = session.session_id;
  state.modalTab = 'agents';
  renderModal();
  if (!session) toast('No agent of this project is running right now');
}

/** Right-click › Edit text: rewrite a kanban card in place (D17). Enter or leaving the box saves; Esc cancels. */
function editCard(key) {
  if (state.selected?.external) { toast(`${state.selected.name} is external: Hot Swap won't write to it`); return; }
  state.editing = key;
  state.editDraft = null;
  renderModal();
}

function wireCardEdit(m) {
  const box = state.editing && m.querySelector('textarea.cardedit');
  if (!box) return;
  const fit = () => { box.style.height = 'auto'; box.style.height = `${box.scrollHeight}px`; };
  fit();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const item = itemByKey(state.editing), text = box.value.replace(/\s+/g, ' ').trim();
    state.editing = null; state.editDraft = null;
    if (!save || !item || !text || text === cardTitle(item)) { renderModal(); return; }
    try {
      state.focusKey = itemKey(await renameCard(state.selected.id, item, text));
    } catch { /* guard showed it */ }
    await loadDetail();
    loadBoard();
  };
  box.oninput = () => { state.editDraft = box.value; fit(); };
  box.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  };
  box.onblur = () => { if (box.isConnected) finish(true); };
}

async function toggleHidden(card) {
  await guard(api.setHidden(card.id, !card.hidden));
  await loadBoard();
  toast(card.hidden ? `${card.name} shown` : `${card.name} hidden (right-click the table → Show hidden)`);
}

// ---------- console ----------

const nameOf = (projectId) => state.cards.get(projectId)?.name ?? '(missing folder)';
const sameRef = (a, b) => a && b && a.project_id === b.project_id && (a.item_id ?? null) === (b.item_id ?? null);

async function saveConsole() {
  if (state.touring) { renderConsole(); return; } // the tour's sample queue is never written
  state.savingConsole = (state.savingConsole ?? 0) + 1;
  const submitted = state.console;
  try {
    const revision = await guard(api.setConsole(submitted));
    if (state.console === submitted) submitted.revision = revision;
  }
  catch (e) {
    state.console = await api.getConsole();
    renderConsole();
    throw e;
  } finally { state.savingConsole--; }
  renderConsole();
}

function makeRef(card, item = null) {
  return {
    project_id: card.id,
    item_id: item ? itemKey(item) : null,
    label: item ? itemLabel(item) : short(card.next_step ?? `Work on ${card.name}`),
  };
}

function queueInsert(ref, index = state.console.queue.length) {
  if (inConsole(ref)) {
    toast('Already in the console');
    return false;
  }
  state.console.queue.splice(index, 0, ref);
  saveConsole();
  return true;
}

/** H3: a queued or running task in this project that reads almost the same as `ref`. */
const similarQueued = (ref) => findSimilar(ref, [...state.console.queue, state.console.active, ...(state.console.also ?? [])]);

function queueAdd(card, item = null) {
  const ref = makeRef(card, item), dup = !inConsole(ref) && similarQueued(ref);
  if (dup && !confirm(`Very similar to a task already in the console:\n\n${dup.label}\n\nQueue "${ref.label}" anyway?`)) return;
  if (queueInsert(ref)) toast(`Queued: ${card.name}`);
}

/** D59: queue every To do item of a project, then have a lightweight agent set their order.
 *  The agent writes {"order":[["id",..],..]} (groups in sequence; each group can run in parallel)
 *  to a file Hot Swap collects; the queue is only reordered, so a failed agent leaves plan order. */
async function queueAllOrdered(card) {
  const todo = items().filter((i) => columnOf(i, ticketFor(squadOf(card), i)) === 'Ready');
  if (!todo.length) return toast('No To do items to queue');
  const refs = todo.map((i) => makeRef(card, i));
  const added = [];
  // H3: skip items that read almost the same as one already queued, or as one added just now.
  const similar = [];
  const fresh = refs.filter((r) => {
    if (inConsole(r)) return false;
    if (similarQueued(r) || findSimilar(r, added)) { similar.push(r); return false; }
    added.push(r);
    return true;
  });
  state.console.queue.push(...fresh);
  if (fresh.length) await saveConsole();
  toast(`Queued ${fresh.length} item${fresh.length === 1 ? '' : 's'}${fresh.length < todo.length ? `; ${todo.length - fresh.length} already in the console${similar.length ? ` (${similar.length} skipped as near-duplicates: ${similar.map((r) => short(r.label, 30)).join(', ')})` : ''}` : ''}`);
  if (fresh.length < 2) return;
  try {
    const inv = await guard(loadInventory(state.settings, true));
    const pick = await guard(readyAdmin(state.settings.hierarchy, { ...inv, ollamaModel: modelFor('ollama') }, card.settings?.agent || startPick().agent, api.ollamaReady));
    if (!pick) return toast('No provider ready to order the queue; kept plan order.');
    await api.takeQueueOrder(card.id); // drop a stale file
    const list = todo.filter((i) => fresh.some((r) => r.item_id === itemKey(i))).map((i) => `- ${i.id}: ${i.title}`).join('\n');
    await guard(api.startSide({ project_id: card.id, agent: pick.agent, model: pick.model || null, mode: modeFor(pick.agent),
      objective: `Order these queued items so tasks do not step on each other. Read plan/PLAN.md and the code each item would touch (read only; change nothing, no log, no commit).\n${list}\nGroup them: items in one group touch separate files and can run in parallel with several agents; groups run in sequence (put prerequisites and items sharing files in earlier/later groups). Write JSON to {order_file}, e.g. {"order":[["D1","D2"],["D3"]],"why":"one line"}, using exactly the ids above, each once. Then stop.` }));
    toast('Ordering the queue…');
    for (let n = 0; n < 100; n++) {
      await new Promise((r) => setTimeout(r, 3000));
      const got = await api.takeQueueOrder(card.id);
      if (got) return applyQueueOrder(card, got);
    }
    toast('Queue ordering timed out; kept plan order.');
  } catch { /* guard showed it; the queue keeps plan order */ }
}

function applyQueueOrder(card, got) {
  const groups = (got.order ?? []).map((g) => (Array.isArray(g) ? g : [g]).map(String));
  const rank = new Map();
  groups.forEach((g, gi) => g.forEach((id) => { if (!rank.has(id)) rank.set(id, gi); }));
  const mine = (r) => r.project_id === card.id && r.item_id && !r.run;
  const idOf = (r) => (itemByKey(r.item_id)?.id ?? r.item_id.split('#').pop());
  const slots = [], list = [];
  state.console.queue.forEach((r, i) => { if (mine(r) && rank.has(idOf(r))) { slots.push(i); list.push(r); } });
  if (list.length < 2) return toast('Ordering finished; nothing to reorder.');
  list.sort((a, b) => rank.get(idOf(a)) - rank.get(idOf(b)));
  // H2: a group of 2+ is a parallel group; the scheduler may run its members at once.
  const stamp = Date.now().toString(36), size = new Map();
  list.forEach((r) => size.set(rank.get(idOf(r)), (size.get(rank.get(idOf(r))) ?? 0) + 1));
  list.forEach((r) => { const g = rank.get(idOf(r)); if (size.get(g) > 1) r.par = `${stamp}.${g}`; else delete r.par; });
  slots.forEach((i, n) => { state.console.queue[i] = list[n]; });
  saveConsole();
  toast(`Queue ordered: ${groups.map((g) => g.length > 1 ? `[${g.join(' ∥ ')}]` : g[0]).join(' → ')}${got.why ? ' · ' + got.why : ''}`);
}

/** Put a ref in the active slot, taking it out of the queue if it's there. */
function dockRef(ref) {
  if (sameRef(state.console.active, ref)) { toast('Already active'); return; }
  const going = state.console.also?.find((r) => sameRef(r, ref));
  if (going) { focusRun(going); return; }
  state.console.queue = state.console.queue.filter((r) => !sameRef(r, ref));
  dock(ref);
}

const inConsole = (ref) => state.console.queue.some((r) => sameRef(r, ref)) || sameRef(state.console.active, ref) || !!state.console.also?.some((r) => sameRef(r, ref));

/** Whatever holds the active slot steps aside (D30): a started run keeps going beside it, an
 *  unstarted one goes back to the front of the queue. */
function park() {
  const a = state.console.active;
  if (!a) return;
  if (a.run) (state.console.also ??= []).push(a);
  else state.console.queue.unshift({ ...a, run: undefined });
  state.console.active = null;
}

/** Bring a run going beside the slot into it (to review it, send it back, see its pane). */
function focusRun(ref) {
  state.console.also = (state.console.also ?? []).filter((r) => !sameRef(r, ref));
  park();
  state.console.active = ref;
  state.offer = null;
  resetReview();
  saveConsole();
}

/** The slot is free (accepted, cleared) and a run is going beside it: it takes the slot. */
function promoteRun() {
  const c = state.console;
  if (c.active || !c.also?.length) return false;
  c.active = c.also.shift();
  resetReview();
  saveConsole();
  return true;
}

function dock(ref) {
  park();
  state.console.active = ref;
  state.offer = null;
  resetReview();
  saveConsole();
}

/** The active run's session, whether it's still working, and whether it waits for review. */
function runState(active) {
  const run = active?.run;
  if (!run) return null;
  const session = run.pane ? state.sessions.find((s) => s.pane?.id === run.pane) : null;
  const working = !!session && ['busy', 'blocked'].includes(session.status);
  const round = Date.parse(run.sent_back_at ?? run.started_at);
  const rv = state.review;
  // Finished: it posted a handoff and stopped, or its session ended (after a grace minute,
  // since a new session takes a few seconds to show up).
  const ready = !working && ((rv?.handoffs.length ?? 0) > 0 || (!session && Date.now() - round > 60_000));
  return { run, session, working, ready };
}

/** A run's review: handoffs, commits since its start, uncommitted files. Shared by the active
 *  slot and a Review card's snapshot (F7, `when`: "at handoff" wording). */
function reviewDetails(rv, when = '', flags = rv.handoffs.at(-1)?.concerns) {
  const list = (xs, cls) => `<ul class="plain small ${cls}">${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  return `${concernBanner(flags)}${rv.handoffs.length ? rv.handoffs.map((h) => `<div class="handoff md"><div>${inlineMd(h.tried)}</div>
          ${h.outcome ? `<div class="out">→ ${inlineMd(h.outcome)}</div>` : ''}${h.next ? `<div class="dim">Next: ${inlineMd(h.next)}</div>` : ''}</div>`).join('')
        : '<div class="dim small">No handoff posted.</div>'}
      ${rv.commits.length ? `<details><summary class="small">${rv.commits.length}${rv.truncated ? '+' : ''} commit${rv.commits.length === 1 ? '' : 's'} since start${when}</summary>${list(rv.commits, 'mono')}</details>`
        : `<div class="dim small">${rv.base ? `No new commits${when}.` : 'Not a git checkout.'}</div>`}
      ${rv.changes.length ? `<details><summary class="small">${rv.changes.length}${rv.truncated ? '+' : ''} uncommitted change${rv.changes.length === 1 ? '' : 's'}${when}${rv.before_start?.length ? ` <span class="dim">(${rv.before_start.length} from before Start)</span>` : ''}</summary>
        <ul class="plain small mono">${rv.changes.map((c) => `<li>${esc(c)}${(rv.before_start ?? []).includes(porcelainPath(c)) ? ' <span class="dim">· before Start</span>' : ''}</li>`).join('')}</ul></details>` : ''}`;
}

function reviewBlock(active, rs) {
  const rv = state.review;
  const ext = state.cards.get(active.project_id)?.external;
  const itemId = active.item_id?.split('#')[1];
  return `<div class="review">
    <div class="slotlabel">REVIEW${rs.session ? '' : ' · session ended'}</div>
    ${!rv ? '<div class="dim small">Loading…</div>' : reviewDetails(rv)}
    <textarea id="reviewNote" rows="2" placeholder="Note (required to send back)">${esc(state.reviewNote ?? '')}</textarea>
    ${itemId && !ext ? `<label class="small"><input type="checkbox" id="reviewDone" ${state.reviewDone === false ? '' : 'checked'}> mark ${esc(itemId)} done in the plan and commit that line</label>` : ''}
    <div class="row">
      <button id="reviewAccept" class="primary" title="Log the acceptance and empty the slot. Only the plan line is committed (if ticked); the work itself isn't committed or merged.">Accept</button>
      <button id="reviewBack" title="${rs.session ? 'Send the note to the agent; it keeps working' : 'Keep the item here; the next Start gets the note'}">Send back</button>
      ${itemId && !ext && !active.squad ? '<button id="reviewTodo" title="Save the note for the next run and leave the card in To do">Back to To do</button>' : ''}
    </div>
  </div>`;
}

/** Start the active item (console or side panel). An agent already in the project comes back
 *  as an offer, shown in the active slot. */
async function startActive(agent, mode, existing = null, model = null) {
  const expected = structuredClone(state.console);
  const pane = state.offer?.pane ?? null;
  await saveConsole();
  const { run, offer } = await guard(api.startRun(agent, mode, existing, pane, model, expected));
  state.offer = offer;
  if (run) {
    state.startOverride = null;
    resetReview();
    state.console = await api.getConsole();
    toast(existing === 'send' ? `Sent to ${run.target}` : run.pane ? `Started in tmux ${run.target}` : 'Started in the background');
    setTimeout(pollSessions, 2500);
  }
  renderConsole();
  return { run, offer };
}

/** How long a run has been quiet (not working: idle, waiting on you, or gone), in seconds; 0 while
 *  it works. Measured here from the polls, so a page opened later starts counting from then. */
const STUCK_AFTER = Number(localStorage.getItem('hotswap.stuckAfter')) || 240; // seconds; the key is for testing
function quietFor(rs) {
  const k = `${rs.run.pane ?? rs.run.target}|${rs.run.started_at}|${rs.run.sent_back_at ?? ''}`;
  const q = (state.quiet ??= {});
  if (rs.session?.status === 'busy') { delete q[k]; return 0; }
  q[k] ??= Date.now();
  return (Date.now() - q[k]) / 1000;
}

/** The permissions an agent starts with unless changed for the run (Settings › Agents › Starting an agent). */
const modeFor = (agent) => state.settings.agent_modes?.[agent] ?? 'default';
/** `<option>`s for an agent's models, with "default" first and any other current value kept so it isn't lost. */
function modelOptions(agent, value = '', cardOverride = false) {
  const list = state.models?.[agent] ?? [];
  const extra = value && !list.some((x) => x.id === value) ? [{ id: value, label: value }] : [];
  const excluded = cardOverride ? state.settings.excluded_auto_models?.[agent] ?? [] : [];
  for (const id of excluded) if (id !== value && !list.some(x => x.id === id)) extra.push({ id, label: id });
  return [{ id: '', label: 'default' }, ...list, ...extra]
    .map((x) => `<option value="${esc(x.id)}" ${x.id === value ? 'selected' : ''}>${esc(x.label)}${excluded.includes(x.id) ? ' (card override)' : ''}</option>`).join('');
}
const modelFor = (agent) => state.settings.agent_models?.[agent] ?? '';
/** An agent / permissions pair of dropdowns: picking the agent puts its default permissions in. */
function pickChanged(agentSel, modeSel, e) {
  if (e?.target === agentSel) modeSel.value = modeFor(agentSel.value);
  setStartPick(agentSel.value, modeSel.value);
}

const startPick = () => (state.startPick ??= JSON.parse(localStorage.getItem('hotswap.start') ?? '{"agent":"claude","mode":"default"}'));
function setStartPick(agent, mode) {
  state.startPick = { agent, mode };
  try { localStorage.setItem('hotswap.start', JSON.stringify(state.startPick)); } catch {}
}

/** Side panel Start: the text becomes the active item and starts. One run at a time, so a
 *  running item has to be finished or sent back first; an unstarted one goes back to the queue. */
async function startFromLeft(card, text, item, btn) {
  text = text.trim();
  if (!text) return;
  const ref = item && text === card.next_step ? makeRef(card, item) : { project_id: card.id, item_id: null, label: text };
  state.console.queue = state.console.queue.filter((r) => !sameRef(r, ref));
  if (sameRef(state.console.active, ref) && state.console.active.run) { toast('Already running: it is in the console'); return; }
  if (!sameRef(state.console.active, ref)) park();
  state.console.active = ref;
  state.offer = null;
  resetReview();
  btn.disabled = true;
  try {
    const agent = $('#leftAgent').value;
    const pick = selection(prefOfRef(ref), card.settings, state.settings, agent);
    const model = agent === pick.agent ? pick.model : modelFor(agent);
    const { run, offer } = await startActive(agent, $('#leftMode').value, model || pick.pinned ? 'new' : null, model);
    if (run) { state.leftDraft = null; renderLeft(); return; }
    if (offer) toast(`${offer.agent} is already running in ${card.name}: choose in the console`);
  } catch { /* guard showed it */ }
  btn.disabled = false;
}

/** Redraw the console, keeping the text box you're typing in focused (cursor and scroll too):
 *  it redraws on refreshes while a note is half typed. Box contents live in state already. */
function renderConsole() {
  withKept($('#console'), drawConsole);
  markPermission();
  drawNeeds();
}

/** D132: everything stopped until you act, in one list above the active slot. Clicking a row goes
 *  to it: the pane for a blocked agent, the answer box for a question, the review for a card. */
function drawNeeds() {
  const el = $('#needs');
  if (!el) return;
  const open = state.selected;
  const reviews = open && state.sessionsLoaded
    ? (state.detail?.records?.items ?? []).filter((i) => columnOf(i, ticketFor(state.squad, i)) === 'Review')
      .map((i) => ({ project: open.name, id: i.id, title: i.title, key: itemKey(i), concerns: concernsOf(state.detail?.history, itemKey(i)) }))
    : [];
  const rows = needsYou({ sessions: state.sessions, questions: state.questions, reviews, nameOf });
  const sig = needsSignature(rows);
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  el.hidden = !rows.length;
  el.innerHTML = rows.length ? `<h3>Needs you <span class="n">${rows.length}</span></h3><ul class="plain">${rows.map((r, i) =>
    `<li class="need ${r.kind}${r.concern ? ` flag-${r.concern}` : ''}" data-i="${i}" tabindex="0" title="Click to go to it"><span class="nk">${r.concern ? `⚠ ${CONCERN[r.concern].short}` : NEEDS_LABEL[r.kind]}</span> <span class="proj">${esc(r.project ?? '')}</span> <span class="nt">${esc(short(r.text, 90))}</span></li>`).join('')}</ul>` : '';
  el.querySelectorAll('li.need').forEach((li) => {
    const r = rows[+li.dataset.i];
    const go = () => {
      if (r.kind === 'question') openQuestionDialog(r.question);
      else if (r.kind === 'review') { const item = itemByKey(r.item); if (item) openItemReview(item); }
      else if (r.pane) openSessionPane(r.session, r.pane);
    };
    li.onclick = go;
    li.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  });
  setMobileBadge(rows.length);
}

/** D73: a session stuck on a permission prompt gets a yellow highlight and a small periodic bounce
 *  on its running card (active slot, "also running" row, kanban card). Set on the DOM directly so
 *  it survives whichever part redrew. */
const PERM = /permission|approval/i;
function permWaiting(ref) {
  const s = ref?.run?.pane ? state.sessions.find((x) => x.pane?.id === ref.run.pane) : null;
  return !!s && s.status === 'blocked' && PERM.test(s.needs ?? '');
}
function markPermission() {
  const { active, also = [] } = state.console;
  $('#active')?.classList.toggle('perm', permWaiting(active));
  document.querySelectorAll('#also li[data-ai]').forEach((li) => li.classList.toggle('perm', permWaiting(also[+li.dataset.ai])));
  const waiting = [active, ...also].filter(permWaiting).map((r) => `${r.project_id}|${r.item_id}`);
  document.querySelectorAll('li.card[data-key]').forEach((li) => {
    const ref = [active, ...also].find((r) => r?.item_id === li.dataset.key && r.project_id === state.selected?.id);
    li.classList.toggle('perm', !!ref && waiting.includes(`${ref.project_id}|${ref.item_id}`));
  });
}

/** Redraw `root` with `redraw()`, keeping its text boxes as they were: the focused one stays
 *  focused with its cursor and scroll, and a box you dragged larger stays that size (D34). The
 *  boxes are found again by id or aria-label; their text lives in state already. */
function withKept(root, redraw) {
  if (!root) { redraw(); return; }
  const keyOf = (el) => (el.id ? `#${CSS.escape(el.id)}` : el.getAttribute('aria-label') ? `[aria-label="${CSS.escape(el.getAttribute('aria-label'))}"]` : null);
  const f = document.activeElement;
  const saved = [...root.querySelectorAll('textarea, input[type=text]')].map((el) => ({
    sel: keyOf(el), h: el.style.height, w: el.style.width, focus: el === f, start: el.selectionStart, end: el.selectionEnd, scroll: el.scrollTop,
  })).filter((x) => x.sel);
  redraw();
  for (const x of saved) {
    const n = root.querySelector(x.sel);
    if (!n) continue;
    if (x.h) n.style.height = x.h;
    if (x.w) n.style.width = x.w;
    if (x.focus && n !== document.activeElement) {
      n.focus({ preventScroll: true });
      try { n.setSelectionRange(x.start, x.end); } catch { /* not a text field */ }
    }
    n.scrollTop = x.scroll;
  }
}

/** Runs going beside the active slot (D30): one row each, click to bring it into the slot. */
function drawAlso() {
  const list = state.console.also ?? [];
  const box = $('#also');
  box.hidden = !list.length;
  box.innerHTML = list.length ? `<div class="slotlabel">ALSO RUNNING</div><ul class="plain">${list.map((r, i) => {
    const rs = runState(r), st = state.console.stalled?.includes(i + 1) && rs?.session?.status === 'idle' ? 'stalled' : rs?.session?.status ?? 'gone';
    return `<li class="alsorun st-${esc(st)}" data-ai="${i}" tabindex="0" title="Bring it into the active slot"><i class="dot"></i>
      <span class="dim p">${esc(nameOf(r.project_id))}</span> · <span class="t">${esc(r.label)}</span>
      <span class="dim small">${esc(rs?.session ? (STATUS_WORDS[st] ?? st) : 'not running')}</span></li>`;
  }).join('')}</ul>` : '';
  box.querySelectorAll('li[data-ai]').forEach((li) => {
    const go = () => focusRun(state.console.also[+li.dataset.ai]);
    li.onclick = go;
    li.onkeydown = (e) => { if (e.key === 'Enter') go(); };
  });
}

/** Side agents shown in the console, separate from the reviewable active/also slots. */
function drawSideRuns() {
  const list = state.console.side_runs ?? [];
  const box = $('#sideRuns');
  if (!box) return;
  const rows = list.map((side) => sideRunRow(side, state.sessions));
  box.hidden = !rows.length;
  if (!rows.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="slotlabel">DIAGRAM AGENTS</div><ul class="plain">${rows.map((row, i) => {
    const live = row.session?.pane;
    const status = live ? statusWord(row.session) : row.status === 'starting' ? 'starting' : 'not running';
    const agent = [row.agent, row.model].filter(Boolean).join(' / ');
    return `<li class="siderun st-${esc(row.status)}" data-side="${i}" tabindex="0" title="${live ? 'Open this diagram agent’s terminal' : 'This diagram agent has no live terminal'}">
      <div class="siderun-top"><i class="dot"></i><span class="proj">${esc(nameOf(row.side.project_id))}</span><span class="agent">${esc(agent)}</span><span class="status">${esc(status)}</span></div>
      <div class="siderun-main"><span class="t">${esc(row.label)}</span><button type="button" class="small" data-side-open ${live ? '' : 'disabled'}>Open</button><button type="button" class="small" data-side-dismiss title="Remove this row from the console">×</button></div>
    </li>`;
  }).join('')}</ul>`;
  const open = (row) => {
    if (row.session?.pane) openSessionPane(row.session.session_id, row.session.pane.id);
    else toast('This diagram agent has no live terminal');
  };
  box.querySelectorAll('li[data-side]').forEach((li) => {
    const row = rows[+li.dataset.side];
    li.onclick = (e) => { if (!e.target.closest('button')) open(row); };
    li.onkeydown = (e) => { if (e.key === 'Enter') open(row); };
    li.querySelector('[data-side-open]').onclick = () => open(row);
    li.querySelector('[data-side-dismiss]').onclick = async (e) => {
      e.stopPropagation();
      try {
        await api.dismissSideRun(row.side.project_id, row.side.item_id);
        state.console = await api.getConsole();
        renderConsole();
      } catch (err) { toast(String(err)); }
    };
  });
}

function drawConsole() {
  const { queue, active } = state.console;
  if (active) state.undoAccept = false;
  drawAlso();
  drawSideRuns();
  const a = $('#active');
  const sel = queueSel();
  a.classList.toggle('filled', !!active || sel.length > 1);
  if (sel.length > 1) {
    a.innerHTML = togetherSlot(sel);
    wireTogether(sel);
  } else if (active) {
    const ext = state.cards.get(active.project_id)?.external;
    const rs = runState(active);
    const run = rs?.run;
    const runSession = rs?.session;
    const idles = run ? [] : idleAll(active.project_id);
    // H6: choose which idle agent gets the card; it may replace the others to stay in the session limit.
    const here = idles.find((s) => s.pane.id === state.hereChoice) ?? idles[0] ?? null;
    state.runSig = runSig(rs);
    // The card's own agent / model first, then the project's, then your last pick.
    const saved = selection(prefOfRef(active), state.cards.get(active.project_id)?.settings, state.settings, startPick().agent);
    const pick = state.startOverride?.ref === active ? state.startOverride : saved;
    const pickModel = pick.model;
    a.innerHTML = `<div class="slotlabel">ACTIVE</div>
      <div><span class="dim">${esc(nameOf(active.project_id))}</span> · ${esc(active.label)}</div>
      ${run ? `<div class="run st-${esc(runSession?.status ?? 'gone')}"><i class="dot"></i>
          ${esc(run.agent)}${run.model ? ' / ' + esc(run.model) : ''} · ${esc(state.console.stalled?.includes(0) && runSession?.status === 'idle' ? 'stalled · no handoff' : runSession ? statusWord(runSession) : 'not running')}${runSession?.pane ? '' : ` · ${esc(run.target)}`}${run.mode === 'auto' ? ' · auto' : run.mode === 'full' ? ' · full access' : ''}
          ${run.pane && runSession ? paneButton(runSession) : ''}
          ${run.pane && !active.squad ? '<button class="small" id="reassignRun">Reassign…</button>' : ''}</div>
          ${rs.ready ? reviewBlock(active, rs) : ''}`
        : `${active.feedback ? `<div class="small sentback">Sent back: ${esc(active.feedback)}</div>` : ''}
        ${here ? `<div class="run st-${esc(here.status)}"><i class="dot"></i>
            ${esc(here.agent)} · ${esc(statusWord(here))} · ${esc(here.name ?? here.pane.label)} ${paneButton(here)}</div>
          ${idles.length > 1 ? `<div class="row"><select id="hereAgent" class="small" aria-label="Send to which agent">${idles.map((s) => `<option value="${esc(s.pane.id)}" ${s === here ? 'selected' : ''}>${esc(sessionService(s))} · ${esc(s.name ?? s.pane.label)}</option>`).join('')}</select>
            <label class="small" title="After sending, close the other idle agents' panes so the project stays within its agent limit"><input type="checkbox" id="closeOthers"> close the other idle</label></div>` : ''}
          <div class="row"><button id="sendHere" class="primary" title="Give this card to the ${esc(here.agent)} already running in ${esc(here.pane.label)}">Send to ${esc(here.agent)} ▸</button></div>` : ''}
        <div class="row startrow">
          <select id="startAgent" class="small" aria-label="Agent">${agentOptions(pick.agent)}</select>
          <select id="startMode" class="small" aria-label="Permissions" title="Your defaults: the agent asks as it normally would. Auto: routine steps go ahead without asking. Full access: no permission prompts, and Codex runs without its sandbox."><option value="default" ${pick.mode === 'default' ? 'selected' : ''}>your defaults</option><option value="auto" ${pick.mode === 'auto' ? 'selected' : ''}>auto</option><option value=\"full\" ${pick.mode === 'full' ? 'selected' : ''}>full access</option></select>
          <select id="startModel" class="small" aria-label="Model" title="Model for this run; default uses the agent's own">${modelOptions(pick.agent, pickModel)}</select>
          <button id="startRun" class="${here ? 'small' : 'primary'}" title="Start a new agent on this card in the project's tmux window (a free pane, or a new split), else in the hotswap session">${here ? 'New agent' : 'Start ▸'}</button>
        </div>
        ${state.offer ? `<div class="offer small">${esc(state.offer.agent)} <b>${esc(state.offer.name)}</b> is already running here (${esc(state.offer.target)}).
          <div class="row"><button class="primary" data-offer="send">Give it this task</button><button data-offer="new">Start a new one</button></div></div>` : ''}`}
      ${run ? '' : '<div class="row"><button id="activeBack">Back to queue</button><button id="activeClear">Clear</button></div>'}
      ${ext ? '<div class="small ext">External project: the agent will follow its own conventions.</div>' : ''}`;
    $('#reassignRun')?.addEventListener('click', () => {
      if (state.console.active !== active) return renderConsole();
      reassign(state.console, runSession, {
        modelOptions, modeFor, modelFor,
        refresh: async () => {
          resetReview();
          state.console = await api.getConsole();
          renderConsole();
          toast('Task reassigned');
          setTimeout(pollSessions, 2500);
        },
      }).catch((error) => toast(String(error)));
    });
    const strip = (r) => ({ ...r, run: undefined });
    $('#activeBack')?.addEventListener('click', async () => {
      if (active.item_id && state.startOverride?.ref === active) {
        const pref = { ...prefOfRef(active), agent: pick.agent, model: pick.model || null };
        await guard(api.setItemPref(active.project_id, active.item_id, pref));
        await loadItemPrefs();
        if (state.console.active !== active) return;
      }
      state.console.queue.unshift(strip(active));
      state.console.active = null;
      resetReview();
      promoteRun();
      saveConsole();
    });
    $('#activeClear')?.addEventListener('click', () => { state.console.active = null; promoteRun(); saveConsole(); });
    // A typed note reads as "not yet": Send back becomes the main button, and Accept needs a
    // second click so a note isn't accepted by mistake.
    const noteSays = () => {
      const has = !!$('#reviewNote')?.value.trim();
      $('#reviewBack')?.classList.toggle('primary', has);
      $('#reviewAccept')?.classList.toggle('primary', !has);
      if (!has && $('#reviewAccept')) { $('#reviewAccept').dataset.armed = ''; $('#reviewAccept').textContent = 'Accept'; }
    };
    noteSays();
    $('#reviewNote')?.addEventListener('input', (e) => { state.reviewNote = e.target.value; noteSays(); });
    $('#reviewDone')?.addEventListener('change', (e) => { state.reviewDone = e.target.checked; });
    const decide = async (accept, btn) => {
      btn.disabled = true;
      try {
        const msg = await guard(api.decideRun({
          accept, note: $('#reviewNote').value, mark_done: !!$('#reviewDone')?.checked,
          session_id: accept ? null : (runSession?.session_id ?? null),
        }));
        resetReview();
        state.undoAccept = accept;
        state.acceptedAt = Date.now();
        state.console = await api.getConsole();
        promoteRun();
        renderConsole();
        toast(msg);
        if (accept) { loadBoard(); if (state.selected?.id === active.project_id) loadDetail(true); if (active.item_id) deployAfterAccept(active.project_id, active.item_id); }
      } catch { btn.disabled = false; }
    };
    $('#reviewAccept')?.addEventListener('click', (e) => {
      const b = e.target;
      if ($('#reviewNote').value.trim() && !b.dataset.armed) {
        b.dataset.armed = '1';
        b.textContent = 'Accept with this note?';
        setTimeout(() => { if (b.isConnected && b.dataset.armed) { b.dataset.armed = ''; b.textContent = 'Accept'; } }, 4000);
        return;
      }
      decide(true, b);
    });
    $('#reviewBack')?.addEventListener('click', (e) => {
      if (!$('#reviewNote').value.trim()) { $('#reviewNote').focus(); toast('Say what to change first'); return; }
      decide(false, e.target);
    });
    $('#reviewTodo')?.addEventListener('click', (e) => returnReview(active.project_id, active.item_id, $('#reviewNote').value, e.currentTarget));
    ['startAgent', 'startMode'].forEach((id) => $('#' + id)?.addEventListener('change', (e) => {
      pickChanged($('#startAgent'), $('#startMode'), e);
      if (e.target.id === 'startAgent') {
        $('#startModel').innerHTML = modelOptions(e.target.value, e.target.value === saved.agent ? saved.model : modelFor(e.target.value));
      }
      state.startOverride = { ref: active, ...startPick(), model: $('#startModel').value };
    }));
    $('#startModel')?.addEventListener('change', (e) => {
      state.startOverride = { ref: active, agent: $('#startAgent').value, mode: $('#startMode').value, model: e.target.value };
    });
    const start = async (btn, existing = null) => {
      btn.disabled = true;
      try { await startActive($('#startAgent').value, $('#startMode').value, existing, $('#startModel').value); } catch { btn.disabled = false; }
    };
    // With an agent already here, Start means a new one; "Send to it" hands the card to that one.
    $('#startRun')?.addEventListener('click', (e) => start(e.target, here || saved.pinned || $('#startModel').value ? 'new' : null));
    $('#hereAgent')?.addEventListener('change', (e) => { state.hereChoice = e.target.value; renderConsole(); });
    $('#sendHere')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      const others = $('#closeOthers')?.checked ? idles.filter((s) => s !== here) : [];
      state.offer = { pane: here.pane.id };
      try {
        const { run } = await startActive(here.agent, $('#startMode').value, 'send');
        // Close only after the card was delivered; an identity mismatch just leaves that pane open.
        if (run) for (const s of others) {
          try { await api.closePane(s.pane.id, (await api.capturePane(s.pane.id)).identity); }
          catch (err) { toast(`Could not close ${s.name ?? s.pane.label}: ${err}`); }
        }
      } catch { e.target.disabled = false; }
    });
    a.querySelectorAll('[data-offer]').forEach((b) => { b.onclick = () => start(b, b.dataset.offer); });
  } else {
    a.innerHTML = `<div class="slotlabel">ACTIVE</div><div class="dim">Empty. Drop an item here or dock one with ▸.</div>
      ${state.undoAccept ? '<div class="row"><button id="undoAccept" title="Put it back in the active slot with its run, and its plan line back to review">Undo accept</button></div>' : ''}`;
    $('#undoAccept')?.addEventListener('click', async (e) => {
      // It appears where Accept was: a second click on Accept mustn't undo it.
      if (Date.now() - (state.acceptedAt ?? 0) < 2000) return;
      e.target.disabled = true;
      try {
        toast(await guard(api.undoAccept()));
        state.undoAccept = false;
        state.console = await api.getConsole();
        renderConsole();
        await loadReview();
        loadBoard();
        loadDetail(true);
      } catch { e.target.disabled = false; }
    });
  }

  const lb = $('#leftStart button[type=submit]');
  if (lb) lb.disabled = false;
  // D89: optionally show only the open project's rows; indexes stay those of the full queue.
  const scope = $('#queueScope');
  const openId = state.selected?.id ?? null;
  const only = state.queueOpenOnly;
  if (scope) {
    scope.textContent = only ? 'Open project' : 'All projects';
    scope.title = only ? 'Showing the open project\'s queue: click for all projects' : 'Showing every project: click for the open project only';
    scope.classList.toggle('on', only);
  }
  const vis = queue.map((r, i) => i).filter((i) => !only || queue[i].project_id === openId);
  $('#queue').innerHTML = vis.length
    ? vis.map((i, n) => { const r = queue[i]; return `<li data-qi="${i}" data-route-key="${esc(prefKey(r.project_id, r.item_id))}" class="${sel.some((x) => sameRef(x, r)) ? 'sel' : ''}" title="Click to select; select two or more to run them as a squad">
        <span class="t"><span class="proj">${esc(nameOf(r.project_id))}</span> ${esc(r.label)}
          ${state.settings.auto_route ? '<small class="route route-pick"></small>' : ''}<small class="route route-status dim"></small></span>
        <button class="small" data-act="up" data-i="${i}" ${n === 0 ? 'disabled' : ''} title="Move up">↑</button>
        <button class="small" data-act="down" data-i="${i}" ${n === vis.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
        <button class="small" data-act="dock" data-i="${i}" title="Dock in the active slot">▸</button>
        <button class="small" data-act="drop" data-i="${i}" title="Remove">✕</button>
      </li>`; }).join('')
    : `<li class="empty">${only && queue.length ? 'Nothing queued for this project' : 'Empty'}</li>`;
  paintQueueHints();

  if (scope) scope.onclick = () => {
    state.queueOpenOnly = !state.queueOpenOnly;
    localStorage.setItem('hotswap.queueOpenOnly', state.queueOpenOnly ? '1' : '0');
    renderConsole();
  };
  $('#queue').querySelectorAll('li[data-qi]').forEach((li) => {
    li.onclick = (e) => {
      if (e.target.closest('button') || performance.now() < suppressClickUntil) return;
      toggleQueueSel(state.console.queue[+li.dataset.qi]);
    };
  });
  $('#queue').querySelectorAll('button[data-act]').forEach((b) => {
    b.onclick = () => {
      const i = +b.dataset.i, q = state.console.queue;
      const at = vis.indexOf(i);   // swap with the neighbouring visible row
      if (b.dataset.act === 'up' && at > 0) { const j = vis[at - 1]; [q[j], q[i]] = [q[i], q[j]]; }
      if (b.dataset.act === 'down' && at < vis.length - 1) { const j = vis[at + 1]; [q[j], q[i]] = [q[i], q[j]]; }
      if (b.dataset.act === 'drop') q.splice(i, 1);
      if (b.dataset.act === 'dock') { const [ref] = q.splice(i, 1); dock(ref); return; }
      saveConsole();
    };
  });
}

// ---------- drag and drop ----------
// Pointer events rather than HTML drag and drop: WebKitGTK draws no drag image, so nothing
// showed what was being carried. The card itself follows the cursor instead.

let drag = null;              // { li, x, y, started, item, qi, ghost, dx, dy }
let suppressClickUntil = 0;   // the click that ends a drag isn't a click

/** Index in the queue the pointer is over (insert before that row). */
function queueIndexAt(y) {
  const rows = [...$('#queue').querySelectorAll('li[data-qi]')];
  const i = rows.findIndex((li) => y < li.getBoundingClientRect().top + li.offsetHeight / 2);
  return i === -1 ? rows.length : i;
}

function markInsert(index) {
  const rows = [...$('#queue').querySelectorAll('li[data-qi]')];
  rows.forEach((li, i) => li.classList.toggle('ins-before', i === index));
}

function dropTarget(e) {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  if (drag.owner) {
    const col = el?.closest('.kanban.ownerboard .col[data-owner-col]');
    return col ? { kind: 'owner-col', el: col } : null;
  }
  const col = el?.closest('.col[data-col]');
  if (drag.item?.status === 'Review' && columnOf(drag.item) === 'Review') {
    // Dropping in To do opens the review note form. The card stays put until confirmed.
    if (col?.dataset.col === 'Ready') return { kind: 'col', el: col };
    if (col?.dataset.col !== 'Done') return null;
  }
  // Running and Review are reached only through an agent (Start, its handoff): a card dropped
  // there by hand would claim a run that doesn't exist (D42, D44). They show red while hovered.
  if (AGENT_COLUMNS.includes(col?.dataset.col) && !(col.dataset.col === 'Review' && drag.item?.status === 'Done' && !state.selected?.external)) return null;
  // Over another card of the same file: drop just above or below it (D23). Cards that moved
  // aside to make room are judged where they stood, so the gap doesn't flicker.
  const over = col && el.closest('li[data-key]:not(.dragging)');
  const near = over && drag.item && col.dataset.col !== 'Done' && itemByKey(over.dataset.key);
  if (near && near.source === drag.item.source && !state.selected?.external) {
    const r = over.getBoundingClientRect();
    const top = r.top - (+over.dataset.shift || 0);
    return (drag.lastCard = { kind: 'card', el: over, item: near, below: e.clientY > top + r.height / 2, col: col.dataset.col });
  }
  // In the open gap, or past the cards, of the column the gap is in: keep that spot.
  if (col && drag.lastCard?.col === col.dataset.col && drag.lastCard.el.isConnected) return drag.lastCard;
  if (col && drag.item && !state.selected?.external) return { kind: 'col', el: col };
  const tab = el?.closest('.ptab[data-phase]');
  if (tab && drag.item && !state.selected?.external && tab.dataset.phase !== drag.item.phase
    && state.detail?.records?.phases.some((x) => x.name === tab.dataset.phase && x.source === drag.item.source)) return { kind: 'phase', el: tab };
  if (el?.closest('#active')) return { kind: 'active', el: $('#active') };
  if (el?.closest('#console')) return { kind: 'queue', el: $('#queue'), at: el.closest('#queue') ? queueIndexAt(e.clientY) : state.console.queue.length };
  return null;
}

/** Slide the cards below the drop spot down by the dragged card's height, opening a gap. */
function openGap(t) {
  const lis = [...t.el.parentElement.children].filter((li) => li.matches('li.card:not(.dragging)'));
  const at = lis.indexOf(t.el) + (t.below ? 1 : 0);
  const gap = (drag.ghost?.firstElementChild?.offsetHeight ?? 40) + 8;
  lis.forEach((li, i) => {
    const shift = i >= at ? gap : 0;
    li.dataset.shift = shift;
    li.style.transform = shift ? `translateY(${shift}px)` : '';
  });
}

function closeGap() {
  document.querySelectorAll('li.card[data-shift]').forEach((li) => {
    delete li.dataset.shift;
    li.style.transform = '';
  });
}

function clearDropMarks() {
  document.querySelectorAll('.over, .refuse').forEach((x) => x.classList.remove('over', 'refuse'));
  closeGap();
  markInsert(-1);
}

function endDrag(cancel = false) {
  if (!drag) return;
  drag.ghost?.remove();
  drag.li.classList.remove('dragging');
  document.body.classList.remove('dragging');
  clearDropMarks();
  if (drag.started) suppressClickUntil = performance.now() + 250;
  drag = cancel ? null : drag;
}

/** Review cards with unmerged squad work use the ticket's review controls. */
function reviewDraggable(item) {
  const stage = item && ticketFor(squadOf(state.selected), item)?.stage;
  return item?.status === 'Review' && !['running', 'review'].includes(stage) && !state.selected?.external;
}

document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button, input, textarea, select, a')) return;
  const li = e.target.closest('li[data-key], li[data-qi], li[data-owner-row][data-owner-drag]');
  if (li && (!li.classList.contains('inreview') || reviewDraggable(itemByKey(li.dataset.key)))) {
    drag = { li, x: e.clientX, y: e.clientY, started: false };
    // D77: a finger scrolls; only a press-and-hold (without moving) picks the card up.
    if (e.pointerType === 'touch') {
      drag.touch = true;
      drag.timer = setTimeout(() => { if (drag?.li === li) { drag.armed = true; li.classList.add('lifted'); navigator.vibrate?.(15); } }, 380);
    }
  }
});

// D77 touch taps on a modal card: one tap opens its menu, two edit it (dblclick doesn't fire on touch).
let lastTap = { li: null, at: 0, timer: 0 };
function touchTap(li) {
  if (!li.dataset.key || !li.closest('.col[data-col]')) return;
  const now = performance.now();
  clearTimeout(lastTap.timer);
  if (lastTap.li === li && now - lastTap.at < 350) {
    lastTap = { li: null, at: 0, timer: 0 };
    li.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    return;
  }
  const r = li.getBoundingClientRect();
  lastTap = { li, at: now, timer: setTimeout(() => {
    lastTap.li = null;
    li.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  }, 300) };
}
function abandonTouchDrag() {
  if (!drag?.touch) return;
  clearTimeout(drag.timer);
  drag.li.classList.remove('lifted');
  if (drag.started) endDrag(true); else drag = null;
}
// A browser takeover for scrolling cancels the pointer: never leave a half-grabbed card.
document.addEventListener('pointercancel', abandonTouchDrag);
document.addEventListener('touchmove', (e) => { if (drag?.started && drag.touch) e.preventDefault(); }, { passive: false });
// A long press must not also pop the native menu while it picks the card up.
document.addEventListener('contextmenu', (e) => { if (e.isTrusted && drag?.touch) e.preventDefault(); }, true);

// The press that may become a drag starts no text selection: otherwise WebKit begins one on
// mousedown (before the 5 px threshold) and extends it across the UI as the card is carried.
document.addEventListener('selectstart', (e) => { if (drag) e.preventDefault(); });

document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.started) {
    if (drag.touch && !drag.armed) {
      // Moved before the hold finished: it's a scroll, not a grab.
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8) { clearTimeout(drag.timer); drag = null; }
      return;
    }
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    const li = drag.li, r = li.getBoundingClientRect();
    drag.item = li.dataset.key ? itemByKey(li.dataset.key) : null;
    drag.owner = li.dataset.ownerRow ?? null;
    drag.qi = li.dataset.qi != null ? +li.dataset.qi : null;
    if (!drag.item && drag.qi == null && !drag.owner) { drag = null; return; }
    drag.started = true;
    drag.dx = drag.x - r.left; drag.dy = drag.y - r.top;
    // Wrap the copy in the same list type so it keeps its styling.
    const wrap = document.createElement(li.parentElement.tagName);
    wrap.className = `${li.parentElement.className} ghost`;
    wrap.style.width = `${r.width}px`;
    wrap.appendChild(li.cloneNode(true));
    if (drag.item && state.msel.size > 1 && state.msel.has(li.dataset.key)) { drag.group = true; wrap.dataset.count = state.msel.size; }
    document.body.appendChild(wrap);
    drag.ghost = wrap;
    // A different tilt each grab (D41): ±1–3°, never flat.
    drag.tilt = (Math.random() < 0.5 ? -1 : 1) * (1 + Math.random() * 2);
    li.classList.add('dragging');
    document.body.classList.add('dragging');
    $('#tip').hidden = true;
    window.getSelection()?.removeAllRanges();
  }
  drag.ghost.style.transform = `translate(${e.clientX - drag.dx}px, ${e.clientY - drag.dy}px) rotate(${(drag.tilt ?? 1.5).toFixed(2)}deg)`;
  clearDropMarks();
  const t = dropTarget(e);
  if (t?.kind === 'card') openGap(t);
  else if (t) t.el.classList.add('over');
  // Over Review, which takes no drops (D42): show it refusing.
  const under = drag.item && document.elementFromPoint(e.clientX, e.clientY)?.closest('.col[data-col]');
  if (under && AGENT_COLUMNS.includes(under.dataset.col) && !dropTarget(e)) under.classList.add('refuse');
  if (t?.kind === 'queue') markInsert(t.at);
});

document.addEventListener('pointerup', (e) => {
  if (!drag?.started) {
    if (drag?.touch) {
      clearTimeout(drag.timer);
      drag.li.classList.remove('lifted');
      if (!drag.armed && e.pointerType === 'touch') touchTap(drag.li);
    }
    drag = null;
    return;
  }
  if (drag.touch) { clearTimeout(drag.timer); drag.li.classList.remove('lifted'); }
  const t = dropTarget(e);
  const { item, qi, group, owner } = drag;
  endDrag(true);
  if (!t) return;
  if (owner) {
    const todo = (state.detail?.owner_todos ?? []).find((x) => x.id === owner);
    if (todo && t.kind === 'owner-col') changeOwnerStatus(todo, t.el.dataset.ownerCol);
    return;
  }
  if (group) { // D123: the whole selection goes to the column under the drop (or the queue)
    if (t.kind === 'card' || t.kind === 'col') groupCmd(t.kind === 'card' ? t.col : t.el.dataset.col);
    else if (t.kind === 'queue') groupCmd('Queued');
    else toast('Drop the group on a column');
    return;
  }
  const q = state.console.queue;
  if (t.kind === 'card') toColumn(item, t.col, { target: t.item, after: t.col === 'Done' ? !t.below : t.below });
  else if (t.kind === 'col') toColumn(item, t.el.dataset.col);
  else if (t.kind === 'phase') moveToPhase(item, t.el.dataset.phase);
  else if (t.kind === 'active') {
    if (qi != null) dock(q.splice(qi, 1)[0]);
    else dockRef(makeRef(state.selected, item));
  } else if (qi != null) {
    const [ref] = q.splice(qi, 1);
    q.splice(qi < t.at ? t.at - 1 : t.at, 0, ref);
    saveConsole();
  } else if (queueInsert(makeRef(state.selected, item), t.at)) {
    toast(`Queued: ${short(item.title, 60)}`);
  }
});

document.addEventListener('click', (e) => {
  if (performance.now() < suppressClickUntil) { e.stopPropagation(); e.preventDefault(); }
}, true);

// No WebKit right-click menu (Reload, Inspect…) anywhere Hot Swap has no menu of its own. Text
// fields and selected text keep it, for copy and paste. Hot Swap's menus open on their own.
document.addEventListener('contextmenu', (e) => {
  const field = e.target.closest?.('input, textarea, [contenteditable="true"]') && !e.target.closest('.term');
  const selected = String(getSelection() ?? '').trim() !== '';
  if (!field && !selected) e.preventDefault();
});

// ---------- resizable panels ----------

function size(k) {
  const [, def, min, max] = SIZES[k];
  const narrow = window.innerWidth < 1300 ? 0.85 : 1;
  return Math.round(Math.min(Math.max(state.sizes[k] ?? def * narrow, min), window.innerWidth * max));
}

function applySizes() {
  for (const k of Object.keys(SIZES)) document.documentElement.style.setProperty(SIZES[k][0], `${size(k)}px`);
  board.setLeftInset(leftCard() ? size('left') : 0);
}

let resizing = null;
document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest('[data-resize]');
  if (!h || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  h.setPointerCapture(e.pointerId);
  resizing = { k: h.dataset.resize, h };
  document.body.classList.add('resizing');
}, true);
document.addEventListener('pointermove', (e) => {
  if (!resizing) return;
  const k = resizing.k;
  const px = k === 'left' ? e.clientX - $('#layout').getBoundingClientRect().left
    : window.innerWidth - e.clientX;
  state.sizes[k] = px;
  applySizes();
});
document.addEventListener('pointerup', () => {
  if (!resizing) return;
  resizing = null;
  document.body.classList.remove('resizing');
  for (const k of Object.keys(state.sizes)) state.sizes[k] = size(k);
  localStorage.setItem('hotswap.sizes', JSON.stringify(state.sizes));
});
document.addEventListener('dblclick', (e) => {
  const li = e.target.closest('button, textarea, input') ? null : e.target.closest('#modal .col li.card[data-key]'); // null, not false: li?.x below
  if (li?.classList.contains('inreview')) {
    const item = itemByKey(li.dataset.key);
    if (item && ticketFor(state.squad, item)?.stage === 'review') toast('Its worker\'s change isn\'t merged yet: Accept and merge it on the card');
    else if (item) openItemReview(item);
    return;
  }
  if (li && itemByKey(li.dataset.key)) {
    // To do and Queued open Description & agent (title included, D138). A running card opens the
    // Terminal tab on its agent; a done one its history.
    const item = itemByKey(li.dataset.key);
    const col = columnOf(item, ticketFor(state.squad, item));
    if (col === 'InProgress' || (col === 'Decisions' && waitsFor(item).length)) openRunningTerminal(item);
    else if (col !== 'Done') editItemPref(item);
    else openCardHistory(li.dataset.key); // D115
    return;
  }
  const h = e.target.closest('[data-resize]');
  if (!h) return;
  delete state.sizes[h.dataset.resize];
  localStorage.setItem('hotswap.sizes', JSON.stringify(state.sizes));
  applySizes();
});
window.addEventListener('resize', applySizes);
applySizes();

// ---------- clicks shared by the panels ----------

document.addEventListener('click', (e) => {
  // A plain click on a work-item card opens or closes its full text.
  const card = !e.target.closest('button, input, textarea, select, a, code, .tdecide') && e.target.closest('li.card[data-key]');
  if (card) {
    const key = card.dataset.key;
    state.expanded.has(key) ? state.expanded.delete(key) : state.expanded.add(key);
    document.querySelectorAll(`li.card[data-key="${CSS.escape(key)}"]`).forEach((li) => { li.classList.toggle('open', state.expanded.has(key)); li.setAttribute('aria-expanded', state.expanded.has(key)); });
    return;
  }
  if (e.target.closest('[data-q-project]') && state.selected) { queueAdd(state.selected); return; }
  if (e.target.closest('[data-edit-next]')) { editNext(); return; }
  const stray = e.target.closest('[data-stray]');
  if (stray) { openSessionPane(stray.dataset.stray, stray.dataset.strayPane); return; }
  const lk = e.target.closest('[data-goto], [data-chain], [data-follow]');
  if (lk && !lk.closest('dialog.chainView')) {
    if (lk.dataset.goto) goToCard(lk.dataset.goto);
    else if (lk.dataset.chain) {
      const { parents, children } = neighbours(state.links, state.selected?.id, lk.dataset.chain);
      (parents.length + children.length ? openChain : goToCard)(lk.dataset.chain); // a history entry of an unlinked card: just show it
    }
    else followUp(lk.dataset.follow);
    return;
  }
  const unstick = e.target.closest('[data-unstick]');
  if (unstick) { const it = itemByKey(unstick.dataset.unstick); if (it) changeStatus(it, 'Ready'); return; }
  if (e.target.closest('[data-open]')) openModal();
});

// ---------- agents (layer 1: read-only) ----------

const STATUS_WORDS = { busy: 'working', idle: 'idle', blocked: 'waiting on you', parked: 'parked', stale: 'stale: no process' };
// D103: a quiet main agent with running subagents is waiting on them, not idle; stalled ones are called out.
const statusWord = (s, st = s.status) => {
  const w = STATUS_WORDS[st] ?? st, n = s.subagents ?? {};
  const plural = (k) => `${k} subagent${k === 1 ? '' : 's'}`;
  if (st === 'idle' && n.running) return `waiting on ${plural(n.running)}`;
  if (st === 'busy' && n.running) return `${w} +${plural(n.running)}`;
  if (st === 'idle' && n.idle) return `${w}, ${plural(n.idle)} stalled`;
  return w;
};
const RANK = { blocked: 3, busy: 2, idle: 1 };
const cardByName = (name) => [...state.cards.values()].find((c) => c.name === name);
const since = (iso) => {
  if (!iso) return '';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
/** The project a session is working in (from its recent tool calls), else where it started. */
const workingIn = (s) => s.working_in ?? s.project;
const lastSaid = (s) => (s.needs ? { who: s.agent, text: s.agent === 'codex' ? `waiting ${s.needs}` : `asked you: ${s.needs}` } : null)
  ?? [...s.feed].reverse().find((f) => f.who === s.agent) ?? s.feed[s.feed.length - 1];
const agentTag = (s) => (s.agent === 'codex' ? `<span class="tag">${esc(sessionService(s))}</span>` : '');

// ---------- plan usage meters ----------

function untilText(sec) {
  const m = Math.max(0, Math.round((sec * 1000 - Date.now()) / 60000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

/** Two soft rising notes: a run finished and waits for your review (D24). */
let chimeAc = null;
function doneChime() {
  if (state.settings.done_sound === false) return;
  try {
    const ac = chimeAc ??= new AudioContext();
    ac.resume?.();
    [[659.25, 0], [987.77, 0.13]].forEach(([f, at]) => {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + at;
      o.type = 'sine';
      o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      o.connect(g).connect(ac.destination);
      o.start(t); o.stop(t + 0.65);
    });
  } catch { /* audio is optional */ }
}

const WINDOWS = [['five_hour', '5H', 'hp', '5-hour'], ['seven_day', 'WK', 'sp', 'Weekly']];

function meterHtml(w, label, type, pace) {
  const known = !!w?.resets_at;
  const left = known ? Math.max(0, Math.min(100, 100 - w.used_percentage)) : 0;
  return `<span class="meter ${type}${known ? (left < 20 ? ' low' : '') : ' none'}"><span class="lbl">${label}</span>
    <span class="track"><i style="width:${left}%"></i></span><span class="val">${known ? Math.round(left) + '%' : '?'}</span>
    ${pace ? `<b class="pace${pace.state === 'over' ? ' over' : ''}" style="background:hsl(${Math.round(120 * (1 - pace.level))} 70% 50%)" title="${esc(paceText(pace))}"></b>` : ''}</span>`;
}

const dur = (sec) => {
  const m = Math.max(1, Math.round(sec / 60));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
};

/** What the pace dot says (D32): on track, near, or running out before the reset. */
function paceText(p) {
  if (!p) return 'Pace: not enough history yet';
  const rate = `${p.rate_per_hour < 10 ? p.rate_per_hour.toFixed(1) : Math.round(p.rate_per_hour)}%/h${p.basis === 'recent' ? ' recently' : ' on average'}`;
  if (p.eta_secs != null) return `At this pace (${rate}) the limit is hit in ${p.eta_secs ? dur(p.eta_secs) : 'no time'}, before it resets`;
  return `${p.state === 'near' ? 'Close: ' : 'On track: '}ending near ${Math.round(p.projected)}% at the reset (${rate})`;
}

function resetText(key, w) {
  if (!w) return 'no reading';
  const used = `${Math.round(w.used_percentage)}% used`;
  if (!w.resets_at) return `${used} · window has reset since the last reading`;
  const at = new Date(w.resets_at * 1000).toLocaleString([], { weekday: key === 'seven_day' ? 'short' : undefined, hour: 'numeric', minute: '2-digit' });
  return `${used} · resets ${at} (in ${untilText(w.resets_at)})`;
}

const ago = (u) => {
  const elapsed = u?.updated_at ? since(new Date(u.updated_at * 1000).toISOString()) : '';
  return elapsed === 'now' ? 'just now' : elapsed ? `${elapsed} ago` : '';
};

function serviceDetailsHtml() {
  return serviceStatuses().map((service) => {
    const { key, name, activity, usage, connection } = service;
    return `<section data-agent="${key}">
      <h4>${name}<span class="dim">${usage?.updated_at ? `as of ${ago(usage)}` : ''}</span></h4>
      <div class="service-details">${activityHtml(activity)}</div>
      ${connection ? `<div class="service-details ${connection.tone}">${connection.label}${connection.url ? ` · ${esc(connection.url)}` : ''}${connection.detail ? `<br>${esc(connection.detail)}` : ''}${connection.fleet ? `<br>${connection.fleet.online} online / ${connection.fleet.total} computers · ${connection.fleet.ram_gb.toFixed(1)} GB RAM · ${connection.fleet.vram_gb.toFixed(1)} GB VRAM` : ''}</div>`
        : usage ? WINDOWS.map(([win, label, type]) => `
          ${meterHtml(usage[win], label, type, usage.pace?.[win])}
          <div class="resets">${esc(resetText(win, usage[win]))}${usage.pace?.[win] ? `<br>${esc(paceText(usage.pace[win]))}` : ''}</div>`).join('')
          : '<div class="dim">No usage reading yet.</div>'}
    </section>`;
  }).join('');
}

function renderUsagePanel() {
  const panel = $('#usagePanel');
  panel.innerHTML = serviceDetailsHtml() + limitPanelHtml();
  $('#limitResume')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await guard(api.limitResumeNow()); toast('Resuming the paused sessions'); state.limits = await api.limitGuard(); } catch {}
    renderUsagePanel();
  });
  // D56: the same guard switch as Settings › Agents › Usage limit, next to its info here.
  $('#limitToggle')?.addEventListener('change', async (e) => {
    const on = e.target.checked;
    try {
      await guard(api.setLimitGuard(on, state.limits?.guard?.threshold ?? 97));
    } catch { e.target.checked = !on; }
    state.limits = await api.limitGuard();
    renderUsagePanel();
  });
}

const usageOpen = () => !$('#usagePanel').hidden;
let usageAnchor = null;
function toggleUsage(anchor = null) {
  const panel = $('#usagePanel');
  const box = $('#serviceBars');
  usageAnchor = anchor;
  panel.hidden = !anchor;
  box.querySelectorAll('[data-service]').forEach((button) => {
    button.setAttribute('aria-expanded', String(button.dataset.service === anchor));
  });
  if (anchor) {
    panel.style.left = `${Math.min(box.offsetLeft, Math.max(8, innerWidth - panel.offsetWidth - 8))}px`;
    renderUsagePanel();
  }
}
document.addEventListener('pointerdown', (e) => {
  if (usageOpen() && !e.target.closest('#usagePanel, #serviceBars')) toggleUsage();
});

async function pollUsage() {
  try { state.limits = await api.limitGuard(); } catch { /* keep the last */ }
  try { state.usage = await api.usage(); } catch { state.usage = null; }
  renderServiceBars();
  if (usageOpen()) renderUsagePanel();
}

let ollamaProbe = null;
async function pollOllama() {
  if (document.hidden || ollamaProbe) return;
  const host = state.settings.ollama_host || null;
  const probe = {};
  ollamaProbe = probe;
  let result;
  try {
    result = await api.testOllama(host, true);
  } catch {
    result = null;
  }
  if (ollamaProbe !== probe) return; // A settings change superseded this result.
  ollamaProbe = null;
  const herd = result?.kind?.startsWith('Ollama Herd') || (!result?.ok && state.ollamaConnection?.herd);
  state.ollamaConnection = { result, herd };
  renderServiceBars();
}

// D135: SubQ has no plan-usage reading, so the top bar shows what its API says: reachable,
// rate limited (the usage signal), or rejecting the key.
let subqProbe = null;
function subqConnection() {
  if (!state.models.subq_configured) return { tone: 'dim', label: 'Set up in Settings' };
  const r = state.subqConnection;
  if (!r) return { tone: 'dim', label: 'Checking…' };
  if (r.ok) return { tone: 'ok', label: 'Connected' };
  if (/rate limit/i.test(r.error)) return { tone: 'bad', label: 'Rate limited', detail: r.error };
  if (/rejected/i.test(r.error)) return { tone: 'bad', label: 'Key rejected', detail: r.error };
  return { tone: 'bad', label: 'Unavailable', detail: r.error };
}
async function pollSubq() {
  if (document.hidden || subqProbe || !state.models.subq_configured) return;
  const probe = subqProbe = {};
  let result;
  try { await api.testSubq(); result = { ok: true }; } catch (e) { result = { ok: false, error: String(e) }; }
  if (subqProbe !== probe) return;
  subqProbe = null;
  state.subqConnection = result;
  renderServiceBars();
}

// ---------- limit guard (D50) ----------
// The server pauses agents near the plan's usage limit (a Claude Code hook) and types a resume
// prompt into each once the limit resets. Here: the queue waits meanwhile, and the state shows.

const AGENT_NAMES = { claude: 'Claude', codex: 'Codex', ollama: 'Ollama', subq: 'SubQ' };
const agentOptions = selected => Object.entries(AGENT_NAMES)
  .map(([id, label]) => `<option value="${id}" ${id === selected ? 'selected' : ''}>${label}</option>`).join('');
const clock = (sec) => new Date(sec * 1000).toLocaleString([], { weekday: sec - Date.now() / 1000 > 86400 ? 'short' : undefined, hour: 'numeric', minute: '2-digit' });

function limitSummary(agent) {
  const L = state.limits;
  if (!L) return '';
  const held = L.holds.filter((h) => h.until > Date.now() / 1000 && (!agent || h.agent === agent)).map((h) => `${AGENT_NAMES[h.agent] ?? h.agent} ${h.window === 'five_hour' ? '5-hour' : 'weekly'} at ${Math.round(h.used)}%: paused until ${clock(h.until)} (in ${untilText(h.until)})`);
  const paused = !agent || agent === 'claude' ? L.paused : [];
  const n = paused.length;
  const next = Math.min(...paused.map(p => p.until));
  const when = next > Date.now() / 1000 ? 'next reset at ' + clock(next) : 'reset passed, checking for a live session';
  return [...held, n ? `${n} session${n === 1 ? '' : 's'} waiting to resume (${when})` : ''].filter(Boolean).join('\n');
}

function limitPanelHtml() {
  const L = state.limits;
  if (!L) return '';
  const g = L.guard;
  const busy = !!limitSummary();
  const kinds = { paused: 'paused', hit: 'hit the limit', override: 'you took over', resumed: 'resumed', dropped: 'not resumed' };
  const sess = (id) => { const s = state.sessions?.find((x) => x.session_id === id); return s ? (workingIn(s) ?? s.name ?? id.slice(0, 8)) : id.slice(0, 8); };
  const ev = L.events.slice(0, 4).map((e) => `<li>${esc(since(new Date(e.at * 1000).toISOString()))} · ${esc(sess(e.session_id))} ${esc(kinds[e.kind] ?? e.kind)}${e.note ? ` <span class="dim">(${esc(e.note)})</span>` : ''}</li>`).join('');
  return `<section class="limitguard">
    <h4>Limit guard <span class="dim">${g.enabled ? `on · pauses at ${g.threshold}%` : 'off'}</span>
      <label class="switch" title="Pause agents near the plan's usage limit and resume them after it resets"><input type="checkbox" id="limitToggle" ${g.enabled ? 'checked' : ''}><i></i></label></h4>
    <div class="resets">${busy ? esc(limitSummary()).replace(/\n/g, '<br>') : g.enabled ? 'Agents are paused just before the limit and resumed after it resets.' : 'Flip the switch to pause agents near the limit and resume them after it resets.'}</div>
    ${busy ? '<div class="row"><button class="small" id="limitResume" title="Stop pausing until this reset and resume the paused sessions now (they may hit the limit)">Resume now</button></div>' : ''}
    ${ev ? `<ul class="limitev small dim">${ev}</ul>` : ''}
  </section>`;
}

let pollingSessions = false;
async function pollSessions() {
  // One poll at a time: a slow one (ps/lsof on macOS) must not land after a newer one.
  if (pollingSessions) return;
  pollingSessions = true;
  try { await pollSessionsOnce(); } finally { pollingSessions = false; }
}

/** An agent running in Hot Swap's own tmux session (typed into the Terminal tab's shell, or a
 *  run placed there) moves, still running, to your session: your window named after the
 *  project, else the session you're attached to (F5). Each pane is tried once. */
function adoptAgents() {
  state.adoptTried ??= new Set();
  for (const s of state.sessions) {
    const pane = s.pane;
    if (!pane || !RANK[s.status] || !pane.target.startsWith('hotswap:') || state.adoptTried.has(pane.id)) continue;
    const card = workingIn(s) && cardByName(workingIn(s));
    if (!card) continue;
    state.adoptTried.add(pane.id);
    api.adoptPane(pane.id, card.id).then((at) => {
      if (!at) return; // nowhere better (no session of yours attached): it stays
      resetPane(pane.id); // the open view followed Hot Swap's session, not the pane
      const el = $('#modalAgents');
      if (el) el._html = el._skeleton = null; // force a redraw so the view mounts afresh
      if (state.modal) renderModalAgents();
      toast(`${s.agent} in ${card.name} moved to tmux ${at}, still running`);
    }).catch((e) => toast(`Couldn't move ${s.agent} in ${card.name}: ${e}`));
  }
}

let inventory, inventoryAt = 0;
// Installed agents and their models, cached 30 s. `fresh` asks again (an admin start must
// see whether Ollama answers now, not half a minute ago).
async function loadInventory(settings, fresh = false) {
  if (fresh || !inventory || inventory.host !== settings.ollama_host || Date.now() - inventoryAt > 30000) {
    const [models, deps] = await Promise.all([api.agentModels(), api.checkDeps()]);
    const available = new Set(deps.deps.filter(d => d.path).map(d => d.id));
    available.delete('ollama');
    if (!available.has('tmux')) available.delete('codex');
    // G7: Hot Swap's own loop drives Ollama, so it needs only tmux (and a model, checked by the router).
    if (available.has('tmux')) available.add('ollama');
    // D133: SubQ runs in Codex, or in the built-in loop when Codex is missing or Settings picks it.
    if (models.subq_configured && (available.has('codex') || (available.has('tmux') && settings.subq_harness !== 'codex'))) available.add('subq');
    inventory = { models, available, host: settings.ollama_host };
    inventoryAt = Date.now();
  }
  return inventory;
}
const retryAfter = new Map();
// Keep a project-limit deferral visible through its cooldown and retry attempts.
const projectLimitDeferrals = new Map();
let queueHints = new Map();
const queuePick = (ref) => state.settings.auto_route ? queueHints.get(prefKey(ref.project_id, ref.item_id))?.pick : '';
function paintQueueHints() {
  for (const row of document.querySelectorAll('#queue [data-route-key]')) {
    const hint = queueHints.get(row.dataset.routeKey);
    const status = row.querySelector('.route-status');
    const pick = row.querySelector('.route-pick');
    const text = hint && hint.auto === state.settings.auto_route ? hint.text : '';
    if (status.textContent !== text) status.textContent = text;
    status.title = text ? hint.title || text : '';
    status.classList.toggle('limit-held', !!text && hint.limit);
    status.classList.toggle('waits', !!text && hint.waits);
    if (!pick) continue;
    const label = hint?.pick ?? '';
    if (pick.textContent !== label) pick.textContent = label;
    pick.title = label ? `Auto-router pick: ${label}. Rechecked before start.` : '';
  }
}
function schedulerStatus(label, tone, detail = '') {
  state.scheduler = { label, tone, detail: [detail, ...projectLimitDeferrals.values()].filter(Boolean).join(' · ') };
  scheduler.render();
}

async function dispatchQueue() {
  const settings = await api.getSettings();
  state.settings.excluded_auto_models = settings.excluded_auto_models;
  if (state.settings.auto_route !== settings.auto_route) {
    state.settings.auto_route = settings.auto_route;
    renderConsole();
  }
  if (state.touring || state.advancing || state.savingConsole) return schedulerStatus('Paused', 'wait', 'Waiting for the board to settle');
  const snapshot = await api.getConsole();
  const changed = () => JSON.stringify(snapshot) !== JSON.stringify(state.console);
  if (changed()) {
    if (state.reviewNote || state.reviewItem || state.savingConsole) return schedulerStatus('Paused', 'wait', 'Waiting for review or changes to save');
    if (JSON.stringify(snapshot.active) !== JSON.stringify(state.console.active)) {
      resetReview();
      state.offer = null;
    }
    state.console = structuredClone(snapshot);
    state.consoleStale = true;
    const runs = [snapshot.active, ...snapshot.also];
    if (snapshot.handed_off.some(i => runs[i]?.project_id === state.selected?.id)) refreshOpenPlan();
  }
  if (state.consoleStale && !uiBusy()) { state.consoleStale = false; renderConsole(); }
  const { active, queue } = snapshot;
  const queuedProjects = new Set(queue.map(ref => ref.project_id));
  for (const id of projectLimitDeferrals.keys()) {
    if (!queuedProjects.has(id)) projectLimitDeferrals.delete(id);
  }
  const paused = () => settings.auto_route !== state.settings.auto_route || state.touring || state.advancing || state.savingConsole ||
    state.reviewNote || state.reviewItem || queueSel().length > 0 || state.editing || drag || document.querySelector('dialog[open]:not(.paneView, .schedulerView, .supervisorView)');
  if (!queue.length) return schedulerStatus('Idle', 'idle', 'Queue is empty');
  if (paused()) return schedulerStatus('Paused', 'wait', 'Waiting for the board to settle');
  const docked = active && (!active.run || active.squad) &&
    (active.squad ? 'A squad is in the active slot' : 'A task is docked for manual start');
  if (docked && !settings.auto_route) return schedulerStatus('Waiting', 'wait', docked);
  await loadInventory(settings);
  const [prefs, limits] = await Promise.all([api.getItemPrefs(), api.limitGuard()]);
  const usage = settings.auto_route || limits.paused.length || settings.queue_order === 'auto' ? await api.usage() : null;
  state.itemPrefs = prefs;
  const { busy, occupied, names, runningModels, running, pausedRuns } = capacity(snapshot, state.sessions, limits, Date.now());
  const affinity = new Map([active, ...snapshot.also].filter((a) => a?.run).map((a) => [a.project_id, a.run.agent]));
  const questions = new Set(state.questions.map(q => q.project_id));
  const fallback = active?.run?.agent ?? startPick().agent;
  const quiet = active && !settings.auto_route && quietFor(runState(active)) > STUCK_AFTER &&
    !limits.paused.some(p => p.session_id === runState(active).session?.session_id);
  for (const [key, until] of retryAfter) if (until <= Date.now()) retryAfter.delete(key);
  // H10: finished sessions that can take a matching task warm.
  const warm = warmSessions(state.sessions, settings.agent_modes, limits.paused);
  // route() says so itself; a manually assigned pick is checked here.
  const isWarm = (ref, p) => !!p.warm || (!settings.auto_route && !!p.agent &&
    (warm.get(ref.project_id) ?? []).some((w) => w.agent === p.agent && w.model === (p.model || '')));
  const ctx = { ...inventory, busy, runningModels, running, pausedRuns, affinity, warm, hierarchy: settings.hierarchy,
    agentModels: settings.agent_models, excludedAutoModels: settings.excluded_auto_models, maxActive: settings.max_active, usage, limits, failed: retryAfter, now: Date.now() / 1000 };
  const cands = [];
  const holds = new Set();
  const hints = new Map();
  for (const [index, ref] of queue.entries()) {
    const card = state.cards.get(ref.project_id);
    const pref = prefOfRef(ref);
    const pick = settings.auto_route ? route(ref, pref, card?.settings, ctx)
      : assigned(pref, card?.settings, settings, fallback, ctx);
    // An explicitly assigned task can run beside another model in this project.
    // Leave unassigned work serial within the project, including during startup.
    const projectBusy = names.has(card?.name) || occupied.has(ref.project_id);
    // H2: same-project runs may overlap when they all share this item's parallel group, nothing
    // earlier in the queue belongs to another group, and no usage hold is active.
    const mineRuns = [active, ...snapshot.also].filter((a, i) => a?.run && a.project_id === ref.project_id && !snapshot.handed_off.includes(i));
    const overlap = !!ref.par && !limits.holds.some(h => h.until > ctx.now) && mineRuns.length > 0 && mineRuns.every((a) => a.par === ref.par) &&
      !queue.slice(0, index).some((r) => r.project_id === ref.project_id && !r.run && r.par !== ref.par);
    const waiting = !card || ref.squad || questions.has(ref.project_id) || retryAfter.has(prefKey(ref.project_id, ref.item_id)) ||
      (!pick.pinned && projectBusy && !overlap && !projectHasRoom(snapshot, state.sessions, card) && !(quiet && active.project_id === ref.project_id && !names.has(card.name)));
    // H1: say what it waits for, and the agent/model it would get once its project is free
    // (planned without this project's own runs, which would otherwise block their provider).
    const retryAt = retryAfter.get(prefKey(ref.project_id, ref.item_id));
    const why = waiting ? waitReason(ref, { card, squad: ref.squad, question: questions.has(ref.project_id),
      retryMs: retryAt != null ? retryAt - Date.now() : null, runs: [active, ...snapshot.also].filter((a, i) => !snapshot.handed_off.includes(i)),
      sessions: state.sessions.filter((s) => ['busy', 'blocked'].includes(s.status) && card && (s.project === card.name || s.working_in === card.name)),
      ahead: queue.slice(0, index).filter((r) => r.project_id === ref.project_id) }) : null;
    let plan = pick;
    if (why && card && !ref.squad && projectBusy) {
      const free = capacity(snapshot, state.sessions, limits, Date.now(), { id: card.id, name: card.name });
      const later = { ...ctx, ...free };
      plan = settings.auto_route ? route(ref, pref, card.settings, later) : assigned(pref, card.settings, settings, fallback, later);
      // Manual routing names its assigned agent even while that agent is busy elsewhere.
      if (!settings.auto_route && !plan.agent && !plan.full) plan = selection(pref, card.settings, settings, fallback);
    }
    const lim = !waiting && pick.hold;
    const limText = lim ? `limit guard: ${AGENT_NAMES[lim.agent] ?? lim.agent} held until ${clock(lim.until)}` : '';
    const hold = why ? why.hold : pick.full ? 'Agent cap reached'
      : lim ? `Held by the limit guard until ${clock(lim.until)}`
      : !pick.agent ? 'No eligible agent has capacity' : '';
    if (hold && (hold !== 'Retry delay' || !projectLimitDeferrals.has(ref.project_id))) holds.add(hold);
    const planned = plan.agent ? plan.agent + ' / ' + (plan.model || 'default') : plan.full ? 'agent cap reached' : 'no agent free yet';
    // G11: remembered per item, so a redraw of the queue (or a paused check) keeps the line until it changes.
    const choice = settings.auto_route && card && !ref.squad && plan.agent
      ? `${AGENT_NAMES[plan.agent] ?? plan.agent} / ${plan.model || 'default'}` : '';
    const status = why ? why.text + (settings.auto_route ? '' : ` · plan: ${planned}`)
      : pick.full ? 'waiting · agent cap reached'
      : !pick.agent ? limText || 'waiting for capacity' : [settings.auto_route ? docked : planned, isWarm(ref, pick) && 'idle session ready'].filter(Boolean).join(' · ');
    hints.set(prefKey(ref.project_id, ref.item_id), {
      auto: settings.auto_route, pick: choice,
      text: [pick.tier, pick.pinned && 'pinned', status].filter(Boolean).join(' · '),
      limit: !!limText, waits: !!why,
      title: limText ? 'Held while the limit guard waits for the usage limit to reset'
        : why ? `Waiting: ${why.long ?? why.text}. Planned pick when it starts: ${planned} (rechecked at start against usage and free agents).` : '',
    });
    if (!waiting && pick.agent) cands.push({ index, ref, pick, pref, card, warm: isWarm(ref, pick) });
  }
  if (changed() || settings.auto_route !== state.settings.auto_route) return schedulerStatus('Waiting', 'wait', 'Queue changed during the check');
  queueHints = hints;
  paintQueueHints();
  if (docked) return schedulerStatus('Waiting', 'wait', docked);
  // H19: a parallel group of 2+ in an idle project starts as one Squad instead of one by one.
  if (!active && !limits.holds.some(h => h.until > ctx.now)) {
    for (const ref of queue) {
      const c = state.cards.get(ref.project_id);
      const group = squadBatch(queue, c, { busy: names.has(c?.name) || occupied.has(ref.project_id) });
      if (!group || group[0] !== ref || retryAfter.has('squad/' + c.id)) continue;
      const lead = startPick().agent;
      if (limits.paused.some(p => p.agent === lead)) break;
      const base = await api.base(c.id).catch(() => null);
      if (!base?.head) { retryAfter.set('squad/' + c.id, Date.now() + 600000); continue; }
      if (paused() || changed()) return schedulerStatus('Waiting', 'wait', 'Queue changed during the check');
      const worker = (r) => (['claude', 'codex'].includes(prefOfRef(r)?.agent) ? prefOfRef(r).agent : 'codex');
      const batch = { items: group.map(r => ({ item_id: r.item_id, label: r.label, worker: worker(r) })), base: base.head };
      state.advancing = true;
      try {
        state.console.queue = state.console.queue.filter(q => !group.some(r => sameRef(q, r)));
        state.console.active = { project_id: c.id, item_id: ref.item_id, label: `Squad: ${ref.label} (+${group.length - 1})`, squad: batch };
        await startActive(lead, modeFor(lead));
        schedulerStatus('Dispatched', 'busy', `Squad of ${group.length}`);
        toast(`Started a squad of ${group.length} · ${short(ref.label, 40)}`);
        return;
      } catch (e) {
        retryAfter.set('squad/' + c.id, Date.now() + 600000);
        schedulerStatus('Deferred', 'wait', String(e));
        return;
      } finally {
        state.advancing = false;
        state.console = await api.getConsole();
        renderConsole();
      }
    }
  }
  const next = chooseNext(cands, settings.queue_order, { usage, queue });
  if (paused()) return schedulerStatus('Paused', 'wait', 'Waiting for the board to settle');
  if (changed()) return schedulerStatus('Waiting', 'wait', 'Queue changed during the check');
  if (!next) return schedulerStatus(projectLimitDeferrals.size ? 'Deferred' : 'Waiting', 'wait', [...holds].join(' · '));
  const { index, pick: { agent, model }, pref, card } = next;
  state.advancing = true;
  if (!projectLimitDeferrals.has(card.id)) schedulerStatus('Starting', 'busy', queue[index].label);
  try {
    await api.routeRun(agent, settings.agent_modes[agent] ?? 'default', model,
      { auto_route: settings.auto_route, console: snapshot, index, pref: pref ?? null, project: card.settings, host: inventory.host, warm: !!next.warm });
    projectLimitDeferrals.delete(card.id);
    schedulerStatus('Dispatched', 'busy', queue[index].label);
    toast('Started · ' + agent + ' / ' + (model || 'default') + ' · ' + short(queue[index].label, 50));
    state.offer = null;
    resetReview();
  } catch (e) {
    const reason = String(e);
    const projectLimited = / at agent limit \d+, waiting for a compatible session$/.test(reason);
    const alreadyNotified = projectLimited && projectLimitDeferrals.has(card.id);
    if (projectLimited) projectLimitDeferrals.set(card.id, reason);
    schedulerStatus('Deferred', 'wait', projectLimited ? '' : reason);
    retryAfter.set(prefKey(card.id, queue[index].item_id), Date.now() + 15000);
    if (!/limit |changed|in progress/i.test(reason)) retryAfter.set(agent + '/' + model, Date.now() + 60000);
    if (!alreadyNotified && !/Start in progress|Queue changed/.test(reason)) toast('Auto start deferred · ' + reason);
  } finally {
    state.advancing = false;
    state.console = await api.getConsole();
    renderConsole();
    if (state.modal) loadDetail(true);
  }
}

const sessionService = (s) => s.model_provider ?? (s.ollama ? 'ollama' : s.agent);

function serviceStatuses() {
  return Object.entries(AGENT_NAMES).map(([key, label]) => {
    const counts = { busy: 0, wait: 0, error: 0, idle: 0 };
    for (const s of state.sessions) {
      if (sessionService(s) !== key) continue;
      if (s.status === 'blocked') counts.wait++;
      else if (/err|fail/i.test(s.status)) counts.error++;
      else if (s.status === 'busy' || s.status === 'idle') counts[s.status]++;
    }
    const words = { error: 'error', busy: 'working', wait: 'waiting on you', idle: 'idle' };
    const tone = Object.keys(words).find((k) => counts[k]) ?? 'idle';
    const summary = Object.keys(words).filter((k) => counts[k]).map((k) => `${counts[k]} ${words[k]}`).join(' · ');
    const activity = { tone, label: words[tone] + (counts[tone] > 1 ? ` ×${counts[tone]}` : ''), summary, waiting: counts.wait };
    const probe = key === 'ollama' ? state.ollamaConnection : null;
    const r = probe?.result;
    const connection = key === 'ollama' ? {
      tone: r?.ok ? 'ok' : r ? 'bad' : 'dim',
      label: r?.ok ? 'Connected' : r ? 'Unavailable' : probe ? 'Check failed' : 'Checking…',
      url: r?.url,
      detail: r?.ok ? `${r.models} model${r.models === 1 ? '' : 's'}` : r?.error,
      fleet: r?.herd_fleet,
    } : key === 'subq' ? {
      ...subqConnection(),
    } : null;
    return { key, name: probe?.herd ? 'Ollama Herd' : label, activity, connection, usage: state.usage?.[key] };
  });
}

const activityHtml = (a) => `<span class="alight ${a.tone}" title="${esc(a.summary || 'No active sessions')}"><i aria-hidden="true"></i><b>${a.label}</b></span>`;

function serviceBarsHtml(interactive = false) {
  return serviceStatuses().map(({ key, name, activity, connection, usage }) => {
    const w = usage?.five_hour;
    const pace = usage?.pace?.five_hour;
    const lim = interactive ? limitSummary(key) : '';
    const held = lim && state.limits.holds.some(h => h.agent === key && h.until > Date.now() / 1000);
    const measure = connection ? `<span class="${connection.tone}">${connection.label}</span>`
      : meterHtml(w, '5H', 'hp', pace);
    const title = [activity.summary || 'No active sessions', connection ? connection.detail : resetText('five_hour', w),
      pace && paceText(pace), lim].filter(Boolean).join('\n');
    const content = `<span class="service-name">${name}</span>${activityHtml(activity)}${measure}${held ? '<span class="warn" aria-label="Limit guard paused">⏸</span>' : ''}`;
    const control = interactive
      ? `<button type="button" class="service-content" data-service="${key}" aria-controls="usagePanel" aria-expanded="${usageAnchor === key}">${content}</button>`
      : `<div class="service-content">${content}</div>`;
    const waiting = activity.waiting;
    return `<div class="service-bar" title="${esc(title)}">${control}${interactive && waiting
      ? `<button type="button" class="service-wait" data-wait-agent="${key}" title="Show ${waiting} ${name} session${waiting === 1 ? '' : 's'} waiting on you" aria-label="Show ${name} sessions waiting on you">!</button>` : ''}</div>`;
  }).join('');
}

function renderServiceBars() {
  const box = $('#serviceBars');
  const html = serviceBarsHtml(true);
  if (box.dataset.sig === html) return;
  const focused = document.activeElement?.dataset.service;
  box.dataset.sig = html;
  box.innerHTML = html;
  if (focused) box.querySelector(`[data-service="${focused}"]`)?.focus();
}

$('#serviceBars').onclick = (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  if (button.dataset.service) {
    toggleUsage(usageAnchor === button.dataset.service ? null : button.dataset.service);
    if (usageAnchor) $('#usagePanel').querySelector(`[data-agent="${usageAnchor}"]`)?.scrollIntoView({ block: 'nearest' });
    return;
  }
  toggleUsage();
  const session = state.sessions.find((s) => s.status === 'blocked' && sessionService(s) === button.dataset.waitAgent);
  const card = session && cardByName(workingIn(session));
  if (!card) return;
  if (state.selected?.id !== card.id) board.select(card.id);
  openModal();
  state.modalTab = 'agents';
  renderModal();
};

async function pollSessionsOnce() {
  // A failed read keeps the last list rather than making every agent vanish.
  const firstLoad = !state.sessionsLoaded;
  let fresh = false;
  try { state.sessions = await api.sessions(); state.sessionsLoaded = fresh = true; } catch { /* keep state.sessions */ }
  if (fresh) {
    const sideSig = sideRunSignature(state.console.side_runs, state.sessions);
    if (sideSig !== state.sideSig) {
      state.sideSig = sideSig;
      if (!uiBusy()) renderConsole();
    }
  }
  adoptAgents();
  try { state.hookInstalled = await api.inboxHookInstalled(); } catch { state.hookInstalled = false; }
  const live = new Map();
  for (const s of state.sessions) {
    const card = workingIn(s) && cardByName(workingIn(s));
    if (!card) continue;
    const cur = live.get(card.id);
    if (s.status === 'stale') continue; // a dead registry entry: no light
    if (!cur || (RANK[s.status] ?? 0) > (RANK[cur] ?? 0)) live.set(card.id, s.status);
  }
  renderServiceBars();
  await loadQuestions();
  drawNeeds();
  if (fresh && state.modal && state.selected && !state.editing && !state.adding && !uiBusy() &&
      (state.modalDeploy !== deploySignature(deployState(state.selected)) || (state.modalTab === 'board' &&
        (firstLoad || waitSignature(state.modalWaits ?? []) !== waitSignature(projectWaits(state.selected, state.sessions, state.console)))))) {
    renderModal();
  }
  await loadSquad();
  for (const q of state.questions) if (state.cards.has(q.project_id)) live.set(q.project_id, 'blocked');
  if (!fresh) schedulerStatus('Unavailable', 'error', 'Could not refresh sessions');
  else if (state.touring) schedulerStatus('Paused', 'wait', 'Tutorial is open');
  else {
    try { await dispatchQueue(); } catch (e) {
      schedulerStatus('Unavailable', 'error', 'Queue check failed');
      console.warn('Queue check deferred', e);
    }
  }
  scheduler.render();
  if (state.console.active?.run) {
    const active = state.console.active;
    await loadReview();
    if (active !== state.console.active) return;
    const rs = runState(active);
    if (rs.ready) live.set(state.console.active.project_id, 'blocked'); // waits on your review
    // Chime when this run (this round of it) turns ready on its own, not on load.
    const round = `${rs.run.started_at}|${rs.run.sent_back_at ?? ''}`;
    if (rs.ready && state.readyWas?.round === round && !state.readyWas.ready) doneChime();
    state.readyWas = { round, ready: rs.ready };
    // Redraw only when something shown changed, so a half-typed note survives the refresh.
    if (runSig(rs) !== state.runSig && !uiBusy()) renderConsole();
  } else if (state.console.active) {
    const h = idleAll(state.console.active.project_id);
    const sig = h.length ? h.map((s) => `${s.session_id}:${s.status}`).join() : null;
    if (sig !== state.hereSig && !uiBusy()) { state.hereSig = sig; renderConsole(); }
  }
  // On the main board, a Sandbox case lights up while one of its experiments has an agent.
  if (!state.sandbox) {
    for (const c of state.cards.values()) {
      if (c.group && live.has(c.id)) {
        const box = [...state.cards.values()].find((b) => b.case && b.name === c.group);
        if (box && (!live.has(box.id) || live.get(c.id) === 'blocked')) live.set(box.id, live.get(c.id));
      }
    }
  }
  board.setLive(live);
  markPermission();
  renderLeftAgents();
  if (state.modal) renderModalAgents();
  sweepTerms(); // terminals whose panel was redrawn away (a hidden tab, a closed kanban)
}

/** A live agent with a tmux pane working in this project (the one most in need of you first). */
function liveHere(projectId) {
  const name = nameOf(projectId);
  return [...state.sessions]
    .filter((s) => s.pane && ['busy', 'idle', 'blocked'].includes(s.status) && workingIn(s) === name)
    .sort((a, b) => (RANK[b.status] ?? 0) - (RANK[a.status] ?? 0))[0] ?? null;
}

// A new card cannot interrupt another card or be delivered as a tool result.
function idleHere(projectId) { return idleAll(projectId)[0] ?? null; }
// Every agent a card may be handed to; H6: only truly idle ones (no subagents, no unfinished card).
function idleAll(projectId) {
  const name = nameOf(projectId);
  const { active, also = [], handed_off = [] } = state.console;
  return state.sessions.filter(s => s.pane && s.kind === 'interactive' && s.status === 'idle'
    && !s.needs && !s.subagents?.running && !s.subagents?.idle && workingIn(s) === name
    && !state.limits?.paused.some(p => p.session_id === s.session_id)
    && !s.messages?.some(m => !m.delivered_at)
    && !(state.console.side_runs ?? []).some((r) => r?.run?.pane === s.pane.id)
    && ![active, ...also].some((a, i) => a?.run?.pane === s.pane.id && !handed_off.includes(i)));
}

const runSig = (rs) => rs && JSON.stringify([rs.session?.status, rs.ready, state.review?.handoffs.length, state.review?.commits.length, state.review?.changes.length]);

function resetReview() {
  Object.assign(state, { review: null, reviewNote: '', reviewDone: undefined, runSig: null });
}

async function loadReview() {
  try { state.review = await api.review(); } catch { state.review = null; }
}

// Questions agents left with `hotswap ask`, under the active slot.
async function loadQuestions() {
  try { state.questions = await api.questions(); } catch { state.questions = []; }
  const el = $('#questions');
  // Redraw only when the list changes, so a half-typed answer survives the refresh.
  const key = state.questions.map((q) => q.id).join();
  if (el.dataset.key === key || uiBusy()) return;
  el.dataset.key = key;
  const drafts = {};
  el.querySelectorAll('form').forEach((f) => { drafts[f.dataset.q] = f.querySelector('input').value; });
  el.innerHTML = state.questions.length
    ? `<h3>Waiting on you <span class="n">${state.questions.length}</span></h3>${state.questions.map((q) => questionForm(q)).join('')}`
    : '';
  wireQuestions(el, drafts);
  drawNeeds();
  // The kanban's Decisions column follows the questions.
  if (state.selected && state.modal && !state.editing && !state.adding) renderModal();
}

/** A question with its answer box, in the console list or (`card`) on its kanban card (D36). */
function questionForm(q, card = false, big = false) {
  return `<form class="question${card ? ' oncard' : ''}" data-q="${esc(q.id)}">
    ${card ? '' : `<div><span class="proj">${esc(nameOf(q.project_id))}</span> <span class="dim">${esc(q.actor)} · ${since(q.at)}</span></div>`}
    <div class="qtext md">${renderMarkdown(q.text)}</div>
    <div class="row"><input type="text" placeholder="Answer…" maxlength="4000" autocomplete="off" aria-label="Answer to ${esc(short(q.text, 40))}">
      <button type="submit">Send</button>${big ? '' : '<button type="button" data-expand title="Open in a larger window">⤢</button>'}<button type="button" data-dismiss title="Dismiss without answering">✕</button></div>
  </form>`;
}

/** Answer / dismiss for the question forms under `root`; half-typed answers come back from `drafts`. */
function wireQuestions(root, drafts = state.qDrafts ?? {}, after = null) {
  root.querySelectorAll('form.question').forEach((f) => {
    const input = f.querySelector('input');
    input.value = drafts[f.dataset.q] ?? input.value;
    input.oninput = () => { (state.qDrafts ??= {})[f.dataset.q] = input.value; };
    const reply = async (text) => {
      try {
        const via = await api.answerQuestion(f.dataset.q, text);
        if (state.qDrafts) delete state.qDrafts[f.dataset.q];
        if (text) toast(via ? 'Answer sent to the session' : 'Answer saved (no session to send it to)');
        await loadQuestions();
        after?.();
      } catch (err) { toast(String(err)); }
    };
    f.onsubmit = (e) => { e.preventDefault(); if (input.value.trim()) reply(input.value.trim()); };
    f.querySelector('[data-dismiss]').onclick = () => reply('');
    const expand = f.querySelector('[data-expand]');
    if (expand) expand.onclick = () => openQuestionDialog(f.dataset.q);
    // A card is a button-like list item: typing in the answer box mustn't toggle or drag it.
    f.addEventListener('pointerdown', (e) => e.stopPropagation());
    f.addEventListener('click', (e) => e.stopPropagation());
    f.addEventListener('dblclick', (e) => e.stopPropagation());
    f.addEventListener('keydown', (e) => e.stopPropagation());
  });
}

/** The path in a `git status --porcelain` line (`XY path`, `XY old -> new`). */
const porcelainPath = (l) => { const p = l.slice(3); const i = p.lastIndexOf(' -> '); return i >= 0 ? p.slice(i + 4) : p; };

function paneButton(s) {
  if (!s.pane) return '';
  return `<button class="small" data-pane="${esc(s.pane.id)}" data-sid="${esc(s.session_id)}" title="View pane ${esc(s.pane.target)} fullscreen">pane ${esc(s.pane.label)}</button>`;
}

function openSessionPane(id, pane) {
  const current = () => state.sessions.find(s => s.session_id === id && s.pane?.id === pane);
  const session = current();
  if (!session) { toast('That session is no longer in this pane'); return; }
  showPane(session, current);
}

const TOAST_VIA = { queue: 'Queued in Codex', 'queue-closed': 'Queued in Codex: that session isn’t open, so it gets it when you resume it', tmux: 'Typed into the session' };
const VIA = { tmux: 'typed into its pane', queue: 'queued in Codex', 'queue-closed': 'queued in Codex (session closed)', PostToolUse: 'seen mid-turn', Stop: 'picked up when it stopped', UserPromptSubmit: 'with your next prompt there' };
const hhmm = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
/** Time today, else date and time. */
const hhmmOrDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? hhmm(iso) : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hhmm(iso)}`;
};

/** How a message to this session will travel (shown as the box's placeholder). */
function routeHint(s) {
  if (s.agent === 'codex' && s.kind === 'exec') return 'a codex exec run can’t take messages';
  if (s.agent === 'codex') return s.status === 'idle' ? 'Codex delivers it right away' : 'queued in Codex for its next turn';
  if (s.status === 'idle' && s.kind === 'interactive' && s.pane) return `typed into pane ${s.pane.label} right away`;
  if (!state.hookInstalled) return 'waits until the inbox hook is installed';
  if (s.status === 'parked' || s.status === 'stale') return 'delivered when it runs again';
  if (s.status === 'idle') return 'delivered with your next prompt there';
  return 'delivered at its next tool call';
}

/** The conversation, with runs of tool calls folded into one line. */
function thread(s) {
  const out = [];
  for (const f of s.feed) {
    const last = out[out.length - 1];
    if (f.who === 'tool') {
      if (last?.tools) last.tools.push(f.text);
      else out.push({ tools: [f.text] });
    } else out.push(f);
  }
  // Messages are whole; long ones fold to a few lines (click to unfold). The newest reply
  // from the agent starts unfolded, since that's usually what you're answering.
  const shown = out.slice(-8);
  const newest = shown.findLast((f) => !f.tools && f.who !== 'you');
  return shown.map((f) => {
    if (f.tools) return `<li class="tools" title="${esc(f.tools.join('\n'))}">⋯ ${f.tools.length} tool call${f.tools.length > 1 ? 's' : ''}</li>`;
    const key = `${s.session_id}|${f.at}|${f.text.length}`;
    const full = state.unfolded.has(key) !== (f === newest);
    return `<li class="w-${f.who}"><span class="who">${f.who === 'you' ? 'you' : esc(sessionService(s))}</span><div class="tx md ${full ? 'full' : ''}" data-fold="${esc(key)}" title="Click to ${full ? 'fold' : 'unfold'}">${renderMarkdown(f.text)}</div></li>`;
  }).join('')
    || '<li class="dim">Nothing said yet.</li>';
}

let draftTimer;
function saveDraft(session, text) {
  if (text) state.drafts[session] = text; else delete state.drafts[session];
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => localStorage.setItem('hotswap.drafts', JSON.stringify(state.drafts)), 300);
}

/** This project's sessions, shared by the left panel and modal Agents tabs. */
function renderLeftAgents() {
  const card = state.selected;
  if (!card) return;
  renderAgentsInto($('#leftAgents'), card);
  renderAgentBadges(card);
}

function renderModalAgents() {
  const card = state.selected;
  if (!card) return;
  renderAgentsInto($('#modalAgents'), card);
  renderAgentBadges(card);
}

function renderAgentBadges(card) {
  const mine = state.sessions.filter((s) => workingIn(s) === card.name || s.project === card.name);
  const waiting = mine.some((s) => s.status === 'blocked');
  for (const [tab, label] of [[$('#agentsTab'), 'Agents'], [$('#modalAgentsTab'), 'Terminal']]) {
    if (tab) tab.innerHTML = `${label}${mine.length ? ` <span class="n ${waiting ? 'warn' : ''}">${mine.length}</span>` : ''}`;
  }
}

/** The Terminal tab with no agent (F5): a shell at the project, in a tmux window named after
 *  it (one of yours if there is one, else in Hot Swap's own session, where Start finds it). */
function renderShell(el, card, ended = []) {
  state.shellPanes ??= {};
  const pane = state.shellPanes[card.id];
  if (pane === false) {
    el._html = el._skeleton = null;
    el.innerHTML = '<div class="dim small pad">No agent running. Shell closed. Reopen the kanban to try again.</div>';
    sweepTerms();
    return;
  }
  if (!pane) {
    el._html = el._skeleton = null;
    el.innerHTML = '<div class="dim small pad">Opening a shell…</div>';
    if (state.shellPanes[card.id] === undefined) {
      state.shellPanes[card.id] = null; // asking
      api.shellPane(card.id)
        .then((p) => { state.shellPanes[card.id] = p; })
        .catch((e) => { state.shellPanes[card.id] = undefined; el.innerHTML = `<div class="dim small pad">No agents running here, and no shell: ${esc(String(e))}</div>`; el._html = 'error'; })
        .finally(() => { if (state.selected?.id === card.id && el._html !== 'error') renderModalAgents(); });
    }
    return;
  }
  const gone = ended.length ? ` · ${ended.length} finished session${ended.length > 1 ? 's' : ''} in the Agents panel` : '';
  const html = `<div class="dim small">No agent running · shell in <code>${esc(card.path)}</code> (tmux pane ${esc(pane)}; Start runs the next agent here)${gone} <button class="small" data-close-pane="${esc(pane)}">Close pane</button></div>
    <div data-term="${esc(el.id)}:${esc(pane)}" data-tpane="${esc(pane)}"></div>`;
  if (el._html === html && el.firstChild) { sweepTerms(); return; }
  const focus = focusedTerm(el);
  el._html = html;
  el._skeleton = null;
  el.innerHTML = html;
  mountTerms(el, focus);
  sweepTerms();
}

// A shell view that ended (you typed exit, or its window closed): find or open the project's
// shell again and reconnect (F6).
const closingPanes = new Set();

/** A run's pane was closed by hand (G5). Without a handoff the run is dead: free its slot and
 *  mark the card Blocked with a reason, so it shows up needing attention instead of sitting in
 *  Running. A run that already logged its handoff stays for review. */
async function releaseClosedRun(pane) {
  const c = await api.getConsole();
  const side = (c.side_runs ?? []).find((r) => r?.run?.pane === pane);
  if (side) {
    try { await api.dismissSideRun(side.project_id, side.item_id); } catch { /* keep the row for manual dismiss */ }
    state.console = await api.getConsole();
    renderConsole();
  }
  const runs = [c.active, ...(c.also ?? [])];
  const i = runs.findIndex((r) => r?.run?.pane === pane);
  if (i < 0 || c.handed_off?.includes(i) || runs[i].squad) return;
  const ref = runs[i];
  const [source, id] = (ref.item_id ?? '').split('#');
  if (id) {
    const { records } = await api.detail(ref.project_id);
    const item = records.items.find((x) => x.source === source && x.id === id);
    if (item?.status === 'InProgress') {
      await api.setItemStatus({ project_id: ref.project_id, source, item_id: id, line: item.line, status: 'Blocked', note: 'agent pane closed before a handoff', reopened: false });
    }
  }
  const drop = (r) => !sameRef(r, ref);
  state.console = { ...c, active: runs[0]?.run?.pane === pane ? null : c.active, also: (c.also ?? []).filter(drop) };
  if (!state.console.active) promoteRun();
  await saveConsole();
  toast(`${nameOf(ref.project_id)} ${id ?? ''}: pane closed with no handoff, card marked blocked`);
  if (state.selected?.id === ref.project_id) await loadDetail();
  loadBoard();
}
onPaneClosed(releaseClosedRun);
onViewEnd((pane) => {
  const id = Object.keys(state.shellPanes ?? {}).find((k) => state.shellPanes[k] === pane);
  if (!id || closingPanes.has(pane)) return;
  delete state.shellPanes[id];
  // A shell that dies straight away (a broken shell, tmux gone) mustn't reconnect in a loop.
  state.shellRetry ??= {};
  const now = Date.now(), last = state.shellRetry[id] ?? 0;
  state.shellRetry[id] = now;
  if (now - last < 5000) state.shellPanes[id] = false; // stop: the next kanban open asks again
  if (state.modal && state.selected?.id === id) setTimeout(renderModalAgents, 300);
});

function renderAgentsInto(el, card) {
  if (!el || !card) return;
  const mine = state.sessions.filter((s) => workingIn(s) === card.name || s.project === card.name);
  if (el.hidden) return;
  // Nothing running (no agent, or only finished ones): the project's shell (F5, F6). The tab
  // follows the sessions poll, so it comes back here by itself once an agent is done.
  if (el.id === 'modalAgents' && !mine.some((s) => RANK[s.status])) { renderShell(el, card, mine); return; }
  if (!mine.length) { el._html = el._skeleton = null; el.innerHTML = '<div class="dim small pad">No agents running in this project.</div>'; return; }
  // Unsent text lives in state.drafts (and localStorage), so it survives refreshes, switching
  // projects or tabs, and restarts. Keep the caret too.
  const focused = el.contains(document.activeElement) ? document.activeElement?.dataset?.draft : null;
  const caret = focused ? document.activeElement.selectionStart : null;
  // The redraw replaces the textarea, so keep the height the user dragged it to (remembered).
  const dragged = el.querySelector('textarea[data-draft]')?.style.height;
  if (dragged && dragged !== state.msgH) { state.msgH = dragged; try { localStorage.setItem('hotswap.msgH', dragged); } catch {} }
  state.msgH ??= localStorage.getItem('hotswap.msgH') ?? '';
  // Each open thread keeps its scroll: pinned to the bottom only if it was there (or is new).
  const scrolls = {};
  el.querySelectorAll('ul.thread[data-sid]').forEach((t) => { scrolls[t.dataset.sid] = t.scrollHeight - t.scrollTop - t.clientHeight < 8 ? null : t.scrollTop; });
  const termFocus = focusedTerm(el);
  // `live` false: the same markup with the status left out, to tell a status change (patched
  // in place below) from a real change (redrawn).
  const expanded = mine.find(s => s.session_id === state.openSession) ?? (state.openSession === '' ? null : mine[0]);
  const build = (live) => `<ul class="agents">${mine.map((s) => {
      const status = live ? s.status : '';
      // Every session with a pane shows its terminal until folded.
      const inPane = !!s.pane && el.id === 'modalAgents';
      const open = inPane ? !state.paneClosed.has(s.session_id) : s === expanded;
      const term = open && inPane;
      const waiting = s.messages.filter((m) => !m.delivered_at);
      const lastSent = [...s.messages].reverse().find((m) => m.delivered_at);
      return `<li class="ag st-${esc(status)} ${open ? 'open' : ''}" data-sid="${esc(s.session_id)}">
        <div class="head" data-session="${esc(s.session_id)}" title="${esc(s.cwd)}">
          <i class="dot"></i>${agentTag(s)}<span class="nm">${esc(s.name ?? s.id)}</span>
          <span class="st">${esc(statusWord(s, status))}${s.updated && !term ? ` · ${since(s.updated)}` : ''}</span>
          ${inPane ? `<button class="small" data-close-pane="${esc(s.pane.id)}">Close pane</button>` : ''}
          ${paneButton(s)}
        </div>
        ${workingIn(s) !== card.name ? `<div class="said">working in ${esc(workingIn(s))}</div>` : ''}
        ${!open ? (lastSaid(s) ? `<div class="said">${esc(lastSaid(s).text)}</div>` : '') : term ? `
          <div data-term="${esc(el.id)}:${esc(s.pane.id)}" data-tpane="${esc(s.pane.id)}"></div>` : `
          <ul class="thread" data-sid="${esc(s.session_id)}">${thread(s)}</ul>
          ${s.needs ? `<div class="needs">${esc(lastSaid(s).text)}</div>` : ''}
          ${waiting.map((m) => `<div class="pending" title="${esc(m.text)}">⏳ ${esc(m.text)}</div>`).join('')}
          ${s.status === 'parked' ? `<div class="said">Not running. Resume with <code>claude respawn ${esc(s.id)}</code>.</div>` : ''}
          ${s.kind === 'exec' ? '<div class="said">A one-off codex exec run: it can\'t take messages.</div>' : `
          <form class="sendmsg" data-send="${esc(s.session_id)}" data-agent="${esc(s.agent)}">
            <textarea data-draft="${esc(s.session_id)}" rows="3" maxlength="4000" placeholder="Message ${esc(s.agent)}: ${esc(routeHint(s))}  (Enter sends, Shift+Enter new line)"></textarea>
            <div class="row"><span class="dim small">${lastSent ? `✓ ${esc(VIA[lastSent.via] ?? 'delivered')} ${hhmm(lastSent.delivered_at)}` : ''}</span><button type="submit">Send</button></div>
          </form>`}`}
      </li>`;
    }).join('')}</ul>`;
  const html = build(true), skeleton = build(false);
  // Nothing changed, or only statuses: leave the DOM alone (a terminal keeps its focus, a box
  // its text) and patch the status dots and words.
  if (el._skeleton === skeleton && el.firstChild) {
    if (el._html !== html) {
      for (const s of mine) {
        const li = el.querySelector(`li.ag[data-sid="${CSS.escape(s.session_id)}"]`);
        if (!li) continue;
        li.className = li.className.replace(/\bst-\S*/, `st-${s.status}`);
        const st = li.querySelector('.head .st');
        if (st) st.textContent = st.textContent.replace(/^[^·]*/, statusWord(s) + (st.textContent.includes('·') ? ' ' : ''));
      }
      el._html = html;
    }
    sweepTerms();
    return;
  }
  el._html = html;
  el._skeleton = skeleton;
  el.innerHTML = html;
  // A session in a tmux pane is its live terminal (D38): the views survive this redraw.
  mountTerms(el, termFocus);
  sweepTerms();
  el.querySelectorAll('ul.thread').forEach((t) => { t.scrollTop = scrolls[t.dataset.sid] ?? t.scrollHeight; });
  el.querySelectorAll('[data-fold]').forEach((t) => {
    t.onclick = () => {
      if (getSelection().toString()) return; // selecting text, not folding
      const k = t.dataset.fold;
      state.unfolded.has(k) ? state.unfolded.delete(k) : state.unfolded.add(k);
      renderAgentsInto(el, card);
    };
  });
  el.querySelectorAll('textarea[data-draft]').forEach((i) => {
    i.value = state.drafts[i.dataset.draft] ?? '';
    if (state.msgH) i.style.height = state.msgH;
    i.oninput = () => saveDraft(i.dataset.draft, i.value);
    if (i.dataset.draft === focused) { i.focus(); if (caret != null) i.setSelectionRange(caret, caret); }
    i.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); i.form.requestSubmit(); } };
  });
  el.querySelectorAll('form[data-send]').forEach((f) => {
    f.onsubmit = async (e) => {
      e.preventDefault();
      const input = f.querySelector('textarea');
      const text = input.value.trim();
      if (!text) return;
      input.disabled = true;
      try {
        const r = await api.sendMessage(f.dataset.send, text, f.dataset.agent || null);
        input.value = '';
        saveDraft(f.dataset.send, '');
        toast(TOAST_VIA[r.via] ?? 'Queued: delivered at its next tool call or stop');
        await pollSessions();
      } catch (err) {
        toast(String(err));
      } finally {
        input.disabled = false;
        el.querySelector(`textarea[data-draft="${CSS.escape(f.dataset.send)}"]`)?.focus();
      }
    };
  });
}

// The phase tabs scroll sideways with the plain wheel too.
document.addEventListener('wheel', (e) => {
  const nav = e.target.closest?.('.phasetabs');
  if (!nav || e.ctrlKey || nav.scrollWidth <= nav.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault();
  nav.scrollLeft += e.deltaY;
}, { passive: false });

document.addEventListener('click', (e) => {
  const wait = e.target.closest('[data-wait-session]');
  if (wait) {
    state.openSession = wait.dataset.waitSession;
    state.modalTab = 'agents';
    renderModal();
    return;
  }
  const del = e.target.closest('[data-unstick-del]');
  if (del) {
    e.stopPropagation();
    const pane = del.dataset.unstickDel;
    if (closingPanes.has(pane)) return;
    closingPanes.add(pane);
    confirmPaneClose(pane, () => del.isConnected).then(closed => {
      if (!closed) return;
      if (Array.isArray(unstickRes)) unstickRes = unstickRes.filter(f => f.pane !== pane);
      renderSettings();
    }).catch(err => toast(String(err))).finally(() => closingPanes.delete(pane));
    return;
  }
  const pane = e.target.closest('[data-pane]');
  if (pane) { e.stopPropagation(); openSessionPane(pane.dataset.sid, pane.dataset.pane); return; }
  const close = e.target.closest('[data-close-pane]');
  if (close) {
    e.stopPropagation();
    const pane = close.dataset.closePane;
    if (closingPanes.has(pane)) return;
    const shells = state.shellPanes;
    const id = Object.keys(shells ?? {}).find(k => shells[k] === pane);
    closingPanes.add(pane);
    confirmPaneClose(pane, () => close.isConnected).then(closed => {
      if (!closed) return;
      if (id) shells[id] = false; // don't auto-reopen a deliberately closed shell
      const sid = close.closest('[data-session]')?.dataset.session;
      if (sid) state.paneClosed.add(sid);
      if (state.modal) renderModalAgents();
    }).catch(err => toast(String(err))).finally(() => closingPanes.delete(pane));
    return;
  }
  const head = e.target.closest('[data-session]');
  if (head && head.closest('#modalAgents') && head.querySelector('[data-close-pane]')) {
    const id = head.dataset.session;
    state.paneClosed.has(id) ? state.paneClosed.delete(id) : state.paneClosed.add(id);
    renderModalAgents();
    return;
  }
  if (head) {
    // '' = explicitly closed (null = default: a lone session starts open)
    const isOpen = head.closest('li').classList.contains('open');
    state.openSession = isOpen ? '' : head.dataset.session;
    renderLeftAgents();
    if (state.modal) renderModalAgents();
    return;
  }
}, true);

// ---------- right-click menu ----------

/** Phone: the moves a drag does on a desktop, as menu entries (D45). */
function mobileCardEntries(item, col) {
  const e = [];
  if (col === 'Ready' || col === 'Queued') e.push(['m:edit', 'Edit text']);
  if (col === 'Review' && item.status === 'Review') e.push(['m:review', 'Review: accept or send back…']);
  if (col === 'InProgress' || (col === 'Decisions' && waitsFor(item).length)) e.push(['m:term', 'Open its terminal']);
  if (col === 'Decisions' && questionsFor(item).length) e.push(['m:answer', 'Answer its question…']);
  if (col === 'Ready' || col === 'Queued') e.push(['m:start', 'Start it now (active slot)']);
  if (col === 'Ready') e.push(['m:col:Queued', 'Queue it']);
  if (col === 'Queued') e.push(['m:col:Ready', 'Back to To do']);
  if (col === 'Ready' || col === 'Queued' || col === 'InProgress') e.push(['m:col:Done', 'Mark done']);
  if (col === 'Done') e.push(['m:col:Review', 'Back to Review'], ['m:col:Ready', 'Reopen (To do)']);
  return e;
}
function mobileCardCmd(cmd, item) {
  const sheet = () => $('#console').classList.add('sheet');
  if (cmd === 'edit') editCard(itemKey(item));
  else if (cmd === 'review') { openItemReview(item); sheet(); }
  else if (cmd === 'term') openRunningTerminal(item);
  else if (cmd === 'answer') { state.expanded.add(itemKey(item)); renderModal(); }
  else if (cmd === 'start') { dockRef(makeRef(state.selected, item)); sheet(); }
  else if (cmd.startsWith('col:')) toColumn(item, cmd.slice(4));
}

const COLOR_NAMES = Object.keys(SHELL_COLORS).filter((c) => c !== 'neutral');

function openContext(cards, x, y) {
  $('#tip').hidden = true;
  const m = $('#ctxmenu');
  const one = cards.length === 1 ? cards[0] : null;
  const shells = new Set(cards.map((c) => (c.shell === 'neutral' ? '' : c.shell)));
  const current = shells.size === 1 ? [...shells][0] : null; // shared colour, if any
  const allHidden = cards.length && cards.every((c) => c.hidden);
  const item = (cmd, label, key = '', extra = '') => `<button role="menuitem" data-cmd="${cmd}" ${extra}><span>${label}</span>${key ? `<kbd>${key}</kbd>` : ''}</button>`;
  m.innerHTML = cards.length
    ? `<div class="ctx-head">${one ? `${one.is_group ? (one.parent ? 'Subgroup ' : 'Group ') : ''}${esc(one.name)}` : `${cards.length} cartridges`}</div>
      ${one && !one.is_group ? item('open', 'Open board', 'Enter') : ''}
      ${one?.is_group ? '' : item('queue', cards.length > 1 ? `Queue ${cards.length} next steps` : 'Queue its next step', 'Q')}
      <div class="ctx-sep"></div>
      <div class="ctx-colors" role="group" aria-label="Colour">
        <span class="dim">Colour</span>
        <div class="sw">${COLOR_NAMES.map((c) => `<button data-color="${c}" class="${current === c ? 'on' : ''}" title="${c}" style="background:${'#' + SHELL_COLORS[c].toString(16).padStart(6, '0')}"></button>`).join('')}
          <button data-color="" class="reset ${current === '' ? 'on' : ''}" title="No colour: removes it from the folder's KDE settings too">↺</button></div>
      </div>
      <div class="ctx-sep"></div>
      ${item('hide', allHidden ? 'Unhide' : 'Hide', 'H')}
      ${one && !one.case && !one.external ? item('rename', one.is_group ? 'Rename group…' : 'Rename…') : ''}
      ${one && (one.is_group || canGroup(one)) ? item('group', one.is_group ? 'Ungroup (back to one project)' : one.parent ? 'Make it a subgroup' : 'Make it a group') : ''}
      ${one?.group ? item('promote', 'Upgrade Project (move to ~/Projects)') : ''}
      ${one && !one.group && !one.case && !one.external && !one.parent && !one.is_group && [...state.cards.values()].some((c) => c.case) ? item('demote', 'Move to the sandbox') : ''}
      ${one && !one.is_group && !one.case ? item('psettings', 'Project settings…') : ''}
      ${one?.is_group ? item('newInGroup', 'New project here…') : ''}
      ${one?.is_group ? item('grid', 'Shelf grid size…') : ''}
      ${one?.is_group && !one.parent && board.racks.active() ? item('turn90', 'Turn shelf 90°') + (one.layout?.fallen ? item('standup', 'Stand shelf up') : '') + (one.layout?.yaw ? item('straight', 'Straighten shelf') : '') : ''}
      ${one ? item('external', `${one.external ? '✓ ' : ''}External (not mine)`) : ''}
      ${one?.linked ? item('unlink', 'Remove from the board (keeps the folder)') : ''}
      ${one ? item('folder', 'Open in file browser') : ''}
      ${one ? item('copy', 'Copy path') : ''}`
    : `<div class="ctx-head">Board</div>
      ${item('newProject', state.sandbox ? 'New experiment…' : 'New project…')}
      ${state.sandbox ? '' : item('addFolder', 'Add a folder from elsewhere…')}
      ${mobileOn() ? '' : `${item('selectAll', 'Select all')}
      ${item('tidy', 'Tidy', 'T')}
      ${item('fit', 'Frame all', 'F')}
      ${item('resetView', 'Reset view', 'Home')}`}
      ${item('showHidden', `${state.showHidden ? '✓ ' : ''}Show hidden`)}
      ${item('rescan', 'Rescan projects', 'R')}`;
  m.hidden = false;
  // Keep it inside the window.
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, window.innerWidth - r.width - 6)}px`;
  m.style.top = `${Math.min(y, window.innerHeight - r.height - 6)}px`;
  m._cards = cards;
  m._run = null;
  m._at = { x, y };
  m.querySelector('button')?.focus({ preventScroll: true });
}

/** A folder picker (D28): browse the folders on this machine (the server's, in a browser) and
 *  choose one. Resolves to its path, or null. */
function pickFolder({ title = 'Choose a folder', start = '', action = 'Choose this folder' } = {}) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'prefdlg pickdlg';
    dlg.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3>
      <div class="row pickpath"><button type="button" data-up title="Up one folder">↑</button><input type="text" id="pickPath" aria-label="Folder" spellcheck="false"><button type="button" data-go>Go</button></div>
      <div class="picklist" id="pickList" tabindex="0"></div>
      <div class="row"><label class="small"><input type="checkbox" id="pickHidden"> hidden folders</label><span class="dim small" id="pickErr"></span></div>
      <div class="row"><button value="ok" class="primary" id="pickOk">${esc(action)}</button><button value="cancel" formnovalidate>Cancel</button></div></form>`;
    document.body.append(dlg);
    let cur = '';
    const go = async (path) => {
      try {
        const l = await api.browseDir(path, dlg.querySelector('#pickHidden').checked);
        cur = l.path;
        dlg.querySelector('#pickPath').value = l.path;
        dlg.querySelector('#pickErr').textContent = '';
        dlg.querySelector('#pickList').innerHTML = l.dirs.map((d) => `<button type="button" class="pickrow" data-p="${esc(d.path)}">${d.project ? '◆' : '▸'} ${esc(d.name)}</button>`).join('') || '<div class="dim small">No folders here.</div>';
        dlg.querySelectorAll('.pickrow').forEach((b) => { b.ondblclick = () => go(b.dataset.p); b.onclick = () => go(b.dataset.p); });
        dlg.querySelector('[data-up]').onclick = () => l.parent && go(l.parent);
      } catch (e) { dlg.querySelector('#pickErr').textContent = String(e); }
    };
    dlg.querySelector('[data-go]').onclick = () => go(dlg.querySelector('#pickPath').value);
    dlg.querySelector('#pickPath').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.target.value); } };
    dlg.querySelector('#pickHidden').onchange = () => go(cur);
    dlg.onclose = () => { const ok = dlg.returnValue === 'ok'; dlg.remove(); resolve(ok ? cur : null); };
    go(start);
    dlg.showModal();
  });
}

/** Add a folder from anywhere as a project (a link in the projects folder, named after it). */
async function addExistingFolder() {
  const path = await pickFolder({ title: 'Add a project folder', start: state.paths?.root ?? '', action: 'Add as a project' });
  if (!path) return;
  try {
    const name = await guard(api.addProject(path));
    await loadBoard();
    toast(`Added ${name} (a link in ${state.paths?.root})`);
  } catch { /* guard showed it */ }
}

/** New project (F4): a small form at `at` (screen point, where the cart will land) or under the
 *  top bar's + button. On the sandbox board it makes a mini in that case. */
function openNewProject(at = null, group = null, sandbox = state.sandbox) {
  const maxFolderBytes = 255;
  const maxStepTitle = 297; // The plan reader counts the starter card's "A1 " within its 300-character limit.
  const box = $('#newProject');
  const where = sandbox ? `${state.paths?.root ?? '~/Projects'}/${sandbox}` : `${state.paths?.root ?? '~/Projects'}${group ? `/${group.name}` : ''}`;
  box.innerHTML = `<form>
    <div class="ctx-head">${sandbox ? 'New experiment' : group ? `New project in ${esc(group.name.split('/').pop())}` : 'New project'} <span class="dim">in ${esc(where)}</span></div>
    <input name="name" type="text" placeholder="Project title (folder name)" aria-label="Project title" maxlength="${maxFolderBytes}" autocomplete="off" required>
    <textarea name="description" rows="4" placeholder="Project description (optional, saved in README.md)" aria-label="Project description"></textarea>
    <input name="first" type="text" placeholder="First step title (optional)" aria-label="First step title" title="Up to ${maxStepTitle} characters" maxlength="${maxStepTitle}" autocomplete="off">
    <label><input name="git" type="checkbox" ${sandbox ? '' : 'checked'}> git init</label>
    <label><input name="plan" type="checkbox" ${sandbox ? '' : 'checked'}> Start a plan (plan/PLAN.md)</label>
    <div class="err dim" hidden></div>
    <div class="row"><button type="button" data-x>Cancel</button><button type="submit" class="primary">Create</button></div>
  </form>`;
  box.hidden = false;
  const r = box.getBoundingClientRect();
  const x = at?.x ?? window.innerWidth - r.width - 12, y = at?.y ?? 54;
  box.style.left = `${Math.max(6, Math.min(x, window.innerWidth - r.width - 6))}px`;
  box.style.top = `${Math.max(6, Math.min(y, window.innerHeight - r.height - 6))}px`;
  const form = box.querySelector('form');
  const close = () => { box.hidden = true; $('#stage').focus(); };
  form.querySelector('[data-x]').onclick = close;
  form.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  form.name.oninput = () => {
    const bytes = new TextEncoder().encode(form.name.value.trim()).length;
    form.name.setCustomValidity(bytes > maxFolderBytes ? `Shorten the project title to fit in ${maxFolderBytes} UTF-8 bytes.` : '');
  };
  // A first step only means something with a plan to put it in.
  form.first.oninput = () => { if (form.first.value.trim()) form.plan.checked = true; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const errEl = form.querySelector('.err');
    let name;
    try {
      name = await api.createProject({
        name: form.name.value,
        description: form.description.value,
        case: sandbox,
        group: group?.name ?? null,
        git: form.git.checked,
        plan: form.plan.checked,
        first_step: form.first.value.trim() || null,
      });
    } catch (err) { errEl.textContent = String(err); errEl.hidden = false; return; }
    close();
    await loadBoard();
    const card = [...state.cards.values()].find((c) => c.name === name);
    if (!card) return;
    const p = !group && at && board.floorAt(at.x, at.y); // in a group it goes to its shelf
    if (p) board.placeAt(card.id, p.x, p.z);
    board.select(card.id);
    toast(`Created ${name}`);
  };
  form.name.focus();
}

/** The toast's tail after a move or rename: which agents were told the new path. */
function movedNote(r) {
  const told = r.told ? ` · told ${r.told} agent${r.told > 1 ? 's' : ''} working there` : '';
  return told + (r.untold.length ? ` · couldn't tell ${r.untold.join('; ')}` : '');
}

/** Rename a project's folder (F2): a one-field form in the same popover as New project. */
function openRename(card, at = null) {
  const box = $('#newProject');
  const short = card.name.split('/').pop();
  box.innerHTML = `<form>
    <div class="ctx-head">Rename ${esc(short)} <span class="dim">the folder moves; id, plan and history stay. Agents working there are told.</span></div>
    <input name="name" type="text" value="${esc(short)}" autocomplete="off" required>
    <div class="err" hidden></div>
    <div class="row"><button type="button" data-x>Cancel</button><button type="submit" class="primary">Rename</button></div>
  </form>`;
  box.hidden = false;
  const r = box.getBoundingClientRect();
  box.style.left = `${Math.max(6, Math.min(at?.x ?? 200, window.innerWidth - r.width - 6))}px`;
  box.style.top = `${Math.max(6, Math.min(at?.y ?? 54, window.innerHeight - r.height - 6))}px`;
  const form = box.querySelector('form');
  const close = () => { box.hidden = true; $('#stage').focus(); };
  form.querySelector('[data-x]').onclick = close;
  form.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const name = form.name.value.trim();
    if (name === short) { close(); return; }
    let res;
    try { res = await api.moveProject(card.id, 'rename', name); }
    catch (err) { const el = form.querySelector('.err'); el.textContent = String(err); el.hidden = false; return; }
    close();
    await loadBoard();
    board.select(card.id);
    toast(`Renamed to ${res.name}${movedNote(res)}`);
  };
  form.name.focus();
  form.name.select();
}

/** A small menu of its own entries (the kanban's column menu); `run` gets the chosen command. */
function openMenu(head, entries, x, y, run) {
  const m = $('#ctxmenu');
  m.innerHTML = `<div class="ctx-head">${esc(head)}</div>${entries.map(([cmd, label]) => `<button role="menuitem" data-cmd="${cmd}"><span>${esc(label)}</span></button>`).join('')}`;
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, window.innerWidth - r.width - 6)}px`;
  m.style.top = `${Math.min(y, window.innerHeight - r.height - 6)}px`;
  m._cards = [];
  m._run = run;
  m.querySelector('button')?.focus({ preventScroll: true });
}

const ctxOpen = () => !$('#ctxmenu').hidden;
function closeContext() { $('#ctxmenu').hidden = true; }

$('#ctxmenu').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const run = $('#ctxmenu')._run;
  $('#ctxmenu')._run = null;
  if (run) { closeContext(); run(b.dataset.cmd); return; }
  const cards = $('#ctxmenu')._cards ?? [];
  const at = $('#ctxmenu')._at;
  const ids = cards.map((c) => c.id);
  closeContext();
  if (b.dataset.color !== undefined) {
    const r = await guard(api.setColor(ids, b.dataset.color || null));
    await loadBoard();
    const notes = [];
    if (r.hotswap_only.length) notes.push(`${r.hotswap_only.join(', ')}: external, colour kept in Hot Swap only`);
    if (r.failed.length) notes.push(`couldn't write ${r.failed.join('; ')}`);
    if (notes.length) toast(notes.join(' · '));
    return;
  }
  switch (b.dataset.cmd) {
    case 'newProject': openNewProject(at); break;
    case 'newInGroup': openNewProject(at, cards[0]); break;
    case 'addFolder': addExistingFolder(); break;
    case 'unlink': await guard(api.removeProjectLink(ids[0])); await loadBoard(); toast('Taken off the board (the folder is untouched)'); break;
    case 'open': if (cards[0]?.case) openSandbox(cards[0].name); else openModal(); break;
    case 'queue': cards.length > 1 ? queueMany(cards) : queueAdd(cards[0]); break;
    case 'rename': openRename(cards[0], at); break;
    case 'promote': case 'demote': {
      const r = await guard(api.moveProject(ids[0], b.dataset.cmd));
      await loadBoard();
      toast(`${b.dataset.cmd === 'promote' ? `${r.name} is on the main board now` : `${r.name}: in the sandbox now`}${movedNote(r)}`);
      break;
    }
    case 'hide': {
      const hide = !cards.every((c) => c.hidden);
      for (const id of ids) await guard(api.setHidden(id, hide));
      await loadBoard();
      toast(hide ? `Hidden ${ids.length} (right-click the table → Show hidden)` : `Unhid ${ids.length}`);
      break;
    }
    case 'psettings': editProjectSettings(cards[0]); break;
    case 'grid': editShelfGrid(cards[0]); break;
    case 'turn90': board.racks.turn(cards[0].name, Math.PI / 2); break;
    case 'standup': board.racks.standUp(cards[0].name); break;
    case 'straight': board.racks.turn(cards[0].name, 0, 0); break;
    case 'external': await guard(api.setExternal(ids[0], !cards[0].external)); await loadBoard(); break;
    case 'group': await toggleGroup(cards[0]); break;
    case 'folder': await guard(api.openFolder(ids[0])); break;
    case 'copy':
      try { await navigator.clipboard.writeText(cards[0].path); toast('Path copied'); } catch { toast(cards[0].path); }
      break;
    case 'selectAll': board.selectAll(); break;
    case 'tidy': board.tidy(); break;
    case 'fit': board.fit(); break;
    case 'resetView': board.resetView(); break;
    case 'showHidden': state.showHidden = !state.showHidden; board.setFilter({ showHidden: state.showHidden }); break;
    case 'rescan': loadBoard().then(() => toast('Rescanned')); break;
  }
});
document.addEventListener('pointerdown', (e) => { if (ctxOpen() && !e.target.closest('#ctxmenu')) closeContext(); }, true);
window.addEventListener('blur', closeContext);
$('#stage').addEventListener('wheel', closeContext, { passive: true });

// ---------- first-launch tutorial (H3) ----------

/** Sample content for the tour: a project with a few plan cards, and a sandbox with experiments
 *  if there isn't one. They live only in memory (ids start `tour:`) and go when the tour ends. */
const tourCard = (name, o = {}) => ({
  id: `tour:${name}`, name, description: null, path: `/tour/${name}`, shell: 'blue', shell_source: 'none', icon: null,
  git: { is_checkout: true, branch: 'main', last_commit: new Date().toISOString().slice(0, 10), dirty: false, plan_only: false, linked_worktree: false },
  next_step: null, next_source: 'none', open_items: 0, active_phase: null, template: true, done_items: 0, sources: [],
  hidden: false, external: false, pos: null, pose: null, last_handoff: null, case: false, group: null, ...o,
});
const TOUR_PROJECT = 'tour:Sample project';
function tourCards() {
  const list = [tourCard('Sample project', { next_step: 'Drag a card from To do onto the console', next_source: 'manual', open_items: 3, done_items: 1, active_phase: 'Phase 1', sources: ['plan/PLAN.md'], shell: 'blue' })];
  if (![...state.cards.values()].some((c) => c.case)) {
    list.push(tourCard('Sandbox', { case: true, shell: 'yellow' }));
    for (const m of ['synth-toy', 'api-sketch', 'css-lab']) list.push(tourCard(`Sandbox/${m}`, { group: 'Sandbox', shell: 'green' }));
  }
  return list;
}
function tourDetail() {
  const it = (id, title, status) => ({ id, title, status, note: null, source: 'plan/PLAN.md', line: 3, phase: 'Phase 1' });
  return {
    records: {
      description: 'A made-up project for the tour.',
      items: [it('A1', 'Drag this card onto the console', 'Ready'), it('A2', 'Open the console and look at the active slot', 'Ready'), it('A3', 'Try moving a card with the keys', 'Ready'), it('A0', 'Install Hot Swap', 'Done')],
      phases: [{ name: 'Phase 1', source: 'plan/PLAN.md', done_when: null, open: 3, done: 1, active: true }],
      archived: [], archived_items: [], active_phase: 'Phase 1', objective: null, next_target: null, log: [],
    },
    history: [], done_at: {},
  };
}

/** The tour. Each step says which part of the app it's about (`target`) and what state the app
 *  should be in to show it (`want`); the tour sets that up itself, then moves its card beside
 *  the target. Keys come from the user's bindings, so a rebound key stays right. */
function tutorialSteps() {
  const k = (id) => `<kbd>${esc(pretty(bindings(state.settings.keys)[id]))}</kbd>`;
  return [
    { title: 'Welcome to Hot Swap', want: {}, target: null,
      body: `<p>This tour will take about a minute.</p>
        <ul><li>It opens a few panels as it goes.</li><li>A sample project and sandbox are added to look at, and removed when you finish.</li></ul>` },
    { title: 'Your projects', target: '#stage', want: {},
      body: `<p>Each folder in <b>${esc(state.paths.root || '~/Projects')}</b> is a cartridge.</p>
        <ul><li><b>Drag</b> to arrange, ${k('tidy')} to line them up (group shelves are packed and their carts go back in)</li><li>${k('search')} to find one</li><li><b>Right-click</b> for colour and hide</li></ul>` },
    { title: 'Where you left off', target: '#left', want: { select: true },
      body: `<p>Click a cartridge to see:</p>
        <ul><li>its next step</li><li>the agents working on it</li><li>its history</li></ul>` },
    { title: 'The project board', target: '#modal', want: { select: true, modal: true },
      body: `<p>Double-click a cartridge (or ${k('open')}) to open its plan as cards.</p>
        <ul><li><b>Columns:</b> To do, Queued, Running, Review, Done</li>
        <li><b>Main move:</b> drag a card from To do onto the console</li>
        <li>${k('cardRight')} moves the focused card one column on</li>
        <li>Agents move cards into Running and Review</li></ul>` },
    { title: 'The console', target: '#console', want: {}, console: 'queue',
      body: `<p>Your queue, in order.</p>
        <ul><li>Drop a card on the list to queue it</li><li>Drop it on the <b>active slot</b> to dock it there</li>
        <li>${k('queue')} on a cartridge queues its next step</li><li>${k('toggleConsole')} hides the panel</li></ul>` },
    { title: 'Start, then review', target: '#active', want: {}, console: 'active',
      body: `<ul><li>Pick Claude, Codex, or Ollama in the active slot and press <b>Start</b>. Tasks added to the queue can start automatically.</li>
        <li>Open the session’s <b>Terminal</b> to watch or type into tmux. Questions appear on the board.</li>
        <li>In <b>Review</b>, accept the finished run or send it back with a note.</li>
        <li>You can enable the <b>Commit all</b> and <b>Deploy</b> actions in Project settings.</li></ul>` },
    { title: 'The sandbox', target: '#stage', want: { sandbox: true },
      body: `<p>Keep small experiments together in the Sandbox.</p>
        <ul><li><b>+ New</b> makes one</li><li><b>Upgrade Project</b> moves it to the main board when it grows up</li></ul>` },
    { title: 'Make it yours', target: '#settings', want: { settings: true },
      body: `<ul><li>Settings (${k('settings')}): themes, camera, keybinds, projects folder, agent defaults</li>
        <li>${k('help')} lists keys and mouse controls</li>
        <li>Replay this tour from Settings › About</li></ul>` },
  ];
}

/** Guided tour. Resolves when closed. `force` replays it even if it was seen. */
function showTutorial(force = false) {
  try { if (!force && localStorage.getItem('hotswap.tutorialDone') === '1') return Promise.resolve(); } catch { /* show it */ }
  return new Promise((resolve) => {
    const box = $('#tutorial');
    const steps = tutorialSteps();
    const consolePanel = $('#console');
    const was = { console: state.console, reviewItem: state.reviewItem, selected: state.selected?.id ?? null, consoleHidden: consolePanel.hidden, sandbox: state.sandbox };
    let i = 0, run = 0;
    // Sample content, in memory only.
    state.touring = true;
    for (const c of tourCards()) state.cards.set(c.id, c);
    board.setCards(boardCards([...state.cards.values()]));

    /** Put the app in the state a step needs. */
    const apply = (want, showConsole) => {
      if (!want.settings && settingsOpen()) closeSettings();
      const cas = [...state.cards.values()].find((c) => c.case);
      if (want.sandbox && cas) openSandbox(cas.name);
      else if (state.sandbox) openSandbox(null);
      if (want.select) {
        if (state.selected?.id !== TOUR_PROJECT) board.select(TOUR_PROJECT);
      } else if (state.selected && !want.sandbox) board.select(null);
      if (!want.modal && state.modal) closeModal();
      if (want.modal && !state.modal) openModal();
      if (want.settings && !settingsOpen()) openSettings('appearance');
      if (showConsole) consolePanel.hidden = false;
      // The console shows sample queue/active content, so the steps have something to point at
      // (your real queue and any open review are put back after, and nothing here is saved).
      const ref = (id, label) => ({ project_id: TOUR_PROJECT, item_id: id, label });
      if (showConsole) {
        state.reviewItem = null;
        state.console = { ...was.console, queue: showConsole === 'queue' ? [ref('A2', 'Open the console and look at the active slot'), ref('A3', 'Try moving a card with the keys')] : [],
          active: showConsole === 'active' ? ref('A1', 'Drag this card onto the console') : null };
      } else { state.console = was.console; state.reviewItem = was.reviewItem; }
      renderConsole();
    };

    const rectOf = (target) => {
      const el = target && document.querySelector(target);
      const R = el && !el.hidden ? el.getBoundingClientRect() : null;
      return R && R.width && R.right > 0 && R.left < window.innerWidth ? R : null;
    };
    const ringEl = () => box.querySelector('.ring');
    const setRing = (l, t, w, h) => { const r = ringEl(); if (r) { r.style.left = `${l}px`; r.style.top = `${t}px`; r.style.width = `${w}px`; r.style.height = `${h}px`; } };
    /** The ring closes to a point at its own centre while panels move; it opens again once they've settled. */
    const closeRing = () => {
      const r = ringEl(); if (!r) return;
      const b = r.getBoundingClientRect();
      r.classList.add('wait');
      setRing(b.left + b.width / 2, b.top + b.height / 2, 0, 0);
    };
    const openRing = (R) => {
      const r = ringEl(); if (!r) return;
      r.style.transition = 'none';
      setRing(R.left + R.width / 2, R.top + R.height / 2, 0, 0);
      void r.offsetWidth;
      r.style.transition = '';
      r.classList.remove('wait');
      setRing(R.left, R.top, R.width, R.height);
    };

    /** Put the card beside the target (right, else left, below, above, else inside a big one). */
    const placeCard = (R) => {
      const card = box.querySelector('.card');
      if (!card) return;
      const W = window.innerWidth, H = window.innerHeight, c = card.getBoundingClientRect(), g = 14;
      if (!R) { card.style.left = `${(W - c.width) / 2}px`; card.style.top = `${(H - c.height) / 3}px`; return; }
      const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      const midY = clamp(R.top + R.height / 2 - c.height / 2, g, H - c.height - g);
      const midX = clamp(R.left + R.width / 2 - c.width / 2, g, W - c.width - g);
      let x, y;
      if (R.right + g + c.width <= W) { x = R.right + g; y = midY; }
      else if (R.left - g - c.width >= 0) { x = R.left - g - c.width; y = midY; }
      else if (R.bottom + g + c.height <= H) { x = midX; y = R.bottom + g; }
      else if (R.top - g - c.height >= 0) { x = midX; y = R.top - g - c.height; }
      else { x = midX; y = H - c.height - 28; }
      card.style.left = `${x}px`; card.style.top = `${y}px`;
    };

    /** Wait for the target to stop moving (panels slide and resize), then show it: ring opens
     *  and the card slides over once, at the final position instead of chasing the animation. */
    const settle = (target, mine) => {
      closeRing();
      if (!target) { setRing(window.innerWidth / 2, window.innerHeight / 2, 0, 0); placeCard(null); return; }
      const t0 = performance.now();
      let last = '', same = 0;
      const tick = () => {
        if (mine !== run) return;
        const R = rectOf(target), key = R ? [R.left, R.top, R.width, R.height].map(Math.round).join() : '';
        same = key && key === last ? same + 1 : 0;
        last = key;
        const waited = performance.now() - t0;
        if ((R && same >= 4 && waited > 120) || waited > 1400) { openRing(R ?? { left: window.innerWidth / 2, top: window.innerHeight / 2, width: 0, height: 0 }); placeCard(R); return; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };

    const finish = () => {
      run++;
      try { localStorage.setItem('hotswap.tutorialDone', '1'); } catch { /* fine */ }
      // Put everything back as it was.
      if (settingsOpen()) closeSettings();
      if (state.sandbox !== was.sandbox) openSandbox(was.sandbox);
      if (state.modal) closeModal();
      consolePanel.hidden = was.consoleHidden;
      state.reviewItem = was.reviewItem;
      api.getConsole().then((c) => { state.console = c; renderConsole(); }).catch(() => { state.console = was.console; renderConsole(); });
      board.select(null);
      for (const id of [...state.cards.keys()]) if (id.startsWith('tour:')) state.cards.delete(id);
      state.touring = false;
      state.detail = null;
      board.setCards(boardCards([...state.cards.values()]));
      board.select(was.selected && state.cards.has(was.selected) ? was.selected : null);
      box.hidden = true;
      box.innerHTML = '';
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onKey, true);
      $('#stage').focus();
      resolve();
    };
    const onResize = () => { const R = rectOf(steps[i].target); if (R) { setRing(R.left, R.top, R.width, R.height); } placeCard(R); };
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); finish(); }
      else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (i === steps.length - 1) finish(); else go(i + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(i - 1); }
    }
    function go(n) {
      i = Math.max(0, Math.min(steps.length - 1, n));
      const st = steps[i], last = i === steps.length - 1, mine = ++run;
      apply(st.want, st.console);
      const card = box.querySelector('.card');
      const html = `<h2>${esc(st.title)}</h2>${st.body}
        <div class="foot"><span class="dots">${steps.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('')}</span>
          ${last ? '' : '<button id="tutSkip" class="small">Skip</button>'}
          <button id="tutBack" class="small" ${i === 0 ? 'disabled' : ''}>Back</button>
          <button id="tutNext" class="primary">${last ? 'Done' : 'Next'}</button></div>`;
      card.innerHTML = html;
      $('#tutSkip')?.addEventListener('click', finish);
      $('#tutBack').onclick = () => go(i - 1);
      $('#tutNext').onclick = () => (last ? finish() : go(i + 1));
      $('#tutNext').focus();
      settle(st.target, mine);
    }
    box.innerHTML = '<div class="ring wait"></div><div class="card"></div>';
    box.hidden = false;
    window.addEventListener('resize', onResize);
    document.addEventListener('keydown', onKey, true);
    go(0);
  });
}

// ---------- tooltips ----------

/** Any element with `data-tip` shows it on hover straight away, in the app's own style. */
(() => {
  const tip = $('#tip');
  let on = null;
  const place = (el) => {
    const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
    const below = r.bottom + 6 + t.height <= window.innerHeight;
    tip.style.left = `${Math.max(6, Math.min(r.left, window.innerWidth - t.width - 6))}px`;
    tip.style.top = `${below ? r.bottom + 6 : Math.max(6, r.top - 6 - t.height)}px`;
  };
  const hide = () => { on = null; tip.hidden = true; };
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (!el) { if (on) hide(); return; }
    if (el === on) return;
    on = el;
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    place(el);
  });
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('scroll', hide, true);
})();

// ---------- dependencies (H1) ----------

/** One tight row per program; what it does, where it is and how to install it sit in the tooltip.
 *  `hints` also prints the install line under a missing one (the first-start notice). */
function depsList(d, hints = false) {
  return `<div class="deps">${d.deps.map((x) => {
    const found = !!x.path;
    const need = x.required ? 'needed' : d.agents_ok || ['ollama', 'python3'].includes(x.id) ? 'optional' : 'one agent needed';
    const tip = `${x.why}\n${found ? x.path : `Not found (${need}). Install: ${x.hint}`}`;
    return `<div class="dep ${found ? 'ok' : 'miss'}" data-tip="${esc(tip)}">
      <span class="mark">${found ? '✓' : '✗'}</span><b>${esc(x.name)}</b>
      <span class="dim small">${found ? esc(x.version ?? '') : need === 'optional' ? 'not installed' : 'missing'}</span>
      ${!found && hints ? `<code class="hint">${esc(x.hint)}</code>` : ''}</div>`;
  }).join('')}</div>`;
}

// "git version 2.43.0", "2.1.353 (Claude Code)" → the number: the chip already names the program (the tip keeps it all).
const bareVersion = (v) => String(v ?? '').replace(/^[a-z][\w.-]*\s+(?:version\s+(?:is\s+)?)?(?=\d)/i, '').replace(/\s*\([^)]*\)$/, '');

// Settings › General › Programs: the same facts as chips; a needed one missing is red, an optional one amber.
function depsChips(d) {
  return `<div class="deps">${d.deps.map((x) => {
    const need = x.required ? 'needed' : d.agents_ok || ['ollama', 'python3'].includes(x.id) ? 'optional' : 'one agent needed';
    const tip = `${x.why}\n${x.path ? x.path : `Not found (${need}). Install: ${x.hint}`}`;
    return chip(x.path ? 'ok' : need === 'optional' ? 'warn' : 'bad',
      `${x.path ? '✓' : '✗'} <b>${esc(x.name)}</b> <span class="dim">${x.path ? esc(bareVersion(x.version)) : need === 'optional' ? 'not installed' : 'missing'}</span>`, tip);
  }).join('')}</div>`;
}

async function recheckDeps() {
  state.deps = await guard(api.checkDeps());
  return state.deps;
}

/** At start: tell the user what's missing, once per distinct set of missing programs. */
async function firstStartDepsCheck() {
  let d;
  try { d = await recheckDeps(); } catch { return; }
  if (d.ok) return;
  const missing = d.deps.filter((x) => !x.path).map((x) => x.id).join(',');
  try { if (localStorage.getItem('hotswap.depsSeen') === missing) return; } catch { /* just show it */ }
  const box = $('#depsBox');
  const close = () => {
    try { localStorage.setItem('hotswap.depsSeen', missing); } catch { /* fine */ }
    box.hidden = true; $('#stage').focus();
  };
  box.innerHTML = `<div class="card"><h2>Some programs are missing</h2>
    <div class="dim small">Hot Swap uses tmux and Git. Install Claude Code or Codex to run those agents. You can also connect to Ollama in Settings › Agents and run models with Hot Swap’s built-in agent. Check installed programs under Settings › General › Programs.</div>
    ${depsList(d, true)}
    <div class="row"><button id="depsOpen">Open Settings</button><button id="depsClose" class="primary">Got it</button></div></div>`;
  box.hidden = false;
  $('#depsClose').onclick = close;
  $('#depsOpen').onclick = () => { close(); openSettings('general'); };
  $('#depsClose').focus();
}

// ---------- settings ----------

/** Where Reset view goes: the angle set in Settings, else the built-in one (D14). */
const defaultView = () => (state.settings.default_view ? { az: state.settings.default_view[0], el: state.settings.default_view[1] } : DEFAULT_VIEW);
function applyDefaultView() { board.defaultView = state.settings.default_view ? defaultView() : null; }

function useTheme(id) {
  const theme = themeById(id);
  board.setTheme(applyTheme(theme));
  localStorage.setItem('hotswap.theme', theme.id); // applied before the core answers on the next start
}

async function saveSettings() {
  board.sound = state.settings.sound;
  await guard(api.setSettings(state.settings));
}

let settingsTab = 'general';
let ollamaTest = null;
let subqBusy = false;
let subqResult = '';

function paintOllamaTest() {
  const out = $('#ollamaResult'), btn = $('#ollamaTest');
  if (!out || !btn) return;
  const result = ollamaTest?.result;
  btn.disabled = !!ollamaTest?.pending;
  out.className = `${result ? (result.ok && !result.inference?.error ? 'ok' : 'warn') : ollamaTest?.error ? 'warn' : 'dim'}`;
  if (!result) {
    out.textContent = ollamaTest?.pending ? 'Checking catalog and generation…' : ollamaTest?.error ?? '';
    return;
  }
  const r = result, check = r.inference;
  out.innerHTML = `${r.ok ? 'Model catalog reachable' : 'Model catalog unavailable'} · <span class="mono">${esc(r.url)}</span>${r.kind ? ` · ${esc(r.kind)}` : ''}${r.ok ? ` · ${r.models} model${r.models === 1 ? '' : 's'}` : ''} · ${r.ms} ms`
    + (check ? `<div><strong>${check.error ? 'Generation failed' : 'Generation succeeded'}</strong> · ${esc(check.model)} · <code>${esc(check.endpoint)}</code>${check.error ? ` · ${esc(check.error)}` : ''}</div>` : '')
    + (r.error ? `<div>${esc(r.error)}</div>` : '')
    + (r.notes?.length ? `<ul class="dim">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '');
}

let mcpBusy = null; // Settings › MCP: 'work' / 'check' while the provider CLIs run
let unstickRes = null; // Settings › Agents › Idle sessions: the last Unstick report, or 'busy'
let capturing = null; // action id waiting for a new key

function renderSettings() {
  notePage();
  const el = $('#settings');
  const cur = state.settings.theme;
  const tabs = [['appearance', 'Appearance'], ['keys', 'Keybinds'], ['general', 'General'], ['agents', 'Agents'], ['mcp', 'MCP'], ['about', 'About']].filter(([k]) => !(k === 'keys' && mobileOn())); // no keyboard on a phone
  if (!tabs.some(([k]) => k === settingsTab)) settingsTab = 'general'; // a saved tab that's gone or hidden here
  const eff = bindings(state.settings.keys);
  const defaults = Object.fromEntries(ACTIONS.map((a) => [a.id, a.key]));
  const groups = [...new Set(ACTIONS.map((a) => a.group))];
  const sel = (on) => (on ? 'selected' : '');
  const body = {
    appearance: `
      ${sec('sec-theme', 'Theme', wide(`<div class="themes">${THEMES.map((t) => `
        <button class="theme ${t.id === cur ? 'on' : ''}" data-theme="${t.id}"
          style="--t-bg:${t.bg};--t-ink:${t.ink};--t-line:${t.line};--t-dim:${t.dim}">
          <span>${esc(t.name)}</span>
          <span class="strip">${[t.accent, t.ok, t.warn, t.bad, t.ext, t.panel2].map((c) => `<i style="background:${c}"></i>`).join('')}</span>
          <small>${t.scheme}</small>
        </button>`).join('')}
      </div>`))}
      ${sec('sec-sound', 'Sound', `
        ${check(`<label><input type="checkbox" id="soundBox" ${state.settings.sound ? 'checked' : ''}> Click when a cartridge lands</label>`)}
        ${check(`<label><input type="checkbox" id="doneSoundBox" ${state.settings.done_sound !== false ? 'checked' : ''}> Chime when a run finishes and waits for review</label> <button class="small" id="doneSoundTry">Play</button>`)}`)}
      ${sec('sec-board', 'Board', `
        ${check(`<label><input type="checkbox" id="fpsBox" ${localStorage.getItem('hotswap.fps') === '1' ? 'checked' : ''}> Show the FPS readout</label>`)}
        ${row('Groups', `<select id="groupStyle" class="small">${board.groupStyle === 'none' ? '<option disabled selected>Hidden</option>' : ''}${storageStyles.map(([v, l]) => `<option value="${v}" ${sel((board.groupStyle === 'racks' ? board.racks.model : board.groupStyle) === v)}>${l}</option>`).join('')}</select>`, '', 'groupStyle')}
        ${check(`<label><input type="checkbox" id="randomColors" ${localStorage.getItem('hotswap.randomColors') === '1' ? 'checked' : ''}> Random colours for cards you haven't coloured</label>`)}
        ${row('3D group sizing', `<select id="groupSizing" class="small">
          <option value="visible" ${sel(board.racks.fitVisible)}>Fit visible cartridges</option>
          <option value="full" ${sel(!board.racks.fitVisible)}>Keep full size</option>
        </select>`, 'Changing the 3D storage model or sizing clears board undo and redo. Use Tidy to repack the table.', 'groupSizing')}`)}
      ${sec('sec-camera', 'Default camera angle', `
        ${check(`<div class="row camdef">
        ${[['camAz', 'Rotation', defaultView().az], ['camEl', 'Tilt', defaultView().el]].map(([id, label, v]) => `<span class="small">${label}</span>
          <span class="spin" title="Scroll over it to change; Shift for steps of 5"><button data-bump="${id}" data-by="-1" aria-label="${label} down">−</button><input type="number" id="${id}" step="1" value="${Math.round(v)}" aria-label="${label} in degrees"><button data-bump="${id}" data-by="1" aria-label="${label} up">+</button>°</span>`).join('')}
        <span class="camdef-actions"><button class="small" id="camUse">Use current view</button>
        <button class="small" id="camBuiltin" ${state.settings.default_view ? '' : 'disabled'}>Built-in</button></span>
      </div>`, 'Where Reset view goes (Home, or a double middle-click).')}`)}`,
    keys: `
      <div class="row"><div class="sec-lead">Click a binding, then press the new key. Esc cancels, Backspace unbinds. A key that's already taken swaps with it.</div>
        <button id="keysReset" ${Object.keys(state.settings.keys ?? {}).length ? '' : 'disabled'}>Reset all</button></div>
      <div class="keycols">
        ${groups.map((g) => `<section><h3>${g}</h3><table class="keys">${ACTIONS.filter((a) => a.group === g).map((a) => `
          <tr><td>${esc(a.label)}</td>
            <td><button class="bind ${capturing === a.id ? 'capturing' : ''} ${eff[a.id] !== defaults[a.id] ? 'changed' : ''}" data-bind="${a.id}">
              ${capturing === a.id ? 'press a key…' : `<kbd>${esc(pretty(eff[a.id]))}</kbd>`}</button></td>
            <td>${eff[a.id] !== defaults[a.id] ? `<button class="icon small" data-unbind-reset="${a.id}" title="Back to ${esc(pretty(defaults[a.id]))}">↺</button>` : ''}</td></tr>`).join('')}
        </table></section>`).join('')}
        <section><h3>Mouse</h3><table class="keys">${MOUSE.map(([k, v]) => `<tr><td>${esc(v)}</td><td><kbd>${esc(k)}</kbd></td><td></td></tr>`).join('')}</table>
          <div class="dim small">Esc always closes panels and clears the selection.</div></section>
      </div>`,
    // D124: General is you and setup (mostly ticks once done); day-to-day behaviour is under Agents.
    general: `
      ${sec('sec-you', 'You', `
        ${row('Name on new cards', `<button class="small" id="cardIdentity" aria-label="Card identity: ${cardIdentity() ? esc(creatorLabel(cardIdentity())) : 'not set'}">${cardIdentity() ? esc(creatorLabel(cardIdentity())) : 'Set identity…'}</button>`, 'Each browser or device can have its own.')}
        ${row('Projects folder', `<input id="rootInput" type="text" size="38" placeholder="~/Projects" value="${esc(state.settings.projects_root ?? '')}">
          <button class="small" id="rootBrowse">Browse…</button>
          <button class="small" id="rootSave">Save</button>
          <button class="small" id="rootReset" ${state.settings.projects_root ? '' : 'disabled'}>Default</button>`,
          `Where Hot Swap looks for projects. Now: ${esc(state.paths.root)}. Takes effect after a restart.`, 'rootInput')}`)}
      ${group('Setup')}
      ${sec('sec-programs', 'Programs', wide(state.deps ? depsChips(state.deps) : '<div class="dim small">Checking…</div>'),
        { head: '<button class="small" id="depsRecheck" title="Look for them again">Check again</button>', lead: 'Hover one for what it\'s for and where it was found.' })}
      ${(() => {
        const k = state.skill;
        if (!k) return sec('sec-skill', 'Agent skill', '<div class="dim small">Checking…</div>');
        const ok = k.claude && k.codex && k.current && k.extras;
        const where = [k.claude && 'Claude Code', k.codex && 'Codex'].filter(Boolean).join(' and ');
        const status = ok ? chip('ok', '✓ installed') : !where ? chip('bad', 'not installed') : !k.current ? chip('warn', 'out of date') : !k.extras ? chip('warn', 'Commit all and Deploy skills missing') : chip('warn', 'not everywhere');
        return sec('sec-skill', 'Agent skill', '', {
          head: `${status}${ok ? '' : ` <button id="skillInstall" class="small primary">${where ? 'Update' : 'Install'} skill</button>`}`,
          lead: `${where ? `Installed for ${where}. ` : ''}Lets agents report back and ask through Hot Swap, so the Start prompt stays short. Also installs the Commit all and Deploy skills.
            ${more('moreSkill', `${esc(k.path)}, linked from ~/.claude/skills and ~/.codex/skills`)}`,
        });
      })()}
      ${(() => {
        const g = state.integ;
        if (!g) return sec('sec-connect', 'Claude Code connections', '<div class="dim small">Checking…</div>');
        const item = (id, name, what, done, extra = '') => row(`<b>${name}</b>`,
          `${done ? chip('ok', '✓ set up') : `<button class="small" id="${id}">Set up</button>`} ${extra}`, what);
        return sec('sec-connect', 'Claude Code connections', `
          ${item('integLine', 'Usage meters', 'The 5-hour and weekly bars, from a Claude Code status line.', g.statusline === 'ours',
            g.statusline === 'other' ? chip('warn', 'you already have one', `You already have a status line:\n${g.statusline_other}\nHot Swap leaves it alone. To feed the meters, make it also run the script in Hot Swap's data folder (tools/statusline.py).`) : '')}
          ${item('integHook', 'Message hook', 'Lets messages reach an agent that is busy working; the usage limit needs it too.', g.hook)}`,
          { lead: `Each Set up adds only its own entry to <code>${esc(g.settings)}</code> (keeping a backup copy next to it) and needs Python 3. Click twice to confirm.` });
      })()}`,
    agents: `
      ${sec('sec-queue', 'Queue', `
        ${check(`<label><input type="checkbox" id="autoRoute" ${state.settings.auto_route ? 'checked' : ''}> Auto-route queued tasks</label>`,
          'Picks the agent and model by task size and quota, cloud providers included.')}
        ${row('Agents at once', `<input id="maxActive" class="num" type="number" min="1" max="20" value="${state.settings.max_active ?? ''}" placeholder="${DEFAULT_MAX_ACTIVE}"> <span class="dim small">all projects</span>`, '', 'maxActive')}
        ${row('Scheduler picks', `<select id="queueOrder" class="small">${ORDERS.map(([k, n, t]) => `<option value="${k}" title="${esc(t)}" ${sel((state.settings.queue_order ?? 'manual') === k)}>${esc(n)}</option>`).join('')}</select>`, '', 'queueOrder')}`,
        { lead: `Queued tasks start when a slot opens.${more('moreQueue', 'Cards on different models can run at the same time. Each agent starts with the permissions set below.')}` })}
      ${sec('sec-start', 'Starting an agent', `${wide(`<table class="set-table agentmodes-t"><thead><tr><th>Agent</th><th>Permissions</th><th>Model</th></tr></thead><tbody>
        ${Object.entries(AGENT_NAMES).map(([a, label]) => `<tr><th scope="row">${label}</th>
          <td><select data-agentmode="${a}" class="small" aria-label="${label} permissions">${[['default', 'your defaults'], ['auto', 'auto'], ['full', 'full access']].map(([v, l]) => `<option value="${v}" ${sel(modeFor(a) === v)}>${l}</option>`).join('')}</select></td>
          <td><select data-agentmodel="${a}" class="small" aria-label="${label} model">${modelOptions(a, modelFor(a))}</select></td></tr>`).join('')}
        </tbody></table>`)}
        <div class="set-help">Full access: no permission prompts, and Codex runs without its sandbox. You can change it for one run when starting. Hot Swap’s built-in Ollama and SubQ agent runs in auto unless set to full access.</div>`)}
      ${sec('sec-routing', 'Routing', `${wide(hierarchyHtml(state.settings.hierarchy, esc))}
        ${modelExclusionsHtml(state.models, state.settings.excluded_auto_models, esc)}`, {
        hid: 'hierarchyHead',
        lead: `Scheduler hierarchy: which agents it tries for each kind of work. It uses level 2 only when nothing on level 1 can start, and shares work between agents on one level by quota.${more('moreRouting', 'Can’t start: offline, held by the usage limit, busy or no suitable model. Task rows apply when Auto-route is on; a card or project pinned to an agent keeps it. Commit all and Deploy always follow their row. Ollama counts only while its server answers with a model, so local work falls back to the cloud when it’s down.')}`,
      })}
      ${sec('sec-ollama', 'Ollama', `
        ${row('Server', `<input id="ollamaHost" type="text" size="38" placeholder="this machine (localhost:11434)" value="${esc(state.settings.ollama_host ?? '')}">
          <button class="small" id="ollamaSave">Save</button>
          <button class="small" id="ollamaTest" title="Check the catalog and generate a short reply with the configured Ollama runner and model">Test</button>
          <button class="small" id="ollamaReset" ${state.settings.ollama_host ? '' : 'disabled'}>Local</button>`,
          `<div id="ollamaResult" aria-live="polite"></div>Leave empty for this machine, or enter an address (<span class="mono">192.168.1.5</span>, <span class="mono">gpu-box:11434</span>) or a URL.${more('moreOllamaHost', 'A bare address uses port 11434; a URL keeps its own (<span class="mono">https://…</span> is 443). The model list and Ollama runs use it. Test checks the model list and generates a short reply with the runner and model set here.')}`, 'ollamaHost')}
        ${row('Runs with', `<select id="ollamaHarness" class="small">${[['', 'Hot Swap (built in)'], ['codex', 'Codex'], ['claude', 'Claude Code']].map(([v, l]) => `<option value="${v}" ${sel((state.settings.ollama_harness ?? '') === v)}>${l}</option>`).join('')}</select>`,
          `Hot Swap’s built-in agent needs nothing else installed.${more('moreOllamaHarness', 'It talks to Ollama directly, so local runs keep working when Codex or Claude is missing, signed out or rate limited. Codex and Claude Code are stronger agents but need to be installed (a missing one falls back to Hot Swap’s).')}`, 'ollamaHarness')}`)}
      ${sec('sec-subq', 'SubQ', row('API key', `<input id="subqKey" type="password" autocomplete="new-password" size="30" maxlength="4096" placeholder="${state.models.subq_configured ? 'Key saved' : 'Enter API key'}" ${subqBusy ? 'disabled' : ''}>
          <button type="button" class="small" id="subqSave" ${subqBusy ? 'disabled' : ''}>Save</button>
          <button type="button" class="small" id="subqTest" ${subqBusy || !state.models.subq_configured ? 'disabled' : ''}>Test</button>
          <button type="button" class="small" id="subqRemove" ${subqBusy || !state.models.subq_configured ? 'disabled' : ''}>Remove</button>`,
          `<div aria-live="polite">${esc(subqResult)}</div>Savant runs through Codex when it's installed, or Hot Swap's built-in agent loop, using your SubQ account. Get a key from the <a href="https://console.subq.ai/" target="_blank" rel="noopener noreferrer">SubQ console</a>.`, 'subqKey')
        + row('Runs with', `<select id="subqHarness" class="small">${[['', 'Automatic'], ['builtin', 'Hot Swap (built in)'], ['codex', 'Codex']].map(([v, l]) => `<option value="${v}" ${sel((state.settings.subq_harness ?? '') === v)}>${l}</option>`).join('')}</select>`,
          `Automatic uses Codex when it's installed, otherwise Hot Swap’s built-in agent.${more('moreSubqHarness', 'The built-in agent calls SubQ’s chat API directly with the key above, so SubQ keeps working without Codex. Codex is the stronger harness; pick Hot Swap (built in) to avoid it, for example when it is signed out or rate limited.')}`, 'subqHarness'))}
      ${(() => {
        const L = state.limits?.guard;
        return sec('sec-limit', 'Usage limit', !L ? '<div class="dim small">Checking…</div>' : check(
          `<label><input type="checkbox" id="limitOn" ${L.enabled ? 'checked' : ''}> Pause Claude sessions near the limit</label>
          <label class="small">at <input type="number" id="limitAt" class="num" min="50" max="99.5" step="0.5" value="${L.threshold}">% used</label>`,
          `Resumes them after the reset. Needs the usage meters and the message hook (General › Claude Code connections). Codex isn’t paused (its queue still waits).${more('moreLimit', 'Claude sessions stop cleanly after their current tool call once the 5-hour or weekly window reaches this. After the reset Hot Swap types a resume prompt into each one; meanwhile the queue can run tasks on other providers with capacity. A prompt you type into a paused session lets it carry on.')}`));
      })()}
      ${sec('sec-idle', 'Idle sessions', `
        ${check(`<label><input type="checkbox" id="declutterOn" ${state.declutter ? 'checked' : ''}> Nudge idle runs and close finished sessions automatically</label>`,
          `Reminds an idle run twice, then marks it stalled so the queue continues. Closes the panes of Hot Swap’s own sessions that finished their card. Off by default.${more('moreIdle', 'The reminders come after 5 idle minutes, 5 minutes apart; the run is marked stalled after another idle interval. A finished session closes after 10 idle minutes (an hour if its card waits in Review). Never one with an unfinished card, one you are looking at, or your own sessions.')}`)}
        ${check(`<button class="small" id="unstick" ${unstickRes === 'busy' ? 'disabled' : ''}>Unstick now</button>`,
          `Checks the open sessions once: nudges idle ones with unfinished work, re-points runs at their live pane, closes finished or long-stuck panes, and leaves anything else as a todo for you.${more('moreUnstick', 'It closes the tmux pane of a Hot Swap session that finished its card and sat idle for 10 minutes, and of any session stuck or idle for 2 hours or more: never one with an unfinished card, one you are looking at, or one the limit guard paused. It answers no prompts.')}`)}
        ${Array.isArray(unstickRes) ? wide(unstickRes.length ? `<ul class="unstick">${unstickRes.map((f) => `<li class="${f.state}"><b>${esc(f.label)}</b>${f.project ? ` <span class="dim">${esc(f.project)}</span>` : ''}${f.agent ? ` <span class="tag" title="The agent and model this session is running">${esc(f.agent)}${f.model ? ` · ${esc(f.model)}` : ''}</span>` : ''} · ${esc(f.state)}: ${esc(f.note)}${f.done ? ` <span class="dim">→ ${esc(f.done)}</span>` : ''}${f.pane ? ` <button class="small" ${f.session_id ? `data-pane="${esc(f.pane)}" data-sid="${esc(f.session_id)}"` : 'disabled'} title="Open this session's terminal to check it">View</button> <button class="small" data-unstick-del="${esc(f.pane)}" title="Close this session's tmux pane">Delete</button>` : ''}</li>`).join('')}</ul>` : '<div class="dim small">No open sessions.</div>') : ''}`)}`,
    mcp: mcpSettingsHtml(state.mcp, mcpBusy),
    about: `
      ${sec('sec-paths', 'Paths', `<dl class="info">
        <dt>Projects</dt><dd>${esc(state.paths.root)} <span class="dim">(change it in General)</span></dd>
        <dt>Hot Swap data</dt><dd>${esc(state.paths.data_dir)}</dd>
        <dt>Plan format</dt><dd>${esc(state.paths.data_dir)}/plan-template.md</dd>
      </dl>`)}
      ${sec('sec-usage', 'Usage sources', `<dl class="info">
        <dt>Claude</dt><dd>a status line, set up in General › Claude Code connections</dd>
        <dt>Codex</dt><dd>its app server or session logs</dd>
        <dt>Ollama</dt><dd>the configured server’s model list</dd>
      </dl>`)}
      ${serverSettingsHtml()}
      ${sec('sec-tour', 'Welcome tour', check('<button class="small" id="tutorialReplay">Show the tutorial again</button>'))}`,
  }[settingsTab];
  el.classList.toggle('side', settingsTab === 'appearance'); // slides in so the board shows the theme live
  keepScroll(el, settingsTab, () => keepOpen(el, () => { el.innerHTML = `
    <div class="shead">
      <h2>Settings</h2>
      <nav class="tabs">${tabs.map(([id, l]) => `<button class="tab ${id === settingsTab ? 'on' : ''}" data-tab="${id}">${l}</button>`).join('')}</nav>
      <button class="icon" id="settingsClose" title="Close (Esc)">✕</button>
    </div>
    <div class="sbody">${body}</div>`; }));

  $('#settingsClose').onclick = closeSettings;
  el.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { settingsTab = b.dataset.tab; capturing = null; renderSettings(); }; });
  el.querySelectorAll('[data-theme]').forEach((b) => {
    b.onclick = async () => {
      state.settings.theme = b.dataset.theme;
      useTheme(state.settings.theme);
      renderSettings();
      await saveSettings();
    };
  });
  $('#cardIdentity')?.addEventListener('click', () => editIdentity({
    title: 'Card identity', creator: cardIdentity(), profile: true,
    save: (creator) => { saveCardIdentity(creator); renderSettings(); },
  }));
  $('#tutorialReplay')?.addEventListener('click', () => { closeSettings(); showTutorial(true); });
  if (settingsTab === 'about') wireServerSettings(el, renderSettings, toast);
  el.querySelectorAll('[data-auto-model]').forEach(box => {
    box.onchange = async () => {
      const { autoAgent: agent, autoModel: model } = box.dataset;
      const excluded = !box.checked;
      box.disabled = true;
      try {
        await guard(api.setModelExcluded(agent, model, excluded));
        const saved = state.settings.excluded_auto_models ??= {};
        const ids = (saved[agent] ?? []).filter(id => id !== model);
        if (excluded) ids.push(model);
        saved[agent] = ids;
        pollSessions();
      } catch { box.checked = excluded; }
      finally { box.disabled = false; }
    };
  });
  if (settingsTab === 'mcp') {
    wireMcpSettings(el, { get: () => state.mcp, set: (st, busy) => { state.mcp = st; mcpBusy = busy; if (settingsOpen() && settingsTab === 'mcp') renderSettings(); }, toast, guard, showPane });
    if (!state.mcp && !mcpBusy) loadMcp();
  }
  // Claude Code connections: the first click arms (and says what it will do), the second does it.
  const armed = (btn, what, run) => btn?.addEventListener('click', async () => {
    if (!btn.dataset.armed) {
      btn.dataset.armed = '1';
      btn.textContent = 'Edit settings.json?';
      btn.title = what;
      setTimeout(() => { if (btn.isConnected && btn.dataset.armed) { btn.dataset.armed = ''; btn.textContent = 'Set up'; } }, 4000);
      return;
    }
    btn.disabled = true;
    try { state.integ = await guard(run()); toast('Set up'); } catch { btn.disabled = false; }
    renderSettings();
  });
  armed($('#integLine'), 'Adds a statusLine entry to ~/.claude/settings.json', () => api.installStatusline());
  armed($('#integHook'), 'Adds hooks for PostToolUse, Stop, UserPromptSubmit and StopFailure to ~/.claude/settings.json', () => api.installHook());
  const saveLimit = async () => {
    try { await guard(api.setLimitGuard($('#limitOn').checked, Number($('#limitAt').value) || 97)); state.limits = await api.limitGuard(); } catch {}
    renderSettings();
  };
  $('#limitOn')?.addEventListener('change', saveLimit);
  $('#limitAt')?.addEventListener('change', saveLimit);
  $('#declutterOn')?.addEventListener('change', async (e) => {
    try { state.declutter = await guard(api.setDeclutterAuto(e.target.checked)); } catch { e.target.checked = !e.target.checked; }
  });
  $('#unstick')?.addEventListener('click', async () => {
    if (!confirm('Unstick: this closes the tmux panes of Hot Swap sessions that are finished and idle (10 min), and any session stuck or idle for 2 hours or more. Continue?')) return;
    unstickRes = 'busy'; renderSettings();
    try { unstickRes = await guard(api.unstick()); } catch { unstickRes = null; }
    renderSettings();
  });
  $('#depsRecheck')?.addEventListener('click', async () => { await recheckDeps(); renderSettings(); });
  $('#rootBrowse')?.addEventListener('click', async () => {
    const path = await pickFolder({ title: 'Projects folder', start: $('#rootInput').value.trim() || state.paths?.root || '', action: 'Use this folder' });
    if (path) { $('#rootInput').value = path; $('#rootSave').click(); }
  });
  $('#rootSave')?.addEventListener('click', async () => {
    const typed = $('#rootInput').value.trim();
    if (!typed) { state.settings.projects_root = null; saveSettings(); renderSettings(); return; }
    // Quotes and a shell-escaped space are fine; a folder that isn't there is refused (D29).
    const chk = await guard(api.checkRoot(typed));
    if (!chk.exists) { toast(`Not a folder: ${chk.path}`); return; }
    state.settings.projects_root = typed.replace(/^(["'])(.*)\1$/, '$2').trim();
    saveSettings();
    renderSettings();
    toast(`Projects folder: ${chk.path}. Restart for it to take effect`);
  });
  $('#rootReset')?.addEventListener('click', () => { state.settings.projects_root = null; saveSettings(); renderSettings(); });
  const setOllama = (v) => {
    ollamaTest = null;
    state.settings.ollama_host = v || null;
    state.ollamaConnection = null;
    ollamaProbe = null;
    renderServiceBars();
    saveSettings().catch(() => {});
    pollOllama();
    state.models = { ...state.models, ollama: [] };
    api.agentModels().then((m) => { state.models = m; if (settingsOpen()) renderSettings(); }).catch(() => {});
    renderSettings();
  };
  $('#ollamaSave')?.addEventListener('click', () => setOllama($('#ollamaHost').value.trim()));
  $('#ollamaHost')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') setOllama(e.target.value.trim()); });
  $('#ollamaReset')?.addEventListener('click', () => setOllama(''));
  $('#subqHarness')?.addEventListener('change', (e) => { state.settings.subq_harness = e.target.value || null; inventory = null; saveSettings(); });
  $('#ollamaHarness')?.addEventListener('change', (e) => { state.settings.ollama_harness = e.target.value || null; ollamaTest = null; paintOllamaTest(); saveSettings(); });
  paintOllamaTest();
  $('#ollamaHost')?.addEventListener('input', () => { ollamaTest = null; paintOllamaTest(); });
  $('#ollamaTest')?.addEventListener('click', async () => {
    const test = { pending: true };
    ollamaTest = test;
    paintOllamaTest();
    try { test.result = await api.testOllama($('#ollamaHost').value.trim() || null); }
    catch (err) { test.error = String(err); }
    finally { test.pending = false; if (ollamaTest === test) paintOllamaTest(); }
  });
  const subqAction = async (action) => {
    if (subqBusy) return;
    const field = $('#subqKey');
    const key = action === 'save' ? field.value.trim() : null;
    if (action === 'save' && !key) { field.focus(); return; }
    subqBusy = true;
    subqResult = action === 'test' ? 'Checking the SubQ API…' : '';
    renderSettings();
    try {
      if (action === 'test') {
        await api.testSubq();
        subqResult = 'SubQ accepted the key.';
        state.subqConnection = { ok: true };
      } else {
        await api.setSubqKey(key);
        state.models = { ...state.models, subq_configured: action === 'save' };
        state.subqConnection = null; subqProbe = null; if (action === 'save') pollSubq();
        inventory = null;
        subqResult = action === 'save' ? 'Key saved.' : 'Key removed.';
        renderServiceBars();
      }
    } catch (e) {
      subqResult = String(e);
    } finally {
      subqBusy = false;
      if (settingsOpen()) renderSettings();
    }
  };
  $('#subqSave')?.addEventListener('click', () => subqAction('save'));
  $('#subqKey')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') subqAction('save'); });
  $('#subqTest')?.addEventListener('click', () => subqAction('test'));
  $('#subqRemove')?.addEventListener('click', () => subqAction('remove'));
  $('#autoRoute')?.addEventListener('change', async (e) => {
    const box = e.target;
    box.disabled = true;
    try {
      await guard(api.setSettings(state.settings, box.checked));
      state.settings.auto_route = box.checked;
      renderConsole();
    } catch { box.checked = state.settings.auto_route; }
    finally { box.disabled = false; }
  });
  // D85: the scheduler hierarchy. A row with every agent off goes back to its default.
  document.querySelectorAll('#settings [data-hrow]').forEach((tr) => {
    tr.onchange = () => {
      const row = tr.dataset.hrow, lv = readRow(tr);
      const next = { ...(state.settings.hierarchy ?? {}) };
      if (lv.length) next[row] = lv; else delete next[row];
      state.settings.hierarchy = next;
      saveSettings();
      renderConsole();
      // Only the order text changes; a full re-render would lose the scroll and focus.
      if (!lv.length) { toast('A row needs at least one agent: back to its default'); renderSettings(); return; }
      tr.lastElementChild.textContent = describe(lv);
      $('#hierarchyReset').disabled = false;
    };
  });
  $('#hierarchyReset')?.addEventListener('click', () => {
    state.settings.hierarchy = {};
    saveSettings();
    renderSettings();
    renderConsole();
  });
  $('#queueOrder')?.addEventListener('change', (e) => {
    state.settings.queue_order = e.target.value === 'manual' ? null : e.target.value;
    saveSettings();
  });
  $('#maxActive')?.addEventListener('change', (e) => {
    const n = Number(e.target.value);
    state.settings.max_active = n > 0 ? Math.min(20, Math.round(n)) : null;
    saveSettings();
  });
  $('#soundBox')?.addEventListener('change', (e) => { state.settings.sound = e.target.checked; saveSettings(); });
  document.querySelectorAll('#settings [data-agentmode]').forEach((sel) => {
    sel.onchange = () => {
      state.settings.agent_modes = { ...(state.settings.agent_modes ?? {}), [sel.dataset.agentmode]: sel.value };
      if (startPick().agent === sel.dataset.agentmode) setStartPick(startPick().agent, sel.value);
      saveSettings();
      renderConsole();
    };
  });
  document.querySelectorAll('#settings [data-agentmodel]').forEach((input) => {
    input.onchange = () => {
      state.settings.agent_models = { ...(state.settings.agent_models ?? {}), [input.dataset.agentmodel]: input.value.trim() };
      saveSettings();
      renderConsole();
    };
  });
  const setDefaultView = (v) => {
    state.settings.default_view = v && [Math.round(((v.az % 360) + 360) % 360), Math.round(Math.min(TILT[1], Math.max(TILT[0], v.el)))];
    applyDefaultView();
    board.setView(defaultView()); // snap the camera to the angle being set
    saveSettings();
    renderSettings();
  };
  // The fields: typed, − / +, or the wheel over them. Rotation wraps around, tilt stops at TILT (3–90°).
  let camSave = null;
  const camFrom = () => {
    const az = ((Math.round(+$('#camAz').value || 0) % 360) + 360) % 360;
    const el = Math.min(TILT[1], Math.max(TILT[0], Math.round(+$('#camEl').value || DEFAULT_VIEW.el)));
    $('#camAz').value = az; $('#camEl').value = el;
    state.settings.default_view = [az, el];
    applyDefaultView();
    board.setView(defaultView());
    $('#camBuiltin').disabled = false;
    clearTimeout(camSave);
    camSave = setTimeout(saveSettings, 400);
  };
  const bump = (id, by) => { $('#' + id).value = +$('#' + id).value + by; camFrom(); };
  // Shift+wheel arrives as a sideways scroll (deltaY 0, deltaX set), so read whichever moved.
  const onWheel = (id) => (e) => {
    e.preventDefault();
    const d = e.deltaY || e.deltaX;
    if (d) bump(id, (d < 0 ? 1 : -1) * (e.shiftKey ? 5 : 1));
  };
  ['camAz', 'camEl'].forEach((id) => {
    const f = $('#' + id);
    if (!f) return;
    f.addEventListener('change', camFrom);
    f.addEventListener('wheel', onWheel(id), { passive: false });
  });
  // − / +: a step per press (5 with Shift), repeating while held.
  document.querySelectorAll('#settings [data-bump]').forEach((b) => {
    let wait = null, rep = null;
    const stop = () => { clearTimeout(wait); clearInterval(rep); };
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const step = () => bump(b.dataset.bump, +b.dataset.by * (e.shiftKey ? 5 : 1));
      step();
      wait = setTimeout(() => { rep = setInterval(step, 70); }, 380);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => b.addEventListener(t, stop));
    b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); bump(b.dataset.bump, +b.dataset.by * (e.shiftKey ? 5 : 1)); } };
    b.addEventListener('wheel', onWheel(b.dataset.bump), { passive: false });
  });
  $('#camUse')?.addEventListener('click', () => setDefaultView(board.view));
  $('#camBuiltin')?.addEventListener('click', () => setDefaultView(null));
  $('#doneSoundBox')?.addEventListener('change', (e) => { state.settings.done_sound = e.target.checked; saveSettings(); });
  $('#doneSoundTry')?.addEventListener('click', () => { const on = state.settings.done_sound; state.settings.done_sound = true; doneChime(); state.settings.done_sound = on; });
  $('#groupStyle')?.addEventListener('change', (e) => {
    const value = e.target.value, style = value === 'zones' ? 'zones' : 'racks';
    localStorage.setItem('hotswap.groupStyle', style);
    localStorage.setItem('hotswap.groupsHidden', '0');
    if (style === 'racks') localStorage.setItem('hotswap.groupModel', value);
    board.setGroupStyle(style, style === 'racks' ? value : board.racks.model);
  });
  $('#groupSizing')?.addEventListener('change', (e) => {
    localStorage.setItem('hotswap.groupSizing', e.target.value);
    board.setGroupSizing(e.target.value === 'visible');
  });
  $('#randomColors')?.addEventListener('change', (e) => { localStorage.setItem('hotswap.randomColors', e.target.checked ? '1' : '0'); board.setRandomColors(e.target.checked); });
  $('#fpsBox')?.addEventListener('change', (e) => { localStorage.setItem('hotswap.fps', e.target.checked ? '1' : '0'); $('#fps').hidden = !e.target.checked; });
  el.querySelectorAll('[data-bind]').forEach((b) => { b.onclick = () => { capturing = capturing === b.dataset.bind ? null : b.dataset.bind; renderSettings(); }; });
  el.querySelectorAll('[data-unbind-reset]').forEach((b) => {
    b.onclick = () => setBinding(b.dataset.unbindReset, defaults[b.dataset.unbindReset]);
  });
  $('#keysReset')?.addEventListener('click', () => { state.settings.keys = {}; capturing = null; saveSettings(); renderSettings(); });
  $('#skillInstall')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { state.skill = await guard(api.installSkill()); toast('Skill installed'); } catch { e.target.disabled = false; }
    renderSettings();
  });
}

/** Bind `id` to `key`; if another action had that key, it takes `id`'s old one (swap). */
function setBinding(id, key) {
  const eff = bindings(state.settings.keys);
  const other = key && Object.keys(eff).find((k) => k !== id && eff[k] === key);
  if (other) {
    eff[other] = eff[id];
    toast(`${pretty(key)} moved from "${ACTIONS.find((a) => a.id === other).label}", which is now ${pretty(eff[other])}`);
  }
  eff[id] = key;
  state.settings.keys = overridesFrom(eff);
  capturing = null;
  saveSettings();
  renderSettings();
}

const settingsOpen = () => !$('#settings').hidden;
function openSettings(tab) {
  if (tab) settingsTab = tab;
  capturing = null;
  renderSettings();
  $('#settings').hidden = false;
  notePage();
  recheckDeps().then(() => { if (settingsOpen()) renderSettings(); }).catch(() => {});
  api.declutterAuto().then((v) => { state.declutter = v; if (settingsOpen()) renderSettings(); }).catch(() => {});
  api.integrationsStatus().then((g) => { state.integ = g; if (settingsOpen()) renderSettings(); }).catch(() => {});
  api.agentModels().then((m) => { state.models = m; if (settingsOpen()) renderSettings(); }).catch(() => {});
  api.skillStatus().then((k) => { state.skill = k; if (settingsOpen()) renderSettings(); }).catch(() => {});
}
// Settings › MCP: read once per opening of the tab (the provider CLIs take a moment).
function loadMcp() {
  mcpBusy = 'work';
  api.mcpOverview(false).then((st) => { state.mcp = st; }).catch((e) => { toast(String(e)); state.mcp = { servers: [], providers: [], checked: false }; })
    .finally(() => { mcpBusy = null; if (settingsOpen() && settingsTab === 'mcp') renderSettings(); });
}
function closeSettings() { capturing = null; state.mcp = null; $('#settings').hidden = true; $('#stage').focus(); notePage(); }
document.addEventListener('hotswap:open-settings', (e) => openSettings(e.detail)); // the web update button
$('#settingsBtn').onclick = () => (settingsOpen() ? closeSettings() : openSettings());

// ---------- header + keys ----------

$('#newBtn').addEventListener('click', () => openNewProject());
document.addEventListener('pointerdown', (e) => {
  const box = $('#newProject');
  if (!box.hidden && !box.contains(e.target) && e.target.id !== 'newBtn') box.hidden = true;
}, true);
// The title goes home: main board, nothing open or selected, view reset.
const goHome = () => {
  if (!$('#settings').hidden) closeSettings();
  if (state.sandbox) openSandbox(null);
  if (state.modal) closeModal();
  board.select(null);
  board.resetView();
  $('#stage').focus();
};
$('#bar h1').addEventListener('click', goHome);
$('#bar h1').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goHome(); } });
$('#sandboxBtn').addEventListener('click', async () => {
  try {
    let box = [...state.cards.values()].find((c) => c.case);
    if (!box) { await guard(api.ensureSandbox()); await loadBoard(); box = [...state.cards.values()].find((c) => c.case); }
    if (box) openSandbox(box.name);
  } catch { /* guard showed it */ }
});
$('#backBtn').addEventListener('click', () => { openSandbox(null); $('#stage').focus(); });
$('#search').addEventListener('input', (e) => { board.setFilter({ query: e.target.value }); renderMobile(); });
// Shelves by folder, last activity or creation date (D127), remembered.
state.groupBy = (() => { try { const v = localStorage.getItem('hotswap.groupBy'); return GROUP_BY.some((g) => g[0] === v) ? v : 'folder'; } catch { return 'folder'; } })();
$('#groupBy').innerHTML = GROUP_BY.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
$('#groupBy').value = state.groupBy;
$('#groupBy').addEventListener('change', (e) => {
  state.groupBy = e.target.value;
  try { localStorage.setItem('hotswap.groupBy', state.groupBy); } catch { /* private mode */ }
  board.setCards(boardCards([...state.cards.values()]));
  renderMobile();
});
// Only projects active in the last X (D27), remembered.
const withinSaved = () => { try { return Number(localStorage.getItem('hotswap.activeWithin')) || 0; } catch { return 0; } };
state.within = withinSaved();
$('#activeFilter').value = String(state.within);
board.setFilter({ within: state.within });
$('#activeFilter').addEventListener('change', (e) => {
  state.within = Number(e.target.value) || 0;
  try { localStorage.setItem('hotswap.activeWithin', String(state.within)); } catch { /* private mode */ }
  board.setFilter({ within: state.within });
  renderMobile();
});

const MOVES = {
  selectLeft: [-1, 0], selectRight: [1, 0], selectUp: [0, -1], selectDown: [0, 1],
  moveLeft: [-1, 0], moveRight: [1, 0], moveUp: [0, -1], moveDown: [0, 1],
};

document.addEventListener('keydown', (e) => {
  // Keys typed in an agent's terminal (Esc, Shift+Tab, …) belong to it, not to Hot Swap.
  if (e.target.closest?.('.term')) return;
  if (drag?.started && e.key === 'Escape') { e.preventDefault(); endDrag(true); return; }
  // Context menu: Esc closes, arrows move between entries.
  if (ctxOpen()) {
    const items = [...$('#ctxmenu').querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeContext(); $('#stage').focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
    return;
  }
  // Rebinding: the next key press becomes the binding.
  if (capturing) {
    e.preventDefault();
    if (e.key === 'Escape') { capturing = null; renderSettings(); return; }
    if (e.key === 'Backspace') { setBinding(capturing, ''); return; }
    const c = combo(e);
    if (c) setBinding(capturing, c);
    return;
  }
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if (typing) {
    if (e.key === 'Escape') { e.target.blur(); if (!state.modal) $('#stage').focus(); }
    return;
  }
  const action = keymap(state.settings.keys).get(combo(e));
  if (usageOpen() && e.key === 'Escape') {
    const trigger = $('#serviceBars').querySelector('[aria-expanded="true"]');
    toggleUsage();
    trigger?.focus();
    return;
  }
  if (settingsOpen()) {
    if (e.key === 'Escape' || action === 'settings') closeSettings();
    return;
  }
  if (action === 'toggleConsole') {
    e.preventDefault();
    if (e.repeat) return;
    const panel = $('#console');
    if (panel.contains(document.activeElement)) {
      (state.modal ? $('#modal button') : $('#stage'))?.focus();
    }
    panel.hidden = !panel.hidden;
    return;
  }
  if (action === 'settings') { openSettings(); return; }
  if (action === 'help') { settingsTab = 'keys'; openSettings(); return; }
  if (state.modal) {
    const li = document.activeElement?.closest?.('#modal li[data-key]');
    const item = li && itemByKey(li.dataset.key);
    if (item && (action === 'cardLeft' || action === 'cardRight')) {
      const i = COLUMNS.findIndex(([v]) => v === columnOf(item)) + (action === 'cardRight' ? 1 : -1);
      if (i >= 0 && i < COLUMNS.length) { state.focusKey = li.dataset.key; toColumn(item, COLUMNS[i][0]); }
    } else if (item && action === 'queue') {
      queueAdd(state.selected, item);
    } else if (e.key === 'Escape') {
      closeModal();
    }
    return;
  }
  if (e.key === 'Escape') { if (!state.selected && state.sandbox) openSandbox(null); else board.select(null); return; }
  if (!action) return;
  e.preventDefault();
  const card = state.selected;
  if (MOVES[action]) {
    if (action.startsWith('move')) board.nudge(...MOVES[action]);
    else board.selectDir(...MOVES[action]);
    return;
  }
  switch (action) {
    case 'search': $('#search').focus(); $('#search').select(); break;
    case 'undo': if (!board.step(-1)) toast('Nothing to undo'); break;
    case 'redo': if (!board.step(1)) toast('Nothing to redo'); break;
    case 'tidy': board.tidy(); break;
    case 'groups': {
      const hide = board.groupStyle !== 'none';
      localStorage.setItem('hotswap.groupsHidden', hide ? '1' : '0');
      board.setGroupStyle(hide ? 'none' : localStorage.getItem('hotswap.groupStyle') === 'zones' ? 'zones' : 'racks');
      toast(hide ? 'Groups hidden' : 'Groups shown');
      break;
    }
    case 'shelves': {
      // Switch the group type: shelves (racks) <-> flat floor boxes; also brings hidden groups back.
      const flat = board.groupStyle === 'racks';
      const st = flat ? 'zones' : 'racks';
      localStorage.setItem('hotswap.groupStyle', st);
      localStorage.setItem('hotswap.groupsHidden', '0');
      board.setGroupStyle(st);
      toast(flat ? 'Groups: flat boxes' : 'Groups: ' + storageStyles.find(([v]) => v === board.racks.model)[1]);
      break;
    }
    case 'rescan': loadBoard().then(() => toast('Rescanned')); break;
    case 'fit': board.fit(); break;
    case 'tiltLower': board.tilt(-5); break;
    case 'tiltHigher': board.tilt(5); break;
    case 'rotateLeft': board.rotate(15); break;
    case 'rotateRight': board.rotate(-15); break;
    case 'resetView': board.resetView(); break;
    case 'open': if (card?.case) openSandbox(card.name); else if (card) openModal(); break;
    case 'back': if (state.sandbox) openSandbox(null); break;
    case 'queue':
      if ((state.multi?.length ?? 0) > 1) queueMany(state.multi);
      else if (card) queueAdd(card);
      break;
    case 'hide': if (card) toggleHidden(card); break;
    case 'editNext': if (card) editNext(); break;
  }
});

// ---------- start ----------

useTheme(state.settings.theme);

const scheduler = schedulerView({
  button: $('#schedulerStatus'), status: () => state.scheduler,
  runs: () => schedulerRuns(state.console, state.sessions), openPane: openSessionPane, escape: esc,
  hierarchy: () => ROWS.map(([row, label]) => ({ label, order: describe(levels(state.settings.hierarchy, row)) })),
  editHierarchy: () => { openSettings('agents'); $('#hierarchyHead')?.scrollIntoView({ block: 'start' }); },
});

chatView({
  button: $('#chatBtn'), escape: esc, load: (id) => api.chatHistory(id),
  project: () => (state.selected ? { id: state.selected.id, name: state.selected.name } : null),
});

$('#supervisorBtn').onclick = () => openSupervisor({ openProject: async (id) => {
  await loadBoard();
  phonePick(id);
  state.modalTab = 'board';
  openModal();
} });

// The phone app (F1, phone.js) reads this state and acts through these, so the queue runner,
// polls and review rules stay here.
initPhone({
  state, toast: (m) => toast(m), saveConsole, renderConsole, loadBoard, loadItemPrefs, loadReview, pollSessions,
  queuePick, serviceBarsHtml, serviceDetailsHtml,
  promoteRun, focusRun, resetReview, reviewTarget, toLead: (pid) => toLead({ project_id: pid }),
  openSettings: () => openSettings(), newProject: (sandbox = null) => openNewProject(null, null, sandbox), openPane: openSessionPane, openScheduler: scheduler.open,
  openBoard: (id) => { phonePick(id); openModal(); },
  // Commit all and Deploy (D41), and the running deploy's terminal and abort (G8).
  skill: (card, deploy) => launchSkill(card, deploy), deployRunning, viewDeploy, abortDeploy,
  projectMenu: (id) => { const c = state.cards.get(id); if (c) openContext([c], innerWidth / 2, innerHeight); },
  editItemPref: (id, item) => { phonePick(id); editItemPref(item); },
  /** Dock `ref` and start it, as the console's Start does (`existing`: an offer's answer). */
  startNow: async (ref, existing = null) => {
    const c = state.console;
    if ((sameRef(c.active, ref) && c.active.run) || c.also?.some((r) => sameRef(r, ref))) { toast('Already running'); return null; }
    c.queue = c.queue.filter((r) => !sameRef(r, ref));
    if (!sameRef(c.active, ref)) { park(); c.active = ref; state.offer = null; resetReview(); }
    const pick = selection(prefOfRef(ref), state.cards.get(ref.project_id)?.settings, state.settings, startPick().agent);
    return startActive(pick.agent, pick.mode, existing ?? (pick.model || pick.pinned ? 'new' : null), pick.model);
  },
});
/** Select a project for main's own views (a Sandbox one isn't on the main board). */
function phonePick(id) {
  if (state.selected?.id !== id) board.select(id);
  if (state.selected?.id !== id) { state.selected = state.cards.get(id) ?? null; state.detail = null; loadDetail(); }
}

// ---------- navigation (D106) ----------
// The page is remembered in localStorage (restored after a refresh) and walked with history
// entries, so the mouse's back/forward buttons and the browser's own act inside Hot Swap.
let pageShown = null;   // last page recorded
let restoring = true;   // no recording until the startup restore has run
const pageNow = () => cleanPage({
  sandbox: state.sandbox, card: state.selected?.id, modal: state.modal, mtab: state.modalTab,
  settings: settingsOpen(), stab: settingsTab,
});
function notePage() {
  $('#supervisorBtn').hidden = !!(state.sandbox || state.modal || settingsOpen());
  if (restoring) return;
  const p = pageNow();
  if (pageShown && samePage(p, pageShown)) return;
  const first = !pageShown;
  pageShown = p;
  try {
    localStorage.setItem('hotswap.page', JSON.stringify(p));
    if (first) history.replaceState(p, '');
    else history.pushState(p, '');
  } catch { /* storage or history unavailable: just no memory */ }
}
/** Go to page `p` (history step or startup), without recording it again. */
function showPage(p) {
  p = cleanPage(p);
  restoring = true;
  try {
    if (!p.settings && settingsOpen()) closeSettings();
    if ((state.sandbox ?? null) !== p.sandbox) openSandbox(p.sandbox);
    if (p.card && state.cards.has(p.card)) { if (state.selected?.id !== p.card) board.select(p.card); }
    else { p.card = null; p.modal = false; if (state.selected) board.select(null); }
    if (p.modal && state.selected) { state.modalTab = p.mtab; if (state.modal) renderModal(); else openModal(); }
    else if (state.modal) closeModal();
    if (p.settings) { settingsTab = p.stab; openSettings(); }
  } finally { restoring = false; }
  pageShown = pageNow();
  try { localStorage.setItem('hotswap.page', JSON.stringify(pageShown)); } catch { /* fine */ }
}
window.addEventListener('popstate', (e) => { if (e.state) showPage(e.state); });
// Mouse back/forward: stop the webview navigating away, and step our own history instead.
const stepMouse = (e) => {
  const step = mouseStep(e.button);
  if (!step) return false;
  e.preventDefault();
  return true;
};
window.addEventListener('mousedown', stepMouse, true);
window.addEventListener('auxclick', stepMouse, true);
window.addEventListener('mouseup', (e) => {
  const step = mouseStep(e.button);
  if (!step) return;
  e.preventDefault();
  history.go(step);
}, true);

(async () => {
  startWebWatch();
  applyMobile();
  state.settings = await guard(api.getSettings());
  useTheme(state.settings.theme);
  board.sound = state.settings.sound;
  applyDefaultView();
  board.setView(state.settings.camera ? { az: state.settings.camera[0], el: state.settings.camera[1] } : defaultView(), false);
  state.console = await guard(api.getConsole());
  api.agentModels().then((m) => { state.models = m; renderServiceBars(); }).catch(() => {});
  await loadItemPrefs();
  await loadBoard();
  // Start with the visible cartridges packed using the remembered grouping and timeframe.
  board.tidy({ animate: false });
  board.fit(false);
  $('#stage').focus();
  try { showPage(JSON.parse(localStorage.getItem('hotswap.page') || 'null')); } catch { restoring = false; }
  pageShown = null; notePage(); // the restored page is this history entry
  showTutorial().then(firstStartDepsCheck);
  renderServiceBars();
  pollOllama();
  setInterval(pollOllama, 30_000);
  pollSubq();
  setInterval(pollSubq, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { pollOllama(); pollSubq(); refreshOpenPlan(); }
  });
  await Promise.all([pollSessions(), pollUsage()]);
  setInterval(pollSessions, 4000);
  setInterval(refreshOpenPlan, 4000);
  setInterval(refreshBoard, 20000);
  window.addEventListener('focus', refreshBoard);
  setInterval(pollUsage, 4000);
})();
