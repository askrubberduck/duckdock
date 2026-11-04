#!/bin/sh
# Cut a duckdock release: release.sh [--dry-run] <X.Y.Z> <notes-file>.
# The notes file's first line is the title phrase ("vX.Y.Z — <phrase>"); the rest is the release body.
# Every step stops the script on failure; nothing is retried. --dry-run still runs the read-only
# preconditions (reporting, not refusing) and prints the remaining commands without running them.
set -eu
dry=
[ "${1:-}" = --dry-run ] && { dry=1; shift; }
usage="usage: release.sh [--dry-run] <X.Y.Z> <notes-file>"
ver=${1:?$usage}
notes=${2:?$usage}
echo "$ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "version must look like X.Y.Z" >&2; exit 2; }
[ -s "$notes" ] || { echo "notes file $notes is missing or empty" >&2; exit 2; }
PHRASE=$(head -n 1 "$notes")
export PHRASE
[ -n "$PHRASE" ] || { echo "the notes file's first line (the title phrase) is empty" >&2; exit 2; }

fail() {
  if [ -n "$dry" ]; then echo "dry-run: a real run would refuse: $*" >&2; else echo "refusing: $*" >&2; exit 1; fi
}
run() {
  echo "+ $*"
  [ -n "$dry" ] || sh -c "$*" || { echo "release: step failed: $*" >&2; exit 1; }
}

top=$(git rev-parse --show-toplevel)
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
cd "$top"
[ "$top" = "$main" ] || fail "not the main checkout ($main), this is $top"
[ -z "$(git status --porcelain)" ] || fail "the tree is not clean"
git fetch --quiet origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "HEAD is not the latest origin/main"

R=/tmp/duckdock-rel-$ver
body=$R.notes.md
tail -n +2 "$notes" >"$body"
bundle=desktop/src-tauri/target/release/bundle/macos

run "sed -i '' -E '1,/\"version\":/s/(\"version\": \")[^\"]*\"/\\1$ver\"/' package.json"
run "[ \"\$(git diff --name-only)\" = package.json ] && grep -q '\"version\": \"$ver\"' package.json"
run "git commit -q -m 'release: $ver' package.json"
run "git push origin HEAD:main"
run "export PATH=/opt/homebrew/opt/rustup/bin:\$HOME/.cargo/bin:\$PATH; bun run desktop:build"
run "rm -rf $R && mkdir -p $R"
run "cp dist/duckdock-darwin-arm64 dist/duckdock-linux-x64.gz dist/duckdock-linux-arm64.gz $R/"
run "cd $bundle && ditto -c -k --keepParent duckdock.app $R/duckdock-macos-arm64.app.zip"
run "cd $R && shasum -a 256 duckdock-* > SHA256SUMS"
run "git tag -a v$ver -m v$ver"
run "git push origin v$ver"
run "gh release create v$ver --verify-tag --title \"v$ver — \$PHRASE\" -F $body $R/*"
echo "released v$ver; now watch the brew workflow run (AGENTS.md \"Release\")"
