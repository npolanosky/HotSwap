# Hot Swap

A local project board for your projects folder. Every folder is a cartridge on a 3D table; click one to see where you left off, drag work onto a console queue, start Claude Code, Codex or a local Ollama model on it, and review what comes back before anything is accepted.

It is local-first: no account, no server, nothing leaves your machine. Your projects stay plain folders and git repos.

## What it does

- **Board:** one cartridge per folder in your projects folder, with git status (clean, dirty, last commit) and the next step read from your plan files. A Sandbox case holds small experiments.
- **Kanban per project:** reads `plan/PLAN.md`, `TASKS.md`, `TODO.md` or a similar checklist and shows the items as cards (To do, Queued, Running, Review, Done). Moving a card edits that one checklist line.
- **Console:** an ordered queue and one active slot. Start runs an agent on the item in a tmux window, visible in the app's Terminal tab. A finished run lands in **Review**, where you accept it or send it back with a note.
- **Agents:** Claude Code, Codex, and Ollama (a local model, driven through Codex or Claude Code).
- **Run together:** split several items between agents in separate git worktrees.

## Install

Download the build for your system from [Releases](../../releases).

| System | Status |
| --- | --- |
| macOS (Apple Silicon, Intel) | Supported. The app isn't signed yet: after dragging it to Applications, right-click it and choose Open the first time, or run `xattr -dr com.apple.quarantine /Applications/Hot\ Swap.app`. |
| Linux (x86-64) | Supported. AppImage and `.deb`. |
| Windows | **Not yet.** It needs tmux, and currently runs agents with Unix tools. A Windows app that uses tmux and your agents inside WSL is the next piece of work; a fully native one may follow. |

### What you need installed

The app checks for these when it first starts and tells you what's missing.

- **tmux** and **git** (required)
- at least one agent: **Claude Code** (`claude`) or **Codex** (`codex`)
- optional: **Ollama** for local models (it runs through Codex or Claude Code, so one of them is still needed), and **Python 3** for the usage-meter and message-hook scripts

A first-launch tour covers the basics. Settings › General can install the `hotswap` skill (which teaches agents to post back to the board), the usage meters and the message hook for Claude Code. Each of those edits only its own entry, asks first, and keeps a backup of `~/.claude/settings.json`.

## Run it as a website

`hotswap-web` serves the same app to any browser from a machine that has your projects, tmux and agents (`web/`; it compiles the desktop app's commands unchanged). On that machine, from a checkout:

```
tools/web/install.sh                       # builds, installs to ~/.local/share/hotswap-web, starts a systemd user service on 127.0.0.1:8655
tools/web/publish.sh --note "what changed" # publish a new release; with auto-update on, the server installs it within ~10 s
```

Put a reverse proxy with HTTPS in front of it (it handles WebSockets for the terminals). Sign-in uses the token in `~/.local/share/hotswap-web/config.json`; each browser stays signed in for a year. Settings › About › Server shows the release, installs or switches releases, and turns auto-update on or off. The source checkout is only read at publish time, so work on it never touches the running server. For a dev server next to it: `cd app && npm run build && cd .. && HOTSWAP_DATA=/tmp/hs-dev cargo run -p hotswap-web -- --port 8656 --no-auth`.

## Where things live

- Projects: `~/Projects` by default; change it in Settings › General (or set `HOTSWAP_ROOT`).
- App data (ids, layout, queue, history): `~/Library/Application Support/hotswap` on macOS, `~/.local/share/hotswap` on Linux (or set `HOTSWAP_DATA`).
- Hot Swap writes into a project only on an explicit action: a card move edits one checklist line, a new card adds one, a colour change sets the folder's `Icon` in `.directory`. Projects you mark *external* are never written to.

## Plan format

`docs/plan-template.md` describes the `plan/` layout Hot Swap reads and writes (`PLAN.md` with phases and items, `PROGRESS.md`, `decisions/`). Other checklist files work too.

## Build from source

On macOS or Linux, this installs what's missing (Homebrew or your package manager, Rust, Node, tmux, Tauri's libraries), clones the repo, builds the app and starts it. On macOS it leaves `Hot Swap.app` in `HotSwap/target/release/bundle/macos`; on Linux the program is `HotSwap/target/release/hotswap`. It uses `sudo` on Linux for packages.

```
curl -fsSL https://raw.githubusercontent.com/Seglectic/HotSwap/main/tools/build.sh | sh
```

Prefer to do it by hand? You need Rust (stable), Node 20+, and Tauri's [platform prerequisites](https://tauri.app/start/prerequisites/):

```
cd app
npm install
npx tauri dev      # run
npx tauri build    # installers (.dmg, .deb, AppImage) in target/release/bundle
```

Tests: `cargo test -p hotswap-core`. Read-only probes: `cargo run -p hotswap-core --example scan|records|sessions|usage|deps`.

`core/` does all the work (Rust library), `app/src-tauri` is a thin Tauri layer, and `app/src` is the front end (`api.js` is the only module that knows about the transport, `board.js` is the Three.js scene).

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free to use, modify and share for any noncommercial purpose, including personal use, hobby projects, research and education. Commercial use needs separate permission. This is a source-available license, not an OSI-approved open source one.
