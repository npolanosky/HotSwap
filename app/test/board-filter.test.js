import test from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/board.js';

function fixture(overrides = {}) {
  const events = [];
  const board = {
    query: '', showHidden: false, within: 0, zones: {}, carts: new Map([['project', {}]]),
    applyFilter() { events.push(['filter', this.within]); },
    tidy(options) { events.push(['tidy', options]); },
    ...overrides,
  };
  return { board, events, setFilter: (filter) => Board.prototype.setFilter.call(board, filter) };
}

test('narrowing and widening the project timeframe tidies after applying the filter', () => {
  const { setFilter, events } = fixture();
  setFilter({ within: 86400 });
  setFilter({ within: 0 });
  assert.deepEqual(events, [
    ['filter', 86400], ['tidy', { animate: false }],
    ['filter', 0], ['tidy', { animate: false }],
  ]);
});

test('search, hidden visibility, and reapplying the same timeframe keep the layout', () => {
  const { setFilter, board, events } = fixture({ within: 86400 });
  setFilter({ query: ' Project ' });
  setFilter({ showHidden: true });
  setFilter({ within: 86400 });
  assert.deepEqual(events, [['filter', 86400], ['filter', 86400], ['filter', 86400]]);
  assert.equal(board.query, 'project');
  assert.equal(board.zones.showHidden, true);
});

test('restoring the timeframe before loading projects and filtering the sandbox skip tidying', () => {
  for (const overrides of [{ carts: new Map() }, { sandbox: true }]) {
    const { setFilter, events } = fixture(overrides);
    setFilter({ within: 86400 });
    assert.deepEqual(events, [['filter', 86400]]);
  }
});
