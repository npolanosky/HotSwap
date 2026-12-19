// H3: is a task about to be queued the same as, or extremely similar to, one already queued or running?
const STOP = new Set('a an the to of and or for in on at by with from is are be it this that as add make'.split(' '));
const words = (s) => new Set(String(s ?? '').toLowerCase().replace(/^\s*[a-z]*\d+\s+/, '').match(/[a-z0-9]+/g)?.filter((w) => w.length > 1 && !STOP.has(w)) ?? []);

/** Word overlap (Jaccard) of two labels, 0..1. A leading plan id ("D12 ") doesn't count. */
export function similarity(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

export const SIMILAR_AT = 0.75;

/** The ref in `others` (same project, a different item) most like `ref`, at or past the threshold. */
export function findSimilar(ref, others, at = SIMILAR_AT) {
  let best = null, top = at;
  for (const o of others) {
    if (!o || o.project_id !== ref.project_id || (o.item_id && o.item_id === ref.item_id)) continue;
    const s = similarity(ref.label, o.label);
    if (s >= top) { best = o; top = s; }
  }
  return best;
}
