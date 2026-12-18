# Progress

## 2026-12-18: D17 release

- Ran `tools/web/publish.sh`: release `0.7.5+20261218063456.15ebf59-dirty` (D12, D13, D14 front-end changes, uncommitted so `-dirty`). Not installed: the owner installs from Settings › About › Server.

## 2026-12-18: D14 hide groups key

- `g` (`groups` action, keys.js; handler in main.js) toggles a new `none` group style: no racks, no floor areas, every cart loose, Tidy and new-cart placement ignore groups (`Board.grouping()`), group tabs/racks not pickable. Saved as `hotswap.groupsHidden`; showing again restores the saved racks/zones style. Settings > Groups change clears the hidden flag.
- Built the front end; not tried in a browser.

## 2026-12-18: D13 hide shelves key

- Shift+G (`shelves` action, keys.js; handler in main.js) toggles racks <-> flat group boxes (the existing `zones` style), saved as `hotswap.groupStyle`; from hidden groups (g) it shows boxes. Reuses setGroupStyle, no board changes.
- Built the front end; not tried in a browser.

## 2026-12-18: D12 rack drag reflow

- Cause: lifting a cart from a rack's fullest row cut the column count (rack.js wraps by max tier count), so rows reflowed to fewer until the drop. Fix in racks.js `syncOne`: keep the previous per-tier counts while a member is held; `hover(null)` on drop forces a re-sync.
- Built the front end; not tried in a browser.

## 2026-12-18: groups, racks, restart button, kill fix

- Groups (2D floor areas) and groups as 3D racks shipped; racks are release
  `0.7.5+20261218060049.35cdae9`, published but NOT installed (auto-update is off: install from
  Settings › About › Server).
- Restart server button shipped (`…053843.dd1a0cb`, installed).
- Root cause of two crashed tmux sessions: core's squad watchdog test ran `kill -KILL -<pid>`,
  which procps-ng 4.0.4 executes as kill(-1, SIGKILL). Fixed in core/src/squad.rs
  (`kill -s KILL -- -<pid>`); branch `fix/kill-group` has it alone on upstream main.
- Racks were built by two agents in parallel against the rack.js contract (models, then board
  integration), merged into web-server. Verified by hand on a fixture: pull out + reload,
  put back. Initial load, throw, rack drag, Tidy seen only in the agent's screenshots.

Handoff: next is Phase D in PLAN.md. Install the racks release and try it on the real board first.

## 2026-12-17: web server

- Cloned the fork, added hotswap-web, installed it on <machine> (user service, the live server's port, Caddy
  name <server-host>), releases + updater, Rust stable via rustup.
