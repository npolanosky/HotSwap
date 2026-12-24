//! `hotswap log|ask|questions|chat`: how agents post back to Hot Swap. The app binary runs this
//! instead of opening its window when given one of these commands. Appends to the project
//! history and questions in Hot Swap's data dir. A handoff can move a running card to Review.

use std::collections::HashMap;
use std::process::exit;

use crate::{default_data_dir, sessions::project_of, store::now_utc, Concern, HistoryEntry, Store};

const USAGE: &str = "hotswap: post back to Hot Swap (the user's project board)

  hotswap todo add TEXT [--item ID | --phase NAME]    nonblocking task for the owner
  hotswap todo list
  hotswap diagram list | show ID | remove ID
  hotswap diagram add TITLE [--kind mermaid|block] [--source FILE]
  hotswap diagram set ID [--title TITLE] [--source FILE] [--kind mermaid|block]
      [--description TEXT|none] [--tags a,b|none] [--color #rrggbb|none] [--auto-todo on|off]
      Read or update a project diagram. Mermaid source is authoritative; saving an edit
      automatically creates or refreshes to-dos for added or changed nodes and links.
  hotswap supervisor --help                         project tasks and Scheduler queue
  hotswap chat [read|watch|info]
      Current project claims and recent messages, live updates or local IRC connection details.
  hotswap chat say TEXT
  hotswap chat claim PATH... | release [PATH...]
      Coordinate project-relative edits. Refresh claims within 15 minutes.
  hotswap log --tried TEXT [--outcome TEXT] [--next TEXT] [--item ID] [--link REF]
              [--danger TEXT] [--conflict TEXT] [--recommend TEXT]
      Record a handoff in the project's history and move the matching run to Review.
      Add --review-card TITLE with --item PARENT to post an independent output to its own
      Review card in the parent's phase. The parent run and its chat claims stay open.
      Flag what the reviewer must see first: --danger (risky or destructive), --conflict
      (a problem or contradiction found), --recommend (a different approach).
  hotswap ask TEXT [--item ID]
      Put a question on the board under \"Waiting on you\". The answer is sent to your session.
  hotswap questions
      This project's questions and their answers.
  hotswap link EARLIER [--item ID] [--remove]
      Link a card to an earlier card it directly follows up (e.g. D19), so the board shows the
      chain and later runs get its context. --item defaults to your running card.
  hotswap links [--item ID]
      The project's linked cards (or one card's chain).
  hotswap agent --model M [--host OLLAMA] [--mode default|auto|full] [--name N] PROMPT
      Hot Swap's own agent on a local Ollama model: needs no Codex or Claude Code.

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
    if cmd == "run-subq" {
        let mut args = std::env::args_os().skip(2);
        let data = args.next().unwrap_or_else(|| die("Missing Hot Swap data directory"));
        let codex = args.next().unwrap_or_else(|| die("Missing Codex executable"));
        if let Err(e) = crate::subq::exec(std::path::Path::new(&data), std::path::Path::new(&codex), args) {
            die(&e.to_string());
        }
        exit(0);
    }
    // G7: Hot Swap's own agent loop for Ollama runs (its own options, so not through main()).
    if cmd == "agent" {
        exit(crate::local_agent::main(&std::env::args().skip(2).collect::<Vec<_>>()));
    }
    if ["log", "ask", "questions", "todo", "diagram", "chat", "squad", "link", "links", "supervisor", "--help", "help"].contains(&cmd.as_str()) {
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
            Some("help") => return println!("{}", if cmd == "supervisor" { crate::supervisor::HELP } else { USAGE }),
            Some(k) if ["here", "wait", "remove"].contains(&k) => {
                flags.insert(k.to_string(), String::from("1"));
            }
            Some(k) if ["tried", "outcome", "next", "danger", "conflict", "recommend", "item", "link", "review-card", "project", "actor", "worker", "model", "file", "base", "job", "kind", "note", "lines", "phase", "detail", "source", "title", "description", "tags", "color", "auto-todo"].contains(&k) => {
                let v = args.next().unwrap_or_else(|| die(&format!("--{k} needs a value")));
                flags.insert(k.to_string(), v);
            }
            Some(k) => die(&format!("unknown option --{k}\n\n{USAGE}")),
            None => words.push(a),
        }
    }
    if !["log", "ask", "questions", "todo", "diagram", "chat", "squad", "link", "links", "supervisor"].contains(&cmd.as_str()) {
        return println!("{USAGE}");
    }
    if cmd != "log" && flags.contains_key("review-card") {
        die("--review-card is an option for log");
    }
    let get = |k: &str| flags.get(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());

    let store = Store::open(&default_data_dir()).unwrap_or_else(|e| die(&format!("can't open Hot Swap's data: {e}")));
    let root = crate::resolve_root(store.state.settings.projects_root.as_deref());
    if cmd == "supervisor" {
        let name = get("project").or_else(|| std::env::current_dir().ok().and_then(|dir| project_of(&root, &dir)));
        return match crate::supervisor::command(&store, &root, name.as_deref(), &words, get("phase"), get("detail")) {
            Ok(msg) => println!("{msg}"),
            Err(e) => die(&e),
        };
    }
    let worker = if ["chat", "todo", "diagram"].contains(&cmd.as_str()) {
        std::env::current_dir().ok().and_then(|cwd| crate::chat::worker(store.dir(), &cwd))
    } else { None };
    let name = get("project")
        .or_else(|| worker.as_ref().and_then(|(id, _)| store.by_id(id).map(|(name, _)| name.clone())))
        .or_else(|| std::env::current_dir().ok().and_then(|d| project_of(&root, &d)))
        .unwrap_or_else(|| die("not inside a project folder; use --project NAME"));
    let id = store.state.projects.get(&name).map(|m| m.id.clone()).unwrap_or_else(|| die(&format!("Hot Swap has no project called {name}")));

    // Who's asking: Claude Code and Codex both put their session id in the environment.
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let (claude, codex, local) = (env("CLAUDE_CODE_SESSION_ID"), env("CODEX_THREAD_ID"), env("HOTSWAP_LOCAL_SESSION"));
    let actor = get("actor").unwrap_or_else(|| if local.is_some() { "ollama" } else if codex.is_some() { if env("HOTSWAP_PROVIDER").as_deref() == Some("subq") { "subq" } else { "codex" } } else if claude.is_some() { "claude" } else { "me" }.into());
    // An --actor name (a squad worker, say) still answers to the session it runs in.
    let session = match actor.as_str() {
        "claude" => claude,
        "codex" | "subq" => codex,
        "ollama" => local,
        _ => local.or(codex).or(claude),
    };

    let pane = env("TMUX_PANE");
    let side_item = env("HOTSWAP_SIDE_ITEM");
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
    if cmd == "diagram" {
        match diagram(store.dir(), &id, &root.join(&name), &words, &get) {
            Ok(msg) => println!("{msg}"),
            Err(e) => die(&e.to_string()),
        }
        return;
    }
    if cmd == "link" || cmd == "links" {
        let current = running(&store, &id).and_then(|a| a.item_id.clone());
        let dir = root.join(&name);
        return match link(store.dir(), &id, &dir, &actor, &cmd, &words, get("item").or(current), flags.contains_key("remove")) {
            Ok(msg) => println!("{msg}"),
            Err(e) => die(&e),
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
            let requested = get("item").or_else(|| side_item.clone());
            let active = match requested.as_deref() {
                Some(key) => store.state.active.iter().chain(&store.state.also).find(|a| {
                    a.project_id == id && a.run.is_some() && a.item_id.as_deref().is_some_and(|k| k == key || k.rsplit_once('#').is_some_and(|(_, short)| short == key))
                }),
                None => running(&store, &id),
            };
            // H12: --item may be short (`H12`) or name a run that already left the queue: resolve it
            // against the plan so the handoff is found by item and the card still reaches Review.
            let item = active.and_then(|a| a.item_id.clone()).or_else(|| requested.as_deref().map(|k| full_key(&root.join(&name), k)));
            let entry = HistoryEntry {
                at: now_utc(),
                actor,
                project_id: id.clone(),
                item_id: item.clone(),
                tried,
                outcome: get("outcome").unwrap_or_default(),
                next: get("next").unwrap_or_default(),
                link: get("link"),
                concerns: concerns(&get),
            };
            let dir = root.join(&name);
            if flags.contains_key("review-card") {
                let title = get("review-card").unwrap_or_else(|| die("--review-card needs a title"));
                if store.state.projects[&name].external {
                    die("This project is marked external: Hot Swap won't write a Review card to it");
                }
                if get("item").is_none() {
                    die("Use --item PARENT with --review-card to select the running plan card");
                }
                let parent = active.filter(|a| a.item_id.is_some())
                    .unwrap_or_else(|| die("--review-card needs a running parent plan card"));
                crate::review::post_part(&store, &dir, parent, &title, entry).map(|card| {
                    crate::chat::event(store.dir(), &id, &nick, &format!("{card} posted for review"), false);
                    format!("{card} is in Review on {name}.")
                })
            } else {
                let status = format!("Handoff {}. Claims released.", item.as_deref().unwrap_or("project task"));
                store.append_history(&entry).map(|()| {
                    crate::chat::event(store.dir(), &id, &nick, &status, true);
                    snapshot(&store, &id, &dir, active);
                    format!("Logged to {name}.{}", to_review(item_for_review(active, item.as_deref()), &dir))
                })
            }
        }
        "ask" => {
            let item = get("item").or(side_item).map(|k| full_key(&root.join(&name), &k)).or_else(|| running(&store, &id).and_then(|a| a.item_id.clone()));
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

/// `hotswap diagram ...`: read or update a project's Mermaid/block diagram from an agent.
fn diagram(
    data: &std::path::Path,
    project_id: &str,
    project_dir: &std::path::Path,
    words: &[String],
    get: &dyn Fn(&str) -> Option<String>,
) -> std::io::Result<String> {
    use crate::diagrams::{self, DiagramEdit};
    let sub = words.first().map(String::as_str).unwrap_or("list");
    let source = || -> std::io::Result<Option<String>> {
        get("source").map(|p| diagrams::read_source_file(&p)).transpose()
    };
    let description = || get("description").map(|v| if v.eq_ignore_ascii_case("none") { String::new() } else { v });
    let tags = || get("tags").map(|t| if t.eq_ignore_ascii_case("none") { Vec::new() } else { t.split(',').map(String::from).collect::<Vec<_>>() });
    match sub {
        "list" => {
            let diagrams = diagrams::list(data, project_id)?;
            Ok(if diagrams.is_empty() {
                format!("No diagrams in {}.", project_dir.display())
            } else {
                diagrams.iter().map(diagrams::summary).collect::<Vec<_>>().join("\n")
            })
        }
        "show" => {
            let id = words.get(1).ok_or_else(|| std::io::Error::other("use: hotswap diagram show ID"))?;
            let d = diagrams::list(data, project_id)?.into_iter().find(|d| &d.id == id)
                .ok_or_else(|| std::io::Error::other("unknown diagram"))?;
            Ok(d.source)
        }
        "add" => {
            let title = get("title").or_else(|| words.get(1..).map(|w| w.join(" "))).filter(|t| !t.is_empty())
                .ok_or_else(|| std::io::Error::other("give the diagram a title: hotswap diagram add TITLE"))?;
            let kind = get("kind").unwrap_or_else(|| "mermaid".into());
            let src = source()?.unwrap_or_else(|| if kind.eq_ignore_ascii_case("block") { diagrams::DEFAULT_BLOCK.into() } else { diagrams::DEFAULT_MERMAID.into() });
            let records = crate::records::read(project_dir);
            let saved = diagrams::save(data, project_id, &records, DiagramEdit {
                title: Some(title), kind: Some(kind), source: Some(src),
                description: description(), tags: tags(), color: get("color"),
                auto_todo: get("auto-todo").map(|v| !matches!(v.to_ascii_lowercase().as_str(), "off" | "false" | "no" | "0")),
                ..Default::default()
            })?;
            Ok(format!("Added diagram {}: {}", saved.diagram.id, saved.diagram.title))
        }
        "set" => {
            let id = words.get(1).ok_or_else(|| std::io::Error::other("use: hotswap diagram set ID [options]"))?.clone();
            let auto_todo = get("auto-todo").map(|v| !matches!(v.to_ascii_lowercase().as_str(), "off" | "false" | "no" | "0"));
            let records = crate::records::read(project_dir);
            let saved = diagrams::save(data, project_id, &records, DiagramEdit {
                id: Some(id), title: get("title"), kind: get("kind"), source: source()?,
                description: description(), tags: tags(), color: get("color"), auto_todo,
                expected_revision: None, expected_updated_at: None,
            })?;
            Ok(format!(
                "Saved diagram {}: {} ({} to-do{} created, {} updated)",
                saved.diagram.id, saved.diagram.title, saved.created,
                if saved.created == 1 { "" } else { "s" }, saved.updated
            ))
        }
        "remove" => {
            let id = words.get(1).ok_or_else(|| std::io::Error::other("use: hotswap diagram remove ID"))?;
            diagrams::remove(data, project_id, id)?;
            Ok(format!("Removed diagram {id}"))
        }
        _ => Err(std::io::Error::other(format!("unknown diagram command {sub}\n\n{USAGE}"))),
    }
}

/// The warnings a `log` carries (D134), worst first.
fn concerns(get: &dyn Fn(&str) -> Option<String>) -> Vec<Concern> {
    [("danger", "danger"), ("conflict", "conflict"), ("recommend", "alternative")]
        .into_iter()
        .filter_map(|(flag, kind)| get(flag).map(|text| Concern { kind: kind.into(), text }))
        .collect()
}

/// `hotswap link EARLIER` / `hotswap links` (D87). Short ids (`D19`) resolve against the plan.
#[allow(clippy::too_many_arguments)]
fn link(data: &std::path::Path, id: &str, dir: &std::path::Path, actor: &str, cmd: &str, words: &[String], item: Option<String>, remove: bool) -> Result<String, String> {
    use crate::links::{self, Link};
    let items = crate::records::read(dir).items;
    let resolve = |k: &str| -> Result<String, String> {
        let k = k.trim();
        let hit = items.iter().find(|i| format!("{}#{}", i.source, i.id) == k || i.id == k || k.rsplit_once('#').is_some_and(|(_, s)| s == i.id));
        match hit {
            Some(i) => Ok(format!("{}#{}", i.source, i.id)),
            None if k.contains('#') => Ok(k.to_string()), // a removed card: keep the key as given
            None => Err(format!("no card {k} in this project's plan")),
        }
    };
    let all: Vec<Link> = links::read(data).into_iter().filter(|l| l.project_id == id).collect();
    if cmd == "links" {
        let item = item.map(|k| resolve(&k)).transpose()?;
        let title = |k: &str| items.iter().find(|i| format!("{}#{}", i.source, i.id) == k).map(|i| i.title.clone()).unwrap_or_else(|| "(not in the plan)".into());
        let shown: Vec<String> = all.iter()
            .filter(|l| item.as_deref().is_none_or(|k| l.child == k || l.parent == k))
            .map(|l| format!("{} follows {}  ({} · {})\n  {}\n  {}", l.child, l.parent, l.actor, l.at, title(&l.child), title(&l.parent)))
            .collect();
        return Ok(if shown.is_empty() { "No linked cards.".into() } else { shown.join("\n") });
    }
    let parent = resolve(words.first().ok_or("give the earlier card: hotswap link D19 [--item D87]")?)?;
    let child = resolve(&item.ok_or("no running card here: say which with --item ID")?)?;
    if child == parent {
        return Err("a card can't follow itself".into());
    }
    if !remove && links::ancestors(&all, id, &parent, 1000).contains(&child) {
        return Err(format!("{parent} already follows {child}: that would make a loop"));
    }
    let l = Link { at: now_utc(), actor: actor.into(), project_id: id.into(), child: child.clone(), parent: parent.clone(), removed: remove };
    links::append(data, &l).map_err(|e| e.to_string())?;
    Ok(if remove { format!("Unlinked {child} from {parent}.") } else { format!("Linked: {child} follows {parent}.") })
}

/// Keep the active run's review as it is now, at its handoff (F7): best effort.
fn snapshot(store: &Store, id: &str, dir: &std::path::Path, active: Option<&crate::QueueRef>) {
    let Some(a) = active else { return };
    let (Some(run), Some(item)) = (a.run.as_ref(), a.item_id.clone()) else { return };
    let review = crate::review::review(dir, &store.history(), id, Some(&item), run);
    let _ = store.append_review(&crate::review::Snapshot { at: now_utc(), project_id: id.into(), item, review });
}

/// The plan item key (`source#id`) for a short id like `H12` or a full key; as given if not found.
fn full_key(dir: &std::path::Path, k: &str) -> String {
    let k = k.trim();
    let id = k.rsplit_once('#').map_or(k, |(_, s)| s);
    crate::records::read(dir).items.iter().find(|i| format!("{}#{}", i.source, i.id) == k || i.id == id)
        .map_or_else(|| k.to_string(), |i| format!("{}#{}", i.source, i.id))
}

/// What `log` moves to Review: the active run's item (always), else the resolved --item (if still running).
fn item_for_review<'a>(active: Option<&crate::QueueRef>, item: Option<&'a str>) -> Option<(&'a str, bool)> {
    item.map(|k| (k, active.is_some()))
}

/// A handoff from the active run moves its plan item to Review (unless it's already there or
/// done), so the card shows where the user reviews it whether or not the agent edited the line.
fn to_review(key: Option<(&str, bool)>, dir: &std::path::Path) -> String {
    use crate::records::{self, Status};
    let Some((key, any_open)) = key else { return String::new() };
    let Some((source, iid)) = key.split_once('#') else { return String::new() };
    match records::read(dir).items.into_iter().find(|i| i.source == source && i.id == iid) {
        // A run no longer in the queue only moves a card the plan still marks running.
        Some(i) if !matches!(i.status, Status::Review | Status::Done) && (any_open || matches!(i.status, Status::InProgress)) => match records::set_status(dir, source, iid, i.line, Status::Review, None) {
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
                let t = sq.prepare(&job, get("base").as_deref()).map_err(|e| {
                    // Leave a trace the Squad tab shows, not only this shell's error.
                    let _ = sq.set_stage(&job, "failed", &format!("worktree not made: {e}"), actor);
                    e
                })?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concern_flags_become_concerns_worst_first_and_old_entries_still_read() {
        let flags = |k: &str| match k { "recommend" => Some("use a flag".to_string()), "danger" => Some("drops a table".to_string()), _ => None };
        let got = concerns(&flags);
        assert_eq!(got.iter().map(|c| c.kind.as_str()).collect::<Vec<_>>(), ["danger", "alternative"]);
        assert!(concerns(&|_| None).is_empty());
        let old: HistoryEntry = serde_json::from_str(r#"{"at":"a","actor":"claude","project_id":"p","tried":"t"}"#).unwrap();
        assert!(old.concerns.is_empty() && !serde_json::to_string(&old).unwrap().contains("concerns"));
    }
}
