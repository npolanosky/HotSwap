import { levels, rank, AGENTS, SUBQ_MODEL } from './hierarchy.js';

// D62, D108. Local classification keeps the queue private and works without a spare provider.
// Scores signals instead of taking the first keyword hit: what kind of work (words), how wide
// (files, "all/every", step lists, length), and how it went before (sent back). "scheduler"
// only counts as a hint, since half this project's items mention it.
export const tiers = ['tiny', 'simple', 'medium', 'high', 'expert'];
const count = (text, re) => (text.match(re) ?? []).length;
export function classify(ref, pref) {
  const text = [ref.label, pref?.detail, ref.feedback].filter(Boolean).join('\n');
  const n = text.length;
  const expert = count(text, /\b(adversarial|distributed|redesign|re-?architect|architecture|cross[- ]service|formal proof|zero downtime)\b/gi);
  const heavy = count(text, /\b(auth(?:entication|orization)?|security|migrations?|concurrency|race conditions?|deadlocks?|encryption|refactor(?:ing)?|database|performance|protocol|rollback|schema|rewrite)\b/gi);
  const work = count(text, /\b(implement|debug|integrate|build|investigate|feature|api|tests?|fix bug|scheduler|estimat\w*|add|support)\b/gi);
  const light = count(text, /\b(rename|docs?|readme|documentation|label|comment|color|css|copy|padding|text|typos?|spelling|punctuation|whitespace|capitalize)\b/gi);
  const files = new Set(text.match(/[\w./-]+\.(?:rs|js|ts|css|html|md|py|toml|json|sh)\b/g) ?? []).size;
  const steps = count(text, /^\s*(?:[-*]|\d+[.)])\s+\S/gm);
  const wide = count(text, /\b(all|every|each|across|throughout|everywhere|end[- ]to[- ]end|full)\b/gi);

  let tier;
  // J2: long briefs are usually detailed, not hard, so length alone moves work up only past 1500 / 5000.
  if (expert || n > 5000 || heavy >= 3) tier = 4;
  else if (heavy || n > 1500) tier = 3;
  else if (work || n > 220) tier = 2;
  else tier = light ? 1 : 2;
  // Breadth moves work up one tier; a light job that touches many files isn't light.
  if (tier < 4 && (files >= 3 || steps >= 4 || wide >= 2 || (tier < 2 && files >= 2))) tier++;
  // Typo-class jobs drop to tiny; "just/small/minor" talks a tier down.
  if (tier <= 1 && light && !work && n < 120 && /\b(typos?|spelling|punctuation|whitespace|capitalize)\b/i.test(text)) tier = 0;
  else if (tier >= 2 && tier < 4 && n < 200 && /\b(simple|small|quick|minor|trivial|tiny)\b/i.test(text) && !heavy) tier--;
  // A run that came back because it failed was harder than it looked; a wording or polish
  // note (J2) doesn't need a pricier model.
  if (ref.feedback && tier < 4 && /\b(fail\w*|broke\w*|miss\w*|wrong|incorrect|still|regress\w*|errors?|bugs?|crash\w*|not work\w*|doesn't|didn't|isn't)\b/i.test(ref.feedback)) tier++;
  return tier;
}

// Relative costs in percentage points of a five-hour window. Reserve more for
// long runs. Weekly budgets cover more work but can independently veto a start.
const cost = [0.5, 1, 3, 8, 15];
// The snapshot can cross a reset during dispatch. Both windows must clear.
function providerHold(agent, ctx) {
  return ctx.limits.holds.reduce((last, h) =>
    h.agent === agent && h.until > ctx.now && (!last || h.until > last.until) ? h : last, null);
}

function pressure(agent, tier, ctx) {
  if (agent === 'ollama') return 0;
  const { limits, usage, now } = ctx;
  const guard = limits.guard;
  const cap = guard.enabled && !(guard.resume_until > now) ? guard.threshold : 100;
  const u = usage?.[agent];
  let risk = 0, known = 0;
  for (const key of ['five_hour', 'seven_day']) {
    const w = u?.[key];
    if (!(w?.resets_at > now && Number.isFinite(w.used_percentage) && w.used_percentage >= 0)) continue;
    known++;
    const pace = u.pace?.[key];
    const hours = Math.min((w.resets_at - now) / 3600, [0.05, 0.1, 0.3, 0.75, 1.5][tier]);
    const reserve = cost[tier] / (key === 'seven_day' ? 5 : 1);
    // H8: never start into the last couple of points before the cap: the run would be paused
    // at once and sit open for the whole reset window.
    const margin = key === 'seven_day' ? 0.5 : 2;
    const expected = w.used_percentage + Math.max(reserve, margin, (pace?.rate_per_hour ?? 0) * hours);
    if (expected >= cap) return Infinity;
    risk = Math.max(risk, expected / 5 + Math.max(0, (pace?.projected ?? 0) - cap) / 2);
  }
  return risk + (known === 0 ? 35 : known === 1 ? 8 : 0) + (u && now - u.updated_at > 900 ? 15 : 0);
}

// D102. Agents at once, across projects: the owner's cap, else a default that keeps
// the machine and the providers' windows from being swamped by a long queue.
export const DEFAULT_MAX_ACTIVE = 4;
export function full(ctx, agent) {
  const max = ctx.maxActive > 0 ? ctx.maxActive : DEFAULT_MAX_ACTIVE;
  const paused = [...(ctx.pausedRuns?.values() ?? [])].filter(a => a === agent).length;
  return (ctx.running?.size ?? 0) + paused >= max;
}

// D102. Another run on a provider adds roughly its share of the current burn rate.
// Allow it only if the window still lasts until its reset at that rate. The first
// run on a provider always may start (pressure() still vetoes a near-full window),
// so throttling limits concurrency without stalling work. Tiny tasks barely count.
function paced(agent, tier, ctx) {
  if (agent === 'ollama' || tier < 1) return true;
  const n = [...(ctx.running?.values() ?? [])].filter(a => a === agent).length;
  if (!n) return true;
  const { usage, limits, now } = ctx;
  const guard = limits.guard;
  const cap = guard.enabled && !(guard.resume_until > now) ? guard.threshold : 100;
  for (const key of ['five_hour', 'seven_day']) {
    const w = usage?.[agent]?.[key], pace = usage?.[agent]?.pace?.[key];
    if (!(w?.resets_at > now && pace?.rate_per_hour >= 0 && Number.isFinite(w.used_percentage))) continue;
    const hours = (w.resets_at - now) / 3600;
    if (w.used_percentage + pace.rate_per_hour * (n + 1) / n * hours >= cap) return false;
  }
  return true;
}

function equivalents(agent, models, tier) {
  const ids = models.map(m => m.id);
  if (agent === 'ollama') {
    // Past simple work, Ollama runs only where the hierarchy puts it, and then on Qwen.
    const chat = ids.filter(id => !/embed|rerank|vision|:cloud|-cloud/i.test(id));
    const qwen = chat.filter(id => /(?:^|\/)qwen[-_.]?4(?:[.:_-]|$)/i.test(id));
    if (qwen.length || tier) return qwen;
    const size = id => Number(id.match(/[:-](\d+(?:\.\d+)?)b\b/i)?.[1]);
    return chat.filter(id => /^(qwen|llama|gemma|phi|deepseek|mistral)/i.test(id) && size(id) <= 14)
      .sort((a, b) => size(b) - size(a));
  }
  if (agent === 'subq') return ids;
  if (agent === 'claude') {
    return [['haiku'], ['haiku'], ['sonnet', 'haiku'], ['opus'], ['claude-fable-5-2', 'opus']][tier].filter(id => ids.includes(id));
  }
  const small = ids.filter(id => /mini|nano|spark/i.test(id));
  const large = ids.filter(id => !small.includes(id) && /gpt|codex|astra|^o[134]/i.test(id));
  const top = large.filter(id => /astra|6[.-]3/i.test(id));
  const regular = large.filter(id => !top.includes(id));
  return tier < 3 ? [...small, ...regular, ...top] : tier === 3 ? [...regular, ...top] : [...top, ...regular];
}

// Resolve defaults within the selected provider. An agent-only card must never
// inherit a different provider's model or permissions.
export function selection(pref, project, settings, fallback) {
  const agent = pref?.agent || project?.agent || fallback;
  const projectModel = !project?.agent || project.agent === agent ? project?.model : null;
  const model = pref?.model || projectModel || settings.agent_models?.[agent] || (agent === 'subq' ? SUBQ_MODEL : '');
  return { agent, model, mode: settings.agent_modes?.[agent] || 'default',
    pinned: !!(pref?.agent || pref?.model || project?.agent || projectModel) };
}

function occupiedModel(ctx, agent, model) {
  if (!ctx.busy.has(agent)) return false;
  const models = ctx.runningModels?.get(agent);
  return !model || !models || models.has('') || models.has(model);
}

export function assigned(pref, project, settings, fallback, ctx) {
  const pick = selection(pref, project, settings, fallback);
  const { agent, model } = pick;
  if (full(ctx, agent)) return { full: true };
  if (!ctx.available.has(agent) ||
      occupiedModel(ctx, agent, model) || ctx.failed.has(agent + '/' + model)) return {};
  const hold = providerHold(agent, ctx);
  if (hold) return { hold };
  if (ctx.pausedRuns?.size && !Number.isFinite(pressure(agent, 0, ctx))) return {};
  if (agent === 'ollama' && !ctx.models.ollama.some(m => !model || m.id === model)) return {};
  return pick;
}

function modelChoices(agent, models, tier, pin, cardModel, exclusions) {
  const excluded = exclusions?.[agent] ?? [];
  const fixed = pin?.model;
  if (fixed) {
    if (fixed !== cardModel && excluded.includes(fixed)) return [];
    // An explicit cloud ID can be newer than the picker. Local models must be online.
    return (agent !== 'ollama' && pin.agent) || models.some(m => m.id === fixed) ? [fixed] : [];
  }
  if (agent === 'codex' && !models.length && !excluded.length) return [''];
  return equivalents(agent, models.filter(m => !excluded.includes(m.id)), tier);
}

export function route(ref, pref, project, ctx) {
  const tier = classify(ref, pref);
  if (full(ctx)) return { tier: tiers[tier], pinned: (pref?.agent || pref?.model ? pref : project)?.agent || null, full: true };
  const pin = pref?.agent || pref?.model ? pref : project;
  const choices = [];
  let atCap = false, hold = null;
  // D85: the owner's hierarchy for this tier. A pinned agent is used wherever it sits.
  const row = levels(ctx.hierarchy, tiers[tier]);
  for (const agent of AGENTS) {
    if (pin?.agent && pin.agent !== agent) continue;
    const level = pin?.agent ? 0 : rank(row, agent);
    if (level < 0) continue;
    if (!ctx.available.has(agent)) continue;
    const configuredSubq = agent === 'subq' && !pin?.model && ctx.agentModels?.subq;
    const modelPin = configuredSubq ? { agent, model: configuredSubq } : pin;
    const ids = modelChoices(agent, ctx.models[agent] ?? [], tier, modelPin, pref?.model, ctx.excludedAutoModels)
      .filter(id => !ctx.failed.has(agent + '/' + id));
    // H10: a finished session of this project launched with one of these models can take the
    // task warm (it knows the project already). It competes beside the tier's first choice, so a
    // warm but weaker model never pushes the agent's best one out of the running.
    const warmIds = new Set((ctx.warm?.get(ref.project_id) ?? []).filter(w => w.agent === agent).map(w => w.model));
    const models = [...new Set([ids[0], ids.find(id => warmIds.has(id))])].filter(id => id !== undefined);
    for (const model of models) {
      const warm = warmIds.has(model);
      // A warm hand-over is checked like a pinned model: it adds no session, only its own work.
      if (occupiedModel(ctx, agent, modelPin?.model ?? (warm ? model : undefined))) continue;
      const blocked = providerHold(agent, ctx);
      if (blocked) {
        if (!hold || blocked.until < hold.until) hold = blocked;
        continue;
      }
      let score = pressure(agent, tier, ctx) + (paced(agent, tier, ctx) ? 0 : Infinity);
      // D102: keep a project's run of tasks on the provider that did its last one (a warm
      // session already says so).
      if (warm) score -= 10;
      else if (ctx.affinity?.get(ref.project_id) === agent) score -= 5;
      if (tier === 4 && !/fable|astra|6[.-]3/i.test(model)) score += 25;
      if (agent !== 'ollama' && tier < 2) score += 50;
      if (!Number.isFinite(score)) continue;
      if (full(ctx, agent)) atCap = true;
      else choices.push({ agent, model, score, level, warm });
    }
  }
  // An earlier level wins whenever one of its agents can start; quota balances within it.
  const best = choices.sort((a, b) => a.level - b.level || a.score - b.score)[0];
  if (best) delete best.level;
  if (best && !best.warm) delete best.warm;
  return { tier: tiers[tier], ...best, ...(!best && atCap ? { full: true } : !best && hold ? { hold } : {}), pinned: pin?.agent || pin?.model || null };
}

// H10: per project, the agent/model of each finished session the backend says could take a task
// (`session.warm`, its launch record), when it was launched with the agent's current mode.
export function warmSessions(sessions, modes = {}, paused = []) {
  const warm = new Map();
  for (const s of sessions) {
    const w = s.warm;
    if (!w || paused.some(p => p.session_id === s.session_id) || w.mode !== (modes[w.agent] ?? 'default')) continue;
    if (!warm.has(w.project_id)) warm.set(w.project_id, []);
    warm.get(w.project_id).push({ agent: w.agent, model: w.model ?? '' });
  }
  return warm;
}

// One launch per poll. A cold start reserves the provider until its session
// appears. An idle pane can be awaiting input, so require a handoff to reuse a project.
// H1: `skip` ({ id, name }) leaves one project's runs and sessions out, to plan the pick it
// gets once its current work ends.
export function capacity(snapshot, sessions, limits, now, skip = null) {
  const { active, also } = snapshot;
  const runs = [active, ...also].map(a => skip && a?.project_id === skip.id ? null : a);
  const busy = new Set(), occupied = new Set(), names = new Set(), runningModels = new Map();
  // D102: working agents by pane (or run), so a run and its session count once.
  const running = new Map(), pausedRuns = new Map();
  const pausedIds = new Set(limits.paused.map(p => p.session_id));
  const reserve = (agent, model, key, paused = false) => {
    if (key) (paused ? pausedRuns : running).set(key, agent);
    busy.add(agent);
    if (!runningModels.has(agent)) runningModels.set(agent, new Set());
    runningModels.get(agent).add(model || '');
  };
  for (const s of sessions) {
    const paused = pausedIds.has(s.session_id);
    if (!paused && !['busy', 'blocked'].includes(s.status)) continue;
    if (skip && (s.project === skip.name || s.working_in === skip.name)) continue;
    const owner = runs.find(a => a?.run?.pane && a.run.pane === s.pane?.id);
    reserve(owner?.run.agent ?? (s.model_provider ?? (s.ollama ? 'ollama' : s.agent)), owner?.run.model, s.pane?.id ?? s.session_id, paused);
    if (paused) continue;
    names.add(s.project);
    names.add(s.working_in);
  }
  for (const [index, a] of runs.entries()) {
    if (!a?.run) continue;
    const s = a.run.pane && sessions.find(s => s.pane?.id === a.run.pane);
    const since = a.run.sent_back_at ?? a.run.started_at;
    if (s && pausedIds.has(s.session_id)) continue;
    if (['busy', 'blocked'].includes(s?.status) ||
        (!snapshot.handed_off.includes(index) && now - Date.parse(since) < 60000)) {
      occupied.add(a.project_id);
      reserve(a.run.agent, a.run.model, a.run.pane ?? 'run:' + index);
    } else if (!snapshot.handed_off.includes(index) && !(s?.status === "idle" && !s.needs && snapshot.stalled?.includes(index))) {
      occupied.add(a.project_id);
    }
  }
  return { busy, occupied, names, runningModels, running, pausedRuns };
}

// J3: a project with "Max agents at once" above one may run unassigned tasks side by side.
// Counts the project's unfinished runs plus working sessions no run owns; start_run enforces the cap too.
export function projectHasRoom(snapshot, sessions, card) {
  const max = card?.settings?.max_agents;
  if (!(max > 1)) return false;
  const runs = [snapshot.active, ...snapshot.also].filter((a, i) => a?.run && a.project_id === card.id && !snapshot.handed_off.includes(i));
  const panes = new Set(runs.map(a => a.run.pane).filter(Boolean));
  const loose = sessions.filter(s => ['busy', 'blocked'].includes(s.status) && (s.project === card.name || s.working_in === card.name) && !panes.has(s.pane?.id));
  return runs.length + loose.length < max;
}

// H19: queued items the orderer put in one parallel group (`par`) can run as a Squad: one lead,
// a worker and worktree each, merged for review. Only where the project allows several agents
// at once and nothing of it is running. Returns the group's refs in queue order, or null.
export function squadBatch(queue, card, { busy = false } = {}) {
  if (!card || busy || !(card.settings?.max_agents > 1)) return null;
  const mine = queue.filter(r => r.project_id === card.id && !r.run && !r.squad);
  const first = mine.find(r => r.par && r.item_id);
  if (!first) return null;
  // Anything ahead of the group that is not in it keeps its place: the group waits its turn.
  if (mine[0].par !== first.par) return null;
  const group = mine.filter(r => r.par === first.par);
  return group.length > 1 && group.every(r => r.item_id) ? group : null;
}

// H1: why a queued task waits, naming what it waits behind. `ahead` = earlier queued tasks of
// its project; `runs` = the console's runs; `sessions` = working sessions in the project.
export function waitReason(ref, { card, squad, question, retryMs, runs = [], sessions = [], ahead = [] }) {
  if (!card) return { hold: 'Project not on the board', text: 'project not on the board' };
  if (squad) return { hold: 'Squad task', text: 'squad task · start it from the active slot' };
  if (question) return { hold: 'Question waiting for you', text: 'waits for your answer to its question' };
  if (retryMs != null) return { hold: 'Retry delay', text: `retry in ${Math.max(1, Math.ceil(retryMs / 1000))} s` };
  const run = runs.find(a => a?.run && a.project_id === ref.project_id);
  const s = sessions[0];
  // The queue column is narrow: item ids in the line, labels in `long` (the tooltip).
  const tag = (r) => r.item_id || r.label;
  const by = run ? ` (${run.run.agent}${run.run.model ? ' / ' + run.run.model : ''})` : '';
  const what = (name) => run ? name(run) + by
    : s ? `a ${s.agent} session${s.status === 'blocked' ? ' waiting for you' : ''}` : 'the project to free up';
  const then = (name) => ahead.length ? `, then ${ahead.length > 2 ? ahead.length + ' queued' : ahead.map(name).join(', ')}` : '';
  return { hold: `${card.name} busy`, text: `after ${what(tag)}${then(tag)}`, long: `after ${what(r => r.label)}${then(r => r.label)}` };
}

// Preview never samples load or writes preferences. It follows title/detail edits.
export function preview(ref, pref, project, models, hierarchy, excludedAutoModels) {
  const tier = classify(ref, pref);
  const pin = pref?.agent || pref?.model ? pref : project;
  const agents = pin?.agent ? [pin.agent] : levels(hierarchy, tiers[tier]).flat();
  const model = agents.map(a => modelChoices(a, models[a] ?? [], tier, pin, pref?.model, excludedAutoModels)[0]).find(Boolean);
  return [tiers[tier], model || pin?.agent].filter(Boolean).join(' · ');
}
