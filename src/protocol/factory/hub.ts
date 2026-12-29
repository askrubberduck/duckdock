// A hub's view of its members' lines: a member's room and the claims on tickets. Free of zod and node imports: the app bundles it.
import type { ProjectId } from '../../schema/params/params.ts'
import type { AgentKind } from '../base.ts'

// A member's room (factory.room), as its hub reads it each tick: by git project with an origin (originKey). wip: the
// cap (host: null none); held: the wip places held now (factory.list slots); queued: those waiting for one; keys: the
// line's (not off it, the gate's too); builder: the project's builder agent and its account as resolved (null: no
// working one); out: the host's providers out. hub: the hub this host joined and its epoch (null none).
export interface FactoryRoom {
  hub: { name: string; epoch: number } | null
  wip: number | null
  held: number
  queued: number
  out: { agent: AgentKind; account: string }[]
  projects: RoomProject[]
}
export interface RoomProject {
  project: ProjectId
  origin: string
  factory: boolean
  intake: string | null
  wip: number
  held: number
  queued: number
  halted: boolean
  keys: string[]
  builder: { agent: AgentKind; account: string | null }
}
// A hub's claim on a ticket of an origin in its epoch (hub_claims, hostd/hub/line.ts): held (by host: only it may put the
// key), releasing (hub.move's factory.release sent to from: refused to all), moving (released, its enqueue sent to to:
// granted to to alone), conflict (on hosts' lines at once when the epoch began: refused to all till hub.resolve), free
// (no host; why: what its placing waits for). epoch: the hub's epoch it was decided in.
export type HubClaimState = 'held' | 'releasing' | 'moving' | 'conflict' | 'free'
export interface HubClaim {
  origin: string
  key: string
  host: string | null
  hosts: string[]
  state: HubClaimState
  from: string | null
  to: string | null
  epoch: number
  at: number
  why: string | null
}
// What a hub sees (hostd/hub/line.ts linesNow, the mock's hubLines; off the wire): its epoch, the origins active in it
// (each host that may have one joined it), the claims, the members' rooms (online: on line with a report under 60 s;
// at: its time), and the conflict claims' keys and hosts.
export interface HubLines {
  epoch: number
  active: string[]
  claims: HubClaim[]
  rooms: (FactoryRoom & { host: string; online: boolean; at: number })[]
  conflicts: { origin: string; key: string; hosts: string[] }[]
}
