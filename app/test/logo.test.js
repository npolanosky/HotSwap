import test from 'node:test';
import assert from 'node:assert/strict';
import { sizedSvg, promptsById, ENGINES } from '../src/logo.js';

const b64 = (s) => `data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}`;
const text = (url) => Buffer.from(url.split(',')[1], 'base64').toString();

test('an SVG with only a viewBox gets a size of its shape', () => {
  assert.match(text(sizedSvg(b64('<svg viewBox="0 0 512 256"><rect/></svg>'))), /^<svg width="512" height="256" viewBox/);
  assert.match(text(sizedSvg(b64('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0,0,24,24"/>'))), /width="512" height="512"/);
  assert.match(text(sizedSvg(b64('<?xml version="1.0"?>\n<svg><g/></svg>'))), /<svg width="512" height="512">/);
});

test('sized SVGs, other pictures and odd input pass through', () => {
  const sized = b64('<svg width="10" height="10" viewBox="0 0 1 1"/>');
  assert.equal(sizedSvg(sized), sized);
  assert.equal(sizedSvg('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(sizedSvg('data:image/svg+xml;base64,@@@'), 'data:image/svg+xml;base64,@@@');
});

test('non-ASCII text in an SVG survives', () => {
  assert.match(text(sizedSvg(b64('<svg viewBox="0 0 2 1"><title>Café ✓</title></svg>'))), /Café ✓/);
});

test('generation history is looked up by picture', () => {
  const by = promptsById([{ attachment: 'a', prompt: 'fox' }, { attachment: 'b', prompt: 'bluer', base: 'a' }]);
  assert.equal(by.get('b').base, 'a');
  assert.equal(promptsById(null).size, 0);
  assert.deepEqual(ENGINES.map((e) => e[0]), ['codex', 'claude']);
});
