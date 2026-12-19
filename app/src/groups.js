// Groups on the board: folders marked as groups (`card.is_group`) hold the projects in them
// (`card.parent`), one level of subgroups at most. Each group is drawn as an area on the table
// that wraps its cartridges, with its name on a tab along the far edge; a subgroup's area sits
// inside its group's. Areas follow the carts as they move: membership is the folder, so a cart
// dragged away stretches its area rather than leaving the group. Tidy packs each group's carts
// into a block (tidyLayout), the most recently active in the middle and the rest around them (D92).
//
// Scene code only, like board.js. The board owns one GroupZones and tells it when carts moved.
import * as THREE from 'three';

export const ZONE = {
  PAD: 0.55,      // area edge → nearest cart edge
  LABEL: 1.0,     // extra band along the far (−z) edge for the name tab
  SPACING: 0.9,   // between blocks inside a group (Tidy)
  TOP_SPACING: 1.6, // between top-level blocks (Tidy)
};

/** Group nodes by key: `{ card, key, parent, depth, kids }`, with parents before children. */
export function groupTree(groupCards) {
  const nodes = new Map(groupCards.map((card) => [card.name, { card, key: card.name, parent: card.parent ?? null, depth: 0, kids: [] }]));
  for (const n of nodes.values()) {
    const p = n.parent && nodes.get(n.parent);
    if (p) { p.kids.push(n); n.depth = 1; } else n.parent = null;
  }
  return nodes;
}

const byName = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase());

// D92: the most recently active projects and groups go to the middle, the rest ring outward.
const stamp = (card) => card?.last_active ?? 0;
/** Reorder a most-active-first list so a row-major layout puts the first item in the middle and
 *  the later ones alternately further out on either side. */
export function middleOut(list) {
  const n = list.length, mid = (n - 1) / 2;
  const slots = [...Array(n).keys()].sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
  const out = new Array(n);
  list.forEach((item, i) => { out[slots[i]] = item; });
  return out;
}

/** Tidy with groups: a Map cart → [x, z] (centres). Ungrouped carts form one grid; each group a
 *  padded block of its carts and subgroups; everything is shelf-packed around the origin.
 *  `dims`: the board's { W, D, GAP_X, GAP_Z }. `blocks`: optional group key → { w, h } for
 *  groups laid out as one solid block (a rack): their carts are left out and the Map gets
 *  key → [x0, z0], the block's corner at least x and z. */
export function tidyLayout(carts, groupCards, dims, blocks = null) {
  const { W, D, GAP_X, GAP_Z } = dims;
  const nodes = groupTree(groupCards);
  const members = new Map([...nodes.keys()].map((k) => [k, []]));
  const loose = [];
  for (const c of carts) (members.get(c.card.parent) ?? loose).push(c);
  const out = new Map();
  out.empty = new Map(); // empty group key → [x, z] centre of its stand-in area (zoneRects draws it at card.pos)

  const grid = (list) => {
    list.sort((a, b) => stamp(b.card) - stamp(a.card) || byName(a.card.name, b.card.name));
    const cols = Math.max(1, Math.ceil(Math.sqrt(list.length * 1.5)));
    const rows = Math.ceil(list.length / cols);
    // Cells nearest the middle go to the most recently active carts.
    const cells = [...Array(list.length).keys()].sort((a, b) => {
      const d = (i) => ((i % cols) - (cols - 1) / 2) ** 2 + (Math.floor(i / cols) - (rows - 1) / 2) ** 2;
      return d(a) - d(b) || a - b;
    });
    return {
      active: Math.max(0, ...list.map((c) => stamp(c.card))),
      w: (cols - 1) * GAP_X + W, h: (rows - 1) * GAP_Z + D,
      place: (x0, z0) => list.forEach((c, i) => { const k = cells[i]; out.set(c, [x0 + W / 2 + (k % cols) * GAP_X, z0 + D / 2 + Math.floor(k / cols) * GAP_Z]); }),
    };
  };
  const pack = (blocks, spacing) => {
    if (!blocks.length) return { w: W, h: D, place: () => {} };
    blocks = middleOut([...blocks].sort((a, b) => (b.active ?? 0) - (a.active ?? 0)));
    const area = blocks.reduce((s, b) => s + (b.w + spacing) * (b.h + spacing), 0);
    const width = Math.max(...blocks.map((b) => b.w), Math.sqrt(area) * 1.4);
    const rows = [];
    let row = null;
    for (const b of blocks) {
      if (!row || (row.w + spacing + b.w > width && row.items.length)) rows.push(row = { items: [], w: -spacing, h: 0 });
      row.items.push(b); row.w += spacing + b.w; row.h = Math.max(row.h, b.h);
    }
    return {
      active: Math.max(0, ...blocks.map((b) => b.active ?? 0)),
      w: Math.max(...rows.map((r) => r.w)),
      h: rows.reduce((s, r) => s + r.h, 0) + spacing * (rows.length - 1),
      place: (x0, z0) => {
        let z = z0;
        for (const r of rows) {
          let x = x0;
          for (const b of r.items) { b.place(x, z); x += b.w + spacing; }
          z += r.h + spacing;
        }
      },
    };
  };
  const block = (node) => {
    const fixed = blocks?.get(node.key);
    if (fixed) return { ...fixed, active: stamp(node.card), place: (x0, z0) => out.set(node.key, [x0, z0]) };
    const parts = [];
    const own = members.get(node.key);
    if (own.length) parts.push(grid(own));
    for (const k of node.kids.sort((a, b) => byName(a.key, b.key))) parts.push(block(k));
    const inner = pack(parts, ZONE.SPACING);
    if (!parts.length) return { active: stamp(node.card), w: inner.w + 2 * ZONE.PAD, h: inner.h + 2 * ZONE.PAD + ZONE.LABEL,
      place: (x0, z0) => out.empty.set(node.key, [x0 + ZONE.PAD + W / 2, z0 + ZONE.PAD + ZONE.LABEL + D / 2]) };
    return { active: Math.max(inner.active ?? 0, stamp(node.card)), w: inner.w + 2 * ZONE.PAD, h: inner.h + 2 * ZONE.PAD + ZONE.LABEL, place: (x0, z0) => inner.place(x0 + ZONE.PAD, z0 + ZONE.PAD + ZONE.LABEL) };
  };

  const top = [];
  if (loose.length) top.push(grid(loose));
  for (const n of [...nodes.values()].filter((n) => !n.parent).sort((a, b) => byName(a.key, b.key))) top.push(block(n));
  const all = pack(top, ZONE.TOP_SPACING);
  all.place(-all.w / 2, -all.h / 2);
  return out;
}

/** Each group's area now: `key → { x0, z0, x1, z1, depth, count }`, from the carts' positions.
 *  An empty group sits where its own cart was (`card.pos`), so it can still be right-clicked. */
export function zoneRects(carts, nodes, dims) {
  const { W, D } = dims;
  const rects = new Map();
  const visit = (n) => {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, count = 0;
    const grow = (a, b, c, d) => { x0 = Math.min(x0, a); z0 = Math.min(z0, b); x1 = Math.max(x1, c); z1 = Math.max(z1, d); };
    for (const c of carts) {
      if (c.card.parent !== n.key) continue;
      const p = c.group.position;
      grow(p.x - W / 2, p.z - D / 2, p.x + W / 2, p.z + D / 2);
      count++;
    }
    for (const k of n.kids) {
      const r = visit(k);
      if (r) { grow(r.x0, r.z0, r.x1, r.z1); count += r.count; }
    }
    if (x0 === Infinity) {
      if (!n.card.pos) return null;
      const [x, z] = n.card.pos;
      grow(x - W / 2, z - D / 2, x + W / 2, z + D / 2);
    }
    const r = { x0: x0 - ZONE.PAD, z0: z0 - ZONE.PAD - ZONE.LABEL, x1: x1 + ZONE.PAD, z1: z1 + ZONE.PAD, depth: n.depth, count };
    rects.set(n.key, r);
    return r;
  };
  for (const n of nodes.values()) if (!n.parent) visit(n);
  return rects;
}

export function roundedRect(w, d, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -d / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r); s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d); s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** A rounded frame `t` wide just inside a w × d rectangle. */
export function frameShape(w, d, r, t) {
  const s = roundedRect(w, d, r);
  s.holes.push(roundedRect(w - 2 * t, d - 2 * t, Math.max(0.01, r - t)));
  return s;
}

const TAB_H = 0.64;       // name tab height (world units)
const TAB_PX = 96;        // …in canvas pixels

export class GroupZones {
  constructor(scene, shellColors) {
    this.root = new THREE.Group();
    this.root.name = 'groups';
    scene.add(this.root);
    this.shellColors = shellColors;
    this.nodes = new Map();
    this.items = new Map(); // key → { fill, frame, tab, key: geometry signature }
    this.colors = { table: '#1b1f26', accent: '#6fd3c4', warn: '#e0a45a' };
    this.showHidden = false;
  }

  /** The group cards on this board (none on the sandbox). */
  setGroups(groupCards) {
    this.nodes = groupTree(groupCards);
    for (const [key, it] of this.items) {
      const n = this.nodes.get(key);
      if (!n) { this.drop(it); this.items.delete(key); } else it.sig = ''; // redraw: name, colour or hidden may have changed
    }
  }

  setTheme({ table, accent, warn }) {
    this.colors = { table, accent, warn };
    for (const it of this.items.values()) it.sig = '';
  }

  /** The colour a group is drawn in: its own shell colour if set, else the theme's accent for a
   *  group and a contrasting one (the warning colour) for a subgroup. */
  colorOf(n) {
    const own = n.card.shell && n.card.shell !== 'neutral' ? this.shellColors[n.card.shell] : null;
    return new THREE.Color(own ?? (n.depth ? this.colors.warn : this.colors.accent));
  }

  /** Redraw areas whose size, place or look changed. True if anything did. */
  update(carts, dims) {
    const shownNodes = new Map([...this.nodes].filter(([, n]) => (this.showHidden || !this.hiddenChain(n)) && (this.isActive?.(n) ?? true)));
    const rects = zoneRects(carts.filter((c) => c.group.visible), shownNodes, dims);
    let changed = false;
    for (const [key, it] of this.items) {
      if (!rects.has(key)) { this.drop(it); this.items.delete(key); changed = true; }
    }
    for (const [key, r] of rects) {
      const n = this.nodes.get(key);
      const sig = [r.x0, r.z0, r.x1, r.z1].map((v) => v.toFixed(2)).join() + `|${r.count}|${n.card.shell}|${n.card.hidden}|${n.card.name}`;
      const it = this.items.get(key) ?? {};
      if (it.sig === sig) continue;
      this.drop(it);
      this.items.set(key, this.build(n, r, sig));
      changed = true;
    }
    return changed;
  }

  hiddenChain(n) {
    for (let k = n; k; k = k.parent && this.nodes.get(k.parent)) if (k.card.hidden) return true;
    return false;
  }

  build(n, r, sig) {
    const w = r.x1 - r.x0, d = r.z1 - r.z0, cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
    const color = this.colorOf(n);
    const dim = this.hiddenChain(n) ? 0.45 : 1;
    const y = 0.012 + r.depth * 0.006; // clear of the grid (no z-fighting from afar), a subgroup above its group, under the carts (0.035)
    const radius = 0.32;

    const fillMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(this.colors.table).lerp(color, (r.depth ? 0.16 : 0.1) * dim), roughness: 0.95,
    });
    const fill = new THREE.Mesh(new THREE.ShapeGeometry(roundedRect(w, d, radius), 6), fillMat);
    fill.rotation.x = -Math.PI / 2;
    fill.position.set(cx, y, cz);
    fill.receiveShadow = true;
    fill.userData = { groupKey: n.key, depth: r.depth };

    const frameMat = new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(0.85 * dim) });
    const frame = new THREE.Mesh(new THREE.ShapeGeometry(frameShape(w, d, radius, 0.07), 6), frameMat);
    frame.rotation.x = -Math.PI / 2;
    frame.position.set(cx, y + 0.002, cz);

    // Name tab, on the far edge's band: like a cartridge label's coloured header strip.
    const label = n.key.split('/').pop().toUpperCase();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const font = '700 54px ui-monospace, "JetBrains Mono", Menlo, monospace';
    const small = '600 38px ui-monospace, "JetBrains Mono", Menlo, monospace';
    ctx.font = font;
    const countText = `${r.count}`;
    const nameW = ctx.measureText(label).width;
    ctx.font = small;
    const countW = ctx.measureText(countText).width;
    const maxPx = Math.max(160, ((w - 0.7) / TAB_H) * TAB_PX); // never wider than the area
    canvas.width = Math.min(maxPx, Math.ceil(36 + nameW + 28 + countW + 30));
    canvas.height = TAB_PX;
    ctx.fillStyle = '#' + color.clone().multiplyScalar(dim).getHexString();
    ctx.beginPath(); ctx.roundRect(0, 0, canvas.width, canvas.height, 16); ctx.fill();
    const ink = color.getHSL({}).l > 0.55 ? '#16181c' : '#f4f6f8';
    ctx.textBaseline = 'middle';
    ctx.font = font;
    ctx.fillStyle = ink;
    const roomForName = canvas.width - 36 - 28 - countW - 30;
    let shown = label;
    while (shown.length > 1 && ctx.measureText(shown).width > roomForName) shown = shown.slice(0, -2) + '…';
    ctx.fillText(shown, 36, TAB_PX / 2 + 2);
    ctx.font = small;
    ctx.globalAlpha = 0.7;
    ctx.fillText(countText, canvas.width - 30 - countW, TAB_PX / 2 + 2);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const tabW = (canvas.width / TAB_PX) * TAB_H;
    const tab = new THREE.Mesh(new THREE.PlaneGeometry(tabW, TAB_H), new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5 }));
    tab.rotation.x = -Math.PI / 2;
    tab.position.set(r.x0 + 0.35 + tabW / 2, y + 0.004, r.z0 + ZONE.LABEL / 2 + 0.12);
    tab.userData = { groupKey: n.key, tab: true, depth: r.depth };

    this.root.add(fill, frame, tab);
    return { fill, frame, tab, sig };
  }

  drop(it) {
    for (const m of [it.fill, it.frame, it.tab]) {
      if (!m) continue;
      this.root.remove(m);
      m.geometry.dispose();
      m.material.map?.dispose();
      m.material.dispose();
    }
  }

  /** The group under the ray: `{ card, tab }` (a name tab first, then the innermost area). */
  pick(raycaster) {
    const items = [...this.items.values()];
    const tab = raycaster.intersectObjects(items.map((i) => i.tab), false)[0];
    if (tab) return { card: this.nodes.get(tab.object.userData.groupKey)?.card, tab: true };
    const hits = raycaster.intersectObjects(items.map((i) => i.fill), false);
    hits.sort((a, b) => b.object.userData.depth - a.object.userData.depth);
    return hits[0] ? { card: this.nodes.get(hits[0].object.userData.groupKey)?.card, tab: false } : null;
  }

  /** Every cart key under a group, subgroups included. */
  memberKeys(key) {
    const keys = new Set([key]);
    for (const n of this.nodes.values()) if (n.parent === key) keys.add(n.key);
    return keys;
  }
}
