#!/bin/sh
# Cut a duckdock release: release.sh [--dry-run] [<X.Y.Z> <notes-file>].
# The notes file's first line is the title phrase (the title is "vX.Y.Z — <phrase>"); the rest is the release body.
# No arguments: the [factory.release] recipe, run by hostd in a detached worktree at origin/main's head. The
# version is the newest vX.Y.Z tag's bump (below); the notes are release/notes.md, landed on main first (a list of
# commit subjects is no release notes), and the release commit removes release/; its packages installed first.
# Every step stops the script on failure; nothing is retried. --dry-run still runs the read-only
# preconditions (reporting, not refusing) and prints the remaining commands without running them.
set -eu
dry=
[ "${1:-}" = --dry-run ] && { dry=1; shift; }
usage="usage: release.sh [--dry-run] [<X.Y.Z> <notes-file>]"
case $# in 0 | 2) ;; *) echo "$usage" >&2; exit 2 ;; esac # a --dry-run after the notes must not release
recipe=
if [ $# -eq 0 ]; then
  recipe=1
  git fetch --quiet --tags origin
  last=$(git tag -l 'v*' --sort=-version:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)
  [ -n "$last" ] || { echo "no vX.Y.Z tag to bump" >&2; exit 2; }
  subjects=$(git log --format=%s "$last..HEAD" | grep -Ev '^(release|chore\(release\)): ' || true)
  [ -n "$subjects" ] || { echo "nothing since $last" >&2; exit 2; }
  # Before 1.0 a "!" bumps the minor, anything else (a feat too) the patch; a major is the human's, by hand.
  bump='{ print $1 "." $2 "." $3 + 1 }'
  echo "$subjects" | grep -Eq '^[a-z]+(\([^)]*\))?!: ' && bump='{ print $1 "." $2 + 1 ".0" }'
  ver=$(echo "${last#v}" | awk -F. "$bump")
  notes=$(git rev-parse --show-toplevel)/release/notes.md
  [ -f "$notes" ] || { echo "no $notes: write the notes first (.agents/rules/release.md)" >&2; exit 2; }
else
  ver=$1
  notes=$2
fi
echo "$ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "version must look like X.Y.Z" >&2; exit 2; }
[ -s "$notes" ] || { echo "notes file $notes is missing or empty" >&2; exit 2; }
media_dir=$(cd "$(dirname "$notes")" && pwd)
notes=$media_dir/${notes##*/} # the script cds to the repo's top below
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
sh scripts/mac-sign.sh check || fail "no certificate signs the app (desktop/README.md \"Signature\")"

R=/tmp/duckdock-rel-$ver
body=$R.notes.md
tail -n +2 "$notes" >"$body"
bundle=desktop/src-tauri/target/release/bundle/macos
# An image or video the notes show is an asset of the tap's release (the notes are read there), by its
# public URL; the file sits beside the notes file and goes on this release for brew-release.sh to copy.
# Any other link to this tap release is refused: brew-release.sh copies only these formats (the same pattern).
media=$(grep -oE "github\.com/askrubberduck/homebrew-tap/releases/download/duckdock-$ver/[^)\" ]+" "$body" | sed 's|.*/||' | sort -u)
for m in $media; do
  echo "$m" | grep -Eq '^[A-Za-z0-9._-]+\.(png|jpe?g|gif|webp|mp4|webm)$' || fail "the notes link $m: only png, jpg, gif, webp, mp4 or webm"
  case $m in duckdock-* | SHA256SUMS) fail "the notes link $m: a release file's name" ;; esac
  [ -f "$media_dir/$m" ] || fail "the notes show $m, but $media_dir has no such file"
done

run "sed -i '' -E '1,/\"version\":/s/(\"version\": \")[^\"]*\"/\\1$ver\"/' package.json"
run "[ \"\$(git diff --name-only)\" = package.json ] && grep -q '\"version\": \"$ver\"' package.json"
run "git add package.json"
run "rm -rf $R && mkdir -p $R"
for m in $media; do run "cp '$media_dir/$m' $R/"; done # before release/ goes
run "git rm -q -r --ignore-unmatch release"
run "git commit -q -m 'chore(release): $ver'"
run "git push origin HEAD:main"
[ -z "$recipe" ] || run "bun install --os='*' --cpu='*'"
run "export PATH=/opt/homebrew/opt/rustup/bin:\$HOME/.cargo/bin:\$PATH; bun run desktop:build"
# An ad-hoc signature has no Authority line.
run "codesign --verify --deep --strict $bundle/duckdock.app && codesign -dvv $bundle/duckdock.app 2>&1 | grep '^Authority='"
run "cp dist/duckdock-darwin-arm64 dist/duckdock-linux-x64.gz dist/duckdock-linux-arm64.gz dist/THIRD_PARTY_NOTICES.md $R/"
run "cd $bundle && ditto -c -k --keepParent duckdock.app $R/duckdock-macos-arm64.app.zip"
run "sh scripts/mac-dmg.sh $bundle/duckdock.app $R/duckdock-macos-arm64.dmg"
run "cd $R && shasum -a 256 duckdock-* THIRD_PARTY_NOTICES.md > SHA256SUMS"
run "git tag -a v$ver -m v$ver"
run "git push origin v$ver"
run "gh release create v$ver --verify-tag --title \"v$ver — \$PHRASE\" -F $body $R/*"
echo "released v$ver; now watch the brew workflow run (.agents/rules/release.md)"
