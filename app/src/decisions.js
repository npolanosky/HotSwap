// Only a console pane identifies a plan item reliably. Keep unlinked waits visible
// even if the project also has running cards or squad tickets without pane IDs.
export function projectWaits(project, sessions, { active, also = [] }) {
  const runs = [active, ...also].filter(r => r?.run?.pane);
  const waits = [];
  for (const session of sessions) {
    if (session.status !== 'blocked') continue;
    const run = session.pane && runs.find(r => r.run.pane === session.pane.id);
    if (run ? run.project_id === project.id : (session.working_in ?? session.project) === project.name) {
      waits.push({ key: run?.item_id ?? null, session });
    }
  }
  return waits;
}

export function waitSignature(waits) {
  return JSON.stringify(waits.map(({ key, session: s }) =>
    [key, s.session_id, s.pane?.id, s.pane?.label, s.needs]).sort());
}
