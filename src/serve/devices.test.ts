import { Database } from 'bun:sqlite'
import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { sh } from '../test-hostd.ts'
import { CODE_MS, JOURNAL, openDevices } from './devices.ts'
import { systemTailscale } from './front-tailscale.ts'

const dir = await mkdtemp(join(tmpdir(), 'dd-devices-'))
afterAll(() => rm(dir, { recursive: true, force: true }))
const d = openDevices(dir)

test('a code: one device, for five minutes, whatever wrong ones come; a token kept hashed', () => {
  const code = d.issue('phone')
  expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/)
  expect(d.pair('AAAAAAAA', 'me@x', 'tailscale')).toBeUndefined()
  const ok = d.pair(code, 'me@x', 'tailscale')! // the wrong try left it
  expect(d.byToken(ok.token)).toMatchObject({ id: ok.device, name: 'phone', login: 'me@x', seen: null })
  const db = new Database(join(dir, 'remote.db'))
  db.run('DELETE FROM device_ways') // paired by 0.11, which knew Tailscale alone
  db.close()
  expect(d.byToken(ok.token)?.way).toBe('tailscale')
  const again = d.issue('x')
  expect(d.pair(again, 'me@x', 'tailscale')).toBeDefined()
  expect(d.pair(again, 'me@x', 'tailscale')).toBeUndefined() // reused
  expect(d.pair(d.issue('x', 'tailscale', Date.now() - CODE_MS - 1), 'me@x', 'tailscale')).toBeUndefined() // expired
  const first = d.issue('x')
  d.issue('x') // replaces it
  expect(d.pair(first, 'me@x', 'tailscale')).toBeUndefined()
  expect(readFileSync(join(dir, 'remote.db')).includes(Buffer.from(ok.token))).toBe(false)
  expect(d.revoke(ok.device)).toBe(true)
  expect(d.byToken(ok.token)).toBeUndefined()
  expect(d.valid(ok.device)).toBe(false)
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

test('systemTailscale: run as the CLI under launchd too (no TERM)', () => {
  // The Mac app's binary starts the GUI without TERM or SHLVL; this one stands in for it.
  sh(dir, 'tailscale', '[ -n "$TERM" ] && echo cli || echo gui')
  const env = { PATH: process.env.PATH, TERM: process.env.TERM }
  try {
    process.env.PATH = `${dir}:${env.PATH}`
    delete process.env.TERM
    expect(systemTailscale('status').out).toBe('cli')
  } finally {
    process.env.PATH = env.PATH
    if (env.TERM !== undefined) process.env.TERM = env.TERM
  }
})
