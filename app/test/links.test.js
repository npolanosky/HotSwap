import test from 'node:test';
import assert from 'node:assert/strict';
import { neighbours, component, tree } from '../src/links.js';

const L = (child, parent, project_id = 'p') => ({ project_id, child, parent });
const shape = (n) => ({ k: n.key, ...(n.also.length ? { also: n.also } : {}), c: n.children.map(shape) });

test('neighbours and component stay in the project', () => {
  const links = [L('B', 'A'), L('C', 'B'), L('D', 'A'), L('B', 'Z', 'q')];
  assert.deepEqual(neighbours(links, 'p', 'B'), { parents: ['A'], children: ['C'] });
  assert.deepEqual([...component(links, 'p', 'C')].sort(), ['A', 'B', 'C', 'D']);
  assert.deepEqual([...component(links, 'p', 'X')], ['X']);
});

test('a second follow-up of a parent is a branch', () => {
  const links = [L('B', 'A'), L('C', 'B'), L('D', 'A')];
  assert.deepEqual(tree(links, 'p', 'C').map(shape), [{ k: 'A', c: [{ k: 'B', c: [{ k: 'C', c: [] }] }, { k: 'D', c: [] }] }]);
});

test('two parents: placed once, the other named', () => {
  const links = [L('C', 'A'), L('C', 'B')];
  assert.deepEqual(tree(links, 'p', 'C').map(shape), [{ k: 'A', c: [{ k: 'C', also: ['B'], c: [] }] }, { k: 'B', c: [] }]);
});

test('a loop still shows every card once', () => {
  const links = [L('B', 'A'), L('A', 'B')];
  const t = tree(links, 'p', 'A');
  const keys = [];
  const walk = (n) => { keys.push(n.key); n.children.forEach(walk); };
  t.forEach(walk);
  assert.deepEqual(keys.sort(), ['A', 'B']);
});
