//! `hotswap agent`: Hot Swap's own agent loop for local models (G7). It talks to Ollama's
//! `/api/chat` directly with a few tools (read, write, edit, list, search, run), so an Ollama
//! run needs neither Codex nor Claude Code, nor their accounts or rate limits. It runs in a tmux
//! pane like the others: prints the conversation, then waits for the next message on stdin
//! (Hot Swap types `[Hot Swap] …` lines there, or leaves them in the inbox while it's busy).
//! The board finds it through `<data>/local/<id>.json`; the feed is `<id>.jsonl` beside it.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::sessions::{FeedLine, Session};

/// Tool calls in one turn before it stops and waits, so a looping model can't run forever.
const MAX_STEPS: usize = 150;
/// The same call this many times since the last file change gets a nudge instead of another run
/// (small models loop, often alternating between two calls).
const SAME_CALL: usize = 3;
const MAX_OUTPUT: usize = 16 * 1024;
const DEFAULT_CTX: u64 = 32768;
/// Ollama unloads a model after 5 minutes by default; a run pauses for the owner far longer than
/// that, and a weight reload is slow. 30 minutes idle keeps one warm without holding the GPU all day.
pub const KEEP_ALIVE: &str = "30m";
/// Cap on one reply, so a model stuck repeating itself (or thinking in circles) is cut off
/// instead of filling the context.
const MAX_REPLY_TOKENS: u64 = 8192;
/// Tool-call turns in a row that change nothing before the watchdog steps in.
const STALL_TURNS: usize = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Asks before commands that aren't plainly read-only and before writes outside the folder.
    Default,
    /// Asks only for risky commands (push, hard reset, sudo, rm -rf, …) and writes outside the folder.
    Auto,
    /// Never asks.
    Full,
}

#[derive(Debug, Clone)]
pub struct Opts {
    pub model: String,
    pub host: Option<String>,
    /// `subq`: SubQ's OpenAI-style API instead of Ollama (D133). The key is read from the data folder.
    pub subq: bool,
    pub mode: Mode,
    pub name: Option<String>,
    pub ctx: u64,
    pub prompt: String,
}

/// `hotswap agent --model M [--host H] [--mode default|auto|full] [--name N] [--ctx TOKENS] PROMPT`
pub fn parse_args(args: &[String]) -> Result<Opts, String> {
    let mut o = Opts { model: String::new(), host: None, subq: false, mode: Mode::Default, name: None, ctx: DEFAULT_CTX, prompt: String::new() };
    let mut words = Vec::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let mut val = |k: &str| it.next().cloned().ok_or(format!("--{k} needs a value"));
        match a.as_str() {
            "--model" => o.model = val("model")?,
            "--host" => o.host = Some(val("host")?).filter(|h| !h.trim().is_empty()),
            "--provider" => match val("provider")?.as_str() {
                "subq" => o.subq = true,
                "ollama" => o.subq = false,
                p => return Err(format!("--provider is ollama or subq, not {p}")),
            },
            "--name" => o.name = Some(val("name")?),
            "--ctx" => o.ctx = val("ctx")?.parse().map_err(|_| "--ctx is a number of tokens")?,
            "--mode" => {
                o.mode = match val("mode")?.as_str() {
                    "default" => Mode::Default,
                    "auto" => Mode::Auto,
                    "full" => Mode::Full,
                    m => return Err(format!("--mode is default, auto or full, not {m}")),
                }
            }
            s if s.starts_with("--") => return Err(format!("unknown option {s}")),
            _ => words.push(a.clone()),
        }
    }
    if o.model.is_empty() {
        return Err("--model is required (an Ollama model, e.g. qwen3:8b, or a SubQ one)".into());
    }
    o.prompt = words.join(" ");
    Ok(o)
}

// ---- the board's view ----------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct State {
    pub id: String,
    pub pid: u32,
    pub cwd: PathBuf,
    pub model: String,
    pub name: Option<String>,
    /// `busy`, `idle` or `blocked` (waiting for an approval).
    pub status: String,
    pub started_at: i64,
    pub updated: String,
    /// What it's waiting on while blocked.
    pub needs: Option<String>,
    /// `subq` when the model is served by SubQ.
    #[serde(default)]
    pub provider: Option<String>,
}

fn dir(data: &Path) -> PathBuf {
    data.join("local")
}

fn alive(pid: u32) -> bool {
    if cfg!(target_os = "linux") {
        // The pid must still be this program (pids get reused).
        fs::read(format!("/proc/{pid}/cmdline")).is_ok_and(|c| c.split(|b| *b == 0).any(|a| a == b"agent"))
    } else {
        Command::new("kill").args(["-0", &pid.to_string()]).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
    }
}

/// Live local-agent sessions for the board, newest feed lines last. Files of agents that are
/// gone are removed (their feed stays).
pub fn sessions(data: &Path, root: &Path, feed_lines: usize) -> Vec<Session> {
    let Ok(rd) = fs::read_dir(dir(data)) else { return Vec::new() };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().is_none_or(|x| x != "json") {
            continue;
        }
        let Some(st) = fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str::<State>(&t).ok()) else { continue };
        if !alive(st.pid) {
            let _ = fs::remove_file(&p);
            continue;
        }
        let feed = if feed_lines == 0 { Vec::new() } else { read_feed(&p.with_extension("jsonl"), feed_lines) };
        let project = crate::sessions::project_of(root, &st.cwd);
        out.push(Session {
            agent: "ollama",
            codex_standalone: false,
            ollama: true,
            model_provider: (st.provider.as_deref() == Some("subq")).then_some("subq"),
            id: st.id.chars().take(8).collect(),
            session_id: st.id.clone(),
            kind: "interactive".into(),
            name: st.name.clone(),
            status: st.status.clone(),
            cwd: st.cwd.clone(),
            working_in: project.clone(),
            project,
            touched: Vec::new(),
            started_at: Some(st.started_at * 1000), // ms, like Claude's
            pid: Some(st.pid),
            pane: None,
            updated: Some(st.updated.clone()),
            needs: st.needs.clone(),
            suggested_reply: None,
            feed,
            messages: Vec::new(),
            subagents: Default::default(),
            model: Some(st.model.clone()),
            opening: None,
            context: None,
            context_window: None,
            warm: None,
        });
    }
    out
}

#[derive(Deserialize)]
struct FeedRec {
    at: Option<String>,
    who: String,
    text: String,
}

fn read_feed(path: &Path, keep: usize) -> Vec<FeedLine> {
    let text = fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<FeedLine> = text
        .lines()
        .filter_map(|l| serde_json::from_str::<FeedRec>(l).ok())
        .map(|r| FeedLine { at: r.at, who: match r.who.as_str() { "you" => "you", "tool" => "tool", _ => "ollama" }, text: r.text })
        .collect();
    let skip = lines.len().saturating_sub(keep);
    lines.into_iter().skip(skip).collect()
}

/// The run's files and how it reports itself.
struct Board {
    state: State,
    path: PathBuf,
    feed: PathBuf,
}

impl Board {
    fn new(data: &Path, o: &Opts, cwd: &Path) -> io::Result<Board> {
        let d = dir(data);
        fs::create_dir_all(&d)?;
        let id = uuid::Uuid::new_v4().to_string();
        let now = crate::store::now_utc();
        let state = State {
            id: id.clone(),
            pid: std::process::id(),
            cwd: cwd.to_path_buf(),
            model: o.model.clone(),
            name: o.name.clone(),
            status: "busy".into(),
            started_at: crate::store::parse_utc(&now).unwrap_or(0),
            updated: now,
            needs: None,
            provider: o.subq.then(|| "subq".to_string()),
        };
        let b = Board { path: d.join(format!("{id}.json")), feed: d.join(format!("{id}.jsonl")), state };
        b.save();
        Ok(b)
    }

    fn save(&self) {
        let tmp = self.path.with_extension("json.tmp");
        if fs::write(&tmp, serde_json::to_string(&self.state).unwrap_or_default()).is_ok() {
            let _ = fs::rename(&tmp, &self.path);
        }
    }

    fn status(&mut self, status: &str, needs: Option<String>) {
        self.state.status = status.into();
        self.state.needs = needs;
        self.state.updated = crate::store::now_utc();
        self.save();
    }

    fn say(&mut self, who: &str, text: &str) {
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        let now = crate::store::now_utc();
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&self.feed) {
            let _ = writeln!(f, "{}", json!({ "at": now, "who": who, "text": text }));
        }
        self.state.updated = now;
        self.save();
    }
}

impl Drop for Board {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

// ---- tools ---------------------------------------------------------------------------------

fn tool(name: &str, desc: &str, props: Value, required: &[&str]) -> Value {
    json!({ "type": "function", "function": { "name": name, "description": desc,
        "parameters": { "type": "object", "properties": props, "required": required } } })
}

fn tools() -> Value {
    let s = |d: &str| json!({ "type": "string", "description": d });
    let n = |d: &str| json!({ "type": "integer", "description": d });
    json!([
        tool("read_file", "Read a text file, with line numbers. For long files read a part with offset and limit.",
            json!({ "path": s("file path, relative to the project folder"), "offset": n("first line, from 1"), "limit": n("lines to read, default 400") }), &["path"]),
        tool("write_file", "Create a file, or replace a whole file, with the given content.",
            json!({ "path": s("file path"), "content": s("the complete new content") }), &["path", "content"]),
        tool("edit_file", "Replace old_text with new_text in a file. old_text must occur exactly once: include a few surrounding lines to make it unique.",
            json!({ "path": s("file path"), "old_text": s("exact text to replace"), "new_text": s("replacement text") }), &["path", "old_text", "new_text"]),
        tool("list_files", "List a folder's entries; folders end with /.",
            json!({ "path": s("folder, default the project folder") }), &[]),
        tool("search", "Search file contents for a regular expression (grep -E), recursively. Returns path:line:text.",
            json!({ "pattern": s("extended regular expression"), "path": s("folder or file, default the project folder") }), &["pattern"]),
        tool("run_command", "Run a shell command (sh -c) in the project folder; returns its output and exit code. Use it for builds, tests, git and the hotswap command.",
            json!({ "command": s("the command line"), "timeout_secs": n("default 120, at most 1800") }), &["command"]),
    ])
}

struct Ctx {
    /// Holds a `hotswap` link to this program, put first on the commands' PATH.
    bin: Option<PathBuf>,
    cwd: PathBuf,
    data: PathBuf,
    mode: Mode,
    id: String,
    /// The user answered "always" to an approval.
    always: bool,
}

fn resolve(cwd: &Path, p: &str) -> PathBuf {
    let p = p.trim();
    match p.strip_prefix("~/") {
        Some(rest) => std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default().join(rest),
        None => cwd.join(p),
    }
}

/// Collapse `.` and `..` without touching the disk (the file may not exist yet).
fn normal(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::ParentDir => { out.pop(); }
            std::path::Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

/// Commands that only look: Default mode runs them without asking.
pub fn read_only(cmd: &str) -> bool {
    // Silencing a stream or merging stderr into stdout writes no file; `2>&1` is in most checks.
    let cmd = ["&>/dev/null", "2>/dev/null", ">/dev/null", "2>&1", "1>&2"].iter().fold(cmd.to_string(), |c, r| c.replace(r, " "));
    if cmd.contains('>') || cmd.contains('`') || cmd.contains("$(") {
        return false;
    }
    let looks = |seg: &str| {
        let w: Vec<&str> = seg.split_whitespace().collect();
        let Some(first) = w.first() else { return true };
        let prog = first.rsplit('/').next().unwrap_or(first);
        match prog {
            "ls" | "cat" | "head" | "tail" | "wc" | "grep" | "rg" | "pwd" | "echo" | "tree" | "file" | "stat" | "which" | "diff" | "sort" | "uniq" | "cut" | "true"
            | "readlink" | "realpath" | "basename" | "dirname" | "date" | "df" | "du" | "ps" | "whoami" | "uname" => true,
            // Only the subcommands that look (`systemctl --user is-active x`, not `restart`).
            "systemctl" => w.iter().skip(1).find(|a| !a.starts_with('-')).is_some_and(|s| ["is-active", "is-enabled", "is-failed", "status", "show", "cat", "list-units", "list-unit-files"].contains(s)),
            "find" => !w.iter().any(|a| ["-delete", "-exec", "-execdir", "-ok"].contains(a)),
            "sed" => !w.iter().any(|a| a.starts_with("-i")),
            "git" => w.get(1).is_some_and(|s| ["status", "diff", "log", "show", "branch", "rev-parse", "ls-files", "blame", "grep"].contains(s)),
            "hotswap" | "hotswap-web" => true,
            _ => false,
        }
    };
    cmd.split(['|', ';', '&', '\n']).all(|s| looks(s.trim()))
}

/// Commands worth a question even in Auto mode.
pub fn risky(cmd: &str) -> bool {
    let c = format!(" {} ", cmd.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" "));
    [" rm -rf", " rm -fr", " rm -r ", " git push", " git reset --hard", " git clean", " git checkout -- ", " git restore", " sudo ", " mkfs", " dd ",
     " shutdown", " reboot", " systemctl ", " kill ", " pkill", " killall", " chmod -r", " chown -r", "| sh ", "| bash ", " npm publish", " cargo publish"]
        .iter().any(|r| c.contains(r))
}

fn arg<'a>(args: &'a Value, k: &str) -> &'a str {
    args.get(k).and_then(Value::as_str).unwrap_or("")
}

/// What to ask the user before this call, if anything.
fn approval(ctx: &Ctx, name: &str, args: &Value) -> Option<String> {
    if ctx.mode == Mode::Full || ctx.always {
        return None;
    }
    match name {
        "write_file" | "edit_file" => {
            let p = normal(&resolve(&ctx.cwd, arg(args, "path")));
            (!p.starts_with(&ctx.cwd) && !p.starts_with(&ctx.data)).then(|| format!("{name} outside the project: {}", p.display()))
        }
        "run_command" => {
            let c = arg(args, "command");
            let ask = match ctx.mode {
                Mode::Auto => risky(c),
                _ => !read_only(c),
            };
            ask.then(|| format!("run: {c}"))
        }
        _ => None,
    }
}

/// The board's text for a waiting approval. It says "permission" so the front end files it as one.
fn needs_permission(what: &str) -> String {
    format!("Permission to {what}? Answer yes, always or no (or say what to do instead).")
}

/// Keep the start and the end of long output; the end usually holds the error.
pub fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let head_end = (0..=max / 4).rev().find(|&i| s.is_char_boundary(i)).unwrap_or(0);
    let tail_start = (s.len() - max * 3 / 4..s.len()).find(|&i| s.is_char_boundary(i)).unwrap_or(s.len());
    format!("{}\n[… {} bytes left out …]\n{}", &s[..head_end], tail_start - head_end, &s[tail_start..])
}

fn run_tool(ctx: &Ctx, name: &str, args: &Value) -> String {
    let r = match name {
        "read_file" => read_file(ctx, args),
        "write_file" => {
            let p = resolve(&ctx.cwd, arg(args, "path"));
            let content = arg(args, "content");
            p.parent().map(fs::create_dir_all).transpose().and_then(|_| fs::write(&p, content))
                .map(|_| format!("Wrote {} ({} lines).", p.display(), content.lines().count()))
        }
        "edit_file" => edit_file(ctx, args),
        "list_files" => list_files(ctx, args),
        "search" => search(ctx, args),
        "run_command" => run_command(ctx, arg(args, "command"), args.get("timeout_secs").and_then(Value::as_u64).unwrap_or(120).clamp(1, 1800)),
        _ => Ok(format!("There is no tool called {name}. The tools are read_file, write_file, edit_file, list_files, search and run_command.")),
    };
    r.unwrap_or_else(|e| format!("Error: {e}"))
}

fn read_file(ctx: &Ctx, args: &Value) -> io::Result<String> {
    let p = resolve(&ctx.cwd, arg(args, "path"));
    let bytes = fs::read(&p)?;
    if bytes.iter().take(8192).any(|b| *b == 0) {
        return Ok(format!("{} is a binary file ({} bytes).", p.display(), bytes.len()));
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let from = args.get("offset").and_then(Value::as_u64).unwrap_or(1).max(1) as usize;
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(400).max(1) as usize;
    let mut out = String::new();
    for (i, l) in lines.iter().enumerate().skip(from - 1).take(limit) {
        out.push_str(&format!("{:>5}\t{l}\n", i + 1));
        if out.len() > MAX_OUTPUT * 3 {
            out.push_str("[stopped: output too long; read a smaller part]\n");
            break;
        }
    }
    let shown_to = (from - 1 + limit).min(lines.len());
    if from > 1 || shown_to < lines.len() {
        out.push_str(&format!("[lines {from}-{shown_to} of {}]\n", lines.len()));
    }
    Ok(if out.is_empty() { "(empty)".into() } else { out })
}

fn edit_file(ctx: &Ctx, args: &Value) -> io::Result<String> {
    let p = resolve(&ctx.cwd, arg(args, "path"));
    let (old, new) = (arg(args, "old_text"), arg(args, "new_text"));
    if old.is_empty() {
        return Ok("Error: old_text is empty. To create a file use write_file.".into());
    }
    let text = fs::read_to_string(&p)?;
    match text.matches(old).count() {
        1 => {
            fs::write(&p, text.replacen(old, new, 1))?;
            Ok(format!("Edited {}.", p.display()))
        }
        0 => Ok(format!("Error: old_text was not found in {}. Read the file again and copy the text exactly.", p.display())),
        n => Ok(format!("Error: old_text occurs {n} times in {}; include more surrounding text so it occurs once.", p.display())),
    }
}

fn list_files(ctx: &Ctx, args: &Value) -> io::Result<String> {
    let p = resolve(&ctx.cwd, Some(arg(args, "path")).filter(|s| !s.is_empty()).unwrap_or("."));
    let mut names: Vec<String> = fs::read_dir(&p)?
        .flatten()
        .map(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            if e.file_type().is_ok_and(|t| t.is_dir()) { format!("{n}/") } else { n }
        })
        .collect();
    names.sort();
    let total = names.len();
    names.truncate(500);
    let mut out = names.join("\n");
    if total > 500 {
        out.push_str(&format!("\n[… {} more]", total - 500));
    }
    Ok(if out.is_empty() { "(empty folder)".into() } else { out })
}

fn search(ctx: &Ctx, args: &Value) -> io::Result<String> {
    let path = Some(arg(args, "path")).filter(|s| !s.is_empty()).unwrap_or(".");
    let out = Command::new("grep")
        .args(["-rnIE", "--exclude-dir=.git", "--exclude-dir=node_modules", "--exclude-dir=target", "--exclude-dir=dist", "-e", arg(args, "pattern"), "--", path])
        .current_dir(&ctx.cwd)
        .stdin(Stdio::null())
        .output()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Ok(if err.trim().is_empty() { "No matches.".into() } else { format!("Error: {}", err.trim()) });
    }
    let mut s: String = lines.iter().take(200).map(|l| clip(l, 300) + "\n").collect();
    if lines.len() > 200 {
        s.push_str(&format!("[… {} more matches; narrow the pattern or path]\n", lines.len() - 200));
    }
    Ok(s)
}

fn run_command(ctx: &Ctx, cmd: &str, timeout: u64) -> io::Result<String> {
    let tmp = std::env::temp_dir().join(format!("hotswap-agent-{}.out", uuid::Uuid::new_v4()));
    let f = File::create(&tmp)?;
    let mut c = Command::new("sh");
    c.arg("-c").arg(cmd).current_dir(&ctx.cwd).stdin(Stdio::null()).stdout(f.try_clone()?).stderr(f)
        // `hotswap log` / `ask` tell this run apart from Claude and Codex by it.
        .env("HOTSWAP_LOCAL_SESSION", &ctx.id);
    if let Some(bin) = &ctx.bin {
        let path = std::env::var_os("PATH").unwrap_or_default();
        c.env("PATH", std::env::join_paths(std::iter::once(bin.clone()).chain(std::env::split_paths(&path))).unwrap_or(path));
    }
    #[cfg(unix)]
    {
        // Its own process group, so a timeout stops everything it started.
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    let mut child = c.spawn()?;
    let deadline = Instant::now() + Duration::from_secs(timeout);
    let status = loop {
        if let Some(st) = child.try_wait()? {
            break Some(st);
        }
        if Instant::now() > deadline {
            // `kill -s SIG -- -PGID`: the group is the child's own (process_group(0) above).
            let _ = Command::new("kill").args(["-s", "KILL", "--", &format!("-{}", child.id())]).status();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let mut out = String::new();
    let _ = File::open(&tmp).and_then(|mut f| { let mut b = Vec::new(); f.read_to_end(&mut b).map(|_| out = String::from_utf8_lossy(&b).into_owned()) });
    let _ = fs::remove_file(&tmp);
    let end = match status {
        Some(st) => match st.code() { Some(code) => format!("[exit code {code}]"), None => "[stopped by a signal]".into() },
        None => format!("[timed out after {timeout} s and was stopped]"),
    };
    Ok(format!("{}\n{end}", clip(out.trim_end(), MAX_OUTPUT)))
}

// ---- talking to Ollama ---------------------------------------------------------------------

/// The `/api/chat` request. Sampling follows Qwen's published settings for agentic use (moderate
/// temperature, top-k 20, a presence penalty): greedy or hot decoding is what makes small models loop.
pub fn request_body(model: &str, messages: &[Value], ctx: u64) -> Value {
    json!({
        "model": model, "messages": messages, "tools": tools(), "stream": true, "keep_alive": KEEP_ALIVE,
        "options": { "num_ctx": ctx, "num_predict": MAX_REPLY_TOKENS, "temperature": 0.6, "top_p": 0.95, "top_k": 20, "repeat_penalty": 1.05, "presence_penalty": 0.4 }
    })
}

/// Spots a run going nowhere: the same reply again, calls that alternate between a few options,
/// or a long run of turns that never change a file. First it nudges; on the second sign it stops
/// so the owner (or the scheduler) can retry with a different model or a cloud provider.
#[derive(Default)]
pub struct Watchdog {
    replies: Vec<String>,
    calls: Vec<String>,
    /// Calls since the last change that repeated an earlier one. A new read or check is progress:
    /// a deploy or a debugging pass reads many files and runs many checks without editing.
    quiet: usize,
    seen: std::collections::HashSet<String>,
    strikes: usize,
}

pub enum Verdict {
    Fine,
    Nudge(String),
    Stop(String),
}

impl Watchdog {
    pub fn reply(&mut self, text: &str) {
        let t = text.trim();
        if t.len() > 40 {
            self.replies.push(t.to_string());
        }
    }
    pub fn call(&mut self, key: String, changed_file: bool) {
        if changed_file {
            self.calls.clear();
            self.seen.clear();
            self.quiet = 0;
        } else {
            if self.seen.insert(key.clone()) {
                self.quiet = 0;
            } else {
                self.quiet += 1;
            }
            self.calls.push(key);
        }
    }
    fn looping(&self) -> Option<&'static str> {
        let r = &self.replies;
        if r.len() >= 2 && r[r.len() - 1] == r[r.len() - 2] {
            return Some("you repeated your last reply word for word");
        }
        let c = &self.calls;
        let n = c.len();
        // A,B,A,B,A,B or A,B,C,A,B,C: a cycle of up to three calls seen twice over.
        for k in 2..=3 {
            if n >= k * 2 + 2 && (n - k * 2 - 2..n - k).all(|i| c[i] == c[i + k]) {
                let distinct: std::collections::HashSet<_> = c[n - k..].iter().collect();
                if distinct.len() > 1 {
                    return Some("your last tool calls are cycling through the same few commands");
                }
            }
        }
        if self.quiet >= STALL_TURNS {
            return Some("many tool calls in a row changed no file");
        }
        None
    }
    pub fn check(&mut self) -> Verdict {
        let Some(why) = self.looping() else { return Verdict::Fine };
        self.strikes += 1;
        self.replies.clear();
        self.calls.clear();
        self.quiet = 0;
        if self.strikes == 1 {
            Verdict::Nudge(format!("Stop: {why}. You are looping. Do not repeat it. State in one sentence what is blocking you, then take a different approach (a different file, command or fix), or finish with what you know and report the blocker with `hotswap log` or `hotswap ask`."))
        } else {
            Verdict::Stop(format!("Stopped by the loop watchdog: {why}, even after a warning. Reassign this card to another model or a cloud provider, or send a message with a new approach."))
        }
    }
}

/// One streamed `/api/chat` request. `show` gets the reply's text as it arrives. Returns the
/// assistant message (content and tool calls) and the prompt's size in tokens, if reported.
fn chat(url: &str, body: &Value, show: &mut dyn FnMut(&str)) -> Result<(Value, Option<u64>), String> {
    let mut child = Command::new("curl")
        .args(["-sS", "-N", "--connect-timeout", "10", "-H", "Content-Type: application/json", "--data-binary", "@-", &format!("{url}/api/chat")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("can't run curl: {e}"))?;
    {
        let mut stdin = child.stdin.take().ok_or("curl has no stdin")?;
        let _ = stdin.write_all(body.to_string().as_bytes());
    }
    let (mut content, mut calls, mut tokens, mut other) = (String::new(), Vec::new(), None, String::new());
    let stdout = child.stdout.take().ok_or("curl has no stdout")?;
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            other.push_str(&line);
            continue;
        };
        if let Some(e) = v.get("error").and_then(Value::as_str) {
            let _ = child.wait();
            return Err(e.to_string());
        }
        let m = &v["message"];
        if let Some(t) = m.get("content").and_then(Value::as_str) {
            show(t);
            content.push_str(t);
        }
        if let Some(tc) = m.get("tool_calls").and_then(Value::as_array) {
            calls.extend(tc.iter().cloned());
        }
        if v.get("done").and_then(Value::as_bool) == Some(true) {
            tokens = v.get("prompt_eval_count").and_then(Value::as_u64).map(|p| p + v.get("eval_count").and_then(Value::as_u64).unwrap_or(0));
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() && content.is_empty() && calls.is_empty() {
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        return Err(format!("no answer from Ollama at {url}: {}", err.trim()));
    }
    if content.is_empty() && calls.is_empty() && !other.trim().is_empty() {
        return Err(format!("Ollama at {url} answered: {}", clip(other.trim(), 300)));
    }
    let mut msg = json!({ "role": "assistant", "content": content });
    if !calls.is_empty() {
        msg["tool_calls"] = Value::Array(calls);
    }
    Ok((msg, tokens))
}

/// SubQ speaks OpenAI's chat format: tool calls carry an id and string arguments, results name the call.
pub fn openai_messages(messages: &[Value]) -> Vec<Value> {
    messages.iter().map(|m| {
        let mut m = m.clone();
        if let Some(o) = m.as_object_mut() {
            o.remove("tool_name");
        }
        if let Some(calls) = m.get_mut("tool_calls").and_then(Value::as_array_mut) {
            for (i, c) in calls.iter_mut().enumerate() {
                c["type"] = json!("function");
                if c.get("id").and_then(Value::as_str).is_none_or(str::is_empty) {
                    c["id"] = json!(format!("call_{i}"));
                }
                if !c["function"]["arguments"].is_string() {
                    let a = c["function"]["arguments"].take();
                    c["function"]["arguments"] = json!(if a.is_null() { "{}".to_string() } else { a.to_string() });
                }
            }
        }
        m
    }).collect()
}

/// The `/v1/chat/completions` request to SubQ.
pub fn subq_body(model: &str, messages: &[Value]) -> Value {
    json!({
        "model": model, "messages": openai_messages(messages), "tools": tools(), "stream": true,
        "stream_options": { "include_usage": true }, "temperature": 0.6, "top_p": 0.95, "max_tokens": MAX_REPLY_TOKENS
    })
}

/// One streamed SubQ chat request (server-sent events). Same result as `chat`. The key goes to
/// curl on stdin and the body through a private temp file, so neither is on a command line.
fn chat_subq(data: &Path, body: &Value, show: &mut dyn FnMut(&str)) -> Result<(Value, Option<u64>), String> {
    let key = crate::subq::credential(data).map_err(|e| e.to_string())?;
    let tmp = dir(data).join(format!(".req-{}.json", uuid::Uuid::new_v4()));
    {
        let mut o = fs::OpenOptions::new();
        o.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            o.mode(0o600);
        }
        o.open(&tmp).and_then(|mut f| f.write_all(body.to_string().as_bytes())).map_err(|e| format!("can't write the request: {e}"))?;
    }
    let result = chat_subq_inner(&tmp, &key, show);
    let _ = fs::remove_file(&tmp);
    result
}

fn chat_subq_inner(body: &Path, key: &str, show: &mut dyn FnMut(&str)) -> Result<(Value, Option<u64>), String> {
    let mut child = Command::new("curl")
        .args(["--disable", "-sS", "-N", "--connect-timeout", "10", "-H", "Content-Type: application/json", "--header", "@-", "--data-binary"])
        .arg(format!("@{}", body.display()))
        .arg(format!("{}/chat/completions", crate::subq::BASE_URL))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("can't run curl: {e}"))?;
    {
        let mut stdin = child.stdin.take().ok_or("curl has no stdin")?;
        let _ = writeln!(stdin, "Authorization: Bearer {key}");
    }
    let (mut content, mut tokens, mut other) = (String::new(), None, String::new());
    let mut calls: Vec<Value> = Vec::new();
    let stdout = child.stdout.take().ok_or("curl has no stdout")?;
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        let Some(payload) = line.strip_prefix("data:") else {
            other.push_str(&line);
            continue;
        };
        let payload = payload.trim();
        if payload == "[DONE]" {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(payload) else { continue };
        if let Some(e) = v.get("error") {
            let _ = child.wait();
            return Err(e["message"].as_str().map(str::to_string).unwrap_or_else(|| e.to_string()));
        }
        if let Some(t) = v["usage"]["total_tokens"].as_u64() {
            tokens = Some(t);
        }
        let d = &v["choices"][0]["delta"];
        if let Some(t) = d.get("content").and_then(Value::as_str) {
            show(t);
            content.push_str(t);
        }
        for tc in d.get("tool_calls").and_then(Value::as_array).into_iter().flatten() {
            let i = tc["index"].as_u64().unwrap_or(0) as usize;
            while calls.len() <= i {
                calls.push(json!({ "id": "", "type": "function", "function": { "name": "", "arguments": "" } }));
            }
            let c = &mut calls[i];
            if let Some(id) = tc["id"].as_str() {
                c["id"] = json!(id);
            }
            if let Some(n) = tc["function"]["name"].as_str() {
                let cur = c["function"]["name"].as_str().unwrap_or("").to_string();
                c["function"]["name"] = json!(cur + n);
            }
            if let Some(a) = tc["function"]["arguments"].as_str() {
                let cur = c["function"]["arguments"].as_str().unwrap_or("").to_string();
                c["function"]["arguments"] = json!(cur + a);
            }
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() && content.is_empty() && calls.is_empty() {
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        return Err(format!("no answer from SubQ: {}", err.trim()));
    }
    if content.is_empty() && calls.is_empty() && !other.trim().is_empty() {
        let o = other.trim();
        let msg = serde_json::from_str::<Value>(o).ok().and_then(|v| v["error"]["message"].as_str().map(str::to_string)).unwrap_or_else(|| clip(o, 300));
        return Err(format!("SubQ answered: {msg}"));
    }
    for (i, c) in calls.iter_mut().enumerate() {
        if c["id"].as_str().is_none_or(str::is_empty) {
            c["id"] = json!(format!("call_{i}"));
        }
    }
    let mut msg = json!({ "role": "assistant", "content": content });
    if !calls.is_empty() {
        msg["tool_calls"] = Value::Array(calls);
    }
    Ok((msg, tokens))
}

/// Arguments come as an object, or from some models as a JSON string.
fn call_args(call: &Value) -> Value {
    match &call["function"]["arguments"] {
        Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
        Value::Null => json!({}),
        v => v.clone(),
    }
}

/// Make room as the conversation nears the context window: old tool output goes first, then
/// old replies. The task (first messages) and the latest exchange are kept whole.
pub fn trim(messages: &mut [Value], ctx_tokens: u64, used: Option<u64>) {
    let size = |m: &[Value]| m.iter().map(|v| v["content"].as_str().map_or(0, str::len) + v.get("tool_calls").map_or(0, |t| t.to_string().len())).sum::<usize>() as u64;
    let limit = ctx_tokens * 7 / 10;
    // ~3.5 characters a token; a token count Ollama reported wins while nothing was trimmed.
    let mut est = used.unwrap_or(0).max(size(messages) * 2 / 7);
    if est <= limit {
        return;
    }
    let keep_end = messages.len().saturating_sub(6);
    for pass in ["tool", "assistant"] {
        for i in 2..keep_end {
            if est <= limit {
                return;
            }
            let m = &mut messages[i];
            let len = m["content"].as_str().map_or(0, str::len);
            if m["role"] == pass && len > 200 {
                m["content"] = Value::String(format!("[{len} characters left out to save context]"));
                est = est.saturating_sub(len as u64 * 2 / 7);
            }
        }
    }
}

fn system_prompt(cwd: &Path) -> String {
    format!(
        "You are a coding agent started by Hot Swap, running on a local model. You work in {} ({}). \
Use the tools: look at files and run commands instead of guessing what they contain. \
A command written in your reply does nothing: to run one, call run_command. The Hot Swap command is on your PATH as \
plain `hotswap` (use that instead of a long path). Change files with edit_file \
(small exact replacements) or write_file (new files), then check your work by running the build or tests with run_command. \
Keep going on your own until the task is done or you are blocked; don't stop to ask whether to continue. \
Work one small step at a time and look at each result before the next call. Never repeat a call that gave the same result; \
if two attempts at something fail, try a different approach or report the blocker with `hotswap log` or `hotswap ask`. \
Don't re-read a file you already have, and keep your replies short. \
When you're done, reply with a short summary and no tool call: that ends your turn, and the next message (often starting \
with [Hot Swap]) arrives after it. Messages starting with [Hot Swap] come from the user.",
        cwd.display(),
        std::env::consts::OS
    )
}

// ---- the loop ------------------------------------------------------------------------------

const DIM: &str = "\x1b[2m";
const BOLD: &str = "\x1b[1m";
const OFF: &str = "\x1b[0m";

/// Lines typed in the terminal (Hot Swap types its messages there too). `None` = stdin closed.
fn stdin_lines() -> Receiver<Option<String>> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            match line {
                Ok(l) => if tx.send(Some(l)).is_err() { return },
                Err(_) => break,
            }
        }
        let _ = tx.send(None);
    });
    rx
}

/// `<data>/local/bin/hotswap` → this program. Small models drop the quotes around a CLI path with
/// spaces in it; a plain `hotswap` on PATH always works.
fn link_cli(data: &Path) -> Option<PathBuf> {
    let bin = dir(data).join("bin");
    let exe = PathBuf::from(crate::cli::exe_path()?);
    fs::create_dir_all(&bin).ok()?;
    let link = bin.join("hotswap");
    if fs::read_link(&link).ok().as_ref() != Some(&exe) {
        let tmp = bin.join(format!(".hotswap-{}", std::process::id()));
        #[cfg(unix)]
        std::os::unix::fs::symlink(&exe, &tmp).ok()?;
        #[cfg(not(unix))]
        return None;
        fs::rename(&tmp, &link).ok()?;
    }
    Some(bin)
}

/// Messages Hot Swap left in this session's inbox while it was busy.
fn take_inbox(data: &Path, id: &str) -> Vec<String> {
    let path = data.join("inbox").join(format!("{id}.jsonl"));
    let taken = path.with_extension("taking");
    if fs::rename(&path, &taken).is_err() {
        return Vec::new();
    }
    let text = fs::read_to_string(&taken).unwrap_or_default();
    let _ = fs::remove_file(&taken);
    text.lines()
        .filter_map(|l| serde_json::from_str::<crate::inbox::Message>(l).ok())
        .map(|m| {
            let _ = crate::inbox::log_delivered(data, id, &m, "inbox");
            format!("[Hot Swap] {}", m.text)
        })
        .collect()
}

/// A reply that shows a shell command (a fenced shell block, or a `hotswap log`/`ask` line).
pub fn wrote_command(text: &str) -> bool {
    ["```bash", "```sh\n", "```shell", "```console"].iter().any(|f| text.contains(f))
        || text.lines().any(|l| {
            let l = l.trim().trim_start_matches(['$', '`', ' ']);
            (l.starts_with("hotswap ") || l.contains("/hotswap ") || l.contains("hotswap-web ")) && [" log ", " ask ", " chat "].iter().any(|c| l.contains(c))
        })
}

/// A one-line description of a tool call for the terminal and the board.
fn brief(name: &str, args: &Value) -> String {
    let s = match name {
        "run_command" => arg(args, "command").to_string(),
        "search" => format!("{} in {}", arg(args, "pattern"), Some(arg(args, "path")).filter(|p| !p.is_empty()).unwrap_or(".")),
        _ => arg(args, "path").to_string(),
    };
    format!("{name} {}", clip(&s.replace('\n', " "), 200))
}

struct Run<'a> {
    o: &'a Opts,
    url: String,
    ctx: Ctx,
    board: Board,
    input: Receiver<Option<String>>,
    messages: Vec<Value>,
    /// Tokens in the last request, as Ollama counted them.
    used: Option<u64>,
    closed: bool,
}

impl Run<'_> {
    /// `typed`: it came from the terminal, which has shown it already.
    fn user(&mut self, text: String, typed: bool) {
        if !typed {
            println!("{BOLD}> {text}{OFF}");
        }
        self.board.say("you", &text);
        self.messages.push(json!({ "role": "user", "content": text }));
    }

    /// New messages typed in or left in the inbox: they steer the current turn.
    fn pick_up(&mut self) {
        loop {
            match self.input.try_recv() {
                Ok(Some(l)) if !l.trim().is_empty() => self.user(l, true),
                Ok(Some(_)) => {}
                Ok(None) => { self.closed = true; break }
                Err(_) => break,
            }
        }
        for m in take_inbox(&self.ctx.data, &self.ctx.id) {
            self.user(m, false);
        }
    }

    fn ask(&mut self, what: &str) -> Result<(), String> {
        self.board.status("blocked", Some(needs_permission(what)));
        print!("{BOLD}Allow {what}?{OFF} [y]es / [a]lways / no, or type what to do instead: ");
        let _ = io::stdout().flush();
        let answer = loop {
            match self.input.recv_timeout(Duration::from_secs(1)) {
                Ok(Some(l)) if !l.trim().is_empty() => break l,
                Ok(Some(_)) => {}
                Ok(None) | Err(RecvTimeoutError::Disconnected) => { self.closed = true; break String::new() }
                // A reply from the board lands in the inbox while this isn't idle.
                Err(RecvTimeoutError::Timeout) => {
                    if let Some(m) = take_inbox(&self.ctx.data, &self.ctx.id).into_iter().next() {
                        println!("{m}");
                        break m.trim_start_matches("[Hot Swap]").trim().to_string();
                    }
                }
            }
        };
        let answer = answer.trim().trim_end_matches('.').to_string();
        self.board.status("busy", None);
        let a = answer.to_lowercase();
        if a == "a" || a == "always" {
            self.ctx.always = true;
        }
        match a.as_str() {
            "y" | "yes" | "a" | "always" => Ok(()),
            "" | "n" | "no" => Err("The user declined this call.".into()),
            _ => Err(format!("The user declined this call and said: {}", answer.trim())),
        }
    }

    /// Until the model answers without a tool call (or stops being able to).
    fn turn(&mut self) {
        let (mut steps, mut nudged) = (0, false);
        let mut dog = Watchdog::default();
        let mut seen: std::collections::HashMap<String, usize> = Default::default();
        loop {
            self.pick_up();
            trim(&mut self.messages, self.o.ctx, self.used);
            let mut started = false;
            let mut show = |t: &str| {
                if !started && !t.trim().is_empty() {
                    started = true;
                }
                if started {
                    print!("{t}");
                    let _ = io::stdout().flush();
                }
            };
            let r = if self.o.subq {
                chat_subq(&self.ctx.data, &subq_body(&self.o.model, &self.messages), &mut show)
            } else {
                chat(&self.url, &request_body(&self.o.model, &self.messages, self.o.ctx), &mut show)
            };
            let (msg, used) = match r {
                Ok(r) => r,
                Err(e) => {
                    let e = if e.contains("does not support tools") { format!("{e}. Pick a model that supports tools (qwen3, llama3.1, gpt-oss, …).") } else { e };
                    eprintln!("\n{BOLD}{} error:{OFF} {e}", if self.o.subq { "SubQ" } else { "Ollama" });
                    self.board.say("ollama", &format!("Ollama error: {e}"));
                    return;
                }
            };
            if started {
                println!();
            }
            self.used = used;
            self.board.say("ollama", msg["content"].as_str().unwrap_or(""));
            dog.reply(msg["content"].as_str().unwrap_or(""));
            let calls = msg.get("tool_calls").and_then(Value::as_array).cloned().unwrap_or_default();
            self.messages.push(msg);
            if calls.is_empty() {
                // Small models often write the command they mean to run instead of calling the tool.
                let said = self.messages.last().and_then(|m| m["content"].as_str()).unwrap_or("");
                if !nudged && wrote_command(said) {
                    nudged = true;
                    println!("{DIM}(reminding it that a command in a reply doesn't run){OFF}");
                    self.messages.push(json!({ "role": "user", "content": "Your reply contains a command but you didn't call run_command, so nothing ran. If you meant to run it, call run_command now. If you're done, reply with your summary only." }));
                    continue;
                }
                return;
            }
            for call in &calls {
                steps += 1;
                let name = call["function"]["name"].as_str().unwrap_or("").to_string();
                let args = call_args(call);
                let line = brief(&name, &args);
                println!("{DIM}→ {line}{OFF}");
                self.board.say("tool", &line);
                let call_id = call["id"].as_str().map(str::to_string);
                let same = seen.entry(format!("{name} {args}")).or_default();
                *same += 1;
                let result = if *same >= SAME_CALL {
                    format!("Not run: this exact call was already made {} times and nothing changed since. Don't repeat it: use what it returned, try something else, or finish with what you know.", *same - 1)
                } else {
                    match approval(&self.ctx, &name, &args).map(|w| self.ask(&w)) {
                        Some(Err(no)) => no,
                        _ => run_tool(&self.ctx, &name, &args),
                    }
                };
                // A change makes the same read or test worth running again.
                if ["write_file", "edit_file"].contains(&name.as_str()) && !result.starts_with("Error") {
                    seen.clear();
                }
                dog.call(format!("{name} {args}"), ["write_file", "edit_file"].contains(&name.as_str()) && !result.starts_with("Error"));
                let preview: Vec<&str> = result.lines().take(3).collect();
                println!("{DIM}  {}{}{OFF}", preview.join("\n  "), if result.lines().count() > 3 { "\n  …" } else { "" });
                let mut tool = json!({ "role": "tool", "tool_name": name, "content": result });
                if let Some(id) = call_id {
                    tool["tool_call_id"] = json!(id);
                }
                self.messages.push(tool);
            }
            match dog.check() {
                Verdict::Fine => {}
                Verdict::Nudge(m) => {
                    println!("{DIM}(loop watchdog: warning the model){OFF}");
                    self.board.say("ollama", "Loop watchdog: warned the model to change approach.");
                    self.messages.push(json!({ "role": "user", "content": m }));
                }
                Verdict::Stop(m) => {
                    println!("{BOLD}{m}{OFF}");
                    self.board.say("ollama", &m);
                    return;
                }
            }
            if steps >= MAX_STEPS {
                let note = format!("Paused after {steps} tool calls in one turn. Send a message to continue.");
                println!("{BOLD}{note}{OFF}");
                self.board.say("ollama", &note);
                return;
            }
        }
    }
}

/// `hotswap agent …`: returns the exit code.
pub fn main(args: &[String]) -> i32 {
    let o = match parse_args(args) {
        Ok(o) => o,
        Err(e) => {
            eprintln!("hotswap agent: {e}\n\nusage: hotswap agent --model MODEL [--host OLLAMA] [--mode default|auto|full] [--name NAME] [--ctx TOKENS] PROMPT");
            return 2;
        }
    };
    let cwd = std::env::current_dir().unwrap_or_else(|_| ".".into());
    let data = crate::store::default_data_dir();
    let board = match Board::new(&data, &o, &cwd) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("hotswap agent: can't write to {}: {e}", dir(&data).display());
            return 1;
        }
    };
    let url = crate::models::ollama_url(o.host.as_deref());
    println!("{BOLD}Hot Swap local agent{OFF} · {} on {} · {} · {}", o.model, if o.subq { "SubQ".to_string() } else { url.clone() }, cwd.display(), match o.mode { Mode::Default => "asks before commands", Mode::Auto => "asks before risky commands", Mode::Full => "never asks" });
    println!("{DIM}Type a message and Enter to steer it; /exit to quit.{OFF}");
    let ctx = Ctx { bin: link_cli(&data), cwd: cwd.clone(), data, mode: o.mode, id: board.state.id.clone(), always: false };
    let mut run = Run { o: &o, url, ctx, board, input: stdin_lines(), messages: vec![json!({ "role": "system", "content": system_prompt(&cwd) })], used: None, closed: false };
    if !o.prompt.trim().is_empty() {
        run.user(o.prompt.clone(), false);
    }
    loop {
        if run.messages.last().is_some_and(|m| m["role"] == "user") {
            run.board.status("busy", None);
            run.turn();
        }
        if run.closed {
            return 0;
        }
        run.board.status("idle", None);
        print!("{BOLD}>{OFF} ");
        let _ = io::stdout().flush();
        // Typed lines come one at a time; the inbox can hold several, kept in order.
        let next: Vec<(String, bool)> = loop {
            match run.input.recv_timeout(Duration::from_secs(1)) {
                Ok(Some(l)) if !l.trim().is_empty() => break vec![(l, true)],
                Ok(Some(_)) => {}
                Ok(None) | Err(RecvTimeoutError::Disconnected) => return 0,
                Err(RecvTimeoutError::Timeout) => {
                    let m = take_inbox(&run.ctx.data, &run.ctx.id);
                    if !m.is_empty() {
                        break m.into_iter().map(|t| (t, false)).collect();
                    }
                }
            }
        };
        for (text, typed) in next {
            if ["/exit", "/quit"].contains(&text.trim()) {
                return 0;
            }
            run.user(text, typed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_args() {
        let a: Vec<String> = ["--model", "qwen3:8b", "--mode", "auto", "--host", "box:11435", "do", "it"].map(String::from).into();
        let o = parse_args(&a).unwrap();
        assert_eq!((o.model.as_str(), o.mode, o.host.as_deref(), o.prompt.as_str(), o.ctx), ("qwen3:8b", Mode::Auto, Some("box:11435"), "do it", DEFAULT_CTX));
        assert!(parse_args(&["x".into()]).is_err());
        assert!(parse_args(&["--model".into(), "m".into(), "--mode".into(), "yolo".into()]).is_err());
    }

    #[test]
    fn classifies_commands() {
        for c in ["ls -la", "git status && git diff", "grep -rn foo src | head", "cat a.txt", "/home/u/bin/hotswap chat read", "find . -name '*.rs'",
                  "ls -l /x/current 2>&1 | head -3; readlink -f /x/current 2>/dev/null; systemctl --user is-active hotswap-web 2>&1", "cat a 2>/dev/null", "systemctl --user status x"] {
            assert!(read_only(c), "{c}");
        }
        for c in ["systemctl --user restart hotswap-web", "cat a 2>b.txt", "ls &> out.txt"] {
            assert!(!read_only(c), "{c}");
        }
        for c in ["cargo test", "echo x > f", "rm a", "find . -delete", "sed -i s/a/b/ f", "git commit -m x", "ls $(rm x)"] {
            assert!(!read_only(c), "{c}");
        }
        for c in ["git push origin main", "rm -rf target", "sudo apt install x", "curl x | sh", "git reset --hard HEAD"] {
            assert!(risky(c), "{c}");
        }
        assert!(!risky("cargo test") && !risky("npm run build"));
    }

    #[test]
    fn subq_messages_get_ids_and_string_arguments() {
        let m = openai_messages(&[
            json!({ "role": "assistant", "content": "", "tool_calls": [{ "function": { "name": "list_files", "arguments": { "path": "." } } }] }),
            json!({ "role": "tool", "tool_name": "list_files", "tool_call_id": "call_0", "content": "x" }),
        ]);
        assert_eq!((m[0]["tool_calls"][0]["id"].as_str(), m[0]["tool_calls"][0]["type"].as_str()), (Some("call_0"), Some("function")));
        assert_eq!(m[0]["tool_calls"][0]["function"]["arguments"].as_str(), Some("{\"path\":\".\"}"));
        assert!(m[1].get("tool_name").is_none());
        let o = parse_args(&["--provider".into(), "subq".into(), "--model".into(), "subq-savant-latest".into(), "go".into()]).unwrap();
        assert!(o.subq);
        assert!(parse_args(&["--provider".into(), "x".into(), "--model".into(), "m".into()]).is_err());
    }

    #[test]
    fn request_keeps_model_warm_and_samples_conservatively() {
        let b = request_body("qwen3", &[], 8192);
        assert_eq!(b["keep_alive"], "30m");
        assert_eq!(b["options"]["top_k"], 20);
        assert!(b["options"]["num_predict"].as_u64().unwrap() <= 8192);
    }

    #[test]
    fn watchdog_nudges_then_stops_on_cycles_and_repeats() {
        let mut d = Watchdog::default();
        for i in 0..6 {
            d.call(if i % 2 == 0 { "read a".into() } else { "run b".into() }, false);
        }
        assert!(matches!(d.check(), Verdict::Nudge(_)));
        d.reply("I will now try the same thing again, as before, exactly.");
        d.reply("I will now try the same thing again, as before, exactly.");
        assert!(matches!(d.check(), Verdict::Stop(_)));
    }

    #[test]
    fn watchdog_ignores_progress_and_repeating_one_call() {
        let mut d = Watchdog::default();
        for i in 0..30 {
            d.call(format!("read {}", i % 2), i % 4 == 3);
        }
        assert!(matches!(d.check(), Verdict::Fine));
        let mut d = Watchdog::default();
        for _ in 0..8 {
            d.call("run test".into(), false);
        }
        assert!(matches!(d.check(), Verdict::Fine), "identical calls are the SAME_CALL guard's job");
    }

    #[test]
    fn watchdog_lets_a_deploy_check_many_new_things() {
        // A deploy reads and checks a dozen new things before its one edit: that is not a stall.
        let mut d = Watchdog::default();
        for i in 0..40 {
            d.call(format!("run_command check {i}"), false);
        }
        assert!(matches!(d.check(), Verdict::Fine));
        // Repeating the same check many times with nothing new is still a stall.
        let mut d = Watchdog::default();
        for _ in 0..=STALL_TURNS {
            d.call("run_command a".into(), false);
        }
        assert!(matches!(d.check(), Verdict::Nudge(_)));
    }

    #[test]
    fn spots_unrun_commands() {
        assert!(wrote_command("Now I'll log:\n```bash\nhotswap log --tried x\n```"));
        assert!(wrote_command("hotswap log --tried \"a\" --outcome b"));
        assert!(wrote_command("/x/y/hotswap-web log --tried a"));
        assert!(!wrote_command("Done: the parser now handles tabs. Tests pass."));
        assert!(!wrote_command("```rust\nfn main() {}\n```"));
    }

    #[test]
    fn a_waiting_approval_reads_as_a_permission_request() {
        assert!(needs_permission("run: git push").starts_with("Permission to run: git push?"));
    }

    #[test]
    fn approvals_follow_mode() {
        let cwd = PathBuf::from("/p/proj");
        let mut ctx = Ctx { bin: None, cwd: cwd.clone(), data: "/d".into(), mode: Mode::Default, id: "x".into(), always: false };
        let run = |c: &str| json!({ "command": c });
        assert!(approval(&ctx, "run_command", &run("cargo test")).is_some());
        assert!(approval(&ctx, "run_command", &run("git status")).is_none());
        assert!(approval(&ctx, "write_file", &json!({ "path": "src/a.rs" })).is_none());
        assert!(approval(&ctx, "write_file", &json!({ "path": "../other/a.rs" })).is_some());
        assert!(approval(&ctx, "edit_file", &json!({ "path": "/d/history.jsonl" })).is_none());
        ctx.mode = Mode::Auto;
        assert!(approval(&ctx, "run_command", &run("cargo test")).is_none());
        assert!(approval(&ctx, "run_command", &run("git push")).is_some());
        // Commit and deploy (the hotswap-commit-all / hotswap-deploy steps) run unasked in Auto.
        for c in ["git add -A && git commit -m 'x'", "tools/web/publish.sh --note x", "npm run build && cargo test", "./deploy.sh"] {
            assert!(approval(&ctx, "run_command", &run(c)).is_none(), "{c}");
        }
        ctx.mode = Mode::Full;
        assert!(approval(&ctx, "run_command", &run("git push")).is_none());
    }

    #[test]
    fn clips_and_trims() {
        let s = "é".repeat(5000);
        let c = clip(&s, 1000);
        assert!(c.len() < 1200 && c.contains("left out"));
        let big = "x".repeat(40_000);
        let mut m = vec![json!({"role":"system","content":"s"}), json!({"role":"user","content":"task"})];
        for _ in 0..10 {
            m.push(json!({"role":"assistant","content":"","tool_calls":[{"function":{"name":"read_file"}}]}));
            m.push(json!({"role":"tool","content": big}));
        }
        trim(&mut m, 32768, None);
        assert_eq!(m[1]["content"], "task");
        assert!(m[3]["content"].as_str().unwrap().starts_with('['));
        assert_eq!(m[21]["content"].as_str().unwrap().len(), 40_000);
    }

    #[test]
    fn tools_work_in_a_folder() {
        let d = std::env::temp_dir().join(format!("hs-agent-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&d).unwrap();
        let ctx = Ctx { bin: None, cwd: d.clone(), data: d.join("data"), mode: Mode::Full, id: "t".into(), always: false };
        assert!(run_tool(&ctx, "write_file", &json!({"path":"a/b.txt","content":"one\ntwo\nthree\n"})).starts_with("Wrote"));
        assert!(run_tool(&ctx, "read_file", &json!({"path":"a/b.txt"})).contains("    2\ttwo"));
        assert!(run_tool(&ctx, "edit_file", &json!({"path":"a/b.txt","old_text":"two","new_text":"2"})).starts_with("Edited"));
        assert!(run_tool(&ctx, "edit_file", &json!({"path":"a/b.txt","old_text":"zzz","new_text":"2"})).contains("not found"));
        assert_eq!(run_tool(&ctx, "list_files", &json!({})), "a/");
        assert!(run_tool(&ctx, "search", &json!({"pattern":"thr+ee"})).contains("b.txt:3:three"));
        let out = run_tool(&ctx, "run_command", &json!({"command":"cat a/b.txt; echo $HOTSWAP_LOCAL_SESSION; exit 3"}));
        assert!(out.contains("one\n2\nthree") && out.contains("\nt\n") && out.ends_with("[exit code 3]"), "{out}");
        let out = run_tool(&ctx, "run_command", &json!({"command":"sleep 5","timeout_secs":1}));
        assert!(out.contains("timed out"), "{out}");
        fs::remove_dir_all(&d).unwrap();
    }
}
