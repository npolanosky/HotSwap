//! Nonblocking owner actions live outside the plan, queue and questions.
//! Use a separate snapshot in the coordination directory writable by squad workers.
use crate::{chat, records::Records};
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Todo {
    pub id: String,
    pub title: String,
    pub phase: Option<String>,
    pub item: Option<String>,
    pub done: bool,
}

pub fn read(data: &Path, project: &str) -> io::Result<Vec<Todo>> {
    let path = chat::path(data, project)?.with_extension("owner.json");
    match fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e),
    }
}

fn update<T>(
    data: &Path,
    project: &str,
    edit: impl FnOnce(&mut Vec<Todo>) -> io::Result<T>,
) -> io::Result<T> {
    let path = chat::path(data, project)?.with_extension("owner.json");
    chat::locked_update(&path, || read(data, project), edit)
}

/// Follow the linked card across moves. Keep its saved heading if the card disappears.
pub fn resolve(todos: &mut [Todo], records: &Records) {
    for todo in todos {
        if let Some((source, id)) = todo.item.as_deref().and_then(|k| k.rsplit_once('#')) {
            if let Some(card) = records
                .items
                .iter()
                .chain(&records.archived_items)
                .find(|i| i.id == id && i.source == source)
            {
                todo.phase = card.phase.clone();
            }
        }
    }
}

pub fn delete_phase(
    data: &Path,
    project: &str,
    records: &Records,
    source: &str,
    phase: &str,
    expected: &[String],
    keep: bool,
    prepare: impl FnOnce(bool) -> Result<crate::records::PhaseDeletion, crate::records::WriteError>,
) -> io::Result<Option<String>> {
    let shared_name = records.phases.iter().chain(&records.archived)
        .any(|p| p.name == phase && p.source != source);
    let mut applied = None;
    let result = update(data, project, |todos| {
        let belongs = |t: &Todo| {
            if let Some(card) = t.item.as_deref().and_then(|key| {
                let (src, id) = key.rsplit_once('#')?;
                records.items.iter().chain(&records.archived_items).find(|i| i.source == src && i.id == id)
            }) {
                return card.source == source && card.phase.as_deref() == Some(phase);
            }
            !shared_name && t.phase.as_deref() == Some(phase)
        };
        let mut actual: Vec<_> = todos.iter().filter(|t| belongs(t)).map(|t| t.id.clone()).collect();
        let mut expected = expected.to_vec();
        actual.sort();
        expected.sort();
        if actual != expected {
            return Err(io::Error::other("Owner to-dos changed. Reopen Delete phase and try again"));
        }
        let edit = prepare(!actual.is_empty()).map_err(|e| io::Error::other(e.to_string()))?;
        if keep {
            for t in todos.iter_mut().filter(|t| belongs(t)) {
                t.phase.clone_from(&edit.destination);
            }
        } else {
            todos.retain(|t| !belongs(t));
        }
        edit.apply().map_err(|e| io::Error::other(e.to_string()))?;
        let destination = edit.destination.clone();
        applied = Some(edit);
        Ok(destination)
    });
    match (result, applied) {
        (Err(e), Some(edit)) => {
            edit.undo().map_err(|undo| io::Error::other(format!("Owner to-dos could not be saved ({e}) and the plan edit could not be undone ({undo})")))?;
            Err(e)
        }
        (result, _) => result,
    }
}

pub fn rename_phase(data: &Path, project: &str, old: &str, new: &str) -> io::Result<()> {
    if !read(data, project)?
        .iter()
        .any(|t| t.phase.as_deref() == Some(old))
    {
        return Ok(());
    }
    update(data, project, |todos| {
        for t in todos.iter_mut().filter(|t| t.phase.as_deref() == Some(old)) {
            t.phase = Some(new.into());
        }
        Ok(())
    })
}

pub fn set_done(data: &Path, project: &str, id: &str, done: bool) -> io::Result<()> {
    update(data, project, |todos| {
        let todo = todos
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| io::Error::other("unknown owner task"))?;
        todo.done = done;
        Ok(())
    })
}

/// Edit a to-do's text (same limits as `todo add`).
pub fn set_title(data: &Path, project: &str, id: &str, title: &str) -> io::Result<()> {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() || title.len() > 1024 || title.chars().any(char::is_control) {
        return Err(io::Error::other("use 1–1024 bytes of plain text"));
    }
    update(data, project, |todos| {
        todos
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| io::Error::other("unknown owner task"))?
            .title = title;
        Ok(())
    })
}

pub fn remove(data: &Path, project: &str, id: &str) -> io::Result<()> {
    update(data, project, |todos| {
        let before = todos.len();
        todos.retain(|t| t.id != id);
        if todos.len() == before {
            return Err(io::Error::other("unknown owner task"));
        }
        Ok(())
    })
}

pub fn command(
    data: &Path,
    project: &str,
    records: &Records,
    words: &[String],
    item: Option<String>,
    phase: Option<String>,
    current: Option<&str>,
) -> io::Result<String> {
    if words == ["list"] {
        let mut todos = read(data, project)?;
        resolve(&mut todos, records);
        return Ok(todos
            .into_iter()
            .filter(|t| !t.done)
            .map(|t| format!("[{}] {}", t.phase.as_deref().unwrap_or("Project"), t.title))
            .collect::<Vec<_>>()
            .join("\n"));
    }
    if words.first().map(String::as_str) != Some("add") || (phase.is_some() && item.is_some()) {
        return Err(io::Error::other(
            "use todo list or todo add TEXT [--item ID | --phase NAME]",
        ));
    }
    let title = words[1..]
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if title.is_empty() || title.len() > 1024 || title.chars().any(char::is_control) {
        return Err(io::Error::other("use 1–1024 bytes of plain text"));
    }
    let (phase, item) = if let Some(name) = phase {
        if !records.phases.iter().any(|p| p.name == name) {
            return Err(io::Error::other("unknown phase, use its exact heading"));
        }
        (Some(name), None)
    } else {
        let key = item.as_deref().or(current);
        let mut matches = records
            .items
            .iter()
            .filter(|i| key.is_some_and(|k| i.id == k || format!("{}#{}", i.source, i.id) == k));
        match (matches.next(), matches.next()) {
            (Some(i), None) => (i.phase.clone(), Some(format!("{}#{}", i.source, i.id))),
            _ if item.is_some() => {
                return Err(io::Error::other("unknown or ambiguous item, use source#id"))
            }
            _ => (records.active_phase.clone(), None),
        }
    };
    update(data, project, |todos| {
        resolve(todos, records);
        if todos
            .iter()
            .any(|t| !t.done && t.phase == phase && t.title == title)
        {
            return Ok(format!("Already open for owner: {title}"));
        }
        todos.push(Todo {
            id: uuid::Uuid::new_v4().to_string(),
            title: title.clone(),
            phase,
            item,
            done: false,
        });
        Ok(format!("Added for owner: {title}"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owner_actions_are_scoped_nonblocking_and_retry_safe() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(data.join("plan")).unwrap();
        let plan = data.join("plan/PLAN.md");
        let text = "# Plan\n\n## First\n- [ ] A1 Task\n## Second\n- [ ] B1 Other\n";
        fs::write(&plan, text).unwrap();
        let records = crate::records::read(&data);
        let add = |item, phase| {
            command(
                &data,
                "one",
                &records,
                &["add".into(), "Read label".into()],
                item,
                phase,
                Some("plan/PLAN.md#B1"),
            )
        };
        assert!(add(Some("invalid".into()), None).is_err());
        assert!(add(None, Some("invalid".into())).is_err());
        add(None, None).unwrap();
        add(Some("B1".into()), None).unwrap();
        add(None, Some("First".into())).unwrap();
        let rows = read(&data, "one").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].phase.as_deref(), Some("Second"));
        assert!(set_done(&data, "two", &rows[0].id, true).is_err());
        assert!(read(&data, "two").unwrap().is_empty());
        for done in [true, true, false] {
            set_done(&data, "one", &rows[0].id, done).unwrap();
            assert_eq!(read(&data, "one").unwrap()[0].done, done);
        }
        assert_eq!(fs::read_to_string(&plan).unwrap(), text);
        rename_phase(&data, "one", "First", "New").unwrap();
        fs::write(&plan, text.replace("Second", "Moved")).unwrap();
        let updated = crate::records::read(&data);
        let list = command(&data, "one", &updated, &["list".into()], None, None, None).unwrap();
        assert_eq!(list, "[Moved] Read label\n[New] Read label");
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn concurrent_writers_preserve_all_actions() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let records = Records::default();
        std::thread::scope(|s| {
            for i in 0..12 {
                let (dir, r) = (&data, &records);
                s.spawn(move || {
                    command(
                        dir,
                        "p",
                        r,
                        &["add".into(), i.to_string()],
                        None,
                        None,
                        None,
                    )
                    .unwrap()
                });
            }
        });
        assert_eq!(read(&data, "p").unwrap().len(), 12);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn owner_todos_can_be_renamed_and_removed() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(data.join("plan")).unwrap();
        let records = crate::records::read(&data);
        command(&data, "one", &records, &["add".into(), "First".into()], None, None, None).unwrap();
        let id = read(&data, "one").unwrap()[0].id.clone();
        set_title(&data, "one", &id, "  Second   try ").unwrap();
        assert_eq!(read(&data, "one").unwrap()[0].title, "Second try");
        assert!(set_title(&data, "one", &id, " ").is_err());
        assert!(set_title(&data, "one", "nope", "x").is_err());
        remove(&data, "one", &id).unwrap();
        assert!(read(&data, "one").unwrap().is_empty());
        assert!(remove(&data, "one", &id).is_err());
    }
}
