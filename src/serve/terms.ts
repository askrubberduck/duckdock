// A page's duckdock terminal: tmux's control mode (term-control.ts) over ssh or here. The page gets raw output and draws
// it itself; a page that does not keep up is not read for, so tmux pauses the terminal's output and then sends its
// screen anew.
import { terminalArgv } from '../client/conn.ts'
import { exitOf } from '../hostd/proc.ts'
import { termControl, typed } from '../term-control.ts'
import { tmuxControl, tmuxHas, tmuxName, tmuxVerb } from '../tmux.ts'

export type ServeTerm = ReturnType<typeof openTerm>

export function openTerm(o: {
  host: string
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
  const env = { ...process.env, ...o.env, TERM: 'xterm-256color', TMUX: undefined }
  const p = Bun.spawn(terminalArgv(o.host, tmuxControl(o.argv), false), {
    env,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let want = { cols: o.cols, rows: o.rows },
    is = { ...want, by: o.by },
    ended = false
  const exit = (code: number, why?: string) => {
    if (ended) return
    ended = true
    p.kill()
    o.exit(code, why)
  }
  const gone = (why: string) =>
    /can't find session|no sessions|no server running|\((No such file|Connection refused)/.test(why)
  // tmux let this client go: the terminal ended, or a detach left it running.
  const ask = () =>
    void exitOf(
      Bun.spawn(terminalArgv(o.host, tmuxHas(tmuxName(o.argv)), false), { env, stdout: 'ignore', stderr: 'ignore' }),
    ).then((code) => (code === 1 ? exit(0) : exit(-1)))
  const c = termControl(
    o.argv,
    (s) => {
      try {
        void p.stdin.write(s)
        void Promise.resolve(p.stdin.flush()).catch(() => {})
      } catch {} // gone: its stdout ends too
    },
    {
      data: o.data,
      size: (cols, rows, by) => ((is = { cols, rows, by }), o.size(cols, rows, by)),
      exit: (code, error) => (code === null ? ask() : error && gone(error) ? exit(0) : exit(code, error)),
    },
    { ...want, by: o.by },
    tmuxVerb(o.argv) === 'new',
  )
  const claim = () => ((is = { ...want, by: o.by }), c.resize(want.cols, want.rows, o.by))
  void (async () => {
    const err = new Response(p.stderr).text()
    for await (const b of p.stdout) {
      c.feed(b)
      while (!ended && !o.room()) await Bun.sleep(20)
    }
    // ssh's shared connection may hold stderr open after it
    const why = (await Promise.race([err, Bun.sleep(500).then(() => '')])).trim()
    if (gone(why)) return exit(0)
    if (why) exit(-1, why)
    else if (!ended) ask()
  })()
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
