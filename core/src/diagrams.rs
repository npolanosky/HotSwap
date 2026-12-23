//! Project diagrams: Mermaid and block diagrams shown in the project window's Diagrams tab.
//!
//! Files live beside the project's chat/owner snapshots in Hot Swap's data dir:
//! - `chat/<project id>.diagrams.json`: [`Document`], rewritten atomically.
//!
//! Mermaid source is the source of truth. Node metadata is ordinary Mermaid comments, so an
//! agent can read and edit it with `hotswap diagram`:
//!
//! ```text
//! %% hotswap-node api {"description":"Request entry point","tags":["backend"],"color":"#4f8cff","todo":true}
//! ```
//!
//! Saving a diagram compares node and link fingerprints with the previous save. Added or changed
//! nodes and links become owner to-dos (unless a node is marked `todo:false` or tagged
//! `reference`/`ignore`). Open generated tasks that no longer match the diagram are reconciled;
//! completed ones remain as history.

use crate::chat;
use crate::owner;
use crate::records::Records;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

pub const VERSION: u32 = 1;
pub const DEFAULT_MERMAID: &str = "flowchart LR\n  api[\"API\"] --> db[(\"Database\")]\n";
pub const DEFAULT_BLOCK: &str = "flowchart LR\n  subgraph system[\"System\"]\n    ui[\"UI\"] --> api[\"API\"]\n    api --> db[(\"Database\")]\n  end\n";

fn default_kind() -> String { "mermaid".into() }

/// The complete file stored for one project.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Document {
    pub version: u32,
    pub diagrams: Vec<Diagram>,
}

impl Default for Document {
    fn default() -> Self { Self { version: VERSION, diagrams: Vec::new() } }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Diagram {
    pub id: String,
    /// Fresh token on every committed save; guards the editor against stale overwrites.
    pub revision: String,
    pub title: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    pub source: String,
    pub description: String,
    pub tags: Vec<String>,
    pub color: Option<String>,
    /// Create or refresh an owner to-do when a node is added or changed.
    pub auto_todo: bool,
    pub updated_at: String,
    /// Canonical node state at the last save. The front end does not own this map.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub fingerprints: BTreeMap<String, String>,
}

impl Default for Diagram {
    fn default() -> Self {
        Self {
            id: String::new(),
            revision: String::new(),
            title: String::new(),
            kind: default_kind(),
            source: String::new(),
            description: String::new(),
            tags: Vec::new(),
            color: None,
            auto_todo: true,
            updated_at: String::new(),
            fingerprints: BTreeMap::new(),
        }
    }
}

/// What the editor or CLI submits. Existing fields are kept when an optional field is omitted.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct DiagramEdit {
    pub id: Option<String>,
    pub title: Option<String>,
    pub kind: Option<String>,
    pub source: Option<String>,
    pub description: Option<String>,
    pub tags: Option<Vec<String>>,
    pub color: Option<String>,
    pub auto_todo: Option<bool>,
    /// The revision the editor loaded. Omitted by the CLI; prevents stale UI overwrites.
    pub expected_revision: Option<String>,
    /// Fallback for records saved before revisions existed.
    pub expected_updated_at: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SaveReply {
    pub diagram: Diagram,
    pub created: usize,
    pub updated: usize,
}

/// Structured node metadata carried in a `%% hotswap-node` comment.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default)]
struct NodeMeta {
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    todo: Option<bool>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Node {
    pub id: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub color: Option<String>,
    pub todo: bool,
}

impl Node {
    fn fingerprint(&self) -> String {
        serde_json::to_string(&(self.id.as_str(), self.title.as_str(), self.description.as_str(), &self.tags, &self.color, self.todo))
            .unwrap_or_default()
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Edge {
    pub from: String,
    pub to: String,
    pub label: String,
}

fn path(data: &Path, project: &str) -> io::Result<PathBuf> {
    Ok(chat::path(data, project)?.with_extension("diagrams.json"))
}

/// Read one project's diagrams. A missing file is an empty document.
pub fn read(data: &Path, project: &str) -> io::Result<Document> {
    match fs::read(path(data, project)?) {
        Ok(bytes) => {
            let mut doc: Document = serde_json::from_slice(&bytes)?;
            if doc.version == 0 { doc.version = VERSION; }
            for diagram in &mut doc.diagrams { normalise(diagram); }
            Ok(doc)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Document::default()),
        Err(e) => Err(e),
    }
}

pub fn list(data: &Path, project: &str) -> io::Result<Vec<Diagram>> {
    Ok(read(data, project)?.diagrams)
}

fn normalise(diagram: &mut Diagram) {
    diagram.title = diagram.title.split_whitespace().collect::<Vec<_>>().join(" ");
    diagram.kind = if diagram.kind.eq_ignore_ascii_case("block") { "block".into() } else { default_kind() };
    diagram.tags = clean_tags(&diagram.tags);
    diagram.color = clean_color(diagram.color.as_deref());
}

fn clean_tags(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    tags.iter()
        .map(|t| t.trim().trim_start_matches('#').to_ascii_lowercase())
        .filter(|t| !t.is_empty() && t.len() <= 48
            && t.as_bytes()[0].is_ascii_alphanumeric()
            && t.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.' | '/')))
        .filter(|t| seen.insert(t.clone()))
        .take(24)
        .collect()
}

fn normal_label(text: &str) -> String {
    let text = text.replace("<br/>", " / ").replace("<br>", " / ");
    let mut clean = String::with_capacity(text.len());
    let mut tag = false;
    for c in text.chars() {
        if c == '<' { tag = true; }
        else if c == '>' { tag = false; }
        else if !tag { clean.push(c); }
    }
    clean
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn clean_color(color: Option<&str>) -> Option<String> {
    let c = color?.trim();
    let hex = c.strip_prefix('#')?;
    if matches!(hex.len(), 3 | 6) && hex.chars().all(|x| x.is_ascii_hexdigit()) {
        Some(format!("#{}", hex.to_ascii_lowercase()))
    } else {
        None
    }
}

/// Save an edit atomically. New diagrams establish a baseline without creating tasks. On an
/// existing diagram, added or changed nodes and links upsert owner tasks.
pub fn save(data: &Path, project: &str, records: &Records, edit: DiagramEdit) -> io::Result<SaveReply> {
    let file = path(data, project)?;
    let active_phase = records.active_phase.clone();
    let (saved, created, updated) = chat::locked_update(&file, || read(data, project), |doc| {
        let requested = edit.id.as_deref().map(str::trim).filter(|x| !x.is_empty());
        let found = requested.and_then(|id| doc.diagrams.iter().position(|d| d.id == id));
        if requested.is_some() && found.is_none() {
            return Err(io::Error::other("unknown diagram"));
        }
        let is_new = found.is_none();
        let index = found.unwrap_or_else(|| { doc.diagrams.push(Diagram::default()); doc.diagrams.len() - 1 });
        let old = doc.diagrams[index].clone();
        if !is_new {
            let expected_revision = edit.expected_revision.as_deref().map(str::trim).filter(|v| !v.is_empty());
            let stale = if let Some(expected) = expected_revision {
                expected != old.revision
            } else if let Some(expected) = edit.expected_updated_at.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                expected != old.updated_at
            } else {
                false
            };
            if stale {
                return Err(io::Error::other("Diagram changed elsewhere since it was opened. Reload it before saving."));
            }
        }
        let mut next = old.clone();
        if is_new {
            next.id = uuid::Uuid::new_v4().to_string();
            next.auto_todo = true;
            next.source = DEFAULT_MERMAID.into();
        }
        if let Some(v) = edit.title { next.title = v; }
        if let Some(v) = edit.kind { next.kind = v; }
        if let Some(v) = edit.source { next.source = v; }
        if let Some(v) = edit.description { next.description = v; }
        if let Some(v) = edit.tags { next.tags = v; }
        if let Some(v) = edit.color { next.color = Some(v); }
        if let Some(v) = edit.auto_todo { next.auto_todo = v; }
        normalise(&mut next);

        if next.title.is_empty() { next.title = "Untitled diagram".into(); }
        if next.title.len() > 180 { return Err(io::Error::other("diagram title must be 180 characters or fewer")); }
        if next.source.len() > 512 * 1024 { return Err(io::Error::other("diagram source is over 512 KB")); }
        if next.description.len() > 4096 { return Err(io::Error::other("diagram description is over 4096 bytes")); }

        let (nodes, edges) = parse_graph(&next.source);
        let mut fingerprints = nodes.iter().map(|n| (n.id.clone(), n.fingerprint())).collect::<BTreeMap<_, _>>();
        for edge in &edges {
            let (key, value) = edge_fingerprint(edge);
            fingerprints.insert(key, value);
        }
        let mut created = 0;
        let mut updated = 0;
        if !is_new && next.auto_todo {
            let mut changed_nodes = HashSet::new();
            for node in &nodes {
                let changed = old.fingerprints.get(&node.id) != Some(&node.fingerprint());
                if changed { changed_nodes.insert(node.id.clone()); }
                if !node.todo || !changed { continue; }
                let source = format!("diagram:{}:{}", next.id, node.id);
                let task_title = if next.title.is_empty() { node.title.clone() } else { format!("{}: {}", next.title, node.title) };
                let description = if node.description.is_empty() {
                    if old.fingerprints.contains_key(&node.id) {
                        format!("Changed in diagram “{}”.", next.title)
                    } else {
                        format!("Added in diagram “{}”.", next.title)
                    }
                } else {
                    node.description.clone()
                };
                // Update the owner snapshot before committing the new fingerprints. If this fails,
                // the diagram file is not written and a retry still sees the same node change.
                match owner::upsert_diagram_task(data, project, active_phase.clone(), &source, &task_title, &description, &node.tags, node.color.as_deref())? {
                    "created" => created += 1,
                    _ => updated += 1,
                }
            }
            // Link-only changes are tasks too, unless an endpoint node already generated one.
            for edge in &edges {
                if changed_nodes.contains(&edge.from) || changed_nodes.contains(&edge.to) { continue; }
                let (key, value) = edge_fingerprint(edge);
                if old.fingerprints.get(&key) == Some(&value) { continue; }
                let source = edge_task_source(&next.id, edge);
                let task_title = if edge.label.is_empty() {
                    format!("{}: {} → {}", next.title, edge.from, edge.to)
                } else {
                    format!("{}: {} → {} ({})", next.title, edge.from, edge.to, edge.label)
                };
                let description = if edge.label.is_empty() {
                    format!("New connection between “{}” and “{}” in diagram “{}”.", edge.from, edge.to, next.title)
                } else {
                    format!("Connection “{}” between “{}” and “{}” in diagram “{}”.", edge.label, edge.from, edge.to, next.title)
                };
                match owner::upsert_diagram_task(data, project, active_phase.clone(), &source, &task_title, &description, &["connection".to_string()], next.color.as_deref())? {
                    "created" => created += 1,
                    _ => updated += 1,
                }
            }
        }
        if next.auto_todo {
            let mut keep = Vec::new();
            for node in &nodes {
                if node.todo { keep.push(format!("diagram:{}:{}", next.id, node.id)); }
            }
            for edge in &edges {
                keep.push(edge_task_source(&next.id, edge));
            }
            owner::reconcile_diagram_tasks(data, project, &next.id, &keep)?;
        }
        next.fingerprints = fingerprints;
        next.revision = uuid::Uuid::new_v4().to_string();
        next.updated_at = crate::store::now_utc();
        doc.diagrams[index] = next.clone();
        Ok((next, created, updated))
    })?;
    Ok(SaveReply { diagram: saved, created, updated })
}

pub fn remove(data: &Path, project: &str, id: &str) -> io::Result<()> {
    let file = path(data, project)?;
    chat::locked_update(&file, || read(data, project), |doc| {
        let before = doc.diagrams.len();
        doc.diagrams.retain(|d| d.id != id);
        if doc.diagrams.len() == before { return Err(io::Error::other("unknown diagram")); }
        owner::reconcile_diagram_tasks(data, project, id, &[])?;
        Ok(())
    })
}

/// Parse ordinary Mermaid flowchart nodes plus Hot Swap's node metadata comments. This is
/// intentionally a small parser: the rendered Mermaid library remains the syntax authority, and
/// this only has to find stable node ids, labels and change fingerprints. Non-flowchart types
/// remain renderable in the UI but produce no nodes (and therefore no generated tasks).
pub fn parse_nodes(source: &str) -> Vec<Node> {
    parse_graph(source).0
}

fn diagram_lines(source: &str) -> impl Iterator<Item = &str> {
    let lines: Vec<&str> = source.lines().collect();
    let mut first = 0;
    while first < lines.len() && lines[first].trim().is_empty() { first += 1; }
    if lines.get(first).is_some_and(|line| line.trim() == "---") {
        first += 1;
        while first < lines.len() && lines[first].trim() != "---" { first += 1; }
        first = (first + 1).min(lines.len());
    }
    lines.into_iter().skip(first)
}

fn is_flowchart(source: &str) -> bool {
    diagram_lines(source)
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("%%") && !line.starts_with('#'))
        .is_some_and(|line| {
            let word = line.split(|c: char| c.is_whitespace() || c == ';').next().unwrap_or("");
            word.eq_ignore_ascii_case("flowchart") || word.eq_ignore_ascii_case("graph")
        })
}

/// Parse flowchart nodes and edges plus Hot Swap's node metadata comments. Non-flowchart Mermaid
/// renders normally but is source-only here, so it yields no nodes or edges (and no to-dos).
fn parse_graph(source: &str) -> (Vec<Node>, Vec<Edge>) {
    if !is_flowchart(source) {
        return (Vec::new(), Vec::new());
    }
    let mut metas: BTreeMap<String, NodeMeta> = BTreeMap::new();
    for line in diagram_lines(source) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("%% hotswap-node ") {
            let Some((id, json)) = rest.trim_start().split_once(char::is_whitespace) else { continue };
            if !valid_id(id) { continue; }
            if let Ok(meta) = serde_json::from_str::<NodeMeta>(json.trim()) {
                metas.insert(id.to_string(), meta);
            }
        }
    }

    let mut order = Vec::new();
    let mut labels: BTreeMap<String, String> = BTreeMap::new();
    let mut edges = Vec::new();
    for line in diagram_lines(source) {
        let line = line.trim();
        if line.is_empty() || line.starts_with("%%") || line.starts_with('#') || is_directive(line) {
            continue;
        }
        scan_statement(line, &mut labels, &mut order, &mut edges);
    }

    let nodes = order.into_iter().map(|id| {
        let title = labels.remove(&id).filter(|s| !s.is_empty()).unwrap_or_else(|| id.clone());
        let meta = metas.remove(&id).unwrap_or_default();
        let tags = clean_tags(&meta.tags);
        let todo = meta.todo.unwrap_or_else(|| !tags.iter().any(|t| matches!(t.as_str(), "reference" | "ignore")));
        Node {
            id,
            title,
            description: normal_label(&meta.description.unwrap_or_default()),
            tags,
            color: clean_color(meta.color.as_deref()),
            todo,
        }
    }).collect();
    (nodes, edges)
}

fn edge_fingerprint(edge: &Edge) -> (String, String) {
    let key = format!("@edge:{}->{}:{}", edge.from, edge.to, edge.label);
    let value = serde_json::to_string(&(edge.from.as_str(), edge.to.as_str(), edge.label.as_str())).unwrap_or_default();
    (key, value)
}

fn stable_hash(text: &str) -> u64 {
    let mut hash = 14695981039346656037u64;
    for byte in text.bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(1099511628211);
    }
    hash
}

fn edge_task_source(diagram_id: &str, edge: &Edge) -> String {
    format!("diagram:{}:edge:{}:{}:{:016x}", diagram_id, edge.from, edge.to, stable_hash(&edge.label))
}

fn is_directive(line: &str) -> bool {
    let word = line.split(|c: char| c.is_whitespace() || c == ';').next().unwrap_or("");
    matches!(word.to_ascii_lowercase().as_str(),
        "flowchart" | "graph" | "subgraph" | "end" | "direction" | "classdef" | "class" |
        "style" | "linkstyle" | "click" | "acctitle" | "accdescr" | "acc_title" | "acc_descr")
}

fn valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn reserve(id: &str, labels: &mut BTreeMap<String, String>, order: &mut Vec<String>) {
    if !valid_id(id) || is_keyword(id) { return; }
    if !labels.contains_key(id) {
        labels.insert(id.to_string(), id.to_string());
        order.push(id.to_string());
    }
}

fn is_keyword(id: &str) -> bool {
    matches!(id.to_ascii_lowercase().as_str(), "flowchart" | "graph" | "subgraph" | "end" | "direction" | "classdef" | "class" | "style" | "linkstyle" | "click" | "acctitle" | "accdescr")
}

fn scan_statement(line: &str, labels: &mut BTreeMap<String, String>, order: &mut Vec<String>, edges: &mut Vec<Edge>) {
    let bytes = line.as_bytes();
    let mut i = 0;
    let mut last: Option<(String, usize)> = None;
    let mut pending: Option<(String, usize)> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() || matches!(b, b';' | b',' | b'&') { i += 1; continue; }
        if bytes[i..].starts_with(b":::") {
            i += 3;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'_' | b'-')) { i += 1; }
            continue;
        }
        if b == b'|' {
            i += 1;
            while i < bytes.len() && bytes[i] != b'|' { i += 1; }
            i = (i + 1).min(bytes.len());
            continue;
        }
        if b == b'<' || b == b'-' || b == b'=' {
            if let Some(next) = skip_arrow(bytes, i) {
                if let Some((id, end)) = &last { pending = Some((id.clone(), *end)); }
                i = next;
                continue;
            }
        }
        if b.is_ascii_alphabetic() || b == b'_' {
            let start = i;
            i += 1;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'_' | b'-' | b'.')) { i += 1; }
            let id = line[start..i].to_string();
            let mut j = i;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() { j += 1; }
            if j < bytes.len() && matches!(bytes[j], b'[' | b'(' | b'{' | b'>') {
                let (end, label) = read_shape(line, j);
                reserve(&id, labels, order);
                if !label.is_empty() { labels.insert(id.clone(), label); }
                i = end;
            } else {
                reserve(&id, labels, order);
            }
            if let Some((from, from_end)) = pending.take() {
                let label = edge_label(&line[from_end..start]);
                edges.push(Edge { from, to: id.clone(), label });
            }
            last = Some((id, i));
            continue;
        }
        i += 1;
    }
}

fn edge_label(separator: &str) -> String {
    let s = separator.trim();
    if let Some(a) = s.find('|') {
        if let Some(b) = s[a + 1..].find('|') {
            return s[a + 1..a + 1 + b].trim().to_string();
        }
    }
    s.trim_matches(|c: char| c.is_whitespace() || matches!(c, '-' | '=' | '.' | '<' | '>' | '|' | 'x' | 'o'))
        .to_string()
}

fn skip_arrow(bytes: &[u8], at: usize) -> Option<usize> {
    let rest = &bytes[at..];
    let patterns: &[&[u8]] = &[b"<-->", b"<==>", b"-.->", b"==>", b"-->", b"---", b"===", b"<--", b"<->", b"--o", b"--x", b"==o", b"==x", b"-.-", b"==", b"--", b"->"];
    for p in patterns {
        if rest.starts_with(p) {
            let mut end = at + p.len();
            // Mermaid permits inline link text: A -- text --> B (the text may start with a space).
            if matches!(*p, b"--" | b"==") {
                let mut found = None;
                let mut k = end;
                while k + 2 < bytes.len() {
                    if &bytes[k..k + 3] == b"-->" || &bytes[k..k + 3] == b"---" || &bytes[k..k + 3] == b"==>" || &bytes[k..k + 3] == b"===" {
                        found = Some(k + 3);
                        break;
                    }
                    k += 1;
                }
                if let Some(next) = found { end = next; }
            }
            // Skip an optional |label| after the arrow.
            let mut j = end;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() { j += 1; }
            if j < bytes.len() && bytes[j] == b'|' {
                j += 1;
                while j < bytes.len() && bytes[j] != b'|' { j += 1; }
                end = (j + 1).min(bytes.len());
            }
            return Some(end);
        }
    }
    None
}

fn read_shape(line: &str, start: usize) -> (usize, String) {
    let bytes = line.as_bytes();
    let opener = bytes[start];
    let close = match opener { b'[' | b'>' => b']', b'(' => b')', b'{' => b'}', _ => return (start + 1, String::new()) };
    let mut i = start + 1;
    let mut quote = None;
    while i < bytes.len() {
        let c = bytes[i];
        if let Some(q) = quote {
            if c == q && i > 0 && bytes[i - 1] != b'\\' { quote = None; }
        } else if c == b'"' {
            quote = Some(c);
        } else if c == close {
            break;
        }
        i += 1;
    }
    let end = (i + 1).min(bytes.len());
    let mut label = line[start + 1..i.min(bytes.len())].trim().to_string();
    // Shape wrappers such as [[x]], ((x)), {{x}}, [/x/], [(x)].
    label = label.trim_matches(|c| matches!(c, '[' | ']' | '(' | ')' | '{' | '}' | '/' | '\\')).to_string();
    label = label.trim_matches(|c| c == '"' || c == '\'').trim().to_string();
    (end, normal_label(&label))
}
/// A compact text description used by `hotswap diagram list` and tests.
pub fn summary(diagram: &Diagram) -> String {
    let nodes = parse_nodes(&diagram.source).len();
    format!("{}\t{}\t{}\t{} node{}", diagram.id, diagram.kind, diagram.title, nodes, if nodes == 1 { "" } else { "s" })
}

/// Read `--source FILE` (or stdin for `-`).
pub fn read_source_file(path: &str) -> io::Result<String> {
    if path == "-" {
        let mut text = String::new();
        io::stdin().read_to_string(&mut text)?;
        Ok(text)
    } else {
        fs::read_to_string(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nodes_labels_and_metadata_from_mermaid() {
        let source = r##"---
title: Example
---
flowchart LR
  %% hotwatch ignored
  %% hotswap-node api {"description":"Public entry point","tags":["#Backend","public"],"color":"#4F8CFF","todo":true}
  ui["Web UI"] --> api["API"] --> db[("Project data")]
  api -.-> queue{{"Jobs"}}
  api -- yes --> queue
  api:::hot
  classDef hot fill:#fff;
"##;
        let nodes = parse_nodes(source);
        assert_eq!(nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), vec!["ui", "api", "db", "queue"]);
        let api = nodes.iter().find(|n| n.id == "api").unwrap();
        assert_eq!(api.title, "API");
        assert_eq!(api.description, "Public entry point");
        assert_eq!(api.tags, vec!["backend", "public"]);
        assert_eq!(api.color.as_deref(), Some("#4f8cff"));
        assert!(api.todo);
        assert_eq!(nodes.iter().find(|n| n.id == "db").unwrap().title, "Project data");
        assert!(nodes.iter().find(|n| n.id == "ui").unwrap().todo);
    }

    #[test]
    fn reference_nodes_do_not_become_tasks() {
        let source = r##"flowchart TD
  %% hotswap-node storage {"description":"Managed elsewhere","tags":["reference"]}
  app["App"] --> storage[("Storage")]
  %% hotswap-node app {"todo":false}
"##;
        let nodes = parse_nodes(source);
        assert!(!nodes.iter().find(|n| n.id == "storage").unwrap().todo);
        assert!(!nodes.iter().find(|n| n.id == "app").unwrap().todo);
    }

    #[test]
    fn save_tracks_changes_and_upserts_owner_tasks() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(data.join("plan")).unwrap();
        let records = Records::default();
        let first = save(&data, "p1", &records, DiagramEdit {
            title: Some("Architecture".into()), kind: Some("block".into()),
            source: Some("flowchart LR\n  api[\"API\"] --> db[(\"Database\")]\n".into()), ..Default::default()
        }).unwrap();
        assert!(first.created == 0 && first.updated == 0);
        let id = first.diagram.id.clone();

        let second = save(&data, "p1", &records, DiagramEdit {
            id: Some(id.clone()),
            source: Some("flowchart LR\n  %% hotswap-node api {\"description\":\"Handles requests\",\"tags\":[\"backend\"],\"color\":\"#4f8cff\"}\n  api[\"API\"] --> db[(\"Database\")]\n  queue[\"Queue\"]\n".into()),
            ..Default::default()
        }).unwrap();
        assert_eq!(second.created, 2, "api changed; queue added");
        let todos = owner::read(&data, "p1").unwrap();
        assert_eq!(todos.len(), 2);
        let api = todos.iter().find(|t| t.title.ends_with("API")).unwrap();
        assert_eq!(api.description.as_deref(), Some("Handles requests"));
        assert_eq!(api.tags, vec!["backend"]);
        assert_eq!(api.color.as_deref(), Some("#4f8cff"));

        // Saving the same source does not duplicate tasks.
        let third = save(&data, "p1", &records, DiagramEdit { id: Some(id.clone()), ..Default::default() }).unwrap();
        assert_eq!((third.created, third.updated), (0, 0));
        assert_eq!(owner::read(&data, "p1").unwrap().len(), 2);

        // A later edit updates the still-open task in place.
        let fourth = save(&data, "p1", &records, DiagramEdit {
            id: Some(id.clone()),
            source: Some("flowchart LR\n  %% hotswap-node api {\"description\":\"New text\"}\n  api[\"API v2\"] --> db[(\"Database\")]\n  queue[\"Queue\"]\n".into()),
            ..Default::default()
        }).unwrap();
        assert_eq!((fourth.created, fourth.updated), (0, 1));
        assert_eq!(owner::read(&data, "p1").unwrap().len(), 2);

        let api_id = owner::read(&data, "p1").unwrap().into_iter().find(|t| t.title.ends_with("API v2")).unwrap().id;
        owner::set_done(&data, "p1", &api_id, true).unwrap();
        let fifth = save(&data, "p1", &records, DiagramEdit {
            id: Some(id.clone()),
            source: Some("flowchart LR\n  %% hotswap-node api {\"description\":\"After done\"}\n  api[\"API v3\"] --> db[(\"Database\")]\n  queue[\"Queue\"]\n".into()),
            ..Default::default()
        }).unwrap();
        assert_eq!(fifth.created, 1);
        assert_eq!(owner::read(&data, "p1").unwrap().len(), 3);

        remove(&data, "p1", &id).unwrap();
        assert!(list(&data, "p1").unwrap().is_empty());
        std::fs::remove_dir_all(data).unwrap();
    }
    #[test]
    fn inline_link_text_is_a_label_not_a_node() {
        let (nodes, edges) = parse_graph("flowchart LR\n  A -- yes --> B\n");
        assert_eq!(nodes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), vec!["A", "B"]);
        assert_eq!(edges, vec![Edge { from: "A".into(), to: "B".into(), label: "yes".into() }]);
    }

    #[test]
    fn non_flowchart_mermaid_is_source_only_and_creates_no_tasks() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(data.join("plan")).unwrap();
        let records = Records::default();
        assert!(parse_nodes("sequenceDiagram\n  Alice->>Bob: Hello\n").is_empty());
        let first = save(&data, "p", &records, DiagramEdit {
            title: Some("Sequence".into()), kind: Some("mermaid".into()),
            source: Some("sequenceDiagram\n  Alice->>Bob: Hello\n".into()), ..Default::default()
        }).unwrap();
        let second = save(&data, "p", &records, DiagramEdit {
            id: Some(first.diagram.id), source: Some("sequenceDiagram\n  Alice->>Bob: Changed\n  Bob-->>Alice: Reply\n".into()), ..Default::default()
        }).unwrap();
        assert_eq!((second.created, second.updated), (0, 0));
        assert!(owner::read(&data, "p").unwrap().is_empty());
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn link_only_changes_create_and_refresh_tasks() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(data.join("plan")).unwrap();
        let records = Records::default();
        let first = save(&data, "p2", &records, DiagramEdit {
            title: Some("Flow".into()), kind: Some("mermaid".into()),
            source: Some("flowchart LR\n  a[\"A\"] --> b[\"B\"]\n".into()), ..Default::default()
        }).unwrap();
        let id = first.diagram.id;
        // Establish the added node first.
        let with_c = save(&data, "p2", &records, DiagramEdit {
            id: Some(id.clone()),
            source: Some("flowchart LR\n  a[\"A\"] --> b[\"B\"]\n  c[\"C\"]\n".into()), ..Default::default()
        }).unwrap();
        assert_eq!((with_c.created, with_c.updated), (1, 0));
        // Now add a link between already-known nodes: the link itself creates a task.
        let linked = save(&data, "p2", &records, DiagramEdit {
            id: Some(id.clone()),
            source: Some("flowchart LR\n  a[\"A\"] --> b[\"B\"]\n  b --> c[\"C\"]\n".into()), ..Default::default()
        }).unwrap();
        assert_eq!((linked.created, linked.updated), (1, 0));
        let todos = owner::read(&data, "p2").unwrap();
        assert!(todos.iter().any(|t| t.title.ends_with("b → c") && t.tags == vec!["connection"]));
        // Re-saving the same graph is idempotent. A renamed link reconciles its old task away and
        // creates one for the new labelled link; a parallel labelled link gets its own task.
        let again = save(&data, "p2", &records, DiagramEdit { id: Some(id.clone()), ..Default::default() }).unwrap();
        assert_eq!((again.created, again.updated), (0, 0));
        let relabeled = save(&data, "p2", &records, DiagramEdit {
            id: Some(id.clone()),
            source: Some("flowchart LR\n  a[\"A\"] --> b[\"B\"]\n  b -->|sync| c[\"C\"]\n".into()), ..Default::default()
        }).unwrap();
        assert_eq!((relabeled.created, relabeled.updated), (1, 0));
        let parallel = save(&data, "p2", &records, DiagramEdit {
            id: Some(id),
            source: Some("flowchart LR\n  a[\"A\"] --> b[\"B\"]\n  b -->|sync| c[\"C\"]\n  b -->|async| c[\"C\"]\n".into()), ..Default::default()
        }).unwrap();
        assert_eq!((parallel.created, parallel.updated), (1, 0));
        let link_tasks = owner::read(&data, "p2").unwrap().into_iter().filter(|t| t.tags == vec!["connection"]).collect::<Vec<_>>();
        assert_eq!(link_tasks.len(), 2);
        assert!(link_tasks.iter().any(|t| t.title.ends_with("(sync)")));
        assert!(link_tasks.iter().any(|t| t.title.ends_with("(async)")));
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn stale_ui_save_is_rejected_until_reloaded() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(data.join("plan")).unwrap();
        let records = Records::default();
        let first = save(&data, "p3", &records, DiagramEdit {
            title: Some("Map".into()), kind: Some("mermaid".into()),
            source: Some("flowchart LR\n  a[\"A\"] --> b[\"B\"]\n".into()), ..Default::default()
        }).unwrap();
        let stale = save(&data, "p3", &records, DiagramEdit {
            id: Some(first.diagram.id.clone()),
            expected_revision: Some("stale-revision".into()),
            expected_updated_at: Some("1999-01-01T00:00:00Z".into()),
            source: Some("flowchart LR\n  a[\"Changed\"] --> b[\"B\"]\n".into()), ..Default::default()
        });
        assert!(stale.is_err());
        assert!(list(&data, "p3").unwrap()[0].source.contains("a[\"A\"]"));
        let fresh = save(&data, "p3", &records, DiagramEdit {
            id: Some(first.diagram.id), expected_revision: Some(first.diagram.revision), expected_updated_at: Some(first.diagram.updated_at),
            source: Some("flowchart LR\n  a[\"Changed\"] --> b[\"B\"]\n".into()), ..Default::default()
        }).unwrap();
        assert_eq!(fresh.created, 1);
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn removing_nodes_and_diagrams_cleans_open_generated_tasks_only() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(data.join("plan")).unwrap();
        let records = Records::default();
        let first = save(&data, "p4", &records, DiagramEdit {
            title: Some("Cleanup".into()), kind: Some("mermaid".into()),
            source: Some("flowchart LR\n  a[\"A\"]\n".into()), ..Default::default()
        }).unwrap();
        let id = first.diagram.id;
        save(&data, "p4", &records, DiagramEdit {
            id: Some(id.clone()),
            source: Some("flowchart LR\n  a[\"A\"]\n  b[\"B\"]\n  c[\"C\"]\n".into()), ..Default::default()
        }).unwrap();
        let todos = owner::read(&data, "p4").unwrap();
        let b = todos.iter().find(|t| t.title.ends_with("B")).unwrap().id.clone();
        owner::set_done(&data, "p4", &b, true).unwrap();
        // Remove B and C: B stays as completed history; C's open task is removed.
        save(&data, "p4", &records, DiagramEdit {
            id: Some(id.clone()), source: Some("flowchart LR\n  a[\"A\"]\n".into()), ..Default::default()
        }).unwrap();
        let left = owner::read(&data, "p4").unwrap();
        assert_eq!(left.len(), 1);
        assert!(left[0].done && left[0].title.ends_with("B"));
        remove(&data, "p4", &id).unwrap();
        assert_eq!(owner::read(&data, "p4").unwrap().len(), 1, "completed history stays");
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn apostrophes_in_unquoted_labels_stay_in_one_node() {
        let (nodes, edges) = parse_graph("flowchart LR\n  A[User's data] --> B[\"End\"]\n");
        assert_eq!(nodes.iter().map(|n| (n.id.as_str(), n.title.as_str())).collect::<Vec<_>>(), vec![("A", "User's data"), ("B", "End")]);
        assert_eq!(edges, vec![Edge { from: "A".into(), to: "B".into(), label: String::new() }]);
    }

}
