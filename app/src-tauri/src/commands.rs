// Every command the front end calls. Kept apart from main.rs so the web server (`web/`) can
// compile the same file against its own small `tauri` stand-in: both front ends then run the
// same code. Included into main.rs with `include!`, so it's still one module for Tauri.

use std::path::PathBuf;
use std::sync::Mutex;

use hotswap_core::attribution::Attribution;
use hotswap_core::records::{self, Records};
use hotswap_core::{build_board, default_data_dir, store::now_utc, Card, HistoryEntry, Question, QueueRef, Store};
use serde::{Deserialize, Serialize};
use tauri::State;

struct App {
    store: Mutex<Store>,
    root: PathBuf,
    /// Open terminal views on agents' tmux panes (D38), by id.
    terms: Mutex<std::collections::HashMap<u32, hotswap_core::term::Term>>,
}

type Res<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
struct BoardReply {
    root: PathBuf,
    data_dir: PathBuf,
    cards: Vec<Card>,
}

#[tauri::command]
async fn get_board(app: State<'_, App>) -> Res<BoardReply> {
    let mut store = app.store.lock().map_err(err)?;
    let cards = build_board(&mut store, &app.root).map_err(err)?;
    Ok(BoardReply { root: app.root.clone(), data_dir: store.dir().to_path_buf(), cards })
}

#[derive(Serialize)]
struct Detail {
    owner_todos: Vec<hotswap_core::owner::Todo>,
    owner_error: Option<String>,
    records: Records,
    records_revision: String,
    attribution: std::collections::BTreeMap<String, Attribution>,
    history: Vec<HistoryEntry>,
    /// When each Done item was ticked (`source#id` → Unix seconds), for the Done column's order.
    done_at: std::collections::BTreeMap<String, i64>,
    /// Time of the last commit outside `plan/`; Done items newer than it are highlighted (D105).
    work_commit_at: Option<i64>,
}

#[tauri::command]
async fn project_detail(app: State<'_, App>, id: String, known_records: Option<String>) -> Res<Option<Detail>> {
    use std::hash::{Hash, Hasher};
    let store = app.store.lock().map_err(err)?;
    let (name, _) = store.by_id(&id).ok_or("unknown project")?;
    let dir = app.root.join(name);
    let records = records::read(&dir);
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    serde_json::to_vec(&records).map_err(err)?.hash(&mut hash);
    let owners = hotswap_core::owner::read(store.dir(), &id);
    let owner_error = owners.as_ref().err().map(err);
    serde_json::to_vec(&owners.as_ref().ok()).map_err(err)?.hash(&mut hash);
    owner_error.hash(&mut hash);
    let records_revision = format!("{:016x}", hash.finish());
    // The open kanban checks for plan changes more often than it reloads history and Git blame.
    if known_records.as_deref() == Some(&records_revision) {
        return Ok(None);
    }
    let history = store.history().into_iter().filter(|h| h.project_id == id).collect();
    let attribution = records.items.iter().chain(&records.archived_items).filter_map(|item| {
        let key = format!("{}#{}", item.source, item.id);
        Some((key.clone(), store.state.attribution.get(&format!("{id}|{key}"))?.clone()))
    }).collect();
    drop(store);
    let done_at = records::done_times(&dir, &records.items);
    let mut owner_todos = owners.unwrap_or_default();
    hotswap_core::owner::resolve(&mut owner_todos, &records);
    let work_commit_at = records::work_commit_time(&dir);
    Ok(Some(Detail { records, records_revision, attribution, history, done_at, work_commit_at, owner_todos, owner_error }))
}

#[tauri::command]
fn set_owner_done(app: State<'_, App>, id: String, todo: String, done: bool) -> Res<()> {
    let store = app.store.lock().map_err(err)?;
    store.by_id(&id).ok_or("unknown project")?;
    hotswap_core::owner::set_done(store.dir(), &id, &todo, done).map_err(err)
}

#[tauri::command]
fn set_owner_status(app: State<'_, App>, id: String, todo: String, status: String) -> Res<()> {
    let status = hotswap_core::owner::Status::parse(&status)
        .ok_or("use To do, Doing, Waiting or Done")?;
    let store = app.store.lock().map_err(err)?;
    store.by_id(&id).ok_or("unknown project")?;
    hotswap_core::owner::set_status(store.dir(), &id, &todo, status).map_err(err)
}

#[tauri::command]
async fn add_owner_todo(app: State<'_, App>, id: String, title: String, phase: Option<String>) -> Res<String> {
    let store = app.store.lock().map_err(err)?;
    let (name, _) = store.by_id(&id).ok_or("unknown project")?;
    let records = records::read(&app.root.join(name));
    let phase = phase.filter(|p| !p.trim().is_empty());
    hotswap_core::owner::command(store.dir(), &id, &records, &["add".into(), title], None, phase, None).map_err(err)
}

#[tauri::command]
fn set_owner_title(app: State<'_, App>, id: String, todo: String, title: String) -> Res<()> {
    let store = app.store.lock().map_err(err)?;
    store.by_id(&id).ok_or("unknown project")?;
    hotswap_core::owner::set_title(store.dir(), &id, &todo, &title).map_err(err)
}

#[tauri::command]
fn remove_owner_todo(app: State<'_, App>, id: String, todo: String) -> Res<()> {
    let store = app.store.lock().map_err(err)?;
    store.by_id(&id).ok_or("unknown project")?;
    hotswap_core::owner::remove(store.dir(), &id, &todo).map_err(err)
}

#[tauri::command]
fn diagrams(app: State<'_, App>, project_id: String) -> Res<Vec<hotswap_core::diagrams::Diagram>> {
    let store = app.store.lock().map_err(err)?;
    store.by_id(&project_id).ok_or("unknown project")?;
    hotswap_core::diagrams::list(store.dir(), &project_id).map_err(err)
}

#[tauri::command]
fn save_diagram(
    app: State<'_, App>,
    project_id: String,
    diagram: hotswap_core::diagrams::DiagramEdit,
) -> Res<hotswap_core::diagrams::SaveReply> {
    let store = app.store.lock().map_err(err)?;
    let (name, _) = store.by_id(&project_id).ok_or("unknown project")?;
    let records = records::read(&app.root.join(name));
    hotswap_core::diagrams::save(store.dir(), &project_id, &records, diagram).map_err(err)
}

#[tauri::command]
fn remove_diagram(app: State<'_, App>, project_id: String, diagram_id: String) -> Res<()> {
    let store = app.store.lock().map_err(err)?;
    store.by_id(&project_id).ok_or("unknown project")?;
    hotswap_core::diagrams::remove(store.dir(), &project_id, &diagram_id).map_err(err)
}

/// Change one project's meta and save.
fn edit(app: &State<'_, App>, id: &str, f: impl FnOnce(&mut hotswap_core::ProjectMeta)) -> Res<()> {
    let mut store = app.store.lock().map_err(err)?;
    let (_, meta) = store.by_id_mut(id).ok_or("unknown project")?;
    f(meta);
    store.save().map_err(err)
}

#[tauri::command]
fn set_next_step(app: State<'_, App>, id: String, text: Option<String>) -> Res<()> {
    let text = text.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    edit(&app, &id, |m| m.next_step = text)
}

/// A group's shelf grid and cell order (D22): the grid dialog, and a drop that reorders.
#[tauri::command]
fn set_group_layout(app: State<'_, App>, id: String, layout: hotswap_core::GroupLayout) -> Res<()> {
    let layout = hotswap_core::GroupLayout { cols: layout.cols.filter(|n| *n > 0), rows: layout.rows.filter(|n| *n > 0), order: layout.order, yaw: layout.yaw.filter(|y| y.is_finite() && y.abs() > 1e-3), fallen: layout.fallen.filter(|f| (1..=4).contains(f)) };
    edit(&app, &id, |m| m.layout = layout)
}

/// Right-click a project › Project settings (D20). An empty field clears it.
#[tauri::command]
fn set_project_settings(app: State<'_, App>, id: String, settings: hotswap_core::ProjectSettings) -> Res<()> {
    let clean = |v: Option<String>| v.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    let s = hotswap_core::ProjectSettings {
        instructions: clean(settings.instructions),
        agent: clean(settings.agent),
        model: clean(settings.model),
        max_agents: settings.max_agents.filter(|n| *n > 0),
        commit_button: settings.commit_button,
        deploy_button: settings.deploy_button,
        logo: None,
    };
    // The logo has its own command (set_project_logo); saving the other settings keeps it.
    edit(&app, &id, |m| m.settings = hotswap_core::ProjectSettings { logo: m.settings.logo.take(), ..s })
}

/// The cartridge label's picture (D125): `att:<id>`, `file:<path in the project>` or none.
#[tauri::command]
fn set_project_logo(app: State<'_, App>, id: String, logo: Option<String>) -> Res<()> {
    let logo = logo.map(|l| l.trim().to_string()).filter(|l| !l.is_empty());
    if let Some(l) = &logo {
        // Refuse one that can't be drawn now rather than show a blank label later.
        project_logo_image(&app, &id, l)?;
    }
    edit(&app, &id, |m| m.settings.logo = logo)
}

fn project_logo_image(app: &State<'_, App>, id: &str, logo: &str) -> Res<String> {
    let store = app.store.lock().map_err(err)?;
    let (name, _) = store.by_id(id).ok_or("unknown project")?;
    hotswap_core::logo::image(store.dir(), id, &app.root.join(name), logo).map_err(err)
}

/// A project's logo as a data URL, for its label. None: it has none.
#[tauri::command]
fn project_logo(app: State<'_, App>, id: String) -> Res<Option<String>> {
    let logo = app.store.lock().map_err(err)?.by_id(&id).ok_or("unknown project")?.1.settings.logo.clone();
    logo.map(|l| project_logo_image(&app, &id, &l)).transpose()
}

/// Pictures in the project folder that could be its logo (relative paths, likely ones first).
#[tauri::command]
async fn logo_candidates(app: State<'_, App>, id: String) -> Res<Vec<String>> {
    let name = app.store.lock().map_err(err)?.by_id(&id).ok_or("unknown project")?.0.clone();
    let dir = app.root.join(name);
    tauri::async_runtime::spawn_blocking(move || hotswap_core::logo::candidates(&dir)).await.map_err(err)
}

/// A picture in the project folder as a data URL (the logo picker's thumbnails).
#[tauri::command]
fn logo_file_preview(app: State<'_, App>, id: String, path: String) -> Res<String> {
    project_logo_image(&app, &id, &format!("file:{path}"))
}

/// Make a logo with Codex (raster) or Claude (SVG) in the background; `logo_jobs` reports it.
#[tauri::command]
fn logo_generate(app: State<'_, App>, mut spec: hotswap_core::logo::Spec) -> Res<hotswap_core::logo::Job> {
    let store = app.store.lock().map_err(err)?;
    let (name, _) = store.by_id(&spec.project_id).ok_or("unknown project")?;
    if spec.name.trim().is_empty() {
        spec.name = name.rsplit('/').next().unwrap_or(name).to_string();
    }
    hotswap_core::logo::start(store.dir(), spec, &now_utc()).map_err(err)
}

#[derive(serde::Serialize)]
struct LogoJobs {
    jobs: Vec<hotswap_core::logo::Job>,
    history: Vec<hotswap_core::logo::Gen>,
}

/// This project's logo generations: running and recent ones, and what each kept picture was asked for.
#[tauri::command]
fn logo_jobs(app: State<'_, App>, id: String) -> Res<LogoJobs> {
    let dir = data_dir(&app)?;
    Ok(LogoJobs { jobs: hotswap_core::logo::jobs(&id), history: hotswap_core::logo::history(&dir, &id) })
}

/// The folders under `path` for the folder picker (D28); empty path = home.
#[tauri::command]
fn browse_dir(path: String, hidden: bool) -> Res<hotswap_core::browse::Listing> {
    hotswap_core::browse::list(&path, hidden).map_err(err)
}

/// Add a folder from anywhere as a project: a link in the projects folder named after it. Returns
/// its name on the board.
#[tauri::command]
fn add_project(app: State<'_, App>, path: String) -> Res<String> {
    hotswap_core::browse::add_link(&app.root, &path)
}

/// Take an added folder off the board (the link only; the folder is never touched).
#[tauri::command]
fn remove_project_link(app: State<'_, App>, id: String) -> Res<()> {
    let store = app.store.lock().map_err(err)?;
    let (name, _) = store.by_id(&id).ok_or("unknown project")?;
    hotswap_core::browse::remove_link(&app.root, name)
}

#[derive(Serialize)]
struct RootCheck {
    /// The folder as it will be used (quotes and `~` resolved).
    path: String,
    exists: bool,
}

/// Settings › Projects folder (D29): what a typed path means, and whether it is a folder.
#[tauri::command]
fn check_root(text: String) -> RootCheck {
    let path = hotswap_core::root_from_setting(Some(&text));
    RootCheck { exists: path.is_dir(), path: path.display().to_string() }
}

#[tauri::command]
fn set_hidden(app: State<'_, App>, id: String, hidden: bool) -> Res<()> {
    edit(&app, &id, |m| m.hidden = hidden)
}

#[derive(Deserialize)]
struct CreateReq {
    name: String,
    description: Option<String>,
    /// The Sandbox case to create it in; none = the projects root.
    case: Option<String>,
    /// An existing group (or subgroup) to create it in.
    #[serde(default)]
    group: Option<String>,
    git: bool,
    plan: bool,
    first_step: Option<String>,
}

/// New project (F4): a new folder (never an existing one), optionally `git init` and a starter
/// plan. Returns its board name; the next `get_board` gives it an id.
#[tauri::command]
fn create_project(app: State<'_, App>, req: CreateReq) -> Res<String> {
    let p = hotswap_core::create::NewProject {
        name: &req.name,
        description: req.description.as_deref(),
        case: req.case.as_deref(),
        group: req.group.as_deref(),
        git: req.git,
        plan: req.plan,
        first_step: req.first_step.as_deref(),
    };
    hotswap_core::create::create(&app.root, &p).map(|(key, _)| key)
}

/// The Sandbox case, made if the projects folder has none (the top bar's Sandbox button).
#[tauri::command]
fn ensure_sandbox(app: State<'_, App>) -> Res<String> {
    hotswap_core::create::ensure_sandbox(&app.root)
}

#[derive(Serialize)]
struct Moved {
    /// The project's new board name.
    name: String,
    /// Agents that were working in it and were sent the new path.
    told: usize,
    /// Agents that couldn't be told (the error), so the user can pass it on.
    untold: Vec<String>,
}

/// A shell at the project for the Terminal tab when no agent runs there (F5): its tmux pane id.
#[tauri::command]
async fn shell_pane(app: State<'_, App>, id: String) -> Res<String> {
    let name = app.store.lock().map_err(err)?.by_id(&id).ok_or("unknown project")?.0.clone();
    let dir = app.root.join(&name);
    tauri::async_runtime::spawn_blocking(move || hotswap_core::start::shell_pane(&dir, &name)).await.map_err(err)?.map_err(err)
}

/// An agent running in Hot Swap's own tmux session (one you started in the Terminal tab's shell,
/// or a run placed there): move it, still running, to your session (F5). Returns where it went.
#[tauri::command]
async fn adopt_pane(app: State<'_, App>, pane: String, id: String) -> Res<Option<String>> {
    let name = app.store.lock().map_err(err)?.by_id(&id).ok_or("unknown project")?.0.clone();
    tauri::async_runtime::spawn_blocking(move || hotswap_core::start::adopt(&pane, &name)).await.map_err(err)?.map_err(err)
}

/// Move or rename a project's folder (F2), keeping its id: `promote` (Sandbox → root), `demote`
/// (root → Sandbox) or `rename` (to `name`, on the same board). Agents working in it are told
/// the new path afterwards, so they carry on there.
#[tauri::command]
async fn move_project(app: State<'_, App>, id: String, action: String, name: Option<String>) -> Res<Moved> {
    let root = app.root.clone();
    let data = data_dir(&app)?;
    let key = app.store.lock().map_err(err)?.by_id(&id).ok_or("unknown project")?.0.clone();
    // Who's in there now (after the move their working directory no longer resolves).
    let k = key.clone();
    let here: Vec<_> = tauri::async_runtime::spawn_blocking({
        let root = root.clone();
        move || hotswap_core::sessions::list(&root, 0)
    })
    .await
    .map_err(err)?
    .into_iter()
    .filter(|s| {
        // A group's folder holds its members: agents in any of them are affected too.
        let under = |p: &Option<String>| p.as_deref().is_some_and(|p| p == k || p.starts_with(&format!("{k}/")));
        s.status != "stale" && (under(&s.project) || under(&s.working_in))
    })
    .collect();
    let new = {
        let mut store = app.store.lock().map_err(err)?;
        match action.as_str() {
            "promote" => hotswap_core::create::promote(&mut store, &root, &key),
            "demote" => hotswap_core::create::demote(&mut store, &root, &key),
            "rename" => hotswap_core::create::rename(&mut store, &root, &key, name.as_deref().unwrap_or("")),
            _ => Err(format!("unknown action {action}")),
        }?
    };
    let (mut told, mut untold) = (0, Vec::new());
    for s in here {
        // Where this agent was working (its project, or one inside the group) and where that is now.
        let old = s.working_in.clone().or_else(|| s.project.clone()).unwrap_or_else(|| key.clone());
        let newer = format!("{new}{}", old.strip_prefix(key.as_str()).unwrap_or(""));
        let (from, to) = (root.join(&old), root.join(&newer));
        let text = format!(
            "This project's folder was moved from {} to {} (Hot Swap: {}). Your old working directory no longer exists: `cd {}` and use the new path from now on, including for files you have open and paths in your notes. Its Hot Swap id, plan and history are unchanged.",
            from.display(), to.display(), action, to.display()
        );
        let (data, root) = (data.clone(), root.clone());
        let label = s.name.clone().unwrap_or_else(|| s.session_id.clone());
        let r = tauri::async_runtime::spawn_blocking(move || deliver(&root, &data, &s.session_id, s.agent, &text)).await.map_err(err)?;
        match r {
            Ok(_) => told += 1,
            Err(e) => untold.push(format!("{label}: {e}")),
        }
    }
    Ok(Moved { name: new, told, untold })
}

#[derive(Serialize, Default)]
struct ColorReport {
    /// Folders whose KDE `.directory` colour was written.
    written: usize,
    /// External projects: colour kept in Hot Swap only, their folders untouched.
    hotswap_only: Vec<String>,
    /// Folders that couldn't be written (colour kept in Hot Swap instead).
    failed: Vec<String>,
}

/// Set (or with `None`, clear) the colour of one or more projects. It's written to the folder's
/// KDE `.directory` (`Icon=folder-<colour>`), so Dolphin shows the same colour; Hot Swap then
/// reads it from there. External projects only get a Hot Swap override.
#[tauri::command]
fn set_color(app: State<'_, App>, ids: Vec<String>, color: Option<String>) -> Res<ColorReport> {
    let shell = match &color {
        Some(c) => Some(hotswap_core::Shell::from_name(c).ok_or_else(|| format!("unknown colour {c}"))?),
        None => None,
    };
    let mut store = app.store.lock().map_err(err)?;
    let mut report = ColorReport::default();
    for id in &ids {
        let Some((name, meta)) = store.by_id_mut(id) else { continue };
        let name = name.clone();
        if meta.external {
            meta.color = color.clone();
            report.hotswap_only.push(name);
            continue;
        }
        match hotswap_core::directory::set_icon(&app.root.join(&name), shell) {
            Ok(_) => {
                meta.color = None; // the folder is the source of truth now
                report.written += 1;
            }
            Err(e) => {
                meta.color = color.clone();
                report.failed.push(format!("{name}: {e}"));
            }
        }
    }
    store.save().map_err(err)?;
    Ok(report)
}

/// Open a project's folder in the desktop's file manager. Takes a project id, not a path.
#[tauri::command]
fn open_folder(app: State<'_, App>, id: String) -> Res<()> {
    let store = app.store.lock().map_err(err)?;
    let (name, _) = store.by_id(&id).ok_or("unknown project")?;
    let dir = app.root.join(name);
    if !dir.is_dir() {
        return Err(format!("{} isn't there any more", dir.display()));
    }
    let opener = if cfg!(target_os = "macos") { "open" } else if cfg!(windows) { "explorer" } else { "xdg-open" };
    std::process::Command::new(opener)
        .arg(&dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("couldn't run {opener}: {e}"))?;
    Ok(())
}

#[tauri::command]
fn set_external(app: State<'_, App>, id: String, external: bool) -> Res<()> {
    edit(&app, &id, |m| m.external = external)
}

/// Mark a folder as a group (its subfolders become the projects) or back to a project. Only a
/// top-level folder or a direct subfolder of a group can be one; ending a group also ends the
/// subgroups in it. Nothing in the folder is written.
#[tauri::command]
fn set_group(app: State<'_, App>, id: String, group: bool) -> Res<()> {
    let mut store = app.store.lock().map_err(err)?;
    let key = store.by_id(&id).ok_or("unknown project")?.0.clone();
    if group && !hotswap_core::scan::can_be_group(&key) {
        return Err(if key.matches('/').count() >= 2 {
            "groups go two levels deep at most: a group, and a subgroup in it".into()
        } else {
            format!("{key} can't be a group")
        });
    }
    let inside = format!("{key}/");
    for (k, m) in store.state.projects.iter_mut() {
        if *k == key {
            m.group = group;
        } else if !group && k.starts_with(&inside) {
            m.group = false;
        }
    }
    store.save().map_err(err)?;
    store.publish_groups();
    Ok(())
}

#[derive(Deserialize)]
struct Pos {
    id: String,
    x: f32,
    z: f32,
    /// `[x, y, z, qx, qy, qz, qw]` when the cart is stacked or tipped.
    pose: Option<[f32; 7]>,
    #[serde(default)]
    racked: bool,
}

#[tauri::command]
fn save_layout(app: State<'_, App>, positions: Vec<Pos>) -> Res<()> {
    let mut store = app.store.lock().map_err(err)?;
    for p in positions {
        if let Some((_, meta)) = store.by_id_mut(&p.id) {
            meta.pos = Some([p.x, p.z]);
            meta.pose = p.pose;
            meta.racked = p.racked;
        }
    }
    store.save().map_err(err)
}

#[derive(Serialize, Deserialize)]
struct Console {
    #[serde(default)]
    revision: String,
    #[serde(default)]
    dispatches: u64,
    // Indexes into [active, ...also] whose current round has logged a handoff.
    #[serde(default)]
    handed_off: Vec<usize>,
    #[serde(default)]
    stalled: Vec<usize>,
    queue: Vec<QueueRef>,
    active: Option<QueueRef>,
    /// Runs beside the active slot (D30).
    #[serde(default)]
    also: Vec<QueueRef>,
    /// Side agents to show in the console, such as diagram updates.
    #[serde(default)]
    side_runs: Vec<QueueRef>,
}

// Include every console writer, including review and runner changes.
fn console_revision(st: &hotswap_core::store::State) -> Res<String> {
    use std::hash::{Hash, Hasher};
    let snapshot = serde_json::to_vec(&(st.dispatches, &st.queue, &st.active, &st.also)).map_err(err)?;
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    snapshot.hash(&mut hash);
    Ok(format!("{:016x}", hash.finish()))
}

#[tauri::command]
fn get_console(app: State<'_, App>) -> Res<Console> {
    let mut store = app.store.lock().map_err(err)?;
    if !STARTING.load(std::sync::atomic::Ordering::Acquire) {
        hotswap_core::supervisor::drain(&mut store, &app.root).map_err(err)?;
    }
    let mut handed_off = Vec::new();
    let needs_history = store.state.active.is_some() || !store.state.also.is_empty() || !store.state.side_runs.is_empty();
    let history = if needs_history { store.history() } else { Vec::new() };
    {
        let st = &store.state;
        if st.active.is_some() || !st.also.is_empty() {
            for (index, a) in std::iter::once(st.active.as_ref()).chain(st.also.iter().map(Some)).enumerate() {
                let Some(a) = a else { continue };
                let Some(run) = &a.run else { continue };
                let since = run.sent_back_at.as_ref().unwrap_or(&run.started_at);
                if history.iter().rev().any(|h| h.actor != "me" && h.project_id == a.project_id && h.item_id == a.item_id && &h.at >= since) {
                    handed_off.push(index);
                }
            }
        }
    }
    // Side agents leave the console once they post their handoff. Their history stays in the project.
    let side_before = store.state.side_runs.len();
    store.state.side_runs.retain(|side| {
        let Some(run) = &side.run else { return false };
        let since = run.sent_back_at.as_ref().unwrap_or(&run.started_at);
        !history.iter().rev().any(|h| h.actor != "me" && h.project_id == side.project_id && h.item_id == side.item_id && &h.at >= since)
    });
    if store.state.side_runs.len() != side_before {
        store.save().map_err(err)?;
    }
    let stalled = hotswap_core::recovery::stalled(&store, &handed_off);
    Ok(Console {
        revision: console_revision(&store.state)?,
        handed_off,
        stalled,
        dispatches: store.state.dispatches,
        queue: store.state.queue.clone(),
        active: store.state.active.clone(),
        also: store.state.also.clone(),
        side_runs: store.state.side_runs.clone(),
    })
}

/// Dismiss a stale side-agent row without touching its history or the main queue.
#[tauri::command]
fn dismiss_side_run(app: State<'_, App>, project_id: String, item_id: String) -> Res<()> {
    let mut store = app.store.lock().map_err(err)?;
    let before = store.state.side_runs.len();
    store.state.side_runs.retain(|r| !(r.project_id == project_id && r.item_id.as_deref() == Some(item_id.as_str())));
    if store.state.side_runs.len() != before {
        store.save().map_err(err)?;
    }
    Ok(())
}

/// Every card's description / agent / model, keyed `<project id>|<source>#<item id>`.
#[tauri::command]
fn get_item_prefs(app: State<'_, App>) -> Res<std::collections::BTreeMap<String, hotswap_core::ItemPref>> {
    Ok(app.store.lock().map_err(err)?.state.item_prefs.clone())
}

/// Right-click a card › Description & agent: save (an empty pref removes the entry).
#[tauri::command]
fn set_item_pref(app: State<'_, App>, project_id: String, item_key: String, pref: hotswap_core::ItemPref) -> Res<()> {
    let clean = |v: Option<String>| v.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    let pref = hotswap_core::ItemPref { detail: clean(pref.detail), agent: clean(pref.agent), model: clean(pref.model), deploy_after: pref.deploy_after };
    let mut store = app.store.lock().map_err(err)?;
    let key = format!("{project_id}|{item_key}");
    if pref.is_empty() { store.state.item_prefs.remove(&key); } else { store.state.item_prefs.insert(key, pref); }
    store.save().map_err(err)
}

#[tauri::command]
fn set_console(app: State<'_, App>, console: Console) -> Res<String> {
    let mut store = app.store.lock().map_err(err)?;
    if STARTING.load(std::sync::atomic::Ordering::Acquire) {
        return Err("Start in progress, try again".into());
    }
    if console.revision != console_revision(&store.state)? {
        return Err("The shared console changed. Try again with the refreshed queue".into());
    }
    let old_queue = std::mem::replace(&mut store.state.queue, console.queue);
    let old_active = std::mem::replace(&mut store.state.active, console.active);
    let old_also = std::mem::replace(&mut store.state.also, console.also);
    if let Err(e) = store.save() {
        store.state.queue = old_queue;
        store.state.active = old_active;
        store.state.also = old_also;
        return Err(err(e));
    }
    console_revision(&store.state)
}

fn data_dir(app: &State<'_, App>) -> Res<PathBuf> {
    Ok(app.store.lock().map_err(err)?.dir().to_path_buf())
}

/// Supervisors have their own conversation and never receive worker-card assignments.
fn worker_sessions(root: &std::path::Path, lines: usize) -> Vec<hotswap_core::sessions::Session> {
    let supervisors = hotswap_core::supervisor::panes();
    let mut sessions = hotswap_core::sessions::list(root, lines);
    sessions.retain(|s| !s.pane.as_ref().is_some_and(|p| supervisors.iter().any(|(pane, _)| &p.id == pane)));
    sessions
}

/// Live agent sessions with a short feed each, plus messages sent to them from Hot Swap.
#[tauri::command]
async fn get_sessions(app: State<'_, App>) -> Res<Vec<hotswap_core::sessions::Session>> {
    let root = app.root.clone();
    let data = data_dir(&app)?;
    let (mut list, paused) = tauri::async_runtime::spawn_blocking(move || {
        let mut list = worker_sessions(&root, 12);
        for s in &mut list {
            s.messages = hotswap_core::inbox::status(&data, &s.session_id, 5);
        }
        (list, hotswap_core::limits::list_paused(&data).into_iter().map(|p| p.session_id).collect::<Vec<_>>())
    })
    .await
    .map_err(err)?;
    // H10: say which sessions a routed task could be typed into, so the scheduler can favour them.
    let store = app.store.lock().map_err(err)?;
    let (open, now) = (occupied_panes(&store), hotswap_core::store::parse_utc(&now_utc()).unwrap_or_default());
    for s in &mut list {
        s.warm = hotswap_core::warm::launch_of(s, &store.state.launches)
            .filter(|l| hotswap_core::warm::eligible(s, &open, &paused, now)
                // The same harness start_run will match (Ollama's can change in Settings).
                && serde_json::from_value::<hotswap_core::start::Agent>(serde_json::json!(l.agent)).is_ok_and(|a| a.harness() == s.agent
                    && (!matches!(a, hotswap_core::start::Agent::Subq | hotswap_core::start::Agent::Codex) || a.key() == s.provider()))
                && !s.pane.as_ref().is_some_and(|p| hotswap_core::unstick::pane_watched(&p.id))
                && store.by_id(&l.project_id).is_some_and(|(n, _)| s.project.as_ref() == Some(n) && s.working_in.as_ref().is_none_or(|w| w == n)))
            .cloned();
    }
    Ok(list)
}

#[derive(Serialize)]
struct Sent {
    /// `tmux` (typed into the idle session's pane), `inbox` (delivered by the hook) or
    /// `queue` (Codex's own message queue; `queue-closed` when the session isn't open).
    via: &'static str,
    message: hotswap_core::inbox::Message,
}

/// Get a message to a session. Codex has its own queue. An idle Claude session in a tmux pane
/// gets it typed in right away; otherwise it goes to the inbox, which the Claude Code hook
/// delivers when the session next uses a tool or stops (or with your next prompt there).
fn deliver(root: &std::path::Path, data: &std::path::Path, session_id: &str, agent: &str, text: &str) -> Res<Sent> {
    deliver_checked(root, data, session_id, agent, text, None)
}

// Ordinary messages may steer an active turn. A new card must begin in an idle
// session, never in a tool result or a prompt waiting for the owner's answer.
fn idle_for_card(s: &hotswap_core::sessions::Session) -> bool {
    hotswap_core::warm::ready(s)
}

fn mode_key(mode: hotswap_core::start::Mode) -> String {
    serde_json::to_value(mode).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
}

/// The card whose unfinished run is in `pane`, if any.
fn pane_owner(store: &Store, pane: &str) -> Option<(String, Option<String>)> {
    let history = store.history();
    store.state.active.iter().chain(&store.state.also).find(|a| a.run.as_ref().is_some_and(|r| {
        let since = r.sent_back_at.as_ref().unwrap_or(&r.started_at);
        r.pane.as_deref() == Some(pane) && !history.iter().any(|h| h.actor != "me" && h.project_id == a.project_id && h.item_id == a.item_id && &h.at >= since)
    })).map(|a| (a.project_id.clone(), a.item_id.clone()))
}

fn occupied_panes(store: &Store) -> Vec<String> {
    hotswap_core::unstick::runs_of(store).into_iter().filter(|r| !r.finished).filter_map(|r| r.pane).collect()
}

fn deliver_checked(root: &std::path::Path, data: &std::path::Path, session_id: &str, agent: &str, text: &str, card_pane: Option<&str>) -> Res<Sent> {
    use hotswap_core::{codex, inbox, sessions};
    if !inbox::valid_session_id(session_id) {
        return Err("not a session id".into());
    }
    let session = sessions::list(root, 0).into_iter().find(|s| s.session_id == session_id);
    if let Some(pane) = card_pane {
        if !session.as_ref().is_some_and(|s| idle_for_card(s) && s.pane.as_ref().is_some_and(|p| p.id == pane))
            || hotswap_core::limits::is_paused(data, session_id)
            || !inbox::pending(data, session_id).is_empty() {
            return Err("Agent no longer available. Start a new session or wait for its handoff.".into());
        }
    }
    // A session missing from the list (closed, or not found this poll) is still Codex's if
    // Codex has a log for it: the Claude inbox would never reach it.
    let is_codex = match &session {
        Some(s) => s.agent == "codex",
        None => agent == "codex" || (agent == "subq" && hotswap_core::start::Agent::Subq.harness() == "codex") || codex::has_thread(session_id),
    };
    if is_codex {
        let message = inbox::compose(text).map_err(err)?;
        let via = codex::send(session.as_ref(), session_id, &message.text).map_err(err)?;
        inbox::log_delivered(data, session_id, &message, via).map_err(err)?;
        return Ok(Sent { via, message });
    }
    let idle_pane = session.filter(|s| s.status == "idle" && s.kind == "interactive").and_then(|s| s.pane);
    if let Some(pane) = idle_pane {
        let message = inbox::compose(text).map_err(err)?;
        sessions::type_into(&pane.id, &message.text).map_err(err)?;
        inbox::log_delivered(data, session_id, &message, "tmux").map_err(err)?;
        return Ok(Sent { via: "tmux", message });
    }
    let message = inbox::send(data, session_id, text).map_err(err)?;
    Ok(Sent { via: "inbox", message })
}

#[tauri::command]
async fn send_message(app: State<'_, App>, session_id: String, text: String, agent: Option<String>) -> Res<Sent> {
    let root = app.root.clone();
    let data = data_dir(&app)?;
    let agent = agent.unwrap_or_else(|| "claude".into());
    tauri::async_runtime::spawn_blocking(move || deliver(&root, &data, &session_id, &agent, &text))
        .await
        .map_err(err)?
}

// Serialize starts across board windows without holding the store across an await.
static STARTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
struct Starting;
impl Drop for Starting {
    fn drop(&mut self) {
        STARTING.store(false, std::sync::atomic::Ordering::Release);
    }
}

#[derive(Serialize)]
struct SupervisorStatus {
    pane: Option<String>,
    session: Option<hotswap_core::sessions::Session>,
}

fn supervisor_key(store: &Store, root: &std::path::Path, project_id: Option<&str>) -> Res<String> {
    match project_id {
        None => Ok(hotswap_core::supervisor::workspace_key(root, store.dir())),
        Some(id) => {
            let (name, meta) = store.by_id(id).ok_or("Unknown project")?;
            if meta.group || hotswap_core::scan::is_sandbox(name) || !root.join(name).is_dir() {
                return Err("Choose a project folder".into());
            }
            Ok(format!("architect:{id}"))
        }
    }
}

#[tauri::command]
fn supervisor_workspace(app: State<'_, App>) -> Res<String> {
    let mut store = app.store.lock().map_err(err)?;
    hotswap_core::supervisor::workspace(&mut store, &app.root)
}

#[tauri::command]
async fn supervisor_status(app: State<'_, App>, project_id: Option<String>) -> Res<SupervisorStatus> {
    let key = {
        let store = app.store.lock().map_err(err)?;
        supervisor_key(&store, &app.root, project_id.as_deref())?
    };
    let root = app.root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let pane = hotswap_core::supervisor::panes().into_iter().find(|(_, k)| *k == key).map(|(pane, _)| pane);
        let session = pane.as_ref().and_then(|pane| hotswap_core::sessions::list(&root, 60).into_iter()
            .find(|s| s.pane.as_ref().is_some_and(|p| &p.id == pane)));
        SupervisorStatus { pane, session }
    }).await.map_err(err)
}

#[tauri::command]
async fn start_supervisor(app: State<'_, App>, project_id: Option<String>, agent: hotswap_core::start::Agent, model: Option<String>) -> Res<()> {
    use hotswap_core::{start, supervisor};
    if STARTING.swap(true, std::sync::atomic::Ordering::AcqRel) { return Err("Start in progress. Try again shortly.".into()); }
    let _starting = Starting;
    let (key, id, name, host, instructions, data) = {
        let mut store = app.store.lock().map_err(err)?;
        let key = supervisor_key(&store, &app.root, project_id.as_deref())?;
        let id = match &project_id {
            Some(id) => id.clone(),
            None => supervisor::workspace(&mut store, &app.root)?,
        };
        let (name, meta) = store.by_id(&id).ok_or("Unknown project")?;
        (key, id, name.clone(), store.state.settings.ollama_host.clone(), meta.settings.instructions.clone(), store.dir().to_path_buf())
    };
    let dir = app.root.join(&name);
    let scope = if project_id.is_none() { "workspace".to_string() } else { id.clone() };
    let prompt = supervisor::prompt(&name, project_id.is_none(), &cli_path(), instructions.as_deref());
    tauri::async_runtime::spawn_blocking(move || -> Res<()> {
        if supervisor::panes().iter().any(|(_, k)| *k == key) { return Ok(()); }
        let limits = hotswap_core::limits::load(&data);
        let usage = hotswap_core::usage::read_all(&data);
        if !hotswap_core::limits::can_start(&limits, &usage, agent.key(), hotswap_core::store::parse_utc(&now_utc()).unwrap_or_default()) {
            return Err("Provider usage limit reached. Choose another model or wait for reset.".into());
        }
        start::start_supervisor(&dir, &name, agent, &prompt, model.as_deref(), host.as_deref(), &key, &scope).map_err(err)?;
        Ok(())
    }).await.map_err(err)?
}

#[derive(Deserialize)]
struct Route {
    #[serde(default)]
    auto_route: bool,
    console: Console,
    index: usize,
    pref: Option<hotswap_core::ItemPref>,
    project: hotswap_core::ProjectSettings,
    host: Option<String>,
    /// H10: routed for an idle session the board saw (its occupancy was checked as such): if it
    /// can't take the task, retry rather than start cold beside the agent's other work.
    #[serde(default)]
    warm: bool,
}

#[derive(Deserialize)]
struct StartReq {
    reassign: Option<hotswap_core::reassign::Reassign>,
    // The card the user saw when choosing a model or accepting a pane offer.
    expected: Option<Console>,
    route: Option<Route>,
    agent: hotswap_core::start::Agent,
    mode: hotswap_core::start::Mode,
    #[serde(default)]
    model: Option<String>,
    /// After an offer: `send` gives the task to the agent already running in `pane`; `new`
    /// starts another one anyway. None = check for a running agent first.
    #[serde(default)]
    existing: Option<String>,
    #[serde(default)]
    pane: Option<String>,
}

/// An agent already running in the project, offered instead of starting a second one.
#[derive(Serialize)]
struct Offer {
    session_id: String,
    agent: &'static str,
    name: String,
    pane: String,
    target: String,
}

#[derive(Serialize)]
struct Started {
    run: Option<hotswap_core::start::Run>,
    offer: Option<Offer>,
}

impl StartReq {
    // Check again just before spawning. Provider checks can be slow enough for
    // the user to change permissions, edit a card or switch off routing.
    fn target(&self, store: &Store) -> Res<QueueRef> {
        let st = &store.state;
        if let Some(r) = &self.route {
            if st.settings.auto_route != r.auto_route || self.existing.as_deref() != Some("new") || st.active != r.console.active
                || r.console.dispatches != store.state.dispatches
                || st.queue != r.console.queue || st.also != r.console.also || st.settings.ollama_host != r.host
                || st.active.as_ref().is_some_and(|a| a.run.is_none() || a.squad.is_some()) {
                return Err("Queue changed".into());
            }
            let item = st.queue.get(r.index).ok_or("Queue changed")?;
            let pref = item.item_id.as_ref().and_then(|i| st.item_prefs.get(&format!("{}|{i}", item.project_id)));
            let project = &store.by_id(&item.project_id).ok_or("unknown project")?.1.settings;
            if pref != r.pref.as_ref() || project != &r.project || item.squad.is_some() {
                return Err("Routing preferences changed".into());
            }
            let (agent, model) = match pref.filter(|p| p.agent.is_some() || p.model.is_some()) {
                Some(p) => (&p.agent, &p.model),
                None => (&project.agent, &project.model),
            };
            if agent.as_deref().is_some_and(|a| a != self.agent.key()) || model.is_some() && model != &self.model {
                return Err("Pinned agent or model changed".into());
            }
            if r.auto_route && !st.settings.allows_auto_model(self.agent.key(), self.model.as_deref(), pref.and_then(|p| p.model.as_deref())) {
                return Err("Automatic model eligibility changed".into());
            }
            if !r.auto_route && model.is_none() {
                let default = project.model.as_ref().filter(|_| project.agent.as_deref().is_none_or(|a| a == self.agent.key()))
                    .or_else(|| st.settings.agent_models.get(self.agent.key()));
                let default = default.map(String::as_str).filter(|m| !m.is_empty())
                    .or_else(|| (self.agent == hotswap_core::start::Agent::Subq).then_some(hotswap_core::subq::MODEL));
                if self.model.as_deref().unwrap_or_default() != default.unwrap_or_default() {
                    return Err("Default model changed".into());
                }
            }
            let mode = st.settings.agent_modes.get(self.agent.key()).map(String::as_str).unwrap_or("default");
            if serde_json::to_value(self.mode).map_err(err)? != mode {
                return Err("Permission settings changed".into());
            }
            Ok(item.clone())
        } else {
            if self.expected.as_ref().is_some_and(|c| c.dispatches != st.dispatches || c.active != st.active) {
                return Err("Active task changed. Check the console and try again".into());
            }
            st.active.clone().ok_or_else(|| "nothing in the active slot".into())
        }
    }
}

// Manual starts, sends and queue launches all invalidate pre-launch board snapshots.
fn record_start(store: &mut Store, active: &QueueRef, run: &hotswap_core::start::Run, queued: bool) {
    store.state.dispatches += 1;
    if queued {
        // Only consume the queued item after launch succeeds. Keep concurrent runs reviewable.
        store.state.queue.retain(|q| q != active);
        if let Some(previous) = store.state.active.take() {
            store.state.also.push(previous);
        }
        store.state.active = Some(active.clone());
    }
    if let Some(a) = store.state.active.as_mut().filter(|a| a.project_id == active.project_id && a.item_id == active.item_id) {
        a.run = Some(run.clone());
        a.feedback = None;
    }
}

/// Start: run one agent on the active item. If one is already running in the project's tmux
/// panes, offer it the task first. Logged in Hot Swap's history.
#[tauri::command]
async fn start_run(app: State<'_, App>, req: StartReq) -> Res<Started> {
    use hotswap_core::start;
    if STARTING.swap(true, std::sync::atomic::Ordering::AcqRel) {
        return Err("Start in progress".into());
    }
    let _starting = Starting;
    let (active, name, external, default_model, detail, project, trailer) = {
        let store = app.store.lock().map_err(err)?;
        let active = req.target(&store)?;
        if req.reassign.is_some() {
            if req.expected.is_none() || req.route.is_some() || req.existing.is_some() || active.squad.is_some() || active.run.is_none() {
                return Err("Select a running single task to reassign".into());
            }
        } else if active.run.is_some() {
            return Err("already started: clear it or send it back to the queue first".into());
        }
        let (name, meta) = store.by_id(&active.project_id).ok_or("unknown project")?;
        let agent = req.agent.key();
        let history = store.history();
        let mut earlier = active.item_id.as_ref().map(|i| earlier_work(&history, &active.project_id, i, true)).unwrap_or_default();
        if let Some(batch) = &active.squad {
            for key in batch.items.iter().filter_map(|i| i.item_id.as_deref()).filter(|key| Some(*key) != active.item_id.as_deref()) {
                let work = earlier_work(&history, &active.project_id, key, true);
                if !work.is_empty() {
                    earlier.push_str(&format!("\n\nContext for squad item {key}:\n{work}"));
                }
            }
        }
        let detail = active.item_id.as_ref().and_then(|i| store.state.item_prefs.get(&format!("{}|{i}", active.project_id))).and_then(|p| p.detail.clone());
        let detail = match (detail, earlier.is_empty()) {
            (d, true) => d,
            (d, false) => Some(format!("{}{earlier}", d.map(|d| format!("{d}\n\n")).unwrap_or_default())),
        };
        // A follow-up card (D87) starts with what the cards it follows did.
        let linked = active.item_id.as_ref().map(|i| linked_work(&store, &app.root.join(name), &active.project_id, i)).unwrap_or_default();
        let detail = match (detail, linked.is_empty()) {
            (d, true) => d,
            (d, false) => Some(format!("{}{linked}", d.map(|d| format!("{d}\n\n")).unwrap_or_default())),
        };
        // Files attached to the card or the project (G10): paths the agent can open.
        let files = hotswap_core::attach::prompt_block(store.dir(), &active.project_id, active.item_id.as_deref());
        let detail = match (detail, files.is_empty()) {
            (d, true) => d,
            (d, false) => Some(format!("{}{files}", d.map(|d| format!("{d}\n\n")).unwrap_or_default())),
        };
        let trailer = active.item_id.as_ref().and_then(|i| store.state.attribution.get(&format!("{}|{i}", active.project_id))).and_then(Attribution::trailer);
        (active, name.clone(), meta.external, store.state.settings.agent_models.get(agent).cloned(), detail, meta.settings.clone(), trailer)
    };
    // The project's own model applies when it names this agent (or no agent at all).
    let default_model = if project.agent.as_deref().is_none_or(|a| a == req.agent.key()) { project.model.clone().or(default_model) } else { default_model };
    let model = req.model.clone().or(default_model).and_then(|m| (!m.trim().is_empty()).then(|| m.trim().to_string()))
        .or_else(|| (req.agent == start::Agent::Subq).then(|| hotswap_core::subq::MODEL.to_owned()));
    let dir = app.root.join(&name);
    let cli = cli_path();
    let skill = {
        let st = hotswap_core::skill::status(&home(), &cli);
        // Hot Swap's own Ollama loop (G7) has no skill folder: its prompt carries the conventions.
        st.current && match req.agent.harness() { "codex" => st.codex, "claude" => st.claude, _ => false }
    };
    let prompt = match &active.squad {
        Some(b) => start::squad_prompt(&name, b, external, &cli, active.feedback.as_deref(), skill),
        None => start::prompt(&name, &active.label, active.item_id.as_deref(), external, &cli, active.feedback.as_deref(), skill),
    };
    let prompt = match detail {
        Some(d) => format!("{prompt}\n\nDetails for this card:\n{d}"),
        None => prompt,
    };
    let prompt = match trailer {
        Some(trailer) => format!("{prompt}\n\nIf you are authorized to commit work for this card, include this trailer in the commit message:\n{trailer}"),
        None => prompt,
    };
    let prompt = match &project.instructions {
        Some(i) => format!("{prompt}\n\nProject instructions (set in Hot Swap):\n{i}"),
        None => prompt,
    };
    let (root, data) = (app.root.clone(), data_dir(&app)?);
    if let Some(change) = req.reassign.clone() {
        if change.auto {
            return Err("Paused sessions wait for their usage limit to reset. Reassign from the console if needed.".into());
        }
        let old = active.run.clone().ok_or("No run")?;
        let prompt = change.prompt(&old, &prompt);
        let host = app.store.lock().map_err(err)?.state.settings.ollama_host.clone();
        let (n, h, agent) = (name.clone(), host.clone(), req.agent);
        let model = tauri::async_runtime::spawn_blocking(move || change.prepare(&root, &n, &old, agent, model, h.as_deref())).await.map_err(err)??;
        let mut store = app.store.lock().map_err(err)?;
        if req.target(&store)? != active || store.state.settings.ollama_host != host || !dir.is_dir() {
            return Err("Task or project changed. Refresh before reassigning".into());
        }
        let old = active.run.as_ref().unwrap();
        let change = req.reassign.as_ref().unwrap();
        change.stop(&store, &active)?;
        let run = start::start(&dir, &name, active.item_id.as_deref(), &active.label, agent, req.mode,
            &format!("[Hot Swap] {prompt}"), model.as_deref(), host.as_deref())
            .map_err(|e| format!("Old pane ended. Reassign again to retry: {e}"))?;
        let run = hotswap_core::reassign::continue_review(old, run);
        launched(&mut store, &active.project_id, &run, req.mode, model.as_deref());
        let how = format!("Reassigned from {} to", old.agent.key());
        return finish_start(&mut store, active, run, &how, false, model.as_deref());
    }
    let (wanted, n) = (req.existing.clone(), name.clone());
    let pane_wanted = req.pane.clone();
    let occupied = if wanted.as_deref() == Some("new") { vec![] } else {
        let store = app.store.lock().map_err(err)?;
        occupied_panes(&store)
    };
    let send = wanted.as_deref() == Some("send");
    let session_data = data.clone();
    let mut found = tauri::async_runtime::spawn_blocking(move || {
        if wanted.as_deref() == Some("new") {
            return Ok::<_, String>(None);
        }
        worker_sessions(&root, 0)
            .into_iter()
            .filter(idle_for_card)
            .filter(|s| !hotswap_core::limits::is_paused(&session_data, &s.session_id))
            .filter(|s| s.working_in.as_ref().or(s.project.as_ref()) == Some(&n))
            .find(|s| s.pane.as_ref().is_some_and(|p| !occupied.contains(&p.id)
                && pane_wanted.as_ref().is_none_or(|id| id == &p.id)))
            .map(Some)
            .ok_or_else(|| "That agent is unavailable or still owns an unfinished card. Start a new session or wait for its handoff.".to_string())
            .or_else(|e| if send || pane_wanted.is_some() { Err(e) } else { Ok(None) })
    })
    .await
    .map_err(err)??;
    // H10: a routed task goes to a finished session of this project launched just like it, when
    // one is idle and its context has room: it already knows the project, so it costs less than
    // a cold start.
    if req.route.is_some() {
        let (root, d) = (app.root.clone(), data.clone());
        let (sessions, paused) = tauri::async_runtime::spawn_blocking(move || {
            (worker_sessions(&root, 0), hotswap_core::limits::list_paused(&d).into_iter().map(|p| p.session_id).collect::<Vec<_>>())
        }).await.map_err(err)?;
        let now = hotswap_core::store::parse_utc(&now_utc()).unwrap_or_default();
        let store = app.store.lock().map_err(err)?;
        let mode = mode_key(req.mode);
        let want = hotswap_core::warm::Want { project_id: &active.project_id, project: &name, agent: req.agent.key(),
            harness: req.agent.harness(), mode: &mode, model: model.as_deref() };
        // Panes whose card waits in review: kept for a send-back, so taken only when nothing else fits.
        let held: Vec<String> = hotswap_core::unstick::runs_of(&store).into_iter().filter(|r| r.finished).filter_map(|r| r.pane).collect();
        found = hotswap_core::warm::pick(&sessions, &store.state.launches, &want, &occupied_panes(&store), &held, &paused, now).cloned();
        drop(store);
        // Never type into a pane someone is looking at (they may be mid-sentence in it).
        if found.as_ref().and_then(|s| s.pane.as_ref()).is_some_and(|p| hotswap_core::unstick::pane_watched(&p.id)) {
            found = None;
        }
        if found.is_none() && req.route.as_ref().is_some_and(|r| r.warm) {
            return Err("Idle session changed before the hand-over".into());
        }
    }
    if req.route.is_some() {
        let data = data.clone();
        let agent = req.agent.key();
        if req.agent == start::Agent::Subq {
            hotswap_core::subq::model(&data, model.as_deref()).map_err(err)?;
        }
        let (path, key) = (dir.clone(), active.item_id.clone());
        tauri::async_runtime::spawn_blocking(move || -> Res<()> {
            if let Some(key) = key {
                let item = records::read(&path).items.into_iter().find(|i| format!("{}#{}", i.source, i.id) == key);
                if item.is_none_or(|i| matches!(i.status, records::Status::Done | records::Status::Review)) {
                    return Err("Task changed or finished. Check the queue".into());
                }
            }
            if agent != "ollama" && !hotswap_core::limits::can_start(&hotswap_core::limits::load(&data), &hotswap_core::usage::read_all(&data), agent, hotswap_core::store::parse_utc(&now_utc()).unwrap_or_default()) {
                return Err("Usage limit reached".into());
            }
            Ok(())
        }).await.map_err(err)??;
    }
    // At a project limit with no existing session to take the task, finished sessions make room.
    if let (Some(max), None) = (project.max_agents, &found) {
        let (root, n) = (app.root.clone(), name.clone());
        let (d, agent, routed) = (data.clone(), req.agent.key(), req.route.is_some());
        let (sessions, counted) = tauri::async_runtime::spawn_blocking(move || {
            use hotswap_core::{limits, usage};
            let sessions = worker_sessions(&root, 0).into_iter()
                .filter(|s| ["busy", "idle", "blocked"].contains(&s.status.as_str()) &&
                    (s.working_in.as_deref() == Some(&n) || s.project.as_deref() == Some(&n)))
                .collect::<Vec<_>>();
            let paused = limits::list_paused(&d);
            let exempt = sessions.iter().filter(|s| {
                let provider = s.provider();
                provider != agent && paused.iter().any(|p| p.session_id == s.session_id)
            }).count();
            // Routed starts already passed the provider check. Manual starts keep their normal
            // limit unless the selected provider can use the paused sessions' slots.
            let count = if exempt > 0 && !routed && agent != "ollama" &&
                !limits::can_start(&limits::load(&d), &usage::read_all(&d), agent, hotswap_core::store::parse_utc(&now_utc()).unwrap_or_default())
            {
                sessions.len()
            } else {
                sessions.len() - exempt
            };
            (sessions, count)
        }).await.map_err(err)?;
        let now = hotswap_core::store::parse_utc(&now_utc()).unwrap_or_default();
        let (runs, short) = {
            let store = app.store.lock().map_err(err)?;
            let history = store.history();
            let mut pending = 0;
            for a in store.state.active.iter().chain(&store.state.also).filter(|a| a.project_id == active.project_id) {
                let Some(run) = &a.run else { continue };
                let since = run.sent_back_at.as_ref().unwrap_or(&run.started_at);
                let finished = history.iter().rev().any(|h| h.actor != "me" && h.project_id == a.project_id && h.item_id == a.item_id && &h.at >= since);
                let pane = run.pane.as_deref();
                let Some(started) = hotswap_core::store::parse_utc(&run.started_at) else { continue };
                if !finished {
                    // Account for a cold start before the harness has registered its session.
                    if now - started < 60 && !sessions.iter().any(|s| pane.is_some() && s.pane.as_ref().map(|p| p.id.as_str()) == pane) {
                        pending += 1;
                    }
                }
            }
            let short = (counted + pending + 1).saturating_sub(max as usize);
            (hotswap_core::unstick::runs_of(&store), short)
        };
        if short > 0 {
            // H9: finished Hot Swap sessions of another agent or model give up their places.
            let (n, d) = (name.clone(), data.clone());
            let freed = tauri::async_runtime::spawn_blocking(move || {
                hotswap_core::unstick::make_room(&d, &sessions, &runs, &n, short, now)
            }).await.map_err(err)?;
            if freed < short {
                if req.route.is_none() {
                    let running = counted.saturating_sub(freed);
                    return Err(format!("{name} already has {running} agent{} running (limit {max}, Project settings): finish one first", if running == 1 { "" } else { "s" }));
                }
                return Err(format!("{name} at agent limit {max}, waiting for a compatible session"));
            }
        }
    }
    let ollama = {
        let store = app.store.lock().map_err(err)?;
        if req.target(&store)? != active {
            return Err("Queue changed".into());
        }
        if let Some(pane) = found.as_ref().and_then(|s| s.pane.as_ref()) {
            if occupied_panes(&store).contains(&pane.id) {
                return Err(if req.route.is_some() { "Idle session changed: its pane took another card".into() }
                    else { "That pane still owns an unfinished card. Wait for its handoff.".into() });
            }
        }
        store.state.settings.ollama_host.clone()
    };
    let (run, how) = match (found, req.existing.as_deref()) {
        (Some(s), action) if action == Some("send") || req.route.is_some() => {
            let pane = s.pane.clone().expect("filtered on pane");
            let agent = if req.route.is_some() { req.agent } else {
                match s.provider() {
                    "subq" => start::Agent::Subq,
                    "codex" => start::Agent::Codex,
                    "ollama" => start::Agent::Ollama,
                    _ => start::Agent::Claude,
                }
            };
            // H10: a routed task typed into a finished session says the earlier one is closed.
            let text = if req.route.is_some() { format!("{}{prompt}", hotswap_core::warm::PREFACE) } else { prompt.clone() };
            let (sid, ag, root2) = (s.session_id.clone(), s.agent, app.root.clone());
            let expected_pane = pane.id.clone();
            let routed = req.route.is_some();
            tauri::async_runtime::spawn_blocking(move || deliver_checked(&root2, &data, &sid, ag, &text, Some(&expected_pane))).await.map_err(err)?
                // A warm hand-over that lost its session retries the card (cold if need be), not the model.
                .map_err(|e| if routed { format!("Idle session changed before the hand-over: {e}") } else { e })?;
            hotswap_core::start::rename_window(&pane.id, &name, active.item_id.as_deref(), &active.label);
            let run = start::Run { scheduled: false, agent, model: if req.route.is_some() { model.clone() } else { None }, mode: req.mode, target: pane.target.clone(), pane: Some(pane.id), started_at: now_utc(), base: hotswap_core::check::head(&app.root.join(&name)), sent_back_at: None, dirty_at_start: hotswap_core::check::uncommitted_paths(&app.root.join(&name)) };
            (run, "Gave the task to the running")
        }
        (Some(s), _) => {
            let pane = s.pane.clone().expect("filtered on pane");
            return Ok(Started { run: None, offer: Some(Offer { agent: s.provider(), session_id: s.session_id, name: s.name.unwrap_or(s.id), pane: pane.id, target: pane.target }) });
        }
        (None, _) => {
            // A new session's first message gets the prefix the other deliveries add.
            let (n, p) = (name.clone(), format!("[Hot Swap] {prompt}"));
            // Its tmux window and session name say which item it is working on (D82).
            let (item, label) = (active.item_id.clone(), active.label.clone());
            let model = model.clone();
            let run = tauri::async_runtime::spawn_blocking(move || start::start(&dir, &n, item.as_deref(), &label, req.agent, req.mode, &p, model.as_deref(), ollama.as_deref())).await.map_err(err)?.map_err(err)?;
            (run, "Started")
        }
    };
    let mut store = app.store.lock().map_err(err)?;
    if let Some(pane) = run.pane.clone() {
        if how == "Started" {
            // A squad lead's session keeps its workers' context: never handed a single task.
            if active.squad.is_none() {
                launched(&mut store, &active.project_id, &run, req.mode, model.as_deref());
            }
        } else {
            // H10: a handed-off run whose session took this task no longer owns it: a send-back
            // must not type into another card's work (with no session, Start again carries the note).
            // A run sent back meanwhile is open again and keeps its pane.
            let open = occupied_panes(&store);
            let st = &mut store.state;
            let undo = st.undo.as_mut().map(|(a, _)| a);
            for a in st.active.iter_mut().chain(st.also.iter_mut()).chain(undo) {
                if let Some(r) = a.run.as_mut().filter(|r| r.pane.as_ref() == Some(&pane) && !open.contains(&pane)) {
                    r.pane = None;
                }
            }
        }
    }
    // The card moves to Running (D44): an agent is on it now. Its handoff moves it to Review.
    if !external {
        mark_running(&app.root.join(&name), active.item_id.as_deref());
    }
    finish_start(&mut store, active, run, how, req.route.is_some(), model.as_deref())
}

/// H10: remember how a cold start was launched, so its session can take a later task.
fn launched(store: &mut Store, project_id: &str, run: &hotswap_core::start::Run, mode: hotswap_core::start::Mode, model: Option<&str>) {
    let (Some(pane), Some(started)) = (&run.pane, hotswap_core::store::parse_utc(&run.started_at)) else { return };
    hotswap_core::warm::record(&mut store.state.launches, hotswap_core::warm::Launch {
        pane: pane.clone(), project_id: project_id.to_string(), agent: run.agent.key().to_string(),
        mode: mode_key(mode), model: model.map(str::to_owned), started,
    });
}

fn finish_start(store: &mut Store, active: QueueRef, mut run: hotswap_core::start::Run, how: &str, queued: bool, model: Option<&str>) -> Res<Started> {
    run.scheduled |= queued;
    record_start(store, &active, &run, queued);
    store.save().map_err(err)?;
    let agent = run.agent.key();
    hotswap_core::chat::event(store.dir(), &active.project_id, "hotswap",
        &format!("{how} {agent} on {}", active.item_id.as_deref().unwrap_or("project task")), false);
    store
        .append_history(&HistoryEntry {
            at: now_utc(),
            actor: "me".into(),
            project_id: active.project_id,
            item_id: active.item_id,
            tried: if queued {
                format!("{how} {agent} ({}) automatically on: {}", model.unwrap_or("default"), active.label)
            } else { format!("{how} {agent} on: {}", active.label) },
            outcome: String::new(),
            next: String::new(),
            link: Some(format!("tmux {}", run.target)),
            concerns: Vec::new(),
        })
        .map_err(err)?;
    Ok(Started { run: Some(run), offer: None })
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum SideWorkflow {
    Commit,
    Deploy,
}

#[derive(Deserialize)]
struct SideRun {
    #[serde(default)]
    track: bool,
    project_id: String,
    agent: hotswap_core::start::Agent,
    mode: hotswap_core::start::Mode,
    workflow: Option<SideWorkflow>,
    objective: String,
    /// D85: the model the scheduler hierarchy picked; None = the agent's default in Settings.
    #[serde(default)]
    model: Option<String>,
    /// When set, show this side agent in the console under this label (for example a diagram
    /// update) and persist the row until its handoff or dismissal.
    #[serde(default)]
    console_label: Option<String>,
}

impl SideRun {
    fn launch_mode(&self, harness: &str) -> hotswap_core::start::Mode {
        use hotswap_core::start::Mode;
        match (harness, &self.workflow, self.mode) {
            ("ollama", Some(_), Mode::Default) => Mode::Auto,
            _ => self.mode,
        }
    }

    fn workflow_guidance(&self, harness: &str) -> &'static str {
        match (harness, &self.workflow) {
            ("ollama", Some(SideWorkflow::Commit)) =>
                "The user authorized this commit workflow. Call run_command to inspect the changes, run the documented checks, stage the intended files with git add, commit with git commit, verify the result, and report it with hotswap. Run these steps without asking the user to confirm them again. Follow the skill's rules for blockers and never push.",
            ("ollama", Some(SideWorkflow::Deploy)) =>
                "The user authorized this deploy workflow. Call run_command to inspect the changes, run the documented checks, stage and commit the intended files, then run the project's documented deploy procedure and verification commands. Use hotswap to report progress and hand off the result. Run these steps without asking the user to confirm them again. Follow the skill's rules for blockers and any approval the runner requires.",
            _ => "",
        }
    }
}

/// D59: where the ordering agent writes its plan for "Add all to queue" (outside the project, so nothing to commit).
fn order_file(dir: &std::path::Path, project_id: &str) -> PathBuf {
    let safe: String = project_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    dir.join(format!("queue-order-{safe}.json"))
}

/// The ordering agent's plan, once it has written it (then removed): `{"order":[["id",...],...]}`,
/// each inner list a group that can run in parallel, groups in sequence. None = not written yet.
#[tauri::command]
async fn take_queue_order(app: State<'_, App>, project_id: String) -> Res<Option<serde_json::Value>> {
    let f = order_file(&data_dir(&app)?, &project_id);
    let Ok(text) = std::fs::read_to_string(&f) else { return Ok(None) };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else { return Ok(None) }; // half-written: try again
    let _ = std::fs::remove_file(&f);
    Ok(Some(v))
}

/// Start an agent on a task outside the active slot (D31: setting up a plan): it runs in the
/// project's tmux window like any Start and shows up with the project's sessions, but has no
/// Review; its handoff lands in the project's history.
#[tauri::command]
async fn start_side(app: State<'_, App>, req: SideRun) -> Res<serde_json::Value> {
    use hotswap_core::start;
    let (name, external, model) = {
        let store = app.store.lock().map_err(err)?;
        let (name, meta) = store.by_id(&req.project_id).ok_or("unknown project")?;
        let agent = req.agent.key();
        let model = req.model.clone().filter(|m| !m.is_empty());
        (name.clone(), meta.external, model.or_else(|| store.state.settings.agent_models.get(agent).cloned()))
    };
    let dir = app.root.join(&name);
    let cli = cli_path();
    let harness = req.agent.harness();
    let skill = {
        let st = hotswap_core::skill::status(&home(), &cli);
        // Hot Swap's own Ollama loop (G7) has no skill folder: its prompt carries the conventions.
        st.current && match harness { "codex" => st.codex, "claude" => st.claude, _ => false }
    };
    let _ = hotswap_core::skill::ensure_template();
    // The Commit all / Deploy buttons (D41) point at their skill's text, written to the data folder, so it works whether or not the skill is installed.
    let copy = |n: &str| hotswap_core::skill::ensure_copy(n, &cli).unwrap_or_default();
    let objective = req.objective.replace("{template}", &hotswap_core::skill::template_path())
        .replace("{deploy_skill}", &copy("hotswap-deploy")).replace("{commit_skill}", &copy("hotswap-commit-all"))
        .replace("{order_file}", &order_file(&data_dir(&app)?, &req.project_id).to_string_lossy());
    let item = start::side_key();
    let prompt = format!("[Hot Swap] {}\nThis is a side task. Include --item \"{item}\" when using log or ask so a parallel plan card keeps its own status.{}\n{}",
        start::prompt(&name, &objective, None, external, &cli, None, skill),
        if req.track { " Use chat for progress. Call log once, after deploy verification or for a final blocker." } else { "" },
        req.workflow_guidance(harness));
    // No plan item: the window keeps the project's name (D82).
    let (n, agent, mode) = (name.clone(), req.agent, req.launch_mode(harness));
    let ollama = app.store.lock().map_err(err)?.state.settings.ollama_host.clone();
    let launch_item = item.clone();
    let run = tauri::async_runtime::spawn_blocking(move || start::start(&dir, &n, Some(&launch_item), "", agent, mode, &prompt, model.as_deref(), ollama.as_deref())).await.map_err(err)?.map_err(err)?;
    let who = req.agent.key();
    let console_label = req.console_label.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(|v| start::one_line(v, 80));
    if let Some(label) = &console_label {
        let mut store = app.store.lock().map_err(err)?;
        store.state.side_runs.push(QueueRef {
            project_id: req.project_id.clone(),
            item_id: Some(item.clone()),
            label: label.clone(),
            run: Some(run.clone()),
            feedback: None,
            squad: None,
            par: None,
        });
        store.save().map_err(err)?;
    }
    let started = match &console_label {
        Some(label) => format!("Started {who} on {label}"),
        None => format!("Started {who} on a side task"),
    };
    hotswap_core::chat::event(&data_dir(&app)?, &req.project_id, "hotswap", &started, false);
    app.store
        .lock()
        .map_err(err)?
        .append_history(&HistoryEntry {
            at: now_utc(),
            actor: "me".into(),
            project_id: req.project_id,
            item_id: None,
            tried: format!("Started {who} on: {}", req.objective),
            outcome: String::new(),
            next: String::new(),
            link: Some(format!("tmux {}", run.target)),
            concerns: Vec::new(),
        })
        .map_err(err)?;
    let message = format!("Started {who} in tmux {}", run.target);
    Ok(if req.track || console_label.is_some() { serde_json::json!({"message": message, "pane":run.pane, "item":item}) } else { serde_json::json!(message) })
}

/// The `hotswap` command agents use: this binary (it runs `log`/`ask` and exits).
fn cli_path() -> String {
    hotswap_core::cli::exe_path().unwrap_or_else(|| "hotswap".into())
}

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

/// Which of tmux, git, Claude Code and Codex are installed (H1).
#[tauri::command]
async fn check_deps() -> hotswap_core::deps::Deps {
    hotswap_core::deps::check(&home())
}

/// The models each agent can be started with, for the pickers.
#[tauri::command]
async fn agent_models(app: State<'_, App>) -> Res<hotswap_core::models::Models> {
    let (host, data) = {
        let store = app.store.lock().map_err(err)?;
        (store.state.settings.ollama_host.clone(), store.dir().to_path_buf())
    };
    tauri::async_runtime::spawn_blocking(move || hotswap_core::models::list(&home(), host.as_deref(), &data)).await.map_err(err)
}

#[tauri::command]
fn set_subq_key(app: State<'_, App>, key: Option<String>) -> Res<()> {
    let data = data_dir(&app)?;
    hotswap_core::subq::save_key(&data, key.as_deref()).map_err(err)
}

#[tauri::command]
async fn test_subq(app: State<'_, App>) -> Res<()> {
    let data = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || hotswap_core::subq::test(&data)).await.map_err(err)?.map_err(err)
}

/// A catalog can still answer while the inference workers are offline.
#[tauri::command]
async fn ollama_ready(app: State<'_, App>, model: String) -> Res<bool> {
    let host = app.store.lock().map_err(err)?.state.settings.ollama_host.clone();
    tauri::async_runtime::spawn_blocking(move || {
        hotswap_core::models::ollama_ready(host.as_deref(), &model, hotswap_core::start::Agent::Ollama.harness())
    }).await.map_err(err)
}

/// Settings › Ollama server › Test connection (D39): ask the address as typed, saved or not.
#[tauri::command]
async fn test_ollama(app: State<'_, App>, host: Option<String>, status_only: Option<bool>) -> Res<hotswap_core::models::OllamaTest> {
    let model = if status_only == Some(true) { None } else {
        app.store.lock().map_err(err)?.state.settings.agent_models.get("ollama").cloned()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let inference = (status_only != Some(true)).then(|| (hotswap_core::start::Agent::Ollama.harness(), model.as_deref()));
        hotswap_core::models::ollama_test(host.as_deref(), inference)
    }).await.map_err(err)
}

/// Whether the `hotswap` agent skill is installed for Claude Code and Codex, and current.
#[tauri::command]
fn skill_status() -> hotswap_core::skill::SkillStatus {
    hotswap_core::skill::status(&home(), &cli_path())
}

/// Install (or update) the `hotswap` agent skill. Only from the Settings button.
#[tauri::command]
fn install_skill() -> Res<hotswap_core::skill::SkillStatus> {
    hotswap_core::skill::install(&home(), &cli_path()).map_err(err)
}

/// The active run and its project folder, or an error when there's nothing to review.
fn active_run(app: &State<'_, App>) -> Res<(hotswap_core::QueueRef, hotswap_core::start::Run, String, bool)> {
    let store = app.store.lock().map_err(err)?;
    let active = store.state.active.clone().ok_or("nothing in the active slot")?;
    let run = active.run.clone().ok_or("the active item hasn't been started")?;
    let (name, meta) = store.by_id(&active.project_id).ok_or("unknown project")?;
    Ok((active, run, name.clone(), meta.external))
}

/// What the active run left: its handoffs this round, commits since start, uncommitted files.
#[tauri::command]
async fn get_review(app: State<'_, App>) -> Res<hotswap_core::review::Review> {
    let (active, run, name, _) = active_run(&app)?;
    let history = app.store.lock().map_err(err)?.history();
    let dir = app.root.join(name);
    tauri::async_runtime::spawn_blocking(move || hotswap_core::review::review(&dir, &history, &active.project_id, active.item_id.as_deref(), &run))
        .await
        .map_err(err)
}

/// A card in Review that isn't the active run (the queue moved on, D45): its review as it was
/// at the newest handoff for it, if one was kept (F7).
#[tauri::command]
fn item_review(app: State<'_, App>, project_id: String, item: String) -> Res<Option<hotswap_core::review::Snapshot>> {
    let snaps = app.store.lock().map_err(err)?.reviews();
    Ok(hotswap_core::review::latest(&snaps, &project_id, &item).cloned())
}

/// The code delta of a review (the checkout against the run's starting commit), read-only.
#[tauri::command]
async fn review_diff(app: State<'_, App>, project_id: String, base: Option<String>) -> Res<String> {
    let name = app.store.lock().map_err(err)?.by_id(&project_id).ok_or("unknown project")?.0.clone();
    let dir = app.root.join(name);
    tauri::async_runtime::spawn_blocking(move || hotswap_core::review::diff(&dir, base.as_deref())).await.map_err(err)?
}

#[derive(Serialize)]
struct SquadView {
    tickets: Vec<hotswap_core::squad::Ticket>,
    events: Vec<hotswap_core::squad::Event>,
}

fn squad_of(app: &State<'_, App>, id: &str) -> Res<hotswap_core::squad::Squad> {
    let store = app.store.lock().map_err(err)?;
    let (name, _) = store.by_id(id).ok_or("unknown project")?;
    Ok(hotswap_core::squad::Squad::new(store.dir(), id, &app.root.join(name)))
}

/// The project's Squad: tickets and the last 80 log lines.
#[tauri::command]
async fn get_squad(app: State<'_, App>, id: String) -> Res<SquadView> {
    let sq = squad_of(&app, &id)?;
    tauri::async_runtime::spawn_blocking(move || SquadView { tickets: sq.tickets(), events: sq.events(80) }).await.map_err(err)
}

/// A message from the user to the squad's lead: into the log (the lead reads it with
/// `hotswap squad inbox`), and straight to the lead's session when one is given.
#[tauri::command]
async fn squad_say(app: State<'_, App>, id: String, text: String, session_id: Option<String>) -> Res<Option<String>> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("nothing to send".into());
    }
    squad_of(&app, &id)?.post("you", "", "say", &text).map_err(err)?;
    let Some(sid) = session_id else { return Ok(None) };
    let (root, data) = (app.root.clone(), data_dir(&app)?);
    let agent = hotswap_core::sessions::list(&root, 0).into_iter().find(|s| s.session_id == sid).map(|s| s.agent).unwrap_or_else(|| "claude".into());
    // Every delivery adds the `[Hot Swap]` prefix.
    let msg = format!("Squad message from the user: {text}");
    let sent = tauri::async_runtime::spawn_blocking(move || deliver(&root, &data, &sid, &agent, &msg)).await.map_err(err)??;
    Ok(Some(sent.via.to_string()))
}

#[derive(Deserialize)]
struct SquadDecision {
    id: String,
    job: String,
    /// accept | back | clean
    action: String,
    #[serde(default)]
    note: String,
    /// Accept: also mark the ticket's plan item Done (own projects only).
    #[serde(default)]
    mark_done: bool,
}

/// The user's per-ticket review (D9d). Accept commits the worktree and merges it into the
/// checkout (only when that's clean; never for external projects). Send back reruns the worker
/// with the note. Clean drops a ticket's worktree and branch.
#[tauri::command]
async fn squad_decide(app: State<'_, App>, d: SquadDecision) -> Res<String> {
    let (name, external) = {
        let store = app.store.lock().map_err(err)?;
        let (name, meta) = store.by_id(&d.id).ok_or("unknown project")?;
        (name.clone(), meta.external)
    };
    let sq = squad_of(&app, &d.id)?;
    let cli = cli_path();
    let dir = app.root.join(&name);
    let job = d.job.clone();
    tauri::async_runtime::spawn_blocking(move || -> Res<String> {
        match d.action.as_str() {
            "accept" => {
                if external {
                    return Err(format!("{name} is external (not yours): Hot Swap won't merge into it. The branch is kept."));
                }
                let item = sq.load(&job).map_err(err)?.item_id;
                let sha = sq.accept(&job, "me").map_err(err)?;
                let mut msg = format!("Merged {job} ({sha})");
                if let (true, Some(item)) = (d.mark_done, item) {
                    let id = item.rsplit('#').next().unwrap_or(&item).to_string();
                    if let Some(it) = records::read(&dir).items.into_iter().find(|i| i.id == id) {
                        match records::set_status(&dir, &it.source, &it.id, it.line, records::Status::Done, None) {
                            Ok(_) => msg.push_str(&format!("; {id} marked done{}", commit_note(&dir, &it.source, &id, records::Status::Done, &format!("plan: {id} done")))),
                            Err(e) => msg.push_str(&format!("; couldn't mark {id} done: {e}")),
                        }
                    }
                }
                Ok(msg)
            }
            "back" => {
                sq.send_back(&job, &d.note, "me").map_err(err)?;
                let log = sq.dir.join("runner.log");
                hotswap_core::squad::spawn_run(&cli, &name, &job, None, &log).map_err(err)?;
                Ok(format!("Sent {job} back; its worker is running again"))
            }
            "clean" => {
                sq.clean(&job).map_err(err)?;
                Ok(format!("Removed {job}'s worktree and branch"))
            }
            other => Err(format!("unknown action {other}")),
        }
    })
    .await
    .map_err(err)?
}

/// What a Squad batch would start from: branch, HEAD and uncommitted files (D4), for the
/// Run together preview.
#[tauri::command]
async fn get_base(app: State<'_, App>, id: String) -> Res<Option<hotswap_core::check::Base>> {
    let dir = {
        let store = app.store.lock().map_err(err)?;
        app.root.join(&store.by_id(&id).ok_or("unknown project")?.0)
    };
    tauri::async_runtime::spawn_blocking(move || hotswap_core::check::base(&dir)).await.map_err(err)
}

#[derive(Deserialize)]
struct Decision {
    accept: bool,
    note: String,
    /// Accept: also mark the plan item Done (own projects only).
    #[serde(default)]
    mark_done: bool,
    /// Send back: the run's live session, to deliver the note to. None = it has ended, so the
    /// note waits for the next Start.
    session_id: Option<String>,
}

/// The user's review decision on the active run. Accept logs it, optionally ticks the plan item,
/// commits that line and empties the slot. Send back delivers the note and keeps the run.
#[tauri::command]
async fn decide_run(app: State<'_, App>, d: Decision) -> Res<String> {
    let (active, run, name, external) = active_run(&app)?;
    let note = d.note.trim().to_string();
    if !d.accept && note.is_empty() {
        return Err("say what to change before sending it back".into());
    }
    let mut said = String::new();
    let mut marked = None;
    if d.accept && d.mark_done && !external {
        if let Some((source, id)) = active.item_id.as_deref().and_then(|k| k.split_once('#')) {
            let store = app.store.lock().map_err(err)?;
            let dir = app.root.join(&name);
            let item = records::read(&dir).items.into_iter().find(|i| i.source == source && i.id == id);
            match item {
                // A card still in To do wasn't this run's (a reused id, say): never tick it.
                Some(i) if i.status == records::Status::Ready => said = format!(" {id} is still in To do in {source}; plan left as is."),
                Some(i) if i.status != records::Status::Done => {
                    records::set_status(&dir, source, id, i.line, records::Status::Done, None).map_err(err)?;
                    said = format!(" {id} marked done in {source}{}.", commit_note(&dir, source, id, records::Status::Done, &accepted_message(&store, &active.project_id, source, id)));
                    marked = Some(format!("{source}#{id}"));
                }
                Some(_) => {}
                None => said = format!(" {id} wasn't found in {source}; plan left as is."),
            }
        }
    }
    // H10: the session must still be in this run's pane and not working another card there (a
    // finished session can take a queued task). Otherwise the note waits for Start again.
    let session_id = match (d.session_id.clone(), run.pane.clone()) {
        (Some(sid), Some(pane)) if !d.accept => {
            let shared = { let store = app.store.lock().map_err(err)?; occupied_panes(&store).contains(&pane) && pane_owner(&store, &pane) != Some((active.project_id.clone(), active.item_id.clone())) };
            let root = app.root.clone();
            let (sid2, pane2) = (sid.clone(), pane.clone());
            let here = tauri::async_runtime::spawn_blocking(move || hotswap_core::sessions::list(&root, 0).iter()
                .any(|s| s.session_id == sid2 && s.pane.as_ref().is_some_and(|p| p.id == pane2))).await.map_err(err)?;
            (here && !shared).then_some(sid)
        }
        _ => None,
    };
    if !d.accept {
        if let Some(sid) = &session_id {
            let (root, data) = (app.root.clone(), data_dir(&app)?);
            let agent = run.agent.harness();
            // Name the card: a session may have worked on several.
            let card = active.item_id.as_deref().and_then(|k| k.split('#').nth(1)).map(|id| format!(" ({id})")).unwrap_or_default();
            let text = format!("Review: sent back{card}. {note}\n{}", hotswap_core::chat::instructions(&cli_path()));
            let sid = sid.clone();
            let sent = tauri::async_runtime::spawn_blocking(move || deliver(&root, &data, &sid, agent, &text)).await.map_err(err)??;
            said = format!(" Sent to the session ({}).", sent.via);
        } else {
            said = " Its session has ended: Start again and the new run gets the note.".into();
        }
    }
    let mut store = app.store.lock().map_err(err)?;
    if let Some(a) = store.state.active.as_mut().filter(|a| a.project_id == active.project_id && a.item_id == active.item_id) {
        if d.accept {
            store.state.undo = Some((a.clone(), marked));
            store.state.active = None;
        } else if session_id.is_some() {
            if let Some(r) = a.run.as_mut() {
                r.sent_back_at = Some(now_utc());
            }
        } else {
            a.run = None;
            a.feedback = Some(note.clone());
        }
    }
    store.save().map_err(err)?;
    hotswap_core::chat::event(store.dir(), &active.project_id, "hotswap",
        &format!("{} {}", if d.accept { "Accepted" } else { "Sent back" }, active.item_id.as_deref().unwrap_or("project task")), false);
    let range = match (&run.base, hotswap_core::check::head(&app.root.join(&name))) {
        (Some(b), Some(h)) if *b != h => Some(format!("{}..{}", &b[..b.len().min(9)], &h[..h.len().min(9)])),
        _ => None,
    };
    store
        .append_history(&HistoryEntry {
            at: now_utc(),
            actor: "me".into(),
            project_id: active.project_id,
            item_id: active.item_id,
            tried: format!("{}: {}", if d.accept { "Accepted" } else { "Sent back" }, active.label),
            outcome: note,
            next: String::new(),
            link: range,
            concerns: Vec::new(),
        })
        .map_err(err)?;
    Ok(format!("{}.{said}", if d.accept { "Accepted" } else { "Sent back" }))
}

/// Undo the last Accept: the item goes back in the active slot with its run (whatever is
/// there now goes to the front of the queue), and its plan line back to review if the accept
/// marked it done.
#[tauri::command]
async fn undo_accept(app: State<'_, App>) -> Res<String> {
    let mut store = app.store.lock().map_err(err)?;
    let (item, marked) = store.state.undo.take().ok_or("nothing to undo")?;
    let mut said = String::new();
    if let Some((source, id)) = marked.as_deref().and_then(|k| k.split_once('#')) {
        if let Some(name) = store.by_id(&item.project_id).map(|(n, _)| n.clone()) {
            let dir = app.root.join(&name);
            if let Some(i) = records::read(&dir).items.into_iter().find(|i| i.source == source && i.id == id && i.status == records::Status::Done) {
                records::set_status(&dir, source, id, i.line, records::Status::Review, None).map_err(err)?;
                said = format!(" {id} back to review in {source}{}.", commit_note(&dir, source, id, records::Status::Review, &format!("plan: {id} back to review")));
            }
        }
    }
    if let Some(cur) = store.state.active.take() {
        store.state.queue.insert(0, hotswap_core::QueueRef { run: None, ..cur });
    }
    store.state.queue.retain(|r| !(r.project_id == item.project_id && r.item_id == item.item_id));
    let label = item.label.clone();
    store.state.active = Some(item);
    store.save().map_err(err)?;
    Ok(format!("Undid the accept: {}.{said}", short_label(&label)))
}

/// Commit an Accept's plan line by itself (the user chose this, D19), and say how it went.
/// Mark a plan item (`source#id`) `(doing)` when an agent starts on it, unless it's already
/// running, in review or done. Best effort: a moved or missing line is left alone.
fn mark_running(dir: &std::path::Path, item_key: Option<&str>) {
    use records::Status;
    let Some((source, id)) = item_key.and_then(|k| k.split_once('#')) else { return };
    let item = records::read(dir).items.into_iter().find(|i| i.source == source && i.id == id);
    if let Some(i) = item.filter(|i| matches!(i.status, Status::Ready | Status::Blocked)) {
        let _ = records::set_status(dir, source, id, i.line, Status::InProgress, None);
    }
}

fn accepted_message(store: &Store, project_id: &str, source: &str, id: &str) -> String {
    let message = format!("plan: {id} done");
    match store.state.attribution.get(&format!("{project_id}|{source}#{id}")).and_then(Attribution::trailer) {
        Some(trailer) => format!("{message}\n\n{trailer}"),
        None => message,
    }
}

fn commit_note(dir: &std::path::Path, source: &str, id: &str, status: records::Status, message: &str) -> String {
    match records::commit_status(dir, source, id, status, message) {
        Ok(Some(hash)) => format!(", committed ({hash})"),
        Ok(None) => String::new(),
        Err(e) => format!(" (not committed: {e})"),
    }
}

fn short_label(s: &str) -> String {
    if s.chars().count() > 50 { format!("{}…", s.chars().take(50).collect::<String>()) } else { s.to_string() }
}

/// Questions agents have left that you haven't answered or dismissed.
#[tauri::command]
fn get_questions(app: State<'_, App>) -> Res<Vec<Question>> {
    let store = app.store.lock().map_err(err)?;
    Ok(store.questions().into_iter().filter(|q| q.answer.is_none()).collect())
}

/// Answer (or, with empty text, dismiss) a question. An answer is also sent to the asking
/// session; returns how, if it was.
#[tauri::command]
async fn answer_question(app: State<'_, App>, id: String, text: String) -> Res<Option<&'static str>> {
    let question = {
        let store = app.store.lock().map_err(err)?;
        store.questions().into_iter().find(|q| q.id == id && q.answer.is_none()).ok_or("already answered")?
    };
    let root = app.root.clone();
    let data = data_dir(&app)?;
    let answer = text.trim().to_string();
    let via = match question.session_id.clone() {
        Some(session) if !answer.is_empty() => {
            // The agent asked it, so a short reference is enough to match the answer up.
            let q: String = question.text.chars().take(60).collect();
            let more = if question.text.chars().count() > 60 { "…" } else { "" };
            let message = format!("Answer to \u{201c}{q}{more}\u{201d}: {answer}");
            let agent = question.actor.clone();
            let sent = tauri::async_runtime::spawn_blocking(move || deliver(&root, &data, &session, &agent, &message))
                .await
                .map_err(err)??;
            Some(sent.via)
        }
        _ => None,
    };
    app.store.lock().map_err(err)?.answer(&id, &answer).map_err(err)?;
    Ok(via)
}

/// Whether the inbox hook is in the user's Claude settings (messages to busy sessions need it).
#[tauri::command]
fn inbox_hook_installed() -> bool {
    hotswap_core::integrations::status(&home()).hook
}

/// The usage-meter status line and message hook: set up in Claude's settings or not.
#[tauri::command]
fn integrations_status() -> hotswap_core::integrations::Integrations {
    hotswap_core::integrations::status(&home())
}

/// Only from the Settings buttons (the user confirms there): write the script and edit
/// `~/.claude/settings.json`.
#[tauri::command]
fn install_statusline(app: State<'_, App>) -> Res<hotswap_core::integrations::Integrations> {
    let data = data_dir(&app)?;
    hotswap_core::integrations::install_statusline(&home(), &data).map_err(err)
}

#[tauri::command]
fn install_hook(app: State<'_, App>) -> Res<hotswap_core::integrations::Integrations> {
    let data = data_dir(&app)?;
    hotswap_core::integrations::install_hook(&home(), &data).map_err(err)
}

/// MCP servers of every provider (D75). `check`: also run Claude's health check (slow: it
/// connects to each server), in the project `id`'s folder when given (trust is per folder).
#[tauri::command]
async fn mcp_overview(app: State<'_, App>, check: bool, id: Option<String>) -> Res<hotswap_core::mcp::Overview> {
    let cwd = match id {
        Some(id) => Some(app.root.join(&app.store.lock().map_err(err)?.by_id(&id).ok_or("unknown project")?.0)),
        None => Some(home()),
    };
    tauri::async_runtime::spawn_blocking(move || hotswap_core::mcp::overview(&home(), cwd.as_deref().filter(|_| check))).await.map_err(err)
}

/// Write one global user entry in the selected provider's format.
#[tauri::command]
async fn mcp_add(name: String, provider: String, draft: hotswap_core::mcp::Draft) -> Res<()> {
    tauri::async_runtime::spawn_blocking(move || hotswap_core::mcp::add(&home(), &name, &provider, draft)).await.map_err(err)?.map_err(err)
}

/// Test a draft or saved global entry, by itself.
#[tauri::command]
async fn mcp_test(name: String, provider: String, draft: Option<hotswap_core::mcp::Draft>) -> Res<hotswap_core::mcp::ConnectionTest> {
    tauri::async_runtime::spawn_blocking(move || hotswap_core::mcp::test_connection(&home(), &name, &provider, draft)).await.map_err(err)?.map_err(err)
}

/// Copy a server to `to` (`claude` / `codex`), user scope.
#[tauri::command]
async fn mcp_copy(name: String, to: String) -> Res<()> {
    tauri::async_runtime::spawn_blocking(move || hotswap_core::mcp::copy(&home(), &name, &to)).await.map_err(err)?.map_err(err)
}

#[tauri::command]
async fn mcp_remove(name: String, from: String) -> Res<()> {
    tauri::async_runtime::spawn_blocking(move || hotswap_core::mcp::remove(&name, &from)).await.map_err(err)?.map_err(err)
}

/// Sign in to a server in a tmux pane (returns its id, for the pane viewer).
#[tauri::command]
async fn mcp_login(name: String, provider: String) -> Res<String> {
    tauri::async_runtime::spawn_blocking(move || hotswap_core::mcp::login_pane(&name, &provider)).await.map_err(err)?.map_err(err)
}

/// The servers a run in project `id` could get, and which are off there.
#[tauri::command]
async fn mcp_project(app: State<'_, App>, id: String) -> Res<hotswap_core::mcp::ProjectMcp> {
    let dir = app.root.join(&app.store.lock().map_err(err)?.by_id(&id).ok_or("unknown project")?.0);
    let data = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || hotswap_core::mcp::project(&home(), &data, &dir)).await.map_err(err)
}

#[tauri::command]
async fn mcp_set_project(app: State<'_, App>, id: String, name: String, on: bool) -> Res<hotswap_core::mcp::ProjectMcp> {
    let dir = app.root.join(&app.store.lock().map_err(err)?.by_id(&id).ok_or("unknown project")?.0);
    let data = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || hotswap_core::mcp::set_project(&home(), &data, &dir, &name, on)).await.map_err(err)?.map_err(err)
}

/// A project's folder and whether it is someone else's, for the Documents tab (D142).
fn docs_project(app: &State<'_, App>, id: &str) -> Res<(PathBuf, bool)> {
    let store = app.store.lock().map_err(err)?;
    let (key, meta) = store.by_id(id).ok_or("unknown project")?;
    Ok((app.root.join(key), meta.external))
}

#[tauri::command]
async fn docs_list(app: State<'_, App>, id: String) -> Res<hotswap_core::docs::Listing> {
    let dir = docs_project(&app, &id)?.0;
    tauri::async_runtime::spawn_blocking(move || hotswap_core::docs::list(&dir, &home())).await.map_err(err)?.map_err(err)
}

#[tauri::command]
async fn docs_read(app: State<'_, App>, id: String, scope: hotswap_core::docs::Scope, path: String) -> Res<hotswap_core::docs::Document> {
    let dir = docs_project(&app, &id)?.0;
    tauri::async_runtime::spawn_blocking(move || hotswap_core::docs::read(&dir, &home(), scope, &path)).await.map_err(err)?.map_err(err)
}

/// `base`: the version that was read; none makes a new file. Returns the new version.
#[tauri::command]
async fn docs_save(app: State<'_, App>, id: String, scope: hotswap_core::docs::Scope, path: String, text: String, base: Option<String>) -> Res<String> {
    let (dir, external) = docs_project(&app, &id)?;
    if external && scope == hotswap_core::docs::Scope::Project {
        return Err("External project: Hot Swap doesn't write to it".into());
    }
    tauri::async_runtime::spawn_blocking(move || hotswap_core::docs::save(&dir, &home(), scope, &path, &text, base.as_deref())).await.map_err(err)?.map_err(err)
}

#[tauri::command]
async fn docs_search(app: State<'_, App>, id: String, query: String) -> Res<Vec<hotswap_core::docs::Hit>> {
    let dir = docs_project(&app, &id)?.0;
    tauri::async_runtime::spawn_blocking(move || hotswap_core::docs::search(&dir, &home(), &query)).await.map_err(err)?.map_err(err)
}

/// Plan usage for Claude (status line side file) and Codex (its session logs).
#[tauri::command]
fn get_usage(app: State<'_, App>) -> Res<hotswap_core::usage::AllUsage> {
    let dir = app.store.lock().map_err(err)?.dir().to_path_buf();
    Ok(hotswap_core::usage::read_all(&dir))
}

/// The limit guard (D50): settings, agents held at the limit, sessions paused for it.
#[tauri::command]
fn limit_guard(app: State<'_, App>) -> Res<hotswap_core::limits::Status> {
    let dir = data_dir(&app)?;
    Ok(hotswap_core::limits::status(&dir, &hotswap_core::usage::read_all(&dir)))
}

#[tauri::command]
fn set_limit_guard(app: State<'_, App>, enabled: bool, threshold: f64) -> Res<hotswap_core::limits::Guard> {
    hotswap_core::limits::set(&data_dir(&app)?, enabled, threshold).map_err(err)
}

/// Stop pausing until the current limit resets, and resume the paused sessions now.
#[tauri::command]
fn limit_resume_now(app: State<'_, App>) -> Res<hotswap_core::limits::Guard> {
    let dir = data_dir(&app)?;
    hotswap_core::limits::resume_now(&dir, &hotswap_core::usage::read_all(&dir)).map_err(err)
}

#[derive(Serialize)]
struct ChatHistory {
    messages: Vec<hotswap_core::chat::Message>,
    claims: Vec<String>,
}

/// D79: the project's agent chat, for the board's read-only viewer.
#[tauri::command]
fn chat_history(app: State<'_, App>, project_id: String) -> Res<ChatHistory> {
    let store = app.store.lock().map_err(err)?;
    let room = hotswap_core::chat::read(store.dir(), &project_id).map_err(err)?;
    Ok(ChatHistory { claims: room.claims(), messages: room.messages.into_iter().collect() })
}

#[tauri::command]
fn capture_pane(pane: String) -> Res<hotswap_core::term::Snapshot> {
    hotswap_core::term::capture(&pane).map_err(err)
}

#[tauri::command]
fn close_pane(pane: String, identity: String) -> Res<()> {
    hotswap_core::term::close_pane(&pane, &identity).map_err(err)
}

/// Switch tmux to a session's pane. Types nothing into it.
#[tauri::command]
fn focus_pane(pane: String) -> Res<()> {
    hotswap_core::sessions::focus_pane(&pane).map_err(err)
}

#[tauri::command]
fn get_settings(app: State<'_, App>) -> Res<hotswap_core::Settings> {
    Ok(app.store.lock().map_err(err)?.state.settings.clone())
}

#[tauri::command]
fn set_settings(app: State<'_, App>, mut settings: hotswap_core::Settings, routing: Option<bool>) -> Res<()> {
    let mut store = app.store.lock().map_err(err)?;
    // A stale tab saving its camera must never re-enable automatic starts.
    settings.auto_route = routing.unwrap_or(store.state.settings.auto_route);
    settings.excluded_auto_models = store.state.settings.excluded_auto_models.clone();
    store.state.settings = settings;
    store.save().map_err(err)
}

#[tauri::command]
fn set_model_excluded(app: State<'_, App>, agent: String, model: String, excluded: bool) -> Res<()> {
    let model = model.trim();
    if !matches!(agent.as_str(), "claude" | "codex" | "ollama" | "subq") || model.is_empty() || model.chars().any(char::is_control) {
        return Err("Choose a provider and model".into());
    }
    let mut store = app.store.lock().map_err(err)?;
    let previous = store.state.settings.excluded_auto_models.clone();
    let models = &mut store.state.settings.excluded_auto_models;
    let ids = models.entry(agent.clone()).or_default();
    ids.retain(|id| id != model);
    if excluded {
        ids.push(model.to_owned());
        ids.sort();
    }
    if ids.is_empty() {
        models.remove(&agent);
    }
    if let Err(e) = store.save() {
        store.state.settings.excluded_auto_models = previous;
        return Err(err(e));
    }
    Ok(())
}

const RETURNED_TO_TODO: &str = "Returned to To do: ";

fn start_entry(h: &HistoryEntry) -> bool {
    h.actor == "me" && h.link.as_deref().is_some_and(|link| link.starts_with("tmux "))
}

/// What was logged on a card before (its handoffs, sent-backs, reopenings), newest last, so a
/// run on a reopened card starts with the earlier context (D19). Empty if there is none.
fn earlier_work(history: &[HistoryEntry], project_id: &str, item_key: &str, full_review_note: bool) -> String {
    let cut = |s: &str| -> String { let t: String = s.chars().take(400).collect(); if t.len() < s.len() { format!("{t}…") } else { t } };
    let same_item = |h: &&HistoryEntry| h.project_id == project_id && h.item_id.as_deref() == Some(item_key);
    let newest_note = history.iter().filter(same_item).rev()
        .find(|h| start_entry(h) || (h.actor == "me" && h.tried.starts_with(RETURNED_TO_TODO)))
        .filter(|h| full_review_note && !start_entry(h) && !h.outcome.is_empty());
    let mine: Vec<&HistoryEntry> = history.iter().filter(same_item).filter(|h| !start_entry(h)).collect();
    let skip = mine.len().saturating_sub(6);
    let last_handoff = mine.iter().rposition(|h| h.actor != "me");
    let lines: Vec<String> = mine.iter().enumerate().filter(|(i, _)| *i >= skip || Some(*i) == last_handoff).map(|(_, h)| {
        let mut l = format!("- {}: {}", h.at.get(..10).unwrap_or(&h.at), cut(&h.tried));
        if !h.outcome.is_empty() && !newest_note.is_some_and(|note| std::ptr::eq(note, *h)) { l.push_str(&format!(" → {}", cut(&h.outcome))); }
        if !h.next.is_empty() { l.push_str(&format!(" (next: {})", cut(&h.next))); }
        if let Some(link) = &h.link { l.push_str(&format!(" [{}]", cut(link))); }
        l
    }).collect();
    if lines.is_empty() {
        return String::new();
    }
    let mut context = format!("Earlier work on this card (Hot Swap's log, oldest first):\n{}", lines.join("\n"));
    if let Some(note) = newest_note {
        context.push_str(&format!("\n\nReview note for the next run:\n{}", note.outcome));
    }
    context
}

/// The earlier cards a card follows (D87), nearest first, each with its last few log lines, so
/// a follow-up run starts with the work it builds on. Empty if it follows none.
fn linked_work(store: &Store, dir: &std::path::Path, project_id: &str, item_key: &str) -> String {
    let links = hotswap_core::links::read(store.dir());
    let up = hotswap_core::links::ancestors(&links, project_id, item_key, 5);
    if up.is_empty() {
        return String::new();
    }
    let items = records::read(dir).items;
    let history = store.history();
    let blocks: Vec<String> = up.iter().map(|k| {
        let head = match items.iter().find(|i| &format!("{}#{}", i.source, i.id) == k) {
            Some(i) => format!("- {k}: {} ({:?})", i.title, i.status),
            None => format!("- {k} (no longer in the plan)"),
        };
        let log = earlier_work(&history, project_id, k, false);
        let log: Vec<&str> = log.lines().skip(1).collect(); // drop its heading
        let tail = log[log.len().saturating_sub(3)..].iter().map(|l| format!("  {l}")).collect::<Vec<_>>().join("\n");
        if tail.is_empty() { head } else { format!("{head}\n{tail}") }
    }).collect();
    format!("This card follows up earlier work (linked cards, nearest first; read their plan/PROGRESS.md entries and commits for the detail):\n{}", blocks.join("\n"))
}

#[derive(Deserialize)]
struct StatusChange {
    project_id: String,
    source: String,
    item_id: String,
    line: usize,
    status: records::Status,
    note: Option<String>,
    /// The card was Done and is being taken back (D19): logged against it, so the next run and
    /// the History tab keep the link to the earlier work.
    #[serde(default)]
    reopened: bool,
}

/// The one repo write: a checklist line's status, from a kanban drag.
#[tauri::command]
async fn set_item_status(app: State<'_, App>, change: StatusChange) -> Res<records::WorkItem> {
    let store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&change.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
    }
    let dir = app.root.join(name);
    let item = records::set_status(&dir, &change.source, &change.item_id, change.line, change.status, change.note.as_deref()).map_err(err)?;
    if change.reopened {
        let to = if change.status == records::Status::Review { "review" } else { "to do" };
        store.append_history(&HistoryEntry {
            at: now_utc(),
            actor: "me".into(),
            project_id: change.project_id.clone(),
            item_id: Some(format!("{}#{}", change.source, item.id)),
            tried: format!("Reopened: {} was done, back to {to}", item.id),
            outcome: String::new(),
            next: String::new(),
            link: None,
            concerns: Vec::new(),
        }).map_err(err)?;
    }
    Ok(item)
}

#[derive(Deserialize)]
struct NewCard {
    project_id: String,
    source: String,
    /// None: a checklist without `##` phases.
    phase: Option<String>,
    title: String,
    status: records::Status,
    /// How many items the kanban showed in that phase, so a stale view can't misplace the card.
    expect_items: usize,
    /// A follow-up (D87): the earlier card's key, linked to the new one.
    #[serde(default)]
    follows: Option<String>,
    creator: Option<Attribution>,
}

/// The other repo write (decision 0003): a new card at the end of a phase, from the kanban.
#[tauri::command]
async fn add_item(app: State<'_, App>, card: NewCard) -> Res<records::WorkItem> {
    let creator = card.creator.map(Attribution::validated).transpose()?;
    let mut store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&card.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
    }
    let dir = app.root.join(name);
    // Ids this project has used before (history, console, a sent-back note): a new card skips
    // them, so it can't pick up a removed card's run, review or queue entry.
    let mut used: Vec<String> = store.history().into_iter().filter(|h| h.project_id == card.project_id).filter_map(|h| h.item_id).collect();
    let in_project = |r: &hotswap_core::QueueRef| r.project_id == card.project_id;
    used.extend(store.state.active.iter().chain(store.state.also.iter()).chain(store.state.queue.iter()).filter(|r| in_project(r)).filter_map(|r| r.item_id.clone()));
    let item = records::add_item_avoiding(&dir, &card.source, card.phase.as_deref(), &card.title, card.status, None, card.expect_items, &used).map_err(err)?;
    let child = format!("{}#{}", item.source, item.id);
    if let Some(creator) = creator {
        if let Err(error) = save_attribution(&mut store, format!("{}|{child}", card.project_id), Some(creator)) {
            records::remove_item(&dir, &item.source, &item.id, item.line)
                .map_err(|rollback| format!("Card added without attribution: {error}. Could not undo creation: {rollback}"))?;
            return Err(error);
        }
    }
    if let Some(parent) = card.follows.filter(|p| !p.is_empty()) {
        hotswap_core::links::append(store.dir(), &hotswap_core::links::Link { at: now_utc(), actor: "me".into(), project_id: card.project_id.clone(), child, parent, removed: false }).map_err(err)?;
    }
    Ok(item)
}

fn save_attribution(store: &mut Store, key: String, creator: Option<Attribution>) -> Res<()> {
    let old = store.state.attribution.remove(&key);
    if let Some(creator) = creator {
        store.state.attribution.insert(key.clone(), creator);
    }
    if let Err(e) = store.save() {
        store.state.attribution.remove(&key);
        if let Some(old) = old {
            store.state.attribution.insert(key, old);
        }
        return Err(err(e));
    }
    Ok(())
}

#[derive(Deserialize)]
struct AttributionChange {
    project_id: String,
    item_key: String,
    creator: Option<Attribution>,
    expected: Option<Attribution>,
}

#[tauri::command]
fn set_item_attribution(app: State<'_, App>, change: AttributionChange) -> Res<()> {
    let creator = change.creator.map(Attribution::validated).transpose()?;
    let mut store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&change.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err("This project is marked external".into());
    }
    let records = records::read(&app.root.join(name));
    if !records.items.iter().chain(&records.archived_items).any(|i| format!("{}#{}", i.source, i.id) == change.item_key) {
        return Err("Card moved or was deleted. Refresh and try again".into());
    }
    let key = format!("{}|{}", change.project_id, change.item_key);
    if store.state.attribution.get(&key) != change.expected.as_ref() {
        return Err("Card attribution changed. Reopen the card and try again".into());
    }
    save_attribution(&mut store, key, creator)
}

/// Every linked-card pair (D87), oldest first.
#[tauri::command]
fn get_links(app: State<'_, App>) -> Res<Vec<hotswap_core::links::Link>> {
    Ok(hotswap_core::links::read(app.store.lock().map_err(err)?.dir()))
}

/// Link a card to an earlier one it follows, or take the link back (D87).
#[tauri::command]
fn link_items(app: State<'_, App>, project_id: String, child: String, parent: String, remove: bool) -> Res<()> {
    let store = app.store.lock().map_err(err)?;
    let links = hotswap_core::links::read(store.dir());
    if !remove && hotswap_core::links::ancestors(&links, &project_id, &parent, 1000).contains(&child) {
        return Err(format!("{parent} already follows {child}: that would make a loop"));
    }
    hotswap_core::links::append(store.dir(), &hotswap_core::links::Link { at: now_utc(), actor: "me".into(), project_id, child, parent, removed: remove }).map_err(err)
}

#[derive(Deserialize)]
struct PhaseMove {
    project_id: String,
    source: String,
    item_id: String,
    line: usize,
    to_phase: String,
}

/// A card to the end of another phase of its file, from the kanban (decision 0003).
#[tauri::command]
async fn move_item(app: State<'_, App>, change: PhaseMove) -> Res<records::WorkItem> {
    let store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&change.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
    }
    let dir = app.root.join(name);
    let moved = records::move_item(&dir, &change.source, &change.item_id, change.line, &change.to_phase).map_err(err)?;
    let mut store = store;
    follow_id(&mut store, &change.project_id, &change.source, &change.item_id, &moved.id)?;
    Ok(moved)
}

#[derive(Deserialize)]
struct ItemRemoval {
    project_id: String,
    source: String,
    item_id: String,
    line: usize,
}

#[tauri::command]
async fn remove_item(app: State<'_, App>, change: ItemRemoval) -> Res<()> {
    let mut store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&change.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
    }
    records::remove_item(&app.root.join(name), &change.source, &change.item_id, change.line).map_err(err)?;
    let key = format!("{}|{}#{}", change.project_id, change.source, change.item_id);
    if store.state.attribution.remove(&key).is_some() {
        store.save().map_err(err)?;
    }
    Ok(())
}

/// A card that took a new id (it changed phase): the console's refs to it follow.
fn follow_id(store: &mut hotswap_core::Store, project_id: &str, source: &str, old: &str, new: &str) -> Res<()> {
    if old == new {
        return Ok(());
    }
    let (from, to) = (format!("{source}#{old}"), format!("{source}#{new}"));
    hotswap_core::links::rename(store.dir(), project_id, &from, &to, &now_utc()).map_err(err)?;
    hotswap_core::attach::rename_item(store.dir(), project_id, &from, &to, &now_utc()).map_err(err)?;
    store.move_item_history(project_id, &from, &to).map_err(err)?;
    let st = &mut store.state;
    let mut hit = false;
    let new_key = format!("{project_id}|{to}");
    if let Some(creator) = st.attribution.remove(&format!("{project_id}|{from}")) {
        st.attribution.insert(new_key.clone(), creator);
        hit = true;
    }
    if !st.item_prefs.contains_key(&new_key) {
        if let Some(pref) = st.item_prefs.remove(&format!("{project_id}|{from}")) {
            st.item_prefs.insert(new_key, pref);
            hit = true;
        }
    }
    for r in st.queue.iter_mut().chain(st.active.iter_mut()).chain(st.also.iter_mut()) {
        if r.project_id == project_id && r.item_id.as_deref() == Some(from.as_str()) {
            r.item_id = Some(to.clone());
            if let Some(rest) = r.label.strip_prefix(old) {
                r.label = format!("{new}{rest}");
            }
            hit = true;
        }
    }
    if hit {
        store.save().map_err(err)?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct Reorder {
    project_id: String,
    source: String,
    item_id: String,
    line: usize,
    target_id: String,
    target_line: usize,
    after: bool,
    /// Set when the card was dropped in another column.
    status: Option<records::Status>,
}

/// Drag to reorder (D23): the card goes just before or after another card of its file.
#[tauri::command]
async fn reorder_item(app: State<'_, App>, change: Reorder) -> Res<records::WorkItem> {
    let mut store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&change.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
    }
    let dir = app.root.join(name);
    let moved = records::reorder_item(&dir, &change.source, &change.item_id, change.line, &change.target_id, change.target_line, change.after, change.status).map_err(err)?;
    follow_id(&mut store, &change.project_id, &change.source, &change.item_id, &moved.id)?;
    Ok(moved)
}

#[derive(Deserialize)]
struct ActivePhase {
    project_id: String,
    source: String,
    phase: String,
}

/// Right-click a phase tab › Set as active phase (D18): rewrites the `Active phase:` line.
#[tauri::command]
async fn set_active_phase(app: State<'_, App>, change: ActivePhase) -> Res<()> {
    let store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&change.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
    }
    records::set_active_phase(&app.root.join(name), &change.source, &change.phase).map_err(err)
}

/// Open a terminal on the tmux window an agent's pane is in (D38), at `cols`×`rows`. Output
/// goes to `on_data` as raw bytes; `{"end":true}` when the view's client has exited.
#[tauri::command]
fn term_open(app: State<'_, App>, pane: String, cols: u16, rows: u16, on_data: tauri::ipc::Channel) -> Res<u32> {
    use hotswap_core::term::Event;
    use std::sync::atomic::{AtomicU32, Ordering};
    use tauri::ipc::InvokeResponseBody;
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let term = hotswap_core::term::open(&pane, cols, rows, move |e| {
        let _ = on_data.send(match e {
            Event::Data(d) => InvokeResponseBody::Raw(d.to_vec()),
            Event::End => InvokeResponseBody::Json(r#"{"end":true}"#.into()),
        });
    })
    .map_err(err)?;
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    app.terms.lock().map_err(err)?.insert(id, term);
    Ok(id)
}

#[tauri::command]
fn term_write(app: State<'_, App>, id: u32, data: String) -> Res<()> {
    let mut terms = app.terms.lock().map_err(err)?;
    terms.get_mut(&id).ok_or("terminal closed")?.write(data.as_bytes()).map_err(err)
}

/// An image pasted into a terminal (H4): the bytes arrive raw (no base64), the extension in the
/// `x-ext` header. Saved to a temp file; the path is what the agent gets, as if it were dropped.
#[tauri::command]
fn save_pasted_image(request: tauri::ipc::Request<'_>) -> Res<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("no image data".into()) };
    let ext = request.headers().get("x-ext").and_then(|v| v.to_str().ok()).unwrap_or("png");
    hotswap_core::pasted::save(bytes, ext).map(|p| p.display().to_string()).map_err(err)
}

/// An attachment with where its bytes are (so the page can copy the path for a terminal).
#[derive(Serialize)]
struct AttachmentView {
    #[serde(flatten)]
    a: hotswap_core::attach::Attachment,
    path: String,
}

/// A project's attachments (G10), oldest first.
#[tauri::command]
fn attachments(app: State<'_, App>, project_id: String) -> Res<Vec<AttachmentView>> {
    let store = app.store.lock().map_err(err)?;
    let dir = store.dir();
    Ok(hotswap_core::attach::list(dir, &project_id).into_iter().map(|a| AttachmentView { path: hotswap_core::attach::path_of(dir, &a).display().to_string(), a }).collect())
}

/// Attach the file whose raw bytes arrive as the body (chosen on the client, pasted or dropped).
/// The project, card and name ride in the `x-project`, `x-item` and `x-name` headers, percent-encoded.
#[tauri::command]
fn attach_upload(app: State<'_, App>, request: tauri::ipc::Request<'_>) -> Res<hotswap_core::attach::Attachment> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("no file data".into()) };
    let head = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(hotswap_core::attach::url_decode).unwrap_or_default();
    let (project, item, name) = (head("x-project"), head("x-item"), head("x-name"));
    let store = app.store.lock().map_err(err)?;
    store.by_id(&project).ok_or("unknown project")?;
    hotswap_core::attach::add(store.dir(), &project, Some(&item), &name, bytes, &now_utc()).map_err(err)
}

/// Attach a file from this machine's disk (the server's, in a browser).
#[tauri::command]
fn attach_from_host(app: State<'_, App>, project_id: String, item: Option<String>, path: String) -> Res<hotswap_core::attach::Attachment> {
    let store = app.store.lock().map_err(err)?;
    store.by_id(&project_id).ok_or("unknown project")?;
    hotswap_core::attach::add_from_path(store.dir(), &project_id, item.as_deref(), &path, &now_utc()).map_err(err)
}

/// The folders and files under `path`, for choosing a file on the host to attach.
#[tauri::command]
fn browse_files(path: String, hidden: bool) -> Res<hotswap_core::browse::Listing> {
    hotswap_core::browse::list_files(&path, hidden).map_err(err)
}

/// A thumbnail for the Assets tab: an image as a data URL, a text file's first lines, or none.
#[tauri::command]
fn attachment_preview(app: State<'_, App>, id: String) -> Res<hotswap_core::attach::Preview> {
    hotswap_core::attach::preview(app.store.lock().map_err(err)?.dir(), &id).map_err(err)
}

/// The whole text of an attachment for the viewer (D136); binary files come back as kind `none`.
#[tauri::command]
fn attachment_text(app: State<'_, App>, id: String) -> Res<hotswap_core::attach::Preview> {
    hotswap_core::attach::read_text(app.store.lock().map_err(err)?.dir(), &id).map_err(err)
}

/// Move an attachment to another card, or to the project (`item` empty).
#[tauri::command]
fn attachment_move(app: State<'_, App>, id: String, item: Option<String>) -> Res<hotswap_core::attach::Attachment> {
    hotswap_core::attach::move_to(app.store.lock().map_err(err)?.dir(), &id, item.as_deref(), &now_utc()).map_err(err)
}

/// Take an attachment away (its copy in Hot Swap's data is deleted; the original is untouched).
#[tauri::command]
fn attachment_remove(app: State<'_, App>, id: String) -> Res<()> {
    hotswap_core::attach::remove(app.store.lock().map_err(err)?.dir(), &id, &now_utc()).map_err(err)
}

#[tauri::command]
fn term_resize(app: State<'_, App>, id: u32, cols: u16, rows: u16) -> Res<()> {
    let terms = app.terms.lock().map_err(err)?;
    terms.get(&id).ok_or("terminal closed")?.resize(cols, rows).map_err(err)
}

#[tauri::command]
fn term_pan(app: State<'_, App>, id: u32, direction: hotswap_core::term::Pan) -> Res<()> {
    let terms = app.terms.lock().map_err(err)?;
    terms.get(&id).ok_or("terminal closed")?.pan(direction).map_err(err)
}

/// Close the view: its tmux client exits and its viewer session goes with it.
#[tauri::command]
fn term_close(app: State<'_, App>, id: u32) -> Res<()> {
    let term = app.terms.lock().map_err(err)?.remove(&id);
    drop(term);
    Ok(())
}

#[derive(Deserialize)]
struct PhaseEdit {
    project_id: String,
    source: String,
    /// add: the phase to put it after (None: end of file); rename/remove: the phase.
    phase: Option<String>,
    /// add/rename: the new name.
    #[serde(default)]
    name: String,
    deletion: Option<PhaseDelete>,
}

#[derive(Deserialize)]
struct PhaseDelete {
    keep_cards: bool,
    cards: Vec<String>,
    owner_todos: Vec<String>,
}

/// Add, rename, archive or delete a phase. Kept cards retain their IDs.
#[tauri::command]
async fn edit_phase(app: State<'_, App>, action: String, change: PhaseEdit) -> Res<String> {
    let store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&change.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
    }
    let dir = app.root.join(name);
    let phase = change.phase.as_deref();
    match (action.as_str(), phase) {
        ("add", _) => records::add_phase(&dir, &change.source, phase, &change.name).map(|_| "added".into()),
        ("rename", Some(p)) => {
            let renamed = records::rename_phase(&dir, &change.source, p, &change.name).map_err(err)?;
            hotswap_core::owner::rename_phase(store.dir(), &change.project_id, p, &renamed.name)
                .map_err(|e| format!("Phase renamed but owner tasks could not be updated ({e})"))?;
            return Ok("renamed".into());
        }
        ("remove", Some(p)) => records::remove_phase(&dir, &change.source, p).map(|r| if r == records::Removed::Archived { "archived" } else { "removed" }.into()),
        ("delete", Some(p)) => {
            let deletion = change.deletion.ok_or("missing phase deletion choice")?;
            let records = records::read(&dir);
            if !records.phases.iter().chain(&records.archived).any(|phase| phase.name == p && phase.source == change.source) {
                return Err("Phase changed. Reopen the board and try again".into());
            }
            if !deletion.keep_cards {
                let state = &store.state;
                if state.queue.iter().chain(state.active.iter()).chain(state.also.iter()).any(|r| {
                    r.project_id == change.project_id && r.item_id.as_deref().is_some_and(|key| {
                        key.rsplit_once('#').is_some_and(|(source, id)| source == change.source && deletion.cards.iter().any(|card| card == id))
                    })
                }) {
                    return Err("This phase contains cards in the console. Keep the cards or clear those console entries first".into());
                }
            }
            let destination = hotswap_core::owner::delete_phase(
                store.dir(), &change.project_id, &records, &change.source, p, &deletion.owner_todos, deletion.keep_cards,
                |has_owner_todos| records::delete_phase(&dir, &change.source, p, &deletion.cards, deletion.keep_cards, has_owner_todos),
            ).map_err(err)?;
            return Ok(destination.unwrap_or_default());
        }
        _ => return Err("unknown phase edit".into()),
    }
    .map_err(err)
}

#[derive(Deserialize)]
struct TitleChange {
    project_id: String,
    source: String,
    item_id: String,
    line: usize,
    title: String,
}

/// Double-click a card › edit its text (D17): the title after its id, nothing else on the line.
#[tauri::command]
async fn set_item_title(app: State<'_, App>, change: TitleChange) -> Res<records::WorkItem> {
    let mut store = app.store.lock().map_err(err)?;
    let (name, meta) = store.by_id(&change.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
    }
    let item = records::set_title(&app.root.join(name), &change.source, &change.item_id, change.line, &change.title).map_err(err)?;
    follow_id(&mut store, &change.project_id, &change.source, &change.item_id, &item.id)?;
    let key = format!("{}#{}", item.source, item.id);
    // Console refs cache the title: refresh wherever this item sits (queue, active slot, runs beside it).
    let st = &mut store.state;
    let mut renamed = false;
    for q in st.queue.iter_mut().chain(st.active.iter_mut()).chain(st.also.iter_mut()) {
        if q.project_id == change.project_id && q.item_id.as_ref() == Some(&key) {
            q.label = item.title.clone();
            renamed = true;
        }
    }
    if renamed {
        store.save().map_err(err)?;
    }
    Ok(item)
}

#[derive(Deserialize)]
struct ItemReview {
    project_id: String,
    source: String,
    item_id: String,
    line: usize,
    accept: bool,
    note: String,
    /// Send back: the session to give the note to (the squad lead, or the agent working in
    /// the project). None = the front end queues the item with the note instead.
    session_id: Option<String>,
}

#[derive(Deserialize)]
struct ReturnReview {
    project_id: String,
    item_key: String,
    note: String,
}

/// Set aside a reviewed card until the owner chooses to start it again.
#[tauri::command]
fn return_review(app: State<'_, App>, r: ReturnReview) -> Res<String> {
    let mut store = app.store.lock().map_err(err)?;
    if STARTING.load(std::sync::atomic::Ordering::Acquire) {
        return Err("Start in progress, try again".into());
    }
    return_review_item(&mut store, &app.root, &r)
}

fn return_review_item(store: &mut Store, root: &std::path::Path, r: &ReturnReview) -> Res<String> {
    let (name, meta) = store.by_id(&r.project_id).ok_or("unknown project")?;
    if meta.external {
        return Err(format!("{name} is marked external: Hot Swap won't write to it"));
    }
    let (source, id) = r.item_key.split_once('#').ok_or("select a plan item in Review")?;
    let dir = root.join(name);
    let item = records::read(&dir).items.into_iter()
        .find(|i| i.source == source && i.id == id).ok_or("card no longer found in the plan")?;
    let matches = |a: &QueueRef| a.project_id == r.project_id && a.item_id.as_deref() == Some(r.item_key.as_str());
    let matches_single = |a: &QueueRef| matches(a) && a.squad.is_none();
    let st = &store.state;
    let run = st.active.iter().chain(&st.also).filter(|a| matches_single(a)).find_map(|a| a.run.as_ref());
    let history = store.history();
    let handed_off = run.is_some_and(|run| {
        let since = run.sent_back_at.as_ref().unwrap_or(&run.started_at);
        history.iter().any(|h| h.project_id == r.project_id && h.item_id.as_deref() == Some(r.item_key.as_str()) && h.actor != "me" && &h.at >= since)
    });
    let ended = !handed_off && run.is_some_and(|run| {
        let since = run.sent_back_at.as_ref().unwrap_or(&run.started_at);
        let age = hotswap_core::store::parse_utc(&now_utc()).unwrap_or_default()
            - hotswap_core::store::parse_utc(since).unwrap_or_default();
        age >= 60 && run.pane.as_ref().is_none_or(|pane| {
            !hotswap_core::sessions::list(root, 0).iter().any(|s| s.pane.as_ref().is_some_and(|p| &p.id == pane))
        })
    });
    if !match item.status {
        records::Status::Review => run.is_none() || handed_off || ended,
        records::Status::InProgress => handed_off || ended,
        _ => false,
    } {
        return Err("The card is no longer waiting for review".into());
    }
    let squad = hotswap_core::squad::Squad::new(store.dir(), &r.project_id, &dir);
    if squad.tickets().iter().any(|t| matches!(t.stage.as_str(), "running" | "review")
        && t.item_id.as_deref().is_some_and(|key| key == r.item_key || key == id))
    {
        return Err("Resolve the card's squad ticket first".into());
    }
    let link = store.reviews().iter().rev()
        .find(|s| s.project_id == r.project_id && s.item == r.item_key)
        .and_then(|s| s.review.base.as_ref().zip(s.review.head.as_ref()))
        .filter(|(base, head)| base != head)
        .map(|(base, head)| format!("{base}..{head}"));
    let entry = HistoryEntry {
        at: now_utc(), actor: "me".into(), project_id: r.project_id.clone(), item_id: Some(r.item_key.clone()),
        tried: format!("{RETURNED_TO_TODO}{}", item.title), outcome: r.note.trim().into(), next: String::new(), link,
        concerns: Vec::new(),
    };
    let previous = store.state.clone();
    let st = &mut store.state;
    if st.active.as_ref().is_some_and(matches_single) { st.active = None; }
    st.also.retain(|a| !matches_single(a));
    st.queue.retain_mut(|a| {
        if a.project_id != r.project_id { return true; }
        let Some(batch) = &mut a.squad else { return !matches(a); };
        let before = batch.items.len();
        batch.items.retain(|i| i.item_id.as_deref() != Some(r.item_key.as_str()));
        if batch.items.len() == before { return true; }
        let Some(first) = batch.items.first() else { return false; };
        if a.item_id.as_deref() == Some(r.item_key.as_str()) {
            a.item_id = first.item_id.clone();
            a.label = first.label.clone();
        }
        true
    });
    if st.undo.as_ref().is_some_and(|(a, _)| matches_single(a)) { st.undo = None; }
    if let Err(e) = store.save() {
        store.state = previous;
        return Err(err(e));
    }
    let change = records::set_status(&dir, source, id, item.line, records::Status::Ready, None);
    if let Err(e) = change {
        store.state = previous;
        store.save().map_err(|rollback| format!("{e}; couldn't restore the console: {rollback}"))?;
        return Err(err(e));
    }
    if let Err(e) = store.append_history(&entry) {
        store.state = previous;
        let console = store.save();
        let plan = records::set_status(&dir, source, id, item.line, item.status, None);
        if let Err(rollback) = console { return Err(format!("{e}; couldn't restore the console: {rollback}")); }
        if let Err(rollback) = plan { return Err(format!("{e}; couldn't restore the plan: {rollback}")); }
        return Err(err(e));
    }
    hotswap_core::chat::event(store.dir(), &r.project_id, "hotswap", &format!("Returned {id} to To do"), false);
    Ok(format!("{id} moved to To do{}", if entry.outcome.is_empty() { "." } else { " with your note." }))
}

/// Review a plan item in Review that has no run of its own (a squad item the lead merged):
/// Accept ticks it Done and commits that line (D19); Send back puts it In progress and gives
/// the note to the session. Both are logged.
#[tauri::command]
async fn review_item(app: State<'_, App>, r: ItemReview) -> Res<String> {
    let name = {
        let store = app.store.lock().map_err(err)?;
        let (name, meta) = store.by_id(&r.project_id).ok_or("unknown project")?;
        if meta.external {
            return Err(format!("{name} is marked external (not yours): Hot Swap won't write to it"));
        }
        name.clone()
    };
    let note = r.note.trim().to_string();
    if !r.accept && note.is_empty() {
        return Err("say what to change before sending it back".into());
    }
    let dir = app.root.join(&name);
    let id = r.item_id.clone();
    let mut said = {
        let store = app.store.lock().map_err(err)?;
        if r.accept {
            records::set_status(&dir, &r.source, &id, r.line, records::Status::Done, None).map_err(err)?;
            format!("{id} done{}.", commit_note(&dir, &r.source, &id, records::Status::Done, &accepted_message(&store, &r.project_id, &r.source, &id)))
        } else {
            records::set_status(&dir, &r.source, &id, r.line, records::Status::InProgress, None).map_err(err)?;
            format!("{id} sent back.")
        }
    };
    if let (false, Some(sid)) = (r.accept, &r.session_id) {
        let (root, data) = (app.root.clone(), data_dir(&app)?);
        let text = format!("Review: sent back ({id}). {note}\n{}", hotswap_core::chat::instructions(&cli_path()));
        let sid = sid.clone();
        let sent = tauri::async_runtime::spawn_blocking(move || deliver(&root, &data, &sid, "claude", &text)).await.map_err(err)??;
        said.push_str(&format!(" Sent to the session ({}).", sent.via));
    }
    // Deciding an item here also settles the active slot when that slot holds this very item
    // (a single run, not a squad): Accept frees it (Undo accept brings it back), and a send-back
    // frees it too, since the item re-enters the queue with the note and starts from there.
    // Without this the finished run sat in the slot after the item was accepted.
    {
        let key = format!("{}#{id}", r.source);
        let mut store = app.store.lock().map_err(err)?;
        let holds = store.state.active.as_ref().is_some_and(|a| a.project_id == r.project_id && a.item_id.as_deref() == Some(&key) && a.squad.is_none());
        if holds {
            if let Some(a) = store.state.active.take() {
                if r.accept {
                    store.state.undo = Some((a, Some(key.clone())));
                }
            }
        }
        // …or a run going on beside it (D30): decided, so it's done with.
        let before = store.state.also.len();
        store.state.also.retain(|a| !(a.project_id == r.project_id && a.item_id.as_deref() == Some(&key) && a.squad.is_none()));
        if holds || store.state.also.len() != before {
            store.save().map_err(err)?;
        }
    }
    hotswap_core::chat::event(&data_dir(&app)?, &r.project_id, "hotswap",
        &format!("{} {id}", if r.accept { "Accepted" } else { "Sent back" }), false);
    app.store.lock().map_err(err)?.append_history(&HistoryEntry {
        at: now_utc(),
        actor: "me".into(),
        project_id: r.project_id,
        item_id: Some(format!("{}#{id}", r.source)),
        tried: format!("{}: {id}", if r.accept { "Accepted" } else { "Sent back" }),
        outcome: note,
        next: String::new(),
        link: None,
        concerns: Vec::new(),
    }).map_err(err)?;
    Ok(said)
}

#[derive(Deserialize)]
struct NewEntry {
    actor: String,
    project_id: String,
    item_id: Option<String>,
    tried: String,
    outcome: String,
    next: String,
    link: Option<String>,
}

#[tauri::command]
fn add_history(app: State<'_, App>, entry: NewEntry) -> Res<HistoryEntry> {
    if entry.tried.trim().is_empty() {
        return Err("say what was tried or changed".into());
    }
    let store = app.store.lock().map_err(err)?;
    store.by_id(&entry.project_id).ok_or("unknown project")?;
    let e = HistoryEntry {
        at: now_utc(),
        actor: entry.actor,
        project_id: entry.project_id,
        item_id: entry.item_id.filter(|s| !s.is_empty()),
        tried: entry.tried.trim().into(),
        outcome: entry.outcome.trim().into(),
        next: entry.next.trim().into(),
        link: entry.link.filter(|s| !s.trim().is_empty()),
        concerns: Vec::new(),
    };
    store.append_history(&e).map_err(err)?;
    Ok(e)
}


#[cfg(test)]
mod routing_tests {
    use super::*;

    #[test]
    fn returned_review_keeps_its_note_and_handoff_when_started_later() {
        let dir = std::env::temp_dir().join(format!("hotswap-return-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let repo = dir.join("repo");
        std::fs::create_dir_all(repo.join("plan")).unwrap();
        let plan = repo.join("plan/PLAN.md");
        std::fs::write(&plan, "## A\n- [ ] (review) A1 Reviewed\n- [ ] (review) A2 Plan only\n## B\n- [ ] B1 Other\n").unwrap();
        let mut store = Store::open(&dir.join("data")).unwrap();
        store.sync_projects(["repo"]);
        let id = store.state.projects["repo"].id.clone();
        let key = "plan/PLAN.md#A1";
        let reviewed: QueueRef = serde_json::from_value(serde_json::json!({
            "project_id":id, "item_id":key, "run":{
                "agent":"codex", "mode":"default", "target":"test", "started_at":"2026-12-18T10:00:00Z"
            }
        })).unwrap();
        let other = QueueRef { item_id: Some("plan/PLAN.md#B1".into()), ..reviewed.clone() };
        store.state.active = Some(other.clone());
        store.state.also.push(reviewed.clone());
        store.state.queue.push(QueueRef { run: None, ..reviewed });
        store.append_history(&HistoryEntry {
            at: "2026-12-18T10:00:01Z".into(), project_id: id.clone(), item_id: Some(key.into()),
            actor: "codex".into(), tried: "Fixed the cache".into(), outcome: "Tests passed".into(),
            next: "Try with a cold cache".into(), link: Some("abc123..def456".into()),
            concerns: Vec::new(),
        }).unwrap();
        let note = format!("{}\nVerify with a cold cache.", "Context ".repeat(60));
        let request = ReturnReview { project_id: id.clone(), item_key: key.into(), note: note.clone() };
        return_review_item(&mut store, &dir, &request).unwrap();
        assert!(return_review_item(&mut store, &dir, &request).is_err());
        let mut store = Store::open(store.dir()).unwrap();
        assert_eq!(store.state.active, Some(other));
        assert!(store.state.also.is_empty() && store.state.queue.is_empty());
        assert!(std::fs::read_to_string(&plan).unwrap().contains("- [ ] A1 Reviewed\n"));
        let history = store.history();
        assert_eq!(history.len(), 2);
        let context = earlier_work(&history, &id, key, true);
        assert!(context.contains("Fixed the cache → Tests passed (next: Try with a cold cache) [abc123..def456]"));
        assert!(context.contains(&note));
        assert!(earlier_work(&history, "other-project", key, true).is_empty());

        // Renumbering a card must carry its note and its older handoff together.
        follow_id(&mut store, &id, "plan/PLAN.md", "A1", "B2").unwrap();
        assert_eq!(earlier_work(&store.history(), &id, "plan/PLAN.md#B2", true), context);
        assert!(earlier_work(&store.history(), &id, key, true).is_empty());

        let plan_only = ReturnReview { project_id: id, item_key: "plan/PLAN.md#A2".into(), note: String::new() };
        return_review_item(&mut store, &dir, &plan_only).unwrap();
        assert!(std::fs::read_to_string(&plan).unwrap().contains("- [ ] A2 Plan only\n"));
        assert!(store.history().last().unwrap().outcome.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn follow_up_prompt_carries_the_linked_cards_work() {
        let dir = std::env::temp_dir().join(format!("hotswap-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let repo = dir.join("repo");
        std::fs::create_dir_all(repo.join("plan")).unwrap();
        std::fs::write(repo.join("plan/PLAN.md"), "## A\n- [x] A1 Login page\n- [x] A2 Remember me\n- [ ] A3 Remember me expires\n").unwrap();
        let store = Store::open(&dir.join("data")).unwrap();
        assert_eq!(linked_work(&store, &repo, "p", "plan/PLAN.md#A3"), "");
        let link = |c: &str, p: &str| hotswap_core::links::append(store.dir(), &hotswap_core::links::Link { at: "t".into(), actor: "me".into(), project_id: "p".into(), child: c.into(), parent: p.into(), removed: false }).unwrap();
        link("plan/PLAN.md#A3", "plan/PLAN.md#A2");
        link("plan/PLAN.md#A2", "plan/PLAN.md#A1");
        store.append_history(&serde_json::from_value(serde_json::json!({
            "at":"2026-12-18T10:00:00Z", "project_id":"p", "actor":"claude", "item_id":"plan/PLAN.md#A2", "tried":"cookie for 7 days", "outcome":"works"
        })).unwrap()).unwrap();
        let got = linked_work(&store, &repo, "p", "plan/PLAN.md#A3");
        assert!(got.starts_with("This card follows up earlier work"), "{got}");
        let a2 = got.find("- plan/PLAN.md#A2: A2 Remember me (Done)\n  - 2026-12-18: cookie for 7 days → works").expect(&got);
        assert!(got.find("- plan/PLAN.md#A1: A1 Login page (Done)").unwrap() > a2, "{got}");
    }

    #[test]
    fn pane_is_reserved_until_its_own_current_round_handoff() {
        let dir = std::env::temp_dir().join(format!("hotswap-pane-{}", std::process::id()));
        let mut store = Store::open(&dir).unwrap();
        store.sync_projects(["example"]);
        let id = store.state.projects["example"].id.clone();
        let card: QueueRef = serde_json::from_value(serde_json::json!({
            "project_id":id, "item_id":"plan#D80", "run":{
                "agent":"claude", "mode":"default", "target":"test", "pane":"%243",
                "started_at":"2026-12-18T23:32:35Z", "sent_back_at":"2026-12-18T23:33:05Z"
            }
        })).unwrap();
        store.state.also.push(card.clone());
        let log = |actor: &str, item: &str, at: &str| {
            store.append_history(&serde_json::from_value(serde_json::json!({
                "at":at, "project_id":id, "actor":actor, "item_id":item, "tried":"test"
            })).unwrap()).unwrap()
        };
        log("claude", "plan#D80", "2026-12-18T23:32:59Z");
        log("me", "plan#D80", "2026-12-18T23:33:10Z");
        log("claude", "plan#D111", "2026-12-18T23:33:15Z");
        assert_eq!(occupied_panes(&store), ["%243"]);
        log("claude", "plan#D80", "2026-12-18T23:34:04Z");
        assert!(occupied_panes(&store).is_empty());
        store.state.active = Some(QueueRef { item_id: Some("plan#D112".into()), ..card });
        assert_eq!(occupied_panes(&store), ["%243"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stale_manual_send_cannot_target_a_new_card_or_replay_after_restart() {
        let dir = std::env::temp_dir().join(format!("hotswap-send-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let mut store = Store::open(&dir).unwrap();
        let a: QueueRef = serde_json::from_value(serde_json::json!({"project_id":"p", "item_id":"plan#A"})).unwrap();
        let req: StartReq = serde_json::from_value(serde_json::json!({
            "agent":"codex", "mode":"default", "existing":"send",
            "expected": {"active":a, "queue":[]}
        })).unwrap();
        store.state.active = Some(QueueRef { item_id: Some("plan#B".into()), ..a.clone() });
        assert!(req.target(&store).is_err());
        store.state.active = Some(a.clone());
        assert_eq!(req.target(&store).unwrap(), a);
        let run = serde_json::from_value(serde_json::json!({
            "agent":"codex", "mode":"default", "target":"test", "started_at":"2026-12-18T00:00:00Z"
        })).unwrap();
        record_start(&mut store, &a, &run, false);
        store.save().unwrap();
        let mut reopened = Store::open(&dir).unwrap();
        assert_eq!(reopened.state.dispatches, 1);
        assert_eq!(reopened.state.active.as_ref().unwrap().run.as_ref(), Some(&run));
        reopened.state.active = Some(a);
        assert!(req.target(&reopened).is_err());
        std::fs::remove_file(dir.join("state.json")).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn queued_start_rechecks_permissions_pins_and_identity() {
        let dir = std::env::temp_dir().join(format!("hotswap-route-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let mut store = Store::open(&dir).unwrap();
        store.sync_projects(["example"]);
        let id = store.state.projects["example"].id.clone();
        let item: QueueRef = serde_json::from_value(serde_json::json!({
            "project_id": id, "item_id": "plan#A", "label": "one"
        })).unwrap();
        store.state.queue.push(item.clone());
        let mut req: StartReq = serde_json::from_value(serde_json::json!({
            "agent": "claude", "model": "opus", "mode": "default", "existing": "new",
            "route": { "auto_route": true, "console": { "queue": [item], "active": null }, "index": 0, "project": {} }
        })).unwrap();
        assert!(req.target(&store).is_err());
        store.state.settings.auto_route = true;
        assert_eq!(req.target(&store).unwrap(), item);
        store.state.settings.excluded_auto_models.insert("claude".into(), vec!["opus".into(), "sonnet".into()]);
        assert_eq!(req.target(&store).unwrap_err(), "Automatic model eligibility changed");
        req.model = None;
        assert_eq!(req.target(&store).unwrap_err(), "Automatic model eligibility changed");
        req.model = Some("haiku".into());
        req.mode = hotswap_core::start::Mode::Full;
        assert!(req.target(&store).is_err());
        req.mode = hotswap_core::start::Mode::Default;
        let pref = hotswap_core::ItemPref { agent: Some("claude".into()), model: Some("sonnet".into()), detail: Some("saved".into()), deploy_after: false };
        store.state.item_prefs.insert(format!("{id}|plan#A"), pref.clone());
        assert!(req.target(&store).is_err());
        req.route.as_mut().unwrap().pref = Some(pref.clone());
        assert!(req.target(&store).is_err());
        req.model = pref.model.clone();
        assert_eq!(req.target(&store).unwrap(), item);
        follow_id(&mut store, &id, "plan", "A", "B").unwrap();
        assert!(req.target(&store).is_err());
        assert_eq!(Store::open(&dir).unwrap().state.item_prefs[&format!("{id}|plan#B")], pref);
        std::fs::remove_file(dir.join("state.json")).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}

/// D63: check the open sessions and cards for idle, orphaned or stuck ones, make the safe
/// repairs (nudge an idle session, re-point a run at its live pane) and leave the rest to the
/// owner as todos. Deterministic; starts no agent.
#[tauri::command]
async fn unstick(app: State<'_, App>) -> Res<Vec<hotswap_core::unstick::Finding>> {
    use hotswap_core::unstick::{self, Plan};
    let (root, data) = (app.root.clone(), data_dir(&app)?);
    let sessions = {
        let root = root.clone();
        tauri::async_runtime::spawn_blocking(move || hotswap_core::sessions::list(&root, 0)).await.map_err(err)?
    };
    let now = hotswap_core::store::parse_utc(&now_utc()).unwrap_or_default();
    let paused: Vec<(String, i64)> = hotswap_core::limits::list_paused(&data).into_iter().map(|p| (p.session_id, p.until)).collect();
    let mut findings = {
        let store = app.store.lock().map_err(err)?;
        unstick::assess(&sessions, &unstick::runs_of(&store), &paused, now)
    };
    for f in &mut findings {
        f.done = match &f.plan {
            Plan::Resync(pane) => {
                let mut store = app.store.lock().map_err(err)?;
                let id = f.project.as_ref().and_then(|n| store.state.projects.get(n)).map(|m| m.id.clone());
                let st = &mut store.state;
                let hit = st.active.iter_mut().chain(st.also.iter_mut()).find(|a| Some(&a.project_id) == id.as_ref() && a.label == f.label);
                match hit.and_then(|a| a.run.as_mut()) {
                    Some(run) => { run.pane = Some(pane.clone()); store.save().map_err(err)?; Some(format!("run now points at {pane}")) }
                    None => None,
                }
            }
            _ => unstick::execute(&data, &root, f),
        };
    }
    Ok(findings)
}

/// D68: the periodic declutter of Hot Swap's own finished sessions (off by default).
#[tauri::command]
fn declutter_auto(app: State<'_, App>) -> Res<bool> {
    Ok(hotswap_core::unstick::auto_enabled(&data_dir(&app)?))
}

#[tauri::command]
fn set_declutter_auto(app: State<'_, App>, enabled: bool) -> Res<bool> {
    hotswap_core::unstick::set_auto(&data_dir(&app)?, enabled).map_err(err)?;
    Ok(enabled)
}
