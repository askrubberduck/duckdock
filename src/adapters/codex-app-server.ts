import {
  CODEX_ITEMS,
  CODEX_NOTIFICATIONS,
  codexItemPeek,
  codexNotification,
  type CodexNotification,
} from '../external-schema.ts'
import { exitOf } from '../hostd/proc.ts'
import { parse } from '../settings-schema.ts'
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
