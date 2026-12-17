import { jsonRpc } from '../external-codex-schema.ts'
import { lines } from '../hostd/proc.ts'
import { parse } from '../settings-schema.ts'

export class RpcReplyError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message)
  }
}

// A JSON-RPC peer on a process's stdio, a message a line (codex app-server, agy acp): our calls numbered from 1, the
// peer's requests and notifications to the hooks. A request the hook declines (false), or with no hook, gets "unsupported".
export function rpcLines(
  p: { stdin: { write(s: string): unknown; flush(): number | Promise<number> }; stdout: ReadableStream<Uint8Array> },
  o: {
    label: string // a bad message's error reads "<label> message…"
    jsonrpc?: '2.0' // sent on every message
    quiet?: boolean // a failed flush says nothing: the exit does
    chatter?: boolean // a line that is not JSON is skipped, not bad
    error?: (method: string, message: string | undefined) => Error // a call's: its reply's error, or fail()'s why
    request?: (id: number | string, method: string, params: unknown) => void | false
    notification?: (method: string, params: unknown) => void
    bad?: (e: Error) => void // a bad line, or a hook's throw; the reader goes on
  },
) {
  const error = o.error ?? ((_, m) => new Error(m ?? ''))
  const write = (m: object) => {
    void p.stdin.write(JSON.stringify(o.jsonrpc ? { jsonrpc: o.jsonrpc, ...m } : m) + '\n')
    if (o.quiet) void Promise.resolve(p.stdin.flush()).catch(() => {})
    else void p.stdin.flush()
  }
  let nextId = 0
  const calls = new Map<number, { method: string; ok: (r: unknown) => void; fail: (e: Error) => void }>()
  // sent: told the call's id as it goes (a cancel that names it, codex's thread/sample/cancel)
  const call = (method: string, params: unknown, sent?: (id: number) => void) =>
    new Promise<unknown>((ok, fail) => {
      const id = ++nextId
      calls.set(id, { method, ok, fail })
      sent?.(id)
      write({ id, method, params })
    })
  // Every pending call fails with why.
  const fail = (why: string) => {
    for (const c of calls.values()) c.fail(error(c.method, why))
    calls.clear()
  }
  const read = (async () => {
    for await (const line of lines(p.stdout)) {
      if (!line.trim()) continue
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch (e) {
        if (!o.chatter) o.bad?.(e as Error)
        continue
      }
      try {
        const m = parse(jsonRpc, raw, `${o.label} message`)
        if (m.method && m.id != null) {
          if (!o.request || o.request(m.id, m.method, m.params) === false)
            write({ id: m.id, error: { code: -32601, message: `duckdock: unsupported request ${m.method}` } })
        } else if (m.method) o.notification?.(m.method, m.params)
        else if (typeof m.id === 'number') {
          const c = calls.get(m.id) // ours are numbers
          calls.delete(m.id)
          if (m.error && c)
            c.fail(new RpcReplyError(error(c.method, m.error.message ?? undefined).message, m.error.code ?? undefined))
          else c?.ok(m.result)
        }
      } catch (e) {
        o.bad?.(e as Error)
      }
    }
  })()
  return { write, call, fail, read }
}
