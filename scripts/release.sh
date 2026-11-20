#!/bin/sh
# Cut a duckdock release: release.sh [--dry-run] [<X.Y.Z> <notes-file>].
# The notes file's first line is the title phrase ("vX.Y.Z — <phrase>"); the rest is the release body.
# No arguments: the [factory.release] recipe, run by hostd in a detached worktree at origin/main's head. The
# version is the newest vX.Y.Z tag's bump (below); the phrase the newest commit subject since it, its type and PR
# number cut, the body every subject since it (release commits aside); its packages installed first (a fresh worktree has none).
# Every step stops the script on failure; nothing is retried. --dry-run still runs the read-only
# preconditions (reporting, not refusing) and prints the remaining commands without running them.
set -eu
dry=
[ "${1:-}" = --dry-run ] && { dry=1; shift; }
usage="usage: release.sh [--dry-run] [<X.Y.Z> <notes-file>]"
recipe=
if [ $# -eq 0 ]; then
  recipe=1
  git fetch --quiet --tags origin
  last=$(git tag -l 'v*' --sort=-version:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)
  [ -n "$last" ] || { echo "no vX.Y.Z tag to bump" >&2; exit 2; }
  notes=$(mktemp)
  subjects=$(git log --format=%s "$last..HEAD" | grep -Ev '^(release|chore\(release\)): ' || true)
  [ -n "$subjects" ] || { echo "nothing since $last" >&2; exit 2; }
  # Before 1.0 a feat or a breaking "!" bumps the minor, anything else the patch; a major is the human's, by hand.
  bump='{ print $1 "." $2 "." $3 + 1 }'
  echo "$subjects" | grep -Eq '^(feat(\([^)]*\))?!?|[a-z]+(\([^)]*\))?!): ' && bump='{ print $1 "." $2 + 1 ".0" }'
  ver=$(echo "${last#v}" | awk -F. "$bump")
  { echo "$subjects" | head -n 1 | sed -E 's/^[a-z]+(\([^)]*\))?!?: //; s/ \(#[0-9]+\)$//'; echo; echo "$subjects" | sed 's/^/- /'; } >"$notes"
else
  ver=${1:?$usage}
  notes=${2:?$usage}
fi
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
[ -n "$recipe" ] || [ "$top" = "$main" ] || fail "not the main checkout ($main), this is $top" # the recipe: hostd's own worktree
[ -z "$(git status --porcelain)" ] || fail "the tree is not clean"
git fetch --quiet origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "HEAD is not the latest origin/main"

R=/tmp/duckdock-rel-$ver
body=$R.notes.md
tail -n +2 "$notes" >"$body"
bundle=desktop/src-tauri/target/release/bundle/macos

run "sed -i '' -E '1,/\"version\":/s/(\"version\": \")[^\"]*\"/\\1$ver\"/' package.json"
run "[ \"\$(git diff --name-only)\" = package.json ] && grep -q '\"version\": \"$ver\"' package.json"
run "git commit -q -m 'chore(release): $ver' package.json"
run "git push origin HEAD:main"
[ -z "$recipe" ] || run "bun install --os='*' --cpu='*'"
run "export PATH=/opt/homebrew/opt/rustup/bin:\$HOME/.cargo/bin:\$PATH; bun run desktop:build"
run "rm -rf $R && mkdir -p $R"
run "cp dist/duckdock-darwin-arm64 dist/duckdock-linux-x64.gz dist/duckdock-linux-arm64.gz $R/"
run "cd $bundle && ditto -c -k --keepParent duckdock.app $R/duckdock-macos-arm64.app.zip"
run "cd $R && shasum -a 256 duckdock-* > SHA256SUMS"
run "git tag -a v$ver -m v$ver"
run "git push origin v$ver"
run "gh release create v$ver --verify-tag --title \"v$ver — \$PHRASE\" -F $body $R/*"
echo "released v$ver; now watch the brew workflow run (AGENTS.md \"Release\")"
