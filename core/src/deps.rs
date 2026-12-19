//! The programs Hot Swap leans on, and whether this machine has them (H1).
//!
//! A GUI app often starts with a thinner PATH than a shell (macOS launches apps from Finder with
//! `/usr/bin:/bin:…`), so besides PATH the usual install folders are searched too.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
pub struct Dep {
    pub id: &'static str,
    pub name: &'static str,
    /// What Hot Swap does with it.
    pub why: &'static str,
    /// Hot Swap can't do its job without it (an agent is "needed" as a pair, see `Deps::agents_ok`).
    pub required: bool,
    pub path: Option<PathBuf>,
    pub version: Option<String>,
    pub hint: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct Deps {
    pub deps: Vec<Dep>,
    /// At least one of Claude Code / Codex is installed.
    pub agents_ok: bool,
    /// Everything required is there and there's an agent: nothing to tell the user.
    pub ok: bool,
}

const SPEC: [(&str, &str, &str, bool, &str); 6] = [
    ("tmux", "tmux", "Runs each agent in a window of its own and shows it in the Terminal tab.", true, "brew install tmux  (or apt install tmux)"),
    ("git", "git", "Reads each project's status and commits for Review.", true, "xcode-select --install  (or apt install git)"),
    ("claude", "Claude Code", "Agent for starting runs.", false, "npm i -g @anthropic-ai/claude-code"),
    ("codex", "Codex", "Agent for starting runs.", false, "npm i -g @openai/codex"),
    ("python3", "Python 3", "Runs the usage-meter and message-hook scripts (Settings › General › Claude Code).", false, "brew install python  (or apt install python3)"),
    ("ollama", "Ollama", "Local models for the Ollama agent. Hot Swap drives them itself, so no Codex or Claude Code is needed (Settings can hand them to either).", false, "brew install ollama  (or ollama.com/download)"),
];

/// Folders searched after PATH.
fn extra_dirs(home: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].iter().map(PathBuf::from).collect();
    for d in [".local/bin", ".cargo/bin", ".npm-global/bin", ".bun/bin", ".claude/local"] {
        v.push(home.join(d));
    }
    v
}

/// Where `name` is, searching `dirs` in order (plain files that are executable).
pub fn find_in(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    dirs.iter().map(|d| d.join(name)).find(|p| is_exec(p))
}

fn is_exec(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        p.is_file()
    }
}

fn version(path: &Path, id: &str) -> Option<String> {
    let flag = if id == "tmux" { "-V" } else { "--version" };
    let out = Command::new(path).arg(flag).output().ok()?;
    let text = String::from_utf8_lossy(if out.stdout.is_empty() { &out.stderr } else { &out.stdout }).into_owned();
    text.lines().next().map(|l| l.trim().to_string()).filter(|l| !l.is_empty())
}

/// PATH, then the usual install folders.
pub fn search_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    dirs.extend(extra_dirs(home));
    dirs
}

/// A program started from Finder or a desktop launcher gets a bare PATH (`/usr/bin:/bin:…`), so
/// `tmux`, `claude` or `codex` in Homebrew, npm or `~/.local` wouldn't be found by anything Hot
/// Swap runs by name. At start, add your login shell's PATH (asked once, with a short timeout)
/// and the usual install folders to this process's PATH, which everything it spawns inherits.
pub fn fix_path(home: &Path) {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    for d in login_shell_path().into_iter().chain(extra_dirs(home)) {
        if d.is_dir() && !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    if let Ok(joined) = std::env::join_paths(dirs) {
        std::env::set_var("PATH", joined);
    }
}

/// The PATH your login shell would give a terminal, or nothing (Windows, no shell, too slow).
fn login_shell_path() -> Vec<PathBuf> {
    #[cfg(unix)]
    {
        use std::io::Read;
        use std::process::Stdio;
        let Some(shell) = std::env::var_os("SHELL") else { return vec![] };
        let Ok(mut child) = Command::new(shell).args(["-lc", "printf '<<%s>>' \"$PATH\""]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else { return vec![] };
        let mut out = child.stdout.take().expect("piped");
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = out.read_to_string(&mut text);
            let _ = tx.send(text);
        });
        let text = match rx.recv_timeout(std::time::Duration::from_secs(3)) {
            Ok(t) => t,
            Err(_) => {
                let _ = child.kill();
                return vec![];
            }
        };
        let _ = child.wait();
        // Profile scripts may print other things; the marker finds our line.
        let Some(start) = text.rfind("<<") else { return vec![] };
        let Some(len) = text[start + 2..].find(">>") else { return vec![] };
        std::env::split_paths(&text[start + 2..start + 2 + len]).collect()
    }
    #[cfg(not(unix))]
    {
        vec![]
    }
}

pub fn check(home: &Path) -> Deps {
    let dirs = search_dirs(home);
    let deps: Vec<Dep> = SPEC
        .iter()
        .map(|&(id, name, why, required, hint)| {
            let path = find_in(id, &dirs);
            let version = path.as_deref().and_then(|p| version(p, id));
            Dep { id, name, why, required, path, version, hint }
        })
        .collect();
    let has = |id: &str| deps.iter().any(|d| d.id == id && d.path.is_some());
    let agents_ok = has("claude") || has("codex");
    let ok = agents_ok && deps.iter().filter(|d| d.required).all(|d| d.path.is_some());
    Deps { deps, agents_ok, ok }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn finds_executables_only() {
        let dir = std::env::temp_dir().join(format!("hs-deps-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("yes"), "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(dir.join("yes"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(dir.join("no"), "x").unwrap();
        assert_eq!(find_in("yes", &[dir.clone()]), Some(dir.join("yes")));
        assert_eq!(find_in("no", &[dir.clone()]), None);
        assert_eq!(find_in("missing", &[dir.clone()]), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
