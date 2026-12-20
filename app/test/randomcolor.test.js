import test from 'node:test';
import assert from 'node:assert/strict';
import { randomShell, SHELL_COLORS } from '../src/board.js';

test('randomShell is stable, valid and varied', () => {
  const names = new Set();
  for (let i = 0; i < 200; i++) {
    const c = randomShell('card-' + i);
    assert.equal(c, randomShell('card-' + i));
    assert.ok(c in SHELL_COLORS && c !== 'neutral' && c !== 'grey');
    names.add(c);
  }
  assert.ok(names.size >= 6);
});
