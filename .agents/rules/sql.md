---
paths:
  - "src/hostd/schema.ts"
  - "src/hostd/**/*store.ts"
  - "src/hostd/factory/store/**"
  - "src/hostd/db.ts"
  - "src/hostd/{once,review}.ts"
  - "src/hostd/usage/usage.ts"
  - "src/hostd/settings/vault.ts"
  - "src/hostd/hub/{feed,line}.ts"
  - "src/hostd/kits/{kits,bins,plugins,script,tools}.ts"
---
# SQL and schema

- A table's schema is its `CREATE TABLE` in a `table()` call (`src/hostd/schema.ts`), one column a line. Add a new
  column there: `table()` adds it to a database that the installed build made. Such a column is a type, at most
  `NOT NULL` with a literal `DEFAULT`. `table()` cannot add a constraint (`UNIQUE`, `REFERENCES`, `CHECK`) or a
  generated column. Do not write `ALTER TABLE` or a backfill by hand.
- SQL that fits on its code line, or on a line of its own, is one string. Longer SQL is a template literal, one
  clause a line. `SELECT … FROM t` of one table stays on one line, and a `WHERE` too while it fits in 120 columns.
  A fragment longer than a line of code is a named `const`.
