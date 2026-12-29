// hostd's RPC params, one schema per method, checked once at dispatch (hostd/server.ts handle). Objects are not
// strict: other keys pass. Semantic checks (the session exists, the verdict fits the matter) stay in the handlers.
import type { z } from 'zod'

import { AUTOMATION_PARAMS } from './params-automation-schema.ts'
import { BOARD_PARAMS } from './params-board-schema.ts'
import { BOX_PARAMS } from './params-box-schema.ts'
import { FACTORY_PARAMS } from './params-factory-schema.ts'
import { FOLDER_PARAMS } from './params-folders-schema.ts'
import { HELPER_PARAMS } from './params-helper-schema.ts'
import { HOST_PARAMS } from './params-host-schema.ts'
import { HUB_PARAMS } from './params-hub-schema.ts'
import { KIT_PARAMS } from './params-kits-schema.ts'
import { NOTES_PARAMS } from './params-notes-schema.ts'
import { SCREEN_PARAMS } from './params-screen-schema.ts'
import { SESSION_PARAMS } from './params-session-schema.ts'
import { WORKSPACE_PARAMS } from './params-workspace-schema.ts'
import type { Method } from './protocol.ts'

export {
  KEY,
  MAX_SEND,
  OP_ARGS,
  RELAY_TAGS,
  projectId,
  sessionId,
  sessionOpts,
  ticketActs,
  ticketDrafts,
  trackerArgs,
  workspaceId,
} from './params-base-schema.ts'
export type {
  AskOption,
  BlobInfo,
  ChannelId,
  DiffAt,
  FileInput,
  ImageInput,
  MovedTree,
  MoveMeta,
  ProjectId,
  RelayAuthor,
  RelayChat,
  RelayPost,
  SessionId,
  TaskMeta,
  TicketAct,
  TicketDraft,
  TrackerArgs,
  WorkspaceId,
} from './params-base-schema.ts'
export type { ScreenAt, ScreenDo, ScreenInput, ScreenPin } from './params-screen-schema.ts'
export type { ForemanFacts, OthersFacts } from './params-factory-schema.ts'
export type { MovedChat } from './params-workspace-schema.ts'

export const PARAMS = {
  ...HOST_PARAMS,
  ...HELPER_PARAMS,
  ...WORKSPACE_PARAMS,
  ...SESSION_PARAMS,
  ...BOARD_PARAMS,
  ...FACTORY_PARAMS,
  ...HUB_PARAMS,
  ...KIT_PARAMS,
  ...FOLDER_PARAMS,
  ...BOX_PARAMS,
  ...SCREEN_PARAMS,
  ...AUTOMATION_PARAMS,
  ...NOTES_PARAMS,
} satisfies Record<Method, z.ZodType>
export type ParamsOf = { [M in Method]: z.infer<(typeof PARAMS)[M]> }
