import test from 'node:test';
import assert from 'node:assert/strict';
import { route, preview, capacity, assigned, waitReason, classify, tiers, warmSessions } from '../src/router.js';

const list = (...ids) => ids.map(id => ({ id }));
const meter = (used_percentage, projected = 50, rate_per_hour = 1) => ({
  updated_at: 999, five_hour: { used_percentage, resets_at: 15000 },
  pace: { five_hour: { projected, rate_per_hour } },
});
function context() {
  return {
    now: 1000, busy: new Set(), failed: new Set(), available: new Set(['claude', 'codex', 'ollama']),
    limits: { holds: [], paused: [], guard: { enabled: true, threshold: 97 } },
    models: {
      claude: list('opus', 'haiku', 'sonnet', 'claude-fable-5-2'),
      codex: list('astra-6.3', 'gpt-5', 'gpt-mini'),
      ollama: list('llama:8b', 'qwen4:32b'),
    },
    usage: { claude: meter(10), codex: meter(10) },
  };
}
const pick = (label, ctx, pref, project) => route({ label }, pref, project, ctx);

test('prefer Qwen4, use a small chat model only for tiny work during outage', () => {
  const c = context();
  for (const label of ['fix typo', 'edit README']) assert.equal(pick(label, c).model, 'qwen4:32b');
  c.models.ollama = list('llama:70b', 'qwen4-embedding:4b', 'llama:8b');
  assert.equal(pick('fix typo', c).model, 'llama:8b');
  assert.equal(pick('edit README', c).model, 'haiku');
  c.models.ollama = [];
  assert.equal(pick('fix typo', c).model, 'haiku');
});

test('five tiers, escalation from details, and equivalent models on a busy provider', () => {
  const c = context();
  for (const [label, claude, codex] of [
    ['implement search', 'sonnet', 'gpt-mini'], ['fix database race condition', 'opus', 'gpt-5'],
    ['distributed architecture', 'claude-fable-5-2', 'astra-6.3'],
  ]) {
    c.busy.clear();
    assert.equal(pick(label, c).model, claude);
    c.busy.add('claude');
    assert.equal(pick(label, c).model, codex);
  }
  assert.equal(pick('fix typo', c, { detail: 'include an adversarial review' }).tier, 'expert');
  assert.equal(preview({ label: 'edit docs' }, {}, {}, c.models), 'simple · qwen4:32b');
});

test('wait on a pin, keep it across resets and never alter user preferences', () => {
  const c = context(), pref = Object.freeze({ agent: 'claude', model: 'special' });
  c.limits.holds.push({ agent: 'claude', until: 2000 });
  assert.equal(pick('fix typo', c, pref).agent, undefined);
  c.limits.holds = [];
  assert.equal(pick('fix typo', c, pref, { agent: 'codex' }).model, 'special');
  assert.equal(pick('edit docs', c, {}, pref).model, 'special');
  assert.equal(pick('edit docs', c, { agent: 'ollama', model: 'offline' }).agent, undefined);
  c.available.delete('claude');
  assert.equal(pick('edit docs', c, pref).agent, undefined);
});

test('H5 skips models by provider and lets a card explicitly use an excluded model', () => {
  const c = context();
  c.excludedAutoModels = { ollama: ['qwen4:32b'], claude: ['sonnet'] };
  assert.equal(pick('fix typo', c).model, 'llama:8b');
  assert.equal(pick('implement search', c, { agent: 'claude' }).model, 'haiku');
  const project = { agent: 'claude', model: 'sonnet' };
  const ref = { label: 'implement search' };
  const estimate = (pref, project) => preview(ref, pref, project, c.models, c.hierarchy, c.excludedAutoModels);
  assert.equal(pick(ref.label, c, {}, project).model, undefined);
  assert.equal(estimate({}, project), 'medium · claude');
  assert.equal(pick(ref.label, c, project).model, 'sonnet');
  assert.equal(estimate(project), 'medium · sonnet');
  c.models.codex = list('gpt-mini');
  c.excludedAutoModels.claude.push('gpt-mini');
  assert.equal(pick(ref.label, c, { agent: 'codex' }).model, 'gpt-mini');
  c.excludedAutoModels.codex = ['gpt-mini'];
  assert.equal(pick(ref.label, c, { agent: 'codex' }).agent, undefined);
  c.models.codex = [];
  assert.equal(pick(ref.label, c, { agent: 'codex' }).agent, undefined);
  assert.equal(pick(ref.label, c, { agent: 'codex', model: 'gpt-mini' }).model, 'gpt-mini');
});

test('projected exhaustion, expected run duration and weekly headroom can each change the route', () => {
  const c = context();
  c.usage.claude = meter(8, 200);
  c.usage.codex = meter(42);
  assert.equal(pick('database', c).agent, 'codex');
  c.usage.claude = meter(60, 90, 60);
  c.usage.codex.seven_day = { used_percentage: 96, resets_at: 2000 };
  assert.equal(pick('database', c).agent, undefined);
  c.usage.codex.seven_day.resets_at = 999;
  assert.equal(pick('database', c).agent, 'codex');
  c.usage.codex = meter(85);
  assert.equal(pick('architecture', c).agent, undefined);
  assert.equal(pick('implement search', c).agent, 'claude');
});

test('unknown meters lose to known headroom, failed choices back off', () => {
  const c = context();
  c.usage.claude = null;
  assert.equal(pick('database', c).agent, 'codex');
  c.failed.add('codex/gpt-5');
  assert.equal(pick('database', c).model, 'astra-6.3');
  c.busy.add('codex');
  assert.equal(pick('database', c).model, 'opus');
});

test('cold starts, paused panes, a prior handoff and a new handoff on the same project', async () => {
  const since = '2026-01-01T00:00:00Z', now = Date.parse(since);
  const active = { project_id: 'p', item_id: 'plan#A', run: { agent: 'ollama', pane: '%1', started_at: since } };
  const c = { active: null, also: [active], queue: [{ project_id: 'p' }] };
  const limits = context().limits;
  const sessions = [{ session_id: 'id', agent: 'codex', status: 'idle', pane: { id: '%1' } }];
  c.handed_off = [];
  const check = (ms = 70000) => capacity(c, sessions, limits, now + ms);
  assert.ok((await check(5000)).busy.has('ollama'));
  assert.ok((await check()).occupied.has('p'));
  c.stalled = [1];
  assert.equal(check().occupied.size, 0);
  assert.ok(check(5000).occupied.has('p'));
  for (const status of ['busy', 'blocked']) {
    sessions[0].status = status;
    assert.ok(check().occupied.has('p'));
  }
  sessions[0].status = 'idle';
  limits.paused.push({ session_id: 'id' });
  assert.equal(check().occupied.size, 0);
  assert.equal(check().pausedRuns.get('%1'), 'ollama');
  limits.paused.pop();
  c.stalled = [];
  c.handed_off.push(1);
  assert.equal((await check()).occupied.size, 0);
  limits.paused.push({ session_id: 'id' });
  assert.equal(check().occupied.size, 0);
  sessions[0].status = 'busy';
  assert.deepEqual(check().busy, new Set(['ollama']));
  assert.equal(check().running.size, 0);
  assert.equal(check().names.size, 0);
});

test('H17: another provider can dispatch at the cap while the original pane waits', () => {
  const c = context();
  c.maxActive = 1;
  const a = { project_id: 'p', run: { agent: 'claude', model: 'opus', pane: '%1' } };
  const ref = { project_id: 'p', label: 'implement search' };
  const snap = { active: a, also: [], handed_off: [] };
  const sessions = [{ agent: 'claude', session_id: 'paused', pane: { id: '%1' }, project: 'P', status: 'busy' }];
  c.limits.paused.push({ session_id: 'paused' });
  Object.assign(c, capacity(snap, sessions, c.limits, Date.now()));
  assert.equal(c.occupied.has('p'), false);
  assert.equal(c.names.has('P'), false);
  assert.equal(route(ref, {}, {}, c).agent, 'codex');
  assert.equal(assigned({ agent: 'codex' }, {}, {}, 'claude', c).agent, 'codex');
  assert.equal(assigned({ agent: 'claude', model: 'sonnet' }, {}, {}, 'claude', c).full, true);

  c.usage.codex = meter(100);
  c.available.delete('ollama');
  assert.equal(route(ref, {}, {}, c).agent, undefined);
  assert.equal(assigned({ agent: 'codex' }, {}, {}, 'claude', c).agent, undefined);
  c.usage.codex = meter(10);
  c.limits.paused = [];
  Object.assign(c, capacity(snap, sessions, c.limits, Date.now()));
  assert.equal(c.occupied.has('p'), true);
  assert.equal(route(ref, {}, {}, c).full, true);
});

test('ordinary queue uses the card, compatible project and per-provider defaults in order', () => {
  const c = context();
  const settings = { agent_models: { codex: 'gpt-5', claude: 'haiku' }, agent_modes: { codex: 'auto', claude: 'full' } };
  const project = { agent: 'claude', model: 'opus' };
  const pick = pref => assigned(pref, project, settings, 'ollama', c);
  assert.deepEqual(pick({ agent: 'codex' }), { agent: 'codex', model: 'gpt-5', mode: 'auto', pinned: true });
  assert.equal(pick({ agent: 'claude' }).model, 'opus');
  assert.equal(pick({}).model, 'opus');
  assert.equal(pick({ agent: 'claude', model: 'sonnet' }).model, 'sonnet');
  assert.equal(assigned({}, {}, settings, 'codex', c).model, 'gpt-5');
  c.limits.holds.push({ agent: 'claude', until: 2000 });
  assert.equal(pick({}).agent, undefined);
  assert.equal(pick({ agent: 'codex' }).agent, 'codex');
  assert.equal(pick({ agent: 'ollama', model: 'missing' }).agent, undefined);
});

test('both queue modes can start another model while a pinned model is starting or busy', () => {
  const c = context();
  const a = { project_id: 'p', run: { agent: 'claude', model: 'opus', pane: '%5', started_at: new Date().toISOString() } };
  const snapshot = { active: a, also: [], handed_off: [] };
  for (const sessions of [[], [{ pane: { id: '%5' }, status: 'busy', agent: 'claude' }]]) {
    Object.assign(c, capacity(snapshot, sessions, c.limits, Date.now()));
    for (const resolve of [pref => assigned(pref, {}, {}, 'ollama', c), pref => pick('Fix typo', c, pref)]) {
      assert.equal(resolve({ agent: 'claude', model: 'opus' }).agent, undefined);
      assert.equal(resolve({ agent: 'claude', model: 'sonnet' }).model, 'sonnet');
      assert.equal(resolve({ agent: 'codex', model: 'gpt-mini' }).model, 'gpt-mini');
    }
  }
  snapshot.handed_off.push(0);
  Object.assign(c, capacity(snapshot, [], c.limits, Date.now()));
  assert.equal(assigned({ agent: 'claude', model: 'opus' }, {}, {}, 'codex', c).model, 'opus');
});

test('D102: a scheduler-wide cap holds every start until an agent finishes', () => {
  const c = context();
  c.running = new Map([['%1', 'claude'], ['%2', 'codex'], ['%3', 'ollama'], ['%4', 'codex']]);
  assert.equal(pick('implement search', c).full, true);
  assert.equal(pick('implement search', c).agent, undefined);
  assert.equal(assigned({ agent: 'codex' }, {}, {}, 'codex', c).agent, undefined);
  c.maxActive = 5;
  assert.equal(pick('implement search', c).agent, 'claude');
  c.running.delete('%4');
  c.maxActive = null;
  assert.equal(assigned({ agent: 'codex' }, {}, {}, 'codex', c).agent, 'codex');
});

test('D102: another run on a provider waits if its pace would exhaust the window before reset', () => {
  const c = context();
  // 10% used, 4h left, 10%/h with one run: a second run doubles it to 90% by reset, under 97.
  c.usage.claude = meter(10, 50, 10);
  c.usage.codex = meter(10, 50, 10);
  c.running = new Map([['%1', 'claude']]);
  assert.equal(pick('implement search', c).agent, 'claude');
  c.usage.claude = meter(10, 60, 12.5);
  assert.equal(pick('implement search', c).agent, 'codex');
  // The first run on a provider is never held back by pace alone, and tiny tasks pass.
  c.running.set('%2', 'codex');
  c.usage.codex = meter(10, 60, 12.5);
  assert.equal(pick('implement search', c).agent, undefined);
  assert.equal(pick('fix typo', c).agent, 'ollama');
  c.running.clear();
  assert.equal(pick('implement search', c).agent, 'claude');
});

test('D102: equal providers keep a project on the one that ran its last task', () => {
  const c = context();
  const at = (agent) => { c.affinity = new Map([['p', agent]]); return route({ label: 'implement search', project_id: 'p' }, {}, {}, c).agent; };
  assert.equal(at('codex'), 'codex');
  assert.equal(at('claude'), 'claude');
  c.usage.codex = meter(40);
  assert.equal(at('codex'), 'claude');
});

test('D102: capacity counts a run and its own busy session once', () => {
  const a = { project_id: 'p', run: { agent: 'claude', pane: '%5', started_at: new Date().toISOString() } };
  const sessions = [{ pane: { id: '%5' }, status: 'busy', agent: 'claude' }, { pane: { id: '%9' }, status: 'busy', agent: 'codex' }];
  const { running } = capacity({ active: a, also: [], handed_off: [] }, sessions, context().limits, Date.now());
  assert.deepEqual([...running.values()].sort(), ['claude', 'codex']);
});

test('H1: a waiting task names what it waits behind', () => {
  const card = { id: 'p', name: 'Proj' };
  const ref = { project_id: 'p', label: 'H2 more' };
  const run = { project_id: 'p', label: 'H1 info', run: { agent: 'claude', model: 'opus' } };
  assert.equal(waitReason(ref, { card, runs: [null, run] }).text, 'after H1 info (claude / opus)');
  const r = waitReason(ref, { card, runs: [{ ...run, item_id: 'H1' }], ahead: [{ item_id: 'H3', label: 'H3 three' }] });
  assert.equal(r.text, 'after H1 (claude / opus), then H3');
  assert.equal(r.long, 'after H1 info (claude / opus), then H3 three');
  assert.equal(waitReason(ref, { card, sessions: [{ agent: 'codex', status: 'blocked' }] }).text, 'after a codex session waiting for you');
  assert.equal(waitReason(ref, { card, runs: [run] }).hold, 'Proj busy');
  assert.equal(waitReason(ref, { card, question: true }).hold, 'Question waiting for you');
  assert.equal(waitReason(ref, { card, retryMs: 4200 }).text, 'retry in 5 s');
  assert.equal(waitReason(ref, {}).hold, 'Project not on the board');
});

test('H1: capacity can plan as if one project were free', () => {
  const snap = { active: { project_id: 'p', run: { agent: 'claude', model: 'opus', pane: '%1', started_at: '2026-01-01T00:00:00Z' } },
    also: [{ project_id: 'q', run: { agent: 'codex', model: '', pane: '%2', started_at: '2026-01-01T00:00:00Z' } }], handed_off: [] };
  const sessions = [{ status: 'busy', agent: 'claude', project: 'P', working_in: 'P', pane: { id: '%1' } },
    { status: 'busy', agent: 'codex', project: 'Q', working_in: 'Q', pane: { id: '%2' } }];
  const limits = { paused: [] };
  const all = capacity(snap, sessions, limits, Date.parse('2026-01-01T00:00:10Z'));
  assert.deepEqual([...all.busy].sort(), ['claude', 'codex']);
  const free = capacity(snap, sessions, limits, Date.parse('2026-01-01T00:00:10Z'), { id: 'p', name: 'P' });
  assert.deepEqual([...free.busy], ['codex']);
  assert.ok(!free.occupied.has('p') && free.occupied.has('q') && !free.names.has('P'));
});

test('D108 classification weighs breadth, hedges and send-backs, not just keywords', () => {
  const t = (label, extra = {}, detail) => tiers[classify({ label, ...extra }, detail ? { detail } : {})];
  assert.equal(t('fix typo in readme'), 'tiny');
  assert.equal(t('add scheduler option to queue tasks'), 'medium');
  assert.equal(t('small fix to the build button'), 'simple');
  assert.equal(t('update docs in a.md b.md c.md'), 'medium');
  assert.equal(t('rename label', {}, '- a\n- b\n- c\n- d'), 'medium');
  assert.equal(t('implement search', { feedback: 'missed the empty case' }), 'high');
  assert.equal(t('database race condition in encryption'), 'expert');
});

test('H8: a provider within two points of the cap is skipped, not started and paused at once', () => {
  const c = context();
  c.usage.claude = meter(95.5, 0, 0);
  c.usage.codex = meter(10);
  assert.equal(pick('fix typo', { ...c, models: { ...c.models, ollama: [] } }).agent, 'codex');
});

test('H10: a warm session of the project wins its equivalent model and ties on a level', () => {
  const c = context();
  const ref = { label: 'implement search', project_id: 'p' };
  // Without one: sonnet, the first equivalent; quota decides the agent.
  assert.equal(route(ref, null, null, c).model, 'sonnet');
  const launch = (agent, model, mode = 'auto', project_id = 'p') => ({ warm: { agent, model, mode, project_id } });
  c.warm = warmSessions([launch('claude', 'haiku'), launch('codex', 'gpt-5', 'default'), launch('claude', 'opus', 'auto', 'q'), {}], { claude: 'auto' });
  assert.deepEqual([...c.warm.keys()], ['p', 'q']); // codex was launched in another mode: not warm
  const r = route(ref, null, null, c);
  assert.deepEqual([r.agent, r.model, r.warm], ['claude', 'haiku', true]);
  // Another project's session doesn't count, and a model outside the tier's equivalents isn't taken.
  assert.equal(route({ ...ref, project_id: 'x' }, null, null, c).warm, undefined);
  c.warm = warmSessions([launch('claude', 'claude-fable-5-2')], { claude: 'auto' });
  assert.equal(route(ref, null, null, c).model, 'sonnet');
  // A pin still holds.
  c.warm = warmSessions([launch('claude', 'haiku')], { claude: 'auto' });
  assert.equal(route(ref, { agent: 'codex' }, null, c).agent, 'codex');
});

test('H10: a warm weaker model never beats the best cold one, and a busy provider still takes a warm task', () => {
  const c = context();
  const expert = { label: 'distributed architecture', project_id: 'p' };
  c.warm = warmSessions([{ warm: { agent: 'claude', model: 'opus', mode: 'default', project_id: 'p' } }]);
  assert.deepEqual([route(expert, null, null, c).agent, route(expert, null, null, c).model], ['claude', 'claude-fable-5-2']);
  // Claude busy in another project on another model: the warm sonnet session still gets the task.
  const c2 = context();
  c2.busy.add('claude');
  c2.runningModels = new Map([['claude', new Set(['opus'])]]);
  const ref = { label: 'implement search', project_id: 'p' };
  assert.equal(route(ref, null, null, c2).agent, 'codex');
  c2.warm = warmSessions([{ warm: { agent: 'claude', model: 'sonnet', mode: 'default', project_id: 'p' } }]);
  assert.deepEqual([route(ref, null, null, c2).agent, route(ref, null, null, c2).model, route(ref, null, null, c2).warm], ['claude', 'sonnet', true]);
});

test('H18: only an eligible provider can explain a wait, until its last reset', () => {
  const c = context(), pref = { agent: 'claude' };
  const weekly = { agent: 'claude', until: 3000 };
  c.limits.holds = [{ agent: 'codex', until: 5000 }, weekly, { agent: 'claude', until: 2000 }];
  for (const resolve of [() => assigned(pref, {}, {}, 'codex', c), () => pick('fix typo', c, pref)]) {
    c.now = 1000;
    assert.equal(resolve().hold, weekly);
    c.now = 3000;
    assert.equal(resolve().agent, 'claude');
    c.busy.add('claude');
    assert.equal(resolve().agent, undefined);
    assert.equal(resolve().hold, undefined);
    c.busy.clear();
  }
});

test('SubQ routing is opt-in, has its own model, and waits if unavailable', () => {
  const c = context();
  const model = 'subq-savant-latest';
  const ref = { label: 'implement search' };
  c.available.add('subq');
  c.models.subq = list(model);
  assert.equal(route(ref, {}, {}, c).agent, 'claude');

  c.limits.holds.push({ agent: 'codex', until: 2000 });
  assert.equal(route(ref, { agent: 'subq' }, {}, c).model, model);
  assert.equal(assigned({ agent: 'subq' }, {}, {}, 'claude', c).model, model);

  c.hierarchy = { medium: [['subq'], ['claude']] };
  assert.equal(route(ref, {}, {}, c).agent, 'subq');
  c.excludedAutoModels = { subq: [model] };
  assert.equal(route(ref, {}, {}, c).agent, 'claude');
  assert.equal(route(ref, { agent: 'subq', model }, {}, c).agent, 'subq');

  c.available.delete('subq');
  assert.equal(route(ref, { agent: 'subq' }, {}, c).agent, undefined);
  assert.deepEqual(assigned({ agent: 'subq' }, {}, {}, 'claude', c), {});
});

test('J3: project max_agents above one lets unassigned tasks overlap until the cap', async () => {
  const { projectHasRoom } = await import('../src/router.js');
  const run = (pane) => ({ project_id: 'p', run: { pane, agent: 'claude' } });
  const card = (max) => ({ id: 'p', name: 'P', settings: { max_agents: max } });
  const snap = (n) => ({ active: n ? run('%1') : null, also: n > 1 ? [run('%2')] : [], handed_off: [] });
  assert.equal(projectHasRoom(snap(1), [], card(null)), false);
  assert.equal(projectHasRoom(snap(1), [], card(1)), false);
  assert.equal(projectHasRoom(snap(1), [], card(2)), true);
  assert.equal(projectHasRoom(snap(2), [], card(2)), false);
  const loose = [{ status: 'busy', project: 'P', pane: { id: '%9' } }];
  assert.equal(projectHasRoom(snap(1), loose, card(2)), false);
  const mine = [{ status: 'busy', project: 'P', pane: { id: '%1' } }];
  assert.equal(projectHasRoom(snap(1), mine, card(2)), true);
});

test('squadBatch: a parallel group of two or more in an idle multi-agent project', async () => {
  const { squadBatch } = await import('../src/router.js');
  const card = { id: 'p', settings: { max_agents: 3 } };
  const q = [{ project_id: 'p', item_id: 'A1', par: 'x.0' }, { project_id: 'p', item_id: 'A2', par: 'x.0' }, { project_id: 'p', item_id: 'A3' }];
  assert.deepEqual(squadBatch(q, card).map(r => r.item_id), ['A1', 'A2']);
  assert.equal(squadBatch(q, card, { busy: true }), null);
  assert.equal(squadBatch(q, { ...card, settings: { max_agents: 1 } }), null);
  assert.equal(squadBatch([q[2], q[0], q[1]], card), null); // an ungrouped item is ahead
  assert.equal(squadBatch([q[0], q[2]], card), null);       // a group of one
});
