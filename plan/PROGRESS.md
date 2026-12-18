# Progress

## 2026-12-18: release e929384 (D11, D13-D15, D18-D21)

- Committed the batch (e929384, web-server, not pushed to origin) and ran `tools/web/publish.sh`: release `0.7.5+20261218065819.e929384`, clean tree. Not installed: the owner installs from Settings › About › Server.

## 2026-12-18: D21 Ollama server setting

- Settings › General › "Ollama server": host, host:port, IP or full URL (scheme defaults to http, port to 11434); empty = this machine. Stored as `Settings.ollama_host`.
- `models::ollama_url` normalises it. The model list asks `<url>/api/tags` with curl when a server is set (a remote box needs no local Ollama), else `ollama list` (with OLLAMA_HOST). Runs: Claude harness gets `ANTHROPIC_BASE_URL=<url>`; Codex harness gets `CODEX_OSS_BASE_URL=<url>/v1` and `OLLAMA_HOST` (those names are in the installed Codex binary; not confirmed that this Codex version honours them). `command_with` and `start` take the host.
- Tests: core 79 pass (URL completion, tags parsing, both command lines). On a fixture with a fake /api/tags server, setting the host made the model list come from it.
- Not tried: an actual run against a remote Ollama, the settings UI in a browser. No test-connection button.

## 2026-12-18: D20 project-level behaviours

- Right-click a project (not a group or the sandbox) › "Project settings…": instructions (Markdown), agent, model, max agents at once. Stored on `ProjectMeta.settings` (core/src/store.rs, `ProjectSettings`), exposed on the Card; command `set_project_settings`.
- Used by `start_run` (commands.rs): instructions appended to every prompt as "Project instructions"; the project's model is the default when its agent matches the chosen one; a new agent is refused while `max_agents` are already running in the project (sessions::list count; "send to the running one" is not limited). The console's Start preselects card agent > project agent > last pick.
- Not covered: `start_side` (setup runs) and squad workers ignore the settings; per-project permissions mode is not included.
- Core tests 78 pass, builds fine, set/get round-trip checked with curl on a fixture (port 8664, stopped). The dialog, the limit and the prompt text were not exercised (they need tmux/agents).

## 2026-12-18: D19 reopen done cards

- A Done card can now be dragged to Review (it was refused as agent-only), or to To do / Queued (already worked). Review then uses the existing no-run review box: Send back with a note queues it with that note (or gives it to a live session).
- Linked to the earlier work: `set_item_status` takes `reopened` and logs "Reopened: A1 was done, back to review" on the card's history; `start_run` appends the card's last 6 history entries (handoffs, send-backs, reopenings) to the prompt as "Earlier work on this card", so the next agent starts with the context. `earlier_work()` in commands.rs.
- Checked on a fixture (port 8663, stopped): set_item_status Done -> Review rewrote the plan line to `(review)` and logged the reopen. Not tried: the drag itself in a browser, nor a Start with the extra prompt text.

## 2026-12-18: D18 new agent lands in the first tmux pane

- Cause (from the live tmux state: window `LLM Tools/HotSwap` has four idle bash panes, nothing of the owner's attached, the only attached clients are Hot Swap's own terminal views, which are skipped): `place_in` treats a shell pane as free unless `in_view`, which needs an attached client. So the first idle shell, the window's active pane (the one the owner works in), was taken and `respawn-pane -k` replaced it.
- Fix (core/src/start.rs): TmuxPane gets `active` (tmux `pane_active`); a free pane must also not be the window's active pane. With only the active pane idle, it splits instead. Test added; core 78 pass, web builds.
- Not run against real tmux here (that would start an agent in the owner's session); the decision logic is covered by the unit test and the tmux state above.

## 2026-12-18: D13/D14 sent back: key fix, drag flat groups

- Why Shift+G did the same as g: keys.js `combo()` lowercases letters and drops Shift for them, so Shift+g was just `g`; and the `shelves` handler had landed in the context-menu switch, not the key switch. Fixed: letters with Shift are now `Shift+g` bindings (so other Shift+letter no longer fall back to the plain key), and `shelves` is handled in the key switch.
- Keys now: `g` hides/shows groups (restores the saved type); Shift+G switches the type, shelves <-> flat boxes (also shows hidden groups). Choice saved as `hotswap.groupStyle`.
- Dragging a flat group's area (board.js onDown/onMove/onUp): moves all its carts (subgroups too) keeping their layout; a click still selects the group. Racks already dragged.
- Checked in headless Chromium on a fixture (port 8662, stopped): Shift+G -> zones, g -> hidden, dragging Shop Admin's area moved it and its 4 carts together. Not tried: dragging nested groups, saving positions after a reload.

## 2026-12-18: D15 card description, agent and model

- Right-click a card in the project modal's kanban › "Add description & agent…" opens a dialog: Markdown description, agent (Claude/Codex/Ollama) and model (from the same model lists as Settings).
- Stored in Hot Swap's state (`State.item_prefs`, key `<project id>|<source>#<item id>`, core/src/store.rs), not the plan, so external projects work. Commands `get_item_prefs` / `set_item_pref` (commands.rs, main.rs, api.js).
- Used at Start: the active slot preselects the card's agent and model (overridable; picking another agent wins), and `start_run` appends the description to the prompt as "Details for this card". The card shows an agent badge and the rendered description when expanded.
- `cargo test -p hotswap-core` 78 pass; web server builds; get/set round-trip checked with curl on a fixture (port 8661, stopped). The dialog UI was not opened in a browser.

## 2026-12-18: D11 label z-fighting

- Cause: cart labels (0.035 above the body), rack shelf tags (0.004) and the marquee face (0.003) sit almost on their surfaces; camera near was 0.1, so the 24-bit depth buffer couldn't separate them at board distances.
- Fix: camera near 0.1 → 2 (min orbit distance is 6) in board.js, and polygonOffset (-2, -2) on the cart label, rack tag and marquee materials.
- Built the front end; not tried in a browser or screenshotted.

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
