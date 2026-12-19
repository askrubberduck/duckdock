---
paths:
  - "src/protocol/adapter.ts"
  - "src/protocol/base.ts"
  - "src/adapters/**"
  - "src/agents.ts"
  - "src/install-cmd.ts"
  - "src/hostd/accounts.ts"
  - "src/hostd/updates.ts"
  - "src/hostd/usage-scan.ts"
  - "src/client/native.ts"
  - "src/native-cmd.ts"
---
# Agent adapters

- Per-agent facts live in `AGENT_TRAITS` (`src/agents.ts`, zod- and node-free: hostd and the clients read it), in the
  agent's adapter module, or in a per-agent table in the module that owns the operation. Never in an
  `agent === '…'` branch.
- A table of every agent is a full `Record<AgentKind, …>`, with `null` for "none". Never `Partial`: a new agent
  must get a type error there.
- A role's agent stays `claude` in `src/settings-schema.ts` (`factoryRole`). Its type is that literal.
- A subagent has one call: the call that started it. Its steps and progress (`parent`), its task (`tool`) and its end
  name that call, also after it gets more work. The conformance suite checks this (`resub`).

## Add an agent

1. Add its name to `AGENTS` (`src/protocol/base.ts`). `bun run typecheck` then lists each place below.
2. Fill its `AgentTraits` (`src/agents.ts`).
3. Write its module (`src/adapters/<agent>.ts`, `export const module: AgentModule`) and its entry in `modules`
   (`src/adapters/index.ts`). An ACP agent passes `AcpHooks` to `acpAdapter` (`src/adapters/acp.ts`).
4. Add a fake CLI (`src/adapters/fixtures/fake-<agent>.ts`), a recorded fixture, and its row in `RIGS`
   (`src/adapters/conformance.test.ts`). It passes the conformance suite.
5. Fill the tables that typecheck names: `INSTALLABLE` (`src/install-cmd.ts`), `LOGIN_ARGS` (`src/client/native.ts`),
   `nativeCmd` (`src/native-cmd.ts`), `RESOLVE` (`src/hostd/accounts.ts`), `MARKETS`, `LISTS` and `PRESENT`
   (`src/hostd/marketplaces.ts`), `configFiles` and `AUTHS` (`src/hostd/server.ts`), and the mock's hosts and
   seed (`src/client/mock/`).
6. Add its look: `SIGN_IN` (`src/client/look.ts`), its `AgentGlyph` (`src/app/ui/icons.tsx`), its colour
   `agent-<agent>` (`src/app/ui/tokens.css`, `src/app/style-*.css`, `src/tui/views.tsx`), and its i18n keys in
   `en.ts` and `ru.ts`. Typecheck does not find the i18n keys: grep for an existing agent's.
7. With transcripts, add its scanner to `src/hostd/usage-scan.ts`.
