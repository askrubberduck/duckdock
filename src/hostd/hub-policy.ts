// Where a hub puts a ticket of an origin (hub-line.ts): a pure choice over its members' rooms (protocol.ts FactoryRoom).
import type { FactoryRoom, RoomProject } from '../protocol.ts'

export const FRESH_MS = 60_000 // a room older than this is a member off line

// A member's room as the hub holds it: connected, at: when its report came; mine: it joined this hub.
export type Room = FactoryRoom & { host: string; connected: boolean; at: number; mine: boolean }

export const online = (r: Room, now: number) => r.connected && now - r.at <= FRESH_MS
// A member that never reported: its projects unknown, so it may have any origin's key.
export const unknownRoom = (host: string): Room => ({
  host,
  connected: false,
  at: 0,
  mine: true,
  hub: null,
  wip: null,
  held: 0,
  queued: 0,
  out: [],
  projects: [],
})

// The member's project of origin it can take a ticket of now, with its free places, else why not.
export function fit(r: Room, origin: string, now: number): { p: RoomProject; free: number } | { why: string } {
  if (!online(r, now)) return { why: `${r.host} is off line` }
  if (!r.mine) return { why: `${r.host} has joined another hub (${r.hub})` }
  const p = r.projects.find((x) => x.origin === origin)
  if (!p || !p.factory) return { why: `${r.host} has no [factory] project of ${origin}` }
  if (p.halted) return { why: `${r.host}'s line is halted` }
  const b = p.builder
  if (!b.account) return { why: `${r.host} has no ${b.agent} account` }
  if (r.out.some((o) => o.agent === b.agent && (o.account === b.account || o.account === 'unknown')))
    return { why: `${r.host}'s ${b.agent} provider is out` }
  const free = Math.min((r.wip ?? Infinity) - r.held - r.queued, p.wip - p.held - p.queued)
  return free > 0 ? { p, free } : { why: `${r.host} has no free place` }
}

// The members whose line has key (in origin's project).
export const holders = (rooms: Room[], origin: string, key: string) =>
  rooms.filter((r) => r.projects.some((p) => p.origin === origin && p.keys.includes(key))).map((r) => r.host)

// The member to place key on: none while the key is on any member's line, or a member with origin's project is off
// line, or a member never reported (it may have it: wait); else the most free places, then the fewest queued, then
// the name.
export function place(rooms: Room[], origin: string, key: string, now: number): { host: string } | { why: string } {
  const on = holders(rooms, origin, key)
  if (on.length) return { why: `on ${on.join(', ')}'s line` }
  const unknown = rooms.find((r) => r.at === 0)
  if (unknown) return { why: `waits for ${unknown.host}'s first report` }
  const off = rooms.find((r) => !online(r, now) && r.projects.some((p) => p.origin === origin))
  if (off) return { why: `waits for ${off.host}, off line` }
  const fits = rooms.flatMap((r) => ((f) => ('p' in f ? [{ r, ...f }] : []))(fit(r, origin, now)))
  fits.sort((a, b) => b.free - a.free || a.r.queued - b.r.queued || a.r.host.localeCompare(b.r.host))
  return fits[0] ? { host: fits[0].r.host } : { why: 'no member has a free place for it' }
}
