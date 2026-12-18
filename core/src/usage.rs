//! Plan usage (5-hour and weekly windows).
//! - Claude: as last reported by Claude Code to the Hot Swap status line
//!   (`tools/statusline.py` writes `usage.json` in the data dir).
//! - Codex: asked live (`codex app-server`, `account/rateLimits/read`; no session is
//!   started). If that fails, the newest `rate_limits` snapshot in its session logs
//!   (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, `token_count` events).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How often Codex is asked again, and how long it gets to answer.
const LIVE_EVERY: Duration = Duration::from_secs(60);
const LIVE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Window {
    /// 0–100, share of the window's limit used.
    pub used_percentage: f64,
    /// Unix seconds when the window resets.
    pub resets_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    pub five_hour: Option<Window>,
    pub seven_day: Option<Window>,
    /// Unix seconds when Claude Code last reported these numbers.
    pub updated_at: i64,
    /// Are you on track for the limit (D32)? Keyed `five_hour` / `seven_day`; worked out from the
    /// history of readings, so not in usage.json.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub pace: std::collections::BTreeMap<String, Pace>,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

impl Usage {
    /// Windows whose reset time has passed are back to 0% used (with an unknown next reset).
    pub fn settled(mut self, now: i64) -> Usage {
        for w in [&mut self.five_hour, &mut self.seven_day].into_iter().flatten() {
            if w.resets_at > 0 && w.resets_at <= now {
                w.used_percentage = 0.0;
                w.resets_at = 0;
            }
        }
        self
    }
}

/// Both agents' usage, for the meters.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct AllUsage {
    pub claude: Option<Usage>,
    pub codex: Option<Usage>,
}

pub fn read_all(data_dir: &Path) -> AllUsage {
    let mut all = AllUsage { claude: read(data_dir), codex: codex() };
    let t = now();
    for (agent, u) in [("claude", all.claude.as_mut()), ("codex", all.codex.as_mut())] {
        let Some(u) = u else { continue };
        record(data_dir, agent, u, t);
        let hist = load_history(data_dir);
        for (key, win, len) in [("five_hour", &u.five_hour, FIVE_HOUR), ("seven_day", &u.seven_day, WEEK)] {
            if let Some(p) = win.as_ref().and_then(|w| pace(t, w, len, &hist, agent, key)) {
                u.pace.insert(key.into(), p);
            }
        }
    }
    all
}

const FIVE_HOUR: i64 = 5 * 3600;
const WEEK: i64 = 7 * 86400;

/// One reading of a window, kept in `usage-history.jsonl` so the rate of use can be measured.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sample {
    pub at: i64,
    pub agent: String,
    pub key: String,
    pub pct: f64,
    pub resets_at: i64,
}

fn history_path(dir: &Path) -> PathBuf {
    dir.join("usage-history.jsonl")
}

/// Add a sample for each window whose reading changed since the last one kept.
fn record(dir: &Path, agent: &str, u: &Usage, at: i64) {
    static LAST: Mutex<Vec<(String, f64, i64)>> = Mutex::new(Vec::new());
    let Ok(mut last) = LAST.lock() else { return };
    let mut lines = String::new();
    for (key, w) in [("five_hour", &u.five_hour), ("seven_day", &u.seven_day)] {
        let Some(w) = w.as_ref().filter(|w| w.resets_at > 0) else { continue };
        let id = format!("{agent}/{key}");
        match last.iter_mut().find(|(k, ..)| *k == id) {
            Some(l) if l.1 == w.used_percentage && l.2 == w.resets_at => continue,
            Some(l) => { l.1 = w.used_percentage; l.2 = w.resets_at; }
            None => last.push((id, w.used_percentage, w.resets_at)),
        }
        let s = Sample { at, agent: agent.into(), key: key.into(), pct: w.used_percentage, resets_at: w.resets_at };
        if let Ok(j) = serde_json::to_string(&s) {
            lines.push_str(&j);
            lines.push('\n');
        }
    }
    if lines.is_empty() {
        return;
    }
    let _ = fs::create_dir_all(dir);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(history_path(dir)) {
        let _ = f.write_all(lines.as_bytes());
    }
}

/// The kept samples, oldest first. A long file is cut to its newest part.
fn load_history(dir: &Path) -> Vec<Sample> {
    let Ok(text) = fs::read_to_string(history_path(dir)) else { return Vec::new() };
    let mut all: Vec<Sample> = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    if all.len() > 4000 {
        all.drain(..all.len() - 2000);
        let text: String = all.iter().filter_map(|s| serde_json::to_string(s).ok()).map(|j| j + "\n").collect();
        let _ = fs::write(history_path(dir), text);
    }
    all
}

/// Whether usage is on track to last until the window resets (D32).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Pace {
    /// Where usage ends up at the reset at this rate, % of the limit (over 100 = runs out).
    pub projected: f64,
    /// The rate used, % of the limit per hour.
    pub rate_per_hour: f64,
    /// Seconds until the limit is hit, if it would be before the reset.
    pub eta_secs: Option<i64>,
    /// 0 (comfortable) to 1 (well over), continuous, for a green → red dot.
    pub level: f64,
    /// `ok`, `near` or `over`.
    pub state: String,
    /// `recent` (the last stretch, blended with the window's average) or `window` (average only).
    pub basis: String,
}

/// The pace of one window. The rate is the recent one, measured over a fifth of the window (an
/// hour of a 5-hour window, about a day and a third of a week), blended 60/40 with the window's own
/// average so a pause or a burst doesn't swing it; with too little history it is the average.
/// Nothing until a twentieth of the window has passed, when any rate would be noise.
pub fn pace(now: i64, w: &Window, len: i64, hist: &[Sample], agent: &str, key: &str) -> Option<Pace> {
    if w.resets_at <= now || len <= 0 {
        return None;
    }
    let start = w.resets_at - len;
    let elapsed = now - start;
    if elapsed < len / 20 {
        return None;
    }
    let left = w.resets_at - now;
    let used = w.used_percentage.clamp(0.0, 100.0);
    let avg = used / elapsed as f64;
    let lookback = len / 5;
    // Samples of this window (same reset time, give or take the clock's wobble), within it.
    let mine: Vec<&Sample> = hist.iter().filter(|s| s.agent == agent && s.key == key && s.at >= start && s.at <= now && (s.resets_at - w.resets_at).abs() < 3600).collect();
    let base = mine.iter().rev().find(|s| s.at <= now - lookback).or_else(|| mine.first());
    let (rate, basis) = match base {
        Some(b) if now - b.at >= lookback / 3 && used >= b.pct => {
            let recent = (used - b.pct) / (now - b.at) as f64;
            (0.6 * recent + 0.4 * avg, "recent")
        }
        _ => (avg, "window"),
    };
    let projected = used + rate * left as f64;
    let eta = (rate > 0.0 && projected >= 100.0).then(|| ((100.0 - used) / rate).max(0.0) as i64);
    // Green up to 70% of the limit by the reset, red from 130%: the middle is "near".
    let level = ((projected - 70.0) / 60.0).clamp(0.0, 1.0);
    let state = if used >= 100.0 || projected >= 115.0 { "over" } else if projected >= 85.0 { "near" } else { "ok" };
    Some(Pace { projected, rate_per_hour: rate * 3600.0, eta_secs: if used >= 100.0 { Some(0) } else { eta }, level, state: state.into(), basis: basis.into() })
}

fn codex_home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".codex")))
}

/// The most recently written rollout files, newest first. By modification time, not by the
/// dated folders: a resumed session keeps appending to the file from the day it began.
fn recent_rollouts(limit: usize) -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: u8, out: &mut Vec<(SystemTime, PathBuf)>) {
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = e.path();
            if path.is_dir() && depth > 0 {
                walk(&path, depth - 1, out);
            } else if path.extension().is_some_and(|x| x == "jsonl") {
                if let Ok(t) = e.metadata().and_then(|m| m.modified()) {
                    out.push((t, path));
                }
            }
        }
    }
    let mut out = Vec::new();
    if let Some(home) = codex_home() {
        walk(&home.join("sessions"), 3, &mut out);
    }
    out.sort();
    out.into_iter().rev().take(limit).map(|(_, p)| p).collect()
}

/// A Codex `rate_limits` object → windows matched by length (300 min, 10080 min).
/// Takes both spellings: snake_case from the logs, camelCase from the app-server.
pub fn parse_codex_limits(v: &Value) -> Option<(Option<Window>, Option<Window>)> {
    let mut five = None;
    let mut week = None;
    for key in ["primary", "secondary"] {
        let Some(w) = v.get(key) else { continue };
        let field = |a: &str, b: &str| w.get(a).or_else(|| w.get(b));
        let (Some(used), Some(mins)) = (field("used_percent", "usedPercent").and_then(Value::as_f64), field("window_minutes", "windowDurationMins").and_then(Value::as_i64)) else { continue };
        let win = Window { used_percentage: used, resets_at: field("resets_at", "resetsAt").and_then(Value::as_i64).unwrap_or(0) };
        match mins {
            m if m <= 360 => five = Some(win),
            m if m >= 7 * 24 * 60 - 60 => week = Some(win),
            _ => {}
        }
    }
    (five.is_some() || week.is_some()).then_some((five, week))
}

/// Ask Codex what the account has used. Takes about a second, so not for the UI thread.
pub fn codex_live() -> Option<Usage> {
    let mut child = Command::new("codex")
        .arg("app-server")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let reply = ask_rate_limits(&mut child);
    let _ = child.kill();
    let _ = child.wait();
    let (five, week) = parse_codex_limits(reply?.pointer("/result/rateLimits")?)?;
    Some(Usage { five_hour: five, seven_day: week, updated_at: now(), ..Default::default() })
}

/// The app-server's JSON-RPC over stdio: initialize, then one read.
fn ask_rate_limits(child: &mut std::process::Child) -> Option<Value> {
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let deadline = Instant::now() + LIVE_TIMEOUT;
    let reply = |id: i64| loop {
        let line = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok()?;
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if v.get("id").and_then(Value::as_i64) == Some(id) {
            return Some(v);
        }
    };
    writeln!(stdin, r#"{{"id":1,"method":"initialize","params":{{"clientInfo":{{"name":"hotswap","title":"Hot Swap","version":"0.1.0"}}}}}}"#).ok()?;
    reply(1)?;
    writeln!(stdin, r#"{{"method":"initialized"}}"#).ok()?;
    writeln!(stdin, r#"{{"id":2,"method":"account/rateLimits/read"}}"#).ok()?;
    reply(2)
}

/// The last live answer, refreshed in the background so callers never wait on it.
fn codex_cached_live() -> Option<Usage> {
    static LIVE: Mutex<(Option<Instant>, Option<Usage>)> = Mutex::new((None, None));
    let mut live = LIVE.lock().ok()?;
    if live.0.is_none_or(|asked| asked.elapsed() >= LIVE_EVERY) {
        live.0 = Some(Instant::now());
        std::thread::spawn(|| {
            if let Some(u) = codex_live() {
                if let Ok(mut live) = LIVE.lock() {
                    live.1 = Some(u);
                }
            }
        });
    }
    live.1.clone()
}

/// Codex usage: the live answer or the newest logged snapshot, whichever is more recent.
pub fn codex() -> Option<Usage> {
    let live = codex_cached_live().map(|u| u.settled(now()));
    let logged = codex_logged();
    match (live, logged) {
        (Some(a), Some(b)) => Some(if a.updated_at >= b.updated_at { a } else { b }),
        (a, b) => a.or(b),
    }
}

/// Newest logged snapshot, or `None` if Codex hasn't logged one. Cached until the newest
/// rollout file changes.
fn codex_logged() -> Option<Usage> {
    use std::sync::OnceLock;
    type Key = (PathBuf, u64, Option<std::time::SystemTime>);
    static CACHE: OnceLock<Mutex<Option<(Key, Option<Usage>)>>> = OnceLock::new();
    let newest = recent_rollouts(1).into_iter().next()?;
    let meta = fs::metadata(&newest).ok()?;
    let key: Key = (newest, meta.len(), meta.modified().ok());
    let cache = CACHE.get_or_init(Default::default);
    if let Some((k, u)) = cache.lock().ok()?.as_ref() {
        if *k == key {
            return u.clone().map(|u| u.settled(now()));
        }
    }
    let u = codex_uncached();
    *cache.lock().ok()? = Some((key, u.clone()));
    u
}

fn codex_uncached() -> Option<Usage> {
    for path in recent_rollouts(8) {
        let Ok(mut f) = fs::File::open(&path) else { continue };
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        let _ = f.seek(SeekFrom::Start(len.saturating_sub(512 * 1024)));
        let mut buf = Vec::new();
        if f.read_to_end(&mut buf).is_err() {
            continue;
        }
        let text = String::from_utf8_lossy(&buf);
        for line in text.lines().rev().filter(|l| l.contains("\"rate_limits\"")) {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            let Some(rl) = v.pointer("/payload/rate_limits").or_else(|| v.pointer("/payload/info/rate_limits")).or_else(|| v.get("rate_limits")) else { continue };
            if let Some((five, week)) = parse_codex_limits(rl) {
                let updated_at = fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                return Some(Usage { five_hour: five, seven_day: week, updated_at, ..Default::default() }.settled(now()));
            }
        }
    }
    None
}

/// `None` until the status line has written something.
pub fn read(data_dir: &Path) -> Option<Usage> {
    let text = std::fs::read_to_string(data_dir.join("usage.json")).ok()?;
    let u: Usage = serde_json::from_str(&text).ok()?;
    Some(u.settled(now()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_resets_expired_windows() {
        let dir = std::env::temp_dir().join("hotswap-tests-usage");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(read(&dir), None);
        std::fs::write(dir.join("usage.json"), r#"{"five_hour":{"used_percentage":23.5,"resets_at":100},"seven_day":{"used_percentage":41.2,"resets_at":99999999999},"updated_at":50}"#).unwrap();
        let u = read(&dir).unwrap();
        assert_eq!(u.five_hour, Some(Window { used_percentage: 0.0, resets_at: 0 }), "past its reset");
        assert_eq!(u.seven_day.unwrap().used_percentage, 41.2);
        std::fs::write(dir.join("usage.json"), r#"{"five_hour":null,"updated_at":1}"#).unwrap();
        assert_eq!(read(&dir).unwrap().five_hour, None);
    }

    #[test]
    fn codex_windows_matched_by_length() {
        let v: Value = serde_json::from_str(r#"{"limit_id":"codex","primary":{"used_percent":22.0,"window_minutes":300,"resets_at":5},"secondary":{"used_percent":11.0,"window_minutes":10080,"resets_at":9}}"#).unwrap();
        let (five, week) = parse_codex_limits(&v).unwrap();
        assert_eq!(five, Some(Window { used_percentage: 22.0, resets_at: 5 }));
        assert_eq!(week, Some(Window { used_percentage: 11.0, resets_at: 9 }));
        assert!(parse_codex_limits(&serde_json::json!({"credits": {}})).is_none());
        let live = serde_json::json!({"primary": {"usedPercent": 3, "windowDurationMins": 300, "resetsAt": 7}, "secondary": null});
        assert_eq!(parse_codex_limits(&live).unwrap().0, Some(Window { used_percentage: 3.0, resets_at: 7 }));
    }

    #[test]
    fn pace_follows_the_recent_rate() {
        let (now, len) = (1_000_000, FIVE_HOUR);
        let w = |used| Window { used_percentage: used, resets_at: now + 2 * 3600 }; // 3h in
        let s = |ago, pct| Sample { at: now - ago, agent: "claude".into(), key: "five_hour".into(), pct, resets_at: now + 2 * 3600 };
        // Steady 10%/h: 30% used after 3h, ends at 50%.
        let p = pace(now, &w(30.0), len, &[s(3 * 3600 - 60, 0.0), s(3600, 20.0)], "claude", "five_hour").unwrap();
        assert_eq!(p.state, "ok");
        assert!((p.projected - 50.0).abs() < 2.0 && p.eta_secs.is_none(), "{p:?}");
        // The last hour burned 40%: well over, with a time to run out.
        let p = pace(now, &w(60.0), len, &[s(3 * 3600 - 60, 0.0), s(3600, 20.0)], "claude", "five_hour").unwrap();
        assert_eq!(p.state, "over");
        assert!(p.eta_secs.is_some_and(|e| e > 0 && e < 2 * 3600) && p.level >= 0.85, "{p:?}");
        // No history: the window's average (60% in 3h = 20%/h → 100% at the reset: near).
        let p = pace(now, &w(60.0), len, &[], "claude", "five_hour").unwrap();
        assert_eq!((p.basis.as_str(), p.state.as_str()), ("window", "near"));
        // Too early in the window, or already reset: nothing.
        assert!(pace(now, &Window { used_percentage: 1.0, resets_at: now + len - 60 }, len, &[], "claude", "five_hour").is_none());
        assert!(pace(now, &Window { used_percentage: 1.0, resets_at: now - 1 }, len, &[], "claude", "five_hour").is_none());
        // Idle for the last hour: the pace relaxes.
        let p = pace(now, &w(30.0), len, &[s(3 * 3600 - 60, 0.0), s(3600, 30.0)], "claude", "five_hour").unwrap();
        assert!(p.projected < 45.0, "{p:?}");
    }
}
