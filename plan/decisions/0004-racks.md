# 0004: Groups in 3D are display racks

Date: 2026-12-18 (chosen by the owner from: shelf rack / carry case / console dock / raised trays)

One rack per top-level group: tier 0 = the group's projects, a tier per subgroup. Procedural
geometry (no asset files), `app/src/rack.js`, whose header comment is the contract
`app/src/racks.js` (board integration) relies on. Carts lean back 50° (labels readable from the
68° default camera) and SNAP into slots: static while racked, physics only off-rack. A member
cart dropped on its own rack goes back in (slots in name order); racked/loose is derived from
saved poses (no new store fields). The rack's position is the group card's own saved `pos`.
Floor areas (stage 1, `groups.js`) remain as a setting: `hotswap.groupStyle` in localStorage.

## 2026-12-19 C6 storage alternatives for review

Settings → Appearance → Groups keeps Racks as the default. Each browser remembers its 3D model when switching to Floor areas or hiding groups. The same controls for moving, turning, pulling out, reordering, stacking and isolating a group apply to all four models.

- [Travel cases](../../docs/group-storage/case.png) lay cartridges flat in a fitted tray. This gives a clear overhead view of the labels and empty wells.
- [Console docks](../../docs/group-storage/dock.png) stand cartridges in compact top-loading sockets. The low chassis keeps tall groups close to the table. Separate subgroup dividers have extra space for their labels.
- [Arcade cabinets](../../docs/group-storage/arcade.png) tilt projects toward the viewer in stepped display bays with a control deck and marquee. They use more table depth.

Changing models clears board undo and redo because moves store absolute cartridge poses. The model preference is local, but positions are shared. A new optional-on-disk `racked` flag identifies seated members across different footprints. Older saves still use the footprint rule. When a larger footprint overlaps another group, the board makes room without simulating a hit.
