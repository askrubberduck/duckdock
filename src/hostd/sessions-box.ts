// What a workspace's box needs wherever it runs: its calls, one at a time, and its files and setup. The sandbox on this
// host is sessions-sandbox.ts'.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { HostError, type SessionId, type Workspace, type WorkspaceId } from '../protocol.ts'
import { quote } from '../shell-words.ts'
import type { SandboxEngine } from './sandbox-docker.ts'
import { hasTree, locksOf, type Part, send, treeOf } from './sandbox-files.ts'
import type { Ctx, Deps } from './sessions.ts'

const CALL_MS = 630_000 // one call in all: inside what an agent's MCP client waits (MCP_CALL_SEC)
const PREP_MS = 45_000 // a call waits this long at least for the box, whatever its command's timeout
const TIMEOUT_SEC = 120
const SETUP_MS = 20 * 60_000

// One stream, so the output keeps its order.
export const shell = (cmd: string) => ['sh', '-c', 'exec sh -c "$1" 2>&1', 'sh', cmd]
export const setupIn = (
  e: Pick<SandboxEngine, 'exec'>,
  name: string,
  at: string,
  cmd: string,
  env: Record<string, string>,
  signal: AbortSignal,
) => e.exec(name, shell(at ? `cd ${quote(at)} && ${cmd}` : cmd), { env, ms: SETUP_MS, signal })

// A box's state, a file on this host: the git tree each repository in it has, by its folder ('' the workspace's own),
// and the lock files its setup ran for. key: the image and setups it was made with. No trees: a send was cut.
export type State = { key: string; trees?: Record<string, string>; locks: Record<string, string> }
export const boxStates = <S extends State>(dir: string) => {
  const file = (name: string) => join(dir, `${name}.json`)
  return {
    file,
    read(name: string): S | null {
      try {
        return JSON.parse(readFileSync(file(name), 'utf8')) as S
      } catch {
        return null
      }
    },
    save: (name: string, s: S) => writeFileSync(file(name), JSON.stringify(s)),
    drop: (name: string) => rmSync(file(name), { force: true }),
  }
}

export type SetPart = Part & { setup?: string }
// The workspace's repositories as they are now. held: the files that no box gets as they are here (treeOf).
export async function partsNow(w: Workspace, mods: Ctx, settings: Deps['settings'], tmp: string) {
  const parts: SetPart[] = [],
    held: string[] = []
  for (const x of mods.partsOf(w)) {
    const now = await treeOf(x.w.dir, tmp)
    if (!now) throw new HostError('busy', `a merge or a rebase is under way${x.at && ` in ${x.at}`}: finish it first`)
    const setup = settings.effective(x.w.projectId).sandbox?.setup
    parts.push({ dir: x.w.dir, at: x.at, tree: now.tree, ...(setup && { setup }) })
    held.push(...now.held.map((f) => `${x.at}${f}`))
  }
  return { parts, held }
}
// st, if a box of key still has what it says.
export async function stillGood<S extends State>(st: S | null, key: string, there: boolean, parts: Part[]) {
  if (!st || st.key !== key || !st.trees || !there) return null
  for (const p of parts) if (st.trees[p.at] && !(await hasTree(p.dir, st.trees[p.at]!))) return null // git's gc took it
  return st
}
// The parts' files go in, then the setup of each whose lock files changed.
export async function fill(
  e: Pick<SandboxEngine, 'exec'>,
  name: string,
  st: State,
  parts: SetPart[],
  x: { env: Record<string, string>; save: (s: State) => void; tmp: string; signal: AbortSignal },
) {
  const { trees = {}, ...rest } = st
  if (parts.some((p) => trees[p.at] !== p.tree)) {
    x.save(rest) // cut from here on: the next call makes a new one
    for (const p of parts) await send(e, name, p, trees[p.at] ?? null, x.tmp, x.signal)
    st = { ...rest, trees: Object.fromEntries(parts.map((p) => [p.at, p.tree])) }
    x.save(st)
  }
  for (const p of parts) {
    if (!p.setup) continue
    const locks = await locksOf(p.dir, p.tree)
    if (st.locks[p.at] === locks) continue
    const r = await setupIn(e, name, p.at, p.setup, x.env, x.signal)
    if (r.code !== 0)
      throw new Error(
        `the project's sandbox setup failed (${r.timedOut ? 'timed out' : `exit ${r.code}`}): ${p.setup}\n${r.output}`,
      )
    st.locks[p.at] = locks
    x.save(st)
  }
  return st
}

// p, or signal's abort before it: what p does goes on.
export const orAbort = <T>(p: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((done, fail) => {
    const end = () => fail(signal.reason as Error)
    if (signal.aborted) end()
    signal.addEventListener('abort', end, { once: true })
    p.then(done, fail).finally(() => signal.removeEventListener('abort', end))
  })

// A call under way in a workspace: whose, on which engine, how far it is, and what ends it.
export type Run = {
  by: SessionId
  ws: WorkspaceId
  url: string
  ctl: AbortController
  at: 'queue' | 'prepare' | 'run'
  late: boolean
}
type None = { state: 'preparing' | 'waiting' | 'stopped'; code: null; output: '' }
export function createCalls() {
  const runs = new Set<Run>()
  // One thing at a time in each workspace's box.
  const tails = new Map<WorkspaceId, Promise<unknown>>()
  function inTurn<T>(id: WorkspaceId, f: () => Promise<T>): Promise<T> {
    const next = (tails.get(id) ?? Promise.resolve()).then(f)
    const tail: Promise<unknown> = next.catch(() => {}).finally(() => void (tails.get(id) === tail && tails.delete(id)))
    tails.set(id, tail)
    return next
  }
  // Of a workspace's calls, the one past its turn.
  const phase = (id: WorkspaceId) => [...runs].flatMap((r) => (r.ws === id && r.at !== 'queue' ? [r.at] : []))[0]
  const why = new Map<WorkspaceId, string>() // a preparation that failed after its call was answered: the next one says it

  // f sets run.at as it goes on, and gives null if the run is late by the time its command would start: the call was
  // answered already. left: what the command has until its timeout and the call's end.
  async function call<R>(
    who: Pick<Run, 'by' | 'ws' | 'url'>,
    o: { timeoutSec?: number; fresh?: boolean; clean: (s: string) => string },
    f: (run: Run, left: () => number) => Promise<R | null>,
  ): Promise<R | None> {
    const { ws } = who
    const told = why.get(ws)
    if (told) {
      why.delete(ws)
      if (!o.fresh) throw new Error(told) // fresh may be what it asked for
    }
    const began = Date.now(),
      ms = (o.timeoutSec ?? TIMEOUT_SEC) * 1000
    const run: Run = { ...who, ctl: new AbortController(), at: 'queue', late: false }
    runs.add(run)
    const { signal } = run.ctl
    const work = inTurn(ws, async () =>
      run.late || signal.aborted ? null : f(run, () => Math.min(ms, began + CALL_MS - Date.now())),
    ).finally(() => runs.delete(run))
    const none = (state: None['state']): None => ({ state, code: null, output: '' })
    // Behind a call that prepares the box, this one waits for the same preparation.
    const waits = () => run.at === 'queue' && phase(ws) !== 'prepare'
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
      work.catch((err: Error) => void (signal.aborted || why.set(ws, o.clean(err.message))))
      return stopped()
    } catch (err) {
      if (signal.aborted) return stopped()
      throw err instanceof HostError ? err : new Error(o.clean((err as Error).message))
    } finally {
      clearTimeout(timer)
    }
  }
  return { runs, inTurn, phase, call }
}
