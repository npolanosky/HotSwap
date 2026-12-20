// Groups as racks on the main board: one display rack (rack.js) per top-level group, standing
// on a mat. Tier 0 holds the group's own projects, each subgroup a tier of its own. Members
// stand in its slots (static, posed like a planted cart) in name order unless pulled out:
// a pulled-out member is an ordinary free cart until it's dropped back over its rack.
//
// A seated cart carries a racked flag across browsers with different model preferences.
// Older poses use the footprint to infer membership. The rack's place is
// the group card's own `pos` (saved with `pose: null`, which also tells a placed rack from
// the spot the folder had as a project, see create).
//
// Scene code like board.js; the board calls in from its pointer, history and frame code.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { Rack } from './rack.js';
import { Dock } from './dock.js';
import { Arcade } from './arcade.js';
import { GameCase } from './case.js';
import { groupTree, roundedRect, frameShape } from './groups.js';

const models = new Map([['racks', Rack], ['dock', Dock], ['arcade', Arcade], ['case', GameCase]]);

const MARGIN = 0.4;    // a cart this close to a rack's footprint counts as over it
const MAT = 0.5;       // the mat's border around a rack
const LIFT = 0.04;     // a dragged rack rises this much: it stays on the table and shoves loose carts (D33)
const PLINTH = 0.4;    // height of the solid block under a rack (physics only): lower than the body's lowest visible edge, so it shows as no ghost step

const GAPR = 0.3;      // racks keep this far apart (mats included)
// A rack has weight: it follows the pointer through a spring, with a speed and acceleration limit.
const RACK_W = 7, RACK_Z = 0.9; // the spring's natural frequency (rad/s) and damping ratio
const RACK_VMAX = 14, RACK_AMAX = 18; // u/s and u/s²
const REST = 0.8;      // how bouncy a rack-to-rack hit is (0 = they move off together)
// Carts are loosely anchored to their slots: a spring in the rack's frame, pushed by the rack's
// acceleration (so they lag when it's dragged) and by hits (impulses). Slid this far they pop out.
const SLIDE_K = 60, SLIDE_C = 7;
const POP = 0.55;
const SHOCK = 2.4;     // a hit jolts the carts this much more than it changes the rack's speed (the frame flexes, the carts jump)

// A shelf can be knocked round (yaw, kept) and, hit hard enough, topple over and stay down
// until stood up (D48). `fall`: 0 standing, 1 front, 2 back, 3 left, 4 right (its own frame).
const YAW_DAMP = 3.5;     // spin dies away with this rate (1/s)
const TOPPLE_V = 4.5;      // a hit that changes a shelf's speed this much (u/s) knocks it over
const TOPPLE_G = 16;      // how fast it falls (rad/s²)
const FALL_DIR = [null, [0, 1], [0, -1], [-1, 0], [1, 0]]; // [x, z] each `fall` falls toward, in the shelf's frame
const rot = (x, z, a) => [x * Math.cos(a) + z * Math.sin(a), -x * Math.sin(a) + z * Math.cos(a)]; // three's rotation.y

const byName = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase());

export class GroupRacks {
  constructor(board, scene) {
    this.b = board;
    this.root = new THREE.Group();
    this.root.name = 'racks';
    scene.add(this.root);
    this.nodes = new Map();
    this.items = new Map();  // top-level group key → { node, rack, holder, mat, body, pos, goal, lift, ... }
    this.on = true;
    this.model = 'racks';
    this.fitVisible = true;
    this.firstLayout = true;
    this.theme = { table: '#1b1f26', accent: '#6fd3c4' };
    this.needSync = false;
  }

  /** Racks are drawn on the main board when the style is on and there are groups. */
  active() {
    return this.on && !this.b.sandbox && this.nodes.size > 0;
  }

  setGroups(groupCards) {
    this.nodes = groupTree(groupCards);
    this.needSync = true;
  }

  setTheme({ table, accent }) {
    this.theme = { table, accent };
    this.needSync = true;
  }

  // Keep membership when changing furniture. Only move groups whose new
  // footprints intersect, without imparting impact velocity to their carts.
  setModel(model) {
    if (!models.has(model) || model === this.model) return;
    this.model = model;
    if (!this.active()) return;
    this.sync({ instant: true });
    this.makeRoom();
  }

  makeRoom() {
    const fixed = [];
    for (const it of this.items.values()) {
      let x = it.goal.x, z = it.goal.z;
      for (let pass = 0; pass < 12; pass++) {
        const hit = fixed.map(other => this.sat(other, this.obb(it, x, z))).find(Boolean);
        if (!hit) break;
        x += hit.nx * (hit.depth + 0.01);
        z += hit.nz * (hit.depth + 0.01);
        if (pass === 11) {
          // Trapped between neighbours. Clear the rightmost edge.
          x += Math.max(...fixed.map(o => o.cx + Math.hypot(o.hx, o.hz))) - this.rect(it, x, z).x0 + 1;
        }
      }
      if (x !== it.goal.x || z !== it.goal.z) this.placeAt(it, x, z, true);
      fixed.push(this.obb(it, x, z));
    }
    for (const it of this.items.values()) this.clear(it);
  }

  /** Switch the racks style on (every member goes into its rack) or off (racked carts are
   *  laid flat in a block where their rack stood, as the floor-area style shows them). */
  setOn(on) {
    if (this.on === on) return;
    this.on = on;
    const carts = [...this.b.carts.values()];
    if (on) {
      for (const c of carts) if (this.memberOf(c.card)) { c.racked = true; c.rackNew = false; }
    } else {
      for (const [key, it] of this.items) {
        const list = carts.filter((c) => c.racked && c.slot?.top === key && c.group.visible);
        this.layFlat(it, list);
      }
      for (const c of carts) {
        if (c.racked && (c.planted || c.mode === 'slot')) this.b.setDown(c, c.group.position.x, c.group.position.z);
        c.racked = false; c.slot = null;
      }
    }
    this.sync();
    if (on) this.makeRoom();
  }

  /** The top-level group a card is in, if it's a group on this board. */
  memberOf(card) {
    const n = card.parent && this.nodes.get(card.parent);
    return n ? (n.parent ?? n.key) : null;
  }

  itemFor(c) {
    const key = this.memberOf(c.card);
    return key ? this.items.get(key) : null;
  }

  hiddenChain(n) {
    for (let k = n; k; k = k.parent && this.nodes.get(k.parent)) if (k.card.hidden) return true;
    return false;
  }

  shown(n) {
    return (this.b.showHidden || !this.hiddenChain(n)) && this.b.groupActive(n) && !this.b.iso.hides(n);
  }

  /** Is (x, z) over the rack's footprint (with the rack at ox, oz)? A toppled one has no slots. */
  inside(it, x, z, ox = it.goal.x, oz = it.goal.z) {
    if (it.fall) return false;
    const { w, d } = it.rack.size;
    const [lx, lz] = rot(x - ox, z - (oz - d / 2), -it.yaw);
    return Math.abs(lx) < w / 2 + MARGIN && Math.abs(lz) < d / 2 + MARGIN;
  }

  /** Bring racks, slots and racked carts up to date with the groups, carts and filter.
   *  Carts new to the board are judged once: racked if their pose is over their rack (or the
   *  rack is new), loose otherwise. `instant`: seat carts at once instead of flying them in. */
  sync({ instant = false, resize = false } = {}) {
    this.needSync = false;
    const b = this.b, carts = [...b.carts.values()];
    const on = this.active();
    for (const c of carts) {
      if (c.group.visible || !c.slot) continue;
      c.slot = null;
      c.slide = null;
      // A cart filtered out mid-flight must not follow a slot now assigned to someone else.
      if (c.mode === 'slot') b.plant(c, 0, 0, { pos: c.group.position, quat: c.group.quaternion });
    }
    for (const [key, it] of this.items) {
      const n = on && this.nodes.get(key);
      if (n && !n.parent && this.shown(n)) continue;
      // Its carts are hidden or no longer members; the ones left visible lie down where they are.
      for (const c of carts) {
        if (c.slot?.top !== key) continue;
        c.slot = null;
        if (c.group.visible && (c.planted || c.mode === 'slot')) { c.racked = false; b.setDown(c, c.group.position.x, c.group.position.z); }
      }
      this.dropItem(it);
      this.items.delete(key);
    }
    if (on) {
      let grew = false;
      for (const n of this.nodes.values()) {
        if (n.parent || !this.shown(n)) continue;
        const before = this.items.get(n.key)?.rack?.size;
        this.syncOne(n, carts, instant);
        const after = this.items.get(n.key).rack.size;
        grew ||= resize && (!before || after.w > before.w || after.d > before.d);
      }
      if (this.items.size && (this.firstLayout || grew)) {
        this.firstLayout = false;
        this.makeRoom();
      }
    }
    // Members of a hidden group are judged when it's shown again.
    for (const c of carts) if (!this.memberOf(c.card)) c.rackNew = false;
  }

  syncOne(n, carts, instant) {
    const b = this.b;
    const kids = [...n.kids].sort((x, y) => byName(x.key, y.key));
    const fullTiers = [n, ...kids];
    const tiers = this.fitVisible ? [n, ...kids.filter((t) => this.shown(t))] : fullTiers;
    const all = carts.filter((c) => fullTiers.some((t) => t.key === c.card.parent));
    const mem = all.filter((c) => c.group.visible);
    let it = this.items.get(n.key);
    const created = !it;
    if (created) this.items.set(n.key, it = this.create(n));
    it.node = n;
    const fullCols = n.card.layout?.cols || 0;
    const pending = all.filter((c) => c.rackNew);
    if (pending.length) {
      // As if every member were in (hidden ones too: their slots may have been shown when saved).
      if (!it.rack) this.build(it, fullTiers, fullTiers.map(t => this.cellsFor(t, all.filter(c => c.card.parent === t.key), fullCols).length), fullCols);
      for (const c of pending) c.racked = it.fresh || !c.hasPos || (!it.fall && c.card.racked) || this.inside(it, c.pbody.position.x, c.pbody.position.z);
    }
    // Keep the full cell indices so a drop in a compact tier can edit the saved order.
    const fullCells = tiers.map((t) => this.cellsFor(t, all.filter((c) => c.racked && c.card.parent === t.key), fullCols));
    let compact = tiers.length < fullTiers.length;
    const indices = fullCells.map((cells, tier) => {
      const filtered = this.fitVisible && cells.some((cell) => cell.some((c) => !c.group.visible));
      compact ||= filtered;
      const node = tiers[tier];
      const held = all.find((c) => c.mode === 'held' && c.card.parent === node.key && c.fromSlot);
      const heldCell = held && node.card.layout?.order?.findIndex((name) => name?.split('\t').includes(held.card.name));
      return cells.map((_, i) => i).filter((i) => !filtered || i === heldCell || cells[i].some((c) => c.group.visible));
    });
    const rows = indices.map((row, tier) => row.map((i) => fullCells[tier][i].filter((c) => c.group.visible)));
    let counts = rows.map((r) => r.length);
    // A member in the hand keeps its slot's room: lifting one out of the fullest row would
    // otherwise narrow the rack and reflow it into fewer rows until it's put back.
    if (it.counts?.length === counts.length && all.some((c) => c.mode === 'held')) {
      counts = counts.map((n, i) => Math.max(n, it.counts[i]));
      rows.forEach((r, i) => { while (r.length < counts[i]) r.push([]); });
    }
    const cols = compact && fullCols ? Math.min(fullCols, Math.max(1, ...counts)) : fullCols;
    it.fullCells = fullCells;
    it.cellIndices = indices;
    it.fullCols = fullCols;
    it.cells = rows;
    it.keys = tiers.map((t) => t.key);
    this.build(it, tiers, counts, cols);
    if (!it.placed) this.place(it, mem);
    it.fresh = false;
    for (const c of pending) c.rackNew = false;
    rows.forEach((row, tier) => row.forEach((cell, i) => cell.forEach((c, k) => {
      c.slot = { top: n.key, tier, i, k }; // k > 0: stacked on the cart(s) in the cell
      c.hasPos = true;
      if (c.mode === 'slot') return; // already on its way; follow() reads the new slot
      const pose = this.slotPose(c);
      if (c.planted && c.mode === 'free' && c.pbody.position.distanceTo(pose.pos) < 0.01) return;
      if (instant || pending.includes(c) || !c.inWorld) this.seat(c);
      else b.hold(c, 'slot');
    })));
    if (created && it.placed) this.clear(it); // nothing loose left inside it (say, saved before it stood there)
  }

  /** One tier's cells, row by row: carts at the places the saved order gives them (a name
   *  that isn't racked leaves its cell empty), newcomers in the first empty cell or at the end;
   *  no saved order: name order. Padded to the grid the user set (`cols` × `rows`). */
  cellsFor(node, carts, cols) {
    const lay = node.card.layout ?? {};
    const byNm = new Map(carts.map((c) => [c.card.name, c]));
    let cells; // each cell: the carts in it, bottom first (an empty list: an empty cell)
    if (lay.order?.length) {
      cells = lay.order.map((nm) => (nm ? nm.split('\t') : []).map((n) => byNm.get(n)).filter(Boolean));
      const placed = new Set(cells.flat());
      for (const c of carts.filter((x) => !placed.has(x)).sort((x, y) => byName(x.card.name, y.card.name))) {
        const k = cells.findIndex((x) => !x.length);
        if (k >= 0) cells[k] = [c]; else cells.push([c]);
      }
    } else cells = [...carts].sort((x, y) => byName(x.card.name, y.card.name)).map((c) => [c]);
    let len = Math.max(cells.length, (lay.rows || 0) * cols);
    if (cols) len = Math.ceil(len / cols) * cols;
    while (cells.length < len) cells.push([]);
    return cells;
  }

  /** A rack's state. A group card with a pos but no pose was placed as a rack before; one
   *  with a pose (where the folder lay as a project) or no pos at all gets a new rack with
   *  every member in it. */
  create(n) {
    const holder = new THREE.Group();
    const tiltG = new THREE.Group(); // the shelf's body (the mat stays flat): tips over when it topples
    holder.add(tiltG);
    this.root.add(holder);
    const lay = n.card.layout ?? {};
    const it = { key: n.key, node: n, rack: null, holder, tiltG, yaw: lay.yaw || 0, yawVel: 0, yawTo: null, fall: lay.fallen || 0, tilt: lay.fallen ? Math.PI / 2 : 0, tiltVel: 0, standing: false, turnSaved: '', mat: null, body: null, sig: '',
      pos: new THREE.Vector3(), goal: new THREE.Vector3(), vel: new THREE.Vector3(), acc: new THREE.Vector3(), pushing: new Set(), lift: 0, dragging: false, moving: false,
      placed: false, fresh: true, saved: '' };
    const p = n.card.pos;
    if (p && !n.card.pose) {
      it.pos.set(p[0], 0, p[1]); it.goal.copy(it.pos);
      it.placed = true; it.fresh = false;
      it.saved = this.posKey(it);
    }
    return it;
  }

  /** (Re)build a rack's model, mat and colliders when its tiers, counts or colours changed. */
  build(it, tiers, counts, cols = 0) {
    const zones = this.b.zones;
    const spec = tiers.map((t, i) => ({ key: t.key, label: t.key.split('/').pop(), count: counts[i], color: zones.colorOf(t) }));
    const sig = JSON.stringify([this.model, spec.map((s) => [s.key, s.count, s.color.getHex()]), this.theme, cols]);
    if (sig === it.sig) return;
    const grew = it.rack && (counts.some((c, i) => c > (it.counts?.[i] ?? 0)) || tiers.length > it.counts.length);
    const { W, D, H } = this.b.dims();
    if (it.rack) { it.rack.object.removeFromParent(); it.rack.dispose(); }
    const Model = models.get(this.model);
    const rack = new Model({ tiers: spec, dims: { W, D, H }, theme: { ...this.theme, ink: '#16181c' }, cols });
    rack.object.userData.rackKey = it.key;
    it.tiltG.add(rack.object);
    it.rack = rack; it.sig = sig; it.counts = counts;
    this.buildMat(it, spec[0].color);
    if (it.body) this.b.world.removeBody(it.body);
    // Kinematic: it doesn't give way, but its velocity shoves the loose carts it meets.
    const body = it.body = new CANNON.Body({ type: CANNON.Body.KINEMATIC, material: this.b.physMat, allowSleep: false });
    for (const c of rack.colliders) {
      body.addShape(new CANNON.Box(new CANNON.Vec3(c.half.x, c.half.y, c.half.z)),
        new CANNON.Vec3(c.position.x, c.position.y, c.position.z),
        new CANNON.Quaternion(c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w));
    }
    // A solid plinth under the whole footprint: thin boards alone let a hard throw tunnel
    // into the rack. Racked carts overlap it, but static bodies don't collide with each other.
    const { w, d } = rack.size;
    const { front, back } = rack.plinth ?? { front: 0, back: -d };
    body.addShape(new CANNON.Box(new CANNON.Vec3(w / 2, PLINTH / 2, (front - back) / 2)),
      new CANNON.Vec3(0, PLINTH / 2, (front + back) / 2));
    this.b.world.addBody(body);
    this.apply(it);
    if (grew && it.placed) this.clear(it);
    this.b.invalidate(true);
  }

  /** The mat under a rack: a rounded rug in the group's colour, its rim lights up while one
   *  of the group's carts is held over it (a drop there puts it back). */
  buildMat(it, color) {
    if (it.mat) { it.holder.remove(it.mat); it.mat.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); }
    const { w, d } = it.rack.size;
    const mw = w + 2 * MAT, md = d + 2 * MAT, r = 0.4;
    const fill = new THREE.Mesh(new THREE.ShapeGeometry(roundedRect(mw, md, r), 6),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(this.theme.table).lerp(color, 0.12), roughness: 0.95 }));
    const rim = new THREE.Mesh(new THREE.ShapeGeometry(frameShape(mw, md, r, 0.07), 6), new THREE.MeshBasicMaterial({ color }));
    rim.position.z = 0.002;
    rim.userData.color = color.clone();
    fill.receiveShadow = true;
    const mat = it.mat = new THREE.Group();
    mat.add(fill, rim);
    mat.rotation.x = -Math.PI / 2;
    mat.position.set(0, 0.012, -d / 2);
    it.rim = rim;
    it.matFill = fill;
    this.hoverRim(it, false);
    it.holder.add(mat);
  }

  hoverRim(it, on) {
    if (it.rimOn === on) return false;
    it.rimOn = on;
    it.rim.material.color.copy(it.rim.userData.color).multiplyScalar(on ? 1.25 : 0.6);
    return true;
  }

  dropItem(it) {
    this.root.remove(it.holder);
    it.rack?.dispose();
    it.mat?.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    if (it.body) this.b.world.removeBody(it.body);
    this.b.invalidate(true);
  }

  /** Put the model and colliders where the rack is now: turned about the middle of its
   *  footprint (yaw), its body tipped about the edge it falls over (tilt). */
  apply(it) {
    const { d } = it.rack?.size ?? { d: 0 };
    const [rx, rz] = rot(0, -d / 2, it.yaw);
    it.holder.position.set(it.pos.x + 0 - rx, 0, it.pos.z - d / 2 - rz);
    it.holder.rotation.y = it.yaw;
    if (it.rack) {
      const g = it.tiltG;
      if (it.fall && it.tilt > 1e-4) {
        const { w } = it.rack.size, f = FALL_DIR[it.fall];
        const pl = new THREE.Vector3(f[0] * w / 2, 0, it.fall === 1 ? 0 : it.fall === 2 ? -d : -d / 2);
        const n = new THREE.Vector3(0, 1, 0).cross(new THREE.Vector3(f[0], 0, f[1]));
        g.quaternion.setFromAxisAngle(n, it.tilt);
        g.position.copy(pl).sub(pl.clone().applyQuaternion(g.quaternion));
      } else { g.quaternion.identity(); g.position.set(0, 0, 0); }
      it.rack.object.position.y = it.lift;
    }
    it.holder.updateMatrixWorld(true);
    if (it.body) {
      const o = it.rack.object, p = new THREE.Vector3(), q = new THREE.Quaternion();
      o.matrixWorld.decompose(p, q, new THREE.Vector3());
      it.body.position.set(p.x, p.y, p.z);
      it.body.quaternion.set(q.x, q.y, q.z, q.w);
      it.body.velocity.set(it.vel.x, 0, it.vel.z);
      it.body.aabbNeedsUpdate = true;
    }
  }

  /** The footprint in the shelf's own frame (x0..x1, z0..z1; the mat included): the upright
   *  rectangle, or what a toppled shelf covers on the floor. */
  ext(it) {
    const { w, d, h } = it.rack.size, M = MAT, cs = Math.cos(it.tilt), sn = Math.sin(it.tilt);
    const e = { x0: -w / 2 - M, x1: w / 2 + M, z0: -d - M, z1: M };
    switch (it.fall) {
      case 1: e.z0 = -d * cs - M; e.z1 = M + h * sn; break;
      case 2: e.z0 = -d - h * sn - M; e.z1 = -d + d * cs + M; break;
      case 3: e.x0 = -w / 2 - h * sn - M; e.x1 = -w / 2 + w * cs + M; break;
      case 4: e.x1 = w / 2 + h * sn + M; e.x0 = w / 2 - w * cs - M; break;
    }
    return e;
  }

  /** The footprint as a turned rectangle: centre, half sizes, yaw (rack origin at x, z). */
  obb(it, x = it.pos.x, z = it.pos.z) {
    const e = this.ext(it), d = it.rack.size.d;
    const lx = (e.x0 + e.x1) / 2, lz = (e.z0 + e.z1) / 2 + d / 2; // relative to the footprint's middle
    const [rx, rz] = rot(lx, lz, it.yaw);
    return { cx: x + rx, cz: z - d / 2 + rz, hx: (e.x1 - e.x0) / 2, hz: (e.z1 - e.z0) / 2, yaw: it.yaw };
  }

  /** Footprint rectangle (mat included, turned or toppled: its bounding box) of a rack at (x, z). */
  rect(it, x = it.goal.x, z = it.goal.z) {
    const o = this.obb(it, x, z), c = Math.abs(Math.cos(o.yaw)), sn = Math.abs(Math.sin(o.yaw));
    const hx = c * o.hx + sn * o.hz, hz = sn * o.hx + c * o.hz;
    return { x0: o.cx - hx, x1: o.cx + hx, z0: o.cz - hz, z1: o.cz + hz };
  }

  /** Where a new rack goes: its group card's spot if that's clear, else below everything. */
  place(it, members) {
    const { W, D, GAP_Z } = this.b.dims();
    const others = [...this.b.carts.values()].filter((c) => c.hasPos && c.group.visible && !members.includes(c) && !c.racked);
    const rects = [...this.items.values()].filter((o) => o !== it && o.placed && o.rack).map((o) => this.rect(o));
    for (const c of others) rects.push({ x0: c.target.x - W / 2, x1: c.target.x + W / 2, z0: c.target.z - D / 2, z1: c.target.z + D / 2 });
    const clear = (x, z) => { const r = this.rect(it, x, z); return !rects.some((o) => o.x0 < r.x1 && o.x1 > r.x0 && o.z0 < r.z1 && o.z1 > r.z0); };
    const p = it.node.card.pos;
    if (p && clear(p[0], p[1])) it.goal.set(p[0], 0, p[1]);
    else if (!rects.length) it.goal.set(0, 0, it.rack.size.d / 2);
    else {
      const x0 = Math.min(...rects.map((r) => r.x0)), z1 = Math.max(...rects.map((r) => r.z1));
      it.goal.set(x0 + MAT + it.rack.size.w / 2, 0, z1 + GAP_Z / 2 + MAT + it.rack.size.d);
    }
    it.pos.copy(it.goal);
    it.placed = true;
    this.apply(it);
    this.clear(it);
    this.b.pendingSave = this.b.pendingSave || 1e-6; // its spot gets saved
  }

  /** Loose carts the rack now stands on: its own group's go into it, others move out in front. */
  clear(it) {
    const { D } = this.b.dims();
    for (const c of this.b.carts.values()) {
      if (c.racked || !c.inWorld || c.mode !== 'free' || !this.inside(it, c.pbody.position.x, c.pbody.position.z)) continue;
      if (this.itemFor(c) === it) { c.racked = true; this.needSync = true; continue; }
      this.b.drop(c, c.pbody.position.x, it.goal.z + MARGIN + D / 2 + 0.2);
    }
  }

  /** A racked cart's slot pose in world space (follows the rack while it moves). */
  slotPose(c) {
    const it = c.slot && this.items.get(c.slot.top);
    const s = it?.rack?.slots[c.slot.tier]?.[c.slot.i];
    if (!s) return null;
    // Stacked carts step out along the board's normal, each its own thickness from the one behind.
    const out = new THREE.Vector3(0, (this.b.dims().H + 0.03) * (c.slot.k ?? 0), 0).applyQuaternion(s.quaternion);
    const o = it.rack.object, q = o.getWorldQuaternion(new THREE.Quaternion());
    return { pos: s.position.clone().add(out).applyMatrix4(o.matrixWorld), quat: q.multiply(s.quaternion) };
  }

  /** Frame step for a cart flying to its slot (mode `slot`): seated once there and the rack is still. */
  follow(c, k) {
    const pose = this.slotPose(c);
    if (!pose) { c.racked = false; c.slot = null; this.b.drop(c, c.group.position.x, c.group.position.z); return; }
    const it = this.items.get(c.slot.top);
    // Loosely anchored: the rack's acceleration and hits slide it in its slot, a spring pulls it
    // back, and a hard enough hit pops it out. Each cart's spring differs a little.
    const dt = this.dt || 0.016;
    if (!c.slide && it.moving && it.acc.lengthSq() > 0.01) c.slide = { x: 0, z: 0, vx: 0, vz: 0 };
    const s = c.slide;
    if (s) {
      const kv = SLIDE_K * (0.85 + 0.3 * ((c.slot.i * 5 + c.slot.tier * 3) % 7) / 6);
      s.vx += (-kv * s.x - SLIDE_C * s.vx - it.acc.x) * dt;
      s.vz += (-kv * s.z - SLIDE_C * s.vz - it.acc.z) * dt;
      s.x += s.vx * dt;
      s.z += s.vz * dt;
      if (Math.hypot(s.x, s.z) > POP) { this.pop(c, s); return; }
      if (Math.hypot(s.x, s.z) < 0.003 && Math.hypot(s.vx, s.vz) < 0.05) c.slide = null;
      else pose.pos.x += s.x, pose.pos.z += s.z;
    }
    if (it.dragging || it.moving) { c.group.position.copy(pose.pos); c.group.quaternion.copy(pose.quat); } // locked to its rack
    else { c.group.position.lerp(pose.pos, k); c.group.quaternion.slerp(pose.quat, k); }
    c.pbody.position.set(c.group.position.x, c.group.position.y, c.group.position.z);
    c.pbody.quaternion.set(c.group.quaternion.x, c.group.quaternion.y, c.group.quaternion.z, c.group.quaternion.w);
    if (!c.slide && !it.dragging && !it.moving && c.group.position.distanceTo(pose.pos) < 0.02 && c.group.quaternion.angleTo(pose.quat) < 0.02) this.seat(c);
  }

  /** A hard knock: the cart leaves its slot, flying the way it slid, and falls to the table. */
  pop(c, s) {
    const pos = c.group.position.clone(), quat = c.group.quaternion.clone();
    const it = this.items.get(c.slot.top);
    const len = Math.hypot(s.x, s.z) || 1, speed = 1.5 + Math.hypot(s.vx, s.vz) * 0.5;
    this.release(c);
    c.fromSlot = null;
    c.slide = null;
    this.b.placeBody(c, pos, quat);
    c.pbody.velocity.set((s.x / len) * speed + (it?.vel.x ?? 0), 1.5, (s.z / len) * speed + (it?.vel.z ?? 0)); // keeps the rack's momentum
    c.pbody.angularVelocity.set((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6);
    this.b.pendingSave = this.b.pendingSave || 1e-6;
  }

  /** Stand a cart in its slot: static, like a planted cart, until picked up. */
  seat(c) {
    const pose = this.slotPose(c);
    if (!pose) return;
    this.b.plant(c, 0, 0, pose);
    this.b.pendingSave = this.b.pendingSave || 1e-6;
  }

  /** A cart leaves its rack (picked up, nudged, rewound elsewhere): the rest close up. */
  release(c) {
    if (!c.racked) { c.fromSlot = null; return; }
    this.freeze(c);
    c.racked = false;
    c.fromSlot = c.slot; // lit up while it's in the hand, so it's clear where it goes back
    c.slide = null;
    c.slot = null;
    this.needSync = true;
  }

  /** Lifting a cart out of a tier with no saved order pins the cells as they are, so the rest stay
   *  put and the hole shows where it can go back (kept in memory; saved by a reorder). */
  freeze(c) {
    const it = c.slot && this.items.get(c.slot.top), node = this.nodes.get(c.card.parent);
    const cells = it?.fullCells?.[c.slot.tier];
    if (!node || !cells || node.card.layout?.order?.length) return;
    node.card.layout = { ...node.card.layout, order: cells.map((cell) => (cell.length ? cell.map((x) => x.card.name).join('\t') : null)) };
  }

  /** Where a held cart over its own rack would land, from the pointer (screen px): a gap between two
   *  cells (`before` / `after`, the wide side bands), or into a cell (`swap`, lower middle; `stack`,
   *  upper middle: it goes on top of what's in the cell). Lights it up, and lifts the carts it
   *  would land next to; null when over no cell. */
  aim(c, cx, cy) {
    let spot = null;
    const it = this.itemFor(c);
    const tier = it?.keys ? it.keys.indexOf(c.card.parent) : -1;
    if (it?.rack && tier >= 0) { // by the pointer on screen, not the floor point: upper rows stand behind where the ray meets the floor
      const { W, D } = this.b.dims();
      const el = this.b.renderer.domElement, r = el.getBoundingClientRect();
      const px = (v) => { const p = v.clone().project(this.b.camera); return [r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height]; };
      let best = Infinity;
      it.rack.slots[tier].forEach((sl, j) => {
        const base = sl.position.clone().applyMatrix4(it.rack.object.matrixWorld);
        const qw = it.rack.object.getWorldQuaternion(new THREE.Quaternion());
        const [x0, y0] = px(base);
        const [x1, y1] = px(base.clone().add(new THREE.Vector3(W / 2, 0, 0).applyQuaternion(qw)));
        const [x2, y2] = px(base.clone().add(new THREE.Vector3(0, 0, D / 2).applyQuaternion(qw.clone().multiply(sl.quaternion))));
        const ax = [x1 - x0, y1 - y0], ay = [x2 - x0, y2 - y0];
        const det = ax[0] * ay[1] - ax[1] * ay[0];
        if (Math.abs(det) < 1e-3) return;
        const dx = cx - x0, dy = cy - y0;
        const u = (dx * ay[1] - dy * ay[0]) / det, v = (ax[0] * dy - ax[1] * dx) / det; // pointer in the cell's own axes, ±1 at its edges
        if (Math.abs(u) > 1.25 || Math.abs(v) > 1 || u * u + v * v >= best) return;
        best = u * u + v * v;
        const lower = y2 < y0 ? v < 0 : v > 0; // the cart's far end (+z) is up the board (v>0 is up the screen): "lower" = nearer the viewer
        const mode = Math.abs(u) <= 0.35 ? (lower ? 'swap' : 'stack') : u < 0 ? 'before' : 'after';
        spot = { it, tier, j, mode };
      });
    }
    this.showSpot(spot);
  }

  /** Carts beside a drop spot rise a little (out of the board, toward the viewer) and settle back. */
  stepLifts(k) {
    const targets = this.liftTargets ?? new Map();
    this.lifted ??= new Set();
    let moving = false;
    for (const c of new Set([...this.lifted, ...targets.keys()])) {
      const t = targets.get(c) ?? 0, cur = c.lift ?? 0;
      const next = Math.abs(t - cur) < 0.003 ? t : cur + (t - cur) * k;
      if (next === cur) { if (!t) this.lifted.delete(c); continue; }
      c.lift = next;
      c.innerY0 ??= c.inner.position.y;
      c.inner.position.y = c.innerY0 + next;
      this.lifted.add(c);
      moving = true;
    }
    return moving;
  }

  /** Light the spot: a bar in the gap, or a tint over the cell. */
  showSpot(spot) {
    const same = this.spot && spot && this.spot.it === spot.it && this.spot.tier === spot.tier && this.spot.j === spot.j && this.spot.mode === spot.mode;
    if (same) return;
    this.spot = spot;
    this.liftTargets = new Map();
    if (spot) {
      const cells = spot.it.cells[spot.tier] ?? [], cols = spot.it.rack.cols;
      const lift = (j, amt) => { for (const c of cells[j] ?? []) this.liftTargets.set(c, amt); };
      if (spot.mode === 'before' || spot.mode === 'after') {
        const g = spot.mode === 'before' ? spot.j : spot.j + 1; // the gap is just before cell g
        if (g % cols > 0) lift(g - 1, 0.2);
        if (g % cols > 0 || spot.mode === 'before') lift(g, 0.2);
      } else lift(spot.j, spot.mode === 'swap' ? 0.3 : 0.15);
    }
    if (this.spotMesh) { this.spotMesh.parent?.remove(this.spotMesh); this.spotMesh.geometry.dispose(); this.spotMesh.material.dispose(); this.spotMesh = null; }
    if (spot) {
      const { W, D } = this.b.dims();
      const sl = spot.it.rack.slots[spot.tier][spot.j];
      const row = spot.it.rack.slots[spot.tier];
      const pitch = row.length > 1 ? Math.abs(row[1].position.x - row[0].position.x) || W + 0.4 : W + 0.4;
      const bar = spot.mode === 'before' || spot.mode === 'after';
      const geo = bar ? new THREE.BoxGeometry(0.1, 0.5, D) : new THREE.BoxGeometry(W + 0.12, 0.2, D + 0.12);
      const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(this.theme.accent), transparent: true, opacity: spot.mode === 'stack' ? 0.25 : 0.75, depthTest: false });
      const m = this.spotMesh = new THREE.Mesh(geo, mat);
      m.renderOrder = 6;
      m.quaternion.copy(sl.quaternion);
      m.position.copy(sl.position);
      if (bar) m.position.x += (spot.mode === 'before' ? -1 : 1) * pitch / 2;
      spot.it.rack.object.add(m);
    }
    this.b.invalidate();
  }

  /** A held cart dropped on a spot: the tier's cells are reordered and saved. */
  commitDrop(c, sp) {
    const { it, tier, mode } = sp;
    const node = this.nodes.get(c.card.parent);
    const cells = it.fullCells[tier];
    const j = it.cellIndices[tier][sp.j] ?? cells.length;
    const names = cells.map((cell) => cell.length ? cell.map((x) => x.card.name).join('\t') : null);
    const name = c.card.name;
    const from = names.findIndex((s) => s && s.split('\t').includes(name));
    if (from >= 0) {
      const rest = names[from].split('\t').filter((n) => n !== name);
      names[from] = rest.length ? rest.join('\t') : null;
    }
    const put = (k, v) => { while (names.length <= k) names.push(null); names[k] = v; };
    if (mode === 'stack') {
      put(j, names[j] ? `${names[j]}\t${name}` : name); // on top of whatever is in the cell
    } else if (mode === 'swap') {
      const was = names[j];
      put(j, name);
      if (was) { if (from >= 0 && names[from] == null) names[from] = was; else { const k = names.indexOf(null); put(k >= 0 ? k : names.length, was); } }
    } else {
      const g = mode === 'before' ? j : j + 1;
      if (names[g] == null) put(g, name);
      else {
        names.splice(g, 0, name);
        const k = names.indexOf(null, g + 1);
        if (k >= 0) names.splice(k, 1); // the shift uses up the next empty cell
      }
    }
    while (names.length && names[names.length - 1] == null) names.pop();
    const cols = it.fullCols || it.rack.cols;
    const rows = Math.max(node.card.layout?.rows || 0, Math.ceil(names.length / cols), 1);
    this.setLayout(node.card, { ...node.card.layout, order: names, rows });
    const top = it.node.card;
    if (!top.layout?.cols) this.setLayout(top, { ...top.layout, cols });
  }

  setLayout(card, layout) {
    card.layout = layout;
    this.b.h.onLayout?.(card, layout);
    this.needSync = true;
  }

  /** A member let go (or come to rest) over its own rack goes back in. True if it did. */
  claim(c, x = c.target.x, z = c.target.z) {
    const it = this.itemFor(c);
    const sp = this.spot && this.spot.it === it && this.spot.tier === it?.keys?.indexOf(c.card.parent) ? this.spot : null;
    if (!it?.rack || it.dragging || !(sp || this.inside(it, x, z))) return false;
    this.showSpot(null);
    if (sp) this.commitDrop(c, sp);
    c.racked = true;
    c.hasPos = true;
    this.needSync = true;
    return true;
  }

  /** Loose members that came to rest over their rack (a throw that landed there). */
  absorb() {
    let any = false;
    for (const c of this.b.carts.values()) {
      if (c.racked || !c.inWorld || c.mode !== 'free' || c.planted) continue;
      if (this.claim(c, c.pbody.position.x, c.pbody.position.z)) any = true;
    }
    return any;
  }

  /** Light the rim of the rack a held cart would go back into. */
  hover(c) {
    if (!c) this.needSync = true; // let go: a rack kept wide for a held cart may shrink now
    let changed = false;
    for (const it of this.items.values()) {
      if (it.rim && this.hoverRim(it, !!c && this.itemFor(c) === it && this.inside(it, c.target.x, c.target.z))) changed = true;
    }
    if (changed) this.b.invalidate();
  }

  /** The rack under the ray: `{ card, tab, rack }` (tab: its name sign). */
  pick(raycaster) {
    const items = [...this.items.values()].filter((it) => it.rack);
    if (!items.length) return null;
    const hit = raycaster.intersectObjects(items.flatMap((it) => [...it.rack.pickables, it.matFill]), true)[0]; // the mat is a handle too
    if (!hit) return null;
    let o = hit.object, tab = false;
    for (; o && o.userData.rackKey === undefined; o = o.parent) if (items.some((it) => it.rack.marquee === o)) tab = true;
    const it = o ? this.items.get(o.userData.rackKey) : items.find((i) => i.matFill === hit.object);
    return it ? { card: it.node.card, tab, rack: it } : null;
  }

  /** Pick a rack up: it lifts a hair, stays on the table and shoves what it meets; its racked
   *  carts ride along. */
  grab(it) {
    it.dragging = true;
    it.body.collisionResponse = true;
    this.ride(it);
  }

  /** The pointer only sets where the dragged rack is pulled to (through its weight, see
   *  `update`). What it hits is decided by where it actually is each frame (`collide`), so a rack
   *  in the way is pushed by the rack's body, not by the pointer running ahead of it. */
  moveRack(it, x, z) {
    it.goal.set(x, 0, z);
  }

  /** How much a rack weighs: its frame plus what's standing in it. */
  mass(it) {
    return 1 + 0.05 * (it.counts?.reduce((a, b) => a + b, 0) ?? 0);
  }

  /** Rack `a`, moving, strikes rack `b` at `ct` (contact normal a→b, point): momentum passes on
   *  (partly bouncy), an off-centre hit spins them (yaw), every racked cart of both lags behind
   *  its rack's sudden change of speed, and a hard enough knock topples `b` (D48). */
  hit(a, b, ct) {
    const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z, len = Math.hypot(dx, dz) || 1;
    const ux = ct?.nx ?? dx / len, uz = ct?.nz ?? dz / len;
    const closing = a.vel.x * ux + a.vel.z * uz - (b.vel.x * ux + b.vel.z * uz);
    if (closing < 0.3) return;
    const ma = this.mass(a), mb = this.mass(b), j = closing * (1 + REST);
    const da = -j * mb / (ma + mb), db = j * ma / (ma + mb); // speed change along (ux, uz)
    a.vel.x += da * ux; a.vel.z += da * uz;
    b.vel.x += db * ux; b.vel.z += db * uz;
    if (ct) { // angular impulse r × Δv, over the radius of gyration squared
      for (const [r, dv] of [[a, da], [b, db]]) {
        const o = this.obb(r), k2 = (r.rack.size.w ** 2 + r.rack.size.d ** 2) / 12;
        r.yawVel += ((ct.py - o.cz) * dv * ux - (ct.px - o.cx) * dv * uz) / k2;
        r.yawVel = Math.max(-6, Math.min(6, r.yawVel));
      }
    }
    this.kick(a, da * ux, da * uz);
    this.kick(b, db * ux, db * uz);
    if (!b.fall && db > TOPPLE_V * (1 + 0.03 * (b.counts?.reduce((x, y) => x + y, 0) ?? 0))) this.topple(b, ux, uz);
  }

  /** The rack's speed just changed by (dvx, dvz): its carts, anchored loosely, don't change with it. */
  kick(it, dvx, dvz) {
    for (const c of this.b.carts.values()) {
      if (!c.racked || c.slot?.top !== it.key || !c.group.visible) continue;
      const s = c.slide ??= { x: 0, z: 0, vx: 0, vz: 0 };
      s.vx -= dvx * SHOCK;
      s.vz -= dvz * SHOCK;
    }
  }

  /** Real contact: a rack that is dragged, spinning or tipping pushes whatever its footprint
   *  really overlaps out of the way (chains of them, three deep), the first touch being a hit
   *  (D33, D48). If something can't give way, the pusher is stopped there instead. */
  collide() {
    for (const it of this.items.values()) {
      if (!it.rack || !(it.dragging || it.moving || it.yawTo != null || Math.abs(it.yawVel) > 0.02 || (it.fall && it.tilt < Math.PI / 2 - 1e-3))) continue;
      const now = new Map();
      const blocked = this.shove(it, 0, now);
      if (blocked) {
        // Back out of the rack it can't move and lose the speed into it.
        it.pos.x -= blocked.nx * blocked.depth; it.pos.z -= blocked.nz * blocked.depth;
        const into = it.vel.x * blocked.nx + it.vel.z * blocked.nz;
        if (into > 0) { it.vel.x -= into * blocked.nx; it.vel.z -= into * blocked.nz; }
        it.yawVel *= 0.5;
        this.apply(it); this.wakeNear(it);
      }
      for (const [r, ct] of now) if (!it.pushing.has(r)) this.hit(it, r, ct);
      it.pushing = new Set(now.keys());
    }
  }

  /** Penetration of turned rectangle `b` into `a` along the axis it's least deep on, with a
   *  small gap kept: `{ nx, nz, depth }` pushing b away from a, or null if they don't touch. */
  sat(a, b) {
    const ax = (o) => [[Math.cos(o.yaw), -Math.sin(o.yaw)], [Math.sin(o.yaw), Math.cos(o.yaw)]];
    const g = GAPR / 2, A = { ...a, hx: a.hx + g, hz: a.hz + g }, B = { ...b, hx: b.hx + g, hz: b.hz + g };
    const reach = (o, n) => { const [u, v] = ax(o); return o.hx * Math.abs(n[0] * u[0] + n[1] * u[1]) + o.hz * Math.abs(n[0] * v[0] + n[1] * v[1]); };
    let best = null;
    for (const n of [...ax(A), ...ax(B)]) {
      const dist = (B.cx - A.cx) * n[0] + (B.cz - A.cz) * n[1];
      const depth = reach(A, n) + reach(B, n) - Math.abs(dist);
      if (depth <= 0) return null;
      if (!best || depth < best.depth) best = { nx: Math.sign(dist || 1) * n[0], nz: Math.sign(dist || 1) * n[1], depth };
    }
    return best;
  }

  /** Move every rack that overlaps `a` (where it really is) out of the way, recursively. Returns
   *  null when all gave way, else the contact of the one that couldn't. Racks moved go in `now`
   *  with their contact (normal, point). An off-centre push also turns them a little. */
  shove(a, depth, now) {
    const A = this.obb(a);
    for (const o of this.items.values()) {
      if (o === a || !o.rack || !o.placed || o.dragging) continue;
      const B = this.obb(o);
      const m = this.sat(A, B);
      if (!m) continue;
      if (depth >= 3) return m;
      const was = [o.pos.x, o.pos.z, o.goal.x, o.goal.z, o.yaw];
      o.pos.x += m.nx * m.depth; o.pos.z += m.nz * m.depth;
      // Contact point: halfway between the two edges that meet; its offset from o's middle turns o.
      const pr = (A.hx * Math.abs(m.nx * Math.cos(A.yaw) - m.nz * Math.sin(A.yaw)) + A.hz * Math.abs(m.nx * Math.sin(A.yaw) + m.nz * Math.cos(A.yaw)));
      const px = (A.cx + m.nx * pr + B.cx) / 2, py = (A.cz + m.nz * pr + B.cz) / 2;
      const k2 = (o.rack.size.w ** 2 + o.rack.size.d ** 2) / 12;
      o.yaw += Math.max(-0.05, Math.min(0.05, 0.5 * ((py - B.cz) * m.nx - (px - B.cx) * m.nz) * m.depth / k2));
      o.goal.set(o.pos.x, 0, o.pos.z); // it stays where it was shoved
      const stuck = this.shove(o, depth + 1, now);
      if (stuck) { [o.pos.x, o.pos.z, o.goal.x, o.goal.z, o.yaw] = was; return m; }
      now.set(o, { nx: m.nx, nz: m.nz, px, py });
      o.moving = true;
      this.apply(o); this.ride(o); this.wakeNear(o);
    }
    return null;
  }

  /** Knocked over, toward (ux, uz) in the world: it falls the way of its own side nearest that. */
  topple(it, ux, uz) {
    const [lx, lz] = rot(ux, uz, -it.yaw);
    const dir = Math.abs(lx) > Math.abs(lz) ? (lx > 0 ? 4 : 3) : (lz > 0 ? 1 : 2);
    it.fall = dir; it.tilt = 0.03; it.tiltVel = 1.4; it.standing = false; it.moving = true;
    this.spill(it);
    this.b.pendingSave = this.b.pendingSave || 1e-6;
  }

  /** Everything standing in a toppling shelf is thrown out, the way it falls. */
  spill(it) {
    const f = FALL_DIR[it.fall], [wx, wz] = rot(f[0], f[1], it.yaw);
    for (const c of [...this.b.carts.values()]) {
      if (!c.racked || c.slot?.top !== it.key) continue;
      const pos = c.group.position.clone(), quat = c.group.quaternion.clone();
      this.release(c);
      c.fromSlot = null; c.slide = null;
      this.b.placeBody(c, pos, quat);
      c.pbody.velocity.set(wx * (1 + Math.random() * 2.5) + it.vel.x, 1 + Math.random() * 2, wz * (1 + Math.random() * 2.5) + it.vel.z);
      c.pbody.angularVelocity.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
    }
    this.needSync = true;
  }

  /** Stand a toppled shelf back up (it lifts and swings upright). Its carts stay where they fell. */
  standUp(key) {
    const it = this.items.get(key);
    if (it?.fall) { it.standing = true; it.moving = true; this.b.invalidate(); }
  }

  /** Turn a shelf by `by` radians (a smooth swing), or straight with `to` = 0. */
  turn(key, by, to = null) {
    const it = this.items.get(key);
    if (!it?.rack) return;
    it.yawTo = to != null ? to : Math.round((it.yaw + by) * 1e4) / 1e4;
    it.moving = true;
    this.b.invalidate();
  }

  /** Spin and tip dynamics for one rack, a frame. True while anything still moves. */
  stepTurn(it, dt) {
    let busy = false;
    if (it.yawTo != null) {
      it.yaw += (it.yawTo - it.yaw) * (1 - Math.exp(-dt * 9));
      it.yawVel = 0;
      if (Math.abs(it.yawTo - it.yaw) < 0.002) { it.yaw = it.yawTo; it.yawTo = null; } else busy = true;
    } else if (Math.abs(it.yawVel) > 0.01) {
      it.yaw += it.yawVel * dt;
      it.yawVel *= Math.exp(-dt * YAW_DAMP);
      busy = true;
    } else it.yawVel = 0;
    if (it.fall) {
      if (it.standing) {
        it.tilt = Math.max(0, it.tilt - dt * 1.6);
        if (it.tilt <= 0) { it.fall = 0; it.standing = false; } else busy = true;
      } else if (it.tilt < Math.PI / 2 || it.tiltVel) {
        it.tiltVel += TOPPLE_G * Math.sin(Math.max(it.tilt, 0.05)) * dt;
        it.tilt += it.tiltVel * dt;
        if (it.tilt >= Math.PI / 2) {
          it.tilt = Math.PI / 2;
          it.tiltVel = it.tiltVel > 2 ? -it.tiltVel * 0.25 : 0; // a small bounce
        }
        busy = true;
      }
    }
    return busy;
  }

  /** The shelf's turn and fall, once they settle, are saved with its layout. */
  saveTurn(it) {
    if (it.dragging || it.yawTo != null || Math.abs(it.yawVel) > 0.01 || (it.fall && (it.standing || it.tiltVel || it.tilt < Math.PI / 2))) return;
    const yaw = Math.round(it.yaw * 1e3) / 1e3, key = `${yaw}|${it.fall}`;
    if (key === it.turnSaved) return;
    it.turnSaved = key;
    const card = it.node.card, lay = card.layout ?? {};
    if ((lay.yaw ?? 0) === yaw && (lay.fallen ?? 0) === it.fall) return;
    this.setLayout(card, { ...lay, yaw: yaw || null, fallen: it.fall || null });
  }

  putDown(it) {
    it.dragging = false;
    it.pushing = new Set();
    it.goal.set(it.pos.x, 0, it.pos.z); // it rests where it got to, not where the pointer was
    this.clear(it);
    this.b.pendingSave = this.b.pendingSave || 1e-6;
  }

  /** Layout and history place racks without sweeping their colliders through the desk. */
  placeAt(it, x, z, instant = false) {
    it.goal.set(x, 0, z);
    it.pos.copy(it.goal);
    it.vel.set(0, 0, 0);
    it.acc.set(0, 0, 0);
    it.pushing.clear();
    it.lift = 0;
    it.moving = false;
    this.apply(it);
    for (const c of this.b.carts.values()) {
      if (!c.racked || c.slot?.top !== it.key || !c.group.visible) continue;
      c.slide = null;
      // Carts already seated move as part of the rack. Loose members can still fly back in.
      if (instant || c.planted) this.seat(c);
    }
    this.b.pendingSave = this.b.pendingSave || 1e-6;
    this.b.invalidate(true);
  }

  /** Its racked carts follow the rack until it stops. */
  ride(it) {
    for (const c of this.b.carts.values()) {
      if (c.racked && c.slot?.top === it.key && c.group.visible && c.mode === 'free') this.b.hold(c, 'slot');
    }
  }

  /** Racks have weight: each is pulled toward its goal by a spring, with limits on speed and
   *  acceleration, so it lags the pointer, swings past a little and settles. True while any moves. */
  update(dt) {
    const k = 1 - Math.exp(-dt * 14);
    this.dt = Math.min(dt, 0.05);
    let moving = this.stepLifts(k);
    this.updateGhost();
    for (const it of this.items.values()) {
      const ty = it.dragging ? LIFT : 0;
      const turning = it.rack ? this.stepTurn(it, this.dt) : false;
      const still = !turning && it.pos.distanceTo(it.goal) < 0.005 && it.vel.lengthSq() < 4e-4 && Math.abs(it.lift - ty) < 0.003;
      if (still) {
        if (it.moving) { it.pos.copy(it.goal); it.lift = ty; it.vel.set(0, 0, 0); it.acc.set(0, 0, 0); it.moving = false; this.apply(it); moving = true; }
        if (it.rack) this.saveTurn(it);
        continue;
      }
      if (turning && !it.fall) this.ride(it); // its carts turn with it
      this.stepRack(it, this.dt);
      it.lift += (ty - it.lift) * k;
      it.moving = true;
      moving = true;
      this.apply(it);
      this.wakeNear(it);
    }
    this.collide();
    return moving;
  }

  stepRack(it, dt) {
    const n = Math.max(1, Math.ceil(dt * 120)), h = dt / n, v0x = it.vel.x, v0z = it.vel.z;
    for (let i = 0; i < n; i++) {
      let ax = RACK_W * RACK_W * (it.goal.x - it.pos.x) - 2 * RACK_Z * RACK_W * it.vel.x;
      let az = RACK_W * RACK_W * (it.goal.z - it.pos.z) - 2 * RACK_Z * RACK_W * it.vel.z;
      const am = Math.hypot(ax, az);
      if (am > RACK_AMAX) { ax *= RACK_AMAX / am; az *= RACK_AMAX / am; }
      it.vel.x += ax * h; it.vel.z += az * h;
      const vm = Math.hypot(it.vel.x, it.vel.z);
      if (vm > RACK_VMAX) { it.vel.x *= RACK_VMAX / vm; it.vel.z *= RACK_VMAX / vm; }
      it.pos.x += it.vel.x * h; it.pos.z += it.vel.z * h;
    }
    it.acc.set((it.vel.x - v0x) / dt, 0, (it.vel.z - v0z) / dt);
  }

  /** A moving rack shoves loose carts: wake the ones near it so the simulation sees it coming. */
  wakeNear(it) {
    const r = (it.rack?.size.w ?? 4) / 2 + 3;
    for (const c of this.b.carts.values()) {
      if (c.inWorld && c.mode === 'free' && !c.planted && Math.abs(c.group.position.x - it.pos.x) < r && Math.abs(c.group.position.z - it.pos.z) < r + (it.rack?.size.d ?? 2)) c.pbody.wakeUp();
    }
  }

  /** A faint light on the slot a cart in the hand came out of. */
  updateGhost() {
    const held = [...this.b.carts.values()].find((c) => c.mode === 'held' && c.fromSlot);
    const want = held && this.items.get(held.fromSlot.top)?.rack?.slots[held.fromSlot.tier]?.[held.fromSlot.i];
    const it = held && this.items.get(held.fromSlot.top);
    const sig = want ? `${held.fromSlot.top}:${held.fromSlot.tier}:${held.fromSlot.i}` : null;
    if (this.ghost && (this.ghost.sig !== sig || this.ghost.mesh.parent !== it?.rack?.object)) {
      this.ghost.mesh.parent?.remove(this.ghost.mesh);
      this.ghost.mesh.geometry.dispose(); this.ghost.mesh.material.dispose();
      this.ghost = null;
      this.b.invalidate();
    }
    if (!this.ghost && want) {
      const { W, D } = this.b.dims();
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(W + 0.12, 0.2, D + 0.12),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(this.theme.accent).lerp(new THREE.Color('#ffffff'), 0.5), transparent: true, opacity: 0.22, depthTest: false }));
      mesh.renderOrder = 5;
      mesh.quaternion.copy(want.quaternion);
      mesh.position.copy(want.position);
      it.rack.object.add(mesh);
      this.ghost = { sig, mesh };
      this.b.invalidate();
    }
  }

  /** Lay a rack's carts flat in a block over the spot it stood on (racks switched off). */
  layFlat(it, list) {
    const { W, D, GAP_X, GAP_Z } = this.b.dims();
    const sorted = [...list].sort((x, y) => byName(x.card.name, y.card.name));
    const cols = Math.max(1, Math.ceil(Math.sqrt(sorted.length * 1.5)));
    const r = this.rect(it);
    sorted.forEach((c, i) => this.b.setDown(c, r.x0 + W / 2 + (i % cols) * GAP_X, r.z0 + D / 2 + 1 + Math.floor(i / cols) * GAP_Z));
    this.b.pendingSave = this.b.pendingSave || 1e-6;
  }

  posKey(it) {
    return `${it.goal.x.toFixed(2)},${it.goal.z.toFixed(2)}`;
  }

  /** Rack spots that changed since the last save, as group card positions for onMoved. */
  changedPoses() {
    const out = [];
    for (const it of this.items.values()) {
      if (it.dragging || it.moving || !it.placed) continue;
      const key = this.posKey(it);
      if (key === it.saved) continue;
      it.saved = key;
      const card = it.node.card;
      card.pos = [it.goal.x, it.goal.z]; card.pose = null; // the card main.js holds: a placed rack from now on
      out.push({ id: card.id, x: it.goal.x, z: it.goal.z, pose: null });
    }
    return out;
  }

  /** History: racks are part of a snapshot as `rack:<key>` → [x, 0, z, 0, 0, 0, 1, true]. */
  snapshot(out) {
    for (const it of this.items.values()) if (it.placed) out.set(`rack:${it.key}`, [it.goal.x, 0, it.goal.z, 0, 0, 0, 1, true]);
  }

  /** Undo/redo to entry `id` → `p` of snapshot `rest`. True if the racks handled it: a rack
   *  goes back to its saved position, and a cart above its rack's saved footprint goes into it. */
  rewind(id, p, rest) {
    if (id.startsWith('rack:')) {
      const it = this.items.get(id.slice(5));
      if (it && (Math.abs(it.pos.x - p[0]) > 0.01 || Math.abs(it.pos.z - p[2]) > 0.01 || it.moving)) this.placeAt(it, p[0], p[2]);
      return true;
    }
    const c = this.b.carts.get(id);
    const it = c && this.itemFor(c);
    if (!it?.rack) return false;
    const r = rest.get(`rack:${it.key}`);
    if (!this.inside(it, p[0], p[2], r ? r[0] : it.goal.x, r ? r[2] : it.goal.z)) return false;
    if (!c.racked) { c.racked = true; this.needSync = true; }
    return true;
  }

  /** Tallest rack under a footprint, for dropping and carrying carts over racks. */
  topAt(x, z, hx, hz) {
    let top = 0;
    for (const it of this.items.values()) {
      if (!it.rack || it.dragging || it.fall) continue;
      const { w, d, h } = it.rack.size, [lx, lz] = rot(x - it.pos.x, z - (it.pos.z - d / 2), -it.yaw);
      if (Math.abs(lx) < w / 2 + hx && Math.abs(lz) < d / 2 + hz) top = Math.max(top, h);
    }
    return top;
  }

  /** Grow a box to take in every rack (at its goal), for framing and the shadow box. */
  expandBox(box) {
    for (const it of this.items.values()) {
      if (!it.rack) continue;
      const r = this.rect(it);
      box.expandByPoint(new THREE.Vector3(r.x0, 0, r.z0));
      box.expandByPoint(new THREE.Vector3(r.x1, it.rack.size.h, r.z1));
    }
    return box;
  }

  /** Tidy: every member back in its rack; rack sizes as layout blocks (key → { w, h }). */
  prepareTidy(animate) {
    for (const it of this.items.values()) { it.yaw = 0; it.yawVel = 0; it.yawTo = null; it.fall = 0; it.tilt = 0; it.tiltVel = 0; it.standing = false; if (it.rack) this.apply(it); } // square again
    for (const c of this.b.carts.values()) {
      if (!this.memberOf(c.card)) continue;
      c.racked = true;
      c.rackNew = false;
      c.hasPos = true;
      c.slide = null;
    }
    this.sync({ instant: !animate });
    return new Map([...this.items].map(([key, it]) => [key, { w: it.rack.size.w + 2 * MAT, h: it.rack.size.d + 2 * MAT }]));
  }

  /** A tidy block's corner → the rack's origin (front edge centre). */
  placeTidy(key, [x0, z0], animate) {
    const it = this.items.get(key);
    if (it) this.placeAt(it, x0 + it.rack.size.w / 2 + MAT, z0 + MAT + it.rack.size.d, !animate);
  }
}
