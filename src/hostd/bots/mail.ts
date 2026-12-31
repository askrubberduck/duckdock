// A messenger bot's mail: what comes in is on the disk before the messenger hears that it came, and what goes out is a
// row there till the messenger took it. Knows no chat and no automation (bots/talk.ts does).
import type { Database } from 'bun:sqlite'
import { randomInt } from 'node:crypto'

import { langOf, t } from '../../i18n/index.ts'
import { Duration } from '../../lib/time.ts'
import { BOT_PORTS } from '../../messengers/bots.ts'
import { BotError, type BotPort, type Inbound, type Outbound, type Place } from '../../messengers/port.ts'
import { type Bot, BOT_KINDS, type BotHealth, type BotKind, BOTS, type HelperId, HostError } from '../../protocol.ts'
import { type Bind, table } from '../schema.ts'
import type { secretStore } from '../settings/secrets.ts'

const KEEP = 7 * Duration.Day // how far back a bot reads what it missed, and tells of what did not go out
const FIND = 90 * Duration.Day // how long a reply finds the dialog of the message that it is to
const LINK_MS = 10 * Duration.Minute
const LINK_TRIES = 5
const THREADS = 20 // the newest dialogs that a bot reads again after a lost connection
// mutable for tests
export const mailPace = { firstMs: 1000, mostMs: 1 * Duration.Minute, giveUpMs: 1 * Duration.Day }

// When to try again after e, the tries before it counted.
const pauseOf = (e: BotError, tries: number) => e.afterMs ?? Math.min(mailPace.firstMs * 2 ** tries, mailPace.mostMs)

type BotRow = {
  kind: BotKind
  me: string
  name: string
  space: string | null
  account: string | null
  dm: string | null
  linked: number | null
  lang: string
  helper: HelperId | null // before 0.17.0: the one bot that answers there
  approve: number
  foreman: number
}
type OutRow = {
  seq: number
  kind: BotKind
  key: string
  place: string
  body: string
  message: string | null
  dirty: number
  sending: number
  tries: number
  at: number
  error: string | null
}
type Line = {
  port: BotPort
  health: BotHealth
  since: number
  why?: string
  stop: AbortController
  code?: { code: string; until: number; tries: number }
  timer?: Timer
  missed?: Timer // the next try to read what came while it was away
  until?: number // the messenger takes nothing before
  sends?: boolean
  anew: boolean // the bots were just turned on: a tap from before has no time of its own in Telegram
}

export function createBotMail(o: {
  db: Database
  tokens: ReturnType<typeof secretStore>
  on: () => boolean // the Labs' bots; off, no messenger is listened to
  redact: (s: string) => string
  changed: () => void // a bot's state, or what is unsent
  got: (kind: BotKind) => void // something new in undone
  hint?: (kind: BotKind, lang: string) => string | undefined // under the first words after the link
}) {
  const { db } = o
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bots (
      kind TEXT PRIMARY KEY,
      me TEXT NOT NULL,
      name TEXT NOT NULL,
      space TEXT,
      account TEXT,
      dm TEXT,
      linked INTEGER,
      lang TEXT NOT NULL,
      helper TEXT,
      approve INTEGER NOT NULL DEFAULT 1,
      foreman INTEGER NOT NULL DEFAULT 0
    )
  `,
  )
  // Only the linked account's. id: the messenger's own, so what it delivers again adds none.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bot_in (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      at INTEGER NOT NULL,
      event TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (kind, id)
    )
  `,
  )
  // One row a message, with what it must say now. message: the messenger's id, once there. dirty: it says something else
  // there, or nothing yet; a number that grows, and the order that they go in. sending: a send went out and no answer came.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS bot_out (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      place TEXT NOT NULL,
      body TEXT NOT NULL,
      message TEXT,
      dirty INTEGER NOT NULL,
      sending INTEGER NOT NULL DEFAULT 0,
      tries INTEGER NOT NULL DEFAULT 0,
      at INTEGER NOT NULL,
      error TEXT,
      UNIQUE (kind, key)
    )
  `,
  )
  const lines = new Map<BotKind, Line>()
  let down = false
  const rowOf = (kind: BotKind) => db.query<BotRow, Bind>('SELECT * FROM bots WHERE kind = ?').get(kind)
  const must = (kind: BotKind) => {
    const r = rowOf(kind)
    if (!r) throw new HostError('absent', `no ${BOTS[kind].name} bot on this host`)
    return r
  }
  const errorOf = (e: unknown) => o.redact((e as Error)?.message ?? String(e)).slice(0, 500)

  function health(kind: BotKind, l: Line, to: BotHealth, e?: unknown) {
    if (lines.get(kind) !== l || down) return
    const why = e === undefined ? undefined : errorOf(e)
    if (l.health === to && l.why === why) return
    if (l.health !== to) l.since = Date.now()
    l.health = to
    l.why = why
    o.changed()
  }

  const keep = (kind: BotKind, e: Inbound) =>
    db
      .query('INSERT OR IGNORE INTO bot_in (kind, id, at, event) VALUES (?, ?, ?, ?)')
      .run(kind, e.id, e.at, JSON.stringify(e)).changes > 0
  // The dialog of the message that this one goes on from, or that the button is on.
  const placeFor = (kind: BotKind, to: string) => {
    const r = db
      .query<{ place: string }, Bind>(
        `SELECT place FROM bot_out WHERE kind = ?1 AND message = ?2
         UNION ALL SELECT event -> 'place' FROM bot_in WHERE kind = ?1 AND id = ?2 LIMIT 1`,
      )
      .get(kind, to)
    return r && (JSON.parse(r.place) as Place)
  }
  // The one way in. Anybody can write to a bot: only the linked account is heard, by its id, and before that only the code.
  function accept(kind: BotKind, l: Line, e: Inbound) {
    if (lines.get(kind) !== l || down) throw new Error('this bot is gone')
    if (l.code && e.kind === 'message' && e.dm && tryCode(kind, l, e)) return
    if (e.kind === 'message' && e.code) return
    const r = rowOf(kind)
    if (e.user !== r?.account || e.at < (r.linked ?? 0)) return
    const to = e.kind === 'press' ? e.message : e.to,
      place = (to && placeFor(kind, to)) || e.place,
      kept = e.kind === 'message' ? { ...e, place, text: o.redact(e.text) } : { ...e, place }
    if (keep(kind, kept)) queueMicrotask(() => !down && o.got(kind))
  }
  function tryCode(kind: BotKind, l: Line, e: Extract<Inbound, { kind: 'message' }>) {
    const c = l.code!,
      said = e.text.replace(/\s/g, '')
    if (Date.now() > c.until) l.code = undefined
    if (!l.code || !/^\d{6}$/.test(said)) return false
    if (said !== c.code) {
      if (++c.tries >= LINK_TRIES) l.code = undefined
      return true
    }
    l.code = undefined
    db.query('UPDATE bots SET account = ?, dm = ?, linked = ? WHERE kind = ?').run(
      e.user,
      e.place.channel,
      e.at, // the messenger's clock, as every event's
      kind,
    )
    const lang = rowOf(kind)?.lang ?? ''
    put(kind, `link:${e.id}`, e.place, { text: t('bot.linked', undefined, langOf(lang)), note: o.hint?.(kind, lang) })
    o.changed()
    return true
  }

  // What came while the bot was away, as far as the messenger still tells.
  async function catchUp(kind: BotKind, l: Line) {
    const r = rowOf(kind)
    if (!r?.dm || !r.linked) return
    const since = Math.max(r.linked, Date.now() - KEEP)
    const threads = db
      .query<{ thread: string }, Bind>(
        `SELECT place ->> 'thread' AS thread FROM bot_out
         WHERE kind = ? AND place ->> 'channel' = ? AND place ->> 'thread' <> '' AND at > ?
         GROUP BY thread ORDER BY MAX(at) DESC LIMIT ${THREADS}`,
      )
      .all(kind, r.dm, since)
      .map((x) => x.thread)
    for (const e of await l.port.missed({ dm: r.dm, threads, since })) if (e.at > since) accept(kind, l, e)
  }

  // The live connection tells only what comes from now on, so an error here is tried again till it passes.
  function readMissed(kind: BotKind, l: Line, tries = 0) {
    clearTimeout(l.missed)
    void catchUp(kind, l).catch((e: Error) => {
      if (l.stop.signal.aborted) return
      console.error(`duckdock hostd: ${kind} bot: ${errorOf(e)}`)
      if (e instanceof BotError && e.kind === 'later') {
        clearTimeout(l.missed) // a new connection may have begun its own
        l.missed = setTimeout(() => readMissed(kind, l, tries + 1), pauseOf(e, tries))
      }
    })
  }

  // Its connection, again and again till it is stopped or its tokens are refused.
  async function listen(kind: BotKind, l: Line) {
    let wait = mailPace.firstMs
    const { signal } = l.stop
    while (!signal.aborted) {
      try {
        await l.port.run({
          signal,
          anew: l.anew,
          accept: (e) => accept(kind, l, e),
          live() {
            l.anew = false
            wait = mailPace.firstMs
            health(kind, l, 'live')
            pump(kind)
            readMissed(kind, l)
          },
        })
      } catch (e) {
        if (signal.aborted) return
        if (e instanceof BotError && e.kind === 'token') return health(kind, l, 'refused', e)
        health(kind, l, 'down', e)
      }
      if (signal.aborted) return
      await new Promise<void>((res) => {
        const timer = setTimeout(res, wait)
        signal.addEventListener('abort', () => (clearTimeout(timer), res()), { once: true })
      })
      wait = Math.min(wait * 2, mailPace.mostMs)
    }
  }
  function start(kind: BotKind, anew = false) {
    const has = o.tokens.values()
    if (!o.on() || lines.has(kind) || !rowOf(kind) || BOTS[kind].tokens.some((n) => !has[n])) return
    const l: Line = { port: BOT_PORTS[kind](has), health: 'down', since: Date.now(), stop: new AbortController(), anew }
    lines.set(kind, l)
    void listen(kind, l)
  }
  function halt(kind: BotKind) {
    const l = lines.get(kind)
    lines.delete(kind)
    clearTimeout(l?.timer)
    clearTimeout(l?.missed)
    l?.stop.abort()
  }

  // The rows of a bot one by one in the order they changed: a limit is the bot's whole, and a dialog keeps its order.
  function pump(kind: BotKind) {
    const l = lines.get(kind)
    if (!l || l.sends || down || l.health === 'refused') return
    clearTimeout(l.timer)
    const wait = (l.until ?? 0) - Date.now()
    if (wait > 0) return void (l.timer = setTimeout(() => pump(kind), wait))
    l.sends = true
    void (async () => {
      const mine = () => lines.get(kind) === l && !down
      while (mine()) {
        const r = db
          .query<OutRow, Bind>('SELECT * FROM bot_out WHERE kind = ? AND dirty > 0 ORDER BY dirty LIMIT 1')
          .get(kind)
        if (!r) break
        const later = await deliver(l, r, mine).catch((e: Error) => {
          console.error(`duckdock hostd: ${kind} bot: ${errorOf(e)}`)
          return mailPace.mostMs
        })
        if (later === null) continue
        l.timer = setTimeout(() => pump(kind), later)
        break
      }
      l.sends = false
    })()
  }
  // null: done with the row; else when to try again.
  async function deliver(l: Line, r: OutRow, mine: () => boolean): Promise<number | null> {
    const place = JSON.parse(r.place) as Place,
      body = JSON.parse(r.body) as Outbound
    // dirty: only if it did not change meanwhile
    const settle = (message: string | null, error: string | null) =>
      db
        .query(`
          UPDATE bot_out SET message = ?, error = ?, sending = 0, tries = 0,
            dirty = CASE WHEN dirty = ? THEN 0 ELSE dirty END
          WHERE seq = ?
        `)
        .run(message, error, r.dirty, r.seq)
    const went = (message: string) => {
      settle(message, null)
      // a message that no one's began a dialog of its own
      if (!place.thread)
        db.query('UPDATE bot_out SET place = ? WHERE seq = ?').run(JSON.stringify({ ...place, thread: message }), r.seq)
      if (r.error) o.changed() // unsent no more
    }
    try {
      if (r.message) {
        await l.port.edit(place, r.message, body)
        if (mine()) went(r.message)
        return null
      }
      db.query('UPDATE bot_out SET sending = 1 WHERE seq = ?').run(r.seq)
      // A send with no answer may have arrived: the next one says so.
      const m = r.sending
        ? {
            ...body,
            note: [body.note, t('bot.again', undefined, langOf(rowOf(r.kind)?.lang))].filter(Boolean).join(' '),
          }
        : body
      const id = await l.port.send(place, m)
      if (mine()) went(id)
      return null
    } catch (e) {
      if (!mine()) return null
      const x = e instanceof BotError ? e : new BotError('message', errorOf(e))
      if (x.kind === 'message' || (x.kind === 'later' && Date.now() - r.at > mailPace.giveUpMs)) {
        settle(r.message, errorOf(x))
        o.changed()
        return null
      }
      db.query('UPDATE bot_out SET sending = ?, tries = tries + 1, error = ? WHERE seq = ?').run(
        x.unsure || r.sending ? 1 : 0,
        errorOf(x),
        r.seq,
      )
      if (!r.error) o.changed()
      if (x.kind === 'token') health(r.kind, l, 'refused', x)
      if (x.afterMs) l.until = Date.now() + x.afterMs
      return pauseOf(x, r.tries)
    }
  }
  // What the message of this key says from now on: a new one, or the one there changed.
  function put(kind: BotKind, key: string, place: Place, m: Outbound) {
    const clean = (s: string | undefined) => s && o.redact(s),
      body = JSON.stringify({ ...m, text: clean(m.text), code: clean(m.code), note: clean(m.note) } satisfies Outbound)
    const { changes } = db
      .query(`
        INSERT INTO bot_out (kind, key, place, body, dirty, at)
        VALUES (?, ?, ?, ?, (SELECT IFNULL(MAX(dirty), 0) + 1 FROM bot_out), ?)
        ON CONFLICT (kind, key) DO UPDATE SET body = excluded.body, dirty = excluded.dirty, at = excluded.at
          WHERE body <> excluded.body
      `)
      .run(kind, key, JSON.stringify(place), body, Date.now())
    if (changes) queueMicrotask(() => pump(kind))
  }

  // Given up on: refused, or not taken for a day. One whose edit alone failed is there, or the human deleted it.
  const unsent = (kind: BotKind) =>
    db
      .query<{ n: number }, Bind>(
        'SELECT COUNT(*) AS n FROM bot_out WHERE kind = ? AND message IS NULL AND dirty = 0 AND error NOT NULL AND at > ?',
      )
      .get(kind, Date.now() - KEEP)!.n
  const view = (r: BotRow): Bot => {
    const l = lines.get(r.kind),
      lost = unsent(r.kind)
    return {
      kind: r.kind,
      id: r.me,
      name: r.name,
      ...(r.space && { space: r.space }),
      ...(r.account && { account: r.account }),
      health: l?.health ?? (o.on() ? 'refused' : 'down'),
      since: l?.since ?? 0,
      ...(l?.why && { why: l.why }),
      ...(lost && { unsent: lost }),
      ...(r.helper && { helper: r.helper }),
      approve: !!r.approve,
      foreman: !!r.foreman, // as the human left it: without the approvals owner() has it off
    }
  }
  const drop = (kind: BotKind) =>
    db.transaction(() => {
      for (const x of ['bots', 'bot_in', 'bot_out']) db.query(`DELETE FROM ${x} WHERE kind = ?`).run(kind)
    })()

  return {
    put,
    max: (kind: BotKind) => {
      const { maxText, maxCode } = lines.get(kind)!.port
      return { maxText, maxCode }
    },
    langOf: (kind: BotKind) => rowOf(kind)?.lang,
    // The messages of the linked account that nobody dealt with yet, oldest first. done: in the transaction of what it did.
    undone: (kind: BotKind) =>
      db
        .query<{ event: string }, Bind>('SELECT event FROM bot_in WHERE kind = ? AND NOT done ORDER BY at, rowid')
        .all(kind)
        .map((r) => JSON.parse(r.event) as Inbound),
    done: (kind: BotKind, id: string) =>
      void db.query('UPDATE bot_in SET done = 1 WHERE kind = ? AND id = ?').run(kind, id),
    // The message that a button is on.
    sent(kind: BotKind, message: string) {
      const r = db.query<OutRow, Bind>('SELECT * FROM bot_out WHERE kind = ? AND message = ?').get(kind, message)
      return r && { key: r.key, place: JSON.parse(r.place) as Place }
    },
    // When the human pressed this button on the message of this key.
    pressed: (kind: BotKind, key: string, button: string) =>
      db
        .query<{ at: number }, Bind>(
          `SELECT i.at FROM bot_in i JOIN bot_out o ON o.kind = i.kind AND o.message = i.event ->> 'message'
           WHERE i.kind = ? AND o.key = ? AND i.event ->> 'button' = ? ORDER BY i.at LIMIT 1`,
        )
        .get(kind, key, button)?.at,
    // Where a message goes that answers none: the bot's own channel with the human. Its thread is that message.
    home(kind: BotKind): Place | null {
      const r = rowOf(kind)
      return r?.account && r.dm ? { channel: r.dm, thread: '', by: kind === 'slack' ? 'write' : 'reply' } : null
    },
    placeOf(kind: BotKind, key: string) {
      const r = db.query<{ place: string }, Bind>('SELECT place FROM bot_out WHERE kind = ? AND key = ?').get(kind, key)
      return r && (JSON.parse(r.place) as Place)
    },
    // What it says now.
    body(kind: BotKind, key: string) {
      const r = db.query<{ body: string }, Bind>('SELECT body FROM bot_out WHERE kind = ? AND key = ?').get(kind, key)
      return r && (JSON.parse(r.body) as Outbound)
    },
    // The messages whose keys begin so.
    keys: (kind: BotKind, start: string) =>
      db
        .query<{ key: string }, Bind>('SELECT key FROM bot_out WHERE kind = ? AND substr(key, 1, ?) = ?')
        .all(...([kind, start.length, start] as const))
        .map((r) => r.key),
    rekey: (kind: BotKind, from: string, to: string) =>
      void db.query('UPDATE OR REPLACE bot_out SET key = ? WHERE kind = ? AND key = ?').run(to, kind, from),
    on: (kind: BotKind) => lines.has(kind),

    start() {
      for (const kind of BOT_KINDS) start(kind)
    },
    stop() {
      for (const kind of lines.keys()) halt(kind)
      down = true
    },
    // The Labs' switch moved. What the human wrote while the bots were off starts nothing later.
    turned() {
      db.query('UPDATE bot_in SET done = 1').run()
      if (!o.on()) for (const kind of lines.keys()) halt(kind)
      else {
        db.query('UPDATE bots SET linked = ? WHERE linked NOT NULL').run(Date.now())
        for (const kind of BOT_KINDS) start(kind, true)
      }
      o.changed()
    },
    sweep(now = Date.now()) {
      db.query('DELETE FROM bot_in WHERE done AND at < ?').run(now - FIND)
      db.query('DELETE FROM bot_out WHERE dirty = 0 AND at < ?').run(now - FIND)
    },
    // Another machine's database: its bot stays there.
    forget: () => BOT_KINDS.forEach(drop),

    list: (): Bot[] => db.query<BotRow, Bind>('SELECT * FROM bots').all().map(view),
    // What the human may do there. helper: before 0.17.0, the one bot that it was for; words with no name go to it.
    owner(kind: BotKind) {
      const r = rowOf(kind)
      return r && { ...(r.helper && { helper: r.helper }), approve: !!r.approve, foreman: !!(r.approve && r.foreman) }
    },
    set(kind: BotKind, x: { helper?: HelperId; approve: boolean; foreman: boolean }) {
      must(kind)
      db.query('UPDATE bots SET helper = ifnull(?, helper), approve = ?, foreman = ? WHERE kind = ?').run(
        ...([x.helper ?? null, +x.approve, +x.foreman, kind] as const),
      )
      o.changed()
      return view(must(kind))
    },
    async connect(kind: BotKind, tokens: Record<string, string>, lang: string): Promise<Bot> {
      if (!o.on()) throw new HostError('refused', 'the helpers are off: turn them on in Labs')
      const names: readonly string[] = BOTS[kind].tokens,
        given = Object.fromEntries(names.map((n) => [n, tokens[n]?.trim() ?? '']))
      if (names.some((n) => !given[n])) throw new HostError('refused', `${BOTS[kind].name} needs ${names.join(', ')}`)
      const w = await BOT_PORTS[kind](given).who(),
        was = rowOf(kind)
      halt(kind)
      for (const n of names) o.tokens.set({ name: n, value: given[n]! })
      if (was && was.me !== w.id) drop(kind) // another bot: its human links it anew
      db.query(`
        INSERT INTO bots (kind, me, name, space, lang) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (kind) DO UPDATE SET name = excluded.name, space = excluded.space, lang = excluded.lang
      `).run(kind, w.id, w.name, w.space ?? null, lang)
      start(kind)
      o.changed()
      return view(must(kind))
    },
    // A new code, the only one: whoever sends it to the bot in its own channel is the human from then on.
    link(kind: BotKind) {
      must(kind)
      const l = lines.get(kind)
      if (!l) throw new HostError('refused', `the ${BOTS[kind].name} bot has no tokens here: connect it again`)
      l.code = { code: String(randomInt(1_000_000)).padStart(6, '0'), until: Date.now() + LINK_MS, tries: 0 }
      return { code: l.code.code, until: l.code.until }
    },
    remove(kind: BotKind) {
      halt(kind)
      for (const n of BOTS[kind].tokens) o.tokens.delete({ name: n })
      drop(kind)
      o.changed()
      return {}
    },
  }
}
export type BotMail = ReturnType<typeof createBotMail>
