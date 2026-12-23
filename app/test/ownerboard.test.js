import test from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_COLUMNS, ownerColumns, ownerInPhase, ownerOpenCount, ownerStatus, ownerStatusLabel } from '../src/ownerboard.js';

test('owner status falls back for old done-only records and unknown values', () => {
  assert.equal(ownerStatus({ status: 'doing', done: false }), 'doing');
  assert.equal(ownerStatus({ status: 'waiting' }), 'waiting');
  assert.equal(ownerStatus({ done: true }), 'done');
  assert.equal(ownerStatus({ done: false }), 'todo');
  assert.equal(ownerStatus({ status: 'done', done: false }), 'done');
  assert.equal(ownerStatus({ status: 'later' }), 'todo');
  assert.equal(ownerStatusLabel({ status: 'waiting' }), 'Waiting');
});

test('the For you board keeps its user columns in order and groups every task', () => {
  const todos = [
    { id: 'a', title: 'Check label', status: 'todo', phase: 'Hardware' },
    { id: 'b', title: 'Ask the vendor', status: 'waiting', phase: 'Hardware' },
    { id: 'c', title: 'Try the new firmware', status: 'doing', phase: 'Setup' },
    { id: 'd', title: 'Old finished task', done: true, phase: 'Setup' },
  ];
  const cols = ownerColumns(todos);
  assert.deepEqual(cols.map((c) => c.label), OWNER_COLUMNS.map(([, label]) => label));
  assert.deepEqual(cols.map((c) => c.items.map((t) => t.id)), [['a'], ['c'], ['b'], ['d']]);
  assert.equal(ownerOpenCount(todos), 3);
  assert.deepEqual(ownerColumns(todos, 'vendor')[2].items.map((t) => t.id), ['b']);
});

test('phase views keep todos from phases without open cards and the owner board has none hidden', () => {
  const phases = [{ name: 'Now', open: 1 }, { name: 'Later', open: 0 }];
  const todos = [
    { id: 'now', phase: 'Now' },
    { id: 'later', phase: 'Later' },
    { id: 'loose', phase: null },
  ];
  assert.deepEqual(ownerInPhase(todos, 'active', 'Now', phases).map((t) => t.id), ['now', 'later', 'loose']);
  assert.deepEqual(ownerInPhase(todos, 'Later', 'Now', phases).map((t) => t.id), ['later']);
  assert.deepEqual(ownerInPhase(todos, 'all', 'Now', phases).map((t) => t.id), ['now', 'later', 'loose']);
});

test('For you search matches descriptions and role tags', () => {
  const todos = [
    { id: 'a', title: 'API', description: 'Validates incoming requests', tags: ['edge', 'backend'], status: 'todo' },
    { id: 'b', title: 'Worker', description: 'Runs jobs', tags: ['async'], status: 'doing' },
  ];
  assert.deepEqual(ownerColumns(todos, 'validates')[0].items.map((t) => t.id), ['a']);
  assert.deepEqual(ownerColumns(todos, 'edge')[0].items.map((t) => t.id), ['a']);
  assert.deepEqual(ownerColumns(todos, 'async')[1].items.map((t) => t.id), ['b']);
});
