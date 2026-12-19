// Multi-select of kanban cards (D123): drag a box over empty column space, or Ctrl/Cmd/Shift-click
// cards. The selection is a Set of item keys the caller owns; this module only edits it and
// paints it. Moving or deleting the group stays in main.js, which has the commands.

/** Do two {left, top, right, bottom} rectangles overlap? */
export function overlaps(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** Normalised rectangle from two corner points. */
export function rectOf(x1, y1, x2, y2) {
  return { left: Math.min(x1, x2), top: Math.min(y1, y2), right: Math.max(x1, x2), bottom: Math.max(y1, y2) };
}

/** Keys of the entries ({ key, rect }) the box touches. */
export function keysInRect(entries, box) {
  return entries.filter((e) => overlaps(e.rect, box)).map((e) => e.key);
}

/** The new selection after a box: with `base` (Ctrl/Shift held) it adds to the old one. */
export function boxSelection(base, hit) {
  return new Set([...(base ?? []), ...hit]);
}

/** Toggle one key in a copy of the selection. */
export function toggled(sel, key) {
  const next = new Set(sel);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Selected keys in on-screen order (columns left to right, cards top to bottom), so a group
 *  keeps its order when it moves. `order` is the keys as they appear in the DOM. */
export function inOrder(sel, order) {
  return order.filter((k) => sel.has(k));
}

const CARD = 'li.card[data-key]';
const SKIP = 'li.card, button, input, textarea, select, a, form, .msbar';

/** Wire the modal (once per element). `get()` returns the current Set, `set(next)` replaces it
 *  and repaints; `enabled()` says whether a kanban is showing. */
export function mountMultiSelect(root, { get, set, enabled = () => true }) {
  if (root._multisel) return;
  root._multisel = true;
  let box = null; // { x, y, base, el, started }

  const cards = () => [...root.querySelectorAll(`.kanban ${CARD}`)];
  const modified = (e) => e.ctrlKey || e.metaKey || e.shiftKey;

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch' || !enabled()) return;
    if (!e.target.closest('.kanban') || e.target.closest(SKIP)) return;
    box = { x: e.clientX, y: e.clientY, base: modified(e) ? new Set(get()) : null, el: null, started: false };
  });

  document.addEventListener('pointermove', (e) => {
    if (!box) return;
    if (!box.started) {
      if (Math.hypot(e.clientX - box.x, e.clientY - box.y) < 5) return;
      box.started = true;
      box.el = document.createElement('div');
      box.el.className = 'marquee';
      document.body.appendChild(box.el);
      window.getSelection()?.removeAllRanges();
    }
    const r = rectOf(box.x, box.y, e.clientX, e.clientY);
    Object.assign(box.el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
    const hit = keysInRect(cards().map((li) => ({ key: li.dataset.key, rect: li.getBoundingClientRect() })), r);
    set(boxSelection(box.base, hit));
  });

  document.addEventListener('pointerup', () => {
    if (!box) return;
    const { started, base, el } = box;
    box = null;
    el?.remove();
    // A plain click on empty space clears the selection.
    if (!started && !base && get().size) set(new Set());
  });

  document.addEventListener('selectstart', (e) => { if (box?.started) e.preventDefault(); });

  // Ctrl/Cmd/Shift-click toggles a card; before the card's own handlers.
  root.addEventListener('click', (e) => {
    const li = e.target.closest(CARD);
    if (!li || !enabled() || e.target.closest('button, input, textarea, select, a')) return;
    if (modified(e)) {
      e.preventDefault();
      e.stopPropagation();
      set(toggled(get(), li.dataset.key));
    } else if (get().size && !get().has(li.dataset.key)) set(new Set());
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && get().size && enabled() && !e.target.closest?.('input, textarea')) set(new Set());
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && enabled() && !e.target.closest?.('input, textarea')) {
      e.preventDefault();
      set(new Set(cards().map((li) => li.dataset.key)));
    }
  });
}

/** Paint the selection on the cards and drop keys whose cards are gone. Returns the live Set. */
export function paintSelection(root, sel) {
  const live = new Set();
  root.querySelectorAll(CARD).forEach((li) => {
    const on = sel.has(li.dataset.key);
    li.classList.toggle('msel', on);
    if (on) live.add(li.dataset.key);
  });
  return live;
}

/** Keys of every card in the kanban, in DOM order. */
export function cardKeys(root) {
  return [...root.querySelectorAll(`.kanban ${CARD}`)].map((li) => li.dataset.key);
}
