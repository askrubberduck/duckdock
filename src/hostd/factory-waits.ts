// What an item waits for (FactoryItem.waits), from its facts: the one place that decides it. No I/O: the mock reads it too.
import { sha256 } from '../kit.ts'
import {
  agentOf,
  factOf,
  reviewerOf,
  type FactoryDecision,
  type FactoryItem,
  type Question,
  type SessionId,
  type UsageLimit,
  type FactoryWhy,
  type AgentKind,
  type Advice,
  type Wait,
  type WaitBy,
  type WaitKind,
  type WaitOf,
  placeOf,
  isJudging,
  isReviewFail,
  landed,
  type Standing,
  hasPr,
  isOwn,
  nameOf,
  needOf,
  foremanKind,
  type StepId,
  type StepRow,
  stepChatOf,
  toConfirm,
  WAITS,
  wordsIn,
} from '../protocol.ts'
import { notReady, roleAcceptor } from './factory-policy.ts'
import { type Asking, type DefectRow, type Dispute, answeredAs } from './factory-store-rows.ts'

// What its step asks now, and whom (who: the role): null where its step asks nothing or has its answer, or it is parked.
type Asks = Pick<WaitOf<'step'>, 'by' | 'who' | 'question' | 'outcomes'>
export const asksOf = (
  r: { step: StepId | null; acceptor: string; asked?: string | null; hold?: number; went?: string | null },
  line: readonly StepRow[],
  product?: string,
): Asks | null => {
  const at = line.find((s) => s.id === r.step)
  if (at?.type !== 'ask' || r.hold || answeredAs(r)) return null
  const to =
      at.id === 'accept' ? r.acceptor : (r.asked ?? (at.ask === 'product' ? `product:${product ?? ''}` : at.ask!)),
    who = roleAcceptor(to)?.name ?? (/^product:(.+)$/.exec(to)?.[1] || undefined)
  return {
    by: to.startsWith('product:') ? 'product' : who ? 'role' : 'human',
    ...(who && { who }),
    ...((at.question || isOwn(at.id)) && { question: at.question ?? at.title ?? nameOf(at.id) }),
    outcomes: wordsIn(at),
  }
}
// The facts, as the item's row and its project hold them.
export interface WaitFacts extends Pick<
  FactoryItem,
  keyof Standing | 'why' | 'sha' | 'signed' | 'blockedBy' | 'chats' | 'pick' | 'review' | 'writes'
> {
  hold: number // 1: parked
  own: { id: string; text: string }[] | null // a parked code item's criteria that the human may change (ownAsked)
  advice: (Advice & { wait: string }) | null // the foreman's latest in the run, and the wait that it is on
  holdWhy: FactoryWhy | null // of a step past the PR (standsFast), whose why is its PR's
  asks: Asks | null
  ver: number
  busy: boolean // its To PR under way
  asking: (Asking & { answered?: boolean }) | null
  dispute: Dispute | null
  ask: { id: string; questions: Question[]; ts: number } | null
  watch: string | null
  report: boolean
  defect: Pick<DefectRow, 'fix' | 'subject' | 'lines'> | null // the find that waits (suspectOf)
  blocked: boolean
  waitUntil: number | null
  limit: (UsageLimit & { session: SessionId; agent: AgentKind }) | null // of the chat it runs or waits on now
  merges: boolean // its project has a [factory.merge] rule
  mergeWhy: FactoryWhy | null
  releaseWhy: FactoryWhy | null
  decision: Pick<FactoryDecision, 'id' | 'ts' | 'pending' | 'outcome'> | null // the run's latest product decision listed
}

// The merge facts that the human's accept on the sha clears, those the ticket does, those the line does.
const mergeBy = (f: WaitFacts, w: FactoryWhy | null): WaitBy => {
  if (!w) return 'line'
  const m = factOf(w)
  if (m === 'M5' || m === 'M6') return f.merges && f.sha && f.signed !== f.sha ? 'human' : 'line' // no rule: no sign to give
  if (m === 'M7' || m === 'M8') return 'ticket'
  return m === 'M1' || w.code === 'mergeQueue' || w.code === 'headHeld' ? 'line' : 'forge'
}
// A question or a dispute: the product's first (product), else the role's or the human's.
const asked = (a: Asking & { answered?: boolean }): { by: WaitBy; who?: string } => {
  const role = a.to !== 'human' && { who: a.to }
  return a.answered
    ? { by: 'line', ...role }
    : a.product
      ? { by: 'product', ...role }
      : { by: role ? 'role' : 'human', ...role }
}

const BRANCH: { [K in WaitKind]: (f: WaitFacts, id: string) => WaitOf<K> | null | false } = {
  push: (f, id) => f.busy && { kind: 'push', by: 'line', id },
  question: ({ asking: a }) =>
    a && {
      kind: 'question',
      ...asked(a),
      id: String(a.ts),
      since: a.ts,
      text: a.question,
      ...(a.options && { options: a.options }),
      ...(a.unanswered && { unanswered: a.unanswered }),
      ...(a.product && { product: true as const }),
    },
  dispute: ({ dispute: d }) =>
    d && {
      kind: 'dispute',
      by: d.verdict ? 'line' : d.product ? 'product' : 'human',
      id: String(d.ts),
      since: d.ts,
      criterion: d.criterion,
      text: d.text,
      why: d.why,
      evidence: d.evidence,
    },
  approval: ({ ask }) =>
    ask && { kind: 'approval', by: 'human', id: ask.id, since: ask.ts, ask: ask.id, questions: ask.questions },
  ruling: ({ decision: d }) =>
    !!d && toConfirm(d) && { kind: 'ruling', by: 'human', id: String(d.id), since: d.ts, decision: d.id },
  step: (f, id) => f.asks && { kind: 'step', id, ...f.asks },
  report: (f, id) => f.report && { kind: 'report', by: 'human', id },
  // its sha too: a To PR that failed changed it with no move, and the next one signs the sha shown
  hold: (f, ver) => {
    if (!f.hold) return null
    const id = f.sha ? `${ver}-${f.sha}` : ver,
      why = f.holdWhy ?? f.why
    return {
      kind: 'hold',
      by: 'human',
      id,
      why,
      ...(isReviewFail(why) && f.own?.length && { criteria: f.own }),
    }
  },
  go: (f, ver) => {
    // a write batch grows with no move of its own: its go is on the rows shown
    const id = f.writes ? `${ver}-${sha256(JSON.stringify(f.writes)).slice(0, 16)}` : ver
    if (notReady(f.why)) return { kind: 'go', by: 'ticket', id }
    if (placeOf(f) !== 'proposed' || (f.decision && toConfirm(f.decision))) return null
    const by = f.decision?.outcome === 'asked' ? 'product' : f.decision?.outcome === 'watching' ? 'model' : 'human'
    return { kind: 'go', by, id }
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
      agent:
        stepChatOf(f)?.agent
        ?? (isJudging(placeOf(f)) ? (reviewerOf(f)?.agent ?? null) : placeOf(f) === 'plan' ? null : agentOf(f)),
    }
  },
  blockers: (f, id) => f.blocked && { kind: 'blockers', by: 'items', id, keys: f.blockedBy },
  merge: (f, id) => {
    const sign = f.merges && !!f.sha && f.signed !== f.sha
    if (!hasPr(placeOf(f)) || !(f.mergeWhy || sign)) return null
    return {
      kind: 'merge',
      by: mergeBy(f, f.mergeWhy),
      id: f.sha ?? id,
      why: f.mergeWhy,
      ...(sign && { sign: true as const }),
    }
  },
  // an escape took the run's code back: what repaired it says nothing more
  defect: ({ defect: d, ...f }) =>
    d
    && landed(placeOf(f), false) && {
      kind: 'defect',
      by: 'human',
      id: d.fix,
      fix: d.fix,
      subject: d.subject,
      lines: d.lines,
    },
  release: ({ releaseWhy: why }, id) => !!why && { kind: 'release', by: why.code === 'R2' ? 'items' : 'line', id, why },
}
const waitsIn = (f: WaitFacts): Wait[] =>
  (f.busy ? (['push'] as const) : WAITS).flatMap((k): Wait[] => {
    const w = BRANCH[k](f, String(f.ver))
    return w ? [w] : []
  })
// A clarify is out: the ticket waits for its author's edit, and advice on the text as it is would say the same again.
export const clarifying = (why: FactoryWhy | null) => why?.code === 'clarify' || why?.code === 'clarifyBy'
// The foreman's advice stands on the wait that it was asked on, while that is what the human is asked.
export const waitsOf = (f: WaitFacts): Wait[] => {
  const waits = waitsIn(f),
    n = needOf({ waits }),
    { wait, ...advice } = f.advice ?? {}
  return wait === undefined || n?.id !== wait || !foremanKind(n) || (n.kind === 'go' && clarifying(f.why))
    ? waits
    : waits.map((w) => (w === n ? ({ ...w, advice } as Wait) : w))
}
