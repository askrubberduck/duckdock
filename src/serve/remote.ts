// `duckdock serve --remote`: the web app for paired devices (a phone) over the tailnet. Started by launchd as the user
// (remote-cli.ts's LaunchAgent: hostd/peer.ts sees the user, not one of its own), listening on 127.0.0.1 only, on
// the prefs' port, fronted by `tailscale serve` (TLS, tailnet members only, Tailscale-User-Login set by it).
// A socket needs both that login, as recorded when the device paired, and the device's token (devices.ts), from the
// one page origin; then it may do all but REMOTE_DENIED_OPS / REMOTE_DENIED. Every socket of a device is served; a revoked
// device's are closed, as is one with no pong for ALIVE.deadMs.
// Intended: a phone is a control panel, as the app (the human, 2026-11-25): it pairs no device, touches nothing of the
// Mac's own, takes no dock client's role, reads no secret value. A terminal only with the device's permission, off until
// the Mac sets it (devices.ts term), and only a known workspace's: its argv is built here, never the device's.
// Trust limits, accepted (docs/remote.md): on this machine Tailscale-User-Login and Origin prove nothing, since any
// local process can reach 127.0.0.1 and send both. A process of this user, an agent included, can write remote.db
// (devices.ts) and act as a paired device: the same limit hostd/peer.ts admits. Another local user can likewise burn
// the one pairing attempt, and GET /pair tells them whether a login is the owner's.
import './env.ts' // first: fixes PATH before anything spawns
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'

import type { ServerWebSocket } from 'bun'

import icon180 from '../../assets/icon-180.png' with { type: 'file' }
import icon192 from '../../assets/icon-192.png' with { type: 'file' }
import icon512 from '../../assets/icon-512.png' with { type: 'file' }
import { pushes, watchAttention } from '../client/attention.ts'
import { delta } from '../client/journal.ts'
import { copyChat, moveWorkspace } from '../client/move.ts'
import { PREFS, readRemote, readTrackers, watchLoadout, writeLinks, writeLoadout } from '../client/prefs.ts'
import { openState, type Snapshot } from '../client/state.ts'
import { lifetime } from '../lifetime.ts'
import { ALIVE, type Method, REMOTE_DENIED, VERSION } from '../protocol.ts'
import { requestOp } from '../serve-schema.ts'
import { patchTrackers, trackersView } from '../tickets.ts'
import { termName, termOf, tmuxAttach, tmuxName, tmuxNew, tmuxVerb } from '../tmux.ts'
import { node, openDevices, proxies, whyNotServed } from './devices.ts'
import {
  applyState,
  BACKPRESSURE,
  backend,
  hostsFrame,
  known,
  loadoutMsg,
  readFrame,
  saveTrackers,
  sendFrame,
  ticketOp,
} from './handlers.ts'
import { chatPush, deliver, needsNow, needsPush, PUSH_HOSTS, pusher, sendPush, SW, vapidKeys } from './push.ts'
import { BUILT, nodeWhy } from './remote-cli.ts'
import { pageTerm, type ServeTerm } from './terms.ts'
import { cliAsync, sock, startNode, stateOf, tailscaledFor } from './tsnode.ts'
import {
  errorFrame,
  type FromServe,
  PROTOCOL,
  ptyFrame,
  Refused,
  refusal,
  REMOTE_DENIED_OPS,
  REMOTE_TERM,
  REVOKED,
  type ToServe,
} from './wire.ts'

const refused = (what: string) => new Refused(what)
// Kit sync's routes on a method the app calls too: kit.pending with a source (a hub move's; the app's fresh start sends
// null), a secret placed or taken off from the vault.
const routed = (method: string, p: unknown) => {
  const from = (p as { from?: unknown } | null)?.from
  return method === 'kit.pending'
    ? from !== null
    : (method === 'secret.set' || method === 'secret.delete') && from === 'vault'
}

// The built web app: the binary's embedded pack (scripts/app-pack.ts), else dist/app on disk (from source).
async function appFiles(): Promise<Map<string, Uint8Array>> {
  const pack = Bun.embeddedFiles.find((f) => /app[^/]*\.pack$/.test((f as Blob & { name: string }).name))
  if (pack) {
    // ponytail: the whole app (~14 MB) is held in memory; stream from the pack if that ever matters.
    const files = JSON.parse(gunzipSync(new Uint8Array(await pack.arrayBuffer())).toString()) as Record<string, string>
    return new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v, 'base64')]))
  }
  const dir = join(import.meta.dir, '../../dist/app')
  try {
    return new Map(
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => {
          const p = join(e.parentPath, e.name)
          return [p.slice(dir.length + 1), readFileSync(p)]
        }),
    )
  } catch {
    return new Map()
  }
}
// The CSP: nothing but this origin, the page's inline scripts by hash (index.html's theme one).
export function csp(origin: string | undefined, html = '') {
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => `'sha256-${new Bun.CryptoHasher('sha256').update(m[1]!).digest('base64')}'`,
  )
  const ws = origin ? ` ${origin.replace(/^https:/, 'wss:')}` : ''
  return (
    `default-src 'self'; script-src 'self'${hashes.map((h) => ` ${h}`).join('')}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; `
    + `connect-src 'self'${ws}; worker-src 'self' blob:; frame-src blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
  )
}
// Installable (DD-50): standalone, its icons served below; iOS reads the apple-touch-icon and the meta index.html gets.
const ICONS: Record<string, string> = { '/icon-180.png': icon180, '/icon-192.png': icon192, '/icon-512.png': icon512 }
const MANIFEST = JSON.stringify({
  id: '/',
  name: 'duckdock',
  short_name: 'duckdock',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#1C1C1E',
  theme_color: '#000000',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
  ],
})
const HEAD =
  '<link rel="manifest" href="/manifest.webmanifest" />\n<link rel="apple-touch-icon" href="/icon-180.png?v=2" />\n<meta name="apple-mobile-web-app-capable" content="yes" />\n<meta name="mobile-web-app-capable" content="yes" />\n<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />\n<meta name="apple-mobile-web-app-title" content="duckdock" />\n'

export async function main() {
  const trace = (s: string) => console.error(`serve --remote: ${new Date().toISOString()} ${s}`)
  const { client, tickets } = backend(trace)
  const life = lifetime() // its timers and subscriptions, stopped as it exits
  // Diagnostic: the chats kept here against hostd's own list every 5 min, logged when they differ (a chat made or removed
  // between the two reads may show once). Remove once the stale-state cause is found.
  life.every(
    5 * 60_000,
    () => {
      for (const h of client.hosts())
        if (h.connected)
          void client.call(h.name, 'session.list', {}).then(
            (list) => {
              const there = new Set(list.map((s) => s.id)),
                here = new Set(h.sessions.map((s) => s.id))
              const gone = [...here].filter((x) => !there.has(x)),
                missing = [...there].filter((x) => !here.has(x))
              if (gone.length || missing.length)
                trace(
                  `${h.name}: chats drifted from hostd: kept but removed ${gone.join(',') || '-'}; not kept ${missing.join(',') || '-'}`,
                )
            },
            (e: Error) => trace(`${h.name}: session.list for the drift check failed: ${e.message}`),
          )
    },
    { unref: true },
  )
  try {
    writeFileSync(BUILT(), VERSION)
  } catch {} // which build runs: setRemote(true) restarts any other (panel.ts follow)
  const devices = openDevices()
  const store = openState()
  const { port } = readRemote()
  const files = await appFiles()
  if (!files.size)
    console.error('serve --remote: the web app is not built (bun run app:build): only the manifest is served')
  const index =
    files.get('index.html') && new TextDecoder().decode(files.get('index.html')).replace('</head>', `${HEAD}</head>`)
  // The node's origin and owner, asked of tailscale until both are known (launchd may start this before tailscale is
  // up), at most every 5 s, then kept. Until then every socket and pairing is refused.
  let me: { origin?: string; login?: string } = {},
    asked = 0
  let headers = {
    'Content-Security-Policy': csp(undefined, index || ''),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  }
  const here = () => {
    if ((me.origin && me.login) || Date.now() - asked < 5000) return me
    const first = !asked
    asked = Date.now()
    me = node()
    if (me.origin) headers = { ...headers, 'Content-Security-Policy': csp(me.origin, index || '') }
    if (first && !(me.origin && me.login))
      console.error(
        'serve --remote: tailscale names no node or owner yet (or set remoteOrigin and remoteLogin): refusing until it does',
      )
    return me
  }
  here()
  const deny = () => new Response('forbidden', { status: 403, headers })

  // silence: ALIVE.deadMs without its pong: closed; each pong restarts it
  type Sock = ServerWebSocket<{
    device: string
    name: string
    term: boolean // as its page was last told
    ptys: Map<number, Pick<ServeTerm, 'input' | 'resize' | 'close'>>
    silence?: Timer
  }>
  const socks = new Set<Sock>()
  const sent = new Map<Sock, Snapshot>() // what that socket's state was built from
  const each = (fn: (ws: Sock) => void) => socks.forEach(fn)
  const send = (ws: Sock, m: FromServe) => sendFrame(ws, JSON.stringify(m))
  const all = (m: FromServe) => {
    const s = JSON.stringify(m)
    each((ws) => sendFrame(ws, s))
  }

  let seq = 0 // the last host-state frame's (wire.ts)
  life.add(client.on((u) => u.type !== 'ptyExit' && all(u.type === 'hosts' ? hostsFrame(client, u, ++seq) : u)))
  const loadout = (ws: Sock) => send(ws, { ...loadoutMsg(), term: ws.data.term })
  life.add(watchLoadout(() => each(loadout)))

  // A device gets the drafts (shared: one started on the Mac is finished on the phone), the seen marks and the shelf;
  // not the lost list (nor state.lost: REMOTE_DENIED_OPS).
  const mine = (s: Snapshot): Snapshot => ({ dbId: s.dbId, seen: s.seen, drafts: s.drafts, shelf: s.shelf, lost: [] })
  const stateTo = (ws: Sock, s: Snapshot) => {
    const was = sent.get(ws),
      now = mine(s)
    sent.set(ws, now)
    const d = was ? delta(was, now) : undefined
    if (!was) send(ws, { type: 'state', state: 1, dbId: s.dbId, snapshot: now })
    else if (d) send(ws, { type: 'state', state: 1, dbId: s.dbId, delta: d })
  }
  const fullState = (ws: Sock) => {
    if (!socks.has(ws)) return
    let s: Snapshot
    try {
      s = store.snapshot()
    } catch {
      return void setTimeout(fullState, 250, ws)
    } // BUSY
    sent.delete(ws)
    stateTo(ws, s)
  }
  life.add(store.watch((s) => each((ws) => sent.has(ws) && stateTo(ws, s))))

  // Revoked (`duckdock remote revoke`, another process): its sockets close now, not at their next message.
  // So with its terminals turned off: each look closes them, one opened between an on and an off too. Closed before its
  // page is told: it would close them itself, and be refused.
  const watch = (ws: Sock) => {
    const { device, ptys } = ws.data
    if (!devices.valid(device)) return ws.close(REVOKED.code, REVOKED.reason)
    const term = devices.term(device)
    if (!term) ptys.forEach((t) => t.close())
    if (term === ws.data.term) return
    ws.data.term = term
    loadout(ws)
  }
  life.every(250, () => each(watch), { unref: true })
  // what: an op or a call's method
  const denied = (set: ReadonlySet<string>, what: string, device: string) =>
    set.has(what) && !(REMOTE_TERM.has(what) && devices.term(device))
  let ptyId = 0
  // The terminal its argv names, of a workspace known here: the rest of that argv is not looked at.
  const termAt = (m: { host: string; argv: string[] }) => {
    const verb = tmuxVerb(m.argv)
    const x = verb === 'new' || verb === 'attach' ? termOf(tmuxName(m.argv)) : undefined
    const w =
      x
      && client
        .hosts()
        .find((h) => h.name === m.host)
        ?.workspaces.find((y) => y.id === x.workspace)
    if (!x || !w || !Number.isSafeInteger(x.n)) return
    const fresh = tmuxNew(termName(w.id, x.n), w.dir)
    return { workspace: w.id, n: x.n, argv: verb === 'new' ? fresh : tmuxAttach(fresh)! }
  }
  const seenAt = new Map<string, number>()
  const seen = (device: string) => {
    const now = Date.now()
    if (now - (seenAt.get(device) ?? 0) > 60_000) (seenAt.set(device, now), devices.seen(device, now))
  }

  // Web Push (push.ts): what a chat tells, at once; every 10 s while a device is subscribed, each connected host's Needs
  // you count.
  let vapidKeys_: { pub: string; priv: string } | undefined
  const vapid = () => (vapidKeys_ ??= vapidKeys())
  const tick = pusher(devices.subs, (sub, n) => sendPush(sub, needsPush(n, sub.lang), vapid()), devices.unsubscribe)
  life.add(
    watchAttention(client, (host, s, kind) => {
      if (!pushes(s, kind)) return
      for (const sub of devices.subs())
        void deliver(sub, () => sendPush(sub, chatPush(host, s, kind, sub.lang), vapid()), devices.unsubscribe)
    }),
  )
  let polling = false
  life.every(
    10_000,
    async () => {
      if (polling || !devices.subs().length) return
      polling = true
      await tick(await needsNow(client)).finally(() => (polling = false))
    },
    { unref: true },
  )

  async function handle(m: Extract<ToServe, { id: number }>, ws: Sock): Promise<unknown> {
    if (denied(REMOTE_DENIED_OPS, m.op, ws.data.device)) throw refused(m.op)
    const log = (text: string) => send(ws, { type: 'log', text })
    switch (m.op) {
      case 'call':
        if (denied(REMOTE_DENIED, m.method, ws.data.device) || routed(m.method, m.params))
          throw refused(String(m.method))
        known(client, m.host)
        return client.call(m.host, m.method as Method, m.params as never)
      case 'host.reconnect':
        known(client, m.alias)
        await client.addHost(m.alias)
        return {}
      case 'workspace.move':
        known(client, m.from)
        known(client, m.to)
        return moveWorkspace(
          (h, method, p) => client.call(h, method, p),
          m.from,
          m.to,
          { workspace: m.workspace, project: m.project, chats: m.chats, onDiverged: m.onDiverged },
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
      case 'loadout.set':
        writeLoadout(m.loadout)
        return {}
      case 'trackers.get':
        return trackersView(readTrackers(undefined, false, console.error))
      case 'trackers.set':
        return saveTrackers(patchTrackers(readTrackers(undefined, true, console.error), m.patch), client, tickets)
      case 'trackers.test':
        return tickets.test(m.tracker)
      case 'links.set':
        if (m.labs !== undefined) throw refused('links.set labs') // the Mac's Labs (settings.labs)
        writeLinks({
          openLinks: m.openLinks,
          openGitLinks: m.openGitLinks,
          hostBrowser: m.hostBrowser,
          browserProfile: m.browserProfile,
        })
        each(loadout)
        return {}
      case 'tickets.list':
      case 'ticket.view':
      case 'ticket.statuses':
      case 'ticket.comment':
      case 'ticket.move':
      case 'ticket.create':
      case 'ticket.edit':
      case 'ticket.link':
        return ticketOp(tickets, m)
      case 'state.apply':
        return applyState(store, m, (s) => stateTo(ws, s))
      case 'pty.open': {
        const x = !m.relay && !m.hidden && termAt(m)
        if (!x) throw refused(m.op)
        const { ptys, name } = ws.data,
          id = ++ptyId
        const end = (code: number, why?: string) =>
          void (ptys.delete(id) && send(ws, { type: 'pty.exit', pty: id, code, ...(why && { why }) }))
        const o = { host: m.host, argv: x.argv, cols: m.cols, rows: m.rows, by: name.replace(/\p{C}/gu, '') }
        // the mock's hosts are made up: an echo
        const term = process.env.DUCKDOCK_MOCK
          ? {
              input: (s: string) => sendFrame(ws, ptyFrame(id, Buffer.from(s))),
              resize: () => {},
              close: () => end(-1),
            }
          : pageTerm(client, ws, id, o, end)
        ptys.set(id, term)
        return { pty: id }
      }
      case 'push.key':
        return { key: vapid().pub }
      case 'push.subscribe': {
        let host = ''
        try {
          host = new URL(m.endpoint).protocol === 'https:' ? new URL(m.endpoint).hostname : ''
        } catch {}
        const key = (x: string) => /^[\w-]{16,128}$/.test(x)
        if (!PUSH_HOSTS.test(host) || m.endpoint.length > 2048) throw new Error("not a push service's endpoint")
        if (!key(m.p256dh) || !key(m.auth)) throw new Error('invalid push keys')
        if (
          !devices.subscribe({
            device: ws.data.device,
            endpoint: m.endpoint,
            p256dh: m.p256dh,
            auth: m.auth,
            lang: m.lang === 'ru' ? 'ru' : 'en',
          })
        )
          throw new Error('this device was revoked')
        return {}
      }
      case 'push.unsubscribe':
        devices.unsubscribe(ws.data.device)
        return {}
    }
    throw refused(m.op)
  }

  const server = Bun.serve<Sock['data']>({
    hostname: '127.0.0.1',
    port,
    development: false, // no error pages with stacks
    error: () => new Response('error', { status: 500, headers }),
    async fetch(req, srv) {
      const url = new URL(req.url),
        login = req.headers.get('tailscale-user-login')
      // Set by tailscale serve for a tailnet user (and stripped from what the client sent); absent: Funnel, a tagged
      // node, or not through tailscale at all.
      if (!login) return deny()
      const { origin, login: owner } = here()
      if (url.pathname === '/ws') {
        if (!origin || req.headers.get('origin') !== origin) return deny()
        const [proto, token] = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((s) => s.trim())
        const d = proto === PROTOCOL && token ? devices.byToken(token) : undefined
        if (!d || d.login !== login) return deny()
        return srv.upgrade(req, {
          data: { device: d.id, name: d.name, term: d.term, ptys: new Map() },
          headers: { 'Sec-WebSocket-Protocol': PROTOCOL },
        })
          ? undefined
          : deny()
      }
      if (url.pathname === '/pair' && req.method === 'GET') {
        // The pairing screen's question (pair.tsx): this node, who asks, whether that login may pair, and whether the
        // token it holds (Authorization: Bearer) is still a device of that login's. Readable by this origin only (no CORS).
        const token = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1],
          d = token ? devices.byToken(token) : undefined
        return Response.json(
          {
            node: origin ? new URL(origin).hostname.split('.')[0] : null,
            login,
            owner: !!owner && login === owner,
            paired: !!d && d.login === login,
          },
          { headers },
        )
      }
      if (url.pathname === '/pair') {
        // Only the node owner's login tries the code: a tailnet guest can't use it up.
        if (req.method !== 'POST' || !origin || req.headers.get('origin') !== origin || login !== owner) return deny()
        const body = await req.json().catch(() => null)
        const r = typeof body?.code === 'string' ? devices.pair(body.code, login) : undefined
        return r ? Response.json(r, { headers }) : deny()
      }
      if (req.method !== 'GET') return deny()
      if (url.pathname === '/sw.js')
        return new Response(SW, { headers: { ...headers, 'Content-Type': 'text/javascript' } })
      if (url.pathname === '/manifest.webmanifest')
        return new Response(MANIFEST, { headers: { ...headers, 'Content-Type': 'application/manifest+json' } })
      if (ICONS[url.pathname])
        return new Response(Bun.file(ICONS[url.pathname]!), {
          headers: { ...headers, 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' },
        })
      let name: string
      try {
        name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
      } catch {
        name = ''
      } // bad %-escape: not found
      const body = name === 'index.html' ? index : files.get(name)
      if (!body) return new Response('not found', { status: 404, headers })
      // All but index.html are named by their content: kept by the phone.
      return new Response(body as BodyInit, {
        headers: {
          ...headers,
          'Content-Type': Bun.file(name).type,
          ...(name !== 'index.html' && { 'Cache-Control': 'max-age=31536000, immutable' }),
        },
      })
    },
    websocket: {
      maxPayloadLength: 32 << 20, // as serve's: session.send with images
      backpressureLimit: BACKPRESSURE,
      open(ws) {
        const { device } = ws.data
        socks.add(ws)
        ws.data.silence = setTimeout(() => ws.terminate(), ALIVE.deadMs)
        seen(device)
        send(ws, { type: 'state', state: 1, dbId: store.dbId })
        fullState(ws)
        send(ws, { type: 'hosts', seq, hosts: client.hosts() })
        loadout(ws)
      },
      close(ws) {
        sent.delete(ws)
        socks.delete(ws)
        ws.data.ptys.forEach((t) => t.close())
        clearTimeout(ws.data.silence)
      },
      async message(ws, raw) {
        const { device } = ws.data
        if (!devices.valid(device)) return ws.close(REVOKED.code, REVOKED.reason)
        const f = readFrame(raw)
        if (!f) return
        seen(device)
        // pty.input/resize/close without the permission: refused aloud, journaled without its data. With it, never journaled.
        const refuse = (op: string) => {
          devices.log(device, op, {}, true)
          send(ws, { type: 'refused', op, error: refusal(op) })
        }
        if (!('m' in f)) {
          if (f.id === undefined) return refuse(f.op)
          // A request that fails the schema, journaled without its data (a call by its method): refused if its op is
          // denied or none of toServe's, or its method is denied; else its error.
          const what = f.op === 'call' && f.method !== undefined ? f.method : f.op,
            ops: ReadonlySet<string> = REMOTE_DENIED_OPS,
            methods: ReadonlySet<string> = REMOTE_DENIED,
            no = ops.has(f.op) || !requestOp(f.op) || (f.op === 'call' && methods.has(what))
          devices.log(device, what, {}, no)
          return sendFrame(ws, JSON.stringify(errorFrame(f.id, no ? refused(what) : f.error)))
        }
        const { m } = f
        if (!('id' in m)) {
          if (m.op === 'pong') return void ws.data.silence?.refresh()
          if (m.op === 'ssh.host.check.cancel' || denied(REMOTE_DENIED_OPS, m.op, device)) return refuse(m.op)
          const term = ws.data.ptys.get(m.pty) // none: it ended meanwhile
          return m.op === 'pty.input'
            ? term?.input(m.data)
            : m.op === 'pty.resize'
              ? term?.resize(m.cols, m.rows)
              : term?.close()
        }
        const r: FromServe = await handle(m, ws).then(
          (result) => ({ id: m.id, result }),
          (e) => errorFrame(m.id, e),
        )
        // A ticket act: its key and the status it moved to (a new ticket's key), never a comment's or a ticket's text.
        const got = 'result' in r ? (r.result as { key?: unknown; state?: unknown }) : undefined
        const logged =
          m.op === 'call'
            ? {
                host: m.host,
                ...(m.params as object),
                ...(m.method === 'term.kill' && { id: (m.params as { n?: unknown }).n }),
              }
            : m.op === 'ticket.move'
              ? { key: m.key, status: got?.state }
              : m.op === 'pty.open'
                ? { host: m.host, workspace: termAt(m)?.workspace, id: termAt(m)?.n }
                : m.op === 'ticket.create'
                  ? { key: got?.key }
                  : m.op === 'ticket.comment'
                    ? { key: m.key }
                    : m
        devices.log(device, m.op === 'call' ? String(m.method) : m.op, logged, 'error' in r && r.kind === 'refused')
        sendFrame(ws, JSON.stringify(r))
      },
    },
  })

  // Its own tailnet node (tsnode.ts), kept to it every 5 s: signing in asked for (its link then in remote status), its
  // name set, tailscale serve put in front of this port once it runs; the reason in the log while it serves none.
  let tsd: ReturnType<typeof startNode>,
    signing: ReturnType<typeof Bun.spawn> | undefined,
    said = '',
    stopped = false,
    stopKeep = async () => {} // no pass starts after it, and the one under way has ended
  if (!process.env.DUCKDOCK_MOCK) {
    tsd = startNode(join(dirname(PREFS), 'tsnode.log'))
    // Each pass runs status and serve status once each, off the event loop. Served with nothing to say: the next pass in
    // 60 s; else in 5 s, so a sign-in or a lost serve recovers soon.
    let due = 0,
      pass: Promise<void> | undefined
    const keep = async () => {
      const st = await cliAsync('status', '--json'),
        n = stateOf(st.out)
      if (stopped) return // shut down meanwhile: no sign-in nor serve started after its processes are gone
      if (n.state === 'NeedsLogin' && !n.url && (!signing || signing.exitCode !== null)) {
        // Waits for the sign-in; asked again if it ends without one (an expired link).
        signing = Bun.spawn(
          [
            tailscaledFor()!,
            `--socket=${sock()}`,
            'up',
            `--hostname=${readRemote().name}`,
            '--accept-dns=false',
            '--qr=false',
          ],
          { stdout: 'ignore', stderr: 'ignore', env: { ...process.env, TS_BE_CLI: '1' } },
        )
      }
      let why = nodeWhy(n.state, n.out, readRemote().name)
      if (!why) {
        let served = await cliAsync('serve', 'status')
        if (!stopped && !proxies(served.out, server.port!)) {
          const r = await cliAsync('serve', '--bg', String(server.port))
          if (!r.ok) console.error(`serve --remote: tailscale serve --bg ${server.port}: ${r.out}`)
          else served = await cliAsync('serve', 'status')
        }
        why = whyNotServed(st, served, server.port!)
      }
      due = Date.now() + (why ? 5000 : 60_000)
      if ((why ?? '') !== said) (said = why ?? '') && console.error(`serve --remote: ${why}`)
    }
    const tick = () => {
      if (stopped || pass || Date.now() < due) return
      pass = keep()
        .catch((e: unknown) => console.error(`serve --remote: node check failed: ${(e as Error)?.message ?? e}`))
        .finally(() => (pass = undefined)) // due unchanged: the next tick tries again
    }
    tick()
    life.every(5000, tick, { unref: true })
    stopKeep = async () => ((stopped = true), await pass)
  }
  // ALIVE: each socket pinged; one with no pong for deadMs (its silence, a hung page) is closed.
  life.every(ALIVE.pingMs, () => each((ws) => send(ws, { type: 'ping' })), { unref: true })
  const shutdown = async () => {
    socks.forEach((ws) => ws.data.ptys.forEach((t) => t.close()))
    socks.clear()
    await stopKeep() // first: a pass in flight would start an up after the kills below
    signing?.kill()
    tsd?.kill() // its state stays: the same node next start
    await Promise.all([...client.hosts()].map((h) => client.removeHost(h.name)))
    void server.stop(true)
    life.stop()
    process.exit(0)
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  console.log(JSON.stringify({ port: server.port, origin: me.origin ?? null }))
}
