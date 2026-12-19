import test from 'node:test';
import assert from 'node:assert/strict';
import { similarity, findSimilar } from '../src/similar.js';

test('near-identical labels score high, unrelated low', () => {
  assert.ok(similarity('D12 Fix the queue ordering bug', 'D40 fix queue ordering bug') >= 0.75);
  assert.ok(similarity('Add dark theme', 'Fix queue ordering bug') < 0.2);
  assert.equal(similarity('', 'x'), 0);
});
test('findSimilar stays inside the project and skips the same item', () => {
  const r = { project_id: 'p', item_id: 'a#1', label: 'Fix queue ordering bug' };
  const q = [{ project_id: 'q', item_id: 'a#2', label: 'Fix queue ordering bug' }, { project_id: 'p', item_id: 'a#1', label: 'Fix queue ordering bug' },
    { project_id: 'p', item_id: 'a#3', label: 'Fix the queue ordering bug' }];
  assert.equal(findSimilar(r, q).item_id, 'a#3');
  assert.equal(findSimilar(r, q.slice(0, 2)), null);
});
