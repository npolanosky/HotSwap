import { api } from './api.js';
import { renderMarkdown } from './markdown.js';
import { showPane } from './pane.js';

function choices({ deps }, models) {
  const installed = (name) => deps.some((d) => d.id === name && d.path);
  const list = [];
  const add = (agent, model, label) => list.push({ agent, model, label });
  if (installed('subq') || (models.subq_configured && (installed('codex') || installed('tmux')))) {
    for (const m of models.subq ?? []) add('subq', m.id, 'SubQ · ' + m.label);
  }
  if (installed('claude')) add('claude', 'opus', 'Claude · Opus (latest)');
  if (installed('codex')) {
    const available = [...models.codex].sort((a, b) => {
      const rank = (m) => m.id.match(/^gpt-\d+(\.\d+)?(?:-codex)?$/)?.[0] ?? '';
      return rank(b).localeCompare(rank(a), undefined, { numeric: true });
    });
    if (!available.length) add('codex', null, 'Codex · Account default');
    for (const m of available) add('codex', m.id, 'Codex · ' + m.label);
  }
  for (const m of models.ollama ?? []) add('ollama', m.id, 'Ollama · ' + m.label);
  return installed('tmux') ? list : [];
}

const drafts = new Map();
let currentDialog;

export function openSupervisor({ project = null, openProject }) {
  if (currentDialog?.open) return;
  const role = project ? 'Architect' : 'Supervisor';
  const key = project?.id ?? '';
  const dialog = document.createElement('dialog');
  currentDialog = dialog;
  dialog.className = 'supervisorView';
  dialog.setAttribute('aria-labelledby', 'supervisorTitle');
  dialog.innerHTML = `
    <header><h2 id="supervisorTitle"></h2><button type="button" data-close aria-label="Close chat" autofocus>✕</button></header>
    <div class="supervisorControls">
      <span data-state class="dim" role="status">Checking session…</span>
      <button type="button" data-workspace hidden>Open project</button>
      <button type="button" data-terminal hidden>Terminal</button>
    </div>
    <div class="supervisorLog" role="log" tabindex="0"></div>
    <div data-launch hidden>
      <label>Model <select aria-label="Supervisor model"></select></label>
      <button type="button" class="primary" data-start>Start chat</button>
    </div>
    <form><textarea rows="2" aria-label="Message" placeholder="Message"></textarea><button class="primary" disabled>Send</button></form>
    <div data-error role="alert"></div>`;
  const $ = (s) => dialog.querySelector(s);
  const log = $('.supervisorLog'), status = $('[data-state]');
  const launch = $('[data-launch]'), start = $('[data-start]'), picker = $('select');
  const form = $('form'), input = $('textarea'), send = $('form button');
  const workspace = $('[data-workspace]'), terminal = $('[data-terminal]');
  const error = (e) => { $('[data-error]').textContent = e ? String(e) : ''; };
  let snapshot = null, models = [], launching = false, sending = false, polling = false, signature = '';
  $('h2').textContent = project ? `${role} · ${project.name}` : role;
  workspace.hidden = !!project;
  input.value = drafts.get(key) ?? '';
  input.oninput = () => { drafts.set(key, input.value); paintControls(); };

  function paintControls() {
    const pane = snapshot?.pane, session = snapshot?.session;
    launch.hidden = !!pane || !models.length;
    start.disabled = !snapshot || launching;
    terminal.hidden = !pane;
    status.textContent = launching ? 'Starting…' : session
      ? [session.model_provider ?? session.agent, session.model, session.status === 'blocked' ? 'Waiting for input' : session.status].filter(Boolean).join(' · ')
      : pane ? 'Connecting to session…' : snapshot ? (models.length ? 'Ready to start' : 'No model available. Check Settings → Agents and Programs.') : 'Checking session…';
    input.readOnly = !session;
    send.disabled = !session || sending || !input.value.trim() ||
      (session.status !== 'idle' && (session.agent !== 'codex' || session.status === 'blocked'));
  }

  async function poll() {
    if (polling || !dialog.open) return;
    polling = true;
    try {
      snapshot = await api.supervisorStatus(project?.id);
      const messages = (snapshot.session?.feed ?? []).filter((m) => m.who !== 'tool' &&
        !(m.who === 'you' && /^\[Hot Swap\] You are the Hot Swap /.test(m.text)));
      const next = JSON.stringify(messages);
      if (next !== signature) {
        const bottom = !signature || log.scrollHeight - log.scrollTop - log.clientHeight < 32;
        signature = next;
        log.replaceChildren(...messages.map((m) => {
          const line = document.createElement('article');
          line.className = m.who === 'you' ? 'you' : 'reply';
          const who = document.createElement('strong');
          who.textContent = m.who === 'you' ? 'You' : role;
          const body = document.createElement('div');
          body.className = 'md';
          body.innerHTML = renderMarkdown(m.text);
          line.append(who, body);
          return line;
        }));
        if (bottom) log.scrollTop = log.scrollHeight;
      }
      paintControls();
    } catch (e) { error(e); } finally { polling = false; }
  }

  $('[data-close]').onclick = () => dialog.close();
  workspace.onclick = async () => {
    workspace.disabled = true;
    try { await openProject(await api.supervisorWorkspace()); dialog.close(); }
    catch (e) { error(e); } finally { workspace.disabled = false; }
  };
  terminal.onclick = () => {
    const pane = snapshot?.pane;
    if (!pane) return;
    showPane(snapshot.session ?? { name: role, pane: { id: pane, target: pane } }, () => snapshot?.pane === pane);
  };
  start.onclick = async () => {
    const pick = models[picker.value];
    if (!pick) return;
    launching = true;
    error();
    paintControls();
    try { await api.startSupervisor(project?.id, pick.agent, pick.model); await poll(); }
    catch (e) { error(e); } finally { launching = false; paintControls(); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (send.disabled) return;
    const { session } = snapshot;
    const text = input.value.trim();
    sending = true;
    error();
    paintControls();
    try {
      await api.sendMessage(session.session_id, text, session.agent);
      if (input.value.trim() === text) { input.value = ''; drafts.delete(key); }
      await poll();
    } catch (e) { error(e); } finally { sending = false; paintControls(); }
  };
  dialog.onkeydown = (e) => e.stopPropagation();
  document.body.append(dialog);
  dialog.showModal();
  poll();
  const timer = setInterval(poll, 3000);
  dialog.onclose = () => { clearInterval(timer); dialog.remove(); };
  Promise.all([api.checkDeps(), api.agentModels()]).then(([deps, inventory]) => {
    if (!dialog.open) return;
    models = choices(deps, inventory);
    picker.replaceChildren(...models.map((m, i) => new Option(m.label, i)));
    paintControls();
  }).catch((e) => error(e));
}
