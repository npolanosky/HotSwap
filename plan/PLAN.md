# Hot Swap (fork) plan

Nick's fork of Seglectic/HotSwap (`origin` = npolanosky/HotSwap, `upstream` = Seglectic/HotSwap),
run as a website on harbor at https://hotswap.p3dcnc.xyz. Fork-only files: `plan/`, `CLAUDE.md`
(leave them out of upstream PRs). Working branch: `web-server`.

Active phase: **Phase D: Polish and upstream**
Objective: racks feel finished, the desktop build is proven, and the fork's work is in upstreamable PRs

## Phase A: Web server

Done when: Hot Swap runs as a website behind Caddy with sign-in, terminals and self-updates.

- [x] A1 hotswap-web: the desktop commands over HTTP + WebSockets (web/, commands.rs shared via include!)
- [x] A2 Token sign-in, same-origin checks, terminals over WebSocket
- [x] A3 Install outside the repo + systemd user service (tools/web/install.sh)
- [x] A4 Releases + updater (tools/web/publish.sh, Settings › About › Server)
- [x] A5 Caddy name hotswap.p3dcnc.xyz (names.conf + `names apply`)
- [x] A6 Restart server button
- [x] A7 Fix: squad watchdog's `kill -KILL -<pid>` killed every user process (procps-ng 4.0.4)

## Phase B: Groups (2D)

Done when: folders can be groups/subgroups and the board shows them as areas.

- [x] B1 Core: ProjectMeta.group, scan of group contents, Card.parent / is_group, key_for
- [x] B2 set_group command + right-click Make it a group / subgroup / Ungroup
- [x] B3 Floor areas with name tabs, nested subgroups, colours, Tidy packs groups (groups.js)

## Phase C: Groups (3D racks)

Done when: groups show as display racks with slots, physics off-rack, and a setting to switch.

- [x] C1 Rack model, procedural (rack.js)
- [x] C2 Rack board integration: slots, pull out / put back, rack drag, Tidy, persistence (racks.js)
- [x] C3 Setting: Groups as Racks / Floor areas (Settings › Appearance › Board)

## Phase D: Polish and upstream

Done when: the open items below are done or consciously dropped.

- [ ] D5 PR to upstream: fix/kill-group (one commit on upstream main, ready; no PR open yet, checked 2026-12-18)
- [ ] D2 Rack shadows are large and very dark on the dark table: soften or limit them
- [ ] (review) D1 Racks collide with each other (a rack dropped on another overlaps it today)
- [ ] D3 Tidy help text still says "flat on the table" (keys.js / tutorial): mention racks
- [ ] D4 Prove the desktop (Tauri) build: CI only runs on push to main / PRs, so open a PR (fork main or upstream) and get CI green
- [ ] D6 PR to upstream: hotswap-web (web/, commands.rs split, api.js transport, tools/web/)
- [ ] D7 PR to upstream: groups + racks (after D4; split 2D and 3D if that reads easier)
- [ ] D8 New project inside a group (New project… on a group's menu creates `<group>/<name>`)
- [ ] D9 Rename / move for group folders (rename is refused for groups today)
- [x] D10 Empty /srv/SoftwareProjects/HotSwap folder shows as a project: delete it or hide it (checked 2026-12-18: the folder no longer exists)
- [x] D11 Rack labels and cartridge labels both seem to have z-fighting issues
- [x] D12 rack cartridge dragging issue - When dragging a cartridge on a multi row rack, it will sometimes snap the rack to one fewer row while the card is hovering and then snap back afterwards when it is dropped. It should keep the number of rows unless a cartridge is hidden or created
- [x] D13 add keybind to hide shelves and just keep the groups on their 2d rectangular boxes
- [x] D14 add keybind to hide groups entirely and let the project folder/cartridges intermingle without groups
- [x] D15 allow right click on a board card to add long/rich description, and select desired LLM provider and model for that task
- [ ] (review) D16 add notification icon in top bar of webapp to indicate when a new update is ready without needing to go into the settings menu
- [x] D17 Push new webserver release
- [x] D18 pressing "new agent" on a card opens it in the first tmux pane, not in a free one or a new split as intended. Investigate and resolve.
- [x] D19 allow dragging "done" items back to review if there's a problem located later with them that needs further work. keep linked with previous work for best preservation of context.
- [x] D20 Project level behaviors - project level instructions and llm provider/model settings, max number of agents, etc
- [x] D21 expanded ollama settings - allow manual server URL/IP&port entry
- [ ] (review) D22 grouping improvements
- [ ] (doing) D23 check todo items are up to date and not redundant/already completed
- [ ] D24 build simple mobile view - group/project list and board as main interface
- [ ] D25 Isolate a group (from D22): double-click a group's rectangle or shelf title to open it alone: shelf hidden, carts flat as last left there, surroundings pushed away and blurred; click outside or Esc to go up a level
- [ ] D26 Shelf drops (from D22): the upper-centre 'stack' drop, and the lift animation of neighbours while a cart hovers a drop spot

Known gaps:
- "Open in file browser" is disabled in a browser (it would open on harbor's desktop).
- Releases are manual (auto-update off by choice): publish, then Settings › About › Server › Install.
