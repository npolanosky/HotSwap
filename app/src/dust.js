// One mipmapped mask for the whole board. Red carries loose dust, green carries grime.
import { CanvasTexture, RepeatWrapping } from 'three';

const DAY = 86400;
const SETTLE_MS = 15 * 60 * 1000;
export const DUST_TICK_MS = 30 * 1000;

export function dustTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  ctx.globalCompositeOperation = 'lighter';
  let seed = 5193;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 120; i++) {
    const x = rand() * size, y = rand() * size, r = 4 + rand() * 26;
    const color = i % 3 ? '160,0,0' : '0,180,0';
    // Wrap the soft patches so mipmaps can filter over the tile edge.
    for (const dx of (x < r ? [0, size] : x > size - r ? [0, -size] : [0])) {
      for (const dy of (y < r ? [0, size] : y > size - r ? [0, -size] : [0])) {
        const px = x + dx, py = y + dy;
        const patch = ctx.createRadialGradient(px, py, 0, px, py, r);
        patch.addColorStop(0, `rgba(${color},0.65)`);
        patch.addColorStop(1, `rgba(${color},0)`);
        ctx.fillStyle = patch;
        ctx.fillRect(px - r, py - r, r * 2, r * 2);
      }
    }
  }
  ctx.fillStyle = 'rgba(255,0,0,0.65)';
  for (let i = 0; i < 2500; i++) ctx.fillRect(rand() * size, rand() * size, 1 + rand(), 1 + rand());

  const tex = new CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  return tex;
}

export function applyDust(mat, texture, dust, paper = false) {
  mat.customProgramCacheKey = () => paper ? 'cartridge-dust-paper' : 'cartridge-dust-shell';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.dustMask = { value: texture };
    shader.uniforms.dustAmount = dust.loose;
    shader.uniforms.grimeAmount = dust.grime;
    shader.uniforms.dustOffset = { value: dust.offset };
    const coords = paper ? 'position.xy' : 'position.xz + position.y * vec2(0.57, 0.83)';
    shader.vertexShader = 'varying vec2 vDustUv;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      `#include <begin_vertex>
      vDustUv = (${coords}) * 0.63;`);
    shader.fragmentShader = `varying vec2 vDustUv;
      uniform sampler2D dustMask;
      uniform float dustAmount, grimeAmount, dustOffset;
    ` + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      if (dustAmount > 0.0 || grimeAmount > 0.0) {
        vec2 wear = texture2D(dustMask, vDustUv + vec2(dustOffset, dustOffset * 0.63)).rg;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.12, 0.087, 0.052), wear.g * grimeAmount * ${paper ? '0.15' : '0.40'});
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.52, 0.46, 0.36), wear.r * dustAmount * ${paper ? '0.23' : '0.72'});
      }`);
  };
}

export function makeDust(id) {
  let hash = 0;
  for (const ch of id) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0;
  return { loose: { value: 0 }, grime: { value: 0 }, offset: (hash % 1009) / 1009, shakenAt: null };
}

export function refreshDust(cart, now = Date.now()) {
  const { card, dust } = cart;
  const commit = Date.parse(card.git?.last_commit);
  const recorded = card.last_active ?? (Number.isFinite(commit) ? commit / 1000 : card.folder_modified);
  const active = Math.max(recorded ?? 0, dust.lastBusy ?? 0);
  const age = active > 0 ? Math.max(0, now / 1000 - active) : 0;
  const grime = card.case || cart.live === 'busy' ? 0 : 1 - Math.exp(-age / (21 * DAY));
  const recovery = dust.shakenAt === null ? 1 : Math.min(1, Math.max(0, now - dust.shakenAt) / SETTLE_MS);
  // Quantize tiny changes so a settled board keeps rendering on demand.
  const amount = Math.round(grime * 255) / 255;
  const loose = Math.round(grime * (0.22 + 0.78 * recovery) * 255) / 255;
  const changed = dust.loose.value !== loose || dust.grime.value !== amount;
  dust.loose.value = loose;
  dust.grime.value = amount;
  return changed;
}

const STROKE_PX = 15;
const STROKE_MS = 320;

// Detect two quick reversals on substantial strokes. Work in screen pixels so a
// shake feels the same at every zoom level and stationary pointer jitter is ignored.
export function shakeStroke(stroke, x, y, now) {
  const dx = x - stroke.x, dy = y - stroke.y;
  if (dx * dx + dy * dy < STROKE_PX ** 2) return false;
  const quick = now - stroke.at <= STROKE_MS;
  const dot = dx * stroke.dx + dy * stroke.dy;
  const reversed = quick && dot < -0.5 * Math.hypot(dx, dy) * Math.hypot(stroke.dx, stroke.dy);
  if (reversed) stroke.turns++;
  else if (!quick || dot <= 0) stroke.turns = 0;
  Object.assign(stroke, { x, y, at: now, dx, dy });
  if (stroke.turns < 2) return false;
  stroke.turns = 0;
  return true;
}
