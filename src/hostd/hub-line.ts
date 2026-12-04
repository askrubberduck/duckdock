// A hub's placing of factory tickets on its members (protocol.ts hub.enqueue), in its epoch (hub.set's, kept in
// hub_epoch): each tick it joins the members on line with it, reads their rooms and their intake, and places each
// ticket of an origin on one member (hub-policy.ts place). The lines stay on the members; the hub holds each key's claim
// (hub_claims): a member asks it before any put of a tracker key (hub.ask), and only the holder may put. An origin is
// decided once active (hub_active): its claims are built then from the rooms (a key on one line held there, on two a
// conflict); before that, and with no epoch, the hub decides nothing of it. A placing or a move writes its claim first,
// with its rids, and sends again with them till answered (a restart too): each member runs it once.
import type { Database } from 'bun:sqlite'

import { ttlCache } from '../cache.ts'
import {
  HostError,
  HUB_ASK_MS,
  isKind,
  type FactoryRoom,
  type HubClaim,
  type HubClaimState,
  type HubLines,
  type Method,
  type Notifications,
  type Params,
  type Result,
  type SessionId,
} from '../protocol.ts'
import type { HandleAsk } from './hub-member.ts'
import {
  claimFor,
  fit,
  handleOf,
  holders,
  holdsBack,
  online,
  place,
  unknownRoom,
  type HandleRow,
  type Room,
} from './hub-policy.ts'
import { table } from './schema.ts'

export type HubCall = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>
type HubDeps = {
  raw: Database
  self: () => string // the hub's name, as its members keep it (hub.join)
  key: () => Promise<string> // its public key
  call: HubCall
  members: () => { name: string; connected: boolean }[]
  log: (s: string) => void
  lines?: (l: HubLines) => void // hub.lines changed
  joined?: (name: string) => void // a member took the hub's join (hub-feed.ts: what it missed)
}
type ClaimRow = {
  origin: string
  key: string
  host: string
  hosts: string // JSON: a conflict's hosts
  state: HubClaimState
  from_host: string
  to_host: string
  rid_release: string
  rid_enqueue: string
  epoch: number
  at: number
}
type Claim = Pick<ClaimRow, 'origin' | 'key' | 'state'> & Partial<Omit<ClaimRow, 'origin' | 'key' | 'state' | 'at'>>

// A source's busy release (its start under way): asked again each BUSY_MS, for BUSY_FOR_MS at most, then held there.
const hubLimits = { busyMs: 5000, busyForMs: 300_000 }

export function createHubLine({ raw, self, key, call, members, log, lines, joined: took }: HubDeps) {
  // An epoch whose claims (or which origins they were built for) are gone: blind, it decides nothing till a new epoch.
  const had = (t: string) => !!raw.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)
  const lost = had('hub_epoch') && !(had('hub_claims') && had('hub_active'))
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS hub_claims (
      origin TEXT NOT NULL,
      key TEXT NOT NULL,
      host TEXT NOT NULL DEFAULT '',
      hosts TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL,
      from_host TEXT NOT NULL DEFAULT '',
      to_host TEXT NOT NULL DEFAULT '',
      rid_release TEXT NOT NULL DEFAULT '',
      rid_enqueue TEXT NOT NULL DEFAULT '',
      epoch INTEGER NOT NULL DEFAULT 0,
      at INTEGER NOT NULL,
      PRIMARY KEY (origin, key)
    )
  `,
  )
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS hub_epoch (
      epoch INTEGER NOT NULL,
      blind INTEGER NOT NULL DEFAULT 0
    )
  `,
  )
  table(raw, 'CREATE TABLE IF NOT EXISTS hub_active (origin TEXT PRIMARY KEY, epoch INTEGER NOT NULL)')
  // Each member's last room, kept over a restart: a member off line since still holds what it had.
  table(raw, 'CREATE TABLE IF NOT EXISTS hub_rooms (host TEXT PRIMARY KEY, json TEXT NOT NULL)')
  // Each origin's chat handles (DD-237, hub-policy.ts handleOf): aliases JSON, gone when the chat left (null: live).
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS hub_handles (
      origin TEXT NOT NULL,
      chat TEXT NOT NULL,
      handle TEXT NOT NULL,
      aliases TEXT NOT NULL,
      gone INTEGER,
      PRIMARY KEY (origin, chat)
    )
  `,
  )
  const handles = (origin: string): HandleRow[] =>
    raw
      .query<{ chat: SessionId; handle: string; aliases: string; gone: number | null }, [string]>(
        'SELECT chat, handle, aliases, gone FROM hub_handles WHERE origin = ?',
      )
      .all(origin)
      .map((r) => ({ ...r, aliases: JSON.parse(r.aliases) as string[] }))
  // A chat's handle in its origin now (null: a rename's taken), kept with its aliases and gone.
  const handle = (q: HandleAsk): string | null => {
    const h = handleOf(handles(q.origin), q, Date.now())
    if (h)
      raw
        .query('INSERT OR REPLACE INTO hub_handles (origin, chat, handle, aliases, gone) VALUES (?, ?, ?, ?, ?)')
        .run(q.origin, q.chat, h, JSON.stringify(q.aliases), q.gone ?? null)
    return h
  }

  const epoch = () => raw.query<{ epoch: number }, []>('SELECT epoch FROM hub_epoch').get()?.epoch ?? 0
  if (lost) raw.transaction(() => (raw.run('UPDATE hub_epoch SET blind = epoch'), raw.run('DELETE FROM hub_active')))()
  const blind = () => !!raw.query('SELECT 1 FROM hub_epoch WHERE blind = epoch').get()
  const active = () =>
    new Set(
      raw
        .query<{ origin: string }, [number]>('SELECT origin FROM hub_active WHERE epoch = ?')
        .all(epoch())
        .map((x) => x.origin),
    )
  const claims = () => raw.query<ClaimRow, []>('SELECT * FROM hub_claims ORDER BY at').all()
  const claimOf = (origin: string, key: string) =>
    raw.query<ClaimRow, [string, string]>('SELECT * FROM hub_claims WHERE origin = ? AND key = ?').get(origin, key)
  const put = (c: Claim): ClaimRow => {
    const row: ClaimRow = {
      host: '',
      hosts: '[]',
      from_host: '',
      to_host: '',
      rid_release: '',
      rid_enqueue: '',
      epoch: epoch(),
      ...c,
      at: Date.now(),
    }
    raw
      .query(
        `INSERT OR REPLACE INTO hub_claims (origin, key, host, hosts, state, from_host, to_host, rid_release, rid_enqueue, epoch, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.origin,
        row.key,
        row.host,
        row.hosts,
        row.state,
        row.from_host,
        row.to_host,
        row.rid_release,
        row.rid_enqueue,
        row.epoch,
        row.at,
      )
    return row
  }
  const held = (c: ClaimRow, host: string) => put({ origin: c.origin, key: c.key, state: 'held', host })
  const free = (c: Pick<ClaimRow, 'origin' | 'key'>) => put({ origin: c.origin, key: c.key, state: 'free' })
  const waits = (origin: string, key: string, w: string) => {
    why.set(`${origin}\n${key}`, w)
    if (claimOf(origin, key)?.state !== 'free') free({ origin, key })
  }
  // The claim as it stands now is still c (no other mutation took it meanwhile).
  const same = (c: ClaimRow) => {
    const n = claimOf(c.origin, c.key)
    return !!n && n.state === c.state && n.rid_release === c.rid_release && n.rid_enqueue === c.rid_enqueue
  }

  const rooms = new Map<string, Room>(
      raw
        .query<{ host: string; json: string }, []>('SELECT * FROM hub_rooms')
        .all()
        .map((x) => [x.host, JSON.parse(x.json) as Room]),
    ),
    joined = new Set<string>(),
    why = new Map<string, string>(), // a free, releasing or moving claim's wait, by origin\nkey
    answers = ttlCache<Params<'hub.answer'>>(2 * HUB_ASK_MS, Infinity, () => performance.now(), true) // by ask id: the same answer again
  const setRoom = (r: Room) => (
    rooms.set(r.host, r),
    raw.query('INSERT OR REPLACE INTO hub_rooms VALUES (?, ?)').run(r.host, JSON.stringify(r))
  )
  const mineOf = (r: Pick<Room, 'hub' | 'at'>) => r.at > 0 && r.hub?.name === self() && r.hub.epoch === epoch()
  // Every member's room; one that never reported: unknown (at 0), which holds back every origin. mine: it joined this
  // hub in its epoch (one that did not is no candidate; its keys still count).
  const roomList = (): Room[] =>
    members().map((m) => {
      const r = rooms.get(m.name) ?? unknownRoom(m.name)
      return { ...r, connected: m.connected, mine: mineOf(r) }
    })
  const view = (c: ClaimRow): HubClaim => ({
    origin: c.origin,
    key: c.key,
    host: c.host || null,
    hosts: JSON.parse(c.hosts) as string[],
    state: c.state,
    from: c.from_host || null,
    to: c.to_host || null,
    epoch: c.epoch,
    at: c.at,
    why: c.state === 'held' || c.state === 'conflict' ? null : (why.get(`${c.origin}\n${c.key}`) ?? null),
  })
  const linesNow = (): HubLines => {
    const now = Date.now(),
      cs = claims().map(view)
    return {
      epoch: epoch(),
      active: [...active()].toSorted(),
      claims: cs,
      rooms: roomList().map((r) => ({ ...r, online: online(r, now) })),
      conflicts: cs
        .filter((c) => c.state === 'conflict')
        .map((c) => ({ origin: c.origin, key: c.key, hosts: c.hosts })),
    }
  }
  let shown = ''
  const changed = () => {
    const l = linesNow(),
      s = JSON.stringify({ ...l, rooms: l.rooms.map(({ at: _, ...r }) => r) })
    if (s !== shown) ((shown = s), lines?.(l))
  }

  // Each origin the rooms show that every member that may have it joined in the epoch: its claims built from the
  // rooms (one line: held; two: conflict; the rest free, no row), the origin active. No epoch, or a blind one: none.
  function activate(rs: Room[]) {
    const e = epoch(),
      on = active()
    if (!e || blind()) return
    for (const origin of new Set(rs.flatMap((r) => r.projects.map((p) => p.origin))))
      if (!on.has(origin) && !holdsBack(rs, origin))
        raw.transaction(() => {
          raw.query('DELETE FROM hub_claims WHERE origin = ?').run(origin)
          const keys = new Set(rs.flatMap((r) => r.projects.flatMap((p) => (p.origin === origin ? p.keys : []))))
          for (const key of keys) {
            const hs = holders(rs, origin, key)
            put(
              hs.length === 1
                ? { origin, key, state: 'held', host: hs[0]! }
                : { origin, key, state: 'conflict', hosts: JSON.stringify(hs) },
            )
          }
          raw.query('INSERT OR REPLACE INTO hub_active VALUES (?, ?)').run(origin, e)
        })()
  }

  // A releasing claim's factory.release on its source, then a moving one's factory.enqueue on its target, each with its
  // rid. Unanswered: as it is, sent again by the next tick. The source busy (its start under way): asked again each
  // busyMs, busyForMs at most, then held there; started or refused: held there (the refusal thrown). The target's
  // enqueue answered: held there; refused: free, placed again; unknown (cut by its restart): held there if its room has
  // the key, else free.
  async function advance(c: ClaimRow): Promise<void> {
    const k = `${c.origin}\n${c.key}`,
      rs = roomList(),
      now = Date.now()
    const at = (host: string) => {
      const r = rs.find((x) => x.host === host),
        p = r?.projects.find((x) => x.origin === c.origin)
      return r && p && online(r, now) && r.mine ? { r, p } : null
    }
    if (c.state === 'releasing') {
      const src = at(c.from_host)
      if (!src) return void why.set(k, `waits for ${c.from_host}, off line`)
      try {
        await call(c.from_host, 'factory.release', {
          project: src.p.project,
          key: c.key,
          to: c.to_host,
          hub: self(),
          epoch: c.epoch,
          rid: c.rid_release,
        })
      } catch (e) {
        if (!same(c)) return
        if (isKind(e, 'disconnected') || isKind(e, 'unknown'))
          return void why.set(k, `release on ${c.from_host} unanswered`)
        if (isKind(e, 'busy') && now - c.at < hubLimits.busyForMs) {
          why.set(k, `${c.from_host} is starting it: asked again`)
          setTimeout(() => void one(() => (same(c) ? advance(c) : Promise.resolve())), hubLimits.busyMs).unref()
          return
        }
        why.delete(k)
        held(c, c.from_host)
        throw e
      }
      if (!same(c)) return
      src.p.keys = src.p.keys.filter((x) => x !== c.key)
      c = put({ ...c, state: 'moving' })
    }
    if (c.state !== 'moving') return
    // its target left meanwhile (letGo)
    if (!members().some((m) => m.name === c.to_host)) return void free(c)
    const to = at(c.to_host)
    if (!to) return void why.set(k, `waits for ${c.to_host}, off line`)
    try {
      await call(c.to_host, 'factory.enqueue', {
        project: to.p.project,
        key: c.key,
        hub: self(),
        epoch: c.epoch,
        rid: c.rid_enqueue,
      })
    } catch (e) {
      if (!same(c)) return
      if (isKind(e, 'disconnected')) return void why.set(k, `enqueue on ${c.to_host} unanswered`)
      if (isKind(e, 'unknown')) return void (to.p.keys.includes(c.key) ? (why.delete(k), held(c, c.to_host)) : free(c))
      log(`${c.key} on ${c.to_host}: ${(e as Error).message}`)
      why.set(k, `${c.to_host}: ${(e as Error).message}`)
      free(c)
      return
    }
    if (!same(c)) return
    why.delete(k)
    held(c, c.to_host)
    if (!to.p.keys.includes(c.key)) (to.p.keys.push(c.key), to.r.queued++, to.p.queued++) // this tick's choices see it
  }

  // A free key placed now: on host (the human's) once it fits, else where place() finds room: moving there, its
  // enqueue sent. One not placeable stays free, with why.
  async function placeOne(origin: string, key: string, host: string | null, rs: Room[], now: number) {
    const k = `${origin}\n${key}`
    let to: string
    if (host) {
      const r = rs.find((x) => x.host === host),
        f = !active().has(origin)
          ? { why: `${origin} is not active in this epoch yet` }
          : r
            ? fit(r, origin, now)
            : { why: `${host} has reported no room` }
      if ('why' in f) return waits(origin, key, f.why)
      to = host
    } else {
      const t = place(rs, origin, key, now, active())
      if ('why' in t) return waits(origin, key, t.why)
      to = t.host
    }
    why.delete(k)
    const r = rs.find((x) => x.host === to)!,
      p = r.projects.find((x) => x.origin === origin)!
    p.keys.push(key) // this tick's other choices see it
    r.queued++
    p.queued++
    await advance(put({ origin, key, state: 'moving', to_host: to, rid_enqueue: crypto.randomUUID() }))
  }

  // At a member's connection (hub.ts calls it every few seconds), and each tick till it takes: a member in a greater
  // epoch refuses (kind hub); an old hub, reconnected or restarted after the hub moved, takes nothing.
  const join = async (name: string) => {
    if (joined.has(name) || !epoch()) return
    const pub = await key()
    await call(name, 'hub.join', { hub: self(), epoch: epoch(), key: pub }).then(
      () => void (joined.add(name), took?.(name)),
      (e: unknown) => {
        if (!isKind(e, 'hub')) throw e
      },
    )
  }
  const joins = () => {
    const ms = members()
    for (const m of ms) if (!m.connected) joined.delete(m.name)
    return Promise.all(ms.filter((m) => m.connected).map((m) => join(m.name).catch(() => {})))
  }

  let ticking: Promise<void> | null = null
  async function tickOnce() {
    const ms = members()
    for (const m of ms) if (!m.connected) joined.delete(m.name)
    for (const h of rooms.keys())
      if (!ms.some((m) => m.name === h)) (rooms.delete(h), raw.query('DELETE FROM hub_rooms WHERE host = ?').run(h))
    // Rooms (joined first: a member reports its hub), then the intake of each origin's [factory] projects.
    const intake = new Set<string>()
    await Promise.all(
      ms
        .filter((m) => m.connected)
        .map(async (m) => {
          try {
            await join(m.name)
            const room: FactoryRoom = await call(m.name, 'factory.room', {})
            const r = { ...room, host: m.name, connected: true, at: Date.now(), mine: false }
            setRoom({ ...r, mine: mineOf(r) })
            if (mineOf(r))
              for (const p of room.projects)
                if (p.factory && p.intake && !p.halted)
                  for (const key of (await call(m.name, 'factory.intake', { project: p.project })).keys)
                    intake.add(`${p.origin}\n${key}`)
          } catch (e) {
            if (!isKind(e, 'disconnected')) log(`${m.name}: ${(e as Error).message}`)
          }
        }),
    )
    const rs = roomList(),
      now = Date.now()
    activate(rs)
    for (const ok of intake) {
      const [origin, key] = ok.split('\n') as [string, string]
      if (!claimOf(origin, key) && active().has(origin)) free({ origin, key })
    }
    for (const c of claims()) {
      if (c.epoch !== epoch() || !active().has(c.origin)) continue
      if (c.state === 'releasing' || c.state === 'moving')
        await advance(c).catch((e: Error) => log(`${c.key} on ${c.from_host}: ${e.message}`))
      else if (c.state === 'free') await placeOne(c.origin, c.key, null, rs, now)
    }
    changed()
  }
  // One mutation at a time (a tick, hub.enqueue, hub.move): each reads the claims and rooms the one before left. A
  // claim ask (ask) is one transaction, between them.
  let chain: Promise<unknown> = Promise.resolve()
  const one = <T>(f: () => Promise<T>): Promise<T> => {
    const r = chain.then(f)
    chain = r.catch(() => {})
    return r
  }
  const tick = () => (ticking ??= one(tickOnce).finally(() => (ticking = null)))

  const fresh = (host: string) => {
    const r = roomList().find((x) => x.host === host)
    if (!r || !online(r, Date.now())) throw new Error(`${host} is off line`)
    return r
  }
  const decided = (origin: string) => {
    if (!active().has(origin)) throw new HostError('hub', `${origin} is not active in epoch ${epoch()} yet`)
  }
  const claimed = (c: ClaimRow, host: string) => {
    const f = claimFor(view(c), host)
    return 'holder' in f ? new HostError('claimed', `${c.key} is claimed by ${f.holder}`, f.holder) : null
  }
  return {
    tick,
    joins,
    // A member's connection closed: its join is the next connection's to take, however soon that comes.
    left: (name: string) => void joined.delete(name),
    // A member removed from duckdock: what it held, gave away or was to get is the others' now (a releasing source
    // keeps its key till it answers: advance frees it then).
    letGo(host: string) {
      raw.transaction(() => {
        for (const c of claims()) {
          const rest = (JSON.parse(c.hosts) as string[]).filter((h) => h !== host)
          if (c.state === 'conflict') {
            if (rest.length === 1) held(c, rest[0]!)
            else if (rest.length < (JSON.parse(c.hosts) as string[]).length)
              put({ origin: c.origin, key: c.key, state: 'conflict', hosts: JSON.stringify(rest) })
          } else if (
            (c.state === 'held' && c.host === host)
            || (c.state === 'moving' && c.to_host === host)
            || (c.state === 'releasing' && c.from_host === host)
          )
            free(c)
        }
        raw.query('DELETE FROM hub_rooms WHERE host = ?').run(host)
      })()
      rooms.delete(host)
      joined.delete(host)
      changed()
      queueMicrotask(() => void tick().catch(() => {})) // its caller takes it out of the members first
    },
    epoch,
    isJoined: (name: string) => joined.has(name),
    // hub.set's epoch: a greater one starts over (every origin to activate again, every member to join again).
    setEpoch(e: number) {
      if (e <= epoch()) return
      raw.transaction(() => {
        raw.query('DELETE FROM hub_epoch').run()
        raw.query('INSERT INTO hub_epoch (epoch) VALUES (?)').run(e)
      })()
      joined.clear()
      answers.clear()
    },
    // A member's hub.ask (protocol.ts), answered in one transaction (claimFor): granted (none or free: held by it now),
    // or refused (kind claimed with the holder; kind hub out of the epoch or before its origin is active). A drop: its
    // held claim gone (no row: placed nowhere; its intake frees it again).
    ask(host: string, p: Notifications['hub.ask']): Params<'hub.answer'> {
      const had = answers.get(p.id)
      if (had) return had
      const e = epoch()
      const no = (error: string): Params<'hub.answer'> => ({ id: p.id, epoch: e, error, kind: 'hub' })
      const a = raw.transaction((): Params<'hub.answer'> => {
        if (!e || p.epoch !== e) return no(`the hub's epoch is ${e}, not ${p.epoch}`)
        if (p.op === 'handle') {
          const h = handle(p)
          return h
            ? { id: p.id, epoch: e, handle: h }
            : { id: p.id, epoch: e, error: `@${p.key} is taken in ${p.origin}`, kind: 'refused' }
        }
        if (p.op === 'drop') {
          // only host's own held claim (no item made): one moving or another's stays as it is
          const c = claimOf(p.origin, p.key)
          if (c?.state === 'held' && c.host === host)
            raw.query('DELETE FROM hub_claims WHERE origin = ? AND key = ?').run(p.origin, p.key)
          return { id: p.id, epoch: e }
        }
        if (!active().has(p.origin)) return no(`${p.origin} is not active in epoch ${e} yet`)
        const c = claimOf(p.origin, p.key),
          f = c && claimed(c, host)
        if (f) return { id: p.id, epoch: e, error: f.message, kind: 'claimed', host: f.host }
        // none or free: held by host now; moving to host and not the hub's own enqueue (its rid): the target's own
        // put takes it, so the hub's enqueue refused there frees nothing
        if (!c || c.state === 'free' || (c.state === 'moving' && p.rid !== c.rid_enqueue))
          put({ origin: p.origin, key: p.key, state: 'held', host })
        return { id: p.id, epoch: e }
      })()
      answers.set(p.id, a)
      queueMicrotask(changed)
      return a
    },
    handle, // the hub's own chats' (hub.ts), in process
    // A relayed chat's coming or going (hub-feed.ts): its handle held a week past its gone.
    chatNote: (origin: string, chat: string, gone: boolean) =>
      void raw
        .query('UPDATE hub_handles SET gone = ? WHERE origin = ? AND chat = ?')
        .run(gone ? Date.now() : null, origin, chat),
    enqueue: (p: Params<'hub.enqueue'>): Promise<HubClaim> =>
      one(async () => {
        const key = p.key.toUpperCase()
        decided(p.origin)
        const had = claimOf(p.origin, key)
        if (had && had.state !== 'free') throw claimed(had, '')!
        if (p.host) {
          const f = fit(fresh(p.host), p.origin, Date.now())
          if ('why' in f) throw new Error(f.why)
        }
        await placeOne(p.origin, key, p.host ?? null, roomList(), Date.now())
        changed()
        return view(claimOf(p.origin, key)!)
      }),
    // A held key, not started (the source refuses a started one), both members on line: releasing, then moving.
    move: (p: Params<'hub.move'>): Promise<HubClaim> =>
      one(async () => {
        const key = p.key.toUpperCase()
        decided(p.origin)
        const c = claimOf(p.origin, key)
        if (c?.state !== 'held') throw new Error(`${key} is ${c ? c.state : 'held by no member'}`)
        if (c.host === p.to) throw new Error(`${key} is on ${p.to} already`)
        fresh(c.host)
        const f = fit(fresh(p.to), p.origin, Date.now())
        if ('why' in f) throw new Error(f.why)
        const r = put({
          origin: p.origin,
          key,
          state: 'releasing',
          from_host: c.host,
          to_host: p.to,
          rid_release: crypto.randomUUID(),
          rid_enqueue: crypto.randomUUID(),
        })
        await advance(r).finally(changed)
        return view(claimOf(p.origin, key)!)
      }),
    resolve: (p: Params<'hub.resolve'>): Promise<HubClaim> =>
      one(async () => {
        const key = p.key.toUpperCase(),
          c = claimOf(p.origin, key)
        if (c?.state !== 'conflict') throw new Error(`${key} is no conflict`)
        if (!view(c).hosts.includes(p.host)) throw new Error(`${key} is not on ${p.host}'s line`)
        held(c, p.host)
        changed()
        return view(claimOf(p.origin, key)!)
      }),
    lines: linesNow,
  }
}
