//! Start: run one agent on the active console item (decision 0008). It runs `claude` or `codex`
//! in the project folder, in your tmux window named after the project (a free shell pane, else a
//! new split), else in a window of the detached `hotswap` session (created if missing), so the run is visible, attachable, and picked up by the session code
//! like any other. The window and the agent's session name carry the item's number and a short
//! summary of it (D82), so a tmux window says what its agent is working on. Without tmux, Claude
//! falls back to `claude --bg`. Only ever called from an explicit click.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::Path;
use std::process::Command;

pub const TMUX_SESSION: &str = "hotswap";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Claude,
    Codex,
    /// SubQ Savant served by SubQ, with Codex as the harness.
    Subq,
    /// A local model served by Ollama. Driven by Hot Swap's own agent loop (`hotswap agent`,
    /// G7), so it needs no cloud agent and keeps working when they're rate limited; Settings can
    /// hand it to Codex (`codex --oss`) or Claude Code instead. Own default model and permissions.
    Ollama,
}

impl Agent {
    /// The name used in settings (`agent_modes`, `agent_models`) and history.
    pub fn key(self) -> &'static str {
        match self {
            Agent::Claude => "claude",
            Agent::Codex => "codex",
            Agent::Subq => "subq",
            Agent::Ollama => "ollama",
        }
    }

    /// The program that actually runs, for everything keyed on a session's agent: delivering
    /// messages, the installed skill, process detection. Ollama runs in Hot Swap's own loop
    /// (`ollama`) unless Settings › Agents › Ollama picks Codex or Claude Code and it's installed.
    pub fn harness(self) -> &'static str {
        match self {
            Agent::Subq => self.harness_full(None, setting("subq_harness").as_deref(), has_program),
            _ => self.harness_with(setting("ollama_harness").as_deref(), has_program),
        }
    }

    pub fn harness_with(self, choice: Option<&str>, installed: impl Fn(&str) -> bool) -> &'static str {
        self.harness_full(choice, None, installed)
    }

    /// `ollama`: Settings' Ollama choice; `subq`: Settings' SubQ choice. SubQ uses Codex when it's
    /// installed (unless Settings picks the built-in loop) and otherwise Hot Swap's own loop (D133).
    pub fn harness_full(self, ollama: Option<&str>, subq: Option<&str>, installed: impl Fn(&str) -> bool) -> &'static str {
        match (self, ollama, subq) {
            (Agent::Claude, ..) => "claude",
            (Agent::Codex, ..) => "codex",
            (Agent::Subq, _, Some("builtin")) => "ollama",
            (Agent::Subq, _, Some("codex")) => "codex",
            (Agent::Subq, ..) => if installed("codex") { "codex" } else { "ollama" },
            (Agent::Ollama, Some("codex"), _) if installed("codex") => "codex",
            (Agent::Ollama, Some("claude"), _) if installed("claude") => "claude",
            (Agent::Ollama, ..) => "ollama",
        }
    }
}

/// A string setting (`ollama_harness`, `subq_harness`), read straight from state.json (harness()
/// is called from places that don't hold the store).
fn setting(key: &str) -> Option<String> {
    let text = std::fs::read_to_string(crate::store::default_data_dir().join("state.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v["settings"][key].as_str().map(str::to_string)
}

/// Is `name` installed (PATH or the usual install folders)?
pub(crate) fn has_program(name: &str) -> bool {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
    crate::deps::find_in(name, &crate::deps::search_dirs(&home)).is_some()
}

/// `Default` leaves the agent's own settings alone; `Auto` lets it act without asking for
/// routine steps (Claude's auto mode, Codex's automatic approval review), never a bypass;
/// `Full` is the agent's own bypass (no permission prompts, and for Codex no sandbox), chosen
/// per run by the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Default,
    Auto,
    Full,
}

/// What Start did, kept with the active item.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Run {
    /// Started by the queue scheduler. Old and manually started runs default to false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub scheduled: bool,
    /// Model passed at launch. Unknown for old runs and handoffs to an existing session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub agent: Agent,
    pub mode: Mode,
    /// `hotswap:3`, or `background` without tmux.
    pub target: String,
    /// tmux pane id (`%41`), used to find the session again.
    #[serde(default)]
    pub pane: Option<String>,
    pub started_at: String,
    /// HEAD when the run started, for the review's "commits since" list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// When it was last sent back; handoffs before this belong to an earlier round.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_back_at: Option<String>,
    /// Paths that were already uncommitted at Start, so Review can tell them from the run's own.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dirty_at_start: Vec<String>,
}

/// D134: asks for the warnings the review screens show above a handoff.
const FLAGS: &str = "If you found the work potentially dangerous, a problem or conflict, or think a different approach is better, say so on log with --danger, --conflict or --recommend \"why\".";

/// The first message: the objective, then how to work in this repo.
/// `cli` is the path of the `hotswap` command (the app binary), which may not be on PATH.
/// `skill`: the `hotswap` skill is installed for this agent, so the posting-back conventions
/// live there and the prompt only names it.
/// `feedback` is the note from a send-back whose session had ended, so the new run picks it up.
pub fn prompt(project: &str, objective: &str, item: Option<&str>, external: bool, cli: &str, feedback: Option<&str>, skill: bool) -> String {
    let owner = format!("\nFor a nonblocking action only the owner can take, use \"{cli}\" todo add \"…\"{} and keep working.", item.map(|k| format!(" --item \"{k}\"")).unwrap_or_default());
    if skill {
        // One line; the skill holds the conventions, and every delivery adds the `[Hot Swap]`
        // prefix: `D17 Edit cards (plan/PLAN.md#D17, own project)`.
        let kind = if external { "external project" } else { "own project" };
        let mut p = match item {
            Some(item) => format!("{objective} ({item}, {kind})"),
            None => format!("{objective} ({kind})"),
        };
        if let Some(f) = feedback {
            p.push_str(&format!("\nSent back earlier: {f}"));
        }
        p.push_str(&format!("\nRun \"{cli}\" chat read now and follow the hotswap skill’s project chat protocol."));
        p.push_str(&format!("\nContinue through implementation and verification. Keep working after progress updates. Before stopping, run \"{cli}\" log --tried … --outcome … --next … for completion or a blocker, or \"{cli}\" ask \"…\" for a required decision. Release claims before waiting. Check the command succeeded. {FLAGS}"));
        if let Some(key) = item {
            p.push_str(&format!(" Include --item \"{key}\" on log and ask so the correct parallel run gets the report."));
        }
        p.push_str(&owner);
        return p;
    }
    let mut p = format!("Objective (from Hot Swap, project {project}): {objective}");
    if let Some(item) = item {
        p.push_str(&format!("\nPlan item: {item}"));
    }
    if let Some(f) = feedback {
        p.push_str(&format!("\nAn earlier run was reviewed and sent back: {f}"));
    }
    p.push_str("\n\n");
    p.push_str(if external {
        "This project isn't the user's own. Follow this repo's own conventions (AGENTS.md / CLAUDE.md / README / TASKS.md). Add no plan/ files, and don't commit or push unless the user asks."
    } else {
        "Work from plan/ (PLAN.md for the item, decisions/ for context) and log the session in plan/PROGRESS.md (newest first; read only its first ~40 lines and add your entry at the top, never the whole file) as the format in its header says, failed attempts included, ending with a handoff. Don't commit or push unless the user asks."
    });
    p.push_str(&format!(" When you finish or get stuck, post back with `{cli} log --tried … --outcome … --next …`; put every question for the user (blocking ones, and any \"should I…?\" you'd end a reply with) through `{cli} ask \"…\"`, since they may be reading Hot Swap rather than this terminal, and wait for the answer, which arrives as a [Hot Swap] message. {FLAGS}"));
    if !skill {
        // Without the skill file, its "showing output" rule is not in front of the agent.
        p.push_str(" When the result is more than a few lines of text (a report, a page or chart, a table, a data export), write it to a file (.md, .html, .csv, .tsv, .json or .svg) in the project, under plan/ for an own project, and name its path in your log: the user views it in Hot Swap's viewer once it is attached to the card. Plain answers stay as text.");
    }
    if let Some(key) = item.filter(|_| !external) {
        p.push_str(&format!(" For each independent output that needs its own review, run `{cli} log --item \"{key}\" --review-card \"Output title\" --tried … --outcome … --next …`. Give each output a distinct title and name its files in the outcome. Finish the parent with a regular log."));
    }
    p.push_str(&owner);
    p.push_str(&format!("\n{}", crate::chat::instructions(cli)));
    p
}

/// One item of a Run together batch, with the worker the user picked for it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BatchItem {
    #[serde(default)]
    pub item_id: Option<String>,
    pub label: String,
    pub worker: crate::squad::Worker,
}

/// Run together (D5): several items of one project for one squad lead, from one base commit.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Batch {
    pub items: Vec<BatchItem>,
    /// The commit the user saw in the preview; every worktree starts here.
    #[serde(default)]
    pub base: Option<String>,
}

/// The first message for a squad lead: the usual prompt for the primary item, then the batch
/// and how to run it with `hotswap squad`.
pub fn squad_prompt(project: &str, batch: &Batch, external: bool, cli: &str, feedback: Option<&str>, skill: bool) -> String {
    let primary = batch.items.first().map_or("", |i| i.label.as_str());
    let objective = format!("lead a squad on {} item{} together, starting with: {primary}", batch.items.len(), if batch.items.len() == 1 { "" } else { "s" });
    let mut p = prompt(project, &objective, batch.items.first().and_then(|i| i.item_id.as_deref()), external, cli, feedback, skill);
    let worker = |w: crate::squad::Worker| if w == crate::squad::Worker::Codex { "codex" } else { "claude" };
    p.push_str("\n\nItems (the user picked a worker for each):");
    for i in &batch.items {
        p.push_str(&format!("\n- {} → {}{}", i.label, worker(i.worker), i.item_id.as_deref().map(|id| format!(" (--item {id})")).unwrap_or_default()));
    }
    let base = batch.base.as_deref().map(|b| format!(" --base {b}")).unwrap_or_default();
    if skill {
        // How to lead is in the skill's Squad section.
        p.push_str(&format!("\n\nYou're the squad lead (see the skill's Squad section). Start tickets with `squad run JOB{base}`."));
        return p;
    }
    p.push_str(&format!("\n\nYou're the lead: don't do the items yourself. Read the plan and code enough to write each worker a self-contained brief (context, what to do, files not to touch, when it's done), split an item further if it's big, and keep tickets independent so they merge cleanly. Create each with `{cli} squad ticket JOB \"title\" --worker W --item ID --file brief.md` and start it with `{cli} squad run JOB{base}`"));
    if batch.base.is_some() {
        p.push_str(" (every worktree starts at that base commit, which the user saw before starting; uncommitted changes in the checkout aren't in it)");
    }
    p.push_str(&format!(". Watch `{cli} squad status`, post decisions and blockers with `{cli} squad say`, and check `{cli} squad inbox` between steps for the user's messages. Workers never commit. When every ticket is in review or stuck, merge the batch with `{cli} squad merge` (it needs a clean checkout; each merged item goes to Review for the user), send a ticket that misses its brief back to its worker first, then log one handoff with `{cli} log` saying what merged and what didn't, and stop. The user reviews each item afterwards; a send-back comes to you."));
    p
}

/// The agent's command line.
pub fn command(agent: Agent, mode: Mode, name: &str, prompt: &str, model: Option<&str>) -> Vec<String> {
    command_with(agent, agent.harness(), mode, name, prompt, model, None)
}

/// `harness`: "claude", "codex" or "ollama" (Hot Swap's own loop), the program that runs it.
/// `ollama`: the Ollama server's host as typed in Settings (None = this machine's).
pub fn command_with(agent: Agent, harness: &str, mode: Mode, name: &str, prompt: &str, model: Option<&str>, ollama: Option<&str>) -> Vec<String> {
    let prompt = if agent == Agent::Ollama { crate::ollama_prompt::optimize(prompt) } else { prompt.to_string() };
    let codex = harness == "codex";
    let url = crate::models::ollama_url(ollama);
    let custom = ollama.is_some_and(|h| !h.trim().is_empty());
    if harness == "ollama" {
        // G7: Hot Swap's own loop talks to Ollama itself; the app binary runs it as `agent`.
        let cli = crate::cli::exe_path().unwrap_or_else(|| "hotswap".into());
        // J6: "your defaults" would ask before every commit, build or script and park the run on a
        // question nobody sees; the loop's auto mode still asks for push, rm -rf, sudo, systemctl, kill.
        let mode = match mode { Mode::Default | Mode::Auto => "auto", Mode::Full => "full" };
        // The loop puts `hotswap` on its commands' PATH: small models drop quotes around a long path.
        let prompt = prompt.replace(&format!("\"{cli}\""), "hotswap").replace(&format!("`{cli}"), "`hotswap").replace(&cli, "hotswap");
        let mut c = vec![cli, "agent".into(), "--name".into(), name.into(), "--mode".into(), mode.into()];
        if agent == Agent::Subq {
            c.extend(["--provider".into(), "subq".into()]);
        } else if custom {
            c.extend(["--host".into(), url]);
        }
        if let Some(m) = model.filter(|m| !m.is_empty()) {
            c.extend(["--model".into(), m.into()]);
        }
        c.push(prompt);
        return c;
    }
    let mut c: Vec<String> = if codex && agent == Agent::Ollama && custom {
        // Codex's local-provider mode reads its server from these.
        vec!["env".into(), format!("CODEX_OSS_BASE_URL={url}/v1"), format!("OLLAMA_HOST={url}"), "codex".into(), "--add-dir".into(), crate::store::default_data_dir().display().to_string()]
    } else if codex {
        // Codex's sandbox writes only to the workspace; `hotswap log` / `ask` write to Hot Swap's
        // data folder, so that one is added (nothing else).
        vec!["codex".into(), "--add-dir".into(), crate::store::default_data_dir().display().to_string()]
    } else if agent == Agent::Ollama {
        // Claude Code against Ollama's Anthropic-compatible endpoint.
        ["env".to_string(), format!("ANTHROPIC_BASE_URL={url}"), "ANTHROPIC_AUTH_TOKEN=ollama".into(), "ANTHROPIC_API_KEY=".into(), "claude".into(), "-n".into(), name.into()].into()
    } else {
        vec!["claude".into(), "-n".into(), name.into()]
    };
    if agent == Agent::Ollama && codex {
        c.extend(["--oss".into(), "--local-provider".into(), "ollama".into()]);
    }
    match (mode, codex) {
        (Mode::Default, false) => {}
        // Without a sandbox set, Codex picks read-only in a project it doesn't trust, and then
        // ignores --add-dir ("effective permissions do not allow additional writable roots").
        (Mode::Default, true) => c.extend(["--sandbox".into(), "workspace-write".into()]),
        (Mode::Auto, false) => c.extend(["--permission-mode".into(), "auto".into()]),
        (Mode::Auto, true) => c.push("--approve-for-me".into()),
        (Mode::Full, false) => c.push("--dangerously-skip-permissions".into()),
        (Mode::Full, true) => c.push("--dangerously-bypass-approvals-and-sandbox".into()),
    }
    if let Some(model) = model.filter(|m| !m.is_empty()) {
        c.extend(["--model".into(), model.into()]);
    }
    c.push(prompt);
    c
}

fn tmux(args: &[&str]) -> io::Result<std::process::Output> {
    Command::new("tmux").args(args).output()
}

/// One tmux pane, as Start sees it when choosing where to run.
#[derive(Debug, Clone, PartialEq)]
pub struct TmuxPane {
    pub session: String,
    pub window: String,
    pub window_name: String,
    pub id: String,
    pub command: String,
    /// The pane you're looking at (active pane of the active window in an attached session).
    pub in_view: bool,
    /// Its session has a client attached (you're using it).
    pub attached: bool,
    /// The window's active pane: the one you last used there, looked at or not.
    pub active: bool,
}

/// Where a run goes.
#[derive(Debug, Clone, PartialEq)]
pub enum Place {
    /// An idle shell pane in the project's window: the agent replaces the shell, which comes back
    /// when the agent exits.
    Free { pane: String, target: String },
    /// No free pane: a new window of its own (one agent per window, G6), named after the project,
    /// in the project's session if it has a window, else the session you're attached to (opened in the background, so your view doesn't change).
    NewWindow { session: String },
    /// No attached session either: a new window in the `hotswap` session.
    Own,
}

const SHELLS: &[&str] = &["bash", "zsh", "fish", "sh", "dash", "ksh", "nu", "tcsh"];

/// What a shell pane is really running: tmux names the terminal's foreground process group, and
/// a program started from `sh -c` without job control (how Hot Swap ran agents before D54) stays
/// in the shell's group, so a busy pane reads as "bash". A shell with a child isn't idle. Linux
/// only (/proc); elsewhere tmux's name stands.
fn busy_as(command: &str, pane_pid: &str) -> String {
    if !SHELLS.contains(&command) {
        return command.into();
    }
    // Each thread lists its own children.
    let tasks = fs::read_dir(format!("/proc/{pane_pid}/task")).into_iter().flatten().flatten();
    let kids: String = tasks.filter_map(|t| fs::read_to_string(t.path().join("children")).ok()).collect::<Vec<_>>().join(" ");
    kids.split_whitespace()
        .next()
        .map(|kid| fs::read_to_string(format!("/proc/{kid}/comm")).map(|c| c.trim().to_string()).unwrap_or_else(|_| "?".into()))
        .unwrap_or_else(|| command.into())
}

fn tmux_panes() -> Vec<TmuxPane> {
    let fmt = "#{session_name}\t#{window_index}\t#{window_name}\t#{pane_id}\t#{pane_current_command}\t#{&&:#{session_attached},#{&&:#{window_active},#{pane_active}}}\t#{session_attached}\t#{pane_active}\t#{pane_pid}";
    let Ok(out) = tmux(&["list-panes", "-a", "-F", fmt]) else { return Vec::new() };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            // Hot Swap's own terminal views (D38) share the panes: never place into them.
            (f.len() == 9 && !f[0].starts_with(crate::term::VIEW_PREFIX)).then(|| TmuxPane {
                session: f[0].into(),
                window: f[1].into(),
                window_name: f[2].into(),
                id: f[3].into(),
                command: busy_as(f[4], f[8]),
                in_view: f[5] == "1",
                attached: f[6] != "0",
                active: f[7] == "1",
            })
        })
        .collect()
}

/// Pick where to run in `panes`: a window named after the project (yours before Hot Swap's
/// own session), a free shell pane in it that you aren't looking at and isn't the window's active
/// pane (your own working shell, even when no client of yours is attached), else a split of it. With no
/// such window, a new one in the session you're attached to (the one in view first), and only
/// then Hot Swap's own session.
/// The index for a new agent window in `session`: after every window it has, never below 2 (1 is
/// reserved, see [`place_in`]); `base-index` can't make it land on 1.
pub fn next_window(panes: &[TmuxPane], session: &str) -> String {
    let top = panes.iter().filter(|p| p.session == session).filter_map(|p| p.window.parse::<u32>().ok()).max();
    format!("{session}:{}", top.map_or(2, |t| (t + 1).max(2)))
}

pub fn place_in(panes: &[TmuxPane], project: &str) -> Place {
    // Window 1 of your own sessions is yours for server administration: never placed into (G6).
    let reserved = |p: &&TmuxPane| p.session != TMUX_SESSION && p.window == "1";
    let all = panes;
    let panes: Vec<TmuxPane> = panes.iter().filter(|p| !reserved(p)).cloned().collect();
    let mut windows: Vec<&TmuxPane> = panes.iter().filter(|p| is_project_window(&p.window_name, project)).collect();
    windows.sort_by_key(|p| p.session == TMUX_SESSION);
    let Some(first) = windows.first() else {
        let mut attached: Vec<&TmuxPane> = all.iter().filter(|p| p.attached && p.session != TMUX_SESSION).collect();
        attached.sort_by_key(|p| !p.in_view);
        return attached.first().map_or(Place::Own, |p| Place::NewWindow { session: p.session.clone() });
    };
    if let Some(free) = windows.iter().find(|p| SHELLS.contains(&p.command.as_str()) && !p.in_view && !p.active) {
        let index = free.window.clone();
        return Place::Free { pane: free.id.clone(), target: format!("{}:{index}", free.session) };
    }
    Place::NewWindow { session: first.session.clone() }
}

/// A plain shell for the project's Terminal tab when no agent is running there (F5): a shell
/// pane in a window named after the project (yours before Hot Swap's own session), else None.
pub fn shell_in(panes: &[TmuxPane], project: &str) -> Option<String> {
    let named = |p: &&TmuxPane| is_project_window(&p.window_name, project);
    let mut shells: Vec<&TmuxPane> = panes.iter().filter(named).filter(|p| SHELLS.contains(&p.command.as_str())).collect();
    shells.sort_by_key(|p| p.session == TMUX_SESSION);
    // Else the window Hot Swap made for it (a shell that's just starting doesn't show as one yet).
    shells.first().copied().or_else(|| panes.iter().filter(named).find(|p| p.session == TMUX_SESSION)).map(|p| p.id.clone())
}

/// The pane id of a shell at the project, for the Terminal tab (F5): an existing shell in its
/// window (see [`shell_in`]), else a new window named after the project in Hot Swap's own
/// session, started in `dir`. A later Start finds that window and runs the agent in it.
pub fn shell_pane(dir: &Path, project: &str) -> io::Result<String> {
    if let Some(id) = shell_in(&tmux_panes(), project) {
        return Ok(id);
    }
    let dir_s = dir.to_string_lossy();
    let exists = tmux(&["has-session", "-t", TMUX_SESSION])?.status.success();
    let target = format!("{TMUX_SESSION}:");
    let mut args: Vec<&str> = if exists { vec!["new-window", "-d", "-t", &target] } else { vec!["new-session", "-d", "-s", TMUX_SESSION, "-x", "200", "-y", "50"] };
    args.extend(["-n", project, "-c", &dir_s, "-P", "-F", "#{pane_id}"]);
    let out = tmux(&args)?;
    if !out.status.success() {
        return Err(io::Error::other(format!("tmux: {}", String::from_utf8_lossy(&out.stderr).trim())));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Where an agent running in Hot Swap's own session should go so you see it with your other
/// work (F5): your window named after the project (the pane joins it), else the session you're
/// attached to (the whole window moves; the one in view first). None: it stays.
#[derive(Debug, PartialEq)]
pub enum Adopt {
    JoinWindow(String),
    MoveTo(String),
}

pub fn adopt_to(panes: &[TmuxPane], pane_id: &str, project: &str) -> Option<Adopt> {
    let me = panes.iter().find(|p| p.id == pane_id)?;
    if me.session != TMUX_SESSION {
        return None; // already somewhere of yours
    }
    if let Some(w) = panes.iter().find(|p| p.session != TMUX_SESSION && is_project_window(&p.window_name, project)) {
        return Some(Adopt::JoinWindow(format!("{}:{}", w.session, w.window)));
    }
    let mut attached: Vec<&TmuxPane> = panes.iter().filter(|p| p.attached && p.session != TMUX_SESSION).collect();
    attached.sort_by_key(|p| !p.in_view);
    attached.first().map(|p| Adopt::MoveTo(p.session.clone()))
}

/// Move an agent's pane out of Hot Swap's own session to where [`adopt_to`] says, without
/// stopping it (tmux moves the running pane or window; nothing restarts). Returns where it
/// went (`session:window`), or None if it stays.
pub fn adopt(pane_id: &str, project: &str) -> io::Result<Option<String>> {
    let panes = tmux_panes();
    let Some(to) = adopt_to(&panes, pane_id, project) else { return Ok(None) };
    let out = match &to {
        Adopt::JoinWindow(w) => tmux(&["join-pane", "-d", "-s", pane_id, "-t", w])?,
        Adopt::MoveTo(session) => tmux(&["move-window", "-d", "-s", pane_id, "-t", &format!("{session}:")])?,
    };
    if !out.status.success() {
        return Err(io::Error::other(format!("tmux: {}", String::from_utf8_lossy(&out.stderr).trim())));
    }
    let at = tmux(&["display-message", "-p", "-t", pane_id, "#{session_name}:#{window_index}"])?;
    Ok(Some(String::from_utf8_lossy(&at.stdout).trim().to_string()))
}

/// Quote for POSIX `sh` (tmux runs a single command string with `sh -c`).
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// How much of an item's title goes into a run's name (D82).
const TITLE_CHARS: usize = 44;

/// The item's number, from its key: `plan/PLAN.md#D82` → `D82`.
pub fn item_key(key: &str) -> Option<String> {
    let id = key.rsplit_once('#')?.1.trim();
    (!id.is_empty() && id.len() <= 16 && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        .then(|| id.to_string())
}

/// One line of plain text, cut short with `…` at `chars` (D82).
pub fn one_line(s: &str, chars: usize) -> String {
    let joined = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.chars().count() <= chars {
        return joined;
    }
    let mut cut: String = joined.chars().take(chars).collect();
    cut.push('…');
    cut
}

/// What a run is called after the work it is on: the item's number and a short summary of it,
/// `D82 name or rename the terminal sessio…` (D82). `None` when there is no plan item, or no
/// usable number in its key: a side task keeps the project's name.
pub fn item_name(item: Option<&str>, label: &str) -> Option<String> {
    let id = item.and_then(item_key)?;
    let title = one_line(label, TITLE_CHARS);
    Some(if title.is_empty() { id } else { format!("{id} {title}") })
}

/// The tmux window a run goes in: `HotSwap · D82 name or rename the terminal` (D82). A run with
/// no item takes the project's own name, the window the Terminal tab and a later Start look for
/// (see [`is_project_window`]).
pub fn window_name(project: &str, item: Option<&str>, label: &str) -> String {
    match item_name(item, label) {
        Some(n) => format!("{project} · {n}"),
        None => project.to_string(),
    }
}

/// Whether a tmux window name is Hot Swap's own (D82): one it named after an item running in
/// the project. The user's own naming is left alone.
fn is_named_window(name: &str, project: &str) -> bool {
    name.split_once(" · ").is_some_and(|(head, _)| head.eq_ignore_ascii_case(project))
}

/// Whether `window` is the project's window: named after the project itself, or after an item
/// running in it (D82). Case-insensitive, as it always was.
fn is_project_window(window: &str, project: &str) -> bool {
    window.eq_ignore_ascii_case(project) || is_named_window(window, project)
}

/// Rename the window a run went into after the item it is working on (D82), when the name is
/// Hot Swap's to give: one in its own session, or one it already named after an item. A window
/// the user named themselves keeps its name, so nothing they arranged is taken over. Best
/// effort: a tmux that refuses changes nothing about the run.
fn name_window(panes: &[TmuxPane], pane: &str, project: &str, item: Option<&str>, label: &str) {
    let Some(w) = panes.iter().find(|p| p.id == pane) else { return };
    if w.session != TMUX_SESSION && !is_named_window(&w.window_name, project) {
        return;
    }
    let want = window_name(project, item, label);
    if want != w.window_name {
        let _ = tmux(&["rename-window", "-t", &format!("{}:{}", w.session, w.window), &want]);
    }
}

/// H10: a reused session's window takes the name of the item it now works on.
pub fn rename_window(pane: &str, project: &str, item: Option<&str>, label: &str) {
    name_window(&tmux_panes(), pane, project, item, label);
}

/// Start the agent in `dir`, on the plan item `item` (a key like `plan/PLAN.md#D82`) and its
/// title `label`. Returns where it runs.
pub fn side_key() -> String {
    format!("side-{}", uuid::Uuid::new_v4())
}

pub fn start(dir: &Path, project: &str, item: Option<&str>, label: &str, agent: Agent, mode: Mode, prompt: &str, model: Option<&str>, ollama_host: Option<&str>) -> io::Result<Run> {
    start_inner(dir, project, item, label, agent, mode, prompt, model, ollama_host, None)
}

pub fn start_supervisor(dir: &Path, project: &str, agent: Agent, prompt: &str, model: Option<&str>, ollama_host: Option<&str>, key: &str, scope: &str) -> io::Result<Run> {
    start_inner(dir, project, None, "", agent, Mode::Default, prompt, model, ollama_host, Some((key, scope)))
}

fn start_inner(dir: &Path, project: &str, item: Option<&str>, label: &str, agent: Agent, mode: Mode, prompt: &str, model: Option<&str>, ollama_host: Option<&str>, supervisor: Option<(&str, &str)>) -> io::Result<Run> {
    let harness = agent.harness();
    if harness != "ollama" && !has_program(harness) {
        return Err(io::Error::other(format!("{harness} isn't installed")));
    }
    // Neither harness has a default that a given server is likely to have (Codex asks for
    // gpt-oss:20b), so give it the first model Ollama lists.
    let data = crate::store::default_data_dir();
    let first;
    let model = match (agent, model.filter(|m| !m.is_empty())) {
        (Agent::Subq, requested) => {
            first = Some(crate::subq::model(&data, requested)?);
            first.as_deref()
        }
        (Agent::Ollama, None) => {
            let home = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_default();
            first = crate::models::ollama(&home, ollama_host).into_iter().next().map(|m| m.id);
            if first.is_none() {
                return Err(io::Error::other("Ollama has no models: pull one (`ollama pull qwen3:8b`) and start `ollama serve`, or check the server in Settings"));
            }
            first.as_deref()
        }
        (_, m) => m,
    };
    let window = if let Some((key, _)) = supervisor {
        let role = if key.starts_with("workspace:") { "Supervisor" } else { "Architect" };
        format!("{role} · {project}")
    } else { window_name(project, item, label) };
    let name = match item_name(item, label) {
        Some(n) => format!("Hot Swap: {n}"),
        None => format!("Hot Swap: {window}"),
    };
    let mut cmd = command_with(agent, harness, mode, &name, prompt, model, ollama_host);
    if harness == "codex" {
        // D75: servers turned off for this project (Claude reads its own list).
        let mut off = crate::mcp::codex_launch_args(dir);
        off.extend(crate::codex_trust::launch_args(dir));
        let at = cmd.iter().position(|a| a == "codex").map_or(1, |i| i + 1);
        cmd.splice(at..at, off);
    }
    if agent == Agent::Subq && harness == "codex" {
        let (codex, args) = crate::subq::launch_args(&data, dir, model.unwrap())?;
        let cli = crate::cli::exe_path().ok_or_else(|| io::Error::other("Cannot locate Hot Swap's CLI"))?;
        let wrapper = [cli, "run-subq".into(), data.to_string_lossy().into_owned(), codex.to_string_lossy().into_owned()];
        cmd.splice(0..1, wrapper.into_iter().chain(args));
    }
    if let Some(side) = item.filter(|key| key.starts_with("side-") && !key.contains('#')) {
        cmd.splice(0..0, ["env".into(), format!("HOTSWAP_SIDE_ITEM={side}")]);
    }
    if let Some((_, scope)) = supervisor {
        cmd.splice(0..0, ["env".into(), format!("HOTSWAP_SUPERVISOR_SCOPE={scope}"), format!("HOTSWAP_SIDE_ITEM={}", side_key())]);
    }
    let dir_s = dir.to_string_lossy();
    let started_at = crate::store::now_utc();
    let base = crate::check::head(dir);
    let dirty = crate::check::uncommitted_paths(dir);
    let has_tmux = Command::new("tmux").arg("-V").output().is_ok_and(|o| o.status.success());
    if !has_tmux {
        if supervisor.is_some() { return Err(io::Error::other("Supervisor sessions need tmux")); }
        if harness != "claude" || agent == Agent::Ollama {
            return Err(io::Error::other("Codex, Ollama and SubQ runs need tmux"));
        }
        let mut bg = cmd.clone();
        let claude = bg.iter().position(|arg| arg == "claude").unwrap_or(0);
        bg.insert(claude + 1, "--bg".into());
        let out = Command::new(&bg[0]).args(&bg[1..]).current_dir(dir).output()?;
        if !out.status.success() {
            return Err(io::Error::other(String::from_utf8_lossy(&out.stderr).trim().to_string()));
        }
        return Ok(Run { scheduled: false, agent, model: model.map(str::to_owned), mode, target: "background".into(), pane: None, started_at, base, sent_back_at: None, dirty_at_start: dirty.clone() });
    }
    let fail = |out: std::process::Output| io::Error::other(format!("tmux: {}", String::from_utf8_lossy(&out.stderr).trim()));
    let printed = "#{session_name}:#{window_index} #{pane_id}";
    let panes = tmux_panes();
    let out = match if supervisor.is_some() { Place::Own } else { place_in(&panes, project) } {
        Place::Free { pane, target } => {
            // Replace the idle shell with the agent; the shell comes back when it exits. `set -m`
            // gives the agent its own foreground group, so tmux shows it as busy, not as the shell
            // (else the next Start took the pane and killed the agent, D54).
            let line = format!("set -m; {}; exec \"${{SHELL:-/bin/sh}}\"", cmd.iter().map(|a| sh_quote(a)).collect::<Vec<_>>().join(" "));
            let out = tmux(&["respawn-pane", "-k", "-t", &pane, "-c", &dir_s, &line])?;
            if !out.status.success() {
                return Err(fail(out));
            }
            name_window(&panes, &pane, project, item, label);
            return Ok(Run { scheduled: false, agent, model: model.map(str::to_owned), mode, target, pane: Some(pane), started_at, base, sent_back_at: None, dirty_at_start: dirty.clone() });
        }
        Place::NewWindow { session } => {
            let target = next_window(&panes, &session);
            let mut args = vec!["new-window", "-d", "-t", &target, "-n", window.as_str(), "-c", &dir_s, "-P", "-F", printed];
            args.extend(cmd.iter().map(String::as_str));
            tmux(&args)?
        }
        Place::Own => {
            let exists = tmux(&["has-session", "-t", TMUX_SESSION])?.status.success();
            let target = format!("{TMUX_SESSION}:");
            let mut args: Vec<&str> = if exists {
                vec!["new-window", "-d", "-t", &target]
            } else {
                vec!["new-session", "-d", "-s", TMUX_SESSION, "-x", "200", "-y", "50"]
            };
            args.extend(["-n", window.as_str(), "-c", &dir_s, "-P", "-F", printed]);
            args.extend(cmd.iter().map(String::as_str));
            tmux(&args)?
        }
    };
    if !out.status.success() {
        return Err(fail(out));
    }
    let printed = String::from_utf8_lossy(&out.stdout);
    let mut it = printed.split_whitespace();
    let target = it.next().unwrap_or(TMUX_SESSION).to_string();
    let pane = it.next().map(str::to_string);
    // A new window took the name; a split keeps the window's, so say which item it is on (D82).
    if let Some(p) = pane.as_deref() {
        if let Some((key, _)) = supervisor {
            if let Err(e) = crate::supervisor::mark_pane(p, key) {
                let _ = tmux(&["kill-pane", "-t", p]);
                return Err(e);
            }
        } else {
            name_window(&panes, p, project, item, label);
        }
    }
    Ok(Run { scheduled: false, agent, model: model.map(str::to_owned), mode, target, pane, started_at, base, sent_back_at: None, dirty_at_start: dirty.clone() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preamble_follows_ownership_and_mode_adds_only_safe_flags() {
        let own = prompt("HotSwap", "D1 Start", Some("plan/PLAN.md#D1"), false, "/x/hotswap", None, false);
        assert!(own.contains("plan/PROGRESS.md") && own.contains("plan/PLAN.md#D1") && own.contains("`/x/hotswap log"));
        let ext = prompt("beta", "fix the build", None, true, "hotswap", Some("tests fail"), false);
        let short = prompt("HotSwap", "D1 Start", None, false, "/x/hotswap", None, true);
        assert!(short.starts_with("D1 Start (own project)") && short.contains("chat read"));
        assert!(short.contains("log --tried") && short.contains("ask "));
        assert!(own.contains("claim PATH") && ext.contains("chat read"));
        assert!([&own, &short].iter().all(|p| p.contains("--danger") && p.contains("--recommend")));
        assert!(own.contains(".html") && own.contains("viewer") && !short.contains("viewer"));
        assert!(prompt("HotSwap", "D17 Edit cards", Some("plan/PLAN.md#D17"), false, "h", Some("too small"), true).starts_with("D17 Edit cards (plan/PLAN.md#D17, own project)\nSent back earlier: too small"));
        assert!(prompt("beta", "x", None, true, "h", None, true).starts_with("x (external project)"));
        assert!(ext.contains("sent back: tests fail") && !own.contains("sent back"));
        assert!(ext.contains("Add no plan/ files") && !ext.contains("PROGRESS.md"));
        let c = command(Agent::Claude, Mode::Auto, "n", "p", None);
        assert_eq!(c, ["claude", "-n", "n", "--permission-mode", "auto", "p"]);
        let data = crate::store::default_data_dir().display().to_string();
        assert_eq!(command(Agent::Codex, Mode::Default, "n", "p", None), ["codex", "--add-dir", data.as_str(), "--sandbox", "workspace-write", "p"]);
        assert!(command(Agent::Codex, Mode::Auto, "n", "p", None).contains(&"--approve-for-me".to_string()));
        let all: Vec<String> = [Agent::Claude, Agent::Codex].iter().flat_map(|a| command(*a, Mode::Auto, "n", "p", None)).collect();
        assert!(!all.iter().any(|a| a.contains("dangerously") || a.contains("bypass")));
        // Full access only when chosen.
        assert!(command(Agent::Codex, Mode::Full, "n", "p", None).contains(&"--dangerously-bypass-approvals-and-sandbox".to_string()));
        assert!(command(Agent::Claude, Mode::Full, "n", "p", None).contains(&"--dangerously-skip-permissions".to_string()));
        assert_eq!(command(Agent::Claude, Mode::Default, "n", "p", Some("sonnet")), ["claude", "-n", "n", "--model", "sonnet", "p"]);
        let ollama_codex = command_with(Agent::Ollama, "codex", Mode::Auto, "n", "p", Some("qwen3:8b"), None);
        assert_eq!(&ollama_codex[..9], ["codex", "--add-dir", data.as_str(), "--oss", "--local-provider", "ollama", "--approve-for-me", "--model", "qwen3:8b"]);
        assert!(ollama_codex.last().unwrap().starts_with("p\n\nFor this local-model run"));
        assert_eq!(command(Agent::Codex, Mode::Auto, "n", "p", None).last().unwrap(), "p");
        // G7: Ollama runs in Hot Swap's own loop unless Settings picks an installed program.
        let all = |_: &str| true;
        let none = |_: &str| false;
        assert_eq!((Agent::Ollama.key(), Agent::Ollama.harness_with(None, all), Agent::Ollama.harness_with(Some("codex"), all), Agent::Ollama.harness_with(Some("claude"), all)), ("ollama", "ollama", "codex", "claude"));
        assert_eq!((Agent::Ollama.harness_with(Some("codex"), none), Agent::Claude.harness_with(Some("codex"), all)), ("ollama", "claude"));
        // D133: SubQ keeps Codex when installed, falls back to the built-in loop, and Settings can force either.
        let h = |s: Option<&str>, i: bool| Agent::Subq.harness_full(None, s, move |_| i);
        assert_eq!((h(None, true), h(None, false), h(Some("builtin"), true), h(Some("codex"), false)), ("codex", "ollama", "ollama", "codex"));
        let sq = command_with(Agent::Subq, "ollama", Mode::Default, "n", "p", Some("subq-savant-latest"), None);
        assert_eq!(sq[1..], ["agent", "--name", "n", "--mode", "auto", "--provider", "subq", "--model", "subq-savant-latest", "p"].map(String::from));
        let own = command_with(Agent::Ollama, "ollama", Mode::Auto, "n", "p", Some("qwen3:8b"), Some("box:11435"));
        assert_eq!(&own[1..], ["agent", "--name", "n", "--mode", "auto", "--host", "http://box:11435", "--model", "qwen3:8b", own.last().unwrap().as_str()]);
        assert!(own.last().unwrap().starts_with("p\n\nFor this local-model run"));
        assert!(!command_with(Agent::Ollama, "ollama", Mode::Default, "n", "p", None, None).contains(&"--host".to_string()));
        // J6: the own loop never starts in the ask-for-everything mode.
        assert_eq!(command_with(Agent::Ollama, "ollama", Mode::Default, "n", "p", None, None)[4..6], ["--mode", "auto"]);
        let cli = crate::cli::exe_path().unwrap();
        let c = command_with(Agent::Ollama, "ollama", Mode::Default, "n", &format!("run \"{cli}\" log, or `{cli} ask`"), None, None);
        assert!(c.last().unwrap().starts_with("run hotswap log, or `hotswap ask`"), "{c:?}");
        let ollama_claude = command_with(Agent::Ollama, "claude", Mode::Full, "n", "p", Some("qwen3:8b"), None);
        assert!(ollama_claude.last().unwrap().starts_with("p\n\nFor this local-model run"));
        assert_eq!(&ollama_claude[..10], ["env", "ANTHROPIC_BASE_URL=http://localhost:11434", "ANTHROPIC_AUTH_TOKEN=ollama", "ANTHROPIC_API_KEY=", "claude", "-n", "n", "--dangerously-skip-permissions", "--model", "qwen3:8b"]);
        // A server set in Settings reaches both harnesses.
        let c = command_with(Agent::Ollama, "claude", Mode::Default, "n", "p", None, Some("10.0.0.2"));
        assert!(c.contains(&"ANTHROPIC_BASE_URL=http://10.0.0.2:11434".to_string()));
        let c = command_with(Agent::Ollama, "codex", Mode::Default, "n", "p", None, Some("10.0.0.2:9"));
        assert_eq!(&c[..4], ["env", "CODEX_OSS_BASE_URL=http://10.0.0.2:9/v1", "OLLAMA_HOST=http://10.0.0.2:9", "codex"]);
        assert_eq!(command(Agent::Codex, Mode::Default, "n", "p", Some("gpt-6")), ["codex", "--add-dir", data.as_str(), "--sandbox", "workspace-write", "--model", "gpt-6", "p"]);
    }

    #[test]
    fn agents_in_hot_swaps_session_move_to_yours() {
        let p = |session: &str, window: &str, name: &str, id: &str, in_view: bool, attached: bool| TmuxPane {
            session: session.into(), window: window.into(), window_name: name.into(), id: id.into(), command: "claude".into(), in_view, attached, active: in_view,
        };
        let mine = p(TMUX_SESSION, "3", "HotSwap", "%9", false, false);
        // Nothing attached of yours: it stays.
        assert_eq!(adopt_to(&[mine.clone()], "%9", "HotSwap"), None);
        // Already in your session: stays.
        assert_eq!(adopt_to(&[p("main", "1", "HotSwap", "%1", true, true)], "%1", "HotSwap"), None);
        // Your attached session (the one in view first)…
        let panes = [mine.clone(), p("old", "1", "x", "%2", false, true), p("main", "2", "notes", "%3", true, true)];
        assert_eq!(adopt_to(&panes, "%9", "HotSwap"), Some(Adopt::MoveTo("main".into())));
        // …but your window named after the project wins: the pane joins it.
        let panes = [mine, p("main", "2", "notes", "%3", true, true), p("work", "4", "hotswap", "%4", false, false)];
        assert_eq!(adopt_to(&panes, "%9", "HotSwap"), Some(Adopt::JoinWindow("work:4".into())));
        assert_eq!(adopt_to(&panes, "%77", "HotSwap"), None);
    }

    #[test]
    fn the_terminal_shell_is_a_shell_in_the_projects_window() {
        let p = |session: &str, name: &str, id: &str, command: &str| TmuxPane {
            session: session.into(), window: "1".into(), window_name: name.into(), id: id.into(), command: command.into(), in_view: false, attached: false, active: false,
        };
        assert_eq!(shell_in(&[p("main", "notes", "%1", "bash")], "HotSwap"), None);
        assert_eq!(shell_in(&[p("main", "HotSwap", "%2", "claude")], "HotSwap"), None); // an agent in your window, not a shell
        assert_eq!(shell_in(&[p(TMUX_SESSION, "HotSwap", "%6", "")], "HotSwap").as_deref(), Some("%6")); // Hot Swap's, still starting
        let panes = [p(TMUX_SESSION, "HotSwap", "%3", "zsh"), p("main", "hotswap", "%4", "bash"), p("main", "HotSwap", "%5", "vim")];
        assert_eq!(shell_in(&panes, "HotSwap").as_deref(), Some("%4")); // yours before Hot Swap's own
        assert_eq!(shell_in(&panes[..1], "HotSwap").as_deref(), Some("%3"));
    }

    #[test]
    fn runs_go_to_the_projects_own_window_first() {
        let p = |session: &str, window: &str, name: &str, id: &str, command: &str, in_view: bool| TmuxPane {
            session: session.into(), window: window.into(), window_name: name.into(), id: id.into(), command: command.into(), in_view, attached: in_view, active: in_view,
        };
        // No window named after the project: a new one in the session you're attached to…
        let other = [p("old", "1", "x", "%7", "bash", false), p("main", "1", "notes", "%1", "bash", true)];
        assert_eq!(place_in(&other, "HotSwap"), Place::NewWindow { session: "main".into() });
        // …and Hot Swap's own session only when nothing is attached (or only `hotswap` is).
        assert_eq!(place_in(&[p("main", "1", "notes", "%1", "bash", false)], "HotSwap"), Place::Own);
        let mut own = p(TMUX_SESSION, "1", "seggalis", "%5", "bash", true);
        own.attached = true;
        assert_eq!(place_in(&[own], "HotSwap"), Place::Own);
        // Your window, a free shell you aren't looking at: use it (yours before `hotswap:`).
        let panes = [
            p(TMUX_SESSION, "1", "HotSwap", "%9", "bash", false),
            p("main", "2", "hotswap", "%2", "bash", true),
            p("main", "2", "hotswap", "%3", "zsh", false),
        ];
        assert_eq!(place_in(&panes, "HotSwap"), Place::Free { pane: "%3".into(), target: "main:2".into() });
        // Only busy panes, or the one you're typing in: a window of its own, never a split (G6).
        let busy = [p("main", "2", "HotSwap", "%2", "bash", true), p("main", "2", "HotSwap", "%4", "vim", false)];
        assert_eq!(place_in(&busy, "HotSwap"), Place::NewWindow { session: "main".into() });
        let mut mine = p("main", "2", "HotSwap", "%5", "bash", false);
        mine.active = true;
        let idle = p("main", "2", "HotSwap", "%11", "bash", false);
        assert_eq!(place_in(&[mine.clone(), idle], "HotSwap"), Place::Free { pane: "%11".into(), target: "main:2".into() });
        assert_eq!(place_in(&[mine], "HotSwap"), Place::NewWindow { session: "main".into() });
        // Window 1 of your sessions is yours: an idle shell or a project window there is skipped.
        let admin = [p("main", "1", "HotSwap", "%1", "bash", false), p("main", "3", "x", "%2", "vim", true)];
        assert_eq!(place_in(&admin, "HotSwap"), Place::NewWindow { session: "main".into() });
        // New windows are numbered after the session's last, from 2 up.
        assert_eq!(next_window(&admin, "main"), "main:4");
        assert_eq!(next_window(&[p("main", "0", "x", "%1", "bash", true)], "main"), "main:2");
        assert_eq!(sh_quote("it's"), "'it'\\''s'");
    }

    #[test]
    fn runs_are_named_after_the_item_they_work_on() {
        // The item's number and a short summary of it (D82), in the window and the session name.
        assert_eq!(item_key("plan/PLAN.md#D82").as_deref(), Some("D82"));
        assert_eq!(item_key("TASKS.md#U12"), Some("U12".into()));
        assert_eq!(item_key("plan/PLAN.md#"), None);
        assert_eq!(item_key("no hash here"), None);
        assert_eq!(item_key(&format!("plan/PLAN.md#{}", "x".repeat(17))), None);
        let title = "name or rename the terminal sessions to match the item they are working on";
        assert_eq!(item_name(Some("plan/PLAN.md#D82"), title).as_deref(), Some("D82 name or rename the terminal sessions to matc…"));
        assert_eq!(item_name(Some("plan/PLAN.md#D82"), "  D82   short  ").as_deref(), Some("D82 D82 short"));
        assert_eq!(item_name(Some("plan/PLAN.md#D82"), ""), Some("D82".to_string()));
        assert_eq!(item_name(None, "a side task"), None);
        // No item, or a key with no number in it: the project's name stands.
        assert_eq!(window_name("HotSwap", None, "a side task"), "HotSwap");
        assert_eq!(window_name("HotSwap", Some("plan/PLAN.md#"), "x"), "HotSwap");
        assert_eq!(window_name("HotSwap", Some("plan/PLAN.md#D82"), title), "HotSwap · D82 name or rename the terminal sessions to matc…");
        // A window named after an item is still the project's, so a later Start fills it.
        assert!(is_project_window("HotSwap", "HotSwap") && is_project_window("hotswap", "HotSwap"));
        assert!(is_project_window("HotSwap · D82 name terminals", "HotSwap"));
        assert!(!is_project_window("HotSwap · D82 name terminals", "Hotswap2"));
        assert!(!is_project_window("Other · D82 x", "HotSwap"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_window_named_after_an_item_is_the_projects_and_its_name_is_ours() {
        // tmux is not reachable from a test, so only the naming decisions are checked here:
        // which windows count as the project's, and which names Hot Swap may overwrite.
        let p = |session: &str, window: &str, name: &str, id: &str| TmuxPane {
            session: session.into(), window: window.into(), window_name: name.into(), id: id.into(), command: "bash".into(), in_view: false, attached: false, active: false,
        };
        let panes = [p("main", "3", "HotSwap · D82 name terminals", "%41"), p("main", "4", "notes", "%42")];
        // The item-named window is the project's: a shell in it is the Terminal tab's, and a
        // free one is where the next run goes.
        assert_eq!(shell_in(&panes, "HotSwap").as_deref(), Some("%41"));
        assert_eq!(place_in(&panes, "HotSwap"), Place::Free { pane: "%41".into(), target: "main:3".into() });
        // Its name is Hot Swap's to give (the project's own name is the user's, not ours to take).
        assert!(is_named_window("HotSwap · D82 name terminals", "HotSwap"));
        assert!(!is_named_window("HotSwap", "HotSwap"));
        // Adopting looks for a window of yours named after the project, item-named ones too.
        let agent = p(TMUX_SESSION, "1", "HotSwap · D82 name terminals", "%43");
        let mine = p("main", "4", "HotSwap · D82 name terminals", "%42");
        assert_eq!(adopt_to(&[agent, mine], "%43", "HotSwap"), Some(Adopt::JoinWindow("main:4".into())));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_shell_with_a_child_is_busy() {
        // Not a shell, or no such process: tmux's name stands.
        assert_eq!(busy_as("claude", "1"), "claude");
        assert_eq!(busy_as("bash", "999999999"), "bash");
        // This test process with a child of its own reads as busy (whichever child it finds).
        let mut kid = Command::new("sleep").arg("5").spawn().unwrap();
        assert_ne!(busy_as("bash", &std::process::id().to_string()), "bash");
        kid.kill().ok();
        kid.wait().ok();
    }

    #[test]
    fn squad_prompt_lists_items_workers_and_base() {
        use crate::squad::Worker;
        let b = Batch { items: vec![BatchItem { item_id: Some("plan/PLAN.md#U12".into()), label: "U12 Markdown".into(), worker: Worker::Codex }, BatchItem { item_id: None, label: "Fix scroll".into(), worker: Worker::Claude }], base: Some("abc123".into()) };
        let p = squad_prompt("HotSwap", &b, false, "/x/hotswap", None, false);
        assert!(p.starts_with("Objective (from Hot Swap, project HotSwap): lead a squad on 2 items together, starting with: U12 Markdown\nPlan item: plan/PLAN.md#U12"));
        assert!(p.contains("- U12 Markdown → codex (--item plan/PLAN.md#U12)\n- Fix scroll → claude\n"));
        assert!(p.contains("`/x/hotswap squad run JOB --base abc123`"));
        assert!(p.contains("Workers never commit"));
        // With the skill: the items and base, and a pointer to the skill instead of the how-to.
        let short = squad_prompt("HotSwap", &b, false, "/x/hotswap", None, true);
        assert!(short.contains("- Fix scroll → claude") && short.contains("`squad run JOB --base abc123`") && !short.contains("Workers never commit"));
    }
}
