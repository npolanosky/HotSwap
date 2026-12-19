import test from 'node:test';
import assert from 'node:assert/strict';
import { levels, fromGrid, deployActive, deploySessionFor, updateDeploy, readyAdmin, adminPick, localModel, describe, DEFAULTS } from '../src/hierarchy.js';
import { route, preview } from '../src/router.js';

const list = (...ids) => ids.map(id => ({ id }));

test('saved rows are cleaned up; empty or missing rows use the default', () => {
  assert.deepEqual(levels({}, 'admin'), DEFAULTS.admin);
  assert.deepEqual(levels({ admin: [[], ['bogus']] }, 'admin'), DEFAULTS.admin);
  assert.deepEqual(levels({ medium: [['codex', 'codex'], ['claude', 'codex']] }, 'medium'), [['codex'], ['claude']]);
  assert.deepEqual(fromGrid({ ollama: 2, claude: 0, codex: 2 }), [['ollama', 'codex']]);
  assert.deepEqual(fromGrid({ ollama: 1, claude: 3, codex: 0 }), [['ollama'], ['claude']]);
  assert.equal(describe(DEFAULTS.admin), 'Ollama → Claude + Codex');
});

test('admin work prefers local Ollama and falls back to the cloud when it has no model', () => {
  const available = new Set(['claude', 'codex', 'ollama']);
  const models = { ollama: list('nomic-embed:1b', 'llama:8b', 'qwen3:8b') };
  assert.deepEqual(adminPick({}, { available, models }, 'codex'), { agent: 'ollama', model: 'qwen3:8b', local: true });
  assert.equal(adminPick({}, { available, models, ollamaModel: 'llama:8b' }).model, 'llama:8b');
  // Server down: no models listed.
  assert.deepEqual(adminPick({}, { available, models: { ollama: [] } }, 'codex'), { agent: 'codex', model: '' });
  assert.equal(adminPick({}, { available, models: {} }).agent, 'claude');
  assert.equal(adminPick({ admin: [['codex']] }, { available, models }).agent, 'codex');
  assert.equal(adminPick({ admin: [['codex']] }, { available: new Set(['claude']), models }), null);
  assert.equal(localModel(list('gpt-oss:120b-cloud', 'gemma:4b', 'llama:12b')), 'llama:12b');
});

test('admin work skips a listed model when inference fails and respects disabled providers', async () => {
  const inventory = { available: new Set(['ollama', 'claude', 'codex']), models: { ollama: list('qwen:8b') } };
  const pick = await readyAdmin({}, inventory, 'codex', async model => {
    assert.equal(model, 'qwen:8b');
    return false;
  });
  assert.equal(pick.agent, 'codex');
  assert.equal(pick.localFailed, true);
  assert.equal(await readyAdmin({ admin: [['ollama']] }, inventory, 'codex', async () => false), null);
  assert.equal((await readyAdmin({}, inventory, 'codex', async () => true)).agent, 'ollama');
  assert.equal((await readyAdmin({ admin: [['claude']] }, inventory, 'codex', assert.fail)).agent, 'claude');
});

function context(hierarchy) {
  return {
    now: 1000, busy: new Set(), failed: new Set(), available: new Set(['claude', 'codex', 'ollama']), hierarchy,
    limits: { holds: [], paused: [], guard: { enabled: true, threshold: 97 } },
    models: { claude: list('opus', 'haiku', 'sonnet'), codex: list('gpt-5', 'gpt-mini'), ollama: list('qwen4:32b') },
    usage: {},
  };
}

test('the router takes the first level that can start and balances within it', () => {
  // Default: light work local; held or busy Ollama falls through to a cloud level.
  assert.equal(route({ label: 'fix typo' }, null, null, context()).agent, 'ollama');
  const busy = context();
  busy.busy.add('ollama');
  assert.notEqual(route({ label: 'fix typo' }, null, null, busy).agent, 'ollama');
  // The owner puts Codex alone on top for medium work, Ollama as a last resort.
  const h = { medium: [['codex'], ['ollama']] };
  assert.equal(route({ label: 'implement search' }, null, null, context(h)).agent, 'codex');
  const out = context(h);
  out.available.delete('codex');
  assert.deepEqual([route({ label: 'implement search' }, null, null, out).agent, route({ label: 'implement search' }, null, null, out).model], ['ollama', 'qwen4:32b']);
  // Left out of every level: never routed, except when pinned.
  const off = context({ tiny: [['claude']] });
  assert.equal(route({ label: 'fix typo' }, null, null, off).agent, 'claude');
  assert.equal(route({ label: 'fix typo' }, { agent: 'codex' }, null, off).agent, 'codex');
  assert.equal(preview({ label: 'fix typo' }, null, null, off.models, off.hierarchy), 'tiny · haiku');
});

test('only the deploy pane or its active children extend the launch grace', () => {
  const record = { pane: '%12', at: 100 };
  const s = { pane: { id: '%12' }, status: 'idle' };
  assert.equal(deployActive(record, [], 300), true);
  assert.equal(deployActive(record, [s, { pane: { id: '%13' }, status: 'busy' }], 100000), false);
  assert.equal(deployActive(record, [{ ...s, status: 'blocked' }], 100000), true);
  assert.equal(deployActive(record, [{ ...s, subagents: { running: 1 } }], 100000), true);
  assert.equal(deployActive(100, [s], 100000), false);
});

test('only this deploy handoff closes a busy pane, even during launch grace', () => {
  const record = { pane: '%12', at: 100, item: 'side-this' };
  const sessions = [{ pane: { id: '%12' }, session_id: 'local', status: 'busy' }];
  assert.equal(deployActive(record, sessions, 200, [{ item_id: 'side-other' }]), true);
  assert.equal(deployActive(record, sessions, 200, [{ item_id: 'side-this' }]), false);
});

test('an unanswered deploy question keeps its idle pane, and a reused pane belongs to another run', () => {
  const record = { pane: '%12', at: 100, item: 'side-this', sessionId: 'local' };
  const session = { pane: { id: '%12' }, session_id: 'local', status: 'idle' };
  const pending = [{ item_id: record.item }];
  assert.equal(deployActive(record, [session], 100000, [], pending), true);
  assert.equal(deployActive(record, [session], 100000), false);
  const replacement = { ...session, session_id: 'next', status: 'busy' };
  assert.equal(deploySessionFor(record, [replacement]), undefined);
  assert.equal(deployActive(record, [replacement], 100000, [], pending), false);
});

test('an idle Ollama deploy leaves Running even while its session stays open', () => {
  const entry = { run: { pane: '%12', at: 100 }, finished: ['earlier'] };
  const session = { pane: { id: '%12' }, session_id: 'local', status: 'idle' };
  const result = updateDeploy(entry, [session], 100000);
  assert.deepEqual(result, { run: null, finished: ['earlier', 'local'] });
  assert.equal(updateDeploy(result, [session], 100001), result);
});
