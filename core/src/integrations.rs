//! Hooking Hot Swap into Claude Code: the usage-meter status line and the message hook.
//!
//! Both are small Python scripts built into the app. They're written to `<data>/tools/` and
//! wired into `~/.claude/settings.json` only when the user asks (Settings › General), so a
//! downloaded release needs no checkout. The settings file is edited as JSON, key order kept,
//! other entries untouched, with a one-time backup next to it.

use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const STATUSLINE: &str = include_str!("../../tools/statusline.py");
const HOOK: &str = include_str!("../../tools/inbox_hook.py");
/// StopFailure: a turn cut off by the usage limit, for the limit guard (D50).
const HOOK_EVENTS: [&str; 4] = ["PostToolUse", "Stop", "UserPromptSubmit", "StopFailure"];

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Integrations {
    /// `ours`, `other` (the user has their own status line) or `none`.
    pub statusline: String,
    /// The command of someone else's status line, so it can be shown.
    pub statusline_other: Option<String>,
    /// The inbox hook is in the settings.
    pub hook: bool,
    pub settings: PathBuf,
}

fn settings_path(home: &Path) -> PathBuf {
    home.join(".claude").join("settings.json")
}

fn read_settings(home: &Path) -> io::Result<Value> {
    match fs::read_to_string(settings_path(home)) {
        Ok(t) if t.trim().is_empty() => Ok(json!({})),
        Ok(t) => serde_json::from_str(&t).map_err(|e| io::Error::other(format!("~/.claude/settings.json isn't valid JSON ({e}); left alone"))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e),
    }
}

fn write_settings(home: &Path, v: &Value) -> io::Result<()> {
    let path = settings_path(home);
    fs::create_dir_all(path.parent().expect("has a parent"))?;
    let backup = path.with_file_name("settings.json.hotswap-bak");
    if path.exists() && !backup.exists() {
        fs::copy(&path, &backup)?;
    }
    let tmp = path.with_file_name("settings.json.hotswap-tmp");
    fs::write(&tmp, serde_json::to_string_pretty(v).map_err(io::Error::other)? + "\n")?;
    fs::rename(tmp, path)
}

fn script(data: &Path, name: &str, text: &str) -> io::Result<PathBuf> {
    let dir = data.join("tools");
    fs::create_dir_all(&dir)?;
    let path = dir.join(name);
    if fs::read_to_string(&path).map_or(true, |t| t != text) {
        fs::write(&path, text)?;
    }
    Ok(path)
}

/// `python3 -I '<path>'`, quoted for a path with spaces (macOS's data folder has one).
fn command(path: &Path) -> String {
    format!("python3 -I '{}'", path.display().to_string().replace('\'', "'\\''"))
}

pub fn status(home: &Path) -> Integrations {
    let v = read_settings(home).unwrap_or_else(|_| json!({}));
    let line = v["statusLine"]["command"].as_str().map(str::to_string);
    let (statusline, other) = match &line {
        // Ours: `…/tools/statusline.py`, whether from a checkout or the data folder.
        Some(c) if c.contains("tools/statusline.py") => ("ours", None),
        Some(c) => ("other", Some(c.clone())),
        None => ("none", None),
    };
    let hook = HOOK_EVENTS.iter().any(|e| v["hooks"][e].to_string().contains("inbox_hook.py"));
    Integrations { statusline: statusline.into(), statusline_other: other, hook, settings: settings_path(home) }
}

/// Set up the usage meters: the script in the data folder and `statusLine` in the settings.
/// Refuses to replace a status line that isn't Hot Swap's.
pub fn install_statusline(home: &Path, data: &Path) -> io::Result<Integrations> {
    let st = status(home);
    if st.statusline == "other" {
        return Err(io::Error::other(format!("you already have a status line ({}): left as is", st.statusline_other.unwrap_or_default())));
    }
    let path = script(data, "statusline.py", STATUSLINE)?;
    let mut v = read_settings(home)?;
    v["statusLine"] = json!({ "type": "command", "command": command(&path) });
    write_settings(home, &v)?;
    Ok(status(home))
}

/// Set up message delivery to busy sessions: the script and a hook on three events. Hooks
/// already there are kept.
pub fn install_hook(home: &Path, data: &Path) -> io::Result<Integrations> {
    let path = script(data, "inbox_hook.py", HOOK)?;
    let mut v = read_settings(home)?;
    if !v["hooks"].is_object() {
        v["hooks"] = json!({});
    }
    let missing: Vec<&str> = HOOK_EVENTS.iter().copied().filter(|e| !v["hooks"][e].to_string().contains("inbox_hook.py")).collect();
    if missing.is_empty() {
        return Ok(status(home)); // the settings file isn't rewritten for nothing
    }
    for event in missing {
        let entry = json!({ "hooks": [{ "type": "command", "command": command(&path) }] });
        match v["hooks"][event].as_array_mut() {
            Some(list) => list.push(entry),
            None => v["hooks"][event] = json!([entry]),
        }
    }
    write_settings(home, &v)?;
    Ok(status(home))
}

/// At startup: if the hook is set up, bring its script up to date and add events a newer Hot
/// Swap hooks (StopFailure for the limit guard). Nothing is set up that the user hadn't, and
/// only a hook that runs this data folder's script is touched (a test server on another data
/// folder leaves the settings alone).
pub fn refresh_hook(home: &Path, data: &Path) -> io::Result<()> {
    let ours = command(&data.join("tools").join("inbox_hook.py"));
    let v = read_settings(home)?;
    if HOOK_EVENTS.iter().any(|e| v["hooks"][e].to_string().contains(&serde_json::to_string(&ours).unwrap_or_default().trim_matches('"').to_string())) {
        install_hook(home, data)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hs-integ-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn installs_both_keeping_other_settings_and_backing_up() {
        let (home, data) = (tmp("a"), tmp("a-data"));
        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::write(home.join(".claude/settings.json"), r#"{"zeta":1,"theme":"dark","hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo hi"}]}]}}"#).unwrap();
        assert_eq!(status(&home).statusline, "none");
        let s = install_statusline(&home, &data).unwrap();
        assert_eq!(s.statusline, "ours");
        let s = install_hook(&home, &data).unwrap();
        assert!(s.hook);
        let text = fs::read_to_string(home.join(".claude/settings.json")).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().len(), 2, "their hook stays, ours is added");
        assert!(text.find("zeta").unwrap() < text.find("theme").unwrap(), "key order kept");
        assert!(home.join(".claude/settings.json.hotswap-bak").exists());
        assert!(data.join("tools/statusline.py").exists() && data.join("tools/inbox_hook.py").exists());
        // Again: nothing doubles.
        install_hook(&home, &data).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(home.join(".claude/settings.json")).unwrap()).unwrap();
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().len(), 2);
        // An older install without StopFailure gets it on refresh; no hook, no change.
        let mut v = v;
        v["hooks"].as_object_mut().unwrap().remove("StopFailure");
        fs::write(home.join(".claude/settings.json"), v.to_string()).unwrap();
        refresh_hook(&home, &data).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(home.join(".claude/settings.json")).unwrap()).unwrap();
        assert!(v["hooks"]["StopFailure"].to_string().contains("inbox_hook.py"));
        let bare = tmp("a-bare");
        refresh_hook(&bare, &data).unwrap();
        assert!(!bare.join(".claude/settings.json").exists());
        let before = fs::read_to_string(home.join(".claude/settings.json")).unwrap();
        refresh_hook(&home, &tmp("a-other-data")).unwrap();
        assert_eq!(fs::read_to_string(home.join(".claude/settings.json")).unwrap(), before, "another data folder's hook");
    }

    #[test]
    fn leaves_someone_elses_status_line_and_bad_json_alone() {
        let (home, data) = (tmp("b"), tmp("b-data"));
        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::write(home.join(".claude/settings.json"), r#"{"statusLine":{"type":"command","command":"my-line"}}"#).unwrap();
        assert_eq!(status(&home).statusline, "other");
        assert!(install_statusline(&home, &data).is_err());
        fs::write(home.join(".claude/settings.json"), "{ not json").unwrap();
        assert!(install_hook(&home, &data).is_err());
        assert_eq!(fs::read_to_string(home.join(".claude/settings.json")).unwrap(), "{ not json");
    }
}
