import test from 'node:test';
import assert from 'node:assert/strict';
import { route, preview, capacity, assigned } from '../src/router.js';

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
  c.limits.holds.push({ agent: 'claude' });
  assert.equal(pick('fix typo', c, pref).agent, undefined);
  c.limits.holds = [];
  assert.equal(pick('fix typo', c, pref, { agent: 'codex' }).model, 'special');
  assert.equal(pick('edit docs', c, {}, pref).model, 'special');
  assert.equal(pick('edit docs', c, { agent: 'ollama', model: 'offline' }).agent, undefined);
  c.available.delete('claude');
  assert.equal(pick('edit docs', c, pref).agent, undefined);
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
  assert.ok(check().occupied.has('p'));
  limits.paused.pop();
  c.stalled = [];
  c.handed_off.push(1);
  assert.equal((await check()).occupied.size, 0);
  limits.paused.push({ session_id: 'id' });
  assert.ok((await check()).occupied.has('p'));
  sessions[0].status = 'busy';
  assert.deepEqual((await check()).busy, new Set(['ollama']));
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
  c.limits.holds.push({ agent: 'claude' });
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
