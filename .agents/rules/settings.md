---
paths:
  - "src/settings-schema.ts"
  - "src/hostd/settings.ts"
---
# Settings

- A retired setting never breaks a thing and never nags (the human, 2026-11-21). Delete its key from the schema.
  The sweep of the saved layers (`createSettings`, `src/hostd/settings.ts`) drops it silently (`unknownKey`). Show no
  error, no warning and no `!` for a key that changes nothing. A key from a repo's file still shows as ignored,
  because that file is a trust boundary.
- An agent pick (provider, model, effort, fast) is one `AgentConfig` (`agentConfig` in `src/settings-schema.ts`).
  This applies to the builder, a kind's builder, a pool entry, a role, the loadout's `Slot`, and a gate's model
  (`gateConfig`: claude or typesafe). A layer and a patch replace it whole (`merge`'s `ATOMIC` in
  `src/hostd/settings.ts`). The app edits it with `ModelMenu`, the TUI with `modelPick`.
