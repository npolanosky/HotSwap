//! Global MCP setup and single-server checks using the selected provider's client.

use super::{
    claude_auth, claude_config, codex_config, has, read_json, to_claude, Def, Remote, CONFIG_WRITE,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use toml_edit::{DocumentMut, Item, Table};

type Settings = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Draft {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: Settings,
        cwd: Option<String>,
    },
    Remote {
        transport: Remote,
        url: String,
        #[serde(default)]
        headers: Settings,
        bearer_env: Option<String>,
    },
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

fn env_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
        && !name.as_bytes()[0].is_ascii_digit()
}

fn env_ref(value: &str) -> Option<&str> {
    let name = value.strip_prefix("${")?.strip_suffix('}')?;
    env_name(name).then_some(name)
}

impl Draft {
    fn definition(self) -> io::Result<Def> {
        match self {
            Self::Stdio {
                command,
                args,
                env,
                cwd,
            } => {
                if command.trim().is_empty()
                    || command.contains('\0')
                    || args.iter().any(|arg| arg.contains('\0'))
                {
                    return Err(io::Error::other("Enter an executable and valid arguments."));
                }
                if env
                    .iter()
                    .any(|(name, value)| !env_name(name) || value.contains('\0'))
                {
                    return Err(io::Error::other(
                        "Use valid names and values for environment variables.",
                    ));
                }
                if cwd
                    .as_ref()
                    .is_some_and(|dir| !Path::new(dir).is_absolute() || dir.contains('\0'))
                {
                    return Err(io::Error::other(
                        "Enter an absolute working directory on the Hot Swap host.",
                    ));
                }
                Ok(Def::Stdio {
                    command,
                    args,
                    env,
                    cwd,
                })
            }
            Self::Remote {
                transport,
                url,
                headers,
                bearer_env,
            } => {
                let parsed = url::Url::parse(&url).ok();
                let schemes = if transport == Remote::Ws {
                    ["ws", "wss"]
                } else {
                    ["http", "https"]
                };
                if !parsed.is_some_and(|url| url.has_host() && schemes.contains(&url.scheme())) {
                    return Err(io::Error::other(format!(
                        "Enter an absolute {} or {} URL.",
                        schemes[0], schemes[1]
                    )));
                }
                let mut names = std::collections::HashSet::new();
                for (name, value) in &headers {
                    if name.is_empty()
                        || !name
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&c))
                        || value.chars().any(|c| c.is_control() && c != '\t')
                        || !names.insert(name.to_ascii_lowercase())
                    {
                        return Err(io::Error::other(
                            "Use valid, distinct HTTP header names and single-line values.",
                        ));
                    }
                }
                if let Some(name) = &bearer_env {
                    if !env_name(name) || names.contains("authorization") {
                        return Err(io::Error::other("Use a valid bearer token variable and leave the Authorization header empty."));
                    }
                }
                Ok(Def::Remote {
                    transport,
                    url,
                    headers,
                    bearer_env,
                })
            }
        }
    }
}

pub(super) fn to_codex(def: &Def) -> Result<Value, String> {
    match def {
        Def::Stdio {
            command,
            args,
            env,
            cwd,
        } => {
            let mut entry = json!({ "command": command, "args": args });
            if let Some(cwd) = cwd {
                entry["cwd"] = json!(cwd);
            }
            let mut literals = Settings::new();
            let mut inherited = Vec::new();
            for (name, value) in env {
                if env_ref(value) == Some(name) {
                    inherited.push(name);
                } else if value.contains("${") {
                    return Err(format!("Codex can only inherit {name} from an environment variable with the same name."));
                } else {
                    literals.insert(name.clone(), value.clone());
                }
            }
            if !literals.is_empty() {
                entry["env"] = json!(literals);
            }
            if !inherited.is_empty() {
                entry["env_vars"] = json!(inherited);
            }
            Ok(entry)
        }
        Def::Remote {
            url,
            headers,
            bearer_env,
            transport: Remote::Http,
        } => {
            if url.contains("${") {
                return Err("Codex requires a literal URL.".into());
            }
            let mut entry = json!({ "url": url });
            let mut literals = Settings::new();
            let mut inherited = Settings::new();
            let mut bearer = bearer_env.as_deref();
            for (name, value) in headers {
                if name.eq_ignore_ascii_case("authorization") && bearer.is_none() {
                    if let Some(var) = value.strip_prefix("Bearer ").and_then(env_ref) {
                        bearer = Some(var);
                        continue;
                    }
                }
                if let Some(var) = env_ref(value) {
                    inherited.insert(name.clone(), var.to_string());
                } else if value.contains("${") {
                    return Err(format!(
                        "Codex requires {name} to be a literal or a single environment variable."
                    ));
                } else {
                    literals.insert(name.clone(), value.clone());
                }
            }
            if let Some(name) = bearer {
                entry["bearer_token_env_var"] = json!(name);
            }
            if !literals.is_empty() {
                entry["http_headers"] = json!(literals);
            }
            if !inherited.is_empty() {
                entry["env_http_headers"] = json!(inherited);
            }
            Ok(entry)
        }
        Def::Remote { transport, .. } => Err(format!(
            "Codex doesn't support {} transport.",
            if *transport == Remote::Sse {
                "SSE"
            } else {
                "WebSocket"
            }
        )),
        Def::Builtin { .. } => Err("A claude.ai connector or plugin server: Claude only.".into()),
    }
}

fn check_provider(provider: &str) -> io::Result<()> {
    if !matches!(provider, "claude" | "codex") {
        return Err(io::Error::other("Unknown MCP provider."));
    }
    if !has(provider) {
        return Err(io::Error::other(format!(
            "{provider} isn't installed on the Hot Swap host."
        )));
    }
    Ok(())
}

pub fn add(home: &Path, name: &str, provider: &str, draft: Draft) -> io::Result<()> {
    save(home, name, provider, &draft.definition()?)
}

pub(super) fn save(home: &Path, name: &str, provider: &str, def: &Def) -> io::Result<()> {
    if !valid_name(name) {
        return Err(io::Error::other(
            "Use up to 128 letters, numbers, hyphens or underscores for the server name.",
        ));
    }
    check_provider(provider)?;
    let _lock = CONFIG_WRITE
        .lock()
        .map_err(|_| io::Error::other("MCP configuration lock is unavailable."))?;
    if provider == "claude" {
        let entry = to_claude(def).map_err(io::Error::other)?;
        if read_json(&claude_config(home))?["mcpServers"]
            .get(name)
            .is_some()
        {
            return Err(duplicate());
        }
        // stdin keeps header and environment values out of the provider's command line.
        let mut child = Command::new("claude")
            .args(["mcp", "add-json", "--scope", "user", "--", name, "-"])
            .current_dir(home)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let write = child
            .stdin
            .take()
            .expect("piped stdin")
            .write_all(entry.to_string().as_bytes());
        if child.wait()?.success() {
            return write;
        }
        return Err(io::Error::other(
            "Claude Code could not add this server. Check its configuration and CLI version.",
        ));
    }
    insert_codex(
        &codex_config(home),
        name,
        &to_codex(def).map_err(io::Error::other)?,
    )
}

fn duplicate() -> io::Error {
    io::Error::new(
        io::ErrorKind::AlreadyExists,
        "A global MCP server already has that name in this provider.",
    )
}

fn read_optional(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn codex_doc(text: &str) -> io::Result<DocumentMut> {
    text.parse()
        .map_err(|_| io::Error::other("Codex config.toml isn't valid TOML."))
}

pub(super) fn testable_codex_names(home: &Path) -> Vec<String> {
    read_optional(&codex_config(home))
        .ok()
        .flatten()
        .and_then(|text| codex_doc(&text).ok())
        .and_then(|doc| {
            let servers = doc.get("mcp_servers")?.as_table_like()?;
            Some(
                servers
                    .iter()
                    .filter(|(_, entry)| {
                        entry
                            .get("environment_id")
                            .and_then(Item::as_str)
                            .is_none_or(|id| id == "local")
                    })
                    .map(|(name, _)| name.to_string())
                    .collect(),
            )
        })
        .unwrap_or_default()
}

fn set_codex(doc: &mut DocumentMut, name: &str, item: Item) -> io::Result<()> {
    let table = doc
        .as_table_mut()
        .entry("mcp_servers")
        .or_insert_with(|| Item::Table(Table::new()));
    let table = table
        .as_table_like_mut()
        .ok_or_else(|| io::Error::other("Codex mcp_servers must be a table."))?;
    if table.contains_key(name) {
        return Err(duplicate());
    }
    table.insert(name, item);
    Ok(())
}

fn codex_item(entry: &Value) -> io::Result<Item> {
    let doc = toml_edit::ser::to_document(entry)
        .map_err(|_| io::Error::other("Could not encode the Codex MCP settings."))?;
    Ok(Item::Table(doc.into_table()))
}

fn insert_codex(path: &Path, name: &str, entry: &Value) -> io::Result<()> {
    // Follow an existing config symlink and replace its target atomically.
    let path = match path.symlink_metadata() {
        Ok(_) => path.canonicalize()?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => path.to_path_buf(),
        Err(e) => return Err(e),
    };
    let before = read_optional(&path)?;
    let mut doc = codex_doc(before.as_deref().unwrap_or(""))?;
    set_codex(&mut doc, name, codex_item(entry)?)?;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing Codex config directory."))?;
    fs::create_dir_all(parent)?;
    // Private staging keeps literal credentials out of a more permissive temporary file.
    let stage = Scratch::new(parent)?;
    let candidate = stage.0.join("config.toml");
    private_file(&candidate, &doc.to_string())?;
    if read_optional(&path)? != before {
        return Err(io::Error::other(
            "Codex settings changed while saving. Try again.",
        ));
    }
    fs::rename(candidate, path)
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(parent: &Path) -> io::Result<Self> {
        let path = parent.join(format!(".hotswap-mcp-{}", uuid::Uuid::new_v4()));
        let mut dir = fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut dir, 0o700);
        dir.create(&path)?;
        Ok(Self(path.canonicalize()?))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn private_file(path: &Path, text: &str) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(text.as_bytes())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionTest {
    Connected,
    NeedsAuth,
    Failed,
    Unavailable,
}

static TEST_IN_PROGRESS: Mutex<()> = Mutex::new(());

pub fn test_connection(
    home: &Path,
    name: &str,
    provider: &str,
    draft: Option<Draft>,
) -> io::Result<ConnectionTest> {
    check_provider(provider)?;
    if !valid_name(name) {
        return Err(io::Error::other(
            "Use up to 128 letters, numbers, hyphens or underscores for the server name.",
        ));
    }
    let _lock = TEST_IN_PROGRESS
        .try_lock()
        .map_err(|_| io::Error::other("Another MCP connection test is running."))?;
    let draft = draft.map(Draft::definition).transpose()?;
    let scratch = Scratch::new(&std::env::temp_dir())?;
    let dir = &scratch.0;
    let config = dir.join("config");
    fs::create_dir(&config)?;
    let mut cmd = Command::new(provider);
    cmd.current_dir(dir);
    if provider == "claude" {
        let entry = match draft {
            Some(def) => to_claude(&def).map_err(io::Error::other)?,
            None => read_json(&claude_config(home))?["mcpServers"]
                .get(name)
                .cloned()
                .ok_or_else(missing)?,
        };
        // Trust only the empty fixture so Claude will start this one stdio server.
        let state = json!({
            "projects": { (dir.to_string_lossy()): { "hasTrustDialogAccepted": true } },
            "mcpServers": { (name): entry },
        });
        private_file(&config.join(".claude.json"), &state.to_string())?;
        cmd.env("CLAUDE_CONFIG_DIR", &config)
            .args(["mcp", "get", "--", name]);
        return probe(&mut cmd, "", false, |line| {
            line.trim()
                .strip_prefix("Status:")
                .map(|status| match claude_auth(status) {
                    "ok" => ConnectionTest::Connected,
                    "needs_auth" => ConnectionTest::NeedsAuth,
                    "failed" => ConnectionTest::Failed,
                    _ => ConnectionTest::Unavailable,
                })
        });
    }

    let item = match draft {
        Some(def) => codex_item(&to_codex(&def).map_err(io::Error::other)?)?,
        None => {
            let doc = codex_doc(&read_optional(&codex_config(home))?.unwrap_or_default())?;
            let entry = doc
                .get("mcp_servers")
                .and_then(|servers| servers.get(name))
                .ok_or_else(missing)?;
            if entry.get("enabled").and_then(Item::as_bool) == Some(false) {
                return Err(io::Error::other("This server is off in Codex."));
            }
            if entry
                .get("environment_id")
                .and_then(Item::as_str)
                .is_some_and(|id| id != "local")
            {
                return Err(io::Error::other(
                    "Test this server from its configured Codex execution environment.",
                ));
            }
            entry.clone()
        }
    };
    let mut doc = DocumentMut::new();
    set_codex(&mut doc, name, item)?;
    private_file(&config.join("config.toml"), &doc.to_string())?;
    cmd.env("CODEX_HOME", &config).args(["app-server"]);
    let request = [
        json!({"id": 1, "method": "initialize", "params": {"clientInfo": {"name": "hotswap-mcp-test", "version": "1"}}}),
        json!({"method": "initialized"}),
        json!({"id": 2, "method": "mcpServerStatus/list", "params": {"serverName": name, "detail": "toolsAndAuthOnly"}}),
    ];
    let input = request
        .iter()
        .map(|message| format!("{message}\n"))
        .collect::<String>();
    probe(&mut cmd, &input, true, |line| codex_status(line, name))
}

fn missing() -> io::Error {
    io::Error::new(
        io::ErrorKind::NotFound,
        "This provider has no global entry for that server.",
    )
}

fn codex_status(line: &str, name: &str) -> Option<ConnectionTest> {
    let response: Value = serde_json::from_str(line).ok()?;
    if response["id"] != 2 || (response.get("result").is_none() && response.get("error").is_none())
    {
        return None;
    }
    let Some(server) = response["result"]["data"]
        .as_array()
        .and_then(|rows| rows.iter().find(|s| s["name"] == name))
    else {
        return Some(ConnectionTest::Unavailable);
    };
    Some(if server["serverCapabilities"].is_object() {
        ConnectionTest::Connected
    } else if server["authStatus"] == "notLoggedIn" {
        ConnectionTest::NeedsAuth
    } else if server.get("serverCapabilities").is_some() || server["toolsError"].is_string() {
        ConnectionTest::Failed
    } else {
        // Older app servers don't report MCP initialization independently of tool discovery.
        ConnectionTest::Unavailable
    })
}

// Read only the provider's status. Raw stdout and stderr can contain credentials.
// The child and its subprocesses have a deadline, including on a stalled MCP handshake.
fn probe(
    cmd: &mut Command,
    input: &str,
    keep_stdin: bool,
    status: impl Fn(&str) -> Option<ConnectionTest>,
) -> io::Result<ConnectionTest> {
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(cmd, 0);
    let child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut child = ProbeChild {
        child,
        reaped: false,
    };
    let mut stdin = child.child.stdin.take().expect("piped stdin");
    let stdout = child.child.stdout.take().expect("piped stdout");
    let (send, receive) = mpsc::sync_channel(8);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut line = Vec::new();
            match (&mut reader).take(1024 * 1024).read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => break,
                Ok(n) if n == 1024 * 1024 && !line.ends_with(b"\n") => break,
                _ => {}
            }
            if send
                .send(String::from_utf8_lossy(&line).into_owned())
                .is_err()
            {
                break;
            }
        }
    });
    // Only the small app-server handshake is sent here. Claude's get command reads no input.
    if !input.is_empty() {
        stdin.write_all(input.as_bytes())?;
    }
    let stdin = keep_stdin.then_some(stdin);
    let deadline = Instant::now() + Duration::from_secs(20);
    let result = loop {
        match receive.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(line) => {
                if let Some(result) = status(&line) {
                    break Ok(result);
                }
                if Instant::now() >= deadline {
                    break Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "The MCP check timed out after 20 seconds.",
                    ));
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break Ok(ConnectionTest::Unavailable),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                break Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "The MCP check timed out after 20 seconds.",
                ))
            }
        }
    };
    drop(stdin);
    if result.is_ok() {
        child.wait_for_exit();
    }
    result
}

struct ProbeChild {
    child: std::process::Child,
    reaped: bool,
}

impl ProbeChild {
    fn wait_for_exit(&mut self) {
        // Give the provider time to close the MCP transport and its subprocesses after EOF.
        let deadline = Instant::now() + Duration::from_secs(1);
        while Instant::now() < deadline {
            if self.child.try_wait().is_ok_and(|status| status.is_some()) {
                self.reaped = true;
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for ProbeChild {
    fn drop(&mut self) {
        if !self.reaped {
            #[cfg(unix)]
            let _ = Command::new("kill")
                .args(["-s", "KILL", "--", &format!("-{}", self.child.id())])
                .status();
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_native_fields_and_existing_toml_survive() {
        let scratch = Scratch::new(&std::env::temp_dir()).unwrap();
        let config = scratch.0.join("config.toml");
        let before =
            "# Retain this comment\nmodel = \"keep\"\n\n[mcp_servers.old]\ncommand = \"old\"\n";
        fs::write(&config, before).unwrap();
        let stdio = serde_json::from_value::<Draft>(json!({
            "type": "stdio", "command": "command", "args": ["-x", "two words", ""],
            "cwd": "/some/folder", "env": {"A": "a=b", "INHERIT": "${INHERIT}"}
        }))
        .unwrap()
        .definition()
        .unwrap();
        let remote = serde_json::from_value::<Draft>(json!({
            "type": "remote", "transport": "http", "url": "https://example.test/mcp",
            "headers": {"X-Static": "literal", "X-Env": "${HEADER_TOKEN}"}, "bearer_env": "TOKEN"
        }))
        .unwrap()
        .definition()
        .unwrap();
        insert_codex(&config, "stdio", &to_codex(&stdio).unwrap()).unwrap();
        insert_codex(&config, "remote", &to_codex(&remote).unwrap()).unwrap();
        let after = fs::read_to_string(&config).unwrap();
        assert!(after.contains(before.trim()));
        let doc = codex_doc(&after).unwrap();
        let server = &doc["mcp_servers"]["stdio"];
        assert_eq!(
            server["args"].as_array().unwrap().get(1).unwrap().as_str(),
            Some("two words")
        );
        assert_eq!(
            server["args"].as_array().unwrap().get(2).unwrap().as_str(),
            Some("")
        );
        assert_eq!(server["cwd"].as_str(), Some("/some/folder"));
        assert_eq!(server["env"]["A"].as_str(), Some("a=b"));
        assert_eq!(
            server["env_vars"]
                .as_array()
                .unwrap()
                .get(0)
                .unwrap()
                .as_str(),
            Some("INHERIT")
        );
        let server = &doc["mcp_servers"]["remote"];
        assert_eq!(server["bearer_token_env_var"].as_str(), Some("TOKEN"));
        assert_eq!(server["http_headers"]["X-Static"].as_str(), Some("literal"));
        assert_eq!(
            server["env_http_headers"]["X-Env"].as_str(),
            Some("HEADER_TOKEN")
        );
        assert_eq!(
            insert_codex(&config, "remote", &to_codex(&stdio).unwrap())
                .unwrap_err()
                .kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read_to_string(config).unwrap(), after);
        assert!(to_claude(&stdio).is_err());
    }

    #[test]
    fn codex_probe_checks_initialization_even_without_tools() {
        let reply = |server: Value| json!({"id": 2, "result": {"data": [server]}}).to_string();
        assert_eq!(
            codex_status(
                &reply(json!({"name": "a", "serverCapabilities": {}, "tools": {}})),
                "a"
            ),
            Some(ConnectionTest::Connected)
        );
        assert_eq!(
            codex_status(
                &reply(
                    json!({"name": "a", "serverCapabilities": null, "authStatus": "notLoggedIn"})
                ),
                "a"
            ),
            Some(ConnectionTest::NeedsAuth)
        );
        assert_eq!(
            codex_status(
                &reply(json!({"name": "a", "serverCapabilities": null})),
                "a"
            ),
            Some(ConnectionTest::Failed)
        );
        assert_eq!(
            codex_status(&reply(json!({"name": "a", "tools": {}})), "a"),
            Some(ConnectionTest::Unavailable)
        );
    }
}
