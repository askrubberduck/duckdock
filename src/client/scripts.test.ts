import { expect, test } from 'bun:test'

import { asWorkspaceId } from '../ids.ts'
import { scriptDone } from './scripts.ts'

test('a run script that ran 10 s or more notifies as it ends, unless stopped, setup or teardown', () => {
  const u = { host: 'local', workspace: asWorkspaceId('w1'), name: 'dev', code: 0, startedAt: 0, endedAt: 10_000 }
  expect(scriptDone(u)).toEqual({ where: 'w1 · local', text: 'dev done' })
  expect(scriptDone({ ...u, code: 2 })?.text).toBe('dev failed (exit 2)')
  for (const x of [{ endedAt: 9_999 }, { code: null }, { name: 'setup' }]) expect(scriptDone({ ...u, ...x })).toBeNull()
})
