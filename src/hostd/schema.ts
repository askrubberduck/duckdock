import type { Database, SQLQueryBindings } from 'bun:sqlite' // type only: usage/usage.ts, which the app bundle imports, calls table

type Col = { name: string; type: string; notnull: number; dflt_value: string | null }

// A table as its CREATE TABLE IF NOT EXISTS declares it: made if absent, else given the columns it lacks (a DB an
// earlier build made). The CREATE is the one declaration; a new column is a line in it. The declared columns are read
// off a copy made in an attached in-memory schema, which an open transaction would keep from detaching.
export function table(db: Database, sql: string) {
  if (db.inTransaction) throw new Error('table() runs outside a transaction')
  db.run(sql)
  const name = /CREATE TABLE IF NOT EXISTS (\w+)/.exec(sql)![1]!
  const cols = (schema: string) => db.query<Col, []>(`PRAGMA ${schema}.table_info(${name})`).all()
  db.run("ATTACH ':memory:' AS table_want")
  try {
    db.run(sql.replace(`IF NOT EXISTS ${name}`, `IF NOT EXISTS table_want.${name}`))
    const has = new Set(cols('main').map((c) => c.name.toLowerCase()))
    for (const c of cols('table_want'))
      if (!has.has(c.name.toLowerCase()))
        db.run(
          `ALTER TABLE ${name} ADD COLUMN ${c.name} ${c.type}`
            + (c.notnull ? ' NOT NULL' : '')
            + (c.dflt_value === null ? '' : ` DEFAULT ${c.dflt_value}`),
        )
  } finally {
    db.run('DETACH table_want')
  }
}
// A statement's bound values.
export type Bind = SQLQueryBindings[]
// An SQL IN list from a constant (a state set, a note set): never from input.
export const sqlIn = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ')
