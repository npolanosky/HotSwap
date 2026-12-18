// Isolate a group (D25): double-click a group's rectangle or a shelf's name sign to open it alone.
// The shelf goes away and its carts lie flat on a stage (where they were last left there, see
// MEMORY), the camera frames them, and everything else is pushed back and blurred. Esc or a click
// on the empty table goes up a level (a subgroup returns to its parent group, then to the board).
//
// Two render passes (see render): the surroundings into a 2D canvas under the WebGL one, which
// CSS blurs and dims, then the group's carts and stage crisp over it on the transparent canvas.
import * as THREE from 'three';

const MEMORY = 'hotswap.isolated'; // { <group key>: { <project name>: [dx, dz] } } relative to where the shelf stood
const MARGIN = 2.2;

export class Isolate {
  constructor(board) {
    this.b = board;
    this.key = null;
    this.saved = null;   // what to restore on leaving: camera, bodies, where carts were
    this.stage = null;
    this.bg = document.createElement('canvas'); // the blurred surroundings
    this.bg.className = 'iso-bg';
    this.bg.hidden = true;
    board.renderer.domElement.before(this.bg);
  }

  get on() { return this.key !== null; }

  /** Is this cart in the isolated group (or is nothing isolated)? */
  has(c) {
    const k = this.key;
    return k === null || c.card.parent === k || !!c.card.parent?.startsWith(`${k}/`);
  }

  /** A rack that must not stand while its group is open. */
  hides(node) {
    return this.on && !node.parent && (this.key === node.key || this.key.startsWith(`${node.key}/`));
  }

  /** Open `key` alone (from the board, or one level further in). */
  enter(key) {
    const b = this.b;
    if (b.sandbox || !key || this.key === key) return;
    const members = [...b.carts.values()].filter((c) => c.group.visible && this.inKey(c, key));
    if (!members.length) return;
    const first = !this.on;
    if (first) this.saved = { cam: { target: b.camTarget.clone(), dist: b.camDist }, bodies: [], before: new Map(), top: null };
    this.key = key;
    const top = key.split('/')[0];
    const it = b.groupStyle === 'racks' && b.racks.active() ? b.racks.items.get(top) : null;
    const origin = it?.rack && it.placed ? b.racks.rect(it) : null; // where the shelf stood, before it goes
    if (first) for (const c of members) this.saved.before.set(c, { x: c.group.position.x, z: c.group.position.z, racked: !!c.racked });
    if (origin && first) this.saved.top = { key: top, x0: origin.x0, z0: origin.z0 };
    b.setSelection([]);
    if (first) b.racks.sync(); // the shelf is gone (hides()) and its carts lie down
    // Everything else stands still, out of the way of the carts laid out here.
    for (const c of b.carts.values()) {
      if (!this.has(c) && c.inWorld) { b.world.removeBody(c.pbody); c.inWorld = false; this.saved.bodies.push(c); }
      else if (this.has(c) && !c.inWorld && c.group.visible) { b.world.addBody(c.pbody); c.inWorld = true; c.pbody.wakeUp(); }
    }
    if (first) for (const o of b.racks.items.values()) if (o.body && o !== it) { b.world.removeBody(o.body); this.saved.racks = [...(this.saved.racks ?? []), o]; }
    if (first && this.saved.top) this.layOut(members, origin);
    this.frame(members);
    this.bg.hidden = false;
    b.invalidate(true);
    b.h.onIsolate?.(key);
  }

  inKey(c, key) {
    return c.card.parent === key || !!c.card.parent?.startsWith(`${key}/`);
  }

  /** Where the group's carts lie: remembered spots, else a block where the shelf stood. */
  layOut(members, r) {
    const { W, D, GAP_X, GAP_Z } = this.b.dims();
    const mem = this.memory()[this.saved.top.key] ?? {};
    const sorted = [...members].sort((x, y) => x.card.name.toLowerCase().localeCompare(y.card.name.toLowerCase()));
    const cols = Math.max(1, Math.ceil(Math.sqrt(sorted.length * 1.5)));
    sorted.forEach((c, i) => {
      const m = mem[c.card.name];
      const x = m ? r.x0 + m[0] : r.x0 + W / 2 + (i % cols) * GAP_X;
      const z = m ? r.z0 + m[1] : r.z0 + D / 2 + 1 + Math.floor(i / cols) * GAP_Z;
      this.b.setDown(c, x, z);
    });
  }

  memory() {
    try { return JSON.parse(localStorage.getItem(MEMORY) ?? '{}') || {}; } catch { return {}; }
  }

  /** Aim the camera at the carts and lay the stage under them. */
  frame(members) {
    const b = this.b, { W, D } = b.dims();
    const box = new THREE.Box3();
    for (const c of members) box.expandByPoint(c.target ?? c.group.position);
    box.expandByVector(new THREE.Vector3(W / 2 + MARGIN, 0, D / 2 + MARGIN));
    const center = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    this.stage ??= this.makeStage();
    this.stage.scale.set(size.x, 1, size.z);
    this.stage.position.set(center.x, 0.012, center.z);
    b.scene.add(this.stage);
    const vfov = THREE.MathUtils.degToRad(b.camera.fov);
    const dist = Math.max(size.z * 0.85 + 2, (size.x + 2) / b.camera.aspect) / (2 * Math.tan(vfov / 2)) + 3;
    b.camGoal = { target: center.setY(0), dist: THREE.MathUtils.clamp(dist, 8, 140) };
  }

  makeStage() {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: new THREE.Color(this.b.theme.table).offsetHSL(0, 0, 0.035), roughness: 1 }));
    m.receiveShadow = true;
    m.name = 'isolate-stage';
    return m;
  }

  /** One level up: a subgroup goes to its parent group, a group to the whole board. */
  up() {
    if (!this.on) return false;
    const parent = this.key.includes('/') ? this.key.slice(0, this.key.lastIndexOf('/')) : null;
    if (parent && this.b.groupStyle === 'zones') this.enter(parent);
    else this.leave();
    return true;
  }

  leave() {
    const b = this.b, s = this.saved;
    if (!this.on) return;
    this.key = null;
    this.bg.hidden = true;
    this.stage && b.scene.remove(this.stage);
    for (const c of s.bodies) if (!c.inWorld && c.group.visible) { b.world.addBody(c.pbody); c.inWorld = true; c.pbody.wakeUp(); }
    for (const o of s.racks ?? []) if (o.body) b.world.addBody(o.body);
    if (s.top) {
      // Remember where each cart was left, then every cart that stood in the shelf goes back in it.
      const all = this.memory(), mem = all[s.top.key] = {};
      for (const [c, was] of s.before) {
        mem[c.card.name] = [c.group.position.x - s.top.x0, c.group.position.z - s.top.z0];
        if (was.racked) { c.rackNew = true; c.hasPos = false; } else b.setDown(c, was.x, was.z);
      }
      try { localStorage.setItem(MEMORY, JSON.stringify(all)); } catch { /* storage full or off: not remembered */ }
      b.racks.needSync = true;
    }
    b.camGoal = { target: s.cam.target, dist: s.cam.dist };
    this.saved = null;
    b.pendingSave = b.pendingSave || 1e-6;
    b.invalidate(true);
    b.h.onIsolate?.(null);
  }

  /** The frame: surroundings first (blurred by CSS), then the group on top. */
  render() {
    const b = this.b, r = b.renderer, scene = b.scene;
    const kids = scene.children, was = kids.map((o) => o.visible);
    const mine = kids.map((o) => (o === this.stage) || [...b.carts.values()].some((c) => c.group === o && this.has(c)));
    kids.forEach((o, i) => { if (mine[i]) o.visible = false; });
    r.render(scene, b.camera);
    const { width, height } = r.domElement;
    if (this.bg.width !== width || this.bg.height !== height) { this.bg.width = width; this.bg.height = height; }
    this.bg.getContext('2d').drawImage(r.domElement, 0, 0);
    kids.forEach((o, i) => { o.visible = o.isLight ? was[i] : mine[i] && (o === this.stage || was[i]); });
    const bgc = scene.background;
    scene.background = null;
    r.shadowMap.needsUpdate = true; // the group's shadows on the stage
    r.render(scene, b.camera);
    scene.background = bgc;
    kids.forEach((o, i) => { o.visible = was[i]; });
  }
}
