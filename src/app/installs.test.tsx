/** @jsxImportSource react */
import { afterEach, expect, test } from 'bun:test'

import { followOps, install, installing } from '../client/installs.ts'
import { createMockClient, mockInstall } from '../client/mock.ts'
import { scope } from '../client/scope.ts'
import { noticeActs, resetStore, state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { html } from './factory-harness.tsx'
import { Version } from './ui/version.tsx'

const run0 = mockInstall.run
afterEach(() => (resetStore(), (mockInstall.run = run0)))
const acts = (logs: string[] = []) => ({ done() {}, log: (k: string) => void logs.push(k), term() {} })

// An install is an op of the host's queue (client/installs.ts): the ring spins meanwhile, its tip Queued while another
// op runs first; a failure is an error toast whose Show log opens the log, and a red ring whose tip carries the error.
test('Version: queued, then a spinning ring while it installs; failed: the red ring and the toast', async () => {
  const c = createMockClient()
  const off = followOps(c)
  const ends: ((n: number) => void)[] = []
  mockInstall.run = () => new Promise<number>((r) => ends.push(r))
  const logs: string[] = []
  const ring = () =>
    html(
      <Version
        tool="graphify"
        host="server-1"
        x={null}
        install={() => {}}
      />,
    )
  expect(ring()).toContain(t('install.tip', { tool: 'graphify', host: 'server-1' }))
  const first = install(c, 'server-1', 'gh', undefined, acts())
  const p = install(c, 'server-1', 'graphify', undefined, acts(logs))
  while (!installing('server-1/graphify') || !ends.length) await Bun.sleep(1)
  expect(ring()).toContain('aria-busy="true"')
  expect(ring()).toContain(t('install.queued'))
  ends[0]!(0)
  await first
  while (ends.length < 2) await Bun.sleep(1)
  expect(ring()).toContain(t('install.runInstallTip', { tool: 'graphify', host: 'server-1' }))
  ends[1]!(1)
  await p
  const fail = t('install.fail', { tool: 'graphify', host: 'server-1', code: 1 })
  expect(ring()).not.toContain('aria-busy')
  expect(ring()).toContain('class="ver fail"')
  expect(ring()).toContain(t('install.failTip', { error: fail }))
  const n = state.notices.at(-1)!
  expect([n.level, n.text, noticeActs.get(n.id)?.label]).toEqual(['error', fail, t('install.showLog')])
  noticeActs.get(n.id)!.run()
  expect(logs).toEqual(['server-1/graphify'])
  off()
})

// An update's target shows at once while it runs; after it, a check for a while, then the plain number.
test('Version: the target while it updates, then a check', async () => {
  const c = createMockClient()
  const off = followOps(c)
  let end = (_: number) => {}
  mockInstall.run = () => new Promise<number>((r) => (end = r))
  await scope.emit('hosts.updates', { host: 'local', v: { latest: { gh: '2.2' }, fetchedAt: 0 } })
  const ver = () =>
    html(
      <Version
        tool="gh"
        host="local"
        x={{ version: '2.1' } as never}
        install={() => {}}
      />,
    )
  expect(ver()).toContain(t('install.updateTip', { tool: 'gh', host: 'local', version: '2.2' }))
  const p = install(c, 'local', 'gh', {}, acts())
  while (!installing('local/gh')) await Bun.sleep(1)
  expect(ver()).toContain('<span class="num pending" title="2.2">2.2</span>')
  end(0)
  expect(await p).toBe(true)
  expect(ver()).toContain(t('install.done'))
  off()
})
