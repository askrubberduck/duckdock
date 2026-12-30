// A duckdock terminal (Client.terminal): tmux's control mode (lib/term-control.ts) over ssh, a hostd connection or here. Its
// window gets raw output and draws it itself; one that does not keep up is not read for, so tmux pauses the terminal's
// output and then sends its screen anew.
import { homedir } from 'node:os'

import { afterAnswer, rpcLine } from '../lib/lines.ts'
import { termControl, typed } from '../lib/term-control.ts'
import { nativeOf, termGone, termOf, tmuxControl, tmuxHas, tmuxName, tmuxVerb } from '../lib/tmux.ts'
import { exitOf, pipeWrite, userScope } from '../node/proc.ts'
import type { Result } from '../protocol.ts'
import { terminalArgv } from './hosts/conn.ts'
import { remoteBin } from './hosts/hosts.ts'
import { routeOf } from './hosts/route.ts'
import type { Terminal, TerminalOpts } from './types.ts'

// tmux's control mode, whatever carries it.
type Wire = {
  write: (s: string) => void
  read: AsyncIterable<Uint8Array>
  err: Promise<string> // what it said as it failed
  kill: () => void
  ends: () => Promise<boolean> // whether the terminal itself is gone; a rejection: not known
}
export const spawnWire = (argv: string[], env?: Record<string, string | undefined>, cwd?: string) => {
  const p = Bun.spawn(argv, { cwd, ...(env && { env }), stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  return {
    write: (s: string) => void pipeWrite(p, s),
    read: p.stdout as AsyncIterable<Uint8Array>,
    err: new Response(p.stderr).text(),
    kill: () => p.kill(),
  }
}

// A panel that systemd runs (serve/remote/cli.ts unit) takes what it started with it as it stops: a tmux server started there
// goes to a scope of its own, or a restart of the panel ends every terminal of the host.
const scoped = (argv: string[]) => (process.env.INVOCATION_ID ? userScope(argv) : argv)

// tmux itself, over ssh or here.
function sshWire(host: string, argv: string[], env: Record<string, string | undefined>): Wire {
  const run = terminalArgv(host, tmuxControl(argv), false)
  return {
    // a local terminal without a dir of its own starts in the home folder (tmuxNew)
    ...spawnWire(host === 'local' ? scoped(run) : run, env, homedir()),
    async ends() {
      const has = terminalArgv(host, tmuxHas(tmuxName(argv)), false)
      const code = await exitOf(Bun.spawn(has, { env, stdout: 'ignore', stderr: 'ignore' }))
      if (code !== 0 && code !== 1) throw new Error('not known')
      return code === 1
    },
  }
}

// A host that only its hostd answers for (behind a hub): a connection of its own, term.attach on it, then tmux. bridge:
// the argv of a hostd connection (hosts/route.ts). terms: the host's list, on the client's own connection.
export function hostdWire(
  bridge: string[],
  argv: string[],
  terms: () => Promise<Result<'host.terms'>>,
  env?: Record<string, string | undefined>,
): Wire {
  const name = tmuxName(argv),
    x = termOf(name),
    session = nativeOf(name)
  if (!x && !session) throw new Error('only a duckdock terminal opens on a host behind a hub')
  const w = spawnWire(bridge, env)
  const refused = Promise.withResolvers<string>()
  let open = false
  const queued: string[] = [] // for tmux, which gets nothing before hostd answered
  async function* read() {
    try {
      for await (const b of afterAnswer(w.read)) {
        if (!open) {
          open = true
          queued.splice(0).forEach((s) => w.write(s))
        }
        if (b.length) yield b
      }
    } catch (e) {
      refused.resolve((e as Error).message)
      w.kill()
    }
  }
  w.write(rpcLine({ id: 1, method: 'term.attach', params: { ...(x ?? { session }), open: tmuxVerb(argv) === 'new' } }))
  return {
    kill: w.kill,
    err: Promise.race([refused.promise, w.err]),
    write: (x) => void (open ? w.write(x) : queued.push(x)),
    read: read(),
    async ends() {
      const r = await terms()
      return x ? !r.terms.some((t) => t.workspace === x.workspace && t.n === x.n) : !r.sessions.includes(session!)
    },
  }
}

// wire: else ssh's
export function openTerm(o: TerminalOpts & { wire?: Wire }): Terminal {
  const w = o.wire ?? sshWire(o.host, o.argv, { ...process.env, ...o.env, TERM: 'xterm-256color', TMUX: undefined })
  let want = { cols: o.cols, rows: o.rows },
    is = { ...want, by: o.by },
    ended = false,
    idle: Timer | undefined // since the last bytes were read
  const exit = (code: number, why?: string) => {
    if (ended) return
    ended = true
    clearTimeout(idle)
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
  )
  const claim = () => ((is = { ...want, by: o.by }), c.resize(want.cols, want.rows, o.by))
  void (async () => {
    for await (const b of w.read) {
      clearTimeout(idle)
      c.feed(b)
      while (!ended && !o.room()) await Bun.sleep(20)
      if (!ended) idle = setTimeout(c.nudge, 1000)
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

// A host's, by its own way: ssh, or behind a hub a hostd connection. terms: the host's list, on the client's connection.
export function hostTerm(o: TerminalOpts, terms: () => Promise<Result<'host.terms'>>) {
  const route = o.host === 'local' ? undefined : routeOf(o.host)
  return openTerm({
    ...o,
    ...(route && !route.shell && { wire: hostdWire(route.bridge(o.host, remoteBin(o.host)), o.argv, terms) }),
  })
}
