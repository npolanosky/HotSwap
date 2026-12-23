//! Squad: multi-agent runs inside Hot Swap (decision 0013), replacing the Gang skill.
//!
//! One project's state lives in `<data>/squad/<project-id>/`: `tickets/<job>/{ticket.md,
//! meta.json, worker.jsonl, last.txt}`, one append-only `events.jsonl`, and `worktrees/<job>`.
//! Each ticket's worker (Codex or Claude) runs in its own git worktree on branch `squad/<job>`,
//! never commits, and reports to the log; the user reviews and merges per ticket.

use crate::check::git;
use crate::store::now_utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const STAGES: [&str; 5] = ["planned", "running", "review", "done", "failed"];

/// Appended to every ticket: where the worker may work and what it must leave to the user.
const RULES: &str = "\n\n---\nSquad rules: work only inside this folder (a git worktree made for this ticket). \
Do not commit, push, merge or switch branches: the user reviews and merges. Do not open windows, launch GUIs \
or play sound. Make the smallest complete change: reuse what the repo has, add no dependency for a few lines, \
no speculative options or abstractions, finish every place the change reaches (callers, tests). New non-trivial \
logic gets one small test. End with what you changed and what you could not verify.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Worker {
    Codex,
    Claude,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Ticket {
    pub job: String,
    pub title: String,
    pub worker: Worker,
    #[serde(default)]
    pub model: Option<String>,
    /// The plan item it works on (`plan/PLAN.md#D9c`), if any.
    #[serde(default)]
    pub item_id: Option<String>,
    pub stage: String,
    #[serde(default)]
    pub note: String,
    /// `[stage, at, note]`, oldest first.
    pub history: Vec<(String, String, String)>,
    pub created: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub worktree: Option<String>,
    /// Commit the worktree started from.
    #[serde(default)]
    pub base: Option<String>,
    /// The worker process while it runs.
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub diffstat: Option<String>,
    /// The ticket's latest log line and when.
    #[serde(default)]
    pub last: String,
    #[serde(default)]
    pub last_at: Option<String>,
    #[serde(default)]
    pub usage: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    /// `YYYY-MM-DDTHH:MM:SSZ`
    pub at: String,
    pub agent: String,
    #[serde(default)]
    pub job: String,
    /// say | plan | stage | start | done | error | msg | cmd | edit | tool
    pub kind: String,
    pub text: String,
}

fn bad(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg.into())
}

pub fn valid_job(job: &str) -> bool {
    !job.is_empty() && job.len() <= 64 && job.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && !job.starts_with('.')
}

/// One project's squad.
pub struct Squad {
    data: PathBuf,
    project_id: String,
    pub dir: PathBuf,
    pub repo: PathBuf,
    /// Worker binaries; tests point these at fakes.
    pub codex_bin: String,
    pub claude_bin: String,
    /// Kill a worker that prints nothing for this long: before its first line, and after.
    pub startup_timeout: Duration,
    pub idle_timeout: Duration,
}

impl Squad {
    pub fn new(data_dir: &Path, project_id: &str, repo: &Path) -> Squad {
        Squad {
            data: data_dir.into(),
            project_id: project_id.into(),
            dir: data_dir.join("squad").join(project_id),
            repo: repo.to_path_buf(),
            codex_bin: "codex".into(),
            claude_bin: "claude".into(),
            startup_timeout: Duration::from_secs(180),
            idle_timeout: Duration::from_secs(1200),
        }
    }

    fn ticket_dir(&self, job: &str) -> PathBuf {
        self.dir.join("tickets").join(job)
    }

    // ---------- log ----------

    pub fn post(&self, agent: &str, job: &str, kind: &str, text: &str) -> io::Result<Event> {
        fs::create_dir_all(&self.dir)?;
        let text: String = text.trim().chars().take(2000).collect();
        let ev = Event { at: now_utc(), agent: agent.into(), job: job.into(), kind: kind.into(), text };
        // One write per line with O_APPEND: lines from the runner and the CLI don't interleave.
        let mut f = OpenOptions::new().create(true).append(true).open(self.dir.join("events.jsonl"))?;
        f.write_all(format!("{}\n", serde_json::to_string(&ev).map_err(io::Error::other)?).as_bytes())?;
        if !job.is_empty() && kind != "stage" && agent != "you" {
            if let Ok(mut t) = self.load(job) {
                t.last = ev.text.chars().take(240).collect();
                t.last_at = Some(ev.at.clone());
                let _ = self.save(&t);
            }
        }
        Ok(ev)
    }

    /// The last `max` log lines, oldest first.
    pub fn events(&self, max: usize) -> Vec<Event> {
        let text = fs::read_to_string(self.dir.join("events.jsonl")).unwrap_or_default();
        let mut evs: Vec<Event> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
        if evs.len() > max {
            evs.drain(..evs.len() - max);
        }
        evs
    }

    /// Messages from the user to the lead after the first `seen`, and the new seen count.
    pub fn inbox(&self, seen: usize) -> (Vec<Event>, usize) {
        let mine: Vec<Event> = self.events(usize::MAX).into_iter().filter(|e| e.agent == "you").collect();
        let n = mine.len();
        (mine.into_iter().skip(seen).collect(), n)
    }

    pub fn inbox_seen(&self) -> usize {
        fs::read_to_string(self.dir.join("inbox.seen")).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0)
    }

    pub fn set_inbox_seen(&self, n: usize) -> io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        fs::write(self.dir.join("inbox.seen"), n.to_string())
    }

    // ---------- tickets ----------

    pub fn load(&self, job: &str) -> io::Result<Ticket> {
        serde_json::from_str(&fs::read_to_string(self.ticket_dir(job).join("meta.json"))?).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
    }

    fn save(&self, t: &Ticket) -> io::Result<()> {
        let d = self.ticket_dir(&t.job);
        let tmp = d.join("meta.json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(t).map_err(io::Error::other)?)?;
        fs::rename(tmp, d.join("meta.json"))
    }

    /// Change some fields of a ticket and save it.
    pub fn update(&self, job: &str, f: impl FnOnce(&mut Ticket)) -> io::Result<Ticket> {
        let mut t = self.load(job)?;
        f(&mut t);
        self.save(&t)?;
        Ok(t)
    }

    /// Every ticket, newest first.
    pub fn tickets(&self) -> Vec<Ticket> {
        let mut out: Vec<Ticket> = fs::read_dir(self.dir.join("tickets"))
            .map(|rd| rd.flatten().filter_map(|e| self.load(&e.file_name().to_string_lossy()).ok()).collect())
            .unwrap_or_default();
        out.sort_by(|a, b| b.created.cmp(&a.created));
        out
    }

    /// A new ticket, planned. `text` is the full ticket (its first line is the title when none is given).
    pub fn create(&self, job: &str, title: &str, worker: Worker, model: Option<&str>, item_id: Option<&str>, text: &str, by: &str) -> io::Result<Ticket> {
        if !valid_job(job) {
            return Err(bad(format!("bad ticket name {job:?}: use letters, digits, - _ .")));
        }
        let d = self.ticket_dir(job);
        if d.exists() {
            let t = self.load(job)?;
            if t.stage != "done" {
                return Err(bad(format!("ticket {job} exists ({}); pick another name or clean it", t.stage)));
            }
            fs::remove_dir_all(&d)?;
        }
        let title = Some(title.trim()).filter(|t| !t.is_empty()).map(str::to_string)
            .or_else(|| text.lines().map(|l| l.trim_start_matches('#').trim()).find(|l| !l.is_empty()).map(str::to_string))
            .unwrap_or_else(|| job.to_string());
        fs::create_dir_all(&d)?;
        fs::write(d.join("ticket.md"), if text.trim().is_empty() { &title } else { text })?;
        let at = now_utc();
        let t = Ticket {
            job: job.into(), title: title.clone(), worker, model: model.map(str::to_string), item_id: item_id.map(str::to_string),
            stage: "planned".into(), note: String::new(), history: vec![("planned".into(), at.clone(), String::new())], created: at,
            branch: None, worktree: None, base: None, pid: None, diffstat: None, last: String::new(), last_at: None, usage: None,
        };
        self.save(&t)?;
        self.post(by, job, "stage", &format!("planned {job}: {title}"))?;
        Ok(t)
    }

    pub fn set_stage(&self, job: &str, stage: &str, note: &str, by: &str) -> io::Result<Ticket> {
        if !STAGES.contains(&stage) {
            return Err(bad(format!("stage must be one of {}", STAGES.join(", "))));
        }
        let t = self.update(job, |t| {
            t.stage = stage.into();
            t.note = note.into();
            t.history.push((stage.into(), now_utc(), note.into()));
        })?;
        crate::chat::event(&self.data, &self.project_id, &crate::chat::worker_nick(job),
            &format!("Squad {job} → {stage}"), stage != "running");
        let kind = match stage { "running" => "start", "review" | "done" => "done", "failed" => "error", _ => "stage" };
        self.post(by, job, kind, &format!("{job} → {stage}{}", if note.is_empty() { String::new() } else { format!(" · {note}") }))?;
        Ok(t)
    }

    // ---------- worktrees ----------

    /// Give the ticket its worktree on `squad/<job>`, from `base` (default HEAD). Idempotent.
    pub fn prepare(&self, job: &str, base: Option<&str>) -> io::Result<Ticket> {
        let t = self.load(job)?;
        if t.worktree.as_deref().is_some_and(|w| Path::new(w).is_dir()) {
            return Ok(t);
        }
        let base = git(&self.repo, &["rev-parse", "--verify", "-q", &format!("{}^{{commit}}", base.unwrap_or("HEAD"))])
            .filter(|h| !h.is_empty())
            .ok_or_else(|| bad(format!("{} has no commit {} to start from", self.repo.display(), base.unwrap_or("HEAD"))))?;
        let wt = self.dir.join("worktrees").join(job);
        fs::create_dir_all(wt.parent().unwrap())?;
        let branch = format!("squad/{job}");
        let out = Command::new("git").arg("-C").arg(&self.repo).args(["worktree", "add", "-q", "-b", &branch]).arg(&wt).arg(&base).output()?;
        if !out.status.success() {
            return Err(io::Error::other(format!("git worktree add: {}", String::from_utf8_lossy(&out.stderr).trim())));
        }
        self.update(job, |t| {
            t.worktree = Some(wt.to_string_lossy().into_owned());
            t.branch = Some(branch);
            t.base = Some(base);
        })
    }

    /// What the ticket changed in its worktree: `git diff --stat` plus new files.
    pub fn diffstat(&self, job: &str) -> io::Result<String> {
        let t = self.load(job)?;
        let wt = PathBuf::from(t.worktree.ok_or_else(|| bad("no worktree yet"))?);
        let base = t.base.unwrap_or_else(|| "HEAD".into());
        let mut stat = git(&wt, &["diff", "--stat", &base]).unwrap_or_default();
        let new: Vec<String> = git(&wt, &["ls-files", "--others", "--exclude-standard"]).unwrap_or_default().lines().map(str::to_string).collect();
        if !new.is_empty() {
            stat.push_str(&format!("\n+ {} new file(s): {}", new.len(), new.iter().take(8).cloned().collect::<Vec<_>>().join(", ")));
        }
        Ok(if stat.trim().is_empty() { "no changes".into() } else { stat.trim().to_string() })
    }

    /// The full patch, new files included (read-only: an intent-to-add index is not used).
    pub fn diff(&self, job: &str) -> io::Result<String> {
        let t = self.load(job)?;
        let wt = PathBuf::from(t.worktree.ok_or_else(|| bad("no worktree yet"))?);
        let mut out = git(&wt, &["diff", &t.base.unwrap_or_else(|| "HEAD".into())]).unwrap_or_default();
        for f in git(&wt, &["ls-files", "--others", "--exclude-standard"]).unwrap_or_default().lines() {
            let o = Command::new("git").arg("-C").arg(&wt).args(["diff", "--no-index", "--", "/dev/null", f]).output()?;
            out.push('\n');
            out.push_str(&String::from_utf8_lossy(&o.stdout));
        }
        Ok(out)
    }

    /// Remove the ticket's worktree and branch (its work is lost unless merged).
    pub fn clean(&self, job: &str) -> io::Result<Ticket> {
        let t = self.load(job)?;
        if t.stage == "running" && t.pid.is_some_and(pid_alive) {
            return Err(bad(format!("{job} is still running")));
        }
        if let Some(wt) = &t.worktree {
            let _ = Command::new("git").arg("-C").arg(&self.repo).args(["worktree", "remove", "--force", wt]).output();
        }
        if let Some(b) = &t.branch {
            let _ = Command::new("git").arg("-C").arg(&self.repo).args(["branch", "-D", b]).output();
        }
        let t = self.update(job, |t| {
            t.worktree = None;
            t.branch = None;
        })?;
        self.post("squad", job, "done", &format!("cleaned {job}"))?;
        Ok(t)
    }

    // ---------- review (D9d) ----------

    /// Accept a ticket in review: commit its worktree on its branch, merge the branch into the
    /// checkout's current branch, then remove the worktree and branch. Refused when the
    /// checkout has uncommitted changes to tracked files; a conflicting merge is aborted and
    /// the branch kept. Returns the merge commit's short hash.
    pub fn accept(&self, job: &str, by: &str) -> io::Result<String> {
        let t = self.load(job)?;
        if t.stage != "review" {
            return Err(bad(format!("{job} is {}, not waiting for review", t.stage)));
        }
        let (wt, branch) = match (&t.worktree, &t.branch) {
            (Some(w), Some(b)) if Path::new(w).is_dir() => (PathBuf::from(w), b.clone()),
            _ => return Err(bad(format!("{job} has no worktree to merge"))),
        };
        if git(&self.repo, &["status", "--porcelain", "--untracked-files=no"]).is_some_and(|s| !s.trim().is_empty()) {
            return Err(bad(format!("{} has uncommitted changes: commit or stash them first ({branch} is kept)", self.repo.display())));
        }
        let run = |dir: &Path, args: &[&str]| -> io::Result<std::process::Output> { Command::new("git").arg("-C").arg(dir).args(args).output() };
        let ok = |o: std::process::Output, what: &str| -> io::Result<()> {
            if o.status.success() { Ok(()) } else { Err(io::Error::other(format!("{what}: {}{}", String::from_utf8_lossy(&o.stdout).trim(), String::from_utf8_lossy(&o.stderr).trim()))) }
        };
        ok(run(&wt, &["add", "-A"])?, "git add")?;
        if git(&wt, &["status", "--porcelain"]).is_some_and(|s| !s.trim().is_empty()) {
            ok(run(&wt, &["commit", "-q", "-m", &format!("{} (squad {job})", t.title)])?, "git commit")?;
        }
        let into = git(&self.repo, &["branch", "--show-current"]).filter(|b| !b.is_empty()).unwrap_or_else(|| "HEAD".into());
        let merged = run(&self.repo, &["merge", "--no-edit", &branch])?;
        if !merged.status.success() {
            let _ = run(&self.repo, &["merge", "--abort"]);
            self.post("squad", job, "error", &format!("merging {branch} into {into} conflicted; aborted, branch kept"))?;
            let why: String = String::from_utf8_lossy(&merged.stderr).lines().chain(String::from_utf8_lossy(&merged.stdout).lines()).filter(|l| !l.trim().is_empty()).take(4).collect::<Vec<_>>().join(" | ");
            return Err(io::Error::other(format!("merging {branch} into {into} failed or conflicted, so it was aborted; {branch} is kept for you. git: {why}")));
        }
        let sha = git(&self.repo, &["rev-parse", "--short", "HEAD"]).unwrap_or_default();
        let _ = run(&self.repo, &["worktree", "remove", "--force", &wt.to_string_lossy()]);
        let _ = run(&self.repo, &["branch", "-d", &branch]);
        self.update(job, |t| {
            t.worktree = None;
            t.branch = None;
        })?;
        self.set_stage(job, "done", &format!("merged {sha}"), by)?;
        Ok(sha)
    }

    /// Send a ticket back with a note: the note is appended to the ticket for the next run,
    /// which works on in the same worktree. The caller starts that run.
    pub fn send_back(&self, job: &str, note: &str, by: &str) -> io::Result<Ticket> {
        let note = note.trim();
        if note.is_empty() {
            return Err(bad("say what to change"));
        }
        let t = self.load(job)?;
        if !["review", "failed"].contains(&t.stage.as_str()) {
            return Err(bad(format!("{job} is {}", t.stage)));
        }
        let path = self.ticket_dir(job).join("ticket.md");
        let mut text = fs::read_to_string(&path).unwrap_or_else(|_| t.title.clone());
        text.push_str(&format!("\n\n## Sent back by the user\n\nYour earlier changes are still in this worktree. {note}\n"));
        fs::write(&path, text)?;
        self.set_stage(job, "planned", &format!("sent back: {note}"), by)
    }

    // ---------- workers ----------

    fn command(&self, t: &Ticket, wt: &Path, prompt: &str) -> Vec<String> {
        let last = self.ticket_dir(&t.job).join("last.txt").to_string_lossy().into_owned();
        let mut cmd = match t.worker {
            Worker::Codex => vec![self.codex_bin.clone(), "exec".into(), "--json".into(), "-s".into(), "workspace-write".into(), "-C".into(), wt.to_string_lossy().into_owned(), "--add-dir".into(), self.data.join("chat").to_string_lossy().into_owned(), "--add-dir".into(), self.dir.to_string_lossy().into_owned(), "-o".into(), last],
            // Auto mode as D7: routine steps go ahead, never a full bypass.
            Worker::Claude => vec![self.claude_bin.clone(), "-p".into(), "--output-format".into(), "stream-json".into(), "--verbose".into(), "--permission-mode".into(), "auto".into()],
        };
        if let Some(m) = &t.model {
            cmd.extend([if t.worker == Worker::Codex { "-m" } else { "--model" }.to_string(), m.clone()]);
        }
        cmd.push(prompt.to_string());
        cmd
    }

    /// Run the ticket's worker to the end in this process (the CLI's `squad run --here`):
    /// worktree, running, log lines from its output, then review or failed with a diffstat.
    pub fn run(&self, job: &str, base: Option<&str>) -> io::Result<Ticket> {
        let t = self.prepare(job, base)?;
        if t.stage == "running" && t.pid.is_some_and(|p| p != std::process::id() && pid_alive(p)) {
            return Err(bad(format!("{job} is already running")));
        }
        let wt = PathBuf::from(t.worktree.clone().expect("prepared"));
        let td = self.ticket_dir(job);
        let cli = crate::cli::exe_path().unwrap_or_else(|| "hotswap".into());
        let prompt = format!("{}{RULES}\n{} Run chat commands from this worktree. Only the lead logs the board handoff.",
            fs::read_to_string(td.join("ticket.md")).unwrap_or_else(|_| t.title.clone()), crate::chat::worker_instructions(&cli));
        let agent = format!("{}:{job}", if t.worker == Worker::Codex { "codex" } else { "claude" });
        self.update(job, |t| t.pid = Some(std::process::id()))?;
        self.set_stage(job, "running", "", "squad")?;
        let cmd = self.command(&t, &wt, &prompt);

        let mut outcome = Outcome::default();
        for attempt in 1..=2 {
            outcome = match self.run_once(job, &agent, t.worker, &cmd, &wt) {
                Ok(o) => o,
                // A spawn or write failure must not leave the ticket "running" with no trace.
                Err(e) => {
                    let _ = self.post("squad", job, "error", &format!("{agent} could not run: {e}"));
                    return self.set_stage(job, "failed", &format!("could not run: {e}"), "squad");
                }
            };
            if outcome.stalled == Some("startup") && attempt == 1 {
                self.post("squad", job, "error", &format!("{agent} printed nothing for {}s at launch; killed, retrying once", self.startup_timeout.as_secs()))?;
                continue;
            }
            break;
        }
        if let (Worker::Claude, Some(text)) = (t.worker, &outcome.result) {
            let _ = fs::write(td.join("last.txt"), text);
        }
        let stat = self.diffstat(job).unwrap_or_else(|_| "no changes".into());
        let tail = stat.lines().last().unwrap_or("").to_string();
        self.update(job, |t| {
            t.pid = None;
            t.diffstat = Some(stat.clone());
            t.usage = outcome.usage.clone();
        })?;
        match (outcome.stalled, outcome.ok) {
            (Some(why), _) => self.set_stage(job, "failed", &format!("stalled ({why})"), "squad"),
            (None, true) => self.set_stage(job, "review", &tail, "squad"),
            (None, false) => self.set_stage(job, "failed", &outcome.error.unwrap_or_else(|| "worker failed".into()), "squad"),
        }
    }

    fn run_once(&self, job: &str, agent: &str, worker: Worker, cmd: &[String], wt: &Path) -> io::Result<Outcome> {
        let mut c = Command::new(&cmd[0]);
        c.args(&cmd[1..]).current_dir(wt).stdin(Stdio::null()).stdout(Stdio::piped())
            .stderr(fs::File::create(self.ticket_dir(job).join("worker.err")).map_or_else(|_| Stdio::null(), Stdio::from));
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut c, 0); // so a kill takes its children too
        let mut child = c.spawn().map_err(|e| io::Error::other(format!("{}: {e}", cmd[0])))?;
        let pid = child.id();
        let seen = Arc::new(Mutex::new((Instant::now(), false)));
        let stalled: Arc<Mutex<Option<&'static str>>> = Arc::new(Mutex::new(None));
        let done = Arc::new(Mutex::new(false));
        let watchdog = {
            let (seen, stalled, done) = (seen.clone(), stalled.clone(), done.clone());
            let (startup, idle) = (self.startup_timeout, self.idle_timeout);
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(200).min(startup / 4).max(Duration::from_millis(20)));
                if *done.lock().unwrap() {
                    return;
                }
                let (last, any) = *seen.lock().unwrap();
                if last.elapsed() > if any { idle } else { startup } {
                    *stalled.lock().unwrap() = Some(if any { "idle" } else { "startup" });
                    kill_group(pid);
                    return;
                }
            })
        };
        let mut raw = fs::File::create(self.ticket_dir(job).join("worker.jsonl"))?;
        let mut out = Outcome::default();
        for line in BufReader::new(child.stdout.take().expect("piped")).lines() {
            let Ok(line) = line else { break };
            *seen.lock().unwrap() = (Instant::now(), true);
            let _ = writeln!(raw, "{line}");
            let Ok(ev) = serde_json::from_str::<Value>(&line) else { continue };
            for (kind, text) in summarize(worker, &ev, &mut out) {
                self.post(agent, job, kind, &text)?;
            }
        }
        let status = child.wait()?;
        *done.lock().unwrap() = true;
        let _ = watchdog.join();
        out.stalled = *stalled.lock().unwrap();
        out.ok = out.stalled.is_none() && status.success() && out.error.is_none();
        if !status.success() && out.error.is_none() && out.stalled.is_none() {
            let err = fs::read_to_string(self.ticket_dir(job).join("worker.err")).unwrap_or_default();
            let tail: Vec<&str> = err.lines().rev().filter(|l| !l.trim().is_empty()).take(5).collect();
            let tail = tail.into_iter().rev().collect::<Vec<_>>().join(" | ");
            out.error = Some(format!("exit {}{}", status.code().map_or("signal".into(), |c| c.to_string()), if tail.is_empty() { String::new() } else { format!(": {tail}") }));
        }
        Ok(out)
    }
}

#[derive(Default)]
struct Outcome {
    ok: bool,
    stalled: Option<&'static str>,
    error: Option<String>,
    usage: Option<Value>,
    /// Claude's final message (Codex writes its own to last.txt).
    result: Option<String>,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

/// Log lines for one line of worker output (Codex `exec --json` or Claude `stream-json`).
fn summarize(worker: Worker, ev: &Value, out: &mut Outcome) -> Vec<(&'static str, String)> {
    let mut lines = Vec::new();
    match worker {
        Worker::Codex => match s(ev, "type").as_str() {
            "item.completed" => {
                let it = &ev["item"];
                match s(it, "type").as_str() {
                    "agent_message" => lines.push(("msg", s(it, "text"))),
                    "command_execution" => {
                        let cmd = s(it, "command").replace("/bin/bash -lc ", "").replace("/bin/zsh -lc ", "");
                        lines.push(("cmd", format!("$ {}  → exit {}", cmd.chars().take(160).collect::<String>(), it["exit_code"])));
                    }
                    "file_change" => {
                        let files: Vec<String> = it["changes"].as_array().into_iter().flatten()
                            .map(|c| format!("{} {}", s(c, "kind"), Path::new(&s(c, "path")).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()))
                            .collect();
                        lines.push(("edit", if files.is_empty() { "edited files".into() } else { files.join(", ") }));
                    }
                    "todo_list" => {
                        let items: Vec<String> = it["items"].as_array().into_iter().flatten()
                            .map(|i| format!("{}{}", if i["completed"].as_bool() == Some(true) { "✓ " } else { "· " }, s(i, "text")))
                            .collect();
                        lines.push(("plan", items.join(" | ")));
                    }
                    "error" => lines.push(("error", s(it, "message"))),
                    _ => {}
                }
            }
            "turn.completed" => out.usage = ev.get("usage").cloned(),
            "error" | "turn.failed" => {
                let inner = ev["error"]["message"].as_str().or_else(|| ev["message"].as_str());
                let msg: String = inner.map_or_else(|| ev.to_string(), str::to_string).chars().take(300).collect();
                out.error = Some(msg.clone());
                lines.push(("error", msg));
            }
            _ => {}
        },
        Worker::Claude => match s(ev, "type").as_str() {
            "assistant" => {
                for c in ev["message"]["content"].as_array().into_iter().flatten() {
                    match s(c, "type").as_str() {
                        "text" if !s(c, "text").trim().is_empty() => lines.push(("msg", s(c, "text"))),
                        "tool_use" => {
                            let input = &c["input"];
                            let what = ["description", "command", "file_path", "pattern", "url"].iter().map(|k| s(input, k)).find(|v| !v.is_empty()).unwrap_or_default();
                            lines.push(("tool", format!("{}: {}", s(c, "name"), what.chars().take(160).collect::<String>())));
                        }
                        _ => {}
                    }
                }
            }
            "result" => {
                out.usage = ev.get("usage").cloned();
                out.result = Some(s(ev, "result")).filter(|r| !r.is_empty());
                if ev["is_error"].as_bool() == Some(true) {
                    let msg = format!("{}: {}", s(ev, "subtype"), s(ev, "result")).chars().take(300).collect::<String>();
                    out.error = Some(msg.clone());
                    lines.push(("error", msg));
                }
            }
            _ => {}
        },
    }
    lines.retain(|(_, t)| !t.trim().is_empty());
    lines
}

pub fn pid_alive(pid: u32) -> bool {
    Path::new("/proc").join(pid.to_string()).exists()
}

/// Kill the process group led by `pid`. The `--` matters: procps-ng 4.0.4 (Ubuntu 24.04)
/// reads `kill -KILL -<pid>` as `kill(-1, SIGKILL)`, which kills every process the user owns.
fn kill_group(pid: u32) {
    if pid <= 1 {
        return; // -0 and -1 mean "my group" and "everything", never a worker
    }
    let _ = Command::new("kill").args(["-s", "KILL", "--", &format!("-{pid}")]).stderr(Stdio::null()).status();
}

/// Start `<cli> squad run --here` for a ticket as its own process group, so it outlives the
/// caller (the app or the lead's shell). Returns its pid.
pub fn spawn_run(cli: &str, project: &str, job: &str, base: Option<&str>, log: &Path) -> io::Result<u32> {
    let mut c = Command::new(cli);
    c.args(["squad", "run", "--here", "--project", project, job]);
    if let Some(b) = base {
        c.args(["--base", b]);
    }
    let err = OpenOptions::new().create(true).append(true).open(log)?;
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(err);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut c, 0);
    Ok(c.spawn()?.id())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    fn setup(name: &str) -> (Squad, PathBuf) {
        let root = std::env::temp_dir().join(format!("hotswap-tests-squad-{name}"));
        let _ = fs::remove_dir_all(&root);
        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let g = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&repo).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).status().unwrap().success());
        g(&["init", "-q", "-b", "main"]);
        fs::write(repo.join("a.txt"), "one\n").unwrap();
        g(&["add", "a.txt"]);
        g(&["commit", "-qm", "base"]);
        let mut sq = Squad::new(&root.join("data"), "pid", &repo);
        sq.startup_timeout = Duration::from_millis(600);
        sq.idle_timeout = Duration::from_secs(5);
        (sq, root)
    }

    fn fake(root: &Path, name: &str, body: &str) -> String {
        let p = root.join(name);
        fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        #[cfg(unix)]
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn tickets_and_log() {
        let (sq, _) = setup("tickets");
        assert!(sq.create("bad name", "", Worker::Codex, None, None, "x", "lead").is_err());
        let t = sq.create("j1", "", Worker::Claude, Some("sonnet"), Some("plan/PLAN.md#D9c"), "# Do the thing\n\nDetails.", "lead").unwrap();
        assert_eq!((t.title.as_str(), t.stage.as_str()), ("Do the thing", "planned"));
        assert!(sq.create("j1", "again", Worker::Codex, None, None, "", "lead").is_err(), "an open ticket isn't replaced");
        sq.post("lead", "j1", "say", "on it").unwrap();
        sq.post("you", "", "say", "how's it going?").unwrap();
        let t = sq.set_stage("j1", "failed", "nope", "lead").unwrap();
        assert_eq!(t.history.len(), 2);
        assert_eq!(t.last, "on it");
        assert!(sq.set_stage("j1", "weird", "", "lead").is_err());
        let kinds: Vec<_> = sq.events(10).iter().map(|e| e.kind.clone()).collect();
        assert_eq!(kinds, ["stage", "say", "say", "error"]);
        let (msgs, n) = sq.inbox(0);
        assert_eq!((msgs.len(), n), (1, 1));
        assert!(sq.inbox(n).0.is_empty());
        assert_eq!(sq.tickets().len(), 1);
    }

    #[test]
    fn codex_worker_runs_in_its_worktree_and_lands_in_review() {
        let (mut sq, root) = setup("codex");
        // A fake codex: reports, edits a file in its cwd (the worktree), and finishes.
        sq.codex_bin = fake(&root, "codex", r#"echo '{"type":"item.completed","item":{"type":"agent_message","text":"working"}}'
echo '{"type":"item.completed","item":{"type":"command_execution","command":"/bin/bash -lc ls","exit_code":0,"status":"completed"}}'
echo two >> a.txt; echo new > b.txt
echo 'not json'
echo '{"type":"turn.completed","usage":{"input_tokens":5}}'"#);
        sq.create("j2", "Edit a", Worker::Codex, None, None, "Edit a.txt", "lead").unwrap();
        let t = sq.run("j2", None).unwrap();
        assert_eq!(t.stage, "review", "{t:?}");
        let wt = PathBuf::from(t.worktree.as_ref().unwrap());
        assert_eq!(fs::read_to_string(wt.join("a.txt")).unwrap(), "one\ntwo\n");
        assert_eq!(fs::read_to_string(sq.repo.join("a.txt")).unwrap(), "one\n", "the checkout is untouched");
        assert!(t.diffstat.as_ref().unwrap().contains("a.txt") && t.diffstat.as_ref().unwrap().contains("1 new file(s): b.txt"));
        assert_eq!(t.usage.as_ref().unwrap()["input_tokens"], 5);
        assert_eq!(t.branch.as_deref(), Some("squad/j2"));
        let texts: Vec<_> = sq.events(20).into_iter().filter(|e| e.agent == "codex:j2").map(|e| e.text).collect();
        assert_eq!(texts, ["working", "$ ls  → exit 0"]);
        assert!(sq.diff("j2").unwrap().contains("+two") && sq.diff("j2").unwrap().contains("+new"));
        // Clean removes the worktree and branch.
        sq.clean("j2").unwrap();
        assert!(!wt.exists());
        assert!(git(&sq.repo, &["branch", "--list", "squad/j2"]).unwrap().is_empty());
    }

    #[test]
    fn claude_worker_result_and_failure() {
        let (mut sq, root) = setup("claude");
        sq.claude_bin = fake(&root, "claude", r#"echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Looking"},{"type":"tool_use","name":"Bash","input":{"command":"cargo test"}}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Done: nothing to change","usage":{"output_tokens":3}}'"#);
        sq.create("j3", "Look", Worker::Claude, None, None, "Look around", "lead").unwrap();
        let t = sq.run("j3", None).unwrap();
        assert_eq!((t.stage.as_str(), t.diffstat.as_deref()), ("review", Some("no changes")));
        assert_eq!(fs::read_to_string(sq.ticket_dir("j3").join("last.txt")).unwrap(), "Done: nothing to change");
        let texts: Vec<_> = sq.events(20).into_iter().filter(|e| e.agent == "claude:j3").map(|e| e.text).collect();
        assert_eq!(texts, ["Looking", "Bash: cargo test"]);

        sq.claude_bin = fake(&root, "claude2", "echo '{\"type\":\"result\",\"subtype\":\"error_max_turns\",\"is_error\":true,\"result\":\"\"}'\nexit 1");
        sq.create("j4", "Fail", Worker::Claude, None, None, "x", "lead").unwrap();
        let t = sq.run("j4", None).unwrap();
        assert_eq!(t.stage, "failed");
        assert!(t.note.contains("error_max_turns"));
    }

    #[test]
    fn watchdog_kills_a_silent_worker_and_retries_once() {
        let (mut sq, root) = setup("stall");
        let count = root.join("count");
        sq.codex_bin = fake(&root, "codex", &format!("echo x >> {}\nsleep 30", count.display()));
        sq.create("j5", "Hang", Worker::Codex, None, None, "x", "lead").unwrap();
        let started = Instant::now();
        let t = sq.run("j5", None).unwrap();
        assert!(started.elapsed() < Duration::from_secs(10), "killed, not waited out");
        assert_eq!((t.stage.as_str(), t.note.as_str()), ("failed", "stalled (startup)"));
        assert_eq!(fs::read_to_string(&count).unwrap().lines().count(), 2, "one retry");
    }

    fn reviewed(name: &str) -> (Squad, PathBuf) {
        let (mut sq, root) = setup(name);
        sq.codex_bin = fake(&root, "codex", "echo two >> a.txt; echo new > b.txt");
        sq.create("j", "Edit a", Worker::Codex, None, None, "x", "lead").unwrap();
        assert_eq!(sq.run("j", None).unwrap().stage, "review");
        (sq, root)
    }

    #[test]
    fn accept_merges_into_a_clean_checkout() {
        let (sq, _) = reviewed("accept");
        let g = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&sq.repo).args(args).status().unwrap().success());
        g(&["config", "user.name", "t"]);
        g(&["config", "user.email", "t@t"]);
        g(&["config", "commit.gpgsign", "false"]);
        // Untracked files in the checkout don't block it; tracked changes do.
        fs::write(sq.repo.join("scratch"), "mine").unwrap();
        fs::write(sq.repo.join("a.txt"), "dirty\n").unwrap();
        assert!(sq.accept("j", "me").unwrap_err().to_string().contains("uncommitted"));
        g(&["checkout", "-q", "a.txt"]);
        let sha = sq.accept("j", "me").unwrap();
        assert!(!sha.is_empty());
        assert_eq!(fs::read_to_string(sq.repo.join("a.txt")).unwrap(), "one\ntwo\n");
        assert!(sq.repo.join("b.txt").exists());
        let t = sq.load("j").unwrap();
        assert_eq!((t.stage.as_str(), t.worktree.is_none()), ("done", true));
        assert!(git(&sq.repo, &["branch", "--list", "squad/j"]).unwrap().is_empty());
        assert!(sq.accept("j", "me").is_err(), "only from review");
    }

    #[test]
    fn conflicting_accept_aborts_and_keeps_the_branch() {
        let (sq, _) = reviewed("conflict");
        let g = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&sq.repo).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).status().unwrap().success());
        g(&["config", "user.name", "t"]);
        g(&["config", "user.email", "t@t"]);
        fs::write(sq.repo.join("a.txt"), "one\nTHREE\n").unwrap();
        g(&["commit", "-qam", "meanwhile"]);
        assert!(sq.accept("j", "me").unwrap_err().to_string().contains("conflicted"));
        assert!(git(&sq.repo, &["status", "--porcelain", "--untracked-files=no"]).unwrap().is_empty(), "merge aborted");
        assert!(!git(&sq.repo, &["branch", "--list", "squad/j"]).unwrap().is_empty());
        assert_eq!(sq.load("j").unwrap().stage, "review");
    }

    #[test]
    fn send_back_appends_the_note_and_reruns_in_the_same_worktree() {
        let (mut sq, root) = reviewed("sendback");
        assert!(sq.send_back("j", "  ", "me").is_err());
        let t = sq.send_back("j", "Also add c.txt", "me").unwrap();
        assert_eq!(t.stage, "planned");
        let ticket = fs::read_to_string(sq.ticket_dir("j").join("ticket.md")).unwrap();
        assert!(ticket.ends_with("Your earlier changes are still in this worktree. Also add c.txt\n"));
        sq.codex_bin = fake(&root, "codex2", "echo c > c.txt");
        let t = sq.run("j", None).unwrap();
        let wt = PathBuf::from(t.worktree.unwrap());
        assert!(wt.join("b.txt").exists() && wt.join("c.txt").exists());
    }
}
