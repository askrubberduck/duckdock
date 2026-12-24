// A workspace's sandbox: one for all its chats, made at the first sandbox_run. This module owns its life: one command at
// a time, so many at once, stopped when idle, gone with its workspace. Its files are sandbox-files.ts', the containers
// sandbox-docker.ts'. What a command changes in there stays in there until fresh.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ttlCache } from '../cache.ts'
import type { Lifetime } from '../lifetime.ts'
import {
  HostError,
  type Params,
  type ProjectId,
  type Result,
  SANDBOX_IMAGE,
  type SandboxLimits,
  sandboxLimits,
  type Session,
  type SessionId,
  type Workspace,
  type WorkspaceId,
} from '../protocol.ts'
import { quote } from '../shell-words.ts'
import { readsOnly } from './db.ts'
import { gitDirs, hasRef, symRef, tryGit } from './git.ts'
import { limits } from './limits.ts'
import { treePath } from './path.ts'
import { errorHead } from './redact.ts'
import { dockerEngine, type SandboxBox, type SandboxEngine, sha } from './sandbox-docker.ts'
import { hasTree, locksOf, type Part, send, take, treeOf } from './sandbox-files.ts'
import type { Ctx, Deps } from './sessions.ts'

const CALL_MS = 630_000 // one call in all: inside what an agent's MCP client waits (MCP_CALL_SEC)
const PREP_MS = 45_000 // a call waits this long at least for the sandbox, whatever its command's timeout
const TIMEOUT_SEC = 120
const SETUP_MS = 20 * 60_000

// One stream, so the output keeps its order.
const shell = (cmd: string) => ['sh', '-c', 'exec sh -c "$1" 2>&1', 'sh', cmd]

// A sandbox's state, a file on this host: the git tree each repository in it has, by its folder ('' the workspace's
// own), and the lock files its setup ran for. key: the image and setups it was made with. No trees: a send was cut.
type State = { key: string; trees?: Record<string, string>; locks: Record<string, string> }
type SetPart = Part & { setup?: string }

export function createSandbox(cx: Deps, mods: () => Ctx) {
  const { db, home, must, settings, redact } = cx
  const dir = join(home, 'sandbox')
  const tmp = join(home, 'tmp')
  const conf = () => settings.host().sandbox

  // This hostd's id on its containers: another hostd on the same engine has another.
  let own: string | undefined
  const ownId = () => {
    if (own) return own
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const f = join(dir, 'id')
    if (!existsSync(f)) writeFileSync(f, randomBytes(6).toString('hex'), { mode: 0o600 })
    return (own = readFileSync(f, 'utf8').trim())
  }
  const engines = new Map<string, SandboxEngine>()
  const engineOf = (url: string) =>
    engines.get(url) ?? engines.set(url, dockerEngine({ id: ownId(), engine: url, home })).get(url)!
  const engine = () => engineOf(conf()?.engine ?? '')
  const nameOf = (w: WorkspaceId) => `duckdock-${ownId()}-${w.replace(/[^\w.-]/g, '-')}`

  // The engines that may hold something of this hostd's, one a line: without the file no docker runs here.
  const usedFile = join(dir, 'used')
  const used = () => (existsSync(usedFile) ? readFileSync(usedFile, 'utf8').split('\n').slice(0, -1) : [])
  const setUsed = (l: string[]) =>
    l.length ? writeFileSync(usedFile, l.map((x) => `${x}\n`).join('')) : rmSync(usedFile, { force: true })

  const stateFile = (name: string) => join(dir, `${name}.json`)
  const readState = (name: string): State | null => {
    try {
      return JSON.parse(readFileSync(stateFile(name), 'utf8')) as State
    } catch {
      return null
    }
  }
  const saveState = (name: string, s: State) => writeFileSync(stateFile(name), JSON.stringify(s))

  const complain = (err: unknown) => console.error(`duckdock hostd: sandboxes: ${errorHead(err, (x) => redact(x))}`)

  // One thing at a time in each workspace's sandbox.
  const tails = new Map<WorkspaceId, Promise<unknown>>()
  function inTurn<T>(id: WorkspaceId, f: () => Promise<T>): Promise<T> {
    const next = (tails.get(id) ?? Promise.resolve()).then(f)
    const tail: Promise<unknown> = next.catch(() => {}).finally(() => void (tails.get(id) === tail && tails.delete(id)))
    tails.set(id, tail)
    return next
  }

  // A call under way in a workspace: whose, on which engine, how far it is, and what ends it. busy: those past
  // their turn, one a workspace.
  type Run = {
    by: SessionId
    ws: WorkspaceId
    url: string
    ctl: AbortController
    at: 'queue' | 'prepare' | 'run'
    late: boolean
  }
  const runs = new Set<Run>()
  // Of a workspace's calls, the one past its turn.
  const phase = (id: WorkspaceId) => [...runs].flatMap((r) => (r.ws === id && r.at !== 'queue' ? [r.at] : []))[0]
  const busy = new Set<WorkspaceId>()
  const freed = new Set<() => void>()
  const boot = Date.now()
  // Its state file's time, which leave sets: a restart of hostd forgets no idle sandbox.
  const usedAt = (id: WorkspaceId) => statSync(stateFile(nameOf(id)), { throwIfNoEntry: false })?.mtimeMs ?? boot

  // p, or signal's abort before it: what p does goes on.
  const orAbort = <T>(p: Promise<T>, signal: AbortSignal) =>
    new Promise<T>((done, fail) => {
      const end = () => fail(signal.reason as Error)
      if (signal.aborted) end()
      signal.addEventListener('abort', end, { once: true })
      p.then(done, fail).finally(() => signal.removeEventListener('abort', end))
    })
  // A place among the max that run: an idle sandbox stops for it, else it waits for a busy one's end.
  // One at a time: a sandbox that place stops is not one that another call has just taken.
  let placing: Promise<unknown> = Promise.resolve()
  function place(id: WorkspaceId, max: number, e: SandboxEngine, signal: AbortSignal) {
    const next = placing.then(() => placeNow(id, max, e, signal))
    placing = next.catch(() => {})
    return orAbort(next, signal)
  }
  async function placeNow(id: WorkspaceId, max: number, e: SandboxEngine, signal: AbortSignal) {
    while (busy.size >= max) await orAbort(new Promise<void>((done) => freed.add(done)), signal)
    signal.throwIfAborted()
    busy.add(id)
    const boxes = await e.boxes()
    const idle = boxes
      .flatMap((b) =>
        b.up && b.workspace && !busy.has(b.workspace) ? [{ name: b.name, at: usedAt(b.workspace) }] : [],
      )
      .sort((a, b) => a.at - b.at)
    for (const b of idle.slice(0, Math.max(0, idle.length + busy.size - max))) await e.down(b.name)
    return boxes
  }
  const leave = (id: WorkspaceId) => {
    busy.delete(id)
    const f = stateFile(nameOf(id)),
      now = new Date()
    if (existsSync(f)) utimesSync(f, now, now)
    for (const f of freed) f()
    freed.clear()
  }

  const setupIn = (
    e: SandboxEngine,
    name: string,
    at: string,
    cmd: string,
    env: Record<string, string>,
    signal: AbortSignal,
  ) => e.exec(name, shell(at ? `cd ${quote(at)} && ${cmd}` : cmd), { env, ms: SETUP_MS, signal })

  // The project's shared layer: its image with the default branch's files and setup run. From the default branch alone:
  // what a chat writes on its branch gets into no other workspace's sandbox. No call waits for it: docker takes minutes
  // to store one. The sandbox that finds none runs setup itself, and then has it built for the next ones (build).
  type Layer = { image: string; tree: string; locks: string }
  type Build = { url: string; ctl: AbortController; project: ProjectId; name: string }
  const building = new Map<string, Build>() // by engine and tag, as failed
  let builds: Promise<unknown> = Promise.resolve() // one at a time: they come on top of max
  const failed = ttlCache<true>(60 * 60_000, Infinity) // a setup that fails there is not tried for each sandbox
  async function layerOf(
    e: SandboxEngine,
    w: Workspace,
    image: string,
    setup: string,
    l: SandboxLimits,
  ): Promise<{ layer?: Layer; build?: () => void }> {
    const o = settings.remote(w.projectId)
    const refs = [await symRef(w.dir, `refs/remotes/${o}/HEAD`), 'refs/heads/main', 'refs/heads/master']
    let at: string | null = null
    for (const r of refs)
      if (!at && r && (await hasRef(w.dir, r))) at = await tryGit(w.dir, ['rev-parse', `${r}^{tree}`])
    if (!at) return {}
    const tree = at,
      locks = await locksOf(w.dir, tree)
    const tag = `duckdock-sandbox:${sha(ownId(), w.projectId, image, setup, locks)}`
    const there = async () => {
      const had = (await e.labels(tag))?.['duckdock.tree']
      return had && (await hasTree(w.dir, had)) ? had : null
    }
    const had = await there()
    if (had) return { layer: { image: tag, tree: had, locks } }
    const key = `${e.url} ${tag}`
    const name = nameOf(w.id).replace(/[^-]+$/, `layer-${tag.slice(-12)}`)
    const make = async (signal: AbortSignal) => {
      if (signal.aborted || (await there())) return // another sandbox's build ended meanwhile
      try {
        await e.create(name, image, null, l)
        signal.throwIfAborted()
        const env = await e.up(name, l)
        await send(e, name, { dir: w.dir, at: '', tree }, null, tmp, signal)
        const r = await setupIn(e, name, '', setup, env, signal)
        signal.throwIfAborted()
        if (r.code !== 0) return void failed.set(key, true)
        if (await low(e, name)) throw noRoom() // docker pauses it from here on: guard cannot ask it
        await e.commit(name, tag, { 'duckdock.project': w.projectId, 'duckdock.tree': tree })
        await e.prune(['duckdock.project', w.projectId], tag)
      } finally {
        await e.remove(name)
      }
    }
    const build = () => {
      if (cx.down || failed.get(key) || building.has(key)) return
      const ctl = new AbortController()
      building.set(key, { url: e.url, ctl, project: w.projectId, name })
      builds = builds
        .then(() => make(ctl.signal))
        .catch((err) => ctl.signal.aborted || complain(err))
        .finally(() => building.delete(key))
    }
    return { build }
  }

  // The workspace's sandbox, up and with the workspace's files as they are now. Its processes' env.
  async function prepare(
    e: SandboxEngine,
    boxes: SandboxBox[],
    w: Workspace,
    l: SandboxLimits,
    fresh: boolean,
    signal: AbortSignal,
  ) {
    if (!used().includes(e.url)) setUsed([...used(), e.url])
    awake.add(e.url)
    const name = nameOf(w.id)
    const image = settings.effective(w.projectId).sandbox?.image ?? SANDBOX_IMAGE
    const parts: SetPart[] = [],
      held: string[] = []
    for (const x of mods().partsOf(w)) {
      const now = await treeOf(x.w.dir, tmp)
      if (!now) throw new HostError('busy', `a merge or a rebase is under way${x.at && ` in ${x.at}`}: finish it first`)
      const setup = settings.effective(x.w.projectId).sandbox?.setup
      parts.push({ dir: x.w.dir, at: x.at, tree: now.tree, ...(setup && { setup }) })
      held.push(...now.held.map((f) => `${x.at}${f}`))
    }
    const key = sha(e.url, image, ...parts.map((p) => [p.at, p.setup]))
    let st = fresh ? null : readState(name)
    if (st && (st.key !== key || !st.trees || !boxes.some((b) => b.name === name))) st = null
    for (const p of parts) if (st?.trees?.[p.at] && !(await hasTree(p.dir, st.trees[p.at]!))) st = null // git's gc took it
    signal.throwIfAborted()
    let build: (() => void) | undefined
    if (!st) {
      const one = w.mode !== 'task' && parts[0]?.setup
      const x = one ? await layerOf(e, w, image, one, l) : {},
        { layer } = x
      build = x.build
      signal.throwIfAborted()
      rmSync(stateFile(name), { force: true })
      await e.create(name, layer?.image ?? image, w.id, l)
      st = { key, trees: layer ? { '': layer.tree } : {}, locks: layer ? { '': layer.locks } : {} }
      saveState(name, st)
    }
    const env = await e.up(name, l)
    if (full.has(e.url)) {
      if (await low(e, name)) {
        await e.down(name)
        throw noRoom()
      }
      full.delete(e.url)
    }
    const { trees = {}, ...rest } = st
    if (parts.some((p) => trees[p.at] !== p.tree)) {
      saveState(name, rest) // cut from here on: the next call makes a new one
      for (const p of parts) await send(e, name, p, trees[p.at] ?? null, tmp, signal)
      st = { ...rest, trees: Object.fromEntries(parts.map((p) => [p.at, p.tree])) }
      saveState(name, st)
    }
    for (const p of parts) {
      if (!p.setup) continue
      const locks = await locksOf(p.dir, p.tree)
      if (st.locks[p.at] === locks) continue
      const r = await setupIn(e, name, p.at, p.setup, env, signal)
      if (r.code !== 0)
        throw new Error(
          `the project's sandbox setup failed (${r.timedOut ? 'timed out' : `exit ${r.code}`}): ${p.setup}\n${r.output}`,
        )
      st.locks[p.at] = locks
      saveState(name, st)
    }
    build?.()
    return { name, env, held }
  }

  // take writes to the workspace with no ask: only for a chat whose own edits need none.
  const noTake = (s: Session) => {
    const o = db.sessionOpts(s.id)
    if (readsOnly(o) || s.plan) return 'this chat only reads: it takes no file out of the sandbox'
    if (s.permission !== 'bypass')
      return "this chat's edits are asked for: print the file with the command and write it with your own edit tool"
    return null
  }

  // The sandbox goes, and what runs in it.
  async function drop(id: WorkspaceId, e = engine()) {
    for (const r of runs) if (r.ws === id) r.ctl.abort()
    await inTurn(id, async () => {
      await e.remove(nameOf(id))
      rmSync(stateFile(nameOf(id)), { force: true })
    })
  }

  const why = new Map<WorkspaceId, string>() // a preparation that failed after its call was answered: the next one says it

  const api = {
    async sandboxRun(p: Params<'sandbox.run'>): Promise<Result<'sandbox.run'>> {
      const s = must(mods().caller(p.token))
      const c = conf()
      if (!c?.on) throw new HostError('refused', 'sandboxes are off on this host: the human turns them on')
      const w = mods().liveWs(s.workspace.id)
      mods().holdsHome(w)
      for (const x of mods().partsOf(w))
        if (!gitDirs(x.w.dir)) throw new HostError('refused', 'a sandbox needs a workspace that is a git repository')
      const names = p.take ?? []
      const no = names.length ? noTake(s) : null
      if (no) throw new HostError('refused', no)
      const bad = names.find((x) => !treePath(x))
      if (bad) throw new HostError('refused', `take: ${bad} is no path inside the workspace, outside .git`)
      const told = why.get(w.id)
      if (told) {
        why.delete(w.id)
        if (!p.fresh) throw new Error(told) // fresh may be what it asked for
      }

      const e = engine(),
        l = sandboxLimits(c)
      const began = Date.now(),
        ms = (p.timeoutSec ?? TIMEOUT_SEC) * 1000
      const run: Run = { by: s.id, ws: w.id, url: e.url, ctl: new AbortController(), at: 'queue', late: false }
      runs.add(run)
      const { signal } = run.ctl
      const clean = (x: string) => redact(x, mods().liveSecrets(s.id))
      const work = inTurn(w.id, async (): Promise<Result<'sandbox.run'> | null> => {
        if (run.late || signal.aborted) return null
        try {
          const boxes = await place(w.id, l.max, e, signal)
          run.at = 'prepare'
          const { name, env, held } = await prepare(e, boxes, w, l, !!p.fresh, signal)
          if (run.late || signal.aborted) return null
          run.at = 'run'
          const left = Math.min(ms, began + CALL_MS - Date.now())
          const r = await e.exec(name, shell(p.command), { env, ms: left, signal })
          if (signal.reason instanceof HostError) throw signal.reason // no room
          const taken: string[] = [],
            refused: string[] = []
          if (r.code !== null)
            for (const x of names)
              await Promise.try(() => take(e, name, mods().dirOf(w), x)).then(
                () => taken.push(x),
                (err: Error) => refused.push(err.message),
              )
          return {
            state: signal.aborted ? 'stopped' : r.timedOut ? 'timeout' : 'done',
            code: r.code,
            output: clean(r.output),
            ...(taken.length && { taken }),
            ...(refused.length && { refused: refused.map(clean) }),
            ...(held.length && { held: held.slice(0, 20) }),
          }
        } finally {
          leave(w.id)
        }
      }).finally(() => runs.delete(run))
      const none = (state: 'preparing' | 'waiting' | 'stopped') => ({ state, code: null, output: '' })
      // Behind a call that prepares the sandbox, this one waits for the same preparation.
      const waits = () => run.at === 'queue' && phase(w.id) !== 'prepare'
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
        const r = await Promise.race([work, late])
        if (r) return r
        work.catch((err: Error) => void (signal.aborted || why.set(w.id, clean(err.message))))
        return stopped()
      } catch (err) {
        if (signal.aborted) return stopped()
        throw err instanceof HostError ? err : new Error(clean((err as Error).message))
      } finally {
        clearTimeout(timer)
      }
    },

    async sandboxList(p: Params<'sandbox.list'>): Promise<Result<'sandbox.list'>> {
      const c = conf(),
        e = engine(),
        { max } = sandboxLimits(c)
      if (!c?.on) return { max, boxes: [], builds: [] }
      const state = await e.state(p.refresh)
      if (state.state !== 'ready' || !used().includes(c.engine ?? ''))
        return { engine: state, max, boxes: [], builds: [] }
      const all = await e.boxes()
      const boxes = all.filter((b) => b.workspace && db.workspace(b.workspace)),
        builds = [...building.values()].filter((x) => all.some((b) => b.name === x.name)) // docker pauses it while it stores the image
      const stats = await e.stats([...boxes.filter((b) => b.up), ...builds].map((b) => b.name))
      const use = (name: string) => stats.get(name) ?? { cpu: 0, rss: 0 }
      return {
        engine: state,
        max,
        boxes: boxes.map((b) => ({
          workspace: b.workspace!,
          state: !b.up ? ('stopped' as const) : (phase(b.workspace!) ?? ('idle' as const)),
          ...use(b.name),
        })),
        builds: builds.map((x) => ({ project: x.project, ...use(x.name) })),
      }
    },

    async sandboxDrop(p: Params<'sandbox.drop'>): Promise<{}> {
      await drop(mods().mustWs(p.workspace).id)
      return {}
    },
  }

  // Each minute: what is idle stops, what lost its workspace goes, and so does all once the human turned it off or
  // moved the engine.
  async function sweepOne(url: string) {
    const e = engineOf(url),
      c = conf()
    if (!c?.on || url !== (c.engine ?? '')) {
      const left = [...runs, ...building.values()].filter((x) => x.url === url)
      for (const x of left) x.ctl.abort()
      if (left.length) return // the next sweep finds them ended
      await e.clear()
      const now = conf() // the human may have turned it on again meanwhile
      if (!now?.on || url !== (now.engine ?? '')) setUsed(used().filter((x) => x !== url))
      return
    }
    for (const b of await e.boxes()) {
      if (b.up) awake.add(url)
      const w = b.workspace && db.workspace(b.workspace),
        idle = w && !busy.has(w.id) ? Date.now() - usedAt(w.id) : 0
      if (!b.workspace) {
        if (!building.size) await e.remove(b.name) // a layer that a stop of hostd cut
      } else if (!w || w.archivedAt || idle > limits.sandboxKeepMs) await drop(b.workspace, e)
      else if (b.up && idle > limits.sandboxIdleMs) await inTurn(w.id, () => e.down(b.name))
    }
  }
  // The engines whose disk is almost full. No limit of Docker's holds what a container writes on each filesystem, so
  // this looks while a sandbox is up, stops them all in time, and lets nothing start until there is room. An idle one
  // counts: what a command left in the background still writes.
  const full = new Set<string>()
  const awake = new Set<string>() // the engines that may have one up
  const low = async (e: SandboxEngine, name: string) => ((await e.room(name)) ?? Infinity) < limits.sandboxRoom
  const noRoom = () =>
    new HostError(
      'refused',
      "the disk under the sandboxes is almost full: pass fresh to drop this sandbox's files, or ask the human to free space",
    )
  async function guardOne(url: string) {
    const e = engineOf(url)
    const under = () => [...runs, ...building.values()].filter((x) => x.url === url)
    const up = (await e.boxes()).filter((b) => b.up)
    if (!up.length && !under().length) return void awake.delete(url)
    // One disk under all: the first that answers tells it.
    let room: number | null = null
    for (const b of up) if ((room ??= await e.room(b.name)) !== null) break
    if ((room ?? Infinity) >= limits.sandboxRoom) return
    full.add(url)
    for (const x of under()) x.ctl.abort(noRoom())
    // Not awaited: a turn may hold an image's pull for minutes, and the next look must not wait for it.
    for (const b of up) if (b.workspace) inTurn(b.workspace, () => e.down(b.name)).catch(complain)
  }
  const guarding = new Set<string>()
  function guard() {
    if (cx.down) return
    for (const url of awake) {
      if (guarding.has(url)) continue
      guarding.add(url)
      void guardOne(url)
        .catch((err) => {
          awake.delete(url) // no answer: the sweep brings it back
          complain(err)
        })
        .finally(() => guarding.delete(url))
    }
  }
  // Each engine on its own: one that does not answer holds no other up.
  const sweeping = new Set<string>()
  function sweep() {
    if (cx.down) return
    for (const url of used()) {
      if (sweeping.has(url)) continue
      sweeping.add(url)
      void sweepOne(url)
        .catch(complain)
        .finally(() => sweeping.delete(url))
    }
  }

  return {
    api,
    sandboxSweep: (life: Lifetime) => {
      life.every(limits.sandboxTickMs, sweep, { name: 'sandboxes' })
      life.every(limits.sandboxRoomMs, guard, { name: 'sandboxes disk' })
      life.add(() => {
        for (const x of [...runs, ...building.values()]) x.ctl.abort()
      })
    },
    sandboxOn: () => !!conf()?.on,
    // The human stopped the chat's turn: its command ends too.
    sandboxStop: (id: SessionId) => {
      for (const r of runs) if (r.by === id) r.ctl.abort()
    },
  }
}
