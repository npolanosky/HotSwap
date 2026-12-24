import test from 'node:test';
import assert from 'node:assert/strict';
import { authLabel, missingFrom, mcpDraft, mcpSettingsHtml } from '../src/mcp.js';

const p = (o = {}) => ({ present: true, disabled: false, auth: 'unknown', detail: '', cant_add: null, can_login: false, ...o });
const none = (o = {}) => ({ present: false, disabled: false, auth: '', detail: '', cant_add: null, can_login: false, ...o });

test('auth labels say what to do', () => {
  assert.deepEqual(authLabel(p({ auth: 'needs_auth' })), ['needs sign-in', 'warnmark', true]);
  assert.deepEqual(authLabel(p({ auth: 'not_logged_in' }))[2], true);
  assert.equal(authLabel(p({ auth: 'ok' }))[0], '✓ connected');
  assert.equal(authLabel(p({ disabled: true, auth: 'ok' }))[0], 'off');
});
test('missingFrom skips providers it cannot be copied to', () => {
  assert.deepEqual(missingFrom({ claude: p(), codex: none() }), ['codex']);
  assert.deepEqual(missingFrom({ claude: p(), codex: none({ cant_add: 'uses SSE' }) }), []);
});
test('the table offers Add, Sign in and the reason it cannot copy', () => {
  const st = { checked: true, providers: [{ key: 'claude', installed: true, config: '/h/.claude.json' }, { key: 'codex', installed: true, config: '/h/.codex/config.toml' }, { key: 'ollama', installed: true, config: '', note: 'no MCP' }],
    servers: [
      { name: 'web', kind: 'http', target: 'https://x', env_keys: [], header_keys: ['Authorization'], claude: p({ auth: 'needs_auth', can_login: true }), codex: none() },
      { name: 'old', kind: 'sse', target: 'https://y', env_keys: [], header_keys: [], claude: p({ auth: 'ok' }), codex: none({ cant_add: 'uses SSE, which Codex doesn&#39;t support' }) },
    ] };
  const h = mcpSettingsHtml(st);
  assert.match(h, /id="mcpAdd"/);
  assert.match(h, /data-mcp-copy="web" data-to="codex"/);
  assert.match(h, /data-mcp-login="web" data-provider="claude"/);
  assert.match(h, /can't copy/);
  assert.ok(!h.includes('data-mcp-copy="old"'));
});

test('the setup form sends structured drafts and preserves literal values', () => {
  const local = new Map(Object.entries({
    transport: 'stdio', command: 'npx', args: '-y\npackage\nargument with spaces\n',
    env: 'TOKEN=${TOKEN}\nDATA=a=b', cwd: '/srv/servers',
  }));
  assert.deepEqual(mcpDraft(local), {
    type: 'stdio', command: 'npx', args: ['-y', 'package', 'argument with spaces'],
    env: { TOKEN: '${TOKEN}', DATA: 'a=b' }, cwd: '/srv/servers',
  });
  const remote = new Map(Object.entries({
    transport: 'sse', url: 'https://example.test/sse', headers: 'X-Team=${TEAM}', bearer: '',
  }));
  assert.deepEqual(mcpDraft(remote), {
    type: 'remote', transport: 'sse', url: 'https://example.test/sse',
    headers: { 'X-Team': '${TEAM}' }, bearer_env: null,
  });
  remote.set('headers', 'X-Team=one\nX-Team=two');
  assert.throws(() => mcpDraft(remote), /distinct names/);
});
