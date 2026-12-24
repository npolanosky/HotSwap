# Progress

## 2026-12-24 G20 Commit and push to GitHub

- D144 was running in the same checkout with no tracked edits, so only committed work and the G20 plan line go out.
- Checks on a clean export of 242d572: front-end build, 160 front-end tests, 200 + 1 + 5 Rust tests pass (1 ignored).
- Pushing `web-server` and fast-forwarding `main` on origin, as in G19.

### Handoff

- Push result is in the Hot Swap log for G20. `upstream` untouched; no release published.

## 2026-12-24 D142 Documents tab for markdown and agent files

- Added a Documents tab to the project window: file tree with search and switches for agent files and hidden/config files, tabs, reading and editing views, outline, backlinks, `[[wiki]]` and relative links, new document. Choices and omissions: `plan/decisions/0007-documents-tab.md`.
- Also: the Diagrams tab is now restored after a page refresh (`nav.js` dropped it), and the phone's project tabs scroll instead of being squeezed.
- Verified: 160 JavaScript tests, the Rust core and web tests (6 new), the production build, and Chromium on a fixture at desktop and 390 px (read, links, edit, save, conflict, new file, search, home file, reload), plus the external-project refusal. Not verified: the native desktop app, a physical phone.

### Handoff

- Sent back with a request to commit: committed on its own (other uncommitted cards left out; the staged tree passed 160 JavaScript tests, the Rust core and web tests and the build). Added D144 (user sign-ins and roles) to the plan. Needs a release.

## 2026-12-24 D143 Independent output reviews

- Added `hotswap log --item PARENT --review-card "Output title"` for running cards in own projects. It creates a Review card in the parent's phase with its own handoff and snapshot. The parent keeps running and retains its chat claims until a regular handoff. Retrying an output title returns its existing Review card.
- The first build caught an error converting the plan writer's error type. Fixed the conversion and added regression coverage for retries, distinct handoffs, and rollback if history cannot be written.
- The sandbox blocked loopback sockets, so the CLI and web API fixture ran with loopback access and temporary projects. It verified concurrent posts, a duplicate retry, independent Accept and Send back, parent claims and final handoff, and refusal in an external project. The production web build and JavaScript and Rust suites passed.

### Handoff

- Ready for review. Verification used the web API and an isolated fixture. Native desktop and the live service were outside verification.

## 2026-12-24 J18 Review follow-up on keeping the pane fitted

- The live windows use tmux's `latest` sizing policy. Hot Swap now sets `window-size smallest` on a viewed window that inherits `latest` or `largest`. The window follows the smallest attached client, so a wider client cannot take over the browser view. The window-local setting lasts until the window closes or its option is changed. Explicit per-window policies and inherited manual sizing keep the pan controls available.
- Tried restoring the previous policy on the last disconnect. tmux 3.4 could dispatch a simultaneous detach to another viewer's session hook, leaving a detached viewer behind. The final implementation uses tmux's built-in viewer cleanup and a window-local sizing policy.
- Verified in a private tmux server with Chromium and a real 250-column tmux client. The pane stayed at 69 columns and wrapped output while the wider client typed. The native client regained 250 columns when the browser closed and after the fixture server was killed with a phone-sized viewer attached. A manually sized window still panned, the delayed resize still worked, and the global sizing policy stayed `latest`. The web build and 200 Rust tests passed (1 ignored).

### Handoff

- Ready for review and release. Uncommitted and unpublished. Live agent sessions, the native Hot Swap app and physical phones were outside verification.

## 2026-12-24 J18 Recover horizontal overflow in terminal views

- tmux crops a shared window to the viewer's columns before handing output to Hot Swap. The running tmux server uses `window-size latest` and `aggressive-resize on`. J15's click-to-refit still works with that sizing policy, but a wider active client can bring the crop back, and a manually sized window stays wide. Hot Swap could also miss a panel resize between sending the open request and receiving the terminal ID.
- Added Pan left, Pan right and Follow cursor to the terminal view. They use `refresh-client` on the viewer's own PTY to move its crop without resizing the window or sending input to the pane. The terminal also sends its current dimensions after connecting if they changed while the open request was in flight.
- The sandbox blocked direct tmux socket access, so live inspection was read-only and verification used a private tmux socket and fixture server. Chromium verified that desktop and 390 px touch viewers could reach either edge independently under a 250-column manual window. It also verified panning and click-to-refit under the live sizing settings and replay of a delayed resize. The production build, 154 JavaScript tests and 200 Rust tests passed (1 Rust test ignored).

### Handoff

- Ready for review and release. Changes are uncommitted. The native desktop app, physical phones and live Codex or Ollama sessions were outside fixture verification.

## 2026-12-24 J17 Codex runs shown idle, or not closing, after a send-back

- Main cause: Send back on a Review card queues it for a fresh run by design (D45), while the first Codex stays open. Both runs open with the same line, and `codex::assign` matched threads to processes by that line alone, so the two swapped panes. Seen live on D141: the card's pane showed the first, idle session while the new one worked. Reminders and messages could then go to the wrong run.
- Fix (`codex.rs`): matching also uses when each process and thread started. A Codex still at a startup question no longer takes an old closed thread. A thread whose last turn failed (`systemError`) counts as idle, so reminders and tidying see it.
- Not closing (`unstick.rs`): a finished Hot Swap session idle past 2 hours fell under the rule that only a button press carries out, so the periodic pass never closed one it had missed. One SubQ pane had sat there 19 hours. The finished rule now comes first; this applies to Claude sessions too.
- "No plan card" entries (`phonemodel.js`, `main.js`): a finished Codex session is now recognized by its opening line, and the earlier run of a card that is running again in another pane is no longer listed.
- Send back does reach Codex: all 33 logged deliveries to Codex sessions are in their session logs. When it was idle, it started at once.
- Ruled out: the hung `tmux send-keys` from 2026-12-18 is on Claude's typing path, and that card was delivered again minutes later.
- Verified: against the live sessions (read-only), both D141 sessions now match their panes' own titles, and the 19-hour pane is marked for closing. New tests cover the pane matching, the tidy rule and the stray list. Not verified: a full send-back on a running server, the board in a browser, a real failed Codex turn, or macOS.

### Handoff

- Ready for review, uncommitted; needs a release. With Tidy on, the first pass after installing will close finished sessions that have been idle for hours.

## 2026-12-24 Deploy: release with J16 and D141

- Committed J16 (`0171f97`), D141 (`737602d`) and the plan (`af48a7e`); published `0.7.5+20261224192949.af48a7e` with `tools/web/publish.sh`. 154 front-end tests, build and 191 + 1 + 5 Rust tests (serial, 1 ignored) pass.
- Auto-update was on: the server installed it, restarted and answers on the new release.
- Seen, not touched: a `tmux send-keys` client from 2026-12-18 (D13 prompt) is still waiting in the service's cgroup. Possibly related to J17.

### Handoff

- Live. To roll back, turn auto-update off first, then install the earlier release from Settings › About › Server. This entry is uncommitted.

## 2026-12-24 J16 SubQ run never starts in a new project

- Cause: Codex (0.179) opens on "Trust this folder?" in any folder it has no saved answer for, before it takes the prompt. The run had a pane but no session, so the board showed nothing. The three projects with stuck SubQ runs had no saved answer; the two where SubQ worked were trusted. It isn't SubQ-specific: every run that uses Codex as its harness gets the same prompt, for plan items and side tasks alike.
- Fix: `core/src/codex_trust.rs`, used by Start. Codex runs get `-c projects={"<dir>"={trust_level="trusted"}}` for that launch only; nothing is saved to Codex's config. Trust lets a folder's `.codex` config, hooks and exec policies run code, so the question stays when the folder or a parent has a non-empty `.codex`, is a linked worktree, or has a saved answer (including `untrusted` on a parent).
- Tried first: `trust_level="untrusted"`. It only swaps the prompt for "Open restricted", which also blocks.
- Verified on a fixture server with its own tmux and Codex home, a dummy key and HTTPS blocked: New Project then Start with SubQ reached the prompt and tried the API; a folder with `.codex/hooks.json` still asked. 191 core tests, the fixture test and 5 web tests pass. Not verified: a live SubQ reply, and a plain Codex run past sign-in (the fixture had no login; it gets the same argument).

### Handoff

- Ready for review, uncommitted; needs a release. Panes already stuck on the question need an answer in the terminal, or closing. A folder with its own `.codex` settings still waits on the question without the board saying so.

## 2026-12-24 D141 Review follow-up on Rust tests

- Rechecked the project creation changes. Chromium passed at desktop and 390 px, including the title limits, full multiline README, creation with and without a plan, and requests from older clients. The production build, all 154 JavaScript tests, and 196 serial Rust tests passed (one Rust test ignored).
- The clean pre-D141 checkout reproduced the logo test's `Text file busy` error twice in eight parallel runs, while launching a mock executable. Earlier pre-D141 logs already recorded the squad watchdog retry-count failure. That test's temporary directory is shared by concurrent suite processes.

### Handoff

- Ready for review. The Rust flakes affect parallel test reliability. Native desktop verification remains unavailable here because the GTK and WebKitGTK development libraries are missing.

## 2026-12-24 D141 Project title and long description

- New Project takes an optional multiline description and writes it in full to the new project's `README.md`, including for projects created without a plan. The board uses its existing README summary.
- The project title must fit in a 255-byte folder name. The starter card accepts 297 characters because the plan reader includes the three-character `A1 ` prefix in its 300-character limit. The form limits input and the server checks both limits before creating the folder.
- Verified the production build, 154 JavaScript tests, and 196 Rust tests (one ignored) with the final Rust suite run serially. The first boundary test exposed the starter prefix. Parallel Rust runs also hit intermittent retry-timing and logo-fixture failures. The sandbox blocked loopback, and two browser harness retries corrected its URL and response parsing. The isolated Chromium check then passed on desktop and at 390px, including full description persistence with and without a plan, title limits, and the older request shape.

### Handoff

- Ready for board review. Native desktop verification and a release were outside this run.

## 2026-12-24 Deploy: release with J15

- Committing J15 and publishing with `tools/web/publish.sh`; 154 front-end tests, build and 188 + 1 + 5 Rust tests pass (1 ignored). The result is in the board handoff.

### Handoff

- Install from Settings › About › Server (auto-update is off).

## 2026-12-24 J15 Terminal lines cut off with no way to scroll back

- Cause, reproduced on a private tmux server: under `window-size latest`, a window stays as wide as the last client used (e.g. your own terminal). The Hot Swap view then shows a crop that follows the cursor, so line beginnings go off the left with nothing to scroll.
- Fix: clicking a terminal view, or coming back to the page, sends a focus-in from the view's client, so tmux fits the window to the view. It types nothing into the pane (checked with `cat -v`). New `app/src/termfit.js`, hooked in `term.js`. No auto-refit on output or redraws, which would fight the other terminal.
- Second, smaller cause: xterm's fit counted `.term`'s padding and border, putting text up to 6px past the right edge. `.term` is now content-box, and the leftover part-row is painted with the theme background instead of xterm's black.
- Verified: new tests failed first; 154 front-end tests, build, 188 + 1 + 5 Rust tests pass (1 ignored; `logo::tests::codex_falls_back_to_its_image_folder` failed once and passed on rerun; no Rust changed). Headless Chromium on a fixture with private tmux: view 155 cols, other client widens to 250, click or page focus returns 155. Not tried on a phone.

### Handoff

- Ready for review, uncommitted; needs a release. While another terminal is being typed in, the view is cropped again until clicked.

## 2026-12-24 G19 Push the settled work to GitHub

- Waited for the running diagram side task to hand off (it and a second one edit no project files); the only uncommitted change was the G19 plan line.
- Checks on af66e7b's code: front-end build, 152 front-end tests, 188 + 1 + 5 Rust tests pass (1 ignored).
- Committing this entry, then pushing `web-server` and fast-forwarding `main` on origin, as in G14.

### Handoff

- Push result is in the Hot Swap log for G19. `upstream` untouched; no release published.

## 2026-12-24 K5 More vertical space for the diagram page

- The canvas now fills the workspace: `.diag-canvas-wrap` grows with `flex: 1 1 auto; min-height: 300px` and `.diag-canvas` lost its `max-height: 480px`. At 1600×1000 the canvas is 704px tall (was 452), about 81% of the 871px work area, and the page no longer scrolls on load (was 1606px of content in 871px).
- Everything else is more compact: toolbar, canvas bar, legend, Mermaid source, side list and lower cards use smaller paddings, fonts, input heights and list max-heights; the diagram list column is 210px (was 230px).
- Diagram settings, the node editor, nodes, connections and add node now sit in a collapsible `Edit diagram` details, closed by default so the chart dominates; its open state is kept across redraws (`editorOpen`, like `codeOpen`). Clicking a node in the chart opens it (`selectNode`), so picking a block still shows its edit form.
- K4's trackpad work (`bindPinchZoom`/`clampZoom` import and calls, `overscroll-behavior: contain` on `.diag-canvas`) was kept; both changed the same two files in parallel.
- Verified: `npm --prefix app run build`; `node --test app/test/*.test.js` (152 pass); `cargo test -p hotswap-core -p hotswap-web` (188 + 1 + 5 pass, 1 ignored). One first Rust run failed `squad::tests::watchdog_kills_a_silent_worker_and_retries_once` (timing flake, passed on rerun and on the final run) — unrelated to this change.
- Verified in headless Chromium on a fixture (project `machines/CNC/mill-post`): 1600×1000, 1280×800, 1024×768 and 390×844; opening/closing the editor and Mermaid source, clicking a chart node, zoom buttons/fit width, editing Mermaid source (canvas re-renders), the roles legend, a source-only sequence diagram and the empty state. Checked element rects and scroll heights; no clipping on mobile. Not verified: a physical trackpad/touch device, Safari, or a desktop Tauri window (no GTK/WebKit dev libs here). No automated test added: the change is CSS plus DOM structure and the existing front-end suite only covers the pure functions.

### Handoff

- Ready for review, uncommitted. Note that `app/src/diagrams.js` and `app/src/style.css` also carry K4's uncommitted changes (`app/src/diagpan.js` is new and untracked). Needs a release to reach the live server.
- Reviewer look-at points: `app/src/diagrams.js` (`diagramHtml`, `draw`, `selectNode`, `stateFor`) and the K1/K5 CSS block in `app/src/style.css`.

## 2026-12-23 K4 Trackpad controls on the Diagrams tab

- Pinch (Ctrl/⌘+wheel in Chrome and Firefox, gesture events in Safari) now zooms the diagram around the pointer instead of zooming the page. New `app/src/diagpan.js`; the zoom range stays 50–250%.
- Two-finger scrolling already panned the canvas; it no longer carries on into the page at the drawing's edge (`overscroll-behavior: contain`).
- Verified: new tests failed first (module missing); front-end tests (152) and build pass. Headless Chromium on a fixture: synthetic pinch in and out, pan, pan past the edge and Ctrl+wheel. Not tried on a physical trackpad or in Safari.
- K5 ran alongside in the same files; its changes are in the working tree too.

### Handoff

- Ready for review, uncommitted; needs a release.

## 2026-12-24 D140 Global MCP setup

- Added Settings › MCP › Add server for Claude Code and Codex. Both support stdio and Streamable HTTP in the form. Claude also supports legacy SSE and WebSocket. The form supports arguments, credential environment references, static headers and Codex working directories.
- Claude saves through its CLI. Codex writes its native TOML, preserving existing entries and comments. Both reject duplicate global names. Draft and saved connection tests run one provider client at a time in a temporary configuration with a deadline. Saved OAuth sessions are unavailable there.
- Verified all six provider and transport combinations against local fixtures, including credentials, a failed connection and duplicate rejection. Chromium covered test and save from Settings at desktop and mobile widths. The frontend build and tests pass.
- The sandbox blocked the first loopback attempt and the fixture ran with local socket access on retry. A native Tauri check was blocked by missing GTK and WebKit development packages. Existing logo, squad watchdog and SubQ retry tests failed intermittently during Rust suite runs. The final serial run passed 194 Rust tests with one ignored.

### Handoff

- Ready for review. Test commands run with the Hot Swap host user's permissions.

## 2026-12-24 Queue order for D140 / K4 / K5 (side task, read-only)

- Tried: read PLAN.md items D140/K4/K5 and the files each touches; wrote the grouping to
  `~/.local/share/hotswap/queue-order-86092040-f8bc-4a05-a40d-4f28ee100c78.json`.
- Result: order is `[["D140","K4"],["K5"]]`. D140 touches core/src/mcp.rs + new
  core/src/mcp/configure.rs (add/test_connection, toml_edit+url deps), app/src/mcp.js,
  app/src/api.js (mcpAdd/mcpTest already stubbed) and the tauri command list — disjoint from
  K4's new app/src/diagpan.js + app/test/diagpan.test.js and diagrams.js wiring. K5 restyles
  the diagram canvas (.diag-canvas max-height in style.css, zoom layout in diagrams.js),
  which K4 also touches, so it goes in the second group after K4.
- Changed: nothing else; no code touched, no commit.

### Handoff

- The queue-order JSON is written and final. Working tree already carries D140/K4 in-progress
  edits (core/src/mcp.rs modified, core/Cargo.toml deps, untracked diagpan.js + test); whoever
  runs the groups should claim those paths before editing.

## 2026-12-24 Deploy: release 0.7.5+20261224020159.2daebec (J13 + J14)

- Committed the uncommitted J13/J14 work as `2daebec` after the documented checks passed (core 186 tests, web 6, front-end build + tests).
- Published with `tools/web/publish.sh --note "J13/J14: SubQ session cleanup, auto-mode permission rules"` per CLAUDE.md; auto-update installed it.
- Verified: service PID 265956 runs the new binary (`current` → the new release).

### Handoff

- Deployed and verified. Rollback: pick an earlier release in Settings › About › Server (e.g. `0.7.5+20261224013630.2c42b3e`). Running agents keep the old permission rules until restarted.

## 2026-12-23 J14 Ollama and SubQ runs stuck on permission prompts

- Built-in runner launches were already `--mode auto` (J6). The prompts in current agents' panes came from `risky` matching any `systemctl`, `status` included. The two agents still in `default` mode predate J6.
- Auto now lets read-only `systemctl` subcommands through, and `write_file`/`edit_file` under `/tmp`. `hotswap agent` without `--mode` is auto. Settings help and README say the built-in agent runs in auto.
- Still asks, on purpose: `git push`/reset/restore/clean, `rm -r`, `sudo`, `kill`, service changes, writes elsewhere outside the project.
- SubQ through Codex keeps its own permissions setting (not the native runner).
- Verified: new tests failed first; core, web and front-end tests pass; front end builds. Not run with a live model.

### Handoff

- Ready for review, uncommitted (J13's changes are also uncommitted in `local_agent.rs`); needs a release. Running agents keep the old rules: answer `a` or restart them.

## 2026-12-23 J13 SubQ agents shown idle while working; old sessions not cleared

- SubQ on Codex: a `codex` process holds a rollout open for every sub-agent and approval reviewer, finished ones too, and each was listed as its own idle session (six rows for one agent). They now count towards their session's sub-agent tally (`codex::standalone`).
- A turn longer than the 768 KB transcript tail lost its `task_started` and read as idle. Turn activity in the tail now means busy.
- These sessions had no `name`/`opening`, so Hot Swap didn't know them as its own and never closed them. Both come from the rollout's first prompt now.
- Built-in runner: many live agents had no state file, so the board couldn't see or close them. Most likely cause: a sandboxed (other PID namespace) Hot Swap reader took them for dead and removed the file. State now records the namespace, only the same one sweeps, and a waiting agent re-writes a missing file.
- Verified: new tests failed first; core and web Rust tests and front-end tests pass; a temporary read-only test on the two live SubQ Codex processes' logs gave one session each (6 logs → 1, 3 finished sub-agents).
- Not verified: in the board UI, a live sandboxed reader, or auto-close of a real pane.
- Failed attempt: tried to start a test server with its root on the real projects folder, against CLAUDE.md; it was blocked and nothing ran.

### Handoff

- Ready for review, uncommitted; needs a release. Agents already running without a state file stay invisible: close their tmux windows by hand.

## 2026-12-23 J12 follow-up: SubQ-specific handling in the native runner

- SubQ's API code moved out of `local_agent.rs` into `core/src/subq_chat.rs`, built from docs.subq.ai (Chat Completions, Function calling). The loop and tools stay shared; Ollama requests are unchanged.
- Requests: each reply's encrypted `reasoning` is sent back unchanged, tool schemas are strict, the session id is the `prompt_cache_key`, effort is `high` (the docs' level for agent loops). The undocumented `stream_options` is no longer sent, so token use is estimated from text size unless SubQ reports it.
- Context: 4M by default for SubQ (was Ollama's 32k); `--ctx` still overrides. When the API says the window is full, old output is left out and the request is sent once more.
- Failures: 429, 5xx, lost connections and streams without `[DONE]` are retried up to 5 times, `Retry-After` first (over 5 minutes is reported instead), else backoff with jitter. Other errors stop with the API's message and code. Retries show in the session feed.
- Both providers: a tool call whose arguments aren't valid JSON is returned to the model as an error; before, it ran with no arguments.
- Docs conflict: the function-calling example leaves `reasoning` out of the replayed message; the Chat Completions reference says to include it. Followed the reference.
- Verified: core (183), web (5) and front-end (145) tests; the debug binary against a stand-in `curl` that checks each request against those rules and plays a 429, parallel calls, a cut-off stream, broken arguments and a full context.
- Not verified: the live SubQ API.

### Handoff

- Ready for review, uncommitted. Needs a release before installed servers get it.

## 2026-12-23 K3 Show diagram agents in queue/console

- Added persisted `side_runs` to Hot Swap's store and `get_console` response without putting diagram agents into the main active/review queue. `start_side` accepts an optional `console_label`; **Create from project** and **Update with agent** send `Diagram · <title>`, and the launched run is stored under the **DIAGRAM AGENTS** heading in the Console.
- Added `app/src/sideruns.js` to match side runs to their live sessions and status. Console rows show project, agent/model, live status, **Open** and **Dismiss**. Polling updates the row, closing its pane dismisses it, and posting a handoff removes it automatically while leaving project history intact. Dismiss only hides the row; it does not stop the agent. Side runs are excluded from duplicate stray-agent cards and idle-agent reuse.
- Checked: `node --test app/test/*.test.js` (27 test files pass), `cargo test -p hotswap-core -p hotswap-web` (179 core passed, 1 ignored; 1 fixture; 5 web), `npm --prefix app run build`, and `git diff --check`. In headless Chromium, persisted rows rendered with project, agent/model, “working” status and enabled Open for matching sessions; Dismiss removed only the chosen row; a history handoff automatically removed its row. A second isolated server with fake `tmux`/`codex` exercised the real `start_side` command and showed the row immediately after **Create from project**; no real agent session was started.
- Failed attempt: the first Playwright check read the `start_side` request as a flat object, but `api.js` wraps command arguments as `{ req }`; corrected the assertion to inspect `req.console_label`. No product failure was found.
- Not checked: clicking **Open** into a real terminal (the matching-session/button state was verified, using the existing `openSessionPane` path), a live model completing a diagram handoff, and the native Tauri window (GTK/WebKit development libraries are unavailable here).

### Handoff

- Ready for K3 review. Changes are uncommitted in the new `app/src/sideruns.js` and `app/test/sideruns.test.js`, plus `core/src/store.rs`, `app/src-tauri/src/commands.rs`, `app/src-tauri/src/main.rs`, `app/src/api.js`, `app/src/main.js`, `app/src/style.css`, `app/index.html`, `README.md`, `plan/PLAN.md`, and `plan/PROGRESS.md`. No commit or push was made.

## 2026-12-23 J12 SubQ error with the native runner

- Cause: the built-in runner sent SubQ the sampling values tuned for small Ollama models (`temperature` 0.6, `top_p` 0.95, `max_tokens` 8192). SubQ's docs (docs.subq.ai, chat completions) fix temperature at 1 and answer anything else with a 400. They also say `max_tokens` counts reasoning and should be above 16,000 or omitted.
- `subq_body` in `core/src/local_agent.rs` now omits all three. Ollama requests are unchanged. The session feed now says "SubQ error" instead of "Ollama error" when SubQ fails.
- Verified: a new regression test failed before the fix and passes after; `cargo test -p hotswap-core -p hotswap-web -- --test-threads=1` passes. The debug binary completed a tool-call turn on a fixture against a stand-in `curl` that enforces the temperature rule.
- Not verified: a request to the live SubQ API.
- Noticed, not changed: SubQ's docs ask for each assistant message's encrypted `reasoning` to be sent back, which the runner drops. It also trims SubQ conversations to the 32k Ollama default although Savant has a 4M context.

### Handoff

- Ready for review, uncommitted. Installed servers need a new release before native SubQ runs work; until then Settings › Agents › SubQ › Runs with: Codex avoids this code.

## 2026-12-23 J11 Auto-tidy when changing project timeframes

- The project board now reuses Tidy after applying a different activity timeframe. It packs the cards and fits the board before the next render, so newly visible cards cannot stretch floor areas from their previous positions. Auto-tidy applies to the project board. Startup still uses its existing Tidy after loading the cards.
- Verified with three regression cases, the frontend suite (26 test files), and a production build. An isolated Chromium fixture exercised widening and narrowing the dropdown in Floor areas and Racks, starting with a remembered one-day filter. With auto-tidy disabled in the fixture, older cards kept their deliberately distant positions. With the change, both group footprints stayed clear of each other.
- Failed attempts: Chromium could not launch in the default workspace sandbox and ran successfully with approved access. The first browser fixture omitted the limit-guard response fields, causing a startup error. Added the fields and reran both styles successfully.

### Handoff

- Ready for Hot Swap review. The changes are local and uncommitted.

## 2026-12-23 K2 Create from project for the first diagram

- Added a first-diagram type selector (Mermaid chart by default, or Block diagram) and **Create from project** action in the Diagrams empty state. It saves the chosen diagram type and starts a side agent with a project-import brief that inspects the repository, replaces the starter content, keeps the selected kind, and updates the diagram through `hotswap diagram set`.
- Added `projectImportBrief` and wired the new `createFromProject` callback through the project modal to `start_side`. The import action only appears while the project has no diagrams; the existing blank Mermaid and block starters remain available.
- Checked: `node --test app/test/*.test.js` (26 files, 0 failures), `npm --prefix app run build`, `git diff --check`, and headless Chromium on an isolated fixture. In the browser flow, choosing Block diagram and pressing **Create from project** saved a `block` diagram, removed the first-diagram action, and sent a block-specific import brief; the agent-start request was intercepted. `cargo test -p hotswap-core -p hotswap-web -- --test-threads=1` passed (178 core tests, 1 ignored; 1 fixture test; 5 web tests).
- Failed attempt: the initial parallel `cargo test -p hotswap-core -p hotswap-web` hit the existing `ExecutableFileBusy` race in `logo::tests::claude_reads_the_prompt_from_stdin_and_returns_svg`; the serial rerun passed all tests.

### Handoff

- Ready for K2 review. Changes are uncommitted in `app/src/diagrams.js`, `app/src/main.js`, `app/test/diagrams.test.js`, `README.md`, and `plan/PROGRESS.md`. No commit or push was made.

## 2026-12-23 Deploy: commit K1 follow-ups and publish release

- Committed the uncommitted K1 fixes (after `5d9ddd6`) as `0f0bce8` "K1 follow-ups: revision-guarded diagram saves, task reconciliation, owner to-do metadata" — 14 files, +1026/−243. Reviewed the diff against the K1 progress entry; no secrets or machine-specific details. Checks before committing: `node --test app/test/*.test.js` (138 pass), `cargo test -p hotswap-core -p hotswap-web` (178+1 fixture+5 web pass, 1 ignored), `git diff --check` clean.
- Ran the documented deploy procedure (`CLAUDE.md` → `tools/web/publish.sh --note "K1 diagram tab fixes: …"`). Published release `0.7.5+20261223235211.0f0bce8`; auto-update is on and the server installed it within ~10 s.
- Verified: `~/.local/share/hotswap-web/current` → the new release, and the live server process (port 8655) now runs `releases/0.7.5+20261223235211.0f0bce8/hotswap-web`. The `/api/_server` endpoint answers "signed out" without a token, so the process/release check is the verification.
- Rollback if needed: Settings › About › Server can switch back to `0.7.5+20261223224825.5d9ddd6` (kept in releases/).

### Handoff

- Deployed and verified. Note for the owner: K1's card asked for no commit unless requested; this deploy task was authorized by the Deploy button, so the commit and publish were made on that authority. The earlier `5d9ddd6` snapshot is superseded by `0f0bce8`.

## 2026-12-23 K1 Mermaid chart/system block diagram tab

- Added a **Diagrams** tab to each project window with a project library, lazy-loaded Mermaid rendering, and a visual editor for flowcharts and block diagrams. Clicking a rendered block selects it for title, description, tags, color and automatic-to-do controls. Users can add/delete nodes, add/remove labelled links, Undo graphical edits, filter nodes, zoom or fit width, edit Mermaid source directly, copy source, export SVG, duplicate or delete diagrams, and preview structural changes before saving.
- Mermaid source is authoritative. Structured node metadata is stored in ordinary `%% hotswap-node` comments and node colors are derived into `classDef`/`class` lines at render time. Non-flowchart Mermaid renders in the source editor and switches to a clear source-only mode with no node controls or generated tasks. Invalid Mermaid is rejected before saving.
- Added project-scoped persistence in `core/src/diagrams.rs` (`chat/<project id>.diagrams.json`) with revision plus timestamp conflict protection. Saves fingerprint nodes and links, upsert one owner to-do per changed node or link-only change, keep parallel labelled links distinct, update still-open tasks in place, and reconcile open generated tasks away when a node, `todo:false` flag or diagram is removed. Completed generated tasks remain as history.
- Owner to-dos now preserve and display diagram context: optional description, role tags, color marker and source key. Desktop For you cards, phone cards and For you search show description and tags.
- Added `hotswap diagram list|show|add|set|remove`. Agents can read/update diagrams from project folders or squad worktrees, clear optional fields with `none`, and trigger the same automatic task sync. The tab's **Update with agent** and **Copy agent brief** actions provide the agent workflow directly.
- Independent code, UI and concept/direction review passes were run. Fixes from them included: preserving Mermaid shapes, labels, arrow styles and surviving nodes during node/link mutations; JS/Rust parser parity for quote-free apostrophes, `:::class`, inline labels, frontmatter and non-flowchart types; stale-save conflict handling; link-only task sync; parallel-link task identity; hashed color classes; SVG prefix-id matching; source-open/scroll preservation; live source-edit inspector refresh; save validation; visible keyboard focus; live save/error status; 920 px narrow-desktop overflow; group-source-only clarity; and local Undo.
- Checked: `node --test app/test/*.test.js` (25 test files pass), `cargo test -p hotswap-core -p hotswap-web` (178 core passed, 1 ignored; fixture 1 passed; web 5 passed), `npm --prefix app run build`, `git diff --check`, CLI add/show/set/clear/remove smoke test, and headless Chromium at 1600x1000 and 920x800. Browser checks covered SVG node selection with prefix-colliding ids, direct source editing, invalid-source save refusal, apostrophe labels, change preview, Undo, automatic to-do creation/update, conflict rejection, reload after external update/delete, source-only sequence diagrams, deletion reconciliation and no narrow-width overflow.
- Failed attempts: the first rendered diagram ignored stored colors until an edit because color classes were only regenerated on write (fixed by deriving classes in the render path). The collapsed Mermaid source disclosure was flex-shrunk to zero height and covered by the next panel (fixed with non-shrinking work-column children). Generated to-do metadata first inherited the owner row's horizontal flex layout and squeezed words into single-character columns (fixed with a dedicated copy block).
- Not checked: `cargo check -p hotswap` could not compile in this environment because the GTK/WebKit development libraries (gobject, glib, gdk, pango, cairo, javascriptcoregtk and related pkg-config files) are missing. The **Update with agent** button was not launched end to end because it would start a live agent; its `start_side` wiring and CLI target path were reviewed and the CLI itself was exercised. Phone metadata changes are unit-tested and not re-screenshotted on a phone viewport.
- **Workspace conflict:** while K1 was in progress, a separate deploy side task committed the working tree as `5d9ddd6` and started publishing. I did not create that commit or push anything. That commit contains an earlier K1 snapshot and used a Claude co-author trailer, while this card asked for no commit unless requested and specified a different trailer if authorized. All fixes made afterward remain uncommitted.

### Handoff

- Ready for K1 review with uncommitted changes on top of `5d9ddd6`. No commit or push was made by me. The separate side task's commit and publish need the owner's decision.

## 2026-12-23 J10 SubQ restart and Architect follow-ups

- K1's original SubQ run started before J7 and still showed the duplicate `functions.exec` error. Closed the verified K1 pane through the board API and requeued the same card with its preferences intact. The Scheduler started a fresh Savant run on the installed J7 release. Its live Codex transcript recorded tool calls and results, and the worker checked in with its scope.
- The Architect was already an interactive Codex process. Its SubQ session wrote its own rollout, and Hot Swap treated every such process as `codex exec`. Hot Swap now identifies interactive sessions from the launch command and rollout metadata, and delivers follow-ups to the verified idle Codex pane in tmux. App-server sessions still use Codex's queue.
- Verified with Codex 0.179.0, an isolated Hot Swap server and a mock SubQ Responses endpoint. The Architect returned its greeting and received two follow-ups in the same conversation, including a multiline message. A genuine `codex exec` rejected chat, and `codex exec resume` remained non-interactive when resuming an interactive rollout. The web build and 175 Rust tests passed with one ignored.
- Failed attempts: the default sandbox blocked direct tmux access, so the live checks used approved access. The parallel Rust suite hit an executable-file race in a logo fixture and passed on the serial rerun. The first resume fixture exposed that Codex retains the original rollout source across invocations, so detection now checks the current subcommand first.

### Handoff

- K1 is running live. The Architect fix is local and uncommitted. The owner to-do tracks publishing and installing the fix and confirming a live Savant Architect follow-up.

## 2026-12-23 J9 Additional Ollama permissions

- The card's screenshot: the local agent asked "Allow run" for `ls -l … 2>&1 | head -3; readlink -f … 2>/dev/null; systemctl --user is-active … 2>&1`, then, after the owner answered `a` (always), the loop watchdog stopped the run with "many tool calls in a row changed no file, even after a warning".
- Causes, both in `core/src/local_agent.rs`: (1) `read_only()` treated any `>` as a write, so `2>&1` and `2>/dev/null` (harmless stream handling) forced a prompt, and `systemctl` was never read-only, so `systemctl --user is-active` prompted too; (2) the watchdog's stall counter counted every call that changed no file, so a deploy-style pass of new reads and checks (no edits yet) hit the 12-call stall limit twice and stopped.
- Fix: `read_only()` first drops `&>/dev/null`, `2>/dev/null`, `>/dev/null`, `2>&1` and `1>&2`; `systemctl` is read-only for `is-active`, `is-enabled`, `is-failed`, `status`, `show`, `cat`, `list-units`, `list-unit-files`; `readlink`, `realpath`, `basename`, `dirname`, `date`, `df`, `du`, `ps`, `whoami`, `uname` are read-only. The watchdog counts a call as progress when it has not been made since the last file change; only repeats of an earlier call since the last change count toward the stall limit. Cycle and repeated-reply detection and the same-call guard are unchanged.
- Checked: `cargo test -p hotswap-core local_agent` passes (12 tests, 1 new watchdog test; `classifies_commands` extended with the screenshot's command, `2>b.txt`, `&>` and `systemctl restart` cases). Full core run: 167 pass, 1 fails: `logo::tests::codex_falls_back_to_its_image_folder` (logo.rs is untouched; not checked against the base commit, so not confirmed pre-existing).
- Not checked: a live Ollama run with a real model (the stall and prompt behaviour is tested only through the unit functions); the web server and front end were not rebuilt.
- Trade-off: a model that keeps reading new files without editing now runs until the 150-step cap instead of stopping after 12 quiet turns. Repeats, cycles and repeated replies still stop it early.
- Not committed.

### Handoff

- Ready for review: `core/src/local_agent.rs` only, uncommitted. Needs a live `hotswap agent` run on the dev fixture (port 8659) with a deploy-style prompt to confirm no prompt on the screenshot commands and no watchdog stop on reads.

## 2026-12-23 F5 Phone UI catch-up with recent features

- The phone app (`app/src/phone.js`, `phonemodel.js`, `phone.css`) now has: your to-dos with add, edit, delete and To do/Doing/Waiting/Done (D137, G9); card and history search (D120); card history and attached files with the viewer (D121, D136); code changes on a review (D131); concern flags on card rows and the card sheet (D134); permission prompts first in the Inbox (D132); Commit all, Deploy, and the running deploy's terminal/abort in the project ⋯ menu (D41, G8). Small hooks in `main.js` (bridge) and `assets.js` (export). README phone section updated.
- Checked: 121 front-end tests (2 new), Vite build, and headless Chromium at 390x844 on an isolated fixture: add/move/edit/tick/delete a to-do, Inbox shows it, attach and open a markdown file, open a diff, search keeps focus, no horizontal overflow; the ⋯ menu lists Commit all and Deploy.
- Failed attempts: an attached file didn't show on a card opened right after the Inbox had cached the list (fixed: opening a card re-reads). The first browser script waited for the wrong markup and matched an old toast in place of the diff dialog. `hotswap claim` needs `hotswap chat claim`.
- Not checked: Commit all / Deploy were not pressed (they start real agents); no physical phone.
- **Release concern:** a side-task deploy published `0.7.5+20261223222657.ffb42cd` from the working tree while F5 was being edited. It contains an earlier, then-untested F5 front end despite having no `-dirty` mark: files can lag up to 20 s on a card, Code changes shows on non-git projects (errors), and there is no Commit all / Deploy in the phone menu.

### Handoff

- Ready for F5 review. Uncommitted. Commit and publish again to get the finished F5 (rather than relying on the ffb42cd build).

## 2026-12-23 F3 Auto switch to mobile view when the window is too small

- The phone layout now switches on at a 900 px window width and back off above it, in a browser, an installed PWA or the desktop app. The desktop app's minimum width was 900 px while the phone breakpoint was 820 px, so its window could never be small enough; it is now 360 px. The breakpoint and the media query are one exported constant (`MOBILE_MAX_WIDTH`, `MOBILE_QUERY` in `app/src/mobile.js`), and `main.js` reacts to both the media query change and a window resize fallback so a webview that misses the change event still switches.
- The remembered `?m=1` / `?m=0` choice still wins (the phone's **Desktop layout** button keeps working); without one, the window width decides. `app/test/mobile.test.js` covers the decision and checks that the desktop minimum width can reach the breakpoint.
- Checked: all 24 front-end test files pass (including 3 new tests in `app/test/mobile.test.js`) and the Vite build passes. In headless Chromium on an isolated fixture, resizing 1440 → 901 → 900 → 500 → 1200 switched desktop/mobile in both directions, a fresh and a reloaded 500 px window opened in mobile, resizing with `MediaQueryList` change events disabled still switched via the resize fallback, and `?m=0` / `?m=1` overrides were honoured and remembered across reloads. An installed Chromium PWA launched in standalone mode switched desktop → mobile at 900 and back at 1100.
- Failed attempts: the first headless Chromium launches were blocked by the command sandbox and needed escalation. Emulating `display-mode: standalone` through CDP did not change `matchMedia` in this Chromium, so the PWA check installed and launched the app instead.
- Not checked: the native Tauri window at 360 px (the webkit libraries are not installed here); the config change is `minWidth` 360.

### Handoff

- Ready for F3 review with local changes only. No commit or release.

## 2026-12-23 F4 Board header buttons overlapping the Console

- Cause: the board modal ends where the Console starts, but its header row (tabs, Architect, Commit all, Deploy, Add all to queue, search) could not wrap, so below about 1300px wide the right-hand controls spilled over the Console.
- Fix: two CSS rules at the end of `app/src/style.css`. On desktop the row wraps, reversed so the tabs stay on the line above the content; the action buttons no longer break their labels. Mobile layout unchanged.
- Checked on a fixture server in headless Chromium with Commit all and Deploy enabled: before, controls overflowed at 1280, 1100, 1000 and 900px; after, none do from 1600 to 900px. 119 front-end tests and the Vite build pass.
- At some widths the buttons split across two rows (e.g. 1100px: Add all to queue above, Commit all and Deploy beside the tabs). Desktop (Tauri) webview not checked.

### Handoff

- Ready for F4 review with local changes. No commit or release.

## 2026-12-23 D137 Consolidated For you board

- Added **For you** as the first tab before the phases. It collects every owner to-do across phases in user-workflow columns (**To do**, **Doing**, **Waiting**, **Done**), shows each task's phase as a link to that phase's board, and keeps the same tasks inside the phase they belong to. Tasks can be dragged between columns, moved from the card menu, edited or deleted as before, and added from **To do** with a phase picker (`app/src/ownerboard.js`, `app/src/main.js`, `app/src/style.css`, `app/src/mobile.js`).
- `core/src/owner.rs` stores a `status` (`todo`/`doing`/`waiting`/`done`) alongside `done`, and reads old done-only owner files as Done. New `set_owner_status` and `add_owner_todo` commands (`app/src-tauri/src/commands.rs`, `main.rs`, `app/src/api.js`) back the board.
- Tests: 23 front-end test files (3 new owner-board tests) and the Vite build pass. Rust: hotswap-core 167 passed + 1 ignored, fixture 1, hotswap-web 5; `cargo build -p hotswap-web` passes. In headless Chromium on an isolated fixture, verified the tab order, tasks in all four columns, legacy done data, phase-board duplicates, adding to a selected phase, search, drag between columns, the status menu, phase jump, and the mobile column strip and ⋯ menu, with no console errors.
- Failed attempts: the first owner-board test expected a phase-less task to be hidden from the Active phase view (J1 keeps it visible), so the assertion was corrected. The first browser script selected the active phase by its display name instead of `data-pf="active"` and stopped after the initial screenshot; reran using `data-phase`.
- Not verified: the Tauri desktop shell (webkit libraries are not installed here). No commit or release.

### Handoff

- Ready for D137 review with local changes only. Nothing is committed or released.

## 2026-12-23 J7 SubQ errors when running via Codex

- The screenshot shows SubQ rejecting `functions.exec` as a duplicate after a shell call. Hot Swap based Savant's catalog on Codex's first bundled model, which in Codex 0.179.0 uses Code Mode and Responses Lite. Savant now requests direct tools and standard Responses, with a regression assertion in the catalog test.
- The fixture initially hit the sandbox's loopback restriction and then exposed the inherited Responses Lite format. With a disposable Codex configuration and a fake key, the loopback comparison captured `functions.exec` in the old catalog's requests. The fixed catalog sent direct `exec_command` definitions with unique tool names and returned a real shell result to the mock endpoint. The fixture did not reproduce SubQ's server-side validation.
- Core and web tests passed on retry with 173 passed and one ignored. The first run hit a transient executable-file race in an unrelated logo fixture.

### Handoff

- Review the local J7 changes. After the fix is deployed, start a fresh SubQ-via-Codex session and verify one read-only shell call against the live API. The live provider and existing panes were not exercised. No commit or deployment was made.

## 2026-12-23 D139 Breathing highlight for Deploying

- The Deploying button now pulses between two theme-accent tints while a rollout is active. Reduced motion keeps the highlight steady and pauses the button's spinner. The idle Deploy styling returns when the run clears.
- The first Chromium launch was blocked by the command sandbox, and the first fixture check caught a button being replaced during startup. Retried with an isolated fixture and waited for the rendered button. On the production build, headless Chromium verified desktop and mobile animation, reduced motion, and return to idle.
- The Vite build passed. The full front-end suite passed all 112 tests on rerun after an in-progress D137 owner-board test initially failed.

### Handoff

- Ready for D139 review with local changes. Verification used a simulated deploy session. No commit or release was made.

## 2026-12-23 J8 Copying text from terminals (tmux drag-copy)

- Asked: copying text out of an agent's terminal (drag-select in the tmux view) does not reach the clipboard.
- Cause: tmux copies with OSC 52 and an empty selection parameter (`ESC]52;;<base64>`, checked with a private tmux 3.4 server: the copy and the bytes are right). xterm's `ClipboardAddon` default provider writes only when the parameter is exactly `c`, so it dropped every tmux copy. D42 added the addon but its tmux path was never tried in a browser.
- Fix: `app/src/termclip.js` (new) is a clipboard provider that treats an empty parameter as `c`, and falls back to a hidden textarea + `execCommand('copy')` if the async clipboard API refuses. `term.js` passes it to the addon (2-line change).
- Checked: `node --test app/test/*.test.js` 116 pass (4 new in `termclip.test.js`); the Vite build passes. In headless Chromium with the real xterm.js and addon, tmux's exact bytes: clipboard stays `before` with the old addon, reads `hello copy ` with the provider.
- Not checked: a real drag in a Hot Swap tmux view on a fixture (needs a live agent pane); the Tauri desktop webview; the phone. Not committed or released.

## 2026-12-23 D138 Double-click opens Description & agent, with a title field

- Double-clicking a To do or Queued card (also a two-tap on touch) now opens Description & agent instead of editing the text in place. Right-click › Edit text still edits in place. Review, Running and Done double-clicks are unchanged.
- The dialog has a Title field on top (Enter saves). It follows the Edit text rule: editable for To do and Queued (now also a To do card held in Decisions, menu too), read-only otherwise and for external projects. `editItemPref`, `renameCard`, `canRename` in main.js; the phone sheet uses the same dialog.
- 109 front-end tests and the Vite build pass. Checked on a fixture server in headless Chromium: double-click, rename, description kept after reopening, menu entry, read-only on a Done card. Phone layout and a hash-id card's rename not tried. Not committed or released.

## 2026-12-23 Deploy 0.7.5+20261223221023.a8df0d4

- Committed the J6 send-back work (Claude `waiting` → blocked with `waitingFor`, built-in loop approval text "Permission to …", plan D137/D138) as `a8df0d4` after core 166 + web 5/1 and 109 front-end tests passed, then ran `tools/web/publish.sh --note "J6 permission prompts in Decisions"`. Release `0.7.5+20261223221023.a8df0d4` is named in latest.json; auto-update is on so the server installs it within ~10 s. The running server's installed version was not read back (`/api/_server` needs a sign-in) — check Settings › About › Server. Nothing pushed.
- Note: plan/PLAN.md gained a D139 line from another agent after the commit; left uncommitted and untouched. Rollback: previous release `0.7.5+20261223215452.3e2a4f3` via Settings › About › Server.

## 2026-12-23 J6 Permission requests in Decisions (send-back)

- Asked: permission requests from any provider show in the Decisions column.
- Cause: Claude Code (2.1.357) reports a prompt as `status: "waiting"`, `waitingFor: "permission prompt"`; only `blocked` was recognised, and the on-screen check (D73) skipped `waiting`. Now read as `blocked`, with `waitingFor` as the text. This covers Claude, and Ollama run through Claude Code.
- Ollama's built-in loop (also SubQ on it) was already `blocked`, but its text ("Allow run: …") did not say "permission", so it was listed as plain Blocked with no highlight. It now starts "Permission to …".
- Codex: unchanged (app-server approval flag, else the on-screen check); not re-tested live.
- Core 166, web 6 and 109 front-end tests pass. Seen on a fixture server with a real Claude session stuck on a prompt: Decisions 1 and "Permission" under Needs you. Ollama and Codex prompts not tried live. Not committed or released.

## 2026-12-23 Deploy 0.7.5+20261223215452.3e2a4f3

- Committed the uncommitted D134 (concern flags) and D136 (viewer) work as `3e2a4f3` after 109 JS tests and core+web Rust tests passed, then ran `tools/web/publish.sh --note "D134 concern flags, D136 viewer"`. Release `0.7.5+20261223215452.3e2a4f3` is in latest.json and the releases folder; auto-update is on so the server installs it within ~10 s. The `/api/_server` endpoints need a sign-in, so the running server's installed version was not read back; check Settings › About › Server. Nothing pushed.
- Handoff: tree is clean at `3e2a4f3`; previous release `0.7.5+20261223212447.9b7c3a5` remains for rollback via Settings › About › Server.

## 2026-12-23 D134 Warnings on a handoff

- `hotswap log` takes `--danger`, `--conflict` and `--recommend "why"`; they are stored on the history entry (`concerns`, old entries still read). The run prompt and the hotswap skill tell agents to use them.
- Review shows them as a red (danger) or amber banner above the handoff (dialog, console review slot, phone), a tag on the Review card and in the history list, and flagged cards are named and listed first among reviews under "Needs you". `app/src/concerns.js`; the newest agent handoff for an item decides.
- They are the agent's own judgment: nothing detects danger by itself, and Accept (and deploy-after-accept) is not blocked.
- 109 front-end tests, core and web Rust tests, both builds pass. Seen on a fixture server in headless Chromium (desktop dialog, board card, Needs you, phone inbox). Agents get the flags only after a release is installed (the installed CLI rejects them until then).

## 2026-12-23 D136 Artifact and markdown viewer

- Agent replies already rendered markdown (`markdown.js`). Files an agent writes out (attachments on a card or the project) opened in the Assets lightbox as raw text, capped at 600 characters. Now they open in `viewer.js` as their kind: markdown rendered, HTML artifacts in a sandboxed frame (`allow-scripts` only, no same-origin, so they cannot read the app), SVG as an image (no scripts), CSV/TSV as a table (500 rows), JSON pretty-printed, else text. A Source toggle shows the raw text.
- New command `attachment_text` (`attach::read_text`): the whole file up to 2 MB, `text_cut` beyond that, binary refused. Registered in the desktop handler; the web server picks it up from commands.rs.
- Tests: 6 viewer tests, 105 front-end tests, the Vite build, core and web Rust tests (163 + 5 + 1) pass. Not seen in a browser; the desktop binary was not built here (no webkit).
- Send-back (agents did not know it exists): the `hotswap` skill (`skills/hotswap/SKILL.md`, "Showing output that isn't plain text") now says when to write a file (.md, .html, .csv/.tsv, .json, .svg under plan/ or the docs folder) and to name its path in the log. Without the skill, the run prompt (`start.rs`, `prompt`) says the same in one sentence. Tests in core pass (163 + 5 + 1), front-end 105.
- Gap: agent output that names a project file (a path in a reply) does not yet link to the viewer, and files the agent writes are only viewable once attached to the card or project.

## 2026-12-23 D135 SubQ status in the top bar

- SubQ's top-bar button showed only "Key saved" and no usage. SubQ has no plan-usage endpoint (as far as the code knows), so it now probes the API (`api.testSubq`, every 60 s, on focus, after saving a key) and shows Connected / Rate limited / Key rejected / Unavailable, with the error as the tooltip detail; running SubQ sessions still show in the activity light. `subqConnection`, `pollSubq` in main.js.
- 99 JS tests and the Vite build pass. Not seen in a browser, not run against the real SubQ API. No token or percentage meter: needs a usage source SubQ does not give us (could tally tokens from built-in loop runs later).

## 2026-12-23 D133 Why Codex runs Ollama and SubQ, and paths without it

- Finding, Ollama: it does not need Codex. Since G7 the default ("Runs with: Hot Swap (built in)") is Hot Swap's own loop talking to Ollama's `/api/chat`; Codex (`codex --oss`) or Claude Code are opt-in under Settings › Agents › Ollama, and a missing one falls back to the loop. If Ollama sessions are running in Codex, that setting is picking it.
- Finding, SubQ: it was hard-wired to Codex (a custom Responses provider, `run-subq` wrapper). SubQ's API also offers OpenAI-style `/v1/chat/completions`, so Codex is only a convenience.
- Built: the built-in loop now has `--provider subq` (SSE chat to SubQ, key read from the data folder and handed to curl on stdin, body in a 0600 temp file). New setting `subq_harness` (Settings › Agents › SubQ › Runs with: Automatic / Hot Swap (built in) / Codex). Automatic = Codex when installed (unchanged behaviour), else the built-in loop. SubQ also becomes available in the picker and Supervisor list without Codex (needs tmux). Sessions show as SubQ.
- 162 core tests (2 new: harness choice and launch command, message conversion), 99 JS tests, Vite and web builds pass. NOT run against the real SubQ API (no key used on this machine; the SSE parsing and tool-call round trip are untested live), so try one small SubQ task with "Hot Swap (built in)" before relying on it. Codex-only SubQ run path is unchanged.

## 2026-12-23 H19 Scheduler starts related items as a Squad

- The queue orderer already groups items that can run side by side (`par`). The scheduler now, when such a group of 2+ is first in its project's queue, the project's "Max agents at once" is above 1, nothing of the project is running and the active slot is empty, starts the group as one Squad (`squadBatch` in router.js, hook in `dispatchQueue`): lead = the console's start agent, worker per item = its assigned Codex/Claude, else Codex, worktrees from the current HEAD. If the project is not a git checkout with a commit, or the start fails, it falls back to one-by-one for 10 minutes.
- 99 JS tests (1 new) and the Vite build pass. Not run against a live board or a real squad; uncommitted changes are not in worktrees (same as the manual Squad start), so a dirty checkout gets a squad from HEAD only.

## 2026-12-23 D131 Review and decisions in a centred dialog

- Opening a card in Review (double-click, or its "Needs you" row) and a question ("Needs you" row, or the new ⤢ button on a question) now opens a dialog in the middle of the screen instead of taking the console's active slot, so the queue and console stay visible. The review dialog shows the handoff, an on-demand colour code diff (new `review_diff` command, read-only `git diff` against the run's start commit, or HEAD; capped at 200 kB), one-click preset notes (tests, run the build, smaller change, explain, docs), the note box and the same Accept / Send back / Back to To do. Questions get preset answers.
- When an agent is working in that project there is also "Message <agent> now": it goes straight to its session through `send_message`, not the queue. It is a separate path from Send back, so the queue is untouched.
- 98 JS tests, 161 core tests (one new for the diff), Vite build pass. Checked in headless Chromium on a fixture: question dialog from the Needs list, review dialog with diff and presets, Send back closes it. The live-message box is not exercised (the fixture has no running agent). The active run's own REVIEW block in the console slot (an agent just handed off) is unchanged and still in the console.

## 2026-12-23 D132 Console "Needs you" list

- New `needs.js` and a yellow "Needs you" block above the active slot: blocked agent sessions (permission prompts first), unanswered `hotswap ask` questions, then the open project's cards waiting for review. Each row names the project and opens its pane, answer box or review. The mobile console badge now counts all of them, not only questions.
- 98 JS tests (2 new) and the Vite build pass. Checked in headless Chromium on a fixture with a faked question: block shows and the layout holds. Blocked-session and review rows are unit-tested only; reviews for projects other than the open one are not listed (the board has no cross-project review data yet).

## 2026-12-23 J6 Ollama permissions

- Cause: Hot Swap's own Ollama loop, started with "your defaults", asked before every command that is not read-only (`git commit`, `publish.sh`, `cargo`, `npm`), so deploy runs parked on a question nobody saw. The model could also ask for permission in prose and end its turn.
- Fix: that loop now starts in auto mode when set to "your defaults" (`command_with` in start.rs); auto still asks for push, `rm -rf`, `sudo`, `systemctl`, `kill`, writes outside the project. The Ollama prompt tells the model never to ask permission in its reply. Full access is unchanged. Ollama through Codex or Claude Code keeps their own permission settings.
- 160 core tests pass (assertion added). Not run against a live Qwen deploy. A deploy that needs `git push` or `systemctl` will still ask, by design.

## 2026-12-23 J5 Running column follows the visible phase

- Cause: cards were already filtered by phase, but agents no card stands for (side tasks, extra agents, the deploy agent) and squad tickets with no item showed in Running under every phase. They now show only under All phases; the console panel and Terminal tab still list every live session.
- 96 JS tests and the Vite build pass. Not checked in a live browser; I did not add a new console section for global runs, so they sit in the existing console/Terminal lists.

## 2026-12-23 J4 Ollama loop resistance

- Requests from the local agent now send Qwen's agentic sampling (temperature 0.6, top-p 0.95, top-k 20, repeat penalty 1.05, presence penalty 0.4), cap each reply at 8192 tokens so runaway generation is cut off, and set `keep_alive` to 30 minutes so the model unloads after 30 idle minutes instead of Ollama's 5 (the readiness probe uses it too).
- New loop watchdog (`Watchdog` in `local_agent.rs`): detects an identical repeated reply, tool calls cycling through 2-3 commands, or 12 tool calls in a row with no file change. First sign: a firm "you are looping, change approach or report the blocker" message; second: the turn stops with a note to reassign to another model or a cloud provider. The existing identical-call guard stays.
- System and task prompts now say: one small step at a time, never repeat a call or reply, switch approach after two failures, report blockers through `hotswap log`/`ask`.
- 160 core tests pass (3 new). Not run against a live Qwen model, so the sampling values and the 12-turn threshold are untested in practice. Only the Hot Swap loop gets these settings: Ollama models run through Codex or Claude Code use their own settings, and the server-wide idle unload there needs `OLLAMA_KEEP_ALIVE=30m` on the Ollama host. Automatic hand-off to a cloud provider on watchdog stop is not built (it stops and tells the owner).

## 2026-12-23 J3 Parallel agents

- Cause: the scheduler (`dispatchQueue` in main.js) treated any project with a running agent as busy, so unassigned queue items waited unless they were pinned or in a parallel group, whatever the project's "Max agents at once". Different projects already ran side by side up to the global cap (default 4). Fix: new `projectHasRoom` (router.js) lets a project whose max is above 1 start more tasks until its runs plus unowned working sessions reach that max. `start_run` still enforces the cap and tidies finished sessions to make room. Projects with no max or 1 stay serial.
- Audit: unstick closes only Hot Swap's own idle sessions with no open run (10 min after handoff, 1 h if awaiting review) and never nudges or closes a pane with an open run; orphans (no process, lost pane) become owner to-dos, not kills. Both prompt variants (skill and plain, so Ollama/SubQ too) tell the agent to run `log`/`ask`/`todo add` and stop only after that. No change needed.
- 96 JS tests (one new) and Vite build pass. Core tests: 156 pass, `logo::codex_falls_back_to_its_image_folder` failed in the full run but passes alone and on a stash of my changes, so it looks flaky (shared environment). Not run against a live board or several real agents.

## 2026-12-23 Deploy of D128–D130/J1/J2 (side task)

- Committed the uncommitted D128 (SubQ provider), D129 (Supervisor/Architect), D130 (defaults), J1 (owner to-dos after card deletion) and J2 (token/chat protocol) work as one commit after checks passed: 156 Rust tests, 95 JS tests, Vite build.
- Publishing via tools/web/publish.sh per CLAUDE.md (owner asked through the Deploy button); auto-update is off, so the owner installs from Settings › About › Server.

## 2026-12-23 J1 Owner to-dos after deleting cards

- Deleting the last open plan card could advance the Active phase and hide the previous phase’s saved owner to-dos. The Active phase view now includes owner to-dos from phases with no open plan cards and shows each under its phase label. Selecting a specific phase still shows that phase’s tasks.
- Chromium reproduced the hidden row before the fix. The first browser attempt timed out on the linked to-do’s text selector. With the selector corrected, the fixture verified phase changes, reload, completing the owner to-do and deleting all open plan cards. All 95 JavaScript tests and the Vite build passed. Handoff for Review.

## 2026-12-23 D129 Supervisor and Architect

- Added Supervisor on the desktop home board and mobile Tasks root, and Architect on each project board. Both open a compact chat with a model picker and a terminal for permissions or detailed work. Supervisor can open its own regular Workspace project with a plan. New sessions default to Savant when configured, then Opus, the current Codex model catalog, or available Ollama models. Worker routing and project limits count the worker panes separately from supervisor conversations.
- Reused the existing card, board to-do, session messaging, and Scheduler flows. The CLI can list project tasks, create cards with briefs, and add, prioritize, or remove waiting queue entries. External project requests create board to-dos while existing external cards remain dispatchable. The board applies requests against its current state and publishes receipts.
- The role prompts define scope, keep the owner-facing conversation with the supervisor, give workers bounded briefs and acceptance checks, and require observed tool results before reporting dispatch or completion. This follows the manager and orchestrator-workers guidance from [OpenAI](https://developers.openai.com/api/docs/guides/agents/orchestration) and [Anthropic](https://www.anthropic.com/research/building-effective-agents). The UI agent reviewed desktop and phone placement, transcript reuse, and Scheduler isolation.
- 163 Rust tests and all 18 JavaScript test files passed. The web and Vite builds passed. In Chromium, isolated Claude and tmux fixtures verified desktop and phone placement, draft and session continuity, project scope, task creation, and dispatch to a separate worker while the Architect chat was open with the project worker cap set to one. The sandbox denied the loopback bind, so the isolated fixture ran with approved escalation. An initial dispatch test used stale project settings in its browser. The rerun loaded those settings before opening the board and confirmed dispatch.
- The native desktop check could not run with the missing GTK and related system libraries. Live model verification is in the owner's to-dos. Handoff for Review.

## 2026-12-23 D130 Defaults

- On app startup, tidy the visible cartridges with the saved grouping and timeframe filters. Group-by and timeframe selections already persist in local storage, so the tidy pass uses the last settings.
- Projects now remember their last console tab and board phase independently. Reopening a project restores Board, History, Assets or Terminal and the selected phase instead of resetting to Board and the active phase.
- Verified with the Vite production build and all 18 app JavaScript tests. The build completed with the existing large-chunk warning. Not verified in a live browser or desktop build. Handoff for Review.

## 2026-12-23 D128 SubQ provider

- Added SubQ Savant through the Codex Responses harness. SubQ has its own launch, assignment, reassignment and routing options. Add a key under **Settings → Agents → SubQ**. Test checks the model API. Hot Swap stores the key on the host and passes it to the Codex process. The routing hierarchy can opt in to SubQ, and live sessions use their provider for display and scheduling. [SubQ’s Codex guide](https://docs.subq.ai/cookbook/coding-agents/codex/).
- 162 Rust tests and 95 JS tests passed, along with the web and Vite builds. Chromium and isolated tmux verified key save, catalog test, removal, queued dispatch and handoff to a mock Codex process with the documented provider settings. The default sandbox blocked the fixture’s loopback bind. The isolated rerun passed.
- The desktop check requires JavaScriptCoreGTK 4.1, which is absent here. Live inference needs a SubQ account key. Added an owner to-do to verify it. Handoff for Review.

## 2026-12-20 Deploy of c1264cd (side task)

- Committed the uncommitted D124 (settings overhaul), D125 (cartridge logos), D126 (random card colours) and D127 (date-grouped shelves) work plus plan notes as c1264cd after 154 core + web Rust tests, 94 JS tests and the Vite build passed.
- Published via tools/web/publish.sh as release 0.7.5+20261220021822.c1264cd; auto-update switched the server's `current` symlink to it (verified). Rollback: previous release 0.7.5+20261220005912.e73da99 in Settings › About › Server. This log entry is uncommitted.

## 2026-12-20 D125 Logos on cartridges

- Project settings › Logo (top of the dialog; saved as you pick): current logo + Remove. Pick from "Pictures & uploads" (the project's image attachments, newest first; Upload… / From host PC… add one on the `logo` pseudo-card and use it) or "Project folder" (images found in the repo, likely names first, build output and hidden folders skipped).
- Generate with **Codex · image (gpt-image)** (Codex CLI's built-in image tool, headless `codex exec`) or **Claude · SVG drawing** (`claude -p`, Claude has no image model). After a picture is made, it becomes the base and the box asks "What to change"; Revise sends the picture plus the feedback (Codex gets it with `-i`; Claude gets the SVG source). Revise on any tile picks another base; Start over clears it. Runs in the background (one at a time per project), polled every 4 s, and survives closing the dialog. Research and choices: decisions/0006.
- Code: new core/src/logo.rs (candidates, safe project-file reads, jobs, prompts, SVG safety check, 9 tests with fake CLIs); `ProjectSettings.logo` (`att:<id>` / `file:<path>`; set_project_settings keeps it); commands set_project_logo, project_logo, logo_candidates, logo_file_preview, logo_generate, logo_jobs; new app/src/logo.js (label image cache, SVG sizing, the settings panel) + app/test/logo.test.js; board.js drawLabel draws the logo top right with the text wrapping beside it; small hooks in main.js, api.js, assets.js (group title), style.css.
- Checks: 154 core + web Rust tests, 94 JS tests and the Vite build pass. On a fixture server (port 8659): live generations with Codex and Claude, a revision from each (Codex honoured "white background, thicker arm" from the attached picture), the whole flow driven in Chromium (Revise → running → new picture becomes base → click to use → label updates). Path escapes and other projects' attachments are refused. Not checked: desktop (Tauri) build, the phone layout of the dialog, Codex failing for lack of login/quota (it surfaces the CLI's last message).
- Uncommitted; D124/D126/D127 changes are in the same tree.

## 2026-12-20 D124 Settings menu overhaul

- Two sub-agents reviewed Settings: one for structure, one for visuals. They wrote proposals, which I merged into one spec. One then rewrote the markup while the other wrote the CSS, coordinating directly. They cross-reviewed each other's work and fixed what the reviews found.
- New **Agents** tab: Queue, Starting an agent, Routing (hierarchy + models for auto-routing), Ollama, Usage limit, Idle sessions. General is now You (identity, projects folder) and Setup (Programs, Agent skill, Claude Code connections). Appearance is split into Theme, Sound, Board and Camera. MCP and About use the same cards.
- Every section is a card. Rows are label | control, with help under the control. The column is 880px wide; Keybinds stays wide. Long help is folded under "More", with no facts dropped. Status is shown as green/amber/red chips. Phone and side-panel layouts stack. New app/src/settings-ui.js holds the helpers. The CSS is one block scoped under `#settings` in style.css, and dead `.agentmodes`/`.integ` rules were removed.
- Fixes: open "More" blocks and the scroll position survive the redraws that follow opening Settings. Before, the scheduler's Edit jumped to Routing and then back to the top after about 2 s. A saved tab that's unknown or hidden falls back to General. `editHierarchy` opens Agents. README and the user-visible "Settings ›" pointers now name Agents.
- Checks: 90 JS tests and the Vite build pass; `cargo check -p hotswap-core` passes. Screenshots on a fixture covered all 6 tabs on desktop, phone (390px), the side panel and Catppuccin Latte. Driven in Chromium: projects folder Save/Default, Agents at once surviving a reload, hierarchy Defaults, More open state, the scroll fix. Not checked: the desktop (Tauri) build.
- D126 and D127 ran in parallel and also edited main.js; their changes are in the same uncommitted tree. Handoff for Review. Uncommitted.

## 2026-12-20 D126 Random colours for uncoloured cards

- Settings › Appearance › Board: "Random colours for cards you haven't coloured" (off by default, remembered in the browser). When on, a card without a colour set by the user (`shell_source` not `override`, so folder-icon colours are replaced too) gets a stable colour hashed from its id (`randomShell` in board.js, never neutral or grey). Colours you set are untouched; turning it off restores the originals.
- Hooks: `shellOf` in board.js, `Board.setRandomColors`, one checkbox and handler plus a startup call in main.js. New test app/test/randomcolor.test.js; 90 JS tests and the Vite build pass.
- Not verified: no browser run or screenshot. Rack and zone rim colours still use the stored group colour. Uncommitted.

## 2026-12-20 D127 Group shelves by date

- New header select "Group by folder / last active / created". Date modes replace the folder shelves with virtual shelves per age band (last active reuses the Active-within ranges: 24 h, 3 d, 1 w, 2 w, 1 m, 3 m, 6 m, 1 y, older; created uses week/month/3 months/6 months/year/older), each ordered newest first. Remembered in the browser; folder groups on disk are untouched, and virtual shelves never save layout or position (ids `date:*`).
- Core `Card.created` (folder birth time). New app/src/datebands.js with hooks in main.js (`boardCards`, select, save guards) and index.html. 90 JS tests (3 new), 145 core tests, Vite build pass. Driven in headless Chromium on a fixture with aged folders: bands appear in order with the right carts.
- Not done: the shelves are auto-placed in a column (Tidy not tried); mobile view ignores the mode; dragging a cart onto another date shelf does nothing useful (no date to set). Uncommitted.

## 2026-12-20 Deploy of e73da99 (side task)

- Committed the accepted C7 (3D group sizing by visible cartridges) and C8 (camera field spinner fix) front-end work plus plan notes as e73da99 after 86 JS tests and the Vite build passed.
- Published via tools/web/publish.sh as release 0.7.5+20261220005912.e73da99; auto-update switched the server's `current` symlink to it (verified). Rollback: previous release 0.7.5+20261219233251.6124c29 in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 C7 Size group storage around the activity and hidden filters

- Added Settings → Appearance → Board → 3D group sizing for racks, travel cases, console docks and arcade cabinets. Fit visible cartridges is the default. Keep full size reserves the unfiltered tier and seat capacity of groups shown on the board. The browser remembers the choice.
- Compact sizing leaves the saved shelf order intact. Reordering in a filtered tier uses its full shelf order, including filtered members.
- All 86 JS tests and the Vite build passed. The first fixture launch was blocked by the sandbox's localhost restriction. The retry reached Chromium, where the smoke test raced the restored Settings panel on reload. With the reload check fixed, Chromium verified all four model settings, preference persistence and switching the activity filter.
- Handoff for Review. Uncommitted.

## 2026-12-19 Deploy of 6124c29 (side task)

- Committed the D120 review round 2 work (broad search fallback: `search`/`score` in cardsearch.js, "More results" and any-word note in main.js, css, tests, plan notes) as 6124c29 after 85 JS tests and the Vite build passed.
- Published via tools/web/publish.sh as release 0.7.5+20261219233251.6124c29; auto-update switched the server's `current` symlink to it. Rollback: previous release 0.7.5+20261219232824.c1db89e in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 D120 Broad search (sent back)

- Search is now strict first (every word), then broad when fewer than 3 cards or entries match, or when "More results" is pressed beside the box: any word counts, a word may start or be started by a text word (racks/rack) or be one edit off (swaped/swapped), best matches first. A dim "any word" note shows while broad. Logic in app/src/cardsearch.js (`search`, `score`), which now also feeds the History list.
- 85 JS tests (new broad and fallback cases) and the Vite build pass. Not driven in a browser.
- Handoff for Review. Uncommitted.

## 2026-12-19 Deploy of c1db89e (side task)

- Committed the accepted-but-uncommitted work (D118 review returns, D119 workflow docs, D120 card search, D121 card attachments, D122 Sandbox button, D123 multi-select, C6 storage models, H18 limit guard) as c1db89e after checks passed: 145 Rust core tests (one ignored), 82 JS tests, Vite build.
- Published via tools/web/publish.sh as release 0.7.5+20261219232824.c1db89e (clean tree); auto-update switched the server's `current` symlink to it and latest.json/release.json confirm the commit.
- Rollback: switch to the previous release (0.7.5+20261219223840.5fd4210) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 D121 Attach files from the card description editor

- Finding: attachments (G10) worked only from the project window's Assets tab; the card's Description dialog (right-click › Description & agent) had no way in, so paste/drop/attach there did nothing. Now that dialog has an Attach files… button (plus From host PC… in a browser), paste and drop onto the description box, and a list of the card's files with remove. Files upload at once to that card (not on Save). New app/src/cardattach.js reusing assets.js helpers; small hooks in main.js and style.css.
- 82 JS tests and the Vite build pass. Not driven in a browser; the upload path is the Assets tab's existing one. The inline card editor (title box) and the card's history view have no attach yet.
- Handoff for Review. Uncommitted.

## 2026-12-19 D122 Sandbox button on the main board

- Added a Sandbox button to the top bar. It opens the Sandbox case; if the projects folder has none, a new `ensure_sandbox` command (core `create::ensure_sandbox`) makes `Sandbox` first. The button hides inside the sandbox (← Projects takes over) and on the phone, which already lists Sandbox under Tasks.
- 145 Rust core tests (one new), 82 JS tests, web and Vite builds pass. The endpoint was exercised on a fixture server (empty root gets `Sandbox`). The click itself was not driven in a browser, and the desktop build was not run.
- Handoff for Review. Uncommitted.

## 2026-12-19 D123 Multi-select cards in kanban columns

- Drag a box over empty column space, Ctrl/Cmd/Shift-click cards, or Ctrl+A to select several cards. A bar offers To do, Queue, Done, Delete and Clear; right-click inside the selection gives the same; dragging one selected card carries the group (count badge) to a column or the console queue. Esc or a click on empty space clears it. New module app/src/multisel.js, small hooks in main.js and style.css, tests in app/test/multisel.test.js.
- Group moves skip cards that are running, in Review, or already in the target column, and say how many. Done cards are not queued. Review is not a drop target for groups, as for single cards. Group drops land at the end of the column rather than between cards. Phase-tab drops are refused for groups.
- A first Chromium run queued the Done cards too; fixed. Verified in Chromium on a fixture: box select, Ctrl-click toggle, group drag to Done, Ctrl+A, bar Queue. 82 JS tests pass; production build passes. Rust untouched. Touch devices and the phone layout were not covered (box select ignores touch).
- Handoff for Review. Uncommitted.

## 2026-12-19 D120 History and card search

- Added a search box in the project window (Board and History tabs). Every word must match, any case. Board: cards match on id, title, note, phase, or any of their own history entries, across all phases (Decisions stay). History: entries match on time, actor, item, tried, outcome, next. Logic in app/src/cardsearch.js (tests in app/test/cardsearch.test.js); small hooks in main.js and style.css. The plan-log column is not filtered.
- 76 JS tests and the Vite build passed. Not checked in a browser or on the phone layout.
- Handoff for Review. Uncommitted.

## 2026-12-19 D119 Workflow flow charts

- Added docs/workflow.md with six Mermaid charts: card life cycle (To do, Queued, Running, Review, Done, including ask, pause and Back to To do), queue dispatch and routing, inside a run, review, squad, and project chat. Linked from the README. Built from the README, D118 and H17 notes, and the Hot Swap skill protocol.
- Mermaid syntax was not rendered here (no mermaid tooling installed, no network check made), so the charts are unverified in a viewer.
- Handoff for Review. Docs only, uncommitted.

## 2026-12-19 D118 Return a review card to To do

- Added Back to To do in desktop and phone review, plus a desktop kanban drop and menu entry. The move accepts an optional note, removes the card from the queue and review slots, and keeps the note in card history and on the To do card.
- The next start includes the full return note and previous handoffs. Card history follows a change of item ID. Existing start records no longer crowd handoffs out of the prompt.
- Fixed a regression where renumbering a card with no history created an unnecessary history file. The first browser run hit the sandbox loopback restriction. Isolated Chromium retries adjusted for the kanban animation and click suppression after a drag.
- Verified 150 Rust tests passed with one ignored, 72 JavaScript tests passed, and the web and Vite builds passed with the existing Vite chunk warning. Chromium verified the desktop drop and phone inbox action against a fixture server, including persisted notes and an empty queue. The Rust regression test verified restart context and card renumbering.
- Handoff for Review. Changes are local and undeployed. Native desktop and a live agent restart were outside verification.

## 2026-12-19 C6 Three alternate cartridge storage models

- Added Travel cases, Console docks and Arcade cabinets in Settings → Appearance → Groups. Racks remain the default. See [model notes and Chromium previews](decisions/0004-racks.md). Two agents researched and built the case and arcade. I built the dock, shared geometry, picker, physics integration and persistence.
- Midpoint review found an obscured subgroup tag and incomplete grid restoration. Added dock divider space, checked label visibility and used saved grid cells in the preliminary footprint. Final review reproduced incompatible undo poses and a rear seat lost across models. Model changes now clear board undo/redo with a Settings notice. Saved poses carry a backward-compatible seated flag. The hidden selector has its own placeholder.
- Initial Chromium launch failed in the sandbox. Retried with approval and corrected the fixture to open Appearance. The first bounds test mutated its shared half-extents, fixed by cloning them. Final checks passed with 149 Rust tests (core/web, one ignored), 72 JS tests, Vite build (chunk warning) and git diff --check.
- Chromium fixture checks passed for the selector, model swaps, cart seating, Tidy, saves, undo/redo, collision and toppling on all three models. Replayed seven seated case poses in a shallower dock, including one beyond its footprint. Used fixture data and software WebGL. No live board or native desktop run.
- Handoff for review. Changes are local and undeployed. Switching models can move overlapping groups to make room.

## 2026-12-19 H18 Limit guard after reset

- Local history showed a Claude resume 83 seconds after reset (60 seconds of grace plus polling), a missing session dropped over two hours later and a Codex reading of 0% eight seconds after reset. No current paused records or evidence of a live session stuck through a normal reset.
- The queue attributed any failed pick to the earliest hold anywhere. It now ignores expired holds and reports the last blocking window for an eligible provider. The provider pause icon clears separately from pending session recovery.
- The watchdog ignored Resume now when rechecking usage. It now respects the override and checks for missing or already working sessions before extending a pause for another window. The two-hour recovery period remains for missing sessions.
- Verified 145 core Rust tests passed, one ignored, 67 JS tests passed, Vite build passed with a chunk size warning. Used simulated reset boundaries and session states. No live reset or browser exercise.
- Handoff for review. Changes are local and undeployed.

## 2026-12-19 Deploy of 5fd4210 (side task)

- Committed the accepted D117 work (squad setup, failure visibility, discoverability; README/app/core) plus the plan updates as 5fd4210 after checks passed: 148 Rust tests, 66 JS tests, front-end build.
- Published via tools/web/publish.sh as release 0.7.5+20261219223840.5fd4210 (clean tree); auto-update switched the server's `current` symlink to it and latest.json/release.json confirm the commit.
- Rollback: switch to the previous release (0.7.5+20261219091858.c025f07) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 Deploy of c025f07 (side task)

- Committed the D116 work as c025f07 (Herd fleet totals from /fleet/status in the service status page), after checking that its indented block in models.rs compiled and reading the diff; tidy fix of the block's indentation before committing. Checks passed: 148 Rust tests, 66 JS tests, front-end build.
- The previous deploy's uncommitted PROGRESS entry (deploy of 9585794) went into the same commit; no failures or rework in this session.
- Published via tools/web/publish.sh as release 0.7.5+20261219091858.c025f07 (clean tree); auto-update switched the server's `current` symlink to it and latest.json/release.json confirm the commit.
- Rollback: switch to the previous release (0.7.5+20261219091037.9585794) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 Deploy of 9585794 (side task)

- Committed the accepted H17 work as 9585794 after checks passed: 148 Rust tests, 66 JS tests, front-end build.
- Published via tools/web/publish.sh as release 0.7.5+20261219091037.9585794 (clean tree); auto-update switched the server's `current` symlink to it and the release dir's release.json confirms the commit.
- Rollback: switch to the previous release (0.7.5+20261219083041.6abe435) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 H17 Preserve sessions waiting for usage resets

- Removed automatic reassignment on a usage pause. Unstick, declutter, and starts that need room preserve the paused session and its card. The limit watchdog still handles the reset, and the owner can explicitly reassign from the console.
- A queued start can use a paused session’s slot at the global and project caps if it uses another provider with capacity. Existing provider and model preferences still apply. A session that resumes working counts toward the caps again.
- Verification passed with 148 Rust tests, 66 JavaScript tests, and both web and frontend builds. The Node test-count command first used an unsupported option, then passed with the experimental option supported by the installed version. The regression tests used simulated pauses and usage readings.
- Handoff for Review. Live provider reset behavior and the installed server were outside this verification.

## 2026-12-19 Deploy of 6abe435 (side task)

- Committed the accepted G15 + G16 + G17 work as 6abe435 after checks passed: core + web Rust tests, 68 JS tests, front-end build.
- Published via tools/web/publish.sh as release 0.7.5+20261219083041.6abe435 (clean tree); auto-update switched the server's `current` symlink to it (latest.json points at the same release).
- Rollback: switch to the previous release (0.7.5+20261219080812.1d2e3aa) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 G17 Faster kanban status updates

- The open kanban checked the plan on the 20-second board refresh. It now checks every four seconds and checks when the console picks up a handoff for the selected project. The conditional detail request skips history and Git blame when plan records are unchanged. Background reads defer during editing and dragging, and an older response cannot overwrite a newer one.
- Rust tests, all 68 JS tests, and the frontend and web builds passed. The sandbox blocked the first loopback attempt. In the isolated browser run with loopback access, a CLI handoff appeared in both views within 191 ms and an external status edit appeared in 4.3 seconds. An unchanged plan returned no detail payload, and a focused draft survived a status change until editing ended.
- Handoff for Review. The browser fixture covered the open kanban. The desktop runtime and installed server were outside the verification.

## 2026-12-19 G15 Delete phases

- Added Delete phase to the phase menu and Archived view. The confirmation defaults to keeping plan cards and owner to-dos. It moves them to the next phase in the same file, the previous one if needed, or a new Backlog phase if there is no destination. Kept cards retain their IDs, statuses, and nested notes. Deleting the cards requires choosing that option and confirming. The server checks for changes to the card list and protects cards still in the console.
- Rust tests passed (142 core unit tests, one fixture test, and four web tests, with one pre-existing ignored core test). All 68 JS tests passed and both builds succeeded. The first browser fixture attempt was blocked by the sandbox's loopback restriction. The fixture passed with loopback access, including Cancel, keep, delete, stale confirmation, archived phase deletion, and Backlog creation.
- Handoff for Review. Verified on the web fixture. Desktop runtime and the installed server were outside this verification.

## 2026-12-19 Deploy of 1d2e3aa (side task)

- Committed C5 + H16 as 1d2e3aa after checks passed: core + web Rust tests, 68 JS tests, front-end build.
- Published via tools/web/publish.sh as release 0.7.5+20261219080812.1d2e3aa; auto-update switched the server's `current` symlink to it (latest.json points at the same release).
- Rollback: switch to the previous release (0.7.5+20261219075819.2d44c86) in Settings › About › Server.

## 2026-12-19 C5 Empty groups drag and tidy

- Floor-area mode: an empty group's area (it is drawn at its own `card.pos`) had no carts to grab, so a press only selected it, and `tidyLayout` never placed it, so Tidy left it where it was, over other groups. Now a press-drag on an empty group's area or tab moves `card.pos` (saved through `onMoved` like a rack's spot; a click still selects). `tidyLayout` gives empty groups a block of their own (`lay.empty`: key → centre), packed with the rest, and `Board.tidy` writes those to `card.pos` and saves them.
- Test: `groups.test.js` (empty groups get distinct spots clear of carts). JS 67 pass, front end builds. Not checked in a browser (no WebGL screenshot run), so the drag feel and the saved position through the server are untested. Rack mode already handled empty racks via its own blocks. Not committed.

## 2026-12-19 Deploy of 2d44c86 (side task)

- Committed the accepted H14+H15 work as 2d44c86 after checks passed: core + web Rust tests, 66 JS tests, front-end build.
- Published via tools/web/publish.sh as release 0.7.5+20261219075819.2d44c86; the server's `current` symlink and latest.json point at it (auto-update verified).
- Rollback: switch to the previous release (0.7.5+20261219074145.9fcd92b) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 H15 Ollama permissions for Commit all and Deploy

- The built-in Ollama runner was receiving Default mode from the project buttons when no mode was saved. These workflows now select Auto in that case and tell the model to use `run_command` for the authorized steps, from inspection through verification and handoff. Auto still asks for commands such as `git push`. The copied Deploy skill now links to the copied Commit all skill.
- Rust and frontend tests and builds passed. The sandbox blocked loopback sockets on the first attempt. The isolated fixture then passed with loopback access and a mock Ollama server. Both workflows made real commits in temporary repos, the deploy ran and verified its fixture script, and a generic side task and a `git push` call still prompted for approval.
- Handoff for Review. The installed server and live model were not exercised.

## 2026-12-19 H14 Deploy cards close after handoff

- The Deploy button stopped tracking idle panes after launch grace, but the Running column then showed the same pane as a generic agent card. The board now remembers finished deploy sessions and leaves their terminals accessible from the Terminal tab.
- Side runs have a unique item ID that `log` and `ask` use by default. The board closes a tracked Deploy on its own handoff, keeps an idle deploy with an unanswered question available, and falls back to session status if no handoff arrives. The deploy skill posts a single final handoff after the commit and deploy steps.
- Verified the Rust and JS suites, the web and frontend builds, and an isolated CLI fixture where a deploy question and handoff left a parallel plan card running. A live Ollama deploy and browser interaction were not exercised. Handoff for Review.

## 2026-12-19 Deploy of 9fcd92b (side task)

- Committed the accepted H10 work as 9fcd92b after checks passed: production build, core 141 + web 5 Rust tests, JS tests all pass.
- Published via tools/web/publish.sh as release 0.7.5+20261219074145.9fcd92b; the server's `current` symlink and latest.json point at it (auto-update verified).
- Rollback: switch to the previous release (0.7.5+20261219070230.e762cd6) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 H10 Idle sessions take the next matching queued task

- `core/src/warm.rs` (new): a routed start (`start_run`) first looks for a finished, idle Hot Swap session of the project launched with the same agent, permission mode and model (`State.launches`, recorded at each cold start; squad leads excluded) whose context is under 100k tokens (and 40% of a reported window). It types the task in with a short "previous task is done, re-read files" preface and renames the tmux window. Sessions whose card waits in review are taken only when nothing else fits; panes someone is looking at, paused ones, and sessions idle 50+ min are skipped. A failed hand-over retries the card, not the model. The board sends `warm` with the route; if the session it saw can't take the task, the start is retried instead of going cold beside the agent's other work.
- Context size: `Session.context`/`context_window` from the newest Claude `message.usage` or Codex `token_count`.
- Board: `get_sessions` marks `Session.warm`; `route()` lets the warm agent/model compete beside the tier's first choice (warm -10 replaces affinity -5), and checks its occupancy like a pinned model; `chooseNext` breaks ties toward warm; the queue line says "idle session ready". One limit-guard/usage read per poll (shared with fail-over).
- Close-out (H9): declutter keeps a finished session up to the 1 h review hold only if it has a launch record for a project with queued tasks and room in its context; at the agent limit `make_room` still frees places (the old at-limit reuse search is gone: warm pick covers it, with the budget).
- Adversarial review (3 subagents, then a re-check) found and fixed: a warm pick falling through to a cold start that the occupancy rule would have held; warm model pushing out the best one on expert tasks; warm ignored while the provider was busy elsewhere; a stale send-back typing into a reused session (`decide_run` now checks the session is still in the run's pane and no other card owns it); Undo accept bringing back a reused pane; launch-record pruning on partial session lists; declutter/pick race at the review hold; typing into a watched pane.
- Known limits: a sent-back card whose session took another task docks in the active slot for Start again (as after the 1 h close before). The reused Claude session keeps its first name. Unknown context counts as small. Not tried with live agents; fixture server answers `get_sessions` with context filled in.
- Tests: core 141 + web 5 Rust, JS 63 pass; front end builds. Not committed.

## 2026-12-19 Deploy of e762cd6 (side task)

- Committed the accepted H11+H12+H13 work as e762cd6 after checks passed: production build, core 137 + web 5 Rust tests, JS 60 pass.
- Published via tools/web/publish.sh as release 0.7.5+20261219070230.e762cd6; auto-update verified (the server's `current` symlink and latest.json point at it).
- Rollback: switch to the previous release (0.7.5+20261219065357.ca0c11c) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 H13 Ollama auto permissions for commit and deploy

- Nothing new was needed: Settings › "Ollama starts with" › **auto** (`agent_modes.ollama = auto`, passed as `hotswap agent --mode auto`) already runs commit and deploy commands unasked. Auto only asks for `risky()` commands: `git push`, `systemctl`, `rm -rf`, `kill`, `sudo`, `npm/cargo publish`, `| sh`. Default mode asks for every non-read-only command, `git commit` included, which is why it kept stopping. "full access" never asks.
- Added to `approvals_follow_mode` (local_agent.rs): `git add && git commit`, `tools/web/publish.sh`, build + test, and a deploy script need no approval in Auto. Test passes.
- Limits: a deploy that pushes (`git push`) or restarts a service still asks in Auto, on purpose; answer "always" at that prompt to stop asking for the rest of the session, or use full access. Applies to runs started after the setting changes. Not checked with a live Ollama run. Not committed.

## 2026-12-19 H12 Few cards reaching Decisions / Review

- Causes found by reading (not reproduced live): (1) the board only put a `hotswap ask` in Decisions when its item matched a card by exact `source#id`; a short id (`--item H12`), or no item with several runs going, matched nothing and showed only in the Waiting-on-you panel. (2) `hotswap log --item X` moved a card to Review only when X matched a run still in the queue; a run already closed out (idle close-out, H9) or a short id left the card in Running, so nothing reached Review.
- Fixes: `core/src/cli.rs` `full_key` resolves `--item` (short or full) against the plan for `ask` and `log`; `to_review` also moves a resolved item whose run left the queue, but only if the plan still has it running. `main.js`: asks matching no card get their own card in Decisions (`strayQs`).
- Tests: core 137, JS 60 pass. No new test for the CLI path; not checked in a browser or with a live agent. Not committed.

## 2026-12-19 H11 Deploy after complete, per card

- `ItemPref.deploy_after` (core/store.rs, saved by `set_item_pref`): right-click a card › Description & agent has a "Deploy after complete" box (shown for own projects with the Deploy button on in Project settings).
- `main.js`: `launchSkill` (the Commit all/Deploy start, pulled out of the button handler) and `deployAfterAccept`: when the card is accepted (console review, item review, squad ticket accepted with Done ticked) the mark is cleared, then the project's Deploy starts unless one is already running. It runs from the open board, like the Deploy button.
- Tests: core 137 + web 5 + JS 60 pass, web and front end build. Not checked in a browser or against a live accept.
- Handoff for Review. Not committed.

## 2026-12-19 Deploy of ca0c11c (side task)

- Committed the accepted H9+D114 work as ca0c11c after checks passed: production build, core 137 + web 5 Rust tests, JS 60 pass.
- Published via tools/web/publish.sh as release 0.7.5+20261219065357.ca0c11c; the server's `current` symlink and latest.json point at it (auto-update verified).
- Rollback: switch to the previous release (0.7.5+20261219062606.2d64635) in Settings › About › Server. This log entry is uncommitted.

## 2026-12-19 D114 Tab in the new-card box opens the description/model dialog

- `main.js`: in the add-card title box, Tab (with a non-empty title) saves the card, then opens its Description & agent dialog (`editItemPref`). An empty title keeps normal Tab; Enter and Escape are unchanged.
- Tests: JS 60 pass, front end builds. Not checked in a browser.
- Handoff for Review. Not committed.

## 2026-12-19 H9 Finished sessions close out again

- Cause of the idle Codex sessions: the periodic close (D68, on here) only closes Hot Swap's own sessions, recognised by a name starting "Hot Swap"/"[Hot Swap]". Codex retitles its threads ("Consolidate D112 service status bars"), so none matched and they sat as "idle (no unfinished card, left alone)" for good. `Session.opening` (new) carries the Codex thread's preview (its first prompt); `unstick::ours` checks it too.
- Agent limit: idle sessions count toward a project's limit, so a start (scheduled or not) at the limit now first closes Hot Swap's own handed-off idle sessions in that project (`unstick::make_room`, longest idle first, review hold skipped, never one with an open card, waiting message, running subagents, someone looking at it, or idle under 60 s) before refusing. A scheduled start still reuses a compatible finished session first.
- Unstick report: a handed-off session held for review now says so instead of "left alone".
- The Claude finished sessions seen on the card were inside their 10 min / 1 h holds; no bug found there.
- Tests: new core test (retitled Codex run closes; review hold; make_room's picks); core 137 + web 5 + JS 60 pass, web builds. Dry run on the live Codex sessions (read-only, nothing closed): all six now plan an automatic close. Not checked: an actual close on the live server (needs a release) or a start at the limit. Not committed.

## 2026-12-19 Deploy of H7+H8 (side task)

- Committed the uncommitted H7+H8 work (model shown on the unstick screen; long usage-reset pauses reported instead of held open) after checks passed: production build, core 136 + web 5 Rust tests, JS tests all pass.
- Published via tools/web/publish.sh as release 0.7.5+20261219062606.2d64635. Auto-update is on; the server's `current` symlink and latest.json now point at the new release, which is the project's own verification path.
- Rollback: switch to the previous release in Settings › About › Server.

## 2026-12-19 H7 Show the active model on the unstick screen

- `Session.model` (new) is filled from the newest `message.model` in a Claude transcript (`<synthetic>` ignored), the latest `turn_context` model in a Codex rollout, and the state file's model for Hot Swap's Ollama agent. `unstick::Finding` carries `agent` and `model`; Settings › General › Unstick shows them as a tag after the project.
- Tests: new core tests for the transcript model and the finding; core 136, JS 60 pass; web and front end build. Not checked on a live board. A fresh session with no reply yet shows the agent only.
- Handoff for Review. Not committed (the tree also holds the uncommitted H8 work).

## 2026-12-19 H8 Don't hold sessions open for a long usage reset

- Router (`router.js` `pressure`): a provider within 2 points of the guard's cap (0.5 for the weekly window) is skipped for new starts, so a run isn't started only to be paused at once and held for the window.
- Unstick (`unstick.rs`): `assess` now gets each paused session's reset time; one paused for a reset more than 3 h away (a weekly window) is reported as stuck with an owner todo to move its card to another provider, instead of "ok, resumes after the reset". Short pauses are unchanged. Panes are never closed (the watchdog resumes by typing into them).
- Tests: new router and unstick tests; JS 61, core 134 pass; web builds. Not checked on a live board. The existing failover (D80) still handles only the active slot. Not committed.
- Handoff for Review.

## 2026-12-19 Deploy of cb244c2 (side task)

- Committed the accepted but uncommitted work (C4, D113, G2, G13, H4, H5, H6) as cb244c2 on web-server after checks passed: production build, 133 core + 5 web Rust tests, 59 JS tests.
- Published via tools/web/publish.sh as release 0.7.5+20261219055502.cb244c2. Auto-update is on; the server's `current` symlink and latest.json point at the new release, which is the project's own verification path.
- Rollback: switch to the previous release in Settings › About › Server.

## 2026-12-19 H6 Send-to only reaches truly idle agents

- Already enforced before this run: `idleHere` (UI) and the backend `idle_for_card` / `deliver_checked` refuse any session that is working, waiting on you, has running or stalled subagents, owns an unfinished card, is limit-paused or has undelivered messages. The server rechecks at send time, so a stale click can't land on a busy agent.
- New: with two or more truly idle agents in the project, the active slot shows a picker for which one gets the card, plus "close the other idle" which closes their tmux panes after the card was delivered (keeps the project within its agent limit). `main.js` `idleAll`; `idleHere` is its first entry; the redraw signature covers all idle agents.
- JS suite and front end build pass. Not checked in a browser or with live panes; the close path uses the existing `capturePane` identity + `closePane` check, and failure only toasts.
- Handoff for Review.

## 2026-12-19 H5 Exclude models from automatic task routing

- Settings › General › Models for automatic routing lists models by provider. Unchecking a model excludes it from automatic queue picks, estimates, and limit-triggered reassignment. A model selected explicitly under a card's Description & agent is eligible for that card.
- The web and desktop backends store exclusions separately from other settings writes, so a stale tab saving its camera or theme preserves the exclusions. The launch handler rechecks model eligibility before starting a queued task or switching providers.
- JavaScript and Rust suites and the production build passed. A loopback fixture checked older settings, persistence, stale saves, and re-enabling a model. Chromium checked changing the queue preview, reloading, and saving an excluded model as a card override. The browser fixture initially needed a complete project log and a selector scoped to the kanban.
- Handoff for Review. Native Tauri and live agent launches were outside verification.

## 2026-12-19 D113 Diagnose Ollama 502 despite a successful Settings test

- Earlier diagnostics recorded 12 models from Herd’s catalog (HTTP 200) while Codex generation at `/v1/responses` returned HTTP 502 with “All connection attempts failed.” The old Settings test treated catalog availability as success. The available logs identify an upstream generation failure, with no record of the specific worker or connection failure.
- Settings now checks the catalog and sends a short generation request through the configured runner’s API. It reports the model, route, and HTTP error separately from the catalog result. Commit all and Deploy use the matching runner’s generation route for readiness. The periodic service check stays catalog-only.
- Rust core and web tests, the JavaScript suite, and the production build passed. A loopback fixture verified HTTP 200 catalogs alongside generation 502s, recovery on all three runner APIs, and empty catalogs. Chromium verified the warning, recovery, an unsaved host, and Settings redraws. Loopback and Chromium needed execution outside the shell sandbox.
- A direct check initially hit the shell sandbox’s DNS restriction. Outside the sandbox, the configured Herd returned HTTP 200 for its 12-model catalog and short generations through both `/api/chat` and `/v1/responses`. Native Tauri compilation stopped at the missing dbus-1 development files.
- Handoff for Review.

## 2026-12-19 G2 Refresh documentation and in-app wording

- Updated the README for phone card actions, the interactive terminal, service bars, standalone Ollama, card identity, and parallel handoffs. Corrected the plan template's description of what the board writes, updated the build and release guidance, and added the existing `--item` option to CLI help for questions.
- Updated the welcome tour, dependency notice, and Settings About to match the current agent and terminal behavior. Matched the source installer’s Node version check to Vite’s supported range.
- The JavaScript and Rust core/web suites, production build, shell syntax check, Node version boundary checks, local Markdown link check, and mocked Chromium walkthrough passed. An initial edit script hit a quoting error before making changes and was rerun successfully. A fresh native installation and a live provider run were outside this pass.
- Handoff for Review.

## 2026-12-19 G13 Restore Sandbox access on the phone

- The upstream Sandbox is discovered from a top-level folder named `Sandbox` under the projects root, with case-insensitive matching. The 3D board still opens its case. The phone now has a Sandbox entry under Tasks → Projects. Its experiment list has a New experiment action that reuses the existing form and writes into the selected case. The README explains how to find or set up the Sandbox.
- The production build, JavaScript suite, and Rust sandbox scan and project creation tests passed. Chromium checked keyboard entry and return on the 3D board, opening an existing experiment by touch, an empty case, and creating an on-disk experiment and starter plan in the selected case. It also checked that the main Tasks plus button still targets the projects root. The isolated loopback fixture ran outside the shell sandbox.
- Handoff for Review. The checks used desktop and mobile emulation in Chromium.

## 2026-12-19 H4 Keep agent-limit deferrals in the Scheduler

- Auto-start now shows one toast per project while a project agent-limit deferral persists. The Scheduler keeps the reason visible during retry cooldowns. A successful start or removal of the project's remaining queued work clears the deferral.
- The production build and all 13 JavaScript test files passed. Before the fix, Chromium reproduced the Scheduler losing the reason after the toast. After the fix, mocked route calls verified repeated failures, a persistent reason, one toast, queue removal, successful retry, and a fresh toast after requeue.
- Handoff for Review. The browser check used mocked starts and launched no live agents.

## 2026-12-19 C4 Racks topple during Tidy

- Reproduced two racks crossing during Tidy in Chromium. The drag collision solver knocked one over, spilled cartridges, and changed the packed layout.
- Tidy now puts racks and their seated cartridges directly in their packed positions. Loose members still fly into their slots. Undo and Redo restore rack positions without running a collision path, while manually dragged racks still transmit impacts and can topple. Rebuilding a rack removes the old model from the scene before replacing it.
- The production build and all JavaScript test files passed. The Chromium fixture verified crossed paths, upright and disjoint racks, reseated cartridges, saved positions and orientation, one model per rack, Undo and Redo, and manual toppling. The browser used mocked save APIs. The native Tauri webview was outside verification.
- Handoff for Review.

## 2026-12-19 Deploy of be611dc (side task)

- Committed the accepted but uncommitted work (D66, D81, D93, F2, plus new plan items C4/D113/G13/G14/H4) as be611dc on web-server. Checks first: production build, 133 core tests, 57 JS tests all passed.
- Published via tools/web/publish.sh as release 0.7.5+20261219045818.be611dc. Auto-update is on; the running server's `current` symlink points at the new release, which is the project's own verification path.
- Handoff for Review. Rollback: switch to the previous release in Settings › About › Server.

## 2026-12-18 F2 Add and edit cards in the mobile view

- The project screen has an Add card form that defaults to the active phase and offers a phase picker for plans with multiple destinations. Adding to another phase shows all phases so the new card is visible. For projects that need a plan, the screen points to setup in the full board.
- Edit card opens a dedicated touch-friendly sheet with labeled text, Save, and Cancel. Saving preserves card status and refreshes matching console references. Repeated submissions are guarded, and a stale phase save refreshes the plan while preserving the draft.
- The production build and JavaScript and Rust suites passed. Mobile Chromium used the web server with temporary on-disk plans to verify keyboard and touch submission, active and empty phases, edit and cancel on open and completed cards, flat checklist cards, stale-write retry, duplicate-submit protection, creator attribution, and read-only projects.
- The browser fixture first exposed a race between initial detail reads. The phone screen now waits for the project fetch and applies the latest response. The fixture also caught ambiguous field labels, fixed before the final run. Physical phones and Safari were outside verification.
- Handoff for Review.

## 2026-12-18 D93 Old projects gather dust

- Cartridges gradually gather dust and grime based on recorded project activity, with a Git commit date or folder modification time as fallbacks. Busy projects appear clean. The shell, grip, and label use one shared shader texture with no extra draw calls. The board checks dust levels every 30 seconds and redraws when visible levels change.
- Two quick back-and-forth reversals while holding a cartridge shake off most loose dust. It returns over 15 minutes, or immediately on Tidy. Grime stays during a shake.
- The production build, all 13 JavaScript test files, and the Rust core and web suites passed. Chromium checked rendered pixels on the desk, aging and fallbacks, a normal drag, a shake, timed recovery, keyboard Tidy, fresh activity, and miniature rendering. The loopback fixture verified the folder modification timestamp in the board API.
- The shell sandbox blocked the initial Chromium launch. Chromium and the loopback fixture passed outside it. The native Tauri webview and hardware GPU performance were outside verification.
- Handoff for Review.

## 2026-12-18 D81 Allow installation as a PWA

- The web app has a standalone manifest, Hot Swap launcher icons, and an Apple touch icon. It launches at the board URL and needs a connection to the server. The README covers installation over HTTPS. The web server serves the three install assets without a sign-in cookie so browsers can fetch them independently.
- The production build, all 13 JavaScript test files, and the Rust core and web test suites passed. A sign-in-enabled loopback fixture checked manifest and icon responses, signed-out redirects, and continued protection of board requests. Chromium reported no installability errors, installed the app, and launched it in standalone mode with signed-in board access and a return to sign-in after clearing the cookie.
- The loopback fixture needed to run outside the shell sandbox. Chromium's DevTools install initially opened in browser mode. Setting its app-window preference exercised the standalone launch. Safari and physical mobile devices were outside verification.
- Handoff for Review.

## 2026-12-18 D66 Add multi-user support

- Settings → General → Card identity saves a creator name, optional GitHub username, and optional GitHub commit email in each browser profile or device. Desktop and phone tag new cards, and Card attribution can update existing cards or show their co-author trailer. Attribution lives in Hot Swap data and follows card moves and ID changes. Everyone shares the board and host Git credentials.
- Card run prompts include the co-author trailer for authorized commits. Accept adds it to the plan status commit when there is one. Console revisions reject stale saves and reload the queue so one browser cannot silently overwrite another’s work.
- Rust core and web tests, all 13 JavaScript test files, and the production build passed. The loopback fixture checked simultaneous creates, retry after a stale phase count, stale console and attribution saves, phase moves, deletion, restart persistence, and the exact trailer in a local Git commit. Headless Chromium checked desktop and phone identities in separate profiles, card creation, trailer editing, and reload persistence with mocked APIs.
- npm has no test script, so the suite ran through Node’s test runner. The loopback fixture and Chromium required running outside the shell sandbox. Native Tauri compilation stopped at the missing dbus-1 development library. GitHub publishing and live agent commits were outside verification.
- Handoff for Review.

## 2026-12-18 D112 Consolidate service status bars

- Desktop and phone show one bar each for Claude, Codex, and Ollama or Ollama Herd. Cloud bars combine current activity and five-hour usage. Details retain weekly usage, resets, usage pace, and the limit guard. Desktop keeps the shortcut to blocked sessions.
- The Ollama bar checks the saved endpoint at startup, after host changes, and every 30 seconds while visible. It checks the model catalog and reads the version to identify Herd. Activity comes from Hot Swap sessions, including Ollama runs using Claude Code or Codex.
- All 13 JavaScript test files, the production build, and Rust core and web tests passed. The loopback HTTP fixture covered Herd identification, an empty and malformed catalog, an offline endpoint, and the full Settings diagnostic. Chromium verified desktop and phone activity, weekly details, the wait shortcut, host changes in both directions, and the 850 px desktop toolbar.
- Chromium required running outside the shell sandbox. Browser checks caught a missing phone badge count and toolbar overflow, both fixed and verified on rerun. The fixture set the host and clicked Save in one browser action because the Settings panel fetches data and redraws on open. Native Tauri compilation stopped at the missing dbus-1 development library. Live provider sessions and inference were outside these checks.
- Handoff for Review.

## 2026-12-18 G12 Use the interactive terminal by default

- The desktop Terminal tab and fullscreen viewer open the existing xterm.js terminal with input enabled. The phone keeps Chat and a single Terminal tab, with the terminal input bar available in fullscreen. Closing a pane still checks its identity and asks for confirmation.
- All 13 JavaScript test files and the production build passed. Chromium with mocked APIs and terminal streams verified typing, folding and reopening, fullscreen focus and dismissal, cancel and confirm close, the phone input bar, and returning to Chat.
- The browser harness needed to run outside the shell sandbox and required fixture data matching the project detail API. Testing also exposed that the phone input bar covered the agent menu. The final run verified the menu and fullscreen input after the fix.
- Handoff for Review. Verification covered browser UI and transport calls. Live tmux and the Tauri webview were outside the test.

## 2026-12-18 D76 Show the autorouter's agent and model in the queue

- Desktop and phone queues display the scheduler's current agent and model on their own line. The desktop keeps the wait reason visible and the pick follows the card when the queue is reordered. The scheduler previews picks while a task is docked for manual start.
- Tests passed for all 13 JavaScript test files, the production build, and headless Chromium with mocked APIs. Chromium checked desktop reordering, model changes in both layouts, disabling auto-route, and zero launches while a task is docked.
- The browser harness first needed an installed Chromium executable, permission to run outside the shell sandbox, and a mock dependency response that dismissed the startup prompt. The live refresh check also exposed a missing phone redraw trigger, which the final run verified after the fix.
- Handoff for Review. Live agent launches and the Tauri webview were outside the browser check.

## 2026-12-18 G10 Attachments for cards

- New `core/src/attach.rs`: files kept in Hot Swap's data dir (`attachments/<project>/<id>-<name>`, never the repo), indexed by an append-only `attachments.jsonl` (same shape as links.jsonl). Per card (item key) or the whole project; add / list / move / remove, rename follows a card's new id (`follow_id`), 40 MB cap, names sanitised. `preview` = the thumbnail: an image as a data URL (≤ 6 MB), a text file's first 600 chars, else none. `prompt_block` lists the card's and the project's files with absolute paths; `start` adds it to the run's detail next to the earlier-work and linked-card blocks, so an agent knows where they are.
- Commands (commands.rs, main.rs `generate_handler!`): `attachments`, `attach_upload` (raw body, project/card/name in percent-encoded headers, like `save_pasted_image`), `attach_from_host` (path on the server's disk), `browse_files` (new `browse::list_files`), `attachment_preview`, `attachment_move`, `attachment_remove`.
- UI: new Assets tab in the kanban window (`app/src/assets.js`, small hook in `main.js`, CSS at the end of `style.css`, `nav.js` remembers the tab). Attach to the project or any card from a select; four ways in: Choose files (client), From host PC (browser only: a file picker over the server's disk), paste (images or copied files, not into a text field), drag and drop onto the tab. Tiles grouped by card with thumbnail, size, Path (copies the host path), Move…, ✕ (click twice).
- Tests: core 132 (7 new in `attach`), web 5, JS 57 (3 new + a nav assertion), front end builds. Headless Chromium on a fixture server: choose-files, synthetic paste, synthetic drop and the host picker each attached a file and showed its thumbnail (image, text snippet, BIN badge); screenshot checked. Item-scoped upload with a percent-encoded name, move and remove (second remove errors) via the HTTP API.
- Not checked: the Tauri desktop build (no webkit here; its `attach_upload` mirrors `save_pasted_image`), a real clipboard/OS drag (events were synthesised), the phone UI (no Assets there), whether an agent actually reads the paths in a live run (prompt block is unit-tested only), cards of a project with a plan in the UI (the fixture project had no checklist, so the "attach to card" select was only exercised by API).
- Handoff: ready for Review.

## 2026-12-18 G9 Edit or delete "For you" to-dos like other cards

- `core/src/owner.rs`: `set_title` (same 1–1024 byte plain-text rule as `todo add`) and `remove`; commands `set_owner_title` and `remove_owner_todo` (commands.rs, main.rs `generate_handler!`), `api.setOwnerTitle` and `api.removeOwnerTodo`.
- `main.js`: double-click a For-you row to edit it inline (Enter saves, Esc cancels, blur saves), or right-click for Edit text / Delete to-do (click again to confirm, same as cards). Read-only for external projects.
- Tests: new core test `owner_todos_can_be_renamed_and_removed` passes, web server and front end build. Not driven in a browser; the phone UI (`phone.js`) has no edit/delete yet.
- Handoff: ready for Review.

## 2026-12-18 G11 Smooth refreshes; scheduler note in the queue stays; constant row height

- Cause (queue note): the scheduler wrote its "waiting · plan: …" line straight into the queue's `.route` element, so any `renderConsole` redraw wiped it until the next full queue check, and every early return of `dispatchQueue` (paused, empty, docked) left it blank.
- Fix (`main.js`, `style.css`): notes are remembered per item in `queueHints` and painted after every queue redraw (`paintHint`); they change only when the scheduler computes a new one. `.route` is always one line (min-height, ellipsis, full text in the tooltip) so rows keep their height.
- Cause (interruptions): background redraws (session poll → kanban, questions list, console redraw on a changed queue/run, quiet detail reload, board refresh) only checked some of `drag`/`editing`. New `uiBusy()` (drag in progress or a text field focused) gates all of them; a skipped console redraw sets `state.consoleStale` and runs when idle, and a `focusout` triggers a prompt poll.
- Tests: JS suite run, front end builds. Not driven in a browser: typing/drag during live refreshes and the one-line row look are unverified.
- Handoff: ready for Review.

## 2026-12-18 D107 Clicking a user to-do just makes it disappear

- Cause: `ownerRows` wrapped the whole row in a `<label>`, so a click on the title ticked the box and the to-do jumped to the Done column, which read as disappearing. Not reproduced in a browser; this is from reading the code.
- Fix (`main.js`, `style.css`): the row is a `div`, so only the checkbox ticks (with a tooltip saying what it does); ticking or unticking toasts where the to-do went.
- Tests: JS suite run, front end builds. Not driven in a browser.
- Handoff: ready for Review.


## 2026-12-18 D106 Remember the page across a refresh; mouse back/forward act inside Hot Swap

- New `app/src/nav.js` (pure: `clean`, `same`, `mouseStep`) and a navigation block in `main.js`. The "page" = sandbox, selected card, kanban window open + its tab, Settings open + its tab. `notePage()` (called from select, open/close modal, `renderModal`, `renderSettings`, open/close Settings, `openSandbox`) pushes a history entry when the page changed and saves it to localStorage `hotswap.page`. At startup, after the board loads, `showPage()` restores it (a card that no longer exists falls back to the board). `popstate` calls `showPage` without recording.
- Mouse buttons 3/4: `mousedown`/`auxclick` are `preventDefault`ed (so the webview doesn't navigate away) and `mouseup` does `history.go(∓1)`.
- Tests: JS 54 (3 new in `app/test/nav.test.js`), front end builds. Headless Chromium on a fixture server: Settings › About survived a reload; back/forward walked About → General → closed → General; a synthetic button-3 mouseup stepped back.
- Not checked: a real mouse's side buttons, the Tauri desktop webview (it may also need its own back-navigation disabled), restoring a card plus open kanban window in a browser (only Settings was driven), camera position is not remembered.
- Handoff: ready for Review.

## 2026-12-18 D75 MCP servers: one Settings page for every provider, on/off per project

- New `core/src/mcp.rs`: reads Claude Code's user-scope servers (`~/.claude.json`, or `$CLAUDE_CONFIG_DIR`) and Codex's (`codex mcp list --json`) into one provider-neutral list. **Add** copies a server across through the provider's own CLI (`claude mcp add-json -s user` / `codex mcp add`), translating the differences: Claude's `Authorization: Bearer ${VAR}` header ⇄ Codex's `bearer_token_env_var`, Codex's pass-through `env_vars` → `${NAME}` for Claude. What can't be carried is refused with the reason shown (SSE servers, other headers, `${VAR}` env or a working folder going to Codex). Remove per provider. Env and header values never reach the page, only their names.
- Sign-in: **Check sign-in** runs `claude mcp list` (connected / needs sign-in / failed / not checked, plus claude.ai connectors and plugin servers); Codex's auth comes from its JSON (`bearer`, `oauth`, `not_logged_in`). **Sign in** opens `claude mcp login --no-browser NAME` / `codex mcp login NAME` in a pane of Hot Swap's tmux session, shown in the pane viewer (open the link, paste the redirect back with Enable typing).
- Per project: Project settings dialog › "MCP servers for runs here" (user servers of both providers plus the repo's `.mcp.json`), saved on each tick. Off = Hot Swap's `<data>/mcp-projects.json` and Claude's own `disabledMcpServers` / `disabledMcpjsonServers` under the project in `~/.claude.json` (the key `/mcp` writes; one-time backup `.claude.json.hotswap-bak`), so Claude honours it in your own sessions too; servers you turned off with `/mcp` show as off. Codex has no per-project setting, so `start()` adds `-c mcp_servers.NAME.enabled=false` to Codex runs (only names Codex has). Ollama's own loop has no MCP client (said on the page).
- UI: `app/src/mcp.js` (Settings › MCP tab, project dialog section), commands `mcp_overview`, `mcp_copy`, `mcp_remove`, `mcp_login`, `mcp_project`, `mcp_set_project`.
- Tests: core 124 (4 new: `claude mcp list` parsing, translation both ways, Codex overrides, per-project lists), web 5, JS 51 (3 new), front end builds. Live on a fixture server with sandboxed `CLAUDE_CONFIG_DIR`/`CODEX_HOME`: copies both ways landed in each config, SSE refused with its reason, health check statuses shown (screenshot), project toggle made `claude mcp list` there say "Disabled for this project", `codex_launch_args` gave `-c mcp_servers.api.enabled=false` and Codex reads it as off, sign-in pane printed Cloudflare's OAuth URL (private tmux socket).
- Slip: the first sign-in test reached the real tmux server (my shell's `$TMUX` beat `TMUX_TMPDIR`) and made a `mcp-login cf` window in the `hotswap` session; it only printed "No MCP server named cf"; I killed that pane (%274). Retested with `TMUX` unset.
- Not checked: the project dialog section in a browser (only rendered by the unit-tested HTML), a full OAuth round trip, a Codex run actually started with the overrides, a running Claude rewriting `~/.claude.json` over the off list, squad Codex workers (they don't get the overrides: their worktree is another folder). Codex marks `-c` deprecated but honours it.
- Handoff: ready for Review.

## 2026-12-18 G5 Closing a run's pane frees the run and flags the card

- Cause: Close pane did kill the tmux pane, but nothing touched the run record or the card's `(doing)` line, so the card stayed in Running until the orphan check noticed.
- `pane.js`: `onPaneClosed` hook, called by `confirmPaneClose` after every confirmed close (card shell view, pane viewer, Settings). `main.js` `releaseClosedRun`: if the pane was a run's (no squad) and it had logged no handoff, drops the run from the console slot/also list, sets the card `(blocked: agent pane closed before a handoff)` (shows the red blocked tag), and toasts. A run with a handoff stays for review. A failure in this bookkeeping is logged, not thrown.
- Chose Blocked rather than To do so the card is flagged as needing attention and the scheduler doesn't silently restart it.
- Tests: JS 37, front end builds. Not run in a browser against a real tmux pane.
- Handoff: ready for Review.

## 2026-12-18 G7 Ollama runs without Codex: Hot Swap's own agent loop

- Cause: Ollama runs were always driven by Codex (`codex --oss`) when installed, else Claude Code, so local models stopped when those programs were missing, signed out or rate limited; the scheduler also counted Ollama as available only if Codex or Claude was installed.
- New `core/src/local_agent.rs`, run as `hotswap agent --model M [--host H] [--mode default|auto|full] [--name N] PROMPT` (cli.rs hook): streams Ollama `/api/chat` through curl with tools read_file, write_file, edit_file, list_files, search, run_command (own process group, timeout, output clipped). Prints the conversation in its tmux pane and waits for the next line; reads the inbox while busy or waiting for an approval. Repeat guard (same call 3 times since the last file change), one nudge when a reply shows an unrun command, 150 tool calls per turn, old tool output trimmed near `num_ctx` (32k). `hotswap` is linked onto the commands' PATH and the launch prompt's CLI path is rewritten to plain `hotswap` (small models drop quotes around paths with spaces). `HOTSWAP_LOCAL_SESSION` makes `hotswap log/ask/chat` post as `ollama`.
- Wiring: `Agent::Ollama.harness()` = `ollama` (built in) unless `Settings.ollama_harness` is `codex`/`claude` and installed; `command_with` builds the `agent` command; `start()` no longer needs Codex or Claude for Ollama. `sessions::list` adds local sessions (agent `ollama`, `ollama: true`) from `<data>/local/*.json`, dropping dead ones; `type_into` accepts a pane running `hotswap agent`; recovery nudges reach it. Skill flag false for it (its prompt carries the conventions). Settings › Ollama server › "Ollama runs with" (Hot Swap built in / Codex / Claude Code). Scheduler inventory: Ollama needs only tmux. README, deps text, decision 0005.
- Tests: core 119 (6 new in local_agent, start.rs harness/command cases), web 4, JS 37, builds clean. Live, local Ollama 0.40: CLI run (qwen2.5:7b) wrote and checked a file; agent in its own tmux session listed by `get_sessions` with pane and feed; `send_message` typed into it when idle; Default mode blocked on `touch` (status blocked, needs shown), answered both in the pane and from the board (inbox); `start_side` on a fixture server with a private tmux socket launched it, and with qwen3-vl:8b-instruct it ran `hotswap log` itself (actor `ollama`, `--item side-…`).
- Weak spots: qwen2.5:7b often writes commands instead of calling tools (nudge helps partly); model quality matters more than with Codex. Not checked: a plan-card Start (`start_run`) and the queue scheduler picking it, Herd/remote host (only `--host` arg tested), macOS paths, the new Settings select in a browser.
- Handoff: ready for Review.

## 2026-12-18 G6 One agent per tmux window, window 1 left alone

- Cause: Start put a second agent into the project's window as a split, so the single-pane viewer (which attaches to the window and selects the pane) landed on a window with several panes and often showed the wrong one.
- `core/src/start.rs`: `place_in` never splits now: no idle shell to reuse means a new window (`Place::Split` is gone). Window 1 of your own tmux sessions is reserved for you (never reused, never a project window); new windows are numbered by `next_window` after the session's last, from 2 up, so a `base-index` of 0 can't land on 1. Hot Swap's own `hotswap` session isn't reserved.
- Tests: core 119 (placement test rewritten, reserved window and numbering added); web builds. Not run against a live tmux: existing multi-pane windows stay as they are until their agents end.
- Handoff: ready for Review.

## 2026-12-18 D87 Linked cards: follow up done work, see the chain

- New `core/src/links.rs`: append-only `links.jsonl` in the data dir (`child` follows `parent`, item keys within a project; last line per pair wins, `removed` takes one back), so the board and agents both write without touching `state.json` or a repo. `ancestors()` walks the chain; `rename()` keeps links when a card changes id (`follow_id`).
- Board: an expanded Done/Review card and each History entry with a card get "↳ Follow up…", which opens the To do adder marked "follows A2" (✕ makes it plain); `add_item` takes `follows` and links the new card. Cards show `↰ A2` (one link: goes to that card) plus a 🔗 chain button, or `🔗 n` when linked to several. The chain opens a top-down flowchart (`app/src/links.js` `tree()`): a parent with several follow-ups branches; a card with two parents sits under the first and names the other; click a node to go to it, `unlink` removes a link. Commands `get_links`, `link_items`.
- Runs: `start_run` adds the linked earlier cards (nearest first, up to 5) with their status and last 3 log lines to the card's details (`linked_work`).
- Agents: `hotswap link D19 [--item ID] [--remove]` and `hotswap links [--item ID]`; short ids resolve against the plan, loops and unknown cards are refused. Documented in `skills/hotswap/SKILL.md` (Linked cards): reinstall the skill from Settings for agents to see it.
- Tests: core 114 (3 new), web 4 (1 new: follow-up prompt), JS 37 (4 new). Headless Chromium on a fixture: follow-up from a Done card, three follow-ups branching under it, chip go-to and chain node go-to. CLI checked on the fixture (link, loop refusal, unknown id, remove, list).
- Not checked: a real run starting from a linked card (prompt text only unit-tested), the phone layout.
- Handoff: ready for Review.

## 2026-12-18 H1 Queue says what it waits for, and its planned agent/model

- Cause: `dispatchQueue` printed "waiting for project" whenever the item's project already had a run or a busy session, which is nearly always for a serial per-project queue, and hid the pick it had computed.
- `router.js` `waitReason()` (pure): names the blocker: the run in that project (`after A1 (claude / opus)`), a busy or waiting session, a question waiting for you, a retry delay (seconds), a squad task, or a project not on the board; plus earlier queued items of that project (`then A2`). Short ids in the line, full labels in the tooltip. `capacity()` takes an optional `skip` project so the planned pick is computed as if that project's own work had ended (otherwise its running agent blocks its own provider).
- `main.js`: the queue hint is `<tier> · after … · plan: <agent> / <model>` (manual routing shows the assigned agent; auto shows `route()`'s pick, or "no agent free yet"). Scheduler status lists specific holds (`<project> busy`, `Question waiting for you`, …) instead of "Project or task unavailable".
- Tests: JS 33/33 (2 new), front end builds. Checked in headless Chromium on a fixture with a seeded active run and two queued items, manual and auto routing. The plan is rechecked at start, so it can change with load.
- Handoff: ready for Review.

## 2026-12-18 D59 Add all to queue

- `main.js` `queueAllOrdered`: an "Add all to queue" button beside Deploy queues every To do item, then starts a lightweight side agent (admin tier pick) that reads the plan and code and writes `{"order":[[ids in parallel],...]}` to a file; `take_queue_order` (commands.rs, `api.takeQueueOrder`) collects it and `applyQueueOrder` reorders the project's queue slots. A failed or slow agent (5 min) leaves plan order.
- Order only: the queue has no dependency gates, so "sequence" is expressed by position and the scheduler's per-project limit, not enforced.
- Checked: front end builds, `cargo check -p hotswap-web`. Not run in a browser or against a real agent.
- Handoff: ready for Review.

## 2026-12-18 D89 Queue scope: Open Project or All Projects

- `index.html` adds a toggle button in the Console's Queue heading; `main.js` `drawConsole` filters the rows to the selected (open) project when it's on, and the choice is kept in localStorage (`hotswap.queueOpenOnly`). Rows keep their real queue index, so drag, select, dock and remove act on the right entry; up/down swap with the neighbouring visible row. Selecting another card re-renders the filtered list. Button style in `style.css`.
- Tests: JS 31/31, front end builds. Not checked visually in a browser.
- Handoff: ready for Review.

## 2026-12-18 D80 Switch provider when a usage limit is hit

- New `app/src/failover.js` (pure): `stranded()` finds the active single run whose session the limit guard has paused (`limit_hit` or `threshold`); `target()` runs `route()` with the old agent removed, so a pinned card, a held provider or an unavailable one gives no switch; `note()` words the hand-over.
- `main.js` `failOver()`, called from `dispatchQueue` when auto-routing is on and the board is settled: reassigns that run to the picked agent/model through the existing `start_run` reassign path (closes the old pane after the identity check, keeps the original diff base). One try per run (10 min), so a failed switch can't loop. Toast and scheduler status say what happened.
- `core/src/reassign.rs`: `Reassign.auto` (default false) makes the prompt say it is work in progress from another agent that stopped at its usage limit, check the tree and continue.
- Tests: JS 29/29 (3 new), core 109 pass (1 new), front end and web server build. Not run against a real limit hit or real tmux panes.
- Limits: only the active slot (start_run reassigns that one); runs in `also` or squads are left to wait for the reset. Needs auto-routing on. Codex limit hits are only seen if they leave a limit-guard paused record.
- Handoff: ready for Review.

## 2026-12-18 D85 Scheduler hierarchy, local first

- New `app/src/hierarchy.js`: for each task tier and an `admin` row (Commit all / Deploy), ordered levels of agents. Defaults: tiny, simple and admin = Ollama → Claude + Codex; medium, high and expert = Claude + Codex. Saved in the new `Settings.hierarchy` (core/src/store.rs; empty = defaults).
- `router.js` `route()`: an earlier level wins whenever one of its agents can start; quota, pace and project grouping balance agents within a level. An agent left off a row isn't auto-routed for that tier; a pinned card or project still uses its agent. Ollama placed on a medium+ row runs on Qwen. `preview()` follows the hierarchy.
- Commit all / Deploy (`main.js`) now pick their agent from the admin row against a fresh inventory: local Ollama (Settings model if online, else Qwen, else the largest chat model) while its server lists a model, otherwise the cloud, preferring the project's or board's agent within a level. `start_side` takes an optional `model`.
- Editor: Settings › General › Scheduler hierarchy (level 1–3 or off per agent per row, Defaults button). The Scheduler dialog (status bar / phone) shows the hierarchy read-only with an Edit button that opens Settings.
- Tests: 3 new JS tests (26/26), core 108 pass (1 ignored), front end and web server build. Headless Chromium on a fixture: edited the medium row, saved value round-trips through get_settings, dialog view and Edit link, Defaults resets to `{}`.
- Not checked: a real Commit all / Deploy run on Ollama (it would start a real agent), whether a local model handles the deploy skill well, and Ollama Herd specifically (it's used through the existing Ollama server address).
- Handoff: ready for Review.

## 2026-12-18 D74 Router and manual queue order

- Traced, no code change: the auto-router (`router.js`, `route()`) only chooses an agent/model for a card; it never reorders `state.console.queue`. The queue runner in `main.js` (`advanceQueue`, scheduler loop) walks the queue top to bottom and starts the first card that is startable, so any order the user sets by drag, up/down, send-back or dock is what dispatches. Only cards that can't start (project busy, question open, retry delay, no capacity) are passed over for a later one.
- Not built: a lock on manually moved cards, because nothing sorts the queue yet. If an auto-sort is added (e.g. D76), it should only reorder cards behind the last manually moved one, which needs a `manual` mark on `QueueRef`.
- Handoff: ready for Review.

## 2026-12-18 D88 Unstick report: View and Delete per session

- `core/src/unstick.rs`: `Finding` now carries `pane` and `session_id`. `main.js` (Settings › General › Unstick report): every row with a pane gets a **View** button (opens the session's terminal viewer, the same one as the pane buttons) and a **Delete** button (confirms, then closes that tmux pane through `confirmPaneClose`, which checks the pane identity first, and drops the row). Orphaned-run rows show the run's pane when it has one but have no session id, so View is disabled there.
- Core tests 107 pass, JS tests 23 pass, front end and web server build. Not checked in a browser or against real tmux panes; not published.
- Handoff: ready for Review.

## 2026-12-18 D98 Deploy button running state

- `main.js`: Deploy records its start per project (`localStorage hotswap.deploys`). `deployRunning()` is true for 90 s after the click, then while the project has a stray (side-task) agent. While running, the button shows a spinner, reads "Deploying…" and is disabled, so a second Deploy can't be started. The deploy's agent shows as a "Deploy" card with a spinner in the In Progress column. `style.css`: `.spin`, `.act.running`.
- Front end builds, JS tests pass. Not checked in a browser (clicking Deploy starts a real agent). Not verified: the deploy appears in the console queue; it is a side task, so it shows as a card in In Progress, not in the queue. The record is per browser, so a deploy started elsewhere isn't marked until its agent shows as a stray.
- Handoff: ready for Review.

## 2026-12-18 D100 Scheduler status and session access

- The desktop status bar and phone Tasks screen show scheduler status. Clicking opens a live view of queue holds, dispatches and the tasks the scheduler started. The queue continues to dispatch while the view is open.
- Scheduling runs inside the queue poll. The panel links to the resulting agent panes, using the existing read-only viewer and Enable typing control. New scheduler starts persist their origin in the console, including through reassignment. Older runs have no scheduler origin recorded.
- The first JS test run caught an undefined missing-session value, corrected to null. Frontend build, JS tests, core tests (107 unit and one integration passed, one loopback test ignored), and both web tests passed. Chromium needed sandbox escalation to launch. After correcting mock fixture responses, verified desktop and phone open the right pane and send a terminal keystroke over the mocked WebSocket. Verified a queued task dispatches with the status panel open. Production agents and tmux were outside the fixture.
- Handoff: ready for Review.

## 2026-12-18 F1 Phone app rebuild

- New phone UI in its own modules instead of the desktop restyled small: `app/src/phone.js` (screens, sheets, actions), `phonemodel.js` (what's shown: inbox, agent list, columns; pure, tested), `phone.css` (all under `body.phone`/`#phone`). Four tabs with their own screen stacks: **Inbox** (unanswered questions with an answer box, sessions waiting on you with Open/Screen/Terminal, runs and Review cards to accept or send back with the handoff shown, quiet runs with no handoff plus a "Nudge to log", owner to-dos), **Agents** (every live session grouped by need: waiting, working, idle; tap for Chat with quick replies and a message box, a read-only live Screen, and the Terminal with the existing key bar), **Tasks** (running runs, the queue with reorder/start/remove, projects by activity with counts; a project shows Needs you / Running / Review / Queued / To do / Done, an add-task box, and a card sheet: start now, queue last/next, mark done/blocked, edit text, description & agent, delete, review), **More** (usage meters, Settings, Unstick, desktop layout).
- main.js keeps the data, polls and the queue runner; it hands state and actions to the phone through one `initPhone({...})` block (start, focus/promote runs, review target, open full board/settings/pane, project menu, pref dialog). Hooks: `setPhone(on)` in applyMobile, `addLayers` in mobile.js (hardware Back closes sheets and screens), mterm.js shows its key bar for the phone Terminal (`body.pterm`). The full kanban, Settings, menus and dialogs still open over the phone app.
- Also fixed in main.js: the kanban dblclick handler threw when a double tap landed on a button (`false?.classList.contains`).
- Checked in headless Chromium (390x844 touch, 844x390, 320x568) on a fixture with plans, a question and a held queue slot (so nothing auto-started): all four tabs, project screen, card sheets, Back closing screens/board/settings, answering a question, add card, queue next, send back with a note (front of the queue with the note), accept (plan line ticked), no horizontal overflow; desktop at 1600 wide unchanged. Screen tab viewed my own pane read-only. Tests: JS 21/21 (6 new).
- Not checked: the Terminal tab live (it would attach to and resize a real agent's tmux window), sending a chat message or quick reply to a real session, Start now from the phone (it starts a real agent), reviewing a run in the active/also slots (only Review cards with no run were exercised), a real phone, iOS keyboard/safe areas. Not committed or released.

## 2026-12-18 D103 Subagent-aware session status

- `sessions.rs`: `Session.subagents {running, idle, finished}` from `<session>/subagents/agent-*.jsonl` + `.meta.json` (`finished` flag); unfinished and written within 90 s = running, else idle (stalled). Codex sessions get none.
- `unstick.rs`: a quiet idle/busy main agent with running subagents is "ok, waiting on N subagents" (never nudged, closed or called stuck); idle main with only stalled subagents past 15 min becomes a "stuck" owner finding. `recovery.rs`: no missing-handoff reminder while subagents run.
- `main.js`: `statusWord()` shows "waiting on N subagents", "working +N subagents" or "idle, N subagents stalled" in the session list, active slot and stray-agent tags.
- Tests: 2 new core tests (core 107 ok), JS 15/15, front end builds. Not checked: the labels in a browser against a live run with subagents; the 90 s threshold is a guess.

## 2026-12-18 D102 Scheduler: agents at once, pace and grouping

- Waited for D101 (sent back to coordinate); it handed off and released `router.js`, so this run went ahead in the router.
- Cap: `capacity()` now returns `running` (working agents keyed by pane, so a run and its own session count once; other busy sessions count too, since they burn the same windows). `route()` and `assigned()` return `{ full: true }` at the cap; the queue hint says "waiting · N agents running". Cap is the new global setting `max_active` (Settings › Agents › "Agents at once, all projects"), default 4 when unset.
- Pace: `paced()` holds a second or later run on a provider whose current burn rate, scaled by (n+1)/n, would hit the guard threshold before either window resets. The first run on a provider and tiny tasks are never held by pace alone (pressure() still vetoes a near-full window).
- Grouping: a project's next task gets a small score bonus for the provider of its current/last run on the board, so equal choices keep a project on one provider. Projects stay serial as before.
- Tests: 4 new router tests; JS 15/15, core 105 passed (1 ignored), web and front end build. `max_active` round-trips through get/set_settings on a fixture server. Not checked: the Settings input in a browser, or a live queue reaching the cap.

## 2026-12-18 D104 Verification of Codex completion reporting

- Role: verify only; another session is implementing the recovery changes, so no implementation files were touched.
- Read the Codex rollout files for today's runs that Hot Swap started (27). 13 ran a `hotswap log`; 14 ended their turn without one. Two patterns: the agent finished or got blocked and said so only in its closing message (D55, D95, D10, and a deploy; D56 says it logged but I found no such call, so that count may be a little high), or it stopped at a file-claim conflict or a dirty shared checkout and ended the turn (D94, D96, D101, another deploy). A few turns end with an empty message.
- Nothing marks a Codex turn that ended without a log, so the card stays Running and the session sits idle until Unstick's 15-minute nudge (which needs the run record) or the user notices.
- Check for the fix: a Codex session whose run has no handoff since it started and whose turn has completed should get a reminder to log or ask, and a repeat reminder after a pause, not a close; the claim-conflict stop should end with `hotswap ask` or a log, not silence.
- Method limits: I searched tool calls for `log --tried/--outcome`, so a log made another way would be missed. No live run was started to reproduce it.

## 2026-12-18 D99 Idle session cleanup

- The sandbox blocked tmux access. With approved access, checked pane output and up to 50 saved records per run because Codex had no tmux scrollback. All eight turns had ended with no child processes.
- Closed D55 (%124), D56 (%126), D82 (%204), D97 (%207), D95 (%208), D70 (%209) and deploys %205 and %211. D82 was accepted despite an incomplete handoff. The later deploy superseded the empty run.
- Handoff for review. Verified only D99 remained among project Codex panes. Preserved the separate Claude console and shared session.

## 2026-12-18 Web release preparation

- Reviewed pending changes for waiting agents, terminal names and controls, and task reassignment. Core, integration, web and frontend tests passed with one ignored core test. The frontend built with a bundle size warning.
- Handoff for publication via the documented web release script. The board deployment log records the release ID and verification. Installation is managed in Settings › About › Server.

## 2026-12-18 D95 Manual reassignment

- Reassign in the active console opens a one-run agent, model and permission picker with an optional note. Confirming closes the identified tmux pane and starts a fresh session with the task, prior log context and saved edits. Review keeps the original git baseline. Background runs, squad runs and shared panes are excluded.
- The sandbox blocked the private tmux socket. The first isolated runs lacked a UTF-8 locale, so tmux replaced tab separators and session matching refused the close. With a UTF-8 fixture the web API test passed using stand-in agents. It rejected stale identity and replay, preserved the neighboring split, passed the note and retained the review baseline. Rust tests passed (102 core, one ignored, one integration, two web), as did frontend tests and web and frontend builds.
- Handoff for review. Browser and desktop interactions and real providers remain untested. A launch failure after closing the pane requires retrying. No commit or deployment.

## 2026-12-18 D97 Manual terminal input and close

- Fullscreen and inline agent panes start read-only. Enable typing attaches the existing tmux window terminal, where the active split receives input. Read only detaches the view. Close pane confirms the original split by ID and checks its identity in tmux. Dismissing the viewer leaves the pane running. A manually closed shell stays closed until the kanban reopens.
- Core suite passed (98 unit tests, one ignored, one integration test). Web and frontend builds and both frontend test files passed. The first browser attempts hit a sandbox socket restriction, a browser version mismatch and a dialog timing race. With an isolated server, installed Chromium and explicit dialog waits, the fullscreen test passed for autofocus, typing, returning to read-only, rejecting a stale identity, cancel and confirmed close with the neighboring split intact.
- Handoff for review. Desktop and inline interactions were not exercised in a live client. No commit or deployment.

## 2026-12-18 D70 Show waiting agents in Decisions

- Decisions previously followed only explicit questions. The board now checks the console's blocked session status on each poll. A matching run moves its card into Decisions across phase filters with a link to the pane. Unlinked sessions get separate cards. Clearing a wait leaves any unanswered question in place.
- Front-end tests and build passed. A simulated Codex pane 2.8 verified the column, pane button markup and return to Running. The original live pane and browser interaction were not tested.
- Handoff for review. No commit or deployment.

## 2026-12-18 D68 Periodic tmux declutter

- The plan line for D68 is cut off at "tmux window gets busy" and is no longer in plan/PLAN.md, so the rest of the request wasn't available. Built the part the visible text asks for, conservatively.
- A thread runs every 10 minutes (first pass after 5) in both entry points and, only if Settings › General › "Tidy up automatically" is on (off by default, `<data>/declutter.json`), closes the panes that Unstick's finished-session rule marks: Hot Swap's own sessions idle 10 minutes with no unfinished card and nothing undelivered (60 minutes if the card waits in Review). It never carries out the 2 hour closes, nudges or todos by itself, never touches a pane in view, a paused session or your own sessions.
- Shared the run list between the button and the pass (`unstick::runs_of`). 97 core tests and the web and front-end builds pass; the desktop build isn't available here, so its main.rs edit is untested.
- Not covered: empty shell panes and windows that hold no agent, and the unreadable end of the request (what the tmux window does when busy). Handoff for review; no commit or deployment.

## 2026-12-18 D63 Unstick missed finished sessions

- Cleaned up by hand: closed 15 idle Hot Swap Claude panes in this project by pane id (each checked idle through `claude agents --json`; my own pane, the running plate-queue card and other projects untouched).
- Why Unstick left them: they were healthy but finished. Each had handed off, then sat at an empty prompt. The only close rule was "stuck or idle 2 hours", and they were 15 to 60 minutes old; the run record was already gone after Accept, so nothing marked them as Hot Swap's.
- Now: a session Hot Swap started (named `Hot Swap: …`, or a Codex one opening `[Hot Swap]`), idle 10 minutes with no unfinished card and nothing waiting to be delivered, has its pane closed. A card waiting in Review keeps its session 60 minutes (send-back falls back to Start again). Unfinished card: nudged, never closed. Other sessions only after the 2 hour rule. Unit tests cover each case; 97 core tests and the builds pass.
- Not run against the live server (it needs a release). Handoff for review; no commit or deployment.

## 2026-12-18 D71 Usage bars: service icons instead of CL/CX

- The top-bar usage meter labels the two agents with small inline marks instead of CL/CX text: an orange spark for Claude and a `>_` box for Codex (`SVC_ICON` in app/src/main.js, the Codex mark also inline in app/index.html). Single-agent view still shows `5H`. The marks are simple drawings, not the brands' logo artwork; swap in official SVGs if wanted.
- Front end builds. Not checked in a browser: no live usage readings on the fixture, so the icons' size and alignment in the bar are untested.
- Handoff for review. No commit or deployment.

## 2026-12-18 D72 Running column misses live agents

- Cause: the Running column is built from plan items marked `(doing)` (plus console runs), so a live agent with no such card (a side task, a second agent on one item, one whose card moved on) never appeared, however many sessions ran.
- The project board's Running column now adds a card for each live session no Running card accounts for (`strayAgents` in app/src/main.js). Console runs match by pane; each loose `(doing)` card and running squad ticket absorbs one session. Clicking a card opens its pane. The front end builds.
- Not checked in a browser against live sessions, and the pairing of loose cards to sessions is a count, not an exact match.
- Handoff for review. No commit or deployment.

## 2026-12-18 D63 Send-back: Unstick closes excess sessions

- Unstick now also closes the tmux pane of a session that has been busy, idle or blocked for 2 hours or more with no progress (idle sessions with an unfinished card are still nudged, not closed). It closes by pane id only (`tmux kill-pane -t %N`, id format checked), skips a pane someone is looking at and any session the limit guard paused or that has unsent messages. The Settings button asks to confirm first.
- Unit test covers the new rule and the pane id check; core tests and both builds pass. Not run against the live sessions (that would close real panes), so the 2-hour threshold is untested on real data.
- Handoff for review. No commit or deployment.

## 2026-12-18 D77 Touch cards: scroll, hold to drag, tap for menu

- On touch, a card now drags only after a press-and-hold (about 0.4 s, with a small vibration and a lifted look) without moving. Moving earlier is a plain scroll and nothing else. One tap opens the card's context menu, two taps edit it. A browser takeover (pointercancel) used to leave the card half-grabbed, which was the stuck drag; it now drops the grab. Mouse behaviour is unchanged.
- Changes are in app/src/main.js (the card pointer handlers) and style.css. The front end builds. Not run on a real phone or touch emulation, so the hold time and the tap delay (0.3 s before the menu, to allow a second tap) are untested by feel.
- Handoff for review. No commit or deployment.

## 2026-12-18 D65 Owner to-dos

- Added `hotswap todo add` and `todo list`, agent guidance and a separate per-project file for owner actions. Explicit card links follow phase moves. Locked updates protect simultaneous writes and retries skip matching open tasks.
- The board separates owner actions under For you in To do and Done. Checking and reopening them leaves plan files, agent scheduling and decisions alone.
- An initial build caught a prompt quoting error. Fixed it and preserved plan setup when only owner tasks exist. The sandbox blocked loopback, so the browser checks ran with a temporary project on an isolated loopback server.
- Passed 98 Rust tests (one ignored), eight router tests, the web builds and Chromium checks for phase filtering, renaming, missing plans, escaped titles, completion and reopening.
- Handoff for review. Desktop runtime unverified. No install or deployment.

## 2026-12-18 D67 Fullscreen view of a single pane

- D67 already had a done marker, but the earlier handoff concerned a release. Reproduced the missing behavior in Chromium. Opening the active pane link attached a whole-window terminal and changed the host's selected split.
- Pane links now open a fullscreen, read-only viewer backed by exact tmux pane captures with up to 500 lines of scrollback. Added wrapping, adjustable text, pause and resume, and automatic pause for scrollback and selection. It stops on session or pane changes. The project Terminal tab remains interactive and expands only one session at a time.
- Verified with an isolated tmux server, two real splits and fixture session metadata in Chromium. Checked live updates, text safety, neighbor exclusion, focus, no extra tmux sessions, desktop and phone widths, pause/resume, size, wrapping, closing a pane and Escape. Both builds (web and frontend), 96 standard Rust tests and eight JS tests passed. The separate IRC socket test was skipped in this run.
- Handoff. Left the existing done marker intact. Native desktop shell and physical mobile devices were not tested. No commit or deployment.


## 2026-12-18 D60 Follow-up on peer updates

- Two deliveries of the card were logged before its first handoff. D60 was marked done during this pass. Left its status intact.
- The CLI now returns new peer messages on successful posts, claims and releases, with a separate position per agent and project. A failed claim or passive watch cannot consume pending reports. Read includes retained unread messages beyond the normal 20 and warns on history rollover. Updated the agent skill and README.
- Handoff. Passed 95 standard Rust tests, the separate two-client IRC test and the web build. Exercised the built CLI with two simulated agents, a conflicting claim and 24 reports. No live provider run or deployment. Agents still need to check in or watch for ongoing updates.


## 2026-12-18 D60 Project IRC and agent coordination

- Added a password-protected loopback IRC listener to both app entry points. Each project ID maps to one channel. The CLI and IRC clients share a bounded local journal. Agents can read, watch, post, claim related paths atomically, renew claims and release them. Claims expire after 15 minutes and are advisory.
- Updated the bundled skills, start and send-back prompts, and squad workers. Codex squad workers receive write access to the chat directory. Lifecycle events post automatically, including handoffs and squad transitions. Worktree commands locate the parent project. Peer messages are untrusted reports.
- Verified 94 core, fixture and web tests plus a separately run loopback test with two clients. Tested concurrent claims, replay, authentication, channel isolation, worker CLI access, release on handoff and the web build. Desktop build unavailable here because WebKitGTK 4.1 is absent.
- Handoff for review. The skill asks agents to check and post throughout each task. The app cannot force ongoing agent participation or prevent edits outside the claim protocol. No real agent run, installed skill change, commit or deployment.

## 2026-12-18 D58 Duplicate delivery follow-up

- The board logged two sends for D58 two seconds apart before the first handoff. The cause of those historical sends is unconfirmed. Found a gap where a stale board could restore a pre-launch queue after a manual Start or Send. Both now advance the same persisted counter as automatic launches. Manual requests verify the selected card and counter before applying the user’s choices.
- Handoff for review. All 92 Rust and eight Node tests passed, including a stale send targeting a different card and a replay after reopening the store. Frontend and web builds passed. No live dispatch, commit or deployment.

## 2026-12-18 D58 Queue starts and provider assignments

- The old queue inherited the previous provider and permissions, ignored card models and sent work to arbitrary live panes. It only advanced on handoff, timeout or reset. Both modes now poll for eligible work, with automatic model selection still optional. The standard queue applies card and project choices before provider defaults. Runs retain their launch model, and manual picker overrides are scoped to the active card.
- Different assigned models can start side by side in one checkout. Project limits and provider holds still apply. A capped project can reuse an idle pane with matching launch metadata after handoff. Reviews filter handoffs by item. The installed CLI attributed the earlier D62 handoff to a different shared-pane card, corrected at the time. The updated CLI uses an explicit item for history, snapshots and Review.
- Verified 91 Rust tests, eight routing tests and the production frontend build. In a two-tab browser fixture with automatic selection off, the first Opus card started, another Opus card waited, and Sonnet and Codex started on the same project. Verified the fake launch commands, stale-save rejection and isolated CLI handoff.
- Handoff for review. Polling requires an open board. Test providers were stand-ins. Live idle-session reuse at a project cap, desktop and actual cloud quotas remain unverified. No commit or release.

## 2026-12-18 D62 Optional automatic queue routing

- Added a shared, default-off setting under General → Agents. Local rules estimate five complexity tiers on To do and reassess the queue on session polls. The router considers advertised models, busy projects and providers, five-hour and weekly usage, pace, estimated reserves and explicit card/project choices. It uses a fresh session and preserves running work for review.
- Adversarial review found stale console saves could requeue a launched task, and edited titles or IDs could leave stale routing inputs. Added serialized launches, snapshot and preference checks, a dispatch counter and preference migration. Failed launches leave the queue intact. The first local browser check could not bind inside the sandbox. Retried with approval against isolated fixtures.
- Checked 91 Rust tests across core and web, six Node routing tests, the production frontend build and two concurrent Chromium tabs with dummy provider commands. Two plan cards launched once each. Duplicate requests and a stale console save were rejected.
- Handoff for review. An open board drives polling. The classifier and quota reserves are heuristic, unknown meters remain eligible and Herd must advertise available models. No live provider, machine health, real limit exhaustion or desktop build test. No migration of running work. No commit or release.

## 2026-12-18: D57 usage bar shows 100% when it couldn't read

- Cause: Claude's meter comes from `usage.json`, which the status line only rewrites when Claude Code reports `rate_limits`. When it stops reporting (erroring, idle) and the window's reset time passes, `Usage::settled` turns the window into 0% used with `resets_at` 0, and `fillMeter` drew that as a full "100%" bar. Not a read failure as such: an unknown reading drawn as a good one.
- Fix (main.js `fillMeter`): a window with no reset time is unknown: dimmed bar and `?`. Top bar (`renderVitals`, index.html, style.css): with both Claude and Codex (default model astra) having a 5-hour reading, two half-width meters (CL, CX) with their own pace dots and tooltips; with one it is the full-width bar as before.
- Checked: `npm run build` passes. Not checked: in a browser (no screenshot), the panel's per-agent rows with `?`, mobile, and whether Claude's reading ever fails in some other way (e.g. a corrupt usage.json shows no meter, as before). Not committed or released.

## 2026-12-18: D55 Deploy commits first, then deploys

- The deploy skill (`skills/hotswap-deploy/SKILL.md`) now starts with a commit step: if the tree is dirty, follow hotswap-commit-all in the same project (never push), then find and run the documented deploy procedure. Asking stops the run rather than deploying a dirty tree; the "preconditions" step no longer tells the agent to punt to a manual Commit all, and the Never list still forbids pushing or touching history beyond that one commit.
- The button (main.js): the confirm is "Commit the uncommitted work and deploy <name>?" and the objective says to commit first, then follow the deploy skill; the tooltip says the same. commands.rs substitutes `{deploy_skill}` before `{commit_skill}`, since the deploy skill's text now points at the commit-all copy.
- Checked: core tests 89 pass, `cargo check -p hotswap-web`, front end built. Not checked: a real run from the button (would open a tmux pane and publish), and the skill installed under `~/.agents/skills` is the old text until Settings › Agent skill › Update is pressed. Not committed or released.

## 2026-12-18: D54 New agent steps on running agents, doesn't open new panes

- Cause 1 (steps on top): an agent put into an idle shell pane ran as `sh -c 'agent; exec $SHELL'`. Without job control the agent stays in that shell's process group, so tmux's `pane_current_command` says "bash". The next Start counted it as a free shell and `respawn-pane -k` killed the agent. Seen live: this run's own pane (%68) read as "bash" while Claude ran in it. The likely history: D52's Codex replaced the D49 Claude in %11 this way.
- Cause 2 (no new ones): Split ran `split-window -t <window>`, which splits the window's active pane; after a few, tmux says "no space for new pane" and Start just failed. `window-size latest` (tmux.conf) can make that come sooner when the last client was a small one (e.g. the web terminal on a phone).
- Fix (core/src/start.rs): the launch line starts with `set -m`, so the agent gets its own foreground group and tmux names it; `tmux_panes` also treats a shell pane with a child process as busy (Linux /proc, every thread's children), which covers agents started by the old code that are still running; a split that fails opens another window named after the project in that session; Split goes to the project window with the fewest panes, so the new window fills up before another opens.
- tmux settings checked: fine (Hot Swap's windows keep their names, allow-rename off). `remain-on-exit off` means an agent that dies at once in a split pane leaves nothing to read (as in D53); not changed.
- Checked: core tests 89 pass (new: busy shell, emptiest window). On a separate tmux server (TMUX_TMPDIR in scratch, a fake `claude` that sleeps) with a temporary example calling `start::start`: an old-style agent pane was not taken, a real idle shell was reused, 12 Starts in a row gave 0 errors (window 1 filled to 5 panes, then window 2, then 3). Not checked: the board's New agent button in a browser, macOS (no /proc: only the `set -m` half applies there). Not released.

## 2026-12-18: D53 Codex card runs never start

- Cause: Codex 0.179 (updated today at 11:43; 0.131 before) refuses to start when `--add-dir` can't be honoured: "Error adding directories: Ignoring --add-dir (<data dir>) because the effective permissions do not allow additional writable roots", exit 1. Hot Swap's Default-mode Codex command set no sandbox, so in a folder Codex doesn't trust (anything outside the home folder, e.g. this repo) Codex picks read-only and quits. Projects under the home folder are trusted (`~/.codex/config.toml`), hence "sometimes".
- Evidence: D52's run record (pane %11, 11:46:47) has no Codex process in `~/.codex/logs_2.sqlite`; the pane's start command was `codex --add-dir … --model …`, and the shell came back at once. Reproduced in a scratch tmux session: same message, EXIT=1.
- Fix (core/src/start.rs, written earlier by the Claude session the user ran in that pane, checked here): Default mode for Codex adds `--sandbox workspace-write`. Reproduced with it, and with Auto (`--approve-for-me`) and Full: Codex gets past the error in all three. Core tests 88 pass.
- Left: in an untrusted folder Codex then shows a one-time "Trust this folder?" prompt in the pane; the run waits until it's answered there. Not checked: a full run with a prompt (would spend Codex usage), and whether the prompt survives the trust screen. Not built into a release.

## 2026-12-18: D40 title goes home

- Clicking (or Enter/Space on) the HotSwap title in the top bar: closes Settings, leaves the sandbox, closes the project modal, deselects, resets the camera (main.js `goHome`; h1 gets tabindex/role/title, pointer cursor).
- Built the front end; not tried in a browser.

## 2026-12-18: D42 terminal copy to clipboard

- Cause: xterm.js ignored tmux's OSC 52 copy (drag-select with tmux mouse mode), and Ctrl/Cmd+C always sent ^C.
- Fix in term.js: added `@xterm/addon-clipboard` (OSC 52 -> local clipboard); Ctrl/Cmd+C copies when text is selected (else ^C as before); xterm's own selections copy on select.
- Built the front end; not tried in a browser, so tmux's OSC 52 path is unverified (tmux may need `set-clipboard on`; I didn't change the server-wide option).

## 2026-12-18: D37 again: commit and push the new work

- Committed 9f1fa85 (D33 rack weight and collider fixes, D41 buttons and skills; core tests 85 pass first) and pushed `web-server` to the fork (1175d47..9f1fa85). The fork's `main` was not touched this time.
- The release was blocked by the permission check twice; once you told me to publish it, it went out as 0.7.5+20261218102425.9f1fa85-dirty (the -dirty is only the plan/ notes edited after the commit; the code is exactly 9f1fa85). Auto-update is on; I did not check the live server's install.

## 2026-12-18: D41 Commit all and Deploy buttons, and their skills

- Buttons: on the project's Board modal, right of History and Terminal, "Commit all" and "Deploy" (main.js `data-act`). Off by default; each is switched on in right-click > Project settings (two checkboxes; `ProjectSettings.commit_button` / `deploy_button`, saved with the project). A click starts an agent through the existing side-run (D31 `start_side`; the project's agent, else your default, with that agent's usual mode), with the objective "follow the hotswap-commit-all / hotswap-deploy skill". Deploy asks "Start an agent to deploy <name>?" first.
- Skills (new, `skills/hotswap-commit-all/`, `skills/hotswap-deploy/`, built into the app like the hotswap skill): commit-all reviews status and diff, reads the project's own rules (CLAUDE.md, hooks), leaves out secrets / machine-specific details / build output, runs a documented quick check, commits in the project's style, never pushes, amends, resets or bypasses hooks, then logs. deploy finds the project's documented procedure (docs, scripts, Makefile, CI), asks through Hot Swap when there is none or the target is ambiguous, runs exactly that, verifies, never forces or deletes or invents commands, then logs.
- Install: Settings > Agent skill > Install/Update now installs all three (`~/.agents/skills/<name>`, linked from ~/.claude/skills and ~/.codex/skills); an existing skill of that name that isn't ours is left alone and the others still install. Status gained `extras` (the two button skills present and current); the original skill's `current` is unchanged, so Start prompts keep mentioning the hotswap skill meanwhile. A run also gets the skill's text as a file in the data folder (`skills/<name>/SKILL.md`) in case it isn't installed for that agent.
- Checked: core tests 85 pass (the skill test now covers all three, the file links, the other-skill case); headless Chromium on a fixture: no buttons by default, both appear once enabled, clicks call the side-run with the right agent/mode and objective (the call was intercepted, no agent was started). Not checked: starting a real agent run from a button (it would open tmux panes), the settings dialog checkboxes by hand (set through the API instead), and the data-folder skill copy being written (compiles, not run).
- Not installed on this machine: the skills reach ~/.agents/skills only when you press Update in Settings > Agent skill. Not committed or released.

## 2026-12-18: D33 sent back again: weight, loose carts, carts falling out, collider edges

- Cause of "carts fall out too easily": the old code added a kick to every cart's slide on every frame while a rack pushed another, so it piled up and tripped the pop threshold on any push. And racks chased the pointer with a fast lerp (no inertia) and floated 0.5 above the table passing over loose carts.
- Weight (racks.js `update`/`stepRack`): each rack is pulled to its goal by a damped spring (w 7 rad/s, zeta 0.9) with a speed cap (14 u/s) and acceleration cap (18 u/s²), so it lags the pointer, eases in and settles. Pushed racks, Tidy and glides use the same motion.
- Loose carts: the rack body is now kinematic with its real velocity, stays on the table (lifts 0.04, not 0.5), and its velocity shoves loose carts (nearby sleeping carts are woken). Checked: a loose cart in a rack's path was carried and flung ahead of it (11.5 to 20.1).
- Loosely anchored carts: each racked cart is a spring in its rack's frame, driven by the rack's acceleration (they lag when it's dragged) and by hits (impulses); each cart's spring differs ±15%. First contact between racks is a hit: momentum passes on by mass (frame + carts), 0.8 bounce, all carts of both racks get a jolt (x2.4); slid past 0.55 a cart pops out with the rack's momentum and falls. Held/lit slot highlight is unchanged.
- Measured in headless Chromium, driving the racks directly: a 3 u/s drag lags 0.75 units and slides carts 0.14; a 14 u/s flick slides 0.39 and pops none; hits at 4 u/s pop none, at 8 pop 2, at 11 and 14 pop 4 (of one rack's carts). Not tried by hand with a real mouse.
- Rack edges (collision model audit): I ray-cast the visible rack (no sign/tags) against its colliders from above, front and sides. Front and side approach had no gaps, but: the body's stepped colliders were too coarse (3 steps), the guide rails (0.17 high) had none, the shoulder where a later row steps up had none, and the 0.8-high plinth stuck out above the visible front. Fixed: steps now every ~0.3, slim rail colliders (narrower than the gap between carts), a ledge collider for later rows, plinth 0.4. Top-down mismatch (collider lower than what's drawn by more than 0.06) went from 70 and 38 samples (two racks, worst 0.38) to 2 and 0 (worst 0.11); invisible ghost steps at the front are gone.
- Not fixed: collider slightly taller than the drawing along each later row's front edge (up to about 1 unit over a 0.2 band, 24-29 samples a rack), which only matters for a cart flung at the upper rows; and the cheek/pinstripe edges (10 side-sample misses on the big rack). Not checked: carts seated in slots are static so they're unaffected, but I did not re-test thrown carts landing on the rails.
- Not committed or released.

## 2026-12-18: D39 Ollama URL handling and Test connection

- Question: does the Herd address work without the port? Yes: checked with curl, `https://<herd-host>/api/version` and `/api/tags` answer on 443 (Ollama 0.40, a reverse proxy in front); `https://<herd-host>:11434` gets no answer; plain http redirects (302) to https.
- The old handling was wrong for exactly that case: `ollama_url` added `:11434` to every address without a port, including `https://<herd-host>`, which would have failed. Now (core/models.rs `ollama_url`): a bare address (`192.168.1.5`, `box`) still gets `http://` and 11434; a URL typed with its scheme keeps its own port (https is 443, or whatever is typed), and trailing slashes go. Tests cover https with and without a port, `http://box`, a path, and a bare host. The Settings hint says so.
- Added Settings › Ollama server › "Test connection" (command `test_ollama`, `models::ollama_test`): asks the address in the box, saved or not, for /api/tags and /api/version and shows the address tried, Ollama version, model count and time, or a plain reason (no answer / HTTP code / not Ollama).
- Checked: core tests 85 pass (also fixed a D36 test line that didn't compile: `q[1].item_id` moved out of a Vec). Against the real Herd on a fixture server: `https://<herd-host>` and with a trailing slash OK (11 models, ~100 ms); bare `<herd-host>` goes to http on 11434 and still answered; `https://<herd-host>:11434` fails with the hint; a dead port and a non-Ollama site give clear errors. In headless Chromium the button shows both failure messages. The success line was only checked through the API, not in the browser. The model picker's own list still uses `curl` the same way, so it benefits from the fix; I did not start an Ollama agent run against Herd.
- Correction (owner: Herd uses 11435): checked, `http://<herd-host>:11435` is Herd (reports herd_version 0.12.15, 11 models); `https://<herd-host>` (443) reaches the same one through the proxy; `https://<herd-host>:11435` doesn't answer. The bare `<herd-host>` case, which gets http and 11434, answered too, but from a plain Ollama on 11434 (no herd_version, 9 models), so that earlier "still answered" was the wrong backend. Use `https://<herd-host>` or `<herd-host>:11435`; Test connection shows the version and model count to tell them apart (it doesn't show herd_version yet).
- Test connection widened (owner asked): it now names what answered and gives plain diagnostics. Probes (in parallel): /api/tags, /api/version (Herd adds `herd_version`), /v1/models, and signatures for Open WebUI (/api/config), LiteLLM (/health/liveliness), llama.cpp (/props), LM Studio (/api/v0/models), vLLM (/version), else "an OpenAI-compatible server". "Works with Hot Swap" means Ollama's own API (/api/tags) answers; other servers are named and told they need an Ollama or Herd in front. No-answer reasons come from curl's exit code (name doesn't resolve, nothing listening, timeout, TLS/certificate, dropped connection). Notes also cover redirects, 401/403, 404, 502-504 from a proxy, whether /v1 (Codex) answers, and the 11434 vs 11435 (Herd) mix-up.
- Checked on a fixture server: Herd via https and via :11435 (named Herd 0.12.15 / Ollama 0.40.21, 11 models); the bare host (plain Ollama, 9 models, with the Herd-port hint); a fake llama.cpp server (named, "not usable", why); closed port, unresolvable name, non-Ollama site. Not checked against real LM Studio, vLLM, LiteLLM, Open WebUI or Ollama behind a sign-in: those signatures come from their documented endpoints, unverified here. The new panel layout wasn't looked at in the browser.
- Committed (9c681bc, with D34-D36) and published as release 0.7.5+20261218090537.9c681bc, as asked; not pushed to GitHub. The live server's own install wasn't checked (its API needs sign-in); only that the release exists and auto-update is on.
- The hostname is a placeholder here (the repo guard refuses real ones).

## 2026-12-18: D38 sent back: scrub machine details and keep them out

- Rewrote the 35 fork-only commits with `git filter-branch` (placeholders for the live server URL/host, the machine name, absolute paths on this machine, the scratch dir and the owner's first name, in CLAUDE.md, plan/ and decisions; upstream's commits untouched) and force-pushed the fork's `main` and `web-server` (with a lease, so only the exact old tips could be replaced). Verified on a fresh fetch: no pattern hit in any file or commit message on origin/main, origin/web-server or origin/fix/kill-group. Old local objects expired and pruned; a safety bundle of the old history is in the session scratch dir (outside the repo, delete it when happy).
- Keeping it out: real values now live in an untracked, git-ignored `CLAUDE.local.md` (CLAUDE.md imports it); `.gitignore` also covers `*.local.md`, `.env*`, config/usage/question data files; local git hooks (`.git/hooks`, never pushed) refuse any commit, commit message or push containing the patterns listed in `.git/hooks/sensitive-patterns`, and refuse pushing `backup/*` branches. Hooks live in `.git`, so a fresh clone needs them copied.
- NOT removable by me: GitHub keeps the old commits reachable through the merged PR #1's ref (`refs/pull/1/head` still points at the old tip) and in cached views; closing or deleting a PR doesn't remove them. Full removal needs GitHub Support's "remove sensitive data" request, or deleting and re-creating the fork. Left as is: the GitHub username `npolanosky` (it is the repo path) and the commit author name (your git identity); `8655` as the product's default port in README/code.

## 2026-12-18: D35 stuck agents holding up the queue

- Cause: the queue only advanced when the active run handed off *and* its card was a plan item in a non-external project. Everything else held it forever: an agent that finished or went idle without logging, one waiting on you (a question, a permission), a run with no plan item, an external project, or a run nobody reviewed.
- Fix (main.js, in the session poll): when the active run has been quiet (not busy: idle, waiting on you, or gone) for 4 minutes (`STUCK_AFTER`, measured from the polls; `localStorage hotswap.stuckAfter` overrides it, in seconds, for testing) and the queue has something, the run is set aside into "Also running" (D30), still there to review or send back, and the next queued item starts. Not done for squad leads, nor while you're typing a review note. The handed-off plan-item path (D45) is unchanged.
- Checked in headless Chromium on a fixture with stuckAfter=6 s: a fake run with no session sat as Active, 6+ s later it was in "Also running" and the queued item was docked and started. Side effect to know about: that test's start went through the real tmux (it uses your tmux server whatever the data dir): it opened a new pane (%36) in your Hot Swap tmux view and `claude` wasn't found there, so the pane exited by itself; it's gone now, no message went to any existing agent. I shouldn't have run a path that starts agents without isolating tmux; later tests avoid it.
- Not checked: a real idle/blocked agent over the real 4 minutes, whether 4 minutes is the right wait, queue behaviour with several also-running runs finishing at once. Not committed or released.

## 2026-12-18: D36 Decisions column

- New kanban column "Decisions" between Running and Review (red-edged cards). A card whose agent asked a question with `hotswap ask` and hasn't been answered sits there, from Running or Review; answering (or dismissing) it moves it back to where it was. The question and its answer box are on the card itself and use the same answer flow as the console's "Waiting on you" list (which stays), so a half-typed answer survives redraws and the answer goes to the agent's session as before. Cards can't be dragged into it by hand (like Running and Review).
- core: `Question.item_id` (the `source#id` of the card the agent was working on; `hotswap ask` fills it from `--item`, else the project's started run for the caller's tmux pane, as `hotswap log` does); older questions with no item go to the project's single running card if there is exactly one. App: `questionsFor`, `questionForm`, `wireQuestions` in main.js; the modal redraws when the questions change.
- Core tests 85 pass (question test checks item_id). On a fixture (port 8691, stopped) with a (doing) and a (review) card each holding a question: both showed in Decisions with their answer boxes, answering one moved its card back to Running and wrote the answer, and a half-typed answer survived 5 s of polling. Screenshot /tmp/<scratch>/hs-d36/1-board.png. Not checked: a real agent asking (the CLI path), the squad ticket boards, mobile layout of six columns. Plan-file decision records (plan/decisions/) are not part of this. Not committed or released.

## 2026-12-18: D34 review note box keeps its size and focus

- Cause: the console, the kanban modal and the Squad tab are redrawn from scratch when a poll changes something, which recreated the note textarea: a box you had dragged larger went back to two rows, and focus had to be won back by clicking. The console already restored focus and cursor; nothing restored size, and the modal and Squad tab restored neither.
- Fix (main.js): one helper `withKept(root, redraw)` remembers each text box in the area (found again by id or aria-label: #reviewNote, #irNote, the squad "Note for <job>", the start box…), then restores its dragged height/width, focus, cursor and scroll after the redraw. renderConsole, renderModal and renderSquad go through it.
- Checked in headless Chromium on a fixture: with a run waiting for review, the note box dragged to 170px and typed in; two forced redraws replaced the element but it kept 170px and focus, and typing carried on. (My first edit also cut the "also running" list function; caught by the same test and restored.) Not checked: the squad and item-review boxes by hand, a draggable width. Not committed or released.

## 2026-12-18: D33 rack physics

- Dragging a rack now behaves like dragging a cart (racks.js): it pushes other racks along (chains up to three deep) instead of being deflected around them; the old deflection stays only as a fallback when a push can't resolve. Racked carts are locked to their rack while it is dragged or gliding, and are loosely anchored: a knock gives a cart a velocity along the push, a spring (K 60, damping 7) pulls it back to its slot, so carts slide and settle; the struck rack's carts lag behind, the dragged rack's carry on a little (30%). A cart slid more than 0.8 from its slot pops out: it becomes an ordinary free cart with the velocity it had and falls to the table (Tidy, or putting it back, undoes that; one that lands over its own rack is absorbed back as before). Impact speed is capped at 50 units/s per move.
- Picking a cart out of a rack lights its old slot faintly (`updateGhost`) while it's in the hand.
- Checked in headless Chromium on a fixture (port 8689, stopped): a slow drag of Shop Admin into Machines pushed Machines from z 0.1 to -4.6, carts slid up to 0.19 and none popped; a fast flick slid them up to 0.74 and 3 carts popped, Tidy re-racked them; picking a cart lit the ghost slot. Screenshots in /tmp/<scratch>/hs-d33/. Not checked: whether the numbers feel right by hand (the constants SLIDE, SLIDE_K, SLIDE_C, POP at the top of racks.js are the knobs), three racks in a row, a rack pushed into a wall of carts on the table (loose carts still get cleared on drop as before), touch. Not committed or released.

## 2026-12-18: D28 folder browser

- New core/src/browse.rs + commands `browse_dir`, `add_project`, `remove_project_link`; front end `pickFolder()` dialog (breadcrumb path box + Up/Go, folder list with ◆ on folders that look like projects, hidden-folders toggle).
- Settings › General › Projects folder now has Browse…: pick a folder and it is checked and saved like a typed one (restart still needed).
- Add a project from outside the projects folder: right-click the table › "Add a folder from elsewhere…". It adds a symlink named after the folder in the projects folder (`Big App`, or `Big App (2)`), because the scan already follows symlinked project folders and every path lookup keys on the name under the root. So plans, git, agents and Start all work unchanged; sessions whose cwd is the real folder are matched back through the link (`project_of`). A linked project's menu has "Remove from the board (keeps the folder)", which deletes only the link (refuses real folders). `Card.linked` carries the real path.
- Trade-off to know: the board's source of truth for outside projects is a symlink in the projects folder (visible in a file manager), not a list in Hot Swap's settings. Not supported on Windows (symlinks).
- The browser lists the server's folders (the web server's machine), readable ones only, with no restriction to home; the sign-in token still guards it.
- Tests: core 82 pass (list/link/dup name/remove). On a fixture: browse_dir, add_project (the linked card showed 1 open item) via curl; the Settings picker opened, navigated and filled the field in headless Chromium. Not tried: the right-click Add entry in the UI, Remove link in the UI, an agent started in a linked project. Not committed or released.

## 2026-12-18: D2 rack shadows

- Cause: the rack's tall frame cast a huge shadow across the table, and with only the hemisphere light filling it the shadow was near black. Fix: rack meshes no longer cast shadows (rack.js `mk`; they still receive the carts' shadows), and the sun's shadow intensity is 0.65 (board.js), so the carts' own shadows are softer too. This also softens cart shadows everywhere, not just near racks.
- Checked in headless Chromium on a fixture (port 8688, stopped; screenshots /tmp/<scratch>/hs-d2/after*.png): the big dark parallelograms are gone; a small soft wedge from the racked carts remains beside the Machines rack. Not checked: other themes or a light table colour, or whether you'd rather keep a faint rack shadow. Not committed or released.

## 2026-12-18: D4 prove the desktop build (blocked on enabling Actions)

- Two review agents (fork route, upstream route) agreed: the upstream PR can't prove D4 (ci.yml never builds Tauri, and E1 is one core file), so prove it on the fork: PR web-server → fork main, then run release.yml (the only Tauri build) by hand on web-server.
- Done: committed the batch (fc7c197), pushed web-server to origin, opened https://github.com/npolanosky/HotSwap/pull/1 (fork-internal, base = the fork's main, nothing to upstream).
- Blocked: the fork has Actions "enabled" but GitHub lists 0 workflows and ran no checks on the PR; a fork needs a one-time "I understand my workflows, go ahead and enable them" click in its Actions tab (no API for it). Not done: CI green, the release.yml run (it would leave a draft release tagged web-server on the fork to delete afterwards).
- Next after the click: `gh pr checks 1 -R npolanosky/HotSwap`, then `gh workflow run release.yml -R npolanosky/HotSwap --ref web-server`, watch it, delete the draft release; mark D4 done when the Tauri jobs are green.

## 2026-12-18: D3 Tidy help text

- keys.js label (Settings › Keys, shortcut help) now "Tidy (line up loose carts; shelves are packed and carts go back in)"; the tutorial's Tidy line and board.js's doc comment say the same. Wording only; build passes, not looked at in the browser. Not committed or released.

## 2026-12-18: D32 usage pace dot

- A dot beside each usage meter (top-bar 5H and both rows of the panel, Claude and Codex): green = will last until the reset, through yellow to red = runs out first; it is a continuous hue from the projected use at the reset (green up to 70% of the limit, red from 130%), and pulses when over. Its tooltip, and a line in the panel, say it in words: "At this pace (32%/h recently) the limit is hit in 1h 15m, before it resets", or "On track: ending near 58% at the reset".
- core/usage.rs: each reading that changed is appended to `usage-history.jsonl` in the data dir (kept to the newest ~2000 once past 4000 lines); `pace()` measures the rate over a fifth of the window (1 h of the 5-hour window, ~1⅓ days of the week), blended 60/40 with the window's own average, so a pause or burst doesn't swing it; with no history it is the average. Nothing until a twentieth of the window has passed. `Usage.pace` (per window) is sent to the UI. Margins: ok under 85% projected, near 85-115%, over beyond that.
- Core tests 85 pass (new `pace_follows_the_recent_rate`). On a fixture with a seeded history the panel showed red for a 5-hour window burning 32%/h (limit in 1h 15m) and green for the week (ending near 58%); screenshot /tmp/<scratch>/hs-d32/1.png. Not checked: Codex's live numbers, how it reads after real days of history (the history only starts now, so the first hours use the window average), mobile (usage is hidden there). Not committed or released.

## 2026-12-18: D8 new project inside a group

- Right-click a group or subgroup › "New project here…" opens the usual New project form headed "New project in <group>"; it creates `<group>/<name>` (also `<group>/<sub>/<name>` for a subgroup), with the same git init / starter plan options. core: `NewProject.group`, `create_in` (takes the group set; `create` uses the scanner's), `create_project`'s `group` field. A name that isn't a group is refused ("isn't a group"). The new cart goes to the group's shelf, not where the menu opened.
- Core tests 84 pass, 15 repeated runs clean (my first test version shared the process-wide group set with other tests and was flaky; the create and rename tests now avoid it). On a fixture (port 8686, stopped) the API created `machines/newone` and `machines/CNC/deep` with plan/, and refused `solo-one`. Not checked: the menu entry and form in the browser. Not committed or released.

## 2026-12-18: D9 rename for group folders

- Right-click a group or subgroup › "Rename group…" (was hidden for groups). core `create::relocate` now also re-keys every project under the renamed folder (`shop/cnc/mill` → `workshop/cnc/mill`), keeps ids, group flags, positions and shelf layouts, and republishes the group set to the scanner. Agents working in any member are told their new path (move_project builds the message per session).
- "Move to the sandbox" is refused for a group with a clear message (groups can't live in the Sandbox; ungroup first). Moving a project between groups is not part of this: use ungroup/group as before.
- Core test `renaming_a_group_carries_its_members` (83 tests pass); on a fixture (port 8685, stopped) renaming `machines` → `workshop` and its subgroup `CNC` → `Mills` over the API kept every id and moved the folders. Not checked: the popover in the browser, an agent actually being told. Not committed or released.

## 2026-12-18: D30 several active runs at once

- Why only one showed: the console had a single active slot and Start was blocked while it held a run. Now a started run keeps going when another item takes the slot. New `State.also` (core/store.rs; `Console.also` in get/set_console): runs beside the slot. Front end (main.js): `park()` moves a started run to `also` (an unstarted one still goes back to the queue front), `focusRun()` brings one back into the slot to review/send back/see its pane, `promoteRun()` lets one take the slot when it frees up (accepted, cleared). A new "Also running" list (#also) sits under the active slot, one row per run with its live status; the Running column counts them; Start in the side panel, Start together and dock no longer refuse while a run is active.
- Review, Accept and Send back still act on the slot, so to decide an "also" run, click its row first (deciding its card from the kanban Review box also frees it). `hotswap log` / handoff snapshot / move-to-Review now pick the started run in the project that matches the caller's `TMUX_PANE`, else the slot's, else the first (cli.rs `running`).
- Checked: core tests 82 pass; on a fixture, set_console/get_console round-trip with 1 active + 2 also, and the list renders in headless Chromium. Not checked: actually starting two agents (it would launch real agents), clicking a row to swap, auto-advance of the queue while another run is "also" (queue still waits for the slot's run to hand off), a finished "also" run has no alert until focused.

## 2026-12-18: D25 isolate a group

- New app/src/isolate.js (+ small hooks in board.js, racks.js, style.css). Double-click a shelf's name sign, or a group's floor rectangle/tab, to open it alone: the shelf is removed and its carts lie flat on a stage, the camera frames them, and the rest of the board is drawn blurred and dimmed behind (two render passes: surroundings into a CSS-blurred 2D canvas under the now-transparent WebGL canvas, then the group crisp on top). Esc or a click on the empty table goes up one level: a subgroup (floor style) to its parent group, then to the board. Switching group style leaves it.
- "As last left there": with shelves, each cart's flat spot (relative to where the shelf stood) is saved in localStorage `hotswap.isolated` on leaving, and used next time; the first time they get a grid block. Carts that were racked go back into the shelf on leaving; ones that were loose return to where they were. In floor style the carts are left where they lie.
- Checked in headless Chromium on a fixture (port 8683, stopped): shelf double-click, blurred surroundings, Esc back to the racks; floor style: double-click on the CNC subgroup tab, click outside goes up to machines. Screenshots in /tmp/<scratch>/hs-d25/.
- Not checked: dragging carts inside an isolated group, a board refresh or new cart arriving while open, touch/mobile, a second leave-and-reopen cycle. Flat poses are saved to the board while open, so closing the tab mid-isolate leaves the carts flat inside the shelf footprint (they re-rack on load) or loose if moved outside it. Not committed or released.

## 2026-12-18: D29 folders with spaces

- The report was truncated ("…Putting it all in quotes also fails"), so I read it as the Settings › Projects folder entry. Checked first: a root and project folders with spaces (`my root/My Projects/Big App`) already scan, show git and plan items, and create projects fine through HOTSWAP_ROOT, so spaces themselves weren't the problem. What failed was the typed entry: quotes were kept literally, and a path that didn't exist was saved silently (the board then empties after a restart).
- Fix: core `clean_path_input` (strips spaces, one pair of quotes, `\ `) used by `resolve_root` for the setting and HOTSWAP_ROOT; new `root_from_setting` + `check_root` command; Save now checks the folder, refuses one that doesn't exist ("Not a folder: <resolved path>") and says to restart. Tests: core 81 pass (cleaning cases); check_root checked with curl on a fixture (quoted path with a space, missing folder, `~`).
- Not found: any other place a space breaks. If the failure was somewhere else (a project whose folder name has a space not starting an agent, say), I need the exact steps. Not committed or released.

## 2026-12-18: D27 show only recently active projects

- Top bar: an "Any time / Active: 1 day … 1 year" dropdown (#activeFilter, remembered in localStorage `hotswap.activeWithin`). Projects older than that are hidden (not dimmed) on the board, and a group or subgroup with none left disappears with its rack or area; Tidy skips them. The phone list honours it too.
- "Active" = the newest of the repo's last commit/checkout (.git/logs/HEAD mtime), the plan/record files' mtime, and the project's latest Hot Swap history entry (core/src/board.rs `last_active`, new `Card.last_active` unix seconds; store.rs `parse_utc`). A project with none of those counts as old. mtimes can be touched by a git pull or editor save, so "active" is approximate.
- Core tests 80 pass. In headless Chromium on a fixture: "1 day" left the one project with a fresh plan (the shelf shrank to it, "1 of 14 folders"), "Any time" showed all 14. Not committed or released.

## 2026-12-18: D26 stack drop and neighbour lift

- Stack: dropping a held cart on the upper-centre band of a cell puts it on top of what's in the cell. A cell is now a list of carts, bottom first; each stacked cart sits one cart-thickness (+0.03) further out along the board's normal (racks.js `slotPose`, `c.slot.k`), so a stack looks like carts piled on the shelf, the top one's label showing. Saved in `layout.order` as the cell's names joined by a tab. Picking one off a stack leaves the rest; dropping back on its own cell re-stacks.
- Lift: while a held cart hovers a spot, the carts it would land beside rise toward the viewer and settle back (racks.js `stepLifts`: the two carts flanking a gap by 0.2, a swap target by 0.3, a stack target by 0.15), eased per frame; visual only (the cart's `inner` mesh), physics untouched.
- Checked in headless Chromium on a fixture (port 8670, stopped): dropping on the upper centre stacked it and saved `packtrack<TAB>gaugeline`; the hover tint and a small lift were visible. Core tests 79 pass.
- Not checked: stacks of three or more against the shelf above, a stack when the shelf is tidied or rebuilt, dragging a stack's top cart on touch. Not committed or released.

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

## 2026-12-18: D40 and D43 stuck as running

- Found: the plan marked D40 and D43 `(doing)` but the console had no active run, no queue, and no agent session worked in the project. D40 was finished (a1b2314, accepted) but its line was never ticked; D43's agent was gone with no handoff and no commits (its tmux pane was later reused by another run). Nothing records the plan line when an agent exits, so the card stayed in Running.
- Fixed by hand: D40 ticked, D43 back to To do.
- Countermeasure (main.js `orphaned`): a Running card with no console entry, no squad ticket and no live agent in its project shows a "no agent" note with a Back to To do button. Deliberately not automatic: it writes the plan, and the check is per project (any live agent there hides the note). Built; not tried in a browser.

## 2026-12-18: D43 Ollama run path checked against Herd
- Checked with the saved setting (`https://<herd-host>`, and `http://<herd-host>:11435`): `codex exec --oss --local-provider ollama` with `CODEX_OSS_BASE_URL=<url>/v1` + `OLLAMA_HOST` (what Hot Swap launches) answers from `qwen4:latest` through Herd; `claude -p` with `ANTHROPIC_BASE_URL` does too. So the launch command and base URL are right.
- Bug fixed: with no model chosen, Codex fell back to its own default (gpt-oss:20b), which Herd doesn't have; only the Claude harness got the first listed model. `start` now gives both the first model the server lists.
- Not done (from the local-LLM notes): queued/loading/thinking states on the card, context size (notes advise 32k+; Herd pins small contexts for native requests, /v1 has no field), Herd request tags. Not run: a full tmux run from the card.

## 2026-12-18: D45 mobile UI expansion
- Two coder/adversarial-review rounds (Sonnet agents), front end only. New `app/src/mterm.js` (Terminal tab: input line + Send, two-row key bar with More, finger-drag scrolls tmux history, "scrolled back · tap to go live" pill, sits above the on-screen keyboard); `mobile.js` (⋯ row and card menus, long-press, kanban column strip, Queue badge for questions, history back-stack so Back closes the top layer); `style.css` part 2 (44px targets, 16px fields, bottom-sheet menus/dialogs, Settings ✕ reachable, landscape layout); hooks in main.js/term.js/index.html (`viewport-fit=cover`). Desktop unchanged apart from the item dialog title no longer repeating the id.
- Checked in headless Chromium (390x844, 844x390, 320x568, touch) on a fixture: list, groups, kanban, card edit/move/queue, review accept/send back, answering questions, settings, terminal in a real tmux pane; no horizontal overflow; reviewer verdict SATISFIED after round 2.
- Not checked: a real phone, the on-screen keyboard (`visualViewport` by code reading only), iOS long-press/safe areas, hardware Back on a real browser, several running agents in the session list, appearance settings/tutorial on mobile. Known minor: in landscape the Decisions/Review/Done tabs sit off-screen until scrolled; an unidentified 404 on load (also on desktop).

## 2026-12-18: D46 Tidy ignores what the date filter hides
- Cause: `board.tidy` kept every cart that was visible or not hidden, so projects hidden only by the date filter were still packed into shelves and the grid, leaving gaps. Now they are left out like hidden ones (they go in the row below, as hidden ones do; empty shelves were already skipped by `groupActive`). One line in board.js.
- Front end builds. Not run in a browser (3D scene, no harness check), so the packing itself is unseen. Not published.

## 2026-12-18: D47 rack collisions use the rack's real position
- Cause: `moveRack` ran the push (`settle`) on the pointer's target, so a rack in the way was shoved when the pointer reached it, before the dragged rack (which lags by its weight) got there; the dragged rack could also be placed by `apart` from the pointer.
- Now `moveRack` only sets the pull target. Each frame `collide` (racks.js, after the rack step) looks at the footprints where the racks really are: an overlapped rack is shoved out the short way, chains three deep, first touch is a hit (momentum, cart shock); if one can't give way the dragged rack is stopped there and loses its speed into it. A shoved rack's goal follows where it was pushed, and a dropped rack rests where it got to. `settle`/`apart` removed.
- Checked in headless Chromium with a scripted drag of one rack through another (fixture, temporary debug hook removed): the dragged rack trailed the pointer by up to 3 units, the other rack moved only on real contact, 0 overlapping frames, both rested apart after release. Not checked: a rack that can't give way (blocked path), real mouse feel, undo of a shoved rack (history records goals; pushed racks are saved from their goal), carts popping out on hits. Not published.

## 2026-12-18: D49 shelf grid picker
- Right-click a group › Shelf grid size now shows a clickable grid (12×8 or larger): filled cells = the projects in it, outlined = free slots, hover previews a size and says "5 × 3 = 15 slots · 4 projects in it · 11 free" (red "n too few" when too small). Click sets columns/rows; the number boxes still work and update the picture. Save is off while the size is smaller than the project count, picks that are too small are refused, and a save with both set is raised to fit (`main.js` `editShelfGrid`, picker styles at the end of style.css). Subgroups show their top-level group's columns and can't change them.
- Checked in headless Chromium on a fixture (hover text, click filling the boxes, screenshot); the first version rebuilt cells on every hover and broke hovering, now cells are built once per size. Not checked: a subgroup's dialog, grids over 12 columns, touch, "Back to automatic". Slots count direct projects only (stacked carts in one cell would allow fewer; not handled). Not published.

## 2026-12-18: D48 shelves rotate and topple (owner chose option C)
- Behaviour: an off-centre hit between shelves spins them (yaw, damped, kept); a hit that changes a shelf's speed by more than 4.5 u/s (scaled up with what's in it) knocks it over toward its nearest side: it tips about that bottom edge (falling with a small bounce), every cart in it is thrown out the way it falls, and it stays down. Right-click a top-level shelf › Turn shelf 90°, Straighten shelf, Stand shelf up (it swings up; the carts stay where they fell). Tidy squares every shelf and stands it up.
- Code: `racks.js` only for the front end (new `tiltG` group under the holder so the mat stays flat; `apply`, `ext`/`obb`/`rect`, `inside`, `slotPose`, `aim`, `topAt` work in the turned/tipped frame; collisions are now rotated-rectangle SAT with contact points; `hit` adds yaw impulses and the topple test; `topple`, `spill`, `standUp`, `turn`, `stepTurn`, `saveTurn`), 3 items in the context menu in main.js. Saved in the top-level group's layout as `yaw` (radians) and `fallen` (1 front, 2 back, 3 left, 4 right): `GroupLayout` in core/store.rs and `set_group_layout` in commands.rs. Core tests 88 pass.
- Checked in headless Chromium (fixture, temporary hook removed): turning 45° turned the shelf and its carts together (cart pose equals slot pose), a drag into a shelf gave it a spin (yaw 0.83 rad) and saved it, a forced topple threw all 4 carts out and tipped the shelf to 90°, the fallen state survived a reload (carts loose, not re-racked), Stand up saved `fallen` back to null. Screenshots d48a/c2/d in the scratch dir.
- Not checked: a real mouse drag hard enough to topple on its own (the scripted fast drag spun but didn't topple; the threshold may need tuning), Tidy with turned or fallen shelves, the new menu items by right-click, undo (history stores only position, so undo ignores turns), dropping a cart onto a turned shelf, subgroups, performance with many shelves. Fallen shelves still collide as a rectangle, not as the tilted solid. Not published.

## 2026-12-18: D56 limit guard toggle in the usage bar
- The usage panel's Limit guard section (limitPanelHtml, main.js) now has an on/off switch
  next to its heading; flipping it calls `setLimitGuard` with the saved threshold and redraws
  the panel (switch styles at the end of the #usagePanel block in style.css). The off-state
  hint no longer says "Turn it on in Settings › General" since the switch is right there.
- Checked in headless Chromium (fixture, both states screenshotted): the switch shows on/off
  and moves. Not checked: the flip against the live server (settings.json save path), a hold
  that is active while the guard is switched off, mobile (the panel is hidden there anyway).
- Note: `app/index.html` picked up an unrelated change (a hidden Codex meter in #vitals)
  during this session, not from this run.

## 2026-12-18: D110 limit guard stale holds + held indicator
- Review (core/src/limits.rs): usage readings already settle past-reset windows to 0, so a *hold* clears at the reset. Stale entries came from paused records: they stayed listed up to 24 h when the session was gone or had no tmux pane, and stayed until the reset after the guard was switched off. Fixed: KEEP is 2 h; with the guard off, `tick` treats every paused session as due. Test `disabled_guard_makes_paused_sessions_due`.
- Indicator (main.js dispatchQueue, style.css): a queued task with no agent while a hold exists now reads "limit guard: <Agent> held until <time>" (amber, pause glyph, tooltip) on the queue row and in the scheduler status.
- Checks: core limits tests 4 pass, app build ok, JS tests 23 pass. Not checked: the indicator in a real browser against a live hold; a reset passing while the app runs.

## 2026-12-19 G8 Deploy button opens its terminal, abort X, right-click view/abort

- `main.js`: while a deploy runs, the Deploy button is no longer disabled: clicking it opens the deploy session's pane (`viewDeploy`), and a ✕ beside it (`abortDeploy`) closes the pane through `confirmPaneClose`, then drops the tracked deploy so the button resets. The deploy's card in the column (`data-deploy` on `strayCard`) has a right-click menu: View terminal / Abort deploy. In the first seconds before the session lists, both say it's still starting.
- Checked: front end builds, JS tests 37/37. Not checked in a browser against a real running deploy (the fixture has none), and the Queued column has no deploy card of its own: the menu is on the running deploy's card.
- Handoff: ready for Review.

## 2026-12-19 D108 Complexity estimation in the scheduler

- `classify()` in `app/src/router.js` now scores signals instead of taking the first keyword hit: expert/heavy/work/light word counts, breadth (3+ files named, 4+ list steps, "all/every/across"), hedges ("small", "minor") that talk a tier down, and a +1 for work sent back with feedback. "scheduler" no longer forces High, since many items here mention it. Model choice per tier is unchanged, so it follows the new tier.
- Tests: one new router test; JS 38/38. Not checked: the new tiers against the real queue in a browser, or how far the word lists and thresholds are right for other projects.

## 2026-12-18 H2 Parallel agents within a project

- `store.rs` `QueueRef.par`: parallel-group tag. `main.js` `applyQueueOrder` tags every group of 2+ from the queue-ordering agent; `dispatchQueue` lets items sharing a tag start together in one project (`overlap`), only when no earlier unstarted item of the project is in another group and no limit-guard hold is active. The agent cap and pace checks in `route()` still apply, so completion of running work keeps priority near usage limits.
- Tests: core 119 ok, JS suite run, front end and web build. Not checked: a live queue with a parallel group; `router.js` untouched (claimed by another run). Not committed.

## 2026-12-18 D109 Scheduler pick order

- New `app/src/order.js` `chooseNext()`: among tasks that can start now, picks by the setting `queue_order` (Settings › General › Agents › "Scheduler picks"): queue order (default), simplest first / most complex first (router `classify` tier), newest / oldest first (plan number in the item id; queue items have no queued-at time), grouped by category (project + id letter prefix, i.e. plan section, in order of first appearance in the queue) or automatic (queue order, simplest first once any plan window is 60% used). The queue itself isn't reordered; ties keep queue order.
- `store.rs` `Settings.queue_order`; `dispatchQueue` collects all startable candidates instead of taking the first. 5 new JS tests (JS 43, core 119 ok), front end builds.
- Not checked: the select in a browser or a live queue. "Newest/oldest" is by plan number, so items without a numeric id fall last/first. Not committed.

## 2026-12-18 H3 Near-duplicate check when queueing

- New `app/src/similar.js`: `similarity()` (word overlap of labels, plan id and filler words ignored) and `findSimilar()` (same project, different item, threshold 0.75 against queue, active slot and runs going beside it). `main.js`: queueing one item asks to confirm when it reads almost like a queued/running one; "Add all to queue" skips such items and names them in its toast. Exact same item was already refused.
- Tests: 2 new JS tests (JS 45), front end builds. Not checked in a browser; 0.75 is a guess, and items from different projects are never compared. Not committed.

## 2026-12-18 D73 Permission prompts call for attention

- Cause: Claude's registry (and Codex's flags) don't always report a permission prompt, so the session stayed "busy"/"idle" and nothing flagged it. `sessions.rs` `list()` now reads the last ~14 non-empty lines of each busy/idle session's tmux pane; a question phrase ("Do you want to…", "Would you like to run…") plus an answer marker ("1. Yes", "Esc to cancel", "(y/n)"…) sets status `blocked` and `needs` = "permission for a tool call". Test: `permission_prompts_are_found_on_screen` (core 120).
- `main.js` `markPermission()` (also called after each sessions poll and `renderConsole`): adds `perm` to the active slot, the "also running" row and the kanban card of a run whose session is blocked on permission. `style.css`: yellow border/tint and a small bounce every 4 s (off with reduced motion). It counts as "waiting on you" everywhere `blocked` already does (lights, tags).
- Not checked: against a live permission prompt in a real pane, in a browser, or in the phone UI; the phrase lists are from memory of the prompts' wording and may miss variants. One tmux capture per busy/idle pane per poll is the extra cost. Not committed.

## 2026-12-18 D92 Tidy puts active projects in the centre

- `groups.js`: `tidyLayout` ranks by `card.last_active` (already on every card). Inside a grid the cells nearest the middle go to the most recent carts; blocks (groups, subgroups, the loose grid, racks) are packed in `middleOut()` order, so the group with the newest work (its members' newest, or its own) lands in the middle of its parent and staler ones sit around it. Ties and carts with no activity fall back to name order.
- Tests: `app/test/groups.test.js` (3; a first strict "nearest the centre" assertion failed because an even-width row has two equally central cells, so it now accepts either). JS 48, front end builds.
- Not checked: how it looks on a real board (screenshots with the harness), the non-grouped tidy path (`board.js` still sorts by name when no groups exist) or racks' inner order. Not committed.

## 2026-12-18 D86 Edit a card's title after it leaves the queue

- Read the paths: double-click editing (`editCard`, D46) already allows To do and Queued cards, and `toColumn` dequeues and sets Ready, so a card moved out of the queue should edit. I did not reproduce a case where it doesn't (no browser run), so the cause of the original report isn't confirmed. Candidates I ruled out by reading: the dblclick guard (only running/done/review cards are refused) and `records::set_title` (only refuses a moved line).
- Changes anyway: right-click a To do or Queued card → "Edit text" (the double-click was the only desktop route); `set_item_title` (commands.rs) now refreshes the cached title on the active slot and runs beside it, not only the queue, and the front end reloads the console in those cases too.
- Tests: JS 48, core ok, web and front end build. Not checked in a browser. Not committed.

## 2026-12-19 D115 Double-click a done card opens its history

- `main.js`: the kanban dblclick handler, for a Done card, calls `openCardHistory(key)`: History tab, that card's entries get `histhl` (style.css), first scrolled into view. `state.histFocus` is cleared right after the render.
- Tests: JS 67 pass, front end builds. Not checked in a browser.

## 2026-12-19 H16 Sessions stuck with "no plan card"

- Cause: `strayAgents` (main.js) accounts for a project's live agents by count (the `(doing)` cards, console panes and running tickets each cover one session; the rest are strays). A run that has handed off moves its card to Review and leaves the console slot, so its session (idle at the prompt, kept up to 60 min for send-back, or indefinitely when "Tidy up automatically" is off, its default) no longer matched anything and appeared as "no plan card" in Running. The count also pairs by order, so a stray can displace a real run's slot.
- Fix: `phonemodel.handedOff(s, items)`: an idle session named `Hot Swap: <id> …` whose card is in Review or Done is excluded from the strays. Test in `phone.test.js`. JS 68 pass, front end builds.
- Not done: the idle panes still linger until Unstick or Tidy closes them (Tidy is off by default); side tasks and codex sessions named differently still count by number. Not checked in a browser or against live sessions. Not committed.

## 2026-12-19 G16 Set an empty phase as active

- Cause: `records::read` handed a named active phase over to the next phase with open items whenever it had 0 open cards, so an empty phase (just added, to be filled) snapped back. Now only a phase with 0 open and at least 1 done is handed over; one with no cards stays active. The toast in `main.js` matches.
- Tests: `active_phase_set_and_traversed` extended; core 142 pass, front end builds. Not checked in a browser.
- Deliberately kept: a fully completed phase still hands over when set active (otherwise finishing a phase's last card would never advance). Say if you want that overridable too. Not committed.

## 2026-12-19 G14 Promote web-server to main on GitHub

- `origin/main` was an ancestor of `web-server`, so it was a fast-forward: `git push origin web-server` (38 unpushed commits) then `git push origin web-server:main` (1175d47..1d2e3aa); the pre-push hook passed. Local `main` was moved to the same commit and now tracks `origin/main`. GitHub's default branch is `main`.
- Only committed history went up. The working tree still holds uncommitted G15/G16 work (commands.rs, main.js, owner.rs, records.rs, plan/), left for review.
- `upstream/main` is untouched; the "main tracks upstream" lines in CLAUDE.md and CLAUDE.local.md are now out of date (upstream PRs, E1-E3, should branch from `upstream/main`).
- Send-back verification: GitHub reports `main` as the default and both fork branches at `1d2e3aa`. Direct lookup needed loopback-independent network access after the sandbox DNS lookup failed. Git confirms the old `main` commit `1175d47` is still in the new history and the two local branches have identical trees. The G15/G16 edits are still in the worktree, and the project's Hot Swap chat and owner to-do list are readable. No pre-promotion data snapshot was available for a full comparison. Handoff for Review.

## 2026-12-19 I2 Verify local desktop build and GitHub Actions

- `npm run tauri -- build` built the frontend successfully, then the Linux desktop build stopped in `libdbus-sys`: `pkg-config` could not find `dbus-1.pc` (install `libdbus-1-dev` to proceed). A first `cargo tauri build` attempt was invalid because Cargo's `tauri` subcommand is not installed; the npm Tauri CLI is present.
- `gh run list --repo npolanosky/HotSwap --limit 5` could not connect to `api.github.com`, so GitHub Actions run results remain unverified. No code/workflow edits made; existing workflows already cover CI on Ubuntu/macOS and release builds for Linux/macOS.
- Handoff: local desktop build blocked on missing system development package; Actions lookup blocked by network connectivity.

## 2026-12-19: D117 squad research and error check

- Squad = Hot Swap's multi-agent mode (decision 0013, core/src/squad.rs): a lead splits a project's work into tickets; each ticket's worker (Codex or Claude) runs in its own git worktree on branch `squad/<job>`, never commits; lead `squad merge` (or the user's accept) commits and merges into the checkout; items go to Review. State in `<data>/squad/<project-id>/` (tickets, events.jsonl, worktrees).
- Errors found in the squad event logs (read-only): (1) 2026-12-18 20:07-20:09, codex workers d63 and d78 failed with "usage limit reached" (reset 4:36 PM), also a stream-disconnect retry; the lead switched them to claude tickets d63c/d78c. Provider quota, not a bug. (2) d78c merge conflicted with D77 (CSS append in the same file); squad aborted the merge and kept the branch as designed; merged by hand. (3) Another project's tickets D23/D24/H4 are still `planned` with no worktree: the lead's note says the worker could not start until .git was made writable (sandbox), and it never ran. (4) An earlier crash: squad watchdog test ran `kill -KILL -<pid>` = kill(-1), killing all the owner's processes; fixed with `kill -s KILL -- -<pid>`.
- Not found: no squad errors in the web server journal. Not changed: no code.
- Handoff: no code fix needed. Possible follow-ups: auto-switch a worker to the other provider on a limit failure (H17 does this for sessions), and stale `planned` tickets D23/D24/H4 need a run or cleanup by the owner.

## 2026-12-19 I1 Standalone macOS/Linux build check (send-back run)

- Linux, built: this host has the WebKitGTK runtime but none of the `-dev` packages and no sudo, so the 66 missing `-dev` packages that build.sh's apt line needs were fetched with `apt-get download` and unpacked into a scratch sysroot (versions match the installed runtime; pkg-config prefixes rewritten). With that, build.sh's Linux steps (`npm install`, `npx tauri build --no-bundle`) on a clean `git archive HEAD` export finished in 1m13s with 0 warnings; the binary links the system libwebkit2gtk-4.1.
- Linux, runs: launched under a scratch Xvfb on a make-fixture board (HOTSWAP_DATA/ROOT, scratch HOME and TMUX_TMPDIR). The window opened, the 3D board drew the fixture's cards and the first-run tour came up. Stopped everything afterwards, including a private D-Bus session that the launch had autolaunched.
- macOS: there's no Mac here. `cargo check --target aarch64-apple-darwin` and `x86_64-apple-darwin` both pass for hotswap-core (with tests) and the desktop crate, with 0 warnings. One objc helper's C build script had to be stubbed because only type-checking was possible. Upstream's v0.7.5 release run (2026-12-17) built macOS arm64, macOS x86_64 and Linux, but this branch is 170 commits ahead of that tag, so Mac linking and running on HEAD are still unproven.
- Findings: build.sh's apt list is complete (libdbus-1-dev comes in through the GTK `-dev` chain; I2's `dbus-1.pc` error was this host missing every `-dev` package). Upstream CI's ubuntu job times out at 20 min on every recent push; macOS CI passes. The fork has no Actions runs, because CI fires only on `main` pushes and PRs. Some Linux-only `/proc` paths degrade on macOS: `daemon_running` always reports true, and Ollama-route sessions aren't recognized. Neither affects the build.
- Handoff: Linux is verified end to end. macOS compiles, but a real Mac build (or a release-workflow run on this branch) is still needed to prove linking, bundling and launch.

## 2026-12-19: D117 send-back (squad review and improvements)

- Ran two opus reviewers (code/functionality, UX/discoverability), read-only.
- UX (app/src/main.js, README.md): one name ("Run as squad" / "Start squad"; README gets a Squads section with prerequisites and the three steps); Squad tab always visible with an explanatory empty state; failed tickets count in the tab badge; the scheduler now pauses as soon as one queue row is selected (it paused only at two, so auto-start could take a row mid-selection).
- Core (core/src/squad.rs, cli.rs): a spawn/write error after `running` now sets the ticket `failed` with the reason (it stayed `running` forever); worker stderr goes to `worker.err` and its tail into the failure note; Codex errors show the message, not raw JSON; Codex workers get the squad log dir writable (`squad say` failed in the sandbox); merge failures include git's output; `squad run` marks the ticket `failed` when the worktree can't be made (a sandboxed Codex lead left tickets `planned` with no trace).
- Verified: cargo test -p hotswap-core 143 pass, node tests 66 pass, front-end and web build pass. Not tried in a browser or with a real worker; no new unit tests for the new failure paths.
- Not done (from the reviews, for the owner to choose): auto-fallback of a Codex worker to Claude on a usage limit; having the server (not the lead's sandbox) spawn runners; resolving merge conflicts by sending the ticket back to its worker; `clean` leaving the ticket name unusable; `squad merge` leaving PLAN.md uncommitted; Codex-missing check in the start form; toast on failed ticket; 20 min idle kill of long silent commands. Not committed or released.
