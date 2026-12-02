import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'

import { openTerm } from './serve/terms.ts'
import { until } from './test-hostd.ts'
import { tmuxAttach, tmuxNew } from './tmux.ts'

// Real tmux in a socket dir of its own.
const tmp = mkdtempSync('/tmp/dd-ctl-') // a socket path is short
const was = process.env.TMUX_TMPDIR
process.env.TMUX_TMPDIR = tmp
afterAll(() => {
  Bun.spawnSync(['tmux', '-L', 'duckdock', 'kill-server'], { env: process.env })
  if (was === undefined) delete process.env.TMUX_TMPDIR
  else process.env.TMUX_TMPDIR = was
  rmSync(tmp, { recursive: true, force: true })
})
const argv = tmuxNew('dd-w-1', '/tmp', ['sh'])
function open(a: string[], by: string, cols = 80, rows = 24) {
  const s = { text: '', sizes: [] as string[], code: undefined as number | undefined, held: false }
  const term = openTerm({
    host: 'local',
    argv: a,
    cols,
    rows,
    by,
    env: { LC_ALL: 'en_US.UTF-8', PS1: '$ ' },
    data: (b) => (s.text += new TextDecoder().decode(b)),
    size: (c, r, who) => s.sizes.push(`${c}x${r} ${who}`),
    exit: (c) => (s.code = c),
    room: () => !s.held,
  })
  return Object.assign(s, { term })
}
const has = (s: { text: string }, x: string) => until(() => s.text.includes(x), 8000, x)

test.skipIf(!Bun.which('tmux'))(
  'a terminal on two clients: what is typed arrives whole, history and size reach both, the slow one catches up, each learns the exit code',
  async () => {
    const mac = open(argv, 'mac')
    await has(mac, '$')
    mac.term.input(`printf '%s|' 'цвет 日本 it'"'"'s $HOME; -x;' 'a\\b' ';'\r`)
    await has(mac, "цвет 日本 it's $HOME; -x;|a\\b|;|")
    mac.term.input('seq 1 300; echo EN""D\r')
    await has(mac, 'END')
    const phone = open(tmuxAttach(argv)!, 'phone', 40, 20)
    await has(phone, 'END')
    // the snapshot: every line once, as history, not tmux's screen
    expect([...phone.text.matchAll(/^(\d+)\r?$/gm)].map((m) => Number(m[1]))).toEqual(
      Array.from({ length: 300 }, (_, i) => i + 1),
    )
    expect(phone.text).not.toContain('\x1b[?1049h')
    await until(() => mac.sizes.at(-1) === '40x20 phone', 5000, 'the size of the one that opened')
    mac.term.input('echo mi""ne\r') // typed there: its size
    await until(() => phone.sizes.at(-1) === '80x24 mac', 5000, 'the size of the one that typed')
    phone.held = true
    mac.term.input('yes 0123456789012345678901234567890123456789 | head -c 8000000; echo; echo FI""N\r')
    await until(() => /FIN\r?\n/.test(mac.text.slice(-4000)), 20_000, 'the flood')
    phone.held = false
    await until(() => /FIN\r?\n/.test(phone.text.slice(-4000)), 10_000, 'the slow one')
    mac.term.input('exit 3\r')
    await until(() => mac.code !== undefined && phone.code !== undefined, 8000, 'both exits')
    expect([mac.code, phone.code]).toEqual([3, 3])
    // gone: no connection to try again
    await Bun.sleep(3500) // tmux.ts's own delay (pane-died)
    const late = open(tmuxAttach(argv)!, 'late')
    await until(() => late.code !== undefined, 5000, 'no session')
    expect(late.code).toBe(0)
  },
  60_000,
)

test.skipIf(!Bun.which('tmux'))(
  'a closed client leaves the terminal, and opens it in a full screen program again',
  async () => {
    const argv2 = tmuxNew('dd-w-2', '/tmp', ['sh'])
    const a = open(argv2, 'mac')
    await has(a, '$')
    a.term.input("printf '\\033[?1049h\\033[H'; echo FU''LL; printf '\\033[?2004h'; cat\r")
    await has(a, 'FULL')
    a.term.close()
    expect(a.code).toBe(-1)
    const b = open(tmuxAttach(argv2)!, 'mac')
    await has(b, 'FULL')
    expect(b.text).toContain('\x1b[?1049h')
    b.term.input('\x03exit\r')
    await until(() => b.code !== undefined, 8000, 'its exit')
  },
  30_000,
)
