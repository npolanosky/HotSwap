//! Attachments on cards (G10): files and images kept as references and assets for a project.
//! Bytes live under Hot Swap's data dir (`attachments/<project>/<id>-<name>`), never in the repo;
//! an append-only `attachments.jsonl` indexes them (the last line for an id wins, a `removed`
//! line takes one back). A card is an item key (`plan/PLAN.md#G10`); no item = the whole project.
//! Agents get the absolute paths in their prompt (`prompt_block`), so they can open the files.

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const FILE: &str = "attachments.jsonl";
const DIR: &str = "attachments";
pub const MAX_BYTES: u64 = 40 * 1024 * 1024;
/// Largest image sent inline as a preview; bigger ones show a type badge instead.
const MAX_IMAGE_PREVIEW: u64 = 6 * 1024 * 1024;
const TEXT_PREVIEW: usize = 600;
/// Largest text file the viewer reads whole (D136); longer ones show their first part.
const MAX_TEXT_READ: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attachment {
    pub id: String,
    pub at: String,
    pub project_id: String,
    /// The card it belongs to (`plan/PLAN.md#G10`); none = the project as a whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item: Option<String>,
    /// File name as shown (sanitised: no folders).
    pub name: String,
    pub size: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub removed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Preview {
    /// `image` (data = a data URL), `text` (data = the first lines) or `none`.
    pub kind: &'static str,
    pub data: String,
}

/// A file name that is safe on disk and in a path handed to an agent: no folders, no control
/// characters, no leading dots, at most 120 bytes (keeping the extension).
pub fn clean_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let mut s: String = base.chars().map(|c| if c.is_control() || c == '"' || c == '\'' || c == '`' { '_' } else { c }).collect();
    s = s.trim().trim_start_matches('.').to_string();
    if s.len() > 120 {
        let ext = s.rsplit_once('.').map(|(_, e)| e).filter(|e| e.len() <= 12).unwrap_or("");
        let keep: String = s.chars().take(100).collect();
        s = if ext.is_empty() { keep } else { format!("{keep}.{ext}") };
    }
    if s.is_empty() { "file".into() } else { s }
}

/// Undo the page's `encodeURIComponent` (the upload's name and card travel in headers).
pub fn url_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn ext_of(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

pub(crate) fn image_mime(name: &str) -> Option<&'static str> {
    match ext_of(name).as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

fn append(data: &Path, a: &Attachment) -> io::Result<()> {
    fs::create_dir_all(data)?;
    let line = serde_json::to_string(a).map_err(io::Error::other)?;
    let mut f = OpenOptions::new().create(true).append(true).open(data.join(FILE))?;
    writeln!(f, "{line}")
}

fn all(data: &Path) -> Vec<Attachment> {
    let Ok(text) = fs::read_to_string(data.join(FILE)) else { return Vec::new() };
    let mut out: Vec<Attachment> = Vec::new();
    for a in text.lines().filter_map(|l| serde_json::from_str::<Attachment>(l).ok()) {
        out.retain(|o| o.id != a.id);
        if !a.removed {
            out.push(a);
        }
    }
    out
}

/// A project's attachments, oldest first.
pub fn list(data: &Path, project_id: &str) -> Vec<Attachment> {
    all(data).into_iter().filter(|a| a.project_id == project_id).collect()
}

/// Where an attachment's bytes are.
pub fn path_of(data: &Path, a: &Attachment) -> PathBuf {
    data.join(DIR).join(&a.project_id).join(format!("{}-{}", a.id, a.name))
}

fn find(data: &Path, id: &str) -> io::Result<Attachment> {
    all(data).into_iter().find(|a| a.id == id).ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no such attachment"))
}

/// Keep `bytes` as `name` on a card (or the project when `item` is none).
pub fn add(data: &Path, project_id: &str, item: Option<&str>, name: &str, bytes: &[u8], at: &str) -> io::Result<Attachment> {
    if bytes.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "the file is empty"));
    }
    if bytes.len() as u64 > MAX_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "the file is over 40 MB"));
    }
    let a = Attachment {
        id: uuid::Uuid::new_v4().simple().to_string()[..10].to_string(),
        at: at.into(),
        project_id: project_id.into(),
        item: item.filter(|i| !i.is_empty()).map(String::from),
        name: clean_name(name),
        size: bytes.len() as u64,
        removed: false,
    };
    let path = path_of(data, &a);
    fs::create_dir_all(path.parent().unwrap_or(data))?;
    fs::write(&path, bytes)?;
    append(data, &a)?;
    Ok(a)
}

/// Copy a file from this machine (the host's, for the server) onto a card.
pub fn add_from_path(data: &Path, project_id: &str, item: Option<&str>, path: &str, at: &str) -> io::Result<Attachment> {
    let want = crate::store::clean_path_input(path);
    let p = match want.strip_prefix("~/") {
        Some(rest) => PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(rest),
        None => PathBuf::from(&want),
    };
    let p = fs::canonicalize(&p)?;
    let meta = fs::metadata(&p)?;
    if !meta.is_file() {
        return Err(io::Error::other(format!("{} isn't a file", p.display())));
    }
    if meta.len() > MAX_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "the file is over 40 MB"));
    }
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    add(data, project_id, item, &name, &fs::read(&p)?, at)
}

pub fn remove(data: &Path, id: &str, at: &str) -> io::Result<()> {
    let a = find(data, id)?;
    let _ = fs::remove_file(path_of(data, &a));
    append(data, &Attachment { removed: true, at: at.into(), ..a })
}

/// A card took a new id (it changed phase): its attachments follow it.
pub fn rename_item(data: &Path, project_id: &str, from: &str, to: &str, at: &str) -> io::Result<()> {
    for a in all(data).into_iter().filter(|a| a.project_id == project_id && a.item.as_deref() == Some(from)) {
        append(data, &Attachment { item: Some(to.into()), at: at.into(), ..a })?;
    }
    Ok(())
}

/// Move an attachment to another card (or the project: `item` none).
pub fn move_to(data: &Path, id: &str, item: Option<&str>, at: &str) -> io::Result<Attachment> {
    let a = find(data, id)?;
    let a = Attachment { item: item.filter(|i| !i.is_empty()).map(String::from), at: at.into(), ..a };
    append(data, &a)?;
    Ok(a)
}

pub(crate) fn b64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// The minimal thumbnail: an image as a data URL (the page scales it), a text file's first lines,
/// else nothing (the page shows a type badge).
pub fn preview(data: &Path, id: &str) -> io::Result<Preview> {
    let a = find(data, id)?;
    let path = path_of(data, &a);
    if let Some(mime) = image_mime(&a.name) {
        if a.size > MAX_IMAGE_PREVIEW {
            return Ok(Preview { kind: "none", data: String::new() });
        }
        return Ok(Preview { kind: "image", data: format!("data:{mime};base64,{}", b64(&fs::read(&path)?)) });
    }
    use std::io::Read;
    let mut head = Vec::new();
    fs::File::open(&path)?.take(4096).read_to_end(&mut head)?;
    if head.contains(&0) {
        return Ok(Preview { kind: "none", data: String::new() });
    }
    // A cut multibyte character at the end is fine; anything else invalid means binary.
    let text = match std::str::from_utf8(&head) {
        Ok(t) => t.to_string(),
        Err(e) if e.error_len().is_none() => String::from_utf8_lossy(&head[..e.valid_up_to()]).into_owned(),
        Err(_) => return Ok(Preview { kind: "none", data: String::new() }),
    };
    Ok(Preview { kind: "text", data: text.chars().take(TEXT_PREVIEW).collect() })
}

/// The whole text of a file for the viewer (D136): kind `text`, or `text_cut` when it is longer
/// than the read cap (then `data` is the first part). Binary files give kind `none`.
pub fn read_text(data: &Path, id: &str) -> io::Result<Preview> {
    use std::io::Read;
    let a = find(data, id)?;
    let f = fs::File::open(path_of(data, &a))?;
    let mut head = Vec::new();
    f.take(MAX_TEXT_READ + 1).read_to_end(&mut head)?;
    let cut = head.len() as u64 > MAX_TEXT_READ;
    if cut { head.truncate(MAX_TEXT_READ as usize); }
    if head.contains(&0) {
        return Ok(Preview { kind: "none", data: String::new() });
    }
    // Cut at the cap, a multibyte character may be split: keep the valid part only.
    let text = match std::str::from_utf8(&head) {
        Ok(t) => t.to_string(),
        Err(e) if cut && e.error_len().is_none() => String::from_utf8_lossy(&head[..e.valid_up_to()]).into_owned(),
        Err(_) => return Ok(Preview { kind: "none", data: String::new() }),
    };
    Ok(Preview { kind: if cut { "text_cut" } else { "text" }, data: text })
}

/// The raw bytes, for opening or saving the file from the page.
pub fn read_bytes(data: &Path, id: &str) -> io::Result<(Attachment, Vec<u8>)> {
    let a = find(data, id)?;
    let bytes = fs::read(path_of(data, &a))?;
    Ok((a, bytes))
}

/// For an agent's prompt: the files on this card and on the project, with absolute paths. Empty
/// if there are none.
pub fn prompt_block(data: &Path, project_id: &str, item: Option<&str>) -> String {
    let list = list(data, project_id);
    let line = |a: &Attachment| format!("- {} ({}): {}", a.name, human(a.size), path_of(data, a).display());
    let mine: Vec<String> = list.iter().filter(|a| item.is_some() && a.item.as_deref() == item).map(line).collect();
    let general: Vec<String> = list.iter().filter(|a| a.item.is_none()).map(line).collect();
    let mut out = String::new();
    if !mine.is_empty() {
        out.push_str(&format!("Files attached to this card (references and assets from the user; read them, don't edit or move them):\n{}", mine.join("\n")));
    }
    if !general.is_empty() {
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&format!("Files attached to the project (same rules):\n{}", general.join("\n")));
    }
    out
}

pub fn human(n: u64) -> String {
    match n {
        0..=1023 => format!("{n} B"),
        1024..=1048575 => format!("{:.1} KB", n as f64 / 1024.0),
        _ => format!("{:.1} MB", n as f64 / 1048576.0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hs-attach-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("../../etc/pass wd.png"), "pass wd.png");
        assert_eq!(clean_name("C:\\x\\.hidden"), "hidden");
        assert_eq!(clean_name("a\"b`c.txt"), "a_b_c.txt");
        assert_eq!(clean_name(""), "file");
        assert!(clean_name(&format!("{}.png", "x".repeat(300))).ends_with(".png"));
    }

    #[test]
    fn add_list_move_remove() {
        let d = tmp("flow");
        let a = add(&d, "p", Some("plan/PLAN.md#G10"), "ref.txt", b"hello\nworld", "t1").unwrap();
        add(&d, "p", None, "logo.png", b"\x89PNG....", "t2").unwrap();
        add(&d, "q", None, "other.txt", b"x", "t3").unwrap();
        assert_eq!(list(&d, "p").len(), 2);
        assert!(path_of(&d, &a).is_file());
        let p = prompt_block(&d, "p", Some("plan/PLAN.md#G10"));
        assert!(p.contains("ref.txt") && p.contains("logo.png") && p.contains(&path_of(&d, &a).display().to_string()));
        assert!(!prompt_block(&d, "p", Some("plan/PLAN.md#G1")).contains("ref.txt"));
        let m = move_to(&d, &a.id, None, "t4").unwrap();
        assert_eq!(m.item, None);
        rename_item(&d, "p", "plan/PLAN.md#X", "plan/PLAN.md#Y", "t5").unwrap();
        remove(&d, &a.id, "t6").unwrap();
        assert!(!path_of(&d, &a).exists());
        assert_eq!(list(&d, "p").len(), 1);
        assert!(remove(&d, &a.id, "t7").is_err());
    }

    #[test]
    fn rename_item_moves_its_files() {
        let d = tmp("ren");
        let a = add(&d, "p", Some("s#A1"), "a.txt", b"x", "t").unwrap();
        rename_item(&d, "p", "s#A1", "s#B1", "t2").unwrap();
        assert_eq!(list(&d, "p")[0].item.as_deref(), Some("s#B1"));
        assert!(path_of(&d, &a).is_file());
    }

    #[test]
    fn previews() {
        let d = tmp("prev");
        let img = add(&d, "p", None, "x.png", b"abc", "t").unwrap();
        let pv = preview(&d, &img.id).unwrap();
        assert_eq!((pv.kind, pv.data.as_str()), ("image", "data:image/png;base64,YWJj"));
        let txt = add(&d, "p", None, "n.md", "héllo".as_bytes(), "t").unwrap();
        assert_eq!(preview(&d, &txt.id).unwrap(), Preview { kind: "text", data: "héllo".into() });
        let bin = add(&d, "p", None, "b.bin", &[1, 0, 2], "t").unwrap();
        assert_eq!(preview(&d, &bin.id).unwrap().kind, "none");
    }

    #[test]
    fn reads_whole_text_and_refuses_binary() {
        let d = tmp("full");
        let md = "# T\n\n".repeat(2000); // ~12 kB: past the 600-char thumbnail
        let f = add(&d, "p", None, "n.md", md.as_bytes(), "t").unwrap();
        assert_eq!(read_text(&d, &f.id).unwrap(), Preview { kind: "text", data: md });
        let bin = add(&d, "p", None, "b.bin", &[1, 0, 2], "t").unwrap();
        assert_eq!(read_text(&d, &bin.id).unwrap().kind, "none");
    }

    #[test]
    fn decodes_headers() {
        assert_eq!(url_decode("plan%2FPLAN.md%23G10"), "plan/PLAN.md#G10");
        assert_eq!(url_decode("h%C3%A9llo%20x%"), "héllo x%");
        assert_eq!(url_decode("100%zz"), "100%zz");
    }

    #[test]
    fn base64_pads() {
        assert_eq!(b64(b""), "");
        assert_eq!(b64(b"a"), "YQ==");
        assert_eq!(b64(b"ab"), "YWI=");
    }

    #[test]
    fn rejects_empty_and_folders() {
        let d = tmp("bad");
        assert!(add(&d, "p", None, "e", b"", "t").is_err());
        assert!(add_from_path(&d, "p", None, d.to_str().unwrap(), "t").is_err());
        let f = d.join("src.txt");
        fs::write(&f, "hi").unwrap();
        assert_eq!(add_from_path(&d, "p", None, f.to_str().unwrap(), "t").unwrap().name, "src.txt");
    }
}
