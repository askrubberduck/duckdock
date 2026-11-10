import type { MsgKey } from '../i18n/index.ts'
// The factory settings screen's keys, for the app and the TUI: a key here is a row on both. Values and their layer come
// from settings.get (SettingsView.host, local, file, from); nothing here merges the layers again.
import {
  AGENTS,
  type AgentKind,
  FACTORY_CLASS,
  FACTORY_CLASSES,
  FACTORY_DEFAULTS,
  FACTORY_KINDS,
  FACTORY_PROTECTED_CLASS,
  FACTORY_REVIEWERS,
  type HostSettings,
  type ModelInfo,
  type ProjectSettings,
  type ReviewerEntry,
  type SettingsLayer,
  type SettingsView,
} from '../protocol.ts'
import { effortLost, specLabel } from './models.ts'

type Tail<K> = K extends `factorySettings.key.${infer L}` ? L : never
export type FacGroup = 'line' | 'classes' | 'queue' | 'decide'
export type FacKind = 'bool' | 'int' | 'usd' | 'pick' | 'text' | 'decision' // decision: a decisionModels spec
export interface FacKey {
  path: string // under [factory], dotted
  group: FacGroup
  kind: FacKind
  min?: number // int, usd
  off?: true // usd: false (off) is a value too
  picks?: readonly string[]
  scope?: 'host' | 'project' // the one column the key has; absent: both
  def?: unknown // the built-in default; absent: none
  label: Tail<MsgKey> // the i18n key's tail: factorySettings.key.<label>
  vars?: Record<string, string> // the label's
}
export type From = SettingsLayer | 'default'

const CLASS_NAMES = Object.keys(FACTORY_CLASSES)
const CLASS_FIELDS = [
  ['maxUsd', 'usd', 0.01],
  ['maxTurns', 'int', 1],
  ['reviewers', 'int', 0],
] as const

export const FACTORY_KEYS: FacKey[] = [
  { path: 'on', group: 'line', kind: 'bool', label: 'on' },
  { path: 'maxTurns', group: 'line', kind: 'int', min: 1, def: FACTORY_DEFAULTS.maxTurns, label: 'maxTurns' },
  { path: 'maxUsd', group: 'line', kind: 'usd', min: 0.01, def: FACTORY_DEFAULTS.maxUsd, label: 'maxUsd' },
  { path: 'retries', group: 'line', kind: 'int', min: 0, def: FACTORY_DEFAULTS.retries, label: 'retries' },
  { path: 'stallTurns', group: 'line', kind: 'int', min: 0, def: FACTORY_DEFAULTS.stallTurns, label: 'stallTurns' },
  { path: 'heldDays', group: 'line', kind: 'int', min: 0, def: FACTORY_DEFAULTS.heldDays, label: 'heldDays' },
  { path: 'weekUsd', group: 'line', kind: 'usd', min: 0, off: true, def: FACTORY_DEFAULTS.weekUsd, label: 'weekUsd' },
  { path: 'tracker', group: 'line', kind: 'bool', def: true, label: 'tracker' },
  { path: 'agent', group: 'line', kind: 'pick', picks: AGENTS, def: 'claude', label: 'agent' },
  { path: 'model', group: 'line', kind: 'text', label: 'model' },
  { path: 'effort', group: 'line', kind: 'text', label: 'effort' },
  { path: 'class', group: 'classes', kind: 'pick', picks: CLASS_NAMES, def: FACTORY_CLASS, label: 'class' },
  {
    path: 'protectedClass',
    group: 'classes',
    kind: 'pick',
    picks: CLASS_NAMES,
    def: FACTORY_PROTECTED_CLASS,
    label: 'protectedClass',
  },
  ...CLASS_NAMES.flatMap((c) =>
    CLASS_FIELDS.map(([f, kind, min]): FacKey => ({
      path: `classes.${c}.${f}`,
      group: 'classes',
      kind,
      min,
      def: FACTORY_CLASSES[c]![f],
      label: `classes.${f}`,
      vars: { class: c },
    })),
  ),
  ...FACTORY_KINDS.map((k): FacKey => ({
    path: `kinds.${k}.class`,
    group: 'classes',
    kind: 'pick',
    picks: CLASS_NAMES,
    label: 'kinds.class',
    vars: { kind: k },
  })),
  { path: 'wip', group: 'queue', kind: 'int', min: 1, scope: 'host', label: 'hostWip' },
  { path: 'wip', group: 'queue', kind: 'int', min: 1, scope: 'project', def: FACTORY_DEFAULTS.wip, label: 'wip' },
  { path: 'decide.model', group: 'decide', kind: 'decision', label: 'decide.model' },
  { path: 'watch.model', group: 'decide', kind: 'decision', label: 'watch.model' },
]
export const FACTORY_GROUPS: FacGroup[] = ['line', 'classes', 'queue', 'decide']

const at = (o: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o)

// A merge patch setting one factory key; null removes it from that layer.
export const patchAt = (path: string, v: unknown) => ({
  factory: path.split('.').reduceRight<unknown>((x, k) => ({ [k]: x }), v),
})

// A row: each layer's own value (undefined: unset there), the effective one and its layer. struck: the file sets it, but
// it does not apply (not trusted, or a local value wins).
export interface FacRow {
  host: unknown
  file: unknown
  local: unknown
  eff: unknown
  from: From
  struck: boolean
}
export function rowOf(v: Pick<SettingsView, 'host' | 'local' | 'file' | 'from' | 'effective'>, k: FacKey): FacRow {
  const host = at(v.host.factory, k.path)
  if (k.scope === 'host')
    return {
      host,
      file: undefined,
      local: undefined,
      eff: host,
      from: host === undefined ? 'default' : 'host',
      struck: false,
    }
  const file = at(v.file?.factory, k.path),
    local = at(v.local?.factory, k.path)
  const from: From = v.from?.[`factory.${k.path}`] ?? 'default'
  const eff =
    k.path === 'on'
      ? !!v.effective.factory
      : from === 'local'
        ? local
        : from === 'file'
          ? file
          : from === 'host'
            ? host
            : k.def
  return { host, file, local, eff, from, struck: file !== undefined && from !== 'file' }
}
// The host column's shown value: its own, else the default.
export const hostShown = (r: FacRow, k: FacKey) => r.host ?? (k.path === 'on' ? false : k.def)
const AGENT_KEY = FACTORY_KEYS.find((k) => k.path === 'agent')!,
  MODEL_KEY = FACTORY_KEYS.find((k) => k.path === 'model')!,
  EFFORT_KEY = FACTORY_KEYS.find((k) => k.path === 'effort')!
const shownIn = (v: Parameters<typeof rowOf>[0], k: FacKey, onHost: boolean) => {
  const r = rowOf(v, k)
  return onHost ? hostShown(r, k) : r.eff
}
// The builder's agent in a layer (the host's column, else the project's effective one): its model key lists its models.
export function builderAgent(v: Parameters<typeof rowOf>[0], onHost: boolean): AgentKind {
  const x = shownIn(v, AGENT_KEY, onHost)
  return AGENTS.find((a) => a === x) ?? 'claude'
}
// The builder's model set in a layer ('' unsets it), with that layer's effort unset where models lists the new one
// without it.
export function modelPatch(v: Parameters<typeof rowOf>[0], onHost: boolean, model: string, models: ModelInfo[]) {
  const r = rowOf(v, EFFORT_KEY),
    own = onHost ? r.host : r.local
  return { factory: { model: model || null, ...(effortLost(models, model, shown(own)) && { effort: null }) } }
}
// A pool entry on another model ('' the agent's default), its effort dropped where models lists the new one without it.
export function entryOn(e: ReviewerEntry, model: string, models: ModelInfo[]): ReviewerEntry {
  const { model: _m, effort: _e, ...rest } = e
  return {
    ...rest,
    ...(model && { model }),
    ...(e.effort && !effortLost(models, model, e.effort) && { effort: e.effort }),
  }
}
// The layer's effort (its own, else what shows through) that its builder model, listed by models, lacks; '' none.
// models is asked only with an effort set: a screen without one lists nothing.
export function effortOff(v: Parameters<typeof rowOf>[0], onHost: boolean, models: (agent: AgentKind) => ModelInfo[]) {
  const e = shown(shownIn(v, EFFORT_KEY, onHost))
  return e && effortLost(models(builderAgent(v, onHost)), builderModel(v, onHost), e) ? e : ''
}
// The builder's model in a layer, as builderAgent ('': the agent's default): its effort key cycles its levels.
export const builderModel = (v: Parameters<typeof rowOf>[0], onHost: boolean) => shown(shownIn(v, MODEL_KEY, onHost))

// A decision key's value as its picker has it ('' off): 'off' unsets a lower layer's (protocol.ts factoryOf).
export const decisionOf = (x: unknown) => (x === 'off' ? '' : shown(x))
export const decisionLabel = (x: unknown, typesafe?: string) => specLabel(decisionOf(x), typesafe)
// A decision model set in a layer ('' off): off is null on the host (nothing under it), 'off' in a project (over the
// host's).
export const decisionValue = (onHost: boolean, v: string) => v || (onHost ? null : 'off')
export const decisionPatch = (k: FacKey, onHost: boolean, v: string) => patchAt(k.path, decisionValue(onHost, v))

// A typed value from what the human typed; undefined: not a value for this key. Empty is undefined too: reset clears.
export function valueOf(k: FacKey, s: string): unknown {
  const x = s.trim()
  if (k.kind === 'text') return x || undefined
  if (k.kind === 'pick') return k.picks?.includes(x) ? x : undefined
  if (k.kind === 'bool') return x === 'on' || x === 'true' ? true : x === 'off' || x === 'false' ? false : undefined
  if (k.off && (x === 'off' || x === 'false')) return false
  const n = Number(x)
  if (!x || !Number.isFinite(n) || n < (k.min ?? 0)) return undefined
  return k.kind === 'int' ? (Number.isInteger(n) ? n : undefined) : n
}
export const shown = (x: unknown) => (x === undefined ? '' : typeof x === 'boolean' ? (x ? 'on' : 'off') : String(x))

// The reviewer pool: one value per layer, a project's replaces the host's whole.
export function poolOf(v: Pick<SettingsView, 'host' | 'local' | 'file' | 'from'>) {
  const host = v.host.factory?.reviewers?.pool,
    file = v.file?.factory?.reviewers?.pool,
    local = v.local?.factory?.reviewers?.pool
  const from: From = v.from?.['factory.reviewers.pool'] ?? (host ? 'host' : 'default')
  const list: ReviewerEntry[] =
    (from === 'local' ? local : from === 'file' ? file : from === 'host' ? host : undefined) ?? FACTORY_REVIEWERS
  return { host, file, local, list, from }
}
export const poolPatch = (list: ReviewerEntry[] | null) => ({ factory: { reviewers: { pool: list } } })
export const moved = <T>(xs: T[], i: number, by: -1 | 1) => {
  const j = i + by
  if (j < 0 || j >= xs.length) return xs
  const out = [...xs]
  ;[out[i], out[j]] = [out[j]!, out[i]!]
  return out
}

type Role = NonNullable<HostSettings['roles']>[string]
// Roles by name over every layer; a project role merges over the host's of the same name.
export function rolesOf(v: Pick<SettingsView, 'host' | 'local' | 'file' | 'from' | 'effective'>) {
  const layer = (s: Pick<ProjectSettings, 'roles'> | undefined) => s?.roles ?? {}
  const names = [
    ...new Set([...Object.keys(layer(v.host)), ...Object.keys(layer(v.file)), ...Object.keys(layer(v.local))]),
  ]
  return names.map((name) => ({
    name,
    host: layer(v.host)[name] as Role | undefined,
    file: layer(v.file)[name] as Role | undefined,
    local: layer(v.local)[name] as Role | undefined,
    eff: v.effective.roles?.[name],
    from: (v.from?.[`roles.${name}`] ?? 'default') as From,
  }))
}
export const rolePatch = (name: string, r: Partial<Role> | null) => ({
  roles: { [name]: r && { agent: 'claude', ...r } },
})
