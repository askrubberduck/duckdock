# duckdock

Conductor-like TUI for running Claude Code / Codex sessions on own SSH hosts. Bun + TypeScript.

- `src/protocol.ts` is the wire contract; change it first, then all users.
- `bun run test` runs tests, files in parallel: the slowest file is the wall time, so split a slow
  file rather than grow it (shared helpers: `src/tui/tui-harness.ts`, `src/hostd/hostd-harness.ts`). `bun run dist` builds all targets; it needs every platform's OpenTUI native
  package, so install with `bun install --os='*' --cpu='*'`.
- One full `bun run test` per machine at a time: sessions share the machine, and each run spawns hostds, tmux and
  git by the hundred, so concurrent runs saturate the CPU. Wait while `pgrep -f 'bun test --parallel'` finds one,
  or run only the files you touched.
- hostd must not import `src/tui/` (headless hosts); `src/main.ts` loads modes lazily.
