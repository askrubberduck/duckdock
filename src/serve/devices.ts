// Paired devices of `serve --remote` (remote.ts), shared with `duckdock remote` (remote-cli.ts) through remote.db beside
// the prefs: pairing codes, devices and their action journal, and their Web Push subscriptions (push.ts; its VAPID key
// is a duckdock secret). Codes and tokens are kept as sha256 only (both are
// random, so no slow hash is needed); a token is shown once, to the device that paired.
// Not a boundary against this user (docs/remote.md): a process running as the user, an agent included, can insert a
// devices row with a token of its own and connect as a paired device, its Tailscale-User-Login forged on 127.0.0.1;
// the same limit hostd/peer.ts admits. Accepted: only a separate OS user or a sandbox for agents closes it.
import { Database } from 'bun:sqlite'
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { PREFS, readRemote } from '../client/prefs.ts'
import { TAILNET_DNS } from '../client/tailscale-links.ts'
import type { Why } from './remote-cli.ts'
import { cli } from './tsnode.ts'

export const CODE_MS = 5 * 60_000
export const JOURNAL = { ms: 90 * 24 * 3600_000, rows: 10_000 }
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O, 1/I/L
// push: it has a Web Push subscription (push.ts). term: it may open terminals (off until set on the Mac).
export interface Device {
  id: string
  name: string
  login: string
  created: number
  seen: number | null
  push: boolean
  term: boolean
}
export interface PushSub {
  device: string
  endpoint: string
  p256dh: string
  auth: string
  lang: string
}
const DEVICE = `
  SELECT id, name, login, created, seen,
    EXISTS (SELECT 1 FROM push WHERE push.device = devices.id) AS push,
    EXISTS (SELECT 1 FROM terminals WHERE terminals.device = devices.id) AS term
  FROM devices
`
const asDevice = (d: Omit<Device, 'push' | 'term'> & { push: number; term: number }): Device => ({
  ...d,
  push: !!d.push,
  term: !!d.term,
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
    db.run(`
      CREATE TABLE IF NOT EXISTS push (
        device TEXT PRIMARY KEY,
        endpoint TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        lang TEXT NOT NULL
      )
    `)
    db.run('CREATE TABLE IF NOT EXISTS terminals (device TEXT PRIMARY KEY)')
  }).immediate()

  return {
    // A new code replaces any earlier one: one pending at a time.
    issue(name: string, now = Date.now()) {
      let code = ''
      while (code.length < 8) for (const b of random(16)) if (b < 248 && code.length < 8) code += ALPHABET[b % 31] // 248 = 8 * 31: unbiased
      db.transaction(() => {
        db.run('DELETE FROM codes')
        db.run('INSERT INTO codes VALUES (?, ?, ?)', [sha(code), name, now + CODE_MS])
      }).immediate()
      return code
    },
    // One attempt: any try uses up the pending code, right or wrong. login: the Tailscale login the device came with.
    pair(code: string, login: string, now = Date.now()): { device: string; token: string; name: string } | undefined {
      return db
        .transaction(() => {
          const row = db
            .query<{ name: string; expires: number }, [string]>('SELECT name, expires FROM codes WHERE hash = ?')
            .get(sha(normal(code)))
          db.run('DELETE FROM codes')
          if (!row || row.expires <= now || !login) return
          const device = Buffer.from(random(6)).toString('hex'),
            token = Buffer.from(random(32)).toString('hex')
          db.run('INSERT INTO devices VALUES (?, ?, ?, ?, ?, NULL)', [device, row.name, login, sha(token), now])
          return { device, token, name: row.name }
        })
        .immediate()
    },
    byToken: (token: string) => {
      const d = db.query<Parameters<typeof asDevice>[0], [string]>(`${DEVICE} WHERE token = ?`).get(sha(token))
      return d ? asDevice(d) : undefined
    },
    valid: (id: string) => !!db.query('SELECT 1 FROM devices WHERE id = ?').get(id),
    seen: (id: string, now = Date.now()) => void db.run('UPDATE devices SET seen = ? WHERE id = ?', [now, id]),
    list: () => db.query<Parameters<typeof asDevice>[0], []>(`${DEVICE} ORDER BY created`).all().map(asDevice),
    revoke: (id: string) =>
      db
        .transaction(
          () => (
            db.run('DELETE FROM push WHERE device = ?', [id]),
            db.run('DELETE FROM terminals WHERE device = ?', [id]),
            db.run('DELETE FROM devices WHERE id = ?', [id]).changes > 0
          ),
        )
        .immediate(),
    term: (id: string) => !!db.query('SELECT 1 FROM terminals WHERE device = ?').get(id),
    // false: no such device
    setTerm: (id: string, on: boolean) =>
      db
        .transaction(() => {
          if (!db.query('SELECT 1 FROM devices WHERE id = ?').get(id)) return false
          if (on) db.run('INSERT OR IGNORE INTO terminals VALUES (?)', [id])
          else db.run('DELETE FROM terminals WHERE device = ?', [id])
          return true
        })
        .immediate(),
    // A device's one subscription, replacing its earlier one; none for a device that is gone.
    subscribe: (s: PushSub) =>
      db.run(
        `
          INSERT OR REPLACE INTO push
          SELECT ?1, ?2, ?3, ?4, ?5
          WHERE EXISTS (SELECT 1 FROM devices WHERE id = ?1)
        `,
        [s.device, s.endpoint, s.p256dh, s.auth, s.lang],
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
export type Devices = ReturnType<typeof openDevices>

// The panel's own node's CLI (tsnode.ts): its status, serve config and sign-in.
export const tailscale = (...args: string[]) => cli(...args)
// The machine's own Tailscale CLI (PATH, else the Mac app's), if any: only to ask the tailnet's HTTPS before a move.
export function systemTailscale(...args: string[]): { ok: boolean; out: string } {
  const bin = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'].find((b) =>
    Bun.which(b, { PATH: process.env.PATH ?? '' }),
  )
  if (!bin) return { ok: false, out: 'tailscale not found' }
  // The Mac app's binary is the CLI only with TERM or SHLVL set, else it tries to start the GUI and prints that it
  // failed, exit 0. Synchronous on the callers' event loop: a wedged tailscaled must not hold it.
  const r = Bun.spawnSync([bin, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 3000,
    env: { ...process.env, TERM: process.env.TERM || 'dumb' },
  })
  return { ok: r.exitCode === 0, out: `${r.stdout.toString()}${r.stderr.toString()}`.trim() }
}
// Why `tailscale status --json`'s node can't serve HTTPS; none if it can.
function httpsWhy(status: string): Why | undefined {
  let certs: unknown
  try {
    certs = JSON.parse(status)?.CertDomains
  } catch {
    return { why: `tailscale status failed: ${status}`, cause: { kind: 'node', text: status || undefined } }
  }
  if (!Array.isArray(certs) || !certs.length)
    return {
      why: `HTTPS certificates are not enabled in the tailnet: turn on HTTPS at ${TAILNET_DNS}`,
      cause: { kind: 'https' },
    }
}
export const noHttps = (status: string) => httpsWhy(status)?.why
// Whether `tailscale serve status` shows a proxy to this port.
export const proxies = (status: string, port: number) =>
  new RegExp(`(127\\.0\\.0\\.1|localhost):${port}\\b`).test(status)
// Why tailscale serve does not front this port, from `tailscale status --json` and `tailscale serve status`; none if it does.
export function whyNotServed(
  status: { ok: boolean; out: string },
  serve: { ok: boolean; out: string },
  port: number,
): Why | undefined {
  const no = httpsWhy(status.out)
  if (no) return no
  if (!serve.ok)
    return { why: `tailscale serve status failed: ${serve.out}`, cause: { kind: 'node', text: serve.out || undefined } }
  if (!proxies(serve.out, port))
    return {
      why: `tailscale serve does not proxy to port ${port}; run: tailscale serve --bg ${port}`,
      cause: { kind: 'serve', port },
    }
}
// tailscale's answer: kept once it names both, else asked again at most every 5 s.
let asked: { at: number; origin?: string; login?: string } | undefined
// This node as serve --remote needs it, the prefs' first, else tailscale's (mock: never asked): origin, the one page
// origin it lets in (https://<MagicDNS name>); login, the node owner's, the one that may pair. Either is absent while
// tailscale is down or logged out.
export function node(): { origin?: string; login?: string } {
  const r = readRemote()
  const origin = r.origin?.replace(/\/+$/, ''),
    login = r.login
  if ((origin && login) || process.env.DUCKDOCK_MOCK) return { origin, login }
  if (!asked || (!(asked.origin && asked.login) && Date.now() - asked.at > 5000)) {
    asked = { at: Date.now() }
    try {
      const st = JSON.parse(tailscale('status', '--json').out),
        name = st?.Self?.DNSName,
        owner = st?.User?.[String(st?.Self?.UserID)]?.LoginName
      if (typeof name === 'string' && name) asked.origin = `https://${name.replace(/\.$/, '')}`
      if (typeof owner === 'string' && owner) asked.login = owner
    } catch {}
  }
  return { origin: origin ?? asked.origin, login: login ?? asked.login }
}
