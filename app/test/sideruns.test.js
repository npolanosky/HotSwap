import test from 'node:test';
import assert from 'node:assert/strict';
import { sideRunSession, sideRunStatus, sideRunRow, sideRunSignature } from '../src/sideruns.js';

const side = {
  project_id: 'p1', item_id: 'side-1', label: 'Diagram · API',
  run: { pane: '%42', agent: 'codex', model: 'gpt-test', started_at: new Date(1000).toISOString(), target: 'hotswap:2' },
};

test('a side run finds its live session by launch pane', () => {
  const sessions = [
    { session_id: 'other', status: 'idle', pane: { id: '%41' } },
    { session_id: 'diagram', status: 'busy', pane: { id: '%42' } },
  ];
  const row = sideRunRow(side, sessions, 5000);
  assert.equal(row.session?.session_id, 'diagram');
  assert.equal(row.status, 'busy');
  assert.equal(row.label, 'Diagram · API');
  assert.equal(row.agent, 'codex');
  assert.equal(row.model, 'gpt-test');
});

test('a just-started side run reads as starting and an old orphan reads as gone', () => {
  assert.equal(sideRunStatus(side, [], 30_000), 'starting');
  assert.equal(sideRunStatus(side, [], 62_000), 'gone');
  assert.equal(sideRunSession(side, []), null);
});

test('the signature changes when the matched session status changes', () => {
  const a = sideRunSignature([side], [{ session_id: 'diagram', status: 'busy', pane: { id: '%42' } }]);
  const b = sideRunSignature([side], [{ session_id: 'diagram', status: 'idle', pane: { id: '%42' } }]);
  assert.notEqual(a, b);
});
