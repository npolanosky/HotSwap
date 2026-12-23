// D137: the consolidated board for to-dos that only the owner can do. The phase boards
// keep showing each task too; this module works out the owner's own columns.

export const OWNER_COLUMNS = [
  ['todo', 'To do'],
  ['doing', 'Doing'],
  ['waiting', 'Waiting'],
  ['done', 'Done'],
];

export const OWNER_STATUS_LABELS = Object.fromEntries(OWNER_COLUMNS);

/** The workflow column for a to-do. Older data only has `done` and no `status`. */
export function ownerStatus(todo) {
  if (todo?.done) return 'done';
  const status = String(todo?.status ?? '').toLowerCase();
  if (OWNER_STATUS_LABELS[status]) return status;
  return 'todo';
}

export function ownerStatusLabel(todo) {
  return OWNER_STATUS_LABELS[ownerStatus(todo)];
}

export function ownerOpenCount(todos) {
  return (todos ?? []).filter((t) => ownerStatus(t) !== 'done').length;
}

/** All user to-dos grouped into the For you board's columns, in column order. */
export function ownerColumns(todos, query = '') {
  const q = String(query ?? '').trim().toLowerCase();
  const groups = Object.fromEntries(OWNER_COLUMNS.map(([key]) => [key, []]));
  for (const todo of todos ?? []) {
    const text = [todo?.title, todo?.description, todo?.phase, todo?.item, ...(todo?.tags ?? [])].filter(Boolean).join(' ').toLowerCase();
    if (q && !text.includes(q)) continue;
    groups[ownerStatus(todo)].push(todo);
  }
  return OWNER_COLUMNS.map(([key, label]) => ({ key, label, items: groups[key] }));
}

/** The owner to-dos shown when a phase tab is selected. J1: in the Active phase view, a
 *  to-do from a phase with no open cards would otherwise disappear. */
export function ownerInPhase(todos, filter, activePhase, phases = []) {
  return (todos ?? []).filter((todo) => filter === 'all' || (filter === 'active'
    ? todo?.phase === activePhase || !phases.some((x) => x.name === todo?.phase && x.open > 0)
    : todo?.phase === filter));
}
