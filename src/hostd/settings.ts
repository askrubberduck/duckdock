// Settings layers, secrets and the bits of workspace setup they drive. See protocol.ts for the layers.
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

import type { z } from 'zod'

import { AGENT_TRAITS } from '../agents.ts'
import { envOver } from '../env-over.ts'
import { SECRET_NAME, vaultSecrets } from '../kit-schema.ts'
import { sessionOpts } from '../params-schema.ts'
import {
  AGENTS,
  agentOn,
  spawnBounds,
  taskRows,
  HostError,
  keyMoved,
  keyPatch,
  layoutOf,
  originKey,
  repoKey,
  TRACKER_SECRETS,
  type AgentKind,
  type DockSettings,
  type EffectiveSettings,
  type FactorySettings,
  type HostSettings,
  type KitRef,
  type Notifications,
  type Params,
  type Project,
  type ProjectSettings,
  type Result,
  type SettingsSource,
  type SettingsLayer,
  type SettingsView,
  type Trust,
  type TrustMode,
  type Style,
  type ProjectId,
  DEFAULT_REMOTE,
  RETENTION_DAYS,
  STYLE_DEFAULT,
  ARTIFACT_COPY,
  ARTIFACT_DIR,
  COMMENT_WAKE,
  permissionsOf,
  planOn,
  type Inherited,
  type InheritedText,
  RUN_MODE_DEFAULT,
} from '../protocol.ts'
import { REPO_ALLOW } from '../rules.ts'
import {
  BRANCH_PREFIX,
  BRANCH_PREFIX_RULE,
  ENV_ONLY_HOST,
  EXEC_ENV,
  hostSettings,
  isObj,
  parse,
  projectSettings,
  PROVIDER_ENV,
  syncedTrackers,
  unknownKey,
} from '../settings-schema.ts'
import type { Trackers } from '../tickets.ts'
import type { Db, ProjectRow } from './db.ts'
import { withLockSync } from './flock.ts'
import { cleanOrigin } from './git.ts'
import { runFile, which } from './proc.ts'
import { redact, redactStored, secretLines } from './redact.ts'

const SECRET_REF = /\$\{secret:([^}]*)\}/g
export const usesSecret = (v: string) => v.includes('${secret:')
const MAX_PROJECT_FILE = 256 << 10
const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')

type Obj = Record<PropertyKey, unknown>
export const inside = (root: string, p: string) => p === root || p.startsWith(root + sep)

// JSON merge patch (RFC 7386): objects merge, null deletes, anything else replaces. Also layers settings: a T patched
// with an object of its own keys is a T. An AgentConfig (builder, a gate's model) is one value: it replaces whole, so
// a layer's agent never runs on a lower layer's model or effort. One inside a wider table (a role, its brief merging):
// a layer that sets any part of its pick sets all of it.
const ATOMIC = new Set(['builder', 'model']),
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
  const tasks = at === 'tasks' || (/^repos\..+\.tasks$/.test(at) && !/\.(roles|factory\.kinds)\.tasks$/.test(at)) // keyed by the human's names: none is a pick's key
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

// An agent's home dir is passed as is to its chats, its sign-in check and its login, none of which expands
// anything: only a literal absolute path works in all three.
export const checkHost = (v: unknown): HostSettings => {
  const s = parse(hostSettings, v, 'host')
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
// at: "project" (repo file, untrusted content) or "local" (written by the user over RPC).
// dropped: collects the project file's unknown keys, removed from v, instead of throwing.
export const checkProject = (v: unknown, at: 'project' | 'local' = 'project', dropped?: string[]): ProjectSettings => {
  const p = parse(projectSettings, v, at, dropped)
  for (const k of Object.keys(p.env ?? {})) {
    if (EXEC_ENV.test(k) || (at === 'project' && PROVIDER_ENV.test(k)))
      throw new Error(`${at}.env.${k} ${ENV_ONLY_HOST}`)
  }
  if (at === 'project' && usesSecret(JSON.stringify(p)))
    throw new Error('project file may not reference secrets; set it in local settings')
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
export const checkSessionOpts = (p: unknown) => {
  const o = parse(sessionOpts, p, '')
  return {
    env: o.env,
    model: o.model,
    effort: o.effort,
    ...(o.fast && { fast: true }),
    ...(o.options && Object.keys(o.options).length && { options: o.options }),
    ...(o.plan !== undefined && { plan: o.plan }),
  }
}

// Drops undefined values and empty tables.
const prune = (o: Obj): Obj =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(isObj(v) && !Object.keys(v).length)))

const toml = (text: string): Obj => {
  const t = Bun.TOML.parse(text)
  return isObj(t) ? t : {} // always a table
}
// [scripts.setup] / [scripts.teardown] with a command, like a run script; the older `setup = "..."` too.
function duckdockFile(text: string): Obj {
  const t = toml(text)
  const s = t.scripts
  if (isObj(s))
    for (const k of ['setup', 'teardown']) {
      const v = s[k]
      if (isObj(v) && Object.keys(v).every((x) => x === 'command')) s[k] = v.command
    }
  return t
}

// Conductor: only scripts, env, file globs, branch prefix and the general prompt carry over.
const runs = (r: unknown) =>
  typeof r === 'string'
    ? { run: { command: r } }
    : isObj(r)
      ? Object.fromEntries(
          Object.entries(r).map(([k, v]) => [
            k,
            isObj(v) ? prune({ command: v.command, cwd: v.cwd, default: v.default }) : { command: v },
          ]),
        )
      : undefined
function conductorToml(text: string) {
  const t = toml(text)
  const s: Obj = isObj(t.scripts) ? t.scripts : {}
  const { local, ...flat }: Obj = isObj(t.environment_variables) ? t.environment_variables : {}
  return prune({
    scripts: prune({ setup: s.setup, teardown: s.archive, runMode: s.run_mode ?? t.run_mode, run: runs(s.run) }),
    env: { ...flat, ...(isObj(local) ? local : {}) },
    files: t.file_include_globs,
    branchPrefix: isObj(t.git) ? t.git.branch_prefix : undefined,
    prompt: isObj(t.prompts) ? t.prompts.general : undefined,
  })
}
function conductorJson(text: string) {
  const j: unknown = JSON.parse(text)
  const s: Obj = isObj(j) && isObj(j.scripts) ? j.scripts : {}
  return prune({
    scripts: prune({ setup: s.setup, teardown: s.archive, run: typeof s.run === 'string' ? runs(s.run) : undefined }),
  })
}

const PROJECT_FILES = [
  ['.duckdock/settings.toml', 'duckdock', duckdockFile],
  ['.conductor/settings.toml', 'conductor', conductorToml],
  ['conductor.json', 'conductor.json', conductorJson],
] as const

// parsed: the file as parsed, before validation (settings is null when that fails, error says why).
type ProjectFile = {
  settings: ProjectSettings | null
  parsed?: Obj
  source: SettingsSource
  error?: string
  warning?: string
  text?: string
  hash?: string
}

// Repo content, so a link, FIFO, device or huge file must neither hang hostd nor read anything
// outside the project. null: absent.
function readBounded(dir: string, rel: string): Buffer | null {
  const path = join(dir, rel)
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw new Error(code === 'ELOOP' ? 'is a symlink' : (e as Error).message)
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw new Error('is not a regular file')
    if (st.size > MAX_PROJECT_FILE) throw new Error(`is larger than ${MAX_PROJECT_FILE >> 10} KiB`)
    const real = realpathSync(path)
    const rst = statSync(real) // a parent swapped for a link resolves elsewhere
    if (!inside(realpathSync(dir), real) || rst.dev !== st.dev || rst.ino !== st.ino)
      throw new Error('resolves outside the project')
    const buf = Buffer.alloc(MAX_PROJECT_FILE + 1)
    let n = 0
    for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, null)) > 0;) n += r
    if (n > MAX_PROJECT_FILE) throw new Error(`is larger than ${MAX_PROJECT_FILE >> 10} KiB`)
    return buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

// First file found wins; a broken one is reported, not skipped. hash identifies the exact content
// (and which file it came from) for trust. Never throws: an untrusted file must not break the project.
export function readProjectFile(dir: string): ProjectFile {
  for (const [rel, source, parse] of PROJECT_FILES) {
    let raw: Buffer | null
    try {
      raw = readBounded(dir, rel)
    } catch (e) {
      return { settings: null, source, error: `${rel}: ${(e as Error).message}` }
    }
    if (!raw) continue
    const text = raw.toString('utf8')
    const hash = createHash('sha256').update(`${source}\0`).update(raw).digest('hex')
    let parsed: Obj
    try {
      parsed = parse(text)
    } catch (e) {
      return { settings: null, source, error: `${rel}: ${(e as Error).message}`, text, hash }
    }
    try {
      const dropped: string[] = []
      const settings = checkProject(structuredClone(parsed), 'project', dropped) // a copy: parsed stays as read
      return {
        settings,
        parsed,
        source,
        text,
        hash,
        ...(dropped.length && { warning: `ignored ${dropped.join('; ')}` }),
      }
    } catch (e) {
      return { settings: null, parsed, source, error: `${rel}: ${(e as Error).message}`, text, hash }
    }
  }
  return { settings: null, source: null }
}

// readProjectFile's choice without its read: the project folder's lstat, then each candidate's (and its folder's) up to
// the first there, the one it reads. The same key: the same file, link rule and all, so its read still holds.
function fileKey(dir: string) {
  const at = (p: string) => {
    try {
      const s = lstatSync(p, { bigint: true })
      return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.mode}`
    } catch (e) {
      return (e as NodeJS.ErrnoException).code ?? 'error'
    }
  }
  const parts = [at(dir)]
  for (const [rel] of PROJECT_FILES) {
    const k = at(join(dir, rel))
    parts.push(rel.includes('/') ? `${at(join(dir, dirname(rel)))}/${k}` : k)
    if (k !== 'ENOENT' && k !== 'ENOTDIR') break // readBounded's null: the next candidate
  }
  return parts.join(',')
}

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

// The app's and the host's factory reach every project, the host's but its wip (the host's shared places, factory-line.ts
// tick); the line runs where factory.on says so, else where the project's own layers have a [factory]. No factory in the
// result: no line.
const hostFactory = (host: HostSettings) => {
  const { wip: _, ...hf } = host.factory ?? {}
  return hf
}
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
  const { factory: _, spawn: _s, ...h } = host
  const { factory: appFactory, mcp: _m, repos: _r, spawn: _a, ...a } = app // the app's mcp: the host's servers (createSettings mcp)
  const {
    factory: own,
    spawn: _o,
    ...e
  } = [repo, project, local].reduce<EffectiveSettings & { pushUpstream: boolean }>(
    (x, l) => merge(x, l ?? {}),
    merge<EffectiveSettings & { pushUpstream: boolean }>({ branchPrefix: 'duckdock/', pushUpstream: true, ...a }, h),
  )
  const f = merge(merge<FactorySettings>(appFactory ?? {}, hostFactory(host)), own ?? {})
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
  return (f.on ?? !!(project?.factory || local?.factory)) ? { ...e, factory: f } : e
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
  })
  return { repo: of(effective(host, null, undefined, app)), local: of(effective(host, project, undefined, app, repo)) }
}

// SettingsView.file: the file's factory, roles, permissions and tasks, none when it has none of them.
export const fileLayer = (s: ProjectSettings | null | undefined) =>
  s?.factory || s?.roles || s?.permissions || s?.tasks
    ? {
        ...(s.factory && { factory: s.factory }),
        ...(s.roles && { roles: s.roles }),
        ...(s.permissions && { permissions: s.permissions }),
        ...(s.tasks && { tasks: s.tasks }),
      }
    : undefined

// SettingsView.from: the layers in effective's order, each path's last setter wins.
const SOURCED = [
  'factory',
  'roles',
  'branchPrefix',
  'autoArchiveOnMerge',
  'baseBranch',
  'deleteBranchOnArchive',
  'pushUpstream',
  'env',
  'scripts',
  'files',
  'prompt',
  'plan',
  'style',
  'layout',
  'subchats',
  'views',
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
    ['host', { ...host, factory: hostFactory(host) }],
    ['repo', repo],
    ['file', project],
    ['local', local],
  ]
  for (const [l, s] of layers) for (const k of SOURCED) walk(s?.[k], k, l)
  delete from.factory
  delete from.roles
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

// What redaction takes from a secrets.json that fails its read, for redaction's own rules (secretLines) to match:
// every whole JSON string in it, keys too, each decoded alone (its raw text when that fails); and, for a damaged tail
// no whole string covers, every fragment between JSON's marks and white space of 8 characters or more but for the
// schema's own words. It over-redacts only while the file is broken, which hostd says loudly.
const SCHEMA_WORDS = new Set(['value', 'updatedAt', 'from', 'vault', 'true', 'false', 'null'])
const strays = (text: string): string[] => {
  const whole = [...text.matchAll(/"((?:[^"\\]|\\.)*)"/gs)].map((m) => {
    try {
      return JSON.parse(m[0]) as string
    } catch {
      return m[1]!
    }
  })
  const bits = text.split(/[\s{}[\]",:\\]+/).filter((x) => x.length >= 8 && !SCHEMA_WORDS.has(x))
  return [...new Set([...whole, ...bits])]
}

// A secrets file, 0600: {NAME: {value, updatedAt}}. Values only ever leave through secretLayers' resolve(), and the vault's
// through vault.get. An older build's row from the vault is no secret of it: the source sends it to the shared layer;
// its value is redacted while the file holds it. One store a file in a hostd; a write's whole read-modify-write holds
// its lock (serve's push writes the host's file too).
export function secretStore(home: string, file = 'secrets.json') {
  const path = join(home, file)
  type Data = z.infer<typeof vaultSecrets>
  const unreadable = () => new Error(`${path} is unreadable; fix its permissions`)
  // The file's text; null: not there.
  const textOf = (): string | null => {
    let mode: number
    try {
      mode = statSync(path).mode
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw unreadable()
    }
    if (mode & 0o077) {
      console.warn(`duckdock hostd: ${path} was readable by group/others; setting it to 0600`)
      chmodSync(path, 0o600)
    }
    try {
      return readFileSync(path, 'utf8')
    } catch {
      throw unreadable()
    }
  }
  const strict = (text: string | null): Data => {
    if (text === null) return {}
    let j: unknown
    try {
      j = JSON.parse(text)
    } catch {
      throw new Error(`${path} is not valid JSON; fix or remove it`) // never the parser's message: it quotes the content
    }
    try {
      return parse(vaultSecrets, j, path)
    } catch {
      throw new Error(`${path} is invalid: an entry fails the schema`) // never the schema's message: it quotes a key
    }
  }
  const held = (d: Data): Data => Object.fromEntries(Object.entries(d).filter(([, x]) => x.from !== 'vault'))
  const read = () => held(strict(textOf()))
  const write = (d: Data) => {
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`
    const fd = openSync(tmp, 'wx', 0o600) // created 0600, never wider
    try {
      try {
        writeFileSync(fd, JSON.stringify(d))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, path)
    } catch (e) {
      rmSync(tmp, { force: true })
      throw e
    } // the secrets never left beside it
  }
  // fn's result written over the file it read, under the lock; undefined: nothing to write.
  const change = (fn: (d: Data) => Data | undefined) =>
    withLockSync(`${path}.lock`, 5000, `${path} is held by another write; try again`, () => {
      const d = fn(read())
      if (d) write(d)
    })
  // good: the last valid read's values, what resolve takes. failed: the file's read error since then; stray: what else
  // it holds (then every string in it), redacted beside good. A failed read is tried again once a
  // second while the file's stat holds, at once when it moves.
  let at = '-',
    good: Record<string, string> = {},
    stray: string[] = [],
    failed: string | undefined,
    failedAt = 0
  const load = () => {
    let key = ''
    try {
      const st = statSync(path) // ctime and mode: a chmod moves them alone
      key = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}:${st.mode}`
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') key = 'unreadable'
    }
    if (key === at && (!failed || Date.now() - failedAt < 1000)) return
    at = key
    let text: string | null = null
    try {
      text = textOf()
      const d = strict(text)
      good = Object.fromEntries(Object.entries(held(d)).map(([n, x]) => [n, x.value]))
      stray = Object.values(d).flatMap((x) => (x.from === 'vault' ? [x.value] : []))
      failed = undefined
    } catch (e) {
      failed = (e as Error).message
      failedAt = Date.now()
      stray = text === null ? [] : strays(text)
    }
  }
  // The values, or kind settings naming the file while it does not read: nothing resolves from a last good read.
  const current = () => {
    load()
    if (failed) throw new HostError('settings', failed)
    return good
  }
  const name = (n: unknown) => {
    if (typeof n !== 'string' || !SECRET_NAME.test(n)) throw new Error(`secret name must match ${SECRET_NAME.source}`)
    return n
  }
  return {
    set(p: Params<'secret.set'>) {
      const n = name(p.name)
      change((d) => ({ ...d, [n]: { value: p.value, updatedAt: Date.now() } }))
      return {}
    },
    delete(p: Params<'secret.delete'>) {
      const n = name(p.name)
      change(({ [n]: _, ...rest }) => rest)
      return {}
    },
    // All of it, in one write; null: that one as it is. The names that changed; none: nothing written.
    replace(values: Record<string, string | null>): string[] {
      let moved: string[] = []
      change((d) => {
        const next: Data = {}
        for (const [n, value] of Object.entries(values)) {
          const had = d[name(n)]
          if (value === null ? had : had?.value === value) next[n] = had!
          else if (value !== null) next[n] = { value, updatedAt: Date.now() }
        }
        moved = [...new Set([...Object.keys(d), ...Object.keys(next)])].filter((n) => d[n]?.value !== next[n]?.value)
        return moved.length ? next : undefined
      })
      return moved
    },
    // The file itself gone, whatever it holds. The names it held.
    wipe(): string[] {
      const had = Object.keys(this.values())
      withLockSync(`${path}.lock`, 5000, `${path} is held by another write; try again`, () =>
        rmSync(path, { force: true }),
      )
      return had
    },
    list: () => Object.entries(read()).map(([name, s]) => ({ name, updatedAt: s.updatedAt })),
    // Each secret's sha256, by name.
    hashes: () => Object.fromEntries(Object.entries(read()).map(([n, x]) => [n, sha256Hex(x.value)])),
    // Every stored value by name, for redaction: an agent can read secrets.json (or any other chat's env) as well
    // as its own. Re-read when the file changes; the last good values while it does not read (error says why).
    values(): Record<string, string> {
      load()
      return good
    },
    // What the file holds beside values(): all of it while it does not read, an older build's vault rows. Redacted
    // under a marker.
    strays(): [string, string][] {
      load()
      return stray.map((v) => ['?', v]) // ${secret:?}: a marker that names no secret
    },
    // The file's read error, naming the file; undefined: it reads, or is not there.
    error() {
      load()
      return failed
    },
    current,
    // One value, or kind settings while the file does not read: never a last good one in its place.
    value: (n: string): string | undefined => current()[n],
  }
}

// The shared secrets' file, beside the host's own secrets.json.
export const SHARED_SECRETS = 'secrets-shared.json'
// A host's secrets: its own over the shared ones its vault's source sends (vault.secrets). The own value of a name
// wins; redaction takes both. A file of either that does not read fails every resolve.
export function secretLayers(home: string) {
  const own = secretStore(home),
    shared = secretStore(home, SHARED_SECRETS)
  let at: [object, object] = [{}, {}],
    merged: Record<string, string> = {}
  // One object till a layer moves: settings' snapshots compare it.
  const values = () => {
    const now: [object, object] = [own.values(), shared.values()]
    if (now[0] !== at[0] || now[1] !== at[1]) ((at = now), (merged = { ...shared.values(), ...own.values() }))
    return merged
  }
  const current = () => ({ ...shared.current(), ...own.current() })
  return {
    set: own.set,
    // A shared one alone: its copy goes only while the source does not answer (sourceDown); it sends it again later.
    delete(p: Params<'secret.delete'>, sourceDown = false) {
      const has = (s: typeof own) => Object.hasOwn(s.values(), p.name)
      if (has(own) || !has(shared)) return own.delete(p)
      if (!sourceDown) throw new Error(`${p.name} is the vault's: delete it there`)
      shared.replace(Object.fromEntries(Object.keys(shared.values()).flatMap((n) => (n === p.name ? [] : [[n, null]]))))
      return {}
    },
    share: shared.replace,
    unshare: () => shared.wipe(),
    hashes: shared.hashes,
    isOwn: (n: string) => Object.hasOwn(own.values(), n),
    list: (): Result<'secret.list'> => {
      const mine = own.list(),
        both = shared.values()
      return [
        ...mine.map((m) => (Object.hasOwn(both, m.name) ? { ...m, over: true as const } : m)),
        ...shared
          .list()
          .filter((s) => !mine.some((m) => m.name === s.name))
          .map((s) => ({ ...s, from: 'vault' as const })),
      ]
    },
    values,
    current,
    value: (n: string): string | undefined => current()[n],
    // Every value of either layer, for redaction and a key scan: never one name's alone.
    layers: () => [own.values(), shared.values()],
    strays: () => [...own.strays(), ...shared.strays()],
    error: () => [own.error(), shared.error()].filter(Boolean).join('; ') || undefined,
    // Replaces ${secret:NAME}; a missing one is an error naming it, never the value. used: the
    // values substituted, by name, for redacting them from agent output. Kind settings while a file does not read.
    resolve(e: Record<string, string>, used: Record<string, string> = {}) {
      const d = current()
      return Object.fromEntries(
        Object.entries(e).map(([k, v]) => [
          k,
          v.replace(SECRET_REF, (_, n: string) => {
            if (!Object.hasOwn(d, n)) throw new Error(`missing secret ${n} (used by env ${k}); add it with secret.set`)
            return (used[n] = d[n]!)
          }),
        ]),
      )
    },
  }
}

// A notification to every client. clients: for them only, not hostd's own listeners (the factory's onSession reads a
// session's as its status changing): a row whose derived fields alone moved (Session.replySeq, activeAt, said).
export type Broadcast = <M extends keyof Notifications>(m: M, p: Notifications[M], clients?: boolean) => void

export function createSettings(db: Db, home: string, broadcast: Broadcast) {
  const secrets = secretLayers(home)
  // A stored layer from an older build: keys the schema no longer accepts are dropped, or every write would refuse the
  // layer for a key the patch never touched. checkHost's and checkProject's rules past the schema are not swept. Writes
  // stay strict. gone: an invalid value that went, by scope, till the next start (settings.get's warning); a retired key
  // goes silently.
  const gone = new Map<string, string>()
  for (const [scope, schema, at] of [
    ['host', hostSettings, 'host'],
    ...db.projects().map((p) => [`local:${p.id}`, projectSettings, 'local'] as const),
  ] as const) {
    const v = db.settings(scope),
      dropped: string[] = []
    parse(schema, v, at, dropped)
    if (!dropped.length) continue
    db.setSettings(scope, v)
    const said = dropped.filter((d) => !unknownKey(d))
    if (!said.length) continue
    gone.set(scope, `dropped from saved settings: ${said.join('; ')}`)
    console.warn(`duckdock hostd: ${gone.get(scope)}`)
  }
  // A settings write's, once a pass, after it: sessions-turns.ts sets it, to judge the running agents' env again.
  const writes = { after: () => {} }
  let after = false
  const wrote = () => {
    if (!after) ((after = true), queueMicrotask(() => ((after = false), writes.after())))
  }
  const put = (...a: Parameters<Db['setSettings']>) => (db.setSettings(...a), wrote())
  const drop = (...a: Parameters<Db['deleteSettings']>) => (db.deleteSettings(...a), wrote())
  const host = () => db.settings('host'),
    app = () => db.settings('dock')
  const project = (id: ProjectId) => {
    const p = db.project(id)
    if (!p) throw new Error(`no project ${id}`)
    return p
  }
  const modeOf = (projectId: string): TrustMode => db.settings(`mode:${projectId}`).mode ?? 'ask'
  // The git remote the copy works with (project.setRemote): its URL is the copy's origin.
  const remoteOf = (projectId: string) => db.gitRemote(projectId)
  const trustOf = (projectId: string, file: ProjectFile, mode = modeOf(projectId)): Trust => ({
    state: trustState(mode, file.source, file.hash, db.settings(`trust:${projectId}`).hash),
    hash: file.hash ?? null,
    source: file.source,
  })
  // Last trustColor, views and origin each project was shown with; any re-read that changes them notifies every client.
  const colors = new Map<string, string>()
  const feedOff = new Set<ProjectId>() // projects whose feed observe last saw off
  // By project (the app groups projects across hosts by it): its git config, found once, and the origin read when that
  // config last changed (a set-url renames a new one in), so each call costs a stat. A change shows when something next
  // calls view() (settings.get, the relay's and trackers' approvedOrigin); none is polled. Not watched: a config that
  // include or includeIf pulls in, config.worktree, and an insteadOf that rewrites the URL: such a change shows after a
  // restart. config null: no repository.
  const origins = new Map<string, { config: string | null; key: string; origin: string | null }>()
  const gitOut = (cwd: string, args: string[]) => {
    try {
      return Bun.spawnSync(['git', ...args], { cwd, stderr: 'ignore' })
        .stdout.toString()
        .trim()
    } catch {
      return ''
    }
  }
  const originOf = (p: ProjectRow, remote = remoteOf(p.id)) => {
    let c = origins.get(p.id)
    if (!c) {
      if (!existsSync(p.path)) return null // the folder is gone, for now: not cached, so its return is seen
      const dir = p.git ? gitOut(p.path, ['rev-parse', '--git-common-dir']) : ''
      c = { config: dir ? join(resolve(p.path, dir), 'config') : null, key: '', origin: null }
      origins.set(p.id, c)
    }
    if (!c.config) return null
    let key = `-:${remote}`
    try {
      const st = statSync(c.config)
      key = `${st.mtimeMs}:${st.ino}:${remote}`
    } catch {}
    if (key !== c.key) {
      const o = gitOut(p.path, ['remote', 'get-url', remote])
      c.key = key
      c.origin = o ? cleanOrigin(o) : null
    }
    return c.origin
  }
  // The origin the human approved this copy for (origin:<id>, never null): what its repo layer, its chats' MCP servers,
  // its tracker scope, the hub's placing and its releases follow (Project.approvedOrigin). No row: the copy never had
  // an origin (no remote yet, or a gone folder): the first one is adopted silently, there being no approval to protect.
  // Past that only settings.approveOrigin moves it, so an agent's set-url, or a remote removed and added again, moves
  // none of them until the human confirms (SettingsView.originChanged).
  const approve = (p: ProjectRow) => {
    const now = originOf(p)
    if (now) put(`origin:${p.id}`, { origin: now })
  }
  // A read: the first origin is adopted by observe(), never here.
  const approvedOf = (p: ProjectRow, now: string | null) => db.settings(`origin:${p.id}`).origin ?? now
  const usesRepo = (p: ProjectRow, mode: TrustMode, state: Trust['state'], isMoved: () => unknown) =>
    repoApplies(mode, state, !!db.settings(`repo:${p.id}`).on) && !isMoved()
  // Project.boardYou: sessions-board.ts sets it once the board's tables exist; till then none.
  // on: the Labs' board turned on (settings.labs); sessions-board.ts sends the wakes it queued. moved: the Labs'
  // or a project's (absent: every chat's) feed moved; sessions-board.ts sends its chats again (Session.feedOff).
  const board = { you: (_: ProjectId) => 0, on: () => {}, moved: (_?: ProjectId) => {} }
  // The kits' instructions on this host (hostd/kits.ts sets it once made): every chat's after the style and prompt.
  // The vault's values on its own host (hostd/vault.ts sets it): redacted as the host's own.
  const vault = { values: (): Record<string, string> => ({}), strays: (): [string, string][] => [] }
  const kits = {
    instructions: (): string[] => [],
    // the kits' MCP servers (kit: whose), under the app's and the host's
    mcp: (): Record<string, NonNullable<HostSettings['mcp']>[string] & { kit: KitRef }> => ({}),
  }
  // What view and layers both judge a project by, read once for the two: each is a query or a stat.
  const factsOf = (p: ProjectRow, file: ProjectFile) => {
    const mode = modeOf(p.id),
      remote = remoteOf(p.id),
      trust = trustOf(p.id, file, mode)
    const origin = originOf(p, remote),
      approved = approvedOf(p, origin),
      moved = originMoved(approved, origin)
    return {
      mode,
      remote,
      trust,
      origin,
      approved,
      moved,
      repo: usesRepo(p, mode, trust.state, () => moved),
    }
  }
  // The project file is repo content: until the user trusts this exact content (settings.trust) only
  // a valid branchPrefix applies, and nothing else in it, broken or not, affects the project.
  const layersOf = (p: ProjectRow, file: ProjectFile, f: ReturnType<typeof factsOf>, have: Record<string, string>) => {
    const mode = f.mode
    const trust = f.trust
    let gated: ProjectSettings | null = null
    let badPrefix: string | undefined
    if (mode === 'unsafe') {
    } // ignored entirely
    else if (trust.state === 'trusted') gated = file.settings
    else if (file.parsed?.branchPrefix !== undefined) {
      const bp = file.parsed.branchPrefix
      if (typeof bp === 'string' && BRANCH_PREFIX.test(bp)) gated = { branchPrefix: bp }
      // A file that parsed already warned of it.
      else if (!file.settings) badPrefix = `branchPrefix ignored: must be ${BRANCH_PREFIX_RULE}`
    }
    const warning =
      [file.warning, badPrefix, gone.get('host'), gone.get(`local:${p.id}`)].filter(Boolean).join('; ') || undefined
    // The repo layer of its approved origin's repository (a moved copy's too: the one its editor shows, held): the human's
    // own, but for a copy trusted or opted in here, not moved (usesRepo); its env without what names a secret this host
    // lacks (repoEnv).
    const a = app(),
      stored = repoLayer(a, f.approved)
    const run = f.repo && stored ? repoEnv(stored.env, (n) => Object.hasOwn(have, n)) : null
    return {
      app: a,
      host: host(),
      shared: repoEnv(a.env, (n) => Object.hasOwn(have, n)),
      stored,
      repo: run ? { ...stored, ...(stored!.env && { env: run.env }) } : undefined,
      repoMissing: run?.missing ?? [],
      moved: f.moved,
      local: db.settings(`local:${p.id}`),
      file,
      trust,
      gated,
      warning,
      mode,
    }
  }
  // A project's settings, read again only when their inputs moved, each checked at every read: the DB gate (PRAGMA
  // data_version moves on another connection's commit; db.settingsRev on this one's settings-row writes, so a chat's
  // events and rows move nothing: one query), the project file's descriptor (fileKey: the file chosen and its folders,
  // as readProjectFile chooses it; its read, hash and parse kept while it holds), its git config's stat (originOf) and
  // the secrets' read (a stat). The project's row: its path and git never change, and its removal is a settings write.
  // A read that finds one moved builds the snapshot again; a first origin is adopted then, as each read of the facts did.
  const gateQ = db.raw.query<{ data_version: number }, []>('PRAGMA data_version')
  const gateNow = () => `${gateQ.get()!.data_version}:${db.settingsRev()}`
  const gitKey = (id: ProjectId) => {
    const c = origins.get(id)?.config
    if (!c) return ''
    try {
      const st = statSync(c)
      return `${st.mtimeMs}:${st.ino}`
    } catch {
      return '-'
    }
  }
  const build = (p: ProjectRow, file: ProjectFile, have: Record<string, string>) => {
    const f = factsOf(p, file)
    return { file, f, layers: layersOf(p, file, f, have) }
  }
  // observed: notified since it was built (look).
  type Snap = ReturnType<typeof build> & {
    gate: string
    fileKey: string
    gitKey: string
    have: object
    p: ProjectRow
    observed: boolean
  }
  const snaps = new Map<ProjectId, Snap>()
  const snap = (projectId: ProjectId): Snap => {
    const gate = gateNow(),
      have = secrets.values(),
      was = snaps.get(projectId)
    const fk = fileKey(was?.p.path ?? project(projectId).path),
      git = gitKey(projectId)
    if (was && was.gate === gate && was.fileKey === fk && was.gitKey === git && was.have === have) return was
    const p = project(projectId)
    const file = was && was.fileKey === fk ? was.file : readProjectFile(p.path)
    const b = build(p, file, have)
    const s: Snap = { ...b, gate, fileKey: fk, gitKey: gitKey(projectId), have, p, observed: false } // originOf may have found the config just now
    // the first origin, adopted (no row yet: no approval to protect); the gate after its own write
    if (s.f.origin && !db.settings(`origin:${p.id}`).origin) {
      put(`origin:${p.id}`, { origin: s.f.origin })
      s.gate = gateNow()
    }
    snaps.set(projectId, s)
    return s
  }
  const viewOf = (p: ProjectRow, s: Snap): Project => {
    const { file, f } = s
    const trustMode = f.mode
    const state = f.trust.state,
      color = trustColor(trustMode, file.source, state)
    const origin = f.origin
    // The gated layers, as layers() gates them (from the same facts); views and layout from them.
    const repo = f.repo ? repoLayer(s.layers.app, origin) : undefined,
      gated = trustMode !== 'unsafe' && state === 'trusted' ? file.settings : null,
      local = s.layers.local
    const views = Object.keys({ ...repo?.views, ...gated?.views, ...local.views })
    const eff = effective(s.layers.host, gated, local, s.layers.app, repo)
    const layout = layoutOf(p.git, eff.layout)
    const you = board.you(p.id)
    return {
      ...p,
      trustMode,
      trustColor: color,
      origin,
      approvedOrigin: f.approved,
      ...(f.remote !== DEFAULT_REMOTE && { remote: f.remote }),
      layout,
      ...(eff.subchats && { subchats: true as const }),
      ...(eff.feed === false && { feed: false as const }),
      ...(views.length && { views }),
      ...(you && { boardYou: you }),
    }
  }
  // Notifies every client when the project's view changed since it was last observed: where view() did, at each read
  // of the layers and of the view (once a snapshot, look), at this module's writes, and when the board's count moves
  // (sessions-board.ts).
  const observe = (p: ProjectRow, s = snap(p.id)): Project => {
    s.observed = true
    const v = viewOf(p, s)
    const seen = `${v.trustColor} ${v.views ?? ''} ${v.boardYou ?? 0} ${v.origin} ${v.approvedOrigin} ${v.layout} ${!!v.subchats} ${v.feed ?? ''}`
    if (colors.has(p.id) && colors.get(p.id) !== seen) broadcast('project', v)
    if (colors.has(p.id) && feedOff.has(p.id) !== (v.feed === false)) board.moved(p.id) // its chats' Session.feedOff
    colors.set(p.id, seen)
    if (v.feed === false) feedOff.add(p.id)
    else feedOff.delete(p.id)
    return v
  }
  const look = (s: Snap) => (s.observed || observe(s.p, s), s)
  // The approved origin from its row; the facts' only with none yet, as approvedOf read it: a row read leaves the git
  // config's key for approvedOrigin to see move.
  const approvedRow = (projectId: ProjectId) => db.settings(`origin:${projectId}`).origin ?? snap(projectId).f.approved
  const view = (p: ProjectRow) => viewOf(p, look(snap(p.id)))
  const layers = (projectId: ProjectId) => look(snap(projectId)).layers
  // Backstop: a trusted file that no longer validates (say, a newly denied env name, or any error
  // in trusted mode) is an error.
  const strict = (projectId: ProjectId) => {
    const l = layers(projectId)
    if (l.mode !== 'unsafe' && l.trust.state === 'trusted' && l.file.error)
      throw new Error(`project settings: ${l.file.error}`)
    return l
  }

  // What an adapter start gets from the layers. Throws on a missing secret. secrets: the resolved
  // values by name, never sent anywhere; hostd redacts them from agent output.
  function spawn(
    a: AgentKind,
    projectId: ProjectId,
    s: {
      env?: Record<string, string>
      model?: string
      effort?: string
      fast?: boolean
      options?: Record<string, string>
      plan?: boolean
    },
  ) {
    const l = strict(projectId)
    const ag = l.host.agents?.[a] ?? {},
      eff = effective(l.host, l.gated, l.local, l.app, l.repo)
    const used: Record<string, string> = {}
    return {
      env: secrets.resolve(
        envOver({
          shared: l.shared.env,
          host: l.host,
          agent: a,
          repo: l.repo?.env,
          file: l.gated?.env,
          local: l.local.env,
          own: s.env,
        }),
        used,
      ),
      binary: ag.binary,
      model: s.model,
      effort: s.effort,
      ...(s.fast && { fast: true }),
      ...(s.options && { options: s.options }),
      ...(s.plan && { plan: true }),
      instructions:
        [STYLE_TEXT[eff.style ?? STYLE_DEFAULT], eff.prompt, ...kits.instructions()].filter(Boolean).join('\n\n')
        || undefined,
      trusted: l.mode !== 'unsafe' && l.trust.state === 'trusted',
      secrets: used,
    }
  }
  // The one redactor for what leaves hostd: every stored secret, plus extra (values resolved for a chat, which may
  // since have been rotated or deleted from the store).
  const redactAll = <T>(v: T, ...extra: Record<string, string>[]): T =>
    redact(v, ...secrets.layers(), secrets.strays(), vault.strays(), vault.values(), ...extra)
  // Text hostd stored redacted, redacted again on its way out (redact.ts).
  const redactStoredAll = <T>(v: T, extra: Record<string, string> = {}): T =>
    redactStored(v, ...secrets.layers(), secrets.strays(), vault.strays(), vault.values(), extra)
  const gatedOf = (projectId: ProjectId) => {
    const l = strict(projectId)
    return effective(l.host, l.gated, l.local, l.app, l.repo)
  }
  // The bounds of a project's chats' starts: the human's layers, narrowed by the trusted file.
  const spawnOf = (projectId: ProjectId) => {
    const l = strict(projectId)
    return spawnBounds([l.app.spawn, l.host.spawn, l.repo?.spawn, l.local.spawn], l.gated?.spawn)
  }

  // A tracker a client synced (tracker.sync) whose token this host lacks: trackers() leaves it out, settings.get says so.
  const trackerGaps = () => {
    const t = db.settings('trackers'),
      v = secrets.values()
    return (['linear', 'jira'] as const)
      .filter((k) => t[k] && !v[TRACKER_SECRETS[k]])
      .map((k) => `${k} is set up, but this host has no ${TRACKER_SECRETS[k]}: its tickets are off here`)
  }
  // dock.env as it runs on this host.
  const shared = () => {
    const have = secrets.values()
    return repoEnv(app().env, (n) => Object.hasOwn(have, n))
  }
  // The env of what no project owns: the shared variables under the host's.
  const baseEnv = () => envOver({ shared: shared().env, host: host() })
  // The MCP servers this host runs for its chats (mcp-run.ts): the kits' under the app's under the host's, by name, the
  // upper winning whole; missing (mcpMissing) are not run.
  const mcp = () => {
    const all = {
        ...Object.fromEntries(Object.entries(kits.mcp()).map(([n, { kit: _, ...d }]) => [n, d])),
        ...app().mcp,
        ...host().mcp,
      },
      have = secrets.values()
    return { all, missing: mcpMissing(all, (n) => Object.hasOwn(have, n), baseEnv()) }
  }
  // A project's settings error as it leaves hostd (a park's reason, a notice, the log): redacted, and the project's own
  // path made relative, as a file name.
  const errorText = (projectId: ProjectId, e: unknown) => {
    const path = db.project(projectId)?.path
    const t = String((e as Error)?.message ?? e)
    // its files, and the folder itself where it stands alone: never a sibling sharing its prefix
    return redactAll(
      path ? t.replaceAll(path + sep, '').replace(new RegExp(`${RegExp.escape(path)}(?![\\w.-])`, 'g'), '.') : t,
    )
  }

  const api = {
    board,
    kits,
    vault,
    spawnOf,
    tasksOn: () => db.settings('labs').tasks === true, // the Labs' tasks
    // The matrix in a project, null while off.
    tasksOf: (projectId: ProjectId) => (db.settings('labs').tasks === true ? taskRows(gatedOf(projectId).tasks) : null),
    agentOn: (a: AgentKind) => agentOn(host(), a), // the host layer alone: cheap enough for a tick
    // The Labs' board, as the client sent it (settings.labs): off, no chat sees the board.
    boardOn: () => db.settings('labs').board === true,
    // The Labs' artifacts, as the client sent it: off, no chat gets artifact_publish, and a publish is refused.
    artifactsOn: () => db.settings('labs').artifacts === true,
    // Project.feed, as viewOf reads it; settings that do not read now (a broken file) leave it on, as envMoved does
    projectFeed: (projectId: ProjectId) => {
      try {
        const l = layers(projectId)
        return effective(l.host, l.gated, l.local, l.app, l.repo).feed !== false
      } catch {
        return true
      }
    },
    secrets, // this host's secrets, own and shared (the vault's host)
    writes,
    secretSet: (p: Params<'secret.set'>) => (secrets.set(p), wrote(), {}),
    secretDelete: (p: Params<'secret.delete'>, sourceDown?: boolean) => (secrets.delete(p, sourceDown), wrote(), {}),
    // vault.secrets: the names that changed
    secretShare: (p: Params<'vault.secrets'>) => {
      const moved = secrets.share(p.values)
      if (moved.length) wrote()
      return moved
    },
    // host.forget: the shared layer's file gone, the host's own secrets as they are. The names that changed.
    secretUnshare: () => {
      const gone = secrets.unshare()
      if (gone.length) wrote()
      return gone
    },
    secretList: secrets.list,
    secretValue: secrets.value, // host-side callers' own (the factory watch's key); never sent
    secretValues: () => secrets.values(), // by name, the one that acts; never sent
    // a kit's key scan (kit-library.ts); never sent
    secretAll: () => [
      ...secrets.layers().flatMap((l) => Object.values(l)),
      ...[...secrets.strays(), ...vault.strays()].map(([, v]) => v),
    ],
    redact: redactAll,
    errorText,
    redactStored: redactStoredAll,
    // What redactAll matches (redact.ts safeAt).
    secretLines: (extra: Record<string, string> = {}) =>
      secretLines(...secrets.layers(), secrets.strays(), vault.strays(), vault.values(), extra),

    get(p: Params<'settings.get'>): SettingsView {
      if (p.project === undefined) {
        const [a, h] = [app(), host()],
          { missing } = mcp(),
          run = shared()
        const warning = [gone.get('host'), secrets.error(), ...trackerGaps()].filter(Boolean).join('; ')
        // a kit's server the app's or the host's of its name does not stand in for
        const fromKits = Object.fromEntries(
          Object.entries(kits.mcp()).filter(([n]) => !Object.hasOwn(a.mcp ?? {}, n) && !Object.hasOwn(h.mcp ?? {}, n)),
        )
        return {
          app: a,
          host: h,
          effective: effective(h, null, undefined, { ...a, ...(a.env && { env: run.env }) }),
          source: null,
          from: layersFrom(h, null, undefined, a),
          ...(run.missing.length && { sharedMissing: run.missing }),
          ...(Object.keys(missing).length && { mcpMissing: missing }),
          ...(Object.keys(fromKits).length && { kitMcp: fromKits }),
          ...(warning && { warning }),
        }
      }
      const l = layers(p.project),
        warning = [l.warning, secrets.error(), ...trackerGaps()].filter(Boolean).join('; ')
      return {
        app: l.app,
        host: l.host,
        ...(l.stored && { repo: l.stored }),
        ...(l.stored && !l.repo && { repoHeld: true }),
        ...(l.moved && { originChanged: l.moved }),
        ...(db.settings(`repo:${p.project}`).on && { useRepo: true }),
        ...(l.repoMissing.length && { repoMissing: l.repoMissing }),
        ...(l.shared.missing.length && { sharedMissing: l.shared.missing }),
        local: l.local,
        effective: effective(l.host, l.gated, l.local, { ...l.app, ...(l.app.env && { env: l.shared.env }) }, l.repo),
        under: underOf(l.host, l.gated, l.app, l.repo),
        source: l.file.source,
        trust: l.trust,
        ...(l.file.text !== undefined && { fileText: l.file.text }),
        ...(l.file.error && { error: l.file.error }),
        ...(fileLayer(l.file.settings) && { file: fileLayer(l.file.settings) }),
        from: layersFrom(l.host, l.gated, l.local, l.app, l.repo),
        ...(warning && { warning }),
      }
    },
    // before: what must be done first, given the settings as they will be (a kits.dir's copy); it throws, nothing is
    // saved. Its end is told whether the save held.
    setHost(p: Params<'settings.setHost'>, before?: (v: HostSettings) => ((saved: boolean) => void) | undefined) {
      const v = checkHost(merge(host(), p.patch))
      const end = before?.(v)
      try {
        put('host', v)
      } catch (e) {
        end?.(false)
        throw e
      }
      end?.(true)
      return v
    },
    setLabs(p: Params<'settings.labs'>) {
      const was = db.settings('labs').board === true
      put('labs', { board: p.board, artifacts: p.artifacts, tasks: p.tasks })
      if (p.board && !was) board.on()
      if (p.board !== was) board.moved()
      return {}
    },
    // What a hub's members get from it: each as a client sent it here, absent when none did.
    copy: () => {
      const { board = false, artifacts = false, tasks = false } = db.settings('labs')
      return {
        ...(db.hasSettings('labs') && { labs: { board, artifacts, tasks } }),
        ...(db.hasSettings('dock') && { dock: app() }),
      }
    },
    // The client's whole dock.json; parsed at the RPC's door (params-schema.ts), a repo's as a local layer is.
    setDock(p: Params<'settings.dock'>) {
      put('dock', p.dock)
      for (const row of db.projects()) observe(row) // a repo's views added or gone: broadcast
      return {}
    },
    useRepo(p: Params<'settings.useRepo'>) {
      const row = project(p.project)
      if (p.on) put(`repo:${row.id}`, { on: true }) // a pending origin move stays: approveOrigin's
      else drop(`repo:${row.id}`)
      observe(row)
      return {}
    },
    // An edit is judged by the view as it is now, and written in the same synchronous turn: no write comes between.
    setLocal(p: Params<'settings.setLocal'>) {
      const id = project(p.project).id
      let patch = p.patch
      if (p.edit) {
        const { path, x, seen } = p.edit,
          now = api.get({ project: id })
        if (keyMoved(now, path, x, seen, snap(id).f.mode === 'unsafe'))
          throw new HostError('stale', `factory.${path} changed since it was shown: look again`)
        patch = keyPatch(now, path, 'local', x)
      }
      const v = checkProject(merge(db.settings(`local:${id}`), patch), 'local')
      put(`local:${p.project}`, v)
      observe(project(p.project)) // its layout or views changed: broadcast
      return v
    },
    // hash: the one settings.get showed; a file changed since then is refused.
    trust(p: Params<'settings.trust'>) {
      const l = layers(project(p.project).id)
      if (l.file.error) throw new Error('fix the project settings file before trusting it')
      if (!l.trust.hash) throw new Error('project has no settings file to trust')
      if (p.hash !== l.trust.hash) throw new Error('project settings file changed since it was shown; review it again')
      put(`trust:${p.project}`, { hash: p.hash })
      observe(project(p.project))
      return trustOf(p.project, l.file)
    },
    untrust(p: Params<'settings.untrust'>) {
      drop(`trust:${project(p.project).id}`)
      observe(project(p.project))
      return trustOf(p.project, layers(p.project).file)
    },
    // The human's confirmation (SettingsView.originChanged): now, the origin they were shown, is the approved one. One
    // that moved again since is refused (kind stale): they confirm what they saw, never what came after.
    approveOrigin(p: Params<'settings.approveOrigin'>) {
      const row = project(p.project)
      const now = originOf(row)
      if (now !== p.now) throw new HostError('stale', `the origin is ${now ?? 'none'} now, not ${p.now}: look again`)
      approve(row)
      observe(row)
      return {}
    },
    // A project as clients see it; a read, never a notice (observe sends those).
    view: (p: ProjectRow) => view(p),
    // What a project's settings read from now: the DB gate, its file's and its git config's stats (server.ts
    // factorySeen's gate).
    stamp: (projectId: ProjectId) => {
      const s = snap(projectId)
      return `${s.gate}|${s.fileKey}|${s.gitKey}`
    },
    // The board's count moved (sessions-board.ts): every client is told when the project's view changed.
    observe: (p: ProjectRow) => observe(p),
    // The origin a copy's chats' MCP servers, tracker scope and hub placing follow (server.ts, the factory): the approved
    // one while the copy's names another repository. A config re-read since: the snapshot's observe broadcasts it.
    approvedOrigin: (p: ProjectRow) => {
      const was = snaps.get(p.id)?.gitKey,
        s = snap(p.id)
      if (s.gitKey !== was) look(s) // this call saw the config move
      return s.f.approved
    },
    // The project's release waits while its origin is off the approved one: push, PR, merge, cut, a landing read
    // (factory-release.ts).
    isMoved: (projectId: ProjectId) => !!snap(projectId).f.moved,
    // Where a release pushes: git's origin read now, credentials kept, only while it names the approved repository;
    // null otherwise. Pushed to as a URL, so a pushurl or a remote's other config cannot redirect it. The URL as an
    // insteadOf rewrites it (a host's ssh rule) while that names the approved repository, else as written: a rule to
    // another repository is not followed (the push pins the URL, factory-release.ts).
    pushUrl: (projectId: ProjectId) => {
      const p = project(projectId)
      if (!p.git) return null
      const r = remoteOf(p.id)
      const urls = [
        ['remote', 'get-url', r],
        ['config', '--get', `remote.${r}.url`],
      ].map((a) => gitOut(p.path, a))
      const approved = approvedRow(projectId)
      return urls.find((u) => u && !originMoved(approved, cleanOrigin(u))) ?? null
    },
    // gh's --repo: the approved repository (a network origin's host/owner/repo), whatever gh's default; none for a
    // local origin.
    ghRepo: (projectId: ProjectId) => {
      const k = repoKey(approvedRow(projectId))
      return k ? ['--repo', k] : []
    },
    // gh's GH_REPO for the project's calls on a remote other than origin: every gh command, and gh api's
    // {owner}/{repo}, on the approved repository, not gh's own pick among the remotes. On origin, none: gh picks as it
    // always did (its set-default, a fork's upstream). None for a local origin either.
    ghEnv: (projectId: ProjectId): Record<string, string> => {
      if (remoteOf(projectId) === DEFAULT_REMOTE) return {}
      const k = repoKey(approvedRow(projectId))
      return k ? { GH_REPO: k } : {}
    },
    // project.remove's: the copy's cached origin goes with it.
    forget: (id: ProjectId) => void (origins.delete(id), snaps.delete(id)),
    // The repo layers this host's projects get (usesRepo), by their origins (server.ts agentHomes).
    repoLayers: () =>
      (app().repos ? db.projects() : []).flatMap((p) => {
        const s = snap(p.id),
          r = repoLayer(app(), s.f.origin)
        return r && s.f.repo ? [r] : []
      }),
    // What spawn's trusted would say now: a running adapter started otherwise is restarted (sessions.ts). Settings it
    // cannot read throw kind settings with their reason: a broken file is not an untrusted one.
    trusted(projectId: ProjectId) {
      let l
      try {
        l = layers(projectId)
      } catch (e) {
        throw new HostError('settings', errorText(projectId, e))
      }
      return l.mode !== 'unsafe' && l.trust.state === 'trusted'
    },
    remote: remoteOf,
    // project.setRemote: a remote the copy has; its URL is the origin from now on (a new repository waits for
    // settings.approveOrigin, as an origin's set-url does).
    setRemote(p: Params<'project.setRemote'>) {
      const row = project(p.project)
      if (p.remote !== null && !gitOut(row.path, ['remote']).split('\n').includes(p.remote))
        throw new Error(`no remote ${p.remote} in ${row.path}`)
      if (p.remote === null || p.remote === DEFAULT_REMOTE) drop(`remote:${row.id}`)
      else put(`remote:${row.id}`, { remote: p.remote })
      // The live worktrees' own pushDefault follows (sessions-workspaces.ts upstream): a plain push goes to the new one.
      // ponytail: a repo that never turned worktree config on (origin, pushUpstream off) keeps its worktrees' plain
      // push on git's default; new ones get it.
      const r = remoteOf(row.id)
      if (gitOut(row.path, ['config', '--get', 'extensions.worktreeConfig']) === 'true')
        for (const w of db.workspaces(row.id))
          if (w.mode === 'worktree' && !w.archivedAt && existsSync(w.dir))
            gitOut(
              w.dir,
              r === DEFAULT_REMOTE
                ? ['config', '--worktree', '--unset', 'remote.pushDefault']
                : ['config', '--worktree', 'remote.pushDefault', r],
            )
      const v = observe(row)
      broadcast('project', v)
      return v
    },
    setTrust(p: Params<'project.setTrust'>) {
      const row = project(p.project)
      if (p.mode === 'ask') drop(`mode:${row.id}`)
      else put(`mode:${row.id}`, { mode: p.mode })
      colors.delete(row.id) // notified below either way
      const v = observe(row)
      broadcast('project', v)
      return v
    },

    // Gated by trust: what workspace setup and (later) scripts may use.
    effective: gatedOf,
    // Live text (Notifications.live): off by default.
    stream: () => app().stream ?? false,
    // The human's send mid-turn: a steer (true) or a queued message; queued by default.
    steer: () => app().steer ?? false,
    // Checkpoints to origin: the host's own table whole, else every host's; off by default.
    checkpoints: () => host().checkpoints ?? app().checkpoints,
    // How long the host keeps a ONCE row and a chat's events: the host's own, else every host's, else RETENTION_DAYS.
    retentionDays: () => host().retentionDays ?? app().retentionDays ?? RETENTION_DAYS,
    // The shell a project's commands run in (scripts, views, the factory's check and release recipe).
    shell: (projectId: ProjectId) => gatedOf(projectId).shell || process.env.SHELL || '/bin/sh',
    defaultPermission: (a: AgentKind, projectId: string) =>
      modeOf(projectId) === 'unsafe' ? 'ask' : host().agents?.[a]?.defaultPermission,
    spawn,
    // agent.models: what an agent of this project, else one from the host layers alone, starts with.
    // trusted: the project file is trusted (green); only then does a listing read the project's own config.
    listEnv(a: AgentKind, projectId?: ProjectId) {
      if (projectId !== undefined) return spawn(a, projectId, {})
      const h = host()
      const used: Record<string, string> = {}
      return {
        env: secrets.resolve(envOver({ shared: shared().env, host: h, agent: a }), used),
        binary: h.agents?.[a]?.binary,
        secrets: used,
        trusted: false,
      }
    },
    // The agent's executable: its settings path, else hostd's PATH lookup (what host.status reports).
    exe: (a: AgentKind) => host().agents?.[a]?.binary ?? which(AGENT_TRAITS[a].exe) ?? undefined,
    syncTrackers(p: Params<'tracker.sync'>) {
      if (p.trackers === null) drop('trackers')
      else put('trackers', parse(syncedTrackers, p.trackers, 'trackers'))
      return {}
    },
    // The trackers a client synced (tracker.sync), each only with its token stored: what tracker.call serves itself.
    // Never sent anywhere.
    // A tracker set up without its token here is left out: settings.get says so (trackerGaps).
    // strict: for a call with the token; kind settings while secrets.json does not read, never a last good token.
    trackers(strict = false): Trackers {
      const t = db.settings('trackers'),
        v = strict ? secrets.current() : secrets.values()
      const key = v[TRACKER_SECRETS.linear],
        token = v[TRACKER_SECRETS.jira]
      return {
        ...(t.linear && key && { linear: { apiKey: key } }),
        ...(t.jira && token && { jira: { ...t.jira, token } }),
        ...(t.repos && { repos: t.repos }),
      }
    },
    mcp,
    baseEnv,
    // dock.env as it runs on this host, its secrets not resolved (hostd/remote.ts, host.status)
    sharedEnv: () => shared().env,
    // A project MCP server's env (HostSettings.mcp) over the shared and host layers, secrets resolved (mcp-run.ts); secrets: the
    // values, for masking them in what it answers.
    mcpEnv(e: Record<string, string>) {
      const used: Record<string, string> = {}
      return { env: secrets.resolve(envOver({ shared: shared().env, host: host(), own: e }), used), secrets: used }
    },
    // The shared and host env layers, secrets resolved: what host-side tools (gh) run with. secrets: for redacting their output.
    hostEnv() {
      const used: Record<string, string> = {}
      return { env: secrets.resolve(baseEnv(), used), secrets: used }
    },
    // Project scripts: the commands come from the gated settings (effective), the env from the same
    // layers as an agent's minus agent/session ones. Secrets resolve here: they can only come from the
    // shared, host, repo and local layers (checkProject refuses them in the project file), which the user wrote, and the
    // command is repo content the user approved (or trusted) and chose to run.
    // withSecrets false (setup/teardown, which run unasked): entries using a secret are left out.
    scriptEnv(projectId: ProjectId, withSecrets: boolean) {
      const l = strict(projectId)
      const all = envOver({
        shared: l.shared.env,
        host: l.host,
        repo: l.repo?.env,
        file: l.gated?.env,
        local: l.local.env,
      })
      if (!withSecrets)
        return { env: Object.fromEntries(Object.entries(all).filter(([, v]) => !usesSecret(v))), secrets: {} }
      const used: Record<string, string> = {}
      return { env: secrets.resolve(all, used), secrets: used }
    },
  }
  return api
}
export type Settings = ReturnType<typeof createSettings>

const MAX_COPY_FILES = 1000
const MAX_COPY_BYTES = 100 << 20

// Copies gitignored files matching globs from the project into a fresh worktree. Tracked files,
// symlinks, non-regular files, anything resolving outside either root, files already present and
// anything past the caps are skipped (counted in skipped), and so are own(real) files (duckdock's own, in a repo holding them).
export async function copyIgnored(src: string, dst: string, globs: string[], own = (_real: string) => false) {
  const root = realpathSync(src)
  const droot = realpathSync(dst)
  const found = new Set<string>()
  for (const g of globs) {
    if (isAbsolute(g) || g.split('/').includes('..')) continue
    for await (const f of new Bun.Glob(g).scan({ cwd: root, dot: true, onlyFiles: true, followSymlinks: false })) {
      if (f !== '.git' && !f.startsWith('.git/')) found.add(f)
    }
  }
  const copied: string[] = []
  let skipped = 0
  if (!found.size) return { copied, skipped }
  // Without --no-index, tracked files never count as ignored.
  const out = (
    await runFile(['git', 'check-ignore', '-z', '--stdin'], { cwd: root, stdin: [...found].join('\0') + '\0' })
  ).stdout // exit 1 = none ignored
  let bytes = 0
  // One fd for check and copy: the path can't be swapped for a link or FIFO in between.
  const copyOne = (from: string, to: string) => {
    const fd = openSync(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const st = fstatSync(fd)
      const real = realpathSync(from)
      const rst = statSync(real) // a parent swapped for a link resolves elsewhere
      if (!st.isFile() || !inside(root, real) || own(real) || rst.dev !== st.dev || rst.ino !== st.ino) return false
      if (copied.length >= MAX_COPY_FILES || bytes + st.size > MAX_COPY_BYTES) return false
      let d = dirname(to)
      while (!existsSync(d)) d = dirname(d)
      if (!inside(droot, realpathSync(d))) return false // a tracked symlinked dir in the worktree
      mkdirSync(dirname(to), { recursive: true })
      const out = openSync(
        to,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        st.mode & 0o777,
      )
      try {
        writeFileSync(out, readFileSync(fd))
      } finally {
        closeSync(out)
      }
      bytes += st.size
      return true
    } finally {
      closeSync(fd)
    }
  }
  for (const rel of out.split('\0').filter(Boolean)) {
    let ok = false
    try {
      ok = copyOne(join(root, rel), join(droot, rel))
    } catch {} // exists, vanished, unreadable
    if (ok) copied.push(rel)
    else skipped++
  }
  return { copied, skipped }
}
