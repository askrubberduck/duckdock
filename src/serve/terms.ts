// A page's duckdock terminal: tmux's control mode (term-control.ts) over ssh or here. The page gets raw output and draws
// it itself; a page that does not keep up is not read for, so tmux pauses the terminal's output and then sends its
// screen anew.
import { terminalArgv } from '../client/conn.ts'
import { termControl } from '../term-control.ts'
import { tmuxControl } from '../tmux.ts'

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
  exit: (code: number) => void // -1: the connection ended, not the terminal
  room: () => boolean // the page takes more
}) {
  const p = Bun.spawn(terminalArgv(o.host, tmuxControl(o.argv), false), {
    env: { ...process.env, ...o.env, TERM: 'xterm-256color', TMUX: undefined },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let want = { cols: o.cols, rows: o.rows },
    is = { ...want, by: o.by },
    ended = false
  const exit = (code: number) => {
    if (ended) return
    ended = true
    p.kill()
    o.exit(code)
  }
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
      exit,
    },
    { ...want, by: o.by },
  )
  const claim = () => ((is = { ...want, by: o.by }), c.resize(want.cols, want.rows, o.by))
  void (async () => {
    const err = new Response(p.stderr).text()
    for await (const b of p.stdout) {
      c.feed(b)
      while (!ended && !o.room()) await Bun.sleep(20)
    }
    const why = (await err).trim()
    // the terminal or its whole server is gone (it ended, the host restarted): not a connection to try again
    if (/can't find session|no server running|error connecting to/.test(why)) return exit(0)
    if (!ended && why) o.data(new TextEncoder().encode(`\x1b[31m${why.replaceAll('\n', '\r\n')}\x1b[0m\r\n`))
    exit(-1)
  })()
  c.start()
  return {
    // typed here: the terminal takes this client's size
    input(s: string) {
      if (is.by !== o.by || is.cols !== want.cols || is.rows !== want.rows) claim()
      c.input(s)
    },
    resize(cols: number, rows: number) {
      want = { cols, rows }
      claim()
    },
    close: () => exit(-1),
  }
}
