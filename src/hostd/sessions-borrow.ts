// The commands that a workspace's chats run on another host (remote_run): one environment there for each workspace, one
// command at a time in it. Its files go there before the command and what changed comes back after it (lend-files.ts); its
// network is this host's (lend-engine.ts). The other host decides how many run at one time and how long an idle
// environment stays (lend-boxes.ts).
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import type { Lifetime } from '../lifetime.ts'
import {
  HostError,
  isKind,
  type Params,
  type Result,
  SANDBOX_IMAGE,
  type Session,
  type SessionId,
  type Workspace,
  type WorkspaceId,
} from '../protocol.ts'
import type { PeerHost } from '../settings-schema.ts'
import { readsOnly } from './db.ts'
import { gitDirs } from './git.ts'
import { type LendEngine, lendEngine } from './lend-engine.ts'
import { bring, forget } from './lend-files.ts'
import { mark, sendEnv } from './lend-scan.ts'
import { limits } from './limits.ts'
import { errorHead } from './redact.ts'
import { sha } from './sandbox-docker.ts'
import { boxStates, createCalls, fill, partsNow, type SetPart, shell, type State, stillGood } from './sessions-box.ts'
import type { Ctx, Deps } from './sessions.ts'

// to: the host that has it.
type Box = State & { ws: WorkspaceId; to: PeerHost }
// Inside what an agent's MCP client waits (MCP_CALL_SEC): the command's end, then its files'.
const RUN_MS = 600_000,
  FILES_MS = 650_000

export function createBorrow(cx: Deps, mods: () => Ctx) {
  const { db, home, must, settings, redact } = cx
  const dir = join(home, 'borrow'),
    aside = join(dir, 'aside'),
    tmp = join(home, 'tmp')
  const states = boxStates<Box>(dir)
  const { runs, inTurn, call } = createCalls()
  const nameOf = (w: string) => w.replace(/[^\w.-]/g, '-')

  const dirs = new Map<string, string>() // a workspace's folder, by its box: the same path there
  const engines = new Map<string, LendEngine>()
  const engineOf = (to: PeerHost) => {
    const k = `${to.machine} ${to.host ?? ''}`
    const open = () => {
      if (!cx.lender) throw new HostError('disconnected', `${to.name} is not connected`)
      return cx.lender(to)
    }
    return engines.get(k) ?? engines.set(k, lendEngine({ open, dir: (n) => dirs.get(n)! })).get(k)!
  }
  const conf = (w: Workspace) => settings.effective(w.projectId).borrow

  // The folders in a part that are parts of their own.
  const inner = (p: SetPart, all: SetPart[]) =>
    all.flatMap((q) => (q !== p && q.at.startsWith(p.at) ? [q.at.slice(p.at.length).replace(/\/$/, '')] : []))

  async function prepare(e: LendEngine, w: Workspace, to: PeerHost, name: string, there: boolean, signal: AbortSignal) {
    const image = settings.effective(w.projectId).sandbox?.image ?? SANDBOX_IMAGE
    const { parts, held } = await partsNow(w, mods(), settings, tmp)
    const key = sha(to.machine, image, dirs.get(name), ...parts.map((p) => [p.at, p.setup]))
    let st = (await stillGood(states.read(name), key, there, parts)) as Box | null
    signal.throwIfAborted()
    const save = (s: State) => states.save(name, { ...s, ws: w.id, to })
    // What changed there since the last command's files came back is put right: that command was cut, or left something
    // that runs on. If it cannot be, a new environment.
    if (st) {
      await e.up(name)
      try {
        const trees = { ...st.trees }
        for (const p of parts)
          if (trees[p.at])
            trees[p.at] = await forget(e, name, { ...p, tree: trees[p.at]! }, { but: inner(p, parts), tmp, signal })
        st = { ...st, trees }
        save(st)
      } catch (err) {
        if (signal.aborted || isKind(err, 'disconnected')) throw err
        st = null
      }
    }
    if (!st) {
      states.drop(name)
      await e.create(name, image)
      st = { ws: w.id, key, to, trees: {}, locks: {} }
      save(st)
      await e.up(name)
    }
    const env = !!conf(w)?.env
    await sendEnv(e, name, parts, { on: env, tmp, signal })
    st = { ...(await fill(e, name, st, parts, { env: {}, save, tmp, signal })), ws: w.id, to }
    await mark(e, name, signal)
    return { parts, st, held: env ? held.filter((x) => !/(^|\/)\.env(\.[^/]*)?$/.test(x)) : held }
  }

  // What the command changed, back into each part. back: the project's paths that come though git ignores them.
  async function bringAll(
    e: LendEngine,
    name: string,
    parts: SetPart[],
    back: string[],
    keep: string,
    signal: AbortSignal,
  ) {
    const all = { back: [] as string[], conflicts: [] as string[], refused: [] as string[] }
    const trees: Record<string, string> = {}
    for (const p of parts) {
      const also = back.flatMap((x) => (x.startsWith(p.at) ? [x.slice(p.at.length)] : []))
      const got = await bring(e, name, p, { also, but: inner(p, parts), tmp, signal, aside: join(keep, p.at) })
      for (const k of ['back', 'conflicts', 'refused'] as const) all[k].push(...got[k].map((x) => p.at + x))
      trees[p.at] = got.tree
    }
    return { ...all, trees }
  }

  const lost = (to: PeerHost, ran: boolean) =>
    new HostError(
      'disconnected',
      `the connection to ${to.name} was lost: ${ran ? 'the command stopped there, and no file came back. duckdock does not run it again' : 'the command did not run'}`,
    )

  const api = {
    async remoteRun(p: Params<'remote.run'>): Promise<Result<'remote.run'>> {
      const s: Session = must(mods().caller(p.token))
      const w = mods().liveWs(s.workspace.id)
      const to = conf(w)?.executor
      if (!to) throw new HostError('refused', 'the human chose no other host for the commands of this project')
      if (readsOnly(db.sessionOpts(s.id)) || s.plan)
        throw new HostError(
          'refused',
          'this chat only reads: what a command changes would come back into the workspace',
        )
      mods().holdsHome(w)
      for (const x of mods().partsOf(w))
        if (!gitDirs(x.w.dir)) throw new HostError('refused', 'the workspace must be a git repository')
      const e = engineOf(to),
        name = nameOf(w.id)
      const began = Date.now()
      const clean = (x: string) => redact(x, mods().liveSecrets(s.id))
      return call(
        { by: s.id, ws: w.id, url: to.machine },
        { ...p, clean },
        async (run, left): Promise<Result<'remote.run'> | null> => {
          const { signal } = run.ctl
          dirs.set(name, mods().dirOf(w))
          mkdirSync(aside, { recursive: true, mode: 0o700 })
          const { there, release } = await e.place(
            name,
            `${db.project(w.projectId)?.name ?? ''} / ${w.name}`.slice(0, 300),
            signal,
          )
          const late = new AbortController(),
            keep = join(aside, name, String(began))
          let ended: string | undefined, timer: ReturnType<typeof setTimeout> | undefined
          try {
            run.at = 'prepare'
            const t0 = Date.now()
            const { parts, st, held } = await prepare(e, w, to, name, there, signal)
            if (run.late || signal.aborted) return null
            run.at = 'run'
            const t1 = Date.now()
            const r = await e.exec(name, shell(p.command), {
              ms: Math.min(left(), began + RUN_MS - t1),
              signal,
            })
            const t2 = Date.now()
            let all: Omit<Awaited<ReturnType<typeof bringAll>>, 'trees'> = { back: [], conflicts: [], refused: [] }
            if (r.code !== null) {
              ended = `exit code ${r.code}`
              timer = setTimeout(() => late.abort(), began + FILES_MS - t2)
              const cut = AbortSignal.any([signal, late.signal])
              const { trees, ...came } = await bringAll(e, name, parts, conf(w)?.back ?? [], keep, cut)
              all = came
              states.save(name, { ...st, trees: { ...st.trees, ...trees } })
              await mark(e, name, cut).catch(() => {}) // without it the next call sends these files again
            }
            const some = (l: string[]) => l.slice(0, 50).map(clean)
            return {
              state: signal.aborted ? 'stopped' : r.timedOut ? 'timeout' : 'done',
              host: to.name,
              code: r.code,
              output: clean(r.output),
              ms: { command: t2 - t1, files: t1 - t0 + Date.now() - t2 },
              back: { count: all.back.length, paths: some(all.back) },
              ...(all.conflicts.length && { conflicts: { paths: some(all.conflicts), aside: keep } }),
              ...(all.refused.length && { refused: some(all.refused) }),
              ...(held.length && { held: held.slice(0, 20) }),
            }
          } catch (err) {
            const gone = isKind(err, 'disconnected')
            if (!ended || signal.aborted) throw gone ? lost(to, run.at === 'run') : err
            const why = late.signal.aborted
              ? 'the time for the files ran out'
              : gone
                ? `the connection to ${to.name} was lost`
                : (err as Error).message
            const other = existsSync(keep) ? ` The other versions of the conflicts are in ${keep}.` : ''
            const text = `the command ran on ${to.name} (${ended}), but not all its files came back: ${why}. Look at git status for those that did.${other} The next call starts from the files here`
            throw gone ? new HostError('disconnected', text) : new Error(text)
          } finally {
            clearTimeout(timer)
            release()
          }
        },
      )
    },
  }

  // The environment of a workspace that is gone goes too, if its host answers: else that host's own limit ends it.
  async function sweep() {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue
      const name = f.slice(0, -5),
        st = states.read(name),
        w = st && db.workspace(st.ws)
      if (w && !w.archivedAt) continue
      if (st) await inTurn(st.ws, () => engineOf(st.to).remove(name)).catch(() => {})
      states.drop(name)
      rmSync(join(aside, name), { recursive: true, force: true })
    }
    for (const n of readdirSync(aside))
      for (const at of readdirSync(join(aside, n)))
        if (Date.now() - Number(at) > limits.sandboxKeepMs) rmSync(join(aside, n, at), { recursive: true, force: true })
  }

  return {
    api,
    borrowSweep: (life: Lifetime) => {
      const tick = () => {
        if (cx.down || !existsSync(aside)) return
        void sweep().catch((err) => console.error(`duckdock hostd: other hosts: ${errorHead(err, (x) => redact(x))}`))
      }
      life.every(limits.sandboxTickMs, tick, { name: 'other hosts' })
      life.add(() => {
        for (const r of runs) r.ctl.abort()
      })
    },
    // The commands of the project that the human wants run there.
    borrowed: (w: Workspace) =>
      conf(w)?.executor && { host: conf(w)!.executor!.name, commands: conf(w)!.commands ?? [] },
    borrowStop: (id: SessionId) => {
      for (const r of runs) if (r.by === id) r.ctl.abort()
    },
  }
}
