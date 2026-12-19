// Settings layers and the bits of workspace setup they drive. See protocol.ts for the layers.
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

import { AGENT_TRAITS, keepWarmDefault } from '../agents.ts'
import { envOver } from '../env-over.ts'
import { type ForgeCx, forgeOf } from '../forges.ts'
import {
  agentOn,
  spawnBounds,
  taskRows,
  HostError,
  keyMoved,
  keyPatch,
  layoutOf,
  repoKey,
  TRACKER_SECRETS,
  type AgentKind,
  type DockSettings,
  type HostSettings,
  type McpLayer,
  type KitRef,
  type Notifications,
  type Params,
  type Project,
  type ProjectSettings,
  type SettingsSource,
  type SettingsView,
  type Trust,
  type TrustMode,
  type ProjectId,
  DEFAULT_REMOTE,
  RETENTION_DAYS,
  STYLE_DEFAULT,
  steersOn,
  usesSecret,
  forgeInfo,
} from '../protocol.ts'
import {
  BRANCH_PREFIX,
  BRANCH_PREFIX_RULE,
  dropRetired,
  refuseRetired,
  hostSettings,
  isObj,
  mcpName,
  parse,
  projectSettings,
  syncedTrackers,
  dockSettings,
  knownDock,
  touchesLine,
  unknownKey,
} from '../settings-schema.ts'
import { TRACKERS, type Trackers } from '../tickets.ts'
import type { Db, ProjectRow } from './db.ts'
import { cleanOrigin, gitDirs } from './git.ts'
import { which } from './proc.ts'
import { redactWith, secretLines } from './redact.ts'
import { secretLayers } from './secrets.ts'
import {
  checkHost,
  typesafeShim,
  checkProject,
  effective,
  fileLayer,
  layersFrom,
  mcpMissing,
  merge,
  type Obj,
  originMoved,
  repoApplies,
  repoEnv,
  repoLayer,
  STYLE_TEXT,
  trustColor,
  trustState,
  underOf,
} from './settings-layers.ts'

const MAX_PROJECT_FILE = 256 << 10

export const inside = (root: string, p: string) => p === root || p.startsWith(root + sep)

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
  lineError?: string // its factory line does not parse: the rest of it holds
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
      const copy = structuredClone(parsed), // a copy: parsed stays as read
        dropped = dropRetired(copy, 'project')
      const line: string[] = [],
        settings = checkProject(copy, 'project', dropped, line)
      return {
        settings,
        parsed,
        source,
        text,
        hash,
        ...(dropped.length && { warning: `ignored ${dropped.join('; ')}` }),
        ...(line.length && { lineError: line[0] }),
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
  const badLine = new Map<string, string>() // a stored layer's factory line that does not parse, by scope (dock:<repo>: one repository's of dock.json's), till a write puts it right
  const old = db.settings('host')
  if ('typesafe' in old) db.setSettings('host', typesafeShim(old))
  // The dock row, not swept (a server name it refuses is said by settings.get): its retired keys alone go, silently.
  const stored = db.settings('dock')
  if (dropRetired(stored, 'dock').length) db.setSettings('dock', stored)
  const { repos, ...all } = stored
  for (const [scope, v] of [
    ['dock', all],
    ...Object.entries(repos ?? {}).map(([k, x]) => [`dock:${k}`, { repos: { [k]: x } }] as const),
  ] as const) {
    const line: string[] = []
    parse(dockSettings, structuredClone(v), 'dock', [], line)
    if (line.length) badLine.set(scope, line[0]!)
  }
  for (const [scope, schema, at] of [
    ['host', hostSettings, 'host'],
    ...db.projects().map((p) => [`local:${p.id}`, projectSettings, 'local'] as const),
  ] as const) {
    const v = db.settings(scope),
      dropped: string[] = [],
      line: string[] = []
    parse(schema, v, at, dropped, line)
    if (line.length) badLine.set(scope, line[0]!)
    if (!dropped.length) continue
    db.setSettings(scope, v)
    const said = dropped.filter((d) => !unknownKey(d))
    if (!said.length) continue
    gone.set(scope, `dropped from saved settings: ${said.join('; ')}`)
    console.warn(`duckdock hostd: ${gone.get(scope)}`)
  }
  // A settings write's, once a pass, after it: sessions-agent.ts sets it, to judge the running agents' env again.
  const writes = { after: () => {} }
  let after = false
  const wrote = () => {
    if (!after) ((after = true), queueMicrotask(() => ((after = false), writes.after())))
  }
  // A layer's write, checked: a stored line table that does not parse refuses no write of another key (a deny rule, say);
  // it stays as it is, with its error. A patch of those tables is strict.
  const checked = <T>(scope: string, patch: unknown, check: (line?: string[]) => T) => {
    const line: string[] = [],
      v = check(touchesLine(patch) ? undefined : line)
    return { v, saved: () => void (line.length ? badLine.set(scope, line[0]!) : badLine.delete(scope)) }
  }
  const put = (...a: Parameters<Db['setSettings']>) => (db.setSettings(...a), wrote())
  const drop = (...a: Parameters<Db['deleteSettings']>) => (db.deleteSettings(...a), wrote())
  // The app layer: dock.json, its env and MCP servers its host group's (settings.group) once that came. A client before
  // 0.10.0 sends them in dock.json alone: they act till the group's come.
  const host = () => db.settings('host'),
    dock = () => db.settings('dock'),
    app = (): DockSettings => {
      if (!db.hasSettings('group')) return dock()
      const { env: _e, mcp: _m, ...d } = dock()
      return { ...d, ...db.settings('group') }
    }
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
      const dir = p.git ? (gitDirs(p.path)?.common ?? gitOut(p.path, ['rev-parse', '--git-common-dir'])) : ''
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
  const none: [Record<string, string>, [string, string][]] = [{}, []]
  const vault = { strays: (): [string, string][] => [], redaction: () => none }
  const kits = {
    instructions: (): string[] => [],
    root: (_: AgentKind): string | null => null, // an agent's kit dir (kits.ts rootOf)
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
      lineError:
        badLine.get('dock')
        ?? badLine.get('host')
        ?? (run ? badLine.get(`dock:${repoKey(f.approved)}`) : undefined)
        ?? badLine.get(`local:${p.id}`)
        ?? (gated && gated === file.settings ? file.lineError : undefined),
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
    const origin = f.origin,
      forgeRepo = repoKey(f.approved)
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
      ...(forgeRepo && { forge: forgeInfo(forgeOf(forgeRepo, s.layers.host.forges).kind) }),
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
    const seen = `${v.trustColor} ${v.views ?? ''} ${v.boardYou ?? 0} ${v.origin} ${v.approvedOrigin} ${v.layout} ${!!v.subchats} ${v.feed ?? ''} ${v.forge?.kind ?? ''}`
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
  const known = () => {
    const [vv, vs] = vault.redaction()
    return [...secrets.redaction(), vs, vv]
  }
  // known()'s lines, built again only when a store read its file anew: each keeps its objects till then (secrets.ts).
  let sets: object[] = [],
    lines: [string, string][] = []
  const knownLines = () => {
    const k = known()
    if (k.length !== sets.length || k.some((s, i) => s !== sets[i])) ((sets = k), (lines = secretLines(...k)))
    return lines
  }
  const redactAll = <T>(v: T, ...extra: Record<string, string>[]): T =>
    redactWith(v, [...knownLines(), ...secretLines(...extra)], false)
  // Text hostd stored redacted, redacted again on its way out (redact.ts).
  const redactStoredAll = <T>(v: T, extra: Record<string, string> = {}): T =>
    redactWith(v, [...knownLines(), ...secretLines(extra)], true)
  const gatedOf = (projectId: ProjectId) => {
    const l = strict(projectId)
    return { ...effective(l.host, l.gated, l.local, l.app, l.repo), ...(l.lineError && { lineError: l.lineError }) }
  }
  // The bounds of a project's chats' starts: the human's layers, narrowed by the trusted file.
  const spawnOf = (projectId: ProjectId) => {
    const l = strict(projectId)
    return spawnBounds([l.app.spawn, l.host.spawn, l.repo?.spawn, l.local.spawn], l.gated?.spawn)
  }
  // A project's spawn.tasks: the human's layers turn the matrix on, the trusted file only off.
  const tasksOn = (projectId: ProjectId) => {
    const l = strict(projectId)
    const own = [l.app.spawn, l.host.spawn, l.repo?.spawn, l.local.spawn].findLast((x) => x?.tasks !== undefined)
    return own?.tasks === true && l.gated?.spawn?.tasks !== false
  }
  // duckdock checks the agent's own subagents: spawn.native not as-is.
  const nativeOn = (projectId: ProjectId) => spawnOf(projectId).native !== 'as-is'

  // A tracker a client synced (tracker.sync) whose token this host lacks: trackers() leaves it out, settings.get says so.
  const trackerGaps = () => {
    const t = db.settings('trackers'),
      v = secrets.values()
    return TRACKERS.filter((k) => t[k] && !v[TRACKER_SECRETS[k]]).map(
      (k) => `${k} is set up, but this host has no ${TRACKER_SECRETS[k]}: its tickets are off here`,
    )
  }
  // dock.env as it runs on this host.
  const shared = () => {
    const have = secrets.values()
    return repoEnv(app().env, (n) => Object.hasOwn(have, n))
  }
  // The env of what no project owns: the shared variables under the host's.
  const baseEnv = () => envOver({ shared: shared().env, host: host() })
  // The MCP servers this host runs for its chats (mcp-run.ts), in mcpLayers' order; missing (mcpMissing) are not run.
  const mcp = () => {
    const all = Object.fromEntries(mcpLayers().map(({ name, d }) => [name, d])),
      have = secrets.values()
    return { all, missing: mcpMissing(all, (n) => Object.hasOwn(have, n), baseEnv()) }
  }
  // A server named duckdock… saved before 0.10.0 (an installed kit's, dock.json's, a stored layer's) is not run: opencode
  // would match it against the allow rules of duckdock's own tools. settings.get's warning names it.
  const named = (n: string) => mcpName.safeParse(n).success
  const reserved = () => [
    ...new Set([kits.mcp(), app().mcp, host().mcp].flatMap((l) => Object.keys(l ?? {}).filter((n) => !named(n)))),
  ]
  // a kit's server the app's or the host's of its name does not stand in for
  const kitOnly = (a: DockSettings['mcp'], h: HostSettings['mcp']) =>
    Object.fromEntries(
      Object.entries(kits.mcp()).filter(([n]) => named(n) && !Object.hasOwn(a ?? {}, n) && !Object.hasOwn(h ?? {}, n)),
    )
  // Every layer's servers, the higher one's over the lower: each with the layer it comes from (the relay's list).
  const mcpLayers = () => {
    const a = app().mcp,
      h = host().mcp
    const layer = (n: string): McpLayer =>
      Object.hasOwn(h ?? {}, n) ? 'host' : Object.hasOwn(a ?? {}, n) ? 'group' : 'kit'
    const kit = Object.entries(kitOnly(a, h)).map(([n, { kit: _, ...d }]) => [n, d] as const)
    return Object.entries({ ...Object.fromEntries(kit), ...a, ...h })
      .filter(([name]) => named(name))
      .map(([name, d]) => ({ name, d, layer: layer(name) }))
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
    tasksOn,
    nativeOn,
    // The matrix in a project, null while its spawn.tasks is off.
    tasksOf: (projectId: ProjectId) => (tasksOn(projectId) ? taskRows(gatedOf(projectId).tasks) : null),
    host, // the host layer alone: settings.get({}).host without the rest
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
    secretLines: (...extra: (Record<string, string> | undefined)[]) =>
      secretLines(...known(), ...extra.map((e) => e ?? {})),

    get(p: Params<'settings.get'>): SettingsView {
      if (p.project === undefined) {
        const [a, h] = [app(), host()],
          { missing } = mcp(),
          run = shared()
        const warning = [
          gone.get('host'),
          secrets.error(),
          ...trackerGaps(),
          ...reserved().map((n) => `MCP server ${n} not run: names starting with duckdock are reserved`),
        ]
          .filter(Boolean)
          .join('; ')
        const fromKits = kitOnly(a.mcp, h.mcp)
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
        effective: {
          ...effective(l.host, l.gated, l.local, { ...l.app, ...(l.app.env && { env: l.shared.env }) }, l.repo),
          ...(l.lineError && { lineError: l.lineError }),
        },
        under: underOf(l.host, l.gated, l.app, l.repo),
        source: l.file.source,
        trust: l.trust,
        ...(l.file.text !== undefined && { fileText: l.file.text }),
        ...(l.file.error && { error: l.file.error }),
        ...(l.file.lineError && { fileLineError: l.file.lineError }),
        ...(fileLayer(l.file.settings) && { file: fileLayer(l.file.settings) }),
        from: layersFrom(l.host, l.gated, l.local, l.app, l.repo),
        ...(warning && { warning }),
      }
    },
    // before: what must be done first, given the settings as they will be (a kits.dir's copy); it throws, nothing is
    // saved. Its end is told whether the save held.
    setHost(p: Params<'settings.setHost'>, before?: (v: HostSettings) => ((saved: boolean) => void) | undefined) {
      refuseRetired(p.patch, 'host')
      const { v, saved } = checked('host', p.patch, (line) => checkHost(merge(host(), typesafeShim(p.patch)), line))
      const end = before?.(v)
      try {
        put('host', v)
        saved()
      } catch (e) {
        end?.(false)
        throw e
      }
      end?.(true)
      return v
    },
    setLabs(p: Params<'settings.labs'>) {
      const was = db.settings('labs').board === true
      put('labs', { board: p.board, artifacts: p.artifacts })
      if (p.board && !was) board.on()
      if (p.board !== was) board.moved()
      return {}
    },
    // What a hub's members get from it: each as a client sent it here, absent when none did.
    copy: () => {
      const { board = false, artifacts = false } = db.settings('labs')
      return {
        ...(db.hasSettings('labs') && { labs: { board, artifacts } }),
        ...(db.hasSettings('dock') && { dock: dock() }),
      }
    },
    // The client's whole dock.json; parsed at the RPC's door (params-schema.ts), a repo's as a local layer is.
    setDock(p: Params<'settings.dock'>) {
      const { dock, unknown } = knownDock(p.dock)
      if (unknown.length)
        console.warn(`duckdock hostd: dock.json keys this hostd does not know, left out: ${unknown.join(', ')}`)
      put('dock', dock)
      for (const k of [...badLine.keys()]) if (k.startsWith('dock')) badLine.delete(k)
      for (const row of db.projects()) observe(row) // a repo's views added or gone: broadcast
      return {}
    },
    // The host group's env and MCP servers, whole (kit-sync, from the kits' source). An empty one goes, as dock.json
    // has none: the app layer shows what the human set.
    setGroup(p: Params<'settings.group'>) {
      const full = (t: object | undefined) => !!t && Object.keys(t).length > 0
      put('group', { ...(full(p.env) && { env: p.env }), ...(full(p.mcp) && { mcp: p.mcp }) })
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
      refuseRetired(patch, 'local')
      const scope = `local:${id}` as const,
        { v, saved } = checked(scope, patch, (line) =>
          checkProject(merge(db.settings(scope), patch), 'local', undefined, line),
        )
      put(scope, v)
      saved()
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
    // The project's release waits while its origin is off the approved one: push, PR, merge, cut, a landing read.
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
    // The project's forge (forges.ts) and a call's context on it (ForgeCx) in cwd, with env (the host env layer): the
    // approved repository (a network origin's host/owner/repo); pin: the call is on it whatever the forge CLI's default.
    forge: (projectId: ProjectId, cwd = '', env: Record<string, string> = {}, pin = false) => {
      const repo = repoKey(approvedRow(projectId))
      const cx: ForgeCx = {
        cwd,
        env,
        repo,
        onOrigin: remoteOf(projectId) === DEFAULT_REMOTE,
        ...(pin && { pin: true }),
      }
      return { f: forgeOf(repo, host().forges), cx }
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
    // A paid next-message suggestion after each turn (AdapterStart.suggest): off by default.
    suggest: () => app().suggest ?? false,
    // The human's send mid-turn: a steer (true) or a queued message.
    steer: () => steersOn(app()),
    // Checkpoints to origin: the host's own table whole, else every host's; off by default.
    checkpoints: () => host().checkpoints ?? app().checkpoints,
    // How long the host keeps a ONCE row and a chat's events: the host's own, else every host's, else RETENTION_DAYS.
    retentionDays: () => host().retentionDays ?? app().retentionDays ?? RETENTION_DAYS,
    // The shell a project's commands run in (scripts, views, the factory's check and release recipe).
    shell: (projectId: ProjectId) => gatedOf(projectId).shell || process.env.SHELL || '/bin/sh',
    defaultPermission: (a: AgentKind, projectId: string) =>
      modeOf(projectId) === 'unsafe' ? 'ask' : host().agents?.[a]?.defaultPermission,
    // A new chat of the agent renews its cache while it waits: the host's own setting; off by default.
    keepWarm: (a: AgentKind) => keepWarmDefault(a, host()),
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
    mcpLayers,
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
