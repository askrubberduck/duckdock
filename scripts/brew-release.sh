#!/bin/sh
# Publish a duckdock release to the public tap: brew-release.sh [--dry-run] <tag>.
# The formula and the cask take the binaries from the tap itself, so they are re-hosted on a
# duckdock-<version> release of askrubberduck/homebrew-tap, then Formula/duckdock.rb (Linux) and
# Casks/duckdock.rb (macOS: app + its CLI sidecar) are rendered against it and pushed. --dry-run
# downloads and prints only.
set -eu
dry=
[ "${1:-}" = --dry-run ] && { dry=1; shift; }
tag=${1:?usage: brew-release.sh [--dry-run] <tag>}
case $tag in v[0-9]*) ;; *) echo "tag must look like vX.Y.Z" >&2; exit 2 ;; esac
ver=${tag#v}
src=askrubberduck/duckdock
# The source repo's releases, read with SRC_TOKEN when the workflow gives one: its GH_TOKEN reaches the tap alone.
src_gh() { if [ -n "${SRC_TOKEN-}" ]; then GH_TOKEN=$SRC_TOKEN gh "$@"; else gh "$@"; fi; }
tap=askrubberduck/homebrew-tap
rel=duckdock-$ver
base=https://github.com/$tap/releases/download/$rel
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

mkdir "$tmp/dl"
# Only these go to the tap.
files="duckdock-darwin-arm64 duckdock-linux-x64.gz duckdock-linux-arm64.gz duckdock-macos-arm64.app.zip duckdock-macos-arm64.dmg THIRD_PARTY_NOTICES.md"
src_gh release download "$tag" -R "$src" -D "$tmp/dl" -p SHA256SUMS $(printf -- '-p %s ' $files)
(cd "$tmp/dl" && shasum -a 256 -c --ignore-missing SHA256SUMS)
# The notes are public (.agents/rules/release.md): the tap and duckdock.dev's changelog show them. The images and
# videos they link on the tap's release go public too, and nothing else (release.sh checks the same pattern).
src_gh release view "$tag" -R "$src" --json body -q .body >"$tmp/notes.md"
media=$(grep -oE "github\.com/$tap/releases/download/$rel/[A-Za-z0-9._-]+\.(png|jpe?g|gif|webp|mp4|webm)" "$tmp/notes.md" | sed 's|.*/||' | sort -u)
[ -z "$media" ] || src_gh release download "$tag" -R "$src" -D "$tmp/dl" $(printf -- '-p %s ' $media)
sum() { awk -v f="$1" '$2 == f { print $1 }' "$tmp/dl/SHA256SUMS"; }
# An empty sum would render sha256 "" (set -e doesn't reach $(...) in a heredoc).
for f in $files; do
  [ -f "$tmp/dl/$f" ] && [ -n "$(sum "$f")" ] || { echo "$f missing from the release or SHA256SUMS" >&2; exit 1; }
done

# The tap's releases are immutable once published: upload to a draft, check, then publish. A
# published one is rechecked, not reuploaded (a rerun after the push failed).
if [ -z "$dry" ]; then
  # The source's "vX.Y.Z — phrase" becomes "duckdock X.Y.Z — phrase".
  name=$(src_gh release view "$tag" -R "$src" --json name -q .name)
  case $name in "$tag"*) phrase=${name#"$tag"} ;; *) phrase= ;; esac
  gh release view "$rel" -R "$tap" >/dev/null 2>&1 ||
    gh release create "$rel" -R "$tap" --draft --target main --title "duckdock $ver$phrase" \
      --notes-file "$tmp/notes.md"
  # Every downloaded file must be on the tap release, fully uploaded, with its size and sha256. Nothing
  # is ever replaced (no --clobber): a concurrent run's clobber deleted an uploaded asset in 0.2.51, so
  # a verified asset stays and a run that finds a different one stops instead of overwriting it.
  want() { echo "${1##*/} $(wc -c <"$1" | tr -d ' ') sha256:$(shasum -a 256 "$1" | cut -d ' ' -f 1)"; }
  assets() {
    gh release view "$rel" -R "$tap" --json assets \
      -q '.assets[] | select(.state == "uploaded") | "\(.name) \(.size) \(.digest)"' >"$tmp/assets"
  }
  complete() {
    assets || return 1
    bad=0
    for p in "$tmp"/dl/*; do
      grep -qxF "$(want "$p")" "$tmp/assets" || { echo "$rel on $tap: ${p##*/} missing or differs" >&2; bad=1; }
    done
    return $bad
  }
  if [ "$(gh release view "$rel" -R "$tap" --json isDraft -q .isDraft)" = true ]; then
    assets || { echo "can't list $rel's assets" >&2; exit 1; }
    for p in "$tmp"/dl/*; do
      grep -qxF "$(want "$p")" "$tmp/assets" && continue
      gh release upload "$rel" -R "$tap" "$p" || { echo "upload of ${p##*/} to $rel failed" >&2; exit 1; }
    done
    complete || { echo "not publishing the incomplete draft $rel" >&2; exit 1; }
    gh release edit "$rel" -R "$tap" --draft=false >/dev/null
  fi
  # Also catches a published-but-incomplete release (immutable: delete it by hand and rerun).
  complete || { echo "$rel on $tap is published but incomplete" >&2; exit 1; }
fi

gh repo clone "$tap" "$tmp/tap" -- --depth 1 -q
cd "$tmp/tap"
mkdir -p Formula Casks
desc="Run Claude Code, Codex and opencode sessions on your SSH hosts from one TUI"
home=https://github.com/$tap

cat >Formula/duckdock.rb <<EOF
class Duckdock < Formula
  desc "$desc"
  homepage "$home"
  version "$ver"
  license "MIT" # duckdock's own; the parts it carries: THIRD_PARTY_NOTICES.md

  # macOS gets the cask, whose app carries this binary. The urls stay outside on_linux: a formula
  # with no url on macOS fails to load, which breaks brew cleanup there.
  depends_on :linux

  on_intel do
    url "$base/duckdock-linux-x64.gz"
    sha256 "$(sum duckdock-linux-x64.gz)"
  end
  on_arm do
    url "$base/duckdock-linux-arm64.gz"
    sha256 "$(sum duckdock-linux-arm64.gz)"
  end

  # Builds \`duckdock host add\` copies to remote hosts; it looks in ../lib/duckdock.
  resource "darwin-arm64" do
    url "$base/duckdock-darwin-arm64"
    sha256 "$(sum duckdock-darwin-arm64)"
  end

  resource "linux-x64" do
    url "$base/duckdock-linux-x64.gz"
    sha256 "$(sum duckdock-linux-x64.gz)"
  end

  resource "linux-arm64" do
    url "$base/duckdock-linux-arm64.gz"
    sha256 "$(sum duckdock-linux-arm64.gz)"
  end

  resource "notices" do
    url "$base/THIRD_PARTY_NOTICES.md"
    sha256 "$(sum THIRD_PARTY_NOTICES.md)"
  end

  def install
    # Raw download keeps its name; Homebrew gunzips the .gz ones to duckdock-linux-<arch>.
    bin.install Dir["duckdock-*"].first => "duckdock"
    chmod 0755, bin/"duckdock" # downloads and gunzip carry no exec bit
    %w[darwin-arm64 linux-x64 linux-arm64].each do |t|
      resource(t).stage { (lib/"duckdock").install Dir["duckdock-*"].first => "duckdock-#{t}" }
    end
    resource("notices").stage { doc.install "THIRD_PARTY_NOTICES.md" }
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/duckdock --version")
  end
end
EOF

# Identifier from desktop/src-tauri/tauri.conf.json. ~/.duckdock is host data and is kept.
rm -f Casks/duckdock-app.rb
cat >Casks/duckdock.rb <<EOF
cask "duckdock" do
  version "$ver"
  sha256 "$(sum duckdock-macos-arm64.app.zip)"

  url "$base/duckdock-macos-arm64.app.zip"
  name "duckdock"
  desc "$desc"
  homepage "$home"

  depends_on arch: :arm64
  depends_on :macos

  app "duckdock.app"
  # The app's sidecar; it finds the Linux host builds in Contents/Resources.
  binary "#{appdir}/duckdock.app/Contents/MacOS/duckdock"

  postflight_steps do
    run "/usr/bin/xattr", args: ["-dr", "com.apple.quarantine", "{{appdir}}/duckdock.app"]
  end

  zap trash: [
    "~/Library/Application Support/dev.askrubberduck.duckdock",
    "~/Library/Caches/dev.askrubberduck.duckdock",
    "~/Library/HTTPStorages/dev.askrubberduck.duckdock",
    "~/Library/Preferences/dev.askrubberduck.duckdock.plist",
    "~/Library/Saved Application State/dev.askrubberduck.duckdock.savedState",
    "~/Library/WebKit/dev.askrubberduck.duckdock",
  ]

  caveats "duckdock.app is not notarized by Apple; its quarantine flag is removed on install."
end
EOF

# The duckdock section is rewritten each release (it runs to the end of the file); the rest is kept.
awk '/^## duckdock$/ { exit } { print }' README.md >README.new && mv README.new README.md
cat >>README.md <<'EOF'
## duckdock

Install (Homebrew 7 loads a third-party tap only once you trust it):

```sh
brew tap askrubberduck/tap
brew trust --tap askrubberduck/tap
brew install --cask askrubberduck/tap/duckdock   # macOS (Apple silicon): app, CLI and TUI
brew install askrubberduck/tap/duckdock          # Linux: CLI and TUI
```

Update. Each duckdock release updates this tap; `brew update` fetches it:

```sh
brew update
brew upgrade --cask duckdock   # macOS
brew upgrade duckdock          # Linux
```

Force. If `brew info askrubberduck/tap/duckdock` still shows an old version, or to reinstall the same one:

```sh
brew update --force
brew reinstall --cask duckdock   # macOS
brew reinstall duckdock          # Linux
```

A running host daemon keeps its old version until it restarts; the app offers the restart.
EOF

git add -A
if [ -n "$dry" ]; then
  cat Formula/duckdock.rb Casks/duckdock.rb
  git diff --cached -- README.md
  exit 0
fi
git diff --cached --quiet || { git commit -qm "duckdock $ver" ${QUACKED_AT:+-m "Quacked-At: $QUACKED_AT"} && git push -q; }

# duckdock.dev builds its changelog and the update check's /latest.json from the tap's releases: rebuild
# it after the cask's push, so the site never offers a version brew can't install yet. A failed hook fails the run:
# until the site rebuilds, the update check says no update. A rerun skips the pushed cask and calls the hook again.
if [ -n "${SITE_DEPLOY_HOOK:-}" ]; then
  curl -fsS -X POST "$SITE_DEPLOY_HOOK" >/dev/null || { echo "duckdock.dev rebuild hook failed: run the script again" >&2; exit 1; }
else
  echo "SITE_DEPLOY_HOOK unset: duckdock.dev and the update check wait for the site's next build" >&2
fi
