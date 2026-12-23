//! Bounded recovery for unfinished, unattended runs. Never synthesize a handoff.
use crate::{
    chat, inbox,
    sessions::Session,
    store::{parse_utc, QueueRef, Store},
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io, path::Path};

const WAIT: i64 = 300;
const FILE: &str = "idle-recovery.json";
const NUDGE: &str = "Continue your assigned task now. Check chat and reclaim files before editing. Work through verification. Before stopping run hotswap log --tried … --outcome … --next … for completion or a blocker, or hotswap ask for a required decision. Release claims before waiting. Verify the command succeeded.";

#[derive(Default, Serialize, Deserialize)]
struct Attempt {
    session: String,
    last: i64,
    count: u8,
    stalled: bool,
}
type Journal = BTreeMap<String, Attempt>;

fn load(data: &Path) -> io::Result<Journal> {
    match fs::read(data.join(FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::other),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Journal::new()),
        Err(e) => Err(e),
    }
}

fn key(a: &QueueRef) -> Option<String> {
    let r = a.run.as_ref()?;
    Some(format!(
        "{}:{}:{}:{}",
        a.project_id,
        a.item_id.as_ref()?,
        r.pane.as_ref()?,
        r.sent_back_at.as_ref().unwrap_or(&r.started_at)
    ))
}

pub fn stalled(store: &Store, done: &[usize]) -> Vec<usize> {
    if !crate::unstick::auto_enabled(store.dir()) {
        return vec![];
    }
    let entries = load(store.dir()).unwrap_or_default();
    std::iter::once(store.state.active.as_ref())
        .chain(store.state.also.iter().map(Some))
        .enumerate()
        .filter_map(|(i, a)| {
            let entry = entries.get(&key(a?)?)?;
            (entry.stalled && !done.contains(&i)).then_some(i)
        })
        .collect()
}

fn deliver(data: &Path, s: &Session, item: &str) -> io::Result<()> {
    let text = format!("{NUDGE} Use the CLI path from your launch prompt and include --item {item} on log and ask.");
    let msg = inbox::compose(&text)?;
    let via = match s.agent {
        "codex" => {
            crate::codex::queue(&s.session_id, &text)?;
            "queue"
        }
        "claude" | "ollama" => {
            let pane = s
                .pane
                .as_ref()
                .ok_or_else(|| io::Error::other("missing pane"))?;
            crate::sessions::type_into(&pane.id, &text)?;
            "tmux"
        }
        _ => return Err(io::Error::other("unknown harness")),
    };
    let _ = inbox::log_delivered(data, &s.session_id, &msg, via);
    Ok(())
}

// Require the actual card in the transcript. Codex pane assignment can be
// ambiguous when multiple clients share a checkout.
fn matches_card(s: &Session, a: &QueueRef, project: &str) -> bool {
    let (Some(run), Some(item)) = (&a.run, &a.item_id) else {
        return false;
    };
    if s.project.as_deref() != Some(project)
        || s.kind != "interactive"
        || s.agent != run.agent.harness()
        || (matches!(run.agent, crate::start::Agent::Subq | crate::start::Agent::Codex) && s.provider() != run.agent.key())
        || s.pane.is_none()
        || s.pane.as_ref().map(|p| &p.id) != run.pane.as_ref()
    {
        return false;
    }
    let marker = format!("({item}, ");
    s.feed
        .iter()
        .rev()
        .filter(|l| l.who == "you" && l.text.starts_with("[Hot Swap] "))
        .find(|l| l.text.contains(" project)") || l.text.contains("Plan item: "))
        .is_some_and(|l| {
            l.text.contains(&marker)
                || l.text
                    .lines()
                    .any(|line| line.strip_prefix("Plan item: ") == Some(item))
        })
}

fn eligible(s: &Session, since: i64, now: i64) -> bool {
    s.status == "idle"
        && !s.subagents.is_running()
        && s.needs.is_none()
        && s.updated
            .as_deref()
            .and_then(|t| parse_utc(&format!("{}Z", t.get(..19)?)))
            .is_some_and(|t| t >= since && now - t >= WAIT)
}

fn step(e: &mut Attempt, now: i64, send: impl FnOnce() -> io::Result<()>) -> Option<String> {
    if e.stalled || now - e.last < WAIT {
        return None;
    }
    e.last = now;
    if e.count >= 2 {
        e.stalled = true;
        return Some("stalled after two attempts without a handoff. Queue may continue.".into());
    }
    e.count += 1;
    Some(match send() {
        Ok(()) => format!("idle without a handoff, sent reminder {}/2.", e.count),
        Err(err) => format!("idle reminder {}/2 failed: {}", e.count, err.kind()),
    })
}

pub fn check(
    store: &Store,
    sessions: &[Session],
    now: i64,
    manual: Option<&str>,
) -> io::Result<Vec<String>> {
    let data = store.dir();
    let history = store.history();
    let questions = store.questions();
    let limits = crate::limits::status(data, &crate::usage::read_all(data));
    chat::locked_update(
        &data.join(FILE),
        || load(data),
        |entries| {
            let mut notes = vec![];
            let mut keep = vec![];
            for a in store.state.active.iter().chain(&store.state.also) {
                let (Some(k), Some(run), Some((project, _))) =
                    (key(a), &a.run, store.by_id(&a.project_id))
                else {
                    continue;
                };
                if manual.is_some() && manual != run.pane.as_deref() {
                    continue;
                }
                let since = run.sent_back_at.as_ref().unwrap_or(&run.started_at);
                if a.squad.is_some()
                    || history.iter().rev().any(|h| {
                        h.actor != "me"
                            && h.project_id == a.project_id
                            && h.item_id == a.item_id
                            && &h.at >= since
                    })
                {
                    continue;
                }
                keep.push(k.clone());
                let Some(s) = sessions.iter().find(|s| matches_card(s, a, project)) else {
                    if let Some(e) = entries.get_mut(&k) {
                        e.stalled = false;
                    }
                    continue;
                };
                let e = entries.entry(k).or_default();
                if e.session != s.session_id {
                    *e = Attempt {
                        session: s.session_id.clone(),
                        ..Default::default()
                    };
                }
                if !parse_utc(since).is_some_and(|t| eligible(s, t, now))
                    || questions
                        .iter()
                        .any(|q| q.answer.is_none() && q.project_id == a.project_id)
                    || limits.paused.iter().any(|p| p.session_id == s.session_id)
                    || limits.holds.iter().any(|h| h.agent == run.agent.key())
                    || !inbox::pending(data, &s.session_id).is_empty()
                {
                    e.stalled = false;
                    continue;
                }
                if manual.is_some() {
                    e.count = 0;
                    e.stalled = false;
                }
                // An agent may renew a lease independently of the transcript.
                // Never override it. On expiry the chat transaction drops only
                // expired claims while holding its cross-process lock.
                let nick = chat::nick(if s.provider() == "subq" { "subq" } else { s.agent }, Some(&s.session_id));
                if e.count >= 2 && chat::read(data, &a.project_id)?.holds(&nick) {
                    e.stalled = false;
                    continue;
                }
                if let Some(note) = step(e, now, || {
                    deliver(data, s, a.item_id.as_deref().unwrap_or_default())
                }) {
                    let text = format!("{} {note}", a.item_id.as_deref().unwrap_or_default());
                    chat::event(data, &a.project_id, "hotswap", &text, false);
                    notes.push(text);
                }
            }
            if manual.is_none() {
                entries.retain(|k, _| keep.contains(k));
            }
            Ok(notes)
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handed_off_and_reassigned_runs_never_inherit_stalls() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&dir).unwrap();
        let mut store = Store::open(&dir).unwrap();
        let mut a:QueueRef = serde_json::from_value(serde_json::json!({
            "project_id":"p","item_id":"plan#A","run":{"pane":"%1","target":"main:1","mode":"default","agent":"codex","started_at":"2026-01-01T00:00:00Z"}
        })).unwrap();
        crate::unstick::set_auto(&dir, true).unwrap();
        let journal = Journal::from([(
            key(&a).unwrap(),
            Attempt {
                stalled: true,
                ..Default::default()
            },
        )]);
        fs::write(dir.join(FILE), serde_json::to_vec(&journal).unwrap()).unwrap();
        store.state.also.push(a.clone());
        assert_eq!(stalled(&store, &[]), vec![1]);
        assert!(stalled(&store, &[1]).is_empty());
        a.run.as_mut().unwrap().sent_back_at = Some("2026-01-01T00:10:00Z".into());
        store.state.also[0] = a;
        assert!(stalled(&store, &[]).is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn two_reminders_then_stall_survives_restart() {
        let mut e = Attempt::default();
        assert!(step(&mut e, 1000, || Ok(())).is_some());
        assert!(step(&mut e, 1299, || panic!()).is_none());
        let mut e: Attempt = serde_json::from_str(&serde_json::to_string(&e).unwrap()).unwrap();
        assert!(step(&mut e, 1300, || Err(io::Error::other("offline")))
            .unwrap()
            .contains("failed"));
        assert!(!e.stalled);
        assert!(step(&mut e, 1600, || panic!()).unwrap().contains("stalled"));
        assert!(e.stalled);
        assert!(step(&mut e, 5000, || panic!()).is_none());
    }
}
