import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZOOM_MIN, ZOOM_MAX, clampZoom, wheelZoom, bindPinchZoom } from '../src/diagpan.js';

test('a pinch out zooms in, a pinch in zooms out, within the limits', () => {
  assert.ok(wheelZoom(1, { deltaY: -5 }) > 1);
  assert.ok(wheelZoom(1, { deltaY: 5 }) < 1);
  assert.equal(wheelZoom(ZOOM_MAX, { deltaY: -50 }), ZOOM_MAX);
  assert.equal(wheelZoom(ZOOM_MIN, { deltaY: 50 }), ZOOM_MIN);
  assert.equal(clampZoom(99), ZOOM_MAX);
});

test('one Ctrl+wheel notch is a step, not a jump to the limit', () => {
  const z = wheelZoom(1, { deltaY: -120 });
  assert.ok(z > 1.1 && z < 1.4, String(z));
  assert.ok(wheelZoom(1, { deltaY: -3, deltaMode: 1 }) > 1.1); // Firefox counts lines
});

// A canvas whose drawing starts at (10, 20) and is 400×200 at zoom 1.
function fake() {
  const s = { zoom: 1 };
  const canvas = { scrollLeft: 0, scrollTop: 0, querySelector: () => svg };
  const svg = { getBoundingClientRect: () => ({ left: 10 - canvas.scrollLeft, top: 20 - canvas.scrollTop, width: 400 * s.zoom, height: 200 * s.zoom }) };
  const root = {};
  bindPinchZoom(root, { getZoom: () => s.zoom, setZoom: (z) => { s.zoom = z; } });
  const event = (more) => ({ target: { closest: () => canvas }, clientX: 210, clientY: 120, prevented: false, preventDefault() { this.prevented = true; }, ...more });
  return { s, canvas, svg, root, event };
}
const under = (svg) => { const r = svg.getBoundingClientRect(); return [(210 - r.left) / r.width, (120 - r.top) / r.height]; };

test('pinching keeps the point under the pointer where it is', () => {
  const { s, canvas, svg, root, event } = fake();
  const before = under(svg);
  const e = event({ ctrlKey: true, deltaY: -20 });
  root.onwheel(e);
  assert.ok(e.prevented, 'the page must not zoom too');
  assert.ok(s.zoom > 1);
  assert.ok(canvas.scrollLeft > 0);
  under(svg).forEach((v, i) => assert.ok(Math.abs(v - before[i]) < 1e-9));
});

test('plain two-finger scrolling is left to the browser', () => {
  const { s, root, event } = fake();
  const e = event({ deltaY: 30 });
  root.onwheel(e);
  assert.equal(e.prevented, false);
  assert.equal(s.zoom, 1);
});

test('outside the canvas the browser keeps its own zoom', () => {
  const { s, root, event } = fake();
  const e = event({ ctrlKey: true, deltaY: -20, target: { closest: () => null } });
  root.onwheel(e);
  assert.equal(e.prevented, false);
  assert.equal(s.zoom, 1);
});

test('Safari gesture events scale from where the pinch started', () => {
  const { s, root, event } = fake();
  root.ongesturestart(event({ scale: 1 }));
  root.ongesturechange(event({ scale: 1.5 }));
  root.ongesturechange(event({ scale: 2 }));
  assert.equal(s.zoom, 2);
  const e = event({ scale: 2 });
  root.ongestureend(e);
  assert.ok(e.prevented);
});
