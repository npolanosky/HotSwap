// Trackpad controls for the diagram canvas. Two-finger scrolling already pans it (it is a scroll
// box); this adds pinch to zoom, which would otherwise zoom the whole page.

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2.5;
export const clampZoom = (z) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));

/** The zoom after one Ctrl/⌘+wheel event, which is how Chrome and Firefox report a pinch. */
export function wheelZoom(zoom, event) {
  const px = event.deltaY * (event.deltaMode === 1 ? 16 : 1); // Firefox may count lines
  // A pinch sends many small deltas, a mouse wheel one large one: cap it to a single step.
  return clampZoom(zoom * Math.exp(-Math.max(-25, Math.min(25, px)) / 100));
}

/** Zoom to `next`, keeping the point of the drawing under (x, y) in place. */
function zoomAt(canvas, next, x, y, { setZoom }) {
  const svg = canvas.querySelector('svg');
  if (!svg) return;
  const before = svg.getBoundingClientRect();
  const fx = (x - before.left) / before.width;
  const fy = (y - before.top) / before.height;
  setZoom(next);
  const after = svg.getBoundingClientRect();
  canvas.scrollLeft += after.left + fx * after.width - x;
  canvas.scrollTop += after.top + fy * after.height - y;
}

/** Listen on `root`, which outlives the canvas redraws. `view` = { getZoom, setZoom }. */
export function bindPinchZoom(root, view) {
  const canvasOf = (event) => event.target.closest?.('.diag-canvas');
  root.onwheel = (event) => {
    const canvas = canvasOf(event);
    if (!canvas || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    zoomAt(canvas, wheelZoom(view.getZoom(), event), event.clientX, event.clientY, view);
  };
  // Safari reports a pinch as gesture events, with a scale relative to where it started.
  let start = null;
  root.ongesturestart = (event) => {
    if (!canvasOf(event)) return;
    event.preventDefault();
    start = view.getZoom();
  };
  root.ongesturechange = (event) => {
    const canvas = canvasOf(event);
    if (!canvas || start === null) return;
    event.preventDefault();
    zoomAt(canvas, clampZoom(start * event.scale), event.clientX, event.clientY, view);
  };
  root.ongestureend = (event) => {
    if (start === null) return;
    event.preventDefault();
    start = null;
  };
}
