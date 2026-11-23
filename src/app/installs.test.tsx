/** @jsxImportSource react */
import { afterEach, expect, test } from 'bun:test'

import { install, installing } from '../client/installs.ts'
import { noticeActs, resetStore, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { html } from './factory-harness.tsx'
import { Version } from './ui/version.tsx'

afterEach(() => resetStore())

// An install runs hidden (client/installs.ts): the ring spins meanwhile and opens the log; a failure is an error
// toast whose Show log opens the log, and a red ring whose tip carries the error.
test('Version: a spinning ring while it installs hidden; failed: the red ring and the toast', async () => {
  let end = (_: number) => {}
  const client = {
    call: async (_: string, m: string) => (m === 'host.status' ? { tools: { graphify: null } } : null),
    hidden: () => new Promise<number>((r) => (end = r)),
  }
  const logs: string[] = []
  const ring = () =>
    html(
      <Version
        tool="graphify"
        host="box"
        x={null}
        install={() => {}}
      />,
    )
  expect(ring()).toContain(t('install.tip', { tool: 'graphify', host: 'box' }))
  const p = install(client as never, 'box', 'graphify', undefined, {
    done() {},
    log: (k) => void logs.push(k),
    term() {},
  })
  while (!installing('box/graphify')) await Bun.sleep(1)
  expect(ring()).toContain('aria-busy="true"')
  expect(ring()).toContain(t('install.runInstallTip', { tool: 'graphify', host: 'box' }))
  end(1)
  await p
  const fail = t('install.fail', { tool: 'graphify', host: 'box', code: 1 })
  expect(ring()).not.toContain('aria-busy')
  expect(ring()).toContain('class="ver fail"')
  expect(ring()).toContain(t('install.failTip', { error: fail }))
  const n = state.notices.at(-1)!
  expect([n.level, n.text, noticeActs.get(n.id)?.label]).toEqual(['error', fail, t('install.showLog')])
  noticeActs.get(n.id)!.run()
  expect(logs).toEqual(['box/graphify'])
})

// An update's target shows at once while it runs; after it, a check for a while, then the plain number.
test('Version: the target while it updates, then a check', async () => {
  let end = (_: number) => {}
  const client = {
    call: async (_: string, m: string) =>
      m === 'host.status' ? { tools: { gh: { version: '2.1' } } } : m === 'tool.updates' ? { latest: {} } : null,
    hidden: () => new Promise<number>((r) => (end = r)),
  }
  state.updates.set('box', { latest: { gh: '2.2' } } as never)
  const ver = () =>
    html(
      <Version
        tool="gh"
        host="box"
        x={{ version: '2.1' } as never}
        install={() => {}}
      />,
    )
  expect(ver()).toContain(t('install.updateTip', { tool: 'gh', host: 'box', version: '2.2' }))
  const p = install(client as never, 'box', 'gh', {}, { done() {}, log() {}, term() {} })
  while (!installing('box/gh')) await Bun.sleep(1)
  expect(ver()).toContain('<span class="num pending" title="2.2">2.2</span>')
  end(0)
  expect(await p).toBe(true)
  expect(ver()).toContain(t('install.done'))
})
