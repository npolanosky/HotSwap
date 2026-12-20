import test from 'node:test';
import assert from 'node:assert/strict';
import { bandOf, dateGroups, isVirtual } from '../src/datebands.js';

const NOW = 1_800_000_000, D = 86400;
const card = (name, over = {}) => ({ id: name, name, parent: 'Tools', ...over });

test('bands follow the filter ranges by last activity', () => {
  assert.equal(bandOf(card('a', { last_active: NOW - 3600 }), 'active', NOW)[0], '1d');
  assert.equal(bandOf(card('a', { last_active: NOW - 2 * D }), 'active', NOW)[0], '3d');
  assert.equal(bandOf(card('a', { last_active: NOW - 400 * D }), 'active', NOW)[0], 'old');
  assert.equal(bandOf(card('a', {}), 'active', NOW)[0], 'none');
  assert.equal(bandOf(card('a', { folder_modified: NOW - D }), 'active', NOW)[0], '1d');
});

test('created mode uses the folder birth time', () => {
  assert.equal(bandOf(card('a', { created: NOW - 5 * D, last_active: NOW }), 'created', NOW)[0], '1w');
  assert.equal(bandOf(card('a', { last_active: NOW }), 'created', NOW)[0], 'none');
});

test('dateGroups makes ordered shelves, newest first, and re-parents the carts', () => {
  const list = [card('old', { last_active: NOW - 200 * D }), card('b', { last_active: NOW - 100 }), card('a', { last_active: NOW - 50 }), card('h', { hidden: true })];
  const { groups, cards } = dateGroups(list, 'active', NOW);
  assert.deepEqual(groups.map((g) => g.name), ['Last 24 hours', '6 months – 1 year']);
  assert.deepEqual(groups[0].layout.order, ['a', 'b']);
  assert.ok(groups.every((g) => g.is_group && isVirtual(g.id)));
  assert.equal(cards.find((c) => c.name === 'a').parent, 'Last 24 hours');
  assert.equal(cards.find((c) => c.name === 'h').parent, null);
});
