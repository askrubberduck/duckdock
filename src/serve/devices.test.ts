import { Database } from 'bun:sqlite'
import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CODE_MS, JOURNAL, openDevices } from './devices.ts'

const dir = await mkdtemp(join(tmpdir(), 'dd-devices-'))
afterAll(() => rm(dir, { recursive: true, force: true }))
const d = openDevices(dir)

test('a code: one device, for five minutes, whatever wrong ones come; a token kept hashed', () => {
  const code = d.issue('phone', 'rtc')
  expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/)
  expect(d.pair('AAAAAAAA', 'rtc')).toBeUndefined()
  const ok = d.pair(code, 'rtc')! // the wrong try left it
  expect(d.byToken(ok.token)).toMatchObject({ id: ok.device, name: 'phone', way: 'rtc', seen: null })
  const again = d.issue('x', 'rtc')
  expect(d.pair(again, 'rtc')).toBeDefined()
  expect(d.pair(again, 'rtc')).toBeUndefined() // reused
  expect(d.pair(d.issue('x', 'rtc', Date.now() - CODE_MS - 1), 'rtc')).toBeUndefined() // expired
  const first = d.issue('x', 'rtc')
  d.issue('x', 'rtc') // replaces it
  expect(d.pair(first, 'rtc')).toBeUndefined()
  expect(readFileSync(join(dir, 'remote.db')).includes(Buffer.from(ok.token))).toBe(false)
  expect(d.revoke(ok.device)).toBe(true)
  expect(d.byToken(ok.token)).toBeUndefined()
  expect(d.valid(ok.device)).toBe(false)
})

test('a device names itself, the second of a name with a number; a name given with the code wins', () => {
  const n = openDevices(join(dir, 'names'))
  const pair = (given: string, said?: string) => n.pair(n.issue(given, 'rtc'), 'rtc', said)!.name
  expect([pair('', 'iPhone'), pair('', 'iPhone'), pair('', 'iPhone'), pair('Work phone', 'iPhone'), pair('')]).toEqual([
    'iPhone',
    'iPhone 2',
    'iPhone 3',
    'Work phone',
    'device',
  ])
  n.close()
})

test('a device that 0.11 paired by the tailnet is gone, its push with it; one of a way stays', () => {
  const at = join(dir, 'old'),
    was = openDevices(at)
  const [old, now] = ['old', 'now'].map((n) => was.pair(was.issue(n, 'rtc'), 'rtc')!.device) as [string, string]
  for (const device of [old, now])
    was.subscribe({
      device,
      endpoint: 'https://push',
      p256dh: 'p',
      auth: 'a',
      lang: 'en',
      approval: 1,
      turn: 1,
      error: 1,
    })
  was.close()
  mkdirSync(join(at, 'tsnode')) // its node's keys
  const db = new Database(join(at, 'remote.db'))
  db.run('DELETE FROM device_ways WHERE device = ?', [old])
  db.close()
  const d = openDevices(at)
  expect([d.list().map((x) => x.id), d.subs().map((x) => x.device)]).toEqual([[now], [now]])
  expect(existsSync(join(at, 'tsnode'))).toBe(false)
  d.close()
})

test('journal: 90 days or 10,000 rows, whichever is less; no message text', () => {
  const j = openDevices(join(dir, 'j')),
    rows = JOURNAL.rows
  JOURNAL.rows = 5
  try {
    const now = Date.now()
    j.log('x', 'project.list', {}, false, now - JOURNAL.ms - 1)
    j.log('x', 'project.list', {}, false, now)
    expect(j.count()).toBe(1) // the old one went
    for (let i = 0; i < 8; i++)
      j.log('x', 'session.send', { session: 's', text: 'secret', images: [{ data: 'AAAA' }] }, false, now)
    expect(j.count()).toBe(5)
    expect(j.actions(1)[0]!.params).toBe(JSON.stringify({ session: 's' }))
  } finally {
    JOURNAL.rows = rows
  }
})
