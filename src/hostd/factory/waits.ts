// What an item waits for (FactoryItem.waits), from its facts: the one place that decides it. No I/O: the mock reads it too.
import { sha256 } from '../../kits/kit.ts'
import {
  agentOf,
  factOf,
  reviewerOf,
  type FactoryItem,
  type Question,
  type SessionId,
  type UsageLimit,
  type FactoryWhy,
  type FactoryWhyCode,
  type AgentId,
  type Advice,
  type Wait,
  type WaitBy,
  type WaitKind,
  type WaitOf,
  placeOf,
  isJudging,
  type Standing,
  hasPr,
  needOf,
  type StepRow,
  stepChatOf,
  WAITS,
  wordsIn,
} from '../../protocol.ts'
import { notReady } from './policy/policy.ts'
import { type Asking, type Dispute } from './store/rows.ts'

// What its step asks the human now: null where its step asks nothing, or it is parked.
type Asks = Pick<WaitOf<'step'>, 'question' | 'outcomes'>
export const asksOf = (r: Pick<Standing, 'step'> & { hold?: number }, line: readonly StepRow[]): Asks | null => {
  const at = line.find((s) => s.id === r.step)
  if (at?.type !== 'ask' || r.hold) return null
  return { ...(at.question && { question: at.question }), outcomes: wordsIn(at) }
}
// The facts, as the item's row and its project hold them.
export interface WaitFacts extends Pick<
  FactoryItem,
  keyof Standing | 'why' | 'sha' | 'signed' | 'blockedBy' | 'chats' | 'pick' | 'review' | 'writes'
> {
  hold: number // 1: parked
  led: boolean // the foreman works on its stop, or on its builder's question, now (factory/foreman.ts leading)
  advice: (Advice & { wait: string }) | null // the foreman's latest in the run, and the wait that it is on
  holdWhy: FactoryWhy | null // of a step past the PR (standsFast), whose why is its PR's
  asks: Asks | null
  ver: number
  busy: boolean // its To PR under way
  working: boolean // its builder's chat is in a turn
  asking: (Asking & { answered?: boolean }) | null
  dispute: Dispute | null
  ask: { id: string; questions: Question[]; ts: number } | null
  watch: string | null
  blocked: boolean
  waitUntil: number | null
  limit: (UsageLimit & { session: SessionId; agent: AgentId }) | null // of the chat it runs or waits on now
  merges: boolean // its project has a [factory.merge] rule
  mergeWhy: FactoryWhy | null
  releaseWhy: FactoryWhy | null
}

// The human's, and no accept mends them. All but M3timeout show only once no builder is left to send it back to (merge.ts
// rework).
const STUCK: readonly FactoryWhyCode[] = ['M3red', 'M3test', 'M3timeout', 'conflict', 'behind']
// The merge facts that the human's accept on the sha clears, those the ticket does, those the line does.
const mergeBy = (f: WaitFacts, w: FactoryWhy | null): WaitBy => {
  if (!w) return 'line'
  const m = factOf(w)
  if (STUCK.includes(w.code)) return 'human'
  if (m === 'M1' || m === 'M5' || m === 'M6') return f.merges && f.sha && f.signed !== f.sha ? 'human' : 'line' // no rule: no sign to give
  if (m === 'M7' || m === 'M8') return 'ticket'
  return w.code === 'mergeQueue' || w.code === 'builderWorks' ? 'line' : 'forge'
}

// A park's id. Its sha too: a To PR that failed changed it with no move, and the next one signs the sha shown.
const holdId = (f: { ver: number; sha?: string | null }) => (f.sha ? `${f.ver}-${f.sha}` : String(f.ver))
const BRANCH: { [K in WaitKind]: (f: WaitFacts, id: string) => WaitOf<K> | null | false } = {
  push: (f, id) => f.busy && { kind: 'push', by: 'line', id },
  question: ({ asking: a, led, hold }) =>
    a && {
      kind: 'question',
      by: a.answered || (led && !hold) ? 'line' : 'human',
      ...(!a.answered && led && !hold && { led: true as const }),
      id: String(a.ts),
      since: a.ts,
      text: a.question,
      ...(a.options && { options: a.options }),
    },
  // its next review weighs it
  dispute: (f) => {
    const d = placeOf(f) === 'build' && f.dispute
    return (
      d && {
        kind: 'dispute',
        by: 'line',
        id: String(d.ts),
        since: d.ts,
        criterion: d.criterion,
        text: d.text,
        why: d.why,
        evidence: d.evidence,
      }
    )
  },
  approval: ({ ask }) =>
    ask && { kind: 'approval', by: 'human', id: ask.id, since: ask.ts, ask: ask.id, questions: ask.questions },
  step: (f, id) => f.asks && { kind: 'step', by: 'human', id, ...f.asks },
  hold: (f) => {
    if (!f.hold) return null
    return { kind: 'hold', by: f.led ? 'line' : 'human', id: holdId(f), why: f.holdWhy ?? f.why }
  },
  go: (f, ver) => {
    // a write batch grows with no move of its own: its go is on the rows shown
    const id = f.writes ? `${ver}-${sha256(JSON.stringify(f.writes)).slice(0, 16)}` : ver
    if (notReady(f.why)) return { kind: 'go', by: 'ticket', id }
    return placeOf(f) === 'proposed' ? { kind: 'go', by: 'human', id } : null
  },
  watch: (f, id) => !!f.watch && { kind: 'watch', by: 'human', id, note: f.watch },
  outage: (f, id) => {
    if (f.limit) {
      const { session, agent, ...limit } = f.limit
      return {
        kind: 'outage',
        by: 'provider',
        id,
        ...(limit.resetAt !== null && { until: limit.resetAt }),
        agent,
        session,
        limit,
      }
    }
    const unread = f.why?.code === 'unreadable'
    if (!unread && f.waitUntil === null) return null
    return {
      kind: 'outage',
      by: unread ? 'ticket' : 'provider',
      id,
      ...(f.waitUntil !== null && { until: f.waitUntil }),
      agent: stepChatOf(f)?.agent ?? (isJudging(placeOf(f)) ? (reviewerOf(f)?.agent ?? null) : agentOf(f)),
    }
  },
  blockers: (f, id) =>
    f.blocked && {
      kind: 'blockers',
      by: 'items',
      id,
      keys: f.blockedBy,
      off:
        f.why?.code === 'blockers'
          ? String(f.why.args.off ?? '')
              .split(', ')
              .filter(Boolean)
          : [],
    },
  merge: (f, id) => {
    const sign = f.merges && !!f.sha && f.signed !== f.sha && !STUCK.includes(f.mergeWhy?.code as FactoryWhyCode)
    if (!hasPr(placeOf(f)) || !(f.mergeWhy || sign)) return null
    const by = mergeBy(f, f.mergeWhy)
    return {
      kind: 'merge',
      by: by === 'human' && f.working ? 'line' : by, // its commit may change: asked once the turn is over
      id: f.sha ?? id,
      why: f.mergeWhy,
      ...(sign && { sign: true as const }),
    }
  },
  release: ({ releaseWhy: why }, id) => !!why && { kind: 'release', by: why.code === 'R2' ? 'items' : 'line', id, why },
}
const waitsIn = (f: WaitFacts): Wait[] =>
  (f.busy ? (['push'] as const) : WAITS).flatMap((k): Wait[] => {
    const w = BRANCH[k](f, String(f.ver))
    return w ? [w] : []
  })
// The foreman's advice stands on the wait that it was asked on, while that is what the human is asked.
export const waitsOf = (f: WaitFacts): Wait[] => {
  const waits = waitsIn(f),
    n = needOf({ waits }),
    { wait, ...advice } = f.advice ?? {}
  return wait === undefined || n?.id !== wait || (n.kind !== 'question' && n.kind !== 'go')
    ? waits
    : waits.map((w) => (w === n ? ({ ...w, advice } as Wait) : w))
}
