// D120: search in a project's window. Strictly, every word must appear (any case) in a card or a
// history entry. With few strict hits (or "More results"), the search goes broad: any word counts,
// a word may start or nearly spell a word in the text, and the best matches come first.

export const FEW = 3;

export const terms = (q) => String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean);

/** Edit distance ≤ 1 (one insert, delete or substitution). */
function near(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length || i === b.length) return true; // one is a prefix of the other, ≤1 apart
  const rest = (x, y) => x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1);
  return rest(a.slice(i), b.slice(i));
}

/** Does one word of the query match the text loosely: a word it starts or is started by (racks/rack), or a near spelling? */
function loose(text, t) {
  if (text.includes(t)) return true;
  if (t.length < 4) return false;
  return text.split(/[^a-z0-9]+/).some((w) => (w.length >= 4 && (w.startsWith(t) || t.startsWith(w))) || near(w, t));
}

/** How many query words the text has: strictly all or none, broadly any. */
export function score(text, q, broad = false) {
  const ts = terms(q);
  if (!ts.length) return 1;
  const low = text.toLowerCase();
  const n = ts.filter((t) => (broad ? loose(low, t) : low.includes(t))).length;
  return broad ? n : n === ts.length ? n : 0;
}

/** A card's own text plus the text of its history entries. */
export function cardText(item, key, history) {
  const own = [item.id, item.title, item.note, item.phase].filter(Boolean).join(' ');
  const hist = (history ?? []).filter((h) => h.item_id && (h.item_id === key || h.item_id.endsWith(`#${item.id}`)))
    .map((h) => [h.tried, h.outcome, h.next].filter(Boolean).join(' ')).join(' ');
  return `${own} ${hist}`;
}

export const historyText = (h) => [h.at, h.actor, h.item_id, h.tried, h.outcome, h.next].filter(Boolean).join(' ');

/**
 * Search `list` (text of each from `textOf`). Returns the hits, best first (ties keep their order),
 * whether the broad search was used, and whether "More results" would add any.
 */
export function search(list, textOf, q, more = false) {
  if (!terms(q).length) return { hits: list, broad: false, canMore: false };
  const rank = (broad) => list.map((x, i) => [x, score(textOf(x), q, broad), i]).filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(([x]) => x);
  const strict = rank(false);
  if (more || strict.length < FEW) return { hits: rank(true), broad: true, canMore: false };
  return { hits: strict, broad: false, canMore: rank(true).length > strict.length };
}
