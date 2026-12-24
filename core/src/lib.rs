//! Hot Swap core: scanning, colour metadata, Project Check, repo record adapters,
//! and Hot Swap's own store (ids, next steps, layout, console, history).
//! No rendering here. Front ends (desktop, VR, an HTTP client) are clients of this crate.

pub mod attach;
pub mod attribution;
pub mod board;
pub mod browse;
pub mod chat;
pub mod owner;
pub mod check;
pub mod irc;
pub mod cli;
pub mod codex;
mod codex_trust;
pub mod create;
pub mod deps;
pub mod diagrams;
pub mod docs;
pub mod directory;
pub mod inbox;
pub mod integrations;
pub mod limits;
pub mod links;
pub mod local_agent;
pub mod logo;
pub mod mcp;
pub mod models;
pub mod ollama_prompt;
pub mod pasted;
pub mod reassign;
pub mod records;
pub mod recovery;
pub mod review;
pub mod scan;
pub mod skill;
pub mod squad;
pub mod sessions;
pub mod start;
pub mod subq;
pub mod subq_chat;
pub mod supervisor;
pub mod unstick;
pub mod usage;
pub mod warm;
pub mod store;
pub mod term;

pub use board::{build as build_board, Card};
pub use check::{check, GitState};
pub use directory::{shell_for_icon, Shell};
pub use scan::{scan, Entry};
pub use store::{clean_path_input, default_data_dir, resolve_root, root_from_setting, HistoryEntry, Concern, GroupLayout, ItemPref, ProjectMeta, ProjectSettings, Question, QueueRef, Settings, State, Store};
