import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schedulerRuns } from '../src/scheduler.js';

const run = (label, scheduled, at, pane = '%1') => ({
  label, run: { scheduled, pane, started_at: '2026-12-18T20:' + at + ':00Z' },
});
const session = { pane: { id: '%1' }, session_id: 'sid', status: 'busy' };

test('scheduler lists its dispatched runs and gives reused panes only to their latest task', () => {
  const original = run('original', true, '00');
  const later = run('later', true, '10');
  const manual = run('manual', undefined, '20');
  assert.deepEqual(schedulerRuns({ active: original, also: [later] }, [session]), [
    { ref: later, session }, { ref: original, session: null },
  ]);
  assert.deepEqual(schedulerRuns({ active: original, also: [manual] }, [session]), [
    { ref: original, session: null },
  ]);
});

test('no pane action for a stale session, a recycled pane ID, or a background run', () => {
  const active = run('original', true, '00');
  const background = run('background', true, '10', null);
  for (const candidate of [{ ...session, status: 'stale' },
    { ...session, started_at: Date.parse('2026-12-18T20:02:00Z') }]) {
    assert.deepEqual(schedulerRuns({ active, also: [background] }, [candidate]), [
      { ref: background, session: null }, { ref: active, session: null },
    ]);
  }
});
