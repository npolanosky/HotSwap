import test from 'node:test';
import assert from 'node:assert/strict';
import { agentList, inbox, projectColumns, hotProjects, projectList, statusWord, since, findCards } from '../src/phonemodel.js';

const card = (id, name, o = {}) => [id, { id, name, open_items: 1, last_active: 0, ...o }];
const cards = new Map([card('p', 'Proj', { last_active: 50 }), card('q', 'Other', { last_active: 100 }), card('g', 'Group', { is_group: true })]);
const item = (id, status) => ({ id, title: `${id} title`, status, source: 'plan/PLAN.md', line: 1, phase: 'A' });
const sess = (id, status, o = {}) => ({ session_id: id, agent: 'claude', status, project: 'Proj', feed: [], pane: { id: `%${id}` }, ...o });
const empty = { active: null, queue: [], also: [] };

test('the phone lists experiments only inside their Sandbox case', () => {
  const projects = new Map([...cards,
    card('box', 'Sandbox', { case: true }),
    card('toy', 'Sandbox/toy', { group: 'Sandbox' }),
    card('secret', 'Sandbox/hidden', { group: 'Sandbox', hidden: true }),
    card('other', 'sandbox/sketch', { group: 'sandbox' }),
  ]);
  assert.deepEqual(projectList(projects).map((c) => c.id), ['q', 'p']);
  assert.deepEqual(projectList(projects, { sandbox: 'Sandbox' }).map((c) => c.id), ['toy']);
  assert.deepEqual(projectList(projects, { sandbox: 'sandbox' }).map((c) => c.id), ['other']);
});

test('agents sort by need, and a session with a question counts as waiting on you', () => {
  const sessions = [sess('1', 'idle', { updated: '2026-01-01' }), sess('2', 'busy'), sess('3', 'idle', { updated: '2026-02-01' }), sess('4', 'stale')];
  const list = agentList({ sessions, console: empty, cards, questions: [{ session_id: '1', project_id: 'p' }] });
  assert.deepEqual(list.map((a) => a.s.session_id), ['1', '2', '3']);
  assert.equal(list[0].need, 'blocked');
  assert.equal(list[0].card.id, 'p');
  assert.equal(agentList({ sessions, console: empty, cards }, { stale: true }).length, 4);
});

test('a run links its session to the run project even when it works elsewhere', () => {
  const con = { ...empty, also: [{ project_id: 'q', item_id: 'plan/PLAN.md#B', run: { pane: '%2' } }] };
  const [a] = agentList({ sessions: [sess('2', 'busy', { working_in: 'Proj' })], console: con, cards });
  assert.equal(a.card.id, 'q');
  assert.equal(a.run.item_id, 'plan/PLAN.md#B');
});

test('columns: running, queued, decisions and done follow the console and questions', () => {
  const items = [item('A', 'Ready'), item('B', 'Ready'), item('C', 'InProgress'), item('D', 'Done'), item('E', 'Review'), item('F', 'Done')];
  const con = { active: { project_id: 'p', item_id: 'plan/PLAN.md#C', run: { pane: '%9' } }, queue: [{ project_id: 'p', item_id: 'plan/PLAN.md#B' }], also: [] };
  const cols = projectColumns(cards.get('p'), { records: { items } }, { console: con, questions: [], sessions: [] });
  assert.deepEqual(cols.Ready.map((i) => i.id), ['A']);
  assert.deepEqual(cols.Queued.map((i) => i.id), ['B']);
  assert.deepEqual(cols.InProgress.map((i) => i.id), ['C']);
  assert.deepEqual(cols.Done.map((i) => i.id), ['F', 'D']);
  const asked = projectColumns(cards.get('p'), { records: { items } }, { console: con, questions: [{ project_id: 'p', text: '?' }], sessions: [] });
  assert.deepEqual(asked.Decisions.map((i) => i.id), ['C']); // an old question with no item: the only running card
});

test('inbox: questions, blocked sessions not already asked, reviews and stalled runs', () => {
  const items = [item('A', 'Review'), item('B', 'Review'), item('C', 'InProgress')];
  const con = {
    active: { project_id: 'p', item_id: 'plan/PLAN.md#A', run: { pane: '%1', started_at: new Date().toISOString() } },
    queue: [],
    also: [{ project_id: 'p', item_id: 'plan/PLAN.md#C', run: { pane: '%3' } }],
  };
  const sessions = [sess('1', 'idle'), sess('2', 'blocked'), sess('3', 'idle'), sess('5', 'blocked')];
  const questions = [{ id: 'x', project_id: 'p', session_id: '5', text: 'Which?' }];
  const box = inbox({ sessions, questions, console: con, cards, details: new Map([['p', { records: { items }, owner_todos: [{ id: 't', title: 'Look', done: false }, { id: 'u', done: true }] }]]), review: { handoffs: [{ tried: 'x' }] } });
  assert.deepEqual(box.waiting.map((w) => w.s.session_id), ['2']);
  assert.deepEqual(box.reviews.map((r) => r.kind), ['run', 'item']);
  assert.equal(box.reviews[1].item.id, 'B');
  assert.deepEqual(box.stalled.map((r) => r.ref.item_id), ['plan/PLAN.md#C']);
  assert.deepEqual(box.todos.map((t) => t.todo.id), ['t']);
  assert.equal(box.count, 4);
  // Still working: the active run is no review yet, and its Review line is not offered twice.
  const working = inbox({ sessions: [sess('1', 'busy')], questions: [], console: con, cards, details: new Map([['p', { records: { items } }]]), review: null });
  assert.deepEqual(working.reviews.map((r) => r.item.id), ['B']);
});

test('hot projects and the project list skip groups, put busy ones first', () => {
  assert.deepEqual(hotProjects({ cards, console: empty, questions: [], sessions: [sess('1', 'busy')] }), ['p', 'q']);
  assert.deepEqual(projectList(cards).map((c) => c.id), ['q', 'p']);
  assert.deepEqual(projectList(cards, { busy: new Set(['p']) }).map((c) => c.id), ['p', 'q']);
  assert.deepEqual(projectList(cards, { query: 'oth' }).map((c) => c.id), ['q']);
});

test('status words and ages', () => {
  assert.equal(statusWord({ status: 'idle', subagents: { running: 2 } }), 'waiting on 2 subagents');
  assert.equal(statusWord({ status: 'blocked' }), 'waiting on you');
  assert.equal(since(new Date(Date.now() - 3 * 60000).toISOString()), '3m');
  assert.equal(since(Date.now() / 1000 - 7200), '2h');
});

test('H16 handedOff: an idle session of a card in Review or Done is not a stray', async () => {
  const { handedOff } = await import('../src/phonemodel.js');
  const items = [{ id: 'D1', status: 'Review' }, { id: 'D2', status: 'InProgress' }, { id: 'D3', status: 'Done' }];
  const s = (name, status = 'idle') => ({ name, status });
  assert.equal(handedOff(s('Hot Swap: D1 thing'), items), true);
  assert.equal(handedOff(s('Hot Swap: D3 thing'), items), true);
  assert.equal(handedOff(s('Hot Swap: D2 thing'), items), false); // still running
  assert.equal(handedOff(s('Hot Swap: D1 thing', 'busy'), items), false);
  assert.equal(handedOff(s('Hot Swap: myproject'), items), false); // deploy or side task
  assert.equal(handedOff(s(undefined), items), false);
  // J17: Codex retitles its thread; the opening still names the card.
  const cx = (opening, status = 'idle') => ({ status, name: 'Enforce title limits', opening });
  assert.equal(handedOff(cx('[Hot Swap] D1 thing'), items), true);
  assert.equal(handedOff(cx('[Hot Swap] D2 thing'), items), false);
  assert.equal(handedOff(cx('look at D1'), items), false);
  // D2 was sent back and runs again in another pane: the first run's session is finished.
  assert.equal(handedOff(cx('[Hot Swap] D2 thing'), items, ['D2']), true);
  assert.equal(handedOff(cx('[Hot Swap] D2 thing', 'busy'), items, ['D2']), false);
});

test('the inbox puts permission prompts first and orders to-dos by their status', () => {
  const sessions = [sess('1', 'blocked', { needs: 'a question in the terminal' }), sess('2', 'blocked', { needs: 'permission to run Bash' })];
  const details = new Map([['p', { records: { items: [] }, owner_todos: [
    { id: 'w', status: 'waiting' }, { id: 't' }, { id: 'x', done: true }, { id: 'd', status: 'doing' }, { id: 'f', status: 'done' },
  ] }]]);
  const box = inbox({ sessions, questions: [], console: empty, cards, details });
  assert.deepEqual(box.waiting.map((w) => w.s.session_id), ['2', '1']);
  assert.deepEqual(box.todos.map((x) => x.todo.id), ['d', 't', 'w']);
});

test('card search looks at a card and its history', () => {
  const detail = { records: { items: [item('A', 'Done'), item('B', 'Ready'), item('C', 'Ready'), item('D', 'Ready')] },
    history: [{ item_id: 'plan/PLAN.md#A', tried: 'rewrote the websocket' }] };
  assert.equal(findCards(detail, 'websocket').hits[0].id, 'A');
  assert.equal(findCards(detail, 'zzzz').hits.length, 0);
});
