# duckdock

Conductor-like TUI for running Claude Code / Codex sessions on own SSH hosts. Bun + TypeScript.

- `src/protocol.ts` is the wire contract; change it first, then all users.
- `bun run test` runs tests, files in parallel: the slowest file is the wall time, so split a slow
  file rather than grow it (shared helpers: `src/tui/tui-harness.ts`, `src/hostd/hostd-harness.ts`).
  `bun run dist` builds all targets; it needs every platform's OpenTUI native package, so install
  with `bun install --os='*' --cpu='*'`.
- One full `bun run test` per machine at a time: sessions share the machine, and each run spawns
  hostds, tmux and git by the hundred, so concurrent runs saturate the CPU. Wait while
  `pgrep -f 'bun test --parallel'` finds one, or run only the files you touched.
- hostd must not import `src/tui/` (headless hosts); `src/main.ts` loads modes lazily.
- No backward compatibility: one user, always on the latest build. No migrations or shims for old
  rows, old hostd/client versions, rollback or mixed-version moves; dismiss review findings that rest
  only on them.

## Owner's shorthand

Answer in the owner's language (usually Russian).

- "PR, мёрж": push, open a PR, `gh pr merge <n> --squash --admin --match-head-commit <sha>`. The org
  ruleset lets only admins into `main`, so `--admin` is the normal path.
- "без гейта": skip the review gate, still run the tests. "без гейтов и тестов": skip both.
  "гейт только свой": your own review only, no cross-model reviewers. "на зелёном": merge once tests
  and CI pass.
- "релиз": the release recipe below. "локальная сборка", "скомпилируй локально": only
  `bun run desktop:build` (step 2 below); no tag, no GitHub release, no brew.
- "в бэклог": `backlog.md` in the owner's docs dir (named in the owner's global agent instructions;
  ask if you don't have them). "заведи билет": Jira project `DD` through the duckdock MCP
  `ticket_create`.
- "кодекс закончился": Claude takes the Codex reviewer seats until "кодекс вернулся".
- Commit messages end with a `Quacked-At: <agents>` trailer naming every AI agent that contributed;
  never `Co-Authored-By` for an agent.

## Release

Cut from the main checkout (first entry of `git worktree list`), not from a workspace, on a clean tree
at the latest `origin/main`: a dirty tree stamps `-dirty` into the build id.

1. Commit `release: X.Y.Z` bumping only `package.json` `version` (tauri reads it from there), and
   push it straight to `main` (`git push origin HEAD:main`, admin bypass; no PR).
2. `export PATH=/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH; bun run desktop:build`. It runs
   `bun run dist`, so the `bun install --os='*' --cpu='*'` above is required.
3. Assets, with bare file names in `SHA256SUMS` (`brew-release.sh` matches them exactly):
   ```sh
   R=/tmp/duckdock-rel-X.Y.Z; rm -rf $R; mkdir -p $R; cp dist/duckdock-darwin-arm64 dist/duckdock-linux-x64.gz dist/duckdock-linux-arm64.gz $R/
   (cd desktop/src-tauri/target/release/bundle/macos && ditto -c -k --keepParent duckdock.app $R/duckdock-macos-arm64.app.zip)
   (cd $R && shasum -a 256 duckdock-* > SHA256SUMS)
   ```
4. `git tag -a vX.Y.Z -m vX.Y.Z`, push the tag, then
   `gh release create vX.Y.Z --verify-tag --title "vX.Y.Z — <phrase>" -F <notes> $R/*`. The notes
   cover the changes since the previous tag; the phrase is one line in the style of past titles.
5. Publishing (not a prerelease) triggers `.github/workflows/brew.yml` (`scripts/brew-release.sh`).
   Watch the run, then check that the tap's `Casks/duckdock.rb` carries the new version. Rerun with
   `gh workflow run brew -f tag=vX.Y.Z`.

## UI work

- Design first, in the one OpenDesign project `duckdock`; never create a per-task project. After the
  change lands, update the design to match what shipped.
- A feature lands in the app (`src/app`), the TUI (`src/tui`) and both `src/i18n/{en,ru}.ts`, unless
  the owner scopes it to one.
- Conductor is a reference, not a template.

## Git

- A branch belongs to one workspace only.
- Set work aside with a WIP commit, never `git stash`: the stash stack is shared by every worktree.
