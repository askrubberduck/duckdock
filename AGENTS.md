# duckdock

Conductor-like TUI for running Claude Code / Codex sessions on own SSH hosts. Bun + TypeScript.

- `src/protocol.ts` is the wire contract; change it first, then all users.
- `bun run test` runs tests, files in parallel: the slowest file is the wall time, so split a slow
  file rather than grow it (shared helpers: `src/tui/tui-harness.ts`, `src/hostd/hostd-harness.ts`).
  `bun run dist` builds all targets; it needs every platform's OpenTUI native package, so install
  with `bun install --os='*' --cpu='*'`.
- One full `bun run test` per machine at a time: sessions share the machine, and each run spawns
  hostds, tmux and git by the hundred, so concurrent runs saturate the CPU. Wait while
  `pgrep -f '^[^ ]*bun test --parallel'` finds one (anchored: a bare pattern matches the waiting
  shell's own command line, so a wait loop never ends), or run only the files you touched.
- hostd must not import `src/tui/` (headless hosts); `src/main.ts` loads modes lazily.
- No backward compatibility: one human, always on the latest build. No migrations or shims for old
  rows, old hostd/client versions, rollback or mixed-version moves; dismiss review findings that rest
  only on them.

## The human's shorthand

Answer in the human's language (usually Russian).

- "PR, мёрж": push, open a PR, `gh pr merge <n> --squash --admin --match-head-commit <sha>`. The org
  ruleset lets only admins into `main`, so `--admin` is the normal path.
- "без гейта": skip the review gate, still run the tests. "без гейтов и тестов": skip both.
  "гейт только свой": your own review only, no cross-model reviewers. "на зелёном": merge once tests
  and CI pass.
- "релиз": the release recipe below. "локальная сборка", "скомпилируй локально": only
  `bun run desktop:build` (step 2 below); no tag, no GitHub release, no brew.
- "в бэклог": `backlog.md` in the human's docs dir (named in the human's global agent instructions;
  ask if you don't have them). "заведи билет": Jira project `DD` through the duckdock MCP
  `ticket_create`.
- "кодекс закончился": Claude takes the Codex reviewer seats until "кодекс вернулся".
- Commit messages end with a `Quacked-At: <agents>` trailer naming every AI agent that contributed;
  never `Co-Authored-By` for an agent.

## Release

`scripts/release.sh X.Y.Z <notes>` (`--dry-run` prints the commands). It refuses outside the main
checkout (first entry of `git worktree list`), on a dirty tree or behind `origin/main`: a dirty tree
stamps `-dirty` into the build id. It needs the `bun install --os='*' --cpu='*'` above. The notes
file's first line is the title phrase (`vX.Y.Z — <phrase>`, one line in the style of past titles);
the rest, the release body, covers the changes since the previous tag. With no arguments it is the
`[factory.release]` recipe (`.duckdock/settings.toml`): run by hostd in its own detached worktree at
`origin/main`, it bumps the newest tag's patch, takes the notes from the commit subjects since it
and installs the packages itself.

Publishing (not a prerelease) triggers `.github/workflows/brew.yml` (`scripts/brew-release.sh`).
Watch the run, then check that the tap's `Casks/duckdock.rb` carries the new version. Rerun with
`gh workflow run brew -f tag=vX.Y.Z`.

## UI work

- Design first, in the one OpenDesign project `duckdock`; never create a per-task project. After the
  change lands, update the design to match what shipped.
- A feature lands in the app (`src/app`), the TUI (`src/tui`) and both `src/i18n/{en,ru}.ts`, unless
  the human scopes it to one.
- Conductor is a reference, not a template.

## Git

- A branch belongs to one workspace only.
- Set work aside with a WIP commit, never `git stash`: the stash stack is shared by every worktree.
