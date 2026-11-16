// A hub as hostd's (hub.ts, hub-line.ts): its members the mock's hosts its hub.set names, joined at once; each
// hub.enqueue, hub.move and hub.lines reads their rooms then (factory.room) and places by hub-policy's rules. Its tick
// (every TICK_MS, as hostd's each intake poll): the members' intake taken in as pending claims, and every pending or
// released claim placed once it can be.
import { fit, holders, online, place, unknownRoom, type Room } from '../../hostd/hub-policy.ts'
import { isKind, type HubClaim, type HubLines } from '../../protocol.ts'
import { aliasOf } from '../sshconfig.ts'
import type { Deps, Handlers } from './index.ts'

const TICK_MS = 1000

export function createHub(cx: Deps) {
  const members = new Map<string, string[]>(), // by hub host
    claims = new Map<string, HubClaim[]>()
  const claimsOf = (hub: string) => claims.get(hub) ?? (claims.set(hub, []), claims.get(hub)!)
  // As hub-line.ts and hub.ts: a member joined at its connection, and each read till it takes (a member with another
  // hub refuses, kind hub); its last room kept while it is off line, one never reported unknown: the policy waits for
  // either. A room per hub and member; hub.set drops the rooms of members it removes, and a dropped member off line
  // gets its hub.leave once it is back (leaving).
  const last = new Map<string, Room>(),
    joined = new Set<string>(),
    leaving = new Map<string, Set<string>>() // by hub
  const leaves = (hub: string) => {
    for (const m of leaving.get(hub) ?? [])
      if (cx.hosts.some((h) => h.name === m && h.connected))
        (cx.call(m, 'hub.leave', { hub }), leaving.get(hub)!.delete(m))
  }
  const rooms = (hub: string): Room[] => (
    leaves(hub),
    (members.get(hub) ?? []).map((m) => {
      const k = `${hub}\n${m}`,
        on = !!cx.hosts.find((x) => x.name === m)?.connected // a member no mock host: never connects, as hostd's
      if (!on) joined.delete(k)
      else {
        if (!joined.has(k))
          try {
            cx.call(m, 'hub.join', { hub })
            joined.add(k)
          } catch (e) {
            if (!isKind(e, 'hub')) throw e
          }
        const room = cx.call(m, 'factory.room', {})
        last.set(k, { ...room, host: m, connected: true, at: Date.now(), mine: room.hub === hub })
      }
      const r = last.get(k) ?? unknownRoom(m)
      return { ...r, connected: on, mine: r.at === 0 || r.hub === hub }
    })
  )
  const fresh = (rs: Room[], host: string) => {
    const r = rs.find((x) => x.host === host)
    if (!r || !online(r, Date.now())) throw new Error(`${host} is off line`)
    return r
  }
  // A claim placed on host (fit checked), or pending with why; the member's refusal: pending with its reason.
  const placeOn = (hub: string, c: HubClaim, rs: Room[]) => {
    const now = Date.now(),
      on = holders(rs, c.origin, c.key)
    const to = on.length
      ? { why: `on ${on.join(', ')}'s line` }
      : c.host
        ? ((r) =>
            ((f) => ('why' in f ? f : { host: c.host! }))(
              r ? fit(r, c.origin, now) : { why: `${c.host} has reported no room` },
            ))(rs.find((x) => x.host === c.host))
        : place(rs, c.origin, c.key, now)
    if ('why' in to) return Object.assign(c, { why: to.why, at: now })
    const r = rs.find((x) => x.host === to.host)!,
      p = r.projects.find((x) => x.origin === c.origin)!
    try {
      const rid = crypto.randomUUID() // hostd's placing: its claim's rid with its enqueue
      Object.assign(c, { host: to.host, state: 'placing' as const, rid })
      cx.call(to.host, 'factory.enqueue', { project: p.project, key: c.key, hub, rid })
      p.keys.push(c.key) // the tick's other choices see it
      r.queued++
      p.queued++
      return Object.assign(c, { host: to.host, state: 'placed' as const, why: null, at: now })
    } catch (e) {
      return Object.assign(c, {
        host: null,
        state: 'pending' as const,
        rid: null,
        why: `${to.host}: ${(e as Error).message}`,
        at: now,
      })
    }
  }
  const tick = (hub: string) => {
    const rs = rooms(hub),
      cs = claimsOf(hub)
    for (const r of rs)
      if (online(r, Date.now()))
        for (const p of r.projects)
          if (p.factory && p.intake && !p.halted)
            for (const key of cx.call(r.host, 'factory.intake', { project: p.project }).keys)
              if (!cs.some((c) => c.origin === p.origin && c.key === key))
                cs.push({ origin: p.origin, key, host: null, state: 'pending', rid: null, at: Date.now(), why: null })
    for (const c of cs) if (c.state === 'pending' || c.state === 'released') placeOn(hub, c, rs)
  }
  setInterval(() => {
    for (const hub of members.keys()) if (cx.hosts.some((h) => h.name === hub && h.connected)) tick(hub)
  }, TICK_MS)
  const api = {
    'hub.set': (hub, p) => {
      const names = p.members.map((m) => aliasOf(m.block))
      const twice = names.find((n, i) => names.indexOf(n) !== i)
      if (twice) throw new Error(`member ${twice} appears twice`)
      // hostd's: each dropped one leaves now, on line, else once it is back
      const out = leaving.get(hub) ?? (leaving.set(hub, new Set()), leaving.get(hub)!)
      for (const m of names) out.delete(m)
      for (const m of members.get(hub) ?? [])
        if (!names.includes(m)) (out.add(m), last.delete(`${hub}\n${m}`), joined.delete(`${hub}\n${m}`))
      members.set(hub, names)
      rooms(hub)
      return { key: 'ssh-ed25519 AAAAmock duckdock-hub' }
    },
    'hub.enqueue': (hub, p) => {
      const key = p.key.toUpperCase(),
        cs = claimsOf(hub),
        had = cs.find((c) => c.origin === p.origin && c.key === key),
        rs = rooms(hub)
      if (had && had.state !== 'pending') throw new Error(`${key} is ${had.state}${had.host ? ` on ${had.host}` : ''}`)
      if (p.host) {
        const f = fit(fresh(rs, p.host), p.origin, Date.now())
        if ('why' in f) throw new Error(f.why)
      }
      const c: HubClaim = had ?? { origin: p.origin, key, host: null, state: 'pending', rid: null, at: 0, why: null }
      if (!had) cs.push(c)
      c.host = p.host ?? null
      return { ...placeOn(hub, c, rs) }
    },
    'hub.move': (hub, p) => {
      const key = p.key.toUpperCase(),
        rs = rooms(hub),
        from = holders(rs, p.origin, key)[0]
      if (!from) throw new Error(`${key} is on no member's line`)
      if (from === p.to) throw new Error(`${key} is on ${p.to} already`)
      const src = fresh(rs, from),
        f = fit(fresh(rs, p.to), p.origin, Date.now())
      if ('why' in f) throw new Error(f.why)
      cx.call(from, 'factory.release', {
        project: src.projects.find((x) => x.origin === p.origin)!.project,
        key,
        to: p.to,
      })
      for (const x of src.projects) if (x.origin === p.origin) x.keys = x.keys.filter((k) => k !== key)
      const cs = claimsOf(hub),
        c =
          cs.find((x) => x.origin === p.origin && x.key === key)
          ?? (cs.push({ origin: p.origin, key, host: null, state: 'released', rid: null, at: 0, why: null }),
          cs.at(-1)!)
      Object.assign(c, { host: p.to, state: 'released' })
      return { ...placeOn(hub, c, rs) }
    },
    'hub.lines': (hub): HubLines => {
      const rs = rooms(hub),
        now = Date.now(),
        seen = new Set(rs.flatMap((r) => r.projects.flatMap((p) => p.keys.map((k) => `${p.origin}\n${k}`))))
      return {
        claims: claimsOf(hub).map((c) => ({ ...c })),
        rooms: rs.map((r) => ({ ...r, online: online(r, now) })),
        conflicts: [...seen].flatMap((ok) => {
          const [origin, key] = ok.split('\n') as [string, string],
            hosts = holders(rs, origin, key)
          return hosts.length > 1 ? [{ origin, key, hosts }] : []
        }),
      }
    },
  } satisfies Partial<Handlers>
  return { api, tick }
}
