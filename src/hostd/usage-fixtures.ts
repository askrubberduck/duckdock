// opencode's and agy's history stores as the scanner reads them (usage-scan.ts), in a test's home: only the columns
// and protobuf fields it reads, laid out as opencode 2.2 and agy 1.5.2 write them.
import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { vendorData } from './usage-scan.ts'

export async function withVendorData<T>(home: string, f: () => Promise<T>) {
  const saved = { ...vendorData }
  vendorData.opencode = () => join(home, 'opencode/opencode.db')
  vendorData.antigravity = () => join(home, 'agy/conversations')
  vendorData.grok = () => join(home, 'grok/sessions')
  try {
    return await f()
  } finally {
    Object.assign(vendorData, saved)
  }
}

export const ocUser = (at: number) => ({ type: 'user', data: { time: { created: at }, text: 'hi', files: [] } })
export const ocBill = (at: number, input: number, cost: number, model = { id: 'x', providerID: 'openrouter' }) => ({
  type: 'assistant',
  data: {
    time: { created: at },
    model,
    cost,
    tokens: { input, output: 1, reasoning: 1, cache: { read: 0, write: 0 } },
  },
})

export function opencodeDb(
  home: string,
  sessions: { id: string; parent?: string; directory: string; msgs: { type: string; data: object }[] }[],
) {
  mkdirSync(join(home, 'opencode'), { recursive: true })
  const db = new Database(join(home, 'opencode/opencode.db'))
  db.run('PRAGMA journal_mode = WAL')
  db.run(`
    CREATE TABLE IF NOT EXISTS session_v2 (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      directory TEXT NOT NULL,
      time_updated INTEGER NOT NULL
    )
  `)
  db.run(`
    CREATE TABLE IF NOT EXISTS session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      time_created INTEGER NOT NULL,
      data TEXT NOT NULL
    )
  `)
  for (const s of sessions) {
    const last = Math.max(0, ...s.msgs.map((m) => (m.data as { time: { created: number } }).time.created))
    db.query('INSERT OR REPLACE INTO session_v2 VALUES (?, ?, ?, ?)').run(s.id, s.parent ?? null, s.directory, last)
    s.msgs.forEach((m, i) =>
      db
        .query('INSERT OR REPLACE INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          `${s.id}-${i}`,
          s.id,
          m.type,
          i,
          (m.data as { time: { created: number } }).time.created,
          JSON.stringify(m.data),
        ),
    )
  }
  db.close()
}

// Protobuf: a field is a varint (number) or length-delimited (string, bytes, a nested message).
type Field = [number, number | string | Uint8Array]
const vint = (n: number): number[] => {
  const o: number[] = []
  for (; n >= 128; n = Math.floor(n / 128)) o.push((n % 128) | 128)
  return [...o, n]
}
export const enc = (fields: Field[]): Uint8Array =>
  new Uint8Array(
    fields.flatMap(([f, v]) => {
      if (typeof v === 'number') return [...vint(f * 8), ...vint(v)]
      const b = typeof v === 'string' ? new TextEncoder().encode(v) : v
      return [...vint(f * 8 + 2), ...vint(b.length), ...b]
    }),
  )

// A generation after step `last`: usage {2: in, 3: out, 5: cache read}, its model, beside fields the scanner skips.
export const gen = (last: number, model: string, input: number, out: number, cacheRead: number) =>
  enc([
    [2, '\x01'],
    [
      1,
      enc([
        [3, 1403],
        [
          4,
          enc([
            [1, 1403],
            [2, input],
            [3, out],
            [5, cacheRead],
            [6, 26],
            [7, 'bot-1'],
          ]),
        ],
        [19, model],
        [
          20,
          enc([
            [1, 'last_step_index'],
            [2, String(last)],
          ]),
        ],
        [
          20,
          enc([
            [1, 'cascade_id'],
            [2, 'c'],
          ]),
        ],
      ]),
    ],
  ])
// A step's metadata: its creation time {1: s, 2: ns}.
export const stepAt = (ms: number) =>
  enc([
    [
      1,
      enc([
        [1, Math.floor(ms / 1000)],
        [2, (ms % 1000) * 1e6],
      ]),
    ],
    [3, 4],
  ])

export function agyDb(
  home: string,
  id: string,
  cwd: string,
  steps: { idx: number; type: number; at: number }[],
  gens: Uint8Array[],
) {
  mkdirSync(join(home, 'agy/conversations'), { recursive: true })
  const db = new Database(join(home, 'agy/conversations', `${id}.db`))
  db.run('PRAGMA journal_mode = WAL')
  db.run('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB)')
  db.run('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)')
  db.run("CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY DEFAULT 'main', data BLOB)")
  const uri = pathToFileURL(cwd).href
  db.query("INSERT INTO trajectory_metadata_blob VALUES ('main', ?)").run(
    enc([
      [
        1,
        enc([
          [1, uri],
          [2, uri],
        ]),
      ],
      [6, id],
      [7, uri],
    ]),
  )
  for (const s of steps) db.query('INSERT INTO steps VALUES (?, ?, ?)').run(s.idx, s.type, stepAt(s.at))
  gens.forEach((g, i) => db.query('INSERT INTO gen_metadata VALUES (?, ?)').run(i, g))
  db.close()
}
