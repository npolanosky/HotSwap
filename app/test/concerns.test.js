import test from 'node:test';
import assert from 'node:assert/strict';
import { concernsOf, sortConcerns, topConcern, concernBanner } from '../src/concerns.js';

const h = (actor, concerns, item_id = 'plan/PLAN.md#D1') => ({ actor, item_id, concerns });

test('the newest agent handoff decides; the user\'s own entries do not clear it', () => {
  const flagged = [{ kind: 'danger', text: 'drops the table' }];
  assert.deepEqual(concernsOf([h('claude', flagged), h('me')], 'plan/PLAN.md#D1'), flagged);
  assert.deepEqual(concernsOf([h('claude', flagged), h('codex')], 'plan/PLAN.md#D1'), []);
  assert.deepEqual(concernsOf([h('claude', flagged, 'plan/PLAN.md#D2')], 'plan/PLAN.md#D1'), []);
  assert.deepEqual(concernsOf(undefined, 'x'), []);
});

test('danger comes first', () => {
  const list = [{ kind: 'alternative', text: 'a' }, { kind: 'danger', text: 'b' }, { kind: 'conflict', text: 'c' }];
  assert.deepEqual(sortConcerns(list).map((c) => c.kind), ['danger', 'conflict', 'alternative']);
  assert.equal(topConcern(list).kind, 'danger');
  assert.equal(topConcern([]), null);
});

test('banner names each concern and escapes its text', () => {
  assert.equal(concernBanner([]), '');
  const html = concernBanner([{ kind: 'danger', text: '<img src=x>' }, { kind: 'alternative', text: 'use a flag' }]);
  assert.match(html, /Potentially dangerous/);
  assert.match(html, /Recommends a different approach/);
  assert.ok(!html.includes('<img'));
});
