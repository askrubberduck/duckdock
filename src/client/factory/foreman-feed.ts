// The foreman's page around its questions, for the app and the TUI: the tickets that go on without the human, in plain
// words, and those that got done today. No codes, no keys.
import { locale, t } from '../../i18n/index.ts'
import { startOfDay } from '../../lib/time.ts'
import {
  baseOf,
  type CauseMark,
  type FactoryCause,
  type FactoryCauseSeen,
  type FactoryItem,
  isReviewFail,
  needOf,
  needsHuman,
  perKind,
  placeOf,
  waitOf,
} from '../../protocol.ts'
import { trimDollars } from '../look.ts'
import { foremanOf } from './foreman.ts'
import { titleOf } from './lane.ts'
import type { ScreenOther, ScreenTok } from './screen.ts'

// What an entry asks, in plain words: the foreman's question, else what its wait asks without the codes that its form
// has. release: its tag; a text of the human's own (a builder's question, a document's) stands as it is.
export function feedQuestion(i: FactoryItem): string {
  const n = needOf(i)
  return (
    foremanOf(i)?.plain?.question
    ?? (n
      ? perKind(
          {
            question: (n) => n.text,
            dispute: (n) => t('factory.feed.q.dispute', { text: n.text }),
            approval: (n) => n.questions[0]?.text ?? t('factory.feed.q.approval'),
            step: (n) => n.question ?? t('factory.feed.q.step'),
            hold: ({ why }) =>
              t(
                isReviewFail(why)
                  ? 'factory.feed.q.review'
                  : why?.code === 'protected'
                    ? 'factory.feed.q.paths'
                    : 'factory.feed.q.hold',
              ),
            go: () => t('factory.feed.q.go'),
            watch: (n) => n.note,
            merge: ({ why }) => t(why?.code === 'M5' ? 'factory.feed.q.mergePaths' : 'factory.feed.q.merge'),
          },
          n,
        )
      : titleOf(i))
  )
}
export const signoffQuestion = (tag: string) => t('factory.feed.q.signoff', { tag })
export const otherQuestion = (e: Pick<ScreenOther, 'what' | 'q'>) =>
  e.what === 'approval' ? t('factory.feed.q.approval') : e.q

// A repeated cause's card (FactoryCause), for the app and the TUI: how many of the last tasks failed for it.
export function causeCount(c: Pick<FactoryCause, 'trail'>) {
  const of = (marks: readonly CauseMark[]) => ({ k: marks.filter((m) => m === 'cause').length, n: marks.length })
  const { k, n } = of(c.trail.before)
  if (!c.trail.after) return t('factory.cause.last', { k, n })
  const x = of(c.trail.after)
  return t('factory.cause.again', { k, n, k2: x.k, n2: x.n })
}
// What stands against it since when, if it came back.
export const causeSince = (c: Pick<FactoryCause, 'was' | 'landed'>) =>
  c.was && c.landed
    ? t(`factory.cause.since.${c.was}`, {
        date: new Date(c.landed).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }),
      })
    : ''

// How a cause of the Causes tab stands, for the app and the CLI: text, and done, what stands against it. Fewer tasks than
// EARLY after a change say nothing of it yet.
const EARLY = 10
export function causeNow(c: FactoryCauseSeen): { text: string; warn?: true; done: string } {
  const done =
    c.state === 'declined' ? t('factory.cause.now.declinedDone') : causeSince({ was: c.form, landed: c.landed })
  if (c.state !== 'landed')
    return { text: t(`factory.cause.now.${c.state}`), done, ...(c.state === 'asks' && { warn: true }) }
  const after = c.trail.after ?? [],
    { landed } = c
  // from the failures: the trail holds the last tasks alone
  if (landed !== null && c.fails.some((f) => f.ts > landed))
    return { text: t('factory.cause.now.back'), done, warn: true }
  return { text: t(after.length < EARLY ? 'factory.cause.now.early' : 'factory.cause.now.gone'), done }
}

// ts: when it came to where it is.
export type FeedRow = { x: ScreenTok; title: string; text: string; cost: string; ts: number }

const WORK = ['BUILD', 'CHECK', 'INSPECT', 'REVIEW', 'MERGE'] as const satisfies readonly ScreenTok['f']['phase'][]
type Work = (typeof WORK)[number]
const failed = (i: FactoryItem) => i.attempts > 0 || i.verdict?.pass === false

function goesOn({ p, i }: ScreenTok, phase: Work) {
  if (p.halted) return t('factory.feed.on.halted')
  if (placeOf(i) === 'hold') return t('factory.feed.on.led')
  if (waitOf(i, 'outage')) return t('factory.feed.on.outage')
  switch (phase) {
    case 'BUILD':
      return t(failed(i) ? 'factory.feed.on.fix' : 'factory.feed.on.build')
    case 'CHECK':
      return t('factory.feed.on.check')
    case 'INSPECT':
      return t('factory.feed.on.review')
    case 'REVIEW':
    case 'MERGE':
      return t('factory.feed.on.merge')
  }
}
const movesOf = ({ p, i }: ScreenTok) => p.log.filter((l) => l.key === i.key && l.run === i.run && l.from !== l.to)
export const goingOn = (toks: readonly ScreenTok[]): FeedRow[] =>
  toks.flatMap((x) => {
    const phase = WORK.find((w) => w === x.f.phase)
    return phase && !needsHuman(x.i)
      ? [
          {
            x,
            title: titleOf(x.i),
            text: goesOn(x, phase),
            cost: t('factory.feed.cost', { usd: trimDollars(x.i.costUsd), max: trimDollars(x.i.limits.maxUsd) }),
            ts: Math.max(...movesOf(x).map((l) => l.ts), x.i.createdAt),
          },
        ]
      : []
  })

// The open tickets that a project's queue waits for and nobody put on the line, of this host or of
// another copy of the repository: it never moves until someone does.
export type OffLine = { k: string; p: ScreenTok['p']; keys: string[] }
export const offLine = (toks: readonly ScreenTok[]): OffLine[] =>
  [...new Set(toks.map((x) => x.p))].flatMap((p) => {
    const on = new Set([
        ...p.items.map((i) => i.key),
        ...toks.flatMap((x) => (p.repo && x.p.repo === p.repo ? [x.i.key] : [])),
      ]),
      keys = new Set(toks.flatMap((x) => (x.p === p ? (waitOf(x.i, 'blockers')?.off ?? []) : [])))
    const off = [...keys].filter((k) => !on.has(k))
    return off.length ? [{ k: `${p.host}/${p.id}/off`, p, keys: off }] : []
  })
export const offText = (x: OffLine) => t('factory.feed.off', { keys: x.keys.join(', ') })

// How a run got done, by the place that it entered.
const DONE = {
  window: 'factory.feed.done.merged',
  accepted: 'factory.feed.done.accepted',
  applied: 'factory.feed.done.applied',
  already: 'factory.feed.done.already',
} as const
const doneAt = (to: string) => Object.entries(DONE).find(([k]) => k === to)?.[1]
export function doneToday(toks: readonly ScreenTok[], now: number): FeedRow[] {
  const day = startOfDay(now)
  return toks.flatMap((x) => {
    const { p, i } = x,
      rows = p.log.filter((l) => l.key === i.key && l.run === i.run && l.ts >= day),
      as = rows.flatMap((l) => (l.from !== l.to && doneAt(baseOf(l.to))) || [])[0],
      out = !!i.release && rows.some((l) => l.code === 'released')
    if ((!as && !out) || placeOf(i) === 'escaped' || needsHuman(i)) return []
    return [
      {
        x,
        title: titleOf(i),
        text: i.release ? t('factory.feed.done.released', { tag: i.release }) : t(as!),
        cost: trimDollars(i.costUsd),
        ts: Math.max(...rows.map((l) => l.ts)),
      },
    ]
  })
}
