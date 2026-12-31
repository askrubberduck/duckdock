// Wire contract between client and hostd, and between hostd and agent adapters.
// This file only gathers them: the types and the shared rules are in protocol/, one file a subject, the methods with their
// params and results in protocol/rpc/, the factory line in protocol/factory/. A type with a schema is in schema/.
// Change the contract first; every user follows in the same change.

export * from './protocol/base.ts'
export * from './protocol/turn.ts'
export * from './protocol/rest.ts'
export * from './protocol/session.ts'
export * from './protocol/usage.ts'
export * from './protocol/workspace.ts'
export * from './protocol/secret-ref.ts'
export * from './protocol/osc-status.ts'
export * from './protocol/forge.ts'
export * from './protocol/pr.ts'
export * from './protocol/artifact.ts'
export * from './protocol/host.ts'
export * from './protocol/tracker.ts'
export * from './protocol/settings.ts'
export * from './protocol/board.ts'
export * from './protocol/spawn.ts'
export * from './protocol/factory/when.ts'
export * from './protocol/factory/size.ts'
export * from './protocol/factory/steps.ts'
export * from './protocol/factory/line.ts'
export * from './protocol/factory/models.ts'
export * from './protocol/factory/decisions.ts'
export * from './protocol/factory/hub.ts'
export * from './protocol/factory/item.ts'
export * from './protocol/factory/waits.ts'
export * from './protocol/factory/acts.ts'
export * from './protocol/factory/why.ts'
export * from './protocol/factory/foreman.ts'
export * from './protocol/factory/talk.ts'
export * from './protocol/rpc/rpc.ts'
export * from './protocol/kits.ts'
export * from './protocol/folders.ts'
export * from './protocol/groups.ts'
export * from './protocol/archive.ts'
export * from './protocol/hub.ts'
export * from './protocol/automation.ts'
export * from './protocol/helper.ts'
export * from './protocol/notes.ts'
export * from './protocol/bot.ts'
export * from './protocol/screen.ts'
export * from './protocol/box.ts'
export * from './protocol/pool.ts'
export * from './protocol/alarm.ts'
export * from './protocol/away.ts'
export * from './protocol/heavy.ts'
export * from './protocol/adapter.ts'

export type {
  AskOption,
  BlobInfo,
  ChannelId,
  DiffAt,
  FileInput,
  ImageInput,
  MovedTree,
  MoveMeta,
  TaskMeta,
  MovedChat,
  ForemanFacts,
  OthersFacts,
  ProjectId,
  RelayChat,
  ScreenDo,
  ScreenAt,
  ScreenInput,
  ScreenPin,
  SessionId,
  TicketDraft,
  TrackerArgs,
  WorkspaceId,
} from './schema/params/params.ts'
export type {
  AgentConfig,
  AgentSettings,
  ArchiveSettings,
  AutoUpdate,
  BoxChoice,
  BoxSettings,
  DecisionSettings,
  DockSettings,
  FactoryKindSettings,
  FactoryMerge,
  FactoryRelease,
  FactorySettings,
  GateConfig,
  GroupId,
  HostFactorySettings,
  HostSettings,
  LimitMode,
  MachineId,
  PeerHost,
  PermissionRule,
  PoolHost,
  ProjectSettings,
  SpawnSettings,
  SyncedTrackers,
  TaskRow,
  Trackers,
  TrackersPatch,
} from './schema/settings.ts'
