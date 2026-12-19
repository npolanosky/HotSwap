// D120: search in a project's window. Every word must appear (any case) in a card or a history entry.

export const terms = (q) => String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean);

const has = (text, ts) => ts.every((t) => text.includes(t));

/** A card matches on its own text, or on any history entry that belongs to it. */
export function cardMatches(item, key, history, q) {
  const ts = terms(q);
  if (!ts.length) return true;
  const own = [item.id, item.title, item.note, item.phase].filter(Boolean).join(' ').toLowerCase();
  const hist = (history ?? []).filter((h) => h.item_id && (h.item_id === key || h.item_id.endsWith(`#${item.id}`)))
    .map((h) => [h.tried, h.outcome, h.next].filter(Boolean).join(' ')).join(' ').toLowerCase();
  return has(`${own} ${hist}`, ts);
}

export function historyMatches(h, q) {
  const ts = terms(q);
  return !ts.length || has([h.at, h.actor, h.item_id, h.tried, h.outcome, h.next].filter(Boolean).join(' ').toLowerCase(), ts);
}
