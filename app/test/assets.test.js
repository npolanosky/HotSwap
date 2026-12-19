import test from 'node:test';
import assert from 'node:assert/strict';
import { pasteName, groups, human, filesOf } from '../src/assets.js';

test('pasted screenshots get a dated name; real names are kept', () => {
  const d = new Date('2026-12-18T09:08:07Z');
  assert.equal(pasteName({ name: 'image.png', type: 'image/png' }, d), 'pasted-20261218-090807.png');
  assert.equal(pasteName({ name: '', type: 'image/jpeg' }, d), 'pasted-20261218-090807.jpg');
  assert.equal(pasteName({ name: 'spec.pdf', type: 'application/pdf' }, d), 'spec.pdf');
});

test('groups: project first, then cards in plan order, strays last', () => {
  const items = [{ key: 's#A1', title: 'A1 one' }, { key: 's#A2', title: 'A2 two' }];
  const list = [{ id: 1, item: 's#A2' }, { id: 2 }, { id: 3, item: 's#GONE' }, { id: 4, item: 's#A2' }];
  const g = groups(list, items);
  assert.deepEqual(g.map((x) => [x.key, x.list.length]), [['', 1], ['s#A2', 2], ['s#GONE', 1]]);
  assert.equal(g[0].title, 'Project');
  assert.equal(g[1].title, 'A2 two');
});

test('human sizes and drop files', () => {
  assert.equal(human(900), '900 B');
  assert.equal(human(2048), '2.0 KB');
  assert.equal(human(3 * 1048576), '3.0 MB');
  assert.deepEqual(filesOf(null), []);
  assert.deepEqual(filesOf({ files: ['a'] }), ['a']);
  assert.deepEqual(filesOf({ items: [{ kind: 'string' }, { kind: 'file', getAsFile: () => 'f' }] }), ['f']);
});
