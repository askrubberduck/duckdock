// Where a chat's commands run (Session.box): on another host, in a sandbox, or both. One container for each workspace and
// choice, made at the first box_run, one command at a time. The files go in before each command (box/files.ts) and what
// a command changes stays in there until fresh, but for what take names. The host that runs it is asked the same way
// wherever it is (box/ask.ts): how many run at one time and how long an idle one stays is that host's (box/host.ts).
// A sandbox of the pool stays on one host too, the first that had a place. What its commands change comes back as git
// trees, so that it goes on elsewhere if that host is lost.
import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { traitsOf } from '../../agents.ts'
import { ttlCache } from '../../lib/cache.ts'
import type { Lifetime } from '../../lib/lifetime.ts'
import { errorHead } from '../../lib/redact.ts'
import { quote } from '../../lib/shell-words.ts'
import { Duration } from '../../lib/time.ts'
import { gitDirs, hasRef, symRef, tryGit } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import { untilCut } from '../../node/proc.ts'
import {
  BOX_IMAGE,
  type BoxRun,
  HostError,
  isKind,
  type MachineId,
  noPlace,
  onPool,
  openToAll,
  PACKAGES,
  shutLine,
  type PoolNeed,
  THIS_HOST,
  type Params,
  type Project,
  type ProjectId,
  type Result,
  type Session,
  type SessionId,
  type Workspace,
  type WorkspaceId,
} from '../../protocol.ts'
import { asWorkspaceId } from '../../protocol/ids.ts'
import type { BoxChoice, PeerHost } from '../../schema/settings.ts'
import { type BoxAt, type BoxPort, boxPort, boxState, boxThere } from '../box/ask.ts'
import { type BoxExec, sha } from '../box/engine.ts'
import { hasTree, keep, locksOf, mark, objectsAt, type Part, send, sendEnv, take, treeOf } from '../box/files.ts'
import { turns } from '../box/in-turn.ts'
import type { BoxUse } from '../box/use.ts'
import { readsOnly } from '../db.ts'
import { TOOLS_PATH, autoSetup } from '../heavy/setup.ts'
import { treePath } from '../path.ts'
import { toFile } from '../splice.ts'
import type { Ctx, Deps } from './sessions.ts'

const CALL_MS = 10 * Duration.Minute + 30_000 // one call in all: inside what an agent's MCP client waits (MCP_CALL_SEC)
const RUN_MS = 10 * Duration.Minute // the command's end, then what it takes
const PREP_MS = 45_000 // a call waits this long at least for the container, whatever its command's timeout
const TIMEOUT_SEC = 120
const SETUP_MS = 20 * Duration.Minute
const READY_MS = 8000 // a chat in the pool waits no longer for another host to begin
const QUEUED_MS = Duration.Minute // the same for a command that waits for a place here meanwhile: it loses nothing by it
const WARM_MS = 10 * Duration.Minute
const QUICK_MS = Duration.Hour
const KEEP_MS = Duration.Minute
const LONG_KEEP_MS = 10 * Duration.Minute // an answer that nobody took
const SOME: PoolNeed = { cores: 1, memory: 2 ** 30 } // what a sandbox's first command finds free, on a host picked for it
const KEPT = '$HOME/.duckdock-run'
// $1: the folder, $2: its stderr is its stdout, then the program. Its output goes to files: exec gives the end of it alone.
const WHOLE = `d="${KEPT}"; mkdir -p "$d" && : >"$d/out" && : >"$d/err" && ${TOOLS_PATH}
cd -- "$1" || exit 1; m=$2; shift 2
[ "$m" ] && exec "$@" >"$d/out" 2>&1; exec "$@" >"$d/out" 2>"$d/err"`
const WORK = '/work' // a sandbox's folder: no path of the host's
const LATELY = Duration.Week
const PROJECTS = 3 // that a host of the pool gets ready for, the last ones

const FILL_MS = 40_000 // the ask waits so long: an agent's MCP client gives up at 60 s
// The mark of a prompt (OSC 133;A) tells hostd that no program runs. No rc file of the image's: it may set another one.
const TERM_SHELL = [
  ...['sh', '-c'],
  `m=$(printf '\\033]133;A\\007'); command -v bash >/dev/null && PS1="\\[$m\\]\\w $ " exec bash --norc --noprofile -i; PS1="$m$ " exec sh -i`,
]

// One stream, so the output keeps its order.
const shell = (cmd: string) => ['sh', '-c', 'exec sh -c "$1" 2>&1', 'sh', cmd]
const setupIn = (b: BoxAt, at: string, cmd: string, signal: AbortSignal) =>
  b.exec(shell(at ? `cd ${quote(at)} && ${cmd}` : cmd), { ms: SETUP_MS, signal })

// A container's state, a file on the chat's host: the git tree each repository in it has, by its folder ('' the
// workspace's own), and the lock files its setup ran for. key: the image and setups it was made with. No trees: a send was
// cut. on: the host of a pool's sandbox, none: this one. kept: what the sandbox there had after its last command, by the
// same folders, and the tree that the workspace had then. missed: of that, what is not in kept. dirty: a command ran, and
// what it changed is not in kept yet. anew: BoxRun's, until an answer has told it.
type State = {
  ws: WorkspaceId
  key: string
  trees?: Record<string, string>
  locks: Record<string, string>
  on?: PeerHost
  kept?: Record<string, { tree: string; base: string }>
  missed?: string[]
  dirty?: true
  anew?: { missed?: string[] }
}
type SetPart = Part & { setup?: string }
// The workspace's repositories as they are now. held: the files that git's way gives no container as they are here (treeOf).
async function partsNow(w: Workspace, mods: Ctx, settings: Deps['settings'], tmp: string, auto?: boolean) {
  const parts: SetPart[] = [],
    held: string[] = []
  for (const x of mods.partsOf(w)) {
    const now = await treeOf(x.w.dir, tmp)
    if (!now) throw new HostError('busy', `a merge or a rebase is under way${x.at && ` in ${x.at}`}: finish it first`)
    const setup = settings.effective(x.w.projectId).sandbox?.setup ?? (auto ? await autoSetup(x.w.dir) : undefined)
    parts.push({ dir: x.w.dir, at: x.at, tree: now.tree, ...(setup && { setup }) })
    held.push(...now.held.map((f) => `${x.at}${f}`))
  }
  return { parts, held }
}
// st, if a container of key still has what it says.
async function stillGood(st: State | null, key: string, there: boolean, parts: Part[]) {
  if (!st || st.key !== key || !st.trees || !there) return null
  for (const p of parts) if (st.trees[p.at] && !(await hasTree(p.dir, st.trees[p.at]!))) return null // git's gc took it
  return st
}
// The line that readShut reads is the second one.
const setupFailed = (r: BoxExec, setup: string, shut: string[]) =>
  [
    `the project's setup failed in the container (${r.timedOut ? 'timed out' : `exit ${r.code}`})`,
    ...(shut.length ? [shutLine(shut)] : []),
    `The setup: ${setup}\n${r.output}`,
  ].join('\n')
// The parts' files go in, then the setup of each whose lock files changed. offline: no setup, it would get no packages.
async function fill(
  b: BoxAt,
  st: State,
  parts: SetPart[],
  x: { save: (s: State) => void; tmp: string; signal: AbortSignal; offline: boolean },
) {
  const { trees = {}, ...rest } = st
  if (parts.some((p) => trees[p.at] !== p.tree)) {
    x.save(rest) // cut from here on: the next call makes a new one
    for (const p of parts) await send(b, p, trees[p.at] ?? null, x.tmp, x.signal)
    st = { ...rest, trees: Object.fromEntries(parts.map((p) => [p.at, p.tree])) }
    x.save(st)
  }
  for (const p of parts) {
    if (!p.setup || x.offline) continue
    const locks = await locksOf(p.dir, p.tree)
    if (st.locks[p.at] === locks) continue
    const r = await setupIn(b, p.at, p.setup, x.signal)
    if (r.code !== 0) throw new Error(setupFailed(r, p.setup, b.shut()))
    st.locks[p.at] = locks
    x.save(st)
  }
}

// A call under way: whose, in which container, on which other host, how far it is, and what ends it.
type Run = {
  by?: SessionId // none: an automation's
  box: string
  to?: PeerHost
  ctl: AbortController
  at: 'queue' | 'prepare' | 'run'
  late: boolean
  pool?: true // a program of the pool (boxQuick)
}
type None = Extract<BoxRun, { output: '' }>
function createCalls() {
  const runs = new Set<Run>()
  const inTurn = turns<string>()
  // Of a container's calls, the one past its turn.
  const phase = (box: string) => [...runs].flatMap((r) => (r.box === box && r.at !== 'queue' ? [r.at] : []))[0]
  const why = new Map<string, string>() // a preparation that failed after its call was answered: the next one says it

  // f sets run.at as it goes on, and gives null if the run is late by the time its command would start: the call was
  // answered already. began: as the call came.
  async function call<R>(
    who: Pick<Run, 'by' | 'box' | 'to'>,
    o: { timeoutSec?: number; fresh?: boolean; clean: (s: string) => string },
    // answer: the call's, before f ends: what f still does then holds the next call back.
    f: (run: Run, began: number, answer: (r: R) => void) => Promise<R | null>,
  ): Promise<R | None> {
    const { box } = who
    const told = why.get(box)
    if (told) {
      why.delete(box)
      if (!o.fresh) throw new Error(told) // fresh may be what it asked for
    }
    const began = Date.now(),
      ms = (o.timeoutSec ?? TIMEOUT_SEC) * 1000
    const run: Run = { ...who, ctl: new AbortController(), at: 'queue', late: false }
    runs.add(run)
    const { signal } = run.ctl
    const early = Promise.withResolvers<R>()
    const work = inTurn(box, async () => (run.late || signal.aborted ? null : f(run, began, early.resolve))).finally(
      () => runs.delete(run),
    )
    const none = (state: None['state']): None => ({ state, code: null, output: '' })
    // Behind a call that prepares the container, this one waits for the same preparation.
    const waits = () => run.at === 'queue' && phase(box) !== 'prepare'
    const stopped = () => {
      if (signal.reason instanceof HostError) throw signal.reason
      return none(signal.aborted ? 'stopped' : waits() ? 'waiting' : 'preparing')
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((done) => {
      const end = () => {
        if (run.at === 'run') return
        run.late = true
        done(null)
      }
      timer = setTimeout(end, Math.max(PREP_MS, CALL_MS - ms))
      signal.addEventListener('abort', end, { once: true })
    })
    try {
      const r = await Promise.race([work, late, early.promise])
      if (r) return r
      work.catch((err: Error) => void (signal.aborted || why.set(box, o.clean(err.message))))
      return stopped()
    } catch (err) {
      if (signal.aborted) return stopped()
      throw err instanceof HostError ? err : new Error(o.clean((err as Error).message))
    } finally {
      clearTimeout(timer)
    }
  }
  return { runs, call, turn: inTurn }
}

// f with a place on port's host, which lasts as long as f does.
async function placed<T>(
  port: BoxPort,
  run: Run,
  a: Parameters<BoxPort['place']>[0],
  f: (there: boolean) => Promise<T>,
) {
  const { there, release } = await port.place(a, run.ctl.signal)
  try {
    run.at = 'prepare'
    return await f(there)
  } finally {
    release()
  }
}

// One program for a host that is ready: argv in the folder at of the workspace. merged: its stderr is its stdout.
export type QuickRun = {
  argv: string[]
  at: string
  env: Record<string, string>
  merged: boolean
  signal: AbortSignal
  need?: PoolNeed // none: nobody measured it, so it runs there alone
  cmd: string // what the human of that host sees
  // It waits there for a place, past READY_MS too. claim, right before it begins: false if another host took it.
  claim?: () => boolean
  stay?: boolean // it waits there until the container is ready too
  warm?: true // it runs elsewhere: only a container that is not made yet gets ready
  patience?: number // ms: it waits so long for the container, if that is more than READY_MS
  outs?: string[] // the files and folders of the workspace that come back, if it passes: a build's
}
// ms: with the files. out, err: what it wrote, in files on this host. lost: why its outs are not all here.
export type QuickEnd = { code: number; ms: number; out: string; err?: string; use?: BoxUse; lost?: string }
// A command in an automation's container: with env, within ms.
export type InBox = (command: string, ms: number, env: Record<string, string>) => Promise<BoxExec>

export function createSessionBox(cx: Deps, mods: () => Ctx) {
  const { db, home, must, settings, redact } = cx
  const tmp = join(home, 'tmp'),
    dir = join(home, 'box-state')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = (k: string) => join(dir, `${k}.json`)
  const read = (k: string): State | null => {
    try {
      return JSON.parse(readFileSync(file(k), 'utf8')) as State
    } catch {
      return null
    }
  }
  const save = (k: string, s: State) => writeFileSync(file(k), JSON.stringify(s))
  const objects = (k: string) => join(dir, `${k}.objects`) // of its kept trees
  const drop = (k: string) => {
    rmSync(objects(k), { recursive: true, force: true })
    rmSync(file(k), { force: true })
  }
  const keptIn = <P extends Part>(k: string, p: P): P => ({ ...p, ...objectsAt(p, join(objects(k), sha(p.at))) })
  const complain = (err: unknown) =>
    void (cx.down || console.error(`duckdock hostd: containers: ${errorHead(err, (x) => redact(x))}`))

  const { runs, call, turn } = createCalls()
  const ports = new Map<string, BoxPort>()
  const streamTo = async (to?: PeerHost) => {
    if (!cx.boxes) throw new HostError('disconnected', 'this host runs no containers')
    return cx.boxes(to)
  }
  const portOf = (to?: PeerHost) => {
    const k = to ? `${to.machine} ${to.host ?? ''}` : ''
    return (
      ports.get(k)
      ?? ports
        .set(
          k,
          boxPort(() => streamTo(to)),
        )
        .get(k)!
    )
  }
  const choiceOf = (s: Session): BoxChoice | undefined => db.sessionOpts(s.id).box
  // Its command reaches this host's network, with no ask of the agent's: never for a chat that only reads.
  const mayRun = (s: Session, c: BoxChoice) => c.sandbox || !readsOnly(db.sessionOpts(s.id))

  // Whether the chat's agent gets box_run, and where that runs.
  const boxFor = (s: Session) => {
    const c = choiceOf(s)
    return c && !onPool(c) && mayRun(s, c) ? c : undefined
  }

  // What a sandbox with these projects' code may reach, as the human has it now. image: the one that sandboxes start from
  // is in the making, from the default branch: with no network it gets its packages still.
  const netOf = (l: ProjectId[]) => openToAll(l.map((p) => settings.effective(p).sandbox ?? {}))
  const sitesOf =
    (l: ProjectId[], image = false) =>
    () => {
      const { network, sites } = netOf(l)
      return network === 'all' ? null : new Set([...(network === 'none' && !image ? [] : PACKAGES), ...sites])
    }
  // A task's code is its repositories', and its folder's project has a say too.
  const projectsIn = (w: Workspace) => [
    w.projectId,
    ...mods()
      .partsOf(w)
      .map((x) => x.w.projectId),
  ]

  // The project's image with its default branch's files and setup run. From the default branch alone: what a chat writes on
  // its branch gets into no other workspace's sandbox. No call waits for it: docker takes minutes to store one. The
  // sandbox that finds none runs setup itself, and then has it built for the next ones (build).
  const building = new Map<string, { ctl: AbortController; done: Promise<string | void> }>() // by host and image, as failed
  const failed = ttlCache<true>(Duration.Hour, Infinity) // a setup that fails there is not tried for each sandbox
  type Layer = { image: string; tree: string; locks: string }
  // sandbox: false: for the pool's commands, whose setup may use this host's network, so no sandbox starts from it.
  async function layerOf(
    port: BoxPort,
    host: string,
    w: Pick<Workspace, 'dir' | 'projectId'>,
    image: string,
    setup: string,
    sandbox: boolean,
  ): Promise<{ layer?: Layer; build?: (again?: boolean) => Promise<string | void> }> {
    const o = settings.remote(w.projectId)
    const refs = [await symRef(w.dir, `refs/remotes/${o}/HEAD`), 'refs/heads/main', 'refs/heads/master']
    let at: string | null = null
    for (const r of refs)
      if (!at && r && (await hasRef(w.dir, r))) at = await tryGit(w.dir, ['rev-parse', `${r}^{tree}`])
    if (!at) return {}
    const tree = at,
      locks = await locksOf(w.dir, tree),
      own = sha(w.projectId, image, setup, locks, ...(sandbox ? [] : ['open'])),
      name = `layer-${own}`
    const there = async () => {
      const { tree: had } = await port.image(name)
      return had && (await hasTree(w.dir, had)) ? had : null
    }
    const had = await there()
    if (had) return { layer: { image: name, tree: had, locks } }
    const key = `${host} ${own}`
    const make = async (signal: AbortSignal) => {
      const project = db.project(w.projectId)?.name ?? ''
      const { release } = await port.place({ name, project, sandbox, build: true }, signal)
      const b = port.at(name, { dir: WORK, sandbox, sites: sitesOf([w.projectId], true) })
      try {
        if (await there()) return // another sandbox's build ended meanwhile
        await b.create(image)
        signal.throwIfAborted()
        await b.up()
        await send(b, { dir: w.dir, at: '', tree }, null, tmp, signal)
        const r = await setupIn(b, '', setup, signal)
        signal.throwIfAborted()
        if (r.code !== 0) {
          failed.set(key, true)
          return setupFailed(r, setup, b.shut())
        }
        await b.commit(name, sandbox ? w.projectId : `${w.projectId}-open`, tree)
      } finally {
        await b.remove().finally(release)
      }
    }
    // Gives why it was not made. again: one that failed is tried again.
    const build = async (again?: boolean): Promise<string | void> => {
      if (again) failed.delete(key)
      if (cx.down || failed.get(key)) return
      const at = building.get(key)
      if (at) return at.done
      const ctl = new AbortController()
      const done = make(ctl.signal)
        .catch((err: unknown) => {
          if (ctl.signal.aborted) return
          complain(err)
          return err instanceof Error ? err.message : String(err)
        })
        .finally(() => building.delete(key))
      building.set(key, { ctl, done })
      return done
    }
    return { build }
  }

  // The container up, with the workspace's files as they are now. Gives those that it has not as they are here. quick:
  // null, with nothing done, if it must be made or its setup must run first.
  async function prepare(
    port: BoxPort,
    b: BoxAt,
    k: string,
    w: Workspace,
    // kept: its files come back after its commands (State.kept)
    o: { there: boolean; to?: PeerHost; signal: AbortSignal; auto?: boolean; quick?: boolean; kept?: boolean },
  ) {
    const { signal } = o
    const image = settings.effective(w.projectId).sandbox?.image ?? BOX_IMAGE
    const { parts, held } = await partsNow(w, mods(), settings, tmp, o.auto)
    const key = sha(image, b.dir, ...parts.map((p) => [p.at, p.setup]))
    const was = read(k)
    // of a pool's: one left on a host that it went away from is an old one
    const same = !o.kept || was?.on?.machine === o.to?.machine
    let st = await stillGood(was, key, o.there && same, parts)
    signal.throwIfAborted()
    if (o.quick) {
      if (!st) return null
      for (const p of parts) if (p.setup && st.locks[p.at] !== (await locksOf(p.dir, p.tree))) return null
    }
    let build: (() => Promise<string | void>) | undefined
    const offline = b.sandbox && netOf(projectsIn(w)).network === 'none'
    if (!st) {
      const one = (b.sandbox || o.auto) && w.mode !== 'task' && parts[0]?.setup
      const find = async (): ReturnType<typeof layerOf> =>
        one ? layerOf(port, o.to?.machine ?? '', w, image, one, b.sandbox) : {}
      let { layer, build: make } = await find()
      if (make && offline) {
        const why = await untilCut(make(true), signal) // the sandbox has no other way to its packages
        if (why) throw new Error(why)
        ;({ layer, build: make } = await find())
      }
      build = make
      signal.throwIfAborted()
      const kept = o.kept && was?.key === key ? was.kept : undefined
      if (!kept) drop(k)
      // no trees: until the files are back, each try begins here, wherever it goes
      else save(k, { ...was!, trees: undefined, locks: {}, on: o.to })
      await b.create(layer?.image ?? image, layer && WORK)
      st = { ws: w.id, key, trees: layer ? { '': layer.tree } : {}, locks: layer ? { '': layer.locks } : {} }
      if (o.kept && o.to) st.on = o.to
      if (kept && !(await keptGood(k, kept, parts))) {
        st.anew = { missed: ['all that its commands changed'] } // git's gc took it
        drop(k)
      } else if (kept) {
        // The workspace as it was then, and the changes of the one before; then fill brings what the workspace changed since.
        await b.up()
        for (const p of parts) {
          const { tree, base } = kept[p.at]!
          await send(b, { ...p, tree: base }, st.trees![p.at] ?? null, tmp, signal)
          await send(b, keptIn(k, { ...p, tree }), base, tmp, signal, true)
        }
        st.trees = Object.fromEntries(parts.map((p) => [p.at, kept[p.at]!.base]))
        const missed = was!.missed && { missed: was!.missed }
        st.anew = { ...missed }
        // Here nothing is lost with a host: the container alone has them from now on.
        if (o.to && (await mark(b, parts, signal))) Object.assign(st, { kept, ...missed })
        else drop(k)
      }
      save(k, st)
    }
    await b.up()
    const env = b.sandbox ? [] : await sendEnv(b, parts, tmp, signal)
    await fill(b, st, parts, { save: (x) => save(k, x), tmp, signal, offline })
    const now = read(k)
    if (o.kept && o.to && now?.trees) {
      // What the workspace brought is no change of a command's.
      const kept = now.kept ?? Object.fromEntries(parts.map((p) => [p.at, { tree: p.tree, base: p.tree }]))
      const fresh = !now.kept || (!now.dirty && parts.some((p) => kept[p.at]?.base !== p.tree))
      if (!fresh || (await mark(b, parts, signal))) save(k, { ...now, kept, dirty: true })
    }
    void build?.()
    return held.filter((x) => !env.includes(x))
  }
  const keptGood = async (k: string, kept: NonNullable<State['kept']>, parts: Part[]) => {
    for (const p of parts)
      for (const x of [kept[p.at]?.tree, kept[p.at]?.base])
        if (!x || !(await hasTree(p.dir, x, keptIn(k, p).env))) return false
    return true
  }
  // After a command in a pool's sandbox on another host: its files come here.
  async function keepNow(b: BoxAt, k: string, w: Workspace, signal: AbortSignal) {
    const st = read(k)
    if (!st?.kept || !st.trees) return
    const { trees, kept } = st,
      parts = mods()
        .partsOf(w)
        .map((x) => keptIn(k, { dir: x.w.dir, at: x.at, tree: trees[x.at] ?? '' }))
    if (parts.some((p) => !p.tree || !kept[p.at])) return
    await keep(b, parts, kept, tmp, signal, (now) => {
      const { missed: _, dirty: __, ...rest } = st,
        missed = [...new Set([...(st.missed ?? []).filter((x) => !now.put.has(x)), ...now.missed])].slice(0, 50)
      save(k, {
        ...rest,
        kept: Object.fromEntries(parts.map((p) => [p.at, { tree: now.trees[p.at]!, base: p.tree }])),
        ...(missed.length && { missed }),
      })
    })
  }

  // Where a sandbox of the pool goes. The one that has it already, as long as it answers; else this host if it has a
  // place, else the one with the most free. off: those that failed just now.
  const siteName = (to?: PeerHost) => to?.machine ?? ''
  async function siteOf(hosts: PeerHost[], st: State | null, off: ReadonlySet<string>, signal: AbortSignal) {
    // Its Docker may answer late under load: its hostd alone tells whether the host is there.
    const alive = (h: PeerHost) =>
      streamTo(h)
        .then(boxThere)
        .then(
          (x) => (x.pool === false ? 'left' : true),
          (e: unknown) => !isKind(e, 'disconnected'),
        )
    const roomOf = (h?: PeerHost) =>
      portOf(h)
        .room()
        .catch(() => null)
    const on = st && (st.on ? hosts.find((h) => h.machine === st.on!.machine) : st.trees ? null : undefined) // null: this host
    if (on !== undefined && st && !off.has(siteName(on ?? undefined))) {
      if (!on) return undefined
      for (const end = Date.now() + limits.boxLostMs; ; await Bun.sleep(1000)) {
        signal.throwIfAborted()
        const is = await alive(on)
        if (is === true) return on
        if (is || Date.now() > end) break
      }
    }
    const all = [undefined, ...hosts].filter((h) => !off.has(siteName(h)))
    const spots = await Promise.all(all.map(async (h) => ({ h, room: await roomOf(h) })))
    const able = spots.flatMap(({ h, room }) => (room?.sandbox ? [{ h, room }] : []))
    if (!able.length)
      throw new HostError(
        'refused',
        'no host of the pool can run a sandbox now: tell the human to look in the settings',
      )
    const free = able.filter((x) => !x.room.waiting && !noPlace(x.room, SOME))
    const lines = (x: (typeof able)[number]) => x.room.running + x.room.waiting
    return (
      free.find((x) => !x.h)
      ?? free.toSorted((a, c) => c.room.cores - a.room.cores)[0]
      ?? able.toSorted((a, c) => lines(a) - lines(c))[0]!
    ).h
  }
  // f on one host of the pool after another, until its command begins on one.
  async function onSite<T>(p: ProjectId, run: Run, st: () => State | null, f: (to?: PeerHost) => Promise<T>) {
    const off = new Set<string>(),
      { signal } = run.ctl
    for (;;) {
      const hosts = settings.effective(p).pool === false ? [] : (cx.pool() ?? [])
      const to = await siteOf(hosts, st(), off, signal)
      run.to = to
      try {
        return await f(to)
      } catch (e) {
        const moves = isKind(e, 'disconnected') || isKind(e, 'refused')
        if (!to || !moves || run.at === 'run' || signal.aborted) throw e
        off.add(siteName(to))
        run.at = 'queue'
      }
    }
  }

  const boxName = (w: Workspace) => w.id.replace(/[^\w.-]/g, '-')
  // What the human of the host that runs it sees.
  const projectOf = (w: Workspace, to?: PeerHost) =>
    `${db.project(w.projectId)?.name ?? ''}${to ? ` / ${w.name}` : ''}`.slice(0, 300) || w.name

  // The container of a chat that chose c: of its own for each choice, for two chats of one workspace may have chosen
  // differently. k: its state's file here.
  const nameOf = (w: Workspace, c: BoxChoice) => {
    const sandbox = !!c.sandbox,
      pool = sandbox && !!c.pool,
      name = `${boxName(w)}${pool ? '-pool' : sandbox ? '' : '-open'}`
    return { sandbox, pool, name, k: `${pool ? 'pool' : (c.host?.machine ?? 'here')}-${name}` }
  }
  const its = (s: Session, c: BoxChoice) => {
    const w = mods().liveWs(s.workspace.id)
    mods().holdsHome(w)
    for (const x of mods().partsOf(w))
      if (!gitDirs(x.w.dir)) throw new HostError('refused', 'the workspace must be a git repository')
    const at = mods().dirOf(w),
      { sandbox, pool, name, k } = nameOf(w, c)
    return {
      ...{ w, at, sandbox, pool, k },
      there(to?: PeerHost) {
        const port = portOf(to)
        return {
          port,
          b: port.at(name, { dir: sandbox ? WORK : at, sandbox, sites: sitesOf(projectsIn(w)) }),
          a: { name, project: projectOf(w, to), workspace: w.id, sandbox },
        }
      },
    }
  }
  // A terminal in the container of the chat's commands, ready with the workspace's files. fill brings them again; false:
  // a command holds the container, with the files as of its start.
  async function boxTerm(s: Session, size: { cols: number; rows: number }, signal: AbortSignal) {
    const c = boxFor(s)
    if (!c) throw new HostError('refused', "this chat's commands run in no container now")
    const { w, pool, k, there } = its(s, c)
    // The terminal's end cuts only the wait: a cut preparation stops the container, with the others' terminals.
    const during = <T>(f: (run: Run) => Promise<T>) => {
      const run: Run = { box: k, to: c.host, ctl: new AbortController(), at: 'queue', late: false },
        end = () => void (run.at === 'queue' && run.ctl.abort(signal.reason))
      runs.add(run)
      signal.addEventListener('abort', end, { once: true })
      if (signal.aborted) end()
      return turn(k, async () => (run.ctl.signal.throwIfAborted(), f(run))).finally(() => {
        runs.delete(run)
        signal.removeEventListener('abort', end)
      })
    }
    let held: string[] = []
    const ready = async <T>(run: Run, to: PeerHost | undefined, f: (b: BoxAt) => Promise<T>) => {
      const { port, b, a } = there(to)
      return placed(port, run, a, async (up) => {
        held = (await prepare(port, b, k, w, { there: up, to, signal: run.ctl.signal, kept: pool })) ?? []
        return f(b)
      })
    }
    let on: PeerHost | undefined
    const end = await during((run) => {
      const open = (to?: PeerHost) => ((on = to), ready(run, to, (b) => b.tty(TERM_SHELL, size)))
      return pool ? onSite(s.workspace.projectId, run, () => read(k), open) : open(c.host)
    })
    let filling: Promise<void> | undefined // a failed one stays till a call says why
    return {
      ...{ end, held, box: { sandbox: !!c.sandbox, ...(on && { host: on.name }) } },
      async fill() {
        if (!filling && [...runs].some((r) => r.box === k)) return false
        const late = Bun.sleep(FILL_MS).then(() => true)
        const once = async () => {
          filling ??= during((run) => ready(run, on, async () => {})).then(() => void (filling = undefined))
          const over = await Promise.race([filling, late]).catch((e: unknown) => {
            filling = undefined
            throw e
          })
          if (over)
            throw new HostError('busy', 'nothing is typed: the container still gets ready with the files. Call again')
        }
        if (filling) await once() // it began with the files of an earlier call
        await once()
        return true
      },
    }
  }

  // take writes to the workspace with no ask: only for a chat whose own edits need none.
  const noTake = (s: Session) => {
    const o = db.sessionOpts(s.id)
    if (readsOnly(o) || s.plan) return 'this chat only reads: it takes no file out of the container'
    if (s.permission !== 'bypass')
      return "this chat's edits are asked for: print the file with the command and write it with your own edit tool"
    return null
  }
  // alone: no command goes to this host instead
  const lost = (to: PeerHost, alone: boolean, ran: boolean, pool = false) => {
    if (pool && ran)
      return new HostError(
        'disconnected',
        `no connection to ${to.name}: the command stopped there, and duckdock does not run it again. The next box_run may be on another host, with the files as they were before this command, but for what the next answer names`,
      )
    const why = ran
      ? 'the command stopped there, and duckdock does not run it again'
      : alone
        ? 'the command did not run. Do not run it with your own shell: tell the human'
        : 'the command did not run. Decide yourself whether to run it with your own shell on this host, and say so'
    return new HostError('disconnected', `no connection to ${to.name}: ${why}`)
  }

  // For an agent whose MCP client gives up early: a call answers in time, and the same call again waits on for the answer.
  type Long = { work: Promise<BoxRun>; began: number; ended?: number }
  const longs = new Map<SessionId, Map<string, Long>>() // by the call's input: each answer waits for its own call
  async function inParts(id: SessionId, key: string, start: () => Promise<BoxRun>): Promise<BoxRun> {
    const its = longs.get(id) ?? new Map<string, Long>(),
      now = Date.now()
    longs.set(id, its)
    for (const [k, x] of its) if (x.ended && now - x.ended > LONG_KEEP_MS) its.delete(k)
    let l = its.get(key)
    if (!l) {
      if ([...its.values()].some((x) => !x.ended)) return { state: 'waiting', code: null, output: '' }
      const mine: Long = (l = { work: start(), began: now }),
        ended = () => void (mine.ended = Date.now())
      its.set(key, mine)
      mine.work.then(ended, ended)
    }
    const { work, began, ended: old } = l
    let timer: Timer | undefined
    const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), limits.boxAnswerMs)))
    const drop = () => its.get(key) === l && its.delete(key)
    try {
      const r = await Promise.race([work, late])
      if (!r) return { state: 'running', code: null, output: '' }
      drop()
      return old && 'host' in r ? { ...r, ago: now - began } : r
    } catch (e) {
      drop()
      throw e
    } finally {
      clearTimeout(timer)
    }
  }

  const left = new Set<BoxAt>() // the containers of runs that ended with no way to their host
  const api = {
    // Whether the other host answers, before an automation makes a chat for it.
    async boxReach(c: BoxChoice) {
      if (c.host) await boxState(await streamTo(c.host))
    },
    async boxRun(p: Params<'box.run'>): Promise<Result<'box.run'>> {
      const s = must(mods().caller(p.token))
      const c = choiceOf(s)
      if (!c || onPool(c))
        throw new HostError('refused', "this chat's commands run on its own host: use your own shell")
      if (!mayRun(s, c) || (s.plan && !c.sandbox))
        throw new HostError('refused', 'this chat only reads: it runs commands in a sandbox alone')
      const { w, at, sandbox, pool, k, there: thereOn } = its(s, c)
      const names = p.take ?? []
      const no = names.length ? noTake(s) : null
      if (no) throw new HostError('refused', no)
      const bad = names.find((x) => !treePath(x))
      if (bad) throw new HostError('refused', `take: ${bad} is no path inside the workspace, outside .git`)

      const clean = (x: string) => redact(x, mods().liveSecrets(s.id))
      const who = { by: s.id, box: k, to: c.host }
      const start = () =>
        call<Ran>(who, { ...p, clean }, async (run, began, answer) => {
          if (!pool) return ranOn(c.host, run, began, answer)
          if (p.fresh) drop(k)
          return onSite(
            s.workspace.projectId,
            run,
            () => read(k),
            (to) => ranOn(to, run, began, answer),
          )
        })
      const { token: _, ...input } = p
      return traitsOf(s.agent).longMcp ? start() : inParts(s.id, JSON.stringify([k, input]), start)
      type Ran = Exclude<BoxRun, None>
      async function ranOn(to: PeerHost | undefined, run: Run, began: number, answer: (r: Ran) => void) {
        const { signal } = run.ctl
        const { port, b, a } = thereOn(to)
        return placed(port, run, a, async (there): Promise<Ran | null> => {
          const t0 = Date.now()
          const held = (await prepare(port, b, k, w, { there: there && !p.fresh, to, signal, kept: pool })) ?? []
          if (run.late || signal.aborted) return null
          run.at = 'run'
          const t1 = Date.now()
          const ms = Math.min((p.timeoutSec ?? TIMEOUT_SEC) * 1000, began + RUN_MS - t1)
          b.shut() // its setup's
          const r = await b.exec(shell(p.command), { ms, signal })
          const shut = b.shut()
          const t2 = Date.now()
          const cut = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, began + CALL_MS - t2))])
          const files =
            names.length && r.code !== null
              ? await take(b, at, names, tmp, cut).catch((err: Error) => {
                  if (cut.aborted) return { taken: [], refused: ['the files did not come in time'] }
                  return { taken: [], refused: [err.message] }
                })
              : { taken: [], refused: [] }
          const some = (l: string[]) => l.slice(0, 50).map(clean),
            st = pool ? read(k) : null,
            anew = st?.anew
          const got: Ran = {
            state: signal.aborted ? 'stopped' : r.timedOut ? 'timeout' : 'done',
            host: to?.name ?? THIS_HOST,
            sandbox,
            code: r.code,
            output: clean(r.output),
            ms: { command: t2 - t1, files: t1 - t0 + Date.now() - t2 },
            ...(files.taken.length && { taken: files.taken.map(clean) }),
            ...(files.refused.length && { refused: some(files.refused) }),
            ...(held.length && { held: some(held) }),
            ...(shut.length && { shut }),
            ...(anew && { anew: anew.missed ? { missed: some(anew.missed) } : {} }),
          }
          if (st?.anew) {
            const { anew: _, ...rest } = st
            save(k, rest)
          }
          if (pool && to) {
            answer(got) // the agent waits for none of it
            await keepNow(b, k, w, AbortSignal.any([signal, AbortSignal.timeout(KEEP_MS)])).catch(complain)
          }
          return got
        }).catch((err: unknown) => {
          if (to && isKind(err, 'disconnected') && !signal.aborted && (!pool || run.at === 'run'))
            throw lost(to, sandbox || !!db.sessionOpts(s.id).automation, run.at === 'run', pool)
          throw err
        })
      }
    },

    // An automation's run (automation/actions.ts): f in a new container where c says, with the project's files as git sees
    // them now. It goes as f ends, with all that f changed.
    async boxOnce<T>(p: Project, c: BoxChoice, f: (box: InBox) => Promise<T>): Promise<T> {
      const name = `auto${randomBytes(8).toString('hex')}`
      const w: Workspace = {
        id: asWorkspaceId(name),
        projectId: p.id,
        name: p.name,
        repoPath: p.path,
        dir: p.path,
        mode: 'worktree',
        branch: null,
        baseBranch: null,
      }
      mods().holdsHome(w)
      const sandbox = !!c.sandbox
      const run: Run = { box: name, to: c.host, ctl: new AbortController(), at: 'queue', late: false },
        { signal } = run.ctl
      runs.add(run)
      const on = (to?: PeerHost) => {
        const port = portOf(to),
          b = port.at(name, { dir: sandbox ? WORK : p.path, sandbox, sites: sitesOf(projectsIn(w)) })
        return placed(port, run, { name, project: p.name || p.id, sandbox }, async () => {
          try {
            await prepare(port, b, name, w, { there: false, to, signal })
            run.at = 'run'
            return await f(async (command, ms, env) => {
              b.shut()
              const r = await b.exec(shell(command), { env, ms, signal })
              signal.throwIfAborted()
              const shut = b.shut()
              return shut.length ? { ...r, output: `${r.output}\nduckdock: ${shutLine(shut)}\n` } : r
            })
          } finally {
            await b.remove().catch(() => left.add(b)) // the sweep tries again
            drop(name)
          }
        })
      }
      try {
        return await (c.pool ? onSite(p.id, run, () => null, on) : on(c.host))
      } catch (err) {
        const { to } = run
        if (!to || !isKind(err, 'disconnected') || signal.aborted) throw err
        const what = run.at === 'run' ? 'the command stopped there' : 'the command did not run'
        throw new HostError('disconnected', `no connection to ${to.name}: ${what}`)
      } finally {
        runs.delete(run)
      }
    },
  }

  // The pool (sessions/heavy.ts): one program of the chat on another host, if its container there is ready and free. If not,
  // null, and it gets ready for the next one. An error past the program's start is of kind unknown: it may have run.
  const cold = ttlCache<true>(30 * Duration.Minute, Infinity) // one that could not get ready
  const warming = new Map<string, Promise<boolean>>() // true: it is ready
  async function boxQuick(s: Session, to: PeerHost, x: QuickRun): Promise<QuickEnd | null> {
    const until = Date.now() + (x.patience ?? 0)
    const r = await quickNow(s, to, x)
    const left = until - Date.now()
    const warm = !r && (x.stay || left > 0) && !x.signal.aborted && warming.get(`${to.machine}-${s.workspace.id}`)
    if (!warm) return r
    const cut = Promise.withResolvers<false>(),
      end = () => cut.resolve(false),
      timer = x.stay ? undefined : setTimeout(end, left)
    x.signal.addEventListener('abort', end, { once: true })
    const ready = await Promise.race([warm, cut.promise]).finally(() => {
      clearTimeout(timer)
      x.signal.removeEventListener('abort', end)
    })
    return ready && !x.signal.aborted ? quickNow(s, to, { ...x, patience: until - Date.now() }) : null
  }
  // The setup of a new container runs once for all the project's workspaces: those that come meanwhile wait for its image.
  // They wait without a place: the image's own work needs one.
  async function imageFirst(port: BoxPort, to: PeerHost, w: Workspace) {
    if (w.mode === 'task' || read(`${to.machine}-${boxName(w)}-auto`)) return
    const { sandbox } = settings.effective(w.projectId),
      setup = sandbox?.setup ?? (await autoSetup(mods().dirOf(w)))
    if (setup) await (await layerOf(port, to.machine, w, sandbox?.image ?? BOX_IMAGE, setup, false)).build?.()
  }
  async function quickNow(s: Session, to: PeerHost, x: QuickRun): Promise<QuickEnd | null> {
    const w = mods().liveWs(s.workspace.id)
    if (s.plan || !mayRun(s, { host: to })) return null
    for (const p of mods().partsOf(w)) if (!gitDirs(p.w.dir)) return null
    mods().holdsHome(w)
    // Its own container: its setup may be another one (autoSetup).
    const name = `${boxName(w)}-auto`,
      k = `${to.machine}-${name}`,
      port = portOf(to),
      b = port.at(name, { dir: mods().dirOf(w), sandbox: false })
    if ([...runs].some((r) => r.box === k)) return null
    const files: string[] = []
    let busy: Promise<unknown> = Promise.resolve() // what still works in the container past a cut
    // begun ends the wait of ms.
    const go = async <T>(
      ms: number,
      by: SessionId | undefined,
      more: Pick<Parameters<BoxPort['place']>[0], 'need' | 'cmd'>,
      f: (run: Run, there: boolean, begun: () => void) => Promise<T>,
    ) => {
      const run: Run = {
        box: k,
        to,
        ctl: new AbortController(),
        at: 'queue',
        late: false,
        pool: true,
        ...(by && { by }),
      }
      const end = () => run.ctl.abort(x.signal.reason)
      if (by) x.signal.addEventListener('abort', end, { once: true })
      let timer: Timer | undefined
      const begun = () => clearTimeout(timer),
        start = (ms: number) =>
          void (timer = setTimeout(
            () => run.ctl.abort(new HostError('disconnected', 'the host was not ready in time')),
            ms,
          ))
      const waits = by && x.claim
      if (!waits) start(ms)
      runs.add(run)
      const a = { name, project: projectOf(w, to), workspace: w.id, sandbox: false, ...more }
      try {
        return await placed(port, run, a, (there) => (waits && start(QUEUED_MS), f(run, there, begun)))
      } finally {
        begun()
        x.signal.removeEventListener('abort', end)
        const free = () => runs.delete(run)
        busy.then(free, free)
      }
    }
    let began = Date.now()
    const its = { need: x.need ?? { cores: 1 }, cmd: x.cmd }
    const program = async (run: Run, there: boolean, begun: () => void) => {
      const { signal } = run.ctl
      const cut = new Promise<never>((_, no) =>
        signal.addEventListener('abort', () => no(signal.reason), { once: true }),
      )
      cut.catch(() => {})
      const ready = prepare(port, b, k, w, { there, to, signal, auto: true, quick: true })
      busy = ready
      if (!(await Promise.race([ready, cut]))) return null
      signal.throwIfAborted()
      if (x.claim && !x.claim()) return null
      begun()
      if (x.claim) began = Date.now() // its wait is no time of the command's
      run.at = 'run'
      try {
        const argv = ['sh', '-c', WHOLE, 'sh', x.at || '.', x.merged ? '1' : '', ...x.argv]
        const outs = x.outs ?? []
        // What a build left is there for no other command: here it may be another one by now.
        const clear = async () => {
          if (outs.length)
            await b.exec(['rm', '-rf', '--', ...outs.map((f) => `./${f}`)], { ms: Duration.Minute, signal })
        }
        await clear()
        const r = await b.exec(argv, { env: x.env, ms: QUICK_MS, signal })
        if (r.code === null) throw new Error(signal.aborted ? 'the chat stopped it' : 'it ran too long')
        const get = async (what: 'out' | 'err') => {
          const file = join(tmp, `heavy-${randomBytes(6).toString('hex')}`)
          files.push(file)
          await toFile(file, await b.out(['sh', '-c', `cat "${KEPT}/${what}"`], new Blob([]), signal))
          return file
        }
        const out = await get('out'),
          err = x.merged ? undefined : await get('err')
        let lost: string | undefined
        if (outs.length && r.code === 0) {
          const { taken, refused } = await take(b, b.dir, outs, tmp, signal).catch((e: Error) => {
            if (isKind(e, 'disconnected')) throw e
            return { taken: [], refused: [e.message] } // too many files: it builds here
          })
          signal.throwIfAborted()
          lost = refused[0] ?? (taken.length ? undefined : 'it left no file')
        }
        await clear()
        return {
          ...{ code: r.code, ms: Date.now() - began, out },
          ...(err && { err }),
          ...(lost && { lost }),
          ...(r.use && { use: r.use }),
        }
      } catch (err) {
        for (const f of files) rmSync(f, { force: true })
        const why = isKind(err, 'disconnected')
          ? 'the connection was lost'
          : redact((err as Error).message, mods().liveSecrets(s.id))
        throw new HostError('unknown', `${why} while the command ran on ${to.name}; duckdock does not run it again`)
      }
    }
    if (x.warm && read(k)) return null
    const r = x.warm ? null : await go(Math.max(READY_MS, x.patience ?? 0), s.id, its, program)
    const id = `${to.machine}-${w.id}`
    if (
      !r
      && !x.signal.aborted
      && !cold.get(k)
      && !cx.down
      && !warming.has(id)
      && ![...runs].some((x) => x.box === k)
    ) {
      const warm = streamTo(to)
        .then(boxThere)
        .then((x) => {
          if (x.pool === false) throw new HostError('refused', `${to.name} gives nothing to the pool`)
          return imageFirst(port, to, w)
        })
        .then(() =>
          // No measure: a usual share, for it would else wait until that host is free, and then hold all of it.
          go(WARM_MS, undefined, its.need.memory === undefined ? {} : { need: its.need }, (run, there) =>
            prepare(port, b, k, w, { there, to, signal: run.ctl.signal, auto: true }),
          ),
        )
        .then(
          () => true,
          (err: unknown) => (cold.set(k, true), complain(err), false),
        )
        .finally(() => warming.delete(id))
      warming.set(id, warm)
    }
    return r
  }

  // What a workspace that is gone left here, and the hosts that no chat and no automation picks any more: each lets this
  // one go.
  const picked = () => [...db.boxHosts(), ...cx.boxPicks()]
  const use = (to: PeerHost) => {
    const { used = [] } = db.settings('boxHosts')
    if (used.some((x) => x.machine === to.machine && x.host === to.host)) return
    db.setSettings('boxHosts', { used: [...used.filter((x) => x.machine !== to.machine), to] })
  }
  const asked = ttlCache<true>(10 * Duration.Minute, Infinity) // one that does not answer
  // A host of the pool gets the images of the last projects before a chat needs them: a new host at once, the others
  // once their default branch has other packages.
  const looked = ttlCache<true>(Duration.Hour, Infinity)
  async function ready() {
    for (const to of cx.pool() ?? [])
      for (const id of mods()
        .heavyProjects(Date.now() - LATELY)
        .slice(0, PROJECTS)) {
        const p = db.project(id),
          k = `${to.machine} ${id}`
        const { sandbox, pool } = settings.effective(id)
        if (cx.down || !p || pool === false || looked.get(k) || !gitDirs(p.path)) continue
        looked.set(k, true)
        const setup = sandbox?.setup ?? (await autoSetup(p.path))
        if (!setup) continue
        const w = { dir: p.path, projectId: id }
        try {
          if ((await boxThere(await streamTo(to))).pool === false) continue
          void (await layerOf(portOf(to), to.machine, w, sandbox?.image ?? BOX_IMAGE, setup, false)).build?.()
        } catch (e) {
          looked.delete(k)
          if (!isKind(e, 'disconnected')) complain(e)
        }
      }
  }
  async function sweep() {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue
      const k = f.replace(/\.json$/, ''),
        ws = read(k)?.ws,
        w = ws && db.workspace(ws)
      if ((!w || w.archivedAt) && ![...runs].some((r) => r.box === k)) drop(k)
    }
    for (const b of left)
      await b.remove().then(
        () => left.delete(b),
        () => {},
      )
    const picks = (m: MachineId) => picked().some((x) => x.machine === m)
    picked().forEach(use) // a chat that came back from the archive too
    for (const to of db.settings('boxHosts').used ?? []) {
      const { machine } = to
      if (picks(machine) || asked.get(machine) || [...runs].some((r) => r.to?.machine === machine)) continue
      asked.set(machine, true)
      const gone = await portOf(to)
        .leave()
        .then(
          () => true,
          (err: unknown) => isKind(err, 'refused'), // it had let this one go itself
        )
      if (cx.down) return
      asked.delete(machine)
      if (!gone) asked.set(machine, true)
      else if (!picks(machine))
        db.setSettings('boxHosts', { used: (db.settings('boxHosts').used ?? []).filter((x) => x.machine !== machine) })
    }
  }

  return {
    api,
    boxTerm,
    // the terminals': key: its container's
    boxed(s: Session) {
      const c = boxFor(s)
      return c && { sandbox: !!c.sandbox, key: nameOf(mods().liveWs(s.workspace.id), c).k }
    },
    boxQuick,
    async filesNow(s: Session) {
      const all = await Promise.all(
        mods()
          .partsOf(mods().liveWs(s.workspace.id))
          .map((x) => treeOf(x.w.dir, tmp)),
      )
      return all.some((x) => !x) ? null : all.map((x) => x!.tree).join(' ')
    },
    // A chat of before 0.16.0 names its hosts itself: they hold until the pool has a host.
    boxPool(s: Session) {
      const c = choiceOf(s)
      if (!onPool(c) || settings.effective(s.workspace.projectId).pool === false) return undefined
      const all = cx.pool()
      return all?.length ? all : (c?.auto ?? [])
    },
    // What a host of the pool has for one more command; null: it does not answer, or gives nothing to the pool.
    // undefined: it cannot say, and its place counts by its own limit.
    boxRoom: (to: PeerHost) =>
      portOf(to)
        .room()
        .catch((e: unknown) => (isKind(e, 'disconnected') || isKind(e, 'refused') ? null : undefined)),
    boxSweep: (life: Lifetime) => {
      life.every(limits.boxTickMs, () => void sweep().then(ready).catch(complain), { name: 'boxes of chats' })
      life.add(() => {
        for (const c of [...[...runs].map((r) => r.ctl), ...[...building.values()].map((b) => b.ctl)]) c.abort()
        for (const p of ports.values()) p.stop()
      })
    },
    boxFor,
    // What of it the agent gets at its start: the tool, or the wrappers of the pool.
    boxWay(s: Session): 'tool' | 'auto' | undefined {
      if (onPool(choiceOf(s))) return readsOnly(db.sessionOpts(s.id)) ? undefined : 'auto'
      return boxFor(s) && 'tool'
    },
    // The human chose it for a chat: the host is told once no chat picks it.
    boxPicked(c: BoxChoice | undefined) {
      if (c?.host) use(c.host)
      c?.auto?.forEach(use)
    },
    // The human stopped the chat's turn: its command ends too.
    boxStop(id: SessionId) {
      longs.delete(id)
      for (const r of runs) if (r.by === id) r.ctl.abort(r.pool && new HostError('unknown', 'the chat stopped it'))
    },
  }
}
