// A `codex app-server` process and its JSON-RPC.
import { realpathSync, statSync } from 'node:fs'
import os from 'node:os'

import { exitOf, killGroup } from '../node/proc.ts'
import {
  CODEX_ITEMS,
  CODEX_NOTIFICATIONS,
  codexItemPeek,
  codexNotification,
  type CodexNotification,
} from '../schema/external/codex.ts'
import { parse } from '../schema/settings.ts'
import { rpcLines } from './rpc.ts'

// `codex app-server` over stdio, handshake done. onExit runs once stdout ends (or the process is gone); pending calls fail then.
export async function appServer(
  o: {
    binary?: string
    cwd: string
    env?: Record<string, string>
    signal?: AbortSignal
    spawned?: (pid: number) => () => void
  },
  on: {
    request?: (id: number | string, method: string, params: unknown) => void
    notification?: (method: string, params: unknown) => void
    exit?: () => void
    bad?: (e: Error) => void
  } = {},
) {
  const p = Bun.spawn([o.binary ?? 'codex', 'app-server', '--listen', 'stdio://'], {
    cwd: o.cwd,
    env: { ...process.env, ...o.env },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore',
    signal: o.signal,
    detached: !!o.spawned, // its own group, so a reap after a hostd crash takes what it ran too
  })
  const gone = o.spawned?.(p.pid)
  let ended = false
  const { request, notification, bad } = on
  const { write, call, fail, read } = rpcLines(p, { label: 'codex', request, notification, bad })
  void read.finally(end)
  void exitOf(p)
    .then(() => Bun.sleep(1000))
    .then(end) // stdout's EOF can be lost; it has had a second to drain
  function end() {
    if (ended) return
    ended = true
    gone?.()
    fail('codex app-server exited')
    on.exit?.()
  }
  try {
    await call('initialize', {
      clientInfo: { name: 'duckdock', title: null, version: '0' },
      capabilities: { experimentalApi: true },
    }) // turn/start's collaborationMode (plan mode)
    write({ method: 'initialized' })
  } catch (e) {
    p.kill()
    await exitOf(p)
    throw e
  }
  return { p, write, call }
}

// A notification's or request's params, parsed (a bad one throws "<method>.params.<path> must be <what>"); null: a
// method, or an item type, duckdock does not read.
export function noteOf(method: string, params: unknown): CodexNotification | null {
  if (!CODEX_NOTIFICATIONS.has(method)) return null
  if (
    (method === 'item/started' || method === 'item/completed')
    && !CODEX_ITEMS.has(parse(codexItemPeek, params, method).item?.type)
  )
    return null
  return parse(codexNotification, { method, params }, method)
}

// The app-server's whole group when it has one (see appServer's detached), else the process.
function kill(p: { pid: number; kill(): void }) {
  killGroup(p.pid, 'SIGTERM', () => p.kill())
}

// The binary as it is now: an update moves it, so no later start joins a server of the old one.
function fileOf(binary: string, env?: Record<string, string>) {
  try {
    const path = realpathSync(Bun.which(binary, { PATH: env?.PATH ?? process.env.PATH }) ?? binary),
      { ino, mtimeMs, size } = statSync(path)
    return [binary, path, ino, mtimeMs, size]
  } catch {
    return [binary] // its start says what is wrong
  }
}

// One app-server shared by chats of one binary and env (AdapterStart.shared): each chat a client of its threads. A
// message naming a thread goes to the client that owns it (its own, a sub-agent's, a sub-agent's own: a thread/started
// naming an owned parent adopts the child). One naming none: an account's to every client, any other (a thread start's
// configWarning) to the clients starting a thread, none else. A request no client owns is refused. The process ends
// when it exits (every client told) or its last client leaves.
type Handlers = NonNullable<Parameters<typeof appServer>[1]>
type Client = Required<Handlers> & {
  owns: (thread: string) => boolean
  adopt: (thread: string) => void
  starting: () => boolean // its thread not known yet: thread/start or thread/resume under way
}
type Server = Awaited<ReturnType<typeof appServer>>
const shared = new Map<string, { server: Promise<Server>; clients: Set<Client> }>()
const threadOf = (params: unknown): string | undefined => {
  const o = (params ?? {}) as { threadId?: unknown; thread?: { id?: unknown } }
  const t = o.threadId ?? o.thread?.id
  return typeof t === 'string' ? t : undefined
}
export async function connect(
  o: Parameters<typeof appServer>[0] & { shared?: boolean; agentPid?: (pid: number) => void },
  c: Client,
) {
  if (!o.shared) {
    const s = await appServer(o, c)
    return { ...s, leave: () => kill(s.p), exited: () => exitOf(s.p), retire: () => {} }
  }
  const key = JSON.stringify([fileOf(o.binary ?? 'codex', o.env), Object.entries(o.env ?? {}).sort()])
  let e = shared.get(key)
  const first = !e
  if (!e) {
    const clients = new Set<Client>()
    const to = (method: string, params: unknown) => {
      const t = threadOf(params)
      if (t !== undefined) return [...clients].filter((x) => x.owns(t))
      return [...clients].filter((x) => method.startsWith('account/') || x.starting())
    }
    const entry = {
      clients,
      server: appServer(
        { ...o, cwd: os.homedir() }, // no chat's worktree: it outlives each
        {
          request: (id, method, params) => {
            const t = threadOf(params),
              x = t === undefined ? undefined : [...clients].find((y) => y.owns(t))
            if (x) return x.request(id, method, params)
            void entry.server.then((s) =>
              s.write({ id, error: { code: -32601, message: `duckdock: no chat holds this request's thread` } }),
            )
          },
          notification: (method, params) => {
            const th = (params as { thread?: { id?: unknown; parentThreadId?: unknown } } | undefined)?.thread,
              parent = typeof th?.parentThreadId === 'string' ? th.parentThreadId : undefined
            if (parent && typeof th?.id === 'string') [...clients].find((x) => x.owns(parent))?.adopt(th.id)
            for (const x of to(method, params))
              try {
                x.notification(method, params)
              } catch (err) {
                x.bad(err as Error) // its own: the others still get it
              }
          },
          exit: () => {
            if (shared.get(key) === entry) shared.delete(key)
            clients.forEach((x) => x.exit())
          },
          bad: (err) => clients.forEach((x) => x.bad(err)),
        },
      ),
    }
    e = entry
    shared.set(key, e)
    e.server.catch(() => shared.get(key) === entry && shared.delete(key))
  }
  const entry = e
  entry.clients.add(c)
  const s = await entry.server.catch((err) => {
    entry.clients.delete(c)
    throw err
  })
  if (!first) o.agentPid?.(s.p.pid) // the first client's spawned tracks the process
  let killed = false
  return {
    ...s,
    // its threads unloaded; the last client's leave ends the process
    leave: () => {
      if (!entry.clients.delete(c)) return
      if (entry.clients.size) return
      if (shared.get(key) === entry) shared.delete(key)
      kill(s.p)
      killed = true
    },
    exited: () => (killed ? exitOf(s.p) : Promise.resolve()),
    // no chat joins it any more: the next start runs the binary as it is then, an updated one
    retire: () => void (shared.get(key) === entry && shared.delete(key)),
  }
}
