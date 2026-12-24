# Hot Swap

AI Disclosure: This project was built almost entirely with LLMs, and is in fact made specifically to manage LLMs, so obviously there's AI in use here. 
YMMV Disclaimer: This was made/adapted for my very specific setup and will likely not work for yours without adaptation. At this time it is being actively worked on and as such has not and will not in the near future be prepared for use by the general public on broader system and workflow configurations. You're welcome to do so yourself, I just won't be spending time doing that or writing decent documentation myself for a while yet. I'll update this blurb if/when that changes. 


End human verbiage, auto generated readme below. 
---------------------------------------------------------------------------------------------------------------------------------------

A local project board for your projects folder. Every folder is a cartridge on a 3D table; click one to see where you left off, drag work onto a console queue, start Claude Code, Codex, Ollama or SubQ on it, and review what comes back before anything is accepted.

Hot Swap stores its data on the machine running the desktop app or web server. Your projects stay plain folders and Git repositories. Selected agents receive the tasks you send them.

## What it does

- **Board:** one cartridge per folder in your projects folder, with git status (clean, dirty, last commit) and the next step read from your plan files. To keep experiments together, create a folder named `Sandbox` directly inside your projects folder. Double-click the Sandbox case on the 3D board, or tap **Sandbox** under **Tasks → Projects** on the phone. Each immediate subfolder is an experiment.
- **Kanban per project:** reads `plan/PLAN.md`, `TASKS.md`, `TODO.md` or a similar checklist and shows the items as cards (To do, Queued, Running, Review, Done). Moving a card edits that one checklist line.
- **Console:** queue work or dock a card in the active slot for a manual start. Concurrent runs appear under **Also running**. Open a live session’s **Terminal** tab to read output and type into tmux. A finished run lands in **Review**, where you can accept it or send it back with a note.
- **Queued tasks start automatically while a board is open**, using each agent’s configured permissions. Turn on **Settings → Agents → Queue → Auto-route queued tasks** for complexity and quota based model selection. This can send work to cloud providers. Pin an agent and model in the card’s **Description & agent** dialog to require them.
- **Agents:** Claude Code, Codex, Ollama (driven by Hot Swap's own agent loop, Codex or Claude Code), and SubQ Savant (through Codex or Hot Swap's own agent loop).
- **Squad (run together):** split several items between agents in separate Git worktrees. See **Squads** below.
- **Service status:** Claude and Codex show activity and plan usage. Ollama or Ollama Herd shows activity and whether the configured server’s model list is reachable. Open a service bar on desktop or **More** on phone for details.

## Phone layout

- **Inbox** shows questions, permission prompts, reviews, and your to-dos.
- A project’s screen searches cards and history, and adds, edits, moves and deletes your own to-dos. A card shows its history and attached files; a review also shows the code changes. The project’s ⋯ menu has **Commit all** and **Deploy** when they are turned on.
- **Agents** opens each session’s chat and interactive terminal.
- **Tasks** shows running and queued work, projects, and their cards. Select a phase when adding a card. Tap a card and choose **Edit card** to make changes where editing is available.
- The phone layout opens automatically when the window is 900 px wide or narrower. **More** opens service details and settings. Choose **Desktop layout** to keep the 3D board in a small window. Add `?m=1` to the URL to return to the phone layout.

## Install

Download the build for your system from [Releases](../../releases).

| System | Status |
| --- | --- |
| macOS (Apple Silicon, Intel) | Supported. The app isn't signed yet: after dragging it to Applications, right-click it and choose Open the first time, or run `xattr -dr com.apple.quarantine /Applications/Hot\ Swap.app`. |
| Linux (x86-64) | Supported. AppImage and `.deb`. |
| Windows | **Not yet.** It needs tmux, and currently runs agents with Unix tools. Windows users can connect to a Hot Swap web server from their browser. |

### What you need installed

The app checks for these when it first starts and tells you what's missing.

- **tmux** and **Git** on the machine running Hot Swap.
- **Claude Code** (`claude`), **Codex** (`codex`), or an **Ollama** server with a model. Built-in Ollama runs work independently of the two cloud CLIs, even if the setup check suggests installing one.
- **Python 3** if you use the Claude Code usage meter or message hook.

For local models, open **Settings → Agents → Ollama**. Leave the host blank for local Ollama on port 11434, or enter the full URL of a remote Ollama or Herd server. **Test** checks the address in the field and asks the configured model for a short reply. Select **Hot Swap (built in)** under **Runs with** to use the built-in agent.

For SubQ, install tmux and, unless you use the built-in agent, a recent Codex CLI. Save a key from the [SubQ console](https://console.subq.ai/) in **Settings → Agents → SubQ**. **Test** checks access to SubQ’s model API. Select **SubQ** in a Start, project or card picker to use Savant. To let the queue choose SubQ automatically, add it to a level under **Settings → Agents → Routing**.

The built-in agent (Ollama and SubQ) runs in auto unless you choose full access. In auto it goes ahead without asking, except before risky commands (such as `git push`, `rm -r`, `sudo`, `kill`, or changing a service with `systemctl`) and before writing files outside the project and `/tmp`.

The first-launch tour covers the desktop basics. **Settings → General → Agent skill** installs the skills used to report back, commit, and deploy. Under **Claude Code connections**, you can set up the usage meter and message hook separately. Each of these two integrations adds its own entry to Claude Code’s settings and keeps a backup.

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
- Project changes can update checklist lines and phase headings. Changing a cartridge colour can update the folder’s `Icon` in `.directory`. Mark a project *external* to keep its plan read-only in the board. You can still queue work for an agent in that project.

## Plan format

[The workflow charts](docs/workflow.md) show how a card moves from To do to Done.

[The plan template](docs/plan-template.md) describes the `plan/` layout Hot Swap reads and writes (`PLAN.md` with phases and items, `PROGRESS.md`, `decisions/`). Other checklist files work too.

## Build from source

On macOS or Linux, this installs what's missing (Homebrew or your package manager, Rust, Node, tmux, Tauri's libraries), clones the repo, builds the app and starts it. On macOS it leaves `Hot Swap.app` in `HotSwap/target/release/bundle/macos`; on Linux the program is `HotSwap/target/release/hotswap`. It uses `sudo` on Linux for packages.

```
curl -fsSL https://raw.githubusercontent.com/Seglectic/HotSwap/main/tools/build.sh | sh
```

Prefer to do it by hand? You need Rust (stable), Node 20.19+ on the 20.x line or Node 22.12+, and Tauri's [platform prerequisites](https://tauri.app/start/prerequisites/):

```
cd app
npm install
npx tauri dev      # run
npx tauri build    # installers (.dmg, .deb, AppImage) in target/release/bundle
```

Run these checks from the repository root.

```sh
cargo test -p hotswap-core -p hotswap-web
node --test app/test/*.test.js
npm --prefix app run build
```

Read-only diagnostics are available through `cargo run -p hotswap-core --example NAME`. Use `scan`, `records`, `sessions`, `usage`, or `deps` for `NAME`.

`core/` does all the work (Rust library), `app/src-tauri` is a thin Tauri layer, and `app/src` is the front end (`api.js` is the only module that knows about the transport, `board.js` is the Three.js scene).

## Card identity

In **Settings → General → Card identity**, set the name used on new cards. Each browser profile or device can have its own identity while everyone sees the same board. Add your GitHub username and commit email if you want eligible card changes to receive co-author credit through **Commit all**.

## Owner to-dos

Run `hotswap todo list` in a project to see open owner tasks. For actions or research only the owner can do, use `hotswap todo add "Check the hardware revision" --item A1`. Use `--phase "Exact heading"` to pick a phase directly. Omitting both uses the running card or active phase. A linked task follows its card when it moves.

The owner's tasks are consolidated on their own **For you** board, the first tab before the plan phases. It has user-workflow columns (**To do**, **Doing**, **Waiting**, **Done**) with drag-and-drop between them, an add form in **To do**, and each task's phase shown as a link back to that phase's board. The same tasks still appear under **For you** at the bottom of **To do** and under **Done** in the phase they were created in. These tasks stay in local Hot Swap data, outside the agent queue and the repository. They never pause a run. Use `hotswap ask "Question" --item ID` when work depends on an answer. Pass the full card key, such as `plan/PLAN.md#A1`, to target a specific parallel run.

## System diagrams

Each project window has a **Diagrams** tab for Mermaid charts and system block diagrams. When a project has no diagrams, choose Mermaid chart or Block diagram and select **Create from project**: Hot Swap starts an agent that inspects the repository and builds the first diagram as that type. The blank starter buttons remain available. Once created, use the rendered chart as an editor: click a block to edit its title, description, tags and colour, add or remove nodes and labelled links, filter nodes by text or tag, zoom the view (the buttons, or pinch / Ctrl+wheel; two-finger scrolling pans), or edit the Mermaid source directly. The diagram can also be exported as SVG. A diagram colour accents the canvas frame and its library swatch; each node’s colour styles its rendered block and feeds the role legend.

Mermaid source stays the source of truth. Hot Swap stores each project's diagrams in its own project data (outside the repository), and structured node metadata is ordinary Mermaid comment syntax:

```mermaid
%% hotswap-node api {"description":"Request entry point","tags":["backend","public"],"color":"#4f8cff"}
```

Saving a diagram compares its nodes and links with the previous save. Added or changed nodes automatically create or refresh one owner to-do, using the node's title, description, tags and colour. Link-only changes create or refresh a `connection` to-do unless an endpoint changed too. A newly created diagram establishes a baseline without creating tasks. To exclude a node, turn off its **Create/refresh a to-do** checkbox, set `"todo":false` in its metadata comment, or tag it `reference` or `ignore`. Removing a node or diagram clears its still-open generated to-dos; completed ones stay as history. An editor with a stale copy cannot overwrite a newer agent update: saving reports a conflict until it is reloaded.

Flowcharts and block diagrams get the visual node/link editor and automatic to-dos. Groups (`subgraph … end`) render on the canvas and are edited in Mermaid source. Other Mermaid diagram types render in the same tab and are edited as source only. Broken Mermaid is rejected before saving, and graphical edits have a local Undo until the diagram is saved.

Agents can read and update diagrams without touching product UI:

```sh
hotswap diagram list
hotswap diagram show ID
hotswap diagram add "Request flow" --kind block
hotswap diagram set ID --source /tmp/request-flow.mmd --description "Current request path"
hotswap diagram set ID --description none --tags none --color none
hotswap diagram remove ID
```

The tab's **Update with agent** button starts an agent beside the current task with instructions to inspect the repository and update the active diagram through those CLI commands. **Copy agent brief** copies the same instructions for an external agent. Agents started by **Create from project** or **Update with agent** appear under **Diagram agents** in the Console with their project, agent/model, live session status, **Open** and **Dismiss** controls. The row follows the agent’s session and leaves automatically after its handoff. Dismiss only hides the row; it does not stop the agent.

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

## Squads

A squad splits several plan items of one project between agents. A lead agent gives each item to a worker (Codex or Claude) in its own Git worktree on branch `squad/<job>`; workers never commit. You review each item and accept it (merged into your checkout), send it back, or discard it.

- **Needs:** a Git repo with at least one commit, plan items in one project, and the worker's CLI installed. Uncommitted changes are not copied into the worktrees.
- **Start:** queue two or more items, click them in the console Queue (this pauses auto-start), pick a worker for each, then **Start squad**.
- **Watch:** the project's **Squad** tab lists tickets and their stage (planned, running, review, done, failed) and the events log. A failed ticket (for example a usage limit) shows its reason there.

## How automatic routing works

Hot Swap estimates complexity from the title, description, and send-back note using local rules. To-do estimates are tentative. On each session poll the board considers queued work in order, skipping tasks that need a busy project, an unavailable provider or more quota. A docked task waiting for manual Start, a squad in the active slot, or selection of a batch pauses automatic dispatch. When automatic routing is enabled, the queue shows the planned agent and model. Hot Swap checks the pick again at launch.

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
