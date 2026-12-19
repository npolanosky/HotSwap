import test from 'node:test';
import assert from 'node:assert/strict';
import { overlaps, rectOf, keysInRect, boxSelection, toggled, inOrder } from '../src/multisel.js';

test('rectOf orders the corners whichever way the box is dragged', () => {
  assert.deepEqual(rectOf(50, 80, 10, 20), { left: 10, top: 20, right: 50, bottom: 80 });
});

test('overlaps: touching edges do not count, any overlap does', () => {
  const a = rectOf(0, 0, 10, 10);
  assert.equal(overlaps(a, rectOf(10, 0, 20, 10)), false);
  assert.equal(overlaps(a, rectOf(9, 9, 20, 20)), true);
  assert.equal(overlaps(a, rectOf(2, 2, 3, 3)), true);
});

test('keysInRect picks the cards the box touches, even partly', () => {
  const entries = [
    { key: 'a', rect: rectOf(0, 0, 100, 30) },
    { key: 'b', rect: rectOf(0, 40, 100, 70) },
    { key: 'c', rect: rectOf(120, 0, 220, 30) },
  ];
  assert.deepEqual(keysInRect(entries, rectOf(50, 20, 150, 50)), ['a', 'b', 'c']);
  assert.deepEqual(keysInRect(entries, rectOf(50, 35, 60, 50)), ['b']);
  assert.deepEqual(keysInRect(entries, rectOf(300, 300, 310, 310)), []);
});

test('boxSelection adds to the base selection only when one is given', () => {
  assert.deepEqual([...boxSelection(null, ['a'])], ['a']);
  assert.deepEqual([...boxSelection(new Set(['x']), ['a'])].sort(), ['a', 'x']);
});

test('toggled copies the set and flips one key', () => {
  const s = new Set(['a']);
  assert.deepEqual([...toggled(s, 'b')], ['a', 'b']);
  assert.deepEqual([...toggled(s, 'a')], []);
  assert.deepEqual([...s], ['a']);
});

test('inOrder keeps screen order and drops keys no longer shown', () => {
  assert.deepEqual(inOrder(new Set(['c', 'a', 'gone']), ['a', 'b', 'c']), ['a', 'c']);
});
