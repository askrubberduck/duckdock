// The mock's usage limit takes hostd's rule (protocol/turn.ts usageLimitOf): a released chat does not resume.
import { expect, test } from 'bun:test'

import { isKind } from '../../protocol.ts'
import { asSessionId } from '../../protocol/ids.ts'
import { createMockClient, mockLimits } from '../mock.ts'

test("the mock's usage limit: a released chat keeps it, resume refused as hostd refuses it", async () => {
  mockLimits.speed = 100
  const mock = createMockClient()
  const id = asSessionId('a3f9')
  const one = async () => (await mock.call('local', 'session.list', {})).find((s) => s.id === id)!
  await mock.call('local', 'session.send', { session: id, text: 'usage limit' })
  for (let i = 0; i < 100 && !((await one()).limit && (await one()).status === 'idle'); i++) await Bun.sleep(20)
  const l = (await one()).limit!
  expect(l).toMatchObject({ scheduled: false, canSchedule: true })
  await mock.call('local', 'session.release', { session: id })
  const e = await mock.call('local', 'session.resumeLimit', { session: id, seq: l.seq }).catch((x: unknown) => x)
  expect(isKind(e, 'busy')).toBe(true)
})
