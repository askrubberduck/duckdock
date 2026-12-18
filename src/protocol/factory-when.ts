// The condition of a step of the line (its when): one form, no expression language. Free of zod and node imports: the app
// bundles it.
import type { FactorySettings } from '../settings-schema.ts'

export type When = NonNullable<NonNullable<FactorySettings['steps']>[string]['when']>
type Plain = Omit<When, 'not'>
type Range = { over?: number; under?: number }

// What a when reads. kind, class, source, labels, parent, priority: the item's and its ticket's. touches, lines: its
// branch's diff, none before its first commit. steps, facts: the outcomes of the project's steps that the item passed
// on this commit, and the facts that their commands wrote.
export interface WhenFacts {
  kind: string
  class: string | null
  source: string
  labels: readonly string[]
  parent: string | null
  priority: string | null
  touches: (glob: string) => boolean
  lines: number | null
  steps: Readonly<Record<string, string>>
  facts: Readonly<Record<string, string>>
  // What may still tell a fact that is not known (readWhen); absent: anything may. steps: the project's steps to come.
  // class: the classes that it may still rise to (absent: none).
  yet?: { diff?: boolean; steps?: readonly string[]; class?: readonly string[] }
}
// What a condition says: unknown while a fact it needs is not there yet. keys: those that do not hold, or are not known.
export interface Holds {
  is: 'yes' | 'no' | 'unknown'
  keys?: string[]
}

const list = <T>(v: T | readonly T[]) => (Array.isArray(v) ? v : [v]) as readonly T[]
const among = (want: string | readonly string[], have: string | null | undefined) =>
  have != null && list(want).some((w) => w.toLowerCase() === have.toLowerCase())
const inside = ({ over, under }: Range, n: number) =>
  !Number.isNaN(n) && (over === undefined || n > over) && (under === undefined || n < under)

// By a project's name, which may be one of Object's own ("constructor").
const known = (of: Readonly<Record<string, string>>, k: string) => (Object.hasOwn(of, k) ? of[k] : undefined)

// Each key with what it says; one of a list is enough.
const keysIn = (w: Plain, f: WhenFacts): [string, Holds['is']][] => {
  const is = (x: boolean) => (x ? 'yes' : 'no'),
    late = (x: boolean) => (x ? 'unknown' : 'no'),
    diff = late(f.yet?.diff !== false),
    steps = f.yet?.steps,
    classes = [f.class, ...(f.yet?.class ?? [])].map((k) => among(w.class ?? [], k)) // as it is, and as it may rise to
  const all: [string, Holds['is'] | false][] = [
    ['kind', w.kind !== undefined && is(among(w.kind, f.kind))],
    ['class', w.class !== undefined && (classes.every(Boolean) ? 'yes' : late(classes.some(Boolean)))],
    ['source', w.source !== undefined && is(among(w.source, f.source.split(':')[0]))], // tracker:<status>: the tracker's
    ['labels', w.labels !== undefined && is(f.labels.some((l) => among(w.labels!, l)))],
    ['parent', w.parent !== undefined && is(among(w.parent, f.parent))],
    ['priority', w.priority !== undefined && is(among(w.priority, f.priority))],
    ['paths', w.paths !== undefined && (f.lines === null ? diff : is(list(w.paths).some(f.touches)))],
    ['lines', w.lines !== undefined && (f.lines === null ? diff : is(inside(w.lines, f.lines)))],
    ...Object.entries(w.steps ?? {}).map(([k, v]): [string, Holds['is']] => {
      const x = known(f.steps, k)
      return [`steps.${k}`, x === undefined ? late(!steps || steps.includes(k)) : is(among(v, x))]
    }),
    ...Object.entries(w.facts ?? {}).map(([k, v]): [string, Holds['is']] => {
      const x = known(f.facts, k)
      return [
        `facts.${k}`,
        x === undefined
          ? late(!steps || steps.length > 0)
          : is(typeof v === 'string' || Array.isArray(v) ? among(v, x) : inside(v as Range, Number(x))),
      ]
    }),
  ]
  return all.filter((x): x is [string, Holds['is']] => x[1] !== false)
}
// The condition on the facts: every key holds, and those in its not do not all hold. now: what the line goes by, a fact
// that is not known holds nothing, and the class is the one it has.
export function readWhen(w: When | undefined, f: WhenFacts | undefined): Holds & { now: boolean } {
  if (!w) return { is: 'yes', now: true }
  if (!f) return { is: 'unknown', keys: Object.keys(w), now: false }
  const own = keysIn(w, f),
    not = w.not && keysIn(w.not, f),
    of = (xs: [string, Holds['is']][], is: Holds['is']) => xs.flatMap(([k, x]) => (x === is ? [k] : [])),
    yes = (xs: [string, Holds['is']][]) => xs.every(([, x]) => x === 'yes'),
    now = f.yet?.class?.length ? whenOf(w, { ...f, yet: { ...f.yet, class: [] } }) : yes(own) && !(not && yes(not))
  const no = of(own, 'no')
  if (no.length) return { is: 'no', keys: no, now }
  if (not && yes(not)) return { is: 'no', keys: ['not'], now }
  const open = [
    ...of(own, 'unknown'),
    ...(not && !of(not, 'no').length ? of(not, 'unknown').map((k) => `not.${k}`) : []),
  ]
  return open.length ? { is: 'unknown', keys: open, now } : { is: 'yes', now }
}
export const whenOf = (w: When | undefined, f: WhenFacts | undefined) => readWhen(w, f).now
// Whether it reads the branch's diff.
export const readsDiff = (w: When | undefined) => !!w && [w, w.not].some((x) => x?.paths ?? x?.lines)
// Whether the item's work may change its answer: the diff, or what the project's steps said of it.
export const readsWork = (w: When | undefined) => readsDiff(w) || readsSteps(w)
export const readsTicket = (w: Plain | undefined) => !!w && (w.labels ?? w.parent ?? w.priority) !== undefined
export const readsSteps = (w: When | undefined) => !!w && [w, w.not].some((x) => x?.steps ?? x?.facts)
