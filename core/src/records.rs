//! Adapters for work records in a repo. See `docs/plan-template.md` for the unified format
//! (Delta-2's `plan/` folder + tori's `Active phase:` line). Older layouts are read too.
//!
//! Reading never changes anything. The writes (decision 0003) are [`set_status`], which rewrites
//! a single checklist line's checkbox and tag, [`add_item`], which adds one, and [`move_item`],
//! which moves one to another phase of the same file; each only if the file still says what it
//! said when it was read.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

/// Checklist files, best first. Every one that exists is read.
pub(crate) const TASK_FILES: &[&str] = &[
    "plan/PLAN.md", "PLAN.md", "TASKS.md", "TODO.md", "ROADMAP.md", "STATUS.md",
    "docs/status.md", "docs/PLAN.md", "docs/TASKS.md",
];
/// Session logs, best first. Only the first one found is used.
const LOG_FILES: &[&str] = &["plan/PROGRESS.md", "PROGRESS.md", "docs/log.md", "docs/PROGRESS.md", "CHANGELOG.md"];
const DECISION_DIRS: &[&str] = &["plan/decisions", "docs/decisions"];
const DECISION_FILES: &[&str] = &["docs/decisions.md", "DECISIONS.md"];
const NOTE_FILES: &[&str] = &["AGENTS.md", "CLAUDE.md"];
const MAX_BYTES: u64 = 1 << 20;
pub(crate) const MAX_TITLE: usize = 300;
const MAX_LOG: usize = 100; // the History tab shows 30; Review falls back on older ones (an item's entry)

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
pub enum Status {
    Ready,
    InProgress,
    Blocked,
    Review,
    Done,
}

impl Status {
    pub fn is_open(self) -> bool {
        self != Status::Done
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WorkItem {
    pub id: String,
    pub title: String,
    pub status: Status,
    /// Reason after `(blocked: …)`.
    pub note: Option<String>,
    /// Path relative to the project, e.g. `plan/PLAN.md`.
    pub source: String,
    /// 1-based line number in `source`.
    pub line: usize,
    /// The `##` heading it sits under (its phase or milestone).
    pub phase: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Phase {
    pub name: String,
    pub source: String,
    pub done_when: Option<String>,
    pub open: usize,
    pub done: usize,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LogEntry {
    pub date: Option<String>,
    pub title: String,
    /// First lines of the entry, bullets stripped.
    pub lines: Vec<String>,
    pub has_handoff: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Decision {
    pub title: String,
    pub status: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Records {
    /// What the project is, in a sentence or two (plan intro, README, agent notes, manifest).
    pub description: Option<String>,
    pub items: Vec<WorkItem>,
    pub phases: Vec<Phase>,
    /// Phases whose heading ends in `(archived)`, and their cards: kept out of `phases` and
    /// `items`, shown only on the kanban's Archived tab.
    pub archived: Vec<Phase>,
    pub archived_items: Vec<WorkItem>,
    /// From an `Active phase:` line, else the first phase with open items.
    pub active_phase: Option<String>,
    /// From an `Objective:` line.
    pub objective: Option<String>,
    /// From `Next target:` / `Next step:` in AGENTS.md or CLAUDE.md.
    pub next_target: Option<String>,
    /// Newest first.
    pub log: Vec<LogEntry>,
    pub log_source: Option<String>,
    pub decisions: Vec<Decision>,
    /// Files that were read.
    pub sources: Vec<String>,
    /// True when the project uses the unified `plan/PLAN.md`.
    pub template: bool,
}

impl Records {
    /// Suggested next step: something in progress, else the written `Objective:`, else the
    /// first open item of the active phase, else the first open item, else `Next target:`.
    pub fn suggested_next(&self) -> Option<String> {
        let ready = |i: &&WorkItem| i.status == Status::Ready;
        let title = |i: &WorkItem| i.title.clone();
        self.items
            .iter()
            .find(|i| i.status == Status::InProgress)
            .map(title)
            .or_else(|| self.objective.clone())
            .or_else(|| {
                let active = self.active_phase.as_deref()?;
                self.items.iter().filter(ready).find(|i| i.phase.as_deref() == Some(active)).map(title)
            })
            .or_else(|| self.items.iter().find(ready).map(title))
            .or_else(|| self.next_target.clone())
    }
}

// ---------- files ----------

/// Resolve `rel` under `dir`, matching each path component case-insensitively.
fn find_ci(dir: &Path, rel: &str) -> Option<PathBuf> {
    let mut cur = dir.to_path_buf();
    for part in rel.split('/') {
        let want = part.to_lowercase();
        let hit = fs::read_dir(&cur).ok()?.flatten().find(|e| e.file_name().to_string_lossy().to_lowercase() == want)?;
        cur = hit.path();
    }
    Some(cur)
}

fn read_small(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    fs::read_to_string(path).ok()
}

fn rel(dir: &Path, path: &Path) -> String {
    path.strip_prefix(dir).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

/// Every existing file of `list`, deduplicated (case-insensitive filesystems, symlinks).
fn existing(dir: &Path, list: &[&str]) -> Vec<(String, PathBuf)> {
    let mut seen = Vec::new();
    let mut out = Vec::new();
    for r in list {
        if let Some(p) = find_ci(dir, r) {
            let key = fs::canonicalize(&p).unwrap_or(p.clone());
            if p.is_file() && !seen.contains(&key) {
                seen.push(key);
                out.push((rel(dir, &p), p));
            }
        }
    }
    out
}

pub fn read(dir: &Path) -> Records {
    let mut rec = Records::default();
    let mut explicit_active = None;

    for (name, path) in existing(dir, TASK_FILES) {
        let Some(text) = read_small(&path) else { continue };
        if name.eq_ignore_ascii_case("plan/PLAN.md") {
            rec.template = true;
        }
        let parsed = parse_checklist(&text, &name);
        // Archived phases and their cards stay in the file (ids reserved) but aren't shown.
        let (gone, items): (Vec<_>, Vec<_>) = parsed.items.into_iter().partition(|i| i.phase.as_deref().is_some_and(is_archived));
        let (old, phases): (Vec<_>, Vec<_>) = parsed.phases.into_iter().partition(|p| is_archived(&p.name));
        rec.items.extend(items);
        rec.phases.extend(phases);
        rec.archived_items.extend(gone);
        rec.archived.extend(old);
        explicit_active = explicit_active.or(parsed.active_phase);
        rec.objective = rec.objective.take().or(parsed.objective);
        rec.sources.push(name);
    }

    for (name, path) in existing(dir, NOTE_FILES) {
        let Some(text) = read_small(&path) else { continue };
        if rec.next_target.is_none() {
            rec.next_target = parse_next_target(&text);
        }
        explicit_active = explicit_active.or_else(|| find_key(&text, ACTIVE_KEYS));
        rec.sources.push(name);
    }

    if let Some((name, path)) = existing(dir, LOG_FILES).into_iter().next() {
        if let Some(text) = read_small(&path) {
            rec.log = parse_log(&text);
            rec.log_source = Some(name.clone());
            rec.sources.push(name);
        }
    }

    for d in DECISION_DIRS {
        let Some(path) = find_ci(dir, d) else { continue };
        let Ok(rd) = fs::read_dir(&path) else { continue };
        let mut files: Vec<_> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "md")).collect();
        files.sort();
        for f in files {
            if let Some(text) = read_small(&f) {
                rec.decisions.push(parse_decision_file(&text, &rel(dir, &f)));
            }
        }
    }
    for (name, path) in existing(dir, DECISION_FILES) {
        if let Some(text) = read_small(&path) {
            rec.decisions.extend(text.lines().filter_map(|l| l.strip_prefix("## ")).map(|t| Decision {
                title: clean(t),
                status: None,
                source: name.clone(),
            }));
        }
    }

    rec.description = describe(dir);

    // Active phase: the explicit line if it names a phase, else the first phase with open items.
    let named = explicit_active.as_deref().and_then(|want| {
        let w = want.to_lowercase();
        rec.phases.iter().position(|p| {
            let n = p.name.to_lowercase();
            n.starts_with(&w) || w.starts_with(&n)
        })
    });
    // A named phase that's complete hands over to the next phase with open items after it. One with
    // no cards at all (G16: just added, to be filled) stays: it was chosen on purpose.
    let named = named.map(|i| match (rec.phases[i].open, rec.phases[i].done) {
        (0, 1..) => rec.phases[i + 1..].iter().position(|p| p.open > 0).map_or(i, |k| i + 1 + k),
        _ => i,
    });
    let idx = named.or_else(|| rec.phases.iter().position(|p| p.open > 0));
    if let Some(i) = idx {
        rec.phases[i].active = true;
        rec.active_phase = Some(rec.phases[i].name.clone());
    } else {
        rec.active_phase = explicit_active;
    }
    rec
}

// ---------- description ----------

const MAX_DESC: usize = 320;

/// Light markdown cleanup for one line of prose.
fn plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' | '`' | '_' if matches!(chars.peek(), Some(&n) if n == c) => {
                chars.next();
            }
            '*' | '`' => {}
            // [text](url) → text
            ']' if chars.peek() == Some(&'(') => {
                for n in chars.by_ref() {
                    if n == ')' {
                        break;
                    }
                }
            }
            '[' => {}
            _ => out.push(c),
        }
    }
    out
}

/// Agent-instruction preambles say what the file is for, not what the project is.
fn is_boilerplate(p: &str) -> bool {
    let l = p.to_lowercase();
    ["this file", "this folder", "this document", "context for", "these notes", "notes for"].iter().any(|s| l.starts_with(s))
        || ["claude code", "coding agents", "ai agents", "agents.md"].iter().any(|s| l.contains(s))
}

/// The first prose paragraph of a markdown file, optionally only under `## <section>`.
/// Skips headings, badges, images, HTML, tables, code, rules and `Key: value` status lines.
pub fn first_paragraph(text: &str, section: Option<&str>) -> Option<String> {
    let mut in_section = section.is_none();
    let mut in_code = false;
    let mut para: Vec<&str> = Vec::new();
    for raw in text.lines() {
        let t = raw.trim();
        if t.starts_with("```") {
            in_code = !in_code;
            continue;
        }
        if in_code {
            continue;
        }
        if let Some(h) = t.strip_prefix("## ") {
            if !para.is_empty() {
                break;
            }
            if let Some(want) = section {
                // `want` is a |-separated list of heading names
                let h = clean(h).to_lowercase();
                in_section = want.split('|').any(|w| h == w);
            }
            continue;
        }
        if !in_section {
            continue;
        }
        let lower = t.to_lowercase();
        let skip = t.starts_with('#') || t.starts_with('!') || t.starts_with("[!") || t.starts_with('<')
            || t.starts_with('|') || t.starts_with("---") || t.starts_with("- ") || t.starts_with("* ")
            || t.starts_with('>') || ACTIVE_KEYS.iter().chain(OBJECTIVE_KEYS).any(|k| lower.starts_with(k));
        if t.is_empty() || skip {
            if !para.is_empty() {
                if !is_boilerplate(&para.join(" ")) {
                    break;
                }
                para.clear(); // "This file gives Claude Code…": keep looking
            }
            continue;
        }
        para.push(t);
    }
    if is_boilerplate(&para.join(" ")) {
        para.clear();
    }
    let joined = plain(&para.join(" "));
    let joined = joined.trim();
    if joined.len() < 12 {
        return None;
    }
    let mut out: String = joined.chars().take(MAX_DESC).collect();
    if joined.chars().count() > MAX_DESC {
        // end on a word boundary
        if let Some(cut) = out.rfind(' ') {
            out.truncate(cut);
        }
        out.push('…');
    }
    Some(out)
}

/// `description = "…"` (Cargo.toml) or `"description": "…"` (package.json).
fn manifest_description(text: &str) -> Option<String> {
    text.lines().find_map(|l| {
        let t = l.trim().trim_start_matches('"');
        let rest = t.strip_prefix("description")?;
        let rest = rest.trim_start_matches('"').trim_start().strip_prefix([':', '='])?.trim();
        let v = rest.trim_end_matches(',').trim().trim_matches('"').trim();
        (v.len() >= 12).then(|| clean(v))
    })
}

const INTRO_HEADINGS: &str = "project|project overview|overview|about|what this is";

pub fn describe(dir: &Path) -> Option<String> {
    let read = |rel: &str| find_ci(dir, rel).and_then(|p| read_small(&p));
    // Prose above the first `##`: for plans and agent notes, later sections are instructions.
    let intro = |t: String| {
        let head = t.find("\n## ").map_or(t.as_str(), |i| &t[..i]);
        first_paragraph(head, None)
    };
    read("plan/PLAN.md").and_then(intro)
        .or_else(|| read("README.md").and_then(|t| first_paragraph(&t, None)))
        .or_else(|| read("AGENTS.md").and_then(|t| first_paragraph(&t, Some(INTRO_HEADINGS))))
        .or_else(|| read("CLAUDE.md").and_then(|t| first_paragraph(&t, Some(INTRO_HEADINGS))))
        .or_else(|| read("AGENTS.md").and_then(intro))
        .or_else(|| read("CLAUDE.md").and_then(intro))
        .or_else(|| ["Cargo.toml", "package.json", "pyproject.toml"].iter().find_map(|f| read(f).and_then(|t| manifest_description(&t))))
}

// ---------- parsing ----------

const ACTIVE_KEYS: &[&str] = &["active phase:", "current phase:", "current milestone:", "active milestone:", "active checkpoint:"];
const OBJECTIVE_KEYS: &[&str] = &["objective:", "current objective:"];

pub(crate) fn clean(s: &str) -> String {
    let s = plain(s.trim());
    let s = s.trim();
    let mut out: String = s.chars().take(MAX_TITLE).collect();
    if s.chars().count() > MAX_TITLE {
        out.push('…');
    }
    out
}

/// The value after a key: the bold or code span it starts with, else its first sentence.
/// `**Phase 5: X** (scoped to Y)` → `Phase 5: X`; `M2 is in progress. Steps…` → `M2 is in progress`.
fn key_value(s: &str) -> String {
    // `**Key:** value`: the `**` right after the key closes the key's own bold.
    let s = s.strip_prefix("**").filter(|r| r.starts_with(' ')).unwrap_or(s).trim();
    for mark in ["**", "`"] {
        if let Some(inner) = s.strip_prefix(mark).and_then(|r| r.split_once(mark)) {
            return clean(inner.0);
        }
    }
    clean(s.split_once(". ").map_or(s, |(a, _)| a))
}

/// `Active phase: **Phase 2: x**` anywhere in the first 60 lines, bullets allowed.
fn find_key(text: &str, keys: &[&str]) -> Option<String> {
    for raw in text.lines().take(60) {
        let line = raw.trim().trim_start_matches(['-', '*', '>', ' ']);
        let lower = line.to_lowercase();
        for key in keys {
            if lower.starts_with(key) {
                let v = key_value(&line[key.len()..]);
                if !v.is_empty() {
                    return Some(v);
                }
            }
        }
    }
    None
}

/// `A1`, `B12`, `M0`, `C3a`: one to three capitals, digits, optional lowercase letter.
fn leading_id(title: &str) -> Option<String> {
    let token = title.split_whitespace().next()?;
    let token = token.trim_matches(|c: char| c == '*' || c == ':' || c == '.' || c == ',');
    let caps = token.chars().take_while(|c| c.is_ascii_uppercase()).count();
    let rest = &token[caps..];
    let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
    let tail = &rest[digits..];
    let ok = (1..=3).contains(&caps)
        && digits > 0
        && (tail.is_empty() || (tail.len() == 1 && tail.chars().all(|c| c.is_ascii_lowercase())));
    ok.then(|| token.to_string())
}

/// FNV-1a over the normalized title: stable across runs, machines and status changes.
fn hash_id(title: &str) -> String {
    let mut h: u32 = 0x811c9dc5;
    for b in title.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ").bytes() {
        h ^= b as u32;
        h = h.wrapping_mul(0x01000193);
    }
    format!("h{h:08x}")
}

/// One checklist line, split into parts so it can be rewritten exactly.
struct Line<'a> {
    /// Leading whitespace and bullet, e.g. `  - `.
    lead: &'a str,
    status: Status,
    note: Option<String>,
    /// Text after the checkbox and status tag, as written.
    rest: &'a str,
}

fn parse_line(raw: &str) -> Option<Line<'_>> {
    let indent = raw.len() - raw.trim_start().len();
    let t = &raw[indent..];
    let after_bullet = t.strip_prefix("- ").or_else(|| t.strip_prefix("* "))?;
    let lead = &raw[..indent + 2];
    let (done, after_box) = if let Some(r) = after_bullet.strip_prefix("[ ]") {
        (false, r)
    } else if let Some(r) = after_bullet.strip_prefix("[x]").or_else(|| after_bullet.strip_prefix("[X]")) {
        (true, r)
    } else {
        return None;
    };
    let body = after_box.trim_start();
    let mut status = if done { Status::Done } else { Status::Ready };
    let mut note = None;
    let mut rest = body;
    if let Some(inner) = body.strip_prefix('(').and_then(|b| b.split_once(')')) {
        let (tag, after) = inner;
        let lower = tag.trim().to_lowercase();
        let tagged = match lower.as_str() {
            "doing" | "in progress" | "wip" | "active" => Some(Status::InProgress),
            "review" | "in review" => Some(Status::Review),
            l if l == "blocked" || l.starts_with("blocked:") => {
                note = tag.split_once(':').map(|(_, n)| n.trim().to_string()).filter(|n| !n.is_empty());
                Some(Status::Blocked)
            }
            _ => None,
        };
        if let Some(s) = tagged {
            if !done {
                status = s;
            }
            rest = after.trim_start();
        } else {
            note = None;
        }
    }
    Some(Line { lead, status, note, rest })
}

pub struct Parsed {
    pub items: Vec<WorkItem>,
    pub phases: Vec<Phase>,
    pub active_phase: Option<String>,
    pub objective: Option<String>,
}

pub fn parse_checklist(text: &str, source: &str) -> Parsed {
    let mut items = Vec::new();
    let mut phases: Vec<Phase> = Vec::new();
    let mut phase: Option<String> = None;
    let mut seen = std::collections::HashSet::new();
    let mut in_code = false;
    for (n, raw) in text.lines().enumerate() {
        let trimmed = raw.trim_start();
        if trimmed.starts_with("```") {
            in_code = !in_code;
            continue;
        }
        if in_code {
            continue;
        }
        if let Some(h) = trimmed.strip_prefix("## ") {
            phase = Some(clean(h));
            continue;
        }
        let lower = trimmed.to_lowercase();
        if let (Some(p), true) = (&phase, lower.starts_with("done when:")) {
            // A `Done when:` line makes a heading a phase even before it has cards (a new phase).
            let when = clean(&trimmed["done when:".len()..]);
            ensure_phase(&mut phases, p, source).done_when = (!when.is_empty()).then_some(when);
            continue;
        }
        let Some(line) = parse_line(raw) else { continue };
        let title = clean(line.rest);
        if title.is_empty() {
            continue;
        }
        let mut id = leading_id(&title).unwrap_or_else(|| hash_id(&title));
        // Ids repeat in some files ("B2 leftovers" after "B2"): keep them unique and stable.
        let base = id.clone();
        let mut k = 2;
        while !seen.insert(id.clone()) {
            id = format!("{base}~{k}");
            k += 1;
        }
        if let Some(p) = &phase {
            let ph = ensure_phase(&mut phases, p, source);
            if line.status.is_open() { ph.open += 1 } else { ph.done += 1 }
        }
        items.push(WorkItem {
            id,
            title,
            status: line.status,
            note: line.note,
            source: source.to_string(),
            line: n + 1,
            phase: phase.clone(),
        });
    }
    // Headings with neither checklist items nor a `Done when:` line aren't phases.
    phases.retain(|p| p.open + p.done > 0 || has_done_when(text, &p.name));
    Parsed {
        items,
        phases,
        active_phase: find_key(text, ACTIVE_KEYS),
        objective: find_key(text, OBJECTIVE_KEYS),
    }
}

fn ensure_phase<'a>(phases: &'a mut Vec<Phase>, name: &str, source: &str) -> &'a mut Phase {
    if let Some(i) = phases.iter().position(|p| p.name == name && p.source == source) {
        return &mut phases[i];
    }
    phases.push(Phase { name: name.to_string(), source: source.to_string(), done_when: None, open: 0, done: 0, active: false });
    phases.last_mut().unwrap()
}

pub fn parse_next_target(text: &str) -> Option<String> {
    find_key(text, &["next target:", "next step:"]).or_else(|| {
        // also mid-line, e.g. "- Next target: `0.2.0`" after other text
        text.lines().find_map(|l| {
            let lower = l.to_lowercase();
            let pos = lower.find("next target:")?;
            let v = clean(&l[pos + "next target:".len()..]);
            (!v.is_empty()).then_some(v)
        })
    })
}

fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 10 && b[..4].iter().all(u8::is_ascii_digit) && b[4] == b'-' && b[5..7].iter().all(u8::is_ascii_digit) && b[7] == b'-' && b[8..10].iter().all(u8::is_ascii_digit)
}

/// `## 2026-11-25: title` sections (Delta-2 PROGRESS.md, tori log.md). Newest first.
pub fn parse_log(text: &str) -> Vec<LogEntry> {
    let mut out: Vec<LogEntry> = Vec::new();
    for raw in text.lines() {
        if let Some(h) = raw.strip_prefix("## ") {
            let h = h.trim().trim_start_matches(['[', 'v']);
            let (date, title) = if is_date(h) {
                let rest = h[10..].trim_start_matches([']', ':', ' ', '-', '—', '(']).trim();
                (Some(h[..10].to_string()), clean(if rest.is_empty() { &h[..10] } else { rest }))
            } else {
                (None, clean(h))
            };
            out.push(LogEntry { date, title, lines: Vec::new(), has_handoff: false });
            continue;
        }
        let Some(e) = out.last_mut() else { continue };
        let t = raw.trim();
        if t.starts_with('#') && t.to_lowercase().contains("handoff") {
            e.has_handoff = true;
            continue;
        }
        if t.is_empty() || t.starts_with('#') || e.lines.len() >= 8 {
            continue;
        }
        e.lines.push(clean(t.trim_start_matches(['-', '*', ' '])));
    }
    // Oldest-first files (some changelogs): flip when every entry is dated.
    if out.len() > 1 && out.iter().all(|e| e.date.is_some()) && out.first().unwrap().date < out.last().unwrap().date {
        out.reverse();
    }
    out.truncate(MAX_LOG);
    out
}

fn parse_decision_file(text: &str, source: &str) -> Decision {
    let title = text.lines().find_map(|l| l.strip_prefix("# ")).map(clean).unwrap_or_else(|| source.to_string());
    let status = text.lines().find_map(|l| {
        let l = l.trim();
        let rest = l.strip_prefix("**Status:**").or_else(|| l.strip_prefix("Status:"))?;
        Some(clean(rest))
    });
    Decision { title, status, source: source.to_string() }
}

// ---------- the one write ----------

#[derive(Debug)]
pub enum WriteError {
    NotFound,
    Changed,
    Io(std::io::Error),
}

impl std::fmt::Display for WriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WriteError::NotFound => write!(f, "that item is no longer in the file; rescan"),
            WriteError::Changed => write!(f, "the file changed since it was read; rescan and try again"),
            WriteError::Io(e) => write!(f, "{e}"),
        }
    }
}

/// Rewrite one checklist line's checkbox and status tag. The title text is kept as written.
/// `expect_line` is the line number the caller saw; if the item moved, the write is refused.
pub fn set_status(dir: &Path, source: &str, item_id: &str, expect_line: usize, status: Status, note: Option<&str>) -> Result<WorkItem, WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let item = parse_checklist(&text, source).items.into_iter().find(|i| i.id == item_id).ok_or(WriteError::NotFound)?;
    if item.line != expect_line {
        return Err(WriteError::Changed);
    }
    let out = restatus(&text, source, item_id, status, note)?;
    write_atomic(&path, &out)?;
    parse_checklist(&out, source).items.into_iter().find(|i| i.id == item_id).ok_or(WriteError::NotFound)
}

/// `text` with one item's checkbox and tag rewritten (its title kept as written).
fn restatus(text: &str, source: &str, item_id: &str, status: Status, note: Option<&str>) -> Result<String, WriteError> {
    let item = parse_checklist(text, source).items.into_iter().find(|i| i.id == item_id).ok_or(WriteError::NotFound)?;
    let mut out = String::with_capacity(text.len() + 16);
    for (n, chunk) in text.split_inclusive('\n').enumerate() {
        if n + 1 != item.line {
            out.push_str(chunk);
            continue;
        }
        let body = chunk.trim_end_matches(['\n', '\r']);
        let ending = &chunk[body.len()..];
        let line = parse_line(body).ok_or(WriteError::Changed)?;
        let note = note.map(str::trim).filter(|n| !n.is_empty()).map(str::to_string).or(line.note.clone());
        out.push_str(&format!("{}{} {}{ending}", line.lead, checkbox_and_tag(status, note.as_deref()), line.rest));
    }
    Ok(out)
}

/// Commit just one item's status change (Accept marks it done, decision 0010): the commit is
/// HEAD's copy of `source` with only that line changed, built on a private index, so other
/// uncommitted or staged changes stay out of it and stay as they were. Returns the short hash,
/// or None when there's nothing to commit (no commits yet, file not tracked, item not in HEAD's
/// copy, or HEAD's copy already says so).
pub fn commit_status(dir: &Path, source: &str, item_id: &str, status: Status, message: &str) -> Result<Option<String>, String> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let run = |args: &[&str], env: Option<(&str, &Path)>, input: Option<&[u8]>| -> Result<String, String> {
        let mut c = Command::new("git");
        c.arg("-C").arg(dir).args(args).stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
        if let Some((k, v)) = env {
            c.env(k, v);
        }
        let mut child = c.spawn().map_err(|e| e.to_string())?;
        if let Some(bytes) = input {
            child.stdin.take().expect("piped").write_all(bytes).map_err(|e| e.to_string())?;
        }
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!("git {}: {}", args[0], String::from_utf8_lossy(&out.stderr).trim()));
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    };
    let run = |args: &[&str], env: Option<(&str, &Path)>, input: Option<&[u8]>| run(args, env, input).map(|o| o.trim_end().to_string());
    let Some(head) = crate::check::head(dir) else { return Ok(None) };
    // HEAD's entry for the file: mode and blob.
    let entry = run(&["ls-tree", "HEAD", "--", source], None, None)?;
    let Some((meta, _)) = entry.split_once('\t') else { return Ok(None) };
    let mut f = meta.split_whitespace();
    let (mode, old_blob) = (f.next().unwrap_or("100644").to_string(), f.nth(1).unwrap_or("").to_string());
    if old_blob.is_empty() {
        return Ok(None);
    }
    // The file exactly as committed (not trimmed).
    let old = {
        let out = std::process::Command::new("git").arg("-C").arg(dir).args(["cat-file", "blob", &old_blob]).output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Ok(None);
        }
        String::from_utf8(out.stdout).map_err(|_| "the plan file isn't UTF-8".to_string())?
    };
    let Ok(new) = restatus(&old, source, item_id, status, None) else { return Ok(None) };
    if new == old {
        return Ok(None);
    }
    let blob = run(&["hash-object", "-w", "--stdin"], None, Some(new.as_bytes()))?;
    let git_dir = PathBuf::from(run(&["rev-parse", "--absolute-git-dir"], None, None)?);
    let index = git_dir.join("hotswap-index");
    let _ = fs::remove_file(&index);
    let built = (|| {
        let env = Some(("GIT_INDEX_FILE", index.as_path()));
        run(&["read-tree", "HEAD"], env, None)?;
        run(&["update-index", "--cacheinfo", &format!("{mode},{blob},{source}")], env, None)?;
        run(&["write-tree"], env, None)
    })();
    let _ = fs::remove_file(&index);
    let tree = built?;
    let commit = run(&["commit-tree", &tree, "-p", &head, "-m", message], None, None)?;
    run(&["update-ref", "-m", message, "HEAD", &commit, &head], None, None)?;
    // The real index still holds the old blob for the file unless you staged something there:
    // move it on, so the commit doesn't show as a staged revert.
    let staged = run(&["ls-files", "-s", "--", source], None, None)?;
    if staged.split_whitespace().nth(1) == Some(old_blob.as_str()) {
        run(&["update-index", "--cacheinfo", &format!("{mode},{blob},{source}")], None, None)?;
    }
    Ok(Some(commit.chars().take(7).collect()))
}

/// `[ ] (doing)` and friends, as the kanban writes them.
fn checkbox_and_tag(status: Status, note: Option<&str>) -> String {
    let tag = match status {
        Status::InProgress => " (doing)".to_string(),
        Status::Review => " (review)".to_string(),
        Status::Blocked => match note {
            Some(n) => format!(" (blocked: {n})"),
            None => " (blocked)".to_string(),
        },
        Status::Ready | Status::Done => String::new(),
    };
    format!("{}{tag}", if status == Status::Done { "[x]" } else { "[ ]" })
}

fn write_atomic(path: &Path, text: &str) -> Result<(), WriteError> {
    let tmp = path.with_extension("md.hotswap-tmp");
    fs::write(&tmp, text).map_err(WriteError::Io)?;
    fs::rename(&tmp, path).map_err(WriteError::Io)
}

/// The next free id for a card in `phase`: the phase's letter and one past the highest number
/// with that letter anywhere in the file. The letter is the one the phase's ids already use
/// (the most common); a phase without ids takes the letter of its place among the phases
/// (A for the first, B for the second, …), or the next one no other phase uses. None when no
/// card in the file has an id.
fn next_id(text: &str, items: &[WorkItem], phase: Option<&str>, avoid: &[String]) -> Option<String> {
    let split = |id: &str| -> Option<(String, u32)> {
        let id = leading_id(id)?;
        let caps: String = id.chars().take_while(|c| c.is_ascii_uppercase()).collect();
        let n = id[caps.len()..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().ok()?;
        Some((caps, n))
    };
    let letter_of = |phase: Option<&str>| -> Option<String> {
        let mut counts: Vec<(String, usize)> = Vec::new();
        for (caps, _) in items.iter().filter(|i| i.phase.as_deref() == phase).filter_map(|i| split(&i.title)) {
            match counts.iter_mut().find(|(c, _)| *c == caps) {
                Some(e) => e.1 += 1,
                None => counts.push((caps, 1)),
            }
        }
        Some(counts.into_iter().max_by_key(|(_, n)| *n)?.0)
    };
    let prefix = match letter_of(phase) {
        Some(p) => p,
        None => {
            let phase = phase?;
            items.iter().find_map(|i| split(&i.title))?;
            // The phases in file order, from the first one that holds a card.
            let mut in_code = false;
            let headings: Vec<String> = text
                .lines()
                .filter_map(|l| {
                    let t = l.trim_start();
                    if t.starts_with("```") {
                        in_code = !in_code;
                    }
                    (!in_code).then(|| t.strip_prefix("## ").map(clean)).flatten()
                })
                .collect();
            let first = headings.iter().position(|h| items.iter().any(|i| i.phase.as_deref() == Some(h.as_str())))?;
            let at = headings[first..].iter().position(|h| h == phase)?;
            let taken: Vec<String> = headings.iter().filter(|h| h.as_str() != phase).filter_map(|h| letter_of(Some(h))).collect();
            (at..26).map(|k| ((b'A' + k as u8) as char).to_string()).find(|l| !taken.contains(l))?
        }
    };
    // `avoid`: ids used before (history, the console) that may no longer be in the file, so a new
    // card never takes over a removed card's id and inherits its run, review or queue entry.
    let max = items.iter().filter_map(|i| split(&i.title)).chain(avoid.iter().filter_map(|a| split(a.rsplit('#').next().unwrap_or(a)))).filter(|(c, _)| *c == prefix).map(|(_, n)| n).max().unwrap_or(0);
    Some(format!("{prefix}{}", max + 1))
}

/// Add a card: one new checklist line at the end of `phase` (None: a file without `##` phases) (after its last item, or under the
/// heading and its `Done when:` line when it has none). It gets the phase's next free id unless
/// the title starts with one. `expect_items` is how many items the caller saw in that phase;
/// if that changed, the write is refused.
pub fn add_item(dir: &Path, source: &str, phase: Option<&str>, title: &str, status: Status, note: Option<&str>, expect_items: usize) -> Result<WorkItem, WriteError> {
    add_item_avoiding(dir, source, phase, title, status, note, expect_items, &[])
}

/// `add_item` that also skips ids in `avoid` (ids that were used before and may still be
/// referenced: from history, the console, a review).
#[allow(clippy::too_many_arguments)]
pub fn add_item_avoiding(dir: &Path, source: &str, phase: Option<&str>, title: &str, status: Status, note: Option<&str>, expect_items: usize, avoid: &[String]) -> Result<WorkItem, WriteError> {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() {
        return Err(WriteError::Io(std::io::Error::new(std::io::ErrorKind::InvalidInput, "the card needs a title")));
    }
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let parsed = parse_checklist(&text, source);
    let in_phase: Vec<&WorkItem> = parsed.items.iter().filter(|i| i.phase.as_deref() == phase).collect();
    if in_phase.len() != expect_items {
        return Err(WriteError::Changed);
    }
    let crlf = text.contains("\r\n");
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let title = match (leading_id(&title), next_id(&text, &parsed.items, phase, avoid)) {
        (None, Some(id)) => format!("{id} {title}"),
        _ => title,
    };
    let note = note.map(str::trim).filter(|n| !n.is_empty());
    let body = format!("{} {title}", checkbox_and_tag(status, note));

    place(&mut lines, &in_phase, phase, &[body])?;

    let nl = if crlf { "\r\n" } else { "\n" };
    let mut out = lines.join(nl);
    if text.ends_with('\n') {
        out.push_str(nl);
    }
    write_atomic(&path, &out)?;
    let added = parse_checklist(&out, source);
    let n = added.items.iter().filter(|i| i.phase.as_deref() == phase).count();
    if n != expect_items + 1 {
        return Err(WriteError::Changed);
    }
    added.items.into_iter().filter(|i| i.phase.as_deref() == phase).last().ok_or(WriteError::NotFound)
}

/// Put a card's lines at the end of `phase`: after its last item, in the bullet and indent of
/// its first item; or under the heading (and its `Done when:` line) when it has none.
/// `block[0]` is the card's line without its bullet; the rest are its sub-lines, indented
/// relative to it.
fn place(lines: &mut Vec<String>, in_phase: &[&WorkItem], phase: Option<&str>, block: &[String]) -> Result<(), WriteError> {
    let with_lead = |lead: &str| -> Vec<String> {
        let pad = " ".repeat(lead.len() - lead.trim_start().len());
        let mut out = vec![format!("{lead}{}", block[0])];
        out.extend(block[1..].iter().map(|l| if l.trim().is_empty() { l.clone() } else { format!("{pad}{l}") }));
        out
    };
    if let Some(last) = in_phase.last() {
        let first = &lines[in_phase[0].line - 1];
        let lead = parse_line(first).map(|l| l.lead.to_string()).unwrap_or_else(|| "- ".into());
        lines.splice(last.line..last.line, with_lead(&lead));
        return Ok(());
    }
    let phase = phase.ok_or(WriteError::NotFound)?;
    let mut in_code = false;
    let heading = lines
        .iter()
        .position(|l| {
            let t = l.trim_start();
            if t.starts_with("```") {
                in_code = !in_code;
            }
            !in_code && t.strip_prefix("## ").is_some_and(|h| clean(h) == phase)
        })
        .ok_or(WriteError::NotFound)?;
    let end = lines[heading + 1..].iter().position(|l| l.trim_start().starts_with("## ")).map_or(lines.len(), |i| heading + 1 + i);
    let anchor = lines[heading + 1..end].iter().position(|l| l.trim_start().to_lowercase().starts_with("done when:")).map_or(heading, |i| heading + 1 + i);
    let new = with_lead("- ");
    let n = new.len();
    lines.splice(anchor + 1..anchor + 1, std::iter::once(String::new()).chain(new));
    if lines.get(anchor + 2 + n).is_some_and(|l| !l.trim().is_empty()) {
        lines.insert(anchor + 2 + n, String::new());
    }
    Ok(())
}

/// Move a card to the end of another phase in the same file, with any lines indented under it
/// (its sub-items). The line itself is kept as written, id included. `expect_line` is the line
/// the caller saw; if the item moved, the write is refused.
pub fn move_item(dir: &Path, source: &str, item_id: &str, expect_line: usize, to_phase: &str) -> Result<WorkItem, WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let item = parse_checklist(&text, source).items.into_iter().find(|i| i.id == item_id).ok_or(WriteError::NotFound)?;
    if item.line != expect_line {
        return Err(WriteError::Changed);
    }
    if item.phase.as_deref() == Some(to_phase) {
        return Ok(item);
    }
    let crlf = text.contains("\r\n");
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let block = cut_block(&mut lines, item.line - 1)?;

    let rest = lines.join("\n");
    let parsed = parse_checklist(&rest, source);
    let in_phase: Vec<&WorkItem> = parsed.items.iter().filter(|i| i.phase.as_deref() == Some(to_phase)).collect();
    let mut block = block;
    let new_id = reletter(&mut block, &item, &rest, &parsed.items, to_phase).unwrap_or_else(|| item_id.to_string());
    place(&mut lines, &in_phase, Some(to_phase), &block)?;

    let nl = if crlf { "\r\n" } else { "\n" };
    let mut out = lines.join(nl);
    if text.ends_with('\n') {
        out.push_str(nl);
    }
    write_atomic(&path, &out)?;
    parse_checklist(&out, source).items.into_iter().find(|i| i.id == new_id).ok_or(WriteError::NotFound)
}

/// Remove a card and the lines indented under it, only while it is still on the expected line.
pub fn remove_item(dir: &Path, source: &str, item_id: &str, expect_line: usize) -> Result<(), WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let item = parse_checklist(&text, source).items.into_iter().find(|i| i.id == item_id).ok_or(WriteError::NotFound)?;
    if item.line != expect_line {
        return Err(WriteError::Changed);
    }
    let crlf = text.contains("\r\n");
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    cut_block(&mut lines, item.line - 1)?;
    let nl = if crlf { "\r\n" } else { "\n" };
    let mut out = lines.join(nl);
    if text.ends_with('\n') {
        out.push_str(nl);
    }
    write_atomic(&path, &out)
}

/// Set the file's `Active phase:` line to `phase` (bold kept if it was bold), or add one before
/// the first `##` heading when there's none. Refused unless `phase` is a heading in the file.
pub fn set_active_phase(dir: &Path, source: &str, phase: &str) -> Result<(), WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    if !parse_checklist(&text, source).phases.iter().any(|p| p.name == phase) {
        return Err(WriteError::NotFound);
    }
    let crlf = text.contains("\r\n");
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let key = lines.iter().take(60).position(|l| l.trim_start().to_lowercase().starts_with("active phase:"));
    match key {
        Some(i) => {
            let l = &lines[i];
            let lead = &l[..l.len() - l.trim_start().len()];
            let label = &l.trim_start()[..l.trim_start().find(':').unwrap()];
            let bold = l.contains("**");
            lines[i] = format!("{lead}{label}: {}", if bold { format!("**{phase}**") } else { phase.to_string() });
        }
        None => {
            let at = lines.iter().position(|l| l.trim_start().starts_with("## ")).unwrap_or(lines.len());
            lines.splice(at..at, [format!("Active phase: **{phase}**"), String::new()]);
        }
    }
    let nl = if crlf { "\r\n" } else { "\n" };
    let mut out = lines.join(nl);
    if text.ends_with('\n') {
        out.push_str(nl);
    }
    write_atomic(&path, &out)
}

/// A phase put away once all its cards were done: its heading ends in `(archived)`.
pub fn is_archived(phase: &str) -> bool {
    phase.trim_end().to_lowercase().ends_with("(archived)")
}

/// Index of each `## ` heading line (outside code blocks) with its cleaned name.
fn headings(lines: &[String]) -> Vec<(usize, String)> {
    let mut in_code = false;
    let mut out = Vec::new();
    for (i, l) in lines.iter().enumerate() {
        let t = l.trim_start();
        if t.starts_with("```") {
            in_code = !in_code;
        } else if !in_code {
            if let Some(h) = t.strip_prefix("## ") {
                out.push((i, clean(h)));
            }
        }
    }
    out
}

/// Whether the `##` section named `phase` has a `Done when:` line.
fn has_done_when(text: &str, phase: &str) -> bool {
    let lines: Vec<String> = text.lines().map(str::to_string).collect();
    let hs = headings(&lines);
    let Some(k) = hs.iter().position(|(_, n)| n == phase) else { return false };
    let end = hs.get(k + 1).map_or(lines.len(), |h| h.0);
    lines[hs[k].0 + 1..end].iter().any(|l| l.trim_start().to_lowercase().starts_with("done when:"))
}

fn invalid(msg: &str) -> WriteError {
    WriteError::Io(std::io::Error::new(std::io::ErrorKind::InvalidInput, msg.to_string()))
}

/// A phase name as typed: one line, trimmed; refused if empty or a heading the file already has.
fn phase_name(name: &str, hs: &[(usize, String)]) -> Result<String, WriteError> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = name.trim_start_matches('#').trim().to_string();
    if name.is_empty() {
        return Err(invalid("the phase needs a name"));
    }
    if hs.iter().any(|(_, n)| *n == clean(&name)) {
        return Err(invalid("the file already has a phase with that name"));
    }
    Ok(name)
}

fn write_lines(path: &Path, text: &str, lines: &[String]) -> Result<(), WriteError> {
    write_atomic(path, &join_lines(text, lines))
}

fn join_lines(text: &str, lines: &[String]) -> String {
    let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut out = lines.join(nl);
    if text.ends_with('\n') {
        out.push_str(nl);
    }
    out
}

/// Index of the phase the `Active phase:` line names (matched as `read` does), if any.
fn named_active(text: &str, phases: &[Phase]) -> Option<usize> {
    let w = find_key(text, ACTIVE_KEYS)?.to_lowercase();
    phases.iter().position(|p| {
        let n = p.name.to_lowercase();
        n.starts_with(&w) || w.starts_with(&n)
    })
}

/// Add a phase: a `## name` heading and an empty `Done when:` line (which makes it a phase
/// before it has cards), after the section of phase `after`, or at the end of the file. Card
/// ids don't change: a card's letter stays with it, and the new phase's first card takes the
/// next free letter.
pub fn add_phase(dir: &Path, source: &str, after: Option<&str>, name: &str) -> Result<Phase, WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let hs = headings(&lines);
    let name = phase_name(name, &hs)?;
    let at = match after {
        Some(a) => {
            let k = hs.iter().position(|(_, n)| n == a).ok_or(WriteError::NotFound)?;
            hs.get(k + 1).map_or(lines.len(), |h| h.0)
        }
        None => lines.len(),
    };
    // Trim the blank lines before the insertion point, then one blank line on each side.
    let mut at = at;
    while at > 0 && lines[at - 1].trim().is_empty() {
        lines.remove(at - 1);
        at -= 1;
    }
    let mut block = vec![String::new(), format!("## {name}"), String::new(), "Done when:".to_string()];
    if at < lines.len() {
        block.push(String::new());
    }
    lines.splice(at..at, block);
    write_lines(&path, &text, &lines)?;
    let out = read_small(&path).ok_or(WriteError::NotFound)?;
    parse_checklist(&out, source).phases.into_iter().find(|p| p.name == clean(&name)).ok_or(WriteError::NotFound)
}

/// Rename a phase: its `##` heading, and the `Active phase:` line when that named it (unless
/// the line still matches the new name). Cards and their ids are untouched.
pub fn rename_phase(dir: &Path, source: &str, phase: &str, name: &str) -> Result<Phase, WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let hs = headings(&lines);
    let (at, _) = hs.iter().find(|(_, n)| n == phase).cloned().ok_or(WriteError::NotFound)?;
    let name = phase_name(name, &hs)?;
    let parsed = parse_checklist(&text, source);
    let was_active = named_active(&text, &parsed.phases).is_some_and(|i| parsed.phases[i].name == phase);
    let lead = &lines[at][..lines[at].len() - lines[at].trim_start().len()];
    lines[at] = format!("{lead}## {name}");
    write_lines(&path, &text, &lines)?;
    let new = clean(&name);
    if was_active {
        let out = read_small(&path).ok_or(WriteError::NotFound)?;
        let p = parse_checklist(&out, source);
        if !named_active(&out, &p.phases).is_some_and(|i| p.phases[i].name == new) {
            set_active_phase(dir, source, &new)?;
        }
    }
    let out = read_small(&path).ok_or(WriteError::NotFound)?;
    parse_checklist(&out, source).phases.into_iter().find(|p| p.name == new).ok_or(WriteError::NotFound)
}

/// What `remove_phase` did.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Removed {
    Removed,
    Archived,
}

/// Remove a phase. One whose cards are all done is archived instead: ` (archived)` goes on its
/// heading, and Hot Swap no longer shows it or its cards, while their lines (ids, Done times)
/// stay in the file. Refused while it has open cards. An empty phase loses its heading and
/// `Done when:` line; refused while it has any other text (so nothing is lost or ends up under
/// the phase above) or the `Active phase:` line names it.
pub fn remove_phase(dir: &Path, source: &str, phase: &str) -> Result<Removed, WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let hs = headings(&lines);
    let k = hs.iter().position(|(_, n)| n == phase).ok_or(WriteError::NotFound)?;
    let (start, end) = (hs[k].0, hs.get(k + 1).map_or(lines.len(), |h| h.0));
    let parsed = parse_checklist(&text, source);
    let cards: Vec<&WorkItem> = parsed.items.iter().filter(|i| i.phase.as_deref() == Some(phase)).collect();
    let open = cards.iter().filter(|i| i.status.is_open()).count();
    if open > 0 {
        return Err(invalid(&format!("{phase} still has {open} open card{}: finish, move or delete them first", if open == 1 { "" } else { "s" })));
    }
    if !cards.is_empty() {
        if is_archived(phase) {
            return Ok(Removed::Archived);
        }
        lines[start] = format!("{} (archived)", lines[start].trim_end());
        write_lines(&path, &text, &lines)?;
        return Ok(Removed::Archived);
    }
    if lines[start + 1..end].iter().any(|l| !l.trim().is_empty() && !l.trim_start().to_lowercase().starts_with("done when:")) {
        return Err(invalid(&format!("{phase} has text besides its Done when line: edit the file to remove it")));
    }
    if named_active(&text, &parsed.phases).is_some_and(|i| parsed.phases[i].name == phase) {
        return Err(invalid(&format!("{phase} is the active phase: set another one active first")));
    }
    lines.drain(start..end);
    while start > 0 && lines.get(start - 1).is_some_and(|l| l.trim().is_empty()) && lines.get(start).is_none_or(|l| l.trim().is_empty()) {
        lines.remove(start - 1);
    }
    write_lines(&path, &text, &lines)?;
    Ok(Removed::Removed)
}

pub struct PhaseDeletion {
    path: PathBuf,
    before: String,
    after: String,
    pub destination: Option<String>,
}

impl PhaseDeletion {
    pub fn apply(&self) -> Result<(), WriteError> {
        self.replace(&self.before, &self.after)
    }

    pub fn undo(&self) -> Result<(), WriteError> {
        self.replace(&self.after, &self.before)
    }

    fn replace(&self, expected: &str, text: &str) -> Result<(), WriteError> {
        if read_small(&self.path).as_deref() != Some(expected) {
            return Err(WriteError::Changed);
        }
        write_atomic(&self.path, text)
    }
}

/// Plan the whole edit before writing. Keep card lines verbatim so their references survive.
pub fn delete_phase(
    dir: &Path, source: &str, phase: &str, expected_cards: &[String], keep: bool, has_owner_todos: bool,
) -> Result<PhaseDeletion, WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let hs = headings(&lines);
    let mut matches = hs.iter().enumerate().filter(|(_, (_, name))| name == phase);
    let (k, (start, _)) = matches.next().ok_or(WriteError::NotFound)?;
    if matches.next().is_some() {
        return Err(invalid("rename the duplicate phase headings before deleting this phase"));
    }
    let start = *start;
    let end = hs.get(k + 1).map_or(lines.len(), |h| h.0);
    let parsed = parse_checklist(&text, source);
    if !parsed.phases.iter().any(|p| p.name == phase) {
        return Err(WriteError::NotFound);
    }
    let cards: Vec<_> = parsed.items.iter().filter(|i| i.phase.as_deref() == Some(phase)).map(|i| i.id.clone()).collect();
    if cards != expected_cards {
        return Err(WriteError::Changed);
    }
    let is_destination = |(_, name): &&(usize, String)| {
        !is_archived(name) && parsed.phases.iter().any(|p| p.name == *name)
            && hs.iter().filter(|(_, n)| n == name).count() == 1
    };
    let neighbor = hs[k + 1..].iter().find(is_destination)
        .or_else(|| hs[..k].iter().rev().find(is_destination));
    let mut destination = neighbor.map(|(_, name)| name.clone());
    let body: Vec<_> = lines.drain(start..end).skip(1).collect();
    if keep {
        // Keep phase notes too, excluding its completion criterion outside code blocks.
        let mut in_code = false;
        let body: Vec<_> = body.into_iter().filter(|line| {
            let t = line.trim_start();
            if t.starts_with("```") { in_code = !in_code; }
            in_code || !t.to_lowercase().starts_with("done when:")
        }).collect();
        let first = body.iter().position(|l| !l.trim().is_empty()).unwrap_or(body.len());
        let last = body.iter().rposition(|l| !l.trim().is_empty()).map_or(first, |i| i + 1);
        let body = body[first..last].iter().cloned();
        match neighbor {
            Some((at, _)) if first < last => {
                let at = if *at > start {
                    at - (end - start) + 1
                } else {
                    hs.iter().find(|(next, _)| next > at).map_or(start, |h| h.0)
                };
                lines.splice(at..at, std::iter::once(String::new()).chain(body).chain([String::new()]));
            }
            None if has_owner_todos || first < last => {
                let name = (1..).map(|n| if n == 1 { "Backlog".into() } else { format!("Backlog {n}") })
                    .find(|name: &String| !hs.iter().any(|(_, heading)| heading.eq_ignore_ascii_case(name))).unwrap();
                lines.splice(start..start, [format!("## {name}"), String::new(), "Done when:".into(), String::new()]
                    .into_iter().chain(body));
                destination = Some(name);
            }
            _ => {}
        }
    }
    if named_active(&text, &parsed.phases).is_some_and(|i| parsed.phases[i].name == phase) {
        if let Some(i) = lines.iter().take(start.min(60)).position(|l| find_key(l, ACTIVE_KEYS).is_some()) {
            if let Some(name) = &destination {
                lines[i] = format!("Active phase: **{name}**");
            } else {
                lines.remove(i);
            }
        }
    }
    let after = join_lines(&text, &lines);
    // Duplicate explicit or title-derived IDs receive suffixes in file order. Refuse an
    // edit if it would make a surviving card's ID refer to a different card.
    let signature = |items: Vec<WorkItem>, original: bool| {
        let mut result: Vec<_> = items.into_iter().filter_map(|i| {
            let here = original && i.phase.as_deref() == Some(phase);
            if here && !keep { return None; }
            Some((i.id, (i.title, i.status, i.note, if here { destination.clone() } else { i.phase })))
        }).collect();
        result.sort_by(|a, b| a.0.cmp(&b.0));
        result
    };
    if signature(parsed.items, true) != signature(parse_checklist(&after, source).items, false) {
        return Err(invalid("this edit would change surviving cards' IDs or contents"));
    }
    Ok(PhaseDeletion { path, before: text, after, destination })
}

/// Edit a card's text (double-click in the kanban): the title after its id is replaced, and the
/// checkbox, status tag and id stay. Whitespace is collapsed to one line. `expect_line` is the
/// line the caller saw; if the item moved, the write is refused.
pub fn set_title(dir: &Path, source: &str, item_id: &str, expect_line: usize, title: &str) -> Result<WorkItem, WriteError> {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() {
        return Err(WriteError::Io(std::io::Error::new(std::io::ErrorKind::InvalidInput, "the card needs a title")));
    }
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let item = parse_checklist(&text, source).items.into_iter().find(|i| i.id == item_id).ok_or(WriteError::NotFound)?;
    if item.line != expect_line {
        return Err(WriteError::Changed);
    }
    let mut out = String::with_capacity(text.len() + title.len());
    for (n, chunk) in text.split_inclusive('\n').enumerate() {
        if n + 1 != item.line {
            out.push_str(chunk);
            continue;
        }
        let body = chunk.trim_end_matches(['\n', '\r']);
        let ending = &chunk[body.len()..];
        let line = parse_line(body).ok_or(WriteError::Changed)?;
        let head = &body[..body.len() - line.rest.len()]; // bullet, checkbox and tag, as written
        // Keep the id the card has (as written, e.g. `**D17**`), unless the new text brings its own.
        let id = leading_id(line.rest).filter(|_| leading_id(&title).is_none());
        let token = id.as_ref().and_then(|_| line.rest.split_whitespace().next()).unwrap_or("");
        let rest = if token.is_empty() { title.clone() } else { format!("{token} {title}") };
        out.push_str(&format!("{head}{rest}{ending}"));
    }
    write_atomic(&path, &out)?;
    let new_id = leading_id(&title).unwrap_or_else(|| item_id.to_string());
    let items = parse_checklist(&out, source).items;
    items.iter().find(|i| i.id == new_id).or_else(|| items.iter().find(|i| i.line == item.line)).cloned().ok_or(WriteError::NotFound)
}

/// Cut the card at line index `at` out of `lines`, with the run of lines indented deeper than it
/// (its sub-items and notes, blank lines inside that run too). Returns them with the card's own
/// bullet stripped from the first and its indent from the rest. Leaves no doubled blank line.
fn cut_block(lines: &mut Vec<String>, at: usize) -> Result<Vec<String>, WriteError> {
    let line = parse_line(&lines[at]).ok_or(WriteError::Changed)?;
    let indent = lines[at].len() - lines[at].trim_start().len();
    let head = lines[at][line.lead.len()..].to_string();
    let end = block_end(lines, at);
    let mut block = vec![head];
    block.extend(lines[at + 1..end].iter().map(|l| l.get(indent..).filter(|_| !l.trim().is_empty()).unwrap_or("").to_string()));
    lines.drain(at..end);
    if at > 0 && lines.get(at - 1).is_some_and(|l| l.trim().is_empty()) && lines.get(at).is_none_or(|l| l.trim().is_empty()) {
        lines.remove(at - 1);
    }
    Ok(block)
}

/// One past the last line of the card at index `at`: the run of lines indented deeper than it
/// (blank lines inside that run too).
fn block_end(lines: &[String], at: usize) -> usize {
    let indent = lines[at].len() - lines[at].trim_start().len();
    let deeper = |l: &String| !l.trim().is_empty() && l.len() - l.trim_start().len() > indent;
    let mut end = at + 1;
    while end < lines.len() && (deeper(&lines[end]) || (lines[end].trim().is_empty() && lines.get(end + 1).is_some_and(deeper))) {
        end += 1;
    }
    end
}

/// Give a card going to `to_phase` that phase's next id (`E13` → `D19`), its sub-items following
/// (`E9a` → `D19a`). `rest`/`items` are the file without the card. None when it keeps its id
/// (no id, no ids in the file, or the phase's letter is already its own).
fn reletter(block: &mut [String], item: &WorkItem, rest: &str, items: &[WorkItem], to_phase: &str) -> Option<String> {
    let old = leading_id(&item.title)?;
    let next = next_id(rest, items, Some(to_phase), &[])?;
    let caps = |id: &str| id.chars().take_while(|c| c.is_ascii_uppercase()).collect::<String>();
    if caps(&old) == caps(&next) {
        return None;
    }
    for l in block.iter_mut() {
        if let Some(renamed) = rename_id(l, &old, &next) {
            *l = renamed;
        }
    }
    Some(next)
}

/// Drag to reorder: put a card just before (or after) another card of the same file, with its
/// sub-lines, in that card's bullet and indent. Landing in another phase gives it that phase's
/// id; `status` (a drop in another column) rewrites its checkbox and tag. Both lines are what
/// the caller saw, or the write is refused.
pub fn reorder_item(dir: &Path, source: &str, item_id: &str, expect_line: usize, target_id: &str, target_line: usize, after: bool, status: Option<Status>) -> Result<WorkItem, WriteError> {
    let path = find_ci(dir, source).ok_or(WriteError::NotFound)?;
    let text = read_small(&path).ok_or(WriteError::NotFound)?;
    let items = parse_checklist(&text, source).items;
    let item = items.iter().find(|i| i.id == item_id).ok_or(WriteError::NotFound)?.clone();
    let target = items.iter().find(|i| i.id == target_id).ok_or(WriteError::NotFound)?;
    if item.line != expect_line || target.line != target_line {
        return Err(WriteError::Changed);
    }
    if item.id == target.id {
        return Ok(item);
    }
    let crlf = text.contains("\r\n");
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let mut block = cut_block(&mut lines, item.line - 1)?;
    if let Some(st) = status {
        let full = format!("- {}", block[0]);
        let l = parse_line(&full).ok_or(WriteError::Changed)?;
        block[0] = format!("{} {}", checkbox_and_tag(st, l.note.as_deref()), l.rest);
    }
    let rest = lines.join("\n");
    let parsed = parse_checklist(&rest, source);
    // Dropped onto one of its own sub-items: nothing to do.
    let target = parsed.items.iter().find(|i| i.id == target_id).ok_or(WriteError::Changed)?;
    let to_phase = target.phase.clone();
    let new_id = match &to_phase {
        Some(p) if item.phase.as_ref() != Some(p) => reletter(&mut block, &item, &rest, &parsed.items, p),
        _ => None,
    }
    .unwrap_or_else(|| item_id.to_string());
    let t = target.line - 1;
    let lead = parse_line(&lines[t]).ok_or(WriteError::Changed)?.lead.to_string();
    let at = if after { block_end(&lines, t) } else { t };
    let pad = " ".repeat(lead.len() - lead.trim_start().len());
    let mut new = vec![format!("{lead}{}", block[0])];
    new.extend(block[1..].iter().map(|l| if l.trim().is_empty() { l.clone() } else { format!("{pad}{l}") }));
    lines.splice(at..at, new);

    let nl = if crlf { "\r\n" } else { "\n" };
    let mut out = lines.join(nl);
    if text.ends_with('\n') {
        out.push_str(nl);
    }
    write_atomic(&path, &out)?;
    parse_checklist(&out, source).items.into_iter().find(|i| i.id == new_id).ok_or(WriteError::NotFound)
}

/// A checklist line (bullet already stripped, or indented) whose leading id is `old` or `old`
/// plus one lowercase letter, with `old` replaced by `new`. None for any other line.
fn rename_id(line: &str, old: &str, new: &str) -> Option<String> {
    let t = line.trim_start();
    let full = if t.starts_with("- ") || t.starts_with("* ") { t.to_string() } else { format!("- {t}") };
    let rest = parse_line(&full)?.rest;
    let tail = leading_id(rest)?.strip_prefix(old)?.to_string();
    if !(tail.is_empty() || (tail.len() == 1 && tail.chars().all(|c| c.is_ascii_lowercase()))) {
        return None;
    }
    // `rest` ends the line as written, so its offset there is the same.
    let at = line.len() - rest.len() + rest.find(old)?;
    Some(format!("{}{new}{}", &line[..at], &line[at + old.len()..]))
}

/// Commit time (Unix seconds) of the latest commit touching anything outside `plan/`: the last
/// real work commit (Accept's plan-only commits don't count). Done items ticked after it are
/// not yet committed or deployed (D105). None outside a checkout or with no such commit.
pub fn work_commit_time(dir: &Path) -> Option<i64> {
    let o = std::process::Command::new("git").arg("-C").arg(dir).args(["log", "-1", "--format=%ct", "--", ".", ":(exclude)plan"]).env("GIT_OPTIONAL_LOCKS", "0").output().ok()?;
    if !o.status.success() {
        return None;
    }
    String::from_utf8_lossy(&o.stdout).trim().parse().ok()
}

/// When each Done item was ticked (D29), as Unix seconds keyed `source#id`: the commit time of
/// its line from `git blame` (Accept commits the plan line on its own, D19). A line not yet
/// committed counts as now. Empty outside a git checkout. Editing a done line later moves it.
pub fn done_times(dir: &Path, items: &[WorkItem]) -> std::collections::BTreeMap<String, i64> {
    let mut out = std::collections::BTreeMap::new();
    let mut sources: Vec<&str> = items.iter().filter(|i| i.status == Status::Done).map(|i| i.source.as_str()).collect();
    sources.sort();
    sources.dedup();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
    for source in sources {
        let Ok(o) = std::process::Command::new("git").arg("-C").arg(dir).args(["blame", "--line-porcelain", "--", source]).output() else { continue };
        if !o.status.success() {
            continue;
        }
        // Per line: "<sha> <orig> <final> [n]" then headers, then "\t<content>".
        let (mut line, mut time, mut uncommitted) = (0usize, 0i64, false);
        let mut at = std::collections::HashMap::new();
        for l in String::from_utf8_lossy(&o.stdout).lines() {
            if let Some(t) = l.strip_prefix("committer-time ") {
                time = t.trim().parse().unwrap_or(0);
            } else if l.starts_with('\t') {
                at.insert(line, if uncommitted { now } else { time });
            } else if let Some((sha, rest)) = l.split_once(' ') {
                if sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()) {
                    line = rest.split(' ').nth(1).and_then(|n| n.parse().ok()).unwrap_or(0);
                    uncommitted = sha.bytes().all(|b| b == b'0');
                }
            }
        }
        for i in items.iter().filter(|i| i.status == Status::Done && i.source == source) {
            if let Some(t) = at.get(&i.line) {
                out.insert(format!("{}#{}", i.source, i.id), *t);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAN: &str = "# Demo plan\n\nActive phase: **Phase 1: Build**\nObjective: ship the board\n\n## Phase 0: Setup\n\nDone when: it builds\n\n- [x] A1 repo\n\n## Phase 1: Build\n\n- [ ] B1 scanner\n- [ ] (doing) B2 board view\n- [ ] (blocked: needs model) B3 cartridge mesh\n- [ ] (review) plain item\n\n```\n- [ ] not a task in a code block\n```\n";

    #[test]
    fn template_plan_parses_phases_statuses_and_active() {
        let p = parse_checklist(PLAN, "plan/PLAN.md");
        assert_eq!(p.items.len(), 5);
        assert_eq!(p.active_phase.as_deref(), Some("Phase 1: Build"));
        assert_eq!(p.objective.as_deref(), Some("ship the board"));
        assert_eq!(p.phases.len(), 2);
        assert_eq!(p.phases[0].done_when.as_deref(), Some("it builds"));
        let b2 = &p.items[2];
        assert_eq!((b2.id.as_str(), b2.status, b2.title.as_str()), ("B2", Status::InProgress, "B2 board view"));
        let b3 = &p.items[3];
        assert_eq!(b3.status, Status::Blocked);
        assert_eq!(b3.note.as_deref(), Some("needs model"));
        assert_eq!(p.items[4].status, Status::Review);
        assert_eq!(p.items[0].phase.as_deref(), Some("Phase 0: Setup"));
    }

    #[test]
    fn description_skips_badges_and_status_lines() {
        let readme = "# Tool\n\n[![ci](x)](y)\n\nA **local** video indexer that\nfinds scenes. See [docs](docs/a.md).\n\nMore.\n";
        assert_eq!(first_paragraph(readme, None).as_deref(), Some("A local video indexer that finds scenes. See docs."));
        let head = &PLAN[..PLAN.find("\n## ").unwrap()];
        assert_eq!(first_paragraph(head, None), None, "only a title and key lines above the first phase");
        let agents = "# Notes\n\n## Project\n\nRust terminal instrument.\n";
        assert_eq!(first_paragraph(agents, Some(INTRO_HEADINGS)).as_deref(), Some("Rust terminal instrument."));
        let claude = "# CLAUDE.md\n\nThis file provides guidance to Claude Code.\n\n## Overview\n\nA photo booth app.\n";
        assert_eq!(first_paragraph(claude, None).as_deref(), Some("A photo booth app."));
        assert_eq!(manifest_description("[package]\ndescription = \"Keyboard hotkey engine\"\n").as_deref(), Some("Keyboard hotkey engine"));
        assert_eq!(manifest_description("{\n  \"description\": \"Board for projects\",\n}").as_deref(), Some("Board for projects"));
    }

    #[test]
    fn ids_survive_status_changes() {
        let a = parse_checklist("- [ ] Fix   the URL\n", "t").items;
        let b = parse_checklist("- [ ] (doing) fix the url\n", "t").items;
        let c = parse_checklist("- [x] fix the url\n", "t").items;
        assert_eq!(a[0].id, b[0].id);
        assert_eq!(a[0].id, c[0].id);
    }

    #[test]
    fn repeated_ids_stay_unique() {
        let items = parse_checklist("- [ ] B2 leftovers\n- [ ] B2 tech debt\n", "t").items;
        assert_eq!((items[0].id.as_str(), items[1].id.as_str()), ("B2", "B2~2"));
    }

    #[test]
    fn next_target_from_notes() {
        let text = "## Current Status\n\n- Active version: `0.1.0`\n- Next target: `0.2.0`\n";
        assert_eq!(parse_next_target(text).as_deref(), Some("0.2.0"));
    }

    #[test]
    fn log_entries_newest_first_with_handoff() {
        let text = "# Progress log\n\n## 2026-11-25: 0.2.5 Discord\n\n- fixed a thing\n\n### Handoff\n\n- state\n\n## 2026-10-29: 0.2.4\n\n- older\n";
        let log = parse_log(text);
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].date.as_deref(), Some("2026-11-25"));
        assert_eq!(log[0].title, "0.2.5 Discord");
        assert!(log[0].has_handoff && !log[1].has_handoff);
        assert_eq!(log[0].lines[0], "fixed a thing");
    }

    #[test]
    fn suggested_next_prefers_in_progress_then_active_phase() {
        let dir = tmp("suggest");
        fs::create_dir_all(dir.join("plan")).unwrap();
        fs::write(dir.join("plan/PLAN.md"), PLAN).unwrap();
        let rec = read(&dir);
        assert!(rec.template);
        assert_eq!(rec.active_phase.as_deref(), Some("Phase 1: Build"));
        assert_eq!(rec.suggested_next().as_deref(), Some("B2 board view"));
    }

    #[test]
    fn done_times_come_from_blame_and_uncommitted_is_now() {
        let dir = tmp("donetimes");
        let g = |args: &[&str], env: &[(&str, &str)]| {
            let mut c = std::process::Command::new("git");
            c.arg("-C").arg(&dir).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args);
            for (k, v) in env {
                c.env(k, v);
            }
            assert!(c.status().unwrap().success());
        };
        g(&["init", "-q"], &[]);
        fs::create_dir_all(dir.join("plan")).unwrap();
        let path = dir.join("plan/PLAN.md");
        fs::write(&path, "# P\n\n## Phase 1: Build\n\n- [x] A1 first\n- [x] A2 second\n- [ ] A3 open\n").unwrap();
        g(&["add", "."], &[]);
        g(&["commit", "-qm", "one"], &[("GIT_COMMITTER_DATE", "1700000000 +0000"), ("GIT_AUTHOR_DATE", "1700000000 +0000")]);
        fs::write(&path, "# P\n\n## Phase 1: Build\n\n- [x] A1 first\n- [x] A2 second\n- [x] A3 open\n").unwrap();
        let t = done_times(&dir, &read(&dir).items);
        assert_eq!(t.get("plan/PLAN.md#A1"), Some(&1700000000));
        assert!(t["plan/PLAN.md#A3"] > 1700000000, "uncommitted counts as now");
        // Only plan/ has been committed so far: no work commit. Then one outside plan/.
        assert_eq!(work_commit_time(&dir), None);
        fs::write(dir.join("a.txt"), "x").unwrap();
        g(&["add", "a.txt"], &[]);
        g(&["commit", "-qm", "work"], &[("GIT_COMMITTER_DATE", "1700000500 +0000"), ("GIT_AUTHOR_DATE", "1700000500 +0000")]);
        assert_eq!(work_commit_time(&dir), Some(1700000500));
    }

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join("hotswap-tests-records").join(name);
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn set_status_rewrites_only_that_line() {
        let dir = tmp("write");
        fs::create_dir_all(dir.join("plan")).unwrap();
        let path = dir.join("plan/PLAN.md");
        fs::write(&path, PLAN).unwrap();
        let b1 = read(&dir).items.into_iter().find(|i| i.id == "B1").unwrap();

        let got = set_status(&dir, "plan/PLAN.md", "B1", b1.line, Status::Blocked, Some("waiting on art")).unwrap();
        assert_eq!(got.status, Status::Blocked);
        let after = fs::read_to_string(&path).unwrap();
        assert!(after.contains("- [ ] (blocked: waiting on art) B1 scanner\n"));
        assert_eq!(after.lines().count(), PLAN.lines().count());
        // everything else is byte-identical
        let diff: Vec<_> = PLAN.lines().zip(after.lines()).filter(|(a, b)| a != b).collect();
        assert_eq!(diff.len(), 1);

        set_status(&dir, "plan/PLAN.md", "B1", b1.line, Status::Done, None).unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("- [x] B1 scanner\n"));
        set_status(&dir, "plan/PLAN.md", "B1", b1.line, Status::Ready, None).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), PLAN);
    }

    #[test]
    fn set_status_refuses_when_the_item_moved() {
        let dir = tmp("moved");
        fs::write(dir.join("TASKS.md"), "- [ ] A1 one\n").unwrap();
        let err = set_status(&dir, "TASKS.md", "A1", 5, Status::Done, None).unwrap_err();
        assert!(matches!(err, WriteError::Changed));
        assert_eq!(fs::read_to_string(dir.join("TASKS.md")).unwrap(), "- [ ] A1 one\n");
    }

    #[test]
    fn a_new_card_does_not_reuse_an_id_that_was_used_before() {
        let dir = tmp("avoid");
        std::fs::write(dir.join("TASKS.md"), "## A\n\n- [x] A1 one\n- [ ] A2 two\n").unwrap();
        // A3 existed once (say it was removed) and still has history or a console entry.
        let got = add_item_avoiding(&dir, "TASKS.md", Some("A"), "new", Status::Ready, None, 2, &["TASKS.md#A3".into(), "A4".into()]).unwrap();
        assert_eq!(got.id, "A5");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_item_appends_to_the_phase_with_the_next_id() {
        let dir = tmp("add");
        fs::create_dir_all(dir.join("plan")).unwrap();
        let path = dir.join("plan/PLAN.md");
        // B7 elsewhere in the file: the next B is B8, not B4.
        let text = PLAN.replace("- [x] A1 repo\n", "- [x] A1 repo\n- [x] B7 moved here\n");
        fs::write(&path, &text).unwrap();
        let got = add_item(&dir, "plan/PLAN.md", Some("Phase 1: Build"), "  cartridge   pins ", Status::Ready, None, 4).unwrap();
        assert_eq!((got.id.as_str(), got.title.as_str(), got.status), ("B8", "B8 cartridge pins", Status::Ready));
        let after = fs::read_to_string(&path).unwrap();
        assert_eq!(after, text.replace("- [ ] (review) plain item\n", "- [ ] (review) plain item\n- [ ] B8 cartridge pins\n"));
        // A title with its own id keeps it; a status lands as its tag.
        let got = add_item(&dir, "plan/PLAN.md", Some("Phase 1: Build"), "X1 own id", Status::Blocked, Some("art"), 5).unwrap();
        assert_eq!(got.id, "X1");
        assert!(fs::read_to_string(&path).unwrap().contains("- [ ] B8 cartridge pins\n- [ ] (blocked: art) X1 own id\n"));
        // The code block is untouched.
        assert!(fs::read_to_string(&path).unwrap().contains("```\n- [ ] not a task in a code block\n```\n"));
    }

    #[test]
    fn add_item_into_an_empty_phase() {
        let dir = tmp("add-empty");
        let path = dir.join("TASKS.md");
        fs::write(&path, "## A\n\n- [ ] A1 x\n\n## B\n\nDone when: y\n## C\n").unwrap();
        add_item(&dir, "TASKS.md", Some("B"), "new", Status::Ready, None, 0).unwrap();
        // A phase without ids takes the letter of its place: B is the second phase.
        assert_eq!(fs::read_to_string(&path).unwrap(), "## A\n\n- [ ] A1 x\n\n## B\n\nDone when: y\n\n- [ ] B1 new\n\n## C\n");
        add_item(&dir, "TASKS.md", Some("C"), "last", Status::InProgress, None, 0).unwrap();
        assert!(fs::read_to_string(&path).unwrap().ends_with("## C\n\n- [ ] (doing) C1 last\n"));
        // A file with no ids at all gets none.
        fs::write(dir.join("TODO.md"), "## A\n\n- [ ] x\n\n## B\n").unwrap();
        assert_eq!(add_item(&dir, "TODO.md", Some("B"), "y", Status::Ready, None, 0).unwrap().title, "y");
        // The place's letter is taken by another phase: the next free one.
        fs::write(dir.join("PLAN.md"), "## A\n\n- [ ] A1 x\n\n## B\n\n## C\n\n- [ ] B1 y\n").unwrap();
        assert_eq!(add_item(&dir, "PLAN.md", Some("B"), "z", Status::Ready, None, 0).unwrap().id, "C1");
        // A phase with items gets the next id of its own prefix.
        assert_eq!(add_item(&dir, "TASKS.md", Some("A"), "y", Status::Ready, None, 1).unwrap().id, "A2");
    }

    #[test]
    fn add_item_refuses_when_the_phase_changed() {
        let dir = tmp("add-changed");
        fs::write(dir.join("TASKS.md"), "## A\n\n- [ ] A1 one\n").unwrap();
        assert!(matches!(add_item(&dir, "TASKS.md", Some("A"), "two", Status::Ready, None, 0).unwrap_err(), WriteError::Changed));
        assert!(matches!(add_item(&dir, "TASKS.md", Some("Nope"), "two", Status::Ready, None, 0).unwrap_err(), WriteError::NotFound));
        assert!(add_item(&dir, "TASKS.md", Some("A"), "   ", Status::Ready, None, 1).is_err());
        assert_eq!(fs::read_to_string(dir.join("TASKS.md")).unwrap(), "## A\n\n- [ ] A1 one\n");
        // No phases at all: after the last item.
        fs::write(dir.join("TASKS.md"), "# Tasks\n\n- [ ] T1 one\n\nNotes.\n").unwrap();
        assert_eq!(add_item(&dir, "TASKS.md", None, "two", Status::Ready, None, 1).unwrap().id, "T2");
        assert_eq!(fs::read_to_string(dir.join("TASKS.md")).unwrap(), "# Tasks\n\n- [ ] T1 one\n- [ ] T2 two\n\nNotes.\n");
    }

    #[test]
    fn move_item_carries_the_line_and_its_sub_items() {
        let dir = tmp("move");
        let path = dir.join("TASKS.md");
        let text = "## A\n\nDone when: x\n\n- [ ] A1 one\n- [ ] (doing) A2 two\n  - [ ] A2a sub\n  more about it, unlike A2\n- [x] A3 three\n\n## B\n\n- [ ] B1 b\n\n## C\n";
        fs::write(&path, text).unwrap();
        let a2 = read(&dir).items.into_iter().find(|i| i.id == "A2").unwrap();
        // It takes B's next id, and its sub-item follows; other text is untouched.
        let got = move_item(&dir, "TASKS.md", "A2", a2.line, "B").unwrap();
        assert_eq!((got.id.as_str(), got.phase.as_deref(), got.status), ("B2", Some("B"), Status::InProgress));
        assert_eq!(fs::read_to_string(&path).unwrap(),
            "## A\n\nDone when: x\n\n- [ ] A1 one\n- [x] A3 three\n\n## B\n\n- [ ] B1 b\n- [ ] (doing) B2 two\n  - [ ] B2a sub\n  more about it, unlike A2\n\n## C\n");
        // Into a phase without ids: the letter of its place (C); a sub-item on its own becomes a top-level card.
        let b2a = read(&dir).items.into_iter().find(|i| i.id == "B2a").unwrap();
        assert_eq!(move_item(&dir, "TASKS.md", "B2a", b2a.line, "C").unwrap().id, "C1");
        assert!(fs::read_to_string(&path).unwrap().ends_with("  more about it, unlike A2\n\n## C\n\n- [ ] C1 sub\n"));
        // The phase's only card leaves no double blank line behind; back in A it's A4.
        let b1 = read(&dir).items.into_iter().find(|i| i.id == "B1").unwrap();
        assert_eq!(move_item(&dir, "TASKS.md", "B1", b1.line, "A").unwrap().id, "A4");
        let after = fs::read_to_string(&path).unwrap();
        assert!(after.contains("- [x] A3 three\n- [ ] A4 b\n\n## B\n\n- [ ] (doing) B2 two\n"), "{after}");
        assert!(!after.contains("\n\n\n"));
    }

    #[test]
    fn move_item_refuses_a_stale_line_or_unknown_phase() {
        let dir = tmp("move-refused");
        let text = "## A\n\n- [ ] A1 one\n\n## B\n\n- [ ] B1 b\n";
        fs::write(dir.join("TASKS.md"), text).unwrap();
        assert!(matches!(move_item(&dir, "TASKS.md", "A1", 4, "B").unwrap_err(), WriteError::Changed));
        assert!(matches!(move_item(&dir, "TASKS.md", "A1", 3, "Nope").unwrap_err(), WriteError::NotFound));
        assert_eq!(fs::read_to_string(dir.join("TASKS.md")).unwrap(), text);
    }

    #[test]
    fn remove_item_carries_away_its_sub_items() {
        let dir = tmp("remove");
        let path = dir.join("TASKS.md");
        fs::write(&path, "## A\n\n- [ ] A1 one\n- [ ] A2 two\n  - [ ] A2a sub\n  more about it\n- [ ] A3 three\n").unwrap();
        remove_item(&dir, "TASKS.md", "A2", 4).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "## A\n\n- [ ] A1 one\n- [ ] A3 three\n");
    }

    #[test]
    fn remove_item_refuses_a_stale_line() {
        let dir = tmp("remove-refused");
        let path = dir.join("TASKS.md");
        fs::write(&path, "## A\n\n- [ ] A1 one\n- [ ] A2 two\n").unwrap();
        let line = read(&dir).items.into_iter().find(|i| i.id == "A2").unwrap().line;
        let moved = "## A\n\n- [ ] A0 inserted\n- [ ] A1 one\n- [ ] A2 two\n";
        fs::write(&path, moved).unwrap();
        assert!(matches!(remove_item(&dir, "TASKS.md", "A2", line).unwrap_err(), WriteError::Changed));
        assert_eq!(fs::read_to_string(&path).unwrap(), moved);
    }

    #[test]
    fn reorder_item_moves_before_or_after_a_card() {
        let dir = tmp("reorder");
        let path = dir.join("TASKS.md");
        let text = "## A\n\n- [ ] A1 one\n- [ ] A2 two\n  - [ ] A2a sub\n- [ ] A3 three\n\n## B\n\n- [ ] (doing) B1 b\n";
        fs::write(&path, text).unwrap();
        let line = |id: &str| read(&dir).items.into_iter().find(|i| i.id == id).unwrap().line;
        // A3 before A1, then A1 after A2 (past its sub-item).
        reorder_item(&dir, "TASKS.md", "A3", line("A3"), "A1", line("A1"), false, None).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "## A\n\n- [ ] A3 three\n- [ ] A1 one\n- [ ] A2 two\n  - [ ] A2a sub\n\n## B\n\n- [ ] (doing) B1 b\n");
        reorder_item(&dir, "TASKS.md", "A1", line("A1"), "A2", line("A2"), true, None).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "## A\n\n- [ ] A3 three\n- [ ] A2 two\n  - [ ] A2a sub\n- [ ] A1 one\n\n## B\n\n- [ ] (doing) B1 b\n");
        // A2 with its sub-item after B1, in another column: B's id and the new status.
        let got = reorder_item(&dir, "TASKS.md", "A2", line("A2"), "B1", line("B1"), true, Some(Status::Review)).unwrap();
        assert_eq!((got.id.as_str(), got.status), ("B2", Status::Review));
        assert_eq!(fs::read_to_string(&path).unwrap(), "## A\n\n- [ ] A3 three\n- [ ] A1 one\n\n## B\n\n- [ ] (doing) B1 b\n- [ ] (review) B2 two\n  - [ ] B2a sub\n");
        // A stale line is refused and changes nothing.
        let before = fs::read_to_string(&path).unwrap();
        assert!(matches!(reorder_item(&dir, "TASKS.md", "A1", 1, "A3", line("A3"), false, None).unwrap_err(), WriteError::Changed));
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
    }

    #[test]
    fn active_phase_set_and_traversed() {
        let dir = tmp("active");
        fs::create_dir_all(dir.join("plan")).unwrap();
        let path = dir.join("plan/PLAN.md");
        fs::write(&path, "# P\n\nActive phase: **Phase 1**\n\n## Phase 1\n\n- [ ] A1 a\n\n## Phase 2\n\n- [x] B1 b\n\n## Phase 3\n\n- [ ] C1 c\n").unwrap();
        assert_eq!(read(&dir).active_phase.as_deref(), Some("Phase 1"));
        set_active_phase(&dir, "plan/PLAN.md", "Phase 2").unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("\nActive phase: **Phase 2**\n"));
        // Phase 2 is complete: the next phase with open items is active.
        assert_eq!(read(&dir).active_phase.as_deref(), Some("Phase 3"));
        assert!(matches!(set_active_phase(&dir, "plan/PLAN.md", "Nope").unwrap_err(), WriteError::NotFound));
        // G16: a phase with no cards at all can be made active (it is not handed over).
        fs::write(&path, "# P\n\n## Phase 1\n\n- [ ] A1 a\n\n## Empty\n\nDone when:\n").unwrap();
        set_active_phase(&dir, "plan/PLAN.md", "Empty").unwrap();
        assert_eq!(read(&dir).active_phase.as_deref(), Some("Empty"));
        // No line yet: one goes before the first heading.
        fs::write(dir.join("TASKS.md"), "# T\n\n## A\n\n- [ ] x\n").unwrap();
        set_active_phase(&dir, "TASKS.md", "A").unwrap();
        assert_eq!(fs::read_to_string(dir.join("TASKS.md")).unwrap(), "# T\n\nActive phase: **A**\n\n## A\n\n- [ ] x\n");
    }

    #[test]
    fn phases_added_renamed_and_removed() {
        let dir = tmp("phases");
        fs::create_dir_all(dir.join("plan")).unwrap();
        let path = dir.join("plan/PLAN.md");
        fs::write(&path, "# P\n\nActive phase: **Phase 1: Build**\n\n## Phase 1: Build\n\n- [ ] A1 a\n\n## Later\n\n- [ ] B1 b\n").unwrap();
        let src = "plan/PLAN.md";
        // Added after Phase 1: an empty phase still shows, and its first card takes a free letter.
        let ph = add_phase(&dir, src, Some("Phase 1: Build"), "Phase 2: Ship").unwrap();
        assert_eq!((ph.name.as_str(), ph.open, ph.done_when.as_deref()), ("Phase 2: Ship", 0, None));
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "# P\n\nActive phase: **Phase 1: Build**\n\n## Phase 1: Build\n\n- [ ] A1 a\n\n## Phase 2: Ship\n\nDone when:\n\n## Later\n\n- [ ] B1 b\n"
        );
        let names: Vec<_> = read(&dir).phases.into_iter().map(|p| p.name).collect();
        assert_eq!(names, ["Phase 1: Build", "Phase 2: Ship", "Later"]);
        assert_eq!(add_item(&dir, src, Some("Phase 2: Ship"), "c", Status::Ready, None, 0).unwrap().id, "C1");
        assert!(add_phase(&dir, src, None, "Later").is_err(), "duplicate name");
        add_phase(&dir, src, None, "Ideas").unwrap();
        assert!(fs::read_to_string(&path).unwrap().ends_with("- [ ] B1 b\n\n## Ideas\n\nDone when:\n"));
        // Renaming the active phase rewrites the Active line; ids stay.
        rename_phase(&dir, src, "Phase 1: Build", "Phase 1: Make").unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("Active phase: **Phase 1: Make**\n") && text.contains("## Phase 1: Make\n\n- [ ] A1 a\n"));
        assert_eq!(read(&dir).active_phase.as_deref(), Some("Phase 1: Make"));
        // Removing: refused with cards or while active; an empty one goes with its Done when line.
        assert!(remove_phase(&dir, src, "Phase 2: Ship").is_err());
        assert!(remove_phase(&dir, src, "Phase 1: Make").is_err());
        remove_phase(&dir, src, "Ideas").unwrap();
        assert!(fs::read_to_string(&path).unwrap().ends_with("- [ ] B1 b\n"));
        set_active_phase(&dir, src, "Later").unwrap();
        let c1 = read(&dir).items.into_iter().find(|i| i.id == "C1").unwrap();
        remove_item(&dir, src, "C1", c1.line).unwrap();
        remove_phase(&dir, src, "Phase 2: Ship").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "# P\n\nActive phase: **Later**\n\n## Phase 1: Make\n\n- [ ] A1 a\n\n## Later\n\n- [ ] B1 b\n");
        // A phase with only done cards is archived: kept in the file, gone from what's read.
        assert!(remove_phase(&dir, src, "Phase 1: Make").is_err(), "an open card");
        set_status(&dir, src, "A1", 7, Status::Done, None).unwrap();
        assert_eq!(remove_phase(&dir, src, "Phase 1: Make").unwrap(), Removed::Archived);
        assert!(fs::read_to_string(&path).unwrap().contains("\n## Phase 1: Make (archived)\n\n- [x] A1 a\n"));
        let r = read(&dir);
        assert_eq!(r.phases.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Later"]);
        assert!(r.items.iter().all(|i| i.id != "A1"));
        assert_eq!((r.archived[0].name.as_str(), r.archived_items[0].id.as_str()), ("Phase 1: Make (archived)", "A1"));
        // Restoring is a rename back.
        rename_phase(&dir, src, "Phase 1: Make (archived)", "Phase 1: Make").unwrap();
        assert!(read(&dir).archived.is_empty());
        remove_phase(&dir, src, "Phase 1: Make").unwrap();
        // Its letter stays taken: a new phase's first card doesn't reuse A.
        add_phase(&dir, src, None, "Next").unwrap();
        assert_eq!(add_item(&dir, src, Some("Next"), "n", Status::Ready, None, 0).unwrap().id, "C1");
    }

    #[test]
    fn phase_deletion_preserves_surviving_card_identity() {
        let dir = tmp("delete-phase");
        let path = dir.join("TASKS.md");
        let text = "## First\r\n- [ ] A1 first\r\n\r\n## Second\r\nDone when: done\r\n- [ ] A1 second\r\n";
        fs::write(&path, text).unwrap();
        // Removing the first occurrence would give its ID to the second card.
        assert!(delete_phase(&dir, "TASKS.md", "First", &["A1".into()], false, false).is_err());
        let keep = delete_phase(&dir, "TASKS.md", "Second", &["A1~2".into()], true, false).unwrap();
        assert_eq!(keep.destination.as_deref(), Some("First"));
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
        keep.apply().unwrap();
        let merged = fs::read_to_string(&path).unwrap();
        assert!(!merged.replace("\r\n", "").contains('\n'));
        assert_eq!(read(&dir).items.iter().map(|i| (i.id.as_str(), i.phase.as_deref())).collect::<Vec<_>>(),
            [("A1", Some("First")), ("A1~2", Some("First"))]);
        assert!(matches!(keep.apply(), Err(WriteError::Changed)));
        keep.undo().unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
    }

    #[test]
    fn set_title_keeps_checkbox_tag_and_id() {
        let dir = tmp("title");
        let path = dir.join("TASKS.md");
        fs::write(&path, "## A\n\n- [ ] (doing) A1 old text\n- [ ] A2 two\n").unwrap();
        let got = set_title(&dir, "TASKS.md", "A1", 3, "  new\n  text ").unwrap();
        assert_eq!((got.id.as_str(), got.title.as_str(), got.status), ("A1", "A1 new text", Status::InProgress));
        assert_eq!(fs::read_to_string(&path).unwrap(), "## A\n\n- [ ] (doing) A1 new text\n- [ ] A2 two\n");
        assert!(matches!(set_title(&dir, "TASKS.md", "A2", 3, "x").unwrap_err(), WriteError::Changed));
        assert!(set_title(&dir, "TASKS.md", "A2", 4, "   ").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "## A\n\n- [ ] (doing) A1 new text\n- [ ] A2 two\n");
    }

    #[test]
    fn commit_status_commits_only_that_line() {
        use std::process::Command as C;
        let dir = tmp("commit");
        let g = |args: &[&str]| { let o = C::new("git").arg("-C").arg(&dir).args(args).output().unwrap(); assert!(o.status.success(), "{:?}", o); String::from_utf8_lossy(&o.stdout).trim().to_string() };
        g(&["init", "-q", "-b", "main"]);
        g(&["config", "user.email", "t@example.com"]);
        g(&["config", "user.name", "T"]);
        fs::create_dir_all(dir.join("plan")).unwrap();
        fs::write(dir.join("plan/PLAN.md"), "## A\n\n- [ ] (review) A1 one\n- [ ] A2 two\n").unwrap();
        g(&["add", "."]);
        g(&["commit", "-q", "-m", "first"]);
        // The working copy has another edit too; Accept marks A1 done.
        fs::write(dir.join("plan/PLAN.md"), "## A\n\n- [ ] (review) A1 one\n- [ ] (doing) A2 two\n").unwrap();
        set_status(&dir, "plan/PLAN.md", "A1", 3, Status::Done, None).unwrap();
        let hash = commit_status(&dir, "plan/PLAN.md", "A1", Status::Done, "plan: A1 done").unwrap().unwrap();
        assert_eq!(hash.len(), 7);
        assert_eq!(g(&["show", "HEAD:plan/PLAN.md"]), "## A\n\n- [x] A1 one\n- [ ] A2 two");
        assert_eq!(g(&["log", "-1", "--format=%s"]), "plan: A1 done");
        // Only the other edit is left, unstaged.
        assert_eq!(g(&["status", "--porcelain"]), "M plan/PLAN.md");
        assert!(g(&["diff"]).contains("+- [ ] (doing) A2 two"));
        assert_eq!(g(&["diff", "--cached"]), "");
        // Nothing to do the second time.
        assert_eq!(commit_status(&dir, "plan/PLAN.md", "A1", Status::Done, "x").unwrap(), None);
    }
}
