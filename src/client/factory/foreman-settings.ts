// The project settings' Factory tab: what merges without the human, what is always theirs, the line's limits, and what the other layers set. The
// app's tab and the TUI's project popup render it.
import { t, type MsgKey } from '../../i18n/index.ts'
import {
  FACTORY_DEFAULTS,
  FACTORY_PROTECTED,
  MERGE_TEST_MINUTES,
  type AlonePast,
  type MergesAlone,
  SIZE_LINES,
  LINE,
  lineModels,
  type LineTask,
  patchAt,
  type ProjectSettings,
  type SettingsLayer,
  type SettingsView,
} from '../../protocol.ts'
import type { FactorySettings } from '../../schema/settings.ts'
import { configName } from '../agents/models.ts'
import { trimDollars } from '../look.ts'
import { tasksUnder } from '../tasks.ts'
import { dayText } from '../time.ts'
import type { From } from './keys.ts'

// A key as the edited layer sees it. own: the layer's; under: what it gets without one; from: the layer whose value the
// line reads; byFile: that is the trusted project file, so no project layer edits it; over: this copy's own value, while
// the repository's layer is edited.
export interface Key<T> {
  path: string
  own?: T
  under: T
  value: T
  from: From
  byFile: boolean
  over?: T
  clears?: string // the table that goes with the layer's own value, which is its last one there
}
type LimitId = 'maxUsd' | 'weekUsd'
const LIMITS = ['maxUsd', 'weekUsd'] as const satisfies readonly LimitId[]
// A decision that the foreman never takes. line: the project's rules let the line take it without the human.
interface Fixed {
  id: 'release' | 'override' | 'remove' | 'rights'
  line: boolean
  from?: From
}
// [factory.merge]: up to what size a change merges without the human, and what a size is. off: the line has no merge
// step; when: only for the tickets that the step's condition matches.
interface MergeKeys {
  alone: Key<MergesAlone>
  sizes: (Key<number> & { id: keyof typeof SIZE_LINES })[]
  protected: Key<string[]>
  minutes?: Key<number> // the merge test's limit; none: no test is set
  off: boolean
  when: boolean
}
export interface ForemanTab {
  on: boolean // the line runs in this copy
  noModel: boolean // factory.foreman.model is false: each question is the human's
  fixed: Fixed[]
  merge: MergeKeys
  limits: (Key<number | false> & { id: LimitId })[]
  facts: { id: 'code' | 'review' | 'steps'; value: string; from: From }[]
}

// layer: the one edited, own its settings as its editor holds them (dock.json's may be ahead of the host's copy);
// trusted: the project file applies.
export function foremanTab(
  v: SettingsView,
  o: { layer: 'repo' | 'local'; own: ProjectSettings | undefined; trusted: boolean },
): ForemanTab {
  const layers: [SettingsLayer, Pick<ProjectSettings, 'factory' | 'tasks'> | undefined][] = [
    ['app', v.app],
    ['host', v.host],
    // the one edited: as its editor holds it, where it applies (hostd's repoApplies)
    [
      'repo',
      v.repoHeld || v.originChanged || !(o.trusted || v.useRepo) ? undefined : o.layer === 'repo' ? o.own : v.repo,
    ],
    ['file', o.trusted ? v.file : undefined],
    ['local', v.local],
  ]
  const at = layers.findIndex(([l]) => l === o.layer)
  // the last of the first n layers that sets it
  const last = <T>(get: (f: FactorySettings) => T | undefined, n = layers.length) => {
    for (const [from, s] of layers.slice(0, n).toReversed()) {
      const x = s?.factory && get(s.factory)
      if (x !== undefined) return { from, x }
    }
    return undefined
  }
  const key = <T>(path: string, get: (f: FactorySettings) => T | undefined, unset: T): Key<T> => {
    const now = last(get),
      own = o.own?.factory && get(o.own.factory),
      over = o.layer === 'repo' && v.local?.factory ? get(v.local.factory) : undefined
    return {
      path,
      ...(own !== undefined && { own }),
      under: last(get, at)?.x ?? unset,
      value: now ? now.x : unset,
      from: now?.from ?? 'default',
      byFile: now?.from === 'file',
      ...(over !== undefined && { over }),
    }
  }
  // An empty table would still give the line its merge step.
  const ofMerge = <T>(path: string, get: (f: FactorySettings) => T | undefined, unset: T) => ({
    ...key(path, get, unset),
    ...(Object.keys(o.own?.factory?.merge ?? {}).join() === path.slice('merge.'.length) && { clears: 'merge' }),
  })
  // hostd releases nothing without a test (releaseNext)
  const recipe = last((f) => f.release?.test)?.x?.length ? last((f) => f.release?.recipe) : undefined,
    row = last((f) => f.steps?.review?.row)?.x
  const models = (k: LineTask) => {
    const list = last((f) => f.tasks?.[k]),
      own = list?.x.length ? list : undefined, // an empty one falls to the matrix (lineModels)
      name = k === 'review' ? (row ?? k) : k,
      matrix = layers.findLast(([, s]) => s?.tasks?.[name]?.models)
    const xs =
        own?.x
        ?? lineModels(
          { factory: { steps: { review: { row } } }, tasks: tasksUnder(layers.map(([, s]) => s?.tasks)) },
          k,
        ),
      on = xs.filter((x) => !x.off)
    return {
      id: k,
      value: on.length
        ? [...new Set(on.map(configName))].join(', ')
        : t(xs.length ? 'settings.switchOff' : 'spawn.agentsAll'),
      from: own?.from ?? (matrix?.[1]?.tasks?.[name]?.models?.length ? matrix[0] : undefined) ?? ('default' as const),
    }
  }
  const names = new Set(layers.flatMap(([, s]) => Object.keys(s?.factory?.steps ?? {}))),
    steps = [...names].filter((n) => !LINE.some((s) => s.id === n) && !last((f) => f.steps?.[n]?.off)?.x),
    stepsFrom = layers.findLast(([, s]) => steps.some((n) => s?.factory?.steps?.[n]))?.[0]
  return {
    on: !!v.effective.factory,
    noModel: last((f) => f.foreman?.model)?.x === false,
    fixed: [
      recipe && !last((f) => f.release?.signoff)?.x
        ? { id: 'release', line: true, from: recipe.from }
        : { id: 'release', line: false },
      ...(['override', 'remove', 'rights'] as const).map((id) => ({ id, line: false })),
    ],
    merge: {
      alone: ofMerge('merge.alone', (f) => f.merge?.alone, 'none'),
      sizes: (['small', 'usual'] as const).map((id) => ({
        id,
        ...ofMerge(`merge.${id}`, (f) => f.merge?.[id], SIZE_LINES[id]),
      })),
      protected: key('protected', (f) => f.protected, [...FACTORY_PROTECTED]),
      ...(last((f) => f.merge?.test)?.x.length && {
        minutes: ofMerge('merge.minutes', (f) => f.merge?.minutes, MERGE_TEST_MINUTES),
      }),
      off: !!last((f) => f.steps?.merge?.off)?.x,
      when: !!last((f) => f.steps?.merge?.when),
    },
    limits: LIMITS.map((id) => ({ id, ...key<number | false>(id, (f) => f[id], FACTORY_DEFAULTS[id]) })),
    facts: [
      models('code'),
      models('review'),
      ...(steps.length ? [{ id: 'steps' as const, value: steps.join(', '), from: stepsFrom! }] : []),
    ],
  }
}
// What the week's limit has left, as hostd counts it: a run may start only with a whole attempt's dollars free.
export function weekWords(tab: ForemanTab, week: number) {
  const of = (id: LimitId) => tab.limits.find((k) => k.id === id)!.value,
    [cap, one] = [of('weekUsd'), of('maxUsd')]
  return {
    text: t('foreman.weekSpent', { usd: trimDollars(week) }),
    ...(cap !== false && week + (one || 0) > cap && { over: t('foreman.weekOver') }),
  }
}
export const limitWord = (x: number | false) => (x === false ? t('spawn.noLimit') : trimDollars(x))
// Who takes a decision that no setting gives away, and why.
export const fixedWord = (x: Fixed) => t(x.line ? 'foreman.fixed.byLine' : 'foreman.level.human')
export const fixedName = (x: Fixed) => t(`foreman.fixed.${x.id}`)
export const fixedHint = (x: Fixed) => t(`foreman.fixed.${x.id}Hint`)
export const factName = (id: ForemanTab['facts'][number]['id']): string => t(`foreman.fact.${id}` satisfies MsgKey)
// A merge patch of the key into its layer; null gives the value under it back.
export const keySet = <T>(k: Key<T>, x: T | null) => patchAt((x === null && k.clears) || k.path, x)
// How the merges of a size without the human went, in the row of that size.
export function aloneWords(x: AlonePast[keyof AlonePast] | undefined) {
  return {
    text: x?.n ? t('merge.past', { n: x.n, undone: x.undone }) : '',
    ...(x?.rests && { over: t('merge.rests', { date: dayText(x.rests) }) }),
  }
}
// What of the line keeps the rule from the merges; none: nothing.
export const mergeNote = ({ merge: m }: ForemanTab) => (m.off ? t('merge.off') : m.when ? t('merge.when') : '')
export const mergeWord = (x: MergesAlone) => t(`merge.${x}`)
export const globsWord = (xs: readonly string[]) => xs.join(', ') || '—'
export const globsOf = (text: string) =>
  text.trim()
    ? text
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : null
// What the human typed for a limit: nothing gives the value under it back.
export const limitOf = (text: string): unknown => {
  const n = Number(text)
  return text.trim() ? (Number.isFinite(n) ? n : text) : null
}
