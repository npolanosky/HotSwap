//! The `hotswap` agent skill: Hot Swap's conventions for agents (posting back, asking, review),
//! kept in `skills/hotswap/SKILL.md` and installed on request the way this machine shares
//! skills: the file in `~/.agents/skills/hotswap/`, linked from `~/.claude/skills` and
//! `~/.codex/skills`. Installing writes only those; an existing `hotswap` skill that isn't
//! this link is left alone.

use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The skills Hot Swap installs: the conventions for agents, and the two the Board's "Commit all"
/// and "Deploy" buttons (D41) send an agent to follow.
const SKILLS: [(&str, &str); 3] = [
    ("hotswap", include_str!("../../skills/hotswap/SKILL.md")),
    ("hotswap-commit-all", include_str!("../../skills/hotswap-commit-all/SKILL.md")),
    ("hotswap-deploy", include_str!("../../skills/hotswap-deploy/SKILL.md")),
];

fn source(name: &str) -> &'static str {
    SKILLS.iter().find(|(n, _)| *n == name).map_or("", |(_, t)| t)
}

/// A skill with the `hotswap` command's path filled in (the app binary, often not on PATH).
pub fn render_skill(name: &str, cli: &str) -> String {
    source(name).replace("{cli}", cli).replace("{template}", &template_path())
}

/// The conventions skill.
pub fn render(cli: &str) -> String {
    render_skill("hotswap", cli)
}

/// Write a button's skill into the data folder and return its path, so a run can follow it
/// whether or not the skill is installed for the agent. Deploy links to the commit skill copy
/// so the built-in agent can follow both files.
pub fn ensure_copy(name: &str, cli: &str) -> io::Result<String> {
    let path = crate::store::default_data_dir().join("skills").join(name).join("SKILL.md");
    let mut text = render_skill(name, cli);
    if name == "hotswap-deploy" {
        text = text.replace("{commit_skill}", &ensure_copy("hotswap-commit-all", cli)?);
    }
    if !fs::read_to_string(&path).is_ok_and(|t| t == text) {
        fs::create_dir_all(path.parent().expect("has a parent"))?;
        fs::write(&path, text)?;
    }
    Ok(path.display().to_string())
}

const TEMPLATE: &str = include_str!("../../docs/plan-template.md");

/// Hot Swap's plan format, for agents setting up a plan. The text is built into the app and
/// written to `plan-template.md` in the data folder (see `ensure_template`), so it's there
/// for a downloaded release as well as a checkout.
pub fn template_path() -> String {
    crate::store::default_data_dir().join("plan-template.md").display().to_string()
}

/// Write the plan format where `template_path` says, if it isn't already that text.
pub fn ensure_template() -> io::Result<()> {
    let path = PathBuf::from(template_path());
    if fs::read_to_string(&path).is_ok_and(|t| t == TEMPLATE) {
        return Ok(());
    }
    fs::create_dir_all(path.parent().expect("has a parent"))?;
    fs::write(path, TEMPLATE)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SkillStatus {
    /// Claude Code / Codex will find it.
    pub claude: bool,
    pub codex: bool,
    /// The installed text matches this build (same conventions, same command path).
    pub current: bool,
    /// The Commit all / Deploy skills are installed and current too (D41).
    pub extras: bool,
    pub path: PathBuf,
}

fn shared(home: &Path, name: &str) -> PathBuf {
    home.join(".agents/skills").join(name)
}

fn links(home: &Path, name: &str) -> [(PathBuf, bool); 2] {
    // Codex only when it's set up on this machine.
    [(home.join(".claude/skills").join(name), true), (home.join(".codex/skills").join(name), home.join(".codex").is_dir())]
}

fn ours(link: &Path, home: &Path, name: &str) -> bool {
    matches!((fs::canonicalize(link), fs::canonicalize(shared(home, name))), (Ok(a), Ok(b)) if a == b)
}

/// The conventions skill decides `claude` / `codex` / `current` (what prompts rely on); `extras`
/// says the button skills (Commit all, Deploy) are installed and current as well.
pub fn status(home: &Path, cli: &str) -> SkillStatus {
    let ok = |n: &str| fs::read_to_string(shared(home, n).join("SKILL.md")).is_ok_and(|t| t == render_skill(n, cli));
    let linked = |n: &str, pick: usize| ours(&links(home, n)[pick].0, home, n);
    SkillStatus {
        claude: linked("hotswap", 0),
        codex: linked("hotswap", 1),
        current: ok("hotswap"),
        extras: SKILLS.iter().skip(1).all(|(n, _)| ok(n) && linked(n, 0) && (linked(n, 1) || !links(home, n)[1].1)),
        path: shared(home, "hotswap").join("SKILL.md"),
    }
}

/// Install every skill (the file under `~/.agents/skills`, linked from each agent's folder). One
/// that exists and isn't ours is left alone; the others are still installed, and the error names it.
pub fn install(home: &Path, cli: &str) -> io::Result<SkillStatus> {
    ensure_template()?;
    let mut refused = None;
    for (name, _) in SKILLS {
        let dir = shared(home, name);
        fs::create_dir_all(&dir)?;
        fs::write(dir.join("SKILL.md"), render_skill(name, cli))?;
        for (link, wanted) in links(home, name) {
            if !wanted || ours(&link, home, name) {
                continue;
            }
            if link.symlink_metadata().is_ok() {
                refused.get_or_insert_with(|| io::Error::other(format!("{} already exists and isn't Hot Swap's: left as is", link.display())));
                continue;
            }
            fs::create_dir_all(link.parent().expect("has a parent"))?;
            // Relative, like the other shared skills here: ~/.claude/skills/x -> ../../.agents/skills/x
            #[cfg(unix)]
            std::os::unix::fs::symlink(Path::new("../../.agents/skills").join(name), &link)?;
            #[cfg(not(unix))]
            {
                fs::create_dir_all(&link)?;
                fs::write(link.join("SKILL.md"), render_skill(name, cli))?;
            }
        }
    }
    match refused {
        Some(e) => Err(e),
        None => Ok(status(home, cli)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_once_links_both_agents_and_leaves_others_alone() {
        let home = std::env::temp_dir().join("hotswap-tests-skill");
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join(".codex")).unwrap();
        assert!(!status(&home, "/x/hotswap").claude);
        let s = install(&home, "/x/hotswap").unwrap();
        assert!(s.claude && s.codex && s.current && s.extras);
        let text = fs::read_to_string(home.join(".claude/skills/hotswap/SKILL.md")).unwrap();
        assert!(text.contains("\n/x/hotswap log --tried") && !text.contains("{cli}") && text.starts_with("---\nname: hotswap"));
        assert!(text.contains("/x/hotswap chat read") && text.contains("/x/hotswap chat claim"));
        for skill in ["hotswap-commit-all", "hotswap-deploy"] {
            assert!(render_skill(skill, "/x/hotswap").contains("/x/hotswap chat read"));
        }
        // A new command path makes it stale until reinstalled; reinstalling is fine.
        assert!(!status(&home, "/y/hotswap").current);
        assert!(install(&home, "/y/hotswap").unwrap().current);
        // Someone else's `hotswap` skill isn't replaced.
        let other = std::env::temp_dir().join("hotswap-tests-skill-other");
        let _ = fs::remove_dir_all(&other);
        fs::create_dir_all(other.join(".claude/skills/hotswap")).unwrap();
        assert!(install(&other, "/x/hotswap").is_err());
        // …but the button skills are still installed beside it.
        assert!(other.join(".claude/skills/hotswap-deploy/SKILL.md").exists());
        // The button skills are installed and filled in too.
        let commit = fs::read_to_string(home.join(".claude/skills/hotswap-commit-all/SKILL.md")).unwrap();
        assert!(commit.starts_with("---\nname: hotswap-commit-all") && commit.contains("/y/hotswap log") && !commit.contains("{cli}"));
        assert!(fs::read_to_string(home.join(".agents/skills/hotswap-deploy/SKILL.md")).unwrap().starts_with("---\nname: hotswap-deploy"));
    }
}
