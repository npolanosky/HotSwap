//! Scan a projects root: every immediate child directory becomes a board entry.
//! Loose files are ignored. Nothing is scanned recursively, except the Sandbox case: a child
//! folder named `sandbox` (any case) also lists its own immediate subfolders, as mini
//! projects named `Sandbox/<sub>`, so ids, paths (`root.join(name)`) and runs work unchanged.
//!
//! Groups work the same way, one level deeper at most: a top-level folder marked as a group
//! (`ProjectMeta::group`) lists its subfolders as projects named `<group>/<sub>`, and a subfolder
//! of a group marked as a group too (a subgroup) lists its own as `<group>/<sub>/<project>`.
//! The group folders themselves stay entries (`is_group`), drawn as areas the projects sit in.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use crate::check::{check, GitState};
use crate::directory::{icon_in, shell_for_icon, Shell};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// Folder name; also the stable key on this machine.
    pub name: String,
    pub path: PathBuf,
    pub shell: Shell,
    /// Raw `Icon=` value, kept so unknown colours can be shown or fixed.
    pub icon: Option<String>,
    pub git: GitState,
    /// The Sandbox case folder itself.
    pub case: bool,
    /// For a mini project, the case folder it sits in (e.g. `Sandbox`).
    pub group: Option<String>,
    /// For a project or subgroup inside a group, that group's key (`Tools` or `Tools/CNC`).
    pub parent: Option<String>,
    /// A folder marked as a group: its subfolders are the projects.
    pub is_group: bool,
}

/// The folders marked as groups (keys), as the store has them. Kept here, process-wide, so
/// every path → project lookup (sessions, the agents' CLI) agrees with the board without
/// passing the store around. `Store::open` and `set_group` keep it current.
static GROUPS: RwLock<BTreeSet<String>> = RwLock::new(BTreeSet::new());

pub fn set_groups(keys: impl IntoIterator<Item = String>) {
    *GROUPS.write().unwrap_or_else(|e| e.into_inner()) = keys.into_iter().collect();
}

/// Whether `key` is a folder marked as a group (a top-level group, or a subgroup in one).
pub fn is_group(key: &str) -> bool {
    GROUPS.read().unwrap_or_else(|e| e.into_inner()).contains(key)
}

pub(crate) fn groups() -> BTreeSet<String> {
    GROUPS.read().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Whether `key` may be marked as a group: a top-level folder (not the Sandbox case), or a
/// direct subfolder of a top-level group. Groups go no deeper than that.
pub fn can_be_group(key: &str) -> bool {
    match key.split('/').collect::<Vec<_>>()[..] {
        [top] => !top.is_empty() && !is_sandbox(top),
        [top, sub] => !sub.is_empty() && !is_sandbox(top) && is_group(top),
        _ => false,
    }
}

/// The project a path belongs to, from its parts relative to the root: the top folder, or
/// deeper inside the Sandbox case and groups (`Sandbox/<sub>`, `<group>/<sub>`,
/// `<group>/<subgroup>/<project>`).
pub fn key_for<I: IntoIterator<Item = String>>(parts: I) -> Option<String> {
    key_for_in(parts, &groups())
}

/// `key_for` with the groups given rather than the process-wide ones.
pub fn key_for_in<I: IntoIterator<Item = String>>(parts: I, groups: &BTreeSet<String>) -> Option<String> {
    let is_group = |k: &str| groups.contains(k);
    let mut parts = parts.into_iter();
    let ok = |p: &Option<String>| p.as_deref().is_some_and(|s| !s.is_empty() && !s.starts_with('.'));
    let first = parts.next().filter(|f| !f.is_empty())?;
    let deeper = is_sandbox(&first) || is_group(&first);
    if !deeper {
        return Some(first);
    }
    let sub = parts.next();
    if !ok(&sub) {
        return Some(first);
    }
    let key = format!("{first}/{}", sub.unwrap());
    if is_sandbox(&first) || !is_group(&key) {
        return Some(key);
    }
    let project = parts.next();
    if !ok(&project) {
        return Some(key);
    }
    Some(format!("{key}/{}", project.unwrap()))
}

/// Whether a top-level folder name is the Sandbox case.
pub fn is_sandbox(name: &str) -> bool {
    name.eq_ignore_ascii_case("sandbox")
}

fn child_dirs(dir: &Path) -> std::io::Result<Vec<(String, PathBuf)>> {
    let mut dirs = Vec::new();
    for item in fs::read_dir(dir)? {
        let item = item?;
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        // `metadata` follows symlinks, so a symlinked project folder still counts.
        if fs::metadata(item.path()).map(|m| m.is_dir()).unwrap_or(false) {
            dirs.push((name, item.path()));
        }
    }
    Ok(dirs)
}

/// Immediate child directories of `root`, sorted by name (case-insensitive).
/// Hidden (dot) folders are skipped. The Sandbox case's subfolders follow, as `Sandbox/<sub>`,
/// and so do the subfolders of groups (see the module notes).
pub fn scan(root: &Path) -> std::io::Result<Vec<Entry>> {
    scan_in(root, &groups())
}

/// `scan` with the groups given rather than the process-wide ones.
pub fn scan_in(root: &Path, groups: &BTreeSet<String>) -> std::io::Result<Vec<Entry>> {
    let is_group = |k: &str| groups.contains(k);
    struct Dir {
        name: String,
        path: PathBuf,
        group: Option<String>,
        parent: Option<String>,
        is_group: bool,
    }
    let mut dirs: Vec<Dir> = Vec::new();
    for (name, path) in child_dirs(root)? {
        if is_sandbox(&name) {
            for (sub, p) in child_dirs(&path).unwrap_or_default() {
                dirs.push(Dir { name: format!("{name}/{sub}"), path: p, group: Some(name.clone()), parent: None, is_group: false });
            }
        } else if is_group(&name) {
            for (sub, p) in child_dirs(&path).unwrap_or_default() {
                let key = format!("{name}/{sub}");
                let sub_group = is_group(&key);
                if sub_group {
                    for (proj, pp) in child_dirs(&p).unwrap_or_default() {
                        dirs.push(Dir { name: format!("{key}/{proj}"), path: pp, group: None, parent: Some(key.clone()), is_group: false });
                    }
                }
                dirs.push(Dir { name: key, path: p, group: None, parent: Some(name.clone()), is_group: sub_group });
            }
            dirs.push(Dir { name, path, group: None, parent: None, is_group: true });
            continue;
        }
        dirs.push(Dir { name, path, group: None, parent: None, is_group: false });
    }
    // Git checks are independent and some repos are large: run them in parallel.
    let mut out: Vec<Entry> = std::thread::scope(|s| {
        let handles: Vec<_> = dirs
            .into_iter()
            .map(|Dir { name, path, group, parent, is_group }| {
                s.spawn(move || {
                    let icon = icon_in(&path);
                    let shell = icon.as_deref().map(shell_for_icon).unwrap_or(Shell::Neutral);
                    let case = group.is_none() && parent.is_none() && is_sandbox(&name);
                    Entry { git: check(&path), name, path, shell, icon, case, group, parent, is_group }
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().expect("scan thread panicked")).collect()
    });
    out.sort_by_key(|e| e.name.to_lowercase());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join("hotswap-tests-scan").join(name);
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn lists_dirs_skips_files_and_hidden_and_colours_from_directory() {
        let root = tmp("mixed");
        fs::create_dir_all(root.join("alpha")).unwrap();
        fs::create_dir_all(root.join("beta")).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        fs::write(root.join("loose.tar.gz"), "x").unwrap();
        fs::write(root.join("beta").join(".directory"), "[Desktop Entry]\nIcon=folder-red\n").unwrap();

        let entries = scan(&root).unwrap();
        let names: Vec<_> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["alpha", "beta"]);
        assert_eq!(entries[0].shell, Shell::Neutral);
        assert_eq!(entries[1].shell, Shell::Red);
        assert_eq!(entries[1].icon.as_deref(), Some("folder-red"));
        assert!(!entries[0].git.is_checkout);
    }

    #[test]
    fn sandbox_subfolders_are_mini_projects() {
        let root = tmp("sandbox");
        fs::create_dir_all(root.join("Sandbox/toy")).unwrap();
        fs::create_dir_all(root.join("Sandbox/.junk")).unwrap();
        fs::write(root.join("Sandbox/notes.txt"), "x").unwrap();
        fs::create_dir_all(root.join("alpha/inner")).unwrap();
        let entries = scan(&root).unwrap();
        let names: Vec<_> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["alpha", "Sandbox", "Sandbox/toy"]);
        assert!(entries[1].case && entries[1].group.is_none());
        assert_eq!(entries[2].group.as_deref(), Some("Sandbox"));
        assert_eq!(entries[2].path, root.join("Sandbox/toy"));
        assert!(!entries[0].case);
    }

    #[test]
    fn groups_list_their_subfolders_and_subgroups_one_level_more() {
        let root = tmp("groups");
        for d in ["Tools/lathe/src", "Tools/CNC/mill", "Tools/CNC/router", "Tools/CNC/.cache", "solo/inner"] {
            fs::create_dir_all(root.join(d)).unwrap();
        }
        let groups: BTreeSet<String> = ["Tools".to_string(), "Tools/CNC".to_string()].into();
        let entries = scan_in(&root, &groups).unwrap();
        let got: Vec<_> = entries.iter().map(|e| (e.name.as_str(), e.parent.as_deref(), e.is_group)).collect();
        assert_eq!(
            got,
            vec![
                ("solo", None, false),
                ("Tools", None, true),
                ("Tools/CNC", Some("Tools"), true),
                ("Tools/CNC/mill", Some("Tools/CNC"), false),
                ("Tools/CNC/router", Some("Tools/CNC"), false),
                ("Tools/lathe", Some("Tools"), false),
            ]
        );
        assert_eq!(entries[3].path, root.join("Tools/CNC/mill"));
        let k = |p: &str| key_for_in(p.split('/').map(String::from), &groups);
        assert_eq!(k("Tools/CNC/mill/src/main.rs").as_deref(), Some("Tools/CNC/mill"));
        assert_eq!(k("Tools/lathe/src").as_deref(), Some("Tools/lathe"));
        assert_eq!(k("Tools").as_deref(), Some("Tools"));
        assert_eq!(k("Tools/CNC").as_deref(), Some("Tools/CNC"));
        assert_eq!(k("solo/inner").as_deref(), Some("solo"));
        assert_eq!(k("Sandbox/toy/x").as_deref(), Some("Sandbox/toy"));
        assert!(can_be_group("solo") && !can_be_group("solo/inner") && !can_be_group("Tools/CNC/mill"));
    }
}
