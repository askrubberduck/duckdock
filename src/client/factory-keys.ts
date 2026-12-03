import { t, type MsgKey } from '../i18n/index.ts'
// The factory settings screen's keys, for the app and the TUI: a key here is a row on both. Values and their layer come
// from settings.get (SettingsView.host, local, file, from); nothing here merges the layers again.
import {
  type AgentConfig,
  type AgentKind,
  FACTORY_CLASS,
  FACTORY_AUTO_FROM,
  FACTORY_CLASSES,
  FACTORY_DEFAULTS,
  FACTORY_KINDS,
  FACTORY_PROTECTED,
  FACTORY_PROTECTED_CLASS,
  FACTORY_REVIEWERS,
  FACTORY_WATCH,
  type GateConfig,
  type HostSettings,
  type ModelInfo,
  type ProjectId,
  type ProjectSettings,
  type ReviewerEntry,
  type SettingsLayer,
  type SettingsView,
} from '../protocol.ts'
import { configLabel, effortLost } from './models.ts'
import type { Client } from './types.ts'

type Tail<K> = K extends `factorySettings.key.${infer L}` ? L : never
export type FacGroup = 'line' | 'classes' | 'queue' | 'merge' | 'decide' | 'watch'
// agent: an AgentConfig (ModelMenu, the TUI's model picker); gate: a GateConfig, false off;
// list: strings, one text (listText).
type FacKind = 'bool' | 'int' | 'usd' | 'pick' | 'text' | 'list' | 'agent' | 'gate'
export interface FacKey {
  path: string // under [factory], dotted
  group: FacGroup
  kind: FacKind
  min?: number // int, usd
  max?: number // int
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
  { path: 'builder', group: 'line', kind: 'agent', def: { agent: 'claude' }, label: 'builder' },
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
  // Project-only, as each is: a tracker's status, the project's own [scripts.run] names.
  { path: 'intake.status', group: 'queue', kind: 'text', scope: 'project', label: 'intake.status' },
  { path: 'check', group: 'merge', kind: 'list', scope: 'project', label: 'check' },
  { path: 'protected', group: 'merge', kind: 'list', def: FACTORY_PROTECTED, label: 'protected' },
  {
    path: 'merge.signoff',
    group: 'merge',
    kind: 'pick',
    picks: ['protected', 'always'],
    scope: 'project',
    def: 'protected',
    label: 'merge.signoff',
  },
  { path: 'merge.admin', group: 'merge', kind: 'bool', scope: 'project', def: false, label: 'merge.admin' },
  { path: 'decide.model', group: 'decide', kind: 'gate', label: 'decide.model' },
  { path: 'watch.model', group: 'decide', kind: 'gate', label: 'watch.model' },
  {
    path: 'watch.votes',
    group: 'decide',
    kind: 'int',
    min: 1,
    max: 15,
    def: FACTORY_WATCH.votes,
    label: 'watch.votes',
  },
  { path: 'watch.blocks', group: 'decide', kind: 'int', min: 1, def: FACTORY_WATCH.blocks, label: 'watch.blocks' },
  // A document kind's acceptor when its kind names none (FactoryAcceptor); hostd's parse refuses another word.
  { path: 'accept.default', group: 'decide', kind: 'text', def: 'human', label: 'accept.default' },
  {
    path: 'watch.silentMin',
    group: 'watch',
    kind: 'int',
    min: 1,
    def: FACTORY_WATCH.silentMin,
    label: 'watch.silentMin',
  },
  { path: 'watch.turnMin', group: 'watch', kind: 'int', min: 1, def: FACTORY_WATCH.turnMin, label: 'watch.turnMin' },
  { path: 'watch.repeats', group: 'watch', kind: 'int', min: 1, def: FACTORY_WATCH.repeats, label: 'watch.repeats' },
]
export const FACTORY_GROUPS: FacGroup[] = ['line', 'classes', 'queue', 'merge', 'decide', 'watch']

const at = (o: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o)

// A merge patch setting one factory key; null removes it from that layer.
export const patchAt = (path: string, v: unknown) => ({
  factory: path.split('.').reduceRight<unknown>((x, k) => ({ [k]: x }), v),
})

// A key whose table is more than its keys: merge's turns automatic merging on by being there, intake's is refused without
// its status, its one key.
const TABLE_KEY = /^(merge|intake)\./
// The patch a layer's edit of a key writes; null resets it, with its table where that layer's table holds nothing else.
export function keyPatch(v: Pick<View, 'app' | 'host' | 'repo' | 'local'>, k: FacKey, layer: Layer, x: unknown) {
  if (x === null && TABLE_KEY.test(k.path)) {
    const [up, leaf] = k.path.split('.') as [string, string]
    const own = at(v[layer]?.factory, up)
    if (up === 'intake' || (own && typeof own === 'object' && Object.keys(own).join() === leaf))
      return patchAt(up, null)
  }
  return patchAt(k.path, x)
}
const tails = new Map<string, Promise<unknown>>() // by copy ("host/project"): its last table key's write
// Writes a key's edit through put. A table key's, one at a time a copy, is judged by the settings read again just before
// it: another client's write, or this one's last, may have turned the edit into one that turns merging on, or off unsaid
// (seen: the human saw resetStops' warning). Then nothing is written: the view is read again (reload) and the error says
// so. ponytail: another client's write in the milliseconds between that read and the write is not seen; hostd checking a
// stated base in settings.setLocal would close it.
export function writeKey(
  call: Client['call'],
  at: { host: string; project?: ProjectId; k: FacKey; layer: Layer; x: unknown; seen: boolean; unsafe: boolean },
  put: (patch: unknown) => Promise<unknown>,
  reload: () => Promise<unknown>,
): Promise<unknown> {
  const { host, project, k, layer, x } = at
  if (!project || !TABLE_KEY.test(k.path)) return put(patchAt(k.path, x))
  const run = async () => {
    const v = await call(host, 'settings.get', { project })
    const moved =
      (x !== null && !editableIn(rowOf(v, k), layer)) // a reset of a layer's own value under the file's is fine
      || mergeLock(v, k, layer)
      || (x === null && !at.seen && resetStops(v, k, at.unsafe))
    if (!moved) return put(keyPatch(v, k, layer, x))
    await reload()
    throw new Error(t('factorySettings.changed'))
  }
  const copy = `${host}/${project}`
  const p = (tails.get(copy) ?? Promise.resolve()).then(run, run)
  const done = () => void (tails.get(copy) === p && tails.delete(copy))
  tails.set(copy, p)
  p.then(done, done)
  return p
}

// A row: each layer's own value (undefined: unset there), the effective one and its layer. struck: the file sets it, but
// it does not apply (not trusted, or a local value wins).
interface FacRow {
  app: unknown
  host: unknown
  repo: unknown
  file: unknown
  local: unknown
  eff: unknown
  from: From
  struck: boolean
}
type Layer = Exclude<SettingsLayer, 'file'>
type View = Pick<SettingsView, 'app' | 'host' | 'repo' | 'local' | 'file' | 'from' | 'effective'>
export function rowOf(v: View, k: FacKey): FacRow {
  const host = at(v.host.factory, k.path)
  if (k.scope === 'host')
    return {
      app: undefined,
      host,
      repo: undefined,
      file: undefined,
      local: undefined,
      eff: host,
      from: host === undefined ? 'default' : 'host',
      struck: false,
    }
  const app = at(v.app?.factory, k.path),
    repo = at(v.repo?.factory, k.path),
    file = at(v.file?.factory, k.path),
    local = at(v.local?.factory, k.path)
  const from: From = v.from?.[`factory.${k.path}`] ?? 'default'
  const eff =
    k.path === 'on' ? !!v.effective.factory : from === 'default' ? k.def : { app, host, repo, file, local }[from]
  return { app, host, repo, file, local, eff, from, struck: file !== undefined && from !== 'file' }
}
// Whether a layer may edit a row: a key the trusted project file sets is the file's, read-only in a project's layers.
export const editableIn = (r: Pick<FacRow, 'from'>, layer: SettingsLayer) =>
  r.from !== 'file' || (layer !== 'repo' && layer !== 'local')
// Why a merge key is read-only in a layer (an i18n key's tail). A merge table turns automatic merging on by being there,
// so a row never writes one: editable only in a copy's local layer that already has its own, while it applies. Over
// another layer's table, a local one would keep merging on after that layer's is gone.
export function mergeLock(v: Pick<View, 'local' | 'from' | 'effective'>, k: FacKey, layer: SettingsLayer) {
  if (!k.path.startsWith('merge.')) return undefined
  if (!v.effective.factory?.merge) return 'mergeOff'
  if (v.local?.factory?.merge) return layer === 'local' ? undefined : 'mergeLocal'
  const from = v.from?.['factory.merge']
  return from && from !== 'local' ? (`mergeIn.${from}` as const) : 'mergeOff'
}
// Whether a reset of a merge key in the local layer turns automatic merging off: its table goes with its last key, and
// no layer under it that applies has one. v: the host's own view (a dock.json it missed is not in it); unsafe: the copy's
// trust mode, whose file and repo layer never apply.
export const resetStops = (
  v: Omit<View, 'effective' | 'from'> & Pick<SettingsView, 'repoHeld' | 'trust'>,
  k: FacKey,
  unsafe: boolean,
) => {
  const { merge } = keyPatch(v, k, 'local', null).factory as { merge?: unknown }
  return (
    merge === null
    && ![v.app, v.host, !unsafe && !v.repoHeld && v.repo, !unsafe && v.trust?.state === 'trusted' && v.file].some(
      (l) => l && l.factory?.merge,
    )
  )
}
// A repo layer's own value that the copy's effective one does not come from: not applied here.
export const notApplied = (own: unknown, from: From) => own !== undefined && from !== 'repo'
// The project settings a copy's factory reads; a form edits the repo layer first unless its local layer sets one of them.
export const FACTORY_SETTINGS = ['factory', 'roles'] as const
export const repoFirst = (local: Pick<ProjectSettings, (typeof FACTORY_SETTINGS)[number]> | undefined) =>
  FACTORY_SETTINGS.every((k) => local?.[k] === undefined)
// The default's value of a key: on's is off.
const def = (k: FacKey) => (k.path === 'on' ? false : k.def)
// The top column's shown value: app's, its own, else the default; the host's, its own, else the app's.
export const shownIn = (r: FacRow, k: FacKey, app: boolean) => (app ? undefined : r.host) ?? r.app ?? def(k)
// An agent or gate key's config in a layer (the host's column, app: the app's; else the project's effective one); null:
// none (off).
const configIn = (v: View, k: FacKey, onHost: boolean, app = false) => {
  const r = rowOf(v, k)
  return asConfig(onHost ? shownIn(r, k, app) : r.eff)
}
// A row value as an agent or gate config; null: none (off).
export const asConfig = (x: unknown) => (x && typeof x === 'object' ? (x as AgentConfig) : null)
// An agent or gate key set in a layer, whole (settings.ts merge: a config replaces); null unsets it there. A gate's
// off: null in the bottom layer (app: nothing under it), else false, so a lower layer's gate stays off (↺ writes null itself).
export const configPatch = (k: FacKey, bottom: boolean, c: AgentConfig | GateConfig | null) =>
  patchAt(k.path, c ?? (k.kind === 'gate' && !bottom ? false : null))
// The layer's builder effort its model, listed by models, lacks; '' none. models is asked only with an effort set.
export function effortOff(v: View, onHost: boolean, models: (agent: AgentKind) => ModelInfo[], app = false) {
  const c = configIn(v, BUILDER_KEY, onHost, app)
  return c?.effort && effortLost(models(c.agent), c.model ?? '', c.effort) ? c.effort : ''
}
const BUILDER_KEY = FACTORY_KEYS.find((k) => k.path === 'builder')!
// A row's value as words: a config's (configLabel), else shown's.
export const valueText = (k: FacKey, x: unknown, typesafe?: string) =>
  k.kind === 'agent' || k.kind === 'gate' ? configLabel(x as AgentConfig | false | undefined, typesafe) : shown(x)

// A typed value from what the human typed; undefined: not a value for this key. Empty is undefined too: reset clears.
export function valueOf(k: FacKey, s: string): unknown {
  const x = s.trim()
  if (k.kind === 'list') return listOf(x)
  if (k.kind === 'text') return x || undefined
  if (k.kind === 'pick') return k.picks?.includes(x) ? x : undefined
  if (k.kind === 'bool') return x === 'on' || x === 'true' ? true : x === 'off' || x === 'false' ? false : undefined
  if (k.off && (x === 'off' || x === 'false')) return false
  const n = Number(x)
  if (!x || !Number.isFinite(n) || n < (k.min ?? 0) || n > (k.max ?? Infinity)) return undefined
  return k.kind === 'int' ? (Number.isInteger(n) ? n : undefined) : n
}
export const shown = (x: unknown) =>
  x === undefined ? '' : Array.isArray(x) ? listText(x) : typeof x === 'boolean' ? (x ? 'on' : 'off') : String(x)
// A list as one text: values by comma or line, a comma inside braces a glob's own ({a,b}, one level of nesting); a list
// that text would break is JSON. listOf(listText(xs)) is xs; undefined: no value, a blank one in
// the JSON, or braces it cannot keep whole.
const BRACES = /\{(?:[^{}\n]|\{[^{}\n]*\})*\}/g,
  PART = new RegExp(`(?:${BRACES.source}|[^,\n])+`, 'g')
function listOf(s: string): string[] | undefined {
  try {
    const x: unknown = JSON.parse(s)
    if (Array.isArray(x) && x.every((y) => typeof y === 'string')) return x.every((y) => y.trim()) ? x : undefined
  } catch {} // not JSON: a typed list
  if (/[{}]/.test(s.replace(BRACES, ''))) return undefined
  const xs = (s.match(PART) ?? []).map((x) => x.trim()).filter(Boolean)
  return xs.length ? xs : undefined
}
function listText(xs: string[]) {
  const text = xs.join(', '),
    json = JSON.stringify(xs)
  return JSON.stringify(listOf(text)) === json ? text : json
}

// A value's warning, shown by its row: no path protected, or a check that names no run script of the project.
export function valueWarn(
  v: Pick<View, 'effective'>,
  k: FacKey,
  x: unknown,
): [MsgKey, Record<string, string>] | undefined {
  if (!Array.isArray(x)) return undefined
  if (k.path === 'protected') return x.length ? undefined : ['factorySettings.noProtected', {}]
  const run = v.effective.scripts?.run ?? {},
    names = k.path === 'check' ? x.filter((n: string) => !Object.hasOwn(run, n)) : []
  return names.length ? ['factorySettings.noScript', { names: names.join(', ') }] : undefined
}

// The reviewer pool: one value per layer, a later one replaces an earlier one's whole. under: the list under the
// project's file and local layers (the repo's own, else the host's, the app's, the default), applied or not.
export function poolOf(v: Pick<SettingsView, 'app' | 'host' | 'repo' | 'local' | 'file' | 'from'>) {
  const app = v.app?.factory?.reviewers?.pool,
    host = v.host.factory?.reviewers?.pool,
    repo = v.repo?.factory?.reviewers?.pool,
    file = v.file?.factory?.reviewers?.pool,
    local = v.local?.factory?.reviewers?.pool
  const from: From = v.from?.['factory.reviewers.pool'] ?? 'default'
  const list: ReviewerEntry[] =
    (from === 'default' ? undefined : { app, host, repo, file, local }[from]) ?? FACTORY_REVIEWERS
  const under = repo ?? host ?? app ?? FACTORY_REVIEWERS
  return { app, host, repo, file, local, list, from, under }
}
export const poolPatch = (list: ReviewerEntry[] | null) => ({ factory: { reviewers: { pool: list } } })
// The auto-pass rules ([[factory.auto]]): one list per layer, as the pool's; none by default (every proposal waits).
export type AutoRule = NonNullable<NonNullable<HostSettings['factory']>['auto']>[number]
export function autoOf(v: Pick<SettingsView, 'app' | 'host' | 'repo' | 'local' | 'file' | 'from'>) {
  const app = v.app?.factory?.auto,
    host = v.host.factory?.auto,
    repo = v.repo?.factory?.auto,
    file = v.file?.factory?.auto,
    local = v.local?.factory?.auto
  const from: From = v.from?.['factory.auto'] ?? 'default'
  const list: AutoRule[] = (from === 'default' ? undefined : { app, host, repo, file, local }[from]) ?? []
  const under = repo ?? host ?? app ?? []
  return { app, host, repo, file, local, list, from, under }
}
export const autoPatch = (list: AutoRule[] | null) => ({ factory: { auto: list } })
// The source a new rule takes: the first without one (hostd applies only a source's first rule); none: all have one.
export const nextAutoFrom = (rules: AutoRule[]) => FACTORY_AUTO_FROM.find((f) => !rules.some((r) => r.from === f))
export type AutoCap = 'maxUsd' | 'maxTurns'
// A rule's cap as typed: empty clears it (null); undefined: not a cap (over 0; turns whole).
export function autoCap(f: AutoCap, s: string): number | null | undefined {
  const x = s.trim()
  if (!x) return null
  const n = Number(x)
  return Number.isFinite(n) && n > 0 && (f === 'maxUsd' || Number.isInteger(n)) ? n : undefined
}
// The rule with its cap set (null: cleared).
export const withCap = (r: AutoRule, f: AutoCap, n: number | null): AutoRule => {
  const { [f]: _, ...rest } = r
  return n === null ? rest : { ...rest, [f]: n }
}
export const moved = <T>(xs: T[], i: number, by: -1 | 1) => {
  const j = i + by
  if (j < 0 || j >= xs.length) return xs
  const out = [...xs]
  ;[out[i], out[j]] = [out[j]!, out[i]!]
  return out
}

type Role = NonNullable<HostSettings['roles']>[string]
// Roles by name over every layer; a later layer's role merges over an earlier one's of the same name.
export function rolesOf(v: View) {
  const layer = (s: Pick<ProjectSettings, 'roles'> | undefined) => s?.roles ?? {}
  const names = [...new Set([v.app, v.host, v.repo, v.file, v.local].flatMap((s) => Object.keys(layer(s))))]
  return names.map((name) => ({
    name,
    app: layer(v.app)[name] as Role | undefined,
    host: layer(v.host)[name] as Role | undefined,
    repo: layer(v.repo)[name] as Role | undefined,
    file: layer(v.file)[name] as Role | undefined,
    local: layer(v.local)[name] as Role | undefined,
    eff: v.effective.roles?.[name],
    from: (v.from?.[`roles.${name}`] ?? 'default') as From,
  }))
}
// A role's patch in a layer: null deletes a key there (a project's over the host's role), r null the role.
export const rolePatch = (name: string, r: { [K in keyof Role]?: Role[K] | null } | null) => ({
  roles: { [name]: r && { agent: 'claude', ...r } },
})
