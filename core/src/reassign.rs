//! Manual takeover of a single console task. Never infer permission to close a
//! pane from a window name or from a missing provider session.
use crate::{
    chat, sessions,
    start::{Agent, Run},
    term, QueueRef, Store,
};
use std::{path::Path, process::Command};

#[derive(Clone, serde::Deserialize)]
pub struct Reassign {
    pub session: Option<String>,
    pub identity: Option<String>,
    pub note: String,
    /// D80: switched by Hot Swap after a usage limit, not by the owner.
    #[serde(default)]
    pub auto: bool,
}

impl Reassign {
    pub fn prompt(&self, old: &Run, prompt: &str) -> String {
        if self.auto {
            return format!("{prompt}\n\nTaking over from {}: work in progress from another agent, which stopped at its usage limit. Inspect the working tree and project history, preserve its edits and continue unfinished work.\nNote: {}", old.agent.key(), self.note.trim());
        }
        format!("{prompt}\n\nTaking over from {}. Inspect the working tree and project history, preserve existing edits and continue unfinished work.\nOwner's reassignment note: {}", old.agent.key(), self.note.trim())
    }

    pub fn prepare(
        &self,
        root: &Path,
        project: &str,
        old: &Run,
        agent: Agent,
        model: Option<String>,
        host: Option<&str>,
    ) -> Result<Option<String>, String> {
        let harness = agent.harness();
        if harness != "ollama" && !crate::start::has_program(harness) {
            return Err(format!("Install {harness} before reassigning"));
        }
        let model = if agent == Agent::Ollama {
            let home = std::env::var_os("HOME").unwrap_or_default();
            let models = crate::models::ollama(Path::new(&home), host);
            Some(
                models
                    .into_iter()
                    .find(|m| model.as_ref().is_none_or(|id| id == &m.id))
                    .ok_or("Requested Ollama model unavailable")?
                    .id,
            )
        } else {
            model
        };
        if let Some(sid) = &self.session {
            let valid = sessions::list(root, 0).into_iter().any(|s| {
                s.session_id == *sid
                    && s.pane
                        .as_ref()
                        .is_some_and(|p| Some(&p.id) == old.pane.as_ref())
                    && (s.project.as_deref() == Some(project)
                        || s.working_in.as_deref() == Some(project))
                    && (old.agent == Agent::Ollama || s.agent == old.agent.key())
            });
            if !valid {
                return Err("Agent changed. Refresh before reassigning".into());
            }
        }
        Ok(model)
    }

    // Caller holds the console lock from revalidation through recording the new run.
    pub fn stop(&self, store: &Store, task: &QueueRef) -> Result<(), String> {
        let old = task.run.as_ref().ok_or("No run")?;
        let pane = old
            .pane
            .as_deref()
            .ok_or("Cannot safely replace a background run")?;
        if task.squad.is_some()
            || store
                .state
                .also
                .iter()
                .any(|a| a.run.as_ref().is_some_and(|r| r.pane == old.pane))
        {
            return Err("Cannot replace a squad or shared pane".into());
        }
        match (&self.session, &self.identity) {
            (Some(sid), Some(identity)) => {
                term::close_pane(pane, identity).map_err(|e| e.to_string())?;
                let nick = chat::nick(old.agent.harness(), Some(sid));
                chat::event(
                    store.dir(),
                    &task.project_id,
                    &nick,
                    "Pane closed for reassignment",
                    true,
                );
            }
            (None, None) => {
                let out = Command::new("tmux")
                    .args(["list-panes", "-a", "-F", "#{pane_id}"])
                    .output()
                    .map_err(|e| e.to_string())?;
                if !out.status.success()
                    || String::from_utf8_lossy(&out.stdout)
                        .lines()
                        .any(|id| id == pane)
                {
                    return Err(
                        "Cannot verify the old pane has ended. Check the terminal before retrying"
                            .into(),
                    );
                }
            }
            _ => return Err("Missing agent or pane identity".into()),
        }
        Ok(())
    }
}

pub fn continue_review(old: &Run, mut new: Run) -> Run {
    new.scheduled = old.scheduled;
    new.base.clone_from(&old.base);
    new.dirty_at_start.clone_from(&old.dirty_at_start);
    new
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task() -> QueueRef {
        serde_json::from_value(serde_json::json!({
            "project_id": "project", "label": "task",
            "run": {"agent":"claude", "mode":"default", "pane":"%1", "target":"work:1",
                "started_at":"before", "sent_back_at":"later", "base":"original",
                "dirty_at_start":["unrelated"]}
        }))
        .unwrap()
    }

    #[test]
    fn takeover_keeps_original_diff_and_starts_a_fresh_round() {
        let old = task().run.unwrap();
        let change = Reassign {
            session: None,
            identity: None,
            note: "check tests".into(),
            auto: false,
        };
        let prompt = change.prompt(&old, "original task");
        assert!(prompt.starts_with("original task"));
        assert!(prompt.contains("check tests"));
        let new = Run {
            agent: Agent::Codex,
            pane: Some("%2".into()),
            started_at: "now".into(),
            sent_back_at: None,
            base: Some("later".into()),
            dirty_at_start: vec![],
            ..old.clone()
        };
        let run = continue_review(&old, new);
        assert_eq!(run.base, old.base);
        assert_eq!(run.dirty_at_start, old.dirty_at_start);
        assert_eq!(run.started_at, "now");
        assert_eq!(run.sent_back_at, None);
        assert_eq!(run.pane.as_deref(), Some("%2"));
        assert_eq!(run.agent, Agent::Codex);
    }

    #[test]
    fn automatic_switch_says_it_is_progress_from_another_agent() {
        let old = task().run.unwrap();
        let change = Reassign { session: None, identity: None, note: "claude hit its limit".into(), auto: true };
        let p = change.prompt(&old, "original task");
        assert!(p.contains("work in progress from another agent") && p.contains("claude hit its limit"));
        assert!(!p.contains("Owner's"));
    }

    #[test]
    fn refuses_shared_panes_background_runs_and_partial_confirmation() {
        let mut store =
            Store::open(&std::env::temp_dir().join(format!("d95-{}", std::process::id()))).unwrap();
        let mut task = task();
        let change = Reassign {
            session: Some("session".into()),
            identity: None,
            note: String::new(),
            auto: false,
        };
        store.state.also.push(task.clone());
        assert!(change.stop(&store, &task).unwrap_err().contains("shared"));
        store.state.also.clear();
        assert!(change.stop(&store, &task).unwrap_err().contains("identity"));
        task.run.as_mut().unwrap().pane = None;
        assert!(change
            .stop(&store, &task)
            .unwrap_err()
            .contains("background"));
    }
}
