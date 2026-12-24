#!/bin/sh
# Installs Vocorum on Linux or macOS and opens it in the browser:
#
#   curl -fsSLO https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh && sh install.sh
#
# It gets Node.js into ~/.vocorum-node if this computer has no recent one (the official
# build, checked against the checksum below), clones Vocorum into ~/vocorum (or updates
# a clone already there) and runs `vocorum setup --open`: the app opens on this computer with
# no certificate, code or passkey, and no other device can connect yet. Run it again any time.
#
#   VOCORUM_HOME=<folder>   clone somewhere else (default ~/vocorum)
#   VOCORUM_REPO=<url>      clone from a fork or mirror instead
#   --no-browser            do not open the browser at the end
set -eu

HOME_DIR=${VOCORUM_HOME:-$HOME/vocorum}
# A slash at the end would put what goes beside the folder inside it.
HOME_DIR=${HOME_DIR%/}
case $HOME_DIR in /*) ;; *) HOME_DIR=$PWD/$HOME_DIR ;; esac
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

# One install at a time: two would delete each other's download and start the hub twice. The lock names
# the process that has it, and the start of the computer it belongs to; one whose process is gone is taken over,
# also when its number went to another program after a power cut. A folder that takes no lock is no reason to stop.
lock=$HOME_DIR.installing
boot=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || sysctl -n kern.bootsessionuuid 2>/dev/null || :)
mkdir -p "$(dirname "$HOME_DIR")"
if ! ln -s "$$:$boot" "$lock" 2>/dev/null; then
  other=$(readlink "$lock" || :)
  since=${other#*:}
  other=${other%%:*}
  if [ -n "$other" ] && [ "$since" = "$boot" ] && kill -0 "$other" 2>/dev/null; then fail "Vocorum is already being installed there (process $other). Wait until it is done, then open the address it names."; fi
  rm -f "$lock"
  ln -s "$$:$boot" "$lock" 2>/dev/null || :
fi
trap 'rm -f "$lock"' EXIT
trap 'exit 130' HUP INT TERM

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
  # This one and no other: "the newest" was one nobody had tried, and it broke new hubs. A new
  # version goes in here and in install.ps1 with its checksums from nodejs.org, after an install with it.
  version=v24.24.0
  case $os-$arch in
    linux-x64) want=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
    linux-arm64) want=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
    darwin-x64) want=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
    darwin-arm64) want=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
  esac
  file=node-$version-$os-$arch.tar.gz
  tmp=$(mktemp -d)
  curl -fsSL --retry 3 -o "$tmp/$file" "https://nodejs.org/dist/$version/$file"
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/$file" | cut -d' ' -f1); else got=$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1); fi
  [ "$want" = "$got" ] || fail "The Node.js download did not match its checksum. Nothing was installed."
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
  [ -f "$HOME_DIR/bin/vocorum.js" ] || fail "$HOME_DIR holds only part of Vocorum (a download that was cut off). Move that folder away, then run this again. Your messages are not in it."
  again=yes
elif [ -e "$HOME_DIR" ]; then
  fail "$HOME_DIR exists and is not a Vocorum clone. Move it, or set VOCORUM_HOME to another folder."
else
  say "Getting Vocorum into $HOME_DIR."
  # Beside it first: a download that is cut off never looks like a finished one.
  rm -rf "$HOME_DIR.part"
  git clone --quiet "$REPO" "$HOME_DIR.part" || fail "Could not download Vocorum from $REPO. Check the internet connection, then run this again."
  mv "$HOME_DIR.part" "$HOME_DIR"
fi

cd "$HOME_DIR"
if [ "${again:-}" = yes ]; then
  say "Vocorum is already in $HOME_DIR: getting the newest version and setting it up again (your messages stay)."
  # A hub that is set up updates as its own Update button does: a backup first, and back if it fails.
  if [ -f "${VOCORUM_DIR:-$HOME/.vocorum}/config.json" ]; then "$NODE" bin/vocorum.js update --yes || say "The new version did not go in. Going on with the one you have."
  # A history begun anew has nothing to go forward from: followed where this clone has no work of its own.
  elif git pull --quiet --ff-only 2>/dev/null; then :
  elif [ "$(git merge-base --fork-point '@{u}' HEAD 2>/dev/null)" = "$(git rev-parse HEAD)" ] && ! git merge-base --is-ancestor HEAD '@{u}' && git reset --quiet --keep '@{u}'; then :
  else say "Could not get the newest version. Going on with the one in $HOME_DIR."
  fi
fi
log=$(mktemp)
# The first run installs the packages (about 290 MB) and builds the app: a minute or two.
"$NODE" bin/vocorum.js setup --open --again 2>&1 | tee "$log"
# Setup's last lines name the address only when it finished.
url=$(sed -n 's/^Open \(http[^ ]*\) in a browser.*/\1/p' "$log" | tail -1)
# Or it is reached by its app alone, and no browser has an address to open.
app=$(sed -n '/^Open the Vocorum app on this computer\./p' "$log" | tail -1)
rm -f "$log"
if [ -z "$url" ] && [ -n "$app" ]; then
  say "Vocorum is running. $app"
  exit 0
fi
[ -n "$url" ] || fail "Setup did not finish. What it said is above; run it again with: cd $HOME_DIR && $NODE bin/vocorum.js setup --open --again"

if [ "$BROWSER" = yes ]; then
  if command -v open >/dev/null 2>&1 && [ "$(uname -s)" = Darwin ]; then open "$url"
  elif command -v xdg-open >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then xdg-open "$url" >/dev/null 2>&1 &
  fi
fi
cmd=vocorum
command -v vocorum >/dev/null 2>&1 || cmd=$HOME/.local/bin/vocorum
say "Vocorum is running at $url
Its welcome page has the next steps. To add your phone or another computer: $cmd setup"
