// Console rows for side agents (K3): diagram updates are launched outside the main queue, so they
// keep their own small persisted list. This module maps each record to its live tmux session and
// computes a stable status signature without touching main.js's application state.

/** The live session for a side run's launch pane, or null. */
export function sideRunSession(side, sessions = []) {
  const pane = side?.run?.pane;
  if (!pane) return null;
  return (sessions ?? []).find((s) => s?.pane?.id === pane) ?? null;
}

/** `busy`/`idle`/`blocked` from the session, `starting` for its first minute, else `gone`. */
export function sideRunStatus(side, sessions = [], now = Date.now()) {
  const session = sideRunSession(side, sessions);
  if (session) return session.status || 'busy';
  const started = Date.parse(side?.run?.started_at ?? '');
  return Number.isFinite(started) && now - started < 60_000 ? 'starting' : 'gone';
}

/** One row's display data. `label` is the task label saved at launch, for example `Diagram · API`. */
export function sideRunRow(side, sessions = [], now = Date.now()) {
  const session = sideRunSession(side, sessions);
  return {
    side,
    session,
    status: sideRunStatus(side, sessions, now),
    label: String(side?.label ?? '').trim() || 'Side agent',
    agent: side?.run?.agent ?? session?.agent ?? '',
    model: side?.run?.model ?? '',
    target: side?.run?.target ?? '',
  };
}

/** Changes whenever a visible row's identity, session, status or agent changed. */
export function sideRunSignature(list = [], sessions = []) {
  return (list ?? []).map((side) => {
    const row = sideRunRow(side, sessions);
    return [side.project_id, side.item_id, row.label, row.session?.session_id ?? '', row.status, row.agent, row.model].join(':');
  }).join('|');
}
