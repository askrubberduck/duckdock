// The settings layers, pure: how a patch merges, what each layer checks and sets, and the trust rules over them.
import type { z } from 'zod'

import { AGENT_TRAITS } from '../agents.ts'
import { envOver } from '../env-over.ts'
import { sessionOpts } from '../params-schema.ts'
import {
  AGENTS,
  originKey,
  repoKey,
  type DockSettings,
  type EffectiveSettings,
  type HostFactorySettings,
  type HostSettings,
  type Project,
  type ProjectSettings,
  type SettingsSource,
  type SettingsLayer,
  type SettingsView,
  type Trust,
  type TrustMode,
  type Style,
  STYLE_DEFAULT,
  ARTIFACT_COPY,
  ARTIFACT_DIR,
  COMMENT_WAKE,
  permissionsOf,
  planOn,
  type Inherited,
  type InheritedText,
  RUN_MODE_DEFAULT,
  SECRET_REF,
  usesSecret,
} from '../protocol.ts'
import { REPO_ALLOW } from '../rules.ts'
import {
  ENV_ONLY_HOST,
  EXEC_ENV,
  hostSettings,
  isObj,
  parse,
  projectSettings,
  PROVIDER_ENV,
} from '../settings-schema.ts'

export type Obj = Record<PropertyKey, unknown>

// JSON merge patch (RFC 7386): objects merge, null deletes, anything else replaces. Also layers settings: a T patched
// with an object of its own keys is a T. An AgentConfig (a gate's model) is one value: it replaces whole, so
// a layer's agent never runs on a lower layer's model or effort. One inside a wider table (a view, its prompt merging):
// a layer that sets any part of its pick sets all of it.
const ATOMIC = new Set(['model']),
  PICK = ['model', 'effort', 'fast']
export function merge<T extends object>(a: T, b: object): T
export function merge(a: unknown, b: unknown): unknown
export function merge(a: unknown, b: unknown): unknown {
  return mergeAt(a, b, '')
}
// at: b's path from the patch's root ("permissions.rules", "repos.<origin>.permissions.rules")
function mergeAt(a: unknown, b: unknown, at: string): unknown {
  if (!isObj(b)) return b
  const out: Obj = isObj(a) ? { ...a } : {}
  const tasks = at === 'tasks' || (/^repos\..+\.tasks$/.test(at) && !at.endsWith('.factory.kinds.tasks')) // keyed by the human's names: none is a pick's key
  if (!tasks && 'agent' in b && PICK.some((k) => k in b)) for (const k of PICK) delete out[k]
  for (const [k, v] of Object.entries(b)) {
    if (k === '__proto__') continue
    if (v === null) delete out[k]
    // a permission rule is one value too: an edit replaces it, never keeps the old one's tool, why or examples
    else
      out[k] =
        (!tasks && ATOMIC.has(k)) || at === 'permissions.rules' || at.endsWith('.permissions.rules')
          ? v
          : mergeAt(out[k], v, at ? `${at}.${k}` : k)
  }
  return out
}

// The host's [typesafe] table, before 0.10.0: read as [decision.typesafe]. A stored layer once at the start, a 0.9
// client's patch before its merge, so its nulls clear decision.typesafe's keys.
export const typesafeShim = <T>(v: T): T | Obj => {
  if (!isObj(v) || !('typesafe' in v)) return v
  const { typesafe, ...r } = v
  return { ...r, decision: { ...(isObj(r.decision) && r.decision), typesafe } }
}
// A host layer as a 0.9.0 client reads it, before 0.10.0: decision.typesafe's model and url as typesafe too. This
// client ignores it; a patch of it back goes through typesafeShim.
export const typesafeView = <T extends HostSettings>(h: T) => {
  const t = h.decision?.typesafe
  return t?.model || t?.url
    ? { ...h, typesafe: { ...(t.model && { model: t.model }), ...(t.url && { url: t.url }) } }
    : h
}

// An agent's home dir is passed as is to its chats, its sign-in check and its login, none of which expands
// anything: only a literal absolute path works in all three.
// line: takes what is wrong with its factory line (parse), else that throws too.
export const checkHost = (v: unknown, line?: string[]): HostSettings => {
  const s = parse(hostSettings, v, 'host', undefined, line)
  for (const a of AGENTS) {
    for (const [at, x] of [
      ['env', s.env?.[AGENT_TRAITS[a].homeEnv]],
      [`agents.${a}.env`, s.agents?.[a]?.env?.[AGENT_TRAITS[a].homeEnv]],
    ] as const) {
      if (x !== undefined && !/^\/[^$]*$/.test(x))
        throw new Error(`host.${at}.${AGENT_TRAITS[a].homeEnv}: an absolute path, without ~, $VAR or \${secret:…}`)
    }
  }
  return s
}
const FILE_FOREMAN = "project.factory.foreman: only the human's own settings set the foreman"
// at: "project" (repo file, untrusted content) or "local" (written by the user over RPC).
// dropped: collects the project file's unknown keys, removed from v, instead of throwing; line: what is wrong with its
// factory line (parse).
export const checkProject = (
  v: unknown,
  at: 'project' | 'local' = 'project',
  dropped?: string[],
  line?: string[],
): ProjectSettings => {
  const p = parse(projectSettings, v, at, dropped, line)
  for (const k of Object.keys(p.env ?? {})) {
    if (EXEC_ENV.test(k) || (at === 'project' && PROVIDER_ENV.test(k)))
      throw new Error(`${at}.env.${k} ${ENV_ONLY_HOST}`)
  }
  if (at === 'project' && usesSecret(JSON.stringify(p)))
    throw new Error('project file may not reference secrets; set it in local settings')
  if (at === 'project' && p.factory?.foreman) {
    // an agent may edit the file: it never says what the foreman may do
    if (!dropped) throw new Error(FILE_FOREMAN)
    dropped.push(FILE_FOREMAN)
    delete p.factory.foreman
    if (!Object.keys(p.factory).length) delete p.factory // it alone turns no line on
  }
  const rules = p.permissions?.rules ?? {}
  const allows = Object.keys(rules).filter((k) => rules[k]!.decision === 'allow')
  if (at === 'project' && allows.length) {
    // the repo's file is a trust boundary: its allow is dropped and shown as ignored, its ask and deny stay
    const said = allows.map((k) => `project.permissions.rules.${k}: ${REPO_ALLOW}`)
    if (!dropped) throw new Error(said[0])
    dropped.push(...said)
    for (const k of allows) delete rules[k]
  }
  return p
}
export const sessionOptsOf = (o: z.infer<typeof sessionOpts>) => ({
  env: o.env,
  model: o.model,
  effort: o.effort,
  ...(o.fast && { fast: true }),
  ...(o.options && Object.keys(o.options).length && { options: o.options }),
  ...(o.plan !== undefined && { plan: o.plan }),
})
export const checkSessionOpts = (p: unknown) => sessionOptsOf(parse(sessionOpts, p, ''))

// Pure trust rules, shared with the mock client. approved: the hash the user approved, if any.
export const trustState = (
  mode: TrustMode,
  source: SettingsSource,
  hash: string | null | undefined,
  approved: string | undefined,
): Trust['state'] =>
  mode === 'trusted' ? 'trusted' : !hash ? 'none' : !approved ? 'untrusted' : approved === hash ? 'trusted' : 'changed'
export const trustColor = (mode: TrustMode, source: SettingsSource, state: Trust['state']): Project['trustColor'] =>
  mode === 'unsafe' ? 'red' : state === 'trusted' ? 'green' : !source ? 'grey' : 'yellow'

// Each style's rule, before the project's prompt so that one (and the repo's or the human's own) wins.
export const STYLE_TEXT: Record<Style, string> = {
  askrubberduck:
    "duckdock writing rule. Write to the human in the language they write to you, else in the task's language. "
    + 'Follow Simplified Technical English, in that language too: one idea per sentence, sentences of at most 20 words, active voice, '
    + 'the imperative for steps, one term for one thing. No filler, no preamble, no recap, no hedging. '
    + 'Address the human as "you"; in the third person call them "the human" (in Russian «человек»), never the user or the owner. '
    + 'A question states the fact you lack, why it blocks you and the options; nothing more. '
    + "The project's instructions below, the repo's agent files (CLAUDE.md, AGENTS.md) and the human's own instructions take precedence over this rule.",
  none: '',
}

// The app's and the host's factory reach every project, the host's but its wip (the host's shared places, factory-engine.ts
// tick); the line runs where factory.on says so, else where the project's own layers have a [factory]. No factory in the
// result: no line.
const hostFactory = (host: HostSettings) => {
  const { wip: _, ...hf } = host.factory ?? {}
  return hf
}
// The app's and the host's factory merged, the host's over the app's (false stays: it turns a lower model off): the
// line's base (effective), and decide.model (sessions-subagents.ts taskOf).
export const hostLayersFactory = (app: DockSettings = {}, host: HostSettings) =>
  merge<HostFactorySettings>(app.factory ?? {}, hostFactory(host))
// The repo layer of a project with this origin (Project.origin): the app's for its repository (repoKey).
export const repoLayer = (app: DockSettings, origin: string | null): ProjectSettings | undefined => {
  const k = repoKey(origin)
  return k ? app.repos?.[k] : undefined
}
// Whether a copy gets its repository's layer: trusted, or opted in (settings.useRepo); never an unsafe one. hostd's and
// the mock's.
export const repoApplies = (mode: TrustMode, state: Trust['state'], optedIn: boolean) =>
  mode !== 'unsafe' && (state === 'trusted' || optedIn)
// { was, now } when a copy's origin names another repository than the one the human approved it for (approvedOf):
// SettingsView.originChanged, hostd's and the mock's.
// No approved one (the copy never had an origin): nothing to hold.
export const originMoved = (was: string | null, now: string | null) => {
  const k = (o: string | null) => (o && originKey(o)) || null
  return !was || k(was) === k(now) ? null : { was, now }
}
// The repo layer's or the shared (dock.env) env as a host runs it: an entry naming a secret has() lacks is left out, so its chats still start;
// missing: those secrets (SettingsView.repoMissing, sharedMissing), hostd's and the mock's.
export const repoEnv = (env: Record<string, string> = {}, has: (secret: string) => boolean) => {
  const missing = new Set<string>()
  const kept = Object.entries(env).filter(([, v]) => {
    const lack = [...v.matchAll(SECRET_REF)].map((x) => x[1]!).filter((n) => !n || !has(n))
    for (const n of lack) if (n) missing.add(n) // an empty ${secret:} names none: its variable alone goes
    return !lack.length
  })
  return { env: Object.fromEntries(kept), missing: [...missing].sort() }
}
// A project's Factory tab writes these into a copy's local layer: alone they turn no line on.
const TAB_KEYS = ['maxUsd', 'weekUsd', 'foreman']
// Layers in order: default < app < host < repo < project (the gated file) < local. The repo layer applies to a trusted
// copy only (createSettings layers); it turns the line on only by its factory.on, a project's own [factory] does by
// being there.
export const effective = (
  host: HostSettings,
  project?: ProjectSettings | null,
  local?: ProjectSettings,
  app: DockSettings = {},
  repo?: ProjectSettings,
): EffectiveSettings & { pushUpstream: boolean } => {
  const { factory: _, spawn: _s, sandbox: _b, ...h } = host // sandbox: the project's own is another table
  // the app's mcp: the host's servers (createSettings mcp); its agents: hostd's alone (channelOf)
  const { factory: _f, mcp: _m, repos: _r, spawn: _a, agents: _g, ...a } = app
  const {
    factory: own,
    spawn: _o,
    ...e
  } = [repo, project, local].reduce<EffectiveSettings & { pushUpstream: boolean }>(
    (x, l) => merge(x, l ?? {}),
    merge<EffectiveSettings & { pushUpstream: boolean }>({ branchPrefix: 'duckdock/', pushUpstream: true, ...a }, h),
  )
  const { decide: _d, ...base } = hostLayersFactory(app, host)
  const f = merge(base, own ?? {})
  // every layer's rules hold together (deny wins, rules.ts): keyed by layer, so no layer's rule of a name replaces another's,
  // but a host's every host's (permissionsOf)
  const { common, own: hostOwn } = permissionsOf(app, host)
  const rules = Object.fromEntries(
    (
      [
        ['app', common],
        ['host', hostOwn],
        ['repo', repo?.permissions?.rules],
        ['file', project?.permissions?.rules],
        ['local', local?.permissions?.rules],
      ] as const
    ).flatMap(([at, rs]) => Object.entries(rs ?? {}).map(([k, r]) => [`${at}/${k}`, r])),
  )
  if (Object.keys(rules).length) e.permissions = { ...e.permissions, rules }
  const localLine = Object.keys(local?.factory ?? {}).some((k) => !TAB_KEYS.includes(k))
  return (f.on ?? (!!project?.factory || localLine)) ? { ...e, factory: f } : e
}

// SettingsView.under, hostd's and the mock's; effective's layers.
export const underOf = (
  host: HostSettings,
  project: ProjectSettings | null | undefined,
  app: DockSettings,
  repo: ProjectSettings | undefined,
): NonNullable<SettingsView['under']> => {
  const of = (e: ReturnType<typeof effective>): Inherited & InheritedText => ({
    autoArchiveOnMerge: e.autoArchiveOnMerge ?? false,
    deleteBranchOnArchive: e.deleteBranchOnArchive ?? false,
    pushUpstream: e.pushUpstream,
    plan: planOn(e.plan),
    style: e.style ?? STYLE_DEFAULT,
    subchats: e.subchats ?? false,
    feed: e.feed !== false,
    artifactCopy: e.artifactCopy ?? ARTIFACT_COPY,
    commentWake: e.commentWake ?? COMMENT_WAKE,
    branchPrefix: e.branchPrefix,
    baseBranch: e.baseBranch,
    artifactDir: e.artifactDir ?? ARTIFACT_DIR,
    files: e.files,
    layout: e.layout,
    scripts: {
      setup: e.scripts?.setup,
      teardown: e.scripts?.teardown,
      runMode: e.scripts?.runMode ?? RUN_MODE_DEFAULT,
    },
    sandbox: e.sandbox,
  })
  return { repo: of(effective(host, null, undefined, app)), local: of(effective(host, project, undefined, app, repo)) }
}

// SettingsView.file: the file's factory, permissions and tasks, none when it has none of them; its scripts with
// them, which its factory names.
export const fileLayer = (s: ProjectSettings | null | undefined) =>
  s?.factory || s?.permissions || s?.tasks
    ? {
        ...(s.factory && { factory: s.factory }),
        ...(s.permissions && { permissions: s.permissions }),
        ...(s.tasks && { tasks: s.tasks }),
        ...(s.scripts && { scripts: s.scripts }),
      }
    : undefined

// SettingsView.from: the layers in effective's order, each path's last setter wins.
const SOURCED = [
  'factory',
  'branchPrefix',
  'autoArchiveOnMerge',
  'baseBranch',
  'deleteBranchOnArchive',
  'pushUpstream',
  'env',
  'scripts',
  'sandbox',
  'files',
  'prompt',
  'plan',
  'style',
  'layout',
  'subchats',
  'feed',
  'artifactCopy',
  'artifactDir',
  'commentWake',
] as const
type Sourced = Pick<ProjectSettings, (typeof SOURCED)[number]>
export const layersFrom = (
  host: HostSettings,
  project?: ProjectSettings | null,
  local?: ProjectSettings,
  app: DockSettings = {},
  repo?: ProjectSettings,
) => {
  const from: Record<string, SettingsLayer> = {}
  const walk = (v: unknown, at: string, l: SettingsLayer) => {
    if (v === undefined) return
    from[at] = l
    if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`, l)
  }
  const layers: [SettingsLayer, Sourced | null | undefined][] = [
    ['app', app],
    ['host', { ...host, factory: hostFactory(host), sandbox: undefined }],
    ['repo', repo],
    ['file', project],
    ['local', local],
  ]
  for (const [l, s] of layers) for (const k of SOURCED) walk(s?.[k], k, l)
  delete from.factory
  return from
}

// By server, the secrets its env over base (what mcpEnv puts it over) names (${secret:…}) that has() lacks:
// SettingsView.mcpMissing, hostd's and the mock's.
export const mcpMissing = (
  servers: NonNullable<HostSettings['mcp']>,
  has: (secret: string) => boolean,
  base: Record<string, string> = {},
) => {
  const missing: Record<string, string[]> = {}
  for (const [name, d] of Object.entries(servers)) {
    const names = new Set(
      Object.values(envOver({ shared: base, own: d.env })).flatMap((v) =>
        [...v.matchAll(SECRET_REF)].map((x) => x[1]!),
      ),
    )
    const lack = [...names].filter((n) => !has(n))
    if (lack.length) missing[name] = lack
  }
  return missing
}
