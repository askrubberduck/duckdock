#!/bin/sh
# Pack the built macOS app into a dmg with a link to /Applications: mac-dmg.sh <duckdock.app> <out.dmg>
# Not tauri's dmg target: it lays the window out through Finder, and macOS's permission prompt would hold a release.
set -eu
[ $# -eq 2 ] || { echo "usage: mac-dmg.sh <duckdock.app> <out.dmg>" >&2; exit 2; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ditto "$1" "$tmp/duckdock.app"
ln -s /Applications "$tmp/Applications"
hdiutil create -volname duckdock -srcfolder "$tmp" -ov "$2"
