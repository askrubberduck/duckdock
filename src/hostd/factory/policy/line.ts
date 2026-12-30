// The line's facts and limits, without I/O: an item's class, seats, risk and bounds, and what a step's when reads of it.
import { Duration } from '../../../lib/time.ts'
import {
  seatsFor,
  type Standing,
  type LineFacts,
  FACTORY_CLASSES,
  type WhenFacts,
  FACTORY_CLASS,
  classLimits,
  type FactoryMerge,
  type FactoryWhy,
  because,
  FACTORY_LOOP,
  type FactoryLogCode,
  isAfterMerge,
  FACTORY_PROTECTED,
  FACTORY_PROTECTED_CLASS,
  sizeLines,
  sizeOf,
} from '../../../protocol.ts'
import { isDoc } from '../store/rows.ts'
import { type ItemRow, diffOf, wentOf, keysOf } from '../store/store.ts'
import { type FactoryConfig } from './policy.ts'

// How many reviewers pass the item in turn: its class's, a document's at least one, plus its risk (risksOf, kept at its
// highest). Never fewer than the class's; a class with none stays unreviewed.
export const seatsOf = (r: Pick<ItemRow, 'class' | 'risk' | 'done'>, c: FactoryConfig) =>
  ((n) => n && n + r.risk)(seatsFor(limitsOf(r, c).reviewers, isDoc(r)))
// What the line reads of an item: a ticket's that is not on the line has them too (factory.line).
export type Reads = Pick<
  ItemRow,
  | keyof Standing
  | 'key'
  | 'hold'
  | 'kind'
  | 'done'
  | 'source'
  | 'labels'
  | 'parent'
  | 'priority'
  | 'class'
  | 'class_by'
  | 'risk'
  | 'diff'
  | 'went'
>
// What its own line is made of (protocol.ts walkOf).
export const lineFacts = (r: Reads, c: FactoryConfig | null): LineFacts => ({
  doc: isDoc(r),
  reviewers: c ? seatsOf(r, c) : 0,
  check: !!c?.check?.length,
  merge: !!c?.merge,
  about: whenFacts(r),
})
// What a step's when reads of it (protocol/factory/when.ts).
const whenFacts = (r: Reads): WhenFacts => {
  const diff = diffOf(r.diff),
    went = wentOf(r.went)
  return {
    kind: r.kind,
    class: r.class ?? FACTORY_CLASS,
    source: r.source,
    labels: keysOf(r.labels),
    parent: r.parent,
    priority: r.priority,
    touches: (g) => !!diff?.paths.some((p) => new Bun.Glob(g).match(p)),
    lines: diff?.lines ?? null,
    steps: Object.fromEntries(Object.entries(went).map(([k, x]) => [k, x.outcome])),
    facts: Object.assign({}, ...Object.values(went).map((x) => x.facts)), // of two with one name, the later step's
    yet: { diff: !isDoc(r) },
  }
}
// How long an escape is a risk signal.
export const RISK = { escapeMs: 30 * Duration.Day }
// A path's area: its directory; a file at the root is its own.
const areaOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : path)
// A change touches a directory that an escape changed.
export const isNear = (paths: readonly string[], escaped: readonly string[]) => {
  const hot = new Set(escaped.map(areaOf))
  return paths.some((p) => hot.has(areaOf(p)))
}
// A review round's risk signals, a seat each: a protected path (or a diff git could not list) its class did not already
// rise for (raiseClass), each size that a diff grew over its class's own (light: small, else usual), an area an escape of
// the last RISK.escapeMs touched. rule: the project's sizes.
export const risksOf = (x: {
  hit: 'protected' | 'unlisted' | null
  lines: number
  paths: string[]
  escaped: string[]
  light: boolean
  rule: FactoryMerge | undefined
}) => {
  const size = sizeOf(x.lines, x.rule)
  return [
    x.hit ?? false,
    x.light && size !== 'small' && `${x.lines} lines`,
    size === 'big' && `over ${sizeLines(x.rule).usual} lines`,
    isNear(x.paths, x.escaped) && 'escape',
  ].filter((s) => s !== false)
}
// The entry seat n takes: order's entries not out (out: by index), in turn, n past their count starting over; null:
// none in, the item waits.
export const seatOf = <E>(order: E[], n: number, out: boolean[]) => {
  const free = order.filter((_, i) => !out[i])
  return free.length ? free[n % free.length]! : null
}
// The agent a seat's entry e stands in for: the one seat n takes with none out, when that one is out and e is another
// agent; else null.
export const fallbackOf = <A>(order: { agent: A }[], n: number, out: boolean[], e: { agent: A }) => {
  const k = n % order.length
  return out[k] && order[k]!.agent !== e.agent ? order[k]!.agent : null
}
// An item's limits by its class (none yet: the default's).
export const limitsOf = (r: Pick<ItemRow, 'class'>, c: FactoryConfig) => classLimits(r.class ?? FACTORY_CLASS, c)
// The item's limits as counted so far (its class's): a park reason, else null; stall only for the
// builder's turns.
export const overOf = (
  r: Pick<ItemRow, 'class' | 'turns' | 'cost_usd'>,
  c: FactoryConfig | null,
  stall?: number,
): FactoryWhy | null => {
  if (!c) return because('noSettings', {})
  const { maxTurns: turns, maxUsd: usd } = limitsOf(r, c)
  return r.turns >= turns
    ? because('turns', { n: turns })
    : r.cost_usd > usd
      ? because('usd', { usd })
      : stall !== undefined && stall >= FACTORY_LOOP.stallTurns
        ? because('stall', { n: stall })
        : null
}

// The limits that overOf parks for.
export const OVER: ReadonlySet<string | null> = new Set<FactoryLogCode>(['turns', 'usd', 'stall'])

// A defect, a failed check, review or acceptance goes back to the builder while the item has a retry left; past
// them, to the human.
export const retryLeft = (r: Pick<ItemRow, 'attempts'>) => r.attempts < FACTORY_LOOP.retries

// The class that a branch touching a protected path gives an item: none over the human's, nor over its own.
export const raisedTo = (r: Pick<ItemRow, 'class' | 'class_by'>) => {
  const order = Object.keys(FACTORY_CLASSES)
  return r.class_by !== 'human' && order.indexOf(FACTORY_PROTECTED_CLASS) > order.indexOf(r.class ?? FACTORY_CLASS)
    ? FACTORY_PROTECTED_CLASS
    : null
}
// The same of the commits to come. None once its code is merged or it ended, nor with no path protected.
export const mayRise = (r: Reads, c: FactoryConfig) =>
  r.end || (r.step && isAfterMerge(r.step)) || isDoc(r) || !(c.protected ?? FACTORY_PROTECTED).length
    ? null
    : raisedTo(r)
// The week cap on work that goes on without the human, counted by what that work may spend (the human, 2026-12-19): the
// week's dollars so far where it would pass the cap, else null. cap false: none.
export const overWeek = (w: { cap: number | false; spent: () => number; usd: number }) => {
  if (w.cap === false) return null
  const spent = w.spent()
  return spent + w.usd > w.cap ? spent : null
}
