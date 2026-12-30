import { afterEach, expect, test } from 'bun:test'

import type { AcpId } from '../../protocol.ts'
import { until } from '../../test-hostd.ts'
import { followOps, install } from '../installs/installs.ts'
import { createMockClient, mockInstall } from '../mock.ts'
import { peekStatus, readSettings } from '../scope.ts'
import { resetStore } from '../store.ts'
import { acpAuth, acpHere, acpSettings, addOwn, ownId } from './acp.ts'
import { agentGap } from './models.ts'

const run0 = mockInstall.run
afterEach(() => (resetStore(), (mockInstall.run = run0)))

// The human's main flow to a chat with an agent over ACP. A command that does not start leaves no entry, and an edit of
// one that does work keeps the working command.
test('an agent over ACP on a host: the own command, checked first; the catalog, then its sign-in; its removal', async () => {
  const c = createMockClient(),
    host = 'local'
  mockInstall.run = async () => 0
  const off = followOps(c, { log() {}, term() {} })
  const own = (cmd: string) => ({ name: 'Мой агент', command: [cmd, 'acp'] })
  const gap = (a: AcpId) => agentGap(a, host, peekStatus(host))
  await readSettings(c.call, host)

  const id = ownId('Мой агент', ['/opt/duck/bin/duck', 'acp'])
  expect(id).toBe('acp:duck') // no latin letter in its name: its program's
  expect(await addOwn(c.call, host, id, own('/usr/bin/duck'))).toContain('no such program')
  await until(() => acpHere(host).length === 0)
  expect(await addOwn(c.call, host, id, own('/opt/duck/bin/duck'))).toBe('')
  await until(() => gap(id) === null && acpAuth(host, id).auth === 'ok')
  expect(ownId('Мой агент', ['/opt/other'])).toBe(id) // the same agent on one more host
  expect(ownId('duck', ['/opt/other'])).toBe('acp:duck-2')
  expect(await addOwn(c.call, host, id, own('/usr/bin/duck'))).toContain('no such program')
  await until(() => acpSettings(host, id)?.command?.[0] === '/opt/duck/bin/duck' && acpAuth(host, id).auth === 'ok')

  await install(c, host, 'acp:cursor', undefined)
  await until(() => gap('acp:cursor') === 'notSignedIn')
  await c.call(host, 'settings.setHost', { patch: { agents: { 'acp:cursor': null } } })
  await readSettings(c.call, host)
  await until(() => acpHere(host).join() === id)
  off()
})
