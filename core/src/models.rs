//! The models an agent can be told to use, for the Settings and Start pickers.
//!
//! Claude Code takes aliases and full ids, which aren't listed anywhere on disk, so they're
//! built in. Codex keeps the list its account can use in `~/.codex/models_cache.json`.

use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Model {
    /// What goes after `--model`.
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Models {
    pub claude: Vec<Model>,
    pub codex: Vec<Model>,
    /// What the local Ollama server has pulled (`ollama list`); empty if it isn't installed or running.
    pub ollama: Vec<Model>,
    pub subq: Vec<Model>,
    pub subq_configured: bool,
}

fn m(id: &str, label: &str) -> Model {
    Model { id: id.into(), label: label.into() }
}

pub fn claude() -> Vec<Model> {
    vec![
        m("opus", "Opus (latest)"),
        m("sonnet", "Sonnet (latest)"),
        m("haiku", "Haiku (latest)"),
        m("claude-fable-5-2", "Fable 5.2"),
        m("claude-opus-5-5", "Opus 5.5"),
        m("claude-sonnet-5-5", "Sonnet 5.5"),
        m("claude-haiku-5-5", "Haiku 5.5"),
    ]
}

/// The picker-visible models in Codex's cache, in its own order; empty when it has none.
pub fn codex(home: &Path) -> Vec<Model> {
    let Ok(text) = std::fs::read_to_string(home.join(".codex").join("models_cache.json")) else { return vec![] };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else { return vec![] };
    v["models"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|x| x["visibility"].as_str().unwrap_or("list") == "list")
                .filter_map(|x| {
                    let id = x["slug"].as_str()?;
                    Some(m(id, x["display_name"].as_str().unwrap_or(id)))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The model names in `ollama list` output: the first column after the header row.
pub fn parse_ollama(text: &str) -> Vec<Model> {
    text.lines().skip(1).filter_map(|l| l.split_whitespace().next()).map(|n| m(n, n)).collect()
}

/// The Ollama server's base URL from what's typed in Settings: `192.168.1.5`, `box:11500` or a
/// full URL. A bare address is `http://` on port 11434 (Ollama's own default). A URL with its
/// scheme typed keeps the scheme's own port (443 for `https://`), as Ollama's `OLLAMA_HOST` does:
/// a reverse proxy answers there, not on 11434. None / blank = this machine.
pub fn ollama_url(host: Option<&str>) -> String {
    let h = host.map(str::trim).filter(|h| !h.is_empty()).unwrap_or("localhost");
    let (scheme, rest, typed) = match h.split_once("://") {
        Some((s, r)) => (s.to_string(), r, true),
        None => ("http".to_string(), h, false),
    };
    let rest = rest.trim_end_matches('/');
    let authority = rest.split('/').next().unwrap_or(rest);
    // A port is a `:digits` ending that isn't inside an IPv6 `[..]` address.
    let has_port = authority.rsplit_once(':').is_some_and(|(a, p)| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) && (!a.contains(':') || a.ends_with(']')));
    let rest = if has_port || typed { rest.to_string() } else { format!("{authority}:11434{}", &rest[authority.len()..]) };
    format!("{scheme}://{rest}")
}

/// The model names in the JSON of Ollama's `/api/tags`.
pub fn parse_ollama_tags(json: &str) -> Vec<Model> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    v["models"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).map(|n| m(n, n)).collect()).unwrap_or_default()
}

/// What the Ollama server has pulled: a server set in Settings is asked over HTTP (`curl`, so a
/// remote box needs no local Ollama); the local one through `ollama list`.
pub fn ollama(home: &Path, host: Option<&str>) -> Vec<Model> {
    if host.is_some_and(|h| !h.trim().is_empty()) {
        let url = format!("{}/api/tags", ollama_url(host));
        let got = std::process::Command::new("curl").args(["-s", "-m", "4", &url]).output().ok().filter(|o| o.status.success()).map(|o| parse_ollama_tags(&String::from_utf8_lossy(&o.stdout)));
        if let Some(list) = got.filter(|l| !l.is_empty()) {
            return list;
        }
    }
    let Some(bin) = crate::deps::find_in("ollama", &crate::deps::search_dirs(home)) else { return vec![] };
    let mut cmd = std::process::Command::new(bin);
    cmd.arg("list");
    if host.is_some_and(|h| !h.trim().is_empty()) {
        cmd.env("OLLAMA_HOST", ollama_url(host));
    }
    cmd.output().ok().filter(|o| o.status.success()).map(|o| parse_ollama(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

/// What "Test connection" found out about a server (D39).
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize)]
pub struct OllamaTest {
    /// The address that was tried (after the defaults above).
    pub url: String,
    /// Ollama’s model catalog answers.
    pub ok: bool,
    /// What it looks like: "Ollama 0.40.21", "Ollama Herd 0.12.15 (Ollama 0.40.21)", "LM Studio", …
    pub kind: Option<String>,
    pub models: usize,
    pub version: Option<String>,
    pub ms: u64,
    /// What went wrong, in words.
    pub error: Option<String>,
    /// Plain diagnostic lines: what each probe found, what it means for Hot Swap.
    pub notes: Vec<String>,
    pub inference: Option<OllamaInference>,
    /// Herd fleet summary, populated only when /fleet/status is supported.
    pub herd_fleet: Option<HerdFleet>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct HerdFleet {
    pub total: usize,
    pub online: usize,
    pub ram_gb: f64,
    pub vram_gb: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OllamaInference {
    pub model: String,
    pub endpoint: &'static str,
    pub error: Option<String>,
}

/// One GET: HTTP status (0 = no answer), body, redirect target, curl's exit code.
#[derive(Debug, Default, Clone)]
struct Probe {
    code: u16,
    body: String,
    redirect: String,
    exit: i32,
}

impl Probe {
    fn json(&self) -> Option<serde_json::Value> {
        if self.code == 200 { serde_json::from_str(&self.body).ok() } else { None }
    }
}

fn probe(url: &str) -> Probe {
    run_probe(&mut std::process::Command::new("curl").args(["-q", "-s", "-m", "5"]), url)
}

fn run_probe(cmd: &mut std::process::Command, url: &str) -> Probe {
    let Some(o) = cmd.args(["-w", "\n%{http_code}\n%{redirect_url}", "--", url]).output().ok() else {
        return Probe { exit: -1, ..Probe::default() };
    };
    let text = String::from_utf8_lossy(&o.stdout).into_owned();
    let mut it = text.rsplitn(3, '\n');
    let redirect = it.next().unwrap_or("").trim().to_string();
    let code = it.next().and_then(|c| c.trim().parse().ok()).unwrap_or(0);
    Probe { code, body: it.next().unwrap_or("").to_string(), redirect, exit: o.status.code().unwrap_or(-1) }
}

/// What curl's exit code means for someone typing an address.
fn why_no_answer(exit: i32) -> &'static str {
    match exit {
        -1 => "curl isn't installed, so the test can't run",
        3 => "that isn't a valid address",
        6 => "the name doesn't resolve (typo, or a DNS/VPN problem)",
        7 => "the machine is there but nothing listens on that port (Ollama stopped, or the wrong port)",
        28 => "it timed out after 5 s (firewall, wrong IP, or the machine is off)",
        35 | 60 | 51 | 58 | 59 => "the HTTPS handshake or certificate failed (try http://, or check the certificate)",
        52 | 56 => "the connection opened but was dropped (an http/https mix-up, or a proxy rejecting it)",
        _ => "no answer",
    }
}

/// Ask the server at `host` (as typed, not yet saved) what it is and whether Hot Swap can use it:
/// Ollama's own API first, then the signatures of Herd and the usual servers used with or instead
/// of Ollama (OpenAI-compatible ones, LM Studio, llama.cpp, vLLM, LiteLLM, Open WebUI).
pub fn ollama_test(host: Option<&str>, inference: Option<(&str, Option<&str>)>) -> OllamaTest {
    let url = ollama_url(host);
    let t0 = std::time::Instant::now();
    let done = |mut r: OllamaTest| {
        r.ms = t0.elapsed().as_millis() as u64;
        r
    };
    let mut r = OllamaTest { url: url.clone(), ..OllamaTest::default() };
    let tags = probe(&format!("{url}/api/tags"));
    if tags.code == 0 {
        r.error = Some(format!("No answer at {url}: {}.", why_no_answer(tags.exit)));
        if tags.exit == 7 || tags.exit == 28 {
            r.notes.push("A bare address uses port 11434 (Ollama's default). Herd listens on 11435; behind a reverse proxy use https://name with no port.".into());
        }
        return done(r);
    }
    let n_tags = tags.json().filter(|v| v["models"].is_array()).map(|_| parse_ollama_tags(&tags.body).len());
    let Some((harness, preferred_model)) = inference else {
        r.ok = n_tags.is_some();
        r.models = n_tags.unwrap_or(0);
        if r.ok {
            let version = probe(&format!("{url}/api/version")).json();
            if let Some(h) = version.as_ref().and_then(|v| v["herd_version"].as_str()) {
                r.kind = Some(format!("Ollama Herd {h}"));
                // Herd only: the fleet endpoint summarises the whole herd.
                if let Some(fleet) = probe(&format!("{url}/fleet/status")).json() {
                    if let Some(nodes) = fleet["nodes"].as_array() {
                        let total = fleet["fleet"]["nodes_total"].as_u64().map(|n| n as usize).unwrap_or(nodes.len());
                        let online = fleet["fleet"]["nodes_online"].as_u64().map(|n| n as usize)
                            .unwrap_or_else(|| nodes.iter().filter(|n| n["status"] == "online").count());
                        let sum = |path: &[&str]| nodes.iter().filter_map(|n| path.iter().try_fold(n, |v, k| v.get(*k))?.as_f64()).sum();
                        r.herd_fleet = Some(HerdFleet { total, online, ram_gb: sum(&["hardware", "memory_total_gb"]), vram_gb: sum(&["memory", "gpu_total_gb"]) });
                    }
                }
            }
        } else {
            r.error = Some(if tags.code == 200 {
                "The server did not return an Ollama model list.".into()
            } else {
                format!("The model list returned HTTP {}.", tags.code)
            });
        }
        return done(r);
    };
    // The other probes are independent: ask them together.
    let paths = ["/api/version", "/v1/models", "/api/config", "/props", "/health", "/health/liveliness", "/api/v0/models", "/version"];
    let model = if n_tags.is_some() {
        preferred_model.filter(|m| !m.trim().is_empty()).map(str::to_string)
            .or_else(|| parse_ollama_tags(&tags.body).into_iter().next().map(|m| m.id))
    } else { None };
    let (got, checked): (Vec<Probe>, _) = std::thread::scope(|sc| {
        let hs: Vec<_> = paths.iter().map(|p| { let u = format!("{url}{p}"); sc.spawn(move || probe(&u)) }).collect();
        let inference = model.as_deref().map(|m| sc.spawn(|| check_inference(&url, m, harness)));
        (hs.into_iter().map(|h| h.join().unwrap_or_default()).collect(), inference.map(|h| h.join().expect("inference probe")))
    });
    r.inference = checked;
    let [ver, v1, webui, props, health, lite, lms, vversion] = <[Probe; 8]>::try_from(got).unwrap_or_default();
    let ollama_ver = ver.json().and_then(|v| v["version"].as_str().map(str::to_string));
    let herd_ver = ver.json().and_then(|v| v["herd_version"].as_str().map(str::to_string));
    let n_v1 = v1.json().and_then(|v| v["data"].as_array().map(|a| a.len()));
    r.version = ollama_ver.clone();

    let kind = if let (Some(h), Some(o)) = (&herd_ver, &ollama_ver) {
        Some(format!("Ollama Herd {h} (Ollama {o})"))
    } else if n_tags.is_some() && ollama_ver.is_some() {
        Some(format!("Ollama {}", ollama_ver.clone().unwrap_or_default()))
    } else if webui.json().is_some_and(|v| v["name"].as_str().is_some_and(|n| n.contains("WebUI"))) {
        Some("Open WebUI (a front end, not Ollama: point Hot Swap at the Ollama behind it)".into())
    } else if lite.code == 200 || (health.code == 200 && health.body.contains("alive")) {
        Some("LiteLLM proxy (OpenAI-style, no Ollama API)".into())
    } else if props.json().is_some_and(|v| v.get("default_generation_settings").is_some() || v.get("build_info").is_some()) {
        Some("llama.cpp server (OpenAI-style, no Ollama API)".into())
    } else if lms.json().is_some_and(|v| v.get("data").is_some()) {
        Some("LM Studio (OpenAI-style; its own port is usually 1234)".into())
    } else if vversion.json().is_some_and(|v| v["version"].is_string()) && ver.code != 200 {
        Some(format!("vLLM {} (OpenAI-style, no Ollama API)", vversion.json().and_then(|v| v["version"].as_str().map(str::to_string)).unwrap_or_default()))
    } else if n_v1.is_some() {
        Some("An OpenAI-compatible server (LocalAI, Jan, vLLM, …), not Ollama".into())
    } else {
        None
    };
    r.kind = kind;
    r.ok = n_tags.is_some();
    r.models = n_tags.unwrap_or(0);

    // What each probe means, in the order someone would ask.
    match tags.code {
        200 if n_tags.is_some() => r.notes.push(format!("Model list (/api/tags): {} model{}. This is what the pickers use.", r.models, if r.models == 1 { "" } else { "s" })),
        200 => r.notes.push("/api/tags answered, but not with Ollama's model list.".into()),
        301 | 302 | 307 | 308 => r.notes.push(format!("It redirects to {}: use that address{}.", if tags.redirect.is_empty() { "another one" } else { &tags.redirect }, if tags.redirect.starts_with("https") { " (https://, no port if a proxy)" } else { "" })),
        401 | 403 => r.notes.push(format!("HTTP {}: it wants a sign-in or API key, which Hot Swap can't send; allow this machine without one (or a trusted network).", tags.code)),
        404 => r.notes.push("/api/tags isn't there (404): not Ollama's API, or Ollama sits under a path prefix: add it to the address.".into()),
        502..=504 => r.notes.push(format!("HTTP {}: something (a proxy) answers, but Ollama behind it doesn't.", tags.code)),
        c => r.notes.push(format!("/api/tags answered HTTP {c}.")),
    }
    if let Some(h) = &herd_ver {
        r.notes.push(format!("Ollama Herd {h}: a router over several Ollama nodes. Its own port is 11435; the model list is the combined one."));
    }
    match n_v1 {
        Some(n) => r.notes.push(format!("OpenAI-style API (/v1/models): {n} model{}. Codex needs this for local models.", if n == 1 { "" } else { "s" })),
        None if r.ok => r.notes.push("/v1/models didn't answer: Codex on Ollama may not work through this address.".into()),
        None => {}
    }
    if r.ok && ollama_ver.is_none() {
        r.notes.push("It has /api/tags but no /api/version: an Ollama look-alike or an old build.".into());
    }
    if !r.ok && r.kind.is_some() {
        r.notes.push("Hot Swap lists models and starts Ollama runs through Ollama's own API (/api/tags, and /v1 for Codex); this server doesn't offer it, so point Hot Swap at an Ollama (or Herd).".into());
    }
    if !r.ok && r.kind.is_none() {
        r.error = Some("It answered, but not like Ollama or a server I recognise: is this the right address?".into());
    } else if !r.ok {
        r.error = Some("Reachable, but not Ollama's API.".into());
    }
    if (url.ends_with(":11434") || url.contains(":11434/")) && herd_ver.is_none() {
        r.notes.push("Port 11434 is plain Ollama. If you run Herd, it is on 11435 (or https://name through a proxy).".into());
    }
    if r.ok && r.inference.is_none() {
        r.notes.push("Generation was skipped because there is no model to test.".into());
    }
    done(r)
}

// A gateway may cache its model list while every inference worker is down.
// Probe only for explicit admin launches, with no project or user content.
pub fn ollama_ready(host: Option<&str>, model: &str, harness: &str) -> bool {
    check_inference(&ollama_url(host), model, harness).error.is_none()
}

fn check_inference(url: &str, model: &str, harness: &str) -> OllamaInference {
    let messages = serde_json::json!([{"role":"user","content":"Reply OK"}]);
    let (endpoint, payload) = match harness {
        "codex" => ("/v1/responses", serde_json::json!({"model":model,"input":"Reply OK","max_output_tokens":16,"stream":false})),
        "claude" => ("/v1/messages", serde_json::json!({"model":model,"messages":messages,"max_tokens":16,"stream":false})),
        _ => ("/api/chat", serde_json::json!({"model":model,"messages":messages,"options":{"num_predict":16},"keep_alive":"30m","stream":false})),
    };
    let mut result = OllamaInference { model: model.into(), endpoint, error: None };
    if model.trim().is_empty() || model.len() > 512 {
        result.error = Some("Invalid model name.".into());
        return result;
    }
    let mut cmd = std::process::Command::new("curl");
    cmd.args(["-q", "-s", "--max-time", "15", "--max-filesize", "1048576", "-H", "Content-Type: application/json"]);
    if harness == "claude" {
        cmd.args(["-H", "anthropic-version: 2023-06-01", "-H", "Authorization: Bearer ollama"]);
    }
    cmd.args(["--data", &payload.to_string()]);
    let reply = run_probe(&mut cmd, &format!("{url}{endpoint}"));
    let json = serde_json::from_str::<serde_json::Value>(&reply.body).ok();
    result.error = match reply.exit {
        28 => Some("Generation did not finish within 15 seconds.".into()),
        _ if reply.code == 0 => Some(format!("No answer: {}.", why_no_answer(reply.exit))),
        _ if reply.code != 200 => {
            let detail = json.as_ref().and_then(|v| v["error"].as_str().or_else(|| v["error"]["message"].as_str()))
                .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(240).collect::<String>());
            Some(match detail.filter(|s| !s.is_empty()) {
                Some(detail) => format!("HTTP {}: {detail}", reply.code),
                None => format!("HTTP {}", reply.code),
            })
        }
        0 if json.as_ref().is_some_and(|v| inference_reply(v, harness)) => None,
        _ => Some("The server did not return a valid model response.".into()),
    };
    result
}

fn inference_reply(v: &serde_json::Value, harness: &str) -> bool {
    if !v["error"].is_null() || matches!(v["status"].as_str(), Some("failed" | "cancelled")) {
        return false;
    }
    match harness {
        "codex" => v["output"].as_array().is_some_and(|a| !a.is_empty()),
        "claude" => v["content"].as_array().is_some_and(|a| !a.is_empty()),
        _ => v["done"].as_bool() == Some(true) && v["message"]["role"].as_str() == Some("assistant"),
    }
}

pub fn list(home: &Path, ollama_host: Option<&str>, data: &Path) -> Models {
    Models {
        claude: claude(), codex: codex(home), ollama: ollama(home, ollama_host),
        subq: vec![m(crate::subq::MODEL, "Savant (latest)")],
        subq_configured: crate::subq::configured(data),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inference_requires_a_model_response() {
        let reply = |body: &str, harness| serde_json::from_str(body).is_ok_and(|v| inference_reply(&v, harness));
        assert!(!reply(r#"{"models":[{"name":"qwen"}]}"#, "codex"));
        assert!(!reply(r#"{"error":{"message":"All connection attempts failed"}}"#, "codex"));
        assert!(!reply("<html>bad gateway</html>", "claude"));
        assert!(reply(r#"{"status":"completed","output":[{"type":"message"}]}"#, "codex"));
        assert!(reply(r#"{"content":[{"type":"text","text":"OK"}]}"#, "claude"));
        assert!(reply(r#"{"done":true,"message":{"role":"assistant","content":"OK"}}"#, "ollama"));
        assert!(!reply(r#"{"done":false,"message":{"role":"assistant","content":"OK"}}"#, "ollama"));
    }

    #[test]
    fn ollama_server_urls_are_completed() {
        assert_eq!(ollama_url(None), "http://localhost:11434");
        assert_eq!(ollama_url(Some("  ")), "http://localhost:11434");
        assert_eq!(ollama_url(Some("192.168.1.5")), "http://192.168.1.5:11434");
        assert_eq!(ollama_url(Some("box:11500")), "http://box:11500");
        // A typed scheme keeps its own port: https is 443 behind a reverse proxy, never 11434.
        assert_eq!(ollama_url(Some("https://gpu.example.com/")), "https://gpu.example.com");
        assert_eq!(ollama_url(Some("https://gpu.example.com:8443")), "https://gpu.example.com:8443");
        assert_eq!(ollama_url(Some("http://box")), "http://box");
        assert_eq!(ollama_url(Some("https://gpu.example.com/ollama/")), "https://gpu.example.com/ollama");
        assert_eq!(ollama_url(Some("gpu.example.com")), "http://gpu.example.com:11434");
        assert_eq!(ollama_url(Some("http://10.0.0.2:8080/")), "http://10.0.0.2:8080");
        assert_eq!(ollama_url(Some("[::1]")), "http://[::1]:11434");
        assert_eq!(ollama_url(Some("[::1]:9")), "http://[::1]:9");
        let tags = parse_ollama_tags(r#"{"models":[{"name":"qwen3:8b"},{"name":"llama3"}]}"#);
        assert_eq!(tags.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["qwen3:8b", "llama3"]);
        assert!(parse_ollama_tags("nope").is_empty());
    }

    #[test]
    fn reads_ollama_list_output() {
        let out = "NAME            ID      SIZE    MODIFIED\nqwen3:8b        abc     5.2 GB  2 days ago\ngpt-oss:20b     def     13 GB   1 week ago\n";
        let ids: Vec<_> = parse_ollama(out).into_iter().map(|x| x.id).collect();
        assert_eq!(ids, ["qwen3:8b", "gpt-oss:20b"]);
        assert!(parse_ollama("").is_empty());
    }

    #[test]
    fn reads_listed_codex_models_only() {
        let dir = std::env::temp_dir().join(format!("hs-models-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(".codex")).unwrap();
        std::fs::write(
            dir.join(".codex/models_cache.json"),
            r#"{"models":[{"slug":"a","display_name":"A","visibility":"list"},{"slug":"b","visibility":"hide"},{"slug":"c"}]}"#,
        )
        .unwrap();
        let ids: Vec<_> = codex(&dir).into_iter().map(|x| x.id).collect();
        assert_eq!(ids, ["a", "c"]);
        assert!(codex(&dir.join("none")).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
