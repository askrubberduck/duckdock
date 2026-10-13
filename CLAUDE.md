# duckdock

Conductor-like TUI for running Claude Code / Codex sessions on own SSH hosts. Bun + TypeScript.

- `src/protocol.ts` is the wire contract; change it first, then all users.
- `bun test` runs tests. `bun run dist` builds all targets; it needs every platform's OpenTUI native
  package, so install with `bun install --os='*' --cpu='*'`.
- hostd must not import `src/tui/` (headless hosts); `src/main.ts` loads modes lazily.
