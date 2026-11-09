import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'

import { table } from './schema.ts'

test('a table an earlier build made gets the declared columns it lacks, with their defaults', () => {
  const db = new Database(':memory:')
  db.run('CREATE TABLE t (id TEXT PRIMARY KEY, old TEXT)')
  db.run("INSERT INTO t VALUES ('a', 'x')")
  const sql = `
    CREATE TABLE IF NOT EXISTS t (
      id TEXT PRIMARY KEY,
      n INTEGER NOT NULL DEFAULT 0,
      s TEXT NOT NULL DEFAULT 'code',
      note TEXT
    )
  `
  table(db, sql)
  table(db, sql)
  expect(db.query('SELECT * FROM t').all()).toEqual([{ id: 'a', old: 'x', n: 0, s: 'code', note: null }])
  expect(db.query('PRAGMA database_list').all()).toHaveLength(1)
})
