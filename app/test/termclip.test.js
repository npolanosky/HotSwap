import test from 'node:test';
import assert from 'node:assert/strict';
import { clipboardProvider, copyText } from '../src/termclip.js';

const fakeClip = (fail = false) => {
  const log = [];
  return { log, writeText: async (t) => { if (fail) throw new Error('denied'); log.push(t); }, readText: async () => 'pasted' };
};

test('tmux OSC 52 with an empty selection reaches the clipboard', async () => {
  const clip = fakeClip();
  const p = clipboardProvider({ clip });
  await p.writeText('', 'hello copy ');
  assert.deepEqual(clip.log, ['hello copy ']);
});

test('selection "c" still writes; other selections are ignored', async () => {
  const clip = fakeClip();
  const p = clipboardProvider({ clip });
  await p.writeText('c', 'one');
  await p.writeText('p', 'primary');
  await p.writeText('s', 'secondary');
  assert.deepEqual(clip.log, ['one']);
  assert.equal(await p.readText('p'), '');
  assert.equal(await p.readText(''), 'pasted');
});

test('a refused async clipboard falls back to a textarea copy', async () => {
  const clip = fakeClip(true);
  const added = [];
  const doc = {
    body: { appendChild: (el) => added.push(el) },
    createElement: () => ({ style: {}, setAttribute() {}, select() { this.selected = true; }, remove() {} }),
    execCommand: (cmd) => cmd === 'copy',
  };
  assert.equal(await copyText('abc', { clip, doc }), true);
  assert.equal(added.length, 1);
  assert.equal(added[0].value, 'abc');
});

test('refused clipboard and no document: reports failure', async () => {
  assert.equal(await copyText('abc', { clip: fakeClip(true), doc: null }), false);
});
