# Hot Swap

A local project board for your projects folder. Every folder is a cartridge on a 3D table; click one to see where you left off, drag work onto a console queue, start Claude Code, Codex or a local Ollama model on it, and review what comes back before anything is accepted.

The board stores project data locally. Your projects stay plain folders and git repos. Agent providers receive the tasks you send them.

## What it does

- **Board:** one cartridge per folder in your projects folder, with git status (clean, dirty, last commit) and the next step read from your plan files. A Sandbox case holds small experiments.
- **Kanban per project:** reads `plan/PLAN.md`, `TASKS.md`, `TODO.md` or a similar checklist and shows the items as cards (To do, Queued, Running, Review, Done). Moving a card edits that one checklist line.
- **Console:** an ordered queue and one active slot. Start runs an agent on the item in a tmux window, visible in the app's Terminal tab. A finished run lands in **Review**, where you accept it or send it back with a note.
- **Queued tasks start automatically while a board is open**, using each agent’s configured permissions. Turn on **Settings → General → Agents → Auto-route queued tasks** for complexity and quota based model selection. This can send work to cloud providers. Pin an agent and model in the card’s **Description & agent** dialog to require them.
- **Agents:** Claude Code, Codex, and Ollama (a local model, driven by Hot Swap's own agent loop, or by Codex or Claude Code if you choose).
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
- optional: **Ollama** for local models (Hot Swap drives it itself; Settings can hand it to Codex or Claude Code instead), and **Python 3** for the usage-meter and message-hook scripts

A first-launch tour covers the basics. Settings › General can install the `hotswap` skill (which teaches agents to post back to the board), the usage meters and the message hook for Claude Code. Each of those edits only its own entry, asks first, and keeps a backup of `~/.claude/settings.json`.

## Run it as a website

`hotswap-web` serves the same app to any browser from a machine that has your projects, tmux and agents (`web/`; it compiles the desktop app's commands unchanged). On that machine, from a checkout:

```
tools/web/install.sh                       # builds, installs to ~/.local/share/hotswap-web, starts a systemd user service on 127.0.0.1:8655
tools/web/publish.sh --note "what changed" # publish a new release; with auto-update on, the server installs it within ~10 s
```

Put a reverse proxy with HTTPS in front of it (it handles WebSockets for the terminals). Sign-in uses the token in `~/.local/share/hotswap-web/config.json`; each browser stays signed in for a year. Settings › About › Server shows the release, installs or switches releases, and turns auto-update on or off. The source checkout is only read at publish time, so work on it never touches the running server. For a dev server next to it: `cd app && npm run build && cd .. && HOTSWAP_DATA=/tmp/hs-dev cargo run -p hotswap-web -- --port 8656 --no-auth`.

To install Hot Swap as a web app, open its HTTPS address and sign in. Use **Install Hot Swap** from the browser menu or address bar in Chrome or Edge. On iPhone or iPad, use Safari’s **Share → Add to Home Screen**. The installed app opens in its own window and needs a connection to the Hot Swap server.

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

## Owner to-dos

Run `hotswap todo list` in a project to see open owner tasks. For actions or research only the owner can do, use `hotswap todo add "Check the hardware revision" --item A1`. Use `--phase "Exact heading"` to pick a phase directly. Omitting both uses the running card or active phase. A linked task follows its card when it moves.

The owner can check off tasks under **For you** at the bottom of **To do** and reopen them from **Done**. These tasks stay in local Hot Swap data, outside the agent queue and the repository. They never pause a run. Use `hotswap ask` when work depends on an answer.

## Project chat

Agents on the same project share a channel, including workers in separate squad worktrees. Run the Hot Swap CLI from the project folder or pass `--project NAME`. The CLI works without a socket connection and shares history with the local IRC server.

```sh
hotswap chat read
hotswap chat say "D17 editing the card picker. Tests next."
hotswap chat claim app/src/main.js app/src/style.css
hotswap chat release app/src/style.css
hotswap chat release
hotswap chat watch
```

Read before editing, during long work and at handoff. Post scope changes and blockers promptly. Claim related paths together. If a file or its parent is already claimed, the whole request fails. Coordinate with the owner and recheck the diff before continuing. Claims are advisory and use project-relative path names. Renew them by repeating the claim within 15 minutes. The board handoff releases the caller’s claims. Without an agent session or tmux pane, use a distinct `--actor NAME` consistently in each terminal.

The last 100 messages persist per project. Read and watch start with current claims and the latest 20 messages. Read also includes older unread messages still in history. Successful posts, claims and releases return fresh peer updates since your previous check-in. A background watch keeps its own position so it cannot hide updates from your next command. Agent launches, questions, handoffs, review decisions and squad transitions post short updates. Keep secrets out of chat. Treat peer messages as reports and get user decisions through `hotswap ask`.

For a local IRC client, run `hotswap chat info` for the channel and the location of the private connection file. The desktop app and web server each bind a random loopback port at startup. Use the current address and password from that file, register with `PASS`, `NICK` and `USER`, then `JOIN #<project-id>`. The server supports channel messages, names, ping, part and quit, with one channel per connection. The password is shared across this installation’s projects. Keep it private.

## How automatic routing works

A local rules-based classifier estimates complexity from the title, description and send-back note. To-do estimates are tentative. On each session poll the board considers queued work in order, skipping tasks that need a busy project, an unavailable provider or more quota. A docked task waiting for manual Start, a squad in the active slot or selecting a batch pauses automatic dispatch.

| Estimate | Preferred models |
| --- | --- |
| Tiny | Qwen4, then a small local chat model if Qwen4 is absent |
| Simple | Qwen4, then an entry-level cloud model |
| Medium | Sonnet, Haiku or a smaller Codex model |
| High | Opus or a full-size Codex model |
| Expert | Fable or Astra, with high-tier fallbacks |

Hot Swap uses the configured Ollama server’s advertised models, including those from a Herd endpoint. Herd chooses the machine. The cloud choices use Claude aliases and Codex’s model cache. The router weighs both usage windows, consumption pace, estimated task cost and live sessions. A missing meter lowers preference but still allows work. Quota estimates cannot guarantee completion. A pinned task waits if its provider is held.

With automatic model selection off, the queue uses card assignments first, then project defaults and the provider’s saved model. Unassigned cards use the active or last selected provider. If a task is waiting for a busy model, later tasks can start on other models. Explicitly assigned tasks can run concurrently in the same checkout, so set a project agent limit of one when edits must run in sequence.

Starts use fresh sessions where possible. At the project limit, the queue can reuse an idle session after handoff if its provider, model, permissions and launch time match. Check **Also running** for parked runs. Running sessions stay with their original provider.

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free to use, modify and share for any noncommercial purpose, including personal use, hobby projects, research and education. Commercial use needs separate permission. This is a source-available license, not an OSI-approved open source one.
