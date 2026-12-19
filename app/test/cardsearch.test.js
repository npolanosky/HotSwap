import test from 'node:test';
import assert from 'node:assert/strict';
import { cardText, historyText, score, search } from '../src/cardsearch.js';

const item = { id: 'D9', title: 'Fix the Rack lid', phase: 'Polish' };
const hist = [{ item_id: 'plan/PLAN.md#D9', tried: 'swapped hinge', outcome: 'worked' }, { item_id: 'plan/PLAN.md#D10', tried: 'zebra' }];
const text = cardText(item, 'plan/PLAN.md#D9', hist);

test('empty query matches', () => assert.ok(score(text, '  ')));
test('strict: all words, any case', () => {
  assert.ok(score(text, 'rack LID'));
  assert.equal(score(text, 'rack door'), 0);
});
test('card text includes its own history only', () => {
  assert.ok(score(text, 'hinge'));
  assert.equal(score(text, 'zebra'), 0);
});
test('history entries', () => {
  assert.ok(score(historyText(hist[0]), 'HINGE worked'));
  assert.equal(score(historyText(hist[0]), 'zebra'), 0);
});
test('broad: any word counts, near spellings and starts too', () => {
  assert.equal(score(text, 'rack door', true), 1);
  assert.equal(score(text, 'rakc', true), 0); // a swap is two edits
  assert.equal(score(text, 'racks', true), 1);
  assert.equal(score(text, 'swaped', true), 1);
  assert.equal(score(text, 'polishing', true), 1);
  assert.equal(score(text, 'xyz', true), 0);
});
const docs = ['alpha beta', 'alpha gamma', 'beta gamma', 'alpha beta gamma', 'delta'];
const run = (q, more) => search(docs, (d) => d, q, more);
test('few strict hits fall back to broad, best first', () => {
  const r = run('alpha delta');
  assert.ok(r.broad);
  assert.deepEqual(r.hits.slice(0, 2), ['alpha beta', 'alpha gamma']); // 1 word each, order kept
  assert.equal(r.hits.length, 4);
});
test('enough strict hits stay strict, with More offered', () => {
  const r = run('gamma');
  assert.ok(!r.broad && r.hits.length === 3);
  assert.ok(!r.canMore);
  const s = search(['a b', 'a b c', 'a b d', 'a x'], (d) => d, 'a b');
  assert.ok(!s.broad && s.hits.length === 3 && s.canMore);
  const m = search(['a b', 'a b c', 'a b d', 'a x'], (d) => d, 'a b', true);
  assert.ok(m.broad && m.hits.length === 4 && m.hits[3] === 'a x');
});
