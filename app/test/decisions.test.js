import test from 'node:test';
import assert from 'node:assert/strict';
import { projectWaits, waitSignature } from '../src/decisions.js';

const project = { id: 'p', name: 'Project' };
const run = (pane, item_id) => ({ project_id: 'p', item_id, run: { pane } });
const slots = { active: run('%1', 'plan#A'), also: [run('%2', 'plan#B')] };
const session = id => ({ session_id: id, pane: { id }, status: 'blocked', project: project.name });
const waits = (...sessions) => projectWaits(project, sessions, slots);

test('active and concurrent waits follow pane IDs even when working elsewhere', () => {
  const a = session('%1'), b = { ...session('%2'), working_in: 'Other' };
  assert.deepEqual(waits(b, a).map(w => w.key), ['plan#B', 'plan#A']);
  assert.deepEqual(projectWaits({ id: 'q', name: 'Other' }, [b], slots), []);
  assert.equal(waitSignature(waits(a, b)), waitSignature(waits(b, a)));
});

test('side tasks and background waits stay unassigned and project scoped', () => {
  const side = session('%3'), background = { ...session('bg'), pane: null };
  assert.deepEqual(waits(side, background, { ...session('%4'), project: 'Other' }),
    [{ key: null, session: side }, { key: null, session: background }]);
});

test('poll detects waiting and clearing without a question or handoff', () => {
  const a = session('%1');
  for (const status of ['idle', 'busy', 'stale', 'parked']) {
    const cleared = waits({ ...a, status });
    assert.deepEqual(cleared, []);
    assert.notEqual(waitSignature(cleared), waitSignature(waits(a)));
  }
});
