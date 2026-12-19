#!/bin/sh
# Build Hot Swap from source on macOS or Linux: installs what's missing (asks before using sudo
# through your package manager), clones the repo and builds the app.
#
#   curl -fsSL https://raw.githubusercontent.com/Seglectic/HotSwap/main/tools/build.sh | sh
#
# Run from inside a checkout it builds that checkout instead of cloning.
set -eu

say() { printf '\n==> %s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }

os=$(uname -s)
case "$os" in
  Darwin)
    have brew || { say "Installing Homebrew"; /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"; }
    [ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
    have git || xcode-select --install || true
    have tmux || brew install tmux
    have node || brew install node
    ;;
  Linux)
    if have apt-get; then
      say "Installing packages (apt, needs sudo)"
      sudo apt-get update
      sudo apt-get install -y git tmux curl build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf nodejs npm
    elif have dnf; then
      say "Installing packages (dnf, needs sudo)"
      sudo dnf install -y git tmux curl gcc gcc-c++ pkgconf-pkg-config openssl-devel webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel patchelf nodejs npm
    elif have pacman; then
      say "Installing packages (pacman, needs sudo)"
      sudo pacman -S --needed --noconfirm git tmux curl base-devel openssl webkit2gtk-4.1 libappindicator-gtk3 librsvg patchelf nodejs npm
    else
      echo "No apt, dnf or pacman found. Install git, tmux, Node 20.19+ on the 20.x line or 22.12+, Rust and Tauri's Linux libraries (https://tauri.app/start/prerequisites/), then run again." >&2
      exit 1
    fi
    ;;
  *)
    echo "This script is for macOS and Linux. Hot Swap has no Windows build yet (see the README)." >&2
    exit 1
    ;;
esac

if ! have cargo; then
  say "Installing Rust"
  curl -fsSL https://sh.rustup.rs | sh -s -- -y
fi
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

if ! node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  process.exit((major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major > 22 ? 0 : 1);
' 2>/dev/null; then
  echo "Use Node 20.19+ on the 20.x line or Node 22.12+. Install a supported version and run again." >&2
  exit 1
fi

if [ -f app/src-tauri/tauri.conf.json ]; then
  dir=$(pwd)
else
  say "Cloning Hot Swap"
  git clone --depth 1 https://github.com/Seglectic/HotSwap.git
  dir=$(pwd)/HotSwap
fi
cd "$dir/app"

say "Building (the first build takes several minutes)"
npm install --no-audit --no-fund
if [ "$os" = Darwin ]; then
  # Just the .app: skips the disk-image step, which pops open an installer window.
  npx tauri build --bundles app
  app="$dir/target/release/bundle/macos/Hot Swap.app"
  say "Built: $app"
  echo "Drag it to Applications if you like. To run agents, install Claude Code or Codex, or connect an Ollama server in Settings."
  say "Starting Hot Swap"
  open "$app"
else
  npx tauri build --no-bundle
  say "Built: $dir/target/release/hotswap"
  echo "To run agents, install Claude Code or Codex, or connect an Ollama server in Settings."
  say "Starting Hot Swap"
  nohup "$dir/target/release/hotswap" >/dev/null 2>&1 &
fi
