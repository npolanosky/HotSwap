import test from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, parseDelimited, viewerHtml, hasRich } from '../src/viewer.js';

test('kind follows the file extension, case-blind', () => {
  assert.equal(kindOf('Notes.MD'), 'markdown');
  assert.equal(kindOf('page.html'), 'html');
  assert.equal(kindOf('logo.svg'), 'svg');
  assert.equal(kindOf('data.tsv'), 'tsv');
  assert.equal(kindOf('pic.JPEG'), 'image');
  assert.equal(kindOf('README'), 'text');
  assert.equal(kindOf('x.bin'), 'text');
  assert.equal(hasRich('text'), false);
  assert.equal(hasRich('markdown'), true);
});

test('CSV handles quotes, embedded commas and line breaks, CRLF', () => {
  assert.deepEqual(parseDelimited('a,"b,c"\r\n"x ""q""","l1\nl2"\n'), [['a', 'b,c'], ['x "q"', 'l1\nl2']]);
  assert.deepEqual(parseDelimited('a\tb', '\t'), [['a', 'b']]);
  assert.deepEqual(parseDelimited(''), []);
});

test('markdown view renders, source view is escaped text', () => {
  const md = '# Hi\n\n<script>alert(1)</script>';
  const rich = viewerHtml('markdown', md);
  assert.match(rich, /<div class="md-h md-h1">Hi<\/div>/);
  assert.doesNotMatch(rich, /<script>/);
  const src = viewerHtml('markdown', md, { showSource: true });
  assert.match(src, /&lt;script&gt;/);
});

test('HTML artifacts run in a sandboxed frame with the source escaped in srcdoc', () => {
  const html = viewerHtml('html', '<p class="x">a & "b"</p>');
  assert.match(html, /sandbox="allow-scripts"/);
  assert.doesNotMatch(html, /allow-same-origin/);
  assert.match(html, /srcdoc="&lt;p class=&quot;x&quot;&gt;a &amp; &quot;b&quot;&lt;\/p&gt;"/);
});

test('SVG is an image; JSON is pretty-printed; bad JSON says so', () => {
  assert.match(viewerHtml('svg', '<svg onload="x()"/>'), /^<div class="vw-svg"><img alt="" src="data:image\/svg\+xml;charset=utf-8,/);
  assert.match(viewerHtml('json', '{"a":1}'), /&quot;a&quot;: 1/);
  assert.match(viewerHtml('json', '{nope'), /Not valid JSON/);
});

test('CSV table caps rows and says so; a cut file is noted', () => {
  const csv = 'h\n' + Array.from({ length: 600 }, (_, i) => String(i)).join('\n');
  const html = viewerHtml('csv', csv);
  assert.match(html, /Showing 500 of 600 rows/);
  assert.match(viewerHtml('text', 'x', { cut: true }), /longer than the viewer reads/);
});
