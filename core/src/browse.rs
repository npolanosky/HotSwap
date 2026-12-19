//! A folder browser for the front end (D28): list the folders under a path, and add a folder from
//! anywhere as a project by linking it into the projects folder (the scan already follows
//! symlinked project folders, and the link's name is the project's name on the board).

use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct Dir {
    pub name: String,
    pub path: String,
    /// Looks like a project: has `.git` or a plan.
    pub project: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Listing {
    /// The folder listed (absolute, symlinks resolved).
    pub path: String,
    pub parent: Option<String>,
    pub dirs: Vec<Dir>,
    /// Files, only from `list_files` (the attachment picker).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<FileEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
}

/// The folders in `path` (`~` and `~/x` expand; empty = home), sorted case-insensitively. Hidden
/// folders only with `hidden`. Unreadable ones are skipped.
pub fn list(path: &str, hidden: bool) -> io::Result<Listing> {
    list_in(path, hidden, false)
}

/// Like `list`, plus the files in the folder (to choose one to attach).
pub fn list_files(path: &str, hidden: bool) -> io::Result<Listing> {
    list_in(path, hidden, true)
}

fn list_in(path: &str, hidden: bool, with_files: bool) -> io::Result<Listing> {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"));
    let want = crate::store::clean_path_input(path);
    let p = match want.as_str() {
        "" | "~" => home.clone(),
        s if s.starts_with("~/") => home.join(&s[2..]),
        s => PathBuf::from(s),
    };
    let p = fs::canonicalize(&p)?;
    if !p.is_dir() {
        return Err(io::Error::other(format!("{} isn't a folder", p.display())));
    }
    let mut dirs: Vec<Dir> = fs::read_dir(&p)?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if !hidden && name.starts_with('.') {
                return None;
            }
            let full = e.path();
            fs::metadata(&full).ok().filter(|m| m.is_dir())?;
            let project = full.join(".git").exists() || full.join("plan").join("PLAN.md").is_file();
            Some(Dir { name, path: full.display().to_string(), project })
        })
        .collect();
    dirs.sort_by_key(|d| d.name.to_lowercase());
    let mut files: Vec<FileEntry> = Vec::new();
    if with_files {
        files = fs::read_dir(&p)?
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                if !hidden && name.starts_with('.') {
                    return None;
                }
                let m = fs::metadata(e.path()).ok().filter(|m| m.is_file())?;
                Some(FileEntry { name, path: e.path().display().to_string(), size: m.len() })
            })
            .collect();
        files.sort_by_key(|f| f.name.to_lowercase());
    }
    Ok(Listing { path: p.display().to_string(), parent: p.parent().map(|x| x.display().to_string()), dirs, files })
}

/// Link the folder `target` into `root` as a project and return its name there: its own folder
/// name, or `name (2)` … if that's taken. Refuses a folder that is (or is in) the projects folder
/// or is already linked.
pub fn add_link(root: &Path, target: &str) -> Result<String, String> {
    let target = fs::canonicalize(crate::store::clean_path_input(target)).map_err(|e| format!("can't open that folder: {e}"))?;
    if !target.is_dir() {
        return Err(format!("{} isn't a folder", target.display()));
    }
    let real_root = fs::canonicalize(root).map_err(|e| format!("projects folder: {e}"))?;
    if target.starts_with(&real_root) {
        return Err("That folder is already in the projects folder".into());
    }
    if real_root.starts_with(&target) {
        return Err("That folder contains the projects folder".into());
    }
    for e in fs::read_dir(root).map_err(|e| e.to_string())?.flatten() {
        if fs::symlink_metadata(e.path()).map(|m| m.file_type().is_symlink()).unwrap_or(false) && fs::canonicalize(e.path()).ok().as_deref() == Some(target.as_path()) {
            return Err(format!("Already on the board as {}", e.file_name().to_string_lossy()));
        }
    }
    let base: String = target
        .file_name()
        .map(|n| n.to_string_lossy().replace(['/', '\\'], "-"))
        .filter(|n| !n.is_empty() && !n.starts_with('.'))
        .ok_or("Can't name a project after that folder")?;
    let mut name = base.clone();
    let mut n = 2;
    while fs::symlink_metadata(root.join(&name)).is_ok() {
        name = format!("{base} ({n})");
        n += 1;
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, root.join(&name)).map_err(|e| format!("couldn't link it: {e}"))?;
    #[cfg(not(unix))]
    return Err("Adding folders from elsewhere needs symlinks (not available here)".into());
    #[cfg(unix)]
    Ok(name)
}

/// Where the project folder `name` really is, if it is a link (an added folder), else None.
pub fn link_target(root: &Path, name: &str) -> Option<PathBuf> {
    let p = root.join(name);
    fs::symlink_metadata(&p).ok().filter(|m| m.file_type().is_symlink())?;
    fs::canonicalize(p).ok()
}

/// Take an added folder off the board: only the link goes, the folder itself is never touched.
pub fn remove_link(root: &Path, name: &str) -> Result<(), String> {
    let p = root.join(name);
    if fs::symlink_metadata(&p).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        fs::remove_file(&p).map_err(|e| e.to_string())
    } else {
        Err(format!("{name} is a real folder in the projects folder, not an added one: Hot Swap won't remove it"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hs-browse-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn lists_folders_and_links_outside_ones() {
        let base = tmp("a");
        let root = base.join("My Projects");
        let out = base.join("elsewhere").join("Big App");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(out.join(".git")).unwrap();
        fs::create_dir_all(base.join("elsewhere").join(".hidden")).unwrap();

        let l = list(&base.join("elsewhere").display().to_string(), false).unwrap();
        assert_eq!(l.dirs.len(), 1);
        assert!(l.dirs[0].project && l.dirs[0].name == "Big App");
        assert_eq!(list(&base.join("elsewhere").display().to_string(), true).unwrap().dirs.len(), 2);

        let name = add_link(&root, &out.display().to_string()).unwrap();
        assert_eq!(name, "Big App");
        assert!(link_target(&root, "Big App").is_some());
        assert!(add_link(&root, &out.display().to_string()).unwrap_err().contains("Already"));
        assert!(add_link(&root, &root.display().to_string()).is_err());
        // Another folder with the same name gets a number.
        let out2 = base.join("more").join("Big App");
        fs::create_dir_all(&out2).unwrap();
        assert_eq!(add_link(&root, &out2.display().to_string()).unwrap(), "Big App (2)");
        // Removing takes the link only.
        remove_link(&root, "Big App").unwrap();
        assert!(out.join(".git").exists() && !root.join("Big App").exists());
        fs::create_dir_all(root.join("real")).unwrap();
        assert!(remove_link(&root, "real").is_err());
        let _ = fs::remove_dir_all(&base);
    }
}
