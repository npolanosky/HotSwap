import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseNext } from '../src/order.js';

const mk = (index, id, label, project = 'p') => ({ index, ref: { project_id: project, item_id: 'plan/PLAN.md#' + id, label } });
const cands = [mk(0, 'D5', 'Redesign the architecture of the scheduler across services'), mk(1, 'G9', 'Fix a typo in the readme'), mk(2, 'D12', 'Add a label')];

test('manual and unknown modes keep queue order', () => {
  assert.equal(chooseNext(cands, 'manual').index, 0);
  assert.equal(chooseNext(cands, 'bogus').index, 0);
  assert.equal(chooseNext([], 'simple'), null);
});
test('simple and complex pick by tier', () => {
  assert.equal(chooseNext(cands, 'simple').index, 1);
  assert.equal(chooseNext(cands, 'complex').index, 0);
});
test('newest and oldest use the plan number', () => {
  assert.equal(chooseNext(cands, 'newest').index, 2);
  assert.equal(chooseNext(cands, 'oldest').index, 0);
});
test('category follows first appearance in the queue', () => {
  const queue = [mk(0, 'G1', 'x').ref, mk(1, 'D1', 'y').ref];
  const c = [mk(1, 'D1', 'y'), mk(0, 'G1', 'x')];
  assert.equal(chooseNext(c, 'category', { queue }).ref.item_id.endsWith('G1'), true);
});
test('auto goes simplest first only when a plan is nearly used', () => {
  assert.equal(chooseNext(cands, 'auto', { usage: { claude: { five_hour: { used_percentage: 10 } } } }).index, 0);
  assert.equal(chooseNext(cands, 'auto', { usage: { claude: { five_hour: { used_percentage: 75 } } } }).index, 1);
});

test('H10: on a tie, the task an idle session can take warm goes first; manual order holds', () => {
  const tie = [mk(0, 'A1', 'Add a label', 'p'), { ...mk(1, 'A2', 'Add a label', 'q'), warm: true }];
  assert.equal(chooseNext(tie, 'simple').index, 1);
  assert.equal(chooseNext(tie, 'manual').index, 0);
});
