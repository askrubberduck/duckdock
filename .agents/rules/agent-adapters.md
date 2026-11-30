---
paths:
  - "src/adapters/**"
  - "src/agents.ts"
  - "src/install-cmd.ts"
  - "src/hostd/accounts.ts"
  - "src/hostd/updates.ts"
  - "src/hostd/usage-scan.ts"
  - "src/client/native.ts"
---
# Agent adapters

- Per-agent facts live in `AGENT_TRAITS` (`src/agents.ts`, zod- and node-free: hostd and the clients read it), in the
  agent's adapter module, or in a per-agent table in the module that owns the operation. Never in an
  `agent === '…'` branch.
- A new agent is an entry in: `AGENTS` (`src/protocol.ts`), `AGENT_TRAITS`, each table of
  `src/adapters/index.ts`, `importers` (`src/adapters/import.ts`, with its module's `importer`), `RESOLVE`
  (`src/hostd/accounts.ts`), `AGENT_INSTALL` (`src/install-cmd.ts`), `AGENT_LATEST` (`src/hostd/updates.ts`),
  `LOGIN_ARGS` (`src/client/native.ts`), `AUTHS` (`src/hostd/server.ts`) and, with transcripts, the scanner in `src/hostd/usage-scan.ts`.
- A role's agent stays `claude` in `src/settings-schema.ts` (`factoryRole`). Its type is that literal.
