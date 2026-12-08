import { t, type MsgKey } from '../i18n/index.ts'
// The factory settings screen's keys, for the app and the TUI: a key here is a row on both. Values and their layer come
// from settings.get (SettingsView.host, local, file, from); nothing here merges the layers again.
import {
  type AgentConfig,
  FACTORY_CLASS,
  FACTORY_AUTO_FROM,
  FACTORY_CLASSES,
  FACTORY_DEFAULTS,
  FACTORY_KINDS,
  FACTORY_PROTECTED,
  FACTORY_PROTECTED_CLASS,
  FACTORY_WATCH,
  type GateConfig,
  type HostSettings,
  type ProjectId,
  type ProjectSettings,
  type LineModel,
  type LineTask,
  lineModels,
  type FactorySettings,
  type SettingsLayer,
  type SettingsView,
  at,
  isKind,
  keyPatch,
  patchAt,
  TABLE_KEY,
} from '../protocol.ts'
import { configLabel } from './models.ts'
import { tasksUnder } from './tasks.ts'
import type { Client } from './types.ts'

type Tail<K> = K extends `factorySettings.key.${infer L}` ? L : never
export type FacGroup = 'line' | 'classes' | 'queue' | 'merge' | 'decide' | 'watch'
// gate: a GateConfig, false off;
// list: strings, one text (listText).
type FacKind = 'bool' | 'int' | 'usd' | 'pick' | 'text' | 'list' | 'gate'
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

// Writes a key's edit (null: reset). A table key's in a copy's local layer goes to hostd as an edit: hostd judges it by
// the settings as they are when it writes (protocol.ts keyMoved; seen: the human saw resetStops' warning) and refuses
// one that moved (kind stale). Then the view is read again (reload) and the error says so. Any other through put, its
// patch from v, the page's view: a repo or app layer is the client's own dock.json.
export function writeKey(
  call: Client['call'],
  to: { host: string; project?: ProjectId; k: FacKey; layer: Layer; x: unknown; seen: boolean },
  v: Pick<View, 'app' | 'host' | 'repo' | 'local'>,
  put: (patch: unknown) => Promise<unknown>,
  reload: () => Promise<unknown>,
): Promise<unknown> {
  const { host, project, k, layer, x, seen } = to
  if (!project || !TABLE_KEY.test(k.path)) return put(patchAt(k.path, x))
  // repo and app: the client's dock.json. host: a table key is project scope, never edited there with a project.
  if (layer !== 'local') return put(keyPatch(v, k.path, layer, x))
  return call(host, 'settings.setLocal', { project, edit: { path: k.path, x, seen } }).then(
    reload,
    async (e: unknown) => {
      if (!isKind(e, 'stale')) throw e
      await reload()
      throw new Error(t('factorySettings.changed'))
    },
  )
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
// A row value as an agent or gate config; null: none (off).
export const asConfig = (x: unknown) => (x && typeof x === 'object' ? (x as AgentConfig) : null)
// An agent or gate key set in a layer, whole (settings-layers.ts merge: a config replaces); null unsets it there. A gate's
// off: null in the bottom layer (app: nothing under it), else false, so a lower layer's gate stays off (↺ writes null itself).
export const configPatch = (k: FacKey, bottom: boolean, c: AgentConfig | GateConfig | null) =>
  patchAt(k.path, c ?? (k.kind === 'gate' && !bottom ? false : null))
// A row's value as words: a config's (configLabel), else shown's.
export const valueText = (k: FacKey, x: unknown, typesafe?: string) =>
  k.kind === 'gate' ? configLabel(x as AgentConfig | false | undefined, typesafe) : shown(x)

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

// The line's own models of a task (FactorySettings.tasks): one list per layer, a later one replaces an earlier one's
// whole; none set: the matrix row's (lineModels). under: the list under the project's file and local layers (the repo's
// own, else the host's, the app's, the row's), applied or not. layer: the one edited, whose row and the ones under it
// count (project: the effective row). row: whether a row has models.
export function poolOf(
  v: Pick<SettingsView, 'app' | 'host' | 'repo' | 'local' | 'file' | 'from'> & {
    effective?: Pick<SettingsView['effective'], 'tasks'>
  },
  k: LineTask,
  layer: 'app' | 'host' | 'repo' | 'project' = 'project',
) {
  const of = (f: FactorySettings | undefined) => (f?.tasks?.[k]?.length ? f.tasks[k] : undefined)
  const app = of(v.app?.factory),
    host = of(v.host.factory),
    repo = of(v.repo?.factory),
    file = of(v.file?.factory),
    local = of(v.local?.factory)
  const tasks =
    layer === 'project'
      ? v.effective?.tasks
      : tasksUnder([
          v.app?.tasks,
          layer === 'app' ? undefined : v.host.tasks,
          layer === 'repo' ? v.repo?.tasks : undefined,
        ])
  const row = !!tasks?.[k]?.models?.length,
    def = lineModels({ tasks }, k)
  const from: From = v.from?.[`factory.tasks.${k}`] ?? 'default'
  const list: LineModel[] = (from === 'default' ? undefined : { app, host, repo, file, local }[from]) ?? def
  const under = repo ?? host ?? app ?? def
  return { app, host, repo, file, local, list, from, under, def, row }
}
export const poolPatch = (k: LineTask, list: LineModel[] | null) => ({
  factory: { tasks: { [k]: list?.length ? list : null } },
})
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
