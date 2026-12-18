# 0004: Groups in 3D are display racks

Date: 2026-12-18 (chosen by the owner from: shelf rack / carry case / console dock / raised trays)

One rack per top-level group: tier 0 = the group's projects, a tier per subgroup. Procedural
geometry (no asset files), `app/src/rack.js`, whose header comment is the contract
`app/src/racks.js` (board integration) relies on. Carts lean back 50° (labels readable from the
68° default camera) and SNAP into slots: static while racked, physics only off-rack. A member
cart dropped on its own rack goes back in (slots in name order); racked/loose is derived from
saved poses (no new store fields). The rack's position is the group card's own saved `pos`.
Floor areas (stage 1, `groups.js`) remain as a setting: `hotswap.groupStyle` in localStorage.
