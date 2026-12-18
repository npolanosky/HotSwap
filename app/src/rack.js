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
//   rack.colliders   [{ half: Vector3, position: Vector3, quaternion: Quaternion }] — static
//                    boxes (rack-local) for the physics world. Must not overlap any slot's cart.
//   rack.size        { w, d, h } — footprint width (x) and depth (z, from the front edge
//                    back, i.e. the rack spans z ∈ [−d, 0]) and height.
//   rack.pickables   meshes to raycast for grabbing / right-clicking the rack itself.
//   rack.marquee     the mesh showing the group's name (click it to select the group).
//   rack.setTheme(theme), rack.dispose()
//
// A Rack is immutable in shape: when counts, labels or colours change, build a new one.
import * as THREE from 'three';

export const LEAN = THREE.MathUtils.degToRad(50); // carts lean back this far from upright

export class Rack {
  constructor({ tiers, dims, theme }) {
    // STUB: plain boxes with the right geometry contract. Replaced by the real model.
    const { W, D, H } = dims;
    this.object = new THREE.Group();
    this.object.name = 'rack';
    this.slots = [];
    this.colliders = [];
    this.pickables = [];
    const pitch = W + 0.35;
    const lean = new THREE.Quaternion().setFromEuler(new THREE.Euler(LEAN, 0, 0));
    const stepD = D * Math.sin(Math.PI / 2 - LEAN) + 0.8;   // how far back each tier sits
    const stepH = 0.9;                                       // how much higher
    const n = Math.max(...tiers.map((t) => Math.max(1, t.count)));
    const width = n * pitch + 0.6;
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(tiers[0]?.color ?? 0x5b6270), roughness: 0.6 });
    tiers.forEach((t, ti) => {
      const z = -0.5 - ti * stepD, y = ti * stepH;
      if (ti) {
        const block = new THREE.Mesh(new THREE.BoxGeometry(width, y, stepD), mat);
        block.position.set(0, y / 2, z + stepD / 2 - 0.25);
        block.castShadow = block.receiveShadow = true;
        this.object.add(block);
        this.pickables.push(block);
        this.colliders.push({ half: new THREE.Vector3(width / 2, y / 2, stepD / 2), position: block.position.clone(), quaternion: new THREE.Quaternion() });
      }
      const row = [];
      const count = Math.max(1, t.count);
      for (let i = 0; i < count; i++) {
        const x = (i - (count - 1) / 2) * pitch;
        // Pin edge (+D/2 along the cart's own z) rests on the tier at (x, y, z).
        const pin = new THREE.Vector3(0, 0, D / 2).applyQuaternion(lean);
        const centre = new THREE.Vector3(x, y + H / 2 + 0.03, z).sub(pin);
        row.push({ position: centre, quaternion: lean.clone() });
      }
      this.slots.push(row);
    });
    const back = new THREE.Mesh(new THREE.BoxGeometry(width, 0.4, 0.3), mat);
    const depth = 0.5 + tiers.length * stepD;
    back.position.set(0, 0.2, -depth);
    this.object.add(back);
    this.marquee = back;
    this.pickables.push(back);
    this.size = { w: width, d: depth + 0.15, h: tiers.length * stepH + D };
    this.mat = mat;
  }

  setTheme() {}

  dispose() {
    this.object.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose?.(); });
  }
}
