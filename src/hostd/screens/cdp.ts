// The Chrome DevTools Protocol over --remote-debugging-pipe: JSON messages, each ended by a NUL. No port is open.
import type { Readable, Writable } from 'node:stream'

type Message = {
  id?: number
  method?: string
  params?: unknown
  sessionId?: string
  result?: unknown
  error?: { message: string }
}
export type Cdp = ReturnType<typeof createCdp>

export function createCdp(to: Writable, from: Readable) {
  let last = 0,
    parts: Buffer[] = [],
    over = false
  const waits = new Map<number, { method: string; done(v: unknown): void; fail(e: Error): void }>(),
    // a session's events; '': the browser's own
    hears = new Map<string, (method: string, params: unknown) => void>()
  const gone = () => new Error('the browser is gone')
  const end = () => {
    over = true
    for (const w of waits.values()) w.fail(gone())
    waits.clear()
    hears.clear()
  }
  const take = (m: Message) => {
    if (m.id === undefined) return void hears.get(m.sessionId ?? '')?.(m.method!, m.params)
    const w = waits.get(m.id)
    waits.delete(m.id)
    if (m.error) w?.fail(new Error(m.error.message))
    else w?.done(m.result)
  }
  from.on('data', (b: Buffer) => {
    for (let i; (i = b.indexOf(0)) >= 0; b = b.subarray(i + 1)) {
      const line = Buffer.concat([...parts, b.subarray(0, i)]).toString()
      parts = []
      const m = JSON.parse(line) as Message
      try {
        take(m)
      } catch (e) {
        console.error(`cdp: ${m.method ?? 'an answer'}:`, e) // one bad word of a page never ends the pipe
      }
    }
    if (b.length) parts.push(b)
  })
  from.on('close', end)
  from.on('error', end)
  to.on('error', end)
  return {
    // R: that method's result, as the protocol documents it.
    call: <R = unknown>(method: string, params: object = {}, sessionId?: string) =>
      new Promise<R>((done, fail) => {
        if (over) return fail(gone())
        waits.set(++last, { method, done: done as (v: unknown) => void, fail })
        to.write(JSON.stringify({ id: last, method, params, sessionId }) + '\0')
      }),
    hear: (session: string, f: (method: string, params: unknown) => void) => void hears.set(session, f),
    unhear: (session: string) => void hears.delete(session),
    waiting: () => [...waits.values()].map((w) => w.method), // the calls with no answer yet
    end,
  }
}
