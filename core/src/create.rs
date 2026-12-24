//! New projects (F4): a new folder in the projects root, or a mini in the Sandbox case,
//! optionally with a README, `git init` and a starter `plan/PLAN.md`. Only ever creates; never
//! touches an existing folder (decision 0016). Also Upgrade Project (F2): a mini's folder
//! moves up to the root, keeping its id.

use crate::store::Store;

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

const FIRST_STEP_PREFIX: &str = "A1 ";
const MAX_FIRST_STEP_TITLE: usize = crate::records::MAX_TITLE - FIRST_STEP_PREFIX.len();

pub struct NewProject<'a> {
    pub name: &'a str,
    /// Optional README body, independent of whether a starter plan is requested.
    pub description: Option<&'a str>,
    /// The Sandbox case folder to create it in (e.g. `Sandbox`); `None` = the projects root.
    pub case: Option<&'a str>,
    /// An existing group (`shop`, or a subgroup `shop/cnc`) to create it in: `<group>/<name>` (D8).
    pub group: Option<&'a str>,
    pub git: bool,
    /// Write `plan/PLAN.md`, with `first_step` as its first item if given.
    pub plan: bool,
    pub first_step: Option<&'a str>,
}

/// The folder name as typed, if it's a plain new folder name.
pub fn check_name(name: &str) -> Result<&str, String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("give it a name".into());
    }
    if n.starts_with('.') || n.contains(['/', '\\', '\0']) {
        return Err("a plain folder name: no slashes, not starting with a dot".into());
    }
    Ok(n)
}

/// Create it and return its board key (`name`, or `Sandbox/name`) and path.
pub fn create(root: &Path, p: &NewProject) -> Result<(String, PathBuf), String> {
    create_in(root, p, &crate::scan::groups())
}

/// The Sandbox case folder (`<root>/Sandbox`), made on first use. Returns its board name.
pub fn ensure_sandbox(root: &Path) -> Result<String, String> {
    if let Ok(rd) = fs::read_dir(root) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if crate::scan::is_sandbox(&n) && e.path().is_dir() {
                return Ok(n);
            }
        }
    }
    fs::create_dir(root.join("Sandbox")).map_err(|e| format!("couldn't create the Sandbox folder: {e}"))?;
    Ok("Sandbox".into())
}

/// `create` with the groups given rather than the process-wide ones.
pub fn create_in(root: &Path, p: &NewProject, groups: &std::collections::BTreeSet<String>) -> Result<(String, PathBuf), String> {
    let name = check_name(p.name)?;
    const MAX_FOLDER_BYTES: usize = 255;
    if name.len() > MAX_FOLDER_BYTES {
        return Err(format!("the project title must fit in {MAX_FOLDER_BYTES} UTF-8 bytes"));
    }
    if p.plan && p.first_step.is_some_and(|s| s.trim().chars().count() > MAX_FIRST_STEP_TITLE) {
        return Err(format!("the first step title can be at most {MAX_FIRST_STEP_TITLE} characters"));
    }
    let (key, parent) = match p.case {
        None if p.group.is_some() => {
            let g = p.group.unwrap_or_default();
            if !groups.contains(g) {
                return Err(format!("{g} isn't a group"));
            }
            (format!("{g}/{name}"), root.join(g))
        }
        Some(case) => {
            if !crate::scan::is_sandbox(case) || case.contains('/') {
                return Err(format!("{case} isn't a Sandbox case"));
            }
            (format!("{case}/{name}"), root.join(case))
        }
        None => (name.to_string(), root.to_path_buf()),
    };
    if !parent.is_dir() {
        return Err(format!("{} doesn't exist", parent.display()));
    }
    let dir = parent.join(name);
    // `create_dir` (not `_all`) fails if anything is already there: never reuse a folder.
    fs::create_dir(&dir).map_err(|e| match e.kind() {
        io::ErrorKind::AlreadyExists => format!("{key} already exists"),
        _ => format!("couldn't create {}: {e}", dir.display()),
    })?;
    if let Some(description) = p.description.filter(|s| !s.trim().is_empty()) {
        fs::File::create_new(dir.join("README.md"))
            .and_then(|mut file| writeln!(file, "# {name}\n\n{description}"))
            .map_err(|e| format!("created {key}, but couldn't write README.md: {e}"))?;
    }
    if p.plan {
        fs::create_dir(dir.join("plan")).map_err(|e| e.to_string())?;
        fs::write(dir.join("plan/PLAN.md"), starter_plan(name, p.first_step)).map_err(|e| e.to_string())?;
    }
    if p.git {
        let ok = Command::new("git").args(["init", "-q"]).current_dir(&dir).status().map(|s| s.success()).unwrap_or(false);
        if !ok {
            return Err(format!("created {key}, but git init failed"));
        }
    }
    Ok((key, dir))
}

/// Upgrade Project (F2): move a Sandbox mini (`Sandbox/<sub>`) up to the root as `<sub>`.
/// Its Hot Swap entry moves to the new name with the same id, so queue references, history,
/// colour and next step follow it; its position is cleared (a sandbox pose means nothing on the
/// table). Refuses if a folder of that name is already in the root. Returns the new name.
pub fn promote(store: &mut Store, root: &Path, key: &str) -> Result<String, String> {
    let (case, sub) = key.split_once('/').ok_or_else(|| format!("{key} isn't in the Sandbox"))?;
    if !crate::scan::is_sandbox(case) || sub.is_empty() || sub.contains('/') {
        return Err(format!("{key} isn't a Sandbox experiment"));
    }
    relocate(store, root, key, sub, false)
}

/// The reverse: move a main-board project (`<name>`) into the Sandbox case as `Sandbox/<name>`,
/// keeping its id the same way. Refuses external projects, the case itself, and a name already
/// in the case. Returns the new name.
pub fn demote(store: &mut Store, root: &Path, key: &str) -> Result<String, String> {
    if key.contains('/') || crate::scan::is_sandbox(key) {
        return Err(format!("{key} isn't a main-board project"));
    }
    if store.state.projects.get(key).is_some_and(|m| m.external) {
        return Err(format!("{key} is external: Hot Swap doesn't move it"));
    }
    if store.state.projects.get(key).is_some_and(|m| m.group) {
        return Err(format!("{key} is a group: groups stay on the main board (ungroup it first to move it into the Sandbox)"));
    }
    let case = fs::read_dir(root)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .find(|n| crate::scan::is_sandbox(n) && root.join(n).is_dir())
        .ok_or_else(|| format!("there's no Sandbox folder in {}", root.display()))?;
    relocate(store, root, key, &format!("{case}/{key}"), false)
}

/// Rename a project's folder in place (on the main board or inside the Sandbox case), keeping
/// its id. Refuses external projects, the case itself and a name already taken. Returns the new name.
pub fn rename(store: &mut Store, root: &Path, key: &str, new_name: &str) -> Result<String, String> {
    let name = check_name(new_name)?;
    if crate::scan::is_sandbox(key) {
        return Err("the Sandbox case keeps its name".into());
    }
    if store.state.projects.get(key).is_some_and(|m| m.external) {
        return Err(format!("{key} is external: Hot Swap doesn't rename it"));
    }
    let new_key = match key.rsplit_once('/') {
        Some((case, _)) => format!("{case}/{name}"),
        None if crate::scan::is_sandbox(name) => return Err("that name is the Sandbox case's".into()),
        None => name.to_string(),
    };
    if new_key == key {
        return Ok(new_key);
    }
    relocate(store, root, key, &new_key, true)
}

/// Move `<root>/<from>` to `<root>/<to>` (never over anything) and its Hot Swap entry with it.
/// `keep_pose`: a rename stays where it is on the same board.
fn relocate(store: &mut Store, root: &Path, from_key: &str, to_key: &str, keep_pose: bool) -> Result<String, String> {
    let (from, to) = (root.join(from_key), root.join(to_key));
    if !from.is_dir() {
        return Err(format!("{} doesn't exist", from.display()));
    }
    if fs::symlink_metadata(&to).is_ok() {
        return Err(format!("{} already exists", to.display()));
    }
    // Hot Swap itself (or a binary it runs from) mustn't move out from under the app.
    let here = std::env::current_exe().ok().and_then(|e| fs::canonicalize(e).ok());
    if here.is_some_and(|e| fs::canonicalize(&from).is_ok_and(|f| e.starts_with(f))) {
        return Err(format!("{from_key} holds the running Hot Swap: not moving it"));
    }
    fs::rename(&from, &to).map_err(|e| format!("couldn't move {from_key}: {e}"))?;
    // Linked worktrees store the main checkout's path; point them at the new one.
    if to.join(".git").exists() {
        let _ = Command::new("git").args(["worktree", "repair"]).current_dir(&to).output();
    }
    let mut changed = false;
    if let Some(mut meta) = store.state.projects.remove(from_key) {
        // A move's old spot belonged to the other board.
        if !keep_pose {
            meta.pos = None;
            meta.pose = None;
        }
        store.state.projects.insert(to_key.to_string(), meta);
        changed = true;
    }
    // A group's folder carries its members (and a subgroup's) along: their keys start with its name.
    let inside = format!("{from_key}/");
    let kids: Vec<String> = store.state.projects.keys().filter(|k| k.starts_with(&inside)).cloned().collect();
    for k in kids {
        if let Some(meta) = store.state.projects.remove(&k) {
            store.state.projects.insert(format!("{to_key}/{}", &k[inside.len()..]), meta);
            changed = true;
        }
    }
    if changed {
        store.publish_groups(); // the scanner knows groups by folder name
        store.save().map_err(|e| format!("moved the folder, but couldn't save Hot Swap's state: {e}"))?;
    }
    Ok(to_key.to_string())
}

pub(crate) fn starter_plan(name: &str, first: Option<&str>) -> String {
    let first = first.map(str::trim).filter(|s| !s.is_empty());
    let objective = first.unwrap_or("");
    let item = first.map(|f| format!("- [ ] {FIRST_STEP_PREFIX}{f}\n")).unwrap_or_default();
    format!("# {name} plan\n\nActive phase: **Phase 1: Start**\nObjective: {objective}\n\n## Phase 1: Start\n\nDone when: \n\n{item}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join("hotswap-tests-create").join(name);
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn np<'a>(name: &'a str, case: Option<&'a str>) -> NewProject<'a> {
        NewProject { name, description: None, case, group: None, git: false, plan: true, first_step: Some("Make it blink") }
    }

    #[test]
    fn creates_on_the_root_and_in_the_sandbox() {
        let root = tmp("both");
        fs::create_dir_all(root.join("Sandbox")).unwrap();
        let (key, dir) = create(&root, &np("Lamp", None)).unwrap();
        assert_eq!((key.as_str(), dir), ("Lamp", root.join("Lamp")));
        let plan = fs::read_to_string(root.join("Lamp/plan/PLAN.md")).unwrap();
        assert!(plan.contains("- [ ] A1 Make it blink") && plan.contains("Objective: Make it blink"));
        let (key, _) = create(&root, &np("toy", Some("Sandbox"))).unwrap();
        assert_eq!(key, "Sandbox/toy");
        assert!(root.join("Sandbox/toy/plan/PLAN.md").is_file());
        let r = crate::records::read(&root.join("Lamp"));
        assert_eq!(r.items.len(), 1);
    }

    #[test]
    fn preserves_a_long_description_without_a_plan() {
        let root = tmp("long-description");
        let description = format!("{}\n\nSecond paragraph.\n- A detail", "First paragraph. ".repeat(30));
        let project = NewProject { description: Some(&description), plan: false, ..np("Lamp", None) };
        let (_, dir) = create(&root, &project).unwrap();
        assert_eq!(fs::read_to_string(dir.join("README.md")).unwrap(), format!("# Lamp\n\n{description}\n"));
        assert!(!dir.join("plan").exists());
        assert!(crate::records::describe(&dir).unwrap().starts_with("First paragraph."));
    }

    #[test]
    fn checks_title_limits_before_creating_a_folder() {
        let root = tmp("title-limits");
        let oversized_name = "é".repeat(128);
        assert!(create(&root, &np(&oversized_name, None)).unwrap_err().contains("255 UTF-8 bytes"));
        let first = "x".repeat(MAX_FIRST_STEP_TITLE + 1);
        let project = NewProject { first_step: Some(&first), ..np("Lamp", None) };
        assert!(create(&root, &project).unwrap_err().contains("297 characters"));
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);

        let name = format!("{}x", "é".repeat(127));
        let title = &first[..MAX_FIRST_STEP_TITLE];
        let project = NewProject { first_step: Some(title), ..np(&name, None) };
        let (key, dir) = create(&root, &project).unwrap();
        assert_eq!(key, name);
        assert_eq!(crate::records::read(&dir).items[0].title, format!("A1 {title}"));
    }

    #[test]
    fn promote_moves_the_folder_and_keeps_the_id() {
        let base = tmp("promote");
        let root = base.join("root");
        fs::create_dir_all(root.join("Sandbox/toy/src")).unwrap();
        fs::create_dir_all(root.join("Sandbox/clash")).unwrap();
        fs::create_dir_all(root.join("clash")).unwrap();
        let mut store = Store::open(&base.join("data")).unwrap();
        crate::board::build(&mut store, &root).unwrap();
        let id = store.state.projects["Sandbox/toy"].id.clone();
        store.state.projects.get_mut("Sandbox/toy").unwrap().pos = Some([1.0, 2.0]);

        assert_eq!(promote(&mut store, &root, "Sandbox/toy").unwrap(), "toy");
        assert!(root.join("toy/src").is_dir() && !root.join("Sandbox/toy").exists());
        assert_eq!(store.state.projects["toy"].id, id);
        assert!(store.state.projects["toy"].pos.is_none());
        assert!(!store.state.projects.contains_key("Sandbox/toy"));
        let cards = crate::board::build(&mut store, &root).unwrap();
        let toy = cards.iter().find(|c| c.id == id).unwrap();
        assert_eq!((toy.name.as_str(), toy.group.is_none()), ("toy", true));
        // Saved, so a fresh store sees the same id.
        assert_eq!(Store::open(&base.join("data")).unwrap().state.projects["toy"].id, id);

        assert!(promote(&mut store, &root, "Sandbox/clash").unwrap_err().contains("already exists"));
        assert!(root.join("Sandbox/clash").is_dir());
        assert!(promote(&mut store, &root, "toy").is_err());

        // And back down: same id, folder in the case.
        assert_eq!(demote(&mut store, &root, "toy").unwrap(), "Sandbox/toy");
        assert!(root.join("Sandbox/toy/src").is_dir() && !root.join("toy").exists());
        assert_eq!(store.state.projects["Sandbox/toy"].id, id);
        assert!(demote(&mut store, &root, "clash").unwrap_err().contains("already exists"));
        assert!(root.join("clash").is_dir());
        assert!(demote(&mut store, &root, "Sandbox").is_err());
        store.state.projects.get_mut("clash").unwrap().external = true;
        fs::remove_dir_all(root.join("Sandbox/clash")).unwrap();
        assert!(demote(&mut store, &root, "clash").unwrap_err().contains("external"));

        // Rename, in the case and on the root; the id and position stay.
        store.state.projects.get_mut("Sandbox/toy").unwrap().pos = Some([3.0, 4.0]);
        assert_eq!(rename(&mut store, &root, "Sandbox/toy", "lamp").unwrap(), "Sandbox/lamp");
        assert!(root.join("Sandbox/lamp/src").is_dir());
        assert_eq!(store.state.projects["Sandbox/lamp"].id, id);
        assert_eq!(store.state.projects["Sandbox/lamp"].pos, Some([3.0, 4.0]));
        assert!(rename(&mut store, &root, "clash", "other").unwrap_err().contains("external"));
        store.state.projects.get_mut("clash").unwrap().external = false;
        assert!(rename(&mut store, &root, "Sandbox/lamp", "../x").is_err());
        assert!(rename(&mut store, &root, "clash", "Sandbox").is_err());
        assert!(rename(&mut store, &root, "Sandbox", "Box").is_err());
        fs::create_dir_all(root.join("taken")).unwrap();
        assert!(rename(&mut store, &root, "clash", "taken").unwrap_err().contains("already exists"));
        assert_eq!(rename(&mut store, &root, "clash", "fresh").unwrap(), "fresh");
    }

    #[test]
    fn renaming_a_group_carries_its_members() {
        let base = tmp("rename-group");
        let root = base.join("root");
        fs::create_dir_all(root.join("shop/cnc/mill")).unwrap();
        fs::create_dir_all(root.join("shop/lathe")).unwrap();
        let mut store = Store::open(&base.join("data")).unwrap();
        store.state.projects.insert("shop".into(), crate::ProjectMeta { id: "g1".into(), group: true, ..Default::default() });
        store.state.projects.insert("shop/cnc".into(), crate::ProjectMeta { id: "g2".into(), group: true, ..Default::default() });
        store.state.projects.insert("shop/lathe".into(), crate::ProjectMeta { id: "p1".into(), ..Default::default() });
        store.state.projects.insert("shop/cnc/mill".into(), crate::ProjectMeta { id: "p2".into(), ..Default::default() });
        store.publish_groups();
        assert!(demote(&mut store, &root, "shop").unwrap_err().contains("group"));

        assert_eq!(rename(&mut store, &root, "shop", "workshop").unwrap(), "workshop");
        assert!(root.join("workshop/cnc/mill").is_dir() && !root.join("shop").exists());
        for (k, id) in [("workshop", "g1"), ("workshop/cnc", "g2"), ("workshop/lathe", "p1"), ("workshop/cnc/mill", "p2")] {
            assert_eq!(store.state.projects[k].id, id, "{k}");
        }
        assert!(!store.state.projects.keys().any(|k| k.starts_with("shop")));

        // A subgroup renames inside its group.
        assert_eq!(rename(&mut store, &root, "workshop/cnc", "mills").unwrap(), "workshop/mills");
        assert_eq!(store.state.projects["workshop/mills/mill"].id, "p2");
        assert!(store.state.projects["workshop/mills"].group);
    }

    #[test]
    fn creates_inside_a_group() {
        let base = tmp("in-group");
        let root = base.join("root");
        fs::create_dir_all(root.join("shop/cnc")).unwrap();
        fs::create_dir_all(root.join("plain")).unwrap();
        let groups: std::collections::BTreeSet<String> = ["shop".to_string(), "shop/cnc".to_string()].into();
        let mk = |name, group| create_in(&root, &NewProject { name, group, first_step: None, ..np(name, None) }, &groups);
        assert_eq!(mk("lathe", Some("shop")).unwrap().0, "shop/lathe");
        assert!(root.join("shop/lathe/plan/PLAN.md").is_file());
        assert_eq!(mk("mill", Some("shop/cnc")).unwrap().0, "shop/cnc/mill");
        assert!(mk("x", Some("plain")).unwrap_err().contains("isn't a group"));
        assert!(mk("lathe", Some("shop")).unwrap_err().contains("already exists"));
    }

    #[test]
    fn refuses_existing_and_odd_names() {
        let root = tmp("refuse");
        fs::create_dir_all(root.join("Taken/src")).unwrap();
        assert!(create(&root, &np("Taken", None)).unwrap_err().contains("already exists"));
        assert!(!root.join("Taken/plan").exists());
        for bad in ["", "  ", "a/b", ".hidden", "..", "x\\y"] {
            assert!(create(&root, &np(bad, None)).is_err(), "{bad:?}");
        }
        assert!(create(&root, &np("toy", Some("Other"))).is_err());
        assert!(create(&root, &np("toy", Some("Sandbox"))).is_err()); // no case folder here
    }

    #[test]
    fn ensure_sandbox_makes_it_once() {
        let root = std::env::temp_dir().join(format!("hs-ensure-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        assert_eq!(ensure_sandbox(&root).unwrap(), "Sandbox");
        assert_eq!(ensure_sandbox(&root).unwrap(), "Sandbox");
        fs::remove_dir_all(&root).unwrap();
    }
}
