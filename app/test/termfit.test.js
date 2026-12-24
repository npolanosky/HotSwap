import test from 'node:test';
import assert from 'node:assert/strict';
import { fitOnLook } from '../src/termfit.js';

const view = (id, over = {}) => ({ id, host: { isConnected: true, clientWidth: 600 }, ...over });
function setup(views) {
  const sent = [];
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const claim = fitOnLook(() => views, (id, d) => sent.push([id, d]), { win, doc });
  return { sent, win, doc, claim };
}

test('a clicked view sends a focus-in, which types nothing and makes tmux fit the window to it', () => {
  const { sent, claim } = setup([]);
  claim(view(3));
  assert.deepEqual(sent, [[3, '\x1b[I']]);
});

test('coming back to the page claims only the views on screen and attached', () => {
  const { sent, win, doc } = setup([view(1), view(null), view(2, { ended: true }),
    view(4, { host: { isConnected: false, clientWidth: 600 } }), view(5, { host: { isConnected: true, clientWidth: 0 } })]);
  win.dispatchEvent(new Event('focus'));
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(sent.map((s) => s[0]), [1, 1]);
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(sent.length, 2);
});
