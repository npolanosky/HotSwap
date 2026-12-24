//! SubQ Savant's Chat Completions API for the built-in agent loop (`local_agent`), as its docs
//! ask (docs.subq.ai, "Chat Completions" and "Function calling"):
//! - sampling is fixed and `max_tokens` counts reasoning, so neither is sent;
//! - each reply's encrypted `reasoning` goes back unchanged, or the model loses its train of thought;
//! - one `prompt_cache_key` per session, and strict tool schemas;
//! - a stream without `[DONE]` failed; 429 and 5xx are retried, `Retry-After` first.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::{json, Value};

/// Savant's window (input and output share it).
pub const CONTEXT: u64 = 4_000_000;
const RETRIES: u32 = 5;
/// A longer `Retry-After` than this is reported instead of waited out.
const MAX_WAIT: u64 = 300;

#[derive(Debug, PartialEq)]
enum Fail {
    /// Worth sending again, after this many seconds if the API said so.
    Retry(String, Option<u64>),
    /// The conversation no longer fits the window.
    Full(String),
    Fatal(String),
}

/// Strict mode wants every property listed as required and no others; an optional one allows null.
fn strict_tools(mut tools: Value) -> Value {
    for t in tools.as_array_mut().into_iter().flatten() {
        let f = &mut t["function"];
        f["strict"] = json!(true);
        let p = &mut f["parameters"];
        let required: Vec<String> = p["required"].as_array().into_iter().flatten().filter_map(|r| r.as_str().map(str::to_string)).collect();
        let mut all = Vec::new();
        for (name, prop) in p["properties"].as_object_mut().into_iter().flatten() {
            if !required.contains(name) {
                prop["type"] = json!([prop["type"].take(), "null"]);
            }
            all.push(name.clone());
        }
        p["required"] = json!(all);
        p["additionalProperties"] = json!(false);
    }
    tools
}

/// `reasoning` stays on each assistant message; only the loop's own `tool_name` is taken off.
fn body(model: &str, session: &str, messages: &[Value], tools: Value) -> Value {
    let messages: Vec<Value> = messages.iter().map(|m| {
        let mut m = m.clone();
        if let Some(o) = m.as_object_mut() {
            o.remove("tool_name");
        }
        m
    }).collect();
    json!({
        "model": model, "messages": messages, "tools": strict_tools(tools), "stream": true,
        "reasoning_effort": "high", "prompt_cache_key": session
    })
}

fn failure(status: u16, after: Option<u64>, body: &str) -> Fail {
    let v: Value = serde_json::from_str(body).unwrap_or_default();
    let code = v["error"]["code"].as_str().unwrap_or("");
    let said = v["error"]["message"].as_str().map(str::to_string).unwrap_or_else(|| crate::local_agent::clip(body.trim(), 300));
    let msg = format!("{} (HTTP {status}{}{code})", if said.is_empty() { "no details" } else { &said }, if code.is_empty() { "" } else { ", " });
    match status {
        _ if code == "context_length_exceeded" => Fail::Full(msg),
        429 | 500..=599 => Fail::Retry(msg, after),
        _ => Fail::Fatal(msg),
    }
}

/// curl's `-i` output: headers, then server-sent events (or a JSON error).
fn read_reply(mut r: impl BufRead, show: &mut dyn FnMut(&str)) -> Result<(Value, Option<u64>), Fail> {
    let lost = |e: std::io::Error| Fail::Retry(format!("the connection was lost: {e}"), None);
    let (mut status, mut after) = (0u16, None);
    let mut line = String::new();
    // A proxy's reply or "100 Continue" can come before the real headers.
    while status < 200 {
        line.clear();
        if r.read_line(&mut line).map_err(lost)? == 0 {
            return Err(Fail::Retry("no answer".into(), None));
        }
        let Some(s) = line.strip_prefix("HTTP/").and_then(|l| l.split_whitespace().nth(1)?.parse().ok()) else { continue };
        let proxy = line.to_ascii_lowercase().contains("connection established");
        after = None;
        loop {
            line.clear();
            if r.read_line(&mut line).map_err(lost)? == 0 || line.trim().is_empty() {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                if k.eq_ignore_ascii_case("retry-after") {
                    after = v.trim().parse().ok();
                }
            }
        }
        status = if proxy { 0 } else { s };
    }
    if status != 200 {
        let mut text = Vec::new();
        let _ = r.read_to_end(&mut text);
        return Err(failure(status, after, &String::from_utf8_lossy(&text)));
    }

    let (mut content, mut reasoning, mut finish, mut tokens, mut done) = (String::new(), None, String::new(), None, false);
    let mut calls: Vec<Value> = Vec::new();
    for line in r.lines() {
        let line = line.map_err(lost)?;
        let Some(payload) = line.strip_prefix("data:").map(str::trim) else { continue };
        if payload == "[DONE]" {
            done = true;
            break;
        }
        let Ok(v) = serde_json::from_str::<Value>(payload) else { continue };
        if let Some(t) = v["usage"]["total_tokens"].as_u64() {
            tokens = Some(t);
        }
        let choice = &v["choices"][0];
        if let Some(f) = choice["finish_reason"].as_str() {
            finish = f.to_string();
        }
        let d = &choice["delta"];
        // Whole in one delta (null until then), so it's set, not appended.
        if let Some(t) = d["reasoning"].as_str() {
            reasoning = Some(t.to_string());
        }
        if let Some(t) = d["content"].as_str() {
            show(t);
            content.push_str(t);
        }
        for tc in d["tool_calls"].as_array().into_iter().flatten() {
            let i = tc["index"].as_u64().unwrap_or(0) as usize;
            if i > 255 {
                continue;
            }
            while calls.len() <= i {
                calls.push(json!({ "id": format!("call_{}", uuid::Uuid::new_v4().simple()), "type": "function", "function": { "name": "", "arguments": "" } }));
            }
            let c = &mut calls[i];
            if let Some(id) = tc["id"].as_str().filter(|s| !s.is_empty()) {
                c["id"] = json!(id);
            }
            for k in ["name", "arguments"] {
                if let Some(t) = tc["function"][k].as_str() {
                    let cur = c["function"][k].as_str().unwrap_or("").to_string();
                    c["function"][k] = json!(cur + t);
                }
            }
        }
    }
    if !done {
        return Err(Fail::Retry("the reply was cut off".into(), None));
    }
    // No max_tokens is sent, so "length" means the window is full; a call in it may be half-written.
    if finish == "length" {
        return Err(Fail::Full("the reply ran out of context".into()));
    }
    if content.is_empty() && calls.is_empty() {
        return Err(Fail::Fatal(format!("the reply had no text or tool call (finish reason: {})", if finish.is_empty() { "none" } else { &finish })));
    }
    let mut msg = json!({ "role": "assistant", "content": content });
    if !calls.is_empty() {
        if content.is_empty() {
            msg["content"] = Value::Null;
        }
        msg["tool_calls"] = Value::Array(calls);
    }
    if let Some(r) = reasoning {
        msg["reasoning"] = json!(r);
    }
    Ok((msg, tokens))
}

/// One request. The key goes to curl on stdin and the body through a private temp file, so
/// neither is on a command line.
fn send(data: &Path, body: &Value, show: &mut dyn FnMut(&str)) -> Result<(Value, Option<u64>), Fail> {
    let key = crate::subq::credential(data).map_err(|e| Fail::Fatal(e.to_string()))?;
    let tmp = data.join("local").join(format!(".req-{}.json", uuid::Uuid::new_v4()));
    let mut o = fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let result = match o.open(&tmp).and_then(|mut f| f.write_all(body.to_string().as_bytes())) {
        Ok(()) => curl(&tmp, &key, show),
        Err(e) => Err(Fail::Fatal(format!("can't write the request: {e}"))),
    };
    let _ = fs::remove_file(&tmp);
    result
}

fn curl(body: &Path, key: &str, show: &mut dyn FnMut(&str)) -> Result<(Value, Option<u64>), Fail> {
    let mut child = Command::new("curl")
        // SubQ drops idle connections after five minutes; ten silent ones mean this one is dead.
        .args(["--disable", "-sS", "-N", "-i", "--connect-timeout", "10", "--speed-limit", "1", "--speed-time", "600"])
        .args(["-H", "Content-Type: application/json", "--header", "@-", "--data-binary"])
        .arg(format!("@{}", body.display()))
        .arg(format!("{}/chat/completions", crate::subq::BASE_URL))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Fail::Fatal(format!("can't run curl: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = writeln!(stdin, "Authorization: Bearer {key}");
    }
    let result = match child.stdout.take() {
        Some(out) => read_reply(BufReader::new(out), show),
        None => Err(Fail::Fatal("curl has no stdout".into())),
    };
    let mut err = String::new();
    if let Some(mut e) = child.stderr.take() {
        let _ = e.read_to_string(&mut err);
    }
    let _ = child.wait();
    match result {
        Err(Fail::Retry(m, after)) if !err.trim().is_empty() => Err(Fail::Retry(format!("{m}: {}", err.trim()), after)),
        r => r,
    }
}

/// Seconds before retry `n` (from 0): what the API asked for, else doubling from 2 s, plus jitter.
fn wait(n: u32, after: Option<u64>) -> Duration {
    let jitter = u64::from(uuid::Uuid::new_v4().as_bytes()[0]) * 4; // up to ~1 s
    Duration::from_secs(after.unwrap_or(2 << n)) + Duration::from_millis(jitter)
}

/// One model turn, with retries. `show` gets the text as it arrives, `note` what went wrong on
/// the way. Returns the assistant message to keep and the tokens used, if reported.
pub fn chat(data: &Path, model: &str, session: &str, messages: &mut [Value], tools: Value, show: &mut dyn FnMut(&str), note: &mut dyn FnMut(&str)) -> Result<(Value, Option<u64>), String> {
    let (mut tries, mut trimmed) = (0, false);
    loop {
        match send(data, &body(model, session, messages, tools.clone()), show) {
            Ok(r) => return Ok(r),
            Err(Fail::Retry(m, after)) if tries < RETRIES && after.is_none_or(|s| s <= MAX_WAIT) => {
                let d = wait(tries, after);
                tries += 1;
                note(&format!("SubQ: {m}. Trying again in {} s ({tries}/{RETRIES}).", d.as_secs()));
                std::thread::sleep(d);
            }
            Err(Fail::Retry(m, Some(s))) => return Err(format!("{m}. SubQ asks to wait {s} s; send a message to try again.")),
            Err(Fail::Full(m)) if !trimmed => {
                trimmed = true;
                let before = messages.to_vec();
                crate::local_agent::trim(messages, CONTEXT / 2, Some(CONTEXT));
                if messages == before.as_slice() {
                    return Err(m);
                }
                note(&format!("SubQ: {m}. Leaving out old output and trying again."));
            }
            Err(Fail::Retry(m, _) | Fail::Full(m) | Fail::Fatal(m)) => return Err(m),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(s: &str) -> Result<(Value, Option<u64>), Fail> {
        read_reply(s.as_bytes(), &mut |_| {})
    }

    #[test]
    fn request_follows_the_documented_limits() {
        let tools = json!([{ "type": "function", "function": { "name": "read", "parameters": { "type": "object",
            "properties": { "path": { "type": "string" }, "limit": { "type": "integer" } }, "required": ["path"] } } }]);
        let b = body("subq-savant-latest", "s1", &[
            json!({ "role": "assistant", "content": null, "reasoning": "rt1.x", "tool_calls": [] }),
            json!({ "role": "tool", "tool_name": "read", "tool_call_id": "c1", "content": "x" }),
        ], tools);
        // Fixed (temperature), counts reasoning (max_tokens) or undocumented.
        for k in ["temperature", "top_p", "max_tokens", "stream_options"] {
            assert!(b.get(k).is_none(), "{k}");
        }
        assert_eq!((&b["stream"], &b["prompt_cache_key"], &b["reasoning_effort"]), (&json!(true), &json!("s1"), &json!("high")));
        assert_eq!(b["messages"][0]["reasoning"], "rt1.x");
        assert!(b["messages"][1].get("tool_name").is_none());
        let f = &b["tools"][0]["function"];
        assert_eq!((&f["strict"], &f["parameters"]["additionalProperties"]), (&json!(true), &json!(false)));
        assert_eq!(f["parameters"]["required"].as_array().unwrap().len(), 2);
        assert_eq!(f["parameters"]["properties"]["path"]["type"], "string");
        assert_eq!(f["parameters"]["properties"]["limit"]["type"], json!(["integer", "null"]));
    }

    #[test]
    fn stream_keeps_reasoning_and_joins_parallel_calls() {
        let (m, _) = read(concat!(
            "HTTP/1.1 100 Continue\r\n\r\nHTTP/2 200\r\ncontent-type: text/event-stream\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"reasoning\":null}}]}\n\n: ping\n\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning\":\"rt1.abc\",\"tool_calls\":[{\"index\":0,\"id\":\"a\",\"function\":{\"name\":\"read\",\"arguments\":\"{\\\"p\\\"\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"reasoning\":null,\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\":1}\"}},{\"index\":1,\"id\":\"b\",\"function\":{\"name\":\"list\",\"arguments\":\"{}\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: {\"choices\":[]}\n\ndata: [DONE]\n\n")).unwrap();
        assert_eq!((&m["reasoning"], &m["content"]), (&json!("rt1.abc"), &Value::Null));
        assert_eq!(m["tool_calls"][0]["function"]["arguments"], "{\"p\":1}");
        assert_eq!((&m["tool_calls"][0]["id"], &m["tool_calls"][1]["id"]), (&json!("a"), &json!("b")));
    }

    #[test]
    fn failures_are_sorted_into_retry_trim_and_stop() {
        let err = |status: &str, code: &str| read(&format!("HTTP/2 {status}\r\nRetry-After: 7\r\n\r\n{{\"error\":{{\"message\":\"m\",\"code\":\"{code}\"}}}}")).unwrap_err();
        assert_eq!(err("429", "rate_limit_exceeded"), Fail::Retry("m (HTTP 429, rate_limit_exceeded)".into(), Some(7)));
        assert!(matches!(err("529", "model_overloaded"), Fail::Retry(..)));
        assert!(matches!(err("400", "context_length_exceeded"), Fail::Full(_)));
        for (s, c) in [("400", "unsupported_value"), ("401", "invalid_api_key"), ("402", "insufficient_credits")] {
            assert!(matches!(err(s, c), Fail::Fatal(_)), "{c}");
        }
        let ok = "HTTP/2 200\r\n\r\n";
        let text = "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n";
        assert!(matches!(read(&format!("{ok}{text}")), Err(Fail::Retry(..)))); // no [DONE]
        assert!(matches!(read(&format!("{ok}{text}data: {{\"choices\":[{{\"delta\":{{}},\"finish_reason\":\"length\"}}]}}\n\ndata: [DONE]\n")), Err(Fail::Full(_))));
        assert!(matches!(read(&format!("{ok}data: [DONE]\n")), Err(Fail::Fatal(_))));
        assert!(matches!(read(""), Err(Fail::Retry(..))));
        assert_eq!(read(&format!("{ok}{text}data: [DONE]\n")).unwrap().0["content"], "hi");
    }

    #[test]
    fn waits_for_retry_after_or_backs_off() {
        assert_eq!(wait(0, Some(30)).as_secs(), 30);
        assert_eq!((wait(0, None).as_secs(), wait(3, None).as_secs()), (2, 16));
    }
}
