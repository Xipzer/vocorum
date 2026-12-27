#!/bin/sh
# Installs Vocorum on Linux or macOS and opens it in the browser:
#
#   command -v curl >/dev/null && curl -fsSLO https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh || wget -qO install.sh https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.sh && sh install.sh
#
# It asks for no administrator. Where this computer has no Node.js or no git that Vocorum can use, it gets
# one into a folder of its own (~/.vocorum-node, ~/.vocorum-git), checked against the checksum below. It
# clones Vocorum into ~/vocorum (or updates a clone already there) and runs `vocorum setup --open`: the app
# opens on this computer with no certificate, code or passkey, and no other device can connect yet. A hub
# without an agent then gets one, in the hub's folder (Kimaki and OpenCode). Run it again any time.
#
#   VOCORUM_HOME=<folder>   clone somewhere else (default ~/vocorum)
#   VOCORUM_REPO=<url>      clone from a fork or mirror instead
#   --no-browser            do not open the browser at the end
#   --no-agent              do not set up an agent on this computer
#   --join <hub>            add this computer to a hub you have (its page Machines, Add a computer, gives the line):
#                           an agent that answers there, and no hub here
set -eu

HOME_DIR=${VOCORUM_HOME:-$HOME/vocorum}
# A slash at the end would put what goes beside the folder inside it.
HOME_DIR=${HOME_DIR%/}
case $HOME_DIR in /*) ;; *) HOME_DIR=$PWD/$HOME_DIR ;; esac
NODE_DIR=$HOME/.vocorum-node
GIT_HOME=$HOME/.vocorum-git
REPO=${VOCORUM_REPO:-https://github.com/Xipzer/vocorum}
BROWSER=yes
AGENT=
JOIN=
while [ $# -gt 0 ]; do
  case $1 in
    --no-browser) BROWSER=no ;;
    --no-agent) AGENT=--no-agent ;;
    --join) [ $# -gt 1 ] || { echo "--join needs the hub's address. Copy the whole line from the hub." >&2; exit 2; }; shift; JOIN=$1 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '\n%s\n' "$*"; }
# Every failure says why and its one fix; every step by hand is in Advanced setup (docs/install.md).
fail() { printf '\n%s\nEvery step by hand: https://github.com/Xipzer/vocorum/blob/main/docs/install.md\n' "$*" >&2; exit 1; }

# The megabytes that are free here. A df that cannot be read is no reason to stop.
room() { free=$(df -Pk "$HOME" 2>/dev/null | sed -n '2s/.* \([0-9][0-9]*\)  *[0-9][0-9]*%.*/\1/p'); echo $((${free:-9999999} / 1000)); }
DATA=${VOCORUM_DIR:-$HOME/.vocorum}
# One that was added before gets its newest agent, also by the line of the README.
if [ -n "$JOIN" ] || [ -f "$DATA/joined.json" ]; then
  adds=yes need=1300
  [ ! -f "$DATA/config.json" ] || fail "This computer has a Vocorum of its own. It can be a hub or an added computer, not both. To add it, first take its own away: vocorum uninstall"
else
  adds=no
  [ -n "$AGENT" ] && need=900 || need=1700
fi
# broke <why> [folder...]: these are half done, and go. On a full disk that is the cause, whatever failed.
broke() {
  why=$1
  [ "$(room)" -ge 100 ] || why="There is no space left in $HOME. Vocorum needs $need MB there. Free some, then run this again."
  shift
  [ $# = 0 ] || rm -rf "$@"
  fail "$why"
}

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

# A new Ubuntu has wget and no curl, a Mac curl and no wget. get <address> <file>
get() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q --tries=3 -O "$2" "$1"
  else fail "curl or wget is needed. Install one of them, then run this again."
  fi
}
# unpack <what> <address> <checksum> <folder>: nothing is in the folder unless all of it is.
unpack() {
  tmp=$(mktemp -d)
  get "$2" "$tmp/it" || broke "Could not download $1. Check the internet connection, then run this again." "$tmp"
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$tmp/it" | cut -d' ' -f1); else got=$(shasum -a 256 "$tmp/it" | cut -d' ' -f1); fi
  [ "$got" = "$3" ] || { rm -rf "$tmp"; fail "The download of $1 did not match its checksum. It was not installed."; }
  rm -rf "$4.part" "$4" && mkdir -p "$4.part"
  tar -xzf "$tmp/it" -C "$4.part" --strip-components=1 || broke "$1 could not be unpacked. Run this again." "$4.part" "$tmp"
  mv "$4.part" "$4"
  rm -rf "$tmp"
}
case $(uname -s) in Linux) os=linux ;; Darwin) os=darwin ;; *) fail "This script is for Linux and macOS. On Windows use scripts/install.ps1." ;; esac
case $(uname -m) in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) arch=$(uname -m) ;; esac

if [ ! -e "$HOME_DIR" ]; then
  # Not on a Mac: it makes room by itself where df sees none.
  [ "$os" = darwin ] || [ "$(room)" -ge "$need" ] || fail "There is not enough space in $HOME: Vocorum needs $need MB, and $(room) MB are free."
  if [ "$adds" = yes ]; then
    say "This adds this computer to your Vocorum, for you alone, without an administrator:"
    echo "  - An AI agent (Kimaki and OpenCode). It can use this computer as you do: your files and programs."
    echo "  - Vocorum's own code in $HOME_DIR, and Node.js and git, if this computer has none"
    echo "Your messages stay on the hub. In a moment it asks for the code the hub shows."
  else
    say "This installs Vocorum for you alone, without an administrator:"
    echo "  - Vocorum in $HOME_DIR, with your messages in $DATA"
    [ -n "$AGENT" ] || echo "  - An AI agent (Kimaki and OpenCode). It can use this computer as you do: your files and programs."
    echo "  - Node.js and git, if this computer has none, in folders of their own"
    echo "It starts when you sign in to this computer, and only this computer can reach it."
  fi
fi

# A Node.js that Vocorum was tried with, from 22.16 on: from the PATH or from an earlier run of this script.
node_ok() {
  "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit((a>22||(a===22&&b>=16))&&a<=26?0:1)' 2>/dev/null
}
NODE=
# Arch and Fedora bring Node.js without npm, which gets the packages and the agent.
if command -v node >/dev/null 2>&1 && command -v npx >/dev/null 2>&1 && node_ok node; then NODE=$(command -v node)
elif [ -x "$NODE_DIR/bin/node" ] && node_ok "$NODE_DIR/bin/node"; then NODE=$NODE_DIR/bin/node
fi

if [ -z "$NODE" ]; then
  # This one and no other: "the newest" was one nobody had tried, and it broke
  # new hubs. A new version goes in here and in install.ps1 with its checksums, after an install with it.
  version=v24.24.0
  case $os-$arch in
    linux-x64) sum=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
    linux-arm64) sum=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
    darwin-x64) sum=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
    darwin-arm64) sum=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    *) fail "No Node.js build for $arch: install Node.js 24 yourself, then run this again." ;;
  esac
  say "Getting Node.js into $NODE_DIR."
  unpack Node.js "https://nodejs.org/dist/$version/node-$version-$os-$arch.tar.gz" "$sum" "$NODE_DIR"
  NODE=$NODE_DIR/bin/node
  node_ok "$NODE" || fail "Node.js does not run on this computer. Install Node.js 24 yourself, then run this again."
fi

# A new Mac has a git that is none: it only opens the window for Apple's developer tools.
git_ok() {
  at=$(command -v git) || return 1
  [ "$os" != darwin ] || [ "$at" != /usr/bin/git ] || xcode-select -p >/dev/null 2>&1
}
# Ours has a small start of its own (cmd/git) that tells it where it stands; src/git.ts finds it there.
own_git() { [ -x "$GIT_HOME/cmd/git" ] && "$GIT_HOME/cmd/git" --version >/dev/null 2>&1; }
if own_git; then PATH=$GIT_HOME/cmd:$PATH
elif ! git_ok; then
  byhand="git is needed. Install it (for example: sudo apt install git, or sudo dnf install git), then run this again."
  [ "$os" = linux ] || byhand="git is needed. Run: xcode-select --install, then run this again."
  # The git that GitHub's own desktop app brings along.
  case $os-$arch in
    linux-x64) kind=ubuntu-x64 sum=ec5d29407d0cf0a0cbd00bbd89b79a91a8213c03581893fcc5e3709387c9ca19 ;;
    linux-arm64) kind=ubuntu-arm64 sum=6b6ee4dd181bc513d4a5b63be9ddfd11c629c870a6bcd4fa5485ab9348f6e8be ;;
    darwin-x64) kind=macOS-x64 sum=4522e2bdcc52c8f205f5fe561d337a24fa0a16d190ac47eb85fcc09a5fdb9da4 ;;
    darwin-arm64) kind=macOS-arm64 sum=50d3cc0c2370304a137f52083912607b458fd05b2e1fed323379a8d264b5582a ;;
    *) fail "$byhand" ;;
  esac
  say "Getting git into $GIT_HOME."
  unpack git "https://github.com/desktop/dugite-native/releases/download/v2.56.1-1/dugite-native-v2.56.1-43cd244-$kind.tar.gz" "$sum" "$GIT_HOME"
  mkdir -p "$GIT_HOME/cmd"
  cat > "$GIT_HOME/cmd/git" <<'GIT'
#!/bin/sh
# Written by Vocorum's install script.
at=$(cd "$(dirname "$0")/.." && pwd)
export GIT_EXEC_PATH="$at/libexec/git-core" GIT_TEMPLATE_DIR="$at/share/git-core/templates" GIT_CONFIG_SYSTEM="$at/etc/gitconfig"
[ ! -f "$at/ssl/cacert.pem" ] || export GIT_SSL_CAINFO="${GIT_SSL_CAINFO:-$at/ssl/cacert.pem}"
exec "$at/bin/git" "$@"
GIT
  chmod +x "$GIT_HOME/cmd/git"
  # A very small Linux lacks what it needs to reach the internet (127: a library is missing).
  "$GIT_HOME/libexec/git-core/git-remote-https" >/dev/null 2>&1 </dev/null || [ $? != 127 ] || { rm -rf "$GIT_HOME"; fail "$byhand"; }
  own_git || { rm -rf "$GIT_HOME"; fail "$byhand"; }
  PATH=$GIT_HOME/cmd:$PATH
fi
export PATH

if [ -d "$HOME_DIR/.git" ]; then
  [ -f "$HOME_DIR/bin/vocorum.js" ] || fail "$HOME_DIR holds only part of Vocorum (a download that was cut off). Move that folder away, then run this again. Your messages are not in it."
  again=yes
elif [ -e "$HOME_DIR" ]; then
  fail "$HOME_DIR exists and is not a Vocorum clone. Move it, or set VOCORUM_HOME to another folder."
else
  say "Getting Vocorum into $HOME_DIR."
  # Beside it first: a download that is cut off never looks like a finished one.
  rm -rf "$HOME_DIR.part"
  git clone --quiet "$REPO" "$HOME_DIR.part" || broke "Could not download Vocorum from $REPO. Check the internet connection, then run this again." "$HOME_DIR.part"
  mv "$HOME_DIR.part" "$HOME_DIR"
fi

cd "$HOME_DIR"
if [ "${again:-}" = yes ]; then
  [ "$adds" = yes ] || say "Vocorum is already in $HOME_DIR: getting the newest version and setting it up again (your messages stay)."
  # A history begun anew has nothing to go forward from: followed where this clone has no work of its own.
  anew() { [ "$(git merge-base --fork-point '@{u}' HEAD 2>/dev/null)" = "$(git rev-parse HEAD)" ] && ! git merge-base --is-ancestor HEAD '@{u}'; }
  # A hub that is set up updates as its own Update button does: a backup first, and back if it fails.
  if [ -f "$DATA/config.json" ]; then
    went=yes
    "$NODE" bin/vocorum.js update --yes || went=no
    # An updater from before moveTo refuses such a history for good, and most of them end without a failure then.
    # What a newer one refuses stays refused.
    if ! grep -qs 'function moveTo' src/updates.ts && git fetch --quiet && anew; then
      if "$NODE" bin/vocorum.js backup && git reset --quiet --keep '@{u}'; then went=yes; else went=no; fi
    fi
    [ "$went" = yes ] || say "The new version did not go in. Going on with the one you have."
  elif git pull --quiet --ff-only 2>/dev/null; then :
  elif anew && git reset --quiet --keep '@{u}'; then :
  else say "Could not get the newest version. Going on with the one in $HOME_DIR."
  fi
fi
if [ "$adds" = yes ]; then
  "$NODE" bin/vocorum.js join ${JOIN:+"$JOIN"} || exit 1
  cmd=vocorum
  command -v vocorum >/dev/null 2>&1 || cmd=$HOME/.local/bin/vocorum
  echo "To take it away again: $cmd uninstall"
  exit 0
fi
log=$(mktemp)
# The first run installs the packages (about 290 MB) and builds the app: a minute or two.
"$NODE" bin/vocorum.js setup --open --again $AGENT 2>&1 | tee "$log"
# Setup's last lines name the address only when it finished.
url=$(sed -n 's/^Open \(http[^ ]*\) in a browser.*/\1/p' "$log" | tail -1)
# Or it is reached by its app alone, and no browser has an address to open.
app=$(sed -n '/^Open the Vocorum app on this computer\./p' "$log" | tail -1)
rm -f "$log"
if [ -z "$url" ] && [ -n "$app" ]; then
  say "Vocorum is running. $app"
  exit 0
fi
[ -n "$url" ] || broke "Setup did not finish. What it said is above; run it again with: cd $HOME_DIR && $NODE bin/vocorum.js setup --open --again"

# Opened where there is a screen; over SSH there is none, and he has the address above.
if [ "$BROWSER" = yes ]; then
  if command -v open >/dev/null 2>&1 && [ "$(uname -s)" = Darwin ]; then echo "Opening it now."; open "$url" || :
  elif command -v xdg-open >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then echo "Opening it now."; xdg-open "$url" >/dev/null 2>&1 &
  fi
fi
cmd=vocorum
command -v vocorum >/dev/null 2>&1 || cmd=$HOME/.local/bin/vocorum
echo "To remove Vocorum: $cmd uninstall"
