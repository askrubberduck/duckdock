import type { SessionId } from '../../schema/params/params.ts'
import type { BotKind } from '../bot.ts'
import type { Place } from '../factory/steps.ts'
import type { Helper, HelperDeed, HelperId, HelperOffer, HelperState, KitHelper } from '../helper.ts'
import type { Session } from '../session.ts'

// JSON-RPC methods of the helpers: name -> result (rpc/rpc.ts Methods). All are the human's, never an agent's. A helper's
// memory: notes.*, with the owner kind helper.
export interface HelperMethods {
  // by name; today: what its chats cost since midnight; kits: those that the kits here offer, enabled or not;
  // unpriced: the bots whose day has a turn without a price, counted at the top one; absent before 0.18.1.
  // bots: before 0.17.0, the chats that were a talk in a messenger; now empty. state: absent from a host before 0.17.0
  'helper.list': {
    helpers: Helper[]
    today: Record<HelperId, number>
    unpriced?: HelperId[]
    kits: KitHelper[]
    bots: Record<SessionId, BotKind>
    state?: Record<HelperId, HelperState>
  }
  // A new one, or the one of its id changed whole; wakes: all of its times and events, unset leaves them. kind absent: a
  // project that this host does not have.
  'helper.put': { helper: Helper }
  'helper.remove': {} // its notes stay as long as a forgotten one does
  // A new bot and its conversation. One with a job (a kit's) begins by itself; one without gets it by the human's words
  // and begins on their yes (HelperAsk.first).
  'helper.new': Session
  // The bot's conversation, made if there is none. anew: the last one is archived with its tasks, and a new one begins.
  'helper.talk': Session
  // The human's word on its card (HelperState.ask) of the time at. helper: yes, as the human left it; none: no. rules:
  // the card showed HelperAsk.rules too. kind
  // stale: the bot asks for something else since.
  'helper.decide': {}
  // off: paused; every: the minutes between its looks. Unset stays.
  'helper.set': {}
  // What it did by itself, the last first.
  'helper.did': { deeds: HelperDeed[] }
  // What a new bot could take on here.
  'helper.offers': { offers: HelperOffer[] }
  // The human calls a bot in a chat (@name): it reads the chat, answers in it, and the chat's agent does not run. Its
  // work is a task of its conversation (events bot_call and bot_said).
  'helper.call': { id: string }
  // The bot's agent, by its token. ask: what it sets by itself is done at once, the rest is a card for the human (true).
  // look: what goes on in its projects, as text for it. say: a word to a chat there, a post of the feed that tags it.
  // answer: an answer to the question of a chat there, by the rights that the human gave. task: a chat of its own in a
  // project of its. build: a task of the factory; at: queued, or proposed, where it waits for the human.
  'helper.agent_ask': { asks: boolean }
  'helper.agent_look': { text: string }
  // A reminder of its own: hostd wakes the bot at that time; of a chat, only if the chat did not move since.
  'helper.agent_watch': { at: number }
  'helper.agent_say': {}
  'helper.agent_answer': {}
  'helper.agent_build': { key: string; at: Place }
  // A parked task of the factory back to work, once a run by the bots: at is build (its builder goes on) or queued.
  'helper.agent_retry': { key: string; at: Place }
  'helper.agent_task': Session
}
