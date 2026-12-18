//! The glue `#[command]` generates calls into: a request, a reply, the command registry.
use std::collections::HashMap;
use std::future::Future;
use std::marker::PhantomData;
use std::pin::Pin;
use std::sync::LazyLock;

use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

use crate::tauri::ipc::{Channel, InvokeBody, Request};

pub type Fut = Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>;

/// One command, as `#[command]` registers it.
pub struct Cmd {
    pub name: &'static str,
    pub call: fn(&'static crate::App, Req) -> Fut,
}

inventory::collect!(Cmd);

static COMMANDS: LazyLock<HashMap<&'static str, fn(&'static crate::App, Req) -> Fut>> =
    LazyLock::new(|| inventory::iter::<Cmd>.into_iter().map(|c| (c.name, c.call)).collect());

pub fn names() -> Vec<&'static str> {
    let mut v: Vec<_> = COMMANDS.keys().copied().collect();
    v.sort_unstable();
    v
}

/// Run command `name`, as Tauri's invoke does.
pub async fn dispatch(app: &'static crate::App, name: &str, req: Req) -> Result<Value, String> {
    match COMMANDS.get(name) {
        Some(call) => call(app, req).await,
        None => Err(format!("unknown command {name}")),
    }
}

/// A call's input: JSON arguments, or a raw body with headers, and a stream when it came over a
/// WebSocket.
#[derive(Default)]
pub struct Req {
    pub args: Value,
    pub raw: Option<Vec<u8>>,
    pub headers: axum::http::HeaderMap,
    pub channel: Option<Channel>,
}

impl Req {
    pub fn json(args: Value) -> Req {
        Req { args, ..Default::default() }
    }

    pub fn arg<T: DeserializeOwned>(&self, key: &str) -> Result<T, String> {
        let v = self.args.get(key).cloned().unwrap_or(Value::Null);
        serde_json::from_value(v).map_err(|e| format!("bad argument `{key}`: {e}"))
    }

    pub fn channel(&self) -> Result<Channel, String> {
        self.channel.clone().ok_or_else(|| "this command streams: call it over /api/channel".into())
    }

    pub fn request(&self) -> Request<'static> {
        let body = match &self.raw {
            Some(b) => InvokeBody::Raw(b.clone()),
            None => InvokeBody::Json(self.args.clone()),
        };
        Request { body, headers: self.headers.clone(), _p: PhantomData }
    }
}

pub fn from_result<T: Serialize>(r: Result<T, String>) -> Result<Value, String> {
    r.and_then(from_value)
}

pub fn from_value<T: Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

/// A sync command, off the async threads (Tauri keeps them off its event loop too).
pub async fn blocking<F>(f: F) -> Result<Value, String>
where
    F: FnOnce() -> Result<Value, String> + Send + 'static,
{
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())?
}
