import test from 'node:test';
import assert from 'node:assert/strict';
import { tidyLayout, middleOut } from '../src/groups.js';

const dims = { W: 1, D: 1, GAP_X: 2, GAP_Z: 2 };
const cart = (name, last_active, parent = null) => ({ card: { name, last_active, parent } });

test('middleOut puts the first item in the middle and spreads the rest around it', () => {
  assert.deepEqual(middleOut([1, 2, 3, 4, 5]), [4, 2, 1, 3, 5]);
  assert.deepEqual(middleOut([]), []);
});

test('tidy puts the most recently active ungrouped carts nearest the centre', () => {
  const carts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((n, i) => cart(n, 100 + i * 10)); // i newest
  const lay = tidyLayout(carts, [], dims);
  const dist = (c) => Math.hypot(...lay.get(c));
  const order = [...carts].sort((x, y) => dist(x) - dist(y));
  assert.ok(['i', 'h'].includes(order[0].card.name)); // the two middle cells of an even-width row tie
  assert.ok(order.slice(0, 2).some((c) => c.card.name === 'i'));
  assert.ok(dist(carts[0]) > dist(carts[8]));
});

test('a group with recent work sits more central than a stale one', () => {
  const groups = ['old', 'new', 'mid'].map((name) => ({ name, is_group: true, parent: null }));
  const carts = [cart('o1', 10, 'old'), cart('n1', 900, 'new'), cart('m1', 500, 'mid')];
  const lay = tidyLayout(carts, groups, dims);
  const d = (c) => Math.hypot(...lay.get(c));
  assert.ok(d(carts[1]) < d(carts[0]));
});

test('tidy gives empty groups their own spot, clear of the other groups', () => {
  const groups = ['e1', 'e2', 'g'].map((name) => ({ name, parent: null }));
  const carts = ['a', 'b', 'c'].map((n) => cart(n, 1, 'g'));
  const lay = tidyLayout(carts, groups, dims);
  assert.deepEqual([...lay.empty.keys()].sort(), ['e1', 'e2']);
  const [a, b] = [...lay.empty.values()];
  assert.ok(Math.abs(a[0] - b[0]) >= 1 || Math.abs(a[1] - b[1]) >= 1);
  const xs = carts.map((c) => lay.get(c));
  for (const [x, z] of lay.empty.values()) {
    assert.ok(xs.every(([cx, cz]) => Math.abs(cx - x) >= 1 || Math.abs(cz - z) >= 1));
  }
});
