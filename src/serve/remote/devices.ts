// Paired devices of `serve --remote` (remote/remote.ts), shared with `duckdock remote` (remote/cli.ts) through remote.db beside
// the prefs: pairing codes, devices and their action journal, and their Web Push subscriptions (remote/push.ts; its VAPID key
// is a duckdock secret). Codes and tokens are kept as sha256 only (both are
// random, so no slow hash is needed); a token is shown once, to the device that paired.
// Not a boundary against this user (docs/remote.md): a process running as the user, an agent included, can insert a
// devices row with a token of its own and connect as a paired device;
// the same limit hostd/peer.ts admits. Accepted: only a separate OS user or a sandbox for agents closes it.
import { Database } from 'bun:sqlite'
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { PREFS } from '../../client/prefs.ts'
import { table } from '../../hostd/schema.ts'
import type { WayId } from '../../lib/client-choices.ts'
import { Duration } from '../../lib/time.ts'

export const CODE_MS = 5 * Duration.Minute
export const JOURNAL = { ms: 90 * Duration.Day, rows: 10_000 }
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O, 1/I/L
// way: the one it paired by, the only one it gets in by (remote/front.ts). push: it has a Web Push subscription (remote/push.ts). term, screen: it may open terminals, workspaces' screens (off until set on the Mac).
export interface Device {
  id: string
  name: string
  way: WayId
  created: number
  seen: number | null
  push: boolean
  term: boolean
  screen: boolean
}
// approval, turn, error: the kinds of push it wants (client/attention.ts switchOf); SQLite gives 0 or 1.
export interface PushSub extends Record<'approval' | 'turn' | 'error', boolean | number> {
  device: string
  endpoint: string
  p256dh: string
  auth: string
  lang: string
}
const DEVICE = `
  SELECT id, name, created, seen,
    (SELECT way FROM device_ways WHERE device_ways.device = devices.id) AS way,
    EXISTS (SELECT 1 FROM push WHERE push.device = devices.id) AS push,
    EXISTS (SELECT 1 FROM terminals WHERE terminals.device = devices.id) AS term,
    EXISTS (SELECT 1 FROM screens WHERE screens.device = devices.id) AS screen
  FROM devices
`
type Flags = 'push' | 'term' | 'screen'
const asDevice = (d: Omit<Device, Flags> & Record<Flags, number>): Device => ({
  ...d,
  push: !!d.push,
  term: !!d.term,
  screen: !!d.screen,
})
// The params a journal row keeps: ids and modes, never a message's text, an image or a secret.
const KEPT = [
  'host',
  'workspace',
  'session',
  'project',
  'agent',
  'permission',
  'op',
  'id',
  'key',
  'origin',
  'number',
  'item',
  'method',
  'status',
]

const sha = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex')
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const normal = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, '')

export function openDevices(dir = dirname(PREFS)) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'remote.db'),
    was = process.umask(0o077)
  let db: Database
  try {
    db = new Database(file, { create: true, strict: true })
  } finally {
    process.umask(was)
  }
  chmodSync(file, 0o600)
  db.run('PRAGMA busy_timeout = 2000')
  table(
    db,
    `
      CREATE TABLE IF NOT EXISTS push (
        device TEXT PRIMARY KEY,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        lang TEXT NOT NULL,
        approval INTEGER NOT NULL DEFAULT 1,
        turn INTEGER NOT NULL DEFAULT 1,
        error INTEGER NOT NULL DEFAULT 1
      )
    `,
  )
  db.transaction(() => {
    db.run('CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY, name TEXT NOT NULL, expires INTEGER NOT NULL)')
    db.run(`
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        login TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        created INTEGER NOT NULL,
        seen INTEGER
      )
    `)
    db.run(`
      CREATE TABLE IF NOT EXISTS actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        device TEXT NOT NULL,
        op TEXT NOT NULL,
        params TEXT NOT NULL,
        refused INTEGER NOT NULL
      )
    `)
    db.run('CREATE INDEX IF NOT EXISTS actions_at ON actions (at)')
    db.run('CREATE TABLE IF NOT EXISTS terminals (device TEXT PRIMARY KEY)')
    db.run('CREATE TABLE IF NOT EXISTS screens (device TEXT PRIMARY KEY)')
    db.run('CREATE TABLE IF NOT EXISTS code_ways (hash TEXT PRIMARY KEY, way TEXT NOT NULL)')
    db.run('CREATE TABLE IF NOT EXISTS device_ways (device TEXT PRIMARY KEY, way TEXT NOT NULL)')
  }).immediate()

  // What a device may open: a row in the permission's table.
  type Permission = 'terminals' | 'screens'
  const may = (table: Permission, id: string) => !!db.query(`SELECT 1 FROM ${table} WHERE device = ?`).get(id)
  // false: no such device
  const allow = (table: Permission, id: string, on: boolean) =>
    db
      .transaction(() => {
        if (!db.query('SELECT 1 FROM devices WHERE id = ?').get(id)) return false
        if (on) db.run(`INSERT OR IGNORE INTO ${table} VALUES (?)`, [id])
        else db.run(`DELETE FROM ${table} WHERE device = ?`, [id])
        return true
      })
      .immediate()

  return {
    // A new code replaces any earlier one: one pending at a time, good for its way alone. name: the device's, as given
    // here; '': the device says it.
    issue(name: string, way: WayId, now = Date.now()) {
      let code = ''
      while (code.length < 8) for (const b of random(16)) if (b < 248 && code.length < 8) code += ALPHABET[b % 31] // 248 = 8 * 31: unbiased
      db.transaction(() => {
        db.run('DELETE FROM codes')
        db.run('DELETE FROM code_ways')
        db.run('INSERT INTO codes VALUES (?, ?, ?)', [sha(code), name, now + CODE_MS])
        db.run('INSERT INTO code_ways VALUES (?, ?)', [sha(code), way])
      }).immediate()
      return code
    },
    // A wrong code leaves the pending one: 31^8 codes and CODE_MS make a guess hopeless, and one that spent it would let
    // any local user stop a pairing (docs/remote.md).
    // said: what the device calls itself, for a code without a name; one that is taken gets a number.
    pair(
      code: string,
      way: WayId,
      said = '',
      now = Date.now(),
    ): { device: string; token: string; name: string } | undefined {
      return db
        .transaction(() => {
          const row = db
            .query<{ name: string; expires: number }, [string, string]>(`
              SELECT name, expires FROM codes JOIN code_ways USING (hash)
              WHERE hash = ? AND way = ?
            `)
            .get(sha(normal(code)), way)
          if (!row || row.expires <= now) return
          db.run('DELETE FROM codes')
          const taken = db.query<{ name: string }, []>('SELECT name FROM devices').all(),
            own = said.trim() || 'device'
          let name = row.name || own
          for (let n = 2; !row.name && taken.some((x) => x.name === name); n++) name = `${own} ${n}`
          const device = Buffer.from(random(6)).toString('hex'),
            token = Buffer.from(random(32)).toString('hex')
          // login: nothing reads it, but the table has it NOT NULL
          db.run("INSERT INTO devices VALUES (?, ?, '', ?, ?, NULL)", [device, name, sha(token), now])
          db.run('INSERT INTO device_ways VALUES (?, ?)', [device, way])
          return { device, token, name }
        })
        .immediate()
    },
    byToken: (token: string) => {
      const d = db.query<Parameters<typeof asDevice>[0], [string]>(`${DEVICE} WHERE token = ?`).get(sha(token))
      return d ? asDevice(d) : undefined
    },
    // What a phone's call is checked by (protocol/relay-wire.ts callMac): the hashes of a way's tokens; whether a code waits.
    hashes: (way: WayId) =>
      db
        .query<{ token: string }, [string]>('SELECT token FROM devices JOIN device_ways ON device = id WHERE way = ?')
        .all(way)
        .map((x) => x.token),
    waits: (way: WayId, now = Date.now()) =>
      !!db.query('SELECT 1 FROM codes JOIN code_ways USING (hash) WHERE way = ? AND expires > ?').get(way, now),
    valid: (id: string) => !!db.query('SELECT 1 FROM devices WHERE id = ?').get(id),
    seen: (id: string, now = Date.now()) => void db.run('UPDATE devices SET seen = ? WHERE id = ?', [now, id]),
    list: () => db.query<Parameters<typeof asDevice>[0], []>(`${DEVICE} ORDER BY created`).all().map(asDevice),
    revoke: (id: string) =>
      db
        .transaction(
          () => (
            db.run('DELETE FROM push WHERE device = ?', [id]),
            db.run('DELETE FROM terminals WHERE device = ?', [id]),
            db.run('DELETE FROM screens WHERE device = ?', [id]),
            db.run('DELETE FROM device_ways WHERE device = ?', [id]),
            db.run('DELETE FROM devices WHERE id = ?', [id]).changes > 0
          ),
        )
        .immediate(),
    // false: no such device
    rename: (id: string, name: string) =>
      db.run('UPDATE devices SET name = ? WHERE id = ?', [name.trim(), id]).changes > 0,
    term: (id: string) => may('terminals', id),
    setTerm: (id: string, on: boolean) => allow('terminals', id, on),
    screen: (id: string) => may('screens', id),
    setScreen: (id: string, on: boolean) => allow('screens', id, on),
    // A device's one subscription, replacing its earlier one; none for a device that is gone.
    subscribe: (s: PushSub) =>
      db.run(
        `
          INSERT OR REPLACE INTO push (device, endpoint, p256dh, auth, lang, approval, turn, error)
          SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
          WHERE EXISTS (SELECT 1 FROM devices WHERE id = ?1)
        `,
        [s.device, s.endpoint, s.p256dh, s.auth, s.lang, s.approval, s.turn, s.error],
      ).changes > 0,
    unsubscribe: (device: string) => void db.run('DELETE FROM push WHERE device = ?', [device]),
    subs: () => db.query<PushSub, []>('SELECT push.* FROM push JOIN devices ON devices.id = push.device').all(),
    log(device: string, op: string, params: unknown, refused: boolean, now = Date.now()) {
      const kept =
        params && typeof params === 'object'
          ? Object.fromEntries(
              Object.entries(params).filter(
                ([k, v]) =>
                  KEPT.includes(k)
                  && (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 200)),
              ),
            )
          : {}
      db.transaction(() => {
        const id = db.run('INSERT INTO actions (at, device, op, params, refused) VALUES (?, ?, ?, ?, ?)', [
          now,
          device,
          op.slice(0, 64),
          JSON.stringify(kept),
          refused ? 1 : 0,
        ]).lastInsertRowid
        db.run('DELETE FROM actions WHERE id <= ? OR at < ?', [Number(id) - JOURNAL.rows, now - JOURNAL.ms])
      }).immediate()
    },
    actions: (limit = 50, device?: string) =>
      db
        .query<{ at: number; device: string; op: string; params: string; refused: number }, [string | null, number]>(`
          SELECT at, device, op, params, refused FROM actions
          WHERE ?1 IS NULL OR device = ?1
          ORDER BY id DESC
          LIMIT ?2
        `)
        .all(device ?? null, limit),
    count: () => db.query<{ n: number }, []>('SELECT count(*) AS n FROM actions').get()!.n,
    close: () => db.close(),
  }
}
