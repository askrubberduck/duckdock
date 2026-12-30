// `duckdock serve --remote`: the web app for paired devices (a phone). Started by launchd as the user
// (remote/cli.ts's LaunchAgent: hostd/peer.ts sees the user, not one of its own), listening on 127.0.0.1 only, on a port
// for each way that is on (remote/front.ts): WebRTC, the human's own proxy.
// A socket needs the way the device paired by and the device's token (remote/devices.ts), from the way's one page origin; then it may do all but REMOTE_DENIED_OPS / REMOTE_DENIED. Every socket of a device is served; a revoked
// device's are closed, as is one with no pong for ALIVE.deadMs.
// Intended: a phone is a control panel, as the app (the human, 2026-11-25): it pairs no device, touches nothing of the
// Mac's own, takes no dock client's role, reads no secret value. A terminal only with the device's permission, off until
// the Mac sets it (remote/devices.ts term), and only a known workspace's or host's own: its argv is built here, never the device's.
// So with a workspace's screen (remote/devices.ts screen).
// Trust limits, accepted (docs/remote.md): on this machine Origin proves nothing, since any local process can reach
// 127.0.0.1 and send it. A process of this user, an agent included, can write remote.db (remote/devices.ts) and act as a
// paired device: the same limit hostd/peer.ts admits.
import '../env.ts' // first: fixes PATH before anything spawns
import { timingSafeEqual } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

import type { ServerWebSocket } from 'bun'

import { FRAME_PATH } from '../../client/html-page.ts'
import { delta } from '../../client/journal.ts'
import { DOCK, followHosts, watchLoadout, writeLinks, writeLoadout } from '../../client/prefs.ts'
import { relay } from '../../client/relay.ts'
import { openState, type Snapshot } from '../../client/state.ts'
import type { Screen, Terminal } from '../../client/types.ts'
import { lifetime } from '../../lib/lifetime.ts'
import { Duration } from '../../lib/time.ts'
import { termName, termOf, tmuxAttach, tmuxName, tmuxNew, tmuxVerb } from '../../lib/tmux.ts'
import { ALIVE, REMOTE_DENIED, VERSION } from '../../protocol.ts'
import { callMac } from '../../protocol/relay-wire.ts'
import { callAsk, pairAsk, requestOp } from '../../schema/serve.ts'
import { deniedWrite } from '../denied-write.ts'
import {
  BACKPRESSURE,
  backend,
  hostsFrame,
  known,
  loadoutMsg,
  pageScreen,
  pageTerm,
  readFrame,
  sendAll,
  sendFrame,
  sendMsg,
  isShared,
  sharedOp,
} from '../handlers.ts'
import { csp, FRAME, FRAME_CSP, HEAD, ICONS, MANIFEST } from '../page.ts'
import {
  errorFrame,
  type FromServe,
  PROTOCOL,
  Refused,
  refusal,
  REMOTE_DENIED_OPS,
  REMOTE_SCREEN,
  REMOTE_TERM,
  REVOKED,
  type ToServe,
} from '../wire.ts'
import { BUILT } from './cli.ts'
import { openDevices } from './devices.ts'
import { fingerprint } from './front-rtc.ts'
import { type Front, fronts } from './front.ts'
import { chatPushes, deliver, needsNow, needsPush, PUSH_HOSTS, pusher, sendPush, SW, vapidKeys } from './push.ts'

const refused = (what: string) => new Refused(what)
// The built web app: the binary's embedded pack (scripts/app-pack.ts), else dist/app on disk (from source).
async function appFiles(): Promise<Map<string, Uint8Array>> {
  const pack = Bun.embeddedFiles.find((f) => /app[^/]*\.pack$/.test((f as Blob & { name: string }).name))
  if (pack) {
    // ponytail: the whole app (~14 MB) is held in memory; stream from the pack if that ever matters.
    const files = JSON.parse(gunzipSync(new Uint8Array(await pack.arrayBuffer())).toString()) as Record<string, string>
    return new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v, 'base64')]))
  }
  const dir = join(import.meta.dir, '../../../dist/app')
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
export async function main() {
  const trace = (s: string) => console.error(`serve --remote: ${new Date().toISOString()} ${s}`)
  const { client, tickets } = backend(trace)
  const life = lifetime() // its timers and subscriptions, stopped as it exits
  life.add(followHosts(client))
  try {
    writeFileSync(BUILT(), VERSION)
  } catch {} // which build runs: setRemote(true) restarts any other (remote/panel.ts follow)
  const devices = openDevices()
  const store = openState()
  const files = await appFiles()
  if (!files.size)
    console.error('serve --remote: the web app is not built (bun run app:build): only the manifest is served')
  const index =
    files.get('index.html') && new TextDecoder().decode(files.get('index.html')).replace('</head>', `${HEAD}</head>`)
  // silence: ALIVE.deadMs without its pong: closed; each pong restarts it
  type Sock = ServerWebSocket<{
    device: string
    name: string
    term: boolean // as its page was last told
    screen: boolean // the same
    lossy: boolean // its way can lose a frame rather than wait for it (remote/rtc.ts)
    ptys: Map<number, Terminal>
    screens: Map<number, Screen>
    silence?: Timer
    here?: boolean // this page is visible
  }>
  const socks = new Set<Sock>()
  const sent = new Map<Sock, Snapshot>() // what that socket's state was built from
  const each = (fn: (ws: Sock) => void) => socks.forEach(fn)
  const send = sendMsg
  const all = (m: FromServe) => sendAll(socks, m)

  let seq = 0 // the last host-state frame's (wire.ts)
  life.add(client.on((u) => u.type !== 'ptyExit' && all(u.type === 'hosts' ? hostsFrame(client, u, ++seq) : u)))
  const loadout = (ws: Sock) => send(ws, { ...loadoutMsg(), term: ws.data.term, screen: ws.data.screen })
  life.add(watchLoadout(() => each(loadout)))
  life.add(watchLoadout(() => each(loadout), DOCK)) // its groupSteps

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
  // So with its terminals or screens turned off: each look closes them, one opened between an on and an off too. Closed before its
  // page is told: it would close them itself, and be refused.
  const watch = (ws: Sock) => {
    const { device, ptys, screens } = ws.data
    if (!devices.valid(device)) return ws.close(REVOKED.code, REVOKED.reason)
    const term = devices.term(device)
    const screen = devices.screen(device)
    if (!term) ptys.forEach((t) => t.close())
    if (!screen) screens.forEach((s) => s.close())
    if (term === ws.data.term && screen === ws.data.screen) return
    Object.assign(ws.data, { term, screen })
    loadout(ws)
  }
  life.every(250, () => each(watch), { unref: true })
  // what: an op or a call's method
  const denied = (set: ReadonlySet<string>, what: string, device: string) =>
    set.has(what)
    && !(REMOTE_TERM.has(what) && devices.term(device))
    && !(REMOTE_SCREEN.has(what) && devices.screen(device))
  let ptyId = 0 // terminals' and screens'
  // The terminal its argv names, of a known host or a workspace known there: the rest of that argv is not looked at.
  const termAt = (m: { host: string; argv: string[] }) => {
    const verb = tmuxVerb(m.argv)
    const x = verb === 'new' || verb === 'attach' ? termOf(tmuxName(m.argv)) : undefined
    const h = client.hosts().find((y) => y.name === m.host)
    if (!x || !h || !Number.isSafeInteger(x.n)) return
    const w = h.workspaces.find((y) => y.id === x.workspace)
    if (x.workspace !== undefined && !w) return
    const fresh = tmuxNew(termName(w?.id, x.n), w?.dir)
    return { workspace: w?.id, n: x.n, argv: verb === 'new' ? fresh : tmuxAttach(fresh)! }
  }
  const seenAt = new Map<string, number>()
  const seen = (device: string) => {
    const now = Date.now()
    if (now - (seenAt.get(device) ?? 0) > Duration.Minute) (seenAt.set(device, now), devices.seen(device, now))
  }

  // Web Push (remote/push.ts): what a chat tells, at once; every 10 s while a device is subscribed, each connected host's Needs
  // you count, and what was held for a host that is gone.
  let vapidKeys_: { pub: string; priv: string } | undefined
  const vapid = () => (vapidKeys_ ??= vapidKeys())
  const tick = pusher(devices.subs, (sub, n) => sendPush(sub, needsPush(n, sub.lang), vapid()), devices.unsubscribe)
  let read: Snapshot['seen'] = {}
  life.add(store.watch((s) => (read = s.seen)))
  const chats = chatPushes({
    client,
    subs: devices.subs,
    pageOn: (device) => [...socks].some((ws) => ws.data.device === device && ws.data.here),
    termOn: devices.term,
    seen: (k) => read[k],
    send: (sub, p) => void deliver(sub, () => sendPush(sub, p, vapid()), devices.unsubscribe),
  })
  life.add(chats.off)
  let polling = false
  life.every(
    10_000,
    async () => {
      chats.flush()
      if (polling || !devices.subs().length) return
      polling = true
      const late = new Map<string, number>()
      await tick(await needsNow(client, undefined, late), Date.now(), !chats.away(), late).finally(
        () => (polling = false),
      )
    },
    { unref: true },
  )

  async function handle(m: Extract<ToServe, { id: number }>, ws: Sock): Promise<unknown> {
    if (denied(REMOTE_DENIED_OPS, m.op, ws.data.device)) throw refused(m.op)
    const log = (text: string) => send(ws, { type: 'log', text })
    // sync puts the saved tokens on the hosts
    if (m.op === 'trackers.set' && m.patch.agents !== undefined) throw refused('trackers.set agents')
    if (isShared(m)) return sharedOp({ client, tickets, store }, m, log, (s) => stateTo(ws, s))
    switch (m.op) {
      case 'call':
        if (denied(REMOTE_DENIED, m.method, ws.data.device)) throw refused(m.method)
        const part = deniedWrite(m.method, m.params)
        if (part) throw refused(`${m.method} ${part}`)
        known(client, m.host)
        return relay(client, m.host, m.method, m.params)
      case 'loadout.set':
        writeLoadout(m.loadout)
        return {}
      case 'links.set':
        if (m.labs !== undefined) throw refused('links.set labs') // the Mac's Labs (settings.labs)
        writeLinks({
          lang: m.lang,
          openLinks: m.openLinks,
          openGitLinks: m.openGitLinks,
          hostBrowser: m.hostBrowser,
          browserProfile: m.browserProfile,
        })
        each(loadout)
        return {}
      case 'pty.open': {
        const x = !m.relay && !m.hidden && termAt(m)
        if (!x) throw refused(m.op)
        const { ptys, name } = ws.data,
          id = ++ptyId
        const end = (code: number, why?: string) =>
          void (ptys.delete(id) && send(ws, { type: 'pty.exit', pty: id, code, ...(why && { why }) }))
        const o = { host: m.host, argv: x.argv, cols: m.cols, rows: m.rows, by: name.replace(/\p{C}/gu, '') }
        ptys.set(id, pageTerm(client, ws, id, o, end))
        return { pty: id }
      }
      case 'screen.open': {
        const { id: _, op: _op, host, ...params } = m,
          { screens, lossy, device } = ws.data
        if (!client.hosts().some((h) => h.name === host && h.workspaces.some((w) => w.id === params.workspace)))
          throw refused(m.op)
        const still = () => socks.has(ws) && devices.screen(device)
        // a device sends no still after its last delta: none of its frames may get lost
        return pageScreen(client, ws, ++ptyId, { host, params }, { screens, lossy: lossy && !params.device, still })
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
            ...m.notify,
          })
        )
          throw new Error('this device was revoked')
        return {}
      }
      case 'push.unsubscribe':
        devices.unsubscribe(ws.data.device)
        return {}
      case 'here':
        ws.data.here = m.on
        chats.flush()
        return {}
    }
    throw refused(m.op)
  }

  // One way's requests, which come in by its own port alone: its page's origin, its devices.
  function door(way: Front) {
    const { origin, node, panel } = way.address() // a change restarts the panel (remote/cli.ts setAddr)
    const headers = {
      'Content-Security-Policy': csp(origin, index || ''),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    }
    const deny = () => new Response('forbidden', { status: 403, headers })
    return {
      error: () => new Response('error', { status: 500, headers }),
      async fetch(req: Request, srv: Bun.Server<Sock['data']>) {
        const url = new URL(req.url)
        if (url.pathname === '/ws') {
          if (!origin || req.headers.get('origin') !== origin) return deny()
          const [proto, token] = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((s) => s.trim())
          const d = proto === PROTOCOL && token ? devices.byToken(token) : undefined
          if (!d || d.way !== way.id) return deny()
          return srv.upgrade(req, {
            data: {
              device: d.id,
              name: d.name,
              term: d.term,
              screen: d.screen,
              lossy: way.id === 'rtc',
              ptys: new Map(),
              screens: new Map(),
            },
            headers: { 'Sec-WebSocket-Protocol': PROTOCOL },
          })
            ? undefined
            : deny()
        }
        if (url.pathname === '/pair' && req.method === 'GET') {
          // The pairing screen's question (app/hosts/pair.tsx): this machine, and whether the token it holds
          // (Authorization: Bearer) is still a device's by this way. Readable by this origin only (no CORS).
          const token = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1],
            d = token ? devices.byToken(token) : undefined
          return Response.json({ node: node ?? null, paired: d?.way === way.id, panel }, { headers })
        }
        if (url.pathname === '/pair') {
          if (req.method !== 'POST' || !origin || req.headers.get('origin') !== origin) return deny()
          const ask = pairAsk.safeParse(await req.json().catch(() => null)).data
          const r = ask && devices.pair(ask.code, way.id, ask.name)
          return r ? Response.json(r, { headers }) : deny()
        }
        // `serve --rtc` asks for the meeting service: is it a phone that may come in.
        if (url.pathname === '/call' && way.id === 'rtc' && req.headers.get('origin') === origin) {
          const ask = callAsk.safeParse(await req.json().catch(() => null)).data
          if (!ask) return deny()
          const keys = ask.fresh ? (devices.waits(way.id) ? [fingerprint()] : []) : devices.hashes(way.id),
            macs = await Promise.all(keys.map((k) => callMac(k, ask.host, ask.room, ask.challenge)))
          const same = (m: string) =>
            m.length === ask.mac.length && timingSafeEqual(Buffer.from(m), Buffer.from(ask.mac))
          return macs.some(same) ? new Response(null, { status: 204, headers }) : deny()
        }
        if (req.method !== 'GET') return deny()
        if (url.pathname === FRAME_PATH)
          return new Response(FRAME, {
            headers: { ...headers, 'Content-Security-Policy': FRAME_CSP, 'Content-Type': 'text/html;charset=utf-8' },
          })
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
    }
  }

  const listen = (way: Front): Bun.Server<Sock['data']> =>
    Bun.serve<Sock['data']>({
      hostname: '127.0.0.1',
      port: way.port?.() ?? 0,
      maxRequestBodySize: 4096, // POST /pair's code: anyone may reach a proxy's door
      development: false, // no error pages with stacks
      ...door(way),
      websocket: {
        maxPayloadLength: 32 << 20, // as serve's: session.send with images
        backpressureLimit: BACKPRESSURE,
        perMessageDeflate: true, // sendFrame says which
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
          ws.data.screens.forEach((s) => s.close())
          clearTimeout(ws.data.silence)
          chats.flush()
        },
        async message(ws, raw) {
          const { device } = ws.data
          if (!devices.valid(device)) return ws.close(REVOKED.code, REVOKED.reason)
          const f = readFrame(raw)
          if (!f) return
          seen(device)
          // pty.input/resize/close, screen.input/close without the permission: refused aloud, journaled without its data. With it, never journaled.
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
            if (m.op === 'screen.input') return ws.data.screens.get(m.screen)?.input(m.input)
            if (m.op === 'screen.close') return ws.data.screens.get(m.screen)?.close()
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
                  ...(REMOTE_TERM.has(m.method) && { id: (m.params as { n?: unknown }).n }),
                }
              : m.op === 'ticket.move'
                ? { key: m.key, status: got?.state }
                : m.op === 'pty.open'
                  ? { host: m.host, workspace: termAt(m)?.workspace, id: termAt(m)?.n }
                  : m.op === 'screen.open'
                    ? { host: m.host, workspace: m.workspace }
                    : m.op === 'ticket.create'
                      ? { key: got?.key }
                      : m.op === 'ticket.comment'
                        ? { key: m.key }
                        : m
          devices.log(device, m.op === 'call' ? m.method : m.op, logged, 'error' in r && r.kind === 'refused')
          sendFrame(ws, JSON.stringify(r))
        },
      },
    })

  type Live = { way: Front; server?: Bun.Server<Sock['data']>; kept?: ReturnType<Front['keep']> }
  const start = (x: Live) => {
    try {
      x.server = listen(x.way)
    } catch (e) {
      if (!x.way.taken || !(e instanceof Error && 'code' in e && e.code === 'EADDRINUSE')) throw e
      return x.way.taken()
    }
    if (!process.env.DUCKDOCK_MOCK) x.kept = x.way.keep(x.server.port!, life)
  }
  const live = fronts().map((way): Live => ({ way }))
  live.forEach(start)
  life.every(5000, () => live.forEach((x) => x.server || start(x)), { unref: true })
  // ALIVE: each socket pinged; one with no pong for deadMs (its silence, a hung page) is closed.
  life.every(ALIVE.pingMs, () => each((ws) => send(ws, { type: 'ping' })), { unref: true })
  const shutdown = async () => {
    socks.forEach((ws) => [...ws.data.ptys.values(), ...ws.data.screens.values()].forEach((x) => x.close()))
    socks.clear()
    await Promise.all(live.map(async (x) => x.kept?.stop()))
    await Promise.all([...client.hosts()].map((h) => client.removeHost(h.name)))
    for (const x of live) void x.server?.stop(true)
    life.stop()
    process.exit(0)
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  console.log(
    JSON.stringify({
      port: live[0]?.server?.port,
      origin: live[0]?.way.address().origin ?? null,
      ports: Object.fromEntries(live.map((x) => [x.way.id, x.server?.port])),
    }),
  )
}
