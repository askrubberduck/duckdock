// Where a hub puts a ticket of an origin (hostd/hub/line.ts): a pure choice over its members' rooms (protocol.ts FactoryRoom).
import { HANDLE, handleFor, heldHandles } from '../lib/ducks.ts'
import { Duration } from '../lib/time.ts'
import type { FactoryRoom, HubClaim, Notifications, RoomProject, SessionId } from '../protocol.ts'

const FRESH_MS = Duration.Minute // a room older than this is a member off line

// A member's room as the hub holds it: connected, at: when its report came; mine: it joined this hub in its epoch.
export type Room = FactoryRoom & { host: string; connected: boolean; at: number; mine: boolean }

export const online = (r: Room, now: number) => r.connected && now - r.at <= FRESH_MS
// A member that never reported: its projects unknown, so it may have any origin's key.
export const unknownRoom = (host: string): Room => ({
  host,
  connected: false,
  at: 0,
  mine: false,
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
  if (!r.mine)
    return { why: `${r.host} has not joined this hub's epoch (${r.hub ? `${r.hub.name}, ${r.hub.epoch}` : 'no hub'})` }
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

// Whether origin can be active in the hub's epoch now: every member that may have its keys joined in it (its last room
// is the epoch's), one that never reported may have any origin's; one off line holds back only its own origins. The
// first member that holds it back, else null.
export const holdsBack = (rooms: Room[], origin: string) =>
  rooms.find((r) => r.at === 0 || (!r.mine && r.projects.some((p) => p.origin === origin)))?.host ?? null

// The member to place key on: none while origin is not active in the hub's epoch, or the key is on any member's line;
// else, among the members with a fresh room (fit), the most free places, then the fewest queued, then the name.
export function place(
  rooms: Room[],
  origin: string,
  key: string,
  now: number,
  active: ReadonlySet<string>,
): { host: string } | { why: string } {
  if (!active.has(origin)) return { why: `${origin} is not active in this epoch yet` }
  const on = holders(rooms, origin, key)
  if (on.length) return { why: `on ${on.join(', ')}'s line` }
  const fits = rooms.flatMap((r) => ((f) => ('p' in f ? [{ r, ...f }] : []))(fit(r, origin, now)))
  fits.sort((a, b) => b.free - a.free || a.r.queued - b.r.queued || a.r.host.localeCompare(b.r.host))
  return fits[0] ? { host: fits[0].r.host } : { why: 'no member has a free place for it' }
}

// A claim ask of host on a key (hub.ask), by the key's claim in the epoch (none: free): granted, or refused with the
// holder(s). held: its host's alone; releasing: no one's till its source answers; moving: its target's alone;
// conflict: no one's till hub.resolve.
export function claimFor(c: Pick<HubClaim, 'state' | 'host' | 'hosts' | 'from' | 'to'> | null, host: string) {
  if (!c || c.state === 'free') return { grant: true as const }
  const holder =
    c.state === 'held' ? c.host! : c.state === 'releasing' ? c.from! : c.state === 'moving' ? c.to! : c.hosts.join(', ')
  return (c.state === 'held' || c.state === 'moving') && holder === host ? { grant: true as const } : { holder }
}

// A chat's handle in an origin as the hub keeps them (hub.ask handle, DD-237), by the hosts' rule (lib/ducks.ts): held are
// the other chats' handles and aliases, a week past their gone. Its key if free, else the next of its breed; a rename's
// (fixed) refused instead.
export type HandleRow = { chat: SessionId; handle: string; aliases: string[]; gone: number | null }
export function handleOf(
  rows: readonly HandleRow[],
  q: Pick<Extract<Notifications['hub.ask'], { op: 'handle' }>, 'chat' | 'key' | 'ws' | 'fixed'>,
  now: number,
): string | null {
  const held = heldHandles(
    rows
      .filter((r) => r.chat !== q.chat)
      .map((r) => ({ handle: r.handle, aliases: r.aliases, archivedAt: r.gone ?? undefined, workspace: {} })),
    now,
  )
  if (HANDLE.test(q.key) && q.key !== 'human' && !held.has(q.key)) return q.key
  return q.fixed ? null : handleFor(q.ws, held)
}
