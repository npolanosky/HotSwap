import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { OBB } from 'three/examples/jsm/math/OBB.js';
import { Arcade } from '../src/arcade.js';
import { GameCase } from '../src/case.js';
import { Dock } from '../src/dock.js';
import { GroupRacks } from '../src/racks.js';

const dims = { W: 2, D: 2.4, H: 0.3 };
const cart = new THREE.Vector3(1.03, 0.18, 1.23);
function obb({ position, quaternion, half = cart }) {
  return new OBB(position, half, new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(quaternion)));
}

for (const Model of [Dock, GameCase, Arcade]) {
  test(Model.name + ' fits its footprint and has clear slots, handles and labels', t => {
    // Only text rasterization needs the DOM. Raycasting and the meshes are real.
    const canvas = { getContext: () => ({ fillRect() {}, fillText() {}, measureText: s => ({ width: s.length * 30 }) }) };
    const old = globalThis.document;
    globalThis.document = { createElement: () => canvas };
    t.after(() => { if (old) globalThis.document = old; else delete globalThis.document; });
    for (const cols of [0, 1, 3, 8]) {
      const tiers = [{ label: 'Games', count: 10 }, { label: 'Tools', count: 2 }, { label: 'Empty', count: 0 }];
      const model = new Model({ tiers, dims, cols });
      assert.deepEqual(model.slots.map(row => row.length), [10, 2, 1]);
      assert.equal(model.cols, cols || 5);
      assert(model.pickables.includes(model.marquee));
      const { w, d, h } = model.size;
      const limits = new THREE.Box3(new THREE.Vector3(-w / 2, 0, -d), new THREE.Vector3(w / 2, h, 0)).expandByScalar(1e-5);
      const bounds = new THREE.Box3().setFromObject(model.object, true);
      assert(limits.containsBox(bounds));
      const solids = model.colliders.map(obb);
      const eye = THREE.MathUtils.degToRad(68);
      const dir = new THREE.Vector3(0, -Math.sin(eye), -Math.cos(eye));
      for (const slot of model.slots.flat()) {
        const box = obb(slot);
        assert(!solids.some(other => box.intersectsOBB(other)), 'slot intersects case or neighbouring cartridge');
        solids.push(box);
        const extent = new THREE.Box3(cart.clone().negate(), cart.clone()).applyMatrix4(
          new THREE.Matrix4().makeRotationFromQuaternion(slot.quaternion).setPosition(slot.position));
        assert(limits.containsBox(extent));
      }
      for (const label of model.pickables.filter(m => m.material.map)) {
        const ray = new THREE.Ray(label.position.clone().addScaledVector(dir, -100), dir);
        const hit = new THREE.Vector3();
        for (const box of model.slots.flat().map(obb)) {
          assert(!box.intersectRay(ray, hit) || hit.distanceTo(ray.origin) > 100, 'cart hides label');
        }
      }
      model.dispose();
    }
  });
}

test('switching storage separates overlapping rotated groups without impacts', () => {
  const racks = new GroupRacks({ carts: new Map(), dims: () => dims }, new THREE.Scene());
  racks.placeAt = (it, x, z) => { it.goal.set(x, 0, z); it.pos.copy(it.goal); };
  const fixed = [];
  for (let i = 0; i < 6; i++) {
    const pos = new THREE.Vector3(i, 0, 0);
    racks.items.set(i, { pos, goal: pos.clone(), yaw: 0.3 * i, tilt: 0, rack: { size: { w: 5, d: 7, h: 2 } } });
  }
  racks.makeRoom();
  for (const it of racks.items.values()) {
    const box = racks.obb(it);
    assert(!fixed.some(prev => racks.sat(prev, box)));
    fixed.push(box);
  }
});

test('a saved rear seat survives a shallower model while a loose member stays loose', () => {
  const b = { carts: new Map(), dims: () => dims };
  const racks = new GroupRacks(b, new THREE.Scene());
  const node = { key: 'Games', card: { layout: { cols: 1, rows: 4 } }, kids: [] };
  const it = { key: node.key, fresh: false, placed: true, goal: new THREE.Vector3(), yaw: 0 };
  racks.items.set(node.key, it);
  const member = racked => ({
    card: { name: racked ? 'Seated' : 'Loose', parent: node.key, racked },
    group: { visible: true }, rackNew: true, hasPos: true, pbody: { position: { x: 0, z: -12.09 } },
  });
  const seated = member(true), loose = member(false);
  racks.build = (item, tiers, counts) => {
    assert.deepEqual(counts, [4]);
    item.rack = { size: { w: 3, d: 10.79 } };
  };
  racks.slotPose = () => ({});
  racks.seat = () => {};
  racks.syncOne(node, [seated, loose], true);
  assert(seated.racked && seated.slot);
  assert(!loose.racked && !loose.slot);
});

test('filter sizing packs visible seats and preserves full tiers and saved order', () => {
  const b = {
    carts: new Map(), dims: () => dims, groupActive: (node) => node.key !== 'Games/Old',
    iso: { hides: () => false }, h: {},
    plant: (c) => { c.mode = 'free'; c.planted = true; },
  };
  const racks = new GroupRacks(b, new THREE.Scene());
  const top = { name: 'Games', layout: { cols: 3, rows: 2, order: ['A\tB', 'C', 'D'] } };
  const sub = { name: 'Games/Old', parent: 'Games' };
  racks.setGroups([top, sub]);
  const it = { key: top.name, placed: true };
  racks.items.set(top.name, it);
  racks.firstLayout = false;
  const member = (name, parent, visible) => {
    const c = {
      card: { name, parent }, group: { visible }, racked: true, mode: 'free',
      pbody: { position: { distanceTo: () => 1 } },
    };
    b.carts.set(name, c);
    return c;
  };
  const a = member('A', top.name, false);
  const bCart = member('B', top.name, true);
  member('C', top.name, false);
  const d = member('D', top.name, true);
  const old = member('Old game', sub.name, false);
  a.mode = 'slot';
  a.slot = { top: top.name, tier: 0, i: 0, k: 0 };
  racks.build = (item, tiers, counts, cols) => {
    item.rack = { size: { w: cols, d: counts.length }, cols };
    item.counts = counts;
  };
  racks.slotPose = () => ({});
  racks.seat = () => {};

  racks.sync({ instant: true });
  assert.deepEqual(it.keys, [top.name]);
  assert.deepEqual(it.counts, [2]);
  assert.equal(it.rack.cols, 2);
  assert.equal(a.mode, 'free');
  assert(a.racked && !a.slot);
  assert.equal(bCart.slot.k, 0);
  assert.equal(d.slot.i, 1);

  racks.fitVisible = false;
  racks.sync({ instant: true });
  assert.deepEqual(it.keys, [top.name, sub.name]);
  assert.deepEqual(it.counts, [6, 3]);
  assert.equal(it.rack.cols, 3);
  assert.equal(d.slot.i, 2);
  assert(!old.slot);
  assert.deepEqual(top.layout.order, ['A\tB', 'C', 'D']);

  racks.fitVisible = true;
  racks.sync({ instant: true });
  racks.release(d);
  racks.commitDrop(d, { it, tier: 0, j: 0, mode: 'before' });
  assert.deepEqual(top.layout.order, ['D', 'A\tB', 'C']);
  d.racked = true;
  for (const c of b.carts.values()) c.group.visible = true;
  b.groupActive = () => true;
  racks.sync({ instant: true });
  assert.deepEqual(it.counts, [6, 3]);
  assert.equal(a.slot.i, 1);
  assert.equal(bCart.slot.k, 1);
  assert.equal(old.slot.tier, 1);
});
