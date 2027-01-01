/** @jsxImportSource react */
import { afterEach, expect, test } from 'bun:test'

import { followOps, install, installing } from '../../client/installs/installs.ts'
import { outdatedLook } from '../../client/installs/outdated.ts'
import { createMockClient, mockInstall } from '../../client/mock.ts'
import { noticeActs, live } from '../../client/notices.ts'
import { loadStatus, loadUpdates, readSettings } from '../../client/scope.ts'
import { resetStore } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { until } from '../../test-hostd.ts'
import { html } from '../factory/harness.tsx'
import { Version } from '../ui/version.tsx'

const run0 = mockInstall.run
afterEach(() => (resetStore(), (mockInstall.run = run0)))

// An install is an op of the host's queue (client/installs/installs.ts): the ring is busy meanwhile; a failure is
// an error toast whose Show log opens the log.
test('Version: busy while it installs; failed: the toast, whose act opens the log', async () => {
  const c = createMockClient()
  const logs: string[] = []
  const off = followOps(c, { log: (k) => void logs.push(k), term() {} })
  const ends: ((n: number) => void)[] = []
  mockInstall.run = () => new Promise<number>((r) => ends.push(r))
  const ring = () =>
    html(
      <Version
        tool="graphify"
        host="server-1"
        x={null}
        install={() => {}}
      />,
    )
  await install(c, 'server-1', 'gh', undefined)
  await install(c, 'server-1', 'graphify', undefined)
  await until(() => installing('server-1/graphify') && ends.length)
  expect(ring()).toContain('aria-busy="true"')
  ends[0]!(0)
  await until(() => ends.length > 1)
  ends[1]!(1)
  await until(() => live().at(-1)?.level === 'error')
  const fail = t('install.fail', { tool: 'graphify', host: 'server-1', code: 1 })
  expect(ring()).not.toContain('aria-busy')
  const n = live().at(-1)!
  expect([n.level, n.text, n.act]).toEqual(['error', fail, t('install.showLog')])
  noticeActs.get(n.id)!()
  expect(logs).toEqual(['server-1/graphify'])
  off()
})

// DD-257: the update is offered only when it is enough for the model, and done, the chat says to send again.
test('a model that needs a newer agent: an update that is enough, then what to do', async () => {
  const c = createMockClient(),
    off = followOps(c, { log() {}, term() {} })
  const look = (agent: 'claude' | 'codex', model: string, min?: string, ts = 1, own?: string) =>
    outdatedLook('local', { type: 'error', outdated: { agent, model, min, own }, session: 's', seq: 1, ts } as never)
  await Promise.all([loadStatus(c.call, 'local'), loadUpdates(c, 'local', false, 'codex')])
  // a binary the human chose: the install could update another copy
  const binary = async (path: string | null) => {
    await c.call('local', 'settings.setHost', { patch: { agents: { codex: { binary: path } } } } as never)
    await readSettings(c.call, 'local')
  }
  await binary('/opt/codex')
  expect(look('codex', 'gpt-6.3-astra').act).toBeUndefined()
  await binary(null)
  expect(look('claude', 'claude-opus-9', '2.1.6').act).toBeUndefined()
  expect(look('codex', 'gpt-7').act).toBeUndefined() // the update there is older than it needs
  expect(look('codex', 'gpt-8').act).toBeUndefined() // no known need
  expect(look('codex', 'gpt-6.3-astra', undefined, Infinity).act).toBeUndefined() // a need read before the refusal
  expect(look('codex', 'gpt-6.3-astra', undefined, 1, '/x/codex').act).toBeUndefined() // another copy by PATH
  mockInstall.run = async () => 0
  look('codex', 'gpt-6.3-astra').act!.run()
  const again = t('outdated.again', { agent: 'Codex', host: 'local' })
  await until(() => look('codex', 'gpt-6.3-astra').note === again)
  expect(look('codex', 'gpt-6.3-astra').act).toBeUndefined()
  off()
})
