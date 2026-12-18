# Progress

## 2026-12-18: D24 mobile view (prototype)

- New app/src/mobile.js + `body.mobile` CSS. On a narrow screen (≤820px), or forced with `?m=1` (`?m=0` turns it off; remembered in localStorage), the 3D board is replaced by a list: groups (collapsible, subgroups nested) and projects with phase, open count, next step; the search box filters it; the Sandbox case opens its own list with a back row. Tapping a project opens its kanban board full-screen (columns scroll sideways, one at a time, History/Terminal tabs as before); the console is a sheet behind a "Queue" button; Settings is full width. Desktop is unchanged.
- Checked in headless Chromium at 390x780 with touch: list, tap into a project's board, Queue sheet all render. Not checked on a real phone: dragging cards between columns by touch (the context menu's Move to… entries are the fallback; long-press may not open it on iOS), the WebGL board still loads underneath (hidden), terminal tab on a phone.
- Committed (1b849fe, web-server, not pushed to origin) and published release `0.7.5+20261218073608.1b849fe` for the owner's testing (auto-update reported ON, so it may already be live).

## 2026-12-18: D23 plan check

- Committed (fb361b3, web-server, not pushed to origin) and published release `0.7.5+20261218071755.fb361b3`, clean tree. publish.sh reported auto-update is ON, so the server may install it by itself (CLAUDE.md says it was off by choice).

- Went through every open item against the code, git and GitHub: D2 (shadows still `radius 3`, untouched), D3 (Tidy label still says "flat on the table"), D4 (no CI proof), D5-D7 (no PRs open on either repo), D8 (create.rs has no group parent), D9 (rename still hidden for groups), D24-D26 are all genuinely open. Nothing else was already done or redundant.
- Closed: D10 (the empty <projects>/HotSwap folder is gone). Moved D5 up with the other PR items' note. D1, D16, D22 stay in review for the owner.

## 2026-12-18: D1 racks no longer overlap

- racks.js `moveRack` now goes through `apart()`: the rack's spot is moved the shortest way off any other rack's footprint (mat included, 0.3 gap), repeated up to 8 times. A dragged rack therefore slides around the others instead of sitting on them, and a drop never ends overlapped. `place()` (new racks) already avoided overlaps; Tidy and undo/redo place racks exactly as before.
- Checked in headless Chromium on a fixture: dragging the Machines rack onto Shop Admin left it just in front of it, mats clear. Not checked: three racks in a row, or dragging into a gap too narrow for the rack (it gets pushed out the near side).
- Carts loose on the board still don't stop a rack (they are cleared out of its way on drop, as before).

## 2026-12-18: D16 update button in the top bar

- web.js: when `/api/_server` says an installed release is older than the latest (`update_available`), a pulsing "⬆ Update" button appears left of the gear (id `updateBtn`, tooltip names the release and its note); it goes away when up to date. Clicking it opens Settings › About (a `hotswap:open-settings` event that main.js handles), where Install and restart is. Web only; the desktop app is untouched. Rides the existing 15 s poll.
- Checked in headless Chromium on a fixture with the server status stubbed: the button showed, a click opened Settings with the Install button. Not seen against a real new release.

## 2026-12-18: D22 grouping improvements (part 1)

Done:
- Drag shelves and flat group areas by their labels (marquee sign, name tab): a press on one drags the group, a click still selects it (Ctrl+click adds). board.js onDown.
- Shelf grid: right-click a group › "Shelf grid size…" sets columns (top-level group; the rack shares them) and rows, blank = automatic; empty cells are kept. Stored on the group's ProjectMeta `layout` {cols, rows, order} (core/src/store.rs, `set_group_layout`), Card.layout; rack.js takes `cols`, a tier's count includes empty cells.
- Reorder by dragging a cart over its own shelf (racks.js `aim`, `commitDrop`, `cellsFor`): the pointer picks a cell on screen; the wide side bands insert between two carts (a bar lights the gap; later carts shift, using up the next empty cell), the lower-centre band swaps/places into that cell. The order is saved per tier (`layout.order`); lifting a cart pins the other carts' cells so nothing shifts while it is held. Dropping on an empty cell works.
- Checked in headless Chromium on a fixture (port 8666, stopped): 3x3 grid with empty cells drew; dragging a cart to an empty cell and to a gap saved the expected order via set_group_layout.

Not done (split into D25, D26 in the plan):
- Isolate view on double-click (shelf hidden, cart positions remembered, blurred and pushed-away surroundings, click outside / Esc to leave).
- The upper-centre "stack" drop (currently lights up and does nothing) and the lift animation of neighbouring carts.
- Reorder only works within one tier; the highlight sits under the held cart so it is easy to miss.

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
