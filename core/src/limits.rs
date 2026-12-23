//! Limit guard (D50): pause agents just before the plan's usage limit and resume them after the
//! reset, so a run or a queue is never cut off by the limit.
//!
//! - Pause: the Claude Code hook (`tools/inbox_hook.py`) stops a session after its next tool call
//!   once a usage window is at or past the threshold, and records it in
//!   `<data>/limit-paused/<session_id>.json`. A turn cut off by the limit itself (StopFailure,
//!   `rate_limit`) is recorded the same way.
//! - Resume: [`spawn_watchdog`] checks those records every 30 s and, once the reset has passed,
//!   types a resume prompt into each session's tmux pane. Claude Code's own wait
//!   (`autoContinueAtUsageLimit`) covers a hard hit while it stays open; a session it already
//!   continued (its transcript moved on) is left alone.
//! - The front end holds its queue while an agent's usage is past the threshold ([`status`]).
//!
//! Settings live in `<data>/limit-guard.json` (read by the hook too); none = on at 97%.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::usage::AllUsage;

/// How long after the reset a paused session is resumed: the status line's reading lags a little.
const GRACE: i64 = 60;
/// A session that hit the limit itself gets longer: Claude Code's own wait goes first.
const HIT_GRACE: i64 = 180;
/// A record whose session can't be found is kept this long past the reset, then dropped.
const KEEP: i64 = 2 * 3600;
const MAX_TRIES: u32 = 5;
const RESUME: &str = "The usage limit has reset. Continue the task you were working on when you were paused for the limit; don't redo work that is already done.";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Guard {
    pub enabled: bool,
    /// Pause at this much of a window used, 0–100.
    pub threshold: f64,
    /// "Resume now": no pausing until this time (unix seconds).
    pub resume_until: i64,
}

impl Default for Guard {
    fn default() -> Self {
        Guard { enabled: true, threshold: 97.0, resume_until: 0 }
    }
}

/// A session the guard paused (or that hit the limit), waiting for the reset.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Paused {
    pub session_id: String,
    #[serde(default)]
    pub cwd: String,
    /// When it was paused, unix seconds.
    pub at: i64,
    /// The reset it waits for.
    pub until: i64,
    /// `threshold` (paused by the guard) or `limit_hit` (cut off by the limit).
    pub why: String,
    #[serde(default)]
    pub window: Option<String>,
    #[serde(default)]
    pub pct: Option<f64>,
    #[serde(default)]
    pub tries: u32,
}

/// An agent whose usage is past the threshold: its queue waits until `until`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Hold {
    pub agent: String,
    pub window: String,
    pub used: f64,
    pub until: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub at: i64,
    /// `paused`, `hit`, `override`, `resumed`, `dropped`.
    pub kind: String,
    pub session_id: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Status {
    pub guard: Guard,
    pub holds: Vec<Hold>,
    pub paused: Vec<Paused>,
    /// The newest events, newest first.
    pub events: Vec<Event>,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn guard_path(data: &Path) -> PathBuf {
    data.join("limit-guard.json")
}

fn paused_dir(data: &Path) -> PathBuf {
    data.join("limit-paused")
}

pub fn load(data: &Path) -> Guard {
    fs::read_to_string(guard_path(data)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub fn save(data: &Path, g: &Guard) -> io::Result<()> {
    fs::create_dir_all(data)?;
    let tmp = data.join("limit-guard.json.tmp");
    fs::write(&tmp, serde_json::to_string(g).map_err(io::Error::other)?)?;
    fs::rename(tmp, guard_path(data))
}

/// Change the settings; the threshold is kept within 50–99.5.
pub fn set(data: &Path, enabled: bool, threshold: f64) -> io::Result<Guard> {
    let mut g = load(data);
    g.enabled = enabled;
    if threshold.is_finite() {
        g.threshold = threshold.clamp(50.0, 99.5);
    }
    save(data, &g)?;
    Ok(g)
}

pub fn list_paused(data: &Path) -> Vec<Paused> {
    let mut out: Vec<Paused> = fs::read_dir(paused_dir(data))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_str(&fs::read_to_string(e.path()).ok()?).ok())
        .filter(|p: &Paused| crate::inbox::valid_session_id(&p.session_id))
        .collect();
    out.sort_by_key(|p| p.at);
    out
}

/// Recheck before acting on a session found in a previous scan.
pub fn is_paused(data: &Path, session_id: &str) -> bool {
    crate::inbox::valid_session_id(session_id) && paused_dir(data).join(format!("{session_id}.json")).is_file()
}

/// Whether the selected provider can use a slot freed by a paused session.
pub fn can_start(g: &Guard, usage: &AllUsage, agent: &str, at: i64) -> bool {
    let u = match agent {
        "claude" => &usage.claude,
        "codex" => &usage.codex,
        "ollama" | "subq" => return true,
        _ => return false,
    };
    let cap = if g.enabled && g.resume_until <= at { g.threshold } else { 100.0 };
    !u.iter().flat_map(|u| [&u.five_hour, &u.seven_day]).flatten()
        .any(|w| w.resets_at > at && w.used_percentage >= cap)
}

fn write_paused(data: &Path, p: &Paused) -> io::Result<()> {
    let dir = paused_dir(data);
    fs::create_dir_all(&dir)?;
    let tmp = dir.join(format!("{}.tmp", p.session_id));
    fs::write(&tmp, serde_json::to_string(p).map_err(io::Error::other)?)?;
    fs::rename(tmp, dir.join(format!("{}.json", p.session_id)))
}

fn remove_paused(data: &Path, session_id: &str) {
    let _ = fs::remove_file(paused_dir(data).join(format!("{session_id}.json")));
}

pub fn log_event(data: &Path, kind: &str, session_id: &str, note: &str) {
    let e = Event { at: now(), kind: kind.into(), session_id: session_id.into(), note: note.into() };
    let Ok(line) = serde_json::to_string(&e) else { return };
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(data.join("limit-events.jsonl")) {
        let _ = writeln!(f, "{line}");
    }
}

fn events(data: &Path, keep: usize) -> Vec<Event> {
    let text = fs::read_to_string(data.join("limit-events.jsonl")).unwrap_or_default();
    let mut all: Vec<Event> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    if all.len() > 2000 {
        all.drain(..all.len() - 1000);
        let text: String = all.iter().filter_map(|e| serde_json::to_string(e).ok()).map(|j| j + "\n").collect();
        let _ = fs::write(data.join("limit-events.jsonl"), text);
    }
    all.into_iter().rev().take(keep).collect()
}

/// Windows at or past the threshold that haven't reset yet, per agent.
pub fn holds(g: &Guard, usage: &AllUsage, at: i64) -> Vec<Hold> {
    if !g.enabled || g.resume_until > at {
        return Vec::new();
    }
    let mut out = Vec::new();
    for (agent, u) in [("claude", &usage.claude), ("codex", &usage.codex)] {
        let Some(u) = u else { continue };
        for (key, w) in [("five_hour", &u.five_hour), ("seven_day", &u.seven_day)] {
            if let Some(w) = w.as_ref().filter(|w| w.used_percentage >= g.threshold && w.resets_at > at) {
                out.push(Hold { agent: agent.into(), window: key.into(), used: w.used_percentage, until: w.resets_at });
            }
        }
    }
    out
}

/// Claude's reading only (no Codex call): what the watchdog needs.
fn claude_hold_until(data: &Path, guard: &Guard, at: i64) -> Option<i64> {
    let usage = AllUsage { claude: crate::usage::read(data), codex: None };
    holds(guard, &usage, at).iter().map(|h| h.until).max()
}

pub fn status(data: &Path, usage: &AllUsage) -> Status {
    let guard = load(data);
    Status { holds: holds(&guard, usage, now()), guard, paused: list_paused(data), events: events(data, 12) }
}

/// "Resume now": stop pausing until the current holds reset, and resume the paused sessions at
/// the watchdog's next look.
pub fn resume_now(data: &Path, usage: &AllUsage) -> io::Result<Guard> {
    let mut g = load(data);
    let t = now();
    let until = holds(&Guard { resume_until: 0, ..g.clone() }, usage, t).iter().map(|h| h.until).max().unwrap_or(t + 5 * 3600);
    g.resume_until = until;
    save(data, &g)?;
    for mut p in list_paused(data) {
        p.until = t - HIT_GRACE;
        write_paused(data, &p)?;
    }
    Ok(g)
}

/// What to do with one paused session now.
#[derive(Debug, PartialEq)]
enum Step {
    Wait,
    /// Still past the threshold (say a weekly window): wait for this reset instead.
    WaitUntil(i64),
    Resume,
    /// Not ours to resume any more, with why.
    Drop(&'static str),
}

/// `session`: (status, has a pane, unix seconds its transcript last changed), if it's live.
fn decide(p: &Paused, at: i64, still: Option<i64>, session: Option<(&str, bool, Option<i64>)>) -> Step {
    let grace = if p.why == "limit_hit" { HIT_GRACE } else { GRACE };
    if at < p.until + grace {
        return Step::Wait;
    }
    let Some((status, pane, changed)) = session else {
        return if at > p.until + KEEP { Step::Drop("session gone") } else { Step::Wait };
    };
    if status == "busy" {
        return Step::Drop("already working again");
    }
    // Claude Code's own wait, or you, carried on: its transcript moved on after the pause.
    if p.why == "limit_hit" && changed.is_some_and(|c| c > p.at + 60) {
        return Step::Drop("already continued");
    }
    if !pane {
        return if at > p.until + KEEP { Step::Drop("no tmux pane to type into") } else { Step::Wait };
    }
    // A later window can delay a real resume, but must not extend orphan cleanup.
    if let Some(until) = still.filter(|&u| u > p.until) {
        return Step::WaitUntil(until);
    }
    Step::Resume
}

fn mtime(path: &Path) -> Option<i64> {
    let t = fs::metadata(path).and_then(|m| m.modified()).ok()?;
    Some(t.duration_since(UNIX_EPOCH).ok()?.as_secs() as i64)
}

/// One look: resume every paused session whose reset has passed. Returns how many it resumed.
pub fn tick(data: &Path, root: &Path) -> usize {
    let mut paused = list_paused(data);
    let t = now();
    // Guard switched off: nothing is held for a reset any more, so the sessions are due now.
    let g = load(data);
    if !g.enabled {
        for p in &mut paused {
            p.until = p.until.min(t - HIT_GRACE);
        }
    }
    // Overrides ("you typed into it") end with their reset.
    for e in fs::read_dir(paused_dir(data)).into_iter().flatten().flatten() {
        let path = e.path();
        if path.extension().is_some_and(|x| x == "override") {
            let until: f64 = fs::read_to_string(&path).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0.0);
            if (until as i64) < t {
                let _ = fs::remove_file(path);
            }
        }
    }
    let grace = |p: &Paused| if p.why == "limit_hit" { HIT_GRACE } else { GRACE };
    if !paused.iter().any(|p| t >= p.until + grace(p)) {
        return 0;
    }
    let still = claude_hold_until(data, &g, t);
    let sessions = crate::sessions::list(root, 0);
    let mut resumed = 0;
    for mut p in paused {
        let s = sessions.iter().find(|s| s.session_id == p.session_id);
        let changed = s.and_then(|_| crate::sessions::transcript_path(&p.session_id)).and_then(|t| mtime(&t));
        match decide(&p, t, still, s.map(|s| (s.status.as_str(), s.pane.is_some(), changed))) {
            Step::Wait => {}
            Step::WaitUntil(until) => {
                p.until = until;
                let _ = write_paused(data, &p);
            }
            Step::Drop(why) => {
                remove_paused(data, &p.session_id);
                log_event(data, "dropped", &p.session_id, why);
            }
            Step::Resume => {
                let pane = s.and_then(|s| s.pane.as_ref()).map(|p| p.id.clone()).unwrap_or_default();
                match crate::sessions::type_into(&pane, RESUME) {
                    Ok(()) => {
                        remove_paused(data, &p.session_id);
                        if let Ok(msg) = crate::inbox::compose(RESUME) {
                            let _ = crate::inbox::log_delivered(data, &p.session_id, &msg, "tmux");
                        }
                        log_event(data, "resumed", &p.session_id, &format!("typed into {pane}"));
                        resumed += 1;
                    }
                    Err(e) => {
                        p.tries += 1;
                        if p.tries >= MAX_TRIES {
                            remove_paused(data, &p.session_id);
                            log_event(data, "dropped", &p.session_id, &format!("couldn't type into it: {e}"));
                        } else {
                            let _ = write_paused(data, &p);
                        }
                    }
                }
            }
        }
    }
    resumed
}

/// The watchdog: a thread that looks every 30 s for as long as the app runs. It also keeps the
/// hook's script current (with the guard in it) if the hook is set up.
pub fn spawn_watchdog(data: PathBuf, root: PathBuf, home: PathBuf) {
    std::thread::spawn(move || {
        if let Err(e) = crate::integrations::refresh_hook(&home, &data) {
            eprintln!("hotswap: couldn't update the Claude Code hook: {e}");
        }
        loop {
            tick(&data, &root);
            std::thread::sleep(Duration::from_secs(30));
        }
    });
}

/// Usage of one agent, for tests.
#[cfg(test)]
fn one(used: f64, resets_at: i64) -> crate::usage::Usage {
    crate::usage::Usage { five_hour: Some(crate::usage::Window { used_percentage: used, resets_at }), ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hs-limits-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn rec(why: &str, at: i64, until: i64) -> Paused {
        Paused { session_id: "s1".into(), cwd: String::new(), at, until, why: why.into(), window: None, pct: None, tries: 0 }
    }

    #[test]
    fn guard_defaults_on_and_holds_past_the_threshold() {
        let d = tmp("guard");
        let g = load(&d);
        assert!(g.enabled && g.threshold == 97.0);
        let u = AllUsage { claude: Some(one(97.5, 1000)), codex: Some(one(40.0, 1000)) };
        let h = holds(&g, &u, 500);
        assert_eq!(h.len(), 1);
        assert_eq!((h[0].agent.as_str(), h[0].until), ("claude", 1000));
        assert!(holds(&g, &u, 1000).is_empty(), "reset passed");
        assert!(holds(&Guard { enabled: false, ..g.clone() }, &u, 500).is_empty());
        assert!(holds(&Guard { resume_until: 600, ..g.clone() }, &u, 500).is_empty(), "resume now");
        let g = set(&d, true, 120.0).unwrap();
        assert_eq!(g.threshold, 99.5);
        assert_eq!(load(&d), g);
    }

    #[test]
    fn replacement_provider_needs_usage_to_take_a_paused_slot() {
        let g = Guard::default();
        let u = AllUsage { claude: Some(one(100.0, 1000)), codex: Some(one(98.0, 2000)) };
        assert!(!can_start(&g, &u, "claude", 500));
        assert!(!can_start(&g, &u, "codex", 500));
        assert!(can_start(&g, &u, "claude", 1000));
        assert!(can_start(&g, &u, "ollama", 500));
        let override_guard = Guard { resume_until: 1000, ..g };
        assert!(!can_start(&override_guard, &u, "claude", 500));
        assert!(can_start(&override_guard, &u, "codex", 500));
    }

    #[test]
    fn decides_when_to_resume() {
        let p = rec("threshold", 100, 1000);
        assert_eq!(decide(&p, 1030, None, Some(("idle", true, None))), Step::Wait, "within the grace");
        assert_eq!(decide(&p, 1100, None, Some(("idle", true, Some(2000)))), Step::Resume);
        assert_eq!(decide(&p, 1100, Some(9000), Some(("idle", true, None))), Step::WaitUntil(9000), "weekly still past it");
        assert_eq!(decide(&p, 1100, None, Some(("busy", true, None))), Step::Drop("already working again"));
        assert_eq!(decide(&p, 1100, None, None), Step::Wait, "not listed right now");
        assert!(matches!(decide(&p, 1000 + KEEP + 1, None, None), Step::Drop(_)));
        assert_eq!(decide(&p, 1100, None, Some(("idle", false, None))), Step::Wait, "no pane yet");
        // Hit the limit itself: Claude Code's own wait gets the first go.
        let h = rec("limit_hit", 100, 1000);
        assert_eq!(decide(&h, 1100, None, Some(("idle", true, Some(120)))), Step::Wait);
        assert_eq!(decide(&h, 1200, None, Some(("idle", true, Some(120)))), Step::Resume);
        assert_eq!(decide(&h, 1200, None, Some(("idle", true, Some(1190)))), Step::Drop("already continued"));
    }

    #[test]
    fn later_window_does_not_retain_gone_or_active_sessions() {
        let p = rec("threshold", 100, 1000);
        let t = 1000 + KEEP + 1;
        assert_eq!(decide(&p, t, Some(9000), None), Step::Drop("session gone"));
        assert_eq!(decide(&p, t, Some(9000), Some(("busy", true, None))), Step::Drop("already working again"));
    }

    #[test]
    fn disabled_guard_makes_paused_sessions_due() {
        let d = tmp("off");
        write_paused(&d, &rec("threshold", 100, now() + 3600)).unwrap();
        save(&d, &Guard { enabled: false, ..Guard::default() }).unwrap();
        // No such session: it stays listed, but the early return no longer hides it as "not due".
        tick(&d, &d);
        assert_eq!(list_paused(&d).len(), 1);
        assert!(matches!(decide(&rec("threshold", 100, now() - HIT_GRACE), now(), None, None), Step::Wait));
    }

    #[test]
    fn records_round_trip_and_resume_now_makes_them_due() {
        let d = tmp("records");
        write_paused(&d, &rec("threshold", 100, now() + 3600)).unwrap();
        fs::write(paused_dir(&d).join("bad id.json"), "{}").unwrap();
        assert_eq!(list_paused(&d).len(), 1);
        let u = AllUsage { claude: Some(one(98.0, now() + 3600)), codex: None };
        let g = resume_now(&d, &u).unwrap();
        assert!(g.resume_until >= now() + 3500);
        assert!(list_paused(&d)[0].until < now());
        fs::write(d.join("usage.json"), serde_json::to_string(&u.claude).unwrap()).unwrap();
        let t = now();
        assert!(claude_hold_until(&d, &Guard::default(), t).is_some());
        let still = claude_hold_until(&d, &load(&d), t);
        assert_eq!(decide(&list_paused(&d)[0], t, still, Some(("idle", true, None))), Step::Resume);
        log_event(&d, "resumed", "s1", "typed");
        let s = status(&d, &u);
        assert!(s.holds.is_empty() && s.events[0].kind == "resumed");
    }
}
