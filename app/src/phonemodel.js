// What the phone UI (F1, phone.js) shows, worked out from the app's state: no DOM here, so it
// can be tested in node (app/test/phone.test.js). Inputs are the shapes main.js keeps in
// `state`: console { active, queue, also }, sessions, questions, cards, and per-project details.
import { projectWaits } from './decisions.js';
import { ownerStatus } from './ownerboard.js';
import { search, cardText } from './cardsearch.js';

export const itemKey = (i) => `${i.source}#${i.id}`;
export const sameRef = (a, b) => !!a && !!b && a.project_id === b.project_id && (a.item_id ?? null) === (b.item_id ?? null);
export const workingIn = (s) => s.working_in ?? s.project;
const isHashId = (id) => /^h[0-9a-f]{8}(~\d+)?$/.test(id);
export const itemLabel = (i) => (isHashId(i.id) || i.title.startsWith(i.id) ? i.title : `${i.id} ${i.title}`);

/** Started runs: the active slot's and the ones going beside it (D30). */
export const runsOf = (con) => [con?.active, ...(con?.also ?? [])].filter((r) => r?.run);

/** The console run a session is doing: only a pane id links them reliably. */
export function runOf(s, con) {
  return s.pane ? runsOf(con).find((r) => r.run.pane === s.pane.id) ?? null : null;
}

/** H16: an idle session named for a card that has already left Running (handed off to Review,
 *  or done) is that card's finished run, not a stray "no plan card". Names read `Hot Swap: D82 …`;
 *  Codex retitles its threads, but still opens with `[Hot Swap] D82 …` (J17). `rerun`: ids of
 *  cards whose current run is in another pane (sent back and started again). */
export function handedOff(s, items, rerun = []) {
  if (s.status !== 'idle') return false;
  const id = /^\s*hot swap:\s*(\S+)/i.exec(s.name ?? '')?.[1] ?? /^\s*\[hot swap\]\s*(\S+)/i.exec(s.opening ?? '')?.[1];
  const it = id && items.find((i) => i.id === id);
  return !!it && (it.status === 'Review' || it.status === 'Done' || rerun.includes(id));
}

/** How much a session needs you: waiting on you, then working, idle, parked. Stale ones last. */
export const NEED = { blocked: 4, busy: 3, idle: 2, parked: 1 };

/** A short word for a status, subagents included (D103). */
export function statusWord(s) {
  const w = { busy: 'working', idle: 'idle', blocked: 'waiting on you', parked: 'parked', stale: 'gone' }[s.status] ?? s.status;
  const n = s.subagents ?? {};
  const sub = (k) => `${k} subagent${k === 1 ? '' : 's'}`;
  if (s.status === 'idle' && n.running) return `waiting on ${sub(n.running)}`;
  if (s.status === 'busy' && n.running) return `${w} +${sub(n.running)}`;
  if (s.status === 'idle' && n.idle) return `idle, ${sub(n.idle)} stalled`;
  return w;
}

/** The Agents tab: each live session with its project card and run, most in need first. A
 *  session with an unanswered question counts as waiting on you even if Claude says idle. */
export function agentList({ sessions, console: con, cards, questions = [] }, { stale = false } = {}) {
  const byName = new Map([...cards.values()].map((c) => [c.name, c]));
  const asked = new Set(questions.map((q) => q.session_id).filter(Boolean));
  return sessions
    .filter((s) => stale || s.status !== 'stale')
    .map((s) => {
      const run = runOf(s, con);
      const card = (run && cards.get(run.project_id)) ?? byName.get(workingIn(s)) ?? null;
      const need = asked.has(s.session_id) ? 'blocked' : s.status;
      return { s, run, card, need };
    })
    .sort((a, b) => (NEED[b.need] ?? 0) - (NEED[a.need] ?? 0) || String(b.s.updated ?? '').localeCompare(String(a.s.updated ?? '')));
}

/** Where an item sits in the console: 'running', its place in line (0 = docked, not started), or null. */
export function consoleSpot(projectId, item, con) {
  const ref = { project_id: projectId, item_id: itemKey(item) };
  if (sameRef(con.active, ref)) return con.active.run ? 'running' : 0;
  if (con.also?.some((r) => sameRef(r, ref))) return 'running';
  const i = con.queue.findIndex((r) => sameRef(r, ref));
  return i < 0 ? null : i + 1;
}

/** The questions on an item: tied by the agent's item, or (older ones with none) the project's
 *  only running item. */
export function questionsFor(projectId, item, items, { questions, console: con }) {
  const key = itemKey(item);
  return questions.filter((q) => {
    if (q.project_id !== projectId) return false;
    if (q.item_id) return q.item_id === key;
    const running = items.filter((i) => consoleSpot(projectId, i, con) === 'running');
    return running.length === 1 && itemKey(running[0]) === key;
  });
}

/** The column an item shows in, as the desktop kanban decides it (D44), squads aside. */
export function columnOf(projectId, item, items, ctx, waits = []) {
  const st = item.status;
  if (st !== 'Done' && (questionsFor(projectId, item, items, ctx).length || waits.some((w) => w.key === itemKey(item)))) return 'Decisions';
  if (st === 'Done' || st === 'Review') return st;
  const spot = consoleSpot(projectId, item, ctx.console);
  if (spot === 'running') return 'InProgress';
  if (spot != null) return 'Queued';
  return st === 'InProgress' ? 'InProgress' : 'Ready';
}

export const COLUMNS = [
  ['Decisions', 'Needs you'],
  ['InProgress', 'Running'],
  ['Review', 'Review'],
  ['Queued', 'Queued'],
  ['Ready', 'To do'],
  ['Done', 'Done'],
];

/** A project's items by column (in plan order; Queued in queue order, Done newest first). */
export function projectColumns(card, detail, ctx) {
  const items = detail?.records?.items ?? [];
  const waits = projectWaits(card, ctx.sessions ?? [], ctx.console);
  const out = Object.fromEntries(COLUMNS.map(([k]) => [k, []]));
  for (const i of items) out[columnOf(card.id, i, items, ctx, waits)].push(i);
  out.Queued.sort((a, b) => consoleSpot(card.id, a, ctx.console) - consoleSpot(card.id, b, ctx.console));
  out.Done.reverse();
  return out;
}

export const isPermission = (s) => /permission|approval/i.test(s.needs ?? '');

/** D120 on the phone: the project's cards matching `query` (their text and history), best first. */
export const findCards = (detail, query, more = false) => search(detail?.records?.items ?? [], (i) => cardText(i, itemKey(i), detail.history), query, more);

/** Everything waiting on you, across projects:
 *  - questions: `hotswap ask` questions, unanswered;
 *  - waiting: sessions waiting on you (a permission prompt, a question in the terminal) that no
 *    question above already covers, permission prompts first (D132);
 *  - reviews: runs and Review items to accept or send back (`kind` run: the active slot, also:
 *    a run beside it, item: a plan item in Review with no run in the console);
 *  - stalled: started runs whose agent went idle without a handoff;
 *  - todos: owner to-dos not done, the ones being done first and the waiting ones last. */
export function inbox({ sessions, questions, console: con, cards, details, review }) {
  const asked = new Set(questions.map((q) => q.session_id).filter(Boolean));
  const live = sessions.filter((s) => s.status !== 'stale');
  const bySession = (r) => (r.run.pane ? live.find((s) => s.pane?.id === r.run.pane) : null) ?? null;
  const waiting = live.filter((s) => s.status === 'blocked' && !asked.has(s.session_id))
    .sort((a, b) => isPermission(b) - isPermission(a))
    .map((s) => ({ s, run: runOf(s, con), card: cards.get(runOf(s, con)?.project_id) ?? [...cards.values()].find((c) => c.name === workingIn(s)) ?? null }));

  const reviews = [];
  const seen = new Set();
  const a = con.active;
  if (a?.run) {
    const s = bySession(a);
    const working = !!s && ['busy', 'blocked'].includes(s.status);
    const round = Date.parse(a.run.sent_back_at ?? a.run.started_at);
    const ready = !working && ((review?.handoffs?.length ?? 0) > 0 || (!s && Date.now() - round > 60_000));
    if (ready) { reviews.push({ kind: 'run', ref: a, card: cards.get(a.project_id), session: s }); seen.add(`${a.project_id}|${a.item_id}`); }
  }
  for (const [pid, d] of details) {
    const card = cards.get(pid);
    if (!card || card.external) continue;
    for (const item of d?.records?.items ?? []) {
      if (item.status !== 'Review' || seen.has(`${pid}|${itemKey(item)}`)) continue;
      const ref = { project_id: pid, item_id: itemKey(item) };
      const also = con.also?.find((r) => sameRef(r, ref));
      if (sameRef(a, ref) && a.run) continue; // the active run, still working: not ready yet
      reviews.push(also ? { kind: 'also', ref: also, card, item, session: bySession(also) } : { kind: 'item', card, item });
    }
  }

  const stalled = runsOf(con).filter((r) => {
    const s = bySession(r);
    if (reviews.some((v) => v.ref && sameRef(v.ref, r))) return false;
    return s && s.status === 'idle' && !(s.subagents?.running) && !asked.has(s.session_id);
  }).map((r) => ({ ref: r, card: cards.get(r.project_id), session: bySession(r) }));

  const todos = [];
  for (const [pid, d] of details) {
    for (const t of d?.owner_todos ?? []) if (ownerStatus(t) !== 'done' && cards.has(pid)) todos.push({ card: cards.get(pid), todo: t });
  }
  const rank = { doing: 0, todo: 1, waiting: 2 };
  todos.sort((x, y) => rank[ownerStatus(x.todo)] - rank[ownerStatus(y.todo)]);
  return { questions, waiting, reviews, stalled, todos, count: questions.length + waiting.length + reviews.length };
}

/** Projects whose plans the inbox reads: the ones with runs, queue entries, questions or live
 *  agents, then the most recently active, up to `max`. */
export function hotProjects({ cards, console: con, questions, sessions }, max = 16) {
  const ids = new Set();
  for (const r of [con.active, ...(con.also ?? []), ...con.queue]) if (r) ids.add(r.project_id);
  for (const q of questions) ids.add(q.project_id);
  const byName = new Map([...cards.values()].map((c) => [c.name, c.id]));
  for (const s of sessions) if (s.status !== 'stale' && byName.has(workingIn(s))) ids.add(byName.get(workingIn(s)));
  const rest = [...cards.values()].filter((c) => !c.is_group && !c.case && !c.hidden && !ids.has(c.id) && c.open_items)
    .sort((x, y) => (y.last_active ?? 0) - (x.last_active ?? 0));
  for (const c of rest) { if (ids.size >= max) break; ids.add(c.id); }
  return [...ids].filter((id) => cards.has(id));
}

export function returnedReviewNote(history, key) {
  return history?.findLast((h) => h.item_id === key && h.actor === 'me' && h.tried.startsWith('Returned to To do: '))?.outcome;
}

/** The projects list: real projects (not groups or the Sandbox case), filtered by `query`,
 *  those with something going on first, then by last activity. */
export function projectList(cards, { query = '', busy = new Set(), hidden = false, sandbox = null } = {}) {
  const q = query.trim().toLowerCase();
  return [...cards.values()]
    .filter((c) => !c.is_group && !c.case && (hidden || !c.hidden))
    .filter((c) => (c.group ?? null) === sandbox)
    .filter((c) => !q || c.name.toLowerCase().includes(q) || (c.next_step ?? '').toLowerCase().includes(q) || (c.description ?? '').toLowerCase().includes(q))
    .sort((a, b) => (busy.has(b.id) - busy.has(a.id)) || (b.last_active ?? 0) - (a.last_active ?? 0) || a.name.localeCompare(b.name));
}

/** "3m", "2h", "4d" since an ISO time or unix seconds. */
export function since(t, now = Date.now()) {
  if (t == null || t === '') return '';
  const ms = typeof t === 'number' ? t * 1000 : Date.parse(t);
  if (Number.isNaN(ms)) return '';
  const m = Math.round((now - ms) / 60000);
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}
