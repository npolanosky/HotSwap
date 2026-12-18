#!/usr/bin/env bash
# Publishes the checkout as it is now as a release of the installed web server. It doesn't
# install it: the server does that itself (with auto-update on, within ~10 s), or from
# Settings › About › Server. The running server is never touched by the build.
#
#   tools/web/publish.sh [--note "what changed"]
#
# Builds the front end (app/dist) and hotswap-web (release), copies both to
# <home>/releases/<id>/ with a release.json, and names it in <home>/latest.json. A tree with
# uncommitted changes gets "-dirty" in its id. Keeps the newest 8 releases (and the running one).
set -euo pipefail

HOME_DIR="${HOTSWAP_WEB_HOME:-$HOME/.local/share/hotswap-web}"
NOTE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --note) NOTE="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$SRC"
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

VERSION="$(node -p 'require("./app/package.json").version')"
COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
DIRTY=""
[ -n "$(git status --porcelain 2>/dev/null)" ] && DIRTY="-dirty"
ID="${VERSION}+$(date -u +%Y%m%d%H%M%S).${COMMIT}${DIRTY}"
echo "==> Publishing $ID${NOTE:+ ($NOTE)}"

echo "==> Front end"
(cd app && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent)
echo "==> Server"
cargo build --release -p hotswap-web

mkdir -p "$HOME_DIR/releases"
chmod 700 "$HOME_DIR"
STAGE="$HOME_DIR/releases/.stage-$ID"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp target/release/hotswap-web "$STAGE/"
cp -r app/dist "$STAGE/dist"
python3 - "$STAGE/release.json" "$ID" "$VERSION" "$COMMIT$DIRTY" "$NOTE" <<'PY'
import json, sys, time
_, path, id_, version, commit, note = sys.argv
json.dump({"id": id_, "version": version, "commit": commit, "built": int(time.time() * 1000), "note": note},
          open(path, "w"), indent=2)
PY
mv "$STAGE" "$HOME_DIR/releases/$ID"
cp "$HOME_DIR/releases/$ID/release.json" "$HOME_DIR/latest.json.new"
mv "$HOME_DIR/latest.json.new" "$HOME_DIR/latest.json"

# Prune: the newest 8, plus whatever `current` points at.
RUNNING="$(readlink "$HOME_DIR/current" 2>/dev/null | sed 's#.*/##' || true)"
ls -1t "$HOME_DIR/releases" | grep -v '^\.' | tail -n +9 | while read -r old; do
  [ "$old" = "$RUNNING" ] || rm -rf "${HOME_DIR:?}/releases/$old"
done

echo
echo "Published $ID"
if python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("auto_update") else 1)' "$HOME_DIR/config.json" 2>/dev/null; then
  echo "Auto-update is on: the server installs it within ~10 s (open pages offer a reload)."
else
  echo "Install it from Settings › About › Server, or turn on auto-update there."
fi
