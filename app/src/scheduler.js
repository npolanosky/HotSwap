// The scheduler runs in the queue poll. Its dispatched tasks carry their origin in the console.
export function schedulerRuns({ active, also }, sessions) {
  const runs = [active, ...also].filter(ref => ref?.run)
    .sort((a, b) => b.run.started_at.localeCompare(a.run.started_at));
  const used = new Set();
  return runs.flatMap(ref => {
    const { pane, scheduled } = ref.run;
    // A pane can be reused after handoff. Only its newest run can offer the live session.
    const session = pane && !used.has(pane)
      ? sessions.find(s => s.pane?.id === pane && ['busy', 'blocked', 'idle'].includes(s.status)
        && (!s.started_at || s.started_at <= Date.parse(ref.run.started_at) + 60_000)) ?? null
      : null;
    if (pane) used.add(pane);
    return scheduled ? [{ ref, session }] : [];
  });
}

export function schedulerView({ button, status, runs, openPane, escape, hierarchy = () => [], editHierarchy }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'schedulerView';
  dialog.setAttribute('aria-labelledby', 'schedulerTitle');
  dialog.innerHTML = `<header><h3 id="schedulerTitle">Scheduler</h3>
    <form method="dialog"><button autofocus>Close</button></form></header>
    <p role="status"></p><h4>Dispatched tasks</h4><ul></ul><p class="dim" data-empty>No dispatched tasks on the board.</p>
    <h4>Hierarchy <button type="button" class="small" data-edit>Edit</button></h4><dl class="hierarchyView"></dl>`;
  const summary = dialog.querySelector('[role=status]');
  const list = dialog.querySelector('ul');

  function render() {
    const { label, tone, detail } = status();
    button.className = 'alight ' + tone;
    button.querySelector('b').textContent = label;
    if (!dialog.open) return;
    const message = detail ? label + ' · ' + detail : label;
    if (summary.textContent !== message) summary.textContent = message;
    const rows = runs();
    const html = rows.map(({ ref, session }) => `<li><span>${escape(ref.label)}
      <small class="dim"> · ${escape(ref.run.agent)}${ref.run.model ? ' / ' + escape(ref.run.model) : ''} · ${escape(session?.status === 'blocked' ? 'waiting on you' : session?.status ?? 'no live pane')}</small></span>
      ${session ? `<button type="button" data-sid="${escape(session.session_id)}" data-pane="${escape(session.pane.id)}">Open pane</button>` : ''}</li>`).join('');
    if (list.dataset.html !== html) {
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.sid : null;
      list.dataset.html = html;
      list.innerHTML = html;
      if (focused) ([...list.querySelectorAll('button')].find(b => b.dataset.sid === focused) ?? dialog.querySelector('button')).focus();
    }
    dialog.querySelector('[data-empty]').hidden = !!rows.length;
    // D85: who the scheduler tries for each kind of work, best level first.
    const tree = hierarchy().map(({ label, order }) => `<dt>${escape(label)}</dt><dd>${escape(order)}</dd>`).join('');
    const view = dialog.querySelector('.hierarchyView');
    if (view.dataset.html !== tree) { view.dataset.html = tree; view.innerHTML = tree; }
  }

  dialog.onkeydown = e => e.stopPropagation();
  const edit = dialog.querySelector('[data-edit]');
  edit.hidden = !editHierarchy;
  edit.onclick = () => { dialog.close(); editHierarchy(); };
  list.onclick = e => {
    const target = e.target.closest('button[data-sid]');
    if (!target) return;
    dialog.close();
    openPane(target.dataset.sid, target.dataset.pane);
  };
  document.body.append(dialog);
  function open() {
    if (!dialog.open) dialog.showModal();
    render();
  }
  button.onclick = open;
  return { open, render };
}
