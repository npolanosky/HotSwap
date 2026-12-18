# Progress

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
