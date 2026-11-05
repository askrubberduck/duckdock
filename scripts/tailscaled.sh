#!/bin/sh
# The remote panel's own tailnet node (src/serve/tsnode.ts): tailscaled with its CLI linked in (TS_BE_CLI=1), for one
# target. Pinned; the Go module checksum database vouches for the source. Needs Go.
# usage: scripts/tailscaled.sh darwin-arm64|linux-x64|linux-arm64 <out>
set -e
V=1.104.5 # tsnode.ts TAILSCALED
case $1 in
  darwin-arm64) os=darwin arch=arm64 ;;
  linux-x64) os=linux arch=amd64 ;;
  linux-arm64) os=linux arch=arm64 ;;
  *) echo "usage: $0 darwin-arm64|linux-x64|linux-arm64 <out>" >&2; exit 2 ;;
esac
out=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
w=$(mktemp -d)
trap 'rm -rf "$w"' EXIT
cd "$w"
go mod init dd-tailscaled >/dev/null 2>&1
go get "tailscale.com/cmd/tailscaled@v$V" >/dev/null 2>&1
CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -tags ts_include_cli \
  -ldflags "-s -w -X tailscale.com/version.longStamp=$V -X tailscale.com/version.shortStamp=$V" -o "$out" tailscale.com/cmd/tailscaled
