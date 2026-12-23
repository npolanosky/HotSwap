import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MOBILE_MAX_WIDTH, MOBILE_QUERY, mobileLayout } from '../src/mobile.js';

test('mobile layout follows a narrow window unless the layout is forced', () => {
  assert.equal(mobileLayout({ narrow: true }), true);
  assert.equal(mobileLayout({ narrow: false }), false);
  assert.equal(mobileLayout({ narrow: false, query: '1' }), true);
  assert.equal(mobileLayout({ narrow: true, query: '0' }), false);
  assert.equal(mobileLayout({ narrow: false, stored: '1' }), true);
  assert.equal(mobileLayout({ narrow: true, stored: '0' }), false);
});

test('?m= wins over a remembered choice and unknown values fall back to the width', () => {
  assert.equal(mobileLayout({ narrow: false, query: '1', stored: '0' }), true);
  assert.equal(mobileLayout({ narrow: true, query: '0', stored: '1' }), false);
  assert.equal(mobileLayout({ narrow: true, stored: 'nope' }), true);
  assert.equal(mobileLayout({ narrow: false, stored: 'nope' }), false);
});

test('the desktop app window can be narrowed into the mobile layout', () => {
  const cfg = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const win = cfg.app.windows[0];
  assert.ok(win.minWidth <= MOBILE_MAX_WIDTH, `desktop minWidth ${win.minWidth} must reach the ${MOBILE_MAX_WIDTH}px mobile breakpoint`);
  assert.equal(MOBILE_QUERY, `(max-width: ${MOBILE_MAX_WIDTH}px)`);
});
