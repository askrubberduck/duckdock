// The store on a database an earlier build made: its tables brought up to date before any statement runs.
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'

import { asSessionId } from '../ids.ts'
import { createFactoryStore } from './factory-store.ts'

test('a factory_runs table from before the reviewer rename gets its reviewer column', () => {
  const raw = new Database(':memory:')
  raw.run(`CREATE TABLE factory_runs (project TEXT NOT NULL, key TEXT NOT NULL, run INTEGER NOT NULL, state TEXT NOT NULL, spent REAL NOT NULL,
    ts INTEGER NOT NULL, reason TEXT, workspace TEXT, pr_base TEXT, merged_at INTEGER, held_until INTEGER, session TEXT, inspector TEXT)`)
  const store = createFactoryStore(raw)
  expect(store.reviewedRun(asSessionId('s1'))).toBeNull()
  expect(() => store.chargeRun(asSessionId('s1'), 1)).not.toThrow()
})
