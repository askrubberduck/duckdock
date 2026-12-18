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
}

const list = <T>(v: T | readonly T[]) => (Array.isArray(v) ? v : [v]) as readonly T[]
const among = (want: string | readonly string[], have: string | null | undefined) =>
  have != null && list(want).some((w) => w.toLowerCase() === have.toLowerCase())
const inside = ({ over, under }: Range, n: number) =>
  !Number.isNaN(n) && (over === undefined || n > over) && (under === undefined || n < under)

// By a project's name, which may be one of Object's own ("constructor").
const known = (of: Readonly<Record<string, string>>, k: string) => (Object.hasOwn(of, k) ? of[k] : undefined)

// Every key holds; one of a list is enough. A fact that is not known holds nothing.
const plainOf = (w: Plain, f: WhenFacts): boolean =>
  (w.kind === undefined || among(w.kind, f.kind))
  && (w.class === undefined || among(w.class, f.class))
  && (w.source === undefined || among(w.source, f.source.split(':')[0])) // tracker:<status>: the tracker's
  && (w.labels === undefined || f.labels.some((l) => among(w.labels!, l)))
  && (w.parent === undefined || among(w.parent, f.parent))
  && (w.priority === undefined || among(w.priority, f.priority))
  && (w.paths === undefined || list(w.paths).some(f.touches))
  && (w.lines === undefined || (f.lines !== null && inside(w.lines, f.lines)))
  && Object.entries(w.steps ?? {}).every(([k, v]) => among(v, known(f.steps, k)))
  && Object.entries(w.facts ?? {}).every(([k, v]) =>
    typeof v === 'string' || Array.isArray(v)
      ? among(v, known(f.facts, k))
      : known(f.facts, k) !== undefined && inside(v as Range, Number(known(f.facts, k))),
  )
// No condition: always. not: the keys in it do not all hold.
export const whenOf = (w: When | undefined, f: WhenFacts | undefined): boolean =>
  !w || (!!f && plainOf(w, f) && !(w.not && plainOf(w.not, f)))
// Whether it reads the branch's diff.
export const readsDiff = (w: When | undefined) => !!w && [w, w.not].some((x) => x?.paths ?? x?.lines)
// Whether the item's work may change its answer: the diff, or what the project's steps said of it.
export const readsWork = (w: When | undefined) => readsDiff(w) || readsSteps(w)
export const readsTicket = (w: Plain | undefined) => !!w && (w.labels ?? w.parent ?? w.priority) !== undefined
export const readsSteps = (w: When | undefined) => !!w && [w, w.not].some((x) => x?.steps ?? x?.facts)
