// A hub's placing of factory tickets on its members (protocol.ts hub.enqueue): each tick it joins the members on line,
// reads their rooms and their intake, and places each ticket of an origin on one member (hub-policy.ts place). The
// lines stay on the members; the hub only decides where a ticket goes. A claim is written placing before its
// factory.enqueue, with its rid, and sent again with that rid till answered (a restart too): the member runs it once.
import type { Database } from 'bun:sqlite'

import {
  isKind,
  type FactoryRoom,
  type HubClaim,
  type HubClaimState,
  type HubLines,
  type Method,
  type Params,
  type Result,
} from '../protocol.ts'
import { holders, fit, online, place, unknownRoom, type Room } from './hub-policy.ts'
import { table } from './schema.ts'

export type HubCall = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>
export type HubDeps = {
  raw: Database
  self: () => string // the hub's name, as its members keep it (hub.join)
  call: HubCall
  members: () => { name: string; connected: boolean }[]
  log: (s: string) => void
  lines?: (l: HubLines) => void // hub.lines changed
}
// src: a released claim's source while its factory.release is unanswered ('' once it is off there).
type ClaimRow = {
  origin: string
  key: string
  host: string
  state: HubClaimState
  rid: string
  at: number
  src: string
}

export function createHubLine({ raw, self, call, members, log, lines }: HubDeps) {
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS hub_claims (
      origin TEXT NOT NULL,
      key TEXT NOT NULL,
      host TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL,
      rid TEXT NOT NULL DEFAULT '',
      at INTEGER NOT NULL,
      src TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (origin, key)
    )
  `,
  )
  // Each member's last room, kept over a restart: a member off line since still holds what it had (place waits for it).
  table(raw, 'CREATE TABLE IF NOT EXISTS hub_rooms (host TEXT PRIMARY KEY, json TEXT NOT NULL)')
  // hub.set's members not joined yet, each with its one-time take: its next join takes it (hubJoin), after a restart too.
  table(raw, 'CREATE TABLE IF NOT EXISTS hub_takes (host TEXT PRIMARY KEY, take TEXT NOT NULL)')
  const takeOf = (host: string) =>
    raw.query<{ take: string }, [string]>('SELECT take FROM hub_takes WHERE host = ?').get(host)?.take
  const taken = (host: string) => raw.query('DELETE FROM hub_takes WHERE host = ?').run(host)
  const claims = () => raw.query<ClaimRow, []>('SELECT * FROM hub_claims ORDER BY at').all()
  const claimOf = (origin: string, key: string) =>
    raw.query<ClaimRow, [string, string]>('SELECT * FROM hub_claims WHERE origin = ? AND key = ?').get(origin, key)
  const put = (c: Omit<ClaimRow, 'at' | 'src'> & { src?: string }) =>
    raw
      .query('INSERT OR REPLACE INTO hub_claims (origin, key, host, state, rid, at, src) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(c.origin, c.key, c.host, c.state, c.rid, Date.now(), c.src ?? '')

  const rooms = new Map<string, Room>(
      raw
        .query<{ host: string; json: string }, []>('SELECT * FROM hub_rooms')
        .all()
        .map((x) => [x.host, JSON.parse(x.json) as Room]),
    ),
    joined = new Set<string>(),
    why = new Map<string, string>() // a pending claim's wait, by origin\nkey
  const setRoom = (r: Room) => (
    rooms.set(r.host, r),
    raw.query('INSERT OR REPLACE INTO hub_rooms VALUES (?, ?)').run(r.host, JSON.stringify(r))
  )
  // Every member's room; one that never reported: unknown (at 0), which place waits for. mine: it joined this hub
  // (a member another hub took is no candidate; its keys still count).
  const roomList = (): Room[] =>
    members().map((m) => {
      const r = rooms.get(m.name) ?? unknownRoom(m.name)
      return { ...r, connected: m.connected, mine: r.at === 0 || r.hub === self() }
    })
  const view = (c: ClaimRow): HubClaim => ({
    origin: c.origin,
    key: c.key,
    host: c.host || null,
    state: c.state,
    rid: c.rid || null,
    at: c.at,
    why: c.state === 'pending' || c.state === 'released' ? (why.get(`${c.origin}\n${c.key}`) ?? null) : null,
  })
  const linesNow = (): HubLines => {
    const rs = roomList(),
      now = Date.now(),
      seen = new Map<string, Set<string>>()
    for (const r of rs) for (const p of r.projects) for (const k of p.keys) seen.set(`${p.origin}\n${k}`, new Set())
    return {
      claims: claims().map(view),
      rooms: rs.map((r) => ({ ...r, online: online(r, now) })),
      conflicts: [...seen.keys()].flatMap((ok) => {
        const [origin, key] = ok.split('\n') as [string, string],
          hosts = holders(rs, origin, key)
        return hosts.length > 1 ? [{ origin, key, hosts }] : []
      }),
    }
  }
  let shown = ''
  const changed = () => {
    const l = linesNow(),
      s = JSON.stringify({ ...l, rooms: l.rooms.map(({ at: _, ...r }) => r) })
    if (s !== shown) ((shown = s), lines?.(l))
  }

  // The claim's factory.enqueue on its host, with its rid: placed once answered; refused (the member's own reason, its
  // hub another): pending again, its why that. No answer (the connection down mid-call): placing still, sent again.
  async function send(c: ClaimRow) {
    const r = rooms.get(c.host),
      p = r?.projects.find((x) => x.origin === c.origin)
    if (!p) return
    try {
      await call(c.host, 'factory.enqueue', { project: p.project, key: c.key, hub: self(), rid: c.rid })
      if (claimOf(c.origin, c.key)?.rid === c.rid) put({ ...c, state: 'placed' })
    } catch (e) {
      if (isKind(e, 'disconnected') || claimOf(c.origin, c.key)?.rid !== c.rid) return
      log(`${c.key} on ${c.host}: ${(e as Error).message}`)
      why.set(`${c.origin}\n${c.key}`, `${c.host}: ${(e as Error).message}`)
      put({ ...c, host: '', state: 'pending', rid: '' })
    }
  }
  // A pending (or released) claim placed now: on its host (the human's, a move's) once that one fits, else where
  // place() finds room; never while its key is on any member's line.
  async function placeOne(c: ClaimRow, rs: Room[], now: number) {
    const k = `${c.origin}\n${c.key}`,
      on = holders(rs, c.origin, c.key)
    let host: string | null = null
    if (on.length) why.set(k, `on ${on.join(', ')}'s line`)
    else if (c.host) {
      const r = rs.find((x) => x.host === c.host),
        f = r ? fit(r, c.origin, now) : { why: `${c.host} has reported no room` }
      if ('why' in f) why.set(k, f.why)
      else host = c.host
    } else {
      const to = place(rs, c.origin, c.key, now)
      if ('why' in to) why.set(k, to.why)
      else host = to.host
    }
    if (!host) return
    why.delete(k)
    const placing = { origin: c.origin, key: c.key, host, state: 'placing' as const, rid: crypto.randomUUID() }
    put(placing)
    const r = rs.find((x) => x.host === host)!,
      p = r.projects.find((x) => x.origin === c.origin)!
    p.keys.push(c.key) // this tick's other choices see it
    r.queued++
    p.queued++
    await send({ ...placing, at: Date.now(), src: '' })
  }

  // A released claim's factory.release on its source (idempotent there): off it, src cleared; refused (started
  // meanwhile), the claim back on its source, the refusal thrown; unanswered, kept released with src, sent again.
  async function release(c: ClaimRow, rs: Room[]) {
    const r = rs.find((x) => x.host === c.src),
      p = r?.projects.find((x) => x.origin === c.origin)
    if (!r || !p || !online(r, Date.now())) return void why.set(`${c.origin}\n${c.key}`, `waits for ${c.src}, off line`)
    try {
      await call(c.src, 'factory.release', { project: p.project, key: c.key, to: c.host })
    } catch (e) {
      if (isKind(e, 'disconnected')) return void why.set(`${c.origin}\n${c.key}`, `release on ${c.src} unanswered`)
      put({ ...c, host: c.src, state: 'placed', src: '' })
      throw e
    }
    put({ ...c, src: '' })
    p.keys = p.keys.filter((k) => k !== c.key)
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
            // Only the human's hub.set takes a member from another hub; else one joined to another refuses (kind
            // hub): an old hub, reconnected or restarted after the hub moved, takes nothing back.
            if (!joined.has(m.name))
              await call(m.name, 'hub.join', {
                hub: self(),
                ...((t) => t !== undefined && { take: t })(takeOf(m.name)),
              }).then(
                () => (joined.add(m.name), taken(m.name)),
                (e: unknown) => {
                  if (!isKind(e, 'hub')) throw e
                  taken(m.name) // used already (a join whose reply was lost, then another hub's): stale
                },
              )
            const room: FactoryRoom = await call(m.name, 'factory.room', {})
            setRoom({ ...room, host: m.name, connected: true, at: Date.now(), mine: room.hub === self() })
            for (const p of room.projects)
              if (p.factory && p.intake && !p.halted)
                for (const key of (await call(m.name, 'factory.intake', { project: p.project })).keys)
                  intake.add(`${p.origin}\n${key}`)
          } catch (e) {
            if (!isKind(e, 'disconnected')) log(`${m.name}: ${(e as Error).message}`)
          }
        }),
    )
    for (const ok of intake) {
      const [origin, key] = ok.split('\n') as [string, string]
      if (!claimOf(origin, key)) put({ origin, key, host: '', state: 'pending', rid: '' })
    }
    const rs = roomList(),
      now = Date.now()
    for (const c of claims()) {
      if (c.state === 'placing') {
        if (rs.some((r) => r.host === c.host && online(r, now))) await send(c) // the same rid: run once there
      } else if (c.state === 'released' && c.src) {
        await release(c, rs).catch((e: Error) => log(`${c.key} on ${c.src}: ${e.message}`))
        const now2 = claimOf(c.origin, c.key)
        if (now2?.state === 'released' && !now2.src) await placeOne(now2, rs, now)
      } else if (c.state === 'pending' || c.state === 'released') await placeOne(c, rs, now)
    }
    changed()
  }
  // One mutation at a time (a tick, hub.enqueue, hub.move): each reads the claims and rooms the one before left.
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
  return {
    tick,
    // hub.set's members: each taken at its next join.
    take: (names: string[]) =>
      names.forEach(
        (n) => (
          raw.query('INSERT OR REPLACE INTO hub_takes VALUES (?, ?)').run(n, crypto.randomUUID()),
          joined.delete(n)
        ),
      ),
    enqueue: (p: Params<'hub.enqueue'>): Promise<HubClaim> =>
      one(async () => {
        const key = p.key.toUpperCase(),
          had = claimOf(p.origin, key)
        if (had && had.state !== 'pending') throw new Error(`${key} is ${had.state}${had.host && ` on ${had.host}`}`)
        if (p.host) {
          const f = fit(fresh(p.host), p.origin, Date.now())
          if ('why' in f) throw new Error(f.why)
        }
        put({ origin: p.origin, key, host: p.host ?? '', state: 'pending', rid: '' })
        await placeOne(claimOf(p.origin, key)!, roomList(), Date.now())
        changed()
        return view(claimOf(p.origin, key)!)
      }),
    // Not started (the source refuses a started one), both members on line: released there, then placed on to.
    move: (p: Params<'hub.move'>): Promise<HubClaim> =>
      one(async () => {
        const key = p.key.toUpperCase(),
          from = holders(roomList(), p.origin, key)[0]
        if (!from) throw new Error(`${key} is on no member's line`)
        if (from === p.to) throw new Error(`${key} is on ${p.to} already`)
        fresh(from)
        const f = fit(fresh(p.to), p.origin, Date.now())
        if ('why' in f) throw new Error(f.why)
        put({ origin: p.origin, key, host: p.to, state: 'released', rid: '', src: from })
        const rs = roomList()
        await release(claimOf(p.origin, key)!, rs).finally(changed)
        if (claimOf(p.origin, key)!.src) return view(claimOf(p.origin, key)!) // unanswered: the tick sends it again
        await placeOne(claimOf(p.origin, key)!, rs, Date.now())
        changed()
        return view(claimOf(p.origin, key)!)
      }),
    lines: linesNow,
  }
}
