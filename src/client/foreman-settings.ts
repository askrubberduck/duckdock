// The project settings' Factory tab: who takes each decision of the line, its limits, and what the other layers set. The
// app's tab and the TUI's project popup render it.
import { locale, t, tn, type MsgKey } from '../i18n/index.ts'
import {
  FACTORY_DEFAULTS,
  FACTORY_PROTECTED,
  FOREMAN_KINDS,
  foremanLevel,
  type ForemanKind,
  type ForemanLevel,
  type ForemanPast,
  type FactFail,
  isRuled,
  LINE,
  lineModels,
  type LineTask,
  patchAt,
  type ProjectSettings,
  type SettingsLayer,
  type SettingsView,
} from '../protocol.ts'
import type { FactorySettings } from '../settings-schema.ts'
import type { From } from './factory-keys.ts'
import { trimDollars } from './lane.ts'
import { configName } from './models.ts'
import { tasksUnder } from './tasks.ts'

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
}
export type LimitId = 'maxUsd' | 'weekUsd'
const LIMITS = ['maxUsd', 'weekUsd'] as const satisfies readonly LimitId[]
// A decision that the foreman never takes. line: the project's rules let the line take it without the human.
export interface Fixed {
  id: 'merge' | 'release' | 'override' | 'criterion' | 'remove' | 'rights'
  line: boolean
  when?: true // only the tickets that the step's condition matches
  from?: From
}
export interface ForemanTab {
  on: boolean // the line runs in this copy
  noModel: boolean // factory.foreman.model is false: it advises on nothing, whatever the levels
  levels: (Key<ForemanLevel> & { kind: ForemanKind })[]
  fixed: Fixed[]
  limits: (Key<number | false> & { id: LimitId })[]
  scripts: Key<string[]> & { names: string[] } // what gives the foreman facts; names: all to pick from
  facts: { id: 'protected' | 'code' | 'review' | 'steps'; value: string; from: From }[]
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
  const signoff = last((f) => f.merge?.signoff)?.x,
    merge = last((f) => f.steps?.merge?.off)?.x ? undefined : last((f) => f.merge),
    // hostd releases nothing without a test (releaseNext)
    recipe = last((f) => f.release?.test)?.x?.length ? last((f) => f.release?.recipe) : undefined,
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
  const scripts = key<string[]>('foreman.facts', (f) => f.foreman?.facts, [])
  const files = last((f) => f.protected)
  const names = new Set(layers.flatMap(([, s]) => Object.keys(s?.factory?.steps ?? {}))),
    steps = [...names].filter((n) => !LINE.some((s) => s.id === n) && !last((f) => f.steps?.[n]?.off)?.x),
    stepsFrom = layers.findLast(([, s]) => steps.some((n) => s?.factory?.steps?.[n]))?.[0]
  const model = last((f) => f.foreman?.model)?.x,
    wide = { gate: last((f) => f.foreman?.levels?.gate)?.x, hold: last((f) => f.foreman?.levels?.hold)?.x }
  return {
    on: !!v.effective.factory,
    noModel: model === false,
    levels: FOREMAN_KINDS.map((kind) => ({
      kind,
      ...key(`foreman.levels.${kind}`, (f) => f.foreman?.levels?.[kind], foremanLevel({ model, levels: wide }, kind)),
    })),
    fixed: [
      merge && signoff !== 'always'
        ? {
            id: 'merge',
            line: true,
            ...(last((f) => f.steps?.merge?.when) && { when: true as const }),
            from: merge.from,
          }
        : { id: 'merge', line: false },
      recipe && !last((f) => f.release?.signoff)?.x
        ? { id: 'release', line: true, from: recipe.from }
        : { id: 'release', line: false },
      ...(['override', 'criterion', 'remove', 'rights'] as const).map((id) => ({ id, line: false })),
    ],
    limits: LIMITS.map((id) => ({ id, ...key<number | false>(id, (f) => f[id], FACTORY_DEFAULTS[id]) })),
    // a picked one that the project lost stays, to be left out
    scripts: {
      ...scripts,
      names: [...new Set([...Object.keys(v.effective.scripts?.run ?? {}), ...scripts.value, ...(scripts.own ?? [])])],
    },
    facts: [
      { id: 'protected', value: (files?.x ?? FACTORY_PROTECTED).join(', ') || '—', from: files?.from ?? 'default' },
      models('code'),
      models('review'),
      ...(steps.length ? [{ id: 'steps' as const, value: steps.join(', '), from: stepsFrom! }] : []),
    ],
  }
}
// The levels a row offers; a foreman without a model leaves each decision to the human, a rule's own aside.
export const levelWord = (tab: ForemanTab, l: ForemanLevel) =>
  t(`foreman.level.${tab.noModel && l === 'advise' ? 'human' : l}`)
// What the level of a kind means.
export const levelHint = (tab: ForemanTab, kind: ForemanKind, l: ForemanLevel) =>
  t(
    l === 'rule' && isRuled(kind) && !(tab.noModel && (kind === 'question' || kind === 'twin')) // these two are the model's
      ? `foreman.rule.${kind}`
      : tab.noModel
        ? 'foreman.noModel'
        : l === 'human'
          ? 'foreman.level.humanHint'
          : `foreman.kind.${kind}Hint`,
  )
// How it went with a kind, in a row's words; short: in the TUI's. rests: its rule rests, so the human decides now.
const dayOf = (ts: number) => new Date(ts).toLocaleDateString(locale(), { day: 'numeric', month: 'long' })
export function pastWords(kind: ForemanKind, l: ForemanLevel, x: ForemanPast | undefined, short = false) {
  if (!x) return { text: '' }
  const by = short ? 'Short' : '',
    acted = [
      x.did > 0 && tn(`foreman.past.did${by}`, x.did),
      kind !== 'twin' && x.helped > 0 && t('foreman.past.helped', { n: x.helped }), // a twin's proves nothing yet
      x.undone > 0 && t('foreman.past.undone', { n: x.undone }),
    ].filter(Boolean),
    parts = [acted.join(', '), x.of > 0 && tn(`foreman.past.agreed${by}`, x.agreed, { of: x.of })].filter(Boolean)
  return {
    text: short
      ? parts.join(' · ')
      : parts.length
        ? t('foreman.past.days', { text: parts.join('; ') })
        : t(l === 'rule' ? 'foreman.past.noneRule' : 'foreman.past.none'),
    ...(l === 'rule'
      && x.rests && {
        rests: t(short ? 'foreman.past.restsShort' : 'foreman.past.rests', { date: dayOf(x.rests) }),
      }),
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
// Who takes a decision that has no level, and why it has none.
export const fixedWord = (x: Fixed) =>
  t(
    !x.line
      ? 'foreman.level.human'
      : x.when
        ? 'foreman.fixed.byLineWhen'
        : x.id === 'merge'
          ? 'foreman.fixed.byLineMerge'
          : 'foreman.fixed.byLine',
  )
export const fixedName = (x: Fixed) => t(`foreman.fixed.${x.id}`)
export const fixedHint = (x: Fixed) => t(`foreman.fixed.${x.id}Hint`)
export const factName = (id: ForemanTab['facts'][number]['id']): string => t(`foreman.fact.${id}` satisfies MsgKey)
// The list with a script in or out of it.
export const scriptsWith = (on: readonly string[], name: string) =>
  on.includes(name) ? on.filter((x) => x !== name) : [...on, name]
// The scripts whose last run gave nothing.
export const failWords = (xs: readonly FactFail[] | undefined) =>
  xs?.map((x) => t(x.late ? 'foreman.scripts.late' : 'foreman.scripts.failed', { name: x.name })).join(' ')
// A merge patch of the key into its layer; null gives the value under it back.
export const keySet = <T>(k: Key<T>, x: T | null) => patchAt(k.path, x)
// What the human typed for a limit: nothing gives the value under it back.
export const limitOf = (text: string): unknown => {
  const n = Number(text)
  return text.trim() ? (Number.isFinite(n) ? n : text) : null
}
