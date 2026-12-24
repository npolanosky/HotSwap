//! J16: Codex opens on "Trust this folder?" in a folder it hasn't seen, before it reads the
//! prompt, so a run in a new project sat there with no session for the board to show. Trust lets
//! a folder's own `.codex` settings (config, hooks, exec policies) run code; where there are none
//! it grants nothing, so Start answers for that one launch. Anything else keeps Codex's question.
use std::io;
use std::path::{Path, PathBuf};

/// The `-c` arguments for a Codex run in `dir`. Never saved to Codex's config.
pub fn launch_args(dir: &Path) -> Vec<String> {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let config = crate::mcp::codex_config(&home);
    args_with(dir, &config).unwrap_or_default()
}

fn args_with(dir: &Path, config: &Path) -> Option<Vec<String>> {
    let dir = dir.canonicalize().ok()?;
    let text = match std::fs::read_to_string(config) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
        text => text.ok()?,
    };
    let saved: toml_edit::DocumentMut = text.parse().ok()?;
    let level = |d: &Path| saved.get("projects")?.get(d.to_str()?)?.get("trust_level")?.as_str();
    // Your own answer stands, for this folder or one above it.
    if level(&dir).is_some() || dir.ancestors().any(|d| level(d) == Some("untrusted")) {
        return None;
    }
    let own = config.parent().and_then(|d| d.canonicalize().ok());
    for d in dir.ancestors() {
        // A linked worktree also takes settings from its main checkout.
        if d.join(".git").is_file() {
            return None;
        }
        let settings = d.join(".codex");
        if own.is_some() && settings.canonicalize().ok() == own {
            continue; // Codex's own home, not a project's
        }
        // Codex's sandbox leaves an empty `.codex` behind.
        match std::fs::read_dir(&settings) {
            Ok(mut entries) => if entries.next().is_some() { return None },
            Err(e) if e.kind() == io::ErrorKind::NotFound && !settings.is_symlink() => {}
            Err(_) => return None,
        }
    }
    // An inline table: Codex splits a `-c` key on its dots, quoted or not.
    let mut entry = toml_edit::InlineTable::new();
    entry.insert("trust_level", "trusted".into());
    let mut projects = toml_edit::InlineTable::new();
    projects.insert(dir.to_str()?, entry.into());
    Some(vec!["-c".into(), format!("projects={projects}")])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn trusts_only_a_folder_without_codex_settings_or_a_saved_answer() {
        let base = std::env::temp_dir().join(format!("hs-trust-{}", uuid::Uuid::new_v4()));
        let dir = base.join("shop admin/new.app");
        fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let config = base.join(".codex/config.toml");
        let args = || args_with(&dir, &config);

        let got = args().unwrap();
        let parsed: toml_edit::DocumentMut = got[1].parse().unwrap();
        assert_eq!(got[0], "-c");
        assert_eq!(parsed["projects"][dir.to_str().unwrap()]["trust_level"].as_str(), Some("trusted"));

        // Codex's own home above the project isn't project settings.
        fs::create_dir(base.join(".codex")).unwrap();
        fs::write(&config, "model = \"m\"\n").unwrap();
        assert!(args().is_some());

        for (path, level) in [(dir.as_path(), "trusted"), (dir.as_path(), "untrusted"), (dir.parent().unwrap(), "untrusted")] {
            fs::write(&config, format!("[projects.{:?}]\ntrust_level = \"{level}\"\n", path.to_str().unwrap())).unwrap();
            assert!(args().is_none(), "{path:?} {level}");
        }
        fs::write(&config, "not toml [").unwrap();
        assert!(args().is_none());
        fs::write(&config, "").unwrap();

        for at in [dir.as_path(), dir.parent().unwrap()] {
            fs::create_dir(at.join(".codex")).unwrap();
            assert!(args().is_some(), "an empty .codex has nothing to run");
            fs::write(at.join(".codex/hooks.json"), "{}").unwrap();
            assert!(args().is_none());
            fs::remove_dir_all(at.join(".codex")).unwrap();
        }
        fs::write(dir.join(".git"), "gitdir: /elsewhere").unwrap();
        assert!(args().is_none());
        fs::remove_dir_all(base).unwrap();
    }
}
