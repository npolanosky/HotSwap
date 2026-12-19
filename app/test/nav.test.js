import test from 'node:test';
import assert from 'node:assert/strict';
import { clean, same, mouseStep, HOME } from '../src/nav.js';

test('clean turns junk into home and drops a modal without a card', () => {
  assert.deepEqual(clean(null), HOME);
  assert.deepEqual(clean('x'), HOME);
  assert.equal(clean({ modal: true }).modal, false);
  assert.equal(clean({ card: 'a', modal: true, mtab: 'nope' }).mtab, 'board');
});
test('same ignores a tab whose window is closed', () => {
  assert.ok(same({ card: 'a', mtab: 'history' }, { card: 'a', mtab: 'agents' }));
  assert.ok(!same({ card: 'a', modal: true, mtab: 'history' }, { card: 'a', modal: true, mtab: 'agents' }));
  assert.equal(clean({ card: 'a', modal: true, mtab: 'assets' }).mtab, 'assets');
  assert.ok(!same({ card: 'a' }, { card: 'b' }));
  assert.ok(!same({ settings: true, stab: 'mcp' }, { settings: true, stab: 'about' }));
});
test('mouse buttons 3/4 step back/forward', () => {
  assert.equal(mouseStep(3), -1);
  assert.equal(mouseStep(4), 1);
  assert.equal(mouseStep(0), 0);
});
