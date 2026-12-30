import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { nativeEnded } from '../client/agents/native.ts'
import { openTerm } from '../client/terms.ts'
import type { Client } from '../client/types.ts'
import { hostTerms } from '../hostd/terms.ts'
import { asSessionId } from '../protocol/ids.ts'
import { until } from '../test-hostd.ts'
import { GONE, noTerms, tmuxAttach, tmuxHas, tmuxKill, tmuxNew } from './tmux.ts'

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
  const s = {
    why: '',
    text: '',
    sizes: [] as string[],
    unsized: '',
    code: undefined as number | undefined,
    held: false,
  }
  const term = openTerm({
    host: 'local',
    argv: a,
    cols,
    rows,
    by,
    env: { LC_ALL: 'en_US.UTF-8', PS1: '$ ' },
    data(b) {
      s.text += new TextDecoder().decode(b)
      if (!s.sizes.length) s.unsized = s.text // drawn before its size
    },
    size: (c, r, who) => s.sizes.push(`${c}x${r} ${who}`),
    exit: (c, why = '') => ((s.code = c), (s.why = why)),
    room: () => !s.held,
  })
  return Object.assign(s, { term })
}
const has = (s: { text: string }, x: string) => until(() => s.text.includes(x), 8000, x)

test.skipIf(!Bun.which('tmux'))(
  'a terminal on two clients: what is typed arrives whole, history and size reach both, the slow one catches up, each learns the exit code',
  async () => {
    const mac = open(argv, 'mac')
    mac.term.input('echo ear""ly\r') // before tmux answered anything
    await has(mac, 'early')
    mac.term.input(`printf '%s|' 'цвет 日本 it'"'"'s $HOME; -x;' 'a\\b' ';'\r`)
    await has(mac, "цвет 日本 it's $HOME; -x;|a\\b|;|")
    mac.term.input('seq 1 300; echo EN""D\r')
    await has(mac, 'END')
    const phone = open(argv, 'phone', 40, 20)
    await has(phone, 'END')
    // the snapshot: every line once, as history, not tmux's screen
    expect([...phone.text.matchAll(/^(\d+)\r?$/gm)].map((m) => Number(m[1]))).toEqual(
      Array.from({ length: 300 }, (_, i) => i + 1),
    )
    expect(phone.text).not.toContain('\x1b[?1049h')
    phone.term.input('echo phone\r') // typed there: its size
    await until(() => mac.sizes.at(-1) === '40x20 phone', 5000, 'the size of the one that typed')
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
    // at once: a new one, while tmux keeps the last (the only session) for its exit code; pane-died's kill of it is not
    // the new one's
    const anew = open(argv, 'mac')
    anew.term.input('echo an""ew\r')
    await has(anew, 'anew')
    expect(anew.text).not.toContain('FIN')
    const second = open(argv, 'phone') // a live one is joined
    await has(second, 'anew')
    await Bun.sleep(4000) // past lib/tmux.ts's own delay (pane-died)
    expect([anew.code, second.code]).toEqual([undefined, undefined])
    anew.term.input('exit 4\r')
    await until(() => Bun.spawnSync(tmuxHas('dd-w-1'), { env: process.env }).exitCode === 1, 5000, 'its end')
    const third = open(argv, 'third') // before its clients are told (once a second)
    await until(() => anew.code !== undefined && second.code !== undefined, 8000, 'both exits')
    expect([anew.code, second.code, third.code]).toEqual([4, 4, undefined])
    third.term.input('kill -KILL $$\r')
    await until(() => third.code === (process.platform === 'darwin' ? 128 : 137), 8000, 'its exit') // no number there
    // gone: no connection to try again
    await Bun.sleep(3500)
    const late = open(tmuxAttach(argv)!, 'late')
    await until(() => late.code !== undefined, 5000, 'no session')
    expect(late.code).toBe(0)
  },
  60_000,
)

// A client learns an exit up to a second late: that of the last terminal took the chat back under a new one (2026-12-03).
test.skipIf(!Bun.which('tmux'))("an agent's late exit takes no chat back that is open again", async () => {
  const calls: string[] = []
  const call = (async (_: string, k: string) =>
    k === 'host.terms' ? hostTerms(new Set()) : (calls.push(k), {})) as unknown as Client['call']
  const ended = (code: number) => nativeEnded(call, 'local', asSessionId('s'), code)
  const nat = tmuxNew('dd-s-native', '/tmp', ['sh'])
  const old = open(nat, 'mac')
  await has(old, '$')
  old.term.input('exit 3\r')
  await until(() => Bun.spawnSync(tmuxHas('dd-s-native'), { env: process.env }).exitCode === 1, 5000, 'its end')
  const anew = open(nat, 'phone')
  await has(anew, '$')
  await until(() => old.code === 3, 5000, 'the late exit')
  expect([await ended(old.code!), await ended(-1), calls]).toEqual([false, false, []])
  anew.term.input('exit 0\r')
  await until(() => anew.code === 0, 5000, 'its exit')
  expect([await ended(0), calls]).toEqual([true, ['session.reclaim']])
})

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
    const at = b.text.length
    b.term.input('\x03')
    await until(() => b.text.slice(at).includes('$'), 8000, 'the prompt') // a Ctrl+C drops what is typed right after it
    b.term.input('exit\r')
    await until(() => b.code !== undefined, 8000, 'its exit')
  },
  30_000,
)

// Opening a terminal elsewhere once took its size from the one that types in it.
test.skipIf(!Bun.which('tmux'))(
  'the size is of the one that types: who opens draws at it, who resizes as it opens too; its own window back takes a new one',
  async () => {
    const argv4 = tmuxNew('dd-w-4', '/tmp', ['sh'])
    const MAC = 'the mac, "Ann\'s"'
    const real = () =>
      Bun.spawnSync(
        [
          'tmux',
          '-L',
          'duckdock',
          'display-message',
          '-p',
          '-t',
          '=dd-w-4:',
          '#{window_width}x#{window_height} #{@dd_by}',
        ],
        { env: { ...process.env, TMUX: undefined } },
      )
        .stdout.toString()
        .trim()
    const mac = open(argv4, MAC)
    await has(mac, '$')
    expect(real()).toBe(`80x24 ${MAC}`) // a new one: nobody's
    for (const a of [argv4, tmuxAttach(argv4)!]) {
      const phone = open(a, 'phone', 40, 20)
      phone.term.resize(44, 22) // its window's first layout
      await has(phone, '$')
      expect([phone.sizes, phone.unsized, real()]).toEqual([[`80x24 ${MAC}`], '', `80x24 ${MAC}`])
      phone.term.close()
    }
    const phone = open(argv4, 'phone', 40, 20)
    await has(phone, '$')
    phone.term.input('echo phone\r')
    await until(() => mac.sizes.at(-1) === '40x20 phone', 5000, 'the size of the one that typed')
    // there and back before tmux tells of it: the one it was taken from knows
    mac.term.resize(80, 24)
    await until(() => phone.sizes.length === 2, 5000, 'the mac has it')
    const told = phone.sizes.length
    phone.term.resize(41, 21)
    await until(() => real() === '41x21 phone', 5000, 'the phone has it')
    mac.term.resize(80, 24)
    await until(() => phone.sizes.slice(told).at(-1) === `80x24 ${MAC}`, 5000, 'taken back')
    phone.term.resize(40, 20)
    await until(() => mac.sizes.at(-1) === '40x20 phone', 5000, 'the phone has it')
    // a plain attach in a full screen has it now: a control client that opens moves nothing
    const plain = Bun.spawn(argv4, {
      env: { ...process.env, TMUX: undefined, TERM: 'xterm-256color' },
      terminal: { cols: 120, rows: 35, data: () => {} },
    })
    await until(() => real() === '120x35 phone', 8000, 'the plain attach')
    for (const a of [argv4, tmuxAttach(argv4)!]) {
      const late = open(a, 'late', 50, 20)
      await has(late, '$')
      await Bun.sleep(300) // a resize tmux would make after the snapshot
      expect([late.sizes, real()]).toEqual([['120x35 phone'], '120x35 phone'])
      late.term.close()
    }
    mac.term.resize(80, 24) // held again, the plain one still on it
    await until(() => real() === `80x24 ${MAC}`, 5000, 'the mac has it')
    const late = open(argv4, 'late', 50, 20)
    await has(late, '$')
    await Bun.sleep(300)
    expect([late.sizes, real()]).toEqual([[`80x24 ${MAC}`], `80x24 ${MAC}`])
    late.term.close()
    phone.term.resize(40, 20)
    await until(() => real() === '40x20 phone', 5000, 'the phone has it again')
    phone.term.close()
    plain.kill()
    await plain.exited
    const back = open(tmuxAttach(argv4)!, 'phone', 60, 30)
    await has(back, '$')
    expect(real()).toBe('60x30 phone')
    // two windows of one name: the last to open has it, the other leaves it
    const twin = open(tmuxAttach(argv4)!, 'phone', 70, 35)
    await until(() => back.sizes.at(-1) === '70x35 phone', 5000, 'the other window')
    await Bun.sleep(2500) // two of tmux's reports: none answers the other
    expect([real(), back.sizes, twin.sizes]).toEqual(['70x35 phone', ['60x30 phone', '70x35 phone'], ['70x35 phone']])
    const early = open(tmuxAttach(argv4)!, 'early', 50, 20)
    early.term.input('echo \r') // typed before it opened
    await until(() => early.sizes.at(-1) === '50x20 early', 5000, 'typed as it opened')
    early.term.input('exit\r')
    await until(() => mac.code !== undefined, 8000, 'its exit')
  },
  30_000,
)

// A program may split the window, and a client may be detached: neither ends the terminal, nor draws over it.
test.skipIf(!Bun.which('tmux'))(
  'a split pane stays out of the terminal; a detach is not its end; one that cannot start says why',
  async () => {
    const run = (...a: string[]) =>
      Bun.spawnSync(['tmux', '-L', 'duckdock', ...a], { env: { ...process.env, TMUX: undefined } })
    const a = open(tmuxNew('dd-w-3', '/tmp', ['sh']), 'mac')
    await has(a, '$')
    expect(a.text.split('$').length).toBe(2) // no history: its first line is not there twice
    run('split-window', '-b', '-t', '=dd-w-3:', 'echo INTRUDER; sleep 1')
    await Bun.sleep(2500) // the pane's whole life, and tmux's telling of it
    expect([a.text.includes('INTRUDER'), a.code]).toEqual([false, undefined])
    a.term.input('echo st""ill\r')
    await has(a, 'still')
    run('detach-client', '-s', '=dd-w-3')
    await until(() => a.code !== undefined, 8000, 'let go')
    expect(a.code).toBe(-1)
    const bad = open(['tmux', '-L', 'duckdock', 'start', ';', 'nonsense'], 'mac')
    await until(() => bad.code !== undefined, 8000, 'refused')
    expect([bad.code, bad.why]).toEqual([-1, expect.stringContaining('nonsense')])
    run('kill-session', '-t', '=dd-w-3')
  },
  30_000,
)

// One rule for "the terminal is gone" (lib/tmux.ts GONE), read here and by a host's shell: three copies once disagreed.
test.skipIf(!Bun.which('tmux'))(
  'what tmux says of a terminal that is not there reads as gone in both forms; any other failure as neither',
  () => {
    const dir = mkdtempSync('/tmp/dd-gone-')
    const run = (argv: string[], env: Record<string, string | undefined> = {}) => {
      const r = Bun.spawnSync(argv, { env: { ...process.env, TMUX: undefined, TMUX_TMPDIR: dir, ...env } })
      return { code: r.exitCode, said: r.stdout.toString() + r.stderr.toString() }
    }
    const both = (env = {}) => {
      const r = run(tmuxKill('dd-a-1'), env)
      return [r.code !== 0 && noTerms(r.code, r.said), run(tmuxHas('dd-a-1'), env).code]
    }
    try {
      const real: unknown[] = [both()] // no server was ever there
      run(['tmux', '-L', 'duckdock', 'new', '-d', '-s', 'dd-a-10', 'sleep', '60'])
      real.push(both()) // another session, whose name it begins
      expect(run(tmuxHas('dd-a-10')).code).toBe(0)
      run(['tmux', '-L', 'duckdock', 'kill-server'])
      real.push(both()) // the server ended
      expect(real).toEqual([
        [true, 1],
        [true, 1],
        [true, 1],
      ])
      // a tmux that says each in turn
      writeFileSync(join(dir, 'tmux'), '#!/bin/sh\necho "$SAYS" >&2\nexit ${RC:-1}\n', { mode: 0o755 })
      const fake = (SAYS: string, RC = '1') => both({ PATH: `${dir}:${process.env.PATH}`, SAYS, RC })
      for (const x of [...GONE.map((y) => `tmux: ${y.join('/tmp/x ')} x`), ''])
        expect([x, ...fake(x)]).toEqual([x, !!x, x ? 1 : 2])
      expect(fake('sh: tmux: not found', '127')).toEqual([true, 1])
      for (const x of ['Permission denied', 'No such file or directory'])
        expect(fake(`couldn't create directory /tmp/x (${x})`)).toEqual([false, 2])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
