import { afterEach, expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import { openDb } from './db.ts'
import { cleanup, temp } from './hostd-harness.ts'

afterEach(cleanup)

// A removed project leaves no settings row behind: its factory switches go with the rest.
test('removeProject drops its factory switches', async () => {
  const db = openDb(await temp())
  const id = asProjectId('p1')
  db.insertProject({ id, path: '/x', name: 'x', git: true, createdAt: 0 })
  db.setSettings(`factory:${id}`, { paused: true })
  db.setSettings(`local:${id}`, {})
  db.removeProject(id)
  expect(db.raw.query('SELECT scope FROM settings').all()).toEqual([])
  db.close()
})
