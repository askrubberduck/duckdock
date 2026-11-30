---
paths:
  - "src/hostd/factory*.ts"
  - "src/hostd/sessions*.ts"
  - "src/hostd/server.ts"
  - "src/client/mock.ts"
  - "src/client/mock/**"
  - "src/client/conn.ts"
  - "src/lifetime.ts"
  - "src/serve/main.ts"
  - "src/serve/remote.ts"
---
# Composition roots

hostd's factory and sessions are context modules that a root composes:
- `createFactory` (`src/hostd/factory.ts`) composes seven: `factory-line.ts` (tick, admission, builder and reviewer
  chats, settle, views), `factory-roles.ts` (role chats, questions, disputes, acceptance), `factory-gate.ts` (enqueue,
  intake, the gate's verdicts, class, tracker writes), `factory-product.ts` (product, watch, decide model),
  `factory-release.ts` (PR, status comment, merge, held windows, cut), `factory-lessons.ts`, `factory-metrics.ts`.
  `factory.ts` keeps the item's core (`set`, `move()`, `log`, config) and the startup.
- `createSessions` (`src/hostd/sessions.ts`) composes eight: `sessions-turns.ts` (live chats, turns, asks, tasks),
  `sessions-workspaces.ts` (projects, worktrees), `sessions-diff.ts`, `sessions-transfer.ts`, `sessions-peers.ts`,
  `sessions-board.ts` (the project board; its SQL in `board-store.ts`), `sessions-artifacts.ts` (a chat's published
  files and a workspace's artifact list), `sessions-refs.ts` (a message's references: snapshots, grants, asks).
- In `createFactory` and `createSessions`, each module owns its state. The other modules get it only through the
  typed `Ctx`, by a call, never by a read of its maps. A new `Ctx` member needs a second module that uses it.
- A composition root (`createFactory`, `createSessions`, the mock's `createMockClient`) builds without a cast. Each
  module is `createX(cx: Deps, mods: () => Ctx)`. It reads `Deps` at construction, and calls other modules only
  through `mods()`, inside a function body.
- The root checks `Deps` with `satisfies`, types the helpers as `Omit<Ctx, keyof Deps>` and builds
  `const cx: Ctx = Object.assign(deps, helpers)`. A handle that only the root uses (timers, stop functions) stays out
  of `Ctx`.
- A root that stops (hostd's `createFactory`, `createSessions`, `server.ts`; serve's `main.ts` and `remote.ts`;
  `conn.ts` for each host) registers its timers and subscriptions in one `lifetime()` (`src/lifetime.ts`), where it
  starts them. Its `stop()` is that lifetime's stop, which runs them newest first. No bare `setInterval` in such a
  root. A stop that must run in another order is one ordered `add`. An async teardown (sessions, scripts, remote
  `stopAll`) stays outside it.
- The mock and the frontends have no stop and live as long as their process. They keep bare timers. React hooks keep
  their `useEffect` cleanups.
