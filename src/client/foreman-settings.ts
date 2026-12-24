// The project settings' Factory tab: who takes each decision of the line, its limits, and what the other layers set. The
// app's tab and the TUI's project popup render it.
import { t, type MsgKey } from '../i18n/index.ts'
import {
  FACTORY_DEFAULTS,
  FACTORY_PROTECTED,
  FOREMAN_KINDS,
  foremanLevel,
  type ForemanKind,
  type ForemanLevel,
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
  id: 'merge' | 'criterion' | 'release' | 'rights'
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
  const files = last((f) => f.protected)
  const names = new Set(layers.flatMap(([, s]) => Object.keys(s?.factory?.steps ?? {}))),
    steps = [...names].filter((n) => !LINE.some((s) => s.id === n) && !last((f) => f.steps?.[n]?.off)?.x),
    stepsFrom = layers.findLast(([, s]) => steps.some((n) => s?.factory?.steps?.[n]))?.[0]
  const model = last((f) => f.foreman?.model)?.x
  return {
    on: !!v.effective.factory,
    noModel: model === false,
    levels: FOREMAN_KINDS.map((kind) => ({
      kind,
      ...key(`foreman.levels.${kind}`, (f) => f.foreman?.levels?.[kind], foremanLevel({ model }, kind)),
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
      { id: 'criterion', line: false },
      recipe && !last((f) => f.release?.signoff)?.x
        ? { id: 'release', line: true, from: recipe.from }
        : { id: 'release', line: false },
      { id: 'rights', line: false },
    ],
    limits: LIMITS.map((id) => ({ id, ...key<number | false>(id, (f) => f[id], FACTORY_DEFAULTS[id]) })),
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
    l === 'rule' && isRuled(kind)
      ? `foreman.rule.${kind}`
      : tab.noModel
        ? 'foreman.noModel'
        : `foreman.kind.${kind}Hint`,
  )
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
// A merge patch of the key into its layer; null gives the value under it back.
export const keySet = <T>(k: Key<T>, x: T | null) => patchAt(k.path, x)
// What the human typed for a limit: nothing gives the value under it back.
export const limitOf = (text: string): unknown => {
  const n = Number(text)
  return text.trim() ? (Number.isFinite(n) ? n : text) : null
}
