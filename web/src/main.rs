// Hot Swap as a web server. The desktop app's commands (app/src-tauri/src/commands.rs) are
// compiled here unchanged, against the small `tauri` stand-in below, and served over HTTP: the
// same front end then runs in any browser, with `api.js` switching to fetch and WebSockets.
//
//   hotswap-web [--host 0.0.0.0] [--port 8655] [--dist <folder>] [--no-auth]
//
// Settings come from $HOTSWAP_WEB_HOME/config.json when set (an installed server; see
// tools/web/install.sh), and flags override them. `hotswap-web log|ask|…` is the agents' CLI,
// as with the desktop binary.
#![allow(dead_code)]

mod server;
mod web;

/// What `commands.rs` needs from Tauri, and no more.
mod tauri {
    pub use hotswap_web_macros::command;

    /// The app, as a command sees it.
    pub struct State<'a, T>(pub &'a T);

    impl<T> std::ops::Deref for State<'_, T> {
        type Target = T;
        fn deref(&self) -> &T {
            self.0
        }
    }

    impl<T> Clone for State<'_, T> {
        fn clone(&self) -> Self {
            *self
        }
    }
    impl<T> Copy for State<'_, T> {}

    pub mod async_runtime {
        pub fn spawn_blocking<F, R>(f: F) -> tokio::task::JoinHandle<R>
        where
            F: FnOnce() -> R + Send + 'static,
            R: Send + 'static,
        {
            tokio::task::spawn_blocking(f)
        }
    }

    pub mod ipc {
        use std::marker::PhantomData;

        pub enum InvokeResponseBody {
            Json(String),
            Raw(Vec<u8>),
        }

        /// A stream to the page: messages go out on the request's WebSocket.
        #[derive(Clone)]
        pub struct Channel(pub tokio::sync::mpsc::UnboundedSender<InvokeResponseBody>);

        impl Channel {
            pub fn send(&self, body: InvokeResponseBody) -> Result<(), String> {
                self.0.send(body).map_err(|_| "the page went away".to_string())
            }
        }

        pub enum InvokeBody {
            Json(serde_json::Value),
            Raw(Vec<u8>),
        }

        pub struct Request<'a> {
            pub(crate) body: InvokeBody,
            pub(crate) headers: axum::http::HeaderMap,
            pub(crate) _p: PhantomData<&'a ()>,
        }

        impl Request<'_> {
            pub fn body(&self) -> &InvokeBody {
                &self.body
            }
            pub fn headers(&self) -> &axum::http::HeaderMap {
                &self.headers
            }
        }
    }
}

include!("../../app/src-tauri/src/commands.rs");

fn main() {
    hotswap_core::cli::run_if_command();
    hotswap_core::deps::fix_path(&home());
    let opts = server::Options::load();
    let store = Store::open(&default_data_dir()).expect("could not open the Hot Swap data dir");
    let settings_root = store.state.settings.projects_root.clone();
    let root = hotswap_core::resolve_root(settings_root.as_deref());
    hotswap_core::irc::spawn(store.dir());
    hotswap_core::limits::spawn_watchdog(store.dir().to_path_buf(), root.clone(), home());
    hotswap_core::unstick::spawn_declutter(store.dir().to_path_buf(), root.clone());
    let app: &'static App = Box::leak(Box::new(App {
        store: Mutex::new(store),
        root,
        terms: Mutex::default(),
    }));
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("could not start the async runtime")
        .block_on(server::run(app, opts));
}
