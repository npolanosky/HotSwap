import { api } from './api.js';

// Freeze the slot before reading the pane. Polling can change both under an open dialog.
export async function reassign(consoleState, session, { modelOptions, modeFor, modelFor, refresh }) {
  const expected = structuredClone(consoleState);
  const { label, run } = expected.active;
  const identity = session ? (await api.capturePane(run.pane)).identity : null;
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg';
  dlg.innerHTML = `<form>
    <h3>Reassign task</h3><strong></strong>
    <p class="small"></p>
    <div class="row">
      <label>New agent <select name="agent"><option value="claude">Claude</option><option value="codex">Codex</option><option value="ollama">Ollama</option><option value="subq">SubQ</option></select></label>
      <label>Permissions <select name="mode"><option value="default">your defaults</option><option value="auto">auto</option><option value="full">full access</option></select></label>
    </div>
    <label>Model <select name="model"></select></label>
    <label>What should the new agent try? (optional)<textarea name="note" rows="3"></textarea></label>
    <p role="alert"></p>
    <div class="row"><button type="button">Cancel</button><button type="submit" class="primary">${session ? 'Close pane and reassign' : 'Reassign'}</button></div>
  </form>`;
  dlg.querySelector('strong').textContent = label;
  dlg.querySelector('p').textContent = (session
    ? `This closes ${run.agent}’s tmux pane ${run.pane} (${session.pane.target}) and stops work there. Unsaved input will be lost. `
    : `The previous ${run.agent} pane must have ended. `) +
    'Saved edits stay in the project. The new session gets the task and your note, without the previous conversation.';
  const form = dlg.querySelector('form');
  const { agent, mode, model, note } = form.elements;
  agent.onchange = () => {
    mode.value = modeFor(agent.value);
    model.innerHTML = modelOptions(agent.value, modelFor(agent.value));
  };
  agent.value = run.agent === 'claude' ? 'codex' : 'claude';
  agent.onchange();
  dlg.onclose = () => dlg.remove();
  form.querySelector('button').onclick = () => dlg.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (form.inert) return;
    form.inert = true;
    dlg.oncancel = (event) => event.preventDefault();
    try {
      await api.reassign(expected, agent.value, mode.value, model.value, {
        session: session?.session_id ?? null, identity, note: note.value,
      });
    } catch (error) {
      dlg.querySelector('[role=alert]').textContent = String(error);
      form.inert = false;
      dlg.oncancel = null;
      return;
    }
    dlg.close();
    await refresh();
  };
  document.body.append(dlg);
  dlg.showModal();
}
