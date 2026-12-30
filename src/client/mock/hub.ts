// A hub as hostd's (hub.ts, hostd/hub/line.ts): its members the mock's hosts its hub.set names, joined at once in its epoch;
// each hub.enqueue, hub.move and a test's lines read their rooms then (factory.room), activates the origins every member
// that may have joined (hub-policy holdsBack: claims built from the rooms) and places by hub-policy's rules. A member's
// put asks its hub's claim (ask, claimFor). Its tick (every TICK_MS, as hostd's each intake poll): the members' intake
// taken in as free claims, and every free one placed once it can be. A move runs at once (the mock's calls are sync).
import { aliasOf } from '../../lib/sshconfig.ts'
import { HostError, isKind, type HubClaim, type HubLines } from '../../protocol.ts'
import { claimFor, fit, holders, holdsBack, online, place, unknownRoom, type Room } from '../../protocol/hub-policy.ts'
import type { Ctx, Deps, Handlers } from './index.ts'

const TICK_MS = 1000
const KEY = 'ssh-ed25519 AAAAmock duckdock-hub'

export function createHub(cx: Deps, mods: () => Ctx) {
  const members = new Map<string, string[]>(), // by hub host
    claims = new Map<string, HubClaim[]>(),
    epochs = new Map<string, number>(),
    actives = new Map<string, Set<string>>()
  const claimsOf = (hub: string) => claims.get(hub) ?? (claims.set(hub, []), claims.get(hub)!)
  const activeOf = (hub: string) => actives.get(hub) ?? (actives.set(hub, new Set()), actives.get(hub)!)
  const epochOf = (hub: string) => epochs.get(hub) ?? 0
  const claimOf = (hub: string, origin: string, key: string) =>
    claimsOf(hub).find((c) => c.origin === origin && c.key === key)
  const setClaim = (hub: string, c: Pick<HubClaim, 'origin' | 'key' | 'state'> & Partial<HubClaim>) => {
    const was = claimOf(hub, c.origin, c.key),
      n: HubClaim = {
        host: null,
        hosts: [],
        from: null,
        to: null,
        why: null,
        ...c,
        epoch: epochOf(hub),
        at: Date.now(),
      }
    if (was) Object.assign(was, n)
    else claimsOf(hub).push(n)
    return was ?? n
  }
  // As hostd/hub/line.ts and hub.ts: a member joined at its connection, and each read till it takes (a member in a greater
  // epoch refuses, kind hub); its last room kept while it is off line, one never reported unknown. A room per hub and
  // member; hub.set drops the rooms of members it removes, and a dropped member off line gets its hub.leave once it is
  // back (leaving).
  const last = new Map<string, Room>(),
    joined = new Set<string>(),
    leaving = new Map<string, Set<string>>(), // by hub
    removed = new Map<string, Set<string>>() // by hub: hub.drop's; a last one stays in members, as hostd's
  const out = (hub: string, m: string) => !!removed.get(hub)?.has(m)
  const leaves = (hub: string) => {
    for (const m of leaving.get(hub) ?? [])
      if (cx.hosts.some((h) => h.name === m && h.connected)) {
        const gone = removed.get(hub)?.has(m) && { removed: true as const }
        cx.wire(m, 'hub.leave', { hub, epoch: epochOf(hub), key: KEY, ...gone })
        leaving.get(hub)!.delete(m)
      }
  }
  const mine = (hub: string, r: Room) => r.at > 0 && r.hub?.name === hub && r.hub.epoch === epochOf(hub)
  const rooms = (hub: string): Room[] => {
    leaves(hub)
    const rs = (members.get(hub) ?? [])
      .filter((m) => !out(hub, m))
      .map((m) => {
        const k = `${hub}\n${m}`,
          on = !!cx.hosts.find((x) => x.name === m)?.connected // a member no mock host: never connects, as hostd's
        if (!on) joined.delete(k)
        else {
          if (!joined.has(k) && epochOf(hub))
            try {
              cx.wire(m, 'hub.join', { hub, epoch: epochOf(hub), key: KEY })
              joined.add(k)
              mods().relay(hub, m)
            } catch (e) {
              if (!isKind(e, 'hub')) throw e
            }
          const room = cx.wire(m, 'factory.room', {})
          last.set(k, { ...room, host: m, connected: true, at: Date.now(), mine: false })
        }
        const r = last.get(k) ?? unknownRoom(m)
        return { ...r, connected: on, mine: mine(hub, r) }
      })
    // hub-line's activate: every member that may have the origin joined in the epoch
    const act = activeOf(hub)
    if (epochOf(hub))
      for (const origin of new Set(rs.flatMap((r) => r.projects.map((p) => p.origin))))
        if (!act.has(origin) && !holdsBack(rs, origin)) {
          claims.set(
            hub,
            claimsOf(hub).filter((c) => c.origin !== origin),
          )
          for (const key of new Set(
            rs.flatMap((r) => r.projects.flatMap((p) => (p.origin === origin ? p.keys : []))),
          )) {
            const hs = holders(rs, origin, key)
            setClaim(
              hub,
              hs.length === 1
                ? { origin, key, state: 'held', host: hs[0]! }
                : { origin, key, state: 'conflict', hosts: hs },
            )
          }
          act.add(origin)
        }
    return rs
  }
  const fresh = (rs: Room[], host: string) => {
    const r = rs.find((x) => x.host === host)
    if (!r || !online(r, Date.now())) throw new Error(`${host} is off line`)
    return r
  }
  const refusal = (c: HubClaim, host: string) => {
    const f = claimFor(c, host)
    return 'holder' in f ? new HostError('claimed', `${c.key} is claimed by ${f.holder}`, f.holder) : null
  }
  // hub-line's advance, at once: a releasing claim's release on its source, then its enqueue on its target.
  const advance = (hub: string, c: HubClaim, rs: Room[]) => {
    const proj = (host: string) => rs.find((r) => r.host === host)?.projects.find((p) => p.origin === c.origin)
    if (c.state === 'releasing') {
      try {
        cx.wire(c.from!, 'factory.release', {
          project: proj(c.from!)!.project,
          key: c.key,
          to: c.to!,
          hub,
          epoch: epochOf(hub),
        })
      } catch (e) {
        setClaim(hub, { origin: c.origin, key: c.key, state: 'held', host: c.from })
        throw e
      }
      const p = proj(c.from!)!
      cx.emit({ type: 'factory', host: c.from!, project: p.project }) // as hostd's push: its readers re-read
      p.keys = p.keys.filter((k) => k !== c.key)
      c.state = 'moving'
    }
    const p = proj(c.to!)!
    try {
      cx.wire(c.to!, 'factory.enqueue', { project: p.project, key: c.key, hub, epoch: epochOf(hub) })
      cx.emit({ type: 'factory', host: c.to!, project: p.project })
      p.keys.push(c.key) // the tick's other choices see it
      return setClaim(hub, { origin: c.origin, key: c.key, state: 'held', host: c.to })
    } catch (e) {
      return setClaim(hub, { origin: c.origin, key: c.key, state: 'free', why: `${c.to}: ${(e as Error).message}` })
    }
  }
  // A free key placed on host (fit checked), or where place() finds room: moving there; else free with why.
  const placeOn = (hub: string, origin: string, key: string, host: string | null, rs: Room[]) => {
    const now = Date.now(),
      act = activeOf(hub)
    const to = host
      ? ((r) =>
          ((f) => ('why' in f ? f : { host }))(
            !act.has(origin)
              ? { why: `${origin} is not active in this epoch yet` }
              : r
                ? fit(r, origin, now)
                : { why: `${host} has reported no room` },
          ))(rs.find((x) => x.host === host))
      : place(rs, origin, key, now, act)
    if ('why' in to) return setClaim(hub, { origin, key, state: 'free', why: to.why })
    return advance(hub, setClaim(hub, { origin, key, state: 'moving', to: to.host }), rs)
  }
  const tick = (hub: string) => {
    const rs = rooms(hub)
    for (const r of rs)
      if (online(r, Date.now()) && r.mine)
        for (const p of r.projects)
          if (p.factory && p.intake && !p.halted && activeOf(hub).has(p.origin))
            for (const key of cx.wire(r.host, 'factory.intake', { project: p.project }).keys)
              if (!claimOf(hub, p.origin, key)) setClaim(hub, { origin: p.origin, key, state: 'free' })
    for (const c of [...claimsOf(hub)]) if (c.state === 'free') placeOn(hub, c.origin, c.key, null, rs)
  }
  setInterval(() => {
    for (const hub of members.keys()) if (cx.hosts.some((h) => h.name === hub && h.connected)) tick(hub)
  }, TICK_MS)
  // A member's put of a tracker key (mock factory.ts): its hub's claim, as hub-line's ask; refused, thrown. placing:
  // the put of the hub's own enqueue (else a target's own put takes a moving claim: held there).
  const ask = (member: string, epoch: number, hubName: string, origin: string, key: string, placing: boolean) => {
    if (
      !cx.hosts.some((h) => h.name === hubName && h.connected)
      || !members.get(hubName)?.includes(member)
      || out(hubName, member)
    )
      throw new HostError('hub', `this host's hub ${hubName} is not connected: ${key} waits for it`)
    if (!epochOf(hubName) || epoch !== epochOf(hubName))
      throw new HostError('hub', `the hub's epoch is ${epochOf(hubName)}, not ${epoch}`)
    rooms(hubName)
    if (!activeOf(hubName).has(origin)) throw new HostError('hub', `${origin} is not active in epoch ${epoch} yet`)
    const c = claimOf(hubName, origin, key),
      no = c && refusal(c, member)
    if (no) throw no
    if (!c || c.state === 'free' || (c.state === 'moving' && !placing))
      setClaim(hubName, { origin, key, state: 'held', host: member })
  }
  // hub-line's drop: the member's own held claim, gone
  const drop = (member: string, hubName: string, origin: string, key: string) => {
    const c = claimOf(hubName, origin, key)
    if (c?.state === 'held' && c.host === member)
      claims.set(
        hubName,
        claimsOf(hubName).filter((x) => x !== c),
      )
  }
  const decided = (hub: string, origin: string) => {
    if (!activeOf(hub).has(origin)) throw new HostError('hub', `${origin} is not active in epoch ${epochOf(hub)} yet`)
  }
  const api = {
    'hub.set': (hub, p) => {
      const names = p.members.map((m) => aliasOf(m.block))
      const twice = names.find((n, i) => names.indexOf(n) !== i)
      if (twice) throw new Error(`member ${twice} appears twice`)
      if (p.epoch > epochOf(hub)) {
        epochs.set(hub, p.epoch)
        actives.delete(hub)
        for (const k of [...joined]) if (k.startsWith(`${hub}\n`)) joined.delete(k)
      }
      // hostd's: each dropped one leaves now, on line, else once it is back
      const out = leaving.get(hub) ?? (leaving.set(hub, new Set()), leaving.get(hub)!)
      for (const m of names) (out.delete(m), removed.get(hub)?.delete(m))
      for (const m of members.get(hub) ?? [])
        if (!names.includes(m)) (out.add(m), last.delete(`${hub}\n${m}`), joined.delete(`${hub}\n${m}`))
      members.set(hub, names)
      rooms(hub)
      return { key: names.length ? KEY : '' }
    },
    'hub.drop': (hub, p) => {
      const ms = members.get(hub) ?? []
      if (!ms.includes(p.host) || out(hub, p.host)) return {}
      ;(leaving.get(hub) ?? leaving.set(hub, new Set()).get(hub)!).add(p.host)
      ;(removed.get(hub) ?? removed.set(hub, new Set()).get(hub)!).add(p.host)
      const rest = ms.filter((m) => !out(hub, m))
      if (rest.length) members.set(hub, rest)
      last.delete(`${hub}\n${p.host}`)
      joined.delete(`${hub}\n${p.host}`)
      // hub-line's letGo
      for (const c of claimsOf(hub)) {
        const hs = c.hosts.filter((h) => h !== p.host)
        if (c.state === 'conflict')
          setClaim(hub, { ...c, ...(hs.length === 1 ? { state: 'held', host: hs[0]!, hosts: [] } : { hosts: hs }) })
        else if (c.state === 'held' && c.host === p.host) setClaim(hub, { origin: c.origin, key: c.key, state: 'free' })
      }
      leaves(hub)
      return {}
    },
    'hub.enqueue': (hub, p) => {
      const key = p.key.toUpperCase(),
        rs = rooms(hub)
      decided(hub, p.origin)
      const had = claimOf(hub, p.origin, key)
      if (had && had.state !== 'free') throw refusal(had, '')!
      if (p.host) {
        const f = fit(fresh(rs, p.host), p.origin, Date.now())
        if ('why' in f) throw new Error(f.why)
      }
      return { ...placeOn(hub, p.origin, key, p.host ?? null, rs) }
    },
    'hub.move': (hub, p) => {
      const key = p.key.toUpperCase(),
        rs = rooms(hub)
      decided(hub, p.origin)
      const c = claimOf(hub, p.origin, key)
      if (c?.state !== 'held') throw new Error(`${key} is ${c ? c.state : 'held by no member'}`)
      if (c.host === p.to) throw new Error(`${key} is on ${p.to} already`)
      fresh(rs, c.host!)
      const f = fit(fresh(rs, p.to), p.origin, Date.now())
      if ('why' in f) throw new Error(f.why)
      return {
        ...advance(hub, setClaim(hub, { origin: p.origin, key, state: 'releasing', from: c.host, to: p.to }), rs),
      }
    },
    'hub.resolve': (hub, p) => {
      const c = claimOf(hub, p.origin, p.key.toUpperCase())
      if (c?.state !== 'conflict') throw new Error(`${p.key} is no conflict`)
      if (!c.hosts.includes(p.host)) throw new Error(`${p.key} is not on ${p.host}'s line`)
      return { ...setClaim(hub, { origin: c.origin, key: c.key, state: 'held', host: p.host }) }
    },
  } satisfies Partial<Handlers>
  // What the hub sees (as hub-line's linesNow), for a test: its rooms read again first.
  const lines = (hub: string): HubLines => {
    const rs = rooms(hub),
      now = Date.now(),
      cs = claimsOf(hub).map((c) => ({ ...c }))
    return {
      epoch: epochOf(hub),
      active: [...activeOf(hub)].toSorted(),
      claims: cs,
      rooms: rs.map((r) => ({ ...r, online: online(r, now) })),
      conflicts: cs
        .filter((c) => c.state === 'conflict')
        .map((c) => ({ origin: c.origin, key: c.key, hosts: c.hosts })),
    }
  }
  const hubMembers = (hub: string) => members.get(hub) ?? []
  const joinedTo = (hub: string) =>
    hubMembers(hub).filter((m) => joined.has(`${hub}\n${m}`) && cx.hosts.find((h) => h.name === m)?.connected)
  return { api, tick, ask, drop, hubMembers, joinedTo, lines }
}
