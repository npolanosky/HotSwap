import test from 'node:test';
import assert from 'node:assert/strict';
import { stranded, target, note } from '../src/failover.js';

const run = { agent: 'claude', pane: '%1' };
const snap = (over = {}) => ({ active: { project_id: 'p', label: 'fix the css color', run, ...over }, also: [] });
const sessions = [{ session_id: 's1', pane: { id: '%1' } }];
const limits = (paused = []) => ({ guard: { enabled: true, threshold: 97 }, holds: [], paused });
const hit = { session_id: 's1', why: 'limit_hit' };

test('only a paused single run in the active slot is stranded', () => {
  assert.equal(stranded(snap(), sessions, limits([hit])).session.session_id, 's1');
  assert.equal(stranded(snap(), sessions, limits()), null);
  assert.equal(stranded(snap({ squad: {} }), sessions, limits([hit])), null);
  assert.equal(stranded({ ...snap(), also: [{ run }] }, sessions, limits([hit])), null, 'shared pane');
  assert.equal(stranded({ active: null, also: [] }, sessions, limits([hit])), null);
});

test('switches to another provider with usage, never back to the stalled one', () => {
  const found = stranded(snap(), sessions, limits([hit]));
  const ctx = { available: new Set(['claude', 'codex']), busy: new Set(), models: { codex: [{ id: 'gpt-5' }], claude: [{ id: 'sonnet' }] },
    limits: limits([hit]), usage: {}, failed: new Map(), now: 1000, hierarchy: {} };
  assert.equal(target(found, undefined, undefined, ctx).agent, 'codex');
  assert.equal(target(found, undefined, undefined, { ...ctx, available: new Set(['claude']) }), null);
  assert.equal(target(found, undefined, undefined, { ...ctx, limits: { ...ctx.limits, holds: [{ agent: 'codex' }] } }), null, 'other provider is held too');
});

test('the prompt note says it is work in progress from another agent', () => {
  assert.match(note('claude', 'codex', 'limit_hit'), /work in progress from another agent \(claude\)/);
  assert.match(note('claude', 'codex', 'threshold'), /paused for its usage limit/);
});
