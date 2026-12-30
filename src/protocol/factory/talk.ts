// What an item's agents and the human said to each other, in one thread (factory.talk). Free of zod and node imports:
// the app bundles it.
import type { AskOption } from '../../schema/params/params.ts'
import type { AgentKind } from '../base.ts'
import { FOREMAN_BY } from './foreman.ts'
import type { FactoryLog, FactoryVerdict, ItemChat } from './item.ts'
import { hasPr, isEnd } from './steps.ts'
import { HUMAN_BY } from './why.ts'

// Each kind's own data. Agents' text is untrusted: stored redacted, shown, never run. by: as FactoryLog.by.
interface TalkData {
  ask: { text: string; options?: AskOption[] } // the builder's question to the human
  answer: { by: string; text: string }
  dispute: { criterion: string; text: string; why: string } // the builder's, of a criterion that a review failed
  ruling: { by: string; criterion: string; verdict: 'keep' | 'drop'; note?: string }
  amend: { criterion: string; from: string; to: string } // the human's new words for a criterion of the task's
  done: { text: string; agent: AgentKind; model: string | null } // the builder's last message as its work went on
  said: { to: ItemChat['role']; seat: number; text: string } // the human's message in one of the item's chats
  // a review seat's verdict; agent null: not known
  verdict: Pick<FactoryVerdict, 'round' | 'pass' | 'criteria' | 'notes'> & {
    seat: number
    agent: AgentKind | null
    model: string | null
  }
  move: { log: FactoryLog } // talkMove
  foreman: { by: 'human' | 'foreman'; text: string; advice: number } // the human's word to the foreman, or its answer
}
type TalkKind = keyof TalkData
export type Talk<K extends TalkKind = TalkKind> = {
  [T in K]: { kind: T; run: number; ts: number } & TalkData[T]
}[K]
// What the line writes down as it is said; a verdict, a move and the talk with the foreman are its own records already.
export type TalkSaid = Exclude<TalkKind, 'verdict' | 'move' | 'foreman'>
export type TalkBody<K extends TalkSaid> = TalkData[K]
// The moves that the thread shows: the human's, a rule's of the foreman, a stop, and from the PR on. The rest are the journal's.
export const talkMove = (l: Pick<FactoryLog, 'from' | 'to' | 'by'>) =>
  l.from !== l.to && (l.by === HUMAN_BY || l.by === FOREMAN_BY || l.to === 'hold' || isEnd(l.to) || hasPr(l.to))
