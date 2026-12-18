//! D63: look over the open agent sessions and say which are fine, idle, orphaned or stuck.
//! The checks are plain code, no agent run. Repairs are the safe ones only: nudge an idle
//! session whose card is still unfinished, re-point a run record at its live pane. Never kills,
//! never answers a prompt, never commits. Everything else becomes an owner todo.
use crate::sessions::Session;
use serde::Serialize;
use std::path::Path;

/// An idle session with unfinished work is nudged after this long.
const IDLE: i64 = 15 * 60;
/// A "busy" session whose transcript hasn't moved for this long is probably stuck.
const STUCK: i64 = 45 * 60;
/// A run younger than this may not have registered its session yet.
const COLD: i64 = 120;
const NUDGE: &str = "Hot Swap noticed you've been idle. If your task isn't finished, continue it; if it is, post your handoff.";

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
}

fn secs(updated: &Option<String>) -> Option<i64> {
    let u = updated.as_deref()?;
    crate::store::parse_utc(&format!("{}Z", u.get(..19)?))
}

fn name(s: &Session) -> String {
    s.name.clone().unwrap_or_else(|| s.id.clone())
}

/// `paused`: session ids the limit guard holds. `now`: unix seconds.
pub fn assess(sessions: &[Session], runs: &[RunView], paused: &[String], now: i64) -> Vec<Finding> {
    let mut out = Vec::new();
    let find = |s: &Session, state, note: &str, plan| Finding {
        project: s.working_in.clone().or(s.project.clone()),
        label: name(s),
        state,
        note: note.into(),
        plan,
        done: None,
    };
    for s in sessions {
        let idle_for = secs(&s.updated).map(|t| now - t);
        let pane = s.pane.as_ref().map(|p| p.id.clone());
        let open_run = pane.is_some() && runs.iter().any(|r| !r.finished && r.pane == pane);
        let f = if paused.contains(&s.session_id) {
            find(s, "ok", "paused for the usage limit; resumes after the reset", Plan::None)
        } else if matches!(s.status.as_str(), "parked" | "stale") {
            let why = format!("Session {} has no process left ({}). Resume or close it.", name(s), s.status);
            find(s, "orphaned", "no process left", Plan::Owner(why))
        } else if s.status == "blocked" || s.needs.is_some() {
            let why = format!("Session {} is waiting for you ({}). Hot Swap never answers prompts.", name(s), s.needs.as_deref().unwrap_or("a prompt"));
            find(s, "stuck", "waiting on a prompt it can't answer", Plan::Owner(why))
        } else if s.status == "busy" && idle_for.is_some_and(|t| t > STUCK) {
            let why = format!("Session {} says busy but has made no progress for {} min. Look at its pane.", name(s), idle_for.unwrap_or(0) / 60);
            find(s, "stuck", "busy with no progress for a long time", Plan::Owner(why))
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
        let moved = sessions.iter().find_map(|s| {
            let near = s.started_at.is_some_and(|ms| (ms / 1000 - r.started).abs() < 60);
            let free = s.pane.as_ref().filter(|x| !runs.iter().any(|o| o.pane.as_ref() == Some(&x.id)));
            (near && s.project.as_deref() == Some(&r.project)).then_some(free?.id.clone())
        });
        let (note, plan) = match moved {
            Some(m) => ("its pane is gone; the session is in another".into(), Plan::Resync(m)),
            None => {
                let why = format!("{}: the run's pane {p} is gone and no live session matches. Restart it or close the card.", r.label);
                ("running per the card, but no live pane or session".into(), Plan::Owner(why))
            }
        };
        out.push(Finding { project: Some(r.project.clone()), label: r.label.clone(), state: "orphaned", note, plan, done: None });
    }
    out
}

/// Carry out a finding's plan except `Resync` (that edits the console state: the caller does it).
/// Returns what happened.
pub fn execute(data: &Path, root: &Path, f: &Finding) -> Option<String> {
    match &f.plan {
        Plan::Nudge(pane) => Some(match crate::sessions::type_into(pane, NUDGE) {
            Ok(()) => "nudged".to_string(),
            Err(e) => format!("nudge failed: {e}"),
        }),
        Plan::Owner(text) => {
            let project = f.project.as_deref()?;
            let records = crate::records::read(&root.join(project));
            let words = ["add".to_string(), format!("Unstick: {text}")];
            Some(match crate::owner::command(data, project, &records, &words, None, None, None) {
                Ok(m) => m,
                Err(e) => format!("couldn't add a todo: {e}"),
            })
        }
        _ => None,
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Pane;

    fn session(id: &str, status: &str, pane: Option<&str>, updated: &str) -> Session {
        Session {
            agent: "claude", id: id.into(), session_id: format!("sid-{id}"), kind: "interactive".into(), name: None,
            status: status.into(), cwd: "/x".into(), project: Some("p".into()), working_in: None, touched: vec![],
            started_at: Some(1_000_000), pid: None,
            pane: pane.map(|i| Pane { id: i.into(), target: "h:1.1".into(), label: "1.1".into() }),
            updated: Some(updated.into()), needs: None, suggested_reply: None, feed: vec![], messages: vec![],
        }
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
        let f = assess(&sessions, &runs, &["sid-e".into()], now);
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
    }
}
