//! MCP servers across providers (D75): one list of the servers Claude Code and Codex know,
//! copying a server from one to the other, sign-in state, and turning servers off per project.
//!
//! Each provider keeps its own config, and Hot Swap writes it only through that provider's
//! own CLI (`claude mcp add-json` / `codex mcp add`), so their formats stay their business.
//! The exception is a project's off list for Claude: `disabledMcpServers` under the project in
//! `~/.claude.json`, the same key Claude's `/mcp` toggle writes. Codex has no per-project
//! setting, so a Codex run started here gets `-c mcp_servers.<name>.enabled=false` instead.
//! Hot Swap's own Ollama loop has no MCP client. Env and header values never leave this module:
//! the page sees only their names.

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

/// A server definition, in neither provider's format.
#[derive(Debug, Clone, PartialEq)]
pub enum Def {
    Stdio { command: String, args: Vec<String>, env: BTreeMap<String, String>, cwd: Option<String> },
    /// Streamable HTTP (`sse`: the older SSE transport, which Codex lacks).
    Http { url: String, headers: BTreeMap<String, String>, bearer_env: Option<String>, sse: bool },
    /// Something only Claude has: a claude.ai connector or a plugin's server. Not copyable.
    Builtin { target: String },
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Presence {
    pub present: bool,
    /// Off in this provider's own config (Codex `enabled = false`).
    pub disabled: bool,
    /// `ok`, `needs_auth`, `failed`, `not_checked`, `pending`, `off_here`, `oauth`, `bearer`,
    /// `not_logged_in`, `none` (no auth needed) or `unknown`; `` when not present.
    pub auth: String,
    /// Raw status text from the provider, for the tooltip.
    pub detail: String,
    /// Why it can't be copied here, when it isn't present.
    pub cant_add: Option<String>,
    /// The provider can sign in to it (HTTP servers).
    pub can_login: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Server {
    pub name: String,
    /// `stdio`, `http`, `sse`, `connector` or `plugin`.
    pub kind: String,
    /// Command line or URL (no env or header values).
    pub target: String,
    pub env_keys: Vec<String>,
    pub header_keys: Vec<String>,
    pub claude: Presence,
    pub codex: Presence,
}

#[derive(Debug, Clone, Serialize)]
pub struct Provider {
    pub key: String,
    pub installed: bool,
    pub config: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Overview {
    pub servers: Vec<Server>,
    pub providers: Vec<Provider>,
    /// Claude's health check ran (it starts every server, so only on request).
    pub checked: bool,
}

fn has(p: &str) -> bool {
    crate::start::has_program(p)
}

/// `~/.claude.json`, or `$CLAUDE_CONFIG_DIR/.claude.json` like Claude Code itself.
pub fn claude_config(home: &Path) -> PathBuf {
    match std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()) {
        Some(d) => PathBuf::from(d).join(".claude.json"),
        None => home.join(".claude.json"),
    }
}

fn codex_config(home: &Path) -> PathBuf {
    match std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
        Some(d) => PathBuf::from(d).join("config.toml"),
        None => home.join(".codex").join("config.toml"),
    }
}

fn read_json(path: &Path) -> io::Result<Value> {
    match fs::read_to_string(path) {
        Ok(t) if t.trim().is_empty() => Ok(json!({})),
        Ok(t) => serde_json::from_str(&t).map_err(|e| io::Error::other(format!("{} isn't valid JSON ({e}); left alone", path.display()))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e),
    }
}

fn str_map(v: &Value) -> BTreeMap<String, String> {
    v.as_object().map(|o| o.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect()).unwrap_or_default()
}

/// One entry of Claude's `mcpServers`.
pub fn from_claude(v: &Value) -> Option<Def> {
    let ty = v["type"].as_str().unwrap_or(if v["url"].is_string() { "http" } else { "stdio" });
    match ty {
        "stdio" => Some(Def::Stdio {
            command: v["command"].as_str()?.to_string(),
            args: v["args"].as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect()).unwrap_or_default(),
            env: str_map(&v["env"]),
            cwd: v["cwd"].as_str().map(str::to_string),
        }),
        "http" | "sse" => Some(Def::Http { url: v["url"].as_str()?.to_string(), headers: str_map(&v["headers"]), bearer_env: None, sse: ty == "sse" }),
        _ => None, // ws and newer kinds: shown as Claude-only
    }
}

/// One entry of `codex mcp list --json`.
pub fn from_codex(v: &Value) -> Option<Def> {
    let t = &v["transport"];
    match t["type"].as_str()? {
        "stdio" => {
            let mut env = str_map(&t["env"]);
            // Names Codex passes through from its own environment: Claude expands `${NAME}`.
            for n in t["env_vars"].as_array().into_iter().flatten().filter_map(|n| n.as_str()) {
                env.entry(n.to_string()).or_insert_with(|| format!("${{{n}}}"));
            }
            Some(Def::Stdio {
                command: t["command"].as_str()?.to_string(),
                args: t["args"].as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect()).unwrap_or_default(),
                env,
                cwd: t["cwd"].as_str().map(str::to_string),
            })
        }
        "streamable_http" => {
            let mut headers = str_map(&t["http_headers"]);
            for (k, n) in str_map(&t["env_http_headers"]) {
                headers.insert(k, format!("${{{n}}}"));
            }
            Some(Def::Http { url: t["url"].as_str()?.to_string(), headers, bearer_env: t["bearer_token_env_var"].as_str().map(str::to_string), sse: false })
        }
        _ => None,
    }
}

/// `Bearer ${NAME}`: a token from the environment, which Codex has its own field for.
fn bearer_var(value: &str) -> Option<String> {
    let rest = value.strip_prefix("Bearer ")?.trim();
    let name = rest.strip_prefix("${")?.strip_suffix('}')?;
    (!name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then(|| name.to_string())
}

/// The JSON for `claude mcp add-json`.
pub fn to_claude(d: &Def) -> Result<Value, String> {
    match d {
        Def::Stdio { command, args, env, cwd } => {
            let mut v = json!({ "type": "stdio", "command": command, "args": args, "env": env });
            if let Some(c) = cwd {
                v["cwd"] = json!(c);
            }
            Ok(v)
        }
        Def::Http { url, headers, bearer_env, sse } => {
            let mut h = headers.clone();
            if let Some(n) = bearer_env {
                h.insert("Authorization".into(), format!("Bearer ${{{n}}}"));
            }
            let mut v = json!({ "type": if *sse { "sse" } else { "http" }, "url": url });
            if !h.is_empty() {
                v["headers"] = json!(h);
            }
            Ok(v)
        }
        Def::Builtin { .. } => Err("a claude.ai connector or plugin server: Claude only".into()),
    }
}

/// The arguments after `codex mcp add NAME`.
pub fn to_codex(d: &Def) -> Result<Vec<String>, String> {
    match d {
        Def::Stdio { command, args, env, cwd } => {
            if cwd.is_some() {
                return Err("sets a working folder, which `codex mcp add` can't".into());
            }
            if let Some(k) = env.iter().find(|(_, v)| v.contains("${")).map(|(k, _)| k) {
                return Err(format!("takes {k} from the environment, which `codex mcp add` can't pass through (add it to env_vars in ~/.codex/config.toml by hand)"));
            }
            let mut a = Vec::new();
            for (k, v) in env {
                a.extend(["--env".into(), format!("{k}={v}")]);
            }
            a.push("--".into());
            a.push(command.clone());
            a.extend(args.iter().cloned());
            Ok(a)
        }
        Def::Http { sse: true, .. } => Err("uses SSE, which Codex doesn't support".into()),
        Def::Http { url, headers, bearer_env, .. } => {
            let mut bearer = bearer_env.clone();
            for (k, v) in headers {
                match (k.eq_ignore_ascii_case("authorization"), bearer_var(v)) {
                    (true, Some(n)) if bearer.is_none() => bearer = Some(n),
                    _ => return Err(format!("sends the header {k}, which `codex mcp add` can't set (add it to ~/.codex/config.toml by hand)")),
                }
            }
            let mut a = vec!["--url".to_string(), url.clone()];
            if let Some(n) = bearer {
                a.extend(["--bearer-token-env-var".into(), n]);
            }
            Ok(a)
        }
        Def::Builtin { .. } => Err("a claude.ai connector or plugin server: Claude only".into()),
    }
}

/// Claude's user-scope servers.
fn claude_servers(home: &Path) -> BTreeMap<String, Def> {
    let v = read_json(&claude_config(home)).unwrap_or_else(|_| json!({}));
    v["mcpServers"].as_object().map(|o| o.iter().filter_map(|(k, v)| Some((k.clone(), from_claude(v)?))).collect()).unwrap_or_default()
}

/// Codex's servers, with whether each is on and its auth state.
fn codex_servers() -> BTreeMap<String, (Def, bool, String)> {
    if !has("codex") {
        return BTreeMap::new();
    }
    let Ok(out) = Command::new("codex").args(["mcp", "list", "--json"]).output() else { return BTreeMap::new() };
    let v: Value = serde_json::from_slice(&out.stdout).unwrap_or(json!([]));
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| Some((s["name"].as_str()?.to_string(), (from_codex(s)?, s["enabled"].as_bool().unwrap_or(true), s["auth_status"].as_str().unwrap_or("").to_string()))))
        .collect()
}

/// One line of `claude mcp list`: `name: target - status`. The name can hold spaces
/// (`claude.ai Claude Docs`); the status is after the last ` - `.
pub fn parse_claude_line(line: &str) -> Option<(String, String, String)> {
    let (name, rest) = line.split_once(": ")?;
    let (target, status) = rest.rsplit_once(" - ")?;
    let target = target.trim_end_matches(" -").trim().to_string();
    Some((name.trim().to_string(), target, status.trim().to_string()))
}

pub fn claude_auth(status: &str) -> &'static str {
    let s = status.to_ascii_lowercase();
    if s.contains("fail") {
        "failed" // before "auth": a failure's reason can mention anything
    } else if s.contains("connected") && !s.contains("not") {
        "ok"
    } else if s.contains("auth") {
        "needs_auth"
    } else if s.contains("pending") {
        "pending"
    } else if s.contains("disabled") {
        "off_here"
    } else if s.contains("not checked") {
        "not_checked"
    } else {
        "unknown"
    }
}

fn codex_auth(s: &str) -> &'static str {
    match s {
        "unsupported" => "none",
        "bearer_token" => "bearer",
        "o_auth" | "oauth" => "oauth",
        "not_logged_in" => "not_logged_in",
        _ => "unknown",
    }
}

/// `claude mcp list` in `cwd`: it starts or connects to every server, so it takes seconds.
fn claude_health(cwd: &Path) -> Vec<(String, String, String)> {
    let Ok(out) = Command::new("claude").args(["mcp", "list"]).current_dir(cwd).output() else { return vec![] };
    String::from_utf8_lossy(&out.stdout).lines().filter_map(parse_claude_line).collect()
}

fn kind(d: &Def) -> &'static str {
    match d {
        Def::Stdio { .. } => "stdio",
        Def::Http { sse: true, .. } => "sse",
        Def::Http { .. } => "http",
        Def::Builtin { .. } => "connector",
    }
}

fn target(d: &Def) -> String {
    match d {
        Def::Stdio { command, args, .. } => std::iter::once(command.as_str()).chain(args.iter().map(String::as_str)).collect::<Vec<_>>().join(" "),
        Def::Http { url, .. } => url.clone(),
        Def::Builtin { target } => target.clone(),
    }
}

/// Every server either provider has. `check`: run Claude's health check (in `cwd`).
pub fn overview(home: &Path, check: Option<&Path>) -> Overview {
    let claude = claude_servers(home);
    let codex = codex_servers();
    let health = match check {
        Some(cwd) if has("claude") => claude_health(cwd),
        _ => vec![],
    };
    let mut defs: BTreeMap<String, Def> = BTreeMap::new();
    for (n, d) in &claude {
        defs.insert(n.clone(), d.clone());
    }
    for (n, (d, _, _)) in &codex {
        defs.entry(n.clone()).or_insert_with(|| d.clone());
    }
    // Connectors and plugin servers only show up in the health check.
    for (n, t, _) in &health {
        if !claude.contains_key(n) {
            defs.entry(n.clone()).or_insert_with(|| Def::Builtin { target: t.clone() });
        }
    }
    let servers = defs
        .into_iter()
        .map(|(name, d)| {
            let is_builtin = matches!(d, Def::Builtin { .. });
            let k = if is_builtin && name.starts_with("plugin:") { "plugin" } else { kind(&d) };
            let (env_keys, header_keys) = match &d {
                Def::Stdio { env, .. } => (env.keys().cloned().collect(), vec![]),
                Def::Http { headers, bearer_env, .. } => (bearer_env.iter().cloned().collect(), headers.keys().cloned().collect()),
                Def::Builtin { .. } => (vec![], vec![]),
            };
            let remote = matches!(d, Def::Http { .. }) || is_builtin;
            let h = health.iter().find(|(n, _, _)| *n == name);
            let claude_p = if claude.contains_key(&name) || is_builtin {
                Presence { present: true, auth: h.map_or("unknown", |(_, _, s)| claude_auth(s)).into(), detail: h.map(|(_, _, s)| s.clone()).unwrap_or_default(), can_login: remote, ..Default::default() }
            } else {
                Presence { cant_add: if has("claude") { to_claude(&d).err() } else { Some("Claude Code isn't installed".into()) }, ..Default::default() }
            };
            let codex_p = match codex.get(&name) {
                Some((_, on, auth)) => Presence { present: true, disabled: !on, auth: codex_auth(auth).into(), detail: auth.clone(), can_login: remote, ..Default::default() },
                None => Presence { cant_add: if has("codex") { to_codex(&d).err() } else { Some("Codex isn't installed".into()) }, ..Default::default() },
            };
            Server { name, kind: k.into(), target: target(&d), env_keys, header_keys, claude: claude_p, codex: codex_p }
        })
        .collect();
    let providers = vec![
        Provider { key: "claude".into(), installed: has("claude"), config: claude_config(home).display().to_string(), note: None },
        Provider { key: "codex".into(), installed: has("codex"), config: codex_config(home).display().to_string(), note: None },
        Provider { key: "ollama".into(), installed: true, config: String::new(), note: Some("Hot Swap's own Ollama loop has no MCP client; Ollama runs handed to Codex or Claude Code use theirs".into()) },
    ];
    Overview { servers, providers, checked: check.is_some() && has("claude") }
}

fn run(cmd: &mut Command) -> io::Result<()> {
    let out = cmd.output()?;
    if out.status.success() {
        return Ok(());
    }
    let msg = String::from_utf8_lossy(&out.stderr);
    let msg = if msg.trim().is_empty() { String::from_utf8_lossy(&out.stdout).into_owned() } else { msg.into_owned() };
    Err(io::Error::other(msg.lines().filter(|l| !l.starts_with("WARNING")).collect::<Vec<_>>().join(" ").trim().to_string()))
}

/// Copy `name` from the provider that has it to `to` (`claude` or `codex`), user scope.
pub fn copy(home: &Path, name: &str, to: &str) -> io::Result<()> {
    let from = match to {
        "claude" => codex_servers().remove(name).map(|(d, _, _)| d),
        "codex" => claude_servers(home).remove(name),
        _ => return Err(io::Error::other("unknown provider")),
    }
    .ok_or_else(|| io::Error::other(format!("{name} isn't in the other provider's config")))?;
    match to {
        "claude" => {
            let j = to_claude(&from).map_err(io::Error::other)?;
            run(Command::new("claude").args(["mcp", "add-json", "-s", "user", name, &j.to_string()]))
        }
        _ => {
            let a = to_codex(&from).map_err(io::Error::other)?;
            run(Command::new("codex").args(["mcp", "add", name]).args(a))
        }
    }
}

/// Remove `name` from one provider's user config.
pub fn remove(name: &str, from: &str) -> io::Result<()> {
    match from {
        "claude" => run(Command::new("claude").args(["mcp", "remove", name, "-s", "user"])),
        "codex" => run(Command::new("codex").args(["mcp", "remove", name])),
        _ => Err(io::Error::other("unknown provider")),
    }
}

/// The command that signs in to `name`, for a terminal (it waits for a browser round trip).
pub fn login_command(name: &str, provider: &str) -> io::Result<Vec<String>> {
    match provider {
        "claude" => Ok(vec!["claude".into(), "mcp".into(), "login".into(), "--no-browser".into(), name.into()]),
        "codex" => Ok(vec!["codex".into(), "mcp".into(), "login".into(), name.into()]),
        _ => Err(io::Error::other("unknown provider")),
    }
}

/// Start the sign-in in a window of Hot Swap's tmux session, to watch and type into from the
/// board (the provider prints a URL and waits for the redirect). Returns the pane id.
pub fn login_pane(name: &str, provider: &str) -> io::Result<String> {
    let cmd = login_command(name, provider)?;
    if !has(&cmd[0]) {
        return Err(io::Error::other(format!("{} isn't installed", cmd[0])));
    }
    let tmux = |a: &[&str]| Command::new("tmux").args(a).output();
    let session = crate::start::TMUX_SESSION;
    let exists = tmux(&["has-session", "-t", session])?.status.success();
    let target = format!("{session}:");
    let win = format!("mcp-login {name}");
    let mut a: Vec<&str> = if exists { vec!["new-window", "-d", "-t", &target] } else { vec!["new-session", "-d", "-s", session, "-x", "200", "-y", "50"] };
    a.extend(["-n", &win, "-P", "-F", "#{pane_id}", "--"]);
    // The pane stays after the command ends, so its last words (done, or why not) can be read.
    let line = format!("{}; echo; echo '[sign-in finished: close this pane when done]'; exec sleep 3600", cmd.iter().map(|w| shell_quote(w)).collect::<Vec<_>>().join(" "));
    a.extend(["sh", "-c", &line]);
    let out = tmux(&a)?;
    if !out.status.success() {
        return Err(io::Error::other(format!("tmux: {}", String::from_utf8_lossy(&out.stderr).trim())));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn shell_quote(w: &str) -> String {
    format!("'{}'", w.replace('\'', "'\\''"))
}

// ---------- per project ----------

/// The key Claude files a project under: its real path.
fn project_key(dir: &Path) -> String {
    fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf()).display().to_string()
}

fn own_file(data: &Path) -> PathBuf {
    data.join("mcp-projects.json")
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectMcp {
    /// Every server a run here could get: user scope of both providers and the project's
    /// `.mcp.json`. Connectors and plugins aren't listed (Claude's own `/mcp` turns those off).
    pub servers: Vec<ProjectServer>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectServer {
    pub name: String,
    pub on: bool,
    /// `user` or `project` (the repo's `.mcp.json`).
    pub scope: String,
    pub providers: Vec<String>,
}

fn mcp_json_names(dir: &Path) -> Vec<String> {
    read_json(&dir.join(".mcp.json")).ok().and_then(|v| v["mcpServers"].as_object().map(|o| o.keys().cloned().collect())).unwrap_or_default()
}

fn str_list(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

/// Names off in `dir`: Hot Swap's own list plus whatever Claude has off there (`/mcp`).
pub fn project_off(home: &Path, data: &Path, dir: &Path) -> Vec<String> {
    let key = project_key(dir);
    let mut off = str_list(&read_json(&own_file(data)).unwrap_or_else(|_| json!({}))[&key]);
    let c = read_json(&claude_config(home)).unwrap_or_else(|_| json!({}));
    for k in ["disabledMcpServers", "disabledMcpjsonServers"] {
        off.extend(str_list(&c["projects"][&key][k]));
    }
    off.sort();
    off.dedup();
    off
}

pub fn project(home: &Path, data: &Path, dir: &Path) -> ProjectMcp {
    let off = project_off(home, data, dir);
    let claude = claude_servers(home);
    let codex = codex_servers();
    let local = mcp_json_names(dir);
    let mut names: Vec<String> = claude.keys().chain(codex.keys()).chain(local.iter()).cloned().collect();
    names.sort();
    names.dedup();
    let servers = names
        .into_iter()
        .map(|n| {
            let mut providers = vec![];
            if claude.contains_key(&n) || local.contains(&n) {
                providers.push("claude".to_string());
            }
            if codex.contains_key(&n) {
                providers.push("codex".to_string());
            }
            ProjectServer { on: !off.contains(&n), scope: if local.contains(&n) { "project" } else { "user" }.into(), providers, name: n }
        })
        .collect();
    ProjectMcp { servers }
}

/// Turn `name` on or off for runs in `dir`: Hot Swap's list (read when starting Codex) and
/// Claude's own per-project list in `~/.claude.json`, when Claude is set up.
pub fn set_project(home: &Path, data: &Path, dir: &Path, name: &str, on: bool) -> io::Result<ProjectMcp> {
    let key = project_key(dir);
    let edit = |list: &mut Value| {
        let mut l = str_list(list);
        l.retain(|n| n != name);
        if !on {
            l.push(name.to_string());
        }
        *list = json!(l);
    };
    let path = own_file(data);
    let mut own = read_json(&path)?;
    if !own.is_object() {
        own = json!({});
    }
    edit(&mut own[&key]);
    if own[&key].as_array().is_some_and(|a| a.is_empty()) {
        own.as_object_mut().expect("object").remove(&key);
    }
    write_atomic(&path, &own)?;

    let cpath = claude_config(home);
    if cpath.exists() {
        let mut c = read_json(&cpath)?;
        // A .mcp.json server has its own list in Claude (approval and off share it).
        let field = if mcp_json_names(dir).iter().any(|n| n == name) { "disabledMcpjsonServers" } else { "disabledMcpServers" };
        let projects = c.as_object_mut().ok_or_else(|| io::Error::other("~/.claude.json isn't an object"))?.entry("projects").or_insert_with(|| json!({}));
        let p = projects.as_object_mut().ok_or_else(|| io::Error::other("projects isn't an object"))?.entry(key.clone()).or_insert_with(|| Value::Object(Map::new()));
        let before = p[field].clone();
        edit(&mut p[field]);
        if !on && field == "disabledMcpjsonServers" {
            let mut en = str_list(&p["enabledMcpjsonServers"]);
            en.retain(|n| n != name);
            p["enabledMcpjsonServers"] = json!(en);
        }
        if p[field] != before {
            backup_once(&cpath)?;
            write_atomic(&cpath, &c)?;
        }
    }
    Ok(project(home, data, dir))
}

/// The arguments a Codex run in `dir` gets so the servers off there stay off. Only names Codex
/// has: `-c mcp_servers.X.enabled=false` for an unknown X makes a half table Codex rejects.
pub fn codex_args(off: &[String], codex_names: &[String]) -> Vec<String> {
    off.iter()
        .filter(|n| codex_names.contains(n))
        .flat_map(|n| {
            let key = if n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') { n.clone() } else { format!("\"{}\"", n.replace('\\', "\\\\").replace('"', "\\\"")) };
            ["-c".to_string(), format!("mcp_servers.{key}.enabled=false")]
        })
        .collect()
}

/// For Start: the `-c` arguments for a Codex run in `dir`. Empty (and no `codex` call) when
/// nothing is off there.
pub fn codex_launch_args(dir: &Path) -> Vec<String> {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let off = project_off(&home, &crate::store::default_data_dir(), dir);
    if off.is_empty() {
        return vec![];
    }
    let names: Vec<String> = codex_servers().into_keys().collect();
    codex_args(&off, &names)
}

fn backup_once(path: &Path) -> io::Result<()> {
    let b = path.with_file_name(format!("{}.hotswap-bak", path.file_name().and_then(|n| n.to_str()).unwrap_or("config")));
    if path.exists() && !b.exists() {
        fs::copy(path, b)?;
    }
    Ok(())
}

fn write_atomic(path: &Path, v: &Value) -> io::Result<()> {
    if let Some(d) = path.parent() {
        fs::create_dir_all(d)?;
    }
    let tmp = path.with_file_name(format!("{}.hotswap-tmp", path.file_name().and_then(|n| n.to_str()).unwrap_or("f")));
    fs::write(&tmp, serde_json::to_string_pretty(v).map_err(io::Error::other)? + "\n")?;
    fs::rename(tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_list_lines() {
        let l = "claude.ai Claude Docs: https://api.anthropic.com/v1/pages/mcp - ✔ Connected";
        assert_eq!(parse_claude_line(l), Some(("claude.ai Claude Docs".into(), "https://api.anthropic.com/v1/pages/mcp".into(), "✔ Connected".into())));
        let (n, t, s) = parse_claude_line("tailscale: /x/run.sh - - Not checked (folder not trusted; run `claude` here)").unwrap();
        assert_eq!((n.as_str(), t.as_str(), claude_auth(&s)), ("tailscale", "/x/run.sh", "not_checked"));
        let (_, t, s) = parse_claude_line("cloudflare: https://mcp.cloudflare.com/mcp (HTTP) - ! Needs authentication").unwrap();
        assert_eq!((t.as_str(), claude_auth(&s)), ("https://mcp.cloudflare.com/mcp (HTTP)", "needs_auth"));
        assert_eq!(parse_claude_line("Checking MCP server health…"), None);
    }

    #[test]
    fn translates_between_providers() {
        // Claude's bearer header becomes Codex's env var, and back.
        let c = from_claude(&json!({"type": "http", "url": "https://x/mcp", "headers": {"Authorization": "Bearer ${TOK}"}})).unwrap();
        assert_eq!(to_codex(&c).unwrap(), ["--url", "https://x/mcp", "--bearer-token-env-var", "TOK"]);
        let x = from_codex(&json!({"name": "x", "transport": {"type": "streamable_http", "url": "https://x/mcp", "bearer_token_env_var": "TOK"}})).unwrap();
        assert_eq!(to_claude(&x).unwrap(), json!({"type": "http", "url": "https://x/mcp", "headers": {"Authorization": "Bearer ${TOK}"}}));
        // stdio with env; Codex pass-through names become ${NAME} for Claude.
        let s = from_codex(&json!({"transport": {"type": "stdio", "command": "run", "args": ["a"], "env": {"A": "1"}, "env_vars": ["B"]}})).unwrap();
        assert_eq!(to_claude(&s).unwrap(), json!({"type": "stdio", "command": "run", "args": ["a"], "env": {"A": "1", "B": "${B}"}}));
        assert!(to_codex(&s).unwrap_err().contains("B from the environment"));
        let lit = from_claude(&json!({"command": "run", "args": ["a"], "env": {"A": "1"}})).unwrap();
        assert_eq!(to_codex(&lit).unwrap(), ["--env", "A=1", "--", "run", "a"]);
        // What Codex can't take is said, not dropped.
        assert!(to_codex(&from_claude(&json!({"type": "sse", "url": "u"})).unwrap()).unwrap_err().contains("SSE"));
        assert!(to_codex(&from_claude(&json!({"type": "http", "url": "u", "headers": {"X-Key": "k"}})).unwrap()).unwrap_err().contains("X-Key"));
        // No type and a url: http.
        assert_eq!(kind(&from_claude(&json!({"url": "u"})).unwrap()), "http");
    }

    #[test]
    fn codex_overrides_only_known_names() {
        let off = vec!["a".to_string(), "b.c".into(), "gone".into()];
        assert_eq!(codex_args(&off, &["a".into(), "b.c".into()]), ["-c", "mcp_servers.a.enabled=false", "-c", "mcp_servers.\"b.c\".enabled=false"]);
    }

    #[test]
    fn project_off_writes_both_lists() {
        let root = std::env::temp_dir().join(format!("hs-mcp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (home, data, dir) = (root.join("home"), root.join("data"), root.join("proj"));
        for d in [&home, &data, &dir] {
            fs::create_dir_all(d).unwrap();
        }
        fs::write(dir.join(".mcp.json"), r#"{"mcpServers":{"local":{"command":"x"}}}"#).unwrap();
        fs::write(home.join(".claude.json"), r#"{"keep":1,"mcpServers":{"web":{"type":"http","url":"u"}}}"#).unwrap();
        // CLAUDE_CONFIG_DIR would move it; tests don't set it.
        if std::env::var_os("CLAUDE_CONFIG_DIR").is_some() {
            return;
        }
        set_project(&home, &data, &dir, "web", false).unwrap();
        set_project(&home, &data, &dir, "local", false).unwrap();
        let key = project_key(&dir);
        let c = read_json(&home.join(".claude.json")).unwrap();
        assert_eq!(c["keep"], 1);
        assert_eq!(c["projects"][&key]["disabledMcpServers"], json!(["web"]));
        assert_eq!(c["projects"][&key]["disabledMcpjsonServers"], json!(["local"]));
        assert!(home.join(".claude.json.hotswap-bak").exists());
        assert_eq!(project_off(&home, &data, &dir), ["local", "web"]);
        set_project(&home, &data, &dir, "web", true).unwrap();
        assert_eq!(project_off(&home, &data, &dir), ["local"]);
        let c = read_json(&home.join(".claude.json")).unwrap();
        assert_eq!(c["projects"][&key]["disabledMcpServers"], json!([]));
        let _ = fs::remove_dir_all(&root);
    }
}
