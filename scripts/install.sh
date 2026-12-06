#!/bin/sh
# Installs Vocorum on Linux or macOS and opens it in the browser:
#
#   curl -fsSLO https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh && sh install.sh
#
# It gets Node.js into ~/.vocorum-node if this computer has no recent one (the official
# build, checked against nodejs.org's checksums), clones Vocorum into ~/vocorum (or updates
# a clone already there) and runs `vocorum setup --open`: the app opens on this computer with
# no certificate, code or passkey, and no other device can connect yet. Run it again any time.
#
#   VOCORUM_HOME=<folder>   clone somewhere else (default ~/vocorum)
#   VOCORUM_REPO=<url>      clone from a fork or mirror instead
#   --no-browser            do not open the browser at the end
set -eu

HOME_DIR=${VOCORUM_HOME:-$HOME/vocorum}
NODE_DIR=$HOME/.vocorum-node
REPO=${VOCORUM_REPO:-https://github.com/Xipzer/vocorum}
BROWSER=yes
for arg in "$@"; do
  case $arg in
    --no-browser) BROWSER=no ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

say() { printf '\n%s\n' "$*"; }
# Every failure says why and its one fix; every step by hand is in Advanced setup (docs/install.md).
fail() { printf '\n%s\nEvery step by hand: https://github.com/Xipzer/vocorum/blob/main/docs/install.md\n' "$*" >&2; exit 1; }

# Node 22.16 or newer, from the PATH or from an earlier run of this script.
node_ok() {
  "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=16)?0:1)' 2>/dev/null
}
NODE=
if command -v node >/dev/null 2>&1 && node_ok node; then NODE=$(command -v node)
elif [ -x "$NODE_DIR/bin/node" ] && node_ok "$NODE_DIR/bin/node"; then NODE=$NODE_DIR/bin/node
fi

if [ -z "$NODE" ]; then
  case $(uname -s) in Linux) os=linux ;; Darwin) os=darwin ;; *) fail "This script is for Linux and macOS. On Windows use scripts/install.ps1." ;; esac
  case $(uname -m) in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) fail "No Node.js build for $(uname -m): install Node.js 22.16 or newer yourself, then run this again." ;; esac
  command -v curl >/dev/null 2>&1 || fail "curl is needed to download Node.js."
  say "Getting Node.js (no Node.js 22.16 or newer on this computer). It goes in $NODE_DIR and changes nothing else."
  version=$(curl -fsSL https://nodejs.org/dist/index.json | tr '{' '\n' | grep '"lts":"' | head -1 | sed 's/.*"version":"\([^"]*\)".*/\1/')
  [ -n "$version" ] || fail "Could not read the Node.js versions from nodejs.org."
  file=node-$version-$os-$arch.tar.gz
  tmp=$(mktemp -d)
  curl -fsSL --retry 3 -o "$tmp/$file" "https://nodejs.org/dist/$version/$file"
  want=$(curl -fsSL "https://nodejs.org/dist/$version/SHASUMS256.txt" | grep " $file\$" | cut -d' ' -f1)
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$file" | cut -d' ' -f1); else got=$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1); fi
  [ -n "$want" ] && [ "$want" = "$got" ] || fail "The Node.js download did not match its checksum. Nothing was installed."
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  tar -xzf "$tmp/$file" -C "$NODE_DIR" --strip-components=1
  rm -rf "$tmp"
  NODE=$NODE_DIR/bin/node
  echo "Node.js $version is in $NODE_DIR."
fi

if ! command -v git >/dev/null 2>&1; then
  case $(uname -s) in
    Darwin) fail "git is needed. Run: xcode-select --install (or: brew install git), then run this again." ;;
    *) fail "git is needed. Install it (for example: sudo apt install git, or sudo dnf install git), then run this again." ;;
  esac
fi

if [ -d "$HOME_DIR/.git" ]; then
  say "Vocorum is already in $HOME_DIR: setting it up again (your messages stay)."
elif [ -e "$HOME_DIR" ]; then
  fail "$HOME_DIR exists and is not a Vocorum clone. Move it, or set VOCORUM_HOME to another folder."
else
  say "Getting Vocorum into $HOME_DIR."
  git clone --quiet "$REPO" "$HOME_DIR"
fi

cd "$HOME_DIR"
log=$(mktemp)
# The first run installs the packages (about 290 MB) and builds the app: a minute or two.
"$NODE" bin/vocorum.js setup --open 2>&1 | tee "$log"
# Setup's last lines name the address only when it finished.
url=$(sed -n 's/^Open \(http[^ ]*\) in a browser.*/\1/p' "$log" | tail -1)
rm -f "$log"
[ -n "$url" ] || fail "Setup did not finish. What it said is above; run it again with: cd $HOME_DIR && $NODE bin/vocorum.js setup --open"

if [ "$BROWSER" = yes ]; then
  if command -v open >/dev/null 2>&1 && [ "$(uname -s)" = Darwin ]; then open "$url"
  elif command -v xdg-open >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then xdg-open "$url" >/dev/null 2>&1 &
  fi
fi
cmd=vocorum
command -v vocorum >/dev/null 2>&1 || cmd=$HOME/.local/bin/vocorum
say "Vocorum is running at $url
Its welcome page has the next steps. To add your phone or another computer: $cmd setup"
