// Group racks (3D groups): a retro game-store display rack per group. Carts stand in its slots,
// leaning back so their labels face the camera, on stepped tiers that rise toward the back:
// tier 0 holds the group's own projects, each subgroup gets a tier of its own above/behind it.
//
// Scene code only, like board.js: this module builds the model and says where the slots and
// the solid parts are. board.js places it, puts carts in its slots and runs the physics.
//
// CONTRACT (board.js relies on exactly this; keep it stable):
//
//   new Rack({ tiers, dims, theme })
//     tiers  [{ key, label, count, color }]  tier 0 = the group itself (key = group key), then
//            one per subgroup in display order. `count` = slots wanted (≥ 1; an empty tier
//            still shows one empty slot). `color` = THREE.Color, hex number or CSS string.
//     dims   { W, D, H }  the cartridge's width (x), length (z, lying flat) and thickness (y).
//     theme  { table, accent, ink } CSS colours (ink: text on light parts).
//
//   rack.object      THREE.Group. Origin: on the floor (y = 0) at the centre of the rack's
//                    front edge; +z points toward the default camera (the front), +y up.
//                    Everything that renders lives under it; meshes cast/receive shadows.
//   rack.slots       [tier][i] → { position: Vector3, quaternion: Quaternion } — the pose of a
//                    cart's CENTRE (its physics body centre) in rack-local space when it sits
//                    in that slot: standing on its pin edge (+z end when lying flat), leaning
//                    back so its label faces up-front. Slot i runs left (−x) to right (+x).
//                    A tier with more slots than fit in one row (see `cols`) wraps onto further
//                    rows, each a step behind and above the last: `slots[tier]` stays one flat
//                    list, row by row from the front, each row left to right.
//   rack.colliders   [{ half: Vector3, position: Vector3, quaternion: Quaternion }] — static
//                    boxes (rack-local) for the physics world. Must not overlap any slot's cart.
//   rack.size        { w, d, h } — footprint width (x) and depth (z, from the front edge
//                    back, i.e. the rack spans z ∈ [−d, 0]) and height (everything, sign included).
//   rack.pickables   meshes to raycast for grabbing / right-clicking the rack itself.
//   rack.marquee     the mesh showing the group's name (click it to select the group).
//   rack.setTheme(theme), rack.dispose()
//   new Rack({ …, cols }): slots per row, set by the user (else automatic); a tier's `count` then
//   includes its empty cells, so slot i is cell i, row by row.
//   (also: rack.cols = slots per row; rack.rows = [{ tier, first, count }] front to back)
//
// A Rack is immutable in shape: when counts, labels or colours change, build a new one.
//
// The model: each row is a slanted board at the carts' lean with a shelf-edge strip (the lip
// the carts' pin edges rest against; it carries the tier's name tag) and guide rails between
// the slots, on a solid stepped body in the tier's colour, between two side cheeks, all on a
// dark plinth. Rows step back and up so each row's name tag clears the row in front from the
// default camera. The top row's board runs on into the marquee: a dark light-box sign with
// the group's name and a frame of bulbs.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const LEAN = THREE.MathUtils.degToRad(50); // carts are tilted up this far from lying flat, pin edge down

const SIN = Math.sin(LEAN), COS = Math.cos(LEAN);
const SIGHT = Math.tan(THREE.MathUtils.degToRad(54)); // a row's name tag must clear the row in front along this sightline (default camera looks down 68°)
const MAX_COLS = 8;      // slots per row before a tier wraps
const EPS = 0.012;       // clearance between a slotted cart and the rack
const T = 0.14;          // board thickness
const LIP = 0.6;         // shelf-edge strip depth (along the board, in front of the pin edge)
const OVER = 0.16;       // board past the carts' top end
const RAIL_W = 0.07;     // guide rail width
const CHEEK = 0.16;      // side cheek thickness
const MARGIN = 0.07;     // outer rail → cheek
const BASE = 0.1;        // plinth height
const GAP = 0.3;         // between a row's back and the next row's front
const MIN_RISE = 0.45;   // rows rise at least this much
const MARQ_H = 1.3;      // sign height (along the board)
const MARQ_GAP = 0.12;   // carts' top end → sign
const FONT = 'ui-monospace, monospace';

const tmpM = new THREE.Matrix4();
const ONE = new THREE.Vector3(1, 1, 1);
const toCss = (c) => '#' + c.getHexString();

/** A point given in a row's board frame (zp along the board toward the pin edge, yp out of the
 *  board's face) relative to the row's corner K = [z, y], in the side view: [z, y]. */
function tp(K, zp, yp) {
  return [K[0] + zp * COS + yp * SIN, K[1] - zp * SIN + yp * COS];
}

/** A closed outline from side-view points [z, y] with rounded corners (radius per point). The
 *  shape's x is −z so that rotateY(90°) after extruding maps it back (extrusion → +x). */
function sideShape(pts, radii) {
  const s = new THREE.Shape(), n = pts.length;
  const P = pts.map(([z, y]) => new THREE.Vector2(-z, y));
  for (let i = 0; i < n; i++) {
    const p = P[i], r = radii[i] || 0;
    if (!r) { if (i) s.lineTo(p.x, p.y); else s.moveTo(p.x, p.y); continue; }
    const da = P[(i + n - 1) % n].clone().sub(p), db = P[(i + 1) % n].clone().sub(p);
    const p1 = p.clone().addScaledVector(da.normalize(), Math.min(r, da.length() / 2));
    const p2 = p.clone().addScaledVector(db.normalize(), Math.min(r, db.length() / 2));
    if (i) s.lineTo(p1.x, p1.y); else s.moveTo(p1.x, p1.y);
    s.quadraticCurveTo(p.x, p.y, p2.x, p2.y);
  }
  s.closePath();
  return s;
}

/** Extrude a side outline across x ∈ [x0, x1], edges rounded by `bev` (inside the outline). */
function sideSolid(pts, radii, x0, x1, bev = 0.035) {
  const depth = Math.max(0.001, x1 - x0 - 2 * bev);
  const g = new THREE.ExtrudeGeometry(sideShape(pts, radii), {
    depth, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelOffset: -bev, bevelSegments: 2, curveSegments: 4,
  });
  g.rotateY(Math.PI / 2);
  g.translate(x0 + bev, 0, 0);
  return g;
}

function roundedRect(w, d, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -d / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r); s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d); s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** Merge geometries of mixed kinds (indexed boxes, non-indexed extrusions). */
function merge(list) {
  const flat = list.map((g) => {
    const f = g.index ? g.toNonIndexed() : g;
    if (f !== g) g.dispose();
    for (const k of Object.keys(f.attributes)) if (!['position', 'normal', 'uv'].includes(k)) f.deleteAttribute(k);
    return f;
  });
  const m = mergeGeometries(flat);
  for (const g of flat) g.dispose();
  return m;
}

function fitText(ctx, text, maxW, size, min, weight = 700) {
  let s = size;
  do { ctx.font = `${weight} ${s}px ${FONT}`; s -= 2; } while (s > min && ctx.measureText(text).width > maxW);
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}

/** A tier's shelf tag: a paper label like the carts', a colour band at the left. */
function drawTag(canvas, tier, color, sub) {
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#ebe6da';
  ctx.beginPath(); ctx.roundRect(0, 0, w, h, h * 0.16); ctx.fill();
  const band = h * 0.95;
  ctx.fillStyle = toCss(color);
  ctx.beginPath(); ctx.roundRect(0, 0, band, h, [h * 0.16, 0, 0, h * 0.16]); ctx.fill();
  ctx.fillStyle = '#ffffffcc'; // three stripes in the band, like a price-rail tab
  for (let i = 0; i < 3; i++) ctx.fillRect(band * 0.28, h * (0.3 + i * 0.16), band * 0.44, h * 0.07);
  const pad = h * 0.22, x = band + pad;
  const tag = sub ? 'SUBGROUP' : 'GROUP';
  ctx.font = `700 ${Math.round(h * 0.28)}px ${FONT}`;
  const tw = ctx.measureText(tag).width;
  const showTag = w - x - pad > tw * 4.5;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#16181c';
  const name = fitText(ctx, tier.label ?? '', w - x - pad - (showTag ? tw + pad : 0), Math.round(h * 0.56), Math.round(h * 0.26));
  ctx.fillText(name, x, h * 0.54);
  if (showTag) {
    ctx.font = `700 ${Math.round(h * 0.28)}px ${FONT}`;
    ctx.fillStyle = '#8a8f98';
    ctx.fillText(tag, w - pad - tw, h * 0.54);
  }
}

/** The marquee: a dark light box, speed stripes in the group's colour, the name lit up. */
function drawMarquee(canvas, label, color) {
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#24272e'); g.addColorStop(0.5, '#16181d'); g.addColorStop(1, '#1d2026');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const c = new THREE.Color(color), lite = c.clone().lerp(new THREE.Color('#ffffff'), 0.45);
  const shades = [c.clone().multiplyScalar(0.7), c, lite];
  // speed stripes at both ends (slanted bars), narrower toward the name
  const stripes = w > h * 5; // a narrow sign keeps all its room for the name
  const sw = h * 0.13, room = stripes ? Math.min(w * 0.18, h * 1.2) : h * 0.12;
  if (stripes) for (const side of [-1, 1]) {
    shades.forEach((sc, i) => {
      ctx.fillStyle = toCss(sc);
      const x = side < 0 ? h * 0.25 + i * sw * 1.5 : w - h * 0.25 - i * sw * 1.5;
      ctx.beginPath();
      ctx.moveTo(x - sw / 2 + h * 0.18, h * 0.16); ctx.lineTo(x + sw / 2 + h * 0.18, h * 0.16);
      ctx.lineTo(x + sw / 2 - h * 0.18, h * 0.84); ctx.lineTo(x - sw / 2 - h * 0.18, h * 0.84);
      ctx.fill();
    });
  }
  // thin rules above and below the name
  ctx.fillStyle = toCss(c.clone().multiplyScalar(0.8));
  ctx.fillRect(room, h * 0.12, w - room * 2, h * 0.03);
  ctx.fillRect(room, h * 0.85, w - room * 2, h * 0.03);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const text = fitText(ctx, String(label ?? '').toUpperCase(), w - room * 2 - h * 0.3, Math.round(h * 0.5), Math.round(h * 0.16), 800);
  ctx.shadowColor = toCss(c);
  ctx.shadowBlur = h * 0.12;
  ctx.fillStyle = toCss(lite.clone().lerp(new THREE.Color('#ffffff'), 0.6));
  ctx.fillText(text, w / 2, h * 0.52);
  ctx.shadowBlur = h * 0.03;
  ctx.fillText(text, w / 2, h * 0.52);
}

function canvasTexture(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w); canvas.height = Math.round(h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8; // clamped by the renderer
  return { canvas, tex };
}

export class Rack {
  constructor({ tiers, dims, theme, cols: wantCols }) {
    const { W, D, H } = dims;
    const b = 0.03 * THREE.MathUtils.clamp(H / 0.3, 0.65, 1);   // the cart body's bevel (board.js: 0.03 × scale)
    const hx = W / 2 + b, hy = H / 2 + b, hz = D / 2 + b;      // a cart's physics half extents
    const lipH = 2 * hy * 0.78;                                // strip top: under the cart's face
    const rail = 2 * hy * 0.32;                                // guide rails stand this high
    const cheekH = 2 * hy + 0.07;                              // cheeks rise just above the carts
    const pitch = 2 * hx + RAIL_W + 0.05;
    const q = this.quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(LEAN, 0, 0));

    this.object = new THREE.Group();
    this.object.name = 'rack';
    this.slots = [];
    this.colliders = [];
    this.pickables = [];
    this.textures = [];
    tiers = tiers.length ? tiers : [{ key: '', label: '', count: 1 }];
    const colors = tiers.map((t) => new THREE.Color(t.color ?? 0x5b6270));

    // Columns: up to MAX_COLS; a longer tier wraps into balanced rows.
    const maxCount = Math.max(...tiers.map((t) => Math.max(1, t.count | 0)));
    const cols = this.cols = wantCols > 0 ? wantCols : maxCount <= MAX_COLS ? maxCount : Math.ceil(maxCount / Math.ceil(maxCount / MAX_COLS)); // `cols` set: the shelf's own grid
    const innerW = cols * pitch + 2 * MARGIN;
    const xi = innerW / 2, xo = xi + CHEEK;
    const rows = this.rows = [];
    tiers.forEach((t, ti) => {
      const n = Math.max(1, t.count | 0);
      for (let first = 0; first < n; first += cols) rows.push({ tier: ti, first, count: Math.min(cols, n - first) });
    });

    // Lay the rows out in the side view: K = the corner where the board meets the strip.
    const cartLen = 2 * hz + 2 * EPS;
    const frontRel = Math.max(tp([0, 0], LIP, lipH)[0], tp([0, 0], LIP, cheekH)[0]);
    const lobRel = tp([0, 0], LIP, -T);                       // strip's lower front corner
    let K = [-frontRel, BASE + 0.05 - lobRel[1]];
    rows.forEach((row, k) => {
      const last = k === rows.length - 1;
      row.len = cartLen + OVER + (last ? MARQ_GAP + MARQ_H + 0.1 : 0);
      if (k) {
        const p = rows[k - 1];
        const back = tp(p.K, -p.len, -T)[0];
        const occ = tp(p.K, -p.len, cheekH);                   // top back corner of the cheeks in front
        const z = back - GAP - frontRel;
        const tgt = tp([z, 0], LIP * 0.8, lipH);              // most of this row's tag must show
        const y = Math.max(p.K[1] + MIN_RISE, occ[1] - SIGHT * (occ[0] - tgt[0]) - tgt[1]);
        row.front = back;
        K = [z, y];
      }
      row.K = K;
    });

    // ---- geometry, per tier: body (tier colour), trim (darker), tags; shared: plinth, sign
    const body = tiers.map(() => []), trim = tiers.map(() => []), base = [];
    const place = (g, Kr, x = 0) => g.applyMatrix4(tmpM.compose(new THREE.Vector3(x, Kr[1], Kr[0]), q, ONE));
    const box = (sx, sy, sz, x, y, z) => new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z);
    const collider = (half, pos, quat = new THREE.Quaternion()) => this.colliders.push({ half, position: pos, quaternion: quat });
    const boardBox = (Kr, z0, z1, y0, y1, w) => collider(
      new THREE.Vector3(w / 2, (y1 - y0) / 2, (z1 - z0) / 2),
      new THREE.Vector3(0, (y0 + y1) / 2, (z0 + z1) / 2).applyQuaternion(q).add(new THREE.Vector3(0, Kr[1], Kr[0])),
      q.clone());
    const tagged = new Set();

    rows.forEach((row, k) => {
      const { K: Kr, len, tier: ti } = row;
      const lob = tp(Kr, LIP, -T), lot = tp(Kr, LIP, lipH), lit = tp(Kr, 0, lipH);
      const E = tp(Kr, -len, 0), E2 = tp(Kr, -len, -T);
      const foot = BASE - 0.002;
      // The body: everything under the board and strip, down to the plinth. The front row's
      // strip overhangs the rack's front; a later row steps up from a flat ledge.
      const front = k ? [[row.front, foot], [row.front, lot[1]], lot] : [[lob[0], foot], lob, lot];
      const fr = k ? [0, 0.04, 0.05] : [0, 0.03, 0.05];
      body[ti].push(sideSolid([...front, lit, Kr, E, E2, [E2[0], foot]], [...fr, 0.035, 0, 0.07, 0.03, 0], -xi - 0.02, xi + 0.02, 0.03));
      // Cheeks, floor to just above the carts, both ends.
      const ctop = tp(Kr, LIP, cheekH);
      const cf = k ? [[row.front, 0], [row.front, ctop[1]]] : [[lob[0], 0], lob];
      const cheek = [...cf, ctop, tp(Kr, -len, cheekH), E2, [E2[0], 0]];
      const crad = [0, k ? 0.06 : 0.03, 0.1, 0.12, 0.03, 0];
      trim[ti].push(sideSolid(cheek, crad, -xo, -xi, 0.045), sideSolid(cheek, crad, xi, xo, 0.045));
      // A raised pinstripe along each cheek's outside, parallel to the board.
      for (const s of [-1, 1]) {
        trim[ti].push(place(box(0.03, 0.05, len + LIP - 0.5, s * (xo + 0.01), cheekH - 0.24, (LIP - len) / 2), Kr));
      }
      // Guide rails between and beside the slots: rounded bars on the board.
      const railGeo = new THREE.ExtrudeGeometry(roundedRect(RAIL_W, rail * 2, RAIL_W * 0.45), { depth: cartLen - 0.25, bevelEnabled: false, curveSegments: 3 });
      railGeo.translate(0, 0, -cartLen + 0.05);
      for (let j = 0; j <= row.count; j++) trim[ti].push(place(railGeo.clone(), Kr, (j - row.count / 2) * pitch));
      railGeo.dispose();
      // The strip's tag channel: two thin ridges along its face; a ridge across the board's head.
      for (const zc of [0.035, LIP - 0.035]) trim[ti].push(place(box(innerW - 0.04, 0.04, 0.05, 0, lipH + 0.01, zc), Kr));
      trim[ti].push(place(box(innerW - 0.3, 0.035, 0.05, 0, 0.012, -cartLen - OVER * 0.5), Kr));
      // Front of the whole rack: three ribs under the strip, like the carts' grips.
      if (!k) {
        const h0 = BASE + 0.08, h1 = lob[1] - 0.06;
        for (let i = 0; i < 3; i++) trim[ti].push(box(innerW - 0.4, 0.04, 0.05, 0, h0 + (h1 - h0) * (i + 0.5) / 3, lob[0] + 0.012));
      }
      // Slots: a cart's centre, its pin edge on the strip, its back on the board.
      if (!this.slots[ti]) this.slots[ti] = [];
      const c = new THREE.Vector3(0, hy + EPS, -(hz + EPS)).applyQuaternion(q);
      for (let i = 0; i < row.count; i++) {
        this.slots[ti].push({ position: new THREE.Vector3((i - (row.count - 1) / 2) * pitch, Kr[1] + c.y, Kr[0] + c.z), quaternion: q.clone() });
      }
      // Colliders: the board (with the strip under it) and the strip, cheeks above the board,
      // and the body below as stepped upright boxes under the board's underside.
      boardBox(Kr, -len, LIP, -T - 0.25, 0, 2 * xo);
      boardBox(Kr, 0, LIP, 0, lipH, 2 * xi);
      for (const s of [-1, 1]) {
        const half = new THREE.Vector3(CHEEK / 2, cheekH / 2, (len + LIP) / 2);
        collider(half, new THREE.Vector3(0, cheekH / 2, (LIP - len) / 2).applyQuaternion(q).add(new THREE.Vector3(s * (xi + CHEEK / 2), Kr[1], Kr[0])), q.clone());
      }
      // Guide rails: slim boxes between the carts (a cart is `pitch - 2hx` from the next, the rail leaves a hair each side).
      for (let j = 0; j <= row.count; j++) {
        collider(new THREE.Vector3(RAIL_W * 0.35, rail / 2, (cartLen - 0.25) / 2),
          new THREE.Vector3((j - row.count / 2) * pitch, rail / 2, (-cartLen + 0.05 - 0.2) / 2).applyQuaternion(q).add(new THREE.Vector3(0, Kr[1], Kr[0])), q.clone());
      }
      // A later row steps up from a flat ledge (the body's visible shoulder) as high as its strip.
      if (k && Math.abs(row.front - lot[0]) > 0.01) collider(new THREE.Vector3(xo, (lot[1] - 0.01) / 2, Math.abs(row.front - lot[0]) / 2), new THREE.Vector3(0, (lot[1] - 0.01) / 2, (row.front + lot[0]) / 2));
      const zf = k ? row.front : lob[0], zb = E2[0];
      const under = (z) => (z >= lob[0] ? lob[1] : lob[1] + (E2[1] - lob[1]) * (lob[0] - z) / (lob[0] - E2[0]));
      const steps = Math.max(3, Math.ceil((zf - zb) / 0.3)); // the underside slopes: finer steps leave a thinner wedge uncovered
      for (let i = 0; i < steps; i++) {
        const z1 = zf - (zf - zb) * i / steps, z0 = zf - (zf - zb) * (i + 1) / steps, top = under(z1) - 0.01;
        if (top > 0.05) collider(new THREE.Vector3(xo, top / 2, (z1 - z0) / 2), new THREE.Vector3(0, top / 2, (z0 + z1) / 2));
      }
      // The tier's tag on the strip of its first row.
      if (!tagged.has(ti)) {
        tagged.add(ti);
        const tw = Math.min(innerW - 0.24, 6.2), th = LIP - 0.13;
        const ppu = 260;
        const { canvas, tex } = canvasTexture(tw * ppu, th * ppu);
        drawTag(canvas, tiers[ti], colors[ti], ti > 0);
        this.textures.push(tex);
        const g = new THREE.PlaneGeometry(tw, th).rotateX(-Math.PI / 2).translate(0, lipH + 0.004, LIP / 2);
        const tag = new THREE.Mesh(place(g, Kr), new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
        tag.name = 'rack-tag';
        tag.userData.tier = ti;
        this.object.add(tag);
        this.pickables.push(tag);
      }
      row.zf = zf;
    });

    // Plinth: dark, set back a little from the body all round.
    const backZ = Math.min(...rows.map((r) => tp(r.K, -r.len, -T)[0]));
    const frontZ = rows[0].zf - 0.06;
    base.push(box(innerW - 0.1, BASE, frontZ - backZ - 0.06, 0, BASE / 2, (frontZ + backZ + 0.06) / 2));
    collider(new THREE.Vector3(xo, BASE / 2, (frontZ - backZ) / 2), new THREE.Vector3(0, BASE / 2, (frontZ + backZ) / 2));

    // The marquee: on the top row's board, past its carts. Three ribs across the back.
    const top = rows[rows.length - 1];
    const tb = tp(top.K, -top.len, -T);
    for (let i = 0; i < 3; i++) trim[top.tier].push(box(innerW - 0.4, 0.05, 0.05, 0, BASE + (tb[1] - BASE) * (0.25 + i * 0.07), tb[0] - 0.012));
    const mw = 2 * xo - 0.06, mz = -cartLen - MARQ_GAP - MARQ_H / 2, fd = 0.14, fb = 0.035;
    const frame = new THREE.ExtrudeGeometry(roundedRect(mw - 2 * fb, MARQ_H - 2 * fb, 0.12), {
      depth: fd, bevelEnabled: true, bevelThickness: fb, bevelSize: fb, bevelSegments: 2, curveSegments: 5,
    });
    frame.rotateX(-Math.PI / 2).translate(0, fb, mz);
    const faceW = mw - 0.36, faceH = MARQ_H - 0.42;
    const bulbs = [];
    const bulb = new THREE.SphereGeometry(0.045, 10, 6);
    const yb = fd + fb * 2 + 0.01;
    const nb = Math.max(3, Math.round(faceW / 0.34));
    for (let i = 0; i < nb; i++) {
      const x = -faceW / 2 + faceW * i / (nb - 1);
      for (const z of [mz - MARQ_H / 2 + 0.1, mz + MARQ_H / 2 - 0.1]) bulbs.push(bulb.clone().translate(x, yb, z));
    }
    for (let i = 1; i < 3; i++) for (const s of [-1, 1]) bulbs.push(bulb.clone().translate(s * (mw / 2 - 0.1), yb, mz - MARQ_H / 2 + 0.1 + (MARQ_H - 0.2) * i / 3));
    bulb.dispose();
    const ppu = 200;
    const mt = canvasTexture(Math.min(4096, faceW * ppu), faceH * ppu * Math.min(1, 4096 / (faceW * ppu)));
    drawMarquee(mt.canvas, tiers[0].label, colors[0]);
    this.textures.push(mt.tex);
    const faceGeo = new THREE.PlaneGeometry(faceW, faceH).rotateX(-Math.PI / 2).translate(0, fd + fb * 2 + 0.003, mz);

    // ---- meshes
    const mk = (geo, mat, name, shadow = true) => {
      const m = new THREE.Mesh(geo, mat);
      m.name = name;
      m.receiveShadow = shadow;
      m.castShadow = false; // a tall rack threw a huge near-black shadow over the dark table (D2); the carts in it still cast theirs
      this.object.add(m);
      this.pickables.push(m);
      return m;
    };
    this.tierMats = tiers.map((t, ti) => {
      const bodyMat = new THREE.MeshStandardMaterial({ color: colors[ti], roughness: 0.55, metalness: 0.05 });
      const trimMat = new THREE.MeshStandardMaterial({ color: colors[ti].clone().multiplyScalar(0.62), roughness: 0.7 });
      mk(merge(body[ti]), bodyMat, 'rack-body').userData.tier = ti;
      mk(merge(trim[ti]), trimMat, 'rack-trim').userData.tier = ti;
      return { bodyMat, trimMat };
    });
    this.baseMat = new THREE.MeshStandardMaterial({ roughness: 0.8 });
    mk(merge(base), this.baseMat, 'rack-plinth');
    this.frameMat = new THREE.MeshStandardMaterial({ color: colors[0].clone().lerp(new THREE.Color('#15171b'), 0.72), roughness: 0.45, metalness: 0.1 });
    mk(place(frame, top.K), this.frameMat, 'rack-sign-frame');
    this.bulbMat = new THREE.MeshBasicMaterial();
    mk(place(merge(bulbs), top.K), this.bulbMat, 'rack-sign-bulbs', false);
    this.marquee = mk(place(faceGeo, top.K), new THREE.MeshBasicMaterial({ map: mt.tex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), 'rack-marquee', false);
    this.marquee.receiveShadow = true;
    // Collider for the sign's frame (the board under it is already in).
    boardBox(top.K, mz - MARQ_H / 2, mz + MARQ_H / 2, 0, fd + fb * 2, mw);

    const bb = new THREE.Box3().setFromObject(this.object);
    this.size = { w: 2 * xo, d: -bb.min.z, h: bb.max.y };
    this.setTheme(theme ?? {});
  }

  setTheme(theme = {}) {
    const table = new THREE.Color(theme.table ?? '#1b1f26');
    const dark = table.getHSL({}).l < 0.4;
    this.baseMat.color.copy(table).lerp(new THREE.Color('#0b0c0f'), dark ? 0.55 : 0.7);
    this.bulbMat.color.set(theme.accent ?? '#6fd3c4').lerp(new THREE.Color('#fff6e0'), 0.6);
  }

  dispose() {
    this.object.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose?.(); });
    for (const t of this.textures) t.dispose();
  }
}
