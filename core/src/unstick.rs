//! D63: look over the open agent sessions and say which are fine, idle, orphaned or stuck.
//! The checks are plain code, no agent run. Repairs are the safe ones only: nudge an idle
//! session whose card is still unfinished, re-point a run record at its live pane, and close the
//! tmux pane of a session that has been stuck or idle for hours (the excess). Closing is by pane
//! id only (`tmux kill-pane -t %N`), never a pane someone is looking at, never a session the
//! limit guard holds. Never answers a prompt, never commits. Everything else becomes an owner todo.
use crate::sessions::Session;
use serde::Serialize;
use std::path::Path;

/// An idle session with unfinished work is nudged after this long.
const IDLE: i64 = 15 * 60;
/// A "busy" session whose transcript hasn't moved for this long is probably stuck.
const STUCK: i64 = 45 * 60;
/// A run younger than this may not have registered its session yet.
const COLD: i64 = 120;
/// Stuck or idle this long, a session is excess and its pane is closed.
const EXCESS: i64 = 2 * 60 * 60;
/// A session Hot Swap started whose card is handed off (or has none) and that sat idle this long
/// is finished: its pane is closed. Quicker than EXCESS, because it is only ever Hot Swap's own.
const FINISHED: i64 = 10 * 60;
/// ...but one whose card still waits for your review keeps its session this long (a send-back
/// types into it; with the session gone, Start again carries the note instead).
const REVIEW_HOLD: i64 = 60 * 60;
/// A session that just went idle may still be writing its handoff: [`make_room`] waits this long.
const SETTLE: i64 = 60;

/// An active card's run, as the checks need it.
#[derive(Debug, Clone)]
pub struct RunView {
    pub project: String,
    pub label: String,
    pub pane: Option<String>,
    pub started: i64,
    /// A handoff has been logged since the run (or its last send-back) started.
    pub finished: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", content = "arg", rename_all = "snake_case")]
pub enum Plan {
    None,
    /// Type a short continue message into this pane.
    Nudge(String),
    /// Point the run `project`/`label` at this pane (its old one is gone).
    Resync(String),
    /// Close this tmux pane (the session in it is stuck or idle for hours).
    Close(String),
    /// Leave this for the owner as a todo in the project.
    Owner(String),
}

#[derive(Debug, Clone, Serialize)]
pub struct Finding {
    pub project: Option<String>,
    pub label: String,
    /// `ok`, `idle`, `orphaned` or `stuck`.
    pub state: &'static str,
    pub note: String,
    pub plan: Plan,
    /// What was done about it (filled in by `execute`).
    pub done: Option<String>,
    /// The session's tmux pane and id (D88), so the report can open or close it by hand.
    #[serde(default)]
    pub pane: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    /// The close is the conservative one (Hot Swap's own finished session): the only kind the
    /// periodic declutter (D68) carries out by itself.
    #[serde(default)]
    pub auto: bool,
    /// The model the session runs (H7), for the report.
    #[serde(default)]
    pub model: Option<String>,
    /// `claude`, `codex`, `ollama` or `subq`.
    #[serde(default)]
    pub agent: Option<String>,
}

fn secs(updated: &Option<String>) -> Option<i64> {
    let u = updated.as_deref()?;
    crate::store::parse_utc(&format!("{}Z", u.get(..19)?))
}

/// Started by Hot Swap: its runs are named `Hot Swap: D82 name or rename the terminal` (Claude,
/// D82) or open with `[Hot Swap]` (Codex, which retitles the thread later: H9).
fn ours(s: &Session) -> bool {
    [&s.name, &s.opening].into_iter().flatten().any(|n| {
        let n = n.trim_start().to_lowercase();
        n.starts_with("hot swap") || n.starts_with("[hot swap]")
    })
}

fn name(s: &Session) -> String {
    s.name.clone().unwrap_or_else(|| s.id.clone())
}

/// `paused`: session ids the limit guard holds, with the reset each waits for. `now`: unix seconds.
pub fn assess(sessions: &[Session], runs: &[RunView], paused: &[(String, i64)], now: i64) -> Vec<Finding> {
    let mut out = Vec::new();
    let find = |s: &Session, state, note: &str, plan| Finding {
        project: s.working_in.clone().or(s.project.clone()),
        label: name(s),
        state,
        note: note.into(),
        plan,
        done: None,
        pane: s.pane.as_ref().map(|p| p.id.clone()),
        session_id: Some(s.session_id.clone()),
        auto: false,
        model: s.model.clone(),
        agent: Some(s.agent.to_string()),
    };
    for s in sessions {
        let idle_for = secs(&s.updated).map(|t| now - t);
        let pane = s.pane.as_ref().map(|p| p.id.clone());
        let in_review = pane.is_some() && runs.iter().any(|r| r.finished && r.pane == pane);
        let open_run = pane.is_some() && runs.iter().any(|r| !r.finished && r.pane == pane);
        let f = if paused.iter().any(|(id, _)| id == &s.session_id) {
            find(s, "ok", "paused for the usage limit; resumes after the reset", Plan::None)
        } else if matches!(s.status.as_str(), "parked" | "stale") {
            let why = format!("Session {} has no process left ({}). Resume or close it.", name(s), s.status);
            find(s, "orphaned", "no process left", Plan::Owner(why))
        } else if s.subagents.is_running() && matches!(s.status.as_str(), "idle" | "busy") {
            // D103: the main agent is quiet because its subagents are working, not because it stopped.
            find(s, "ok", &format!("waiting on {} running subagent(s)", s.subagents.running), Plan::None)
        } else if s.status == "idle" && s.subagents.idle > 0 && idle_for.is_some_and(|t| t > IDLE) {
            let why = format!("Session {} is idle waiting on {} subagent(s) that stopped writing. Look at its pane.", name(s), s.subagents.idle);
            find(s, "stuck", "waiting on stalled subagents", Plan::Owner(why))
        } else if let (Some(p), true) = (&pane, s.status == "idle" && s.kind == "interactive" && s.needs.is_none() && ours(s) && !open_run
            && idle_for.is_some_and(|t| t > if in_review { REVIEW_HOLD } else { FINISHED }) && !s.messages.iter().any(|m| m.delivered_at.is_none())) {
            // Ahead of the 2 h rule, which only a button press carries out (J17): the periodic pass
            // can miss the first two hours (server down, someone looking at the pane).
            Finding { auto: true, ..find(s, "idle", "finished: handed off and idle, closing its pane", Plan::Close(p.clone())) }
        } else if let (Some(p), true) = (&pane, idle_for.is_some_and(|t| t > EXCESS) && !s.messages.iter().any(|m| m.delivered_at.is_none())
            && (!open_run || s.status != "idle") && matches!(s.status.as_str(), "idle" | "busy" | "blocked") && s.kind == "interactive") {
            let hrs = idle_for.unwrap_or(0) / 3600;
            find(s, "stuck", &format!("{} for {hrs} h with no progress: closing its pane", s.status), Plan::Close(p.clone()))
        } else if s.status == "blocked" || s.needs.is_some() {
            let why = format!("Session {} is waiting for you ({}). Hot Swap never answers prompts.", name(s), s.needs.as_deref().unwrap_or("a prompt"));
            find(s, "stuck", "waiting on a prompt it can't answer", Plan::Owner(why))
        } else if s.status == "busy" && idle_for.is_some_and(|t| t > STUCK) {
            let why = format!("Session {} says busy but has made no progress for {} min. Look at its pane.", name(s), idle_for.unwrap_or(0) / 60);
            find(s, "stuck", "busy with no progress for a long time", Plan::Owner(why))
        } else if ours(s) && pane.is_some() && s.status == "idle" && s.kind == "interactive" && !open_run && idle_for.is_some_and(|t| t > IDLE) {
            // Held for a send-back: say so, and that a start at the agent limit takes its place.
            find(s, "idle", "handed off, held for your review (closes after an hour, or sooner when a start needs its place)", Plan::None)
        } else if s.status == "idle" && s.kind == "interactive" && idle_for.is_some_and(|t| t > IDLE) {
            let plan = match (&pane, open_run) {
                (Some(p), true) => Plan::Nudge(p.clone()),
                _ => Plan::None,
            };
            find(s, "idle", if plan == Plan::None { "idle (no unfinished card, left alone)" } else { "idle with unfinished work" }, plan)
        } else {
            find(s, "ok", &s.status, Plan::None)
        };
        out.push(f);
    }
    for r in runs.iter().filter(|r| !r.finished && now - r.started > COLD) {
        let Some(p) = &r.pane else { continue };
        if sessions.iter().any(|s| s.pane.as_ref().is_some_and(|x| &x.id == p)) {
            continue;
        }
        // The same run may have moved to another pane: a live session in this project, started with it.
        let moved = sessions.iter().find(|s| {
            let near = s.started_at.is_some_and(|ms| (ms / 1000 - r.started).abs() < 60);
            let free = s.pane.as_ref().filter(|x| !runs.iter().any(|o| o.pane.as_ref() == Some(&x.id)));
            near && s.project.as_deref() == Some(&r.project) && free.is_some()
        });
        if moved.is_some_and(|s| paused.iter().any(|(id, _)| id == &s.session_id)) {
            continue;
        }
        let (note, plan) = match moved.and_then(|s| s.pane.as_ref().map(|p| p.id.clone())) {
            Some(m) => ("its pane is gone; the session is in another".into(), Plan::Resync(m)),
            None => {
                let why = format!("{}: the run's pane {p} is gone and no live session matches. Restart it or close the card.", r.label);
                ("running per the card, but no live pane or session".into(), Plan::Owner(why))
            }
        };
        out.push(Finding { project: Some(r.project.clone()), label: r.label.clone(), state: "orphaned", note, plan, done: None, pane: r.pane.clone(), session_id: None, auto: false, model: None, agent: None });
    }
    out
}

/// A start that finds its project at the agent limit (H9): close up to `need` of Hot Swap's own
/// sessions there whose card is handed off and that are idle, longest idle first, skipping the
/// review hold. Never one with an open card, a waiting message, running subagents or someone
/// looking at it, or a session waiting for a usage reset. Returns how many were closed.
pub fn make_room(data: &Path, sessions: &[Session], runs: &[RunView], project: &str, need: usize, now: i64) -> usize {
    spare(sessions, runs, project, now).iter()
        .filter(|(pane, id)| !crate::limits::is_paused(data, id) && close_pane(pane).is_ok())
        .take(need).count()
}

/// The panes [`make_room`] may close, longest idle first.
fn spare<'a>(sessions: &'a [Session], runs: &[RunView], project: &str, now: i64) -> Vec<(String, &'a str)> {
    let mut spare: Vec<_> = sessions.iter().filter_map(|s| {
        let p = s.pane.as_ref()?.id.clone();
        let idle_for = now - secs(&s.updated)?;
        let here = s.working_in.as_deref().or(s.project.as_deref()) == Some(project);
        let open = runs.iter().any(|r| !r.finished && r.pane.as_ref() == Some(&p));
        (here && ours(s) && s.status == "idle" && s.kind == "interactive" && idle_for > SETTLE && !open
            && !s.subagents.is_running() && !s.messages.iter().any(|m| m.delivered_at.is_none()))
            .then_some((idle_for, p, s.session_id.as_str()))
    }).collect();
    spare.sort_by_key(|(t, _, _)| std::cmp::Reverse(*t));
    spare.into_iter().map(|(_, p, id)| (p, id)).collect()
}

/// The cards with a run, as the checks need them (shared by the button and the periodic pass).
pub fn runs_of(store: &crate::store::Store) -> Vec<RunView> {
    let history = store.history();
    store.state.active.iter().chain(&store.state.also).filter_map(|a| {
        let run = a.run.as_ref()?;
        let (name, _) = store.by_id(&a.project_id)?;
        let since = run.sent_back_at.as_ref().unwrap_or(&run.started_at);
        let finished = history.iter().rev().any(|h| h.actor != "me" && h.project_id == a.project_id && h.item_id == a.item_id && &h.at >= since);
        Some(RunView { project: name.clone(), label: a.label.clone(), pane: run.pane.clone(), started: crate::store::parse_utc(&run.started_at)?, finished })
    }).collect()
}

// ---------- the periodic declutter (D68) ----------

/// Off by default: `<data>/declutter.json`, `{"enabled": true}`.
pub fn auto_enabled(data: &Path) -> bool {
    std::fs::read_to_string(data.join("declutter.json")).ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .is_some_and(|v| v["enabled"].as_bool() == Some(true))
}

pub fn set_auto(data: &Path, enabled: bool) -> std::io::Result<()> {
    std::fs::write(data.join("declutter.json"), serde_json::json!({ "enabled": enabled }).to_string())
}

/// Recover idle runs and close only eligible finished sessions.
/// Returns how many it closed.
pub fn declutter(data: &Path, root: &Path) -> usize {
    if !auto_enabled(data) {
        return 0;
    }
    let Ok(store) = crate::store::Store::open(data) else { return 0 };
    let now = crate::store::parse_utc(&crate::store::now_utc()).unwrap_or_default();
    let paused: Vec<(String, i64)> = crate::limits::list_paused(data).into_iter().map(|p| (p.session_id, p.until)).collect();
    let sessions = crate::sessions::list(root, 100);
    if let Err(e) = crate::recovery::check(&store, &sessions, now, None) {
        eprintln!("Idle recovery: {e}");
    }
    let queued: Vec<&str> = store.state.queue.iter().map(|q| q.project_id.as_str()).collect();
    let mut closed = 0;
    for f in assess(&sessions, &runs_of(&store), &paused, now).iter().filter(|f| f.auto && matches!(f.plan, Plan::Close(_)))
        .filter(|f| !kept_warm(f, &sessions, &store.state.launches, &queued, now)) {
        if execute(data, root, f).is_some_and(|r| r == "pane closed") {
            closed += 1;
        }
    }
    closed
}

/// H10: a finished session that could take its project's next queued task (Hot Swap launched it
/// there, its context has room) stays up to the review hold, so the scheduler can hand it the task
/// warm instead of starting cold. A start at the agent limit can still take its place ([`make_room`]).
/// `queued`: the project ids with queued tasks.
fn kept_warm(f: &Finding, sessions: &[Session], launches: &[crate::warm::Launch], queued: &[&str], now: i64) -> bool {
    sessions.iter().find(|s| Some(&s.session_id) == f.session_id.as_ref()).is_some_and(|s| {
        crate::warm::launch_of(s, launches).is_some_and(|l| queued.contains(&l.project_id.as_str()))
            && crate::warm::fits(s) && secs(&s.updated).is_some_and(|t| now - t < REVIEW_HOLD)
    })
}

/// A thread that runs [`declutter`] every minute while the app is up.
pub fn spawn_declutter(data: std::path::PathBuf, root: std::path::PathBuf) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(60));
        loop {
            declutter(&data, &root);
            std::thread::sleep(std::time::Duration::from_secs(60));
        }
    });
}

/// Carry out a finding's plan except `Resync` (that edits the console state: the caller does it).
/// Returns what happened.
pub fn execute(data: &Path, root: &Path, f: &Finding) -> Option<String> {
    if f.session_id.as_deref().is_some_and(|id| crate::limits::is_paused(data, id)) {
        return None;
    }
    match &f.plan {
        Plan::Nudge(pane) => {
            let store = crate::store::Store::open(data).ok()?;
            let sessions = crate::sessions::list(root, 100);
            let now = crate::store::parse_utc(&crate::store::now_utc())?;
            Some(match crate::recovery::check(&store, &sessions, now, Some(pane)) {
                Ok(notes) => notes.into_iter().next().unwrap_or_else(|| "Skipped: no verified idle target or still cooling down".into()),
                Err(e) => format!("nudge failed: {e}"),
            })
        }
        Plan::Owner(text) => {
            let project = f.project.as_deref()?;
            let records = crate::records::read(&root.join(project));
            let words = ["add".to_string(), format!("Unstick: {text}")];
            Some(match crate::owner::command(data, project, &records, &words, None, None, None) {
                Ok(m) => m,
                Err(e) => format!("couldn't add a todo: {e}"),
            })
        }
        Plan::Close(pane) => Some(match close_pane(pane) {
            Ok(()) => "pane closed".to_string(),
            Err(e) => format!("not closed: {e}"),
        }),
        _ => None,
    }
}

/// Whether the pane is the one showing in an attached tmux client. Err: no such pane.
fn watched(pane: &str) -> Result<bool, String> {
    let out = std::process::Command::new("tmux").args(["list-panes", "-a", "-F", "#{pane_id} #{&&:#{session_attached},#{&&:#{window_active},#{pane_active}}}"]).output().map_err(|e| e.to_string())?;
    let listing = String::from_utf8_lossy(&out.stdout);
    let Some(line) = listing.lines().find(|l| l.split(' ').next() == Some(pane)) else { return Err("pane already gone".into()) };
    Ok(line.ends_with(" 1"))
}

/// H10: someone may be typing in it (or tmux can't say): don't type a task into it.
pub fn pane_watched(pane: &str) -> bool {
    watched(pane).unwrap_or(true)
}

/// Close one tmux pane by its id, unless someone is looking at it. `kill-pane -t %N` ends the
/// processes in that pane only; nothing is signalled by name or by process group.
fn close_pane(pane: &str) -> Result<(), String> {
    if !pane.starts_with('%') || !pane[1..].chars().all(|c| c.is_ascii_digit()) {
        return Err(format!("{pane} is not a pane id"));
    }
    if watched(pane)? {
        return Err("someone is looking at it".into());
    }
    let k = std::process::Command::new("tmux").args(["kill-pane", "-t", pane]).output().map_err(|e| e.to_string())?;
    if k.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&k.stderr).trim().to_string()) }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Pane;

    fn session(id: &str, status: &str, pane: Option<&str>, updated: &str) -> Session {
        Session {
            codex_standalone: false,
            agent: "claude", ollama: false, model_provider: None, id: id.into(), session_id: format!("sid-{id}"), kind: "interactive".into(), name: None,
            status: status.into(), cwd: "/x".into(), project: Some("p".into()), working_in: None, touched: vec![],
            started_at: Some(1_000_000), pid: None,
            pane: pane.map(|i| Pane { id: i.into(), target: "h:1.1".into(), label: "1.1".into() }),
            updated: Some(updated.into()), needs: None, suggested_reply: None, feed: vec![], messages: vec![], subagents: Default::default(), model: Some("claude-opus-5-5".into()), opening: None, context: None, context_window: None, warm: None,
        }
    }

    #[test]
    fn finding_names_agent_and_model() {
        let now = crate::store::parse_utc("2026-01-01T12:00:00Z").unwrap();
        let f = assess(&[session("a", "busy", Some("%1"), "2026-01-01T11:59:00Z")], &[], &[], now);
        assert_eq!((f[0].agent.as_deref(), f[0].model.as_deref()), (Some("claude"), Some("claude-opus-5-5")));
    }

    #[test]
    fn long_and_short_pauses_are_left_alone() {
        let now = crate::store::parse_utc("2026-01-01T12:00:00Z").unwrap();
        let mut s = session("e", "idle", Some("%5"), "2026-01-01T08:00:00Z");
        s.name = Some("Hot Swap: p".into());
        for until in [now - 60, now + 3600, now + 2 * 24 * 3600] {
            let f = assess(std::slice::from_ref(&s), &[], &[("sid-e".into(), until)], now);
            assert_eq!((f[0].state, &f[0].plan, f[0].auto), ("ok", &Plan::None, false));
        }
    }

    #[test]
    fn cleanup_rechecks_pauses_recorded_since_the_scan() {
        let now = crate::store::parse_utc("2026-01-01T12:00:00Z").unwrap();
        let mut s = session("e", "idle", Some("%5"), "2026-01-01T08:00:00Z");
        s.name = Some("Hot Swap: p".into());
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let record = dir.join("limit-paused/sid-e.json");
        let findings = assess(std::slice::from_ref(&s), &[], &[], now);
        assert!(matches!(findings[0].plan, Plan::Close(_)));
        std::fs::create_dir_all(record.parent().unwrap()).unwrap();
        std::fs::write(&record, "{}").unwrap();
        assert_eq!(execute(&dir, &dir, &findings[0]), None);
        assert_eq!(make_room(&dir, &[s], &[], "p", 1, now), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn classifies_and_plans_safe_repairs_only() {
        let now = crate::store::parse_utc("2026-01-01T12:00:00Z").unwrap();
        let old = "2026-01-01T11:00:00.123Z";
        let fresh = "2026-01-01T11:59:00Z";
        let run = |pane: &str, finished| RunView { project: "p".into(), label: "A1".into(), pane: Some(pane.into()), started: now - 3600, finished };
        let sessions = [
            session("a", "idle", Some("%1"), old),
            session("b", "idle", Some("%2"), old),
            session("c", "busy", Some("%3"), old),
            session("d", "blocked", Some("%4"), fresh),
            session("e", "idle", Some("%5"), old),
            session("f", "busy", Some("%6"), fresh),
        ];
        let runs = [run("%1", false), run("%2", true), run("%9", false)];
        let f = assess(&sessions, &runs, &[("sid-e".into(), now + 600)], now);
        let got: Vec<_> = f.iter().map(|f| (f.state, matches!(f.plan, Plan::None))).collect();
        assert_eq!(f[0].plan, Plan::Nudge("%1".into()));
        assert_eq!(got[1], ("idle", true)); // card finished: left alone
        assert_eq!((got[2].0, got[3].0), ("stuck", "stuck"));
        assert_eq!(got[4], ("ok", true)); // paused by the limit guard: never nudged
        assert_eq!(got[5], ("ok", true));
        // %9 has no session: orphaned, reported to the owner, nothing killed or guessed
        assert_eq!(f[6].state, "orphaned");
        assert!(matches!(f[6].plan, Plan::Owner(_)));
        assert_eq!(f.len(), 7);
        // Hours of nothing: the pane is closed, unless a run on it is still open and the session is idle.
        let day = "2026-01-01T08:00:00Z";
        let f = assess(&[session("g", "busy", Some("%7"), day), session("h", "idle", Some("%8"), day), session("i", "idle", Some("%1"), day)], &[run("%1", false)], &[], now);
        assert_eq!(f[0].plan, Plan::Close("%7".into()));
        assert!(!f[0].auto && !f[1].auto); // the 2 h closes stay a button press
        assert_eq!(f[1].plan, Plan::Close("%8".into()));
        assert_ne!(f[2].plan, Plan::Close("%1".into())); // idle with an unfinished card: nudged, not closed
        assert!(close_pane("%1; rm").is_err());
        // Hot Swap's own finished sessions go after 10 minutes; a user's own, or one with an open card, stay.
        let soon = "2026-01-01T11:40:00Z";
        let mut mine = session("m", "idle", Some("%20"), soon);
        mine.name = Some("Hot Swap: p".into());
        let mut codex = session("n", "idle", Some("%21"), soon);
        codex.name = Some("[Hot Swap] D5 do a thing".into());
        let theirs = session("o", "idle", Some("%22"), soon);
        let mut open = session("q", "idle", Some("%23"), soon);
        open.name = Some("Hot Swap: p".into());
        let mut recent = session("r", "idle", Some("%24"), "2026-01-01T11:55:00Z");
        recent.name = Some("Hot Swap: p".into());
        let f = assess(&[mine, codex, theirs, open, recent], &[run("%23", false)], &[], now);
        assert_eq!((&f[0].plan, &f[1].plan), (&Plan::Close("%20".into()), &Plan::Close("%21".into())));
        assert_eq!(f[2].plan, Plan::None);
        assert_eq!(f[3].plan, Plan::Nudge("%23".into())); // its card is unfinished: nudged, never closed
        assert_eq!(f[4].plan, Plan::None);
        assert!(f[0].auto && f[1].auto); // only these closes are done by the periodic pass
        // The periodic pass still closes one it missed for hours (J17).
        let mut missed = session("t", "idle", Some("%26"), day);
        missed.name = Some("[Hot Swap] D5 do a thing".into());
        let f = assess(&[missed], &[], &[], now);
        assert_eq!((&f[0].plan, f[0].auto), (&Plan::Close("%26".into()), true));
        // Waiting in Review: held for an hour before it is closed.
        let mut held = session("s", "idle", Some("%25"), soon);
        held.name = Some("Hot Swap: p".into());
        assert_eq!(assess(&[held], &[run("%25", true)], &[], now)[0].plan, Plan::None);
    }

    #[test]
    fn codex_retitled_run_is_still_ours_and_makes_room() {
        let now = crate::store::parse_utc("2026-01-01T12:00:00Z").unwrap();
        let mut cx = session("c", "idle", Some("%30"), "2026-01-01T11:40:00Z");
        cx.agent = "codex";
        cx.name = Some("Consolidate D112 service status bars".into());
        cx.opening = Some("[Hot Swap] D112 status bars".into());
        let f = assess(&[cx.clone()], &[], &[], now);
        assert_eq!((&f[0].plan, f[0].auto), (&Plan::Close("%30".into()), true));
        // Held for review: not closed by the pass, but a start at the limit may take its place.
        let review = RunView { project: "p".into(), label: "D112".into(), pane: Some("%30".into()), started: now - 7200, finished: true };
        let f = assess(&[cx.clone()], &[review.clone()], &[], now);
        assert_eq!(f[0].plan, Plan::None);
        assert!(f[0].note.contains("review"));
        let mut fresh = cx.clone();
        fresh.pane = Some(Pane { id: "%31".into(), target: "h:2.1".into(), label: "2.1".into() });
        fresh.updated = Some("2026-01-01T11:59:30Z".into()); // just went idle: may still be writing
        let mut theirs = cx.clone();
        theirs.pane = Some(Pane { id: "%32".into(), target: "h:3.1".into(), label: "3.1".into() });
        theirs.name = Some("my own codex".into());
        theirs.opening = Some("look at this".into());
        let mut open = cx.clone();
        open.pane = Some(Pane { id: "%33".into(), target: "h:4.1".into(), label: "4.1".into() });
        let mut older = cx.clone();
        older.pane = Some(Pane { id: "%34".into(), target: "h:5.1".into(), label: "5.1".into() });
        older.updated = Some("2026-01-01T10:00:00Z".into());
        let mut elsewhere = older.clone();
        elsewhere.project = Some("q".into());
        let runs = [review, RunView { project: "p".into(), label: "D9".into(), pane: Some("%33".into()), started: now - 600, finished: false }];
        assert_eq!(spare(&[cx, fresh, theirs, open, older, elsewhere], &runs, "p", now), [("%34".into(), "sid-c"), ("%30".into(), "sid-c")]);
    }

    #[test]
    fn queued_project_keeps_a_small_finished_session() {
        let now = crate::store::parse_utc("2026-01-01T12:00:00Z").unwrap();
        let mut s = session("w", "idle", Some("%40"), "2026-01-01T11:40:00Z");
        s.name = Some("Hot Swap: p".into());
        s.context = Some(10_000);
        let f = &assess(&[s.clone()], &[], &[], now)[0];
        let l = [crate::warm::Launch { pane: "%40".into(), project_id: "id-p".into(), agent: "claude".into(), mode: "auto".into(), model: None, started: 1000 }];
        assert!(f.auto && kept_warm(f, &[s.clone()], &l, &["id-p"], now));
        assert!(!kept_warm(f, &[s.clone()], &l, &["id-q"], now));
        assert!(!kept_warm(f, &[s.clone()], &[], &["id-p"], now)); // no launch record: can't be reused
        s.context = Some(crate::warm::BUDGET);
        assert!(!kept_warm(f, &[s.clone()], &l, &["id-p"], now)); // too full to be worth keeping
        s.context = None;
        s.updated = Some("2026-01-01T10:30:00Z".into());
        assert!(!kept_warm(f, &[s], &l, &["id-p"], now)); // past the review hold
    }

    #[test]
    fn running_subagents_mean_not_idle_and_stalled_ones_are_stuck() {
        let mut s = session("a", "idle", Some("%1"), "2026-01-01T00:00:00Z");
        s.subagents.running = 1;
        let now = secs(&s.updated).unwrap() + 3 * 3600;
        let f = assess(&[s.clone()], &[], &[], now);
        assert_eq!(f[0].state, "ok");
        s.subagents = crate::sessions::Subagents { running: 0, idle: 2, finished: 0 };
        let f = assess(&[s], &[], &[], now);
        assert_eq!(f[0].state, "stuck");
    }
}
