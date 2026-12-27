#!/bin/bash
# Step 2 of 2: builds without a network, and without the home folder or the Windows drives in sight, as the building runs code of
# all that was fetched. Puts road.mjs, its glue and its .wasm where it is told.
#   ./build.sh <folder>
set -euo pipefail
cd "$(dirname "$0")"; TO="$(realpath "${1:?where to}")"; export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.100.0}"; TOOLS="$(dirname "$(dirname "$("${RUSTUP:-$HOME/.cargo/bin/rustup}" which cargo)")")"
mkdir -p got/out; B="$(mktemp -d /tmp/road-build.XXXXXX)"; mkdir "$B"/{road,tools,home}; trap 'rmdir "$B"/{road,tools,home} "$B"' EXIT
env -i B="$B" ROAD="$PWD" TOOLS="$TOOLS" OLD="$HOME" unshare --user --map-root-user --net --mount --pid --fork --kill-child sh -euc '
  mount --bind "$ROAD" "$B/road"; mount --bind "$TOOLS" "$B/tools"; mount -o remount,bind,ro "$B/tools"
  mount -t tmpfs none "$OLD"; [ ! -d /mnt ] || mount -t tmpfs none /mnt; mount -t proc none /proc
  cd "$B/road"; [ -z "$(ls -A "$OLD")" ]; S="$B/road/got/wasi-sdk-34.0-x86_64-linux"
  export HOME="$B/home" CARGO_HOME="$B/road/got/cargo" CARGO_TARGET_DIR="$B/road/got/target" PATH="$B/tools/bin:/usr/bin:/bin"
  export CC_wasm32_unknown_unknown="$S/bin/clang" AR_wasm32_unknown_unknown="$S/bin/llvm-ar" RUSTFLAGS="--cfg getrandom_backend=\"wasm_js\" --remap-path-prefix=$B=/build"
  cargo build --release --locked --offline --target wasm32-unknown-unknown
  got/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl/wasm-bindgen got/target/wasm32-unknown-unknown/release/vocorum_road.wasm --target web --weak-refs --no-typescript --out-dir got/out --out-name road
'
cp got/out/road.js "$TO/road-glue.mjs"; cp got/out/road_bg.wasm "$TO/road.wasm"; cp road.mjs "$TO/"
sha256sum "$TO"/road*   # as in SUMS.txt
