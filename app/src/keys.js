// Key bindings: every keyboard action, its default key, and matching. User overrides live in
// settings.keys (action → key) and only hold what differs from these defaults.

export const ACTIONS = [
  { group: 'Board', id: 'selectLeft', label: 'Select left', key: 'ArrowLeft' },
  { group: 'Board', id: 'selectRight', label: 'Select right', key: 'ArrowRight' },
  { group: 'Board', id: 'selectUp', label: 'Select up', key: 'ArrowUp' },
  { group: 'Board', id: 'selectDown', label: 'Select down', key: 'ArrowDown' },
  { group: 'Board', id: 'moveLeft', label: 'Move cartridge left', key: 'Shift+ArrowLeft' },
  { group: 'Board', id: 'moveRight', label: 'Move cartridge right', key: 'Shift+ArrowRight' },
  { group: 'Board', id: 'moveUp', label: 'Move cartridge up', key: 'Shift+ArrowUp' },
  { group: 'Board', id: 'moveDown', label: 'Move cartridge down', key: 'Shift+ArrowDown' },
  { group: 'Board', id: 'undo', label: 'Undo cartridge moves', key: 'Ctrl+z' },
  { group: 'Board', id: 'redo', label: 'Redo (also Ctrl+Shift+Z)', key: 'Ctrl+y' },
  { group: 'Board', id: 'tidy', label: 'Tidy (line up loose carts; shelves are packed and carts go back in)', key: 't' },
  { group: 'Board', id: 'groups', label: 'Show / hide groups (carts intermingle)', key: 'g' },
  { group: 'Board', id: 'shelves', label: 'Switch groups: shelves / flat boxes', key: 'Shift+g' },
  { group: 'Board', id: 'search', label: 'Search', key: '/' },
  { group: 'Board', id: 'rescan', label: 'Rescan projects', key: 'r' },
  { group: 'Board', id: 'fit', label: 'Frame all cartridges', key: 'f' },
  { group: 'Board', id: 'back', label: 'Back to the main board (from the sandbox; also Esc)', key: 'Backspace' },
  { group: 'Camera', id: 'tiltLower', label: 'Tilt lower', key: 'PageUp' },
  { group: 'Camera', id: 'tiltHigher', label: 'Tilt higher (top-down)', key: 'PageDown' },
  { group: 'Camera', id: 'rotateLeft', label: 'Rotate left', key: 'Shift+PageUp' },
  { group: 'Camera', id: 'rotateRight', label: 'Rotate right', key: 'Shift+PageDown' },
  { group: 'Camera', id: 'resetView', label: 'Reset view', key: 'Home' },
  { group: 'Project', id: 'open', label: 'Open project board (kanban)', key: 'Enter' },
  { group: 'Project', id: 'queue', label: 'Add to console', key: 'q' },
  { group: 'Project', id: 'hide', label: 'Hide / unhide', key: 'h' },
  { group: 'Project', id: 'editNext', label: 'Edit next step', key: 'n' },
  { group: 'Kanban', id: 'cardLeft', label: 'Move focused card a column left', key: '[' },
  { group: 'Kanban', id: 'cardRight', label: 'Move focused card a column right', key: ']' },
  { group: 'App', id: 'toggleConsole', label: 'Show / hide console', key: 'Shift+Tab' },
  { group: 'App', id: 'settings', label: 'Settings', key: ',' },
  { group: 'App', id: 'help', label: 'Keys and mouse help', key: '?' },
];

/** Fixed mouse controls, shown for reference. */
export const MOUSE = [
  ['Click', 'Select a cartridge'],
  ['Drag a cartridge', 'Move it; drop it on another to stack it on top'],
  ['Drag on the table', 'Box-select several cartridges'],
  ['Ctrl + drag', 'Box-select, adding to the selection'],
  ['Ctrl + click', 'Add or remove one cartridge from the selection'],
  ['Drag a selected cartridge', 'Move the whole selection together'],
  ['…holding Ctrl', 'Arrange the dragged cartridges in a grid'],
  ['…holding Shift', 'Line them up in one straight row'],
  ['…holding Alt', 'Stack them on top of each other'],
  ['…holding Space', 'Carry them low, knocking other cartridges around'],
  ['Drag onto the console', 'Queue the project(s), or dock on the active slot'],
  ['Double-click', 'Open the project board (kanban), or the Sandbox case'],
  ['Right-click', 'Menu: colour, queue, hide, open… (for the selection or the table)'],
  ['Right- or middle-drag', 'Pan'],
  ['Shift + middle-drag', 'Rotate and tilt the view'],
  ['Double middle-click', 'Reset the view'],
  ['Wheel', 'Zoom'],
];

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);

/** A key event as a binding string: `t`, `/`, `Shift+ArrowLeft`, `Ctrl+k`. `null` for bare modifiers.
 *  Printable keys carry Shift in the character itself (`?` not `Shift+/`), except letters and with Ctrl or Meta. */
export function combo(e) {
  if (MODIFIERS.has(e.key)) return null;
  // Linux WebKitGTK can report Shift+Tab as ISO_Left_Tab or Unidentified: go by the physical key.
  const k = e.code === 'Tab' ? 'Tab' : e.key;
  const named = k.length > 1 || k === ' ';
  const key = k === ' ' ? 'Space' : named ? k : k.toLowerCase();
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.metaKey) parts.push('Meta');
  if (e.shiftKey && (named || e.ctrlKey || e.metaKey || /^[a-z]$/.test(key))) parts.push('Shift'); // Shift+g is its own binding, not g
  parts.push(key);
  return parts.join('+');
}

/** Effective bindings: defaults with the user's overrides. `''` means unbound. */
export function bindings(overrides = {}) {
  const out = {};
  for (const a of ACTIONS) out[a.id] = overrides[a.id] ?? a.key;
  return out;
}

/** binding → action id. */
export function keymap(overrides = {}) {
  const map = new Map();
  const keys = bindings(overrides);
  for (const [id, key] of Object.entries(keys)) if (key) map.set(key, id);
  if (keys.redo && !map.has('Ctrl+Shift+z')) map.set('Ctrl+Shift+z', 'redo');
  return map;
}

/** Only the bindings that differ from the defaults (what gets saved). */
export function overridesFrom(effective) {
  const out = {};
  for (const a of ACTIONS) if (effective[a.id] !== a.key) out[a.id] = effective[a.id];
  return out;
}

const NICE = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', PageUp: 'PgUp', PageDown: 'PgDn', Escape: 'Esc' };
export const pretty = (b) => (b ? b.split('+').map((p) => NICE[p] ?? (p.length === 1 ? p.toUpperCase() : p)).join(' + ') : 'unbound');
