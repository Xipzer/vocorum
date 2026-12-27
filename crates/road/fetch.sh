#!/bin/bash
# Step 1 of 2, the only one with a network: fetches what Cargo.lock names, and runs nothing of it.
# On Linux x86_64 with rustup, curl and python3. Then: ./build.sh <folder> && (cd <folder> && sha256sum -c "$OLDPWD/SUMS.txt")
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p got; export PATH="$HOME/.cargo/bin:$PATH"
get() { # address, sha256
  local f="got/${1##*/}"; curl -fsSL -m 900 "$1" -o "$f"
  echo "$2  $f" | sha256sum -c - || { rm "$f"; echo "wrong sum, stopped"; exit 1; }; }
get https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz 9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f
get https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-34/wasi-sdk-34.0-x86_64-linux.tar.gz b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4
for a in got/*.tar.gz; do d="${a%.tar.gz}"; mkdir -p "$d"; tar -xzf "$a" -C "$d" --strip-components=1 --no-same-owner; done
rustup toolchain install 1.100.0 --profile minimal --no-self-update --target wasm32-unknown-unknown
export PATH="$(dirname "$(rustup which --toolchain 1.100.0 cargo)"):$PATH" CARGO_HOME="$PWD/got/cargo"
cargo fetch --locked --target wasm32-unknown-unknown --target x86_64-unknown-linux-gnu
python3 parts.py; python3 holes.py
