// hostd's RPC params, one schema per method, checked once at dispatch (hostd/server/server.ts handle). Objects are not
// strict: other keys pass. Semantic checks (the session exists, the verdict fits the matter) stay in the handlers.
import type { z } from 'zod'

import type { Method } from '../../protocol.ts'
import { AUTOMATION_PARAMS } from './automation.ts'
import { BOARD_PARAMS } from './board.ts'
import { BOX_PARAMS } from './box.ts'
import { FACTORY_PARAMS } from './factory.ts'
import { FOLDER_PARAMS } from './folders.ts'
import { HELPER_PARAMS } from './helper.ts'
import { HOST_PARAMS } from './host.ts'
import { HUB_PARAMS } from './hub.ts'
import { KIT_PARAMS } from './kits.ts'
import { NOTES_PARAMS } from './notes.ts'
import { SCREEN_PARAMS } from './screen.ts'
import { SESSION_PARAMS } from './session.ts'
import { WORKSPACE_PARAMS } from './workspace.ts'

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
} from './base.ts'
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
} from './base.ts'
export type { ScreenAt, ScreenDo, ScreenInput, ScreenPin } from './screen.ts'
export type { ForemanFacts, OthersFacts } from './factory.ts'
export type { MovedChat } from './workspace.ts'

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
