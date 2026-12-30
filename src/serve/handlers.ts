// What serve (main.ts) and serve --remote (remote/remote.ts) answer alike. Each side runs its own checks (remote/remote.ts's
// REMOTE_DENIED_OPS, REMOTE_DENIED) before calling in here.
import type { ServerWebSocket } from 'bun'

import { findBrowsers } from '../client/hosts/browser.ts'
import { createClient } from '../client/hosts/conn.ts'
import { validBatch } from '../client/journal.ts'
import { createMockClient, mockTickets } from '../client/mock.ts'
import { copyChat, moveChat, moveWorkspace } from '../client/move.ts'
import {
  DOCK,
  dockToSend,
  hostNames,
  prefsNow,
  readTrackers,
  trackersKnown,
  TRACKERS,
  watchLoadout,
  writeTrackers,
} from '../client/prefs.ts'
import { busy, type Snapshot, type State } from '../client/state.ts'
import type { Client, ClientUpdate, Screen, ScreenOpts, TerminalOpts } from '../client/types.ts'
import { SCREEN_FRAME, screenFrame, screenFrames, VERSION } from '../protocol.ts'
import { type TicketAct } from '../schema/params/params.ts'
import { toServe } from '../schema/serve.ts'
import { isObj, parse } from '../schema/settings.ts'
import { ticketAct } from '../trackers/acts.ts'
import { patchTrackers, trackersView } from '../trackers/config.ts'
import { createTickets, type Tickets } from '../trackers/tickets.ts'
import { localeOf } from './env.ts'
import { type FromServe, ptyFrame, type ToServe } from './wire.ts'

// The client and tickets (mock under DUCKDOCK_MOCK); trackers.json or dock.json edited by anyone (another client, by
// hand): the hosts follow, the tickets are fetched again.
export function backend(log?: (s: string) => void) {
  const dock = () => dockToSend(console.error)
  const client = process.env.DUCKDOCK_MOCK
    ? createMockClient(dock, true)
    : createClient(
        hostNames(),
        { read: () => readTrackers(undefined, false, console.error), known: trackersKnown, warn: console.error },
        log,
        undefined,
        dock,
      )
  const tickets = process.env.DUCKDOCK_MOCK
    ? mockTickets()
    : createTickets(
        () => readTrackers(undefined, false, console.error),
        undefined,
        (host, p) => client.call(host, 'issues.api', p),
      )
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
// Text from COMPRESS_MIN on is compressed where the socket agreed to it (serve --remote's): a chat's page to about 40%.
const COMPRESS_MIN = 1024
export function sendFrame(
  ws: Pick<ServerWebSocket<unknown>, 'readyState' | 'send' | 'terminate'>,
  s: string | Uint8Array,
) {
  if (ws.readyState === 1 && ws.send(s, typeof s === 'string' && s.length >= COMPRESS_MIN) === 0) ws.terminate()
}

export const sendMsg = (ws: Parameters<typeof sendFrame>[0], m: FromServe) => sendFrame(ws, JSON.stringify(m))
export function sendAll(socks: Iterable<Parameters<typeof sendFrame>[0]>, m: FromServe) {
  const s = JSON.stringify(m)
  for (const ws of socks) sendFrame(ws, s)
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

// A workspace's screen for a page: its stream as frames to that page, one a message. lossy: the page's way may lose a
// delta (wire.ts ptyFrame). screens: the page's open ones; still: whether the page may have it, asked once it is open.
export async function pageScreen(
  client: Pick<Client, 'screen'>,
  ws: ServerWebSocket<unknown>,
  id: number,
  { host, params }: Pick<ScreenOpts, 'host' | 'params'>,
  o: { screens: Map<number, Screen>; lossy?: boolean; still: () => boolean },
) {
  const read = screenFrames()
  const screen = await client.screen!({
    host,
    params,
    data: (b) => {
      for (const f of read(b)) sendFrame(ws, ptyFrame(id, screenFrame(f), o.lossy && f.kind === SCREEN_FRAME.delta))
    },
    exit: () => void (o.screens.delete(id) && sendMsg(ws, { type: 'screen.exit', screen: id })),
  })
  o.screens.set(id, screen)
  if (!o.still()) screen.close()
  return { screen: id }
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
  return {
    type: 'loadout',
    ...prefsNow(),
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
function saveTrackers(c: ReturnType<typeof readTrackers>, client: Client, tickets: Tickets) {
  writeTrackers(c)
  tickets.clear()
  void client.trackersChanged?.()
  return trackersView(c)
}

function ticketOp(
  tickets: Tickets,
  m: Extract<ToServe, { op: 'tickets.list' | 'ticket.view' | TicketAct['op'] }>,
): Promise<unknown> {
  if (m.op === 'tickets.list') return tickets.list(m.origin, m.q, m.refresh)
  if (m.op === 'ticket.view') return tickets.view(m.key, m.origin, m.refresh, m.tracker)
  return ticketAct(tickets, m)
}

// stateTo: the socket's delta of the snapshot.
async function applyState(store: State, m: Extract<ToServe, { op: 'state.apply' }>, stateTo: (s: Snapshot) => void) {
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

// The ops serve and serve --remote answer alike: each side checks its own first (remote/remote.ts's denials), then calls sharedOp.
const SHARED_OPS = [
  'host.reconnect',
  'workspace.move',
  'chat.move',
  'chat.copy',
  'trackers.get',
  'trackers.set',
  'trackers.test',
  'tickets.list',
  'ticket.view',
  'ticket.statuses',
  'ticket.comment',
  'ticket.move',
  'ticket.create',
  'ticket.edit',
  'ticket.link',
  'state.apply',
] as const satisfies readonly ToServe['op'][]
type SharedOp = (typeof SHARED_OPS)[number]
const shared: ReadonlySet<string> = new Set(SHARED_OPS)
export const isShared = (m: Extract<ToServe, { id: number }>): m is Extract<ToServe, { op: SharedOp }> =>
  shared.has(m.op)

// stateTo: the socket's delta of the snapshot; log: a progress line to the socket.
export function sharedOp(
  { client, tickets, store }: { client: Client; tickets: Tickets; store: State },
  m: Extract<ToServe, { op: SharedOp }>,
  log: (text: string) => void,
  stateTo: (s: Snapshot) => void,
): Promise<unknown> | unknown {
  switch (m.op) {
    case 'host.reconnect':
      known(client, m.alias)
      return client.addHost(m.alias).then(() => ({}))
    case 'workspace.move':
      known(client, m.from)
      known(client, m.to)
      return moveWorkspace(
        (h, method, p) => client.call(h, method, p),
        m.from,
        m.to,
        { workspace: m.workspace, project: m.project, task: m.task, chats: m.chats, onDiverged: m.onDiverged },
        log,
      )
    case 'chat.move':
      known(client, m.from)
      known(client, m.to)
      return moveChat(
        (h, method, p) => client.call(h, method, p),
        m.from,
        m.to,
        { session: m.session, project: m.project },
        log,
      )
    case 'chat.copy':
      known(client, m.from)
      known(client, m.to)
      return copyChat(
        (h, method, p) => client.call(h, method, p),
        m.from,
        m.to,
        { workspace: m.workspace, session: m.session, seq: m.seq, project: m.project },
        log,
      )
    case 'trackers.get':
      return trackersView(readTrackers(undefined, false, console.error))
    case 'trackers.set':
      return saveTrackers(patchTrackers(readTrackers(undefined, true, console.error), m.patch), client, tickets)
    case 'trackers.test':
      return tickets.test(m.tracker)
    case 'state.apply':
      return applyState(store, m, stateTo)
    default:
      return ticketOp(tickets, m)
  }
}
