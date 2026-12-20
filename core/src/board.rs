//! The board as any front end sees it: one [`Card`] per folder, merged from the scan,
//! repo records and Hot Swap's own store. Desktop, VR or an HTTP client all use this.

use serde::Serialize;
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use crate::check::GitState;
use crate::directory::Shell;
use crate::records;
use crate::scan::scan;
use crate::store::{HistoryEntry, Store};

#[derive(Debug, Clone, Serialize)]
pub struct Card {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub path: PathBuf,
    pub shell: Shell,
    /// `override` (set in Hot Swap), `directory` (KDE `.directory`) or `none`.
    pub shell_source: &'static str,
    pub icon: Option<String>,
    pub git: GitState,
    /// Manual next step if set, else the repo's suggested one.
    pub next_step: Option<String>,
    /// `manual`, `records` or `none`.
    pub next_source: &'static str,
    pub open_items: usize,
    /// Current phase or milestone, from the records.
    pub active_phase: Option<String>,
    /// Uses the unified `plan/PLAN.md`.
    pub template: bool,
    pub done_items: usize,
    /// Record files found (e.g. `TASKS.md`).
    pub sources: Vec<String>,
    pub hidden: bool,
    pub external: bool,
    pub pos: Option<[f32; 2]>,
    pub pose: Option<[f32; 7]>,
    pub racked: bool,
    pub last_handoff: Option<HistoryEntry>,
    /// The Sandbox case (opens the sandbox board).
    pub case: bool,
    /// For a mini project, the case it sits in (`Sandbox`); shown only on that board.
    pub group: Option<String>,
    /// The group (or subgroup) this project sits in, by key: `Tools`, `Tools/CNC`.
    pub parent: Option<String>,
    /// A group folder: drawn as the area its projects sit in, not as a cartridge.
    pub is_group: bool,
    /// For a folder added from elsewhere (D28): where it really is. The board holds a link to it.
    pub linked: Option<String>,
    /// Unix seconds of the newest sign of work here: a commit, a plan edit, a handoff in Hot Swap
    /// (D27). None when there is none.
    pub last_active: Option<i64>,
    /// Folder mtime for cartridge aging when no recorded work or commit is available.
    pub folder_modified: Option<i64>,
    /// Unix seconds the folder was created (its birth time; None where the filesystem has none).
    /// For grouping the board by age (D127).
    pub created: Option<i64>,
    /// Project-level behaviour set in Hot Swap (D20).
    pub settings: crate::store::ProjectSettings,
    /// A group's shelf grid and cell order (D22).
    pub layout: crate::store::GroupLayout,
}

/// The newest of: the repo's last commit/checkout (`.git/logs/HEAD`), the plan and record files,
/// and the project's latest entry in Hot Swap's history.
fn last_active(dir: &Path, sources: &[String], handoff: Option<&HistoryEntry>) -> Option<i64> {
    let mut best = mtime(&dir.join(".git/logs/HEAD"));
    for s in sources {
        best = best.max(mtime(&dir.join(s)));
    }
    best.max(handoff.and_then(|h| crate::store::parse_utc(&h.at)))
}

fn birth(path: &Path) -> Option<i64> {
    std::fs::metadata(path).ok()?.created().ok()?
        .duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_secs() as i64)
}

fn mtime(path: &Path) -> Option<i64> {
    std::fs::metadata(path).ok()?.modified().ok()?
        .duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_secs() as i64)
}

/// Scan `root`, give new folders ids (saved), and build the cards.
pub fn build(store: &mut Store, root: &Path) -> io::Result<Vec<Card>> {
    let entries = scan(root)?;
    if store.sync_projects(entries.iter().map(|e| e.name.as_str())) {
        store.save()?;
    }

    let mut last: HashMap<String, HistoryEntry> = HashMap::new();
    for h in store.history() {
        last.insert(h.project_id.clone(), h); // oldest first, so the newest wins
    }

    let cards = std::thread::scope(|s| {
        let handles: Vec<_> = entries
            .into_iter()
            .map(|e| s.spawn(move || {
                let rec = records::read(&e.path);
                (e, rec)
            }))
            .collect();
        handles
            .into_iter()
            .map(|h| {
                let (e, rec) = h.join().expect("records thread panicked");
                let meta = store.state.projects[&e.name].clone();
                let override_shell = meta.color.as_deref().and_then(Shell::from_name);
                let manual = meta.next_step.clone().filter(|s| !s.trim().is_empty());
                let suggested = rec.suggested_next();
                let next_source = if manual.is_some() {
                    "manual"
                } else if suggested.is_some() {
                    "records"
                } else {
                    "none"
                };
                let open = rec.items.iter().filter(|i| i.status.is_open()).count();
                let linked = crate::browse::link_target(root, &e.name).map(|p| p.display().to_string());
                let active = last_active(&e.path, &rec.sources, last.get(&meta.id));
                let folder_modified = if active.is_none() && e.git.last_commit.is_none() {
                    mtime(&e.path)
                } else {
                    None
                };
                let created = birth(&e.path);
                Card {
                    active_phase: rec.active_phase.clone(),
                    description: rec.description.clone(),
                    template: rec.template,
                    last_handoff: last.get(&meta.id).cloned(),
                    id: meta.id,
                    next_step: manual.or(suggested),
                    next_source,
                    open_items: open,
                    done_items: rec.items.len() - open,
                    sources: rec.sources,
                    hidden: meta.hidden,
                    external: meta.external,
                    pos: meta.pos,
                    pose: meta.pose,
                    racked: meta.racked,
                    name: e.name,
                    path: e.path,
                    shell: override_shell.unwrap_or(e.shell),
                    shell_source: if override_shell.is_some() { "override" } else if e.icon.is_some() && e.shell != Shell::Neutral { "directory" } else { "none" },
                    icon: e.icon,
                    git: e.git,
                    case: e.case,
                    group: e.group,
                    parent: e.parent,
                    is_group: e.is_group,
                    settings: meta.settings.clone(),
                    last_active: active,
                    folder_modified,
                    created,
                    linked,
                    layout: meta.layout.clone(),
                }
            })
            .collect()
    });
    Ok(cards)
}

