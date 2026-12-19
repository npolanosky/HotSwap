import test from 'node:test';
import assert from 'node:assert/strict';
import { cardMatches, historyMatches } from '../src/cardsearch.js';

const item = { id: 'D9', title: 'Fix the Rack lid', phase: 'Polish' };
const hist = [{ item_id: 'plan/PLAN.md#D9', tried: 'swapped hinge', outcome: 'worked' }, { item_id: 'plan/PLAN.md#D10', tried: 'zebra' }];

test('empty query matches', () => assert.ok(cardMatches(item, 'plan/PLAN.md#D9', hist, '  ')));
test('card text, any case, all words', () => {
  assert.ok(cardMatches(item, 'plan/PLAN.md#D9', hist, 'rack LID'));
  assert.ok(!cardMatches(item, 'plan/PLAN.md#D9', hist, 'rack door'));
});
test('card matches on its own history only', () => {
  assert.ok(cardMatches(item, 'plan/PLAN.md#D9', hist, 'hinge'));
  assert.ok(!cardMatches(item, 'plan/PLAN.md#D9', hist, 'zebra'));
});
test('history entries', () => {
  assert.ok(historyMatches(hist[0], 'HINGE worked'));
  assert.ok(!historyMatches(hist[0], 'zebra'));
});
