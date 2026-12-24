# 0007 Documents tab (D142)

Status: implemented, awaiting review.

The project window has a Documents tab laid out like Obsidian: file tree and search, open
documents as tabs (reading view or source editing), outline and backlinks. `core/src/docs.rs`
lists, reads, searches and saves; `app/src/docs.js` is the view.

- No new editor dependency: a plain text box and the existing markdown renderer. Live preview,
  graph view, rename and delete were left out.
- Listed: text documents and agent files in the project, hidden and config files behind a switch,
  and the agents' own files in the home folder (global instructions, settings, MCP configs,
  skills, and this project's Claude memory). Only that fixed set of home files can be opened.
- Files that hold credentials (`.env*`, keys, `auth.json`, `.credentials.json` …) are never
  listed, read or written: the server may be on a network.
- A save carries the version that was read, so an agent's change in between is not overwritten
  without a choice. `.claude.json` is read only (Claude Code rewrites it constantly).
- External projects are read only; the home files stay editable.
