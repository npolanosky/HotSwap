// The only module that knows how the front end talks to the core: Tauri's invoke in the desktop
// app, or HTTP and WebSockets to the web server (web/) in a browser. Same calls either way.
import { invoke as tauriInvoke, Channel } from '@tauri-apps/api/core';

/** True in a browser talking to `hotswap-web`, false in the desktop app. */
export const web = typeof window !== 'undefined' && !window.__TAURI_INTERNALS__;

async function httpInvoke(cmd, args = {}, opts = {}) {
  const raw = args instanceof Uint8Array || args instanceof ArrayBuffer;
  const res = await fetch(`/api/invoke/${cmd}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: raw ? { 'content-type': 'application/octet-stream', ...(opts.headers ?? {}) } : { 'content-type': 'application/json' },
    body: raw ? args : JSON.stringify(args),
  });
  if (res.status === 401) { location.href = '/login'; throw 'Signed out'; }
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON: an error page from a proxy */ }
  if (!res.ok) throw body?.error ?? (text || `HTTP ${res.status}`);
  return body;
}

const invoke = web ? httpInvoke : tauriInvoke;

// Web terminals: one WebSocket per view (id → socket). Output streams down it; keys go up it, so
// they stay in order.
const termSockets = new Map();

function webTermOpen(pane, cols, rows, onEvent) {
  return new Promise((resolve, reject) => {
    const q = encodeURIComponent(JSON.stringify({ pane, cols, rows }));
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/channel/term_open?args=${q}`);
    ws.binaryType = 'arraybuffer';
    let id = null;
    ws.onmessage = (e) => {
      if (id === null) {
        const m = JSON.parse(e.data);
        if ('error' in m) { ws.close(); reject(m.error); return; }
        id = m.ok;
        termSockets.set(id, ws);
        resolve(id);
        return;
      }
      onEvent(e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : JSON.parse(e.data));
    };
    ws.onclose = () => {
      if (id === null) { reject('Could not open the terminal'); return; }
      // Closed by the server (it restarted, or the view ended): tell the view, unless we closed it.
      if (termSockets.delete(id)) onEvent({ end: true });
    };
  });
}

export const api = {
  board: () => invoke('get_board'),
  // Documents tab (D142). scope: 'project' | 'home'. base null = make a new file.
  docsList: (id) => invoke('docs_list', { id }),
  docsRead: (id, scope, path) => invoke('docs_read', { id, scope, path }),
  docsSave: (id, scope, path, text, base) => invoke('docs_save', { id, scope, path, text, base }),
  docsSearch: (id, query) => invoke('docs_search', { id, query }),
  setOwnerTitle: (id, todo, title) => invoke('set_owner_title', { id, todo, title }),
  removeOwnerTodo: (id, todo) => invoke('remove_owner_todo', { id, todo }),
  setOwnerDone: (id, todo, done) => invoke('set_owner_done', { id, todo, done }),
  setOwnerStatus: (id, todo, status) => invoke('set_owner_status', { id, todo, status }),
  addOwnerTodo: (id, title, phase = null) => invoke('add_owner_todo', { id, title, phase }),
  diagrams: (project_id) => invoke('diagrams', { projectId: project_id }),
  saveDiagram: (project_id, diagram) => invoke('save_diagram', { projectId: project_id, diagram }),
  removeDiagram: (project_id, diagram_id) => invoke('remove_diagram', { projectId: project_id, diagramId: diagram_id }),
  detail: (id, knownRecords = null) => invoke('project_detail', { id, knownRecords }),
  setGroupLayout: (id, layout) => invoke('set_group_layout', { id, layout }),
  browseDir: (path, hidden = false) => invoke('browse_dir', { path, hidden }),
  addProject: (path) => invoke('add_project', { path }),
  removeProjectLink: (id) => invoke('remove_project_link', { id }),
  checkRoot: (text) => invoke('check_root', { text }),
  setProjectSettings: (id, settings) => invoke('set_project_settings', { id, settings }),
  // Cartridge logo (D125): `att:<id>` or `file:<path in the project>`; null clears it.
  setProjectLogo: (id, logo) => invoke('set_project_logo', { id, logo }),
  projectLogo: (id) => invoke('project_logo', { id }),
  logoCandidates: (id) => invoke('logo_candidates', { id }),
  logoFilePreview: (id, path) => invoke('logo_file_preview', { id, path }),
  /** spec = { project_id, engine: 'codex'|'claude', prompt, base?, context?, model? } */
  logoGenerate: (spec) => invoke('logo_generate', { spec }),
  logoJobs: (id) => invoke('logo_jobs', { id }),
  setNextStep: (id, text) => invoke('set_next_step', { id, text }),
  setHidden: (id, hidden) => invoke('set_hidden', { id, hidden }),
  createProject: (req) => invoke('create_project', { req }),
  ensureSandbox: () => invoke('ensure_sandbox'),
  /** `action`: promote · demote · rename (with `name`). Agents working there are told the new path. */
  moveProject: (id, action, name = null) => invoke('move_project', { id, action, name }),
  setColor: (ids, color) => invoke('set_color', { ids, color }),
  // In a browser the folder would open on the server's desktop, not yours.
  openFolder: (id) => (web ? Promise.reject('Open folder works in the desktop app; in a browser, use the Terminal tab') : invoke('open_folder', { id })),
  setExternal: (id, external) => invoke('set_external', { id, external }),
  /** Mark a folder as a group (its subfolders become the projects), or back to a project. */
  setGroup: (id, group) => invoke('set_group', { id, group }),
  saveLayout: (positions) => invoke('save_layout', { positions }),
  getConsole: () => invoke('get_console'),
  getItemPrefs: () => invoke('get_item_prefs'),
  getLinks: () => invoke('get_links'),
  linkItems: (project_id, child, parent, remove = false) => invoke('link_items', { projectId: project_id, child, parent, remove }),
  setItemPref: (project_id, item_key, pref) => invoke('set_item_pref', { projectId: project_id, itemKey: item_key, pref }),
  setConsole: (console) => invoke('set_console', { console }),
  setItemStatus: (change) => invoke('set_item_status', { change }),
  addItem: (card) => invoke('add_item', { card }),
  setItemAttribution: (change) => invoke('set_item_attribution', { change }),
  moveItem: (change) => invoke('move_item', { change }),
  removeItem: (change) => invoke('remove_item', { change }),
  startSide: (req) => invoke('start_side', { req }),
  dismissSideRun: (project_id, item_id) => invoke('dismiss_side_run', { projectId: project_id, itemId: item_id }),
  supervisorWorkspace: () => invoke('supervisor_workspace'),
  supervisorStatus: (projectId = null) => invoke('supervisor_status', { projectId }),
  startSupervisor: (projectId = null, agent, model) => invoke('start_supervisor', { projectId, agent, model }),
  setItemTitle: (change) => invoke('set_item_title', { change }),
  reviewItem: (r) => invoke('review_item', { r }),
  returnReview: (project_id, item_key, note) => invoke('return_review', { r: { project_id, item_key, note } }),
  setActivePhase: (change) => invoke('set_active_phase', { change }),
  editPhase: (action, change) => invoke('edit_phase', { action, change }),
  /** A terminal on an agent's tmux window (D38). `onEvent` gets output as a Uint8Array, or `{ end: true }`. */
  termOpen: (pane, cols, rows, onEvent) => {
    if (web) return webTermOpen(pane, cols, rows, onEvent);
    const ch = new Channel();
    ch.onmessage = (m) => onEvent(m instanceof ArrayBuffer ? new Uint8Array(m) : Array.isArray(m) ? new Uint8Array(m) : m);
    return invoke('term_open', { pane, cols, rows, onData: ch });
  },
  /** A tmux shell at the project (F5), for the Terminal tab when no agent runs there. */
  shellPane: (id) => invoke('shell_pane', { id }),
  /** Move an agent's pane from Hot Swap's tmux session to yours, still running (F5). */
  adoptPane: (pane, id) => invoke('adopt_pane', { pane, id }),
  /** Raw image bytes (a Blob's ArrayBuffer) → a temp file path the agent can read. */
  savePastedImage: (bytes, ext) => invoke('save_pasted_image', new Uint8Array(bytes), { headers: { 'x-ext': ext } }),
  // Attachments on cards (G10). The bytes go raw; project, card and name ride in headers.
  attachments: (project_id) => invoke('attachments', { projectId: project_id }),
  attachUpload: (project_id, item, name, bytes) => invoke('attach_upload', new Uint8Array(bytes), { headers: { 'x-project': encodeURIComponent(project_id), 'x-item': encodeURIComponent(item ?? ''), 'x-name': encodeURIComponent(name) } }),
  attachFromHost: (project_id, item, path) => invoke('attach_from_host', { projectId: project_id, item: item || null, path }),
  browseFiles: (path, hidden = false) => invoke('browse_files', { path, hidden }),
  attachmentPreview: (id) => invoke('attachment_preview', { id }),
  attachmentText: (id) => invoke('attachment_text', { id }),
  attachmentMove: (id, item) => invoke('attachment_move', { id, item: item || null }),
  attachmentRemove: (id) => invoke('attachment_remove', { id }),
  termWrite: (id, data) => {
    const ws = termSockets.get(id);
    if (ws?.readyState === WebSocket.OPEN) { ws.send(data); return Promise.resolve(); }
    return invoke('term_write', { id, data });
  },
  termResize: (id, cols, rows) => invoke('term_resize', { id, cols, rows }),
  termPan: (id, direction) => invoke('term_pan', { id, direction }),
  termClose: (id) => {
    const ws = termSockets.get(id);
    if (ws) { termSockets.delete(id); ws.close(); return Promise.resolve(); }
    return invoke('term_close', { id });
  },
  reorderItem: (change) => invoke('reorder_item', { change }),
  getSettings: () => invoke('get_settings'),
  setSettings: (settings, routing = null) => invoke('set_settings', { settings, routing }),
  setModelExcluded: (agent, model, excluded) => invoke('set_model_excluded', { agent, model, excluded }),
  sessions: () => invoke('get_sessions'),
  usage: () => invoke('get_usage'),
  limitGuard: () => invoke('limit_guard'),
  unstick: () => invoke('unstick'),
  declutterAuto: () => invoke('declutter_auto'),
  setDeclutterAuto: (enabled) => invoke('set_declutter_auto', { enabled }),
  setLimitGuard: (enabled, threshold) => invoke('set_limit_guard', { enabled, threshold }),
  limitResumeNow: () => invoke('limit_resume_now'),
  sendMessage: (sessionId, text, agent = null) => invoke('send_message', { sessionId, text, agent }),
  integrationsStatus: () => invoke('integrations_status'),
  /** D75: MCP servers across providers; `check` runs Claude's (slow) health check. */
  mcpOverview: (check = false, id = null) => invoke('mcp_overview', { check, id }),
  mcpAdd: (name, provider, draft) => invoke('mcp_add', { name, provider, draft }),
  mcpTest: (name, provider, draft = null) => invoke('mcp_test', { name, provider, draft }),
  mcpCopy: (name, to) => invoke('mcp_copy', { name, to }),
  mcpRemove: (name, from) => invoke('mcp_remove', { name, from }),
  mcpLogin: (name, provider) => invoke('mcp_login', { name, provider }),
  mcpProject: (id) => invoke('mcp_project', { id }),
  mcpSetProject: (id, name, on) => invoke('mcp_set_project', { id, name, on }),
  installStatusline: () => invoke('install_statusline'),
  installHook: () => invoke('install_hook'),
  inboxHookInstalled: () => invoke('inbox_hook_installed'),
  routeRun: (agent, mode, model, route) => invoke('start_run', { req: { agent, mode, model, existing: 'new', route } }),
  startRun: (agent, mode, existing, pane, model, expected) => invoke('start_run', { req: { agent, mode, existing, pane, model, expected } }),
  review: () => invoke('get_review'),
  /** A Review card's run as it was at its handoff (F7), or null. */
  itemReview: (projectId, item) => invoke('item_review', { projectId, item }),
  reviewDiff: (projectId, base = null) => invoke('review_diff', { projectId, base }),
  base: (id) => invoke('get_base', { id }),
  squad: (id) => invoke('get_squad', { id }),
  squadSay: (id, text, sessionId = null) => invoke('squad_say', { id, text, sessionId }),
  squadDecide: (d) => invoke('squad_decide', { d }),
  skillStatus: () => invoke('skill_status'),
  checkDeps: () => invoke('check_deps'),
  agentModels: () => invoke('agent_models'),
  setSubqKey: (key) => invoke('set_subq_key', { key }),
  testSubq: () => invoke('test_subq'),
  ollamaReady: (model) => invoke('ollama_ready', { model }),
  testOllama: (host, statusOnly = false) => invoke('test_ollama', { host, statusOnly }),
  installSkill: () => invoke('install_skill'),
  decideRun: (d) => invoke('decide_run', { d }),
  undoAccept: () => invoke('undo_accept'),
  questions: () => invoke('get_questions'),
  answerQuestion: (id, text) => invoke('answer_question', { id, text }),
  closePane: (pane, identity) => invoke('close_pane', { pane, identity }),
  reassign: (expected, agent, mode, model, reassign) => invoke('start_run', { req: { expected, agent, mode, model, reassign } }),
  capturePane: (pane) => invoke('capture_pane', { pane }),
  takeQueueOrder: (projectId) => invoke('take_queue_order', { projectId }),
  chatHistory: (projectId) => invoke('chat_history', { projectId }),
  addHistory: (entry) => invoke('add_history', { entry }),
  /** Web server only: its release, updates and auto-update (null in the desktop app). */
  server: () => (web ? fetch('/api/_server', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)) : Promise.resolve(null)),
  serverInstall: (id) => serverPost('install', { id }),
  serverRestart: () => serverPost('restart', {}),
  serverAuto: (on) => serverPost('auto', { on }),
};

async function serverPost(what, body) {
  const res = await fetch(`/api/_server/${what}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw j?.error ?? `HTTP ${res.status}`;
  return j;
}
