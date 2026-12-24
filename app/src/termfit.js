// A terminal view shares its tmux window with your own terminals. tmux (`window-size latest`)
// sizes the window to the client used last and shows the others a crop of it that follows the
// cursor: line beginnings go off the left, with nothing to scroll (J15). A focus-in report
// counts as use and types nothing into the pane, so looking at or clicking a view fits the
// window to it.
const FOCUS_IN = '\x1b[I';

/** Returns `claim(view)` (for a click), and claims every view on screen when the page is come
 *  back to. Not on redraws or output: that would fight the terminal you're typing in elsewhere. */
export function fitOnLook(views, send, { win = window, doc = document } = {}) {
  const claim = (v) => { if (v.id != null && !v.ended && v.host.isConnected && v.host.clientWidth) send(v.id, FOCUS_IN); };
  const all = () => { if (doc.visibilityState === 'visible') for (const v of views()) claim(v); };
  win.addEventListener('focus', all);
  doc.addEventListener('visibilitychange', all);
  return claim;
}
