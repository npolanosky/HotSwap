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
/// full URL. A missing scheme is `http://`, a missing port 11434. None / blank = this machine.
pub fn ollama_url(host: Option<&str>) -> String {
    let h = host.map(str::trim).filter(|h| !h.is_empty()).unwrap_or("localhost");
    let (scheme, rest) = match h.split_once("://") {
        Some((s, r)) => (s.to_string(), r),
        None => ("http".to_string(), h),
    };
    let rest = rest.trim_end_matches('/');
    let authority = rest.split('/').next().unwrap_or(rest);
    // A port is a `:digits` ending that isn't inside an IPv6 `[..]` address.
    let has_port = authority.rsplit_once(':').is_some_and(|(a, p)| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) && (!a.contains(':') || a.ends_with(']')));
    let rest = if has_port { rest.to_string() } else { format!("{authority}:11434{}", &rest[authority.len()..]) };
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

pub fn list(home: &Path, ollama_host: Option<&str>) -> Models {
    Models { claude: claude(), codex: codex(home), ollama: ollama(home, ollama_host) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ollama_server_urls_are_completed() {
        assert_eq!(ollama_url(None), "http://localhost:11434");
        assert_eq!(ollama_url(Some("  ")), "http://localhost:11434");
        assert_eq!(ollama_url(Some("192.168.1.5")), "http://192.168.1.5:11434");
        assert_eq!(ollama_url(Some("box:11500")), "http://box:11500");
        assert_eq!(ollama_url(Some("https://gpu.example.com/")), "https://gpu.example.com:11434");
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
