//! H10: give a project's next queued task to one of its finished Hot Swap sessions instead of
//! starting a cold one. The session keeps what it read of the project (fewer tokens spent
//! re-exploring, and its prompt cache may still be warm), so it is reused only when it was
//! launched with exactly the agent, permissions and model the task was routed to, and only while
//! its context is small enough that carrying it costs less than starting over.
use crate::sessions::Session;
use serde::{Deserialize, Serialize};

/// What a session was launched with, recorded at a cold start (the session itself can't say its
/// permission mode, and it names its model differently from the picker).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Launch {
    pub pane: String,
    pub project_id: String,
    /// `claude`, `codex`, `ollama` or `subq` (the agent key, not the harness).
    pub agent: String,
    pub mode: String,
    /// None = the agent's own default.
    pub model: Option<String>,
    /// Unix seconds when Hot Swap started it.
    pub started: i64,
}

/// Tokens of context past which a fresh session is the better deal: every turn of a reused
/// session re-reads its whole context, and long contexts do worse work. J2: 100k made every
/// later turn re-read a whole earlier task, so past ~30k a cold start is the cheaper one.
pub const BUDGET: u64 = 30_000;
/// ...and never more than this share of a window the log reports (Codex).
const WINDOW_SHARE: f64 = 0.4;
/// A session idle for less than this may be between the handoff and its last words.
const SETTLE: i64 = 20;
/// Launch records kept (the oldest go first; dead panes are dropped as they're found).
const KEEP: usize = 64;

/// Remember a cold start's launch, replacing any older record for its pane (tmux reuses ids).
/// Only cold starts call this: a session that takes another task keeps its launch record.
pub fn record(list: &mut Vec<Launch>, launch: Launch) {
    list.retain(|l| l.pane != launch.pane);
    list.push(launch);
    let extra = list.len().saturating_sub(KEEP);
    list.drain(..extra);
}

/// Idle longer than this, a session is near the close-out (the review hold, `unstick`): taking it
/// could race the pass that closes it.
const MAX_IDLE: i64 = 50 * 60;

fn same(s: &Session, l: &Launch) -> bool {
    s.pane.as_ref().is_some_and(|p| p.id == l.pane) && s.started_at.is_some_and(|ms| (ms / 1000 - l.started).abs() < 60)
}

/// Idle at its prompt with nothing in flight: the only state a task may be typed into.
pub fn ready(s: &Session) -> bool {
    s.kind == "interactive" && s.status == "idle" && s.pane.is_some() && s.needs.is_none()
        && !s.subagents.is_running() && s.subagents.idle == 0
}

/// Its context leaves room for another task. Unknown (no usage logged) doesn't fit: J2, an
/// unmeasured session can't be shown to be cheaper to carry than a fresh one.
pub fn fits(s: &Session) -> bool {
    let cap = s.context_window.map_or(BUDGET, |w| BUDGET.min((w as f64 * WINDOW_SHARE) as u64));
    s.context.is_some_and(|c| c < cap)
}

/// What the routed task wants.
pub struct Want<'a> {
    pub project_id: &'a str,
    /// The project's folder name, as sessions report it.
    pub project: &'a str,
    pub agent: &'a str,
    pub harness: &'a str,
    pub mode: &'a str,
    pub model: Option<&'a str>,
}

/// The record of the session launched in `s`'s pane, if it is still that session.
pub fn launch_of<'a>(s: &Session, launches: &'a [Launch]) -> Option<&'a Launch> {
    launches.iter().find(|l| same(s, l))
}

/// Free to take a task: idle and settled, its card handed off (`open`: panes of runs not yet
/// handed off), nothing waiting to be delivered, not held by the limit guard (`paused`), its
/// context under budget.
pub fn eligible(s: &Session, open: &[String], paused: &[String], now: i64) -> bool {
    let Some(pane) = s.pane.as_ref().map(|p| &p.id) else { return false };
    let settled = s.updated.as_deref().and_then(|u| crate::store::parse_utc(&format!("{}Z", u.get(..19)?)))
        .is_some_and(|t| (SETTLE..MAX_IDLE).contains(&(now - t)));
    ready(s) && settled && fits(s) && !open.contains(pane) && !paused.contains(&s.session_id)
        && !s.messages.iter().any(|m| m.delivered_at.is_none())
}

/// The session to give the task to, if any: [`eligible`], launched by Hot Swap in this project
/// with the same configuration. One whose card waits in review (`held`, kept for a send-back)
/// only when no other fits; then the smallest context, then the most recently active (likelier
/// prompt-cache hit).
pub fn pick<'a>(sessions: &'a [Session], launches: &[Launch], want: &Want, open: &[String], held: &[String], paused: &[String], now: i64) -> Option<&'a Session> {
    sessions.iter().filter(|s| {
        eligible(s, open, paused, now) && s.agent == want.harness
            && (!matches!(want.agent, "subq" | "codex") || s.provider() == want.agent)
            && s.project.as_deref() == Some(want.project) && s.working_in.as_deref().is_none_or(|n| n == want.project)
            && launch_of(s, launches).is_some_and(|l| l.project_id == want.project_id && l.agent == want.agent
                && l.mode == want.mode && l.model.as_deref() == want.model)
    }).min_by_key(|s| (s.pane.as_ref().is_some_and(|p| held.contains(&p.id)), s.context.unwrap_or(0), std::cmp::Reverse(s.updated.clone())))
}

/// The opening of a task typed into a reused session: the earlier one is closed, and what it
/// remembers of files may be stale.
pub const PREFACE: &str = "Your previous Hot Swap task is finished and handed off; this is a new one. \
Files may have changed since you read them: re-read before editing.\n\n";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Pane;

    fn session(pane: &str, started: i64, context: Option<u64>) -> Session {
        Session {
            codex_standalone: false,
            agent: "claude", ollama: false, model_provider: None, id: pane.into(), session_id: format!("sid{pane}"), kind: "interactive".into(),
            name: Some("Hot Swap: p".into()), status: "idle".into(), cwd: "/x".into(), project: Some("p".into()), working_in: None,
            touched: vec![], started_at: Some(started * 1000), pid: None,
            pane: Some(Pane { id: pane.into(), target: "h:1.1".into(), label: "1.1".into() }),
            updated: Some("2026-01-01T11:59:00.000Z".into()), needs: None, suggested_reply: None, feed: vec![], messages: vec![],
            subagents: Default::default(), model: None, opening: None, context, context_window: None, warm: None,
        }
    }

    fn launch(pane: &str, started: i64, model: Option<&str>) -> Launch {
        Launch { pane: pane.into(), project_id: "id-p".into(), agent: "claude".into(), mode: "auto".into(), model: model.map(Into::into), started }
    }

    #[test]
    fn picks_only_a_matching_settled_session_under_budget() {
        let now = crate::store::parse_utc("2026-01-01T12:00:00Z").unwrap();
        let t = now - 3600;
        let want = Want { project_id: "id-p", project: "p", agent: "claude", harness: "claude", mode: "auto", model: Some("sonnet") };
        let launches = [launch("%1", t, Some("sonnet")), launch("%2", t, Some("opus")), launch("%3", t, Some("sonnet")), launch("%4", t, Some("sonnet"))];
        let mut busy = session("%4", t, Some(10));
        busy.status = "busy".into();
        let sessions = [session("%1", t, Some(25_000)), session("%2", t, Some(1)), session("%3", t, Some(20_000)), busy];
        // %2 runs another model, %4 is working: %3 has the smaller context.
        assert_eq!(pick(&sessions, &launches, &want, &[], &[], &[], now).unwrap().pane.as_ref().unwrap().id, "%3");
        // An open card on %3, or %3 paused by the limit guard, leaves %1.
        assert_eq!(pick(&sessions, &launches, &want, &["%3".into()], &[], &[], now).unwrap().pane.as_ref().unwrap().id, "%1");
        assert_eq!(pick(&sessions, &launches, &want, &[], &[], &["sid%3".into()], now).unwrap().pane.as_ref().unwrap().id, "%1");
        // In review (kept for a send-back): only when nothing else fits.
        assert_eq!(pick(&sessions, &launches, &want, &[], &["%3".into()], &[], now).unwrap().pane.as_ref().unwrap().id, "%1");
        assert_eq!(pick(&sessions, &launches, &want, &["%1".into()], &["%3".into()], &[], now).unwrap().pane.as_ref().unwrap().id, "%3");
        // Idle near the close-out: left to it.
        let mut old = session("%1", t, Some(5));
        old.updated = Some("2026-01-01T11:00:00Z".into());
        assert!(pick(&[old], &launches, &want, &[], &[], &[], now).is_none());
        // Over budget, or a session that isn't the one launched there (pane reused): nothing.
        let big = [session("%1", t, Some(BUDGET))];
        assert!(pick(&big, &launches, &want, &[], &[], &[], now).is_none());
        let other = [session("%1", t + 600, Some(5))];
        assert!(pick(&other, &launches, &want, &[], &[], &[], now).is_none());
        // Default mode or another project don't match the launch.
        let w2 = Want { mode: "default", ..want };
        assert!(pick(&sessions, &launches, &w2, &[], &[], &[], now).is_none());
        let w3 = Want { project: "q", ..w2 };
        assert!(pick(&sessions, &launches, &w3, &[], &[], &[], now).is_none());
        // Just went idle: may still be writing.
        let mut fresh = session("%1", t, Some(5));
        fresh.updated = Some("2026-01-01T11:59:55Z".into());
        assert!(pick(&[fresh], &launches, &want, &[], &[], &[], now).is_none());
    }

    #[test]
    fn window_share_and_records() {
        let mut s = session("%1", 0, Some(25_000));
        assert!(fits(&s));
        s.context_window = Some(50_000);
        assert!(!fits(&s));
        assert!(!fits(&session("%1", 0, None)));
        let mut list = vec![launch("%1", 0, None)];
        record(&mut list, launch("%1", 50, Some("x")));
        assert_eq!(list, [launch("%1", 50, Some("x"))]);
        for i in 0..KEEP + 3 {
            record(&mut list, launch(&format!("%{}", i + 10), 0, None));
        }
        assert_eq!((list.len(), list[0].pane.as_str()), (KEEP, "%13"));
        assert_eq!(launch_of(&session("%20", 30, None), &list).map(|l| l.pane.as_str()), Some("%20"));
        assert!(launch_of(&session("%20", 300, None), &list).is_none()); // another session in that pane
    }
}
