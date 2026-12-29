import type { SessionId } from '../params-schema.ts'
import type { BotKind } from './bot.ts'
import type { Helper, HelperId, HelperState, KitHelper } from './helper.ts'
import type { Session } from './session.ts'

// JSON-RPC methods of the helpers: name -> result (rpc.ts Methods). All are the human's, never an agent's. A helper's
// memory: notes.*, with the owner kind helper.
export interface HelperMethods {
  // by name; today: what its chats cost since midnight; kits: those that the kits here offer, enabled or not;
  // bots: before 0.17.0, the chats that were a talk in a messenger; now empty. state: absent from a host before 0.17.0
  'helper.list': {
    helpers: Helper[]
    today: Record<HelperId, number>
    kits: KitHelper[]
    bots: Record<SessionId, BotKind>
    state?: Record<HelperId, HelperState>
  }
  // A new one, or the one of its id changed whole; wakes: all of its times and events, unset leaves them. kind absent: a
  // project that this host does not have.
  'helper.put': { helper: Helper }
  'helper.remove': {} // its notes stay as long as a forgotten one does
  // A bot that the human makes by words: a draft and its conversation. ready: its card waits for the human at once (a
  // kit's bot has its instruction already).
  'helper.new': Session
  // The bot's conversation, made if there is none. anew: the last one is archived with its tasks, and a new one begins.
  'helper.talk': Session
  // The human's word on its card (HelperState.ask) of the time at. helper: yes, as the human left it; none: no. kind
  // stale: the bot asks for something else since.
  'helper.decide': {}
  'helper.quiet': {}
  // The human calls a bot in a chat (@name): it reads the chat, answers in it, and the chat's agent does not run. Its
  // work is a task of its conversation (events bot_call and bot_said).
  'helper.call': { id: string }
  // The bot's agent, by its token: a card for the human, and a task in a project of its.
  'helper.agent_ask': {}
  'helper.agent_task': Session
}
