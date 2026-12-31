import { expect, test } from 'bun:test'

import { fitChats, fitLibrary } from './before-0.18.ts'
import { kitsJson, vaultJson } from './kit.ts'
import { automationsJson } from './params/automation.ts'
import { boxChoice, parse } from './settings.ts'

const id = '8d3b7013-def6-49ab-aebe-4988c6ec387f'
// The break: a library or a chat that a 0.17 host sends does not read, so its kits, secrets and automations do not land.
test('what an older host stored reads once it is fitted, and nothing else of it is lost', () => {
  const run = { id, name: 'run', on: true, sources: [], hosts: { kind: 'all' }, places: [{ kind: 'own' }] }
  const auto = { ...run, action: { kind: 'run', exec: { command: 'x' } } }
  const bot = { ...auto, sources: [{ kind: 'bot', bot: 'slack', approve: true }] }
  const entry = { id, kind: 'secret', name: 'TOKEN', at: 1, groups: [id] }
  for (const [schema, was, now] of [
    [automationsJson, { automations: [bot, auto] }, { automations: [auto] }],
    [kitsJson, { groups: { a: [id] }, kept: {} }, { groups: { a: [id] } }],
    [vaultJson, { entries: [{ ...entry, kept: [id] }] }, { entries: [entry] }],
  ] as const) {
    expect(() => parse(schema, was, 'f')).toThrow()
    expect<unknown>(parse(schema, fitLibrary(was), 'f')).toEqual(now)
  }
  const box = { auto: [{ machine: id, name: 'mac' }] }
  fitChats([{ opts: { box } }])
  expect<unknown>(parse(boxChoice, box, 'box')).toEqual({ pool: true })
})
