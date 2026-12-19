# Hot Swap (the owner's fork): notes for agents

@CLAUDE.local.md

**This file is committed to a public repo.** Machine-specific details (host and server names, absolute paths, ports, the user's name) live in `CLAUDE.local.md`, which is not committed. Never write them into any tracked file (code, plan/, commit messages): use placeholders such as `<repo>`, `<harness>`, `<server-host>`. A pre-commit/pre-push hook refuses them (patterns in `.git/hooks/sensitive-patterns`).

Fork of Seglectic/HotSwap: `origin` = npolanosky/HotSwap (push here), `upstream` =
Seglectic/HotSwap. Work on branch `web-server` (or a branch off it); `main` tracks upstream.
The plan, progress log and decisions are in `plan/` (Hot Swap's own format,
docs/plan-template.md). This file and `plan/` are fork-only: keep them out of upstream PRs.
Keep code changes upstream-friendly: small hooks in existing files, new logic in new modules,
the surrounding style (terse comments that say why).

## Safety (this machine: <machine>, Ubuntu 24.04)

- `kill -SIG -<pgid>` (procps-ng 4.0.4) runs as kill(-1): it kills EVERY process the owner owns,
  his tmux session included. Always `kill -s SIG -- -<pgid>`. Never `pkill`, `killall` or
  `pkill -f`. Stop only processes you started, by the PID you saved when starting them.
- The live server is not yours to touch: no `systemctl --user … hotswap-web`, nothing under
  `~/.local/share/hotswap-web/`, nothing on the live server's port. Don't run `tools/web/publish.sh` or
  `install.sh` unless the owner asks for a release.
- Never point a test server at the real data (`~/.local/share/hotswap`) or real projects: use
  `HOTSWAP_DATA` and `HOTSWAP_ROOT` on a fixture (below).

## Layout

- `core/`: the Rust library (scan, records, store, sessions, squad, …). Groups: `scan.rs`
  (`key_for`, `can_be_group`, group set), `store.rs` (`ProjectMeta.group`), `board.rs` (Card).
- `app/src-tauri/src/commands.rs`: every command; `main.rs` (desktop) `include!`s it, and so
  does `web/src/main.rs` against a small `tauri` stand-in. A new command needs adding to
  `generate_handler!` in main.rs; the web server picks it up by itself (web/macros).
- `web/`: hotswap-web (axum): sign-in, `/api/invoke/<cmd>`, `/api/channel/<cmd>` (WebSocket),
  `/api/_server*` (releases, install, restart, auto-update).
- `app/src/`: front end. `api.js` = transport (Tauri or HTTP). `board.js` = Three.js scene.
  `groups.js` = group floor areas + tidy layout. `rack.js` = rack model (its header comment is a
  contract). `racks.js` = racks on the board. `web.js` = browser-only Settings › About › Server.
- `tools/web/`: `install.sh` (first install), `publish.sh` (make a release).

## Build and test

    npm --prefix app ci && npm --prefix app run build  # front end → app/dist
    node --test app/test/*.test.js                     # front-end tests
    cargo build -p hotswap-web                         # web server (debug)
    cargo test -p hotswap-core -p hotswap-web           # Rust tests
    cd app && npx tauri build --no-bundle               # requires Tauri's native libraries

Dev server on a fixture (port of your own, not the live port):

    F=/tmp/<scratch>/hs-dev
    "<harness>/make-fixture.sh" $F
    HOTSWAP_ROOT=$F/root HOTSWAP_DATA=$F/data ./target/debug/hotswap-web --port 8659 --no-auth --dist app/dist > $F/log 2>&1 & echo $! > $F/pid
    "<harness>/mark-groups.sh" 8659
    ...
    kill "$(cat $F/pid)"

Screenshots: `_harness/shot.mjs` (headless Chromium; `--use-angle=gl-egl` is the flag set that
gives WebGL here). See `_harness/README.md`.

## Releases (manual)

`tools/web/publish.sh --note "what changed"` builds the checkout into
`~/.local/share/hotswap-web/releases/<id>` and marks it latest. If auto-update is enabled, the server installs it automatically. Otherwise, the owner
installs it from Settings › About › Server. Only publish when asked. Commit before publishing,
or the release id gets `-dirty`. Commit messages end with
`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; git identity for this repo is
the owner's GitHub noreply address (already set in the repo config).
