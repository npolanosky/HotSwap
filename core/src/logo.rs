//! Project logos (D125): a picture on the cartridge label. A logo is an attachment (`att:<id>`:
//! uploaded, or made here by an image generator) or an image in the project's own folder
//! (`file:<relative path>`), so a repo's icon follows the repo. Pictures made or uploaded for the
//! logo are attachments on the pseudo-card `logo` (listed in Assets, kept out of agents'
//! prompts), and `logo-gen.jsonl` remembers what each generated one was asked for, so feedback
//! can build on it.
//!
//! Generators. Codex has a built-in image tool (gpt-image, under the user's own Codex login), so
//! it makes raster art. Claude has no image model; it draws an SVG instead, which stays crisp at
//! any size and suits flat marks. Each run is a headless `codex exec` / `claude -p` in a scratch
//! folder under Hot Swap's data, never in the project.

use crate::attach::{self, Attachment};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

/// The attachment "card" that logo pictures live on.
pub const ITEM: &str = "logo";
const GEN_FILE: &str = "logo-gen.jsonl";
const WORK: &str = "logo-work";
/// Largest picture used as a logo (it is drawn into a 600-px label, so more is waste).
pub const MAX_IMAGE: u64 = 6 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(12 * 60);
const MAX_CANDIDATES: usize = 200;
const SKIP_DIRS: &[&str] = &["node_modules", "target", "dist", "build", "vendor", "venv", "__pycache__", "Pods", "DerivedData"];

/// Where a logo comes from.
#[derive(Debug, PartialEq)]
pub enum Source<'a> {
    Attachment(&'a str),
    File(&'a str),
}

pub fn parse(logo: &str) -> Option<Source<'_>> {
    if let Some(id) = logo.strip_prefix("att:") {
        return (!id.is_empty()).then_some(Source::Attachment(id));
    }
    logo.strip_prefix("file:").filter(|p| !p.is_empty()).map(Source::File)
}

fn bad(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg.into())
}

/// Images in the project folder that could be its logo, as relative paths: likely ones (named
/// logo, icon, favicon, …) first. Hidden folders and build output are skipped.
pub fn candidates(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    let mut seen = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if seen > 20_000 {
                break;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if depth < 5 && !SKIP_DIRS.contains(&name.as_str()) {
                    stack.push((e.path(), depth + 1));
                }
            } else if ft.is_file() && attach::image_mime(&name).is_some() && e.metadata().is_ok_and(|m| m.len() > 0 && m.len() <= MAX_IMAGE) {
                if let Ok(rel) = e.path().strip_prefix(root) {
                    found.push(rel.to_string_lossy().into_owned());
                }
            }
        }
    }
    let score = |p: &str| {
        let file = p.rsplit('/').next().unwrap_or(p).to_lowercase();
        let likely = ["logo", "icon", "favicon", "brand", "cover", "banner", "mark"].iter().any(|w| file.contains(w));
        (!likely, p.matches('/').count(), p.to_lowercase())
    };
    found.sort_by_key(|p| score(p));
    found.truncate(MAX_CANDIDATES);
    found
}

/// A picture inside the project folder (never outside it, symlinks included).
pub fn read_file(root: &Path, rel: &str) -> io::Result<(&'static str, Vec<u8>)> {
    if Path::new(rel).is_absolute() || rel.split(['/', '\\']).any(|c| c == "..") {
        return Err(bad("the logo must be a file inside the project"));
    }
    let root = fs::canonicalize(root)?;
    let path = fs::canonicalize(root.join(rel))?;
    if !path.starts_with(&root) {
        return Err(bad("the logo must be a file inside the project"));
    }
    let mime = attach::image_mime(rel).ok_or_else(|| bad("the logo must be an image (png, jpg, gif, webp, svg, bmp)"))?;
    let meta = fs::metadata(&path)?;
    if !meta.is_file() || meta.len() > MAX_IMAGE {
        return Err(bad("the logo must be an image file of at most 6 MB"));
    }
    Ok((mime, fs::read(&path)?))
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", attach::b64(bytes))
}

/// The logo as a data URL for the label.
pub fn image(data: &Path, project_id: &str, root: &Path, logo: &str) -> io::Result<String> {
    match parse(logo).ok_or_else(|| bad("not a logo"))? {
        Source::File(rel) => read_file(root, rel).map(|(m, b)| data_url(m, &b)),
        Source::Attachment(id) => {
            let (a, bytes) = attach::read_bytes(data, id)?;
            let mime = attach::image_mime(&a.name).ok_or_else(|| bad("that attachment isn't an image"))?;
            if a.project_id != project_id {
                return Err(bad("that attachment belongs to another project"));
            }
            if bytes.len() as u64 > MAX_IMAGE {
                return Err(bad("the image is over 6 MB"));
            }
            Ok(data_url(mime, &bytes))
        }
    }
}

/// What a generated picture was asked for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Gen {
    pub attachment: String,
    pub project_id: String,
    pub engine: String,
    /// The brief, or the feedback for a revision.
    pub prompt: String,
    /// The picture it revised (an attachment id).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    pub at: String,
}

/// A project's generated pictures that still exist, oldest first.
pub fn history(data: &Path, project_id: &str) -> Vec<Gen> {
    let live: Vec<String> = attach::list(data, project_id).into_iter().map(|a| a.id).collect();
    fs::read_to_string(data.join(GEN_FILE))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str::<Gen>(l).ok())
        .filter(|g| g.project_id == project_id && live.contains(&g.attachment))
        .collect()
}

fn remember(data: &Path, g: &Gen) -> io::Result<()> {
    let mut f = OpenOptions::new().create(true).append(true).open(data.join(GEN_FILE))?;
    writeln!(f, "{}", serde_json::to_string(g).map_err(io::Error::other)?)
}

/// One generation asked for in the project settings.
#[derive(Debug, Clone, Deserialize)]
pub struct Spec {
    pub project_id: String,
    /// The project's name, for the prompt.
    #[serde(default)]
    pub name: String,
    /// What the project is (its description), for the prompt.
    #[serde(default)]
    pub context: Option<String>,
    /// `codex` (raster, gpt-image) or `claude` (SVG).
    pub engine: String,
    pub prompt: String,
    /// Revise this picture (an attachment id) instead of starting over.
    #[serde(default)]
    pub base: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

/// A generation in this process: running, done (`attachment`) or failed (`error`).
#[derive(Debug, Clone, Serialize)]
pub struct Job {
    pub id: String,
    pub project_id: String,
    pub engine: String,
    pub prompt: String,
    pub base: Option<String>,
    pub started: String,
    pub state: &'static str,
    pub error: Option<String>,
    pub attachment: Option<String>,
}

static JOBS: Mutex<Vec<Job>> = Mutex::new(Vec::new());

/// The programs to run (tests swap in fakes).
#[derive(Debug, Clone)]
pub struct Bins {
    pub codex: String,
    pub claude: String,
    /// Where Codex keeps its generated images (`$CODEX_HOME/generated_images`).
    pub codex_images: PathBuf,
}

impl Default for Bins {
    fn default() -> Self {
        let home = std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".codex"));
        Bins { codex: "codex".into(), claude: "claude".into(), codex_images: home.join("generated_images") }
    }
}

/// Start a generation in the background; poll `jobs` for it.
pub fn start(data: &Path, req: Spec, at: &str) -> io::Result<Job> {
    check(&req)?;
    let job = Job {
        id: uuid::Uuid::new_v4().simple().to_string()[..10].to_string(),
        project_id: req.project_id.clone(),
        engine: req.engine.clone(),
        prompt: req.prompt.trim().to_string(),
        base: req.base.clone().filter(|b| !b.is_empty()),
        started: at.into(),
        state: "running",
        error: None,
        attachment: None,
    };
    {
        let mut jobs = JOBS.lock().map_err(|_| io::Error::other("logo jobs poisoned"))?;
        if jobs.iter().any(|j| j.project_id == req.project_id && j.state == "running") {
            return Err(bad("a logo is already being made for this project; wait for it"));
        }
        // Keep the last few finished ones so the page can show how they ended.
        let mut done = 0;
        jobs.retain(|j| j.state == "running" || { done += 1; done <= 30 });
        jobs.insert(0, job.clone());
    }
    let (data, at, id) = (data.to_path_buf(), at.to_string(), job.id.clone());
    std::thread::spawn(move || {
        let out = run(&data, &req, &Bins::default(), &at);
        if let Ok(mut jobs) = JOBS.lock() {
            if let Some(j) = jobs.iter_mut().find(|j| j.id == id) {
                match out {
                    Ok(a) => { j.state = "done"; j.attachment = Some(a.id); }
                    Err(e) => { j.state = "failed"; j.error = Some(e.to_string()); }
                }
            }
        }
    });
    Ok(job)
}

/// This project's generations since the server started, newest first.
pub fn jobs(project_id: &str) -> Vec<Job> {
    JOBS.lock().map(|j| j.iter().filter(|j| j.project_id == project_id).cloned().collect()).unwrap_or_default()
}

fn check(req: &Spec) -> io::Result<()> {
    if !matches!(req.engine.as_str(), "codex" | "claude") {
        return Err(bad("the generator must be codex or claude"));
    }
    if req.prompt.trim().is_empty() {
        return Err(bad("describe the logo (or what to change) first"));
    }
    if req.prompt.len() > 4000 {
        return Err(bad("keep the brief under 4000 characters"));
    }
    Ok(())
}

const RULES: &str = "It is printed small on the label of the project's cartridge, on a board of many projects, so: one bold, simple, recognisable mark, centred in a square, flat colours with strong contrast, no fine detail, and no text unless the brief asks for it.";

fn about(req: &Spec) -> String {
    let mut s = format!("the software project \"{}\"", if req.name.trim().is_empty() { "untitled" } else { req.name.trim() });
    if let Some(c) = req.context.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        let c: String = c.chars().take(600).collect();
        s.push_str(&format!(" (what it is: {c})"));
    }
    s
}

/// The prompt for one run. `base` = the picture being revised, as it sits in the work folder
/// (`base.png`, `base.svg`, …), and the SVG's text when it is one.
fn prompt(req: &Spec, base: Option<(&str, Option<&str>)>) -> String {
    let ask = req.prompt.trim();
    let what = about(req);
    match (req.engine.as_str(), base) {
        ("codex", None) => format!("Use your built-in image generation tool (not code, not an SVG) to make a logo for {what}.\n\nBrief: {ask}\n\n{RULES} Make it a square 1:1 image on a plain light or transparent background.\n\n{CODEX_SAVE}"),
        ("codex", Some((file, None))) => format!("The attached image ({file}) is the current logo for {what}. Use your built-in image generation tool to make a new version of it, changing it as this feedback asks and keeping the rest: {ask}\n\n{RULES} Keep it a square 1:1 image.\n\n{CODEX_SAVE}"),
        ("codex", Some((file, Some(_)))) => format!("The SVG file {file} in the current folder is the current logo for {what}; read it. Use your built-in image generation tool to make a new version of it, changing it as this feedback asks and keeping the rest: {ask}\n\n{RULES} Make it a square 1:1 image.\n\n{CODEX_SAVE}"),
        (_, None) => format!("Design a logo for {what}.\n\nBrief: {ask}\n\n{RULES}\n\n{SVG_RULES}"),
        (_, Some((_, Some(svg)))) => format!("This is the current SVG logo for {what}:\n\n{svg}\n\nRevise it as this feedback asks, keeping the rest: {ask}\n\n{RULES}\n\n{SVG_RULES}"),
        (_, Some((file, None))) => format!("The image {file} in the current folder is the current logo for {what}. Read it, then redraw it as an SVG, changing it as this feedback asks and keeping the rest: {ask}\n\n{RULES}\n\n{SVG_RULES}"),
    }
}

const CODEX_SAVE: &str = "When the image is made, copy it into the current folder as out.png (convert it if it is another format; change nothing else) and reply with one line: SAVED: <absolute path of out.png>.";
const SVG_RULES: &str = "Draw it as one self-contained SVG: viewBox=\"0 0 512 512\", no external references, fonts, images, scripts, event handlers, filters or foreignObject; a transparent background unless the brief wants one. Reply with the SVG only: no explanation, no code fence.";

/// The SVG in Claude's reply, if it is a safe one (it is drawn as an image, but the file can
/// also be opened from Assets, so nothing that runs).
pub fn extract_svg(reply: &str) -> Option<String> {
    let low = reply.to_ascii_lowercase();
    let start = low.find("<svg")?;
    let end = low.rfind("</svg>")? + "</svg>".len();
    if end <= start {
        return None;
    }
    let svg = &reply[start..end];
    let l = &low[start..end];
    if l.contains("<script") || l.contains("javascript:") || l.contains("<foreignobject") || has_handler(l) {
        return None;
    }
    Some(svg.to_string())
}

/// ` onload=`, ` onclick =`, …
fn has_handler(low: &str) -> bool {
    let b = low.as_bytes();
    (1..b.len().saturating_sub(2)).any(|i| {
        if !(b[i - 1].is_ascii_whitespace() && b[i] == b'o' && b[i + 1] == b'n') {
            return false;
        }
        let mut j = i + 2;
        while j < b.len() && b[j].is_ascii_alphabetic() { j += 1; }
        while j < b.len() && b[j].is_ascii_whitespace() { j += 1; }
        j > i + 2 && b.get(j) == Some(&b'=')
    })
}

/// Make one picture now and keep it as an attachment on the project's `logo` card.
pub fn run(data: &Path, req: &Spec, bins: &Bins, at: &str) -> io::Result<Attachment> {
    check(req)?;
    let work = data.join(WORK).join(uuid::Uuid::new_v4().simple().to_string());
    fs::create_dir_all(&work)?;
    let out = run_in(data, req, bins, at, &work);
    let _ = fs::remove_dir_all(&work);
    out
}

fn run_in(data: &Path, req: &Spec, bins: &Bins, at: &str, work: &Path) -> io::Result<Attachment> {
    // The picture being revised, copied into the work folder.
    let base = match req.base.as_deref().filter(|b| !b.is_empty()) {
        Some(id) => {
            let (a, bytes) = attach::read_bytes(data, id)?;
            if a.project_id != req.project_id || attach::image_mime(&a.name).is_none() {
                return Err(bad("the picture to revise must be an image of this project"));
            }
            let ext = a.name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_else(|| "png".into());
            let file = format!("base.{ext}");
            fs::write(work.join(&file), &bytes)?;
            let svg = (ext == "svg").then(|| String::from_utf8_lossy(&bytes).into_owned());
            Some((file, svg))
        }
        None => None,
    };
    let text = prompt(req, base.as_ref().map(|(f, s)| (f.as_str(), s.as_deref())));
    let model = req.model.as_deref().map(str::trim).filter(|m| !m.is_empty());
    let began = SystemTime::now();
    let stamp = at.chars().filter(char::is_ascii_digit).take(14).collect::<String>();
    let (name, bytes) = if req.engine == "codex" {
        let mut c = Command::new(&bins.codex);
        c.arg("exec");
        // `-i` takes several files, so it goes before the other flags, never next to the prompt.
        if let Some((file, None)) = &base {
            c.arg("-i").arg(work.join(file));
        }
        c.args(["--skip-git-repo-check", "-s", "workspace-write", "-C"]).arg(work).arg("-o").arg(work.join("last.txt"));
        if let Some(m) = model {
            c.args(["-m", m]);
        }
        c.arg(&text);
        let log = spawn(c, work, None)?;
        let pic = codex_picture(work, &bins.codex_images, began).ok_or_else(|| {
            let last = fs::read_to_string(work.join("last.txt")).unwrap_or_default();
            io::Error::other(format!("Codex made no image. {}", tail(if last.trim().is_empty() { &log } else { &last })))
        })?;
        let ext = pic.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_else(|| "png".into());
        (format!("logo-codex-{stamp}.{ext}"), fs::read(&pic)?)
    } else {
        let mut c = Command::new(&bins.claude);
        // The prompt goes on stdin: `--tools` takes several values and would swallow it.
        c.args(["-p", "--output-format", "text", "--no-session-persistence", "--tools", if base.as_ref().is_some_and(|(_, s)| s.is_none()) { "Read" } else { "" }]);
        if let Some(m) = model {
            c.args(["--model", m]);
        }
        let log = spawn(c, work, Some(&text))?;
        let svg = extract_svg(&log).ok_or_else(|| io::Error::other(format!("Claude didn't reply with a usable SVG. {}", tail(&log))))?;
        (format!("logo-claude-{stamp}.svg"), svg.into_bytes())
    };
    if bytes.len() as u64 > MAX_IMAGE {
        return Err(bad("the generated image is over 6 MB"));
    }
    let a = attach::add(data, &req.project_id, Some(ITEM), &name, &bytes, at)?;
    remember(data, &Gen { attachment: a.id.clone(), project_id: req.project_id.clone(), engine: req.engine.clone(), prompt: req.prompt.trim().into(), base: req.base.clone().filter(|b| !b.is_empty()), at: at.into() })?;
    Ok(a)
}

fn tail(s: &str) -> String {
    let s = s.trim();
    let start = s.char_indices().rev().nth(400).map_or(0, |(i, _)| i);
    s[start..].to_string()
}

/// Codex's picture: `out.*` in the work folder, else the newest image it saved since `began`.
fn codex_picture(work: &Path, images: &Path, began: SystemTime) -> Option<PathBuf> {
    for ext in ["png", "webp", "jpg", "jpeg"] {
        let p = work.join(format!("out.{ext}"));
        if p.is_file() {
            return Some(p);
        }
    }
    let mut best: Option<(SystemTime, PathBuf)> = None;
    let mut stack = vec![images.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for e in fs::read_dir(&dir).into_iter().flatten().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if let Some(t) = e.metadata().ok().and_then(|m| m.modified().ok()) {
                if t >= began && attach::image_mime(&p.to_string_lossy()).is_some() && best.as_ref().is_none_or(|(bt, _)| t > *bt) {
                    best = Some((t, p));
                }
            }
        }
    }
    best.map(|(_, p)| p)
}

/// Run to the end (or the timeout) in its own process group; returns stdout and stderr.
fn spawn(mut c: Command, cwd: &Path, stdin: Option<&str>) -> io::Result<String> {
    let log = cwd.join("run.log");
    let f = File::create(&log)?;
    c.current_dir(cwd).stdout(f.try_clone()?).stderr(f).stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() });
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    let mut child = c.spawn().map_err(|e| io::Error::new(e.kind(), format!("couldn't start {:?}: {e}", c.get_program())))?;
    if let (Some(text), Some(mut pipe)) = (stdin, child.stdin.take()) {
        let _ = pipe.write_all(text.as_bytes());
    }
    let deadline = Instant::now() + TIMEOUT;
    let status = loop {
        if let Some(st) = child.try_wait()? {
            break Some(st);
        }
        if Instant::now() > deadline {
            // `kill -s SIG -- -PGID`: the group is the child's own (process_group(0) above).
            let _ = Command::new("kill").args(["-s", "KILL", "--", &format!("-{}", child.id())]).status();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    let mut out = Vec::new();
    File::open(&log)?.read_to_end(&mut out)?;
    let out = String::from_utf8_lossy(&out).into_owned();
    match status {
        None => Err(io::Error::other(format!("the generator took over {} minutes and was stopped", TIMEOUT.as_secs() / 60))),
        Some(st) if !st.success() => Err(io::Error::other(format!("the generator failed ({st}). {}", tail(&out)))),
        Some(_) => Ok(out),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hotswap-logo-{tag}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn fake(dir: &Path, name: &str, body: &str) -> String {
        let p = dir.join(name);
        fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        }
        p.to_string_lossy().into_owned()
    }

    fn req(engine: &str, base: Option<String>) -> Spec {
        Spec { project_id: "p1".into(), name: "Demo".into(), context: Some("a demo".into()), engine: engine.into(), prompt: "a fox".into(), base, model: None }
    }

    #[test]
    fn parses_sources() {
        assert_eq!(parse("att:abc"), Some(Source::Attachment("abc")));
        assert_eq!(parse("file:img/logo.png"), Some(Source::File("img/logo.png")));
        assert_eq!(parse("att:"), None);
        assert_eq!(parse("nope"), None);
    }

    #[test]
    fn finds_likely_images_first_and_skips_build_output() {
        let root = tmp("cand");
        for p in ["docs/shot.png", "assets/logo.svg", "node_modules/x/logo.png", ".git/a.png", "target/icon.png", "README.md", "app/icons/icon.png"] {
            let f = root.join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(&f, b"x").unwrap();
        }
        assert_eq!(candidates(&root), vec!["assets/logo.svg", "app/icons/icon.png", "docs/shot.png"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_only_images_inside_the_project() {
        let root = tmp("read");
        fs::write(root.join("logo.png"), b"png").unwrap();
        fs::write(root.join("notes.txt"), b"t").unwrap();
        let outside = tmp("outside");
        fs::write(outside.join("secret.png"), b"s").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("secret.png"), root.join("link.png")).unwrap();
        assert_eq!(read_file(&root, "logo.png").unwrap(), ("image/png", b"png".to_vec()));
        assert!(read_file(&root, "notes.txt").is_err());
        assert!(read_file(&root, "../outside/secret.png").is_err());
        assert!(read_file(&root, &outside.join("secret.png").to_string_lossy()).is_err());
        #[cfg(unix)]
        assert!(read_file(&root, "link.png").is_err());
        assert!(image(&root, "p1", &root, "file:logo.png").unwrap().starts_with("data:image/png;base64,"));
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }

    #[test]
    fn keeps_only_safe_svg() {
        assert_eq!(extract_svg("Here:\n```svg\n<svg viewBox=\"0 0 1 1\"><rect/></svg>\n```").as_deref(), Some("<svg viewBox=\"0 0 1 1\"><rect/></svg>"));
        assert!(extract_svg("<svg><script>alert(1)</script></svg>").is_none());
        assert!(extract_svg("<svg onload=\"x()\"></svg>").is_none());
        assert!(extract_svg("<svg><rect fill=\"red\" stroke-width=\"1\"/></svg>").is_some());
        assert!(extract_svg("<svg><foreignObject/></svg>").is_none());
        assert!(extract_svg("no picture").is_none());
    }

    #[test]
    fn prompts_say_what_to_do() {
        let p = prompt(&req("codex", None), None);
        assert!(p.contains("built-in image generation") && p.contains("\"Demo\"") && p.contains("a demo") && p.contains("out.png"));
        let p = prompt(&req("claude", Some("x".into())), Some(("base.svg", Some("<svg/>"))));
        assert!(p.contains("<svg/>") && p.contains("feedback asks") && p.contains("SVG only"));
    }

    #[test]
    fn codex_run_keeps_the_picture_and_revises_it() {
        let data = tmp("codex");
        let bins = Bins { codex: fake(&data, "codex", &format!("printf PNG > out.png; echo \"$@\" >> {}/args.txt", data.display())), claude: "false".into(), codex_images: data.join("none") };
        let a = run(&data, &req("codex", None), &bins, "2026-12-20T01:00:00Z").unwrap();
        assert_eq!((a.item.as_deref(), a.name.as_str()), (Some(ITEM), "logo-codex-20261220010000.png"));
        assert_eq!(attach::read_bytes(&data, &a.id).unwrap().1, b"PNG");
        // A revision passes the picture with -i and records what was asked.
        let mut r = req("codex", Some(a.id.clone()));
        r.prompt = "make it blue".into();
        let b = run(&data, &r, &bins, "2026-12-20T01:05:00Z").unwrap();
        let args = fs::read_to_string(data.join("args.txt")).unwrap();
        assert!(args.starts_with("exec --skip-git-repo-check") && args.contains("\nexec -i ") && args.contains("base.png --skip-git-repo-check"), "{args}");
        let h = history(&data, "p1");
        assert_eq!(h.len(), 2);
        assert_eq!((h[1].attachment.as_str(), h[1].base.as_deref(), h[1].prompt.as_str()), (b.id.as_str(), Some(a.id.as_str()), "make it blue"));
        // Work folders are cleaned up.
        assert_eq!(fs::read_dir(data.join(WORK)).unwrap().count(), 0);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn codex_falls_back_to_its_image_folder() {
        let data = tmp("codexdir");
        let images = data.join("gen");
        let bins = Bins { codex: fake(&data, "codex", &format!("mkdir -p {0}/s; printf WEBP > {0}/s/ig_1.webp", images.display())), claude: "false".into(), codex_images: images };
        let a = run(&data, &req("codex", None), &bins, "2026-12-20T01:00:00Z").unwrap();
        assert!(a.name.ends_with(".webp"));
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn claude_reads_the_prompt_from_stdin_and_returns_svg() {
        let data = tmp("claude");
        let bins = Bins { codex: "false".into(), claude: fake(&data, "claude", "grep -q 'a fox' && echo '<svg viewBox=\"0 0 512 512\"><circle r=\"9\"/></svg>'"), codex_images: data.join("none") };
        let a = run(&data, &req("claude", None), &bins, "2026-12-20T01:00:00Z").unwrap();
        assert!(a.name.ends_with(".svg"));
        // No SVG in the reply: a clear error, nothing kept.
        let bins = Bins { claude: fake(&data, "claude2", "cat >/dev/null; echo 'I cannot'"), ..bins };
        let e = run(&data, &req("claude", None), &bins, "2026-12-20T01:00:01Z").unwrap_err();
        assert!(e.to_string().contains("usable SVG"), "{e}");
        assert_eq!(attach::list(&data, "p1").len(), 1);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn refuses_bad_requests() {
        let data = tmp("bad");
        let mut r = req("dalle", None);
        assert!(run(&data, &r, &Bins::default(), "t").is_err());
        r.engine = "codex".into();
        r.prompt = "  ".into();
        assert!(run(&data, &r, &Bins::default(), "t").is_err());
        fs::remove_dir_all(data).unwrap();
    }
}
