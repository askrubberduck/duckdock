import { readFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'

import { lineBuffer, rpcLine } from '../lib/lines.ts'
import { ALIVE, HostError, type Method, type Params, type Result, rpcError } from '../protocol.ts'

export type Rpc = ReturnType<typeof hostd>

// One connection to hostd, made on the first call (concurrent first calls share it) and again after it drops. It
// answers hostd's ping; silent for ALIVE.deadMs (a hung hostd), it is closed, and the next call opens another.
export function hostd(path: string) {
  type Conn = { x: Socket; pending: Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }> }
  type Reply = {
    id?: number
    method?: string
    params?: unknown
    result?: unknown
    error?: Parameters<typeof rpcError>[0]
  }
  let s: Promise<Conn> | null = null,
    id = 0
  const open = () => {
    const c: Promise<Conn> = new Promise((res, rej) => {
      const x = connect(path),
        pending: Conn['pending'] = new Map()
      const buf = lineBuffer()
      const fail = (e: Error) => {
        for (const p of pending.values()) p.rej(e)
        pending.clear()
      }
      x.setEncoding('utf8')
      const silence = setTimeout(() => x.destroy(), ALIVE.deadMs)
      silence.unref()
      x.once('connect', () => res({ x, pending }))
      x.on('error', (e) =>
        rej(new Error(`duckdock hostd is not reachable (${(e as NodeJS.ErrnoException).code ?? e.message})`)),
      )
      x.on('close', () => {
        clearTimeout(silence)
        if (s === c) s = null
        const e = new HostError('unknown', 'duckdock hostd closed the connection')
        rej(e) // closed before it connected; a no-op after
        fail(e)
      })
      x.on('data', (chunk: string) => {
        silence.refresh()
        for (const l of buf.push(chunk)) {
          if (!l.trim()) continue
          let m: Reply | null
          try {
            m = JSON.parse(l)
          } catch {
            fail(new Error('duckdock hostd sent a malformed reply'))
            return void x.destroy()
          }
          if (m?.method === 'ping') {
            x.write(rpcLine({ id: ++id, method: 'pong', params: m.params }))
            continue
          }
          if (m?.id === undefined) continue // no call of this connection's
          const p = pending.get(m.id)
          pending.delete(m.id)
          if (m.error) p?.rej(rpcError(m.error))
          else p?.res(m.result)
        }
      })
    })
    return c
  }
  const call = async <M extends Method>(method: M, params: Params<M>): Promise<Result<M>> => {
    const { x, pending } = await (s ??= open())
    const n = ++id
    return new Promise<Result<M>>((res, rej) => {
      pending.set(n, { res: (v) => res(v as Result<M>), rej }) // hostd's answer to method: its own data, typed
      x.write(rpcLine({ id: n, method, params }))
    })
  }
  // A call still open is refused, as if hostd had gone.
  const close = () =>
    void s?.then(
      ({ x }) => x.destroy(),
      () => {},
    )
  return Object.assign(call, { close })
}

// hostd's own file (hostd/sessions/agent.ts): the chat's token and duckdock's home; ms, the hook's alone.
export const readAskFile = (file: string): { token: string; home: string; ms: number } =>
  JSON.parse(readFileSync(file, 'utf8'))
