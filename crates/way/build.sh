#!/bin/bash
# Builds the program for every system, the same bytes for everybody: Go 1.27.4, the parts as go.sum names them.
#   ./build.sh <folder> && (cd <folder> && sha256sum -c "$OLDPWD/SUMS.txt")
# `src/own-way-fetch.ts` names each by the sum of the program; beside a release it lies packed, as <name>-<12 of the sum>.gz.
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p "${1:?where to}"; TO="$(realpath "$1")"
# What a build leaves for the next one is some GB for five systems: it goes with this one.
export GOCACHE="$(mktemp -d)"; trap 'rm -rf "$GOCACHE"' EXIT
go mod verify >/dev/null
# What the hub has no use for is not in it at all: no Funnel, no SSH, no exit node, no routes, no file taking, no log server.
TAGS="$(sed 's/^/ts_omit_/' LEFT-OUT.txt | paste -sd,)"
for at in linux-amd64-x64 linux-arm64-arm64 darwin-amd64-x64 darwin-arm64-arm64 windows-amd64-x64; do
  IFS=- read -r os arch node <<< "$at"; name="$os"; [ "$os" != windows ] || name=win32
  GOTOOLCHAIN=go1.27.4 GOFLAGS=-mod=readonly CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -tags "$TAGS" -trimpath -buildvcs=false -ldflags='-s -w -buildid=' -o "$TO/way-$name-$node" .
done
# What is in it and by whom, for beside it.
for os in linux darwin windows; do GOOS=$os go list -deps -tags "$TAGS" -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' .; done | sort -u | while read -r part version at; do
  printf '%s %s\n\n' "$part" "$version"; found=
  for f in "$at"/LICENSE* "$at"/LICENCE* "$at"/COPYING* "$at"/NOTICE* "$at"/PATENTS*; do [ ! -f "$f" ] || { cat "$f"; echo; found=1; }; done
  [ -n "$found" ] || { echo "no license beside $part" >&2; exit 1; }
done > "$TO/NOTICES.txt"
{ printf 'Go 1.27.4\n\n'; cat "$(GOTOOLCHAIN=go1.27.4 go env GOROOT)/LICENSE"; } >> "$TO/NOTICES.txt"
cd "$TO"; rm -f way-*.gz; sha256sum way-*
for f in way-*; do gzip -9nc "$f" > "$f-$(sha256sum "$f" | cut -c1-12).gz"; done
