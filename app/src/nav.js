// Navigation (D106): the page you're on (sandbox, selected card, kanban window and tab, Settings
// and tab) as a small value, so it can be remembered across a refresh and walked with the browser
// history, including the mouse's back/forward buttons.

export const HOME = { sandbox: null, card: null, modal: false, mtab: 'board', settings: false, stab: 'general' };

/** Normalise anything (stored JSON, a history entry) to a page; unknown shapes become home. */
export function clean(p) {
  if (!p || typeof p !== 'object') return { ...HOME };
  const s = (v) => (typeof v === 'string' && v ? v : null);
  const card = s(p.card);
  return {
    sandbox: s(p.sandbox),
    card,
    modal: !!(p.modal && card),
    mtab: ['board', 'documents', 'diagrams', 'history', 'assets', 'agents'].includes(p.mtab) ? p.mtab : 'board',
    settings: !!p.settings,
    stab: s(p.stab) ?? 'general',
  };
}

/** Same place? Tabs only count while their window is open. */
export function key(p) {
  const c = clean(p);
  return JSON.stringify([c.sandbox, c.card, c.modal, c.modal ? c.mtab : '', c.settings, c.settings ? c.stab : '']);
}
export const same = (a, b) => key(a) === key(b);

/** Mouse buttons 3 and 4 are back and forward. */
export const mouseStep = (button) => (button === 3 ? -1 : button === 4 ? 1 : 0);
