import { afterEach, expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { SUDO_EXIT } from '../install-cmd.ts'
import { followOps, install, installed, installing, installOf, logText, terminal } from './installs.ts'
import { createMockClient, mockInstall } from './mock.ts'
import { noticeActs, resetStore, state } from './store.ts'

const run0 = mockInstall.run
afterEach(() => (resetStore(), (mockInstall.run = run0)))

const last = () => {
  const n = state.notices.at(-1)!
  return [n.level, n.text, noticeActs.get(n.id)?.label]
}

// The one decision after an op of the host's queue, for both frontends: running, then ok; failed keeps its log (Show
// log); stopped at sudo's password offers the terminal (its own op, tool.terminal), not while a retry runs; Retry runs it hidden
// again, and its success takes the frontend's done step too.
test("a hidden install: hostd's op, failed with its log, sudo, then a retry that installs", async () => {
  const c = createMockClient()
  const off = followOps(c)
  const runs: string[][] = []
  let end = (_: number) => {}
  mockInstall.run = (_, argv, say) => (
    runs.push(argv),
    say('step\n10%\r20%\r\n\x1b[31mno\x1b[0m\n'),
    new Promise((r) => (end = r))
  )
  const logs: string[] = [],
    terms: number[] = []
  let dones = 0
  const acts = {
    done: () => void dones++,
    log: (k: string) => void logs.push(k),
    term: () => void terms.push(1),
  }
  const host = 'local',
    key = 'local/graphify',
    tool = 'graphify'

  const p = install(c, host, tool, undefined, acts)
  while (!runs.length) await Bun.sleep(1)
  expect([installing(key), runs[0]![2]!.startsWith('exec </dev/null; ')]).toEqual([true, true]) // hidden
  expect(await install(c, host, tool, undefined, acts)).toBe(false) // one run at a time
  end(1)
  expect(await p).toBe(false)
  expect([installOf(key)?.code, installOf(key)?.sudo, logText(installOf(key)!.log)]).toEqual([
    1,
    false,
    'step\n20%\nno',
  ])
  expect(last()).toEqual(['error', t('install.fail', { tool, host, code: 1 }), t('install.showLog')])
  noticeActs.get(state.notices.at(-1)!.id)!.run()
  expect(logs).toEqual([key])

  let again = installOf(key)!.retry()
  while (runs.length < 2) await Bun.sleep(1)
  end(SUDO_EXIT)
  expect(await again).toBe(false)
  expect(installOf(key)?.sudo).toBe(true)
  expect(last()).toEqual(['error', t('install.sudo', { tool, host }), t('install.openTerm')])
  const sudoTerm = noticeActs.get(state.notices.at(-1)!.id)!.run

  again = installOf(key)!.retry()
  while (runs.length < 3) await Bun.sleep(1)
  sudoTerm() // the old toast's Open in terminal: refused while the retry runs
  expect([terms, installing(key)]).toEqual([[], true])
  end(0)
  expect(await again).toBe(true)
  expect([runs.length, installOf(key), installed(host), dones]).toEqual([3, undefined, 1, 1])
  expect(last()).toEqual(['ok', t('install.ok', { tool, host }), undefined])

  // sudo's stop: its terminal run drops the op
  const up = install(c, host, 'claude', {}, acts)
  while (runs.length < 4) await Bun.sleep(1)
  end(SUDO_EXIT)
  await up
  installOf('local/claude')!.term()
  expect(terms).toEqual([1])
  expect(installOf('local/claude')).toBeUndefined()
  off()
})

// Two asks of one host's ops: the second waits, queued, behind the first, and each frontend says so.
test('a second install waits queued behind the first', async () => {
  const c = createMockClient()
  const off = followOps(c)
  const ends: ((n: number) => void)[] = []
  mockInstall.run = () => new Promise((r) => ends.push(r))
  const acts = { done: () => {}, log: () => {}, term: () => {} }
  const a = install(c, 'server-1', 'graphify', undefined, acts),
    b = install(c, 'server-1', 'gh', undefined, acts)
  while (!ends.length || !installOf('server-1/gh')) await Bun.sleep(1)
  expect([installOf('server-1/graphify')?.queued, installOf('server-1/gh')?.queued]).toEqual([false, true])
  ends[0]!(0)
  while (ends.length < 2) await Bun.sleep(1)
  expect(installOf('server-1/gh')?.queued).toBe(false)
  ends[1]!(0)
  expect([await a, await b]).toEqual([true, true])
  off()
})

// The human's terminal run: its op goes before a queued install, says it waits for the terminal, and the run's exit
// goes to the host (tool.terminalDone), which says the result; no toast of its own (its frontend tells it).
test('a terminal run goes before a queued install and holds it till its exit reaches the host', async () => {
  const c = createMockClient()
  const off = followOps(c)
  const ends: ((n: number) => void)[] = []
  mockInstall.run = () => new Promise((r) => ends.push(r))
  const acts = { done: () => {}, log: () => {}, term: () => {} }
  const a = install(c, 'server-1', 'graphify', undefined, acts),
    b = install(c, 'server-1', 'gh', undefined, acts)
  while (!ends.length || !installOf('server-1/gh')) await Bun.sleep(1)
  let exit = (_: number) => {}
  const got: string[][] = []
  const term = terminal(c, 'server-1', 'tmux', false, (argv) => (got.push(argv), new Promise((r) => (exit = r))))
  while (!got.length) await Bun.sleep(1) // its op queued at the head (the mock answers at once)
  ends[0]!(0)
  while (!installOf('server-1/tmux')?.terminal) await Bun.sleep(1)
  expect(installOf('server-1/gh')?.queued).toBe(true)
  const n = state.notices.length
  exit(0)
  expect(await term).toEqual({ r: 'ok', code: 0 })
  expect(got[0]![2]?.startsWith('exec </dev/null')).toBe(false) // the terminal's argv
  while (ends.length < 2) await Bun.sleep(1)
  expect(state.notices.slice(n).map((x) => x.text)).not.toContain(t('install.ok', { tool: 'tmux', host: 'server-1' }))
  ends[1]!(0)
  expect([await a, await b]).toEqual([true, true])
  off()
})
