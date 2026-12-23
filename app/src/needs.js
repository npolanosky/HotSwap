// D132: one "Needs you" list at the top of the console: everything that is stopped until the
// owner acts. Blocked agent sessions (permission prompts, questions), unanswered `hotswap ask`
// questions and, for the open project, cards waiting for review. Pure: main.js draws it.

import { topConcern } from './concerns.js';

const PERM = /permission|approval/i;

/** Rows, most blocking first: permission prompts, then questions, then other blocked sessions,
 *  then reviews. `questions` are unanswered `hotswap ask` entries. */
export function needsYou({ sessions = [], questions = [], reviews = [], nameOf = (id) => id }) {
  const rows = [];
  for (const s of sessions) {
    if (s.status !== 'blocked') continue;
    const perm = PERM.test(s.needs ?? '');
    rows.push({ kind: perm ? 'permission' : 'blocked', rank: perm ? 0 : 2, project: s.working_in ?? s.project, text: s.needs || 'waiting on you',
      agent: s.agent, session: s.session_id, pane: s.pane?.id ?? null, at: s.last_at ?? null });
  }
  for (const q of questions) {
    rows.push({ kind: 'question', rank: 1, project: nameOf(q.project_id), text: q.text, agent: q.actor, question: q.id, at: q.at });
  }
  for (const r of reviews) {
    const concern = topConcern(r.concerns)?.kind; // D134: a flagged review goes before the plain ones
    rows.push({ kind: 'review', rank: concern ? 2.5 : 3, project: r.project, text: `${r.id ? `${r.id} ` : ''}${r.title}`, item: r.key, ...(concern && { concern }) });
  }
  return rows.map((r, i) => [r, i]).sort((a, b) => a[0].rank - b[0].rank || a[1] - b[1]).map(([r]) => r);
}

export const NEEDS_LABEL = { permission: 'Permission', question: 'Question', blocked: 'Blocked', review: 'Review' };

/** A short signature, so the console redraws the list only when it changes. */
export const needsSignature = (rows) => JSON.stringify(rows.map((r) => [r.kind, r.project, r.text, r.session, r.question, r.item, r.concern]));
