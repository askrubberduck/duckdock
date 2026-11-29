// What serve (main.ts) and serve --remote (remote.ts) answer alike. Each side runs its own checks (remote.ts's
// REMOTE_DENIED_OPS, REMOTE_DENIED; main.ts's labs) before calling in here.
import type { ServerWebSocket } from 'bun'

import { createClient } from '../client/conn.ts'
import { findBrowsers } from '../client/hostlogin.ts'
import { validOps } from '../client/journal.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import {
  BROWSER_IDS,
  BROWSER_PROFILES,
  DOCK,
  hostNames,
  type Links,
  OPEN_LINKS,
  readHostBrowser,
  readLabs,
  readLoadout,
  readDock,
  readOff,
  readOpenGitLinks,
  readOpenLinks,
  readTrackers,
  TRACKERS,
  watchLoadout,
  writeTrackers,
} from '../client/prefs.ts'
import { busy, type Snapshot, type State } from '../client/state.ts'
import type { Client, ClientUpdate } from '../client/types.ts'
import { VERSION } from '../protocol.ts'
import { createTickets, type TicketAct, ticketAct, type Tickets, trackersView } from '../tickets.ts'
import type { FromServe, ToServe } from './wire.ts'

// The client and tickets (mock under DUCKDOCK_MOCK); trackers.json or dock.json edited by anyone (another client, by
// hand): the hosts follow, the tickets are fetched again.
export function backend(log?: (s: string) => void) {
  const dock = () => readDock(undefined, false, console.error)
  const client = process.env.DUCKDOCK_MOCK
    ? createMockClient(dock)
    : createClient(hostNames(), { read: () => readTrackers(undefined, false, console.error) }, log, undefined, dock)
  const tickets = process.env.DUCKDOCK_MOCK
    ? mockTickets()
    : createTickets(() => readTrackers(undefined, false, console.error))
  watchLoadout(() => (tickets.clear(), client.trackersChanged?.()), TRACKERS)
  watchLoadout(() => void client.dockChanged?.(), DOCK)
  watchLoadout(() => void client.dockChanged?.()) // prefs.json: the Labs (settings.labs) go with it
  return { client, tickets }
}

// A frame to one socket. Bun drops a send past backpressureLimit (0; -1 is queued and still delivered): the page
// would keep what that frame changed stale for good, so the socket is cut and its reconnect gets a snapshot.
// BACKPRESSURE: a page's queue before that. Over Bun's 16 MB: a connect's state snapshot alone is up to ~100 MB, and
// the frames after it would be cut, its reconnect sending it again. ponytail: a page that stops reading holds up to
// this much; a state snapshot in chunks if memory ever matters. A queue past it already as a page connects (a snapshot
// over 256 MB) would loop: cut, reconnect, the same queue. DUCKDOCK_TEST_BACKPRESSURE: tests' smaller one.
export const BACKPRESSURE = Number(process.env.DUCKDOCK_TEST_BACKPRESSURE) || 256 << 20
export function sendFrame(ws: Pick<ServerWebSocket<unknown>, 'readyState' | 'send' | 'terminate'>, s: string) {
  if (ws.readyState === 1 && ws.send(s) === 0) ws.terminate()
}

// A hosts update as its frame: the row it names, else the host, else all hosts.
export function hostsFrame(client: Client, u: Extract<ClientUpdate, { type: 'hosts' }>, seq: number): FromServe {
  if (u.host && u.change) return { type: 'row', seq, host: u.host, change: u.change }
  const host = u.host && client.hosts().find((h) => h.name === u.host)
  return host ? { type: 'host', seq, host } : { type: 'hosts', seq, hosts: client.hosts() }
}

export const known = (client: Client, host: string) => {
  if (!client.hosts().some((h) => h.name === host)) throw new Error(`unknown host ${host}`)
}

// The browsers installed here, for Settings › General to pick from: looked for again on each one.
export function loadoutMsg() {
  const { browser: hostBrowser, profile: browserProfile } = readHostBrowser()
  return {
    type: 'loadout',
    loadout: readLoadout(),
    openLinks: readOpenLinks(),
    openGitLinks: readOpenGitLinks(),
    hostBrowser,
    browserProfile,
    labs: readLabs(),
    off: readOff(),
    browsers: findBrowsers().map(({ id, name }) => ({ id, name })),
    version: VERSION,
  } satisfies FromServe
}

export function checkLinks(m: Links) {
  if (m.openLinks !== undefined && !OPEN_LINKS.includes(m.openLinks)) throw new Error('invalid openLinks')
  if (m.openGitLinks !== undefined && !OPEN_LINKS.includes(m.openGitLinks)) throw new Error('invalid openGitLinks')
  if (m.browserProfile !== undefined && !BROWSER_PROFILES.includes(m.browserProfile))
    throw new Error('invalid browserProfile')
  if (m.hostBrowser !== undefined && !BROWSER_IDS.includes(m.hostBrowser)) throw new Error('invalid hostBrowser')
}

// trackers.set's tail, once the patch is applied.
export function saveTrackers(c: ReturnType<typeof readTrackers>, client: Client, tickets: Tickets) {
  writeTrackers(c)
  tickets.clear()
  void client.trackersChanged?.()
  return trackersView(c)
}

export function ticketOp(
  tickets: Tickets,
  m: Extract<ToServe, { op: 'tickets.list' | 'ticket.view' | TicketAct['op'] }>,
): Promise<unknown> {
  if (m.op === 'tickets.list') return tickets.list(m.origin, m.q, m.refresh)
  if (m.op === 'ticket.view') {
    if (typeof m.key !== 'string') throw new Error('key must be a string')
    return tickets.view(m.key, m.origin, m.refresh)
  }
  return ticketAct(tickets, m)
}

// stateTo: the socket's delta of the snapshot.
export async function applyState(
  store: State,
  m: Extract<ToServe, { op: 'state.apply' }>,
  stateTo: (s: Snapshot) => void,
) {
  if (!validOps(m.by, m.ops) || !Number.isSafeInteger(m.from) || m.from < 1) throw new Error('invalid state ops')
  const revs: Record<string, number> = {}
  let hi: number
  try {
    hi = store.apply({ client: m.by, from: m.from, ops: m.ops }, revs)
  } catch (e) {
    if (busy(e)) return { busy: true }
    throw e
  }
  // The commit's changes before its reply, BUSY tried again for 2 s; past that the watch sends them.
  for (const end = Date.now() + 2000; ; await Bun.sleep(20)) {
    try {
      stateTo(store.snapshot())
      return { hi, revs }
    } catch (e) {
      if (!busy(e) || Date.now() > end) return { hi, revs }
    }
  }
}
