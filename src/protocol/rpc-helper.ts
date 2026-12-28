import type { SessionId } from '../params-schema.ts'
import type { BotKind } from './bot.ts'
import type { Helper, HelperId, KitHelper } from './helper.ts'

// JSON-RPC methods of the helpers: name -> result (rpc.ts Methods). All are the human's, never an agent's. A helper's
// memory: notes.*, with the owner kind helper.
export interface HelperMethods {
  // by name; today: what its chats cost since midnight; kits: those that the kits here offer, enabled or not;
  // bots: the chats that are a helper's talk in a messenger
  'helper.list': {
    helpers: Helper[]
    today: Record<HelperId, number>
    kits: KitHelper[]
    bots: Record<SessionId, BotKind>
  }
  // A new one, or the one of its id changed whole. kind absent: a project that this host does not have.
  'helper.put': { helper: Helper }
  'helper.remove': {} // its notes stay as long as a forgotten one does
}
