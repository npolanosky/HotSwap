// D134: what a handoff flags about the work: potentially dangerous, a problem or conflict, or a
// recommendation to do it differently (`hotswap log --danger/--conflict/--recommend`). Review
// screens show these above the handoff so they can't be skimmed past. Pure.

import { inline as inlineMd } from './markdown.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const CONCERN = {
  danger: { label: 'Potentially dangerous', short: 'Dangerous' },
  conflict: { label: 'Problem or conflict', short: 'Conflict' },
  alternative: { label: 'Recommends a different approach', short: 'Other approach' },
};
const ORDER = Object.keys(CONCERN);

/** Worst first; kinds this build doesn't know are dropped. */
export const sortConcerns = (list) => (list ?? []).filter((c) => CONCERN[c.kind]).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
export const topConcern = (list) => sortConcerns(list)[0] ?? null;

/** What the newest agent handoff for an item flagged. The user's own entries (Accept, Send
 *  back) don't count, so the flag stays until an agent reports again. */
export const concernsOf = (history, key) => sortConcerns(history?.findLast((h) => h.item_id === key && h.actor !== 'me')?.concerns);

/** The warning block for a review; '' when nothing is flagged. */
export function concernBanner(list) {
  const rows = sortConcerns(list);
  return rows.length ? `<div class="concerns ${rows[0].kind}" role="alert">${rows.map((c) => `<div class="concern ${c.kind}"><b>⚠ ${CONCERN[c.kind].label}</b><div class="md">${inlineMd(c.text)}</div></div>`).join('')}</div>` : '';
}

/** The small tag for a card or list row; '' when nothing is flagged. */
export function concernTag(list) {
  const top = topConcern(list);
  return top ? `<span class="concerntag ${top.kind}" title="${esc(sortConcerns(list).map((c) => `${CONCERN[c.kind].label}: ${c.text}`).join('\n'))}">⚠ ${CONCERN[top.kind].short}</span>` : '';
}
