//! Live agent sessions (layer 1: read-only). Codex's come from [`crate::codex`]; Claude Code's
//! are listed with
//! `claude agents --json`, maps each to a project folder, finds its tmux pane, and reads the
//! tail of its transcript for a short feed. Nothing here writes or sends anything.

use serde::Serialize;
use serde_json::Value;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// How much of a transcript's end to read. Lines can be large (tool results), so this is generous.
const TAIL_BYTES: u64 = 768 * 1024;
const MAX_TEXT: usize = 400;
const MAX_MESSAGE: usize = 8000;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Pane {
    /// tmux pane id, e.g. `%2`.
    pub id: String,
    /// `session:window.pane`, a tmux target.
    pub target: String,
    /// How the user refers to it: `window.pane` (`2.1`) in a session they're attached to,
    /// else the full target (`hotswap:1.1`).
    pub label: String,
}

/// `2.1` for a pane in an attached session, else `session:2.1`.
pub fn pane_label(target: &str, attached: bool) -> String {
    match target.rsplit_once(':') {
        Some((_, wp)) if attached => wp.to_string(),
        _ => target.to_string(),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FeedLine {
    pub at: Option<String>,
    /// `you`, `claude`, `codex` or `tool`.
    pub who: &'static str,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Session {
    pub agent: &'static str,
    /// Codex TUI that owns its rollout instead of using the shared app-server.
    #[serde(skip)]
    pub(crate) codex_standalone: bool,
    /// Driven by a local Ollama model (through Claude Code or Codex): `agent` stays the program.
    pub ollama: bool,
    /// Custom provider when launched through Codex.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_provider: Option<&'static str>,
    /// Short id from `claude agents`.
    pub id: String,
    pub session_id: String,
    /// `interactive` or `background`.
    pub kind: String,
    pub name: Option<String>,
    /// As Claude reports it: `busy`, `idle`, `blocked`, …
    pub status: String,
    pub cwd: PathBuf,
    /// Folder name under the projects root that the session was started in.
    pub project: Option<String>,
    /// Where it's actually working: the project its recent tool calls touch most. Falls back
    /// to `project`. A session started in one folder often works in another.
    pub working_in: Option<String>,
    /// Projects touched by recent tool calls, most first: (name, tool calls).
    pub touched: Vec<(String, usize)>,
    pub started_at: Option<i64>,
    pub pid: Option<u32>,
    pub pane: Option<Pane>,
    /// Timestamp of the newest transcript entry (or the job's last update).
    pub updated: Option<String>,
    /// Background sessions: the question it left for you, from its job file.
    pub needs: Option<String>,
    pub suggested_reply: Option<String>,
    /// Most recent conversation lines, oldest first.
    pub feed: Vec<FeedLine>,
    /// Messages sent from Hot Swap: waiting and recently delivered (filled in by the app).
    pub messages: Vec<crate::inbox::MessageStatus>,
    /// Subagents this session spawned (D103). Claude's own `idle` can mean "waiting on subagents".
    pub subagents: Subagents,
    /// The model it is running (H7): the newest one its transcript names; empty when unknown.
    pub model: Option<String>,
    /// How the conversation opened, when the agent reports it apart from the name (H9: Codex
    /// retitles its threads, so a run Hot Swap started is known by its `[Hot Swap]` first prompt).
    pub opening: Option<String>,
    /// H10: tokens in its context at the last turn, and the window when the log says (Codex).
    pub context: Option<u64>,
    pub context_window: Option<u64>,
    /// H10, set by the app: how Hot Swap launched it, while it is free to take a matching task.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warm: Option<crate::warm::Launch>,
}

impl Session {
    pub fn provider(&self) -> &'static str {
        self.model_provider.unwrap_or(if self.ollama { "ollama" } else { self.agent })
    }
}

/// A subagent that wrote nothing for this long isn't running, though it never finished.
const SUBAGENT_QUIET: u64 = 90;

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Subagents {
    /// Not finished and wrote to its transcript recently.
    pub running: usize,
    /// Not finished but quiet: stalled, or waiting on something.
    pub idle: usize,
    pub finished: usize,
}

impl Subagents {
    pub fn is_running(&self) -> bool {
        self.running > 0
    }
}

/// Tally subagents from (finished, seconds since their transcript last changed).
pub fn tally_subagents(entries: &[(bool, u64)]) -> Subagents {
    let mut s = Subagents::default();
    for &(done, age) in entries {
        if done {
            s.finished += 1;
        } else if age <= SUBAGENT_QUIET {
            s.running += 1;
        } else {
            s.idle += 1;
        }
    }
    s
}

/// `<transcript dir>/<session id>/subagents/agent-*.{jsonl,meta.json}`; `finished` is in the meta.
fn read_subagents(transcript: &Path) -> Subagents {
    let Some(dir) = transcript.with_extension("").join("subagents").read_dir().ok() else { return Subagents::default() };
    let now = SystemTime::now();
    let entries: Vec<(bool, u64)> = dir
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .map(|e| {
            let p = e.path();
            let done = fs::read_to_string(p.with_extension("meta.json"))
                .ok()
                .and_then(|m| serde_json::from_str::<Value>(&m).ok())
                .and_then(|v| v.get("finished").and_then(Value::as_bool))
                .unwrap_or(false);
            let age = e.metadata().ok().and_then(|m| m.modified().ok()).and_then(|m| now.duration_since(m).ok()).map_or(u64::MAX, |d| d.as_secs());
            (done, age)
        })
        .collect();
    tally_subagents(&entries)
}

/// A conversation message for the thread: whole (line breaks kept), up to `MAX_MESSAGE` chars.
pub(crate) fn message(s: &str) -> String {
    let t = s.trim();
    if t.chars().count() > MAX_MESSAGE {
        let mut c: String = t.chars().take(MAX_MESSAGE).collect();
        c.push('…');
        c
    } else {
        t.to_string()
    }
}

pub(crate) fn one_line(s: &str) -> String {
    let joined = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.chars().count() > MAX_TEXT {
        let mut t: String = joined.chars().take(MAX_TEXT).collect();
        t.push('…');
        t
    } else {
        joined
    }
}

/// Project folder name for a working directory under `root`.
pub fn project_of(root: &Path, cwd: &Path) -> Option<String> {
    let root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let cwd = fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let Ok(rel) = cwd.strip_prefix(&root) else {
        // A folder added from elsewhere (D28) is a link in the projects folder: an agent working
        // in the real folder still belongs to it.
        let (name, inside) = fs::read_dir(&root).ok()?.flatten().find_map(|e| {
            let real = fs::canonicalize(e.path()).ok()?;
            fs::symlink_metadata(e.path()).ok()?.file_type().is_symlink().then_some(())?;
            cwd.strip_prefix(&real).ok().map(|r| (e.file_name().to_string_lossy().into_owned(), r.to_path_buf()))
        })?;
        return crate::scan::key_for(std::iter::once(name).chain(inside.components().map(|c| c.as_os_str().to_string_lossy().into_owned())));
    };
    // Inside the Sandbox case or a group, the project is a subfolder (`Sandbox/<sub>`, `<group>/<sub>`).
    crate::scan::key_for(rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()))
}

// ---------- tmux ----------

fn tmux_panes() -> Vec<(u32, Pane)> {
    let Ok(out) = Command::new("tmux")
        .args(["list-panes", "-a", "-F", "#{pane_pid}\t#{pane_id}\t#{session_name}:#{window_index}.#{pane_index}\t#{session_attached}"])
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let mut it = l.split('\t');
            let pid = it.next()?.parse().ok()?;
            let id = it.next()?.to_string();
            let target = it.next()?.to_string();
            if target.starts_with(crate::term::VIEW_PREFIX) {
                return None; // Hot Swap's own terminal views share the panes
            }
            let attached = it.next().is_some_and(|a| a != "0");
            Some((pid, Pane { label: pane_label(&target, attached), id, target }))
        })
        .collect()
}

/// Parent pid from `/proc/<pid>/stat` (Linux). The command name can hold spaces, so
/// parse after its closing parenthesis.
#[cfg(not(target_os = "macos"))]
fn parent_pid(pid: u32) -> Option<u32> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let after = &stat[stat.rfind(')')? + 2..];
    after.split(' ').nth(1)?.parse().ok()
}

#[cfg(target_os = "macos")]
fn parent_pid(pid: u32) -> Option<u32> {
    let ps = Command::new("ps").args(["-p", &pid.to_string(), "-o", "ppid="]).output().ok()?;
    std::str::from_utf8(&ps.stdout).ok()?.trim().parse().ok()
}

fn pane_for(pid: u32, panes: &[(u32, Pane)]) -> Option<Pane> {
    let mut p = pid;
    for _ in 0..16 {
        if let Some((_, pane)) = panes.iter().find(|(pp, _)| *pp == p) {
            return Some(pane.clone());
        }
        p = parent_pid(p)?;
        if p <= 1 {
            return None;
        }
    }
    None
}

// ---------- transcripts ----------

fn claude_home() -> Option<PathBuf> {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".claude")))
}

/// `~/.claude/projects/<encoded cwd>/<session id>.jsonl`, found by name so the folder
/// encoding doesn't matter.
pub fn transcript_path(session_id: &str) -> Option<PathBuf> {
    let projects = claude_home()?.join("projects");
    let file = format!("{session_id}.jsonl");
    fs::read_dir(projects).ok()?.flatten().map(|d| d.path().join(&file)).find(|p| p.is_file())
}

fn tail(path: &Path) -> Option<String> {
    let mut f = File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    f.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf).into_owned();
    // Drop the partial first line unless we started at the beginning.
    Some(if start > 0 { text.split_once('\n').map(|(_, r)| r.to_string()).unwrap_or_default() } else { text })
}

/// Parsed transcript tails, reused until the file changes (size or modification time).
pub(crate) fn tail_cached(path: &Path, keep: usize, root: &Path, parse: fn(&str, usize, Option<&Path>) -> Tail) -> Option<Tail> {
    type Key = (u64, SystemTime, usize);
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (Key, Tail)>>> = OnceLock::new();
    let meta = fs::metadata(path).ok()?;
    let key: Key = (meta.len(), meta.modified().ok()?, keep);
    let cache = CACHE.get_or_init(Default::default);
    if let Some((k, t)) = cache.lock().ok()?.get(path) {
        if *k == key {
            return Some(t.clone());
        }
    }
    let t = parse(&tail(path)?, keep, Some(root));
    cache.lock().ok()?.insert(path.to_path_buf(), (key, t.clone()));
    Some(t)
}

fn tool_brief(name: &str, input: &Value) -> String {
    let field = ["description", "file_path", "command", "pattern", "url", "query", "prompt", "skill"]
        .iter()
        .find_map(|k| input.get(*k).and_then(Value::as_str))
        .unwrap_or("");
    let field = field.rsplit('/').next().filter(|_| input.get("file_path").is_some()).unwrap_or(field);
    one_line(&format!("{name}: {field}"))
}

/// Project folders a tool call's input mentions (absolute or `~/` paths under `root`).
pub(crate) fn projects_in(input: &Value, root: &Path) -> Vec<String> {
    let text = input.to_string();
    let abs = format!("{}/", root.display());
    let tilde = std::env::var("HOME").ok().and_then(|h| root.strip_prefix(&h).ok().map(|r| format!("~/{}/", r.display())));
    let mut found: Vec<String> = Vec::new();
    for prefix in std::iter::once(abs).chain(tilde) {
        for (i, _) in text.match_indices(&prefix) {
            let rest = &text[i + prefix.len()..];
            let seg = |r: &str| -> String { r.chars().take_while(|c| !matches!(c, '/' | '"' | ' ' | '\\' | '\'' | ')' | ';' | '&' | '|' | '\n')).collect() };
            // Up to three folders deep: the Sandbox case and groups hold their projects lower down.
            let mut parts = Vec::new();
            let mut r = rest;
            while parts.len() < 3 {
                let p = seg(r);
                if p.is_empty() {
                    break;
                }
                r = &r[p.len()..];
                parts.push(p);
                match r.strip_prefix('/') {
                    Some(next) => r = next,
                    None => break,
                }
            }
            let name = crate::scan::key_for(parts).unwrap_or_default();
            if !name.is_empty() && !name.starts_with('.') && !found.contains(&name) {
                found.push(name);
            }
        }
    }
    found
}

/// What a transcript tail says: the feed, the newest timestamp, and which projects the
/// recent tool calls touched.
#[derive(Clone)]
pub struct Tail {
    pub feed: Vec<FeedLine>,
    pub updated: Option<String>,
    pub touched: Vec<(String, usize)>,
    /// A turn was still running at the end (only Codex logs say).
    pub busy: bool,
    /// The newest model the log names.
    pub model: Option<String>,
    /// H10: tokens in context at the newest turn that reports usage, and the window if known.
    pub context: Option<u64>,
    pub context_window: Option<u64>,
}

/// How many recent tool calls decide where a session is working.
const RECENT_TOOLS: usize = 40;

/// Conversation lines from transcript text: what you typed, Claude's replies, and tool calls.
/// Thinking, tool results, subagent traffic and injected context are left out.
pub fn parse_feed(text: &str, keep: usize, root: Option<&Path>) -> Tail {
    let mut out: Vec<FeedLine> = Vec::new();
    let mut updated = None;
    let mut tool_projects: Vec<Vec<String>> = Vec::new();
    let mut model = None;
    let mut context = None;
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
        if kind != "user" && kind != "assistant" {
            continue;
        }
        if v.get("isSidechain").and_then(Value::as_bool) == Some(true) || v.get("isMeta").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let at = v.get("timestamp").and_then(Value::as_str).map(str::to_string);
        if at.is_some() {
            updated = at.clone();
        }
        // Claude writes `<synthetic>` for its own notices: not a model.
        if let Some(m) = v.pointer("/message/model").and_then(Value::as_str).filter(|m| !m.starts_with('<')) {
            model = Some(m.to_string());
        }
        // Everything the turn sent plus what it wrote: the context the next turn starts from.
        if let Some(u) = v.pointer("/message/usage").filter(|_| kind == "assistant") {
            let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
            context = Some(n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens") + n("output_tokens"));
        }
        let content = v.pointer("/message/content");
        let mut push = |who, text: String| {
            let t = text.trim();
            // Command wrappers and system notices start with a tag; they aren't conversation.
            if !t.is_empty() && !t.starts_with('<') {
                out.push(FeedLine { at: at.clone(), who, text: message(t) });
            }
        };
        match content {
            Some(Value::String(s)) if kind == "user" => push("you", s.clone()),
            Some(Value::Array(blocks)) => {
                for b in blocks {
                    match (b.get("type").and_then(Value::as_str), kind) {
                        (Some("text"), "user") => push("you", b.get("text").and_then(Value::as_str).unwrap_or("").into()),
                        (Some("text"), "assistant") => push("claude", b.get("text").and_then(Value::as_str).unwrap_or("").into()),
                        (Some("tool_use"), _) => {
                            let name = b.get("name").and_then(Value::as_str).unwrap_or("tool");
                            let input = b.get("input").unwrap_or(&Value::Null);
                            push("tool", tool_brief(name, input));
                            if let Some(root) = root {
                                tool_projects.push(projects_in(input, root));
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    let skip = out.len().saturating_sub(keep);
    Tail { feed: out.split_off(skip), updated, touched: rank_projects(&tool_projects), busy: false, model, context, context_window: None }
}

/// Projects by how many of the recent tool calls touched them.
pub(crate) fn rank_projects(tool_projects: &[Vec<String>]) -> Vec<(String, usize)> {
    let mut counts: Vec<(String, usize)> = Vec::new();
    // Newest calls first, so ties go to the more recent project.
    for names in tool_projects.iter().rev().take(RECENT_TOOLS) {
        for n in names {
            match counts.iter_mut().find(|(c, _)| c == n) {
                Some((_, k)) => *k += 1,
                None => counts.push((n.clone(), 1)),
            }
        }
    }
    counts.sort_by(|a, b| b.1.cmp(&a.1)); // stable: equal counts keep recency order
    counts
}

// ---------- listing ----------

/// Claude Code started by Hot Swap's Ollama route carries `ANTHROPIC_AUTH_TOKEN=ollama` (Linux: /proc).
fn s_pid_ollama(pid: Option<u64>) -> bool {
    pid.and_then(|p| fs::read(format!("/proc/{p}/environ")).ok())
        .is_some_and(|e| e.split(|b| *b == 0).any(|kv| kv == b"ANTHROPIC_AUTH_TOKEN=ollama"))
}

/// Parse `claude agents --json`.
pub fn parse_agents(json: &str, root: &Path) -> Vec<Session> {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(json) else { return Vec::new() };
    list.iter()
        .filter_map(|v| {
            let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
            let cwd = PathBuf::from(s("cwd")?);
            Some(Session {
                agent: "claude",
                codex_standalone: false,
                model_provider: None,
                ollama: s_pid_ollama(v.get("pid").and_then(Value::as_u64)),
                id: s("id").unwrap_or_default(),
                session_id: s("sessionId")?,
                kind: s("kind").unwrap_or_else(|| "interactive".into()),
                name: s("name"),
                // A permission or input prompt is `waiting` here; the board's word is `blocked`.
                status: match s("status").or_else(|| s("state")).as_deref() {
                    Some("waiting") => "blocked".into(),
                    other => other.unwrap_or("unknown").into(),
                },
                project: project_of(root, &cwd),
                working_in: project_of(root, &cwd),
                touched: Vec::new(),
                cwd,
                started_at: v.get("startedAt").and_then(Value::as_i64),
                pid: v.get("pid").and_then(Value::as_u64).map(|p| p as u32),
                pane: None,
                updated: None,
                messages: Vec::new(),
                subagents: Subagents::default(),
                model: None,
                opening: None,
                context: None,
                context_window: None,
                warm: None,
                needs: s("waitingFor"),
                suggested_reply: None,
                feed: Vec::new(),
            })
        })
        .collect()
}

/// `~/.claude/jobs/<id>/state.json`: a background session's job record.
fn job_state(id: &str) -> Option<Value> {
    let text = fs::read_to_string(claude_home()?.join("jobs").join(id).join("state.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// Is Claude's background service running? It keeps a control socket under
/// `$TMPDIR/cc-daemon-<uid>/<id>/control.sock`. No such folder means no live background session.
fn daemon_running() -> bool {
    let Some(uid) = fs::metadata("/proc/self").ok().map(|m| std::os::unix::fs::MetadataExt::uid(&m)) else { return true };
    let dir = std::env::temp_dir().join(format!("cc-daemon-{uid}"));
    let Ok(rd) = fs::read_dir(&dir) else { return false };
    rd.flatten().any(|e| e.path().join("control.sock").exists())
}

/// `claude logs` takes ~0.5 s, so its answer is kept for a minute per session.
const DEAD_TTL: Duration = Duration::from_secs(60);

fn background_is_dead_cached(id: &str) -> bool {
    if !daemon_running() {
        return true;
    }
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, bool)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some((at, dead)) = cache.lock().ok().and_then(|c| c.get(id).copied()) {
        if at.elapsed() < DEAD_TTL {
            return dead;
        }
    }
    let dead = background_is_dead(id);
    if let Ok(mut c) = cache.lock() {
        c.insert(id.to_string(), (Instant::now(), dead));
    }
    dead
}

/// A background session whose daemon is gone: `claude logs` can't reach it. Claude's
/// registry keeps such entries (e.g. after a reboot) with their last state, often `blocked`.
fn background_is_dead(id: &str) -> bool {
    match Command::new("claude").args(["logs", id]).output() {
        Ok(out) => {
            let text = String::from_utf8_lossy(&out.stderr) + String::from_utf8_lossy(&out.stdout);
            !out.status.success() || text.contains("Couldn't read logs")
        }
        Err(_) => false,
    }
}

/// Every live Claude Code, Codex and Hot Swap local-agent session, with up to `feed_lines` recent lines each.
pub fn list(root: &Path, feed_lines: usize) -> Vec<Session> {
    let mut sessions = claude_list(root, feed_lines);
    sessions.extend(crate::codex::list(root, feed_lines));
    sessions.extend(crate::local_agent::sessions(&crate::store::default_data_dir(), root, feed_lines));
    let panes = tmux_panes();
    for s in &mut sessions {
        s.pane = s.pid.and_then(|p| pane_for(p, &panes));
        // D73: some permission requests never reach the registry's state, so read the screen.
        if matches!(s.status.as_str(), "busy" | "idle") && s.needs.is_none() {
            if let Some(p) = &s.pane {
                if pane_tail(&p.id).is_some_and(|t| permission_prompt(&t)) {
                    s.status = "blocked".into();
                    s.needs = Some(PERMISSION_NEEDS.into());
                }
            }
        }
    }
    sessions
}

/// `needs` text of a session found waiting on a permission prompt (the front end matches it).
pub const PERMISSION_NEEDS: &str = "permission for a tool call";

/// The last lines of a tmux pane's screen (what is visible now), or None if tmux can't say.
fn pane_tail(pane_id: &str) -> Option<String> {
    check_pane(pane_id).ok()?;
    let out = Command::new("tmux").args(["capture-pane", "-p", "-J", "-t", pane_id]).env_remove("TMUX").output().ok()?;
    out.status.success().then(|| {
        let text = String::from_utf8_lossy(&out.stdout);
        let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
        lines[lines.len().saturating_sub(14)..].join("\n")
    })
}

/// Does this screen end in an approval prompt (Claude Code, Codex or the local agent)? A question
/// phrase plus an answer marker, in the last lines only, so old scrollback can't match.
fn permission_prompt(tail: &str) -> bool {
    let t = tail.to_lowercase();
    let ask = ["do you want to", "would you like to run", "allow this", "allow codex to", "approve this", "run this command?", "make this edit"];
    let answer = ["1. yes", "yes, and don", "esc to cancel", "(y/n)", "[y/n]", "press enter to confirm", "enter to approve", "y/n/a"];
    ask.iter().any(|a| t.contains(a)) && answer.iter().any(|a| t.contains(a))
}

/// Empty if `claude` isn't installed.
fn claude_list(root: &Path, feed_lines: usize) -> Vec<Session> {
    let Ok(out) = Command::new("claude").args(["agents", "--json"]).output() else { return Vec::new() };
    if !out.status.success() {
        return Vec::new();
    }
    let mut sessions = parse_agents(&String::from_utf8_lossy(&out.stdout), root);
    for s in &mut sessions {
        if let Some(p) = transcript_path(&s.session_id) {
            s.subagents = read_subagents(&p);
        }
        if let Some(t) = transcript_path(&s.session_id).and_then(|p| tail_cached(&p, feed_lines, root, parse_feed)) {
            s.feed = t.feed;
            s.updated = t.updated;
            s.model = t.model;
            (s.context, s.context_window) = (t.context, t.context_window);
            // Only folders that exist on the board count (paths can name files or old folders).
            s.touched = t.touched.into_iter().filter(|(n, _)| root.join(n).is_dir()).collect();
            if let Some((top, _)) = s.touched.first() {
                s.working_in = Some(top.clone());
            }
        }
        if s.kind == "background" && !s.id.is_empty() {
            let job = job_state(&s.id);
            let field = |k: &str| job.as_ref().and_then(|j| j.get(k)).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
            s.needs = field("needs").or(s.needs.take());
            s.suggested_reply = field("suggestedReply");
            if s.updated.is_none() {
                s.updated = field("updatedAt");
            }
            if background_is_dead_cached(&s.id) {
                // No process. With a job record it can be resumed (`claude respawn`): parked.
                s.status = if job.is_some() { "parked" } else { "stale" }.into();
            }
        }
    }
    sessions
}

fn check_pane(pane_id: &str) -> std::io::Result<()> {
    if pane_id.len() < 2 || !pane_id.starts_with('%') || !pane_id[1..].chars().all(|c| c.is_ascii_digit()) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a tmux pane id"));
    }
    Ok(())
}

/// Type a message into a Claude (or Hot Swap local-agent) session's tmux pane and press Enter,
/// as one line prefixed `[Hot Swap]`. Refuses unless the pane is still running one of them, so
/// nothing ever lands in a plain shell.
pub fn type_into(pane_id: &str, text: &str) -> std::io::Result<()> {
    check_pane(pane_id)?;
    let cmd = Command::new("tmux").args(["display-message", "-p", "-t", pane_id, "#{pane_current_command}\t#{pane_pid}\t#{window_index}.#{pane_index}"]).output()?;
    let out = String::from_utf8_lossy(&cmd.stdout).trim().to_string();
    let mut parts = out.split('\t');
    let (running, pane_pid, label) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next().unwrap_or(pane_id));
    // tmux names the foreground process group by its leader. Start runs `bash -c 'claude …;
    // exec $SHELL'`, where claude shares bash's group, so tmux says "bash": look in the group.
    let ok = running == "claude" || pane_pid.parse().ok().is_some_and(|p| foreground_has(p, "claude") || foreground_local_agent(p));
    if !ok {
        return Err(std::io::Error::other(format!("pane {label} is running {running:?}, not claude")));
    }
    let line = format!("[Hot Swap] {}", text.split_whitespace().collect::<Vec<_>>().join(" "));
    for args in [vec!["send-keys", "-t", pane_id, "-l", line.as_str()], vec!["send-keys", "-t", pane_id, "Enter"]] {
        if !Command::new("tmux").args(&args).status()?.success() {
            return Err(std::io::Error::other("tmux send-keys failed"));
        }
    }
    Ok(())
}

pub(crate) fn type_into_codex(pane_id: &str, pid: u32, text: &str) -> std::io::Result<()> {
    use std::io::Error;

    check_pane(pane_id)?;
    let panes = tmux_panes();
    let Some((pane_pid, _)) = panes.iter().find(|(_, pane)| pane.id == pane_id) else {
        return Err(Error::other("The Codex pane is no longer available."));
    };
    let active = stat_groups(*pane_pid).is_some_and(|(_, foreground)| {
        foreground > 0 && stat_groups(pid) == Some((foreground, foreground))
    });
    if !active || !pane_for(pid, &panes).is_some_and(|pane| pane.id == pane_id) {
        return Err(Error::other("Codex is no longer in the foreground of this pane."));
    }
    let text: String = text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
    let message = format!("[Hot Swap] {text}");
    // Bracketed paste keeps multiline input together and makes Enter submit the whole message.
    let buffer = format!("hotswap-{}", uuid::Uuid::new_v4());
    let check = format!("#{{&&:#{{==:#{{pane_pid}},{pane_pid}}},#{{==:#{{pane_current_command}},codex}}}}");
    let send = format!("paste-buffer -p -r -d -b {buffer} -t {pane_id} ; send-keys -t {pane_id} Enter");
    let changed = format!("delete-buffer -b {buffer} ; display-message -p changed");
    let out = Command::new("tmux")
        .args(["set-buffer", "-b", &buffer, "--", &message, ";",
               "if-shell", "-F", "-t", pane_id, &check, &send, &changed])
        .output()?;
    if !out.status.success() || !out.stdout.is_empty() {
        let _ = Command::new("tmux").args(["delete-buffer", "-b", &buffer]).output();
        return Err(Error::other("Could not send to the Codex pane."));
    }
    Ok(())
}

/// `pgrp` and the terminal's foreground group (`tpgid`) from `/proc/<pid>/stat` (Linux).
/// `tpgid` is -1 for a process with no terminal.
#[cfg(not(target_os = "macos"))]
fn stat_groups(pid: u32) -> Option<(i64, i64)> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let rest: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    Some((rest.get(2)?.parse().ok()?, rest.get(5)?.parse().ok()?))
}

#[cfg(target_os = "macos")]
fn stat_groups(pid: u32) -> Option<(i64, i64)> {
    let ps = Command::new("ps").args(["-p", &pid.to_string(), "-o", "pgid=,tpgid="]).output().ok()?;
    let mut groups = std::str::from_utf8(&ps.stdout).ok()?.split_whitespace();
    Some((groups.next()?.parse().ok()?, groups.next()?.parse().ok()?))
}

/// Whether a process called `name` is in the foreground process group of the terminal that
/// `pane_pid` (the pane's shell) runs on, i.e. it's what the user's keys would reach.
#[cfg(not(target_os = "macos"))]
fn foreground_has(pane_pid: u32, name: &str) -> bool {
    let Some((_, fg)) = stat_groups(pane_pid).filter(|&(_, fg)| fg > 0) else { return false };
    let Ok(rd) = fs::read_dir("/proc") else { return false };
    rd.flatten().filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok()).any(|pid| {
        stat_groups(pid).is_some_and(|(pg, _)| pg == fg) && fs::read_to_string(format!("/proc/{pid}/comm")).is_ok_and(|c| c.trim() == name)
    })
}

#[cfg(target_os = "macos")]
fn foreground_has(pane_pid: u32, name: &str) -> bool {
    let Some((_, fg)) = stat_groups(pane_pid).filter(|&(_, fg)| fg > 0) else { return false };
    Command::new("pgrep").args(["-g", &fg.to_string(), "-x", name]).output().is_ok_and(|o| o.status.success())
}

/// Whether `hotswap agent` (G7) is in the pane's foreground group. The app binary's name
/// varies (hotswap, hotswap-web, the desktop app), so look for its `agent` argument instead.
#[cfg(not(target_os = "macos"))]
fn foreground_local_agent(pane_pid: u32) -> bool {
    let Some((_, fg)) = stat_groups(pane_pid).filter(|&(_, fg)| fg > 0) else { return false };
    let Ok(rd) = fs::read_dir("/proc") else { return false };
    rd.flatten().filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok()).any(|pid| {
        stat_groups(pid).is_some_and(|(pg, _)| pg == fg)
            && fs::read(format!("/proc/{pid}/cmdline")).is_ok_and(|c| c.split(|b| *b == 0).nth(1) == Some(b"agent".as_slice()))
    })
}

#[cfg(target_os = "macos")]
fn foreground_local_agent(pane_pid: u32) -> bool {
    let Some((_, fg)) = stat_groups(pane_pid).filter(|&(_, fg)| fg > 0) else { return false };
    Command::new("pgrep").args(["-g", &fg.to_string(), "-f", " agent --name "]).output().is_ok_and(|o| o.status.success())
}

/// Bring a tmux pane to the front of its tmux session (switches window, then pane).
/// Doesn't type anything into it.
pub fn focus_pane(pane_id: &str) -> std::io::Result<()> {
    check_pane(pane_id)?;
    for args in [["select-window", "-t", pane_id], ["select-pane", "-t", pane_id]] {
        let ok = Command::new("tmux").args(args).status()?.success();
        if !ok {
            return Err(std::io::Error::other(format!("tmux {} failed", args[0])));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_waiting_claude_session_is_blocked_on_its_prompt() {
        let json = r#"[{"sessionId":"s1","cwd":"/p/A","status":"waiting","waitingFor":"permission prompt"}]"#;
        let s = super::parse_agents(json, std::path::Path::new("/p"));
        assert_eq!((s[0].status.as_str(), s[0].needs.as_deref()), ("blocked", Some("permission prompt")));
    }

    #[test]
    fn permission_prompts_are_found_on_screen() {
        assert!(super::permission_prompt("Bash command\n  rm -rf x\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel"));
        assert!(super::permission_prompt("Would you like to run the following command?\n  1. Yes, proceed (y)\n  Press enter to confirm"));
        assert!(!super::permission_prompt("I will ask: do you want to continue? Later.\n● Working… (esc to interrupt)"));
        assert!(!super::permission_prompt(""));
    }

    use super::*;

    #[test]
    fn sandbox_paths_name_the_mini_project() {
        let root = Path::new("/p");
        assert_eq!(project_of(root, Path::new("/p/Sandbox/toy/src")).as_deref(), Some("Sandbox/toy"));
        assert_eq!(project_of(root, Path::new("/p/Sandbox")).as_deref(), Some("Sandbox"));
        assert_eq!(project_of(root, Path::new("/p/other/sub")).as_deref(), Some("other"));
        let input = serde_json::json!({"file_path": "/p/Sandbox/toy/a.rs", "command": "ls /p/HotSwap/x"});
        let mut found = projects_in(&input, root);
        found.sort();
        assert_eq!(found, vec!["HotSwap".to_string(), "Sandbox/toy".to_string()]);
    }

    #[test]
    fn agents_json_normalizes_status_and_project() {
        let json = r#"[
          {"id":"b790acee","cwd":"/p/DRIFTERM","kind":"background","startedAt":1,"sessionId":"s1","name":"Editor","state":"blocked"},
          {"pid":42,"cwd":"/p/homeAssistant/sub","kind":"interactive","sessionId":"s2","name":"audit","status":"busy"},
          {"cwd":"/elsewhere","sessionId":"s3"}
        ]"#;
        let s = parse_agents(json, Path::new("/p"));
        assert_eq!(s.len(), 3);
        assert_eq!((s[0].status.as_str(), s[0].project.as_deref()), ("blocked", Some("DRIFTERM")));
        assert_eq!((s[1].status.as_str(), s[1].project.as_deref(), s[1].pid), ("busy", Some("homeAssistant"), Some(42)));
        assert_eq!((s[2].status.as_str(), s[2].project.as_deref()), ("unknown", None));
        assert!(parse_agents("not json", Path::new("/p")).is_empty());
    }

    #[test]
    fn model_is_the_newest_real_one() {
        let log = r#"{"type":"assistant","timestamp":"t1","message":{"model":"claude-sonnet-5-5","content":[{"type":"text","text":"a"}]}}
{"type":"assistant","timestamp":"t2","message":{"model":"claude-opus-5-5","content":[{"type":"text","text":"b"}]}}
{"type":"assistant","timestamp":"t3","message":{"model":"<synthetic>","content":[{"type":"text","text":"c"}]}}"#;
        assert_eq!(parse_feed(log, 10, None).model.as_deref(), Some("claude-opus-5-5"));
        // H10: the newest main-chain turn's usage is the context; a subagent's doesn't count.
        let usage = r#"{"type":"assistant","timestamp":"t1","message":{"usage":{"input_tokens":2,"cache_creation_input_tokens":20,"cache_read_input_tokens":300,"output_tokens":4},"content":[]}}
{"type":"assistant","isSidechain":true,"timestamp":"t2","message":{"usage":{"input_tokens":9999},"content":[]}}"#;
        assert_eq!(parse_feed(usage, 10, None).context, Some(326));
    }

    #[test]
    fn feed_keeps_conversation_and_tool_calls_only() {
        let text = [
            r#"{"type":"user","timestamp":"t1","message":{"content":"Fix the board"}}"#,
            r#"{"type":"user","timestamp":"t1b","isMeta":true,"message":{"content":"skill text"}}"#,
            r#"{"type":"user","timestamp":"t1c","message":{"content":"<command-name>/model</command-name>"}}"#,
            r#"{"type":"assistant","timestamp":"t2","message":{"content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"On it."},{"type":"tool_use","name":"Edit","input":{"file_path":"/a/b/board.js"}}]}}"#,
            r#"{"type":"user","timestamp":"t3","message":{"content":[{"type":"tool_result","content":"ok"}]}}"#,
            r#"{"type":"assistant","timestamp":"t4","isSidechain":true,"message":{"content":[{"type":"text","text":"subagent"}]}}"#,
            r#"{"type":"assistant","timestamp":"t5","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"cargo test","description":"Run tests"}}]}}"#,
            "not json",
        ]
        .join("\n");
        let t = parse_feed(&text, 10, None);
        let got: Vec<_> = t.feed.iter().map(|f| (f.who, f.text.as_str())).collect();
        assert_eq!(got, vec![("you", "Fix the board"), ("claude", "On it."), ("tool", "Edit: board.js"), ("tool", "Bash: Run tests")]);
        assert_eq!(t.updated.as_deref(), Some("t5"));
        assert_eq!(parse_feed(&text, 1, None).feed.len(), 1);
    }

    #[test]
    fn working_in_follows_recent_tool_paths() {
        let line = |input: &str| format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"tool_use","name":"X","input":{input}}}]}}}}"#);
        let text = [
            line(r#"{"file_path":"/p/homeAssistant/CLAUDE.md"}"#),
            line(r#"{"command":"cd /p/HotSwap/core && cargo test"}"#),
            line(r#"{"file_path":"/p/HotSwap/app/src/main.js"}"#),
            line(r#"{"command":"ls /p/Delta-2/plan /p/HotSwap"}"#),
            line(r#"{"command":"echo nothing here"}"#),
        ]
        .join("\n");
        let t = parse_feed(&text, 10, Some(Path::new("/p")));
        assert_eq!(t.touched, vec![("HotSwap".to_string(), 3), ("Delta-2".to_string(), 1), ("homeAssistant".to_string(), 1)]);
    }

    #[test]
    fn subagents_split_running_idle_finished() {
        let s = tally_subagents(&[(true, 5), (false, 10), (false, 600), (false, u64::MAX)]);
        assert_eq!((s.running, s.idle, s.finished), (1, 2, 1));
        assert!(s.is_running() && !Subagents::default().is_running());
    }

    #[test]
    fn focus_pane_rejects_non_pane_ids() {
        assert!(focus_pane("; rm -rf /").is_err());
        assert!(focus_pane("%").is_err());
    }

    #[test]
    fn foreground_group_lookup() {
        // This test process is in its own foreground group or none; either way a made-up name isn't in it.
        let me = std::process::id();
        assert!(stat_groups(me).is_some());
        assert!(!foreground_has(me, "no-such-process-name"));
        assert!(!foreground_has(u32::MAX, "claude"));
    }

    #[test]
    fn pane_labels() {
        assert_eq!(pane_label("work:2.1", true), "2.1");
        assert_eq!(pane_label("hotswap:1.1", false), "hotswap:1.1");
        assert_eq!(pane_label("my:odd:name:3.2", true), "3.2");
    }
}
