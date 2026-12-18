# 0002: Installed outside the repo; releases are manual

Date: 2026-12-17, releases manual since 2026-12-18

The live server runs from `~/.local/share/hotswap-web/current` (a symlink into `releases/`),
user unit `hotswap-web.service`, 127.0.0.1:8655 behind Caddy. `tools/web/publish.sh` builds the
checkout into a new release and names it in `latest.json`; the server offers it in Settings ›
About › Server. Auto-update is OFF by the owner's choice: install by hand there.

Why: work in the checkout never touches the running server (same pattern as Plate Queue and
TaskForge). Data stays in the default `~/.local/share/hotswap` so the agents' `hotswap` CLI
(`~/.local/share/hotswap-web/bin/hotswap`, set via HOTSWAP_CLI) and Claude Code hooks agree.

KillMode=process: a restart or update never takes agents or a tmux server with it.
