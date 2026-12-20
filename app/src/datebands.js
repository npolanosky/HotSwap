// Group the board by date (D127) instead of by folder: each project goes on the shelf for its age band,
// by last activity or by when its folder was created. The bands reuse the "Active within" filter's
// ranges. Pure functions; main.js feeds the result to the board as ordinary (virtual) group cards.

const DAY = 86400;
// [key, label, max age in seconds]; the last band takes everything older.
const ACTIVE = [['1d', 'Last 24 hours', DAY], ['3d', '1–3 days', 3 * DAY], ['1w', '3 days – 1 week', 7 * DAY], ['2w', '1–2 weeks', 14 * DAY],
  ['1m', '2 weeks – 1 month', 30 * DAY], ['3m', '1–3 months', 90 * DAY], ['6m', '3–6 months', 180 * DAY], ['1y', '6 months – 1 year', 365 * DAY], ['old', 'Over a year', Infinity]];
const CREATED = [['1w', 'Created this week', 7 * DAY], ['1m', 'Created this month', 30 * DAY], ['3m', 'Created in the last 3 months', 90 * DAY],
  ['6m', 'Created in the last 6 months', 180 * DAY], ['1y', 'Created this year', 365 * DAY], ['old', 'Created over a year ago', Infinity]];
const NONE = ['none', 'No activity yet'];

export const GROUP_BY = [['folder', 'Group by folder'], ['active', 'Group by last active'], ['created', 'Group by created']];
export const isVirtual = (id) => String(id).startsWith('date:');

/** The band for a card: [key, label]. Cards with no date (a missing stamp) go to the "none" band. */
export function bandOf(card, mode, now = Date.now() / 1000) {
  const t = mode === 'created' ? card.created : (card.last_active ?? card.folder_modified);
  if (!t) return NONE;
  const age = Math.max(0, now - t);
  const [key, label] = (mode === 'created' ? CREATED : ACTIVE).find((b) => age <= b[2]);
  return [key, label];
}

/** Virtual group cards and the cards re-parented onto them: `{ groups, cards }`. Each shelf is
 *  ordered newest first (`layout.order`); empty bands are not made. `cards` are the non-group
 *  cards the board shows. Real folder groups are left out: only the bands are drawn. */
export function dateGroups(cards, mode, now = Date.now() / 1000) {
  const stamp = (c) => (mode === 'created' ? c.created : (c.last_active ?? c.folder_modified)) ?? 0;
  const bands = new Map();
  const out = cards.map((c) => {
    if (c.hidden || c.case) return { ...c, parent: null };
    const [key, label] = bandOf(c, mode, now);
    if (!bands.has(key)) bands.set(key, { key, label, members: [] });
    bands.get(key).members.push(c);
    return { ...c, parent: label };
  });
  const rank = (mode === 'created' ? CREATED : ACTIVE).map((b) => b[0]).concat('none');
  const groups = [...bands.values()].sort((a, b) => rank.indexOf(a.key) - rank.indexOf(b.key)).map((b) => {
    const order = b.members.sort((x, y) => stamp(y) - stamp(x) || x.name.localeCompare(y.name)).map((c) => c.name);
    return {
      id: `date:${mode}:${b.key}`, name: b.label, path: '', is_group: true, parent: null, hidden: false, case: false, group: null,
      pos: null, pose: null, racked: false, shell: 'Neutral', last_active: Math.max(...b.members.map(stamp)) || null,
      layout: { order }, settings: {}, open_items: 0, done_items: 0, sources: [], git: {}, virtual: true,
    };
  });
  return { groups, cards: out };
}
