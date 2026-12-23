import test from 'node:test';
import assert from 'node:assert/strict';
import { needsYou, needsSignature } from '../src/needs.js';

const blocked = (o) => ({ status: 'blocked', session_id: 's', agent: 'claude', project: 'P', ...o });

test('only blocked sessions count, permission prompts first', () => {
  const rows = needsYou({
    sessions: [{ status: 'busy', project: 'A' }, blocked({ needs: 'asked you: pick one' }), blocked({ needs: 'permission to run git commit', session_id: 'p' })],
    questions: [{ id: 'q1', project_id: 'x', actor: 'claude', text: 'Keep it?' }],
    reviews: [{ project: 'P', id: 'D1', title: 'Thing', key: 'plan/PLAN.md#D1' }],
    nameOf: () => 'Proj',
  });
  assert.deepEqual(rows.map((r) => r.kind), ['permission', 'question', 'blocked', 'review']);
  assert.equal(rows[1].project, 'Proj');
  assert.equal(rows[3].text, 'D1 Thing');
});

test('nothing waiting gives no rows and a stable signature', () => {
  assert.deepEqual(needsYou({}), []);
  assert.equal(needsSignature([]), needsSignature(needsYou({ sessions: [{ status: 'idle' }] })));
});

test('flagged reviews are named for their concern and come before plain ones', () => {
  const rows = needsYou({ reviews: [
    { project: 'P', id: 'D1', title: 'Plain', key: 'a' },
    { project: 'P', id: 'D2', title: 'Risky', key: 'b', concerns: [{ kind: 'danger', text: 'x' }] },
  ] });
  assert.deepEqual(rows.map((r) => [r.item, r.concern ?? null]), [['b', 'danger'], ['a', null]]);
});
