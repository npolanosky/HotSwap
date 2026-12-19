// Arcade bank. A control deck at the player's edge, banks of recessed screens,
// and a luminous header. The screen frame is also the local frame for its carts.
import * as THREE from 'three';
import { Storage } from './storage.js';

const SHELL = 0x292842, RUBBER = 0x111124, EDGE = 0x484666;
const RED = 0xfc395a, GOLD = 0xffbf41, AQUA = 0x49e9dc;

export class Arcade extends Storage {
  constructor(options) {
    super(options);
    const { hx, hy, hz } = this.dims;
    const pitch = 2 * hx + 0.21, w = pitch * this.cols + 0.54;
    const angle = THREE.MathUtils.degToRad(27);
    const sin = Math.sin(angle), cos = Math.cos(angle);
    const length = 2 * hz + 0.32, run = length * cos;
    const ledge = 0.94, controls = 0.84;
    const d = controls + this.rows.length * (ledge + run) + 1.26;
    const edge = w / 2 - 0.11;
    this.box(0, 0.2, -d / 2, w - 0.08, 0.4, d - 0.04, RUBBER, 0, true, 0.06);
    this.deck(w, controls);

    let top;
    this.rows.forEach(({ tier, first, count }, index) => {
      const color = this.colors[tier];
      const z = -controls - index * (ledge + run) - ledge;
      const y = 0.86 + index * (length * sin - 0.42);
      top = y + length * sin;
      // The inset ID strip on the landing leaves room for the cart's pin edge.
      this.box(0, y / 2, z + ledge / 2, w - 0.04, y, ledge, SHELL);
      if (!first) this.label(0, y + 0.012, z + 0.6, Math.min(w - 0.56, 6), 0.54, this.tiers[tier].label, color);
      else this.box(0, y + 0.015, z + 0.6, w - 0.6, 0.03, 0.05, color, 0, false);
      // Approximate the volume below the sloping panel with adjoining steps.
      for (let j = 0; j < 5; j++) {
        const h = y + length * sin * j / 5;
        this.box(0, h / 2, z - run * (j + 0.5) / 5, w - 0.04, h, run / 5, SHELL);
      }
      const panel = (x, normal, across, width, height, depth, paint, solid = true) =>
        this.box(x, y + normal * cos + across * sin, z + normal * sin - across * cos,
          width, height, depth, paint, angle, solid, height > 0.5 ? 0.08 : 0);
      panel(0, -0.14, length / 2, w - 0.44, 0.28, length, RUBBER);
      for (const x of [-edge, edge]) {
        panel(x, 0.1, length / 2, 0.22, 0.56, length, SHELL);
        panel(x, 0.393, length / 2, 0.1, 0.026, length, color, false);
        this.box(x, y + 0.095, z + ledge / 2, 0.2, 0.19, ledge, EDGE, 0, true, 0.05);
      }
      // Slim retaining bezel, with a bright top band so empty cells read as sockets.
      for (const end of [0.055, length - 0.055]) panel(0, 0.07, end, w - 0.44, 0.14, 0.11, EDGE);
      panel(0, 0.15, length - 0.055, w - 0.44, 0.02, 0.044, color, false);
      for (let j = 0; j <= count; j++) {
        panel((j - count / 2) * pitch, 0.07, length / 2, 0.11, 0.14, length - 0.22, EDGE);
      }
      for (let j = 0; j < count; j++) {
        this.slot(tier, (j - (count - 1) / 2) * pitch,
          y + (hy + 0.025) * cos + length / 2 * sin,
          z + (hy + 0.025) * sin - length / 2 * cos, angle);
      }
    });

    const signZ = -d + 0.62, crown = top + 0.32;
    this.box(0, crown / 2, signZ, w, crown, 1.24, SHELL);
    this.box(0, crown + 0.08, signZ, w, 0.16, 1.24, RUBBER, 0, true, 0.07);
    this.label(0, crown + 0.175, signZ, w - 0.48, 1.02, this.tiers[0].label, this.colors[0], 0, true);
    for (const x of [-edge, edge]) {
      [RED, GOLD, AQUA].forEach((color, i) =>
        this.box(x, crown + 0.18, signZ + (i - 1) * 0.31, 0.14, 0.04, 0.25, color, 0, false));
    }
    this.finish(w, d, crown + 0.2);
  }

  deck(w, depth) {
    const z = -depth / 2;
    this.box(0, 0.52, z - 0.014, w, 0.54, depth - 0.028, SHELL, 0, true, 0.045);
    this.box(0, 0.814, z, w, 0.048, depth, EDGE, 0, true, 0.02);
    [RED, GOLD, AQUA].forEach((paint, i) =>
      this.box(0, 0.74 - 0.066 * i, -0.015, w - 0.08, 0.05, 0.03, paint, 0, false));
    // A second player fits on wider banks. Use short, broad sticks so they
    // don't mask a project label or its drop target from the default view.
    const round = (geometry, x, y, dz, color) => {
      this.part(geometry.toNonIndexed().translate(x, y, z + dz), color);
      geometry.dispose();
    };
    const pad = (x, y, dz, r, h, color) => round(new THREE.CylinderGeometry(r, r, h, 16), x, y, dz, color);
    const offset = w / 2 - 1.28;
    for (const center of w < 5 ? [0] : [-offset, offset]) {
      const stick = center - 0.76;
      // A box around the stick and a shallower one under the buttons.
      this.colliders.push(
        { half: new THREE.Vector3(0.16, 0.255, 0.16), position: new THREE.Vector3(stick, 1.093, z), quaternion: new THREE.Quaternion() },
        { half: new THREE.Vector3(0.54, 0.058, 0.18), position: new THREE.Vector3(center + 0.48, 0.896, z), quaternion: new THREE.Quaternion() });
      pad(stick, 0.87, 0, 0.25, 0.07, RUBBER);
      pad(stick, 1, 0, 0.055, 0.24, 0xaeb8cc);
      round(new THREE.SphereGeometry(0.168, 16, 10), stick, 1.18, 0, RED);
      [AQUA, GOLD, RED].forEach((color, i) => {
        const x = center + 0.09 + 0.39 * i, dz = i === 0 ? 0.08 : -0.05;
        pad(x, 0.867, dz, 0.18, 0.06, RUBBER);
        pad(x, 0.92, dz, 0.139, 0.07, color);
      });
    }
  }
}
