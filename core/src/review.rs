//! Review: what a finished run left behind, for the user's accept or send-back decision.
//! Read-only: git's documented read commands and Hot Swap's own history. Nothing here
//! commits, merges or writes to the checkout; accepting is the user's call, and merging
//! stays the user's own step.

use crate::check::{git, head};
use crate::start::Run;
use crate::records::{self, Status};
use crate::store::now_utc;
use crate::{HistoryEntry, QueueRef, Store};
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io;
use std::path::Path;

const MAX_COMMITS: usize = 30;
const MAX_CHANGES: usize = 40;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Review {
    /// The start of this round: the run's start, or its last send-back.
    pub since: String,
    /// What the agent posted back this round (`hotswap log`), oldest first.
    pub handoffs: Vec<HistoryEntry>,
    /// HEAD at start and now, when the folder is a git checkout.
    pub base: Option<String>,
    pub head: Option<String>,
    /// `short-hash subject`, newest first, for commits since `base`.
    pub commits: Vec<String>,
    /// Uncommitted changes as `git status --porcelain` lines (`XY path`).
    pub changes: Vec<String>,
    /// Of `changes`, the paths that were already uncommitted at Start.
    pub before_start: Vec<String>,
    /// More commits or changes than listed.
    pub truncated: bool,
}

/// A run's review as it stood at its handoff (F7), kept so a card reviewed later (after the
/// queue moved on and the active slot was cleared, D45) still shows its commits and changes,
/// not the next item's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub at: String,
    pub project_id: String,
    /// The plan item, `source#id`.
    pub item: String,
    pub review: Review,
}

/// The newest snapshot for a plan item (`source#id`, or a bare id matching its end).
pub fn latest<'a>(snaps: &'a [Snapshot], project_id: &str, item: &str) -> Option<&'a Snapshot> {
    snaps.iter().rev().find(|s| s.project_id == project_id && (
        s.item == item || (!item.contains('#') && s.item.rsplit('#').next() == Some(item))
    ))
}

/// Post a separate output to the existing plan-based Review flow. Give it its own history
/// key so the scheduler still sees the parent as running.
pub(crate) fn post_part(store: &Store, dir: &Path, parent: &QueueRef, title: &str, mut entry: HistoryEntry) -> io::Result<String> {
    let (Some(run), Some((source, parent_id))) = (parent.run.as_ref(), parent.item_id.as_deref().and_then(|k| k.split_once('#'))) else {
        return Err(io::Error::other("--review-card needs a running parent plan card"));
    };
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let label = format!("Review of {parent_id} · {title}");
    if records::clean(&title).is_empty() || label.chars().count() > records::MAX_TITLE - 16 {
        return Err(io::Error::other("Give the review output a short, nonempty title"));
    }

    // Serialize concurrent part submissions before reading the plan or allocating an ID.
    let lock = OpenOptions::new().write(true).create(true).truncate(false).open(store.dir().join("review-parts.lock"))?;
    lock.lock()?;
    let plan = records::read(dir);
    let parent_item = plan.items.iter().find(|i| i.source == source && i.id == parent_id && i.status == Status::InProgress)
        .ok_or_else(|| io::Error::other("The parent plan card must still be In progress"))?;
    let in_phase = |i: &&records::WorkItem| i.source == source && i.phase == parent_item.phase;
    let normalized = records::clean(&label);
    let existing = plan.items.iter().chain(&plan.archived_items).find(|i| {
        i.source == source && (i.title == normalized || i.title.strip_prefix(&format!("{} ", i.id)) == Some(normalized.as_str()))
    });
    let mut history = store.history();
    let item = if let Some(item) = existing {
        if item.status != Status::Review {
            return Err(io::Error::other(format!("{} already exists. Address it by item ID.", item.id)));
        }
        item.clone()
    } else {
        let mut used: Vec<String> = history.iter().filter(|h| h.project_id == parent.project_id).filter_map(|h| h.item_id.clone()).collect();
        let state = &store.state;
        used.extend(state.active.iter().chain(&state.also).chain(&state.queue)
            .filter(|a| a.project_id == parent.project_id).filter_map(|a| a.item_id.clone()));
        records::add_item_avoiding(dir, source, parent_item.phase.as_deref(), &label, Status::Review, None,
            plan.items.iter().filter(in_phase).count(), &used).map_err(|e| io::Error::other(e.to_string()))?
    };
    let key = format!("{source}#{}", item.id);
    // A retry of the same title keeps the first handoff. If a process stopped between the
    // plan write and the history append, the retry fills in the missing handoff.
    let same_card = |h: &HistoryEntry| h.project_id == parent.project_id && h.item_id.as_deref() == Some(key.as_str()) && h.actor != "me";
    if existing.is_none() || !history.iter().any(same_card) {
        entry.item_id = Some(key.clone());
        if entry.actor == "me" {
            entry.actor = run.agent.key().into();
        }
        if let Err(e) = store.append_history(&entry) {
            if existing.is_none() {
                records::remove_item(dir, source, &item.id, item.line)
                    .map_err(|undo| io::Error::other(format!("{e}; couldn't undo creation of {key}: {undo}")))?;
            }
            return Err(e);
        }
        history.push(entry);
        let snapshot = review(dir, &history, &parent.project_id, Some(&key), run);
        // History is the fallback if the optional git snapshot can't be saved.
        let _ = store.append_review(&Snapshot { at: now_utc(), project_id: parent.project_id.clone(), item: key.clone(), review: snapshot });
    }
    Ok(key)
}

const MAX_DIFF: usize = 200_000;

/// The code delta a reviewer may want to read: `git diff` of the checkout against `base` (a
/// run's starting commit; HEAD when unknown), cut at 200 kB. Read-only; a `base` that isn't a
/// plain revision is refused so it can't act as an option.
pub fn diff(dir: &Path, base: Option<&str>) -> Result<String, String> {
    let base = base.filter(|b| !b.is_empty()).unwrap_or("HEAD");
    if base.starts_with('-') || !base.chars().all(|c| c.is_ascii_alphanumeric() || "/._~^@-".contains(c)) {
        return Err("not a revision".into());
    }
    let mut out = git(dir, &["diff", "--no-color", base, "--"]).ok_or("not a git checkout, or an unknown revision")?;
    if out.len() > MAX_DIFF {
        let mut n = MAX_DIFF;
        while !out.is_char_boundary(n) { n -= 1; }
        out.truncate(n);
        out.push_str("\n… diff cut here (too long to show)");
    }
    Ok(out)
}

/// Entries an agent (not the user) logged on this project at or after `since`.
/// Timestamps are all `YYYY-MM-DDTHH:MM:SSZ`, so they compare as strings.
pub fn handoffs(history: &[HistoryEntry], project_id: &str, since: &str) -> Vec<HistoryEntry> {
    history.iter().filter(|e| e.project_id == project_id && e.actor != "me" && e.at.as_str() >= since).cloned().collect()
}

pub fn review(dir: &Path, history: &[HistoryEntry], project_id: &str, item: Option<&str>, run: &Run) -> Review {
    let since = run.sent_back_at.clone().unwrap_or_else(|| run.started_at.clone());
    let now = head(dir);
    let mut truncated = false;
    let commits = match (&run.base, &now) {
        (Some(b), Some(h)) if b != h => {
            let range = format!("{b}..{h}");
            let n = format!("-{}", MAX_COMMITS + 1);
            let mut c: Vec<String> = git(dir, &["log", &n, "--format=%h %s", &range]).unwrap_or_default().lines().map(str::to_string).collect();
            truncated |= c.len() > MAX_COMMITS;
            c.truncate(MAX_COMMITS);
            c
        }
        _ => Vec::new(),
    };
    let mut changes: Vec<String> = if now.is_some() || run.base.is_some() {
        git(dir, &["status", "--porcelain"]).unwrap_or_default().lines().map(str::to_string).collect()
    } else {
        Vec::new()
    };
    truncated |= changes.len() > MAX_CHANGES;
    changes.truncate(MAX_CHANGES);
    let before_start = changes.iter().map(|c| crate::check::porcelain_path(c).to_string()).filter(|p| run.dirty_at_start.contains(p)).collect();
    Review { handoffs: handoffs(history, project_id, &since).into_iter().filter(|h| h.item_id.as_deref() == item).collect(), since, base: run.base.clone(), head: now, commits, changes, before_start, truncated }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::start::{Agent, Mode};
    use std::fs;
    use std::process::Command;

    #[test]
    fn diff_refuses_options_and_reads_changes() {
        let d = std::env::temp_dir().join(format!("hs-diff-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let g = |a: &[&str]| { Command::new("git").arg("-C").arg(&d).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(a).output().unwrap(); };
        g(&["init", "-q"]);
        fs::write(d.join("a"), "one\n").unwrap();
        g(&["add", "-A"]);
        g(&["commit", "-qm", "x"]);
        fs::write(d.join("a"), "one\ntwo\n").unwrap();
        assert!(diff(&d, None).unwrap().contains("+two"));
        assert!(diff(&d, Some("--output=/tmp/x")).is_err());
        assert!(diff(&d, Some("nope-rev")).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    fn entry(at: &str, actor: &str, project: &str) -> HistoryEntry {
        HistoryEntry { at: at.into(), actor: actor.into(), project_id: project.into(), item_id: None, tried: "t".into(), outcome: String::new(), next: String::new(), link: None, concerns: Vec::new() }
    }

    #[test]
    fn handoffs_are_this_rounds_agent_posts_only() {
        let h = [
            entry("2026-12-15T10:00:00Z", "claude", "p"), // before the round
            entry("2026-12-15T11:00:00Z", "me", "p"),     // the user's own note
            entry("2026-12-15T11:05:00Z", "codex", "q"),  // another project
            entry("2026-12-15T11:10:00Z", "claude", "p"),
        ];
        let got = handoffs(&h, "p", "2026-12-15T11:00:00Z");
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].at, "2026-12-15T11:10:00Z");
    }

    #[test]
    fn independent_outputs_keep_the_parent_running_and_retry_without_duplicate_cards() {
        let dir = std::env::temp_dir().join(format!("hs-review-parts-{}", uuid::Uuid::new_v4()));
        let store = Store::open(&dir.join("data")).unwrap();
        fs::write(dir.join("PLAN.md"), "## Ship\n- [ ] (doing) A1 Project deliverables\n").unwrap();
        let parent = QueueRef {
            project_id: "p".into(), item_id: Some("PLAN.md#A1".into()), label: "Project deliverables".into(),
            run: Some(Run {
                scheduled: false, agent: Agent::Codex, model: None, mode: Mode::Default, target: "hotswap:1".into(),
                pane: None, started_at: "2026-12-15T11:00:00Z".into(), base: None, sent_back_at: None, dirty_at_start: vec![],
            }),
            feedback: None, squad: None, par: None,
        };
        let post = |title, tried| {
            let mut handoff = entry("2026-12-15T11:10:00Z", "codex", "p");
            handoff.tried = tried;
            post_part(&store, &dir, &parent, title, handoff)
        };
        // A failed append leaves the plan as it was, so a retry can create the card.
        let history = store.dir().join("history.jsonl");
        fs::create_dir(&history).unwrap();
        assert!(post("Report", "failed".into()).is_err());
        assert_eq!(records::read(&dir).items.len(), 1);
        fs::remove_dir(&history).unwrap();

        assert_eq!(post("Report", "wrote the report".into()).unwrap(), "PLAN.md#A2");
        assert_eq!(post("Data export", "exported the data".into()).unwrap(), "PLAN.md#A3");
        assert_eq!(post("Report", "retry".into()).unwrap(), "PLAN.md#A2");
        let items = records::read(&dir).items;
        assert_eq!(items.iter().map(|i| i.status).collect::<Vec<_>>(), [Status::InProgress, Status::Review, Status::Review]);
        let history = store.history();
        assert!(review(&dir, &history, "p", parent.item_id.as_deref(), parent.run.as_ref().unwrap()).handoffs.is_empty());
        let snapshots = store.reviews();
        assert_eq!(snapshots.len(), 2);
        assert_eq!(latest(&snapshots, "p", "A2").unwrap().review.handoffs[0].tried, "wrote the report");
        assert_eq!(latest(&snapshots, "p", "A3").unwrap().review.handoffs[0].tried, "exported the data");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn lists_commits_since_base_and_uncommitted_files() {
        let dir = std::env::temp_dir().join("hotswap-tests-review");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let g = |args: &[&str]| {
            let ok = Command::new("git").arg("-C").arg(&dir).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).status().unwrap().success();
            assert!(ok, "git {args:?}");
        };
        g(&["init", "-q"]);
        fs::write(dir.join("a"), "1").unwrap();
        g(&["add", "a"]);
        g(&["commit", "-qm", "base"]);
        let base = head(&dir).unwrap();
        fs::write(dir.join("a"), "2").unwrap();
        g(&["commit", "-qam", "agent work"]);
        fs::write(dir.join("b"), "new").unwrap();

        let run = Run { scheduled: false, agent: Agent::Claude, model: None, mode: Mode::Default, target: "hotswap:1".into(), pane: None, started_at: "2026-12-15T11:00:00Z".into(), base: Some(base), sent_back_at: None, dirty_at_start: vec!["c".into()] };
        fs::write(dir.join("c"), "mine").unwrap();
        let r = review(&dir, &[], "p", None, &run);
        assert_eq!(r.commits.len(), 1);
        assert!(r.commits[0].ends_with(" agent work"));
        assert_eq!(r.changes, ["?? b", "?? c"]);
        assert_eq!(r.before_start, ["c"]);
        assert!(!r.truncated && r.handoffs.is_empty());
        // Nothing was written: HEAD moved only by our own commit, and b is still untracked.
        assert_eq!(r.head, head(&dir));
    }

    #[test]
    fn latest_snapshot_per_item() {
        let rv = Review { since: "s".into(), handoffs: vec![], base: None, head: None, commits: vec![], changes: vec![], before_start: vec![], truncated: false };
        let snap = |at: &str, p: &str, item: &str| Snapshot { at: at.into(), project_id: p.into(), item: item.into(), review: rv.clone() };
        let snaps = [snap("1", "p", "plan/PLAN.md#F1"), snap("2", "p", "plan/PLAN.md#F2"), snap("3", "p", "plan/PLAN.md#F1"), snap("4", "q", "plan/PLAN.md#F1")];
        assert_eq!(latest(&snaps, "p", "plan/PLAN.md#F1").map(|s| s.at.as_str()), Some("3"));
        assert_eq!(latest(&snaps, "p", "F2").map(|s| s.at.as_str()), Some("2"));
        assert!(latest(&snaps, "p", "F9").is_none());
        assert!(latest(&snaps, "p", "TASKS.md#F1").is_none());
        // Round-trips through the store's JSON lines.
        let back: Snapshot = serde_json::from_str(&serde_json::to_string(&snaps[0]).unwrap()).unwrap();
        assert_eq!(back, snaps[0]);
    }
}
