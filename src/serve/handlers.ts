// What serve (main.ts) and serve --remote (remote.ts) answer alike. Each side runs its own checks (remote.ts's
// REMOTE_DENIED_OPS, REMOTE_DENIED) before calling in here.
import type { ServerWebSocket } from 'bun'

import { findBrowsers } from '../client/browser.ts'
import { createClient } from '../client/conn.ts'
import { validBatch } from '../client/journal.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import {
  DOCK,
  dockCopied,
  dockToSend,
  hostNames,
  readHostBrowser,
  readLabs,
  readLoadout,
  readGroupSteps,
  readOff,
  readOpenGitLinks,
  readLang,
  readOpenLinks,
  readTips,
  readTrackers,
  trackersKnown,
  TRACKERS,
  watchLoadout,
  writeTrackers,
} from '../client/prefs.ts'
import { busy, type Snapshot, type State } from '../client/state.ts'
import type { Client, ClientUpdate, TerminalOpts } from '../client/types.ts'
import { VERSION } from '../protocol.ts'
import { toServe } from '../serve-schema.ts'
import { isObj, parse } from '../settings-schema.ts'
import { createTickets, type TicketAct, ticketAct, type Tickets, trackersView } from '../tickets.ts'
import { localeOf } from './env.ts'
import { type FromServe, ptyFrame, type ToServe } from './wire.ts'

// The client and tickets (mock under DUCKDOCK_MOCK); trackers.json or dock.json edited by anyone (another client, by
// hand): the hosts follow, the tickets are fetched again.
export function backend(log?: (s: string) => void) {
  const dock = () => dockToSend(console.error)
  const client = process.env.DUCKDOCK_MOCK
    ? createMockClient(dock)
    : createClient(
        hostNames(),
        { read: () => readTrackers(undefined, false, console.error), known: trackersKnown },
        log,
        undefined,
        dock,
      )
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
const TERM_MAX = BACKPRESSURE / 64 // a page's queue past which its terminals wait (Client.terminal's room)
export function sendFrame(
  ws: Pick<ServerWebSocket<unknown>, 'readyState' | 'send' | 'terminate'>,
  s: string | Uint8Array,
) {
  if (ws.readyState === 1 && ws.send(s) === 0) ws.terminate()
}

// A page's terminal pty: its output and size as frames to that page; end: once, as it exits.
export function pageTerm(
  client: Pick<Client, 'terminal'>,
  ws: ServerWebSocket<unknown>,
  pty: number,
  o: Pick<TerminalOpts, 'host' | 'argv' | 'cols' | 'rows' | 'by'>,
  exit: TerminalOpts['exit'],
) {
  const size = (cols: number, rows: number, by: string) => {
    const m: FromServe = { type: 'pty.size', pty, cols, rows, ...(by && by !== o.by && { by }) }
    sendFrame(ws, JSON.stringify(m))
  }
  return client.terminal!({
    ...o,
    env: localeOf(o.host),
    data: (b) => sendFrame(ws, ptyFrame(pty, b)),
    size,
    exit,
    room: () => ws.getBufferedAmount() <= TERM_MAX,
  })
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
    lang: readLang(),
    tips: readTips(),
    openLinks: readOpenLinks(),
    openGitLinks: readOpenGitLinks(),
    hostBrowser,
    browserProfile,
    labs: readLabs(),
    off: readOff(),
    groupSteps: readGroupSteps(),
    dockCopy: dockCopied(),
    browsers: findBrowsers().map(({ id, name }) => ({ id, name })),
    version: VERSION,
  } satisfies FromServe
}

// A page's frame, parsed once (toServe). null: no JSON object, ignored. One that fails the schema: its id if it has a
// numeric one (that request gets the error), its op and a call's method as sent.
export function readFrame(
  raw: string | Buffer,
): { m: ToServe } | { id: number | undefined; op: string; method: string | undefined; error: unknown } | null {
  let v: unknown
  try {
    v = JSON.parse(String(raw))
  } catch {
    return null
  }
  if (!isObj(v)) return null
  try {
    return { m: parse(toServe, v, '') }
  } catch (error) {
    return {
      id: typeof v.id === 'number' ? v.id : undefined,
      op: String(v.op),
      method: typeof v.method === 'string' ? v.method : undefined,
      error,
    }
  }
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
  if (m.op === 'ticket.view') return tickets.view(m.key, m.origin, m.refresh)
  return ticketAct(tickets, m)
}

// stateTo: the socket's delta of the snapshot.
export async function applyState(
  store: State,
  m: Extract<ToServe, { op: 'state.apply' }>,
  stateTo: (s: Snapshot) => void,
) {
  if (!validBatch(m.by, m.ops)) throw new Error('invalid state ops')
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
