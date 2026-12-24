// The 3D board: one cartridge per project on a tabletop. Scene code only, no DOM panels,
// so a WebXR front end can reuse it. Every pointer action has a method a key or button
// (or later a controller ray) can call: select, selectDir, nudge, tidy.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GroupZones, tidyLayout, ZONE } from './groups.js';
import { GroupRacks } from './racks.js';
import { Isolate } from './isolate.js';
import { applyDust, dustTexture, DUST_TICK_MS, makeDust, refreshDust, shakeStroke } from './dust.js';

export const SHELL_COLORS = {
  neutral: 0x5b6270, red: 0xc9473f, orange: 0xd9822b, yellow: 0xcbb340, green: 0x4a9a5a,
  blue: 0x3f7fc9, violet: 0x8a63c8, grey: 0x8a8f98, brown: 0x8a5a3c, magenta: 0xc04f9a, cyan: 0x3fb6c9,
};

// Cartridge size, label and Tidy spacing (world units). One board shows one model: full carts on
// the main board, DS-style minis on the sandbox (nearly square, thin, a grip lip along the top).
// `s` scales the small details (bevels, outline, light); the label sits `LB` above the bottom edge.
const FULL = { W: 2.0, D: 2.4, H: 0.3, GAP_X: 2.7, GAP_Z: 3.1, LW: 0.84, LD: 0.64, LB: 0.12, s: 1 };
const MINI = { W: 1.4, D: 1.3, H: 0.15, GAP_X: 1.9, GAP_Z: 1.8, LW: 0.86, LD: 0.66, LB: 0.07, s: 0.65 };
let W, D, H, GAP_X, GAP_Z, LABEL_W, LABEL_D, LABEL_B, REST;
function setDims(m) {
  ({ W, D, H, GAP_X, GAP_Z } = m);
  LABEL_W = W * m.LW; LABEL_D = D * m.LD; LABEL_B = m.LB;
  REST = H / 2 + 0.035 * m.s;        // body centre height when lying on a surface (incl. bevel)
}
setDims(FULL);
export const SAND_SHELL = 0xb89a66;      // the Sandbox case's shell, unless a colour is set
const LIFT = 0.9;                        // height above the stack while held
const RAM = 0;                           // …or, with Space held, at a lying cart's own height, so contacts push sideways, never down
const HOVER = 0.15;                      // with Space, over another cart: this far above it until the spot clears
const THROW_SPEED = 60;                  // fastest a let-go cart flies off (units/s)
const SLIDE_FRICTION = 0.04;             // a thrown cart glides on this until it slows down
const THROW_BOOST = 1.5;                 // let-go speed = hand speed × this
const THROW_MASS = 6;                    // a thrown cart is this heavy while it slides, so it bowls stacks over (others weigh 1)
const EDGE = 300;                        // walls at the edge of the visible floor (600 × 600)
const RAM_SPEED = 30;                    // fastest it shoves (units/s); much more tunnels through carts
const HISTORY = 100;                     // undo steps kept
export const DEFAULT_VIEW = { az: 0, el: 68 }; // camera rotation and tilt, degrees
export const TILT = [3, 90]; // lowest and highest tilt: nearly level with the table … straight down

/** How a dragged group is arranged by the modifier held: Alt stacks, Shift lines up, Ctrl grids.
 *  Reads the key itself too: on a modifier's own keydown, Linux may not set the flag yet. */
function arrangeMode(e) {
  const held = (key, flag) => (e.key === key ? e.type === 'keydown' : flag);
  if (held('Alt', e.altKey)) return 'stack';
  if (held('Shift', e.shiftKey)) return 'line';
  if (held('Control', e.ctrlKey)) return 'grid';
  return null;
}
const CANVAS_W = 600; // label canvas height follows the label's shape (makeCart)

function roundedRect(w, d, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -d / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r); s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d); s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** A DS-style card outline (shape space: +y is the top, the grip end): small rounded top
 *  corners, tighter bottom ones, and the little notch on the left side near the bottom. */
function dsShape(w, d) {
  const s = new THREE.Shape(), x = -w / 2, y = -d / 2, rt = 0.09, rb = 0.035;
  const n0 = y + d * 0.16, n1 = n0 + d * 0.1, nd = 0.05; // notch from n0 to n1, nd deep
  s.moveTo(x + rb, y);
  s.lineTo(x + w - rb, y); s.quadraticCurveTo(x + w, y, x + w, y + rb);
  s.lineTo(x + w, y + d - rt); s.quadraticCurveTo(x + w, y + d, x + w - rt, y + d);
  s.lineTo(x + rt, y + d); s.quadraticCurveTo(x, y + d, x, y + d - rt);
  s.lineTo(x, n1); s.lineTo(x + nd, n1 - nd); s.lineTo(x + nd, n0); s.lineTo(x, n0);
  s.lineTo(x, y + rb); s.quadraticCurveTo(x, y, x + rb, y);
  return s;
}

function wrap(ctx, text, maxW, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const tryLine = line ? line + ' ' + w : w;
    if (ctx.measureText(tryLine).width <= maxW) { line = tryLine; continue; }
    if (line) lines.push(line);
    line = w;
    while (ctx.measureText(line).width > maxW && line.length > 1) {
      // break very long words
      let cut = line.length - 1;
      while (cut > 1 && ctx.measureText(line.slice(0, cut) + '…').width > maxW) cut--;
      lines.push(line.slice(0, cut) + '…');
      line = '';
      break;
    }
    if (lines.length >= maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
    lines[maxLines - 1] = last.replace(/…$/, '') + '…';
  }
  return lines;
}

function hex(n) { return '#' + n.toString(16).padStart(6, '0'); }

// Settings › Appearance › Random colours: a card nobody coloured gets a stable one from its id.
const RANDOM_SHELLS = Object.keys(SHELL_COLORS).filter((k) => k !== 'neutral' && k !== 'grey');
let randomShells = false;
export function randomShell(id) {
  let h = 2166136261;
  for (const ch of String(id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return RANDOM_SHELLS[(h >>> 0) % RANDOM_SHELLS.length];
}
export function shellOf(card) {
  if (randomShells && card.shell_source !== 'override') return SHELL_COLORS[randomShell(card.id)];
  return card.case && card.shell === 'neutral' ? SAND_SHELL : (SHELL_COLORS[card.shell] ?? SHELL_COLORS.neutral);
}

/** The Sandbox case's label: what's inside, not a plan. `card.minis` = names of its experiments. */
function drawCaseLabel(canvas, card) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height, pad = 30;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#e8dbbd';
  ctx.beginPath(); ctx.roundRect(0, 0, w, h, 18); ctx.fill();
  ctx.fillStyle = hex(shellOf(card));
  ctx.beginPath(); ctx.roundRect(0, 0, w, 58, [18, 18, 0, 0]); ctx.fill();
  ctx.font = '600 26px ui-monospace, monospace';
  ctx.fillStyle = '#ffffffdd';
  ctx.textBaseline = 'middle';
  ctx.fillText(card.hidden ? 'SANDBOX CASE  HIDDEN' : 'SANDBOX CASE', pad, 30);
  ctx.textBaseline = 'alphabetic';
  ctx.font = '700 58px ui-monospace, monospace';
  ctx.fillStyle = '#16181c';
  let y = 58 + 76;
  for (const l of wrap(ctx, card.name, w - pad * 2, 1)) { ctx.fillText(l, pad, y); y += 66; }
  const minis = card.minis ?? [];
  ctx.font = '700 25px ui-monospace, monospace';
  ctx.fillStyle = '#8a6a36';
  ctx.fillText(`${minis.length} EXPERIMENT${minis.length === 1 ? '' : 'S'}`, pad, y); y += 42;
  ctx.font = '600 30px ui-monospace, monospace';
  ctx.fillStyle = '#26292f';
  const room = Math.max(1, Math.floor((h - y - 30) / 38));
  for (const l of wrap(ctx, minis.join(' · ') || 'Empty', w - pad * 2, room)) { ctx.fillText(l, pad, y); y += 38; }
  ctx.font = 'italic 500 24px ui-monospace, monospace';
  ctx.fillStyle = '#8a8f98';
  ctx.fillText('double-click to open', pad, h - 22);
}

/** A tileable sand texture: grain plus soft wind ripples, near white so it only shades the colour. */
function sandTexture() {
  const n = 512, c = document.createElement('canvas');
  c.width = c.height = n;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(n, n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      // Ripples run across the tile with a gentle wave; whole periods keep it seamless.
      const u = x / n, v = y / n;
      const phase = (v * 14 + 0.12 * Math.sin(u * Math.PI * 2) + 0.05 * Math.sin(u * Math.PI * 2 * 3 + v * 6.283)) * Math.PI * 2;
      const ripple = Math.pow(0.5 + 0.5 * Math.sin(phase), 2); // narrow crests, wide troughs
      const g = 228 + ripple * 16 + (Math.random() - 0.5) * 24;
      const i = (y * n + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.max(0, Math.min(255, g));
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(90, 90);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Sand height at world (x, z): gentle waves where the carts lie, rising into dunes further
 *  out. The mesh and the physics heightfield both come from this. */
export function sandHeight(x, z) {
  const r = Math.hypot(x, z);
  const waves = 0.28 * Math.sin(x * 0.42 + Math.sin(z * 0.23) * 1.5) + 0.22 * Math.sin(z * 0.37 - x * 0.13) + 0.5;
  const ramp = THREE.MathUtils.smoothstep(r, 16, 50);
  const dunes = 1.6 + 1.3 * Math.sin(x * 0.11 + Math.sin(z * 0.05) * 2) + 0.8 * Math.sin(-z * 0.17 + x * 0.04) + 0.4 * Math.sin((x - z) * 0.31);
  return waves + ramp * Math.max(0, dunes) * (1 + r / 120);
}

function sandGeometry() {
  const g = new THREE.PlaneGeometry(600, 600, 300, 300);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, sandHeight(p.getX(i), -p.getY(i))); // plane y → world -z once laid flat
  g.computeVertexNormals();
  return g;
}

const SAND_HALF = 150, SAND_STEP = 1;  // physics heightfield: ±150 units, one sample per unit

/** Pose of a cart plunged pin-side down: leaning back toward the default camera, a little
 *  crooked (fixed per cart, from its id). */
function plantQuat(id) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const j = (k) => (((h >>> k) & 255) / 255 - 0.5);
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(52 + j(0) * 14), j(8) * 0.5, j(16) * 0.35, 'YXZ'));
}

/** Mix two CSS colours: `t` of the way from a to b. */
function mixColor(a, b, t) {
  return new THREE.Color(a).lerp(new THREE.Color(b), t);
}

/** `logo`: the project's picture (D125), a loaded image or null; it sits top right, under the band. */
function drawLabel(canvas, card, logo = null) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height, pad = 30;
  if (card.case) { drawCaseLabel(canvas, card); return; }
  const shell = shellOf(card);
  ctx.clearRect(0, 0, w, h);
  // paper label
  ctx.fillStyle = '#ebe6da';
  ctx.beginPath(); ctx.roundRect(0, 0, w, h, 18); ctx.fill();
  // colour band
  ctx.fillStyle = hex(shell);
  ctx.beginPath(); ctx.roundRect(0, 0, w, 58, [18, 18, 0, 0]); ctx.fill();
  ctx.font = '600 26px ui-monospace, monospace';
  ctx.fillStyle = '#ffffffdd';
  ctx.textBaseline = 'middle';
  const badges = [];
  if (card.external) badges.push('EXTERNAL');
  if (card.hidden) badges.push('HIDDEN');
  if (card.git.dirty && !card.git.plan_only) badges.push('● UNCOMMITTED'); // plan/ edits alone don't count (D48)
  ctx.fillText(badges.join('  ') || (card.git.is_checkout ? 'GIT' : 'NO GIT'), pad, 30);

  ctx.textBaseline = 'alphabetic';
  // logo: text beside it wraps short of it, text below it uses the full width
  const S = logo ? Math.round(Math.min(190, h * 0.34)) : 0, logoBottom = 58 + 16 + S;
  const room = (y) => (logo && y - 34 < logoBottom ? w - pad * 2 - S - 18 : w - pad * 2);
  if (logo) drawLogo(ctx, logo, w - pad + 8 - S, 58 + 16, S);
  // name: shrink to fit at most 2 lines
  let size = 58, lines;
  do {
    ctx.font = `700 ${size}px ui-monospace, monospace`;
    lines = wrap(ctx, card.group || card.parent ? card.name.split('/').pop() : card.name, room(58 + size * 2 + 30), 2); // a mini or a grouped project shows its own folder
    size -= 4;
  } while (size > 30 && (lines.length > 2 || lines.some((l) => l.endsWith('…'))));
  ctx.fillStyle = '#16181c';
  let y = 58 + size + 22;
  for (const l of lines) { ctx.fillText(l, pad, y); y += size + 8; }

  // status line
  ctx.font = '500 25px ui-monospace, monospace';
  ctx.fillStyle = '#5a5f68';
  const g = card.git;
  const status = g.is_checkout
    ? `${g.branch ?? '?'} · ${g.last_commit ?? 'no commits'}`
    : (card.last_handoff ? `last note ${card.last_handoff.at.slice(0, 10)}` : 'no git');
  y += 4;
  for (const l of wrap(ctx, status, room(y), 1)) { ctx.fillText(l, pad, y); y += 32; }

  // phase, then the next step (at most 3 lines, bigger so it reads from further out)
  if (card.active_phase) {
    ctx.font = '700 25px ui-monospace, monospace';
    ctx.fillStyle = hex(shell);
    for (const l of wrap(ctx, card.active_phase.toUpperCase(), room(y + 4), 1)) { ctx.fillText(l, pad, y + 4); y += 36; }
  }
  if (logo) y = Math.max(y, logoBottom + 30);
  y += 8;
  ctx.font = '700 22px ui-monospace, monospace';
  ctx.fillStyle = '#8a8f98';
  ctx.fillText('NEXT', pad, y);
  y += 36;
  ctx.font = card.next_step ? '600 30px ui-monospace, monospace' : 'italic 500 30px ui-monospace, monospace';
  ctx.fillStyle = card.next_step ? '#26292f' : '#8a8f98';
  const nLines = Math.max(1, Math.min(3, Math.floor((h - y + 24) / 38)));
  for (const l of wrap(ctx, card.next_step || 'No next step yet', w - pad * 2, nLines)) {
    ctx.fillText(l, pad, y); y += 38;
  }
}

/** The logo fitted (whole, centred) in an `s`-sized rounded square at x, y. */
function drawLogo(ctx, img, x, y, s) {
  const iw = img.naturalWidth || img.width || s, ih = img.naturalHeight || img.height || s;
  const k = Math.min(s / iw, s / ih), dw = iw * k, dh = ih * k;
  ctx.save();
  ctx.beginPath(); ctx.roundRect(x, y, s, s, 14); ctx.clip();
  ctx.drawImage(img, x + (s - dw) / 2, y + (s - dh) / 2, dw, dh);
  ctx.restore();
}

const FLAT = new THREE.Quaternion();
const HELD_TILT = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.07, 0, 0));
const SETTLE_TIMEOUT = 5;            // seconds before saving even if something still wobbles

export class Board {
  constructor(el, handlers = {}) {
    this.el = el;
    this.h = handlers;
    this.carts = new Map();
    this.selected = null;     // primary selection (shown in the side panel)
    this.multi = new Set();   // every selected id, primary included
    this.query = '';
    this.showHidden = false;
    this.within = 0; // only projects active in the last this many seconds (0 = all), D27
    this.sound = true;
    this.pendingSave = 0; // seconds since the last change that needs saving (0 = nothing pending)
    this.rest = null;     // cart poses as of the last history step
    this.undoStack = [];
    this.redoStack = [];
    this.space = false;   // held carts stay low and collide

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, alpha: true }); // stencil: selection outline
    // Full sharpness at rest; 1x while the view moves (see frame), which keeps panning smooth on HiDPI.
    this.fullRatio = Math.min(window.devicePixelRatio, 2);
    r.setPixelRatio(this.fullRatio);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = false; // shadows are redrawn only when carts move (see frame)
    el.appendChild(r.domElement);
    this.boxEl = document.createElement('div');
    this.boxEl.className = 'selbox';
    this.boxEl.hidden = true;
    el.appendChild(this.boxEl);
    this.maxAniso = r.capabilities.getMaxAnisotropy();
    this.dustTexture = dustTexture();
    this.nextDustTick = DUST_TICK_MS;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x121418);
    this.camera = new THREE.PerspectiveCamera(35, 1, 2, 600);
    this.camTarget = new THREE.Vector3();
    this.camDir = new THREE.Vector3();
    this.setView(DEFAULT_VIEW, false);
    this.camDist = 40;

    scene.add(new THREE.HemisphereLight(0xdde6f0, 0x15171b, 1.1));
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(14, 34, 18);
    sun.castShadow = true;
    // The shadow box is fitted to the carts (fitShadow), so 4096 texels cover ~30 units, not 90.
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.radius = 3;          // soft PCF edges
    sun.shadow.intensity = 0.65;    // shadows were near-black on the dark table (D2)
    sun.shadow.bias = -0.00015;     // small offsets keep shadows touching the carts
    sun.shadow.normalBias = 0.015;
    this.sunDir = new THREE.Vector3(14, 34, 18).normalize();
    scene.add(sun, sun.target);

    const table = this.table = new THREE.Mesh(
      new THREE.PlaneGeometry(600, 600),
      new THREE.MeshStandardMaterial({ color: 0x1b1f26, roughness: 0.95 }),
    );
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    scene.add(table);
    this.accent = new THREE.Color(0x6fd3c4);
    this.zones = new GroupZones(scene, SHELL_COLORS); // group areas on the table (groups.js)
    this.racks = new GroupRacks(this, scene);         // …or racks (racks.js), the default
    this.zones.isActive = (n) => this.groupActive(n);  // the activity filter hides empty group areas too
    this.groupStyle = 'racks';
    this.iso = new Isolate(this); // one group open alone (isolate.js, D25)
    this.zones.root.visible = false;
    this.setTheme({ background: '#121418', table: '#1b1f26', grid: '#232831', grid2: '#1f232a', accent: '#6fd3c4' });

    this.scale = 1;
    this.buildGeometry();

    // Physics: carts are boxes on a floor. Settled stacks sleep, so they cost nothing.
    const world = this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -25, 0) });
    world.allowSleep = true;
    world.broadphase = new CANNON.SAPBroadphase(world);
    world.solver.iterations = 25;
    this.physMat = new CANNON.Material('cart');
    world.addContactMaterial(new CANNON.ContactMaterial(this.physMat, this.physMat, { friction: 0.55, restitution: 0.02 }));
    world.defaultContactMaterial.friction = 0.55;
    const floor = this.floorBody = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Plane(), material: this.physMat });
    floor.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    world.addBody(floor);
    // A thrown cart slides on a slicker material until it slows (normal friction stops it in a few units).
    this.slideMat = new CANNON.Material('slide');
    // The sandbox's ground: a heightfield of sandHeight, a bit slippery so carts slide down slopes.
    this.sandMat = new CANNON.Material('sand');
    world.addContactMaterial(new CANNON.ContactMaterial(this.sandMat, this.physMat, { friction: 0.25, restitution: 0.05 }));
    world.addContactMaterial(new CANNON.ContactMaterial(this.sandMat, this.slideMat, { friction: SLIDE_FRICTION, restitution: 0.1 }));
    world.addContactMaterial(new CANNON.ContactMaterial(this.slideMat, this.physMat, { friction: SLIDE_FRICTION, restitution: 0.1 }));
    // Walls where the floor ends: a hard throw stops at the edge (thick, so nothing tunnels through).
    for (const [x, z, hx, hz] of [[EDGE + 5, 0, 5, EDGE + 10], [-EDGE - 5, 0, 5, EDGE + 10], [0, EDGE + 5, EDGE + 10, 5], [0, -EDGE - 5, EDGE + 10, 5]]) {
      world.addBody(new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Box(new CANNON.Vec3(hx, 3, hz)), position: new CANNON.Vec3(x, 3, z), material: this.physMat }));
    }
    this.boxShape = new CANNON.Box(new CANNON.Vec3(W / 2 + 0.03, H / 2 + 0.03, D / 2 + 0.03)); // rebuilt by buildGeometry

    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.clock = new THREE.Clock();
    this.lastMiddle = { t: 0, x: 0, y: 0 };
    // Render on demand: `dirty` asks for one frame; motion keeps frames coming.
    this.dirty = true;
    this.lastRender = 0;
    this.stats = { frames: 0, loops: 0, ms: 0, since: 0 };

    const c = r.domElement;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('pointerleave', () => this.h.onHover?.(null));
    c.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(e.deltaY); }, { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('auxclick', (e) => e.preventDefault());
    c.addEventListener('dblclick', (e) => {
      this.setPointer(e);
      const cart = this.pick();
      if (cart) { this.h.onOpen?.(cart.card); return; }
      // A group's rectangle, or a shelf's name sign: open that group alone.
      const zone = this.iso.on || this.groupStyle === 'none' ? null : this.groupStyle === 'racks' ? this.racks.pick(this.raycaster) : this.zones.pick(this.raycaster);
      if (zone?.card && (zone.tab || !zone.rack)) this.iso.enter(zone.card.key ?? zone.card.name);
    });
    // Pressing or releasing a modifier mid-drag rearranges without waiting for the mouse to move.
    const onKey = (e) => {
      if (e.key === 'Escape' && e.type === 'keydown' && this.iso.on && !this.press && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && !document.querySelector('dialog[open], .modal:not([hidden])') && this.iso.up()) { e.preventDefault(); return; }
      if (e.code === 'Space') {
        this.space = e.type === 'keydown';
        if (this.press) e.preventDefault();
        return;
      }
      if (!this.press?.dragging || !['Control', 'Shift', 'Alt'].includes(e.key)) return;
      e.preventDefault();
      this.press.mode = arrangeMode(e);
      this.arrange(this.press);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', () => { this.space = false; });
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  /** Scene colours from the UI theme (see themes.js). */
  setTheme({ background, table, grid, grid2, accent, ok = '#82c28d', warn = '#e0a45a', dim = '#7c8493' }) {
    this.theme = { background, table };
    this.statusColors = { busy: new THREE.Color(accent), idle: new THREE.Color(ok), blocked: new THREE.Color(warn), other: new THREE.Color(dim) };
    for (const c of this.carts?.values() ?? []) this.paintLed(c);
    this.scene.background = new THREE.Color(background);
    this.table.material.color.set(table);
    if (this.grid) { this.scene.remove(this.grid); this.grid.geometry.dispose(); this.grid.material.dispose(); }
    this.grid = new THREE.GridHelper(600, 222, grid, grid2);
    this.grid.position.y = 0.002;
    this.scene.add(this.grid);
    this.accent.set(accent);
    for (const c of this.carts?.values() ?? []) c.outline.material.color.copy(this.accent);
    this.zones?.setTheme({ table, accent, warn });
    this.racks?.setTheme({ table, accent });
    this.paintFloor();
    this.invalidate(true);
  }

  /** Table and grid on the main board; sand on the sandbox, tinted from the theme so a dark
   *  theme gets dusky sand rather than a bright beach. */
  paintFloor() {
    const sandbox = !!this.sandbox;
    this.table.visible = !sandbox;
    if (this.grid) this.grid.visible = !sandbox;
    if (this.sand) this.sand.visible = sandbox;
    if (!sandbox) { this.scene.background = new THREE.Color(this.theme.background); return; }
    if (!this.sand) {
      this.sand = new THREE.Mesh(sandGeometry(), new THREE.MeshStandardMaterial({ roughness: 1, map: sandTexture() }));
      this.sand.material.map.anisotropy = Math.min(8, this.maxAniso);
      this.sand.rotation.x = -Math.PI / 2;
      this.sand.receiveShadow = true;
      this.scene.add(this.sand);
    }
    this.sand.visible = true;
    const dark = new THREE.Color(this.theme.table).getHSL({}).l < 0.4;
    this.sand.material.color.copy(mixColor(this.theme.table, '#d2b884', dark ? 0.34 : 0.72));
    this.scene.background = mixColor(this.theme.background, '#d2b884', dark ? 0.08 : 0.2);
  }

  /** Cart meshes and the physics box at the current size. */
  buildGeometry() {
    const s = this.scale, mini = !!this.sandbox;
    for (const k of ['bodyGeo', 'gripGeo', 'labelGeo', 'outlineGeo', 'ledGeo']) this[k]?.dispose();
    const bodyGeo = this.bodyGeo = new THREE.ExtrudeGeometry(mini ? dsShape(W, D) : roundedRect(W, D, 0.14 * s), {
      depth: H, bevelEnabled: true, bevelThickness: 0.03 * s, bevelSize: 0.03 * s, bevelSegments: 2, curveSegments: 6,
    });
    bodyGeo.rotateX(-Math.PI / 2); // shape in XZ, extruded up along +Y
    // Full carts: four grip ridges. Minis: the DS's raised lip across the top, with two
    // shallow grooves along it. Either way one mesh (one draw per cart).
    this.gripGeo = mini
      ? mergeGeometries([
        new THREE.BoxGeometry(W * 0.94, 0.05, D * 0.17).translate(0, H + 0.025, -D / 2 + D * 0.105),
        ...[0, 1].map((i) => new THREE.BoxGeometry(W * 0.8, 0.012, 0.025).translate(0, H + 0.056, -D / 2 + D * (0.07 + i * 0.07)))])
      : mergeGeometries([0, 1, 2, 3].map((i) => new THREE.BoxGeometry(W * 0.86, 0.06 * s, 0.08 * s).translate(0, H + 0.04 * s, -D / 2 + (0.16 + i * 0.13) * s)));
    this.labelGeo = new THREE.PlaneGeometry(LABEL_W, LABEL_D);
    // Selection outline: a slightly larger cart-shaped shell drawn from the inside (back faces),
    // so it shows as a rim around the cart and never as a plane over its neighbours.
    this.outlineGeo = new THREE.ExtrudeGeometry(roundedRect(W + 0.3 * s, D + 0.3 * s, 0.28 * s), { depth: H + 0.2 * s, bevelEnabled: false, curveSegments: 8 });
    this.outlineGeo.rotateX(-Math.PI / 2);
    this.ledGeo = new THREE.SphereGeometry(0.17 * Math.max(s, 0.8), 20, 12);
    this.boxShape = new CANNON.Box(new CANNON.Vec3(W / 2 + 0.03 * s, H / 2 + 0.03 * s, D / 2 + 0.03 * s));
  }

  /** Switch between the main board and the sandbox: the carts are dropped (the caller sets the
   *  other board's cards next), the size and floor change, and undo starts afresh. */
  setSandbox(on) {
    if (!!this.sandbox === on) return;
    this.setCards([]);
    this.sandbox = on;
    const m = on ? MINI : FULL;
    this.scale = m.s;
    setDims(m);
    this.buildGeometry();
    this.undoStack = []; this.redoStack = []; this.rest = null;
    if (on) {
      this.world.removeBody(this.floorBody);
      if (!this.sandBody) {
        const n = SAND_HALF * 2 / SAND_STEP + 1, data = [];
        for (let i = 0; i < n; i++) {
          data.push([]);
          for (let j = 0; j < n; j++) data[i].push(sandHeight(-SAND_HALF + i * SAND_STEP, SAND_HALF - j * SAND_STEP));
        }
        // Heightfield x/y run along world x/-z once turned flat; z is up.
        this.sandBody = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Heightfield(data, { elementSize: SAND_STEP }), material: this.sandMat });
        this.sandBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
        this.sandBody.position.set(-SAND_HALF, 0, SAND_HALF);
      }
      this.world.addBody(this.sandBody);
    } else {
      if (this.sandBody) this.world.removeBody(this.sandBody);
      this.world.addBody(this.floorBody);
    }
    this.paintFloor();
    this.invalidate(true);
  }

  /** Ask for a redraw; `shadows` also redraws the shadow map. */
  invalidate(shadows = false) {
    this.dirty = true;
    if (shadows && this.renderer) this.renderer.shadowMap.needsUpdate = true;
  }

  // ---------- cards ----------

  /** The groups on this board (group folder cards; see groups.js). Their projects come in
   *  through setCards like any other, with `card.parent` naming their group. */
  setGroups(groupCards) {
    this.zones.setGroups(this.sandbox ? [] : groupCards);
    this.racks.setGroups(this.sandbox ? [] : groupCards);
    this.invalidate();
  }

  /** How groups are drawn: `racks` (3D racks the carts stand in), `zones` (floor areas) or
   *  `none` (not at all: every cart is loose and Tidy ignores groups). */
  setGroupStyle(style, model = this.racks.model) {
    if (this.groupStyle === style && this.racks.model === model) return;
    this.iso.leave();
    const previous = this.racks.model;
    this.racks.setModel(model);
    if (previous !== this.racks.model && !this.sandbox) {
      // History contains absolute slot poses, invalid on a differently sized rack.
      this.undoStack = []; this.redoStack = []; this.rest = null;
    }
    this.groupStyle = style;
    this.zones.root.visible = style === 'zones';
    for (const it of this.zones.items.values()) it.sig = ''; // carts moved while they were away
    this.racks.setOn(style === 'racks');
    this.invalidate(true);
  }

  setRandomColors(on) {
    if (randomShells === on) return;
    randomShells = on;
    for (const c of this.carts.values()) this.updateCart(c, c.card);
  }

  setGroupSizing(fitVisible) {
    if (this.racks.fitVisible === fitVisible) return;
    this.racks.fitVisible = fitVisible;
    if (!this.racks.active()) return;
    this.racks.sync({ instant: true, resize: true });
    // History contains absolute slot poses for the previous size.
    this.undoStack = []; this.redoStack = []; this.rest = null;
    this.invalidate(true);
  }

  /** Groups shape the layout (not hidden by the `none` style, nor in the sandbox's lack of them). */
  grouping() {
    return this.groupStyle !== 'none' && this.zones.nodes.size > 0;
  }

  /** Cart size and Tidy spacing for the board shown now. */
  dims() {
    return { W, D, H, GAP_X, GAP_Z };
  }

  setCards(cards) {
    const seen = new Set();
    for (const card of cards) {
      seen.add(card.id);
      const cart = this.carts.get(card.id);
      if (cart) this.updateCart(cart, card);
      else this.carts.set(card.id, this.makeCart(card));
    }
    for (const [id, cart] of this.carts) {
      if (!seen.has(id)) {
        this.scene.remove(cart.group);
        cart.tex.dispose();
        for (const mat of [cart.bodyMat, cart.gripMat, cart.labelMat, cart.outline.material, cart.led.material]) mat.dispose();
        if (cart.inWorld) this.world.removeBody(cart.pbody);
        this.carts.delete(id);
      }
    }
    this.placeMissing();
    this.applyFilter();
    this.invalidate(true);
    if (this.selected && !this.carts.has(this.selected)) this.select(null);
    return []; // poses are saved through onMoved once the physics settles
  }

  makeCart(card) {
    // `group` follows the physics body (its centre); `inner` holds the meshes, base at y = 0.
    const group = new THREE.Group();
    const inner = new THREE.Group();
    inner.position.y = -REST + 0.035 * this.scale;
    group.add(inner);
    const color = new THREE.Color(shellOf(card));
    const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.05 });
    const body = new THREE.Mesh(this.bodyGeo, bodyMat);
    body.castShadow = true;
    body.receiveShadow = true;
    body.userData.id = card.id;

    const gripMat = new THREE.MeshStandardMaterial({ color: color.clone().multiplyScalar(0.7), roughness: 0.7 });
    inner.add(new THREE.Mesh(this.gripGeo, gripMat));

    const canvas = document.createElement('canvas');
    canvas.width = CANVAS_W; canvas.height = Math.round(CANVAS_W * LABEL_D / LABEL_W);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, this.maxAniso);
    const labelMat = new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); // rounded corners without the transparent pass; offset: no z-fighting with the body
    const dust = makeDust(card.id);
    applyDust(bodyMat, this.dustTexture, dust);
    applyDust(gripMat, this.dustTexture, dust);
    applyDust(labelMat, this.dustTexture, dust, true);
    const label = new THREE.Mesh(this.labelGeo, labelMat);
    label.rotation.x = -Math.PI / 2;
    label.position.set(0, H + 0.035 * this.scale, D / 2 - LABEL_D / 2 - LABEL_B);

    // Selection outline, stencil style: the selected cart marks its silhouette in the stencil
    // buffer (even where other carts hide it); this larger shell is then drawn over everything
    // except that silhouette, leaving a rim that's never clipped by neighbours or stacks.
    const outline = new THREE.Mesh(this.outlineGeo, new THREE.MeshBasicMaterial({
      color: this.accent.clone(), depthTest: false, depthWrite: false,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
    }));
    outline.position.y = -0.1 * this.scale;
    outline.renderOrder = 999;
    outline.visible = false;

    // Status light: shown while an agent session runs in this project.
    const led = new THREE.Mesh(this.ledGeo, new THREE.MeshBasicMaterial({ transparent: true }));
    led.position.set(W / 2 - 0.28 * this.scale, H + 0.38 * this.scale, -D / 2 + (this.sandbox ? D * 0.1 : 0.3));
    led.visible = false;

    inner.add(body, label, outline, led);
    this.scene.add(group);

    const pbody = new CANNON.Body({
      mass: 1, shape: this.boxShape, material: this.physMat,
      linearDamping: 0.08, angularDamping: 0.15, allowSleep: true, sleepSpeedLimit: 0.12, sleepTimeLimit: 0.4,
    });
    const cart = { card, group, inner, body, bodyMat, gripMat, label, labelMat, canvas, tex, outline, led, dust, live: null,
      pbody, inWorld: false, mode: 'free', target: new THREE.Vector3(), saved: '', rackNew: true };
    // Inside the sand but not planted (saved before the sandbox had ground): place it afresh.
    const buried = (p) => this.sandbox && p[1] < sandHeight(p[0], p[2]) + REST - 0.3;
    if (card.pose && !(buried(card.pose) && !this.isPlanted(new THREE.Vector3(...card.pose.slice(0, 3)), new THREE.Quaternion(...card.pose.slice(3, 7))))) {
      const [x, y, z, qx, qy, qz, qw] = card.pose;
      this.restore(cart, new THREE.Vector3(x, y, z), new THREE.Quaternion(qx, qy, qz, qw));
      cart.hasPos = true;
    } else if (this.sandbox) {
      // placeMissing plants it
    } else if (card.pos) {
      this.placeBody(cart, new THREE.Vector3(card.pos[0], REST, card.pos[1]), FLAT);
      cart.hasPos = true;
    }
    cart.saved = this.poseKey(cart, card.racked);
    this.updateCart(cart, card);
    return cart;
  }

  /** Refresh just these cards (a git or plan change seen by a background refresh). */
  updateCards(cards) {
    for (const card of cards) {
      const cart = this.carts.get(card.id);
      if (cart) this.updateCart(cart, card);
    }
  }

  updateCart(cart, card) {
    if (cart.card.last_active !== card.last_active || cart.card.git?.last_commit !== card.git?.last_commit ||
        cart.card.folder_modified !== card.folder_modified) cart.dust.shakenAt = null;
    cart.card = card;
    refreshDust(cart);
    const color = new THREE.Color(shellOf(card));
    cart.bodyMat.color.copy(color);
    cart.gripMat.color.copy(color).multiplyScalar(0.7);
    // The logo loads on its own; the label is drawn again once it has.
    const logo = card.settings?.logo ? this.h.logo?.(card, (id) => { const c = this.carts.get(id); if (c) this.updateCart(c, c.card); }) ?? null : null;
    drawLabel(cart.canvas, card, logo);
    cart.tex.needsUpdate = true;
    this.invalidate();
  }

  /** Agent status per card id: `busy`, `idle`, `blocked` or anything else; missing = no light. */
  setLive(statusById) {
    for (const [id, c] of this.carts) {
      const live = statusById.get(id) ?? null;
      if (c.live !== live && (c.live === 'busy' || live === 'busy')) {
        c.dust.lastBusy = Date.now() / 1000;
        c.dust.shakenAt = null;
        c.live = live;
        refreshDust(c);
      }
      c.live = live;
      this.paintLed(c);
    }
  }

  paintLed(c) {
    c.led.visible = !!c.live && c.group.visible;
    this.invalidate();
    if (!c.live || !this.statusColors) return;
    c.led.material.color.copy(this.statusColors[c.live] ?? this.statusColors.other);
  }

  // ---------- physics helpers ----------

  /** Height of the ground at (x, z): the table is 0, the sandbox's sand rolls. */
  ground(x, z) {
    return this.sandbox ? sandHeight(x, z) : 0;
  }

  /** Plunge a cart pin-side down into the sand at (x, z), or at an exact saved pose. It stays
   *  put (static) until picked up. */
  plant(c, x, z, pose = null) {
    let pos, quat;
    if (pose) { pos = pose.pos; quat = pose.quat; }
    else {
      quat = plantQuat(c.card.id);
      const pin = new THREE.Vector3(0, 0, D / 2).applyQuaternion(quat); // centre → bottom edge
      pos = new THREE.Vector3(x, sandHeight(x, z) - D * 0.18, z).sub(pin);
    }
    this.placeBody(c, pos, quat);
    c.pbody.type = CANNON.Body.STATIC;
    c.pbody.mass = 0;
    c.pbody.updateMassProperties();
    c.planted = true;
  }

  /** A saved pose standing up with the pin edge under the sand: a planted cart (a dropped one rests on top). */
  isPlanted(pos, quat) {
    if (!this.sandbox || new THREE.Vector3(0, 1, 0).applyQuaternion(quat).y > 0.85) return false; // planted carts stand up
    const pin = new THREE.Vector3(0, 0, D / 2).applyQuaternion(quat).add(pos);
    return pin.y < sandHeight(pin.x, pin.z) - 0.1;
  }

  /** Restore a saved pose: planted carts stay static, others go back to physics. */
  restore(c, pos, quat) {
    if (this.isPlanted(pos, quat)) this.plant(c, 0, 0, { pos, quat });
    else this.placeBody(c, pos, quat);
  }

  /** Put a cart down at (x, z) by itself (not dropped by hand): flat on the table, or planted. */
  setDown(c, x, z) {
    if (this.sandbox) this.plant(c, x, z);
    else this.placeBody(c, new THREE.Vector3(x, REST, z), FLAT);
  }

  /** Put a cart's body (and mesh) at a pose, at rest, under physics control. */
  placeBody(c, pos, quat) {
    c.mode = 'free';
    c.planted = false;
    c.pbody.type = CANNON.Body.DYNAMIC;
    c.pbody.mass = 1;
    c.pbody.updateMassProperties();
    c.pbody.collisionResponse = true;
    c.pbody.position.set(pos.x, pos.y, pos.z);
    c.pbody.quaternion.set(quat.x, quat.y, quat.z, quat.w);
    c.pbody.velocity.setZero();
    c.pbody.angularVelocity.setZero();
    c.pbody.wakeUp();
    c.group.position.copy(pos);
    c.group.quaternion.copy(quat);
    c.target.set(pos.x, 0, pos.z);
  }

  /** Take a cart out of the simulation's hands: it follows `target` and passes through others. */
  hold(c, mode) {
    if (mode !== 'slot') this.racks.release(c); // picked up, nudged or rewound: off its rack
    c.mode = mode;
    c.planted = false;
    c.pbody.type = CANNON.Body.KINEMATIC;
    c.pbody.collisionResponse = false;
    c.pbody.velocity.setZero();
    c.pbody.angularVelocity.setZero();
    // Whatever rested on it should fall when it leaves.
    for (const o of this.carts.values()) if (o !== c && o.inWorld) o.pbody.wakeUp();
  }

  /** Height of the highest free cart (or the sand) under a footprint centred at (x, z). 0 = the table. */
  topAt(x, z, except) {
    const hx = W / 2 * 0.92, hz = D / 2 * 0.92;
    let top = this.sandbox ? Math.max(...[[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => sandHeight(x + a * hx, z + b * hz))) : this.racks.topAt(x, z, hx, hz);
    for (const o of this.carts.values()) {
      if (o === except || !o.inWorld || o.mode !== 'free') continue;
      const b = o.pbody.aabb;
      o.pbody.updateAABB();
      if (b.lowerBound.x < x + hx && b.upperBound.x > x - hx && b.lowerBound.z < z + hz && b.upperBound.z > z - hz) {
        top = Math.max(top, b.upperBound.y);
      }
    }
    return top;
  }

  /** Let go of a ramming cart where it is, still moving at `v`: physics takes it from there. */
  fling(c, v) {
    c.liftIndex = 0;
    c.low = false;
    this.placeBody(c, c.group.position.clone(), c.group.quaternion.clone());
    const t = new THREE.Vector3(v.x, 0, v.z).multiplyScalar(THROW_BOOST).clampLength(0, THROW_SPEED);
    c.pbody.mass = THROW_MASS;
    c.pbody.updateMassProperties();
    c.pbody.velocity.set(t.x, 0, t.z);
    c.pbody.material = this.slideMat;
    c.sliding = true;
    c.handV = null;
    this.pendingSave = this.pendingSave || 1e-6;
  }

  /** Let go of a cart at (x, z): it lands flat on top of whatever is there, then physics decides. */
  drop(c, x, z) {
    c.liftIndex = 0;
    const y = this.topAt(x, z, c) + REST + 0.02;
    this.placeBody(c, new THREE.Vector3(x, y, z), FLAT);
    this.pendingSave = this.pendingSave || 1e-6;
  }

  poseKey(c, racked = c.racked) {
    const p = c.pbody.position, q = c.pbody.quaternion;
    return [p.x, p.y, p.z, q.x, q.y, q.z, q.w].map((v) => v.toFixed(2)).join(',') + (racked ? ':slot' : '');
  }

  /** Poses that changed since the last save, for onMoved. */
  changedPoses() {
    const out = [];
    for (const c of this.carts.values()) {
      if (c.mode !== 'free' || !c.hasPos) continue;
      const key = this.poseKey(c);
      if (key === c.saved) continue;
      c.saved = key;
      const p = c.pbody.position, q = c.pbody.quaternion;
      out.push({ id: c.card.id, x: p.x, z: p.z, racked: !!c.racked, pose: [p.x, p.y, p.z, q.x, q.y, q.z, q.w] });
    }
    out.push(...this.racks.changedPoses());
    return out;
  }

  // ---------- history ----------

  /** Where every placed cart is (or is headed): id → [x, y, z, qx, qy, qz, qw, asleep]. */
  snapshot() {
    const out = new Map();
    for (const c of this.carts.values()) {
      if (!c.hasPos) continue;
      const p = c.pbody.position, q = c.pbody.quaternion;
      const slot = c.mode === 'slot' && this.racks.slotPose(c); // headed for its rack slot
      out.set(c.card.id, c.mode === 'moving'
        ? [c.target.x, REST + (c.liftIndex ?? 0) * (H + 0.06), c.target.z, 0, 0, 0, 1, false]
        : slot ? [...slot.pos.toArray(), ...slot.quat.toArray(), true]
          : [p.x, p.y, p.z, q.x, q.y, q.z, q.w, c.pbody.sleepState === CANNON.Body.SLEEPING]);
    }
    this.racks.snapshot(out);
    return out;
  }

  /** Enough of a difference to count as a move (physics jitter doesn't). */
  differs(a, b) {
    return [0, 1, 2].some((i) => Math.abs(a[i] - b[i]) > 0.05)
      || Math.abs(a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6]) < 0.999;
  }

  /** Close off a history step if anything moved since the last one. Called before each move
   *  and once things settle, so a whole cascade of knocked carts undoes as one. */
  commit() {
    this.finishRewind();
    const now = this.snapshot();
    if (this.rest && [...now].some(([id, p]) => this.rest.has(id) && this.differs(this.rest.get(id), p))) {
      this.undoStack.push(this.rest);
      if (this.undoStack.length > HISTORY) this.undoStack.shift();
      this.redoStack = [];
    }
    this.rest = now;
  }

  /** Undo (-1) or redo (1). False when there's nothing to step to. */
  step(dir) {
    if (this.press?.dragging) return true;
    this.commit();
    const from = dir < 0 ? this.undoStack : this.redoStack;
    if (!from.length) return false;
    (dir < 0 ? this.redoStack : this.undoStack).push(this.rest);
    this.rest = from.pop();
    const now = this.snapshot();
    for (const [id, p] of this.rest) {
      const c = this.carts.get(id);
      if (!c || !now.has(id) || !this.differs(now.get(id), p)) { if (!c) this.racks.rewind(id, p, this.rest); continue; }
      if (this.racks.rewind(id, p, this.rest)) continue; // stays in (or goes back into) its rack
      this.hold(c, 'rewind');
      c.restore = p;
    }
    // hold() wakes everything; the carts staying put mustn't sag while the others fly back.
    for (const c of this.carts.values()) if (c.mode === 'free') c.pbody.sleep();
    this.invalidate(true);
    return true;
  }

  /** Put rewinding carts exactly where the history had them. */
  finishRewind() {
    const list = [...this.carts.values()].filter((c) => c.mode === 'rewind');
    if (!list.length) return;
    for (const c of list) {
      const p = c.restore;
      this.restore(c, new THREE.Vector3(p[0], p[1], p[2]), new THREE.Quaternion(p[3], p[4], p[5], p[6]));
    }
    for (const [id, p] of this.rest) if (p[7]) this.carts.get(id)?.pbody.sleep();
    this.pendingSave = 1e-6;
    this.invalidate(true);
  }

  /** Give unplaced cartridges a spot in rows below the others. */
  placeMissing() {
    const all = [...this.carts.values()];
    const missing = all.filter((c) => !c.hasPos);
    if (!missing.length) return;
    if (missing.length === all.length) { this.tidy({ animate: false }); return; }
    let maxZ = -Infinity, minX = Infinity;
    for (const c of all) if (c.hasPos) { maxZ = Math.max(maxZ, c.target.z); minX = Math.min(minX, c.target.x); }
    const nodes = this.grouping() ? this.zones.nodes : new Map();
    let grouped = missing.filter((c) => nodes.has(c.card.parent));
    if (this.racks.active()) { for (const c of grouped) { c.hasPos = true; c.racked = true; } grouped = []; } // into their racks
    const loose = missing.filter((c) => !nodes.has(c.card.parent));
    loose.forEach((c, i) => {
      c.hasPos = true;
      this.setDown(c, minX + (i % 8) * GAP_X, maxZ + GAP_Z * (1 + Math.floor(i / 8)));
    });
    if (loose.length) maxZ += GAP_Z * Math.ceil(loose.length / 8);
    if (grouped.length) this.placeGrouped(grouped, all.filter((c) => c.hasPos && !grouped.includes(c)), minX, maxZ);
    this.pendingSave = this.pendingSave || 1e-6;
  }

  /** New carts in groups (a folder just made a group, or a new project in one): laid out as
   *  their groups' block, where the group's own cart was if that spot is free, else below
   *  everything at (minX, maxZ). */
  placeGrouped(list, placed, minX, maxZ) {
    const nodes = this.zones.nodes;
    const involved = new Set();
    for (const c of list) for (let k = c.card.parent; k; k = nodes.get(k)?.parent) involved.add(k);
    const lay = tidyLayout(list, [...involved].map((k) => nodes.get(k).card), this.dims());
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const [x, z] of lay.values()) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
    const m = ZONE.PAD + W / 2, top = ZONE.LABEL * involved.size + m; // room for the areas' edges and tabs
    const free = (dx, dz) => !placed.some((c) => c.target.x > x0 + dx - m - GAP_X && c.target.x < x1 + dx + m + GAP_X
      && c.target.z > z0 + dz - top - GAP_Z && c.target.z < z1 + dz + m + GAP_Z);
    const home = [...involved].map((k) => nodes.get(k).card).find((g) => !g.parent && g.pos)?.pos;
    let dx, dz;
    if (home && free(home[0] - x0, home[1] - z0)) { dx = home[0] - x0; dz = home[1] - z0; }
    else { dx = (Number.isFinite(minX) ? minX : 0) - x0; dz = (Number.isFinite(maxZ) ? maxZ + GAP_Z : 0) + top - z0; }
    for (const [c, [x, z]] of lay) { c.hasPos = true; this.setDown(c, x + dx, z + dz); }
  }

  /** Line up visible cartridges by name, flat on the table; group shelves are packed as blocks and
   *  their carts go back in. Saved once they land. */
  tidy({ animate = true } = {}) {
    if (this.press?.dragging) return [];
    if (animate) this.commit();
    const now = Date.now();
    for (const c of this.carts.values()) {
      c.dust.shakenAt = null;
      refreshDust(c, now);
    }
    const list = [...this.carts.values()]
      .filter((c) => c.group.visible || (!c.card.hidden && this.activeOk(c.card))) // not the ones the date filter hides (D46)
      .sort((a, b) => a.card.name.toLowerCase().localeCompare(b.card.name.toLowerCase()));
    let cols = Math.max(1, Math.ceil(Math.sqrt(list.length * 1.5)));
    let rows = Math.ceil(list.length / cols);
    const spots = new Map();
    if (this.grouping()) {
      // With groups: each group's carts as a block (groups.js); hidden ones still go below.
      // As racks, every member goes back in and each rack is one block.
      const racks = this.racks.active() ? this.racks.prepareTidy(animate) : null;
      const lay = tidyLayout(list, [...this.zones.nodes.values()].filter((n) => (this.showHidden || !this.zones.hiddenChain(n)) && this.groupActive(n)).map((n) => n.card), this.dims(), racks);
      let maxZ = 0;
      const emptied = [];
      for (const [key, xz] of lay.empty ?? []) {
        const card = this.zones.nodes.get(key)?.card;
        if (!card) continue;
        card.pos = xz; emptied.push({ id: card.id, x: xz[0], z: xz[1], pose: null });
        maxZ = Math.max(maxZ, xz[1] + D / 2);
      }
      if (emptied.length) this.h.onMoved?.(emptied);
      for (const [c, xz] of lay) {
        if (typeof c === 'string') { this.racks.placeTidy(c, xz, animate); maxZ = Math.max(maxZ, xz[1] + racks.get(c).h); continue; }
        spots.set(c, xz); maxZ = Math.max(maxZ, xz[1]);
      }
      cols = Math.max(cols, 8);
      rows = 2 * Math.ceil(maxZ / GAP_Z) + 1;
    } else {
      list.forEach((c, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        spots.set(c, [(col - (cols - 1) / 2) * GAP_X, (row - (rows - 1) / 2) * GAP_Z]);
      });
    }
    // Hidden ones go in a row below, so they don't overlap when shown.
    [...this.carts.values()].filter((c) => !list.includes(c) && !c.racked).forEach((c, i) => {
      spots.set(c, [(i % cols - (cols - 1) / 2) * GAP_X, ((rows + 1 + Math.floor(i / cols)) - (rows - 1) / 2) * GAP_Z]);
    });
    for (const [c, [x, z]] of spots) {
      c.hasPos = true;
      if (animate && c.group.visible && !this.sandbox) {
        c.target.set(x, 0, z);
        this.hold(c, 'moving');
      } else {
        this.setDown(c, x, z); // the sandbox replants at once
      }
    }
    this.pendingSave = this.pendingSave || 1e-6;
    this.fit(animate);
    return [];
  }

  // ---------- filter / selection ----------

  setFilter({ query = this.query, showHidden = this.showHidden, within = this.within } = {}) {
    const retidy = within !== this.within && !this.sandbox && this.carts.size > 0;
    this.query = query.trim().toLowerCase();
    this.showHidden = showHidden;
    this.within = within;
    this.zones.showHidden = showHidden;
    this.applyFilter();
    // Pack before the next render so newly visible carts never stretch their floor areas.
    if (retidy) this.tidy({ animate: false });
  }

  /** Active recently enough (D27)? Projects with no sign of work at all count as old. */
  activeOk(card) {
    return !this.within || (card.last_active ?? 0) >= Date.now() / 1000 - this.within;
  }

  /** Does a group (or subgroup) have a project that passes the activity filter? Empty ones go too. */
  groupActive(n) {
    if (!this.within) return true;
    for (const c of this.carts.values()) {
      if (this.activeOk(c.card) && (c.card.parent === n.key || c.card.parent?.startsWith(`${n.key}/`))) return true;
    }
    return false;
  }

  matches(card) {
    if (!this.query) return true;
    return card.name.toLowerCase().includes(this.query)
      || (card.next_step ?? '').toLowerCase().includes(this.query);
  }

  applyFilter() {
    let shown = 0, matched = 0;
    for (const c of this.carts.values()) {
      const visible = (!c.card.hidden || this.showHidden) && this.activeOk(c.card);
      c.group.visible = visible;
      // Hidden carts leave the simulation (anything on them falls); shown ones come back.
      if (visible && !c.inWorld && this.iso.has(c)) { this.world.addBody(c.pbody); c.inWorld = true; c.pbody.wakeUp(); }
      if (!visible && c.inWorld) { this.world.removeBody(c.pbody); c.inWorld = false; for (const o of this.carts.values()) if (o.inWorld) o.pbody.wakeUp(); }
      this.paintLed(c);
      if (!visible) continue;
      shown++;
      const m = this.matches(c.card);
      if (m) matched++;
      // Only dimmed carts go through the (slower, sorted) transparent pass.
      for (const mat of [c.bodyMat, c.gripMat, c.labelMat]) {
        if (mat.transparent !== !m) { mat.transparent = !m; mat.needsUpdate = true; }
        mat.opacity = m ? 1 : 0.15;
      }
      c.body.castShadow = m;
      c.match = m;
    }
    this.racks.sync({ resize: true }); // hidden carts leave their racks, shown ones go back
    this.invalidate(true);
    this.h.onCount?.({ total: this.carts.size, shown, matched });
  }

  visibleCarts() {
    return [...this.carts.values()].filter((c) => c.group.visible && this.iso.has(c));
  }

  /** Select one cart (or none), clearing any multi-selection. */
  select(id) {
    this.setSelection(id && this.carts.has(id) ? [id] : [], id);
  }

  /** Replace the selection. `primary` is the one the side panel shows (defaults to the last). */
  setSelection(ids, primary = ids[ids.length - 1]) {
    const before = this.selected;
    this.multi = new Set(ids.filter((id) => this.carts.has(id)));
    this.selected = this.multi.has(primary) ? primary : [...this.multi].pop() ?? null;
    for (const c of this.carts.values()) this.highlight(c, this.multi.has(c.card.id));
    this.invalidate();
    const cart = this.selected && this.carts.get(this.selected);
    if (this.selected !== before) this.h.onSelect?.(cart ? cart.card : null);
    this.h.onMulti?.(this.selectedCards());
  }

  /** Ctrl+click: add or remove one cart. */
  toggleSelected(id) {
    const ids = [...this.multi];
    if (this.multi.has(id)) this.setSelection(ids.filter((x) => x !== id), this.selected === id ? undefined : this.selected);
    else this.setSelection([...ids, id], id);
  }

  selectAll() {
    this.setSelection(this.visibleCarts().filter((c) => c.match !== false).map((c) => c.card.id), this.selected);
  }

  selectedCards() {
    return [...this.multi].map((id) => this.carts.get(id)?.card).filter(Boolean);
  }

  highlight(c, on) {
    if (c.outline.visible === on) return;
    c.outline.visible = on;
    this.markStencil(c, on);
    if (on) c.bodyMat.emissive.copy(c.bodyMat.color).multiplyScalar(0.2);
    else c.bodyMat.emissive.setHex(0);
  }

  /** The carts a move applies to: the whole selection if `c` is in it, else just `c`. */
  groupFor(c) {
    if (!this.multi.has(c.card.id) || this.multi.size < 2) return [c];
    return [...this.multi].map((id) => this.carts.get(id)).filter((x) => x && x.group.visible);
  }

  /** Lift order inside a moved group: lowest first, so stacks keep their order. */
  orderGroup(group) {
    group.sort((a, b) => a.group.position.y - b.group.position.y);
    group.forEach((c, i) => { c.liftIndex = i; });
    return group;
  }

  /** Targets for a dragged group, around the grabbed cart (which stays under the pointer).
   *  No mode: the layout it had when picked up. `line` and `grid` run along the table axes
   *  nearest to the screen's; `stack` piles everything on one spot. */
  arrange(pr) {
    if (!pr.point) return;
    const mode = pr.group.length > 1 ? pr.mode : null;
    const ax = pr.point.x + pr.offset.x, az = pr.point.z + pr.offset.z;
    const snap = (v) => (Math.abs(v.x) >= Math.abs(v.z) ? new THREE.Vector3(Math.sign(v.x), 0, 0) : new THREE.Vector3(0, 0, Math.sign(v.z)));
    const right = snap(this.toWorld(1, 0)), down = snap(this.toWorld(0, 1));
    const gap = (axis) => (axis.x ? GAP_X : GAP_Z);
    const slots = new Map(); // cart → [column, row]
    if (mode === 'line' || mode === 'grid') {
      // Keep the order they had on screen: left to right, or row by row.
      const across = (c) => pr.rel.get(c).dot(right), back = (c) => pr.rel.get(c).dot(down);
      const list = [...pr.group];
      const cols = mode === 'line' ? list.length : Math.ceil(Math.sqrt(list.length));
      if (mode === 'grid') list.sort((a, b) => back(a) - back(b));
      for (let i = 0; i < list.length; i += cols) {
        list.slice(i, i + cols).sort((a, b) => across(a) - across(b)).forEach((c, col) => slots.set(c, [col, i / cols]));
      }
    }
    const [col0, row0] = slots.get(pr.cart) ?? [0, 0];
    for (const c of pr.group) {
      c.liftIndex = mode === 'line' || mode === 'grid' ? 0 : pr.lift.get(c);
      if (!mode) c.target.set(ax + pr.rel.get(c).x, 0, az + pr.rel.get(c).z);
      else {
        const [col, row] = slots.get(c) ?? [0, 0];
        c.target.set(ax, 0, az)
          .addScaledVector(right, (col - col0) * gap(right))
          .addScaledVector(down, (row - row0) * gap(down));
      }
    }
    this.invalidate();
  }

  /** Selection box: draw it and select every visible cart whose centre is inside (plus the base set). */
  updateBox() {
    const b = this.boxSel;
    const x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1), w = Math.abs(b.x1 - b.x0), h = Math.abs(b.y1 - b.y0);
    Object.assign(this.boxEl.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    this.boxEl.hidden = false;
    const W2 = this.el.clientWidth, H2 = this.el.clientHeight, v = new THREE.Vector3();
    this.camera.updateMatrixWorld();
    const inside = [];
    for (const c of this.visibleCarts()) {
      if (c.match === false) continue;
      v.copy(c.group.position).project(this.camera);
      const sx = (v.x + 1) / 2 * W2, sy = (1 - v.y) / 2 * H2;
      if (sx >= x && sx <= x + w && sy >= y && sy <= y + h) inside.push(c.card.id);
    }
    this.setSelection([...new Set([...b.base, ...inside])], this.selected ?? inside[0]);
  }

  /** The selected cart writes 1 into the stencil over its whole silhouette, hidden parts included. */
  markStencil(c, on) {
    for (const m of [c.bodyMat, c.gripMat, c.labelMat]) {
      m.stencilWrite = on;
      m.stencilRef = 1;
      m.stencilFunc = THREE.AlwaysStencilFunc;
      m.stencilZPass = m.stencilZFail = THREE.ReplaceStencilOp;
    }
  }

  /** Fit the sun's shadow box tightly around the visible carts (sharper, smaller shadow map area). */
  fitShadow() {
    const box = new THREE.Box3();
    for (const c of this.carts.values()) if (c.group.visible) box.expandByPoint(c.group.position);
    this.racks.expandBox(box);
    if (box.isEmpty()) box.set(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 0, 5));
    box.expandByScalar(3);
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2;
    const dist = radius + 20;
    this.sun.position.copy(center).addScaledVector(this.sunDir, dist);
    this.sun.target.position.copy(center);
    this.sun.target.updateMatrixWorld();
    const cam = this.sun.shadow.camera;
    Object.assign(cam, { left: -radius, right: radius, top: radius, bottom: -radius, near: dist - radius - 5, far: dist + radius + 5 });
    cam.updateProjectionMatrix();
  }

  /** Keyboard selection: nearest visible cartridge in a screen direction. */
  selectDir(sx, sz) {
    const w = this.toWorld(sx, sz);
    const dx = w.x, dz = w.z;
    const list = this.visibleCarts().filter((c) => c.match !== false);
    if (!list.length) return;
    const cur = this.selected && this.carts.get(this.selected);
    if (!cur) {
      list.sort((a, b) => a.target.z - b.target.z || a.target.x - b.target.x);
      this.select(list[0].card.id);
      return this.ensureInView(list[0]);
    }
    let best = null, bestScore = Infinity;
    for (const c of list) {
      if (c === cur) continue;
      const vx = c.target.x - cur.target.x, vz = c.target.z - cur.target.z;
      const along = vx * dx + vz * dz;
      if (along <= 0.3) continue;
      const across = Math.abs(vx * dz - vz * dx);
      const score = along + across * 2.5;
      if (score < bestScore) { bestScore = score; best = c; }
    }
    if (best) { this.select(best.card.id); this.ensureInView(best); }
  }

  /** Keyboard move of the selected cartridge by one grid step; it lands on whatever is there. */
  nudge(sx, sz) {
    const cart = this.selected && this.carts.get(this.selected);
    if (!cart) return [];
    this.commit();
    // screen direction → nearest grid axis on the table
    const w = this.toWorld(sx, sz);
    const [dx, dz] = Math.abs(w.x) >= Math.abs(w.z) ? [Math.sign(w.x), 0] : [0, Math.sign(w.z)];
    for (const c of this.orderGroup(this.groupFor(cart))) {
      c.target.x += dx * GAP_X;
      c.target.z += dz * GAP_Z;
      this.hold(c, 'moving');
    }
    this.ensureInView(cart);
    return [];
  }

  // ---------- camera ----------

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  fit(animate = true) {
    const list = this.visibleCarts();
    if (!list.length) return;
    const box = new THREE.Box3();
    for (const c of list) if (!c.racked) box.expandByPoint(c.target); // racked ones may still be on their way
    box.expandByVector(new THREE.Vector3(W, 0, D));
    this.racks.expandBox(box);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const needH = size.z * 0.85 + 2;
    const needW = (size.x + 2) / this.camera.aspect;
    const dist = Math.max(needH, needW) / (2 * Math.tan(vfov / 2)) + 4;
    this.camGoal = { target: center.setY(0), dist: THREE.MathUtils.clamp(dist, this.sandbox ? 14 : 8, 140) };
    if (!animate) { this.camTarget.copy(this.camGoal.target); this.camDist = this.camGoal.dist; this.camGoal = null; }
  }

  /** Pixels on the left covered by an overlay panel; selection keeps clear of them. */
  setLeftInset(px) {
    this.leftInset = px;
  }

  // ---------- view angle ----------

  /** Camera rotation `az` (degrees around the table) and tilt `el` (3° nearly level … 90° straight down). */
  setView({ az, el }, notify = true) {
    this.view = { az: ((az % 360) + 360) % 360, el: THREE.MathUtils.clamp(el, ...TILT) };
    const a = THREE.MathUtils.degToRad(this.view.az), e = THREE.MathUtils.degToRad(this.view.el);
    this.camDir.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
    // The camera's own up (square to its view), so looking straight down keeps "away" at the top.
    this.camera.up.set(-Math.sin(a) * Math.sin(e), Math.cos(e), -Math.cos(a) * Math.sin(e));
    this.dirty = true;
    if (notify) this.h.onView?.(this.view);
  }

  tilt(deg) { this.setView({ az: this.view.az, el: this.view.el + deg }); }
  rotate(deg) { this.setView({ az: this.view.az + deg, el: this.view.el }); }

  /** Back to the default angle (`defaultView`, set from Settings, else DEFAULT_VIEW), framing the whole board. */
  resetView() {
    this.setView(this.defaultView ?? DEFAULT_VIEW);
    this.fit();
  }

  /** Screen right and screen up ("away") as directions on the table. */
  axes() {
    const a = THREE.MathUtils.degToRad(this.view.az);
    return { right: new THREE.Vector3(Math.cos(a), 0, -Math.sin(a)), fwd: new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)) };
  }

  /** A screen direction (dx right, dz down) as a table direction. */
  toWorld(dx, dz) {
    const { right, fwd } = this.axes();
    return right.multiplyScalar(dx).addScaledVector(fwd, -dz);
  }

  ensureInView(cart) {
    this.camera.updateMatrixWorld();
    const p = cart.target.clone().project(this.camera);
    const inset = ((this.leftInset ?? 0) / this.el.clientWidth) * 2;
    if (p.x < -0.85 + inset || p.x > 0.85 || Math.abs(p.y) > 0.85) {
      const shift = ((this.leftInset ?? 0) / 2) * this.worldPerPixel();
      this.camGoal = { target: new THREE.Vector3(cart.target.x - shift, 0, cart.target.z), dist: this.camDist };
    }
  }

  zoom(deltaY) {
    this.camGoal = null;
    this.lastZoom = performance.now();
    this.camDist = THREE.MathUtils.clamp(this.camDist * Math.exp(deltaY * 0.0012), 6, 160);
    this.invalidate();
  }

  worldPerPixel() {
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    return (2 * this.camDist * Math.tan(vfov / 2)) / this.el.clientHeight;
  }

  // ---------- pointer ----------

  /** The table point under a screen position (clientX/Y), or null. */
  floorAt(x, y) {
    this.setPointer({ clientX: x, clientY: y });
    return this.floorPoint();
  }

  /** Put a cart down at (x, z): planted on the sandbox, flat on the table otherwise (a new project). */
  placeAt(id, x, z) {
    const c = this.carts.get(id);
    if (!c) return;
    c.hasPos = true;
    if (this.sandbox) this.plant(c, x, z);
    else this.drop(c, x, z);
    this.pendingSave = this.pendingSave || 1e-6;
    this.invalidate(true);
  }

  setPointer(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
  }

  pick() {
    const bodies = this.visibleCarts().filter((c) => c.match !== false).map((c) => c.body);
    const hit = this.raycaster.intersectObjects(bodies, false)[0];
    return hit ? this.carts.get(hit.object.userData.id) : null;
  }

  floorPoint() {
    const p = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.floor, p) ? p : null;
  }

  onDown(e) {
    this.el.focus();
    this.setPointer(e);
    if (e.button === 1) {
      e.preventDefault(); // no middle-click autoscroll
      // Double-tap middle: reset the view.
      const now = performance.now(), m = this.lastMiddle;
      if (!e.shiftKey && now - m.t < 350 && Math.hypot(e.clientX - m.x, e.clientY - m.y) < 8) {
        this.lastMiddle = { t: 0, x: 0, y: 0 };
        this.resetView();
        return;
      }
      this.lastMiddle = { t: now, x: e.clientX, y: e.clientY };
    }
    if (e.button === 1 && e.shiftKey) {
      this.renderer.domElement.setPointerCapture(e.pointerId);
      this.orbit = { x: e.clientX, y: e.clientY, v0: { ...this.view } };
      return;
    }
    const hit = this.pick();
    const cart = e.button === 0 ? hit : null;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    const add = e.ctrlKey || e.metaKey;
    // Ctrl on an already selected group falls through: dragging moves it (onUp still toggles on a click).
    const dragGroup = cart && this.multi.size > 1 && this.multi.has(cart.card.id);
    // A group's name tab (or rack sign): select every cart in it (then drag any of them to move the group).
    const zone = hit || this.iso.on || this.groupStyle === 'none' ? null : this.groupStyle === 'racks' ? this.racks.pick(this.raycaster) : this.zones.pick(this.raycaster);
    // Ctrl-click adds the whole group to the selection; a plain press on the tab or sign drags the
    // group like the rest of it (a click without a drag selects it).
    if (e.button === 0 && !cart && zone?.tab && zone.card && add) {
      this.h.onGroupPick?.(zone.card, add);
      return;
    }
    if (e.button === 0 && !cart && zone?.rack && !add) {
      // Grabbing a rack moves it with the carts in it (a click selects the group).
      const p = this.floorPoint() ?? zone.rack.goal.clone();
      this.press = { rack: zone.rack, card: zone.card, x: e.clientX, y: e.clientY, dragging: false,
        offset: new THREE.Vector3(zone.rack.goal.x - p.x, 0, zone.rack.goal.z - p.z) };
      this.h.onHover?.(null);
      return;
    }
    if (e.button === 0 && !cart && zone && !zone.rack && zone.card && !add) {
      // Grabbing a flat group's area moves it with every cart in it (a click selects the group).
      const name = zone.card.name;
      const members = this.visibleCarts().filter((c) => c.card.parent === name || c.card.parent?.startsWith(`${name}/`));
      const p = this.floorPoint();
      if (members.length && p) {
        const pivot = members.reduce((a, b) => (a.target.distanceToSquared(p) <= b.target.distanceToSquared(p) ? a : b));
        const group = this.orderGroup([...members]);
        this.press = { cart: pivot, group, zoneCard: zone.card, x: e.clientX, y: e.clientY, dragging: false, add: false,
          lift: new Map(group.map((c, i) => [c, i])),
          start: new Map(group.map((c) => [c, { pos: c.group.position.clone(), quat: c.group.quaternion.clone() }])),
          rel: new Map(group.map((c) => [c, new THREE.Vector3(c.target.x - pivot.target.x, 0, c.target.z - pivot.target.z)])),
          offset: new THREE.Vector3(pivot.target.x - p.x, 0, pivot.target.z - p.z) };
        this.h.onHover?.(null);
        return;
      }
      if (!add) {
        // An empty group has no carts to drag: its own spot (card.pos) moves instead.
        const p = this.floorPoint(), at = zone.card.pos;
        if (p && at) {
          this.press = { empty: zone.card, x: e.clientX, y: e.clientY, dragging: false, offset: [at[0] - p.x, at[1] - p.z] };
          this.h.onHover?.(null);
          return;
        }
      }
      if (zone.tab) { this.h.onGroupPick?.(zone.card, false); return; } // an empty group without a spot: just select it
    }
    if (e.button === 0 && ((add && !dragGroup) || !cart)) {
      // Left-drag on the table draws a selection box; with Ctrl it adds to the selection.
      // Ctrl+click on a cart toggles it.
      const rect = this.el.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      this.boxSel = { x0: x, y0: y, x1: x, y1: y, base: add ? [...this.multi] : [], add, cart: add ? cart : null, moved: false };
      this.h.onHover?.(null);
      return;
    }
    if (cart) {
      const p = this.floorPoint() ?? cart.target.clone();
      const group = this.orderGroup(this.groupFor(cart));
      this.press = { cart, group, x: e.clientX, y: e.clientY, dragging: false, add,
        lift: new Map(group.map((c, i) => [c, i])),
        start: new Map(group.map((c) => [c, { pos: c.group.position.clone(), quat: c.group.quaternion.clone() }])),
        rel: new Map(group.map((c) => [c, new THREE.Vector3(c.target.x - cart.target.x, 0, c.target.z - cart.target.z)])),
        offset: new THREE.Vector3(cart.target.x - p.x, 0, cart.target.z - p.z) };
    } else {
      this.camGoal = null;
      this.pan = { x: e.clientX, y: e.clientY, t0: this.camTarget.clone(), moved: false, button: e.button, hit, zone };
    }
    this.h.onHover?.(null);
  }

  onMove(e) {
    this.setPointer(e);
    if (this.orbit) {
      const o = this.orbit;
      this.setView({ az: o.v0.az - (e.clientX - o.x) * 0.3, el: o.v0.el + (e.clientY - o.y) * 0.25 }, false);
      return;
    }
    if (this.boxSel) {
      const b = this.boxSel, rect = this.el.getBoundingClientRect();
      b.x1 = e.clientX - rect.left; b.y1 = e.clientY - rect.top;
      if (Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > 4) b.moved = true;
      if (b.moved) this.updateBox();
      return;
    }
    if (this.press?.rack) {
      const pr = this.press;
      if (!pr.dragging && Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > 4) {
        this.commit();
        pr.dragging = true;
        this.racks.grab(pr.rack);
      }
      const p = pr.dragging && this.floorPoint();
      if (p) { this.racks.moveRack(pr.rack, p.x + pr.offset.x, p.z + pr.offset.z); this.invalidate(); }
      return;
    }
    if (this.press?.empty) {
      const pr = this.press;
      if (!pr.dragging && Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > 4) { this.commit(); pr.dragging = true; this.h.onGroupPick?.(pr.empty, false); }
      const p = pr.dragging && this.floorPoint();
      if (p) { pr.empty.pos = [p.x + pr.offset[0], p.z + pr.offset[1]]; this.invalidate(true); }
      return;
    }
    if (this.press) {
      const pr = this.press;
      if (!pr.dragging && Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > 4) {
        this.commit();
        pr.dragging = true;
        for (const c of pr.group) this.hold(c, 'held');
        if (!pr.zoneCard) pr.shake = { x: pr.x, y: pr.y, dx: 0, dy: 0, at: performance.now(), turns: 0 };
        if (pr.zoneCard) this.h.onGroupPick?.(pr.zoneCard, false);
        else if (!this.multi.has(pr.cart.card.id)) this.select(pr.cart.card.id);
      }
      if (pr.dragging) {
        if (pr.shake && shakeStroke(pr.shake, e.clientX, e.clientY, performance.now())) {
          const now = Date.now();
          for (const c of pr.group) {
            c.dust.shakenAt = now;
            if (refreshDust(c, now)) this.invalidate();
          }
        }
        pr.point = this.floorPoint() ?? pr.point;
        pr.mode = pr.zoneCard ? null : arrangeMode(e); // a moved area keeps its layout
        this.arrange(pr);
        this.racks.hover(pr.cart);
        if (pr.group.length === 1) this.racks.aim(pr.cart, e.clientX, e.clientY); else this.racks.showSpot(null);
        this.h.onDragOver?.(pr.cart.card, document.elementFromPoint(e.clientX, e.clientY));
      }
      return;
    }
    if (this.pan) {
      const k = this.worldPerPixel();
      const dx = e.clientX - this.pan.x, dy = e.clientY - this.pan.y;
      if (Math.hypot(dx, dy) > 3) this.pan.moved = true;
      const { right, fwd } = this.axes();
      this.camTarget.copy(this.pan.t0).addScaledVector(right, -dx * k).addScaledVector(fwd, (dy * k) / Math.max(this.camDir.y, 0.25)); // near level, don't fling the view
      this.invalidate();
      return;
    }
    const cart = this.pick();
    const rack = !cart && !this.iso.on && this.groupStyle === 'racks' && this.racks.pick(this.raycaster);
    this.renderer.domElement.style.cursor = cart || (rack && !rack.tab) ? 'grab' : rack ? 'pointer' : 'default';
    this.h.onHover?.(cart ? cart.card : null, e.clientX, e.clientY);
  }

  onUp(e) {
    if (this.boxSel) {
      const b = this.boxSel;
      this.boxSel = null;
      this.boxEl.hidden = true;
      if (!b.moved && b.cart) this.toggleSelected(b.cart.card.id);
      else if (!b.moved && !b.add) { this.select(null); this.iso.up(); } // plain click on the table clears the selection (and goes up a level when a group is open)
      return;
    }
    if (this.orbit) {
      this.orbit = null;
      this.h.onView?.(this.view);
      return;
    }
    if (this.press?.rack) {
      const pr = this.press;
      this.press = null;
      if (pr.dragging) { this.racks.putDown(pr.rack); this.click(); }
      else this.h.onGroupPick?.(pr.card, false);
      return;
    }
    if (this.press?.empty) {
      const pr = this.press, [x, z] = pr.empty.pos;
      this.press = null;
      if (pr.dragging) { this.h.onMoved?.([{ id: pr.empty.id, x, z, pose: null }]); this.click(); }
      else this.h.onGroupPick?.(pr.empty, false);
      return;
    }
    if (this.press) {
      const pr = this.press;
      this.press = null;
      if (pr.dragging) {
        this.racks.hover(null);
        this.h.onDragOver?.(null, null);
        const over = document.elementFromPoint(e.clientX, e.clientY);
        const cards = pr.group.map((c) => c.card);
        if (over && over !== this.renderer.domElement && this.h.onDropOut?.(cards, over)) {
          // dropped on the console: back where they were
          for (const c of pr.group) { const st = pr.start.get(c); this.placeBody(c, st.pos, st.quat); }
        } else {
          for (const c of pr.group) {
            // Let go while ramming: it keeps its speed and slides off (a throw).
            if (c.low && c.handV) this.fling(c, c.handV);
            else if (!this.racks.claim(c)) this.drop(c, c.target.x, c.target.z); // lowest first: stacks keep their order
          }
          this.racks.showSpot(null);
          this.click();
        }
      } else if (pr.zoneCard) {
        this.h.onGroupPick?.(pr.zoneCard, false);
      } else if (pr.add) {
        this.toggleSelected(pr.cart.card.id);
      } else {
        this.select(pr.cart.card.id);
      }
    } else if (this.pan) {
      const pn = this.pan;
      this.pan = null;
      // A right-click that didn't pan opens the context menu, for the selection or the table.
      if (!pn.moved && pn.button === 2) {
        if (pn.hit && !this.multi.has(pn.hit.card.id)) this.select(pn.hit.card.id);
        // On a group's area (not a cart): the menu is for the group folder.
        const cards = pn.hit ? this.selectedCards() : pn.zone?.card ? [pn.zone.card] : [];
        this.h.onContext?.({ cards, x: e.clientX, y: e.clientY });
      }
    }
  }

  click() {
    if (!this.sound) return;
    try {
      const ac = this.ac ??= new AudioContext();
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(1500, ac.currentTime);
      o.frequency.exponentialRampToValueAtTime(500, ac.currentTime + 0.04);
      g.gain.setValueAtTime(0.04, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.06);
      o.connect(g).connect(ac.destination);
      o.start(); o.stop(ac.currentTime + 0.07);
    } catch { /* audio is optional */ }
  }

  // ---------- loop ----------

  frame() {
    const now = performance.now();
    this.stats.loops++;
    if (now >= this.nextDustTick) {
      this.nextDustTick = now + DUST_TICK_MS;
      const wallTime = Date.now();
      for (const c of this.carts.values()) {
        if (refreshDust(c, wallTime) && c.group.visible) this.dirty = true;
      }
    }
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const k = 1 - Math.exp(-dt * 14);
    const t = this.clock.elapsedTime;
    const goal = new THREE.Vector3();
    const arrived = [];
    let moving = false;
    let rewinding = false, rewound = true;
    if (this.racks.needSync) this.racks.sync();
    if (this.racks.update(dt)) moving = true;

    // Held and moving carts follow their target; the simulation sees them as kinematic ghosts.
    for (const c of this.carts.values()) {
      if (c.mode === 'free') continue;
      moving = true;
      if (c.mode === 'slot') { this.racks.follow(c, k); continue; } // flying into its rack slot
      if (c.mode === 'rewind') {
        const p = c.restore;
        goal.set(p[0], p[1], p[2]);
        const q = new THREE.Quaternion(p[3], p[4], p[5], p[6]);
        c.group.position.lerp(goal, k);
        c.group.quaternion.slerp(q, k);
        c.pbody.position.set(c.group.position.x, c.group.position.y, c.group.position.z);
        c.pbody.quaternion.set(c.group.quaternion.x, c.group.quaternion.y, c.group.quaternion.z, c.group.quaternion.w);
        rewinding = true;
        if (c.group.position.distanceTo(goal) > 0.03 || c.group.quaternion.angleTo(q) > 0.03) rewound = false;
        continue;
      }
      const held = c.mode === 'held';
      const space = held && this.space;
      // With Space it comes down to the table only once nothing is under it, and floats just
      // above whatever is there until then, so it never sinks into a cart. Down there it rams.
      const below = held ? this.topAt(c.target.x, c.target.z, c) : 0;
      if (!space) c.low = false;
      else if (!c.low && below < this.ground(c.target.x, c.target.z) + 0.01) c.low = true;
      else if (c.low && this.racks.topAt(c.target.x, c.target.z, W / 2, D / 2) > 0) c.low = false; // a rack is static: rise over it, don't ram into it
      const ram = space && c.low;
      const stackUp = (c.liftIndex ?? 0) * (H + 0.1); // a moved stack stays a stack while in the air
      const base = ram ? this.ground(c.target.x, c.target.z) + RAM : space ? below + HOVER : this.topAt(c.target.x, c.target.z, c) + (held ? LIFT : 0.02);
      goal.set(c.target.x, base + REST + stackUp, c.target.z);
      if (held) {
        // How fast the hand moves it (smoothed), for a throw on let-go.
        const hv = c.lastTarget ? c.target.clone().sub(c.lastTarget).divideScalar(Math.max(dt, 1 / 240)) : new THREE.Vector3();
        c.handV = (c.handV ?? new THREE.Vector3()).lerp(hv, 1 - Math.exp(-dt * 20));
        c.lastTarget = c.target.clone();
      } else { c.lastTarget = null; c.handV = null; }
      const from = c.group.position.clone();
      c.group.position.lerp(goal, k);
      c.group.quaternion.slerp(held && !ram ? HELD_TILT : FLAT, k);
      // Ramming: it turns solid, and its velocity is what throws the other carts.
      c.pbody.collisionResponse = ram;
      if (ram) {
        c.pbody.wakeUp();
        const v = c.group.position.clone().sub(from).divideScalar(Math.max(dt, 1 / 240));
        v.y = 0; // settling down to ram height must not press others into the floor
        v.clampLength(0, RAM_SPEED);
        c.pbody.velocity.set(v.x, v.y, v.z);
        for (const o of this.carts.values()) {
          if (o.inWorld && o.mode === 'free' && o.group.position.distanceTo(c.group.position) < 4) o.pbody.wakeUp();
        }
      } else c.pbody.velocity.setZero();
      c.pbody.position.set(c.group.position.x, c.group.position.y, c.group.position.z);
      c.pbody.quaternion.set(c.group.quaternion.x, c.group.quaternion.y, c.group.quaternion.z, c.group.quaternion.w);
      if (c.mode === 'moving' && c.group.position.distanceTo(goal) < 0.03) arrived.push(c);
    }
    arrived.sort((a, b) => (a.liftIndex ?? 0) - (b.liftIndex ?? 0));
    for (const c of arrived) this.drop(c, c.target.x, c.target.z);
    if (rewinding && rewound) this.finishRewind();

    // Step the simulation only while something is awake.
    let awake = false;
    for (const c of this.carts.values()) if (c.inWorld && c.mode === 'free' && c.pbody.sleepState !== CANNON.Body.SLEEPING) { awake = true; break; }
    if (awake || moving) this.world.step(1 / 60, dt, 4);
    // Safety net: a cart shoved below the floor (a held cart can outpush the floor contact) comes back up.
    for (const c of this.carts.values()) {
      const b = c.pbody;
      if (!c.inWorld || c.mode !== 'free' || c.planted) continue;
      if (this.sandbox) {
        const g = sandHeight(b.position.x, b.position.z);
        if (b.position.y < g - 0.3) { b.position.y = g + REST + 0.3; if (b.velocity.y < 0) b.velocity.y = 0; }
      } else if (b.position.y < REST - 0.06) {
        b.position.y = REST;
        if (b.velocity.y < 0) b.velocity.y = 0;
      }
    }
    // A thrown cart gets its normal grip back once it has slowed down (or been picked up).
    for (const c of this.carts.values()) {
      if (c.sliding && (c.mode !== 'free' || c.pbody.velocity.length() < 1.5)) {
        c.pbody.material = this.physMat;
        c.sliding = false;
        if (c.mode === 'free') { c.pbody.mass = 1; c.pbody.updateMassProperties(); }
      }
    }

    let ledAnim = false;
    for (const c of this.carts.values()) {
      if (c.led.visible && (c.live === 'busy' || c.live === 'blocked')) {
        ledAnim = true;
        // busy: slow pulse; blocked (waiting on you): blink
        c.led.scale.setScalar(c.live === 'busy' ? 1 + 0.22 * Math.sin(t * 4) : 1);
        c.led.material.opacity = c.live === 'blocked' ? (Math.sin(t * 6) > 0 ? 1 : 0.25) : 1;
      }
      if (c.mode !== 'free') continue;
      const b = c.pbody;
      if (b.sleepState === CANNON.Body.SLEEPING && !c.syncOnce) continue; // nothing moved
      c.syncOnce = b.sleepState !== CANNON.Body.SLEEPING; // one more sync after it falls asleep
      c.group.position.set(b.position.x, b.position.y, b.position.z);
      c.group.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      c.target.set(b.position.x, 0, b.position.z);
      // Fell off the world somehow: put it back on the table.
      if (b.position.y < -20) this.placeBody(c, new THREE.Vector3(b.position.x, this.ground(b.position.x, b.position.z) + REST + 2, b.position.z), FLAT);
    }
    const busy = awake || moving;

    // Save poses once everything has come to rest (or after a while, if something keeps rocking).
    if (this.pendingSave && !this.press?.dragging) {
      this.pendingSave += dt;
      if (!busy || this.pendingSave > SETTLE_TIMEOUT) {
        if (this.racks.absorb()) this.pendingSave = 1e-6; // came to rest over its rack: in it goes first
        else {
          this.commit();
          this.pendingSave = 0;
          const moved = this.changedPoses();
          if (moved.length) this.h.onMoved?.(moved);
        }
      }
    }

    if (this.camGoal) {
      const kc = 1 - Math.exp(-dt * 6);
      this.camTarget.lerp(this.camGoal.target, kc);
      this.camDist += (this.camGoal.dist - this.camDist) * kc;
      if (this.camTarget.distanceTo(this.camGoal.target) < 0.01 && Math.abs(this.camDist - this.camGoal.dist) < 0.01) this.camGoal = null;
    }

    // Draw only when something changed. Agent lights alone animate at ~24 fps.
    const viewMoving = !!this.camGoal || !!this.orbit || !!this.pan?.moved || now - (this.lastZoom ?? 0) < 150;
    const animating = busy || viewMoving || !!this.press?.dragging;
    // Lower resolution while the view moves; back to full when it stops.
    const ratio = viewMoving && this.fullRatio > 1 ? 1 : this.fullRatio;
    if (this.renderer.getPixelRatio() !== ratio) { this.renderer.setPixelRatio(ratio); this.dirty = true; }
    const ledDue = ledAnim && now - this.lastRender > 1000 / 24;
    // Group areas follow their carts (only redrawn where something changed).
    if (this.groupStyle === 'zones' && (busy || this.dirty || this.press?.dragging) && this.zones.nodes.size + this.zones.items.size) {
      if (this.zones.update(this.visibleCarts(), this.dims())) this.dirty = true;
    }
    if (animating || this.dirty || ledDue) {
      if (busy) this.renderer.shadowMap.needsUpdate = true;
      // Shadows depend on the carts, not the camera: refit and redraw only when they change.
      if (this.renderer.shadowMap.needsUpdate) this.fitShadow();
      this.camera.position.copy(this.camTarget).addScaledVector(this.camDir, this.camDist);
      if (this.sandbox) this.camera.position.y = Math.max(this.camera.position.y, sandHeight(this.camera.position.x, this.camera.position.z) + 1.5); // never under a dune
      this.camera.lookAt(this.camTarget);
      const t0 = performance.now();
      if (this.iso.on) this.iso.render(); else this.renderer.render(this.scene, this.camera);
      this.stats.ms += performance.now() - t0;
      this.stats.frames++;
      this.lastRender = now;
      this.dirty = false;
    }

    // Report rendered frames per second twice a second.
    if (now - this.stats.since > 500) {
      const secs = (now - this.stats.since) / 1000;
      const st = this.stats;
      this.h.onStats?.({
        hz: st.loops / secs,
        fps: st.frames / secs,
        ms: st.frames ? st.ms / st.frames : 0,
        calls: this.renderer.info.render.calls,
        idle: st.frames === 0,
      });
      this.stats = { frames: 0, loops: 0, ms: 0, since: now };
    }
  }
}
