# 0005: Ollama runs in Hot Swap's own agent loop

Date: 2026-12-18 (G7; owner: local models must not depend on Codex being available)

Ollama runs used to go through `codex --oss` (or Claude Code against Ollama's Anthropic
endpoint), so a missing, signed-out or rate-limited Codex also stopped the local models.
Now `hotswap agent` (`core/src/local_agent.rs`) drives them: it talks to Ollama's `/api/chat`
with six tools (read, write, edit, list, search, run) and needs only Ollama, curl and tmux.
It is the default; Settings › Ollama server › "Ollama runs with" can still hand runs to Codex
or Claude Code (stronger agents), falling back to the built-in loop when that one isn't
installed. The setting is `Settings.ollama_harness` (`None` = built in).

The loop is deliberately small: no sandbox, permissions by mode (default asks before commands
that aren't plainly read-only and writes outside the project; auto asks only for risky commands;
full never asks), a repeat guard and one nudge when a reply shows a command it didn't run (both
for small models), and old tool output trimmed near the context window (32k tokens by default).
The board sees it through `<data>/local/<id>.json` (state) and `.jsonl` (feed) as an `ollama`
session; messages reach it typed into its pane when idle, else through the inbox it polls.
