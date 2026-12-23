//! SubQ Savant through Codex's custom Responses provider.
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{json, Value};

pub const MODEL: &str = "subq-savant-latest";
pub const BASE_URL: &str = "https://api.subq.ai/v1";
const KEY_FILE: &str = "subq-api-key";

fn key(value: &str) -> io::Result<&str> {
    let value = value.trim();
    if value.is_empty() || value.len() > 4096 || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(io::Error::other("Enter a valid SubQ API key"));
    }
    Ok(value)
}

pub(crate) fn credential(data: &Path) -> io::Result<String> {
    let value = fs::read_to_string(data.join(KEY_FILE))
        .map_err(|_| io::Error::other("Add your SubQ API key under Settings › Agents › SubQ"))?;
    Ok(key(&value)?.to_owned())
}

pub fn configured(data: &Path) -> bool {
    credential(data).is_ok()
}

fn replace(data: &Path, name: &str, content: &[u8]) -> io::Result<()> {
    let tmp = data.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let result = file.write_all(content);
    drop(file);
    let result = result.and_then(|()| fs::rename(&tmp, data.join(name)));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

/// The key never goes into settings, tmux arguments or a browser response.
pub fn save_key(data: &Path, value: Option<&str>) -> io::Result<()> {
    match value {
        Some(value) => replace(data, KEY_FILE, key(value)?.as_bytes()),
        None => match fs::remove_file(data.join(KEY_FILE)) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        },
    }
}

pub fn test(data: &Path) -> io::Result<()> {
    let key = credential(data)?;
    let mut child = Command::new("curl")
        .args([
            "--disable",
            "--silent",
            "--max-time",
            "10",
            "--output",
            "/dev/null",
            "--write-out",
            "%{http_code}",
            "--header",
            "@-",
            &format!("{BASE_URL}/models"),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| io::Error::other("The SubQ connection test needs curl"))?;
    let sent = writeln!(child.stdin.take().unwrap(), "Authorization: Bearer {key}");
    let output = child.wait_with_output()?;
    if sent.is_err() || !output.status.success() {
        return Err(io::Error::other("Could not reach the SubQ API"));
    }
    match output.stdout.as_slice() {
        b"200" => Ok(()),
        b"401" | b"403" => Err(io::Error::other(
            "SubQ rejected this key or its account permissions",
        )),
        b"429" => Err(io::Error::other("SubQ rate limit reached")),
        code => Err(io::Error::other(format!(
            "SubQ returned HTTP {}",
            String::from_utf8_lossy(code)
        ))),
    }
}

pub fn model(data: &Path, requested: Option<&str>) -> io::Result<String> {
    credential(data)?;
    let id = requested.filter(|m| !m.is_empty()).unwrap_or(MODEL);
    if !id.strip_prefix("subq-savant-").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix.len() <= 64
            && suffix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
    }) {
        return Err(io::Error::other("Choose a SubQ Savant model ID"));
    }
    Ok(id.to_owned())
}

fn catalog(bytes: &[u8], id: &str) -> io::Result<Value> {
    let mut bundled: Value = serde_json::from_slice(bytes)?;
    let m = bundled["models"]
        .get_mut(0)
        .and_then(Value::as_object_mut)
        .ok_or_else(|| io::Error::other("Codex did not provide a bundled model catalog"))?;
    // Use direct tools and standard Responses instead of inheriting Codex's Code Mode
    // and Responses Lite from the bundled model.
    for (field, value) in json!({
        "slug": id, "display_name": "SubQ Savant",
        "context_window": 4000000, "max_context_window": 4000000,
        "default_reasoning_level": "high",
        "supported_reasoning_levels": [
            {"effort":"low","description":"Fastest"},
            {"effort":"high","description":"Default"},
            {"effort":"max","description":"Deepest"}
        ],
        "service_tiers": [], "default_service_tier": null, "additional_speed_tiers": [],
        "tool_mode": "direct", "use_responses_lite": false,
        "apply_patch_tool_type": null, "supports_reasoning_summary_parameter": false,
        "support_verbosity": false
    })
    .as_object()
    .unwrap()
    {
        m.insert(field.clone(), value.clone());
    }
    Ok(json!({"models": [m]}))
}

pub fn launch_args(data: &Path, dir: &Path, model: &str) -> io::Result<(PathBuf, Vec<String>)> {
    let binary = codex()?;
    let output = Command::new(&binary)
        .args(["debug", "models", "--bundled"])
        .current_dir(dir)
        .output()?;
    if !output.status.success() {
        return Err(io::Error::other(
            "Update Codex to use SubQ (requires codex debug models --bundled)",
        ));
    }
    let name = format!("{model}-models.json");
    replace(
        data,
        &name,
        &serde_json::to_vec(&catalog(&output.stdout, model)?)?,
    )?;
    let path = serde_json::to_string(&data.join(name).to_string_lossy())?;
    let args = [
        "model_provider=\"subq\"".into(),
        "model_providers.subq.name=\"SubQ\"".into(),
        format!("model_providers.subq.base_url=\"{BASE_URL}\""),
        "model_providers.subq.env_key=\"SUBQ_API_KEY\"".into(),
        "model_providers.subq.wire_api=\"responses\"".into(),
        format!("model_catalog_json={path}"),
        "model_reasoning_effort=\"high\"".into(),
    ]
    .into_iter()
    .flat_map(|arg| ["-c".into(), arg])
    .collect();
    Ok((binary, args))
}

fn codex() -> io::Result<PathBuf> {
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    crate::deps::find_in("codex", &crate::deps::search_dirs(&home))
        .ok_or_else(|| io::Error::other("Install Codex to run SubQ"))
}

/// tmux's server may have been started from a different environment. Read the key in
/// the pane and pass it to Codex without putting it in the pane's command line.
pub(crate) fn exec(
    data: &Path,
    codex: &Path,
    args: impl Iterator<Item = std::ffi::OsString>,
) -> io::Result<()> {
    let mut cmd = Command::new(codex);
    cmd.env("SUBQ_API_KEY", credential(data)?)
        .env("HOTSWAP_PROVIDER", "subq")
        .env("HOTSWAP_DATA", data)
        .args(args);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(cmd.exec())
    }
    #[cfg(not(unix))]
    {
        std::process::exit(cmd.status()?.code().unwrap_or(1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn savant_catalog_replaces_provider_specific_capabilities() {
        let bundled = json!({"models": [{
            "slug": "gpt",
            "service_tiers": [1],
            "tool_mode": "code_mode_only",
            "use_responses_lite": true,
            "shell_type": "unified_exec",
            "supports_reasoning_summary_parameter": true,
        }]});
        let catalog = catalog(&serde_json::to_vec(&bundled).unwrap(), MODEL).unwrap();
        let model = &catalog["models"][0];
        assert_eq!(model["slug"], MODEL);
        assert_eq!(model["context_window"], 4_000_000);
        assert_eq!(model["service_tiers"], json!([]));
        assert_eq!(model["tool_mode"], "direct");
        assert_eq!(model["use_responses_lite"], false);
        assert_eq!(model["shell_type"], "unified_exec");
        assert_eq!(model["supports_reasoning_summary_parameter"], false);
        assert!(super::catalog(b"{\"models\":[]}", MODEL).is_err());
    }

    #[test]
    fn credential_is_private_and_model_is_validated_before_launch() {
        let dir = std::env::temp_dir().join(format!("hs-subq-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        assert!(model(&dir, None).is_err());
        assert!(save_key(&dir, Some("two words")).is_err());
        save_key(&dir, Some(" fixture-key ")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(dir.join(KEY_FILE))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        assert_eq!(model(&dir, None).unwrap(), MODEL);
        assert!(model(&dir, Some("subq-snap-latest")).is_err());
        assert!(model(&dir, Some("subq-savant-../../other")).is_err());
        save_key(&dir, None).unwrap();
        assert!(!configured(&dir));
        fs::remove_dir_all(dir).unwrap();
    }
}
