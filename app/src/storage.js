// Alternative group models implement the same local coordinates and slot contract as Rack.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const rotation = angle => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle);

export class Storage {
  constructor({ tiers, dims, theme, cols }) {
    const { W, H, D } = dims, b = 0.03 * THREE.MathUtils.clamp(H / 0.3, 0.65, 1);
    this.dims = { ...dims, hx: W / 2 + b, hy: H / 2 + b, hz: D / 2 + b };
    this.object = new THREE.Group();
    this.theme = theme ?? {};
    this.tiers = tiers.length ? tiers : [{ count: 1, label: '' }];
    this.colors = this.tiers.map(t => new THREE.Color(t.color ?? 0x677389));
    const max = Math.max(1, ...this.tiers.map(t => t.count));
    this.cols = cols || Math.ceil(max / Math.ceil(max / 8));
    this.rows = [];
    this.slots = this.tiers.map((t, tier) => {
      const n = Math.max(1, t.count);
      for (let first = 0; first < n; first += this.cols) {
        this.rows.push({ tier, first, count: Math.min(this.cols, n - first) });
      }
      return [];
    });
    this.parts = [];
    this.pickables = [];
    this.colliders = [];
  }

  slot(tier, x, y, z, angle = 0) {
    this.slots[tier].push({ position: new THREE.Vector3(x, y, z), quaternion: rotation(angle) });
  }

  // Solid parts feed the same dimensions and rotations to Cannon and Three.
  box(x, y, z, w, h, d, color, angle = 0, solid = true, radius = 0) {
    const geo = radius ? new RoundedBoxGeometry(w, h, d, 2, radius) : new THREE.BoxGeometry(w, h, d).toNonIndexed();
    geo.rotateX(angle).translate(x, y, z);
    this.part(geo, color);
    if (solid) this.colliders.push({
      position: new THREE.Vector3(x, y, z), half: new THREE.Vector3(w / 2, h / 2, d / 2), quaternion: rotation(angle),
    });
  }

  part(geo, color) {
    const rgb = new THREE.Color(color);
    const colors = new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3);
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, rgb.r, rgb.g, rgb.b);
    geo.setAttribute('color', colors);
    this.parts.push(geo);
  }

  label(x, y, z, w, depth, text, color, angle = 0, marquee = false) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(2048, Math.ceil(w * 160));
    canvas.height = Math.ceil(canvas.width * depth / w);
    const ctx = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#101420';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#' + new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.16).getHexString();
    const pad = H * 0.18;
    for (let i = 0; i < 3; i++) {
      const dx = pad * (1 + i * 0.78);
      ctx.fillRect(dx, pad, pad / 2, H - 2 * pad);
      ctx.fillRect(W - dx - pad / 2, pad, pad / 2, H - 2 * pad);
    }
    ctx.font = 'bold ' + Math.round(H * 0.64) + 'px monospace';
    ctx.fillStyle = '#fff5dc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const available = Math.max(W * 0.5, W - 8 * pad);
    let title = text;
    while (title.length > 2 && ctx.measureText(title).width > available * 1.45) title = title.slice(0, -2) + '…';
    ctx.fillText(title, W / 2, H * 0.54, available);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, depth), new THREE.MeshBasicMaterial({ map, polygonOffset: true, polygonOffsetFactor: -1 }));
    mesh.rotation.x = angle - Math.PI / 2;
    mesh.position.set(x, y, z);
    this.object.add(mesh);
    this.pickables.push(mesh);
    if (marquee) this.marquee = mesh;
  }

  finish(w, d, h) {
    this.size = { w, d, h };
    const shell = new THREE.Mesh(mergeGeometries(this.parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62 }));
    shell.castShadow = shell.receiveShadow = true;
    this.object.add(shell);
    this.pickables.push(shell);
    for (const geo of this.parts) geo.dispose();
    this.parts.length = 0;
  }

  dispose() {
    this.object.traverse(o => {
      o.geometry?.dispose();
      o.material?.map?.dispose();
      o.material?.dispose();
    });
  }
}
