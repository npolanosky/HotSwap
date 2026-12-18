import { levels, rank, AGENTS } from './hierarchy.js';

// D62. Local classification keeps the queue private and works without a spare provider.
export const tiers = ['tiny', 'simple', 'medium', 'high', 'expert'];
export function classify(ref, pref) {
  const text = [ref.label, pref?.detail, ref.feedback].filter(Boolean).join('\n');
  if (/\b(adversarial|distributed|redesign|architecture|cross[- ]service|formal proof|zero downtime)\b/i.test(text) || text.length > 3000) return 4;
  if (/\b(auth(?:entication|orization)?|security|migration|concurrency|race condition|deadlock|encryption|refactor|database|performance|protocol|scheduler|rollback)\b/i.test(text) || text.length > 800) return 3;
  if (text.length > 220 || /\b(implement|debug|integrate|build|investigate|feature|api|tests?|fix bug)\b/i.test(text)) return 2;
  if (/\b(typos?|spelling|punctuation|whitespace|capitalize)\b/i.test(text) && text.length < 120) return 0;
  return /\b(rename|docs?|readme|documentation|label|comment|color|css|copy|padding|text)\b/i.test(text) ? 1 : 2;
}

// Relative costs in percentage points of a five-hour window. Reserve more for
// long runs. Weekly budgets cover more work but can independently veto a start.
const cost = [0.5, 1, 3, 8, 15];
function pressure(agent, tier, ctx) {
  if (agent === 'ollama') return 0;
  const { limits, usage, now } = ctx;
  if (limits.holds.some(h => h.agent === agent)) return Infinity;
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
    const expected = w.used_percentage + Math.max(reserve, (pace?.rate_per_hour ?? 0) * hours);
    if (expected >= cap) return Infinity;
    risk = Math.max(risk, expected / 5 + Math.max(0, (pace?.projected ?? 0) - cap) / 2);
  }
  return risk + (known === 0 ? 35 : known === 1 ? 8 : 0) + (u && now - u.updated_at > 900 ? 15 : 0);
}

// D102. Agents at once, across projects: the owner's cap, else a default that keeps
// the machine and the providers' windows from being swamped by a long queue.
export const DEFAULT_MAX_ACTIVE = 4;
export function full(ctx) {
  const max = ctx.maxActive > 0 ? ctx.maxActive : DEFAULT_MAX_ACTIVE;
  return (ctx.running?.size ?? 0) >= max;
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
  const model = pref?.model || projectModel || settings.agent_models?.[agent] || '';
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
  if (full(ctx)) return { full: true };
  const { agent, model } = pick;
  if (!ctx.available.has(agent) || ctx.limits.holds.some(h => h.agent === agent) ||
      occupiedModel(ctx, agent, model) || ctx.failed.has(agent + '/' + model)) return {};
  if (agent === 'ollama' && !ctx.models.ollama.some(m => !model || m.id === model)) return {};
  return pick;
}

export function route(ref, pref, project, ctx) {
  const tier = classify(ref, pref);
  if (full(ctx)) return { tier: tiers[tier], pinned: (pref?.agent || pref?.model ? pref : project)?.agent || null, full: true };
  const pin = pref?.agent || pref?.model ? pref : project;
  const choices = [];
  // D85: the owner's hierarchy for this tier. A pinned agent is used wherever it sits.
  const row = levels(ctx.hierarchy, tiers[tier]);
  for (const agent of AGENTS) {
    if (pin?.agent && pin.agent !== agent) continue;
    const level = pin?.agent ? 0 : rank(row, agent);
    if (level < 0) continue;
    if (!ctx.available.has(agent) || occupiedModel(ctx, agent, pin?.model)) continue;
    const models = ctx.models[agent] ?? [];
    const fixed = pin?.model;
    // An explicit cloud ID can be newer than the picker. Local models must be online.
    if (fixed && (agent === 'ollama' || !pin.agent) && !models.some(m => m.id === fixed)) continue;
    const ids = fixed ? [fixed] : equivalents(agent, models, tier);
    if (!ids.length && agent === 'codex' && !models.length) ids.push('');
    const model = ids.find(id => !ctx.failed.has(agent + '/' + id));
    if (model === undefined) continue;
    let score = pressure(agent, tier, ctx) + (paced(agent, tier, ctx) ? 0 : Infinity);
    // D102: keep a project's run of tasks on the provider that did its last one.
    if (ctx.affinity?.get(ref.project_id) === agent) score -= 5;
    if (tier === 4 && !/fable|astra|6[.-]3/i.test(model)) score += 25;
    if (agent !== 'ollama' && tier < 2) score += 50;
    if (Number.isFinite(score)) choices.push({ agent, model, score, level });
  }
  // An earlier level wins whenever one of its agents can start; quota balances within it.
  const best = choices.sort((a, b) => a.level - b.level || a.score - b.score)[0];
  if (best) delete best.level;
  return { tier: tiers[tier], ...best, pinned: pin?.agent || pin?.model || null };
}

// One launch per poll. A cold start reserves the provider until its session
// appears. An idle pane can be awaiting input, so require a handoff to reuse a project.
export function capacity(snapshot, sessions, limits, now) {
  const { active, also } = snapshot;
  const runs = [active, ...also];
  const busy = new Set(), occupied = new Set(), names = new Set(), runningModels = new Map();
  // D102: working agents by pane (or run), so a run and its session count once.
  const running = new Map();
  const reserve = (agent, model, key) => {
    if (key) running.set(key, agent);
    busy.add(agent);
    if (!runningModels.has(agent)) runningModels.set(agent, new Set());
    runningModels.get(agent).add(model || '');
  };
  for (const s of sessions) {
    if (!['busy', 'blocked'].includes(s.status)) continue;
    const owner = runs.find(a => a?.run?.pane && a.run.pane === s.pane?.id);
    reserve(owner?.run.agent ?? s.agent, owner?.run.model, s.pane?.id ?? s.session_id);
    names.add(s.project);
    names.add(s.working_in);
  }
  for (const [index, a] of runs.entries()) {
    if (!a?.run) continue;
    const s = a.run.pane && sessions.find(s => s.pane?.id === a.run.pane);
    const since = a.run.sent_back_at ?? a.run.started_at;
    if (['busy', 'blocked'].includes(s?.status) || limits.paused.some(p => p.session_id === s?.session_id) ||
        (!snapshot.handed_off.includes(index) && now - Date.parse(since) < 60000)) {
      occupied.add(a.project_id);
      reserve(a.run.agent, a.run.model, a.run.pane ?? 'run:' + index);
    } else if (!snapshot.handed_off.includes(index) && !(s?.status === "idle" && !s.needs && snapshot.stalled?.includes(index))) {
      occupied.add(a.project_id);
    }
  }
  return { busy, occupied, names, runningModels, running };
}

// Preview never samples load or writes preferences. It follows title/detail edits.
export function preview(ref, pref, project, models, hierarchy) {
  const tier = classify(ref, pref);
  const pin = pref?.agent || pref?.model ? pref : project;
  const agent = pin?.agent;
  const model = pin?.model || (agent ? equivalents(agent, models[agent] ?? [], tier)[0] :
    levels(hierarchy, tiers[tier]).flat().map(a => equivalents(a, models[a] ?? [], tier)[0]).find(Boolean));
  return [tiers[tier], model || agent].filter(Boolean).join(' · ');
}
