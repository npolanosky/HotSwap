//! `hotswap log|ask|questions|chat`: how agents post back to Hot Swap. The app binary runs this
//! instead of opening its window when given one of these commands. Appends to the project
//! history and the question list in Hot Swap's data dir; it never touches a repo or `state.json`.

use std::collections::HashMap;
use std::process::exit;

use crate::{default_data_dir, sessions::project_of, store::now_utc, HistoryEntry, Store};

const USAGE: &str = "hotswap: post back to Hot Swap (the user's project board)

  hotswap todo add TEXT [--item ID | --phase NAME]    nonblocking task for the owner
  hotswap todo list
  hotswap chat [read|watch|info]
      Current project claims and recent messages, live updates or local IRC connection details.
  hotswap chat say TEXT
  hotswap chat claim PATH... | release [PATH...]
      Coordinate project-relative edits. Refresh claims within 15 minutes.
  hotswap log --tried TEXT [--outcome TEXT] [--next TEXT] [--item ID] [--link REF]
      Add to the project's history: what you tried or changed, what happened, what's next.
  hotswap ask TEXT
      Put a question on the board under \"Waiting on you\". The answer is sent to your session.
  hotswap questions
      This project's questions and their answers.

Squad (several agents on one project, each in its own git worktree; the user reviews and merges):
  hotswap squad ticket JOB [TITLE] [--worker codex|claude] [--model M] [--item ID] [--file TICKET.md]
  hotswap squad run JOB [--base REF] [--wait]   start its worker (in the background unless --wait)
  hotswap squad say TEXT [--job JOB] [--kind K]  post to the squad log
  hotswap squad move JOB STAGE [--note N]        planned | running | review | done | failed
  hotswap squad merge [JOB...]                   lead: merge tickets in review (default: all of them) into the checkout
  hotswap squad status | diff JOB | clean JOB | inbox
  hotswap squad log [--lines N]                  the squad log

Options for all: --project NAME (default: the project folder you're in), --actor NAME.";

fn die(msg: &str) -> ! {
    eprintln!("{msg}");
    exit(2)
}

/// If the process was started with a CLI command, run it and exit. Otherwise return.
pub fn run_if_command() {
    let cmd = std::env::args().nth(1).unwrap_or_default();
    if ["log", "ask", "questions", "todo", "chat", "squad", "--help", "help"].contains(&cmd.as_str()) {
        main();
        exit(0);
    }
}

fn main() {
    let mut args = std::env::args().skip(1);
    let cmd = args.next().unwrap_or_default();
    let (mut flags, mut words) = (HashMap::new(), Vec::new());
    while let Some(a) = args.next() {
        match a.strip_prefix("--") {
            Some("help") => return println!("{USAGE}"),
            Some(k) if ["here", "wait"].contains(&k) => {
                flags.insert(k.to_string(), String::from("1"));
            }
            Some(k) if ["tried", "outcome", "next", "item", "link", "project", "actor", "worker", "model", "file", "base", "job", "kind", "note", "lines", "phase"].contains(&k) => {
                let v = args.next().unwrap_or_else(|| die(&format!("--{k} needs a value")));
                flags.insert(k.to_string(), v);
            }
            Some(k) => die(&format!("unknown option --{k}\n\n{USAGE}")),
            None => words.push(a),
        }
    }
    if !["log", "ask", "questions", "todo", "chat", "squad"].contains(&cmd.as_str()) {
        return println!("{USAGE}");
    }
    let get = |k: &str| flags.get(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());

    let store = Store::open(&default_data_dir()).unwrap_or_else(|e| die(&format!("can't open Hot Swap's data: {e}")));
    let root = crate::resolve_root(store.state.settings.projects_root.as_deref());
    let worker = if cmd == "chat" || cmd == "todo" {
        std::env::current_dir().ok().and_then(|cwd| crate::chat::worker(store.dir(), &cwd))
    } else { None };
    let name = get("project")
        .or_else(|| worker.as_ref().and_then(|(id, _)| store.by_id(id).map(|(name, _)| name.clone())))
        .or_else(|| std::env::current_dir().ok().and_then(|d| project_of(&root, &d)))
        .unwrap_or_else(|| die("not inside a project folder; use --project NAME"));
    let id = store.state.projects.get(&name).map(|m| m.id.clone()).unwrap_or_else(|| die(&format!("Hot Swap has no project called {name}")));

    // Who's asking: Claude Code and Codex both put their session id in the environment.
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let (claude, codex) = (env("CLAUDE_CODE_SESSION_ID"), env("CODEX_THREAD_ID"));
    let actor = get("actor").unwrap_or_else(|| if codex.is_some() { "codex" } else if claude.is_some() { "claude" } else { "me" }.into());
    // An --actor name (a squad worker, say) still answers to the session it runs in.
    let session = match actor.as_str() {
        "claude" => claude,
        "codex" => codex,
        _ => codex.or(claude),
    };

    let pane = env("TMUX_PANE");
    let nick = match worker {
        Some((_, job)) => crate::chat::worker_nick(&job),
        None => crate::chat::nick(&actor, session.as_deref().or(pane.as_deref())),
    };
    if cmd == "chat" {
        if let Err(e) = crate::chat::command(store.dir(), &id, &nick, &words) { die(&e.to_string()); }
        return;
    }
    if cmd == "todo" {
        let records = crate::records::read(&root.join(&name));
        let current = running(&store, &id).and_then(|a| a.item_id.as_deref());
        let result = crate::owner::command(store.dir(), &id, &records, &words, get("item"), get("phase"), current);
        return match result {
            Ok(msg) => println!("{msg}"),
            Err(e) => die(&e.to_string()),
        };
    }
    if cmd == "squad" {
        let external = store.state.projects.get(&name).is_some_and(|m| m.external);
        match squad(&name, &id, &root.join(&name), external, &actor, &words, &get) {
            Ok(msg) => return println!("{msg}"),
            Err(e) => die(&e.to_string()),
        }
    }

    let done = match cmd.as_str() {
        "log" => {
            let tried = get("tried").or_else(|| Some(words.join(" ")).filter(|w| !w.is_empty())).unwrap_or_else(|| die("say what was tried: --tried TEXT"));
            // The active run's item, unless --item says otherwise: a card reviewed later finds
            // its handoffs by item (F7).
            let requested = get("item");
            let active = match requested.as_deref() {
                Some(key) => store.state.active.iter().chain(&store.state.also).find(|a| {
                    a.project_id == id && a.run.is_some() && a.item_id.as_deref().is_some_and(|k| k == key || k.rsplit_once('#').is_some_and(|(_, short)| short == key))
                }),
                None => running(&store, &id),
            };
            let item = active.and_then(|a| a.item_id.clone()).or(requested);
            let status = format!("Handoff {}. Claims released.", item.as_deref().unwrap_or("project task"));
            store.append_history(&HistoryEntry {
                at: now_utc(),
                actor,
                project_id: id.clone(),
                item_id: item,
                tried,
                outcome: get("outcome").unwrap_or_default(),
                next: get("next").unwrap_or_default(),
                link: get("link"),
            }).map(|()| {
                crate::chat::event(store.dir(), &id, &nick, &status, true);
                snapshot(&store, &id, &root.join(&name), active);
                format!("Logged to {name}.{}", to_review(active, &root.join(&name)))
            })
        }
        "ask" => {
            let item = get("item").or_else(|| running(&store, &id).and_then(|a| a.item_id.clone()));
            store.ask(&id, &actor, session.as_deref(), item.as_deref(), &words.join(" ")).map(|_| {
                crate::chat::event(store.dir(), &id, &nick, &format!("{} waiting for the user. Claims released.", item.as_deref().unwrap_or("Project task")), true);
                format!("Asked on {name}. The answer will be sent to you.")
            })
        }
        _ => Ok(store
            .questions()
            .into_iter()
            .filter(|q| q.project_id == id)
            .map(|q| format!("{} {}: {}\n  {}", q.at, q.actor, q.text, q.answer.map_or("(waiting)".into(), |a| if a.is_empty() { "(dismissed)".into() } else { format!("→ {a}") })))
            .collect::<Vec<_>>()
            .join("\n")),
    };
    match done {
        Ok(msg) => println!("{msg}"),
        Err(e) => die(&e.to_string()),
    }
}

/// Keep the active run's review as it is now, at its handoff (F7): best effort.
fn snapshot(store: &Store, id: &str, dir: &std::path::Path, active: Option<&crate::QueueRef>) {
    let Some(a) = active else { return };
    let (Some(run), Some(item)) = (a.run.as_ref(), a.item_id.clone()) else { return };
    let review = crate::review::review(dir, &store.history(), id, Some(&item), run);
    let _ = store.append_review(&crate::review::Snapshot { at: now_utc(), project_id: id.into(), item, review });
}

/// A handoff from the active run moves its plan item to Review (unless it's already there or
/// done), so the card shows where the user reviews it whether or not the agent edited the line.
fn to_review(active: Option<&crate::QueueRef>, dir: &std::path::Path) -> String {
    use crate::records::{self, Status};
    let Some(a) = active else { return String::new() };
    let Some((source, iid)) = a.item_id.as_deref().and_then(|k| k.split_once('#')) else { return String::new() };
    match records::read(dir).items.into_iter().find(|i| i.source == source && i.id == iid) {
        Some(i) if !matches!(i.status, Status::Review | Status::Done) => match records::set_status(dir, source, iid, i.line, Status::Review, None) {
            Ok(_) => format!(" {iid} moved to Review."),
            Err(e) => format!(" Couldn't move {iid} to Review: {e}"),
        },
        _ => String::new(),
    }
}

/// `hotswap squad …`. `words[0]` is the subcommand.
fn squad(name: &str, id: &str, repo: &std::path::Path, external: bool, actor: &str, words: &[String], get: &dyn Fn(&str) -> Option<String>) -> std::io::Result<String> {
    use crate::squad::{spawn_run, Squad, Worker};
    let sq = Squad::new(&default_data_dir(), id, repo);
    let sub = words.first().map(String::as_str).unwrap_or("status");
    let arg = |i: usize, what: &str| words.get(i).cloned().unwrap_or_else(|| die(&format!("hotswap squad {sub}: give the {what}")));
    let rest = |i: usize| words.get(i..).map(|w| w.join(" ")).unwrap_or_default();
    Ok(match sub {
        "ticket" => {
            let job = arg(1, "ticket name");
            let worker = match get("worker").as_deref() {
                None | Some("codex") => Worker::Codex,
                Some("claude") => Worker::Claude,
                Some(w) => die(&format!("--worker is codex or claude, not {w}")),
            };
            let text = match get("file") {
                Some(f) => std::fs::read_to_string(&f)?,
                None => String::new(),
            };
            let t = sq.create(&job, &rest(2), worker, get("model").as_deref(), get("item").as_deref(), &text, actor)?;
            format!("{}: planned ({:?}) {}", t.job, t.worker, t.title)
        }
        "run" => {
            let job = arg(1, "ticket name");
            if get("here").is_some() || get("wait").is_some() {
                let t = sq.run(&job, get("base").as_deref())?;
                format!("{}: {}\n{}\nworktree: {}", t.job, t.stage, t.diffstat.unwrap_or_default(), t.worktree.unwrap_or_default())
            } else {
                sq.load(&job)?;
                // Make the worktree now, so a bad base fails here rather than in the background.
                let t = sq.prepare(&job, get("base").as_deref())?;
                let exe = exe_path().ok_or_else(|| std::io::Error::other("can't find the hotswap binary"))?;
                let pid = spawn_run(&exe, name, &job, None, &sq.dir.join("runner.log"))?;
                format!("{job}: started (pid {pid}) in {}", t.worktree.unwrap_or_default())
            }
        }
        "say" => {
            sq.post(actor, &get("job").unwrap_or_default(), &get("kind").unwrap_or_else(|| "say".into()), &rest(1))?;
            if get("kind").as_deref().is_none_or(|k| k == "say") {
                crate::chat::event(&default_data_dir(), id, "hotswap", &format!("Squad {actor} · {}", rest(1)), false);
            }
            "posted".into()
        }
        "move" => {
            let t = sq.set_stage(&arg(1, "ticket name"), &arg(2, "stage"), &get("note").unwrap_or_default(), actor)?;
            format!("{}: {}", t.job, t.stage)
        }
        "status" => {
            let ts = sq.tickets();
            if ts.is_empty() {
                format!("no squad tickets on {name}")
            } else {
                ts.iter().map(|t| format!("{:<20} {:<8} {:<7} {}{}", t.job, t.stage, format!("{:?}", t.worker).to_lowercase(), t.title, if t.note.is_empty() { String::new() } else { format!("  ({})", t.note) })).collect::<Vec<_>>().join("\n")
            }
        }
        "diff" => {
            let job = arg(1, "ticket name");
            format!("{}\n\n{}", sq.diffstat(&job)?, sq.diff(&job)?)
        }
        // The lead merges the batch once it's all in review (the user picked several items to run
        // together, so they get them merged at once). Each linked plan item goes to Review for the
        // user to check; a send-back comes to the lead. Plan lines are written after every merge,
        // since a merge needs a clean checkout.
        "merge" => {
            if external {
                return Err(std::io::Error::other(format!("{name} is external (not yours): Hot Swap won't merge into it")));
            }
            let jobs: Vec<String> = if words.len() > 1 { words[1..].to_vec() } else { sq.tickets().into_iter().filter(|t| t.stage == "review").map(|t| t.job).collect() };
            if jobs.is_empty() {
                return Ok("no tickets in review".into());
            }
            let mut out = Vec::new();
            let mut items = Vec::new();
            for job in &jobs {
                let item = sq.load(job).ok().and_then(|t| t.item_id);
                match sq.accept(job, actor) {
                    Ok(sha) => {
                        out.push(format!("{job}: merged {sha}"));
                        items.extend(item);
                    }
                    Err(e) => out.push(format!("{job}: not merged: {e}")),
                }
            }
            let plan = crate::records::read(repo).items;
            for item in items {
                let iid = item.rsplit('#').next().unwrap_or(&item);
                if let Some(it) = plan.iter().find(|i| i.id == iid && i.status != crate::records::Status::Done) {
                    match crate::records::set_status(repo, &it.source, &it.id, it.line, crate::records::Status::Review, None) {
                        Ok(_) => out.push(format!("{iid}: in review")),
                        Err(e) => out.push(format!("{iid}: couldn't set review: {e}")),
                    }
                }
            }
            out.join("\n")
        }
        "clean" => {
            sq.clean(&arg(1, "ticket name"))?;
            "cleaned".into()
        }
        "inbox" => {
            let (msgs, n) = sq.inbox(sq.inbox_seen());
            sq.set_inbox_seen(n)?;
            if msgs.is_empty() { "no new messages".into() } else { msgs.iter().map(|e| format!("[{}] {}", e.at, e.text)).collect::<Vec<_>>().join("\n") }
        }
        "log" => {
            let n = get("lines").and_then(|n| n.parse().ok()).unwrap_or(40);
            sq.events(n).iter().map(|e| format!("{} <{}>{} {}", &e.at[11..16.min(e.at.len())], e.agent, if e.job.is_empty() { String::new() } else { format!(" [{}]", e.job) }, e.text)).collect::<Vec<_>>().join("\n")
        }
        _ => die(&format!("unknown squad command {sub}\n\n{USAGE}")),
    })
}

/// This binary's path. On Linux, once the file is rebuilt under a running process (as `tauri dev`
/// does), the kernel reports it as `… (deleted)`: the new file is at the same path, so that's
/// the one to give agents and to spawn.
/// `$HOTSWAP_CLI` overrides it: an installed server sets a path that stays the same across
/// releases, so agents and installed skills keep working after an update.
pub fn exe_path() -> Option<String> {
    if let Some(p) = std::env::var_os("HOTSWAP_CLI").filter(|p| !p.is_empty()) {
        return Some(p.to_string_lossy().into_owned());
    }
    let p = std::env::current_exe().ok()?.to_string_lossy().into_owned();
    Some(p.strip_suffix(" (deleted)").map(str::to_string).unwrap_or(p))
}


/// The started run in this project that is talking: with several going (D30), the one in the
/// caller's tmux pane, else the active slot's, else the first. None when nothing is running here.
fn running<'a>(store: &'a Store, id: &str) -> Option<&'a crate::QueueRef> {
    let mine: Vec<&crate::QueueRef> = store.state.active.iter().chain(store.state.also.iter()).filter(|a| a.project_id == id && a.run.is_some()).collect();
    let pane = std::env::var("TMUX_PANE").ok();
    mine.iter().copied().find(|a| pane.is_some() && a.run.as_ref().and_then(|r| r.pane.as_ref()) == pane.as_ref()).or_else(|| mine.first().copied())
}
