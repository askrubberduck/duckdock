import { afterAll, expect, test } from 'bun:test'
import { readdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readLoadout, writeLoadout } from './prefs.ts'

const dir = await mkdtemp(join(tmpdir(), 'dd-prefs-'))
afterAll(() => rm(dir, { recursive: true, force: true }))

test('loadout file: absent, round trip, atomic write, corrupt or invalid falls back to seeding', () => {
  const f = join(dir, 'sub', 'prefs.json')
  const logs: string[] = []
  expect(readLoadout(f, (s) => logs.push(s))).toBeUndefined()
  expect(logs).toEqual([]) // a missing file is not an error
  const l = [
    { agent: 'claude' as const, model: 'opus', effort: 'high', fast: true },
    { agent: 'codex' as const, model: 'gpt' },
  ]
  writeLoadout(l, f)
  expect(readLoadout(f)).toEqual(l)
  expect(readdirSync(join(dir, 'sub'))).toEqual(['prefs.json']) // no temp file left
  writeLoadout([], f)
  expect(readLoadout(f)).toEqual([]) // emptied on purpose: not reseeded
  for (const bad of ['{oops', '{"loadout":[{"agent":"vim","model":"x"}]}', '{"loadout":"opus"}']) {
    writeFileSync(f, bad)
    expect(readLoadout(f, (s) => logs.push(s))).toBeUndefined()
  }
  expect(logs.length).toBe(3)
})
