import test from 'node:test';
import assert from 'node:assert/strict';
import { visible, buildTree, splitFrontmatter, headings, wikiParts, resolveLink, backlinks } from '../src/docs.js';

const f = (path, kind = 'doc', hidden = false, scope = 'project') => ({ scope, path, kind, hidden });
const files = [f('README.md'), f('plan/PLAN.md'), f('plan/decisions/0001-web.md'), f('other/PLAN.md'), f('AGENTS.md', 'agent'), f('.github/notes.md', 'doc', true), f('package.json', 'config'), f('~/.claude/CLAUDE.md', 'agent', true, 'home')];

test('the tree shows documents, and agent and other files by their switches', () => {
  assert.equal(visible(files).length, 6);
  assert.equal(visible(files, { agent: false }).length, 4);
  assert.equal(visible(files, { agent: true, other: true }).length, files.length);
});

test('folders come first, sorted, with their files', () => {
  const t = buildTree([f('b.md'), f('z/a.md'), f('a/x10.md'), f('a/x2.md')]);
  assert.deepEqual(t.dirs.map((d) => d.name), ['a', 'z']);
  assert.deepEqual(t.dirs[0].files.map((x) => x.path), ['a/x2.md', 'a/x10.md']);
  assert.deepEqual(t.files.map((x) => x.path), ['b.md']);
});

test('frontmatter becomes properties and is left out of the outline', () => {
  const text = '---\nname: x\ndescription: a\n  long one\n---\n# Title\n```\n# not\n```\n## Two ##\n';
  assert.deepEqual(splitFrontmatter(text).props, [['name', 'x'], ['description', 'a long one']]);
  assert.deepEqual(headings(text), [{ level: 1, text: 'Title', line: 5 }, { level: 2, text: 'Two', line: 9 }]);
  assert.equal(splitFrontmatter('--- not closed').body, '--- not closed');
});

test('wiki links split a line into text and links', () => {
  assert.deepEqual(wikiParts('see [[a|The A]] and [[b]].'), ['see ', { target: 'a', label: 'The A' }, ' and ', { target: 'b', label: 'b' }, '.']);
});

test('links resolve relative to the file, then by name; web links do not', () => {
  const from = files[1];
  assert.equal(resolveLink(from, 'decisions/0001-web.md#why', files).path, 'plan/decisions/0001-web.md');
  assert.equal(resolveLink(from, '../README.md', files).path, 'README.md');
  assert.equal(resolveLink(from, '0001-web', files).path, 'plan/decisions/0001-web.md');
  assert.equal(resolveLink(files[0], 'PLAN', files).path, 'plan/PLAN.md');
  assert.equal(resolveLink(from, 'https://example.com/README.md', files), null);
  assert.equal(resolveLink(from, 'CLAUDE', files), null); // the home folder's is another vault
});

test('backlinks are the files whose lines link here, once each', () => {
  const hit = (path, text, line = 1) => ({ scope: 'project', path, text, line });
  const hits = [hit('README.md', 'the plan: [[plan/PLAN]]'), hit('README.md', '[p](plan/PLAN.md)', 2), hit('AGENTS.md', 'PLAN is mentioned'), hit('plan/PLAN.md', '[[PLAN]]')];
  assert.deepEqual(backlinks(files[1], hits, files).map((h) => h.path), ['README.md']);
});
