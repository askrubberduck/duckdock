import { afterEach, expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { SUDO_EXIT } from './install.ts'
import { install, installed, installing, installOf, logText } from './installs.ts'
import { noticeActs, resetStore, state } from './store.ts'
import type { Client } from './types.ts'

afterEach(() => resetStore())

// hostd's host.status: graphify there once present.
let present = false
const call = async (_: string, m: string) =>
  m === 'host.status' ? { tools: { graphify: present ? { path: 'g' } : null } } : null
const last = () => {
  const n = state.notices.at(-1)!
  return [n.level, n.text, noticeActs.get(n.id)?.label]
}

// The one decision after a hidden run, for both frontends: running, then ok; failed keeps its log (Show log); stopped
// at sudo's password offers the terminal, not while a retry runs; Retry runs it hidden again, and its success takes the
// frontend's done step too.
test('a hidden install: running, failed with its log, sudo, then a retry that installs', async () => {
  const runs: string[][] = []
  let code = 1,
    end = (_: number) => {}
  const hidden: Client['hidden'] = (_, argv, onData) => (
    runs.push(argv),
    onData('step\n10%\r20%\r\n\x1b[31mno\x1b[0m\n'),
    new Promise((r) => (end = r))
  )
  const client = { call, hidden } as never
  const logs: string[] = [],
    terms: number[] = []
  let dones = 0
  const acts = { done: () => void dones++, log: (k: string) => void logs.push(k), term: () => void terms.push(1) }
  const host = 'box',
    key = 'box/graphify',
    tool = 'graphify'

  const p = install(client, host, tool, undefined, acts)
  while (!installing(key)) await Bun.sleep(1)
  expect(runs[0]![2]!.startsWith('exec </dev/null; ')).toBe(true) // hidden
  expect(await install(client, host, tool, undefined, acts)).toBe(false) // one run at a time
  end(code)
  expect(await p).toBe(false)
  expect([installOf(key)?.code, installOf(key)?.sudo, logText(installOf(key)!.log)]).toEqual([
    1,
    false,
    'step\n20%\nno',
  ])
  expect(last()).toEqual(['error', t('install.fail', { tool, host, code: 1 }), t('install.showLog')])
  noticeActs.get(state.notices.at(-1)!.id)!.run()
  expect(logs).toEqual([key])

  code = SUDO_EXIT
  let again = installOf(key)!.retry()
  while (installOf(key)?.code !== undefined) await Bun.sleep(1)
  end(code)
  expect(await again).toBe(false)
  expect(installOf(key)?.sudo).toBe(true)
  expect(last()).toEqual(['error', t('install.sudo', { tool, host }), t('install.openTerm')])
  const sudoTerm = noticeActs.get(state.notices.at(-1)!.id)!.run

  present = true
  again = installOf(key)!.retry()
  while (installOf(key)?.code !== undefined) await Bun.sleep(1)
  sudoTerm() // the old toast's Open in terminal: refused while the retry runs
  expect([terms, installing(key)]).toEqual([[], true])
  end(0)
  expect(await again).toBe(true)
  expect([runs.length, installOf(key), installed(host), dones]).toEqual([3, undefined, 1, 1])
  expect(last()).toEqual(['ok', t('install.ok', { tool, host }), undefined])

  present = false // failed again: its terminal run drops it and takes the old way
  const last2 = install(client, host, tool, undefined, acts)
  while (!installing(key)) await Bun.sleep(1)
  end(1)
  await last2
  installOf(key)!.term()
  expect([terms, installOf(key)]).toEqual([[1], undefined])
})
