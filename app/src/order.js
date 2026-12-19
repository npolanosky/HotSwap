// D109: which startable queued task the scheduler picks next. The queue order itself is never
// rewritten; this only chooses among tasks that can start right now (ties keep queue order).
import { classify } from './router.js';

export const ORDERS = [
  ['manual', 'Queue order', 'Top to bottom, as arranged'],
  ['simple', 'Simplest first', 'Quick wins finish sooner'],
  ['complex', 'Most complex first', 'Hard work gets the fullest quota'],
  ['newest', 'Newest first', 'Highest plan number (latest added) first'],
  ['oldest', 'Oldest first', 'Lowest plan number (earliest added) first'],
  ['category', 'Grouped by category', 'Finish one project and plan section (D, G, H…) before the next'],
  ['auto', 'Automatic', 'Queue order, but simplest first once any plan is 60% used'],
];

const idOf = (ref) => String(ref.item_id ?? '').split('#').pop();
const num = (id) => { const m = /(\d+)$/.exec(id); return m ? Number(m[1]) : null; };
const cat = (ref) => `${ref.project_id}/${/^[A-Za-z]+/.exec(idOf(ref))?.[0] ?? ''}`;

/** cands: [{index, ref, pref}] startable tasks in queue order. Returns the one to start. */
export function chooseNext(cands, mode, { usage, queue = [] } = {}) {
  if (!cands.length) return null;
  let m = mode || 'manual';
  if (m === 'auto') {
    const hot = Object.values(usage ?? {}).some((u) => ['five_hour', 'seven_day'].some((k) => u?.[k]?.used_percentage >= 60));
    m = hot ? 'simple' : 'manual';
  }
  if (m === 'manual' || !ORDERS.some(([k]) => k === m)) return cands[0];
  const tier = (c) => classify(c.ref, c.pref);
  let key;
  if (m === 'simple') key = (c) => tier(c);
  else if (m === 'complex') key = (c) => -tier(c);
  else if (m === 'newest') key = (c) => -(num(idOf(c.ref)) ?? -1);
  else if (m === 'oldest') key = (c) => num(idOf(c.ref)) ?? Infinity;
  else { // category: the group first seen earliest in the queue goes first
    const seen = [];
    for (const r of queue) if (!seen.includes(cat(r))) seen.push(cat(r));
    key = (c) => seen.indexOf(cat(c.ref));
  }
  // H10: on a tie, a task an idle session can take warm goes first.
  return cands.reduce((best, c) => (key(c) < key(best) || (key(c) === key(best) && c.warm && !best.warm) ? c : best));
}
