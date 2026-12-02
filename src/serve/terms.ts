// A page's duckdock terminal: tmux's control mode (term-control.ts) over ssh or here. The page gets raw output and draws
// it itself; a page that does not keep up is not read for, so tmux pauses the terminal's output and then sends its
// screen anew.
import type { ServerWebSocket } from 'bun'

import { BRIDGE_ALIVE, terminalArgv } from '../client/conn.ts'
import { remoteBin } from '../client/hosts.ts'
import { routeOf } from '../client/route.ts'
import type { Client } from '../client/types.ts'
import { exitOf } from '../hostd/proc.ts'
import type { WorkspaceTerm } from '../protocol.ts'
import { termControl, typed } from '../term-control.ts'
import { termGone, termOf, tmuxControl, tmuxHas, tmuxName, tmuxVerb } from '../tmux.ts'
import { localeOf } from './env.ts'
import { sendFrame, TERM_MAX } from './handlers.ts'
import { type FromServe, ptyFrame } from './wire.ts'

export type ServeTerm = ReturnType<typeof openTerm>

// tmux's control mode, whatever carries it.
type Wire = {
  write: (s: string) => void
  read: AsyncIterable<Uint8Array>
  err: Promise<string> // what it said as it failed
  kill: () => void
  ends: () => Promise<boolean> // whether the terminal itself is gone; a rejection: not known
}
const spawnWire = (argv: string[], env?: Record<string, string | undefined>) => {
  const p = Bun.spawn(argv, { ...(env && { env }), stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  return {
    write(s: string) {
      try {
        void p.stdin.write(s)
        void Promise.resolve(p.stdin.flush()).catch(() => {})
      } catch {} // gone: its stdout ends too
    },
    read: p.stdout as AsyncIterable<Uint8Array>,
    err: new Response(p.stderr).text(),
    kill: () => p.kill(),
  }
}

// A panel that systemd runs (remote-cli.ts unit) takes what it started with it as it stops: a tmux server started there
// goes to a scope of its own, or a restart of the panel ends every terminal of the host.
const scoped = (argv: string[]) =>
  process.platform === 'linux' && process.env.INVOCATION_ID && Bun.which('systemd-run')
    ? ['systemd-run', '--user', '--scope', '--quiet', '--collect', ...argv]
    : argv

// tmux itself, over ssh or here.
function sshWire(host: string, argv: string[], env: Record<string, string | undefined>): Wire {
  const run = terminalArgv(host, tmuxControl(argv), false)
  return {
    ...spawnWire(host === 'local' ? scoped(run) : run, env),
    async ends() {
      const has = terminalArgv(host, tmuxHas(tmuxName(argv)), false)
      const code = await exitOf(Bun.spawn(has, { env, stdout: 'ignore', stderr: 'ignore' }))
      if (code !== 0 && code !== 1) throw new Error('not known')
      return code === 1
    },
  }
}

// hostd's line before term.attach's answer; null: not one (a login's banner).
function answer(l: string): { id?: number; error?: { message: string } } | null {
  try {
    const m = JSON.parse(l) as ReturnType<typeof answer>
    return typeof m === 'object' ? m : null
  } catch {
    return null
  }
}

// A host that only its hostd answers for (behind a hub): a connection of its own, term.attach on it, then tmux. bridge:
// the argv of a hostd connection (route.ts). terms: the host's list, on the client's own connection.
export function hostdWire(
  bridge: string[],
  argv: string[],
  terms: () => Promise<WorkspaceTerm[]>,
  env?: Record<string, string | undefined>,
): Wire {
  const x = termOf(tmuxName(argv))
  if (!x) throw new Error('only a workspace terminal opens on a host behind a hub')
  const w = spawnWire(bridge, env)
  const refused = Promise.withResolvers<string>()
  let open = false
  const queued: string[] = [] // for tmux, which gets nothing before hostd answered
  async function* read() {
    let head = new Uint8Array(0)
    for await (const b of w.read) {
      if (open) {
        yield b
        continue
      }
      const all = new Uint8Array(head.length + b.length)
      ;(all.set(head), all.set(b, head.length))
      head = all
      // other lines (a notification, a ping) may come before the answer
      for (let i = head.indexOf(10); i >= 0 && !open; i = head.indexOf(10)) {
        const l = new TextDecoder().decode(head.subarray(0, i)).trim()
        head = head.slice(i + 1)
        if (!l) continue
        const m = answer(l)
        if (m && m.id !== 1) continue
        if (!m || m.error) {
          refused.resolve(m?.error?.message ?? 'unreadable answer from the host')
          return w.kill()
        }
        open = true
        queued.splice(0).forEach((s) => w.write(s))
        if (head.length) yield head
      }
    }
  }
  w.write(`${JSON.stringify({ id: 1, method: 'term.attach', params: { ...x, open: tmuxVerb(argv) === 'new' } })}\n`)
  return {
    kill: w.kill,
    err: Promise.race([refused.promise, w.err]),
    write: (x) => void (open ? w.write(x) : queued.push(x)),
    read: read(),
    ends: async () => !(await terms()).some((t) => t.workspace === x.workspace && t.n === x.n),
  }
}

export function openTerm(o: {
  host: string
  wire?: Wire // else ssh's
  argv: string[] // tmuxNew's or tmuxAttach's
  cols: number
  rows: number
  by: string // this client, as the others are told whose size it is
  env: Record<string, string | undefined>
  data: (b: Uint8Array) => void
  size: (cols: number, rows: number, by: string) => void
  exit: (code: number, why?: string) => void // -1: the connection ended (why), not the terminal
  room: () => boolean // the page takes more
}) {
  const w = o.wire ?? sshWire(o.host, o.argv, { ...process.env, ...o.env, TERM: 'xterm-256color', TMUX: undefined })
  let want = { cols: o.cols, rows: o.rows },
    is = { ...want, by: o.by },
    ended = false
  const exit = (code: number, why?: string) => {
    if (ended) return
    ended = true
    w.kill()
    o.exit(code, why)
  }
  // tmux let this client go: the terminal ended, or a detach left it running.
  const ask = () =>
    void w.ends().then(
      (ends) => exit(ends ? 0 : -1),
      () => exit(-1),
    )
  const c = termControl(
    o.argv,
    w.write,
    {
      data: o.data,
      size: (cols, rows, by) => ((is = { cols, rows, by }), o.size(cols, rows, by)),
      exit: (code, error) => (code === null ? ask() : error && termGone(error) ? exit(0) : exit(code, error)),
    },
    { ...want, by: o.by },
    tmuxVerb(o.argv) === 'new',
  )
  const claim = () => ((is = { ...want, by: o.by }), c.resize(want.cols, want.rows, o.by))
  void (async () => {
    for await (const b of w.read) {
      c.feed(b)
      while (!ended && !o.room()) await Bun.sleep(20)
    }
    // ssh's shared connection may hold stderr open after it
    const why = (await Promise.race([w.err, Bun.sleep(500).then(() => '')])).trim()
    // tmux says what it refused on either; hostd has no stderr of it to give
    const said = why || c.said()
    if (said) exit(termGone(said) ? 0 : -1, said)
    else if (!ended) ask()
  })().catch((e: Error) => exit(-1, e.message))
  c.start()
  return {
    // typed here: the terminal takes this client's size
    input(s: string) {
      if (typed(s) && (is.by !== o.by || is.cols !== want.cols || is.rows !== want.rows)) claim()
      c.input(s)
    },
    resize(cols: number, rows: number) {
      want = { cols, rows }
      claim()
    },
    close: () => exit(-1),
  }
}

// A page's terminal pty: its output and size as frames to that page; end: once, as it exits.
export function pageTerm(
  client: Pick<Client, 'call'>,
  ws: ServerWebSocket<unknown>,
  pty: number,
  o: { host: string; argv: string[]; cols: number; rows: number; by: string },
  end: (code: number, why?: string) => void,
) {
  const { host, argv, by } = o
  const route = host === 'local' ? undefined : routeOf(host)
  const size = (cols: number, rows: number, who: string) =>
    sendFrame(
      ws,
      JSON.stringify({
        type: 'pty.size',
        pty,
        cols,
        rows,
        ...(who && who !== by && { by: who }),
      } satisfies FromServe),
    )
  return openTerm({
    ...o,
    ...(route
      && !route.shell && {
        wire: hostdWire(
          route.bridge(host, remoteBin(host), BRIDGE_ALIVE),
          argv,
          async () => (await client.call(host, 'host.terms', {})).terms,
        ),
      }),
    env: localeOf(host),
    data: (b) => sendFrame(ws, ptyFrame(pty, b)),
    size,
    exit: end,
    room: () => ws.getBufferedAmount() <= TERM_MAX,
  })
}
