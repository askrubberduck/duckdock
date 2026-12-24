---
paths:
  - "src/settings-schema.ts"
  - "src/hostd/settings.ts"
  - "src/hostd/settings-layers.ts"
  - "src/env-over.ts"
  - "src/protocol/groups.ts"
  - "src/client/prefs.ts"
  - "src/client/conn.ts"
---
# Settings

- A retired setting never breaks a thing and never nags (the human, 2026-11-21). Delete its key from the schema.
  The sweep of the saved layers (`createSettings`, `src/hostd/settings.ts`) drops it silently (`unknownKey`). Show no
  error, no warning and no `!` for a key that changes nothing. A key from a repo's file still shows as ignored,
  because that file is a trust boundary.
- Only the human's layers set `factory.foreman`. `checkProject` drops it from a repo's file and shows it as ignored: an
  agent can edit that file.
- An agent pick (provider, model, effort, fast) is one `AgentConfig` (`agentConfig` in `src/settings-schema.ts`).
  This applies to a task's model, a kind's builder and the loadout's `Slot`. It applies to a gate's model too
  (`gateConfig`: claude or a decision provider). A layer and a patch replace it whole (`merge`'s `ATOMIC` and
  `PICK` in `src/hostd/settings-layers.ts`). The app edits it with `ModelMenu`, the TUI with `modelPick`.
- `envOver` (`src/env-over.ts`) owns the order of the env layers. The later one wins: process, shared
  (the host group's env, else `dock.env`), host, agent, repo, project file, project on the host, chat. Never spread
  env layers by hand.
- The shared env and MCP servers are a host group's (`HostGroup`, `src/protocol/groups.ts`). hostd keeps its group's
  (`settings.group`) over `dock.json`'s. `dockIntoGroup` (`src/client/prefs.ts`) moves `dock.json`'s into `main` once,
  only the keys that `main` lacks. `settings.dock` still carries them for a source before 0.10.0.
- The shared env refuses the `EXEC_ENV` names and each agent's `homeEnv`. If a host lacks a secret
  that a shared variable names, hostd leaves that variable out there. The chat starts, and
  `SettingsView.sharedMissing` names the secret. A host variable with a missing secret still stops the start.
- `readDock` (`src/client/prefs.ts`) gives nothing for a `dock.json` with a bad key under `permissions` or `env`. A
  part of either would replace the whole one on each host.
- `HostState.dockWait`: the hub has not taken the last edit. `conn.ts` derives it, and both frontends read it through
  `dockWaits` (`src/client/store.ts`).
- A moved panel carries `dock.json` and the mark `dock.json.copy`. No client root sends that copy (`dockToSend`,
  `src/client/prefs.ts`), and `patchDock` refuses an edit. `conn.ts` refuses `vault.set`, `vault.delete`,
  `group.put` and `group.delete` there: the whole shared list is read-only (the human, 2026-12-04). The mark is a file
  of its own, so a `prefs.json` that does not parse cannot undo it. The shared Labs (`sharedLabs`) are read-only
  there too. If the human deletes the copied `dock.json`, read-only ends. That machine then sends its Labs.
- What a hub took last lives in `hub-took.json`, one hash for each hub. Nothing watches it. Never keep client state
  in `prefs.json` from an automatic path.
