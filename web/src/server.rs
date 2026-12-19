//! HTTP side: sign-in, the command endpoints, the page itself, and installed-release updates.
//!
//!   POST /api/invoke/<command>     JSON arguments in, JSON result out (400 + {"error"} on failure);
//!                                  a non-JSON body arrives as the raw body, as Tauri's raw invoke
//!   GET  /api/channel/<command>    WebSocket for streaming commands (term_open): the first text
//!                                  frame is {"ok"} or {"error"}, then the stream (binary = bytes,
//!                                  text = JSON). Text sent up is typed into the terminal.
//!   GET  /api/_server              this server: release, updates, auto-update
//!   POST /api/_server/install      {"id"}: switch to that release and restart
//!   POST /api/_server/restart     exit so the service manager starts the same release again
//!   POST /api/_server/auto         {"on"}: install new releases by themselves
use std::net::SocketAddr;
use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tower_http::services::{ServeDir, ServeFile};

use crate::tauri::ipc::{Channel, InvokeResponseBody};
use crate::web::{dispatch, Req};

const COOKIE: &str = "hotswap_token";

pub struct Options {
    pub host: String,
    pub port: u16,
    /// Empty: no sign-in (only for a server nobody else can reach).
    pub token: String,
    pub dist: PathBuf,
    /// The install folder (releases/, current, latest.json, config.json), when installed.
    pub home: Option<PathBuf>,
    /// This binary's release id (from release.json next to it), or "dev".
    pub release: String,
}

impl Options {
    pub fn load() -> Options {
        let home = std::env::var_os("HOTSWAP_WEB_HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
        let cfg = home.as_deref().map(read_config).unwrap_or(Value::Null);
        let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(FsPath::to_path_buf));
        let mut o = Options {
            host: cfg["host"].as_str().unwrap_or("127.0.0.1").to_string(),
            port: cfg["port"].as_u64().and_then(|p| u16::try_from(p).ok()).unwrap_or(8655),
            token: cfg["token"].as_str().unwrap_or("").to_string(),
            dist: std::env::var_os("HOTSWAP_WEB_DIST").map(PathBuf::from).unwrap_or_else(|| {
                exe_dir.as_ref().map(|d| d.join("dist")).filter(|d| d.join("index.html").is_file()).unwrap_or_else(|| PathBuf::from("app/dist"))
            }),
            release: exe_dir
                .as_ref()
                .and_then(|d| std::fs::read(d.join("release.json")).ok())
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| v["id"].as_str().map(String::from))
                .unwrap_or_else(|| "dev".into()),
            home,
        };
        let mut args = std::env::args().skip(1);
        while let Some(a) = args.next() {
            let mut val = |name: &str| args.next().unwrap_or_else(|| die(&format!("{name} needs a value")));
            match a.as_str() {
                "--host" => o.host = val("--host"),
                "--port" => o.port = val("--port").parse().unwrap_or_else(|_| die("--port: not a number")),
                "--dist" => o.dist = PathBuf::from(val("--dist")),
                "--no-auth" => o.token.clear(),
                "-h" | "--help" => {
                    println!("hotswap-web [--host 127.0.0.1] [--port 8655] [--dist app/dist] [--no-auth]\nSettings: $HOTSWAP_WEB_HOME/config.json; data: $HOTSWAP_DATA.");
                    std::process::exit(0);
                }
                _ => die(&format!("unknown argument {a}")),
            }
        }
        o
    }
}

fn die(msg: &str) -> ! {
    eprintln!("hotswap-web: {msg}");
    std::process::exit(2)
}

fn read_config(home: &FsPath) -> Value {
    std::fs::read(home.join("config.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

struct Shared {
    app: &'static crate::App,
    opts: Options,
}

type S = State<Arc<Shared>>;

pub async fn run(app: &'static crate::App, opts: Options) {
    if !opts.dist.join("index.html").is_file() {
        eprintln!("hotswap-web: no front end at {} (build it: cd app && npm run build, or pass --dist)", opts.dist.display());
    }
    let addr: SocketAddr = format!("{}:{}", opts.host, opts.port).parse().unwrap_or_else(|_| die("bad --host/--port"));
    let s = Arc::new(Shared { app, opts });
    if s.opts.home.is_some() {
        tokio::spawn(auto_update(s.clone()));
    }

    let assets = ServeDir::new(&s.opts.dist);
    let pwa = s.opts.dist.join("pwa");
    let router = Router::new()
        .route("/", get(index))
        .route("/index.html", get(index))
        .route("/api/invoke/{cmd}", post(invoke))
        .route("/api/channel/{cmd}", get(channel))
        .route("/api/_server", get(server_info))
        .route("/api/_server/install", post(server_install))
        .route("/api/_server/auto", post(server_auto))
        .route("/api/_server/restart", post(server_restart))
        .fallback_service(assets)
        .layer(middleware::from_fn_with_state(s.clone(), guard))
        .route("/login", get(login_page).post(login))
        // Browsers may fetch install metadata and icons without the sign-in cookie.
        .route_service("/pwa/manifest.webmanifest", ServeFile::new(pwa.join("manifest.webmanifest")))
        .route_service("/pwa/icon-192.png", ServeFile::new(pwa.join("icon-192.png")))
        .route_service("/pwa/icon-512.png", ServeFile::new(pwa.join("icon-512.png")))
        .layer(DefaultBodyLimit::max(64 << 20))
        .with_state(s.clone());

    let listener = tokio::net::TcpListener::bind(addr).await.unwrap_or_else(|e| die(&format!("can't listen on {addr}: {e}")));
    eprintln!(
        "hotswap-web {} on http://{addr} ({} commands, front end {}, {})",
        s.opts.release,
        crate::web::names().len(),
        s.opts.dist.display(),
        if s.opts.token.is_empty() { "NO sign-in" } else { "sign-in on" }
    );
    tokio::spawn(async {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("SIGTERM handler");
        tokio::select! { _ = term.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
        // Agents run in tmux, not here: nothing to wind down. Open terminal views end with us.
        std::process::exit(0);
    });
    axum::serve(listener, router).await.unwrap_or_else(|e| die(&e.to_string()));
}

// ---- sign-in -------------------------------------------------------------------------------

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn cookie_token(h: &HeaderMap) -> Option<String> {
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|kv| kv.trim().strip_prefix(&format!("{COOKIE}=")).map(String::from))
}

fn signed_in(s: &Shared, h: &HeaderMap) -> bool {
    if s.opts.token.is_empty() {
        return true;
    }
    let bearer = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "));
    bearer.or(cookie_token(h).as_deref()).is_some_and(|t| same(t, &s.opts.token))
}

/// A page from another site may not call in: its Origin must be this host.
fn same_origin(h: &HeaderMap) -> bool {
    let Some(origin) = h.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else { return true };
    let host = h.get("x-forwarded-host").or_else(|| h.get(header::HOST)).and_then(|v| v.to_str().ok()).unwrap_or("");
    origin.split_once("://").map(|(_, rest)| rest) == Some(host)
}

fn set_cookie(token: &str, h: &HeaderMap) -> HeaderValue {
    let secure = h.get("x-forwarded-proto").is_some_and(|v| v == "https");
    let v = format!("{COOKIE}={token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict{}", if secure { "; Secure" } else { "" });
    HeaderValue::from_str(&v).expect("token is URL-safe")
}

async fn guard(State(s): S, req: Request, next: Next) -> Response {
    let h = req.headers();
    if (req.method() != Method::GET || req.uri().path().starts_with("/api/channel/")) && !same_origin(h) {
        return (StatusCode::FORBIDDEN, "cross-origin request refused").into_response();
    }
    if signed_in(&s, h) {
        return next.run(req).await;
    }
    // A link with ?token=… signs this browser in and drops the token from the address.
    if let Some(t) = req.uri().query().and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("token="))) {
        if same(t, &s.opts.token) {
            let mut r = Redirect::to(req.uri().path()).into_response();
            r.headers_mut().insert(header::SET_COOKIE, set_cookie(t, h));
            return r;
        }
    }
    if req.uri().path().starts_with("/api/") {
        (StatusCode::UNAUTHORIZED, Json(json!({ "error": "signed out" }))).into_response()
    } else {
        Redirect::to("/login").into_response()
    }
}

async fn login_page(State(s): S, h: HeaderMap) -> Response {
    if signed_in(&s, &h) {
        return Redirect::to("/").into_response();
    }
    Html(LOGIN.replace("{{msg}}", "")).into_response()
}

#[derive(Deserialize)]
struct LoginForm {
    token: String,
}

async fn login(State(s): S, h: HeaderMap, Form(f): Form<LoginForm>) -> Response {
    let t = f.token.trim();
    if s.opts.token.is_empty() || !same(t, &s.opts.token) {
        tokio::time::sleep(Duration::from_millis(800)).await;
        return (StatusCode::UNAUTHORIZED, Html(LOGIN.replace("{{msg}}", "<p class=bad>That's not the token.</p>"))).into_response();
    }
    let mut r = Redirect::to("/").into_response();
    r.headers_mut().insert(header::SET_COOKIE, set_cookie(t, &h));
    r
}

const LOGIN: &str = r#"<!DOCTYPE html><html><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Hot Swap · sign in</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#121418;color:#d9dee7;font:15px system-ui,sans-serif}
form{background:#1a1d23;border:1px solid #2b3039;border-radius:10px;padding:28px;width:min(360px,86vw)}
h1{margin:0 0 6px;font-size:20px}p{color:#8b93a1;margin:0 0 18px;font-size:13px}.bad{color:#f07a7a}
input{box-sizing:border-box;width:100%;padding:10px;border-radius:6px;border:1px solid #2b3039;background:#121418;color:inherit;font:inherit}
button{margin-top:14px;width:100%;padding:10px;border:0;border-radius:6px;background:#6fd3c4;color:#0c0f12;font-weight:600;cursor:pointer}
</style></head><body><form method=post action=/login><h1>Hot Swap</h1>
<p>Paste the token from <code>config.json</code> in the server's install folder. This browser stays signed in for a year.</p>{{msg}}
<input name=token type=password autocomplete=current-password autofocus placeholder=Token><button>Sign in</button></form></body></html>"#;

// ---- commands ------------------------------------------------------------------------------

async fn index(State(s): S) -> Response {
    match tokio::fs::read(s.opts.dist.join("index.html")).await {
        Ok(b) => ([(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-cache")], b).into_response(),
        Err(_) => (StatusCode::SERVICE_UNAVAILABLE, "The front end isn't built: cd app && npm run build").into_response(),
    }
}

fn reply(r: Result<Value, String>) -> Response {
    match r {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e }))).into_response(),
    }
}

async fn invoke(State(s): S, Path(cmd): Path<String>, headers: HeaderMap, body: Bytes) -> Response {
    let json_body = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_none_or(|v| v.starts_with("application/json"));
    let req = if json_body {
        let args = if body.is_empty() {
            json!({})
        } else {
            match serde_json::from_slice(&body) {
                Ok(v) => v,
                Err(e) => return reply(Err(format!("bad JSON: {e}"))),
            }
        };
        Req::json(args)
    } else {
        Req { raw: Some(body.to_vec()), headers, ..Default::default() }
    };
    reply(dispatch(s.app, &cmd, req).await)
}

async fn channel(State(s): S, Path(cmd): Path<String>, Query(q): Query<std::collections::HashMap<String, String>>, ws: WebSocketUpgrade) -> Response {
    let args: Value = q.get("args").and_then(|a| serde_json::from_str(a).ok()).unwrap_or_else(|| json!({}));
    ws.on_upgrade(move |sock| stream(s, cmd, args, sock))
}

async fn stream(s: Arc<Shared>, cmd: String, args: Value, mut sock: WebSocket) {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let r = dispatch(s.app, &cmd, Req { args, channel: Some(Channel(tx)), ..Default::default() }).await;
    let first = match &r {
        Ok(v) => json!({ "ok": v }),
        Err(e) => json!({ "error": e }),
    };
    let term = if cmd == "term_open" { r.as_ref().ok().and_then(Value::as_u64) } else { None };
    if sock.send(Message::Text(first.to_string().into())).await.is_ok() && r.is_ok() {
        loop {
            tokio::select! {
                out = rx.recv() => {
                    let msg = match out {
                        Some(InvokeResponseBody::Raw(b)) => Message::Binary(b.into()),
                        Some(InvokeResponseBody::Json(j)) => Message::Text(j.into()),
                        None => break,
                    };
                    if sock.send(msg).await.is_err() { break; }
                }
                inc = sock.recv() => match inc {
                    // Keys typed into a terminal: one ordered stream, so fast typing can't reorder.
                    Some(Ok(Message::Text(t))) => if let Some(id) = term {
                        let _ = dispatch(s.app, "term_write", Req::json(json!({ "id": id, "data": t.as_str() }))).await;
                    },
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {}
                }
            }
        }
    }
    if let Some(id) = term {
        let _ = dispatch(s.app, "term_close", Req::json(json!({ "id": id }))).await;
    }
}

// ---- releases ------------------------------------------------------------------------------

fn read_json(p: &FsPath) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}

fn server_state(s: &Shared) -> Value {
    let Some(home) = &s.opts.home else {
        return json!({ "web": true, "installed": false, "release": s.opts.release });
    };
    let mut releases: Vec<Value> = std::fs::read_dir(home.join("releases"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|d| read_json(&d.path().join("release.json")))
        .collect();
    releases.sort_by(|a, b| b["built"].as_u64().cmp(&a["built"].as_u64()));
    let latest = read_json(&home.join("latest.json"));
    let latest_id = latest.as_ref().and_then(|l| l["id"].as_str()).unwrap_or("");
    let available = !latest_id.is_empty() && latest_id != s.opts.release && releases.iter().any(|r| r["id"] == latest_id);
    json!({
        "web": true,
        "installed": true,
        "release": s.opts.release,
        "latest": latest,
        "releases": releases,
        "update_available": available,
        "auto_update": read_config(home)["auto_update"].as_bool().unwrap_or(false),
        "home": home,
    })
}

async fn server_info(State(s): S) -> Response {
    Json(server_state(&s)).into_response()
}

/// Point `current` at release `id` and exit: systemd starts the new one (Restart=always).
fn install(s: &Shared, id: &str) -> Result<(), String> {
    let home = s.opts.home.as_ref().ok_or("this server isn't installed (no HOTSWAP_WEB_HOME)")?;
    if id.is_empty() || id.contains('/') || id.starts_with('.') || !home.join("releases").join(id).join("release.json").is_file() {
        return Err(format!("no release {id}"));
    }
    let tmp = home.join("current.new");
    let _ = std::fs::remove_file(&tmp);
    std::os::unix::fs::symlink(PathBuf::from("releases").join(id), &tmp).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, home.join("current")).map_err(|e| e.to_string())?;
    eprintln!("hotswap-web: installing {id}, restarting");
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(400)).await;
        std::process::exit(0);
    });
    Ok(())
}

#[derive(Deserialize)]
struct InstallReq {
    id: String,
}

async fn server_install(State(s): S, Json(r): Json<InstallReq>) -> Response {
    reply(install(&s, &r.id).map(|_| json!({ "restarting": true })))
}

/// Exit shortly after replying. Only an installed server runs under systemd (Restart=always),
/// so `supervised` tells the UI whether it will come back by itself.
async fn server_restart(State(s): S) -> Response {
    eprintln!("hotswap-web: restart requested");
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(400)).await;
        std::process::exit(0);
    });
    Json(json!({ "restarting": true, "supervised": s.opts.home.is_some() })).into_response()
}

#[derive(Deserialize)]
struct AutoReq {
    on: bool,
}

async fn server_auto(State(s): S, Json(r): Json<AutoReq>) -> Response {
    let res = (|| {
        let home = s.opts.home.as_ref().ok_or("this server isn't installed")?;
        let mut cfg = read_config(home);
        if !cfg.is_object() {
            cfg = json!({});
        }
        cfg["auto_update"] = json!(r.on);
        let tmp = home.join("config.json.new");
        let text = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
        {
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp).map_err(|e| e.to_string())?;
            f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
        std::fs::rename(&tmp, home.join("config.json")).map_err(|e| e.to_string())?;
        Ok::<_, String>(server_state(&s))
    })();
    reply(res)
}

/// With auto_update on, a newly published release is installed within a few seconds.
async fn auto_update(s: Arc<Shared>) {
    let mut tick = tokio::time::interval(Duration::from_secs(10));
    loop {
        tick.tick().await;
        let st = server_state(&s);
        if st["auto_update"] == true && st["update_available"] == true {
            if let Some(id) = st["latest"]["id"].as_str() {
                if let Err(e) = install(&s, id) {
                    eprintln!("hotswap-web: auto-update to {id} failed: {e}");
                } else {
                    return;
                }
            }
        }
    }
}
