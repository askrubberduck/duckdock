---
paths:
  - "src/hostd/factory/**"
  - "src/hostd/sessions/**"
  - "src/hostd/server/server.ts"
  - "src/client/mock.ts"
  - "src/client/mock/**"
  - "src/client/hosts/conn.ts"
  - "src/lib/lifetime.ts"
  - "src/serve/main.ts"
  - "src/serve/remote/remote.ts"
---
# Composition roots

The roots are hostd's `createFactory` (`src/hostd/factory/factory.ts`), `createSessions` (`src/hostd/sessions/sessions.ts`) and
`createTurns` (`src/hostd/sessions/turns.ts`), and the mock's `createMockClient`, `createSessions` and
`createWorkspaces`. Each root's file lists its modules.

- `hostd/factory/machine.ts` is the only writer of an item's state and `ver`. It owns the one check on `ver` after an await.
- Each factory stage module is `read → decide → apply`. A decide is a pure function in
  `src/hostd/factory/steps.ts`.
- A factory module registers its own listener (`on`) as it is created. `factory.ts` keeps only config, the machine's
  own listeners and the startup.
- A part of `createTurns` that needs the live chats gets `lives` as an argument, never by a global.
- In `createFactory` and `createSessions`, each module owns its state. The other modules get it only through the
  typed `Ctx`, by a call, never by a read of its maps. A new `Ctx` member needs a second module that uses it.
- A composition root (`createFactory`, `createSessions`, the mock's `createMockClient`) builds without a cast. Each
  module is `createX(cx: Deps, mods: () => Ctx)`. It reads `Deps` at construction, and calls other modules only
  through `mods()`, inside a function body.
- The root checks `Deps` with `satisfies`, types the helpers as `Omit<Ctx, keyof Deps>` and builds
  `const cx: Ctx = Object.assign(deps, helpers)`. A handle that only the root uses (timers, stop functions) stays out
  of `Ctx`.
- A root that stops registers its timers and subscriptions in one `lifetime()` (`src/lib/lifetime.ts`), where it starts
  them. The roots that stop are hostd's `createFactory`, `createSessions` and `hostd/server/server.ts`, serve's `main.ts` and
  `remote.ts`, and `client/hosts/conn.ts` for each host. A root's `stop()` is that lifetime's stop, which runs them newest first.
  Never use a bare `setInterval` in such a root. A stop that must run in another order is one ordered `add`. An async
  teardown (sessions, scripts, remote `stopAll`) stays outside it.
- The mock and the frontends have no stop and live as long as their process. They keep bare timers. React hooks keep
  their `useEffect` cleanups.
- A part of the mock's `createSessions` reaches `push`, `play` and `start` through the `Later` port, only inside a
  function body.
