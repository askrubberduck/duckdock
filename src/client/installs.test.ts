import { afterEach, expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { SUDO_EXIT } from '../install-cmd.ts'
import { until } from '../test-hostd.ts'
import { followOps, install, installing, installOf, logText, terminal } from './installs.ts'
import { createMockClient, mockInstall } from './mock.ts'
import { noticeActs, resetStore, state } from './store.ts'
import type { ClientUpdate } from './types.ts'

const run0 = mockInstall.run
afterEach(() => (resetStore(), (mockInstall.run = run0)))

const NO_STEPS = { log() {}, term() {} }
const last = () => {
  const n = state.notices.at(-1)!
  return [n.level, n.text, noticeActs.get(n.id)?.label]
}

// The one decision after an op of the host's queue, for both frontends: running, then ok; failed keeps its log (Show
// log); stopped at sudo's password offers the terminal (its own op, tool.terminal), not while a retry runs; Retry runs it hidden
// again.
test("a hidden install: hostd's op, failed with its log, sudo, then a retry that installs", async () => {
  const c = createMockClient()
  const logs: string[] = [],
    terms: string[] = []
  const off = followOps(c, { log: (k) => void logs.push(k), term: (host, tool) => void terms.push(`${host}/${tool}`) })
  const runs: string[][] = []
  let end = (_: number) => {}
  mockInstall.run = (_, argv, say) => (
    runs.push(argv),
    say('step\n10%\r20%\r\n\x1b[31mno\x1b[0m\n'),
    new Promise((r) => (end = r))
  )
  const host = 'local',
    key = 'local/graphify',
    tool = 'graphify'

  await install(c, host, tool, undefined)
  await until(() => runs.length)
  expect([installing(key), runs[0]![2]!.startsWith('exec </dev/null; ')]).toEqual([true, true]) // hidden
  await install(c, host, tool, undefined) // one run at a time: the client or hostd takes no second
  end(1)
  const failed = () => !installing(key) && installOf(key)?.log
  await until(failed)
  expect(runs.length).toBe(1)
  expect([installOf(key)?.code, installOf(key)?.sudo, logText(installOf(key)!.log)]).toEqual([
    1,
    false,
    'step\n20%\nno',
  ])
  expect(last()).toEqual(['error', t('install.fail', { tool, host, code: 1 }), t('install.showLog')])
  noticeActs.get(state.notices.at(-1)!.id)!.run()
  expect(logs).toEqual([key])

  await installOf(key)!.retry()
  await until(() => runs.length > 1)
  end(SUDO_EXIT)
  await until(failed)
  expect(installOf(key)?.sudo).toBe(true)
  expect(last()).toEqual(['error', t('install.sudo', { tool, host }), t('install.openTerm')])
  const sudoTerm = noticeActs.get(state.notices.at(-1)!.id)!.run

  await installOf(key)!.retry()
  await until(() => runs.length > 2)
  sudoTerm() // the old toast's Open in terminal: refused while the retry runs
  expect([terms, installing(key)]).toEqual([[], true])
  end(0)
  await until(() => !installing(key))
  expect([runs.length, installOf(key)]).toEqual([3, undefined])
  expect(last()).toEqual(['ok', t('install.ok', { tool, host }), undefined])

  // sudo's stop: its terminal run drops the op
  await install(c, host, 'claude', {})
  await until(() => runs.length > 3)
  end(SUDO_EXIT)
  await until(() => installOf('local/claude')?.sudo)
  installOf('local/claude')!.term()
  expect(terms).toEqual(['local/claude'])
  expect(installOf('local/claude')).toBeUndefined()
  off()
})

// Two asks of one host's ops: the second waits, queued, behind the first, and each frontend says so.
test('a second install waits queued behind the first', async () => {
  const c = createMockClient()
  const off = followOps(c, NO_STEPS)
  const ends: ((n: number) => void)[] = []
  mockInstall.run = () => new Promise((r) => ends.push(r))
  await install(c, 'server-1', 'graphify', undefined)
  await install(c, 'server-1', 'gh', undefined)
  await until(() => ends.length && installOf('server-1/gh'))
  expect([installOf('server-1/graphify')?.queued, installOf('server-1/gh')?.queued]).toEqual([false, true])
  ends[0]!(0)
  await until(() => ends.length > 1)
  expect(installOf('server-1/gh')?.queued).toBe(false)
  ends[1]!(0)
  await until(() => !installing('server-1/gh'))
  off()
})

// The human's terminal run: its op goes before a queued install, says it waits for the terminal, and the run's exit
// goes to the host (tool.terminalDone), which says the result; no toast of its own (its frontend tells it).
test('a terminal run goes before a queued install and holds it till its exit reaches the host', async () => {
  const c = createMockClient()
  const off = followOps(c, NO_STEPS)
  const ends: ((n: number) => void)[] = []
  mockInstall.run = () => new Promise((r) => ends.push(r))
  await install(c, 'server-1', 'graphify', undefined)
  await install(c, 'server-1', 'gh', undefined)
  await until(() => ends.length && installOf('server-1/gh'))
  let exit = (_: number) => {}
  const got: string[][] = []
  const term = terminal(c, 'server-1', 'tmux', false, (argv) => (got.push(argv), new Promise((r) => (exit = r))))
  await until(() => installOf('server-1/tmux')?.queued)
  ends[0]!(0)
  await until(() => installOf('server-1/tmux')?.terminal)
  expect(installOf('server-1/gh')?.queued).toBe(true)
  const n = state.notices.length
  exit(0)
  expect(await term).toEqual({ r: 'ok', code: 0 })
  expect(got[0]![2]?.startsWith('exec </dev/null')).toBe(false) // the terminal's argv
  await until(() => ends.length > 1)
  expect(state.notices.slice(n).map((x) => x.text)).not.toContain(t('install.ok', { tool: 'tmux', host: 'server-1' }))
  ends[1]!(0)
  await until(() => !installing('server-1/gh'))
  off()
})

// One set of steps for each frontend: an op that another client asked for gets this client's Show log. A host that
// drops loses its ops' rows till it is back (#831: no answer of a host off line); an op that failed meanwhile toasts
// at its return, once.
test("another client's op takes this one's steps; a dropped host's ops go till its return", async () => {
  const c = createMockClient()
  let tell = (_: ClientUpdate) => {},
    down = false
  const on = c.on,
    hosts = c.hosts
  c.on = (fn) => ((tell = fn), on(fn))
  c.hosts = () => hosts().map((h) => (h.name === 'server-1' ? { ...h, connected: !down } : h))
  const logs: string[] = []
  const off = followOps(c, { log: (k) => void logs.push(k), term: () => {} })
  let end = (_: number) => {}
  mockInstall.run = (_, __, say) => (say('no\n'), new Promise((r) => (end = r)))
  const key = 'server-1/gh'
  await c.call('server-1', 'tool.install', { tool: 'gh' }) // not through install(): another client's
  await until(() => installing(key))

  down = true
  tell({ type: 'hosts', host: 'server-1' })
  expect(installOf(key)).toBeUndefined()
  const n = state.notices.length
  end(1) // its hostOps event comes while the host is off line
  await until(() => c.call('server-1', 'host.ops', {}).then((l) => l.some((x) => x.state === 'failed')))
  expect([installOf(key), state.notices.length]).toEqual([undefined, n])

  down = false
  tell({ type: 'hosts', host: 'server-1' })
  await until(() => installOf(key)?.log)
  expect(installOf(key)?.code).toBe(1)
  expect(state.notices.length).toBe(n + 1)
  expect(last()).toEqual(['error', t('install.fail', { tool: 'gh', host: 'server-1', code: 1 }), t('install.showLog')])
  noticeActs.get(state.notices.at(-1)!.id)!.run()
  expect(logs).toEqual([key])
  off()
})
