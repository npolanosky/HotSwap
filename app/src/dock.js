// Low top-loading console. Each cartridge sits pin-first between two socket rails.
// The banks share a horizontal chassis so tall groups stay close to the table.
import { Storage } from './storage.js';

export class Dock extends Storage {
  constructor(options) {
    super(options);
    const { hx, hy, hz } = this.dims;
    const pitch = 2 * hx + 0.18, w = this.cols * pitch + 0.86;
    const angle = Math.PI / 3, cos = Math.cos(angle), sin = Math.sin(angle);
    const run = 2 * (hz * cos + hy * sin), step = run + 0.83;
    const divider = 1.12; // leave subgroup names clear of the previous row at the default camera tilt
    const d = this.rows.length * step + (this.tiers.length - 1) * divider + 1.3, center = -d / 2;
    const pearl = 0xbac3d2, gray = 0x747f99, ink = 0x202439, purple = 0x7555b8;
    this.box(0, 0.2, center, w - 0.12, 0.4, d - 0.08, ink, 0, true, 0.15);
    this.box(0, 0.47, center, w, 0.26, d, pearl, 0, true, 0.12);
    // Recessed front panel with ridged power and reset sliders.
    this.box(0, 0.61, -0.56, w - 0.3, 0.02, 0.83, ink, 0, false);
    this.label(0, 0.635, -0.56, Math.min(7, w - 1.5), 0.72, this.tiers[0].label, this.colors[0], 0, true);
    for (const side of [-1, 1]) {
      const x = side * (w / 2 - 0.44);
      this.box(x, 0.69, -0.56, 0.42, 0.16, 0.62, side < 0 ? purple : gray, 0, true, 0.06);
      for (const off of [-0.09, 0, 0.09]) this.box(x, 0.78, -0.56 + off, 0.32, 0.02, 0.032, pearl, 0, false);
    }
    this.rows.forEach(({ tier, first, count }, row) => {
      const front = -1.08 - row * step - tier * divider;
      const z = front - 0.68 - run / 2;
      const color = this.colors[tier];
      // A continuous accent line and individual vents echo injection-moulded shells.
      this.box(0, 0.61, front - 0.31, w - 0.4, 0.02, 0.12, color, 0, false);
      if (tier && !first) this.label(0, 0.635, front - 0.31, Math.min(w - 1, 5), 0.53, this.tiers[tier].label, color);
      for (const side of [-1, 1]) for (let j = 0; j < 8; j++) {
        this.box(side * (w / 2 - 0.22), 0.607, z + (j - 3.5) * 0.16, 0.18, 0.014, 0.074, ink, 0, false);
      }
      for (let i = 0; i < count; i++) {
        const x = (i - (count - 1) / 2) * pitch, pin = z + hz * cos;
        this.slot(tier, x, 0.63 + hz * sin + hy * cos, z, angle);
        this.box(x, 0.612, pin, pitch - 0.09, 0.024, 0.68, ink, 0, false);
        this.box(x, 0.70, pin + 0.26, pitch - 0.09, 0.2, 0.14, gray);
        this.box(x, 0.71, pin - 0.35, pitch - 0.09, 0.22, 0.13, ink);
        this.box(x, 0.81, pin + 0.26, pitch - 0.19, 0.02, 0.065, color, 0, false);
        this.box(x - hx + 0.16, 0.815, pin + 0.26, 0.16, 0.025, 0.08, 0xff6944, 0, false);
      }
    });
    this.finish(w, d, 0.63 + 2 * (hz * sin + hy * cos));
  }
}
