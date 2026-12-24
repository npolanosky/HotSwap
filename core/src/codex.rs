//! Live Codex sessions. Codex's background app-server knows every session it has loaded and
//! whether it's working, idle or waiting on you; it's asked over its control socket
//! (a websocket on a Unix socket, read-only calls). It keeps closed sessions loaded, so one
//! counts as live only if it's working or a `codex` process is open on it. Runs that bypass
//! the server (`codex exec`, `--no-daemon`) are found by the session log they hold open.
//! Daemon-backed clients use `codex queue`, while standalone TUIs take messages in tmux.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::sessions::{message, one_line, project_of, projects_in, rank_projects, tail_cached, tally_subagents, FeedLine, Session, Subagents, Tail};

const TIMEOUT: Duration = Duration::from_secs(2);
const MAX_MESSAGE: u64 = 4 * 1024 * 1024;

fn codex_home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".codex")))
}

// ---------- the app-server ----------

fn write_frame(s: &mut impl Write, text: &str) -> io::Result<()> {
    let n = text.len();
    let mut f = vec![0x81u8]; // one final text frame
    if n < 126 {
        f.push(0x80 | n as u8);
    } else {
        f.push(0x80 | 126);
        f.extend((n as u16).to_be_bytes());
    }
    f.extend([0u8; 4]); // clients must mask; an all-zero mask leaves the text as it is
    f.extend(text.as_bytes());
    s.write_all(&f)
}

/// The next text message, reassembled; control frames are skipped.
fn read_message(s: &mut impl Read) -> io::Result<String> {
    let mut text = Vec::new();
    loop {
        let mut head = [0u8; 2];
        s.read_exact(&mut head)?;
        let mut n = u64::from(head[1] & 0x7f);
        if n == 126 {
            let mut b = [0u8; 2];
            s.read_exact(&mut b)?;
            n = u64::from(u16::from_be_bytes(b));
        } else if n == 127 {
            let mut b = [0u8; 8];
            s.read_exact(&mut b)?;
            n = u64::from_be_bytes(b);
        }
        if n + text.len() as u64 > MAX_MESSAGE {
            return Err(io::Error::other("message too large"));
        }
        let mut body = vec![0; n as usize];
        s.read_exact(&mut body)?;
        match head[0] & 0x0f {
            0 | 1 => text.extend(body),
            8 => return Err(io::Error::other("closed")),
            _ => continue,
        }
        if head[0] & 0x80 != 0 {
            return Ok(String::from_utf8_lossy(&text).into_owned());
        }
    }
}

fn call(s: &mut UnixStream, id: u64, method: &str, params: Value) -> io::Result<Value> {
    write_frame(s, &json!({"id": id, "method": method, "params": params}).to_string())?;
    loop {
        let v: Value = serde_json::from_str(&read_message(s)?).map_err(io::Error::other)?;
        if v.get("id").and_then(Value::as_u64) == Some(id) && v.get("method").is_none() {
            return v.get("result").cloned().ok_or_else(|| io::Error::other("error reply"));
        }
    }
}

/// How long a failed read of the app-server may fall back on its last answer, so a slow or
/// busy server doesn't make every Codex session vanish from the list for a poll.
const KEEP_LAST: Duration = Duration::from_secs(15);

/// Metadata for every session the app-server has loaded; empty if it isn't running.
fn loaded_threads() -> Vec<Value> {
    static LAST: Mutex<Option<(Instant, Vec<Value>)>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    match read_threads() {
        Ok(v) => {
            *last = Some((Instant::now(), v.clone()));
            v
        }
        Err(_) => last.as_ref().filter(|(at, _)| at.elapsed() < KEEP_LAST).map(|(_, v)| v.clone()).unwrap_or_default(),
    }
}

fn read_threads() -> io::Result<Vec<Value>> {
    fn run() -> io::Result<Vec<Value>> {
        let sock = codex_home().ok_or_else(|| io::Error::other("no home"))?.join("app-server-control/app-server-control.sock");
        let mut s = UnixStream::connect(sock)?;
        s.set_read_timeout(Some(TIMEOUT))?;
        s.set_write_timeout(Some(TIMEOUT))?;
        s.write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: aG90c3dhcC1ob3Rzd2FwIQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")?;
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") && head.len() < 4096 {
            let mut b = [0u8];
            s.read_exact(&mut b)?;
            head.push(b[0]);
        }
        if !head.starts_with(b"HTTP/1.1 101") {
            return Err(io::Error::other("no websocket"));
        }
        call(&mut s, 1, "initialize", json!({"clientInfo": {"name": "hotswap", "title": "Hot Swap", "version": "0.1.0"}}))?;
        write_frame(&mut s, r#"{"method":"initialized"}"#)?;
        let list = call(&mut s, 2, "thread/loaded/list", json!({}))?;
        let mut out = Vec::new();
        for (i, id) in list["data"].as_array().into_iter().flatten().enumerate() {
            if let Ok(mut r) = call(&mut s, 10 + i as u64, "thread/read", json!({"threadId": id, "includeTurns": false})) {
                out.push(r["thread"].take());
            }
        }
        Ok(out)
    }
    run()
}

// ---------- processes ----------

/// A running `codex` command (not the app-server).
struct Client {
    pid: u32,
    args: Vec<String>,
    cwd: PathBuf,
    /// Session logs it holds open: only runs that don't go through the app-server do.
    logs: Vec<PathBuf>,
}

#[cfg(not(target_os = "macos"))]
fn clients() -> Vec<Client> {
    let mut out = Vec::new();
    for e in fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        let dir = e.path();
        if fs::read_to_string(dir.join("comm")).map(|c| c.trim() != "codex").unwrap_or(true) {
            continue;
        }
        let args: Vec<String> = fs::read(dir.join("cmdline"))
            .map(|b| b.split(|c| *c == 0).skip(1).filter(|a| !a.is_empty()).map(|a| String::from_utf8_lossy(a).into_owned()).collect())
            .unwrap_or_default();
        if args.iter().any(|a| a == "app-server" || a == "queue" || a == "agents") {
            continue;
        }
        let Ok(cwd) = fs::read_link(dir.join("cwd")) else { continue };
        let logs = fs::read_dir(dir.join("fd"))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|f| fs::read_link(f.path()).ok())
            .filter(|p| p.extension().is_some_and(|x| x == "jsonl") && p.to_string_lossy().contains("/sessions/"))
            .collect();
        out.push(Client { pid, args, cwd, logs });
    }
    out
}

#[cfg(target_os = "macos")]
fn clients() -> Vec<Client> {
    let Ok(processes) = Command::new("pgrep").args(["-x", "codex"]).output() else { return Vec::new() };
    let mut clients = Vec::new();
    for pid in String::from_utf8_lossy(&processes.stdout).lines() {
        let Ok(number) = pid.parse() else { continue };
        let Ok(ps) = Command::new("ps").args(["-ww", "-p", pid, "-o", "args="]).output() else { continue };
        let command = String::from_utf8_lossy(&ps.stdout);
        let args: Vec<_> = command.split_whitespace().skip(1).map(str::to_owned).collect();
        if matches!(args.first().map(String::as_str), Some("app-server" | "queue" | "agents")) {
            continue;
        }
        let Ok(files) = Command::new("/usr/sbin/lsof").args(["-nP", "-p", pid, "-Ffn"]).output() else { continue };
        let mut cwd = None;
        let mut logs = Vec::new();
        let mut descriptor = "";
        for line in std::str::from_utf8(&files.stdout).unwrap_or("").lines() {
            if let Some(fd) = line.strip_prefix('f') {
                descriptor = fd;
            } else if let Some(name) = line.strip_prefix('n') {
                if descriptor == "cwd" {
                    cwd = Some(PathBuf::from(name));
                } else if name.contains("/sessions/") && name.ends_with(".jsonl") {
                    logs.push(PathBuf::from(name));
                }
            }
        }
        if let Some(cwd) = cwd {
            clients.push(Client { pid: number, args, cwd, logs });
        }
    }
    clients
}

// ---------- session logs ----------

/// The command inside an `exec` script (`cmd:"…"`), else the start of the input.
fn brief(name: &str, input: &str) -> String {
    let cmd = input.split_once("cmd:\"").map(|(_, rest)| rest.split("\",").next().unwrap_or(rest)).unwrap_or(input);
    one_line(&format!("{name}: {}", cmd.replace("\\n", " ").replace("\\\"", "\"")))
}

/// Conversation lines from a rollout: what you typed, Codex's replies, and tool calls.
pub fn parse_feed(text: &str, keep: usize, root: Option<&Path>) -> Tail {
    let mut out = Vec::new();
    let mut updated = None;
    let mut tools: Vec<Vec<String>> = Vec::new();
    // A long turn outgrows the tail that's read: then only its work shows it is still running.
    let (mut turn, mut working) = (None, false);
    let mut model = None;
    let (mut context, mut window) = (None, None);
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let p = &v["payload"];
        let kind = p["type"].as_str().unwrap_or("");
        let at = v["timestamp"].as_str().map(str::to_string);
        if at.is_some() {
            updated = at.clone();
        }
        match (v["type"].as_str().unwrap_or(""), kind) {
            ("turn_context", _) => {
                if let Some(m) = p["model"].as_str() {
                    model = Some(m.to_string());
                }
            }
            ("event_msg", "task_started") => turn = Some(true),
            ("event_msg", "token_count") => {
                // `last_token_usage` is the newest request: its input includes the cached part.
                if let Some(t) = p.pointer("/info/last_token_usage/total_tokens").and_then(Value::as_u64) {
                    context = Some(t);
                }
                if let Some(w) = p.pointer("/info/model_context_window").and_then(Value::as_u64) {
                    window = Some(w);
                }
            }
            ("event_msg", "task_complete" | "turn_aborted") => turn = Some(false),
            ("response_item", "reasoning" | "function_call_output" | "custom_tool_call_output") => working = true,
            ("response_item", "message") => {
                let who = match p["role"].as_str() {
                    Some("user") => "you",
                    Some("assistant") => "codex",
                    _ => continue,
                };
                for part in p["content"].as_array().into_iter().flatten() {
                    let t = part["text"].as_str().unwrap_or("").trim();
                    // Injected context arrives as user messages.
                    if !t.is_empty() && !t.starts_with('<') && !t.starts_with("# AGENTS.md") {
                        out.push(FeedLine { at: at.clone(), who, text: message(t) });
                    }
                }
            }
            ("response_item", "function_call" | "custom_tool_call") => {
                working = true;
                let input = p["input"].as_str().or_else(|| p["arguments"].as_str()).unwrap_or("");
                out.push(FeedLine { at: at.clone(), who: "tool", text: brief(p["name"].as_str().unwrap_or("tool"), input) });
                if let Some(root) = root {
                    tools.push(projects_in(&Value::String(input.to_string()), root));
                }
            }
            _ => {}
        }
    }
    let skip = out.len().saturating_sub(keep);
    Tail { feed: out.split_off(skip), updated, touched: rank_projects(&tools), busy: turn.unwrap_or(working), model, context, context_window: window }
}

fn session(root: &Path, id: &str, cwd: PathBuf, kind: &str, status: &str) -> Session {
    Session {
        agent: "codex",
        codex_standalone: false,
        ollama: false,
        model_provider: None,
        id: id.chars().skip(id.len().saturating_sub(8)).collect(),
        session_id: id.to_string(),
        kind: kind.into(),
        name: None,
        status: status.into(),
        project: project_of(root, &cwd),
        working_in: project_of(root, &cwd),
        touched: Vec::new(),
        cwd,
        started_at: None,
        pid: None,
        pane: None,
        updated: None,
        needs: None,
        suggested_reply: None,
        feed: Vec::new(),
        messages: Vec::new(),
        subagents: Default::default(),
        model: None,
        opening: None,
        context: None,
        context_window: None,
        warm: None,
    }
}

fn add_log(s: &mut Session, log: &Path, keep: usize, root: &Path) -> bool {
    let Some(t) = tail_cached(log, keep, root, parse_feed) else { return false };
    s.feed = t.feed;
    s.updated = t.updated;
    s.model = t.model;
    (s.context, s.context_window) = (t.context, t.context_window);
    s.touched = t.touched.into_iter().filter(|(n, _)| root.join(n).is_dir()).collect();
    if let Some((top, _)) = s.touched.first() {
        s.working_in = Some(top.clone());
    }
    t.busy
}

fn subq_client(args: &[String]) -> bool {
    args.iter().any(|arg| arg == "model_provider=\"subq\"")
}

fn standalone_tui(args: &[String], log: &Path) -> bool {
    // Resuming a rollout preserves its original source. The current subcommand wins.
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        match arg {
            "exec" | "e" => return false,
            "resume" | "fork" => return true,
            "-c" | "--config" | "--enable" | "--disable" | "--remote" | "--remote-auth-token-env"
            | "--env" | "-i" | "--image" | "-m" | "--model" | "--local-provider" | "-p"
            | "--profile" | "-s" | "--sandbox" | "-C" | "--cd" | "--add-dir" | "-a"
            | "--ask-for-approval" => { args.next(); }
            arg if arg.starts_with('-') && arg != "--" => {}
            _ => break,
        }
    }
    let Ok(file) = fs::File::open(log) else { return false };
    let mut first = String::new();
    if BufReader::new(file).take(MAX_MESSAGE).read_line(&mut first).is_err() {
        return false;
    }
    serde_json::from_str::<Value>(&first).is_ok_and(|meta| {
        meta["type"] == "session_meta" && meta["payload"]["source"] == "cli"
    })
}

/// Unix seconds each process started, from its age: `ps` has `etime` on Linux and macOS alike.
fn started(pids: &[u32]) -> HashMap<u32, i64> {
    if pids.is_empty() {
        return HashMap::new();
    }
    let list = pids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let Ok(ps) = Command::new("ps").args(["-o", "pid=,etime=", "-p", &list]).output() else { return HashMap::new() };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
    String::from_utf8_lossy(&ps.stdout).lines().filter_map(|l| {
        let (pid, age) = l.trim().split_once(' ')?;
        Some((pid.parse().ok()?, now - elapsed(age.trim())?))
    }).collect()
}

/// `[[dd-]hh:]mm:ss` in seconds.
fn elapsed(etime: &str) -> Option<i64> {
    let (days, time) = etime.split_once('-').unwrap_or(("0", etime));
    let clock = time.split(':').try_fold(0, |t, n| Some(t * 60 + n.parse::<i64>().ok()?))?;
    Some(days.parse::<i64>().ok()? * 86400 + clock)
}

/// A thread the app-server has loaded, as `assign` needs it.
struct Thread<'a> {
    id: &'a str,
    cwd: &'a Path,
    preview: &'a str,
    subq: bool,
    /// Unix seconds.
    created: Option<i64>,
}

/// `ps` and the app-server round to seconds.
const CLOCK_SLOP: i64 = 5;

/// Which process has each thread open: by id, then launch prompt, else by folder (newest
/// thread first). Prefer a known provider match before the general folder fallback.
/// J17: a card sent back runs again with the same opening line, so the prompt alone gave the two
/// runs each other's panes. A process opens its thread after it starts, never before.
fn assign(threads: &[Thread], clients: &[&Client], started: &HashMap<u32, i64>) -> Vec<Option<u32>> {
    let mut out = vec![None; threads.len()];
    let mut used = vec![false; clients.len()];
    // Seconds from the process's start to the thread's.
    let gap = |t: &Thread, c: &Client| Some(t.created? - started.get(&c.pid)?);
    let launched = |c: &Client| c.args.iter().any(|a| a.starts_with("[Hot Swap] "));
    for (i, t) in threads.iter().enumerate() {
        if let Some(n) = (0..clients.len()).find(|&n| !used[n] && clients[n].args.iter().any(|a| a == t.id)) {
            out[i] = Some(clients[n].pid);
            used[n] = true;
        }
    }
    // Same opening line: the closest start wins, whichever thread was active last.
    let mut pairs = Vec::new();
    for (i, t) in threads.iter().enumerate() {
        let first = t.preview.lines().next().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
        if !first.starts_with("[Hot Swap] ") || first.len() <= 16 {
            continue;
        }
        for (n, c) in clients.iter().enumerate().filter(|(_, c)| c.cwd == t.cwd && c.args.join(" ").contains(&first)) {
            let g = gap(t, c);
            if g.is_none_or(|g| g >= -CLOCK_SLOP) {
                pairs.push((g.map_or(i64::MAX, i64::abs), i, n));
            }
        }
    }
    pairs.sort();
    for (_, i, n) in pairs {
        if out[i].is_none() && !used[n] {
            out[i] = Some(clients[n].pid);
            used[n] = true;
        }
    }
    for pass in 0..3 {
        for (i, t) in threads.iter().enumerate() {
            if out[i].is_some() {
                continue;
            }
            let fits = |n: &usize| {
                let c = clients[*n];
                !used[*n] && c.cwd == t.cwd && (pass > 0 || subq_client(&c.args) == t.subq) && match gap(t, c) {
                    None => true,
                    Some(g) if g >= -CLOCK_SLOP => true,
                    // An older thread, picked from the TUI's own list. A run Hot Swap launched
                    // is on its own thread, or has none yet (still at a startup question).
                    Some(_) => pass == 2 && !launched(c),
                }
            };
            // Of several, the last one started before the thread was.
            let found = (0..clients.len()).filter(fits).min_by_key(|&n| gap(t, clients[n]).map_or(i64::MAX, i64::abs));
            if let Some(n) = found {
                out[i] = Some(clients[n].pid);
                used[n] = true;
            }
        }
    }
    out
}

/// Every live Codex session.
pub fn list(root: &Path, feed_lines: usize) -> Vec<Session> {
    let mut threads = loaded_threads();
    // Not your sessions: title generators and sub-agents.
    threads.retain(|t| t["ephemeral"] != true && t["parentThreadId"].is_null());
    threads.sort_by_key(|t| std::cmp::Reverse(t["updatedAt"].as_i64()));
    let procs = clients();
    let keys: Vec<(String, PathBuf)> = threads
        .iter()
        .map(|t| (t["id"].as_str().unwrap_or("").to_string(), PathBuf::from(t["cwd"].as_str().unwrap_or(""))))
        .collect();
    let open: Vec<&Client> = procs.iter().filter(|c| c.logs.is_empty()).collect();
    let mut out = Vec::new();
    let known: Vec<Thread> = threads.iter().zip(&keys).map(|(t, (id, cwd))| Thread {
        id, cwd, preview: t["preview"].as_str().unwrap_or(""), subq: t["modelProvider"] == "subq", created: t["createdAt"].as_i64(),
    }).collect();
    let pids = assign(&known, &open, &started(&open.iter().map(|c| c.pid).collect::<Vec<_>>()));
    for (((t, (id, cwd)), known), pid) in threads.iter().zip(&keys).zip(&known).zip(pids) {
        let flags = t["status"]["activeFlags"].as_array().cloned().unwrap_or_default();
        let status = match t["status"]["type"].as_str() {
            Some("active") if !flags.is_empty() => "blocked",
            Some("active") => "busy",
            // Its last turn failed (a dropped stream, say); it is back at its prompt.
            Some("idle" | "systemError") => "idle",
            _ => "other",
        };
        if id.is_empty() || (pid.is_none() && !matches!(status, "busy" | "blocked")) {
            continue;
        }
        let mut s = session(root, id, cwd.clone(), "interactive", status);
        s.pid = pid;
        s.ollama = t["modelProvider"].as_str() == Some("ollama");
        s.model_provider = known.subq.then_some("subq");
        s.name = t["name"].as_str().or_else(|| t["preview"].as_str()).map(one_line).filter(|n| !n.is_empty());
        s.opening = t["preview"].as_str().map(|p| p.chars().take(40).collect());
        if status == "blocked" {
            let approval = flags.iter().any(|f| f == "waitingOnApproval");
            s.needs = Some(if approval { "for your approval" } else { "for your input" }.into());
        }
        if let Some(log) = t["path"].as_str() {
            add_log(&mut s, Path::new(log), feed_lines, root);
        }
        s.started_at = t["createdAt"].as_i64().map(|v| v * 1000);
        out.push(s);
    }
    for c in &procs {
        out.extend(standalone(root, c, &keys, feed_lines));
    }
    out
}

/// The parent thread of a sub-agent's rollout, and whether it is only Codex's approval reviewer.
fn spawned_by(log: &Path) -> Option<(String, bool)> {
    let mut first = String::new();
    BufReader::new(fs::File::open(log).ok()?).take(MAX_MESSAGE).read_line(&mut first).ok()?;
    let meta = serde_json::from_str::<Value>(&first).ok()?;
    let p = &meta["payload"];
    let source = &p["source"]["subagent"];
    let parent = p["parent_thread_id"].as_str().or_else(|| source["thread_spawn"]["parent_thread_id"].as_str())?;
    (!source.is_null()).then(|| (parent.to_string(), source["other"] == "guardian"))
}

/// What a rollout was first asked (the app-server's `preview`). It never changes, so it's kept.
fn opening(log: &Path) -> Option<String> {
    static SEEN: Mutex<Vec<(PathBuf, String)>> = Mutex::new(Vec::new());
    if let Some((_, o)) = SEEN.lock().ok()?.iter().find(|(p, _)| p == log) {
        return Some(o.clone());
    }
    let head = BufReader::new(fs::File::open(log).ok()?).take(MAX_MESSAGE);
    let first = head.lines().map_while(Result::ok).filter(|l| l.contains("\"user\"")).find_map(|l| {
        parse_feed(&l, 1, None).feed.into_iter().find(|f| f.who == "you").map(|f| f.text)
    })?;
    SEEN.lock().ok()?.push((log.to_path_buf(), first.clone()));
    Some(first)
}

/// The sessions of one `codex` process that writes its own rollouts. It holds one open per
/// sub-agent too, finished ones included: those count towards their session, they aren't more.
fn standalone(root: &Path, c: &Client, loaded: &[(String, PathBuf)], feed_lines: usize) -> Vec<Session> {
    // rollout-<date>-<uuid>.jsonl
    let id = |log: &Path| {
        let stem = log.file_stem().and_then(|n| n.to_str()).unwrap_or("");
        stem.len().checked_sub(36).and_then(|i| stem.get(i..)).map(str::to_string)
    };
    let parents: HashMap<String, (String, bool)> = c.logs.iter().filter_map(|l| Some((id(l)?, spawned_by(l)?))).collect();
    let mut out = Vec::new();
    for log in &c.logs {
        let Some(id) = id(log) else { continue };
        if parents.contains_key(&id) || loaded.iter().any(|(k, _)| *k == id) {
            continue;
        }
        let interactive = standalone_tui(&c.args, log);
        let kind = if interactive { "interactive" } else { "exec" };
        let mut s = session(root, &id, c.cwd.clone(), kind, "idle");
        s.codex_standalone = interactive;
        s.pid = Some(c.pid);
        s.model_provider = subq_client(&c.args).then_some("subq");
        if add_log(&mut s, log, feed_lines, root) {
            s.status = "busy".into();
        }
        if s.updated.is_none() {
            s.updated = modified(log).map(|d| crate::store::utc(d.as_secs() as i64));
        }
        s.opening = opening(log);
        s.name = s.opening.as_deref().map(one_line).filter(|n| !n.is_empty());
        s.opening = s.opening.map(|o| o.chars().take(40).collect());
        s.subagents = subagents(root, &id, &parents, &c.logs);
        out.push(s);
    }
    out
}

fn modified(log: &Path) -> Option<Duration> {
    fs::metadata(log).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()
}

/// The sub-agents under thread `top`, nested ones too.
fn subagents(root: &Path, top: &str, parents: &HashMap<String, (String, bool)>, logs: &[PathBuf]) -> Subagents {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let mut entries = Vec::new();
    for (id, (parent, guardian)) in parents {
        let mut up = parent.as_str();
        for _ in 0..parents.len() {
            let Some((next, _)) = parents.get(up) else { break };
            up = next;
        }
        let Some(log) = logs.iter().find(|l| l.to_string_lossy().ends_with(&format!("{id}.jsonl"))) else { continue };
        if up != top || *guardian {
            continue;
        }
        let busy = tail_cached(log, 0, root, parse_feed).is_some_and(|t| t.busy);
        let age = modified(log).map_or(0, |m| now.saturating_sub(m).as_secs());
        entries.push((!busy, age));
    }
    tally_subagents(&entries)
}

/// Whether Codex has a session log for this thread id (any date), i.e. it's a Codex session.
pub fn has_thread(thread_id: &str) -> bool {
    let Some(dir) = codex_home().map(|h| h.join("sessions")) else { return false };
    let suffix = format!("{thread_id}.jsonl");
    let mut stack = vec![dir];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            let name = e.file_name();
            if e.file_type().is_ok_and(|t| t.is_dir()) {
                stack.push(e.path());
            } else if name.to_string_lossy().ends_with(&suffix) {
                return true;
            }
        }
    }
    false
}

/// Send to a live standalone TUI, or let the daemon queue the message for its thread.
pub fn send(session: Option<&Session>, thread_id: &str, text: &str) -> io::Result<&'static str> {
    if let Some(s) = session {
        if s.kind == "exec" {
            return Err(io::Error::other("a `codex exec` run can't take messages; it ends on its own"));
        }
        if s.codex_standalone {
            let (Some(pane), Some(pid)) = (&s.pane, s.pid) else {
                return Err(io::Error::other("Open this Codex session in Hot Swap's terminal to send a message."));
            };
            if s.status != "idle" {
                return Err(io::Error::other("Wait for the Codex prompt or respond in its terminal."));
            }
            crate::sessions::type_into_codex(&pane.id, pid, text)?;
            return Ok("tmux");
        }
    }
    let out = Command::new("codex").args(["queue", "--thread", thread_id, "--message", &format!("[Hot Swap] {text}")]).output()?;
    if out.status.success() {
        Ok(if session.is_some() { "queue" } else { "queue-closed" })
    } else {
        Err(io::Error::other(format!("codex queue: {}", String::from_utf8_lossy(&out.stderr).trim())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standalone_rollouts_distinguish_tui_from_exec() {
        let path = std::env::temp_dir().join(format!("hotswap-rollout-{}", uuid::Uuid::new_v4()));
        for (first, interactive) in [
            (r#"{"type":"session_meta","payload":{"source":"cli"}}"#, true),
            (r#"{"type":"session_meta","payload":{"source":"exec"}}"#, false),
            (r#"{"type":"session_meta","payload":{}}"#, false),
        ] {
            fs::write(&path, format!("{first}\n{{}}")).unwrap();
            assert_eq!(standalone_tui(&[], &path), interactive);
            let exec = ["-c", "test=true", "--model", "m", "e", "resume", "id"].map(str::to_owned);
            let resume = ["--profile", "exec", "resume", "id"].map(str::to_owned);
            assert!(!standalone_tui(&exec, &path));
            assert!(standalone_tui(&resume, &path));
        }
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn context_from_the_newest_token_count() {
        let log = r#"{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":100},"model_context_window":258400}}}
{"type":"event_msg","payload":{"type":"token_count","info":null}}
{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":12737}}}}"#;
        let t = parse_feed(log, 5, None);
        assert_eq!((t.context, t.context_window), (Some(12737), Some(258400)));
    }

    #[test]
    fn frames_round_trip_and_fragments_join() {
        let mut wire = vec![0x01, 2, b'h', b'e']; // first fragment
        wire.extend([0x89, 0]); // a ping in between
        wire.extend([0x80, 3, b'l', b'l', b'o']);
        assert_eq!(read_message(&mut wire.as_slice()).unwrap(), "hello");
        let mut sent = Vec::new();
        write_frame(&mut sent, &"x".repeat(200)).unwrap();
        assert_eq!(&sent[..4], &[0x81, 0xfe, 0, 200]);
        assert_eq!(sent.len(), 208);
    }

    fn thread<'a>(id: &'a str, dir: &'a str, created: i64) -> Thread<'a> {
        Thread { id, cwd: Path::new(dir), preview: "", subq: false, created: Some(created) }
    }

    fn client(pid: u32, arg: &str, dir: &str) -> Client {
        Client { pid, args: vec![arg.to_string()], cwd: dir.into(), logs: vec![] }
    }

    #[test]
    fn threads_match_processes_by_id_then_folder() {
        let card = "[Hot Swap] D90 separate sessions";
        let threads = || [thread("new", "/p/a", 0), thread("old", "/p/a", 0), thread("closed", "/p/b", 0)];
        let go = |threads: &[Thread], clients: &[Client]| assign(threads, &clients.iter().collect::<Vec<_>>(), &HashMap::new());
        let mut named = threads();
        named[1].preview = card;
        assert_eq!(go(&named, &[client(1, card, "/p/a")]), vec![None, Some(1), None]);
        assert_eq!(go(&threads(), &[client(1, "x", "/p/a")]), vec![Some(1), None, None]);
        assert_eq!(go(&threads(), &[client(1, "old", "/elsewhere"), client(2, "x", "/p/a")]), vec![Some(2), Some(1), None]);
        let mut subq = threads();
        subq[0].subq = true;
        let clients = [client(1, "plain Codex", "/p/a"), client(2, "model_provider=\"subq\"", "/p/a")];
        assert_eq!(go(&subq, &clients), vec![Some(2), Some(1), None]);
    }

    #[test]
    fn a_card_sent_back_keeps_each_run_in_its_own_pane() {
        let card = "[Hot Swap] D141 project title and description (plan/PLAN.md#D141, own project)";
        let run = |id, created| Thread { preview: card, ..thread(id, "/p/a", created) };
        let (first, second) = (client(1, card, "/p/a"), client(2, card, "/p/a"));
        let started = HashMap::from([(1, 1000), (2, 1300)]);
        // Whichever thread was active last, and in either process order.
        for clients in [[&first, &second], [&second, &first]] {
            assert_eq!(assign(&[run("b", 1302), run("a", 1001)], &clients, &started), vec![Some(2), Some(1)]);
            assert_eq!(assign(&[run("a", 1001), run("b", 1302)], &clients, &started), vec![Some(1), Some(2)]);
        }
        // The second run has closed, or hasn't opened its thread yet: the first keeps its own.
        assert_eq!(assign(&[run("b", 1302), run("a", 1001)], &[&first], &started), vec![None, Some(1)]);
        assert_eq!(assign(&[run("a", 1001)], &[&second, &first], &started), vec![Some(1)]);
        // Only the new run is open, at a startup question: the closed one isn't it.
        assert_eq!(assign(&[run("a", 1001), thread("x", "/p/a", 900)], &[&second], &started), vec![None, None]);
    }

    #[test]
    fn your_own_codex_takes_the_newest_thread_since_it_started() {
        let (a, b) = (client(1, "x", "/p/a"), client(2, "x", "/p/a"));
        let started = HashMap::from([(1, 1000), (2, 1300)]);
        assert_eq!(assign(&[thread("n", "/p/a", 1301), thread("o", "/p/a", 1001)], &[&a, &b], &started), vec![Some(2), Some(1)]);
        // After /new, the thread it left stays loaded.
        assert_eq!(assign(&[thread("n", "/p/a", 1200), thread("o", "/p/a", 1001)], &[&a], &started), vec![Some(1), None]);
        // Picked from the resume list: older than the process.
        assert_eq!(assign(&[thread("o", "/p/a", 500)], &[&a], &started), vec![Some(1)]);
    }

    #[test]
    fn process_ages() {
        assert_eq!(["00:07", "02:03", "01:00:01", "3-04:00:00", "x"].map(elapsed), [Some(7), Some(123), Some(3601), Some(273600), None]);
        let me = std::process::id();
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() as i64;
        assert!((0..3600).contains(&(now - started(&[me])[&me])));
    }

    #[test]
    fn feed_keeps_conversation_tools_and_turn_state() {
        let log = r#"{"timestamp":"t1","type":"event_msg","payload":{"type":"task_started"}}
{"timestamp":"t2","type":"response_item","payload":{"type":"message","role":"developer","content":[{"text":"rules"}]}}
{"timestamp":"t3","type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"<environment_context>"}]}}
{"timestamp":"t4","type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"fix it"}]}}
{"timestamp":"t5","type":"response_item","payload":{"type":"custom_tool_call","name":"exec","input":"tools.exec_command({cmd:\"ls /root/demo/src\",x:1})"}}
{"timestamp":"t6","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"text":"done"}]}}"#;
        let t = parse_feed(log, 10, Some(Path::new("/root")));
        let lines: Vec<_> = t.feed.iter().map(|f| (f.who, f.text.as_str())).collect();
        assert_eq!(lines, vec![("you", "fix it"), ("tool", "exec: ls /root/demo/src"), ("codex", "done")]);
        assert_eq!(t.touched, vec![("demo".to_string(), 1)]);
        assert!(t.busy);
    }

    fn rollout(dir: &Path, id: &str, meta: &str, events: &str) -> PathBuf {
        let p = dir.join(format!("rollout-2026-01-01T00-00-00-{id}.jsonl"));
        fs::write(&p, format!("{{\"type\":\"session_meta\",\"payload\":{meta}}}\n{events}")).unwrap();
        p
    }

    #[test]
    fn subagent_rollouts_belong_to_their_session() {
        let dir = std::env::temp_dir().join(format!("hs-family-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("sessions")).unwrap();
        let logs = dir.join("sessions");
        let [top, child, guard, done] = ["1", "2", "3", "4"].map(|n| format!("00000000-0000-0000-0000-00000000000{n}"));
        let started = r#"{"type":"event_msg","payload":{"type":"task_started"}}"#;
        let complete = r#"{"type":"event_msg","payload":{"type":"task_complete"}}"#;
        let said = r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"[Hot Swap] D1 fix it (plan)"}]}}"#;
        let spawned = |parent: &str| format!(r#"{{"source":{{"subagent":{{"thread_spawn":{{"parent_thread_id":"{parent}"}}}}}},"parent_thread_id":"{parent}"}}"#);
        let c = Client {
            pid: 1,
            args: vec![],
            cwd: dir.clone(),
            logs: vec![
                rollout(&logs, &child, &spawned(&top), started),
                rollout(&logs, &top, r#"{"source":"cli"}"#, &format!("{started}\n{said}\n{complete}")),
                rollout(&logs, &guard, &format!(r#"{{"source":{{"subagent":{{"other":"guardian"}}}},"parent_thread_id":"{child}"}}"#), complete),
                rollout(&logs, &done, &spawned(&child), &format!("{started}\n{complete}")),
            ],
        };
        let out = standalone(&dir, &c, &[], 5);
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(out.len(), 1, "one process, one session");
        assert_eq!(out[0].session_id, top);
        assert_eq!((out[0].subagents.running, out[0].subagents.finished), (1, 1));
        // Hot Swap knows its own runs by how they opened (and only closes those).
        assert_eq!(out[0].opening.as_deref(), Some("[Hot Swap] D1 fix it (plan)"));
        assert_eq!(out[0].name.as_deref(), out[0].opening.as_deref());
    }

    #[test]
    fn a_long_turn_stays_busy_after_its_start_leaves_the_tail() {
        for kind in ["reasoning", "function_call", "function_call_output", "custom_tool_call"] {
            let log = format!(r#"{{"type":"response_item","payload":{{"type":"{kind}"}}}}"#);
            assert!(parse_feed(&log, 5, None).busy, "{kind}");
            let ended = format!("{log}\n{}", r#"{"type":"event_msg","payload":{"type":"task_complete"}}"#);
            assert!(!parse_feed(&ended, 5, None).busy, "{kind}");
        }
    }
}
