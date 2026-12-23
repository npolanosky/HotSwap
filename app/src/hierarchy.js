// D85. The scheduler hierarchy: for each task tier, and for admin work (Commit all, Deploy),
// levels of agents, best first. The router balances agents within a level by quota and pace;
// it moves to a later level only when nothing on an earlier one can start. Local Ollama
// comes first for light work so it keeps running when the cloud windows are spent.
export const AGENTS = ['ollama', 'claude', 'codex', 'subq'];
export const AGENT_LABELS = { ollama: 'Ollama', claude: 'Claude', codex: 'Codex', subq: 'SubQ' };
export const SUBQ_MODEL = 'subq-savant-latest';
export const ROWS = [
  ['tiny', 'Tiny tasks'], ['simple', 'Simple tasks'], ['medium', 'Medium tasks'],
  ['high', 'High tasks'], ['expert', 'Expert tasks'], ['admin', 'Commit all / Deploy'],
];
const LOCAL_FIRST = [['ollama'], ['claude', 'codex']];
export const DEFAULTS = {
  tiny: LOCAL_FIRST, simple: LOCAL_FIRST,
  medium: [['claude', 'codex']], high: [['claude', 'codex']], expert: [['claude', 'codex']],
  admin: LOCAL_FIRST,
};
export const MAX_LEVELS = 3;

// The saved row, cleaned up (known agents, once each, no empty levels), else the default.
export function levels(hierarchy, row) {
  const seen = new Set();
  const saved = (Array.isArray(hierarchy?.[row]) ? hierarchy[row] : [])
    .map(l => (Array.isArray(l) ? l : []).filter(a => AGENTS.includes(a) && !seen.has(a) && seen.add(a)))
    .filter(l => l.length);
  return saved.length ? saved : DEFAULTS[row] ?? LOCAL_FIRST;
}

// Level index of an agent in a row, or -1 when the row leaves it out.
export const rank = (rowLevels, agent) => rowLevels.findIndex(l => l.includes(agent));

// The editor works on agent → level number (1-based, 0 = off); turn that back into levels.
export function fromGrid(grid) {
  const out = Array.from({ length: MAX_LEVELS }, () => []);
  for (const a of AGENTS) if (grid[a] >= 1 && grid[a] <= MAX_LEVELS) out[grid[a] - 1].push(a);
  return out.filter(l => l.length);
}

export const describe = rowLevels => rowLevels.map(l => l.map(a => AGENT_LABELS[a]).join(' + ')).join(' → ');

// A local chat model fit for light work: the owner's Ollama default if it's online, else Qwen,
// else the largest small model. Embedding, vision and cloud-proxied models don't count.
export function localModel(models, preferred) {
  const ids = (models ?? []).map(m => m.id).filter(id => !/embed|rerank|vision|:cloud|-cloud/i.test(id));
  if (preferred && ids.includes(preferred)) return preferred;
  const size = id => Number(id.match(/[:-](\d+(?:\.\d+)?)b\b/i)?.[1]) || 0;
  return ids.find(id => /(?:^|\/)qwen/i.test(id)) ?? [...ids].sort((a, b) => size(b) - size(a))[0] ?? null;
}

// Who runs an admin task: the first level with a usable agent. Ollama counts only when its
// server answers with a model, so an offline server falls through to the cloud. Within a
// level, `prefer` (the project's or the board's agent) goes first.
export function adminPick(hierarchy, { available, models, ollamaModel }, prefer) {
  for (const level of levels(hierarchy, 'admin')) {
    const order = level.includes(prefer) ? [prefer, ...level.filter(a => a !== prefer)] : level;
    for (const agent of order) {
      if (!available.has(agent)) continue;
      if (agent !== 'ollama') return { agent, model: '' };
      const model = localModel(models?.ollama, ollamaModel);
      if (model) return { agent, model, local: true };
    }
  }
  return null;
}

// Check inference before launching a side task. Never retry a deploy after it has started.
export async function readyAdmin(hierarchy, inventory, prefer, probe) {
  const first = adminPick(hierarchy, inventory, prefer);
  if (!first?.local) return first;
  if (await probe(first.model)) return first;
  const available = new Set(inventory.available);
  available.delete('ollama');
  const fallback = adminPick(hierarchy, { ...inventory, available }, prefer);
  return fallback && { ...fallback, localFailed: true };
}

// Settings › Agents › Routing: one row per tier, a level picker per agent.
export function hierarchyHtml(hierarchy, esc) {
  const opts = n => `<option value="0" ${n ? '' : 'selected'}>off</option>` +
    Array.from({ length: MAX_LEVELS }, (_, i) => `<option value="${i + 1}" ${n === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('');
  const custom = ROWS.some(([row]) => hierarchy?.[row]);
  return `<table class="set-table hierarchy"><thead><tr><th></th>${AGENTS.map(a => `<th>${AGENT_LABELS[a]}</th>`).join('')}<th>Order</th></tr></thead><tbody>
    ${ROWS.map(([row, label]) => {
      const lv = levels(hierarchy, row);
      return `<tr data-hrow="${row}"><td>${esc(label)}</td>${AGENTS.map(a => `<td><select class="small" data-hagent="${a}" aria-label="${esc(label)}: ${AGENT_LABELS[a]} level">${opts(rank(lv, a) + 1)}</select></td>`).join('')}
        <td class="small dim">${esc(describe(lv))}${hierarchy?.[row] ? '' : ' <i>(default)</i>'}</td></tr>`;
    }).join('')}</tbody></table>
    <div class="row"><button class="small" id="hierarchyReset" ${custom ? '' : 'disabled'}>Defaults</button></div>`;
}

// Read a row back from its pickers. An empty row means "use the default".
export function readRow(tr) {
  const grid = Object.fromEntries([...tr.querySelectorAll('[data-hagent]')].map(s => [s.dataset.hagent, Number(s.value)]));
  return fromGrid(grid);
}

export function deploySessionFor(record, sessions) {
  return record?.pane && sessions.find(s => s.pane?.id === record.pane &&
    (!record.sessionId || record.sessionId === s.session_id));
}

// A handoff can land before the agent exits its turn. A question keeps an idle pane available.
// Older clients saved just the start time. Keep their launch grace as well.
export function deployActive(record, sessions, now, history = [], questions = []) {
  if (record.item && history.some(h => h.item_id === record.item)) return false;
  if (now - (record.at ?? record) < 90000) return true;
  const s = deploySessionFor(record, sessions);
  return !!s && (['busy', 'blocked'].includes(s.status) || s.subagents?.running > 0 ||
    (s.status === 'idle' && !!record.item && questions.some(q => q.item_id === record.item)));
}

export function updateDeploy(entry, sessions, now, history, questions) {
  const { run, finished } = entry;
  if (!run) return entry;
  const session = deploySessionFor(run, sessions);
  if (!deployActive(run, sessions, now, history, questions)) {
    const id = run.sessionId ?? session?.session_id;
    return { run: null, finished: id ? [...finished, id] : finished };
  }
  if (session && !run.sessionId) return { run: { ...run, sessionId: session.session_id }, finished };
  return entry;
}
