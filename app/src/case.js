// A travel case with a fitted insert. The lid folds behind the tray so only
// its hinged title panel adds depth. Every cartridge lies flat, face up.
import { Storage } from './storage.js';

export class GameCase extends Storage {
  constructor(options) {
    super(options);
    const { hx, hy, hz } = this.dims;
    const pitch = 2 * hx + 0.24, bay = 2 * hz + 0.16, strip = 0.52;
    const inner = this.cols * pitch, w = inner + 0.52;
    const front = 0.58, tray = this.rows.length * (bay + strip);
    const length = tray + 0.52, middle = -front - length / 2;
    const ivory = 0xe3ddc8, graphite = 0x252835, rubber = 0x11131b;
    const orange = 0xf35b2c, steel = 0x9ba3aa, foam = 0x404451;
    const group = this.colors[0];

    // Two shell halves meet at the dark gasket. The top of the insert is
    // above the board's 0.4-unit anti-tunnelling plinth.
    this.box(0, 0.18, middle, w, 0.36, length, ivory, 0, true, 0.15);
    this.box(0, 0.37, middle, w - 0.04, 0.08, length - 0.04, rubber, 0, true, 0.035);
    this.box(0, 0.435, middle, inner, 0.05, tray, graphite);
    for (const side of [-1, 1]) {
      this.box(side * (inner / 2 + 0.13), 0.525, middle, 0.26, 0.23, length, ivory, 0, true, 0.06);
      this.box(0, 0.525, middle + side * (tray / 2 + 0.13), inner, 0.23, 0.26, ivory);
      this.box(side * (inner / 2 + 0.13), 0.645, middle, 0.08, 0.01, tray, group, 0, false);
    }
    this.rows.forEach(({ tier, count }, row) => {
      const edge = -front - 0.26 - row * (bay + strip);
      const z = edge - strip - bay / 2, railZ = edge - strip / 2;
      const tint = this.colors[tier];
      this.box(0, 0.54, railZ, inner, 0.16, strip, foam);
      this.box(0, 0.626, railZ, inner - 0.08, 0.012, 0.08, tint, 0, false);
      const tab = Math.min(inner - 0.14, 5);
      this.label((tab - inner) / 2 + 0.07, 0.64, railZ, tab, 0.45, this.tiers[tier].label, tint);
      for (let col = 0; col < this.cols; col++) {
        const x = (col + 0.5) * pitch - inner / 2;
        if (col < count) this.slot(tier, x, 0.48 + hy, z);
        // Recesses with a small pull ribbon visible when the slot is empty.
        this.box(x, 0.465, z, 2 * hx + 0.07, 0.01, bay - 0.08, rubber, 0, false);
        this.box(x, 0.473, z + hz - 0.22, 0.32, 0.006, 0.44, tint, 0, false);
        if (col) this.box(x - pitch / 2, 0.54, z, 0.14, 0.16, bay, foam);
      }
    });

    // Recessed grip, two snap catches and a pair of two-tone hinge barrels.
    const grip = Math.min(2.6, w * 0.45), back = -front - length;
    this.plinth = { front: -front, back };
    this.box(0, 0.295, -0.11, grip, 0.25, 0.22, graphite, 0, true, 0.09);
    for (const side of [-1, 1]) {
      const x = side * (w / 2 - 0.38);
      this.box(side * (grip / 2 - 0.10), 0.295, -0.4, 0.2, 0.22, 0.36, graphite, 0, true, 0.035);
      this.box(x, 0.43, -front + 0.07, 0.42, 0.45, 0.14, graphite, 0, true, 0.05);
      this.box(x, 0.62, -front, 0.36, 0.14, 0.31, orange, 0, true, 0.04);
      for (const offset of [-0.055, 0.055]) {
        this.box(x, 0.699, -front + offset, 0.25, 0.018, 0.023, 0xffac6d, 0, false);
      }
      this.box(x, 0.61, back, 0.56, 0.26, 0.28, graphite, 0, true, 0.11);
      this.box(x, 0.61, back, 0.29, 0.28, 0.3, steel, 0, false, 0.12);
    }

    const angle = Math.PI / 5, sin = Math.sin(angle), cos = Math.cos(angle);
    const flap = 1.36, y = 0.64 + sin * flap / 2, z = back - 0.08 - cos * flap / 2;
    this.box(0, y, z, w, 0.22, flap, ivory, angle, true, 0.10);
    this.box(0, y + 0.12 * cos, z + 0.12 * sin, w - 0.22, 0.02, flap - 0.22, graphite, angle, false);
    this.label(0, y + 0.14 * cos, z + 0.14 * sin, w - 0.33, 1, this.tiers[0].label, group, angle, true);
    this.finish(w, -back + 0.08 + cos * flap + 0.11 * sin, 0.64 + sin * flap + 0.11 * cos);
  }
}
