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
- `createFactory` (`src/hostd/factory.ts`) composes twenty-seven: `factory-machine.ts` (the only writer of an item's
  state and `ver`: `transition`, `hold`, `patch`, the compare-and-set on `ver` before an act after an await (`apply`), the log, and the
  listeners that act on a write, `judge`: a binding's `judged` mark in the act's transaction), `factory-engine.ts` (the
  scheduler: tick, the item lock `serial`, admission to a wip place, `step` to the item's stage), the stage modules
  `factory-stage-build.ts` (a run's start, the builder's judgment, a provider's wait), `factory-stage-check.ts` (the
  project's check), `factory-stage-review.ts` (the way to review, the seats' steps, settle, diverge) and
  `factory-stage-run.ts` (a project's own step),
  each one `read → decide → apply` with its decide in `factory-steps.ts` (pure, not a
  composed module), `factory-views.ts` (an item's views and
  preview builds), `factory-chats.ts` (the turn router: a line chat's event to its binding's role, a turn's charge,
  outages, a removed chat, the watchdog, a limit's resume), `factory-race.ts` (the twin, the race's win and loser),
  `factory-plan.ts` (the plan stage: a deep item's planner chat, `factory_plan`, the plan in), `factory-seats.ts` (protected paths, risk
  seats, a seat's review entry), `factory-human.ts` (the human's resolve, stop, rank, halt, the To PR calls under way),
  `factory-outage.ts` (providers out, probes, waits), `factory-roles.ts` (role chats,
  questions, disputes, acceptance), `factory-gate.ts` (enqueue, intake, the gate's verdicts, class),
  `factory-line.ts` (the line's steps and a ticket's way on them, the readiness card; `factory-path.ts` is its pure part),
  `factory-writes.ts` (a line chat's tracker writes, the write batch), `factory-hooks.ts` (a project's command on an event), `factory-journal.ts` (the decision journal, the week's autopass cap, the gate's pause),
  `factory-decide.ts` (the decide model's fast answers and evals), `factory-release.ts` (PR, status comment, held windows), `factory-late.ts` (late defects: a later commit that repairs landed work), `factory-cut.ts` (`[factory.release]`'s cut, sign-off, settle), `factory-merge.ts` (`[factory.merge]`'s facts,
  the merge queue, the merge), `factory-lessons.ts`, `factory-foreman.ts` (the advice on a parked item),
  `factory-metrics.ts`.
  `factory.ts` keeps config, the machine's own listeners (status, chat rows, board wakes) and the startup. The
  machine is part of `Deps`; a module registers its own listener (`on`) as it is created. So are the bindings
  (`factory-bindings.ts`): an item's chat for each role (builder, reviewer seat, planner, `role:<name>`), its brief,
  reminder and hold (`ask`), and the binding of a chat id (`bindingOf`).
- `createSessions` (`src/hostd/sessions.ts`) composes ten: `sessions-turns.ts` (live chats, their events and turns),
  `sessions-workspaces.ts` (worktrees), `sessions-projects.ts` (projects), `sessions-files.ts` (a workspace's files), `sessions-diff.ts`, `sessions-transfer.ts`, `sessions-peers.ts`,
  `sessions-board.ts` (the project board; its SQL in `board-store.ts`), `sessions-artifacts.ts` (a chat's published
  files and a workspace's artifact list), `sessions-refs.ts` (the snapshots of a message's tags).
- `createTurns` keeps the live chats (`lives`), their events and turns. It builds six parts. Five read `lives`
  through a typed port, never by a global: `sessions-asks.ts` (approvals, questions, dead asks, plans, the auto
  reviewer), `sessions-agent.ts` (the adapter's start, resume and stop, configure), `sessions-output.ts` (streamed
  output, background tasks' output), `sessions-starts.ts` (create, import), `sessions-lifecycle.ts` (rewind, rename,
  release, native, reclaim, archive, restore, remove). `sessions-handles.ts` (chat handles) needs no port.
  `sessions-live.ts` holds the shared `Live` type and its helpers.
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
- The mock's `createSessions` (`src/client/mock/sessions.ts`) composes `sessions-board.ts`, `sessions-turns.ts`,
  `sessions-limits.ts`, `sessions-queue.ts`, `sessions-send.ts`, `sessions-lifecycle.ts`, `sessions-asks.ts` and
  `sessions-tools.ts`. `sessions-core.ts` holds the chats' shared events, timers and lookups (`Core`). The parts
  reach `push`, `play` and `start` through the `Later` port, only inside a function body.
- The mock's `createWorkspaces` (`src/client/mock/workspaces.ts`) composes `projects.ts`, `folders.ts`, `files.ts`,
  `prs.ts`, `scripts.ts` and `transfer.ts`. `workspaces-core.ts` holds a workspace's shared lookups and refusals.
