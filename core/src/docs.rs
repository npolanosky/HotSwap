//! The Documents tab (D142): the text documents and agent files of a project, plus the agents'
//! own files in the home folder. Listing, reading, searching and saving. Files that hold
//! credentials are never listed, read or written, and a path can't leave its root.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_FILES: usize = 3000;
const MAX_VISITED: usize = 40_000;
const MAX_DEPTH: usize = 8;
const MAX_BYTES: u64 = 1024 * 1024;
const SEARCH_BYTES: u64 = 256 * 1024;
const MAX_HITS: usize = 200;

/// Build output and dependencies: never documents, often huge.
const SKIP_DIRS: &[&str] = &[".git", "node_modules", "target", "dist", "build", "vendor", "venv", ".venv", "__pycache__", ".next", ".cache", "worktrees", ".worktrees"];
const DOC_EXT: &[&str] = &["md", "markdown", "mdx", "txt", "rst", "adoc"];
const CONFIG_EXT: &[&str] = &["json", "jsonc", "json5", "toml", "yaml", "yml", "ini", "cfg", "conf", "mdc"];
const CONFIG_NAMES: &[&str] = &[".gitignore", ".gitattributes", ".editorconfig", ".dockerignore", ".cursorrules", ".windsurfrules", ".clinerules"];
const AGENT_NAMES: &[&str] = &["agents.md", "claude.md", "claude.local.md", "gemini.md", "skill.md", ".mcp.json", "mcp.json", ".cursorrules", ".windsurfrules", ".clinerules", "copilot-instructions.md"];
const AGENT_DIRS: &[&str] = &[".claude", ".codex", ".cursor", ".gemini", ".agents"];

/// Where a document lives: in the project, or among the agents' files in the home folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Project,
    Home,
}

#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub scope: Scope,
    /// Relative to the project, or (home) as shown: `~/.claude/CLAUDE.md`.
    pub path: String,
    /// `doc`, `agent` or `config`.
    pub kind: &'static str,
    pub hidden: bool,
    pub size: u64,
    pub modified: u64,
    pub readonly: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Listing {
    pub files: Vec<Entry>,
    /// The project has more than is listed.
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Document {
    pub text: String,
    /// Sent back with a save, so a change made meanwhile (an agent's) isn't overwritten.
    pub version: String,
    pub readonly: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Hit {
    pub scope: Scope,
    pub path: String,
    pub line: usize,
    pub text: String,
}

fn fail(msg: impl Into<String>) -> io::Error {
    io::Error::other(msg.into())
}

/// Files that hold keys or tokens. The server may be on a network, so they are never served.
fn secret(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with(".env")
        || n.ends_with(".env")
        || [".pem", ".key", ".p12", ".pfx"].iter().any(|e| n.ends_with(e))
        || ["auth.json", ".credentials.json", "credentials.json", ".netrc", ".npmrc", ".pypirc"].contains(&n.as_str())
        || n.starts_with("id_rsa")
        || n.starts_with("id_ed25519")
        || n.starts_with("secrets.")
}

fn ext(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

/// The kind of a project file by its relative path, or None if the tab doesn't show it.
fn kind_of(rel: &str) -> Option<&'static str> {
    let mut parts: Vec<&str> = rel.split('/').collect();
    let name = parts.pop()?;
    if secret(name) || parts.contains(&".git") {
        return None;
    }
    let lower = name.to_ascii_lowercase();
    let e = ext(name);
    let text = DOC_EXT.contains(&e.as_str()) || CONFIG_EXT.contains(&e.as_str()) || CONFIG_NAMES.contains(&lower.as_str());
    if !text {
        return None;
    }
    if AGENT_NAMES.contains(&lower.as_str()) || parts.iter().any(|p| AGENT_DIRS.contains(p)) {
        Some("agent")
    } else if DOC_EXT.contains(&e.as_str()) {
        Some("doc")
    } else {
        Some("config")
    }
}

fn stamp(m: &fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0)
}

fn entry(scope: Scope, path: String, kind: &'static str, meta: &fs::Metadata, readonly: bool) -> Entry {
    let hidden = path.trim_start_matches("~/").split('/').any(|p| p.starts_with('.'));
    Entry { scope, path, kind, hidden, size: meta.len(), modified: stamp(meta), readonly }
}

/// The real file behind `rel` under `root`; refuses anything that resolves outside it, into
/// `.git`, or to a credential file.
fn inside(root: &Path, rel: &str) -> io::Result<PathBuf> {
    let p = Path::new(rel);
    if rel.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(fail("not a path inside the project"));
    }
    let root = fs::canonicalize(root)?;
    let full = fs::canonicalize(root.join(p))?;
    let real = full.strip_prefix(&root).map_err(|_| fail("that file is outside the project"))?;
    let real = real.to_string_lossy().replace('\\', "/");
    if kind_of(&real).is_none() {
        return Err(fail("Documents doesn't open that kind of file"));
    }
    Ok(full)
}

fn walk(root: &Path) -> (Vec<Entry>, bool) {
    let mut out = Vec::new();
    let mut visited = 0;
    // Breadth first, so the top of the project is listed even when it has to be cut short.
    let mut queue = VecDeque::from([(root.to_path_buf(), String::new(), 0)]);
    while let Some((dir, prefix, depth)) = queue.pop_front() {
        let Ok(read) = fs::read_dir(&dir) else { continue };
        let mut children: Vec<_> = read.filter_map(|e| e.ok()).collect();
        children.sort_by_key(|e| e.file_name());
        for child in children {
            visited += 1;
            if visited > MAX_VISITED || out.len() >= MAX_FILES {
                return (out, true);
            }
            let name = child.file_name().to_string_lossy().into_owned();
            let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let Ok(t) = child.file_type() else { continue };
            if t.is_dir() {
                if depth < MAX_DEPTH && !SKIP_DIRS.contains(&name.as_str()) {
                    queue.push_back((child.path(), rel, depth + 1));
                }
                continue;
            }
            let Some(kind) = kind_of(&rel) else { continue };
            // A linked file counts only if it stays in the project.
            if t.is_symlink() && inside(root, &rel).is_err() {
                continue;
            }
            let Ok(meta) = fs::metadata(child.path()) else { continue };
            if meta.is_file() {
                out.push(entry(Scope::Project, rel, kind, &meta, false));
            }
        }
    }
    (out, false)
}

/// Claude Code's folder name for a project's memory: the path with everything odd dashed.
fn claude_slug(dir: &Path) -> String {
    dir.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

fn files_under(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(read) = fs::read_dir(dir) else { return };
    let mut children: Vec<_> = read.filter_map(|e| e.ok()).map(|e| e.path()).collect();
    children.sort();
    for p in children {
        if out.len() >= 500 {
            return;
        }
        if p.is_dir() {
            if depth > 0 {
                files_under(&p, depth - 1, out);
            }
        } else if DOC_EXT.contains(&ext(&p.to_string_lossy()).as_str()) {
            out.push(p);
        }
    }
}

/// The agents' files in the home folder: (shown path, file, read only). Only these can be
/// opened in the home scope. Symlinked dotfiles are common here, so they are followed.
fn home_files(home: &Path, project: &Path) -> Vec<(String, PathBuf, bool)> {
    let mut paths: Vec<(PathBuf, bool)> = [".claude/CLAUDE.md", ".claude/settings.json", ".claude/settings.local.json", ".codex/AGENTS.md", ".gemini/GEMINI.md", ".gemini/settings.json"]
        .iter()
        .map(|p| (home.join(p), false))
        .collect();
    paths.push((crate::mcp::codex_config(home), false));
    // Claude Code rewrites this all the time: an edit from here would be lost or would lose its.
    paths.push((crate::mcp::claude_config(home), true));
    let mut more = Vec::new();
    for dir in [".claude/agents", ".claude/commands", ".claude/skills", ".codex/prompts", ".codex/skills"] {
        files_under(&home.join(dir), 2, &mut more);
    }
    let mut slugs = vec![claude_slug(project)];
    if let Ok(real) = fs::canonicalize(project) {
        slugs.push(claude_slug(&real));
    }
    slugs.dedup();
    for slug in slugs {
        files_under(&home.join(".claude/projects").join(slug).join("memory"), 1, &mut more);
    }
    paths.extend(more.into_iter().map(|p| (p, false)));
    paths
        .into_iter()
        .filter(|(p, _)| p.is_file() && !fs::canonicalize(p).ok().and_then(|c| c.file_name().map(|n| secret(&n.to_string_lossy()))).unwrap_or(true))
        .map(|(p, ro)| {
            let shown = match p.strip_prefix(home) {
                Ok(rel) => format!("~/{}", rel.to_string_lossy().replace('\\', "/")),
                Err(_) => p.to_string_lossy().into_owned(),
            };
            (shown, p, ro)
        })
        .collect()
}

pub fn list(project: &Path, home: &Path) -> io::Result<Listing> {
    let root = fs::canonicalize(project)?;
    let (mut files, truncated) = walk(&root);
    for (shown, path, readonly) in home_files(home, project) {
        if let Ok(meta) = fs::metadata(&path) {
            files.push(entry(Scope::Home, shown, "agent", &meta, readonly));
        }
    }
    Ok(Listing { files, truncated })
}

fn resolve(project: &Path, home: &Path, scope: Scope, path: &str) -> io::Result<(PathBuf, bool)> {
    match scope {
        Scope::Project => Ok((inside(project, path)?, false)),
        Scope::Home => {
            let (_, p, ro) = home_files(home, project).into_iter().find(|(shown, ..)| shown == path).ok_or_else(|| fail("that file isn't one of the agents' files"))?;
            Ok((fs::canonicalize(p)?, ro))
        }
    }
}

fn version(bytes: &[u8]) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut h);
    format!("{}-{:016x}", bytes.len(), h.finish())
}

fn load(path: &Path) -> io::Result<String> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() {
        return Err(fail("not a file"));
    }
    if meta.len() > MAX_BYTES {
        return Err(fail("that file is over 1 MB: too big for Documents"));
    }
    String::from_utf8(fs::read(path)?).map_err(|_| fail("that file isn't text"))
}

pub fn read(project: &Path, home: &Path, scope: Scope, path: &str) -> io::Result<Document> {
    let (file, readonly) = resolve(project, home, scope, path)?;
    let text = load(&file)?;
    Ok(Document { version: version(text.as_bytes()), text, readonly })
}

/// Where a new document goes: inside the project, through no link that leaves it.
fn fresh(project: &Path, rel: &str) -> io::Result<PathBuf> {
    let p = Path::new(rel);
    if rel.is_empty() || rel.ends_with('/') || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(fail("not a path inside the project"));
    }
    if kind_of(rel).is_none() {
        return Err(fail("give it a text file name, such as notes.md"));
    }
    let root = fs::canonicalize(project)?;
    let full = root.join(p);
    if full.symlink_metadata().is_ok() {
        return Err(fail(format!("{rel} already exists")));
    }
    let existing = full.ancestors().skip(1).find(|a| a.symlink_metadata().is_ok()).ok_or_else(|| fail("no folder for it"))?;
    let real = fs::canonicalize(existing)?;
    if !real.starts_with(&root) || real.strip_prefix(&root).is_ok_and(|r| r.components().any(|c| c.as_os_str() == ".git")) {
        return Err(fail("that folder is outside the project"));
    }
    Ok(full)
}

/// Save `text`. `base` is the version that was read; None makes a new project file.
/// Returns the new version.
pub fn save(project: &Path, home: &Path, scope: Scope, path: &str, text: &str, base: Option<&str>) -> io::Result<String> {
    if text.len() as u64 > MAX_BYTES {
        return Err(fail("over 1 MB: too big for Documents"));
    }
    let Some(base) = base else {
        if scope != Scope::Project {
            return Err(fail("new documents go in the project"));
        }
        let file = fresh(project, path)?;
        fs::create_dir_all(file.parent().ok_or_else(|| fail("no folder for it"))?)?;
        fs::OpenOptions::new().write(true).create_new(true).open(&file)?.write_all(text.as_bytes())?;
        return Ok(version(text.as_bytes()));
    };
    let (file, readonly) = resolve(project, home, scope, path)?;
    if readonly {
        return Err(fail("that file is read only here"));
    }
    let old = load(&file)?;
    if version(old.as_bytes()) != base {
        return Err(fail("changed on disk since you opened it"));
    }
    // An agent reads these: don't turn good JSON into bad.
    if ext(path) == "json" && serde_json::from_str::<serde_json::Value>(&old).is_ok() {
        serde_json::from_str::<serde_json::Value>(text).map_err(|e| fail(format!("not saved: that isn't valid JSON ({e})")))?;
    }
    // Beside the file, then renamed over it, keeping its permissions.
    let tmp = file.with_file_name(format!(".{}.hotswap-tmp", file.file_name().and_then(|n| n.to_str()).unwrap_or("doc")));
    let wrote = (|| {
        let perms = fs::metadata(&file)?.permissions();
        let _ = fs::remove_file(&tmp);
        let mut out = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        out.set_permissions(perms)?;
        out.write_all(text.as_bytes())?;
        fs::rename(&tmp, &file)
    })();
    if wrote.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    wrote.map(|()| version(text.as_bytes()))
}

/// Lines holding `query` (any case), and files whose name holds it (line 0).
pub fn search(project: &Path, home: &Path, query: &str) -> io::Result<Vec<Hit>> {
    let q = query.trim().to_lowercase();
    let mut hits = Vec::new();
    if q.is_empty() {
        return Ok(hits);
    }
    // Once for the whole search: finding the home files means reading several folders.
    let agents = home_files(home, project);
    for f in list(project, home)?.files {
        if hits.len() >= MAX_HITS {
            break;
        }
        if f.path.to_lowercase().contains(&q) {
            hits.push(Hit { scope: f.scope, path: f.path.clone(), line: 0, text: String::new() });
        }
        if f.size > SEARCH_BYTES {
            continue;
        }
        let file = match f.scope {
            Scope::Project => inside(project, &f.path).ok(),
            Scope::Home => agents.iter().find(|(shown, ..)| *shown == f.path).map(|(_, p, _)| p.clone()),
        };
        let Some(Ok(text)) = file.map(|p| load(&p)) else { continue };
        for (i, line) in text.lines().enumerate().filter(|(_, l)| l.to_lowercase().contains(&q)).take(5) {
            hits.push(Hit { scope: f.scope, path: f.path.clone(), line: i + 1, text: line.trim().chars().take(200).collect() });
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn put(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }
    fn fixture(name: &str) -> (Tmp, PathBuf, PathBuf) {
        let t = Tmp(std::env::temp_dir().join(format!("hs-docs-{name}-{}", std::process::id())));
        let (project, home) = (t.0.join("project"), t.0.join("home"));
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&home).unwrap();
        (t, project, home)
    }

    #[test]
    fn lists_documents_and_agent_files_but_no_secrets_or_build_output() {
        let (_t, p, h) = fixture("list");
        for f in ["README.md", "plan/PLAN.md", "AGENTS.md", ".mcp.json", ".claude/settings.json", ".gitignore", "package.json", "src/main.rs", ".env", "auth.json", "node_modules/a/README.md", ".git/config.toml"] {
            put(&p, f, "x");
        }
        put(&h, ".claude/CLAUDE.md", "x");
        put(&h, ".claude/.credentials.json", "x");
        put(&h, ".codex/auth.json", "x");
        put(&h, &format!(".claude/projects/{}/memory/MEMORY.md", claude_slug(&fs::canonicalize(&p).unwrap())), "x");
        let l = list(&p, &h).unwrap();
        let of = |s: Scope| l.files.iter().filter(|f| f.scope == s).map(|f| (f.path.as_str(), f.kind)).collect::<Vec<_>>();
        let mut project = of(Scope::Project);
        project.sort();
        assert_eq!(project, [(".claude/settings.json", "agent"), (".gitignore", "config"), (".mcp.json", "agent"), ("AGENTS.md", "agent"), ("README.md", "doc"), ("package.json", "config"), ("plan/PLAN.md", "doc")]);
        let home = of(Scope::Home);
        assert_eq!(home.len(), 2, "{home:?}");
        assert!(home[0].0 == "~/.claude/CLAUDE.md" && home[1].0.ends_with("/memory/MEMORY.md"));
    }

    #[test]
    fn paths_cannot_leave_the_project_or_reach_secrets() {
        let (t, p, h) = fixture("paths");
        put(&t.0, "outside.md", "secret");
        put(&p, ".env", "K=1");
        put(&p, "a.md", "a");
        for bad in ["../outside.md", "/etc/hostname", ".env", "a.md/../../outside.md", ""] {
            assert!(read(&p, &h, Scope::Project, bad).is_err(), "{bad}");
            assert!(save(&p, &h, Scope::Project, bad, "x", None).is_err(), "{bad}");
        }
        assert!(read(&p, &h, Scope::Home, "~/../outside.md").is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(t.0.join("outside.md"), p.join("link.md")).unwrap();
            symlink(p.join(".env"), p.join("env.md")).unwrap();
            symlink(&t.0, p.join("up")).unwrap();
            assert!(read(&p, &h, Scope::Project, "link.md").is_err());
            assert!(read(&p, &h, Scope::Project, "env.md").is_err());
            assert!(save(&p, &h, Scope::Project, "up/new.md", "x", None).is_err());
            assert!(list(&p, &h).unwrap().files.iter().all(|f| f.path == "a.md"));
        }
    }

    #[test]
    fn saves_only_over_the_version_that_was_read() {
        let (_t, p, h) = fixture("save");
        put(&p, "a.md", "one");
        let d = read(&p, &h, Scope::Project, "a.md").unwrap();
        fs::write(p.join("a.md"), "an agent wrote this").unwrap();
        assert!(save(&p, &h, Scope::Project, "a.md", "mine", Some(&d.version)).unwrap_err().to_string().contains("changed on disk"));
        assert_eq!(fs::read_to_string(p.join("a.md")).unwrap(), "an agent wrote this");
        let d = read(&p, &h, Scope::Project, "a.md").unwrap();
        let v = save(&p, &h, Scope::Project, "a.md", "mine", Some(&d.version)).unwrap();
        assert_eq!(fs::read_to_string(p.join("a.md")).unwrap(), "mine");
        assert_eq!(read(&p, &h, Scope::Project, "a.md").unwrap().version, v);
    }

    #[test]
    fn makes_new_files_without_overwriting_and_keeps_json_valid() {
        let (_t, p, h) = fixture("new");
        save(&p, &h, Scope::Project, "notes/idea.md", "# Idea", None).unwrap();
        assert!(save(&p, &h, Scope::Project, "notes/idea.md", "again", None).is_err());
        assert!(save(&p, &h, Scope::Project, "run.sh", "x", None).is_err());
        put(&p, ".mcp.json", "{}");
        let d = read(&p, &h, Scope::Project, ".mcp.json").unwrap();
        assert!(save(&p, &h, Scope::Project, ".mcp.json", "{", Some(&d.version)).is_err());
        save(&p, &h, Scope::Project, ".mcp.json", "{\"mcpServers\":{}}", Some(&d.version)).unwrap();
    }

    #[test]
    fn claude_json_is_read_only_and_search_finds_lines_and_names() {
        let (_t, p, h) = fixture("search");
        put(&h, ".claude.json", "{}");
        put(&p, "a.md", "first\nsee [[Target]]\n");
        put(&p, "target.md", "x");
        if std::env::var_os("CLAUDE_CONFIG_DIR").is_none() {
            let d = read(&p, &h, Scope::Home, "~/.claude.json").unwrap();
            assert!(d.readonly && save(&p, &h, Scope::Home, "~/.claude.json", "{}", Some(&d.version)).is_err());
        }
        let hits = search(&p, &h, "target").unwrap();
        assert!(hits.iter().any(|x| x.path == "a.md" && x.line == 2));
        assert!(hits.iter().any(|x| x.path == "target.md" && x.line == 0));
    }
}
