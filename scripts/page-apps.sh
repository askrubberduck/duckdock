#!/bin/sh
# The static page (scripts/page.ts) with the app of every release that it still serves, into dist/page: the newest two
# minors' releases, each built from its tag. This checkout's own app is in it only while its version is no such release
# (main before 0.12.0, whose machines have no direct way). Needs the tags; CI runs it (.github/workflows/page.yml).
set -eu
cd "$(dirname "$0")/.."
tags=$(git tag -l 'v*' --sort=-version:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' |
  awk -F'[v.]' '$2 == 0 && $3 < 12 { next } { m = $2 "." $3; if (m != last) { n++; last = m } if (n <= 2) print }')
work=$(mktemp -d)
trap 'for t in $tags; do git worktree remove --force "$work/$t" 2>/dev/null || :; done; rm -rf "$work"' EXIT
apps=
for t in $tags; do
  git worktree add --quiet --detach "$work/$t" "$t"
  (cd "$work/$t" && bun install --frozen-lockfile && bun run app:build)
  apps="$apps ${t#v}=$work/$t/dist/app"
done
rm -rf dist/app
bun run app:build
# shellcheck disable=SC2086 # a word for each app
bun scripts/page.ts $apps
