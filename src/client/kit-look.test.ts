import { expect, test } from 'bun:test'

import { kitToolLook } from './kit-look.ts'
import { timer } from './store.ts'

// The one look of a kit's tool for the wizard, Settings › Kits and the TUI. Catches a state that reads as done or
// broken when it is not (queued as an error, a password as a plain failure), and a time on the wrong rows: a live
// one only while it runs (an Elapsed from its start), a fixed one only after it ended.
test('kitToolLook: a role for each tool state, a live time while it runs, a fixed one after it', () => {
  const at = 1_000
  const row = (x: Parameters<typeof kitToolLook>[0]) => {
    const l = kitToolLook(x)
    return [l.role, l.from ?? null, l.time ?? null]
  }
  expect({
    missing: row({ state: 'missing' }),
    queued: row({ state: 'queued' }),
    running: row({ state: 'running', at }),
    ok: row({ state: 'ok', at, ms: 65_000 }),
    okPresent: row({ state: 'ok' }),
    failed: row({ state: 'failed', at, ms: 2_000 }),
    password: row({ state: 'password', at, ms: 10 }),
    conflict: row({ state: 'conflict' }),
    unknown: row({ state: 'unknown' }),
    pluginNoCli: row({ state: 'missing', kind: 'plugin', agent: 'codex' }),
    pluginOk: row({ state: 'ok', kind: 'plugin', agent: 'codex', at, ms: 10 }),
  }).toEqual({
    missing: ['dim', null, null],
    queued: ['dim', null, null],
    running: ['accent', at, null],
    ok: ['ok', null, timer(65_000, false)],
    okPresent: ['ok', null, null],
    failed: ['err', null, timer(2_000, false)],
    password: ['warn', null, timer(10, false)],
    conflict: ['err', null, null],
    unknown: ['warn', null, null],
    pluginNoCli: ['warn', null, null], // its agent's CLI is not on the host
    pluginOk: ['ok', null, timer(10, false)],
  })
})
