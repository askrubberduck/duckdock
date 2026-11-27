// The hub's relay of its members' feeds (DD-236): each post a member sends (hub.post) goes to every other joined
// member and to the hub's own board (board.relay); each takes it into its project of the post's origin, if it has one.
// A member off line gets what it missed at its next join: the log keeps a week, each target's cursor its last sent seq.
import type { Database } from 'bun:sqlite'

import { CHAT_NOTES, isKind, type Notifications, type Params } from '../protocol.ts'
import type { HubCall } from './hub-line.ts'
import { table } from './schema.ts'

const KEEP_MS = 7 * 86_400_000
type Row = { seq: number; host: string; at: number; json: string }
type HubPost = Notifications['hub.post']

export function createHubFeed(o: {
  raw: Database
  self: () => string // the hub's name, as its members keep it (hub.join)
  alias: () => string // the hub's own host, as its members' posts name a writer
  epoch: () => number
  call: HubCall
  all: () => string[] // its members, on line or not
  own: (p: Params<'board.relay'>) => void // the hub's own board
  chat?: (origin: string, chat: string, gone: boolean) => void // a hatch or gone post's chat (hub-line.ts chatNote)
  log: (s: string) => void
}) {
  const { raw } = o
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS hub_posts (
      seq INTEGER PRIMARY KEY,
      host TEXT NOT NULL,
      post TEXT NOT NULL,
      hidden INTEGER NOT NULL,
      at INTEGER NOT NULL,
      json TEXT NOT NULL
    )
  `,
  )
  raw.run('CREATE INDEX IF NOT EXISTS hub_posts_post ON hub_posts (post)')
  table(raw, 'CREATE TABLE IF NOT EXISTS hub_feed_seen (host TEXT PRIMARY KEY, seq INTEGER NOT NULL)')
  const SELF = '\0hub' // the hub's own board among the targets
  const top = () => raw.query<{ seq: number | null }, []>('SELECT MAX(seq) AS seq FROM hub_posts').get()?.seq ?? 0
  // A target first seen starts at the log's end: no backfill of what came before it was a member.
  const known = (to: string) =>
    void raw.query('INSERT OR IGNORE INTO hub_feed_seen (host, seq) VALUES (?, ?)').run(to, top())
  const seen = (to: string) =>
    raw.query<{ seq: number }, [string]>('SELECT seq FROM hub_feed_seen WHERE host = ?').get(to)?.seq ?? 0
  const after = (seq: number) =>
    raw.query<Row, [number]>('SELECT seq, host, at, json FROM hub_posts WHERE seq > ? ORDER BY seq').all(seq)

  const send = (to: string, r: Row) => {
    const { origin, post, chat } = JSON.parse(r.json) as HubPost
    const p: Params<'board.relay'> = {
      hub: o.self(),
      epoch: o.epoch(),
      origin,
      host: r.host,
      post: { ...post, ts: r.at }, // its age by the hub's clock: a writer's may run ahead
      ...(chat && { chat }),
    }
    return to === SELF ? Promise.resolve(o.own(p)) : o.call(to, 'board.relay', p)
  }
  // One flush a target at a time, in seq order. A connection or epoch failure stops it till the next take, join or
  // retry; a row the target refuses for itself (its params) is logged and passed, so it holds back none after it.
  const flushing = new Set<string>(),
    again = new Set<string>()
  async function flush(to: string) {
    if (flushing.has(to)) return void again.add(to)
    flushing.add(to)
    known(to)
    try {
      do {
        again.delete(to)
        for (const r of after(seen(to))) {
          if (r.host !== (to === SELF ? o.alias() : to))
            await send(to, r).catch((e: unknown) => {
              if (isKind(e, 'hub') || isKind(e, 'disconnected')) throw e
              o.log(`feed to ${to === SELF ? 'the hub' : to}: post ${r.seq} refused: ${(e as Error)?.message ?? e}`)
            })
          raw.query('UPDATE hub_feed_seen SET seq = ? WHERE host = ?').run(r.seq, to)
        }
      } while (again.has(to))
    } catch (e) {
      o.log(`feed to ${to === SELF ? 'the hub' : to}: ${(e as Error)?.message ?? e}`)
    } finally {
      flushing.delete(to)
    }
  }

  return {
    // A post from host (a member, or the hub's own: alias), in the hub's epoch; one sent again (an outbox's resend)
    // with nothing new is kept once.
    // An older epoch's post too (sent before its host took the new join): what it says does not depend on it.
    take(host: string, p: HubPost, live: string[]) {
      if (!o.epoch() || p.epoch > o.epoch()) return
      const last = raw
        .query<{ hidden: number }, [string]>('SELECT hidden FROM hub_posts WHERE post = ? ORDER BY seq DESC LIMIT 1')
        .get(p.post.id)
      if (last && !!last.hidden === p.post.hidden) return
      if (p.chat && p.post.note && CHAT_NOTES.includes(p.post.note))
        o.chat?.(p.origin, p.chat.id, p.post.note === 'gone')
      for (const m of [SELF, ...o.all()]) known(m)
      const now = Date.now()
      raw.query('DELETE FROM hub_posts WHERE at < ?').run(now - KEEP_MS)
      raw
        .query('INSERT INTO hub_posts (host, post, hidden, at, json) VALUES (?, ?, ?, ?, ?)')
        .run(host, p.post.id, p.post.hidden ? 1 : 0, now, JSON.stringify(p))
      for (const m of [SELF, ...live]) void flush(m)
    },
    // A member joined (hub-line.ts): what it missed.
    joined: (name: string) => void flush(name),
    // The hub's tick (hub.ts): a send that failed on a quiet feed goes again.
    retry: (live: string[]) => {
      for (const m of [SELF, ...live]) void flush(m)
    },
  }
}
export type HubFeed = ReturnType<typeof createHubFeed>
