#!/usr/bin/env bash
# Installs Hot Swap's web server as a systemd user service, outside the source folder, so work
# on the source never touches the server that runs. No sudo needed.
#
#   tools/web/install.sh [--port 8655] [--host 127.0.0.1]
#
# 1. Publishes a release of the checkout (tools/web/publish.sh) unless one exists.
# 2. Points <home>/current at it (first install only: later releases install themselves, or
#    from Settings › About › Server).
# 3. Writes <home>/config.json with a random sign-in token, auto-update on, if there is none.
# 4. Writes ~/.config/systemd/user/hotswap-web.service, enables it and (re)starts it.
#
# <home> is ~/.local/share/hotswap-web. Hot Swap's data (board, queue, history) stays in its
# usual place, ~/.local/share/hotswap, so the agents' `hotswap` command and the Claude Code
# hooks find it. <home>/bin/hotswap is that command, the same path across releases.
set -euo pipefail

HOME_DIR="${HOTSWAP_WEB_HOME:-$HOME/.local/share/hotswap-web}"
PORT=8655 HOST=127.0.0.1
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --host) HOST="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

mkdir -p "$HOME_DIR"
chmod 700 "$HOME_DIR"
if [ ! -f "$HOME_DIR/latest.json" ]; then
  HOTSWAP_WEB_HOME="$HOME_DIR" "$SRC/tools/web/publish.sh" --note "install"
fi
LATEST="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$HOME_DIR/latest.json")"
[ -e "$HOME_DIR/current" ] || ln -sfn "releases/$LATEST" "$HOME_DIR/current"
mkdir -p "$HOME_DIR/bin"
ln -sfn ../current/hotswap-web "$HOME_DIR/bin/hotswap"
cp "$SRC/tools/web/install.sh" "$HOME_DIR/install.sh"

if [ ! -f "$HOME_DIR/config.json" ]; then
  ( umask 077
    python3 - "$HOME_DIR/config.json" "$HOST" "$PORT" <<'PY'
import json, secrets, sys
json.dump({"host": sys.argv[2], "port": int(sys.argv[3]), "token": secrets.token_urlsafe(24), "auto_update": True},
          open(sys.argv[1], "w"), indent=2)
PY
  )
fi
chmod 600 "$HOME_DIR/config.json"

UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/hotswap-web.service" <<EOF
[Unit]
Description=Hot Swap web server
After=network-online.target
Wants=network-online.target

[Service]
Environment=HOTSWAP_WEB_HOME=$HOME_DIR
Environment=HOTSWAP_CLI=$HOME_DIR/bin/hotswap
Environment=PATH=$HOME/.local/bin:$HOME/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin
WorkingDirectory=$HOME_DIR
ExecStart=$HOME_DIR/current/hotswap-web
# An installed update ends the process on purpose; systemd starts the new release.
Restart=always
RestartSec=2
# Only the server stops on restart: agents (and a tmux server, if Hot Swap started one) keep running.
KillMode=process

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable hotswap-web.service >/dev/null
systemctl --user restart hotswap-web.service
sleep 2
systemctl --user --no-pager --lines=0 status hotswap-web.service | head -3 || true

if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != "yes" ]; then
  echo "NOTE: linger is off, so the service only runs while you are logged in. Run once:"
  echo "  sudo loginctl enable-linger $USER"
fi
echo
echo "Hot Swap web runs: release $(readlink "$HOME_DIR/current" | sed 's#.*/##') on http://$HOST:$PORT"
echo "  Token:  $HOME_DIR/config.json   (sign-in token, port, auto_update)"
echo "  Log:    journalctl --user -u hotswap-web -f"
echo "  Update: tools/web/publish.sh --note \"what changed\""
