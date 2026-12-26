// A workspace's sandbox: one for all its chats, made at the first sandbox_run. This module owns its life: one command at
// a time, so many at once, stopped when idle, gone with its workspace. Its files are sandbox-files.ts', the containers
// sandbox-docker.ts'. What a command changes in there stays in there until fresh.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ttlCache } from '../cache.ts'
import { asWorkspaceId } from '../ids.ts'
import type { Lifetime } from '../lifetime.ts'
import {
  HostError,
  type Params,
  type Project,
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
import { readsOnly } from './db.ts'
import { gitDirs, hasRef, symRef, tryGit } from './git.ts'
import { turns } from './in-turn.ts'
import { limits } from './limits.ts'
import { treePath } from './path.ts'
import { errorHead } from './redact.ts'
import { dockerEngine, type SandboxBox, type SandboxEngine, type SandboxExec, sha } from './sandbox-docker.ts'
import { hasTree, locksOf, send, take } from './sandbox-files.ts'
import {
  boxStates,
  createCalls,
  fill,
  orAbort,
  partsNow,
  type Run,
  setupIn,
  shell,
  type State,
  stillGood,
} from './sessions-box.ts'
import type { Ctx, Deps } from './sessions.ts'

// A command in an automation's sandbox: with env, within ms.
export type InSandbox = (command: string, ms: number, env: Record<string, string>) => Promise<SandboxExec>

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

  const states = boxStates<State>(dir)

  const complain = (err: unknown) => console.error(`duckdock hostd: sandboxes: ${errorHead(err, (x) => redact(x))}`)

  const { runs, inTurn, phase, call } = createCalls()
  // The workspaces whose call is past its turn.
  const busy = new Set<WorkspaceId>()
  const freed = new Set<() => void>()
  const boot = Date.now()
  // Its state file's time, which leave sets: a restart of hostd forgets no idle sandbox.
  const usedAt = (id: WorkspaceId) => statSync(states.file(nameOf(id)), { throwIfNoEntry: false })?.mtimeMs ?? boot

  // A place among the max that run: an idle sandbox stops for it, else it waits for a busy one's end.
  // One at a time: a sandbox that place stops is not one that another call has just taken.
  const placing = turns<'place'>()
  const place = (id: WorkspaceId, max: number, e: SandboxEngine, signal: AbortSignal) =>
    orAbort(
      placing('place', () => placeNow(id, max, e, signal)),
      signal,
    )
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
    const f = states.file(nameOf(id)),
      now = new Date()
    if (existsSync(f)) utimesSync(f, now, now)
    for (const f of freed) f()
    freed.clear()
  }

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
    const { parts, held } = await partsNow(w, mods(), settings, tmp)
    const key = sha(e.url, image, ...parts.map((p) => [p.at, p.setup]))
    const there = boxes.some((b) => b.name === name)
    let st = await stillGood(fresh ? null : states.read(name), key, there, parts)
    signal.throwIfAborted()
    let build: (() => void) | undefined
    if (!st) {
      const one = w.mode !== 'task' && parts[0]?.setup
      const x = one ? await layerOf(e, w, image, one, l) : {},
        { layer } = x
      build = x.build
      signal.throwIfAborted()
      states.drop(name)
      await e.create(name, layer?.image ?? image, w.id, l)
      st = { key, trees: layer ? { '': layer.tree } : {}, locks: layer ? { '': layer.locks } : {} }
      states.save(name, st)
    }
    const env = await e.up(name, l)
    if (full.has(e.url)) {
      if (await low(e, name)) {
        await e.down(name)
        throw noRoom()
      }
      full.delete(e.url)
    }
    await fill(e, name, st, parts, { env, save: (x) => states.save(name, x), tmp, signal })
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
      states.drop(nameOf(id))
    })
  }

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

      const e = engine(),
        l = sandboxLimits(c)
      const clean = (x: string) => redact(x, mods().liveSecrets(s.id))
      return call(
        { by: s.id, ws: w.id, url: e.url },
        { ...p, clean },
        async (run, left): Promise<Result<'sandbox.run'> | null> => {
          const { signal } = run.ctl
          try {
            const boxes = await place(w.id, l.max, e, signal)
            run.at = 'prepare'
            const { name, env, held } = await prepare(e, boxes, w, l, !!p.fresh, signal)
            if (run.late || signal.aborted) return null
            run.at = 'run'
            const r = await e.exec(name, shell(p.command), { env, ms: left(), signal })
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
        },
      )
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

    // An automation's run (automation-actions.ts): f in a new sandbox with the project's files as git sees them now. It
    // goes as f ends, with all that f changed.
    async sandboxOnce<T>(p: Project, f: (box: InSandbox) => Promise<T>): Promise<T> {
      const c = conf()
      if (!c?.on) throw new HostError('refused', 'sandboxes are off on this host: turn them on in its settings')
      const w: Workspace = {
        id: asWorkspaceId(`auto${randomBytes(8).toString('hex')}`),
        projectId: p.id,
        name: p.name,
        repoPath: p.path,
        dir: p.path,
        mode: 'worktree',
        branch: null,
        baseBranch: null,
      }
      mods().holdsHome(w)
      const e = engine(),
        l = sandboxLimits(c),
        name = nameOf(w.id)
      const run: Run = { ws: w.id, url: e.url, ctl: new AbortController(), at: 'queue', late: false },
        { signal } = run.ctl
      runs.add(run)
      try {
        const boxes = await place(w.id, l.max, e, signal)
        run.at = 'prepare'
        const { env } = await prepare(e, boxes, w, l, true, signal)
        run.at = 'run'
        return await f(async (command, ms, extra) => {
          const r = await e.exec(name, shell(command), { env: { ...env, ...extra }, ms, signal })
          signal.throwIfAborted()
          return r
        })
      } catch (err) {
        if (!signal.aborted) throw err
        if (signal.reason instanceof HostError) throw signal.reason // no room: err blames what it cut
        throw new HostError('refused', 'the sandbox stopped: sandboxes were turned off or moved')
      } finally {
        await e.remove(name).catch(complain) // the sweep takes it then
        states.drop(name)
        leave(w.id)
        runs.delete(run)
      }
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
      } else if ([...runs].some((r) => !r.by && r.ws === b.workspace)) continue // an automation's: its run ends it
      else if (!w || w.archivedAt || idle > limits.sandboxKeepMs) await drop(b.workspace, e)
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
      "the disk under the sandboxes is almost full: the human frees space, or a chat passes fresh to drop its sandbox's files",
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
