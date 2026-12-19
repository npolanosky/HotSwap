//! Linked cards (D87): a follow-up card keeps a reference to the earlier work it builds on.
//! Append-only `links.jsonl` in Hot Swap's data dir, so the board and `hotswap link` (agents)
//! both write without touching `state.json` or a repo. The last line for a pair wins; a
//! `removed` line takes a link back. Keys are item keys (`plan/PLAN.md#D19`) within one project.

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

const FILE: &str = "links.jsonl";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Link {
    pub at: String,
    /// `me`, `claude`, `codex`, …: who made it.
    pub actor: String,
    pub project_id: String,
    /// The later card (the follow-up).
    pub child: String,
    /// The earlier card it follows.
    pub parent: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub removed: bool,
}

pub fn append(data: &Path, link: &Link) -> io::Result<()> {
    if link.child == link.parent {
        return Err(io::Error::other("a card can't follow itself"));
    }
    let line = serde_json::to_string(link).map_err(io::Error::other)?;
    let mut f = OpenOptions::new().create(true).append(true).open(data.join(FILE))?;
    writeln!(f, "{line}")
}

/// The links in force, oldest first.
pub fn read(data: &Path) -> Vec<Link> {
    let Ok(text) = fs::read_to_string(data.join(FILE)) else { return Vec::new() };
    fold(text.lines().filter_map(|l| serde_json::from_str(l).ok()))
}

fn fold(lines: impl Iterator<Item = Link>) -> Vec<Link> {
    let mut out: Vec<Link> = Vec::new();
    for l in lines {
        out.retain(|o| !(o.project_id == l.project_id && o.child == l.child && o.parent == l.parent));
        if !l.removed {
            out.push(l);
        }
    }
    out
}

/// A card took a new id (it changed phase): its links follow it.
pub fn rename(data: &Path, project_id: &str, from: &str, to: &str, at: &str) -> io::Result<()> {
    for l in read(data).into_iter().filter(|l| l.project_id == project_id && (l.child == from || l.parent == from)) {
        append(data, &Link { at: at.into(), removed: true, ..l.clone() })?;
        let swap = |k: &str| if k == from { to.to_string() } else { k.to_string() };
        append(data, &Link { at: at.into(), child: swap(&l.child), parent: swap(&l.parent), ..l })?;
    }
    Ok(())
}

/// The earlier cards `item` follows, nearest first (parents, then theirs), each once, at most `max`.
pub fn ancestors(links: &[Link], project_id: &str, item: &str, max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut frontier = vec![item.to_string()];
    while !frontier.is_empty() && out.len() < max {
        let mut next = Vec::new();
        for k in &frontier {
            for l in links.iter().filter(|l| l.project_id == project_id && &l.child == k) {
                if l.parent != item && !out.contains(&l.parent) && out.len() < max {
                    out.push(l.parent.clone());
                    next.push(l.parent.clone());
                }
            }
        }
        frontier = next;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(child: &str, parent: &str, removed: bool) -> Link {
        Link { at: "t".into(), actor: "me".into(), project_id: "p".into(), child: child.into(), parent: parent.into(), removed }
    }

    #[test]
    fn last_line_wins_and_removal_drops() {
        let got = fold(vec![link("B", "A", false), link("C", "A", false), link("B", "A", true), link("B", "A", false), link("C", "A", true)].into_iter());
        assert_eq!(got, vec![link("B", "A", false)]);
    }

    #[test]
    fn ancestors_nearest_first_without_cycles() {
        let all = vec![link("C", "B", false), link("B", "A", false), link("A", "C", false), link("C", "X", false)];
        assert_eq!(ancestors(&all, "p", "C", 10), vec!["B", "X", "A"]);
        assert_eq!(ancestors(&all, "p", "C", 2), vec!["B", "X"]);
        assert_eq!(ancestors(&all, "q", "C", 10), Vec::<String>::new());
    }

    #[test]
    fn rename_and_self_link() {
        let dir = std::env::temp_dir().join("hotswap-tests-links");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        append(&dir, &link("plan#B", "plan#A", false)).unwrap();
        append(&dir, &link("plan#C", "plan#B", false)).unwrap();
        assert!(append(&dir, &link("plan#A", "plan#A", false)).is_err());
        rename(&dir, "p", "plan#B", "plan#B2", "t2").unwrap();
        let got: Vec<(String, String)> = read(&dir).into_iter().map(|l| (l.child, l.parent)).collect();
        assert_eq!(got, vec![("plan#B2".into(), "plan#A".into()), ("plan#C".into(), "plan#B2".into())]);
    }
}
