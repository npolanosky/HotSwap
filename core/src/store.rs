//! Hot Swap's own state: project ids, manual next steps, layout, console queue and
//! the append-only project history. Lives in the app data dir, never in a repo.
//!
//! Files (plain, versioned, so any front end or agent can read them):
//! - `state.json`: [`State`], rewritten atomically.
//! - `history.jsonl`: one [`HistoryEntry`] per line, append-only.
//! - `questions.jsonl`: agents' questions for you and your answers, append-only.
//! - `reviews.jsonl`: each handoff's review snapshot (F7), append-only.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const SCHEMA: u32 = 1;


#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectMeta {
    /// Stable id. Each machine maps it to its own folder (the key in `State::projects`).
    pub id: String,
    /// One-line next step set in Hot Swap (wins over anything read from the repo).
    pub next_step: Option<String>,
    pub hidden: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub supervisor_workspace: bool,
    pub external: bool,
    /// Shell colour set in Hot Swap (`red`, `blue`, …); wins over the folder's `.directory`.
    pub color: Option<String>,
    /// Board position `[x, z]`; `None` until placed.
    pub pos: Option<[f32; 2]>,
    /// Full resting pose `[x, y, z, qx, qy, qz, qw]` (stacked or fallen carts); wins over `pos`.
    pub pose: Option<[f32; 7]>,
    /// Seated in the parent group, even if another browser uses a shallower model.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub racked: bool,
    /// A group: its subfolders are listed as the projects (see `scan`). Only for top-level
    /// folders and the direct subfolders of a group.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub group: bool,
    /// How agents behave in this project (D20).
    #[serde(skip_serializing_if = "ProjectSettings::is_empty")]
    pub settings: ProjectSettings,
    /// For a group: how its shelf is laid out (D22).
    #[serde(skip_serializing_if = "GroupLayout::is_empty")]
    pub layout: GroupLayout,
}

/// A group's shelf grid: columns (top-level groups; the whole rack shares them), rows, and which
/// project stands in which cell, row by row (`None` = an empty cell).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct GroupLayout {
    pub cols: Option<u32>,
    pub rows: Option<u32>,
    pub order: Vec<Option<String>>,
    /// A top-level group's shelf turned on the floor by this many radians (D48); None = square.
    pub yaw: Option<f64>,
    /// Toppled over: 1 front, 2 back, 3 left, 4 right (in the shelf's own frame); None = standing.
    pub fallen: Option<u8>,
}

impl GroupLayout {
    pub fn is_empty(&self) -> bool {
        *self == GroupLayout::default()
    }
}

/// Project-level behaviour: instructions added to every run's prompt, the agent and model to
/// start with unless the card says otherwise, and how many agents may run at once.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectSettings {
    /// Markdown; goes into every prompt Start sends for this project.
    pub instructions: Option<String>,
    /// `claude`, `codex` or `ollama`.
    pub agent: Option<String>,
    pub model: Option<String>,
    /// Start refuses a new agent while this many are already running here. None = no limit.
    pub max_agents: Option<u32>,
    /// Show the Board's "Commit all" / "Deploy" buttons for this project (D41; off by default).
    pub commit_button: bool,
    pub deploy_button: bool,
    /// The picture on the cartridge label (D125): `att:<attachment id>` or `file:<path in the
    /// project>`; see `logo`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub logo: Option<String>,
}

impl ProjectSettings {
    pub fn is_empty(&self) -> bool {
        *self == ProjectSettings::default()
    }
}

/// A reference in the console. Never a copy of the backlog item.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QueueRef {
    pub project_id: String,
    #[serde(default)]
    pub item_id: Option<String>,
    /// Display text cached at queue time (the source may change later).
    #[serde(default)]
    pub label: String,
    /// Set once Start has run an agent on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<crate::start::Run>,
    /// A send-back note waiting for the next Start (its run's session had ended).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback: Option<String>,
    /// Run together (D5): the items a squad lead runs as one batch. None = a single run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub squad: Option<crate::start::Batch>,
    /// H2: parallel group from queue ordering. Items of one project sharing a tag touch separate
    /// files and may run at once (within the agent cap); None = serial within the project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub par: Option<String>,
}

/// App preferences. Unknown or missing values fall back to defaults.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub auto_route: bool,
    /// Theme id, e.g. `tokyo-night`. Front ends own the palettes.
    pub theme: String,
    /// Quiet click when a cartridge docks.
    pub sound: bool,
    /// A chime when the active run finishes and waits for review.
    pub done_sound: bool,
    /// Board camera `[rotation, tilt]` in degrees; `None` = the front end's default.
    pub camera: Option<[f64; 2]>,
    /// The angle Reset view returns to, `[rotation, tilt]`; `None` = the front end's default.
    pub default_view: Option<[f64; 2]>,
    /// Key bindings that differ from the defaults: action → key, e.g. `"tidy": "g"`.
    pub keys: BTreeMap<String, String>,
    /// Default permissions per agent for new runs: `"codex": "full"` (default / auto / full).
    pub agent_modes: BTreeMap<String, String>,
    /// Model id per agent; missing or empty uses the agent's own default.
    pub agent_models: BTreeMap<String, String>,
    /// Models the task autorouter must skip, grouped by provider.
    pub excluded_auto_models: BTreeMap<String, Vec<String>>,
    /// The projects folder; `None` = `~/Projects`. `HOTSWAP_ROOT` still wins. Read at startup.
    pub projects_root: Option<String>,
    /// The Ollama server agents use: `host`, `host:port` or a URL; `None` = this machine's.
    pub ollama_host: Option<String>,
    /// What drives Ollama runs (G7): `None` = Hot Swap's own loop, needing only Ollama;
    /// `codex` or `claude` hands them to that program (if installed).
    pub ollama_harness: Option<String>,
    /// What drives SubQ runs: `None` = Codex if installed, else Hot Swap's own loop; `builtin` forces the loop; `codex` requires Codex.
    pub subq_harness: Option<String>,
    /// Agents working at once across all projects before the queue waits (D102); `None` = the front end's default.
    pub max_active: Option<u32>,
    /// Which startable queued task the scheduler picks (D109): manual|simple|complex|newest|oldest|category|auto. `None` = queue order.
    pub queue_order: Option<String>,
    /// Scheduler hierarchy (D85): row (a task tier or `admin`) → levels of agents, best first.
    /// A later level is used only when no agent on an earlier one can start. Empty = defaults.
    pub hierarchy: BTreeMap<String, Vec<Vec<String>>>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { auto_route: false, theme: "hotswap".into(), sound: true, done_sound: true, camera: None, default_view: None, keys: BTreeMap::new(), agent_modes: BTreeMap::new(), agent_models: BTreeMap::new(), excluded_auto_models: BTreeMap::new(), projects_root: None, ollama_host: None, ollama_harness: None, subq_harness: None, max_active: None, queue_order: None, hierarchy: BTreeMap::new() }
    }
}

impl Settings {
    pub fn allows_auto_model(&self, agent: &str, model: Option<&str>, card_model: Option<&str>) -> bool {
        if let Some(model) = model.filter(|m| !m.is_empty()) {
            return card_model == Some(model) ||
                !self.excluded_auto_models.get(agent).is_some_and(|ids| ids.iter().any(|id| id == model));
        }
        // Letting the provider pick its default can select a model we meant to exclude.
        self.excluded_auto_models.get(agent).is_none_or(Vec::is_empty)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub version: u32,
    /// Saved with the launched run so an older board cannot requeue it after a restart.
    pub dispatches: u64,
    /// Folder name → meta, for this machine.
    pub projects: BTreeMap<String, ProjectMeta>,
    pub queue: Vec<QueueRef>,
    pub active: Option<QueueRef>,
    /// Runs going on beside the active slot (D30): started, then another item took the slot.
    /// Click one in the console to bring it back to the slot for review.
    pub also: Vec<QueueRef>,
    /// Lightweight side agents that should stay visible in the console, such as diagram updates.
    /// They are not part of the main queue or review flow.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub side_runs: Vec<QueueRef>,
    pub settings: Settings,
    /// The last Accept, so a slip can be undone: the item as it was in the active slot, and the
    /// plan item (`source#id`) the accept marked done, if it did.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo: Option<(QueueRef, Option<String>)>,
    /// Per-card extras set in Hot Swap, keyed `<project id>|<source>#<item id>`.
    pub item_prefs: BTreeMap<String, ItemPref>,
    /// Card creators, with the same keys as item_prefs.
    pub attribution: BTreeMap<String, crate::attribution::Attribution>,
    /// H10: how Hot Swap launched the sessions it started, so a matching one can take the next task.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub launches: Vec<crate::warm::Launch>,
}

/// A card's long description (Markdown) and the agent / model it should run with. Kept in Hot
/// Swap's data, not the plan, so it works for external projects too.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ItemPref {
    pub detail: Option<String>,
    /// `claude`, `codex` or `ollama`.
    pub agent: Option<String>,
    pub model: Option<String>,
    /// H11: start the project's Deploy once this card is accepted; cleared when it fires.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub deploy_after: bool,
}

impl ItemPref {
    pub fn is_empty(&self) -> bool {
        self.detail.is_none() && self.agent.is_none() && self.model.is_none() && !self.deploy_after
    }
}

impl Default for State {
    fn default() -> Self {
        State { version: SCHEMA, dispatches: 0, projects: BTreeMap::new(), queue: Vec::new(), active: None, also: Vec::new(), side_runs: Vec::new(), settings: Settings::default(), undo: None, item_prefs: BTreeMap::new(), attribution: BTreeMap::new(), launches: Vec::new() }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryEntry {
    /// UTC, `YYYY-MM-DDTHH:MM:SSZ`.
    pub at: String,
    /// `me`, `claude`, `codex`, `gang`, …
    pub actor: String,
    pub project_id: String,
    #[serde(default)]
    pub item_id: Option<String>,
    /// What was tried or changed.
    pub tried: String,
    /// Outcome or evidence.
    #[serde(default)]
    pub outcome: String,
    #[serde(default)]
    pub next: String,
    /// Commit, test result or Gang ticket.
    #[serde(default)]
    pub link: Option<String>,
    /// D134: what the agent flagged for the reviewer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub concerns: Vec<Concern>,
}

/// D134: a warning on a handoff. `kind` is `danger`, `conflict` or `alternative`
/// (app/src/concerns.js names them).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Concern {
    pub kind: String,
    pub text: String,
}

#[derive(Serialize, Deserialize)]
struct HistoryMove {
    project_id: String,
    from_item: String,
    to_item: String,
}

/// A folder typed or pasted as text, cleaned up (D29): surrounding spaces and one pair of quotes
/// (`"/my projects"`, as a shell or a file manager shows it) go, and `\ ` (a shell-escaped space)
/// becomes a space. Spaces inside the name are fine and kept.
pub fn clean_path_input(s: &str) -> String {
    let t = s.trim();
    let t = match (t.chars().next(), t.chars().last()) {
        (Some(a), Some(b)) if t.len() >= 2 && a == b && (a == '"' || a == '\'') => t[1..t.len() - 1].trim(),
        _ => t,
    };
    t.replace("\\ ", " ")
}

/// The projects folder: `HOTSWAP_ROOT`, else the setting (a leading `~/` expands), else `~/Projects`.
pub fn resolve_root(setting: Option<&str>) -> PathBuf {
    if let Some(p) = std::env::var_os("HOTSWAP_ROOT") {
        return clean_path_input(&p.to_string_lossy()).into();
    }
    root_from_setting(setting)
}

/// The folder a Settings › Projects folder entry means (without the `HOTSWAP_ROOT` override).
pub fn root_from_setting(setting: Option<&str>) -> PathBuf {
    let setting = setting.map(clean_path_input);
    let setting = setting.as_deref();
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_else(|| ".".into());
    match setting.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) if s == "~" => home,
        Some(s) if s.starts_with("~/") => home.join(&s[2..]),
        Some(s) => PathBuf::from(s),
        None => home.join("Projects"),
    }
}

/// `$HOTSWAP_DATA`, else the platform data dir + `hotswap`.
pub fn default_data_dir() -> PathBuf {
    if let Some(p) = std::env::var_os("HOTSWAP_DATA") {
        return p.into();
    }
    if cfg!(windows) {
        if let Some(p) = std::env::var_os("APPDATA") {
            return PathBuf::from(p).join("hotswap");
        }
    }
    if let Some(p) = std::env::var_os("XDG_DATA_HOME") {
        return PathBuf::from(p).join("hotswap");
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| ".".into());
    if cfg!(target_os = "macos") {
        return home.join("Library/Application Support/hotswap");
    }
    home.join(".local/share/hotswap")
}

/// A question an agent left for you.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Question {
    pub id: String,
    pub at: String,
    pub project_id: String,
    pub actor: String,
    /// Where the answer goes, when the agent's session is known.
    #[serde(default)]
    pub session_id: Option<String>,
    /// The plan item (`source#id`) the agent was working on, so its card shows as waiting on a
    /// decision (D36).
    #[serde(default)]
    pub item_id: Option<String>,
    pub text: String,
    /// `None` while waiting; empty if dismissed.
    #[serde(default)]
    pub answer: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Answer {
    answers: String,
    at: String,
    answer: String,
}

/// Current UTC time as `YYYY-MM-DDTHH:MM:SSZ`.
pub fn now_utc() -> String {
    utc(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64)
}

/// `YYYY-MM-DDTHH:MM:SSZ` back to unix seconds; None if it isn't that shape.
pub fn parse_utc(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 20 || b[10] != b'T' || b[19] != b'Z' {
        return None;
    }
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d, hh, mm, ss) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19)?);
    // Days-from-civil (Howard Hinnant).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146_097 + doe - 719_468) * 86_400 + hh * 3600 + mm * 60 + ss)
}

/// Unix seconds as `YYYY-MM-DDTHH:MM:SSZ` (no date crate needed).
pub fn utc(secs: i64) -> String {
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

pub struct Store {
    dir: PathBuf,
    pub state: State,
}

impl Store {
    pub fn open(dir: &Path) -> io::Result<Store> {
        fs::create_dir_all(dir)?;
        let path = dir.join("state.json");
        let state = match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("{}: {e}", path.display())))?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => State::default(),
            Err(e) => return Err(e),
        };
        let store = Store { dir: dir.to_path_buf(), state };
        store.publish_groups();
        Ok(store)
    }

    /// Tell the scanner which folders are groups (after loading, or after a change).
    pub fn publish_groups(&self) {
        crate::scan::set_groups(self.state.projects.iter().filter(|(_, m)| m.group).map(|(k, _)| k.clone()));
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Write `state.json` atomically (temp file + rename).
    pub fn save(&self) -> io::Result<()> {
        let tmp = self.dir.join("state.json.tmp");
        let text = serde_json::to_string_pretty(&self.state).map_err(io::Error::other)?;
        fs::write(&tmp, text)?;
        fs::rename(&tmp, self.dir.join("state.json"))
    }

    /// Give every folder an id. Folders that disappeared keep theirs (and their history).
    /// Returns true if anything was added.
    pub fn sync_projects<'a>(&mut self, names: impl IntoIterator<Item = &'a str>) -> bool {
        let mut changed = false;
        for name in names {
            if !self.state.projects.contains_key(name) {
                self.state.projects.insert(
                    name.to_string(),
                    ProjectMeta {
                        id: uuid::Uuid::new_v4().to_string(),
                        external: false,
                        ..Default::default()
                    },
                );
                changed = true;
            }
        }
        changed
    }

    /// Folder name and meta for a project id.
    pub fn by_id_mut(&mut self, id: &str) -> Option<(&String, &mut ProjectMeta)> {
        self.state.projects.iter_mut().find(|(_, m)| m.id == id)
    }

    pub fn by_id(&self, id: &str) -> Option<(&String, &ProjectMeta)> {
        self.state.projects.iter().find(|(_, m)| m.id == id)
    }

    fn history_path(&self) -> PathBuf {
        self.dir.join("history.jsonl")
    }

    /// Append one entry. Earlier entries are never rewritten.
    pub fn append_history(&self, entry: &HistoryEntry) -> io::Result<()> {
        let line = serde_json::to_string(entry).map_err(io::Error::other)?;
        let mut f = OpenOptions::new().create(true).append(true).open(self.history_path())?;
        writeln!(f, "{line}")
    }

    /// Attach existing history to the card's new key without rewriting concurrent CLI logs.
    pub fn move_item_history(&self, project_id: &str, from: &str, to: &str) -> io::Result<()> {
        if !self.history().iter().any(|entry| entry.project_id == project_id && entry.item_id.as_deref() == Some(from)) {
            return Ok(());
        }
        self.append_line("history.jsonl", &HistoryMove { project_id: project_id.into(), from_item: from.into(), to_item: to.into() })
    }

    fn append_line(&self, file: &str, value: &impl Serialize) -> io::Result<()> {
        let line = serde_json::to_string(value).map_err(io::Error::other)?;
        let mut f = OpenOptions::new().create(true).append(true).open(self.dir.join(file))?;
        writeln!(f, "{line}")
    }

    /// Record a question for the user. Empty text is refused.
    pub fn ask(&self, project_id: &str, actor: &str, session_id: Option<&str>, item_id: Option<&str>, text: &str) -> io::Result<Question> {
        let text = text.trim();
        if text.is_empty() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "empty question"));
        }
        let q = Question {
            id: uuid::Uuid::new_v4().to_string(),
            at: now_utc(),
            project_id: project_id.into(),
            actor: actor.into(),
            session_id: session_id.map(str::to_string),
            item_id: item_id.map(str::to_string),
            text: text.into(),
            answer: None,
        };
        self.append_line("questions.jsonl", &q)?;
        Ok(q)
    }

    /// Answer a question; an empty answer dismisses it.
    pub fn answer(&self, id: &str, answer: &str) -> io::Result<()> {
        self.append_line("questions.jsonl", &Answer { answers: id.into(), at: now_utc(), answer: answer.trim().into() })
    }

    /// Every question with its answer, oldest first.
    pub fn questions(&self) -> Vec<Question> {
        let text = fs::read_to_string(self.dir.join("questions.jsonl")).unwrap_or_default();
        let mut out: Vec<Question> = Vec::new();
        for line in text.lines() {
            if let Ok(q) = serde_json::from_str::<Question>(line) {
                out.push(q);
            } else if let Ok(a) = serde_json::from_str::<Answer>(line) {
                if let Some(q) = out.iter_mut().find(|q| q.id == a.answers) {
                    q.answer = Some(a.answer);
                }
            }
        }
        out
    }

    /// Every entry, oldest first. Unreadable lines are skipped, not fatal.
    /// Keep a run's review as it stood at its handoff (F7).
    pub fn append_review(&self, snap: &crate::review::Snapshot) -> io::Result<()> {
        self.append_line("reviews.jsonl", snap)
    }

    pub fn reviews(&self) -> Vec<crate::review::Snapshot> {
        let text = fs::read_to_string(self.dir.join("reviews.jsonl")).unwrap_or_default();
        text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }

    pub fn history(&self) -> Vec<HistoryEntry> {
        let Ok(text) = fs::read_to_string(self.history_path()) else {
            return Vec::new();
        };
        let mut entries: Vec<HistoryEntry> = Vec::new();
        for line in text.lines() {
            if let Ok(entry) = serde_json::from_str::<HistoryEntry>(line) {
                entries.push(entry);
            } else if let Ok(moved) = serde_json::from_str::<HistoryMove>(line) {
                for entry in &mut entries {
                    if entry.project_id == moved.project_id && entry.item_id.as_ref() == Some(&moved.from_item) {
                        entry.item_id = Some(moved.to_item.clone());
                    }
                }
            }
        }
        entries
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join("hotswap-tests-store").join(name);
        let _ = fs::remove_dir_all(&p);
        p
    }

    #[test]
    fn ids_layout_queue_and_next_step_survive_reopen() {
        let dir = tmp("reopen");
        let mut s = Store::open(&dir).unwrap();
        assert!(s.sync_projects(["alpha", "beta"]));
        assert!(!s.sync_projects(["alpha"]));
        let id = s.state.projects["alpha"].id.clone();
        {
            let (_, m) = s.by_id_mut(&id).unwrap();
            m.next_step = Some("fix the URL".into());
            m.pos = Some([1.0, 2.0]);
        }
        s.state.projects.get_mut("beta").unwrap().external = true;
        s.state.queue.push(QueueRef { project_id: id.clone(), item_id: None, label: "alpha".into(), run: None, feedback: None, squad: None, par: None });
        s.save().unwrap();

        let s2 = Store::open(&dir).unwrap();
        assert_eq!(s2.state, s.state);
        assert_eq!(s2.state.projects["alpha"].next_step.as_deref(), Some("fix the URL"));
        assert!(s2.state.projects["beta"].external);
        assert!(!s2.state.projects["alpha"].external);
    }

    #[test]
    fn questions_wait_until_answered() {
        let dir = tmp("questions");
        let s = Store::open(&dir).unwrap();
        fs::create_dir_all(&dir).unwrap();
        assert!(s.ask("p", "claude", None, None, "  ").is_err());
        let a = s.ask("p", "claude", Some("sid"), Some("plan/PLAN.md#A1"), "red or blue?").unwrap();
        s.ask("p", "codex", None, None, "ship it?").unwrap();
        s.answer(&a.id, "red").unwrap();
        let q = s.questions();
        assert_eq!((q[0].answer.as_deref(), q[1].answer.as_deref()), (Some("red"), None));
        assert_eq!((q[0].item_id.as_deref(), q[1].item_id.as_deref()), (Some("plan/PLAN.md#A1"), None));
    }

    #[test]
    fn failed_attempt_stays_after_later_success() {
        let dir = tmp("history");
        let s = Store::open(&dir).unwrap();
        let entry = |tried: &str, outcome: &str| HistoryEntry {
            at: now_utc(),
            actor: "me".into(),
            project_id: "p1".into(),
            item_id: Some("audio".into()),
            tried: tried.into(),
            outcome: outcome.into(),
            next: String::new(),
            link: None,
            concerns: Vec::new(),
        };
        s.append_history(&entry("preload click at start", "failed: iOS blocked first tap")).unwrap();
        s.append_history(&entry("init audio in tap handler", "works on Safari")).unwrap();
        let h = Store::open(&dir).unwrap().history();
        assert_eq!(h.len(), 2);
        assert!(h[0].outcome.starts_with("failed"));
        assert_eq!(h[1].outcome, "works on Safari");
    }

    #[test]
    fn typed_folders_are_cleaned_up() {
        assert_eq!(clean_path_input("  /srv/My Projects  "), "/srv/My Projects");
        assert_eq!(clean_path_input("\"/srv/My Projects\""), "/srv/My Projects");
        assert_eq!(clean_path_input("'~/My Projects'"), "~/My Projects");
        assert_eq!(clean_path_input("/srv/My\\ Projects"), "/srv/My Projects");
        assert_eq!(clean_path_input("\""), "\"");
        assert_eq!(resolve_root(Some("\"/srv/My Projects\"")), PathBuf::from("/srv/My Projects"));
    }

    #[test]
    fn utc_round_trips() {
        for t in [0, 86_399, 1_700_000_000, 1_766_000_000] {
            assert_eq!(parse_utc(&utc(t)), Some(t));
        }
        assert_eq!(parse_utc("nope"), None);
    }

    #[test]
    fn now_utc_is_iso_shaped() {
        let t = now_utc();
        assert_eq!(t.len(), 20);
        assert!(t.ends_with('Z') && t.as_bytes()[10] == b'T');
    }
}
