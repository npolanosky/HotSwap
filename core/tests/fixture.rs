//! First-version acceptance check from the spec, on a synthetic root of ~50 mixed entries:
//! every immediate child folder appears, loose files don't, `Icon=folder-red` gives a red
//! shell, unmarked folders stay neutral, Project Check handles a regular repo, a linked
//! worktree and a folder without git, and Hot Swap's own state survives a restart.

use std::fs;

trait ReadLossy { fn read_to_string_lossy(&self) -> String; }
impl ReadLossy for std::path::PathBuf { fn read_to_string_lossy(&self) -> String { fs::read_to_string(self).unwrap_or_default() } }
use std::path::{Path, PathBuf};
use std::process::Command;

use hotswap_core::{build_board, QueueRef, Shell, Store};

fn git(dir: &Path, args: &[&str]) {
    let ok = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@t")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@t")
        .status()
        .unwrap()
        .success();
    assert!(ok, "git {args:?}");
}

fn repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    fs::write(dir.join("README.md"), "x").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-q", "-m", "init"]);
}

fn fresh(name: &str) -> PathBuf {
    let p = std::env::temp_dir().join("hotswap-fixture").join(name);
    let _ = fs::remove_dir_all(&p);
    fs::create_dir_all(&p).unwrap();
    p
}

#[test]
fn fifty_mixed_entries() {
    let root = fresh("root");
    let data = fresh("data");

    // 20 git repos, one with a worktree that lives inside the root too
    for i in 0..20 {
        repo(&root.join(format!("repo{i:02}")));
    }
    git(&root.join("repo00"), &["worktree", "add", "-q", "-b", "feature", root.join("repo00-wt").to_str().unwrap()]);
    // 20 plain folders
    for i in 0..20 {
        fs::create_dir_all(root.join(format!("plain{i:02}"))).unwrap();
    }
    // colour metadata
    fs::write(root.join("plain00/.directory"), "[Desktop Entry]\nIcon=folder-red\n").unwrap();
    fs::write(root.join("plain01/.directory"), "[Desktop Entry]\nIcon=folder-weird\n").unwrap();
    // records
    fs::write(root.join("repo01/TASKS.md"), "## Open\n- [x] A1 first\n- [ ] A2 second thing\n").unwrap();
    // 10 loose files and a hidden folder
    for i in 0..10 {
        fs::write(root.join(format!("loose{i}.txt")), "x").unwrap();
    }
    fs::create_dir_all(root.join(".hidden")).unwrap();

    let mut store = Store::open(&data).unwrap();
    let cards = build_board(&mut store, &root).unwrap();

    assert_eq!(cards.len(), 41, "20 repos + 1 worktree + 20 plain folders");
    assert!(cards.iter().all(|c| !c.name.starts_with("loose") && c.name != ".hidden"));

    let get = |n: &str| cards.iter().find(|c| c.name == n).unwrap();
    assert_eq!(get("plain00").shell, Shell::Red);
    assert_eq!(get("plain01").shell, Shell::Neutral);
    assert_eq!(get("plain02").shell, Shell::Neutral);

    assert!(get("repo02").git.is_checkout && !get("repo02").git.linked_worktree);
    let wt = get("repo00-wt");
    assert!(wt.git.is_checkout && wt.git.linked_worktree);
    assert_eq!(wt.git.branch.as_deref(), Some("feature"));
    assert!(!get("plain03").git.is_checkout);

    let r1 = get("repo01");
    assert_eq!(r1.next_step.as_deref(), Some("A2 second thing"));
    assert_eq!(r1.next_source, "records");
    assert_eq!((r1.open_items, r1.done_items), (1, 1));
    assert_eq!(get("plain05").next_source, "none");

    // Set a next step on an untracked folder, a layout position and a queue entry; restart.
    let plain_id = get("plain05").id.clone();
    {
        let (_, m) = store.by_id_mut(&plain_id).unwrap();
        m.next_step = Some("sketch the enclosure".into());
        m.pos = Some([3.0, -2.0]);
    }
    store.state.queue.push(QueueRef { project_id: plain_id.clone(), item_id: None, label: "sketch".into(), run: None, feedback: None, squad: None, par: None });
    store.save().unwrap();
    drop(store);

    let mut store = Store::open(&data).unwrap();
    let cards = build_board(&mut store, &root).unwrap();
    let p5 = cards.iter().find(|c| c.name == "plain05").unwrap();
    assert_eq!(p5.id, plain_id, "ids are stable across restarts");
    assert_eq!(p5.next_step.as_deref(), Some("sketch the enclosure"));
    assert_eq!(p5.next_source, "manual");
    assert_eq!(p5.pos, Some([3.0, -2.0]));
    assert_eq!(store.state.queue.len(), 1);

    // A colour set in Hot Swap wins over `.directory`, and clearing it brings the folder's back.
    let red_id = cards.iter().find(|c| c.name == "plain00").unwrap().id.clone();
    store.by_id_mut(&red_id).unwrap().1.color = Some("blue".into());
    let cards = build_board(&mut store, &root).unwrap();
    let p0 = cards.iter().find(|c| c.name == "plain00").unwrap();
    assert_eq!((p0.shell, p0.shell_source), (Shell::Blue, "override"));
    store.by_id_mut(&red_id).unwrap().1.color = None;
    let cards = build_board(&mut store, &root).unwrap();
    let p0 = cards.iter().find(|c| c.name == "plain00").unwrap();
    assert_eq!((p0.shell, p0.shell_source), (Shell::Red, "directory"));
    assert!(!root.join("plain00/.directory").read_to_string_lossy().contains("blue"));

    // Nothing was written into the project folders.
    assert!(!root.join("plain05/.hotswap").exists());
    let status = Command::new("git").arg("-C").arg(root.join("repo01")).args(["status", "--porcelain"]).output().unwrap();
    assert_eq!(String::from_utf8_lossy(&status.stdout).trim(), "?? TASKS.md");
}
