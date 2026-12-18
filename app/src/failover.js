import { route } from './router.js';

// D80. A run cut off by (or paused for) its provider's usage limit moves to another
// provider that still has usage, instead of waiting for the reset. Only the active
// slot: that is the one start_run can reassign. Pure: the caller does the switching.

// The active single run whose own session the limit guard has paused.
export function stranded(snapshot, sessions, limits) {
  const a = snapshot.active;
  if (!a?.run?.pane || a.squad || snapshot.also.some(o => o.run?.pane === a.run.pane)) return null;
  const session = sessions.find(s => s.pane?.id === a.run.pane);
  const paused = session && limits.paused.find(p => p.session_id === session.session_id);
  return paused ? { ref: a, session, paused } : null;
}

// Another provider for it, or null. The old agent is ruled out whatever its usage says.
export function target(found, pref, project, ctx) {
  const old = found.ref.run.agent;
  const available = new Set(ctx.available);
  available.delete(old);
  const { ref } = found;
  const pick = route({ ...ref, feedback: ref.feedback }, pref, project, { ...ctx, available, running: new Map() });
  return pick.agent && pick.agent !== old ? pick : null;
}

export function note(old, agent, why) {
  return `Automatic switch: ${old} ${why === 'limit_hit' ? 'hit its usage limit' : 'was paused for its usage limit'} and ${agent} still has usage. This is work in progress from another agent (${old}); the working tree holds its edits, so check it before continuing.`;
}
