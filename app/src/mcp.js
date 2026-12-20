// Settings › MCP (D75): every MCP server Claude Code and Codex know, side by side, with a
// button to copy one across, sign-in state, and per-project on/off (project settings dialog).
// The provider configs are edited by their own CLIs on the server; values of env vars and
// headers never reach the page, only their names.
import { api } from './api.js';
import { sec, check, wide, more, chip } from './settings-ui.js';

const PROVIDERS = [['claude', 'Claude Code'], ['codex', 'Codex']];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** What a provider's cell says about a server it has: [text, class, needs sign-in]. */
export function authLabel(p, checked) {
  if (p.disabled) return ['off', 'dim', false];
  switch (p.auth) {
    case 'ok': return ['✓ connected', 'okmark', false];
    case 'needs_auth': case 'not_logged_in': return ['needs sign-in', 'warnmark', true];
    case 'failed': return ['✗ failed', 'badmark', false];
    case 'pending': return ['awaiting approval', 'warnmark', false];
    case 'not_checked': return ['✓ set up (not checked here)', 'dim', false];
    case 'off_here': return ['✓ set up (off in that folder)', 'dim', false];
    case 'oauth': return ['✓ signed in', 'okmark', false];
    case 'bearer': return ['✓ token from env', 'okmark', false];
    case 'none': return ['✓ set up', 'okmark', false];
    default: return [checked ? '✓ set up' : '✓ set up · sign-in not checked', 'dim', false];
  }
}

/** Providers a server is missing from that it can be copied to. */
export function missingFrom(s) {
  return PROVIDERS.map(([k]) => k).filter((k) => !s[k].present && !s[k].cant_add);
}

function cell(s, key, checked) {
  const p = s[key];
  if (!p.present) {
    if (p.cant_add) return `<span class="dim small" data-tip="${esc(p.cant_add)}">— can't copy</span>`;
    return `<button class="small" data-mcp-copy="${esc(s.name)}" data-to="${key}" title="Copy this server's settings to ${key === 'claude' ? 'Claude Code (user scope)' : 'Codex'}">Add</button>`;
  }
  const [text, cls, login] = authLabel(p, checked);
  const remove = s.kind === 'connector' || s.kind === 'plugin' ? '' : ` <button class="icon small" data-mcp-rm="${esc(s.name)}" data-from="${key}" title="Remove from ${key === 'claude' ? 'Claude Code' : 'Codex'}">✕</button>`;
  const signIn = login || (p.can_login && p.auth === 'unknown') ? ` <button class="small" data-mcp-login="${esc(s.name)}" data-provider="${key}" title="Sign in, in a terminal: open the link it prints, then paste the redirect address back if asked">Sign in</button>` : '';
  const kind = { okmark: 'ok', warnmark: 'warn', badmark: 'bad' }[cls] ?? ''; // Settings shows every status as a chip
  return `${chip(kind, esc(text), p.detail ?? '')}${signIn}${remove}`;
}

export function mcpSettingsHtml(st, busy) {
  if (!st) return sec('sec-mcp', 'MCP servers', '<div class="dim small">Reading the providers\' MCP settings…</div>');
  const prov = (k) => st.providers.find((p) => p.key === k);
  const rows = st.servers.map((s) => {
    const todo = missingFrom(s);
    const env = [...s.env_keys, ...s.header_keys];
    return `<tr>
      <td><b>${esc(s.name)}</b><div class="dim small">${esc(s.kind)}${env.length ? ` · ${esc(env.join(', '))}` : ''}</div></td>
      <td class="small mcptarget" title="${esc(s.target)}">${esc(s.target)}</td>
      ${PROVIDERS.map(([k, l]) => `<td data-label="${l}">${prov(k)?.installed ? cell(s, k, st.checked) : '<span class="dim small">not installed</span>'}</td>`).join('')}
      <td>${todo.length > 1 ? `<button class="small" data-mcp-all="${esc(s.name)}">Add to all</button>` : ''}</td></tr>`;
  }).join('');
  const missing = st.servers.filter((s) => missingFrom(s).length).length;
  return sec('sec-mcp', 'MCP servers', `
    ${check(`<button class="small" id="mcpCheck" ${busy ? 'disabled' : ''}>${busy === 'check' ? 'Checking…' : 'Check sign-in'}</button>
      ${missing > 1 ? `<button class="small" id="mcpSync" ${busy ? 'disabled' : ''}>Add every server everywhere it's missing (${missing})</button>` : ''}`,
      'Checking starts or connects to each server (several seconds).')}
    ${wide(st.servers.length ? `<table class="set-table mcp"><thead><tr><th>Server</th><th>Runs</th>${PROVIDERS.map(([, l]) => `<th>${l}</th>`).join('')}<th></th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="dim small">No MCP servers yet. Add one with <code>claude mcp add</code> or <code>codex mcp add</code>, then copy it here.</div>')}`,
    { lead: `Every MCP server in Claude Code's and Codex's user settings. <b>Add</b> copies one to the other provider in its own format.${more('moreMcp', "Claude's claude.ai connectors and plugin servers appear after a check. A Claude bearer header becomes Codex's token env var and back. Values of env vars and headers stay on the server.")}` })
    + sec('sec-mcpfiles', 'Where they live', `<dl class="info">${st.providers.map((p) => `<dt>${esc(PROVIDERS.find(([k]) => k === p.key)?.[1] ?? 'Ollama (built in)')}</dt><dd>${p.note ? esc(p.note) : p.installed ? `<code>${esc(p.config)}</code>` : 'not installed'}</dd>`).join('')}</dl>
    <div class="set-help">Per project: right-click a project › Project settings › MCP servers turns them off for runs there (Claude also honours it when you run it yourself there).</div>`);
}

/** Wire the tab. `set(st, busy)` stores and re-renders; `showPane` is pane.js's viewer. */
export function wireMcpSettings(el, { get, set, toast, guard, showPane }) {
  const reload = async (check = false) => {
    set(get(), check ? 'check' : 'work');
    try { set(await api.mcpOverview(check), null); } catch (e) { set(get(), null); toast(String(e)); }
  };
  el.querySelector('#mcpCheck')?.addEventListener('click', () => reload(true));
  const copyAll = async (pairs) => {
    set(get(), 'work');
    const failed = [];
    for (const [name, to] of pairs) {
      try { await api.mcpCopy(name, to); } catch (e) { failed.push(`${name} → ${to}: ${e}`); }
    }
    if (failed.length) toast(`Not copied: ${failed.join('; ')}`); else toast(pairs.length === 1 ? 'Added' : `Added ${pairs.length}`);
    await reload(get()?.checked);
  };
  el.querySelectorAll('[data-mcp-copy]').forEach((b) => { b.onclick = () => copyAll([[b.dataset.mcpCopy, b.dataset.to]]); });
  el.querySelectorAll('[data-mcp-all]').forEach((b) => {
    b.onclick = () => { const s = get().servers.find((x) => x.name === b.dataset.mcpAll); copyAll(missingFrom(s).map((to) => [s.name, to])); };
  });
  el.querySelector('#mcpSync')?.addEventListener('click', () => {
    const pairs = get().servers.flatMap((s) => missingFrom(s).map((to) => [s.name, to]));
    if (confirm(`Copy ${pairs.length} server setting${pairs.length === 1 ? '' : 's'}?\n${pairs.map(([n, t]) => `${n} → ${t}`).join('\n')}`)) copyAll(pairs);
  });
  el.querySelectorAll('[data-mcp-rm]').forEach((b) => {
    b.onclick = async () => {
      const { mcpRm: name, from } = b.dataset;
      if (!confirm(`Remove ${name} from ${from === 'claude' ? 'Claude Code' : 'Codex'}'s user settings?`)) return;
      try { await guard(api.mcpRemove(name, from)); toast('Removed'); } catch { return; }
      reload(get()?.checked);
    };
  });
  el.querySelectorAll('[data-mcp-login]').forEach((b) => {
    b.onclick = async () => {
      const { mcpLogin: name, provider } = b.dataset;
      let pane;
      try { pane = await guard(api.mcpLogin(name, provider)); } catch { return; }
      const session = { name: `Sign in: ${name}`, agent: provider, project: 'MCP', pane: { id: pane, target: pane } };
      showPane(session, () => session);
      toast('Open the link it prints. If it asks for the redirect address, paste it into the terminal.');
    };
  });
}

// ---------- project settings dialog ----------

export function mcpProjectHtml(pm) {
  if (!pm) return '<div class="dim small" id="psMcp">Reading MCP servers…</div>';
  if (!pm.servers.length) return '<div class="dim small" id="psMcp">No MCP servers set up (Settings › MCP).</div>';
  return `<div id="psMcp" class="mcpproj">${pm.servers.map((s) => `<label class="small" title="${esc(s.scope === 'project' ? 'From this repo\'s .mcp.json' : 'User settings')}: ${esc(s.providers.join(', ') || 'none')}">
    <input type="checkbox" data-mcp-on="${esc(s.name)}" ${s.on ? 'checked' : ''}> ${esc(s.name)}${s.scope === 'project' ? ' <span class="dim">(.mcp.json)</span>' : ''} <span class="dim">${esc(s.providers.join(' · '))}</span></label>`).join('')}</div>`;
}

/** Load the project's list into `host` (the #psMcp placeholder) and save each toggle at once. */
export async function mountMcpProject(host, id, toast) {
  const draw = (pm) => {
    host.outerHTML = mcpProjectHtml(pm);
    host = document.getElementById('psMcp');
    host.querySelectorAll('[data-mcp-on]').forEach((c) => {
      c.onchange = async () => {
        c.disabled = true;
        try { draw(await api.mcpSetProject(id, c.dataset.mcpOn, c.checked)); } catch (e) { c.checked = !c.checked; c.disabled = false; toast(String(e)); }
      };
    });
  };
  try { draw(await api.mcpProject(id)); } catch (e) { host.textContent = `Couldn't read MCP servers: ${e}`; }
}
