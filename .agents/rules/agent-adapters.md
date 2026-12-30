---
paths:
  - "src/protocol/adapter.ts"
  - "src/protocol/base.ts"
  - "src/adapters/**"
  - "src/agents.ts"
  - "src/install-cmd.ts"
  - "src/hostd/agents/accounts.ts"
  - "src/hostd/agents/host-status.ts"
  - "src/hostd/kits/marketplaces.ts"
  - "src/hostd/agents/updates.ts"
  - "src/node/versions.ts"
  - "src/hostd/usage/scan.ts"
  - "src/client/agents/native.ts"
  - "src/native-cmd.ts"
---
# Agent adapters

- Per-agent facts live in `AGENT_TRAITS` (`src/agents.ts`), in the agent's adapter module, or in a per-agent table.
  Such a table is in the module that owns the operation. Never put these facts in an `agent === '…'` branch.
  `AGENT_TRAITS` is zod- and node-free, because hostd and the clients read it.
- A chat's agent is an `AgentId`: a built-in one (`AgentKind`), or one over ACP (`acp:<id>`). Read its facts with
  `traitsOf`, its name with `agentName`, its module with `moduleOf`, its settings with `agentSettingsOf`. Index a table
  only by an `AgentKind`.
- A table of every agent is a full `Record<AgentKind, …>`, with `null` for "none". Never use `Partial`: a new agent
  must get a type error there.
- A subagent has one call: the call that started it. Its steps and progress (`parent`), its task (`tool`) and its end
  name that call, also after it gets more work. The conformance suite checks this (`resub`).

- An agent over ACP needs no code: the host's settings name its command, and `src/adapters/acp-generic.ts` reads its
  modes, models and way to resume from its own answers. Never add a fact of one such agent there.
- `findAcp` (`src/hostd/agents/host-status.ts`) finds its version and its installer by the command. A command that only launches
  the agent (`npx`, `docker`) has neither: an update would replace the launcher.

- The catalog (`src/hostd/agents/acp-registry.ts`) reads the public ACP registry and installs an agent into the host's settings,
  as an entry like the human's own. Nothing else may ask whether an agent came from the catalog: `ToolStatus.via` says how
  it updates. If you add a built-in agent, add the registry's wrapper of it to `BUILT_IN` there.

## Add an agent

1. Add its name to `AGENTS` (`src/protocol/base.ts`). `bun run typecheck` then lists each place below.
2. Fill its `AgentTraits` (`src/agents.ts`).
3. Write its module (`src/adapters/<agent>.ts`, `export const module: AgentModule`) and its entry in `modules`
   (`src/adapters/index.ts`). An ACP agent passes `AcpHooks` to `acpAdapter` (`src/adapters/acp.ts`).
4. Add a fake CLI (`src/adapters/fixtures/fake-<agent>.ts`), a recorded fixture, and its row in `RIGS`
   (`src/adapters/conformance.test.ts`). It passes the conformance suite.
5. Fill the tables that typecheck names: `INSTALLABLE` (`src/install-cmd.ts`), `LOGIN_ARGS` and `LOGOUT_ARGS`
   (`src/client/agents/native.ts`), `nativeCmd` (`src/native-cmd.ts`), `RESOLVE` (`src/hostd/agents/accounts.ts`), `MARKETS`,
   `LISTS` and `PRESENT` (`src/hostd/kits/marketplaces.ts`), `configFiles` and `AUTHS` (`src/hostd/agents/host-status.ts`), and
   the mock's hosts and seed (`src/client/mock/`).
6. Add its look: `AGENT_NAME` and `SIGN_IN` (`src/client/look.ts`), its `AgentGlyph` (`src/app/ui/icons.tsx`), its
   colour `agent-<agent>` (`src/app/ui/tokens.css`, `src/app/ui/ui-components.css`, `src/app/**/*.css`,
   `src/tui/views.tsx`), and its i18n keys in `en.ts` and `ru.ts`. Typecheck does not find the i18n
   keys: grep for an existing agent's.
7. If the agent has transcripts, add its scanner to `src/hostd/usage/scan.ts`.
