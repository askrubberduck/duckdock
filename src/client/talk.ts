// A ticket's dialogue (factory.talk) as both clients show it: who says what in time order, the review rounds as its
// separators, and a table of the rounds. The texts are the agents': untrusted, shown as text.
import { steersNow } from '../agents.ts'
import { t } from '../i18n/index.ts'
import { type AgentKind, type FactoryItem, midTurn, type Session, type SessionId, type Talk } from '../protocol.ts'
import { logLine, type Seg } from './factory-log.ts'
import { byText, type shownNeed } from './lane.ts'
import { AGENT_NAME, CRITERION_LOOK } from './look.ts'
import { prefsRead } from './scope.ts'

type Entry = {
  id: string
  ts: number
  who: string
  mark?: Seg[] // what it did, before its text
  text?: string
  md?: true // the text is markdown (a plan, a builder's message)
  crits?: { id: string; evidence: string }[] // what a verdict failed
}
type Row = Entry | { id: string; round: number }
type Cell = { mark: Seg; note: string }
export type Dialogue = {
  runs: { run: number; rows: Row[] }[]
  // The present run's rounds, once there are more than two; else null. cells: a seat's verdict, null: it did not judge.
  rounds: { seats: string[]; rows: { round: number; cells: (Cell | null)[]; builder: Cell | null }[] } | null
}
const TABLE_FROM = 3 // rounds

const seatName = (n: number, agent: AgentKind | null) =>
  t('talk.seat', { n: n + 1, agent: agent ? AGENT_NAME[agent] : '' }).replace(/ · $/, '')
const chatName = (role: FactoryItem['chats'][number]['role'], seat: number, agent: AgentKind | null) =>
  role === 'builder'
    ? t('talk.builder')
    : role === 'planner'
      ? t('talk.planner')
      : role === 'reviewer'
        ? seatName(seat, agent)
        : role.replace(/^role:/, '')
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const you = () => cap(t('factory.by.human'))
const byName = (by: string) => (by === 'the human' ? you() : byText(by, null))
const arrow = (from: string, to: string) => `${from} → ${to}`
const failsOf = (v: Talk<'verdict'>) => v.criteria.filter((c) => !c.pass)

// Failed for the first time in its run, after a round that did not fail it: the review found it late.
const lateOf = (v: Talk<'verdict'>, all: readonly Talk[]) => {
  const before = all.filter((x): x is Talk<'verdict'> => x.kind === 'verdict' && x.run === v.run && x.round < v.round)
  return before.length > 0 && failsOf(v).every((c) => !before.some((b) => failsOf(b).some((x) => x.id === c.id)))
}
const verdictMark = (v: Talk<'verdict'>, all: readonly Talk[]): Seg => {
  const { glyph, role } = CRITERION_LOOK[v.pass ? 'pass' : 'fail'],
    ids = failsOf(v)
      .map((c) => c.id)
      .join(', ')
  return [`${glyph} ${v.pass ? t('talk.pass') : t(lateOf(v, all) ? 'talk.newFail' : 'talk.fail', { ids })}`, role]
}
const rulingMark = (x: Talk<'ruling'>): Seg => [
  t(x.verdict === 'keep' ? 'talk.kept' : 'talk.dropped', { id: x.criterion }),
  'text',
]
const disputeMark = (x: Talk<'dispute'>): Seg => [t('talk.disputed', { id: x.criterion }), 'warn']

function entryOf(x: Talk, all: readonly Talk[], chats: FactoryItem['chats']): Omit<Entry, 'id' | 'ts'> {
  const builder = t('talk.builder')
  switch (x.kind) {
    case 'plan':
      return { who: t('talk.planner'), text: x.text, md: true }
    case 'done':
      return { who: builder, text: x.text, md: true }
    case 'ask':
      return {
        who: arrow(builder, x.to === 'human' ? you() : x.to),
        text: [x.text, ...(x.options ?? []).map((o, n) => `${n + 1}. ${o.label}`)].join('\n'),
      }
    case 'answer':
      return { who: arrow(byName(x.by), builder), text: x.text }
    case 'dispute':
      return { who: builder, mark: [disputeMark(x)], text: [x.text, x.why].join('\n') }
    case 'amend':
      return {
        who: you(),
        mark: [[t('talk.amended', { id: x.criterion }), 'text']],
        text: `${x.to}\n${t('factory.amendWas', { text: x.from })}`,
      }
    case 'ruling':
      return { who: byName(x.by), mark: [rulingMark(x)], ...(x.note && { text: x.note }) }
    case 'said': {
      const agent = chats.find((c) => c.role === x.to && c.seat === x.seat)?.agent ?? null
      return { who: arrow(you(), chatName(x.to, x.seat, agent)), text: x.text }
    }
    case 'verdict':
      return {
        who: seatName(x.seat, x.agent),
        mark: [verdictMark(x, all)],
        ...(x.notes.trim() && { text: x.notes.trim() }),
        ...(!x.pass && { crits: failsOf(x).map(({ id, evidence }) => ({ id, evidence })) }),
      }
    case 'foreman':
      return { who: x.by === 'human' ? arrow(you(), t('foreman.name')) : t('foreman.name'), text: x.text }
    case 'move':
      return { who: '', mark: logLine(x.log).segs }
  }
}

// What the item's open need shows as its own card: its entry here would say it twice.
const OPEN = { question: ['ask', 'answer'], dispute: ['dispute', 'ruling'] } as const
function shownBy(need: ReturnType<typeof shownNeed>, talk: readonly Talk[]): Talk | undefined {
  if (need?.kind === 'question' || need?.kind === 'dispute') {
    const [open, over] = OPEN[need.kind],
      x = talk.findLast((e) => e.kind === open || e.kind === over)
    return x?.kind === open ? x : undefined
  }
  const last = talk.findLast((e) => e.kind === 'move')
  return need?.kind === 'hold' && last?.kind === 'move' && last.log.to === 'hold' ? last : undefined
}

const line1 = (s: string) => s.trim().split('\n')[0]!
function roundsOf(talk: readonly Talk[]): Dialogue['rounds'] {
  const vs = talk.filter((x): x is Talk<'verdict'> => x.kind === 'verdict'),
    ns = [...new Set(vs.map((v) => v.round))].sort((a, b) => a - b)
  if (ns.length < TABLE_FROM) return null
  const seats = [...new Set(vs.map((v) => v.seat))].sort((a, b) => a - b)
  return {
    seats: seats.map((s) => seatName(s, vs.findLast((v) => v.seat === s)!.agent)),
    rows: ns.map((round, n) => {
      // the builder's answer to the round: its last word before the next one's first verdict
      const from = talk.findLastIndex((x) => x.kind === 'verdict' && x.round === round),
        to = talk.findIndex((x) => x.kind === 'verdict' && x.round === ns[n + 1]),
        did = talk
          .slice(from + 1, to < 0 ? undefined : to)
          .findLast((x): x is Talk<'done' | 'dispute'> => x.kind === 'done' || x.kind === 'dispute')
      return {
        round,
        cells: seats.map((s) => {
          const v = vs.findLast((x) => x.round === round && x.seat === s)
          return v ? { mark: verdictMark(v, talk), note: line1(failsOf(v)[0]?.evidence ?? '') } : null
        }),
        builder: !did
          ? null
          : did.kind === 'dispute'
            ? { mark: disputeMark(did), note: line1(did.why) }
            : { mark: [line1(did.text), 'text'], note: '' },
      }
    }),
  }
}

export function dialogueOf(
  talk: readonly Talk[],
  i: Pick<FactoryItem, 'run' | 'chats'>,
  need: ReturnType<typeof shownNeed>,
): Dialogue {
  const said = shownBy(need, talk),
    advice = need && 'advice' in need ? need.advice?.id : undefined // its card shows the last word and its answer
  const runs = [...new Set(talk.map((x) => x.run))].map((run) => {
    let round = 0
    const rows: Row[] = []
    talk.forEach((x, n) => {
      if (x.run !== run || x === said || (x.kind === 'foreman' && x.advice === advice)) return
      if (x.kind === 'verdict' && x.round > round) rows.push({ id: `${run}/r${(round = x.round)}`, round })
      rows.push({ id: `${run}/${n}`, ts: x.ts, ...entryOf(x, talk, i.chats) })
    })
    return { run, rows }
  })
  return { runs: runs.filter((r) => r.rows.length), rounds: roundsOf(talk.filter((x) => x.run === i.run)) }
}

// The chats that the human can write to, the builder first: each one the host still lists. waits: it works now and takes
// no message into its turn (steersNow), so the message goes out after it.
export type Recipient = { session: SessionId; name: string; waits: boolean; queue: string[] }
export const recipientsOf = (i: Pick<FactoryItem, 'chats'>, sessions: readonly Session[]): Recipient[] =>
  i.chats
    .flatMap((c) => {
      const s = sessions.find((x) => x.id === c.session)
      return s
        ? [
            {
              session: s.id,
              name: chatName(c.role, c.seat, c.agent),
              waits:
                midTurn(s.status) && !steersNow(prefsRead().steer, s, s.queue?.filter((q) => !q.sending).length ?? 0),
              queue: (s.queue ?? []).map((q) => q.text),
              first: c.role === 'builder',
            },
          ]
        : []
    })
    .sort((a, b) => Number(b.first) - Number(a.first))
