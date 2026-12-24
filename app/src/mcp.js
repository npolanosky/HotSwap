// Settings › MCP: global setup, connection tests, provider copying, and project toggles.
// The overview returns only the names of configured environment variables and headers.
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
  const test = p.can_test ? ` <button class="small" data-mcp-test="${esc(s.name)}" data-provider="${key}" title="Test connection in a temporary configuration">Test</button>` : '';
  return `${chip(kind, esc(text), p.detail ?? '')}${signIn}${test}${remove}`;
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
  const canAdd = PROVIDERS.some(([key]) => prov(key)?.installed);
  return sec('sec-mcp', 'MCP servers', `
    ${check(`${canAdd ? `<button class="small primary" id="mcpAdd" ${busy ? 'disabled' : ''}>Add server</button>` : ''}
      <button class="small" id="mcpCheck" ${busy ? 'disabled' : ''}>${busy === 'check' ? 'Checking…' : 'Check sign-in'}</button>
      ${missing > 1 ? `<button class="small" id="mcpSync" ${busy ? 'disabled' : ''}>Add every server everywhere it's missing (${missing})</button>` : ''}`,
      'Checking starts or connects to each server (several seconds).')}
    ${wide(st.servers.length ? `<table class="set-table mcp"><thead><tr><th>Server</th><th>Runs</th>${PROVIDERS.map(([, l]) => `<th>${l}</th>`).join('')}<th></th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="dim small">No global MCP servers yet.</div>')}`,
    { lead: `Manage user-wide servers for Claude Code and Codex. <b>Add server</b> creates a new entry. <b>Add</b> in a provider column copies an existing entry.${more('moreMcp', "Claude's claude.ai connectors and plugin servers appear after a check. A Claude bearer header becomes Codex's token env var and back. Tests use an isolated configuration and can start local programs or contact remote servers. Existing OAuth sessions are unavailable during an isolated test.")}` })
    + sec('sec-mcpfiles', 'Where they live', `<dl class="info">${st.providers.map((p) => `<dt>${esc(PROVIDERS.find(([k]) => k === p.key)?.[1] ?? 'Ollama (built in)')}</dt><dd>${p.note ? esc(p.note) : p.installed ? `<code>${esc(p.config)}</code>` : 'not installed'}</dd>`).join('')}</dl>
    <div class="set-help">Per project: right-click a project › Project settings › MCP servers turns them off for runs there (Claude also honours it when you run it yourself there).</div>`);
}

function testLabel(status) {
  switch (status) {
    case 'connected': return 'Connected';
    case 'needs_auth': return 'Needs authentication. Check your credentials or sign in from Settings after saving.';
    case 'failed': return 'Connection failed. Check the server address or command and credentials.';
    default: return 'Could not verify the connection. Check that the provider CLI is up to date.';
  }
}

function settingsPairs(text, label) {
  const pairs = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const equals = line.indexOf('=');
    if (equals < 1) throw new Error(`Use NAME=value on each line for ${label}.`);
    const name = line.slice(0, equals).trim();
    if (!name || pairs.has(name)) throw new Error(`Use distinct names for ${label}.`);
    pairs.set(name, line.slice(equals + 1));
  }
  return Object.fromEntries(pairs);
}

export function mcpDraft(data) {
  const transport = data.get('transport');
  if (transport === 'stdio') {
    const lines = data.get('args').split('\n');
    while (lines.at(-1) === '') lines.pop();
    return {
      type: 'stdio', command: data.get('command').trim(), args: lines,
      env: settingsPairs(data.get('env'), 'environment variables'),
      cwd: data.get('cwd')?.trim() || null,
    };
  }
  return {
    type: 'remote', transport, url: data.get('url').trim(),
    headers: settingsPairs(data.get('headers'), 'headers'),
    bearer_env: data.get('bearer')?.trim() || null,
  };
}

function openMcpSetup(providers, saved) {
  const installed = PROVIDERS.filter(([key]) => providers.some((p) => p.key === key && p.installed));
  const dlg = document.createElement('dialog');
  dlg.className = 'prefdlg';
  dlg.setAttribute('aria-labelledby', 'mcpSetupTitle');
  dlg.innerHTML = `<h3 id="mcpSetupTitle">Add a global MCP server</h3>
    <form autocomplete="off">
      <fieldset style="border:0;padding:0;margin:0;min-width:0">
        <label>Server name <input type="text" name="serverName" maxlength="128" required pattern="[A-Za-z0-9_\\-]+" placeholder="my-server" autofocus></label>
        <div class="row">
          <label>Transport <select name="transport">
            <option value="stdio">Local command (stdio)</option>
            <option value="http">Streamable HTTP</option>
            <option value="sse">Legacy HTTP + SSE</option>
            <option value="ws">WebSocket</option>
          </select></label>
          <label>Add to <select name="provider">
            ${installed.map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}
            ${installed.length > 1 ? '<option value="both" selected>Both providers</option>' : ''}
          </select></label>
        </div>
        <div data-stdio>
          <label>Executable <input type="text" name="command" placeholder="npx" required></label>
          <label>Arguments <textarea name="args" rows="3" placeholder="One argument per line"></textarea></label>
          <div data-cwd><label>Working directory <input type="text" name="cwd" placeholder="/absolute/path"></label></div>
          <label>Environment variables <textarea name="env" rows="2" spellcheck="false" placeholder="NAME=value"></textarea></label>
          <div class="dim small">Use one NAME=value per line. Use NAME=\${NAME} to inherit a variable from the Hot Swap host.</div>
        </div>
        <div data-remote hidden>
          <label>Server URL <input type="text" name="url" spellcheck="false" placeholder="https://example.com/mcp" required disabled></label>
          <label>HTTP headers <textarea name="headers" rows="2" spellcheck="false" placeholder="X-Header=value"></textarea></label>
          <div class="dim small">Use one NAME=value per line. Use \${NAME} as a value to read it from the Hot Swap host.</div>
          <label>Bearer token environment variable <input type="text" name="bearer" spellcheck="false" placeholder="MCP_TOKEN"></label>
        </div>
        <p class="dim small">Testing starts the command or connects to the URL from the Hot Swap host in a temporary configuration. Saved OAuth credentials are unavailable during a test.</p>
        <div class="row">
          <button type="submit" class="primary" value="save">Save server</button>
          <button type="submit" value="test">Test connection</button>
          <button type="button" data-close>Cancel</button>
        </div>
      </fieldset>
      <div role="status" aria-live="polite"></div>
    </form>`;
  const form = dlg.querySelector('form');
  const fields = form.elements;
  const status = dlg.querySelector('[role="status"]');
  const updates = new Map();
  let busy = false;
  const updateFields = () => {
    const stdio = fields.transport.value === 'stdio';
    const claudeOnly = ['sse', 'ws'].includes(fields.transport.value);
    for (const option of fields.provider.options) {
      option.disabled = claudeOnly && option.value !== 'claude';
    }
    if (fields.provider.selectedOptions[0]?.disabled) fields.provider.value = 'claude';
    dlg.querySelector('[data-stdio]').hidden = !stdio;
    dlg.querySelector('[data-remote]').hidden = stdio;
    fields.command.disabled = !stdio;
    fields.url.disabled = stdio;
    fields.url.placeholder = fields.transport.value === 'ws' ? 'wss://example.com/mcp' : 'https://example.com/mcp';
    fields.cwd.disabled = !stdio || fields.provider.value !== 'codex';
    dlg.querySelector('[data-cwd]').hidden = fields.cwd.disabled;
    for (const button of form.querySelectorAll('button[type="submit"]')) button.disabled = !fields.provider.value;
    status.textContent = fields.provider.value ? '' : 'This transport requires Claude Code.';
  };
  for (const option of fields.transport.options) {
    option.disabled = ['sse', 'ws'].includes(option.value) && !installed.some(([key]) => key === 'claude');
  }
  fields.transport.onchange = fields.provider.onchange = updateFields;
  form.oninput = () => { status.textContent = ''; };
  dlg.querySelector('[data-close]').onclick = () => dlg.close();
  dlg.onkeydown = (event) => event.stopPropagation();
  dlg.oncancel = (event) => { if (busy) event.preventDefault(); };
  dlg.onclose = () => {
    dlg.remove();
    if (updates.size) saved();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || !fields.provider.value) return;
    const name = fields.serverName.value;
    let draft;
    try { draft = mcpDraft(new FormData(form)); } catch (error) { status.textContent = error.message; return; }
    const targets = fields.provider.value === 'both' ? installed : installed.filter(([key]) => key === fields.provider.value);
    const test = event.submitter?.value === 'test';
    busy = true;
    form.querySelector('fieldset').disabled = true;
    const results = [];
    let failed = false;
    for (const [key, label] of targets) {
      status.textContent = [...results, `${test ? 'Testing' : 'Saving to'} ${label}…`].join(' ');
      try {
        if (test) {
          results.push(`${label}: ${testLabel(await api.mcpTest(name, key, draft))}`);
        } else {
          if (updates.get(key) !== name) await api.mcpAdd(name, key, draft);
          updates.set(key, name);
          results.push(`${label}: saved.`);
        }
      } catch (error) {
        failed = true;
        results.push(`${label}: ${error}`);
      }
    }
    busy = false;
    form.querySelector('fieldset').disabled = false;
    status.textContent = results.join(' ');
    if (!test && !failed) dlg.close();
    if (!test && failed && [...updates.values()].includes(name)) {
      // Keep a partial save visible and retry only the provider that failed.
      status.textContent += ' Retrying keeps the entry that was already saved.';
      fields.serverName.readOnly = true;
      dlg.querySelector('[data-close]').textContent = 'Close';
    }
  };
  updateFields();
  document.body.append(dlg);
  dlg.showModal();
}

/** Wire the tab. `set(st, busy)` stores and re-renders; `showPane` is pane.js's viewer. */
export function wireMcpSettings(el, { get, set, toast, guard, showPane }) {
  const reload = async (check = false) => {
    set(get(), check ? 'check' : 'work');
    try { set(await api.mcpOverview(check), null); } catch (e) { set(get(), null); toast(String(e)); }
  };
  el.querySelector('#mcpAdd')?.addEventListener('click', () => openMcpSetup(get().providers, () => reload()));
  el.querySelectorAll('[data-mcp-test]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      b.textContent = 'Testing…';
      const { mcpTest: name, provider } = b.dataset;
      try { toast(`${name}: ${testLabel(await api.mcpTest(name, provider))}`); } catch (error) { toast(String(error)); }
      finally { b.disabled = false; b.textContent = 'Test'; }
    };
  });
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
