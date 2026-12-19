// The words of a project's line: its steps, their conditions (the keys of a when) and why a ticket walks a step or not.
// Made from the settings' data, for each screen that shows them.
import { kindName, t, type MsgKey } from '../i18n/index.ts'
import { type FactoryRule, isOwn, nameOf, type StepId, type WayStep, type When } from '../protocol.ts'
import { outcomeText, stepWord } from './lane.ts'

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
// A step's name as a heading: a project's own as its settings write it.
export const stepTitle = (s: { id: StepId; title?: string }) => (isOwn(s.id) ? stepWord(s) : upper(stepWord(s)))
type Titled = readonly { id: StepId; title?: string }[]

type Range = { over?: number; under?: number }
const or = (v: string | readonly string[], f = (x: string) => x) => [v].flat().map(f).join(t('line.or'))
const range = ({ over, under }: Range, of: (k: 'over' | 'under', n: number) => string) =>
  [over !== undefined && of('over', over), under !== undefined && of('under', under)].filter(Boolean).join(', ')

// Each part of a condition, its key as readWhen names it and its words. of: the line's steps, for their titles.
function parts({ not, ...w }: When, of: Titled): [string, string][] {
  const one = (k: 'class' | 'source' | 'labels' | 'parent' | 'priority' | 'paths'): [string, string][] =>
    w[k] === undefined ? [] : [[k, t(`line.when.${k}`, { v: or(w[k]) })]]
  const named = (name: string) => {
    const s = of.find((x) => isOwn(x.id) && nameOf(x.id) === name)
    return s ? stepTitle(s) : name
  }
  return [
    ...(w.kind === undefined ? [] : [['kind', t('line.when.kind', { v: or(w.kind, kindName) })] as [string, string]]),
    ...(['class', 'source', 'labels', 'parent', 'priority', 'paths'] as const).flatMap(one),
    ...(w.lines === undefined
      ? []
      : [['lines', range(w.lines, (k, n) => t(`line.when.lines.${k}`, { n }))] as [string, string]]),
    ...Object.entries(w.steps ?? {}).map(([k, v]): [string, string] => [
      `steps.${k}`,
      `${named(k)}: ${or(v, outcomeText)}`,
    ]),
    ...Object.entries(w.facts ?? {}).map(([k, v]): [string, string] => [
      `facts.${k}`,
      typeof v === 'string' || Array.isArray(v)
        ? `${k}: ${or(v)}`
        : range(v as Range, (x, n) => t(`line.when.fact.${x}`, { k, n })),
    ]),
    ...(not ? [['not', t('line.when.not', { v: whenText(not, of) })] as [string, string]] : []),
  ]
}
// A condition in words; keys: those parts alone.
export const whenText = (w: When, of: Titled, keys?: readonly string[]): string =>
  parts(w, of)
    .filter(([k]) => !keys || keys.includes(k) || (k === 'not' && keys.some((x) => x.startsWith('not.'))))
    .map(([, text]) => text)
    .join(', ')

// What a step of the line does.
export const stepAbout = (id: StepId, type?: string) =>
  isOwn(id) ? (type ? t(`line.type.${type}` as MsgKey) : '') : t(`line.about.${id}` as MsgKey)

// Why a ticket walks the step, passes it over, or why that is not known yet.
export function stepWhy(s: WayStep, of: readonly WayStep[]): string {
  if (s.by === 'merge') {
    const m = of.find((x) => x.id === 'merge')
    if (!m || m.is === 'yes') return t('line.why.went')
    return m.by === 'rule' ? stepWhy(m, of) : `${stepTitle(m)}: ${stepWhy(m, of)}`
  }
  const what = s.when && s.by === 'when' ? whenText(s.when, of, s.keys) : ''
  if (s.when && (s.mark === 'done' || s.mark === 'none')) return whenText(s.when, of) // past: it may not hold now
  if (s.is === 'yes')
    return s.when ? t('line.why.holds', { what: whenText(s.when, of) }) : stepAbout(s.id) || t('line.why.always')
  if (s.is === 'unknown') return s.by === 'class' ? t('line.why.seats') : t('line.why.later', { what })
  if (s.by === 'when') return t('line.why.unmet', { what })
  if (s.by === 'class') return t(s.id === 'plan' ? 'line.why.plan' : 'line.why.review')
  if (s.by === 'rule') return t(s.id === 'merge' ? 'line.why.merge' : 'line.why.check')
  if (s.by === 'work') return t(s.id === 'accept' ? 'line.why.doc' : 'line.why.code')
  if (s.by === 'went') return t('line.why.went')
  return t('line.why.off')
}

// A rule that holds for a ticket: its condition, then what it sets.
export const ruleText = ({ when, set, go }: FactoryRule, of: Titled) => {
  const to = [
    set?.class && t('line.set.class', { v: set.class }),
    set?.reviewers !== undefined && t('line.set.reviewers', { n: set.reviewers }),
    set?.maxUsd !== undefined && t('line.set.usd', { n: set.maxUsd }),
    set?.maxTurns !== undefined && t('line.set.turns', { n: set.maxTurns }),
    set?.rank && t('line.set.first'),
    go && t('line.set.go'),
  ].filter(Boolean)
  return `${when ? whenText(when, of) : t('line.why.always')} · ${to.join(', ')}`
}
