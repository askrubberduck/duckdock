import { expect, test } from 'bun:test'

import type { AutoUpdate } from '../protocol.ts'
import { createAutoUpdate } from './auto-update.ts'

// One night of a host: no update starts under a working chat, outside the window or with the rule off, and a version
// that was tried once is the human's to run again.
test('hostd updates its tools only when the rule lets it, and each version once', async () => {
  let rule: AutoUpdate = 'off',
    busy = false,
    time = '12:00',
    latest: Record<string, string> = { claude: '2.0.1', codex: '0.9.0' },
    onUpdate = () => {}
  const ran: string[] = []
  const a = createAutoUpdate({
    rule: () => rule,
    busy: () => busy,
    updates: async () => ({ latest }),
    idle: async () => {},
    update: (t) => void (ran.push(t), onUpdate()),
    now: () => new Date(`2026-12-25T${time}:00`),
  })
  const tick = async () => (await a.tick(), ran.splice(0))

  expect(await tick()).toEqual([])
  rule = 'quiet'
  busy = true
  expect(await tick()).toEqual([])
  busy = false
  onUpdate = () => void (busy = true) // a chat begins during the first update: the second one waits
  expect(await tick()).toEqual(['claude'])
  busy = false
  onUpdate = () => {}
  expect(await tick()).toEqual(['codex'])
  expect(await tick()).toEqual([]) // both still offered, as after a failure

  rule = '22:00-06:00'
  busy = true
  latest = { claude: '2.0.2' }
  time = '06:00'
  expect(await tick()).toEqual([])
  time = '23:30'
  expect(await tick()).toEqual(['claude'])
  latest = { 'acp:own': '1.1.0' } // an agent over ACP too
  time = '05:59'
  expect(await tick()).toEqual(['acp:own'])
  latest = { claude: '2.0.4' }
  a.stop()
  expect(await tick()).toEqual([])
})
