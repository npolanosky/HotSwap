# 0001: The web server compiles the desktop commands unchanged

Date: 2026-12-17

The Tauri commands live in `app/src-tauri/src/commands.rs`, pulled into `main.rs` with
`include!`. `web/` includes the same file against a small `tauri` stand-in module and a proc
macro (`web/macros`, `#[command]`) that registers each command for HTTP through `inventory`.
`app/src/api.js` switches to fetch/WebSocket when `window.__TAURI_INTERNALS__` is missing.

Why: every upstream command change reaches the web server with no second list to maintain, and
the desktop app is untouched (the split is a pure move). Rejected: reimplementing the commands
over hotswap-core (duplicates ~1300 lines), running Tauri headless (needs a display).

Consequences: a command whose arguments use a new Tauri type needs that type in the stand-in
(`web/src/main.rs`, `mod tauri`). Streaming commands (term_open) go over `/api/channel/<cmd>`.
