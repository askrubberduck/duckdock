import { tmpdir } from 'node:os'
import { posix } from 'node:path'

import type { ServerWebSocket, Subprocess } from 'bun'

import { loadout } from '../client-schema.ts'
import { terminalArgv } from '../client/conn.ts'
import { check, deploy, setSshHost, sshHost, sshHosts, sshKeys } from '../client/deploy.ts'
import {
  endLogins,
  hostBrowse,
  hostForward,
  hostLogin,
  hostUnforward,
  loginLog,
  type Relay,
} from '../client/hostlogin.ts'
import { addAlias, removeAlias, restoreBlock, validAlias } from '../client/hosts.ts'
import { checkMembers, membersOf, moveHub } from '../client/hub.ts'
import { INSTALLABLE, installCmd, updateCmd } from '../client/install.ts'
import { delta } from '../client/journal.ts'
import { mockSsh } from '../client/mock.ts'
import { normalize } from '../client/models.ts'
import { moveWorkspace } from '../client/move.ts'
import {
  LABS,
  PREFS,
  readHostBrowser,
  readLabs,
  readLoadout,
  readOpenLinks,
  readTrackers,
  watchLoadout,
  writeLinks,
  writeLoadout,
} from '../client/prefs.ts'
import { openState, type Snapshot } from '../client/state.ts'
import { exitOf } from '../hostd/proc.ts'
import { lifetime } from '../lifetime.ts'
import { ALIVE, type Method } from '../protocol.ts'
import { parse, tracker } from '../settings-schema.ts'
import { patchTrackers, trackersView } from '../tickets.ts'
// `duckdock serve`: backend for the desktop webview. Runs the same Client as the TUI and exposes it,
// plus PTYs, over one token-guarded WebSocket on 127.0.0.1 (wire.ts). Exits when stdin closes.
import { localeOf } from './env.ts' // first: fixes PATH before anything spawns
import { applyState, backend, checkLinks, known, loadoutMsg, saveTrackers, ticketOp } from './handlers.ts'
import { panel } from './panel.ts'
import { BUSY, errorFrame, type FromServe, type ToServe } from './wire.ts'

// Editor command template -> argv: whitespace-split words, placeholders replaced inside each word, so a
// path with spaces stays one argument and nothing is ever parsed by a shell.
export function customArgv(template: unknown, vars: Record<'dir' | 'file' | 'host', string>): string[] {
  if (typeof template !== 'string' || !template.trim()) throw new Error('custom editor command is empty')
  return template
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/\{(dir|file|host)\}/g, (_, k: keyof typeof vars) => vars[k]))
}

// http(s) URL -> argv for the OS opener (no shell); anything else is refused.
export function urlArgv(url: unknown, platform = process.platform): string[] {
  let u: URL
  try {
    u = new URL(String(url))
  } catch {
    throw new Error(`invalid URL ${JSON.stringify(url)}`)
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`refusing to open ${u.protocol} URL`)
  return [platform === 'darwin' ? 'open' : 'xdg-open', u.href]
}

// How long a UI has to answer the ping a second window's connect sends it.
const UI_PING_MS = 5000
// No Origin = not a browser (Bun, tests); otherwise only our own webview/dev pages.
const ORIGIN = /^(https?:\/\/localhost|http:\/\/127\.0\.0\.1)(:\d+)?$|^tauri:\/\/localhost$|^http:\/\/tauri\.localhost$/

export async function main() {
  const { client, tickets } = backend()
  const sshOps = process.env.DUCKDOCK_MOCK
    ? mockSsh()
    : {
        hosts: sshHosts,
        get: sshHost,
        set: setSshHost,
        unset: restoreBlock,
        check,
        keys: sshKeys,
        deploy: (a: string, log: (s: string) => void) => deploy(a, log).then(() => addAlias(a)),
      }
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex')
  const ptys = new Map<number, Subprocess>()
  const relays = new Map<number, Relay>() // the logins' among them
  const adding = new Set<string>() // host.add's aliases in flight
  // host.add, ssh.host.set and host.rm of one alias one at a time: each would undo or overwrite another's block.
  const aliasQueue = new Map<string, Promise<unknown>>()
  const byAlias = <T>(a: string, fn: () => Promise<T>): Promise<T> => {
    const p = (aliasQueue.get(a) ?? Promise.resolve()).then(fn)
    const tail = p.catch(() => {})
    aliasQueue.set(a, tail)
    void tail.then(() => aliasQueue.get(a) === tail && aliasQueue.delete(a))
    return p
  }
  const checks = new Map<number, AbortController>() // ssh.host.check's in flight, by the UI's id
  let ptyId = 0
  let ui: ServerWebSocket | null = null
  let uiSilence: Timer | undefined // ALIVE.deadMs without the UI's pong: it loses serve; each pong restarts it
  const send = (m: FromServe) => void ui?.send(JSON.stringify(m))

  const life = lifetime() // its subscriptions, stopped as it exits
  life.add(
    client.on((u) => u.type !== 'ptyExit' && send(u.type === 'hosts' ? { type: 'hosts', hosts: client.hosts() } : u)),
  ) // ptyExit: ws.ts's own
  // The loadout file is shared with the TUI: its edits reach the UI; the UI's own writes are not echoed.
  // ponytail: last writer wins. Within one poll (250ms) of a UI write, a TUI write can land unseen by the
  // UI until the next change; a revision number on loadout.set if both ever edit at once.
  let sent = ''
  const linksSent = (...a: unknown[]) => JSON.stringify(a.map((x) => x ?? null))
  const sendLoadout = (force = false) => {
    const msg = loadoutMsg()
    const s = linksSent(msg.loadout, msg.openLinks, msg.hostBrowser, msg.browserProfile, msg.labs)
    if (force || s !== sent) send({ ...msg, prefsFile: PREFS })
    sent = s
  }
  life.add(watchLoadout(() => sendLoadout()))
  // Seen marks, drafts and the shelf in state.db (client/state.ts; mock: a fresh one per run), shared with the TUIs:
  // a socket gets the snapshot once, then what changed since what it was sent (a full one is up to ~100 MB). The app
  // needs it: one that does not open stops serve.
  const store = openState()
  let stateSent: Snapshot | undefined
  const stateTo = (s: Snapshot) => {
    const d = stateSent && delta(stateSent, s)
    stateSent = s
    if (d) send({ type: 'state', state: 1, dbId: s.dbId, delta: d })
  }
  const fullState = (ws: ServerWebSocket) => {
    if (ui !== ws) return
    try {
      stateSent = store.snapshot()
    } catch {
      return void setTimeout(fullState, 250, ws)
    } // BUSY
    send({ type: 'state', state: 1, dbId: store.dbId, snapshot: stateSent })
  }
  life.add(store.watch((s) => void (ui && stateSent && stateTo(s))))

  const kill = (p: Subprocess) => {
    p.terminal?.close() // SIGHUP to the pty's foreground group
    try {
      process.kill(-p.pid, 'SIGTERM') // its own session: the whole group
    } catch {}
  }
  const closePtys = () => {
    ptys.forEach(kill)
    ptys.clear()
  }
  const remotePanel = panel() // serve --remote's, wherever it runs
  life.add(client.on((u) => u.type === 'hosts' && remotePanel.follow(client.hosts(), (text) => console.error(text))))
  const alias = (a: string) => {
    if (!validAlias(a)) throw new Error(`invalid host alias ${JSON.stringify(a)}`)
  }

  // argv only (no shell). Missing local editor falls back to `open <dir>`; a remote one is an error.
  function openEditor(
    host: string,
    dir: string,
    file: string | undefined,
    editor: 'code' | 'zed' | 'custom' = 'code',
    template?: string,
  ) {
    if (editor !== 'code' && editor !== 'zed' && editor !== 'custom')
      throw new Error(`unknown editor ${JSON.stringify(editor)}`)
    if (typeof dir !== 'string' || !posix.isAbsolute(dir)) throw new Error('dir must be an absolute path')
    const path = file ? posix.join(dir, file) : dir
    if (file && !path.startsWith(posix.join(dir, '/'))) throw new Error(`file escapes dir: ${file}`)
    if (host !== 'local') alias(host)
    let argv: string[]
    if (editor === 'custom') {
      argv = customArgv(template, { dir, file: path, host })
      if (!process.env.DUCKDOCK_MOCK)
        Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'], env: process.env }).unref()
      return { argv, fallback: false }
    }
    if (host === 'local') argv = editor === 'code' ? ['code', dir, ...(file ? ['-g', path] : [])] : ['zed', path]
    else {
      argv =
        editor === 'code'
          ? ['code', '--remote', `ssh-remote+${host}`, dir, ...(file ? ['-g', path] : [])]
          : ['zed', `ssh://${host}${path}`]
    }
    let fallback = false
    if (!Bun.which(editor, { PATH: process.env.PATH ?? '' })) {
      if (host !== 'local' || process.platform !== 'darwin') throw new Error(`${editor} not found on PATH`)
      argv = ['open', dir]
      fallback = true
    }
    if (!process.env.DUCKDOCK_MOCK) Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'], env: process.env }).unref() // mock paths don't exist
    return { argv, fallback }
  }

  // by: the socket it came from.
  async function handle(m: Extract<ToServe, { id: number }>, by: ServerWebSocket): Promise<unknown> {
    switch (m.op) {
      case 'call':
        known(client, m.host)
        return client.call(m.host, m.method as Method, m.params as never)
      case 'host.add': {
        alias(m.alias)
        // A second add of one alias is refused: its block would be the first one's to roll back.
        if (adding.has(m.alias)) throw new Error(`${m.alias} is being added already`)
        adding.add(m.alias)
        return byAlias(m.alias, async () => {
          const was = m.raw === undefined ? undefined : await sshOps.set(m.alias, m.raw)
          try {
            await sshOps.deploy(m.alias, (text) => send({ type: 'log', text }))
          } catch (e) {
            if (m.raw !== undefined) await sshOps.unset(m.alias, was) // a failed add leaves no block behind to refuse its name next time
            throw e
          }
          await client.addHost(m.alias)
          return {}
        }).finally(() => adding.delete(m.alias))
      }
      case 'workspace.move':
        known(client, m.from)
        known(client, m.to)
        return moveWorkspace(
          (h, method, p) => client.call(h, method, p),
          m.from,
          m.to,
          { workspace: m.workspace, project: m.project, chats: m.chats, onDiverged: m.onDiverged },
          (text) => send({ type: 'log', text }),
        )
      case 'ssh.aliases':
        return (await sshOps.hosts()).map((a) => ({ ...a, added: client.hosts().some((h) => h.name === a.alias) }))
      case 'ssh.host.get':
        alias(m.alias)
        return sshOps.get(m.alias)
      case 'ssh.host.set':
        alias(m.alias)
        return byAlias(m.alias, async () => {
          await sshOps.set(m.alias, m.raw)
          // The bridge's ssh runs on the old config until it starts again (mock: no ssh, no restartHost).
          if (client.hosts().some((h) => h.name === m.alias)) await client.restartHost?.(m.alias)
          return {}
        })
      case 'ssh.host.check': {
        if (m.raw === undefined) alias(m.alias ?? '')
        const ac = new AbortController()
        checks.get(m.check)?.abort()
        checks.set(m.check, ac)
        try {
          return {
            ok: await sshOps.check(
              { alias: m.alias, raw: m.raw },
              (s) =>
                ui === by
                && send({ type: 'check', check: m.check, ...s }) /* a reloaded UI counts its checks from 1 again */,
              ac.signal,
            ),
          }
        } finally {
          if (checks.get(m.check) === ac) checks.delete(m.check)
        }
      }
      case 'ssh.keys':
        return sshOps.keys()
      case 'host.reconnect':
        known(client, m.alias)
        await client.addHost(m.alias)
        return {}
      case 'host.rm':
        alias(m.alias)
        return byAlias(m.alias, async () => {
          if (!process.env.DUCKDOCK_MOCK) removeAlias(m.alias)
          await sshOps.unset(m.alias)
          await client.removeHost(m.alias)
          return {}
        })
      case 'pty.open': {
        known(client, m.host)
        const id = ++ptyId
        const eof = Promise.withResolvers<void>()
        // mock: never ssh or tmux (mock hosts and paths aren't real). Agent logins, installs and updates print and exit (codex
        // fails; a login asks to open a page first, as its CLI would through the shims), `tmux new` is a plain shell in
        // a temp dir, other tmux commands report "no session".
        const mock = !!process.env.DUCKDOCK_MOCK
        const out = (b: Uint8Array) =>
          ptys.has(id) && send({ type: 'pty.data', pty: id, data: Buffer.from(b).toString('base64') })
        // The UI asks how to open a login's URL, and answers with url.open.
        const relay = m.relay
          ? hostLogin(m.host, m.argv, out, undefined, mock ? undefined : loginLog, (url) =>
              send({ type: 'openAsk', host: m.host, pty: id, url }),
            )
          : null
        if (relay) relays.set(id, relay)
        const argv = !mock
          ? relay
            ? relay.argv
            : terminalArgv(m.host, m.argv)
          : m.argv.includes('login')
              || INSTALLABLE.some((x) =>
                [
                  installCmd(x),
                  updateCmd(x),
                  updateCmd(x, { by: 'brew', pkg: '', cask: false }),
                  updateCmd(x, { by: 'npm', pkg: '' }),
                ].some((a) => m.argv[0] === 'sh' && a?.[2] === m.argv[2]),
              ) // the script; a package is an argument
            ? [
                'sh',
                '-c',
                `echo "[mock] $0 $*"; ${relay ? "sleep 1; printf '\\033]1337;DuckdockOpen=https://example.com/login/mock\\007'; " : ''}sleep 3; exit ${m.argv[0] === 'codex' ? 1 : 0}`,
                ...m.argv,
              ]
            : m.argv[0] === 'tmux'
              ? m.argv[1] === 'new'
                ? ['sh', '-c', 'echo "[mock] $0 $*"; exec sh', ...m.argv]
                : ['sh', '-c', 'exit 1']
              : m.argv
        const p = Bun.spawn(argv, {
          cwd: mock ? tmpdir() : undefined,
          env: { ...process.env, TERM: 'xterm-256color', ...localeOf(m.host) },
          terminal: {
            cols: m.cols,
            rows: m.rows,
            data: (_, b) => (relay ? relay.data(b) : out(b)),
            exit: () => eof.resolve(),
          },
        })
        ptys.set(id, p)
        relay?.attach(() => kill(p))
        void exitOf(p).then(async (code) => {
          await Promise.race([eof.promise, Bun.sleep(500)]) // flush output; a background job may hold the pty open
          if (relay) await relay.close()
          relays.delete(id)
          if (ptys.delete(id)) send({ type: 'pty.exit', pty: id, code: code ?? -1 }) // -1: exit event lost
        })
        return { pty: id }
      }
      case 'editor.open':
        known(client, m.host)
        return openEditor(m.host, m.dir, m.file, m.editor, m.template)
      case 'loadout.set':
        if (!loadout.safeParse(m.loadout).success) throw new Error('invalid loadout')
        if (m.ifAbsent && readLoadout() !== undefined) {
          sendLoadout(true) // someone seeded first: the UI takes theirs
          return { written: false }
        }
        writeLoadout(m.loadout)
        sent = linksSent(
          normalize(m.loadout),
          readOpenLinks(),
          readHostBrowser().browser,
          readHostBrowser().profile,
          readLabs(),
        )
        return { written: true }
      case 'links.set':
        checkLinks(m)
        if (m.labs !== undefined && !(Array.isArray(m.labs) && m.labs.every((x) => LABS.includes(x))))
          throw new Error('invalid labs')
        writeLinks({
          openLinks: m.openLinks,
          hostBrowser: m.hostBrowser,
          browserProfile: m.browserProfile,
          labs: m.labs,
        })
        sendLoadout()
        return {}
      case 'trackers.get':
        return trackersView(readTrackers(undefined, false, console.error))
      case 'trackers.set':
        return saveTrackers(patchTrackers(readTrackers(undefined, true, console.error), m.patch ?? {}), client, tickets)
      case 'trackers.test':
        return tickets.test(parse(tracker, m.tracker, 'tracker'))
      case 'state.apply':
        return applyState(store, m, stateTo)
      case 'state.lost':
        if (!Number.isSafeInteger(m.lost)) throw new Error('invalid lost id')
        return { text: store.lostText(m.lost) ?? null }
      case 'tickets.list':
      case 'ticket.view':
      case 'ticket.statuses':
      case 'ticket.comment':
      case 'ticket.move':
      case 'ticket.create':
      case 'ticket.edit':
      case 'ticket.link':
        return ticketOp(tickets, m)
      case 'hub.check':
        known(client, m.hub)
        return { members: await checkMembers(membersOf(client.hosts(), m.hub)) }
      case 'hub.set':
        if (m.hub !== null) known(client, m.hub)
        await moveHub((h, method, p) => client.call(h, method, p), client.hosts(), m.hub)
        return {}
      case 'devices.pair':
        return remotePanel.pair(typeof m.name === 'string' ? m.name : '')
      case 'devices.list':
        return remotePanel.list()
      case 'devices.revoke':
        await remotePanel.revoke(String(m.device))
        return {}
      case 'remote.status':
        return remotePanel.status()
      case 'remote.set':
        return remotePanel.setOn(m.on === true)
      case 'remote.move':
        if (typeof m.to !== 'string' || (m.to !== 'local' && !validAlias(m.to)))
          throw new Error(`invalid host alias ${JSON.stringify(m.to)}`)
        return remotePanel.move(m.to, (text) => send({ type: 'log', text }))
      case 'url.open': {
        const argv = urlArgv(m.url)
        if (m.pty !== undefined) {
          const r = relays.get(m.pty)
          if (!r) throw new Error('the login has ended')
          if (!process.env.DUCKDOCK_MOCK) await r.open(argv[1]!)
          return { argv: [] }
        }
        if (m.host !== undefined && m.host !== 'local') {
          known(client, m.host)
          if (!process.env.DUCKDOCK_MOCK) await hostBrowse(m.host, argv[1]!, undefined, loginLog)
          return { argv: [] }
        }
        if (!process.env.DUCKDOCK_MOCK)
          Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'], env: process.env }).unref()
        return { argv }
      }
      case 'url.forward':
        if (!Number.isInteger(m.port) || m.port < 1 || m.port > 65535) throw new Error('invalid port')
        if (m.host === 'local' || process.env.DUCKDOCK_MOCK) return { port: m.port }
        known(client, m.host)
        return hostForward(m.host, m.port, loginLog)
      case 'url.unforward':
        hostUnforward(m.host, m.port, m.forward)
        return {}
    }
  }

  // Sockets waiting for the UI's answer to their ping, with the frames they sent meanwhile; each one's decision.
  const waiting = new Map<ServerWebSocket, (string | Buffer)[]>()
  const deciders = new Set<(alive: boolean) => void>()
  function take(ws: ServerWebSocket) {
    closePtys()
    ui = ws
    clearTimeout(uiSilence)
    uiSilence = setTimeout(() => ui === ws && (ws.terminate(), release(ws)), ALIVE.deadMs)
    stateSent = undefined
    // First, before the hosts: the db's id (another one reloads the app: its unsent ops were for the old one).
    send({ type: 'state', state: 1, dbId: store.dbId })
    fullState(ws)
    send({ type: 'hosts', hosts: client.hosts() })
    sendLoadout(true)
    // The client's projects date from its connect; a reload re-lists them so hostd re-reads each
    // project file and notifies any trust color that changed since.
    for (const h of client.hosts()) if (h.connected) client.call(h.name, 'project.list', {}).catch(() => {})
  }
  // The UI gone: its PTYs and checks with it; a socket waiting for it takes serve now.
  function release(ws: ServerWebSocket) {
    if (ws !== ui) return
    ui = null
    clearTimeout(uiSilence)
    closePtys()
    checks.forEach((c) => c.abort())
    checks.clear()
    for (const d of [...deciders]) d(false)
  }
  async function onFrame(ws: ServerWebSocket, raw: string | Buffer) {
    if (ws !== ui) return void waiting.get(ws)?.push(raw)
    let m: ToServe
    try {
      m = JSON.parse(String(raw))
    } catch {
      return
    }
    if (!m || typeof m !== 'object') return
    if (!('id' in m)) {
      // Only a pong answers a ping: a page whose other frames still go out (a timer) may hang otherwise.
      if (m.op === 'pong') return void (uiSilence?.refresh(), [...deciders].forEach((d) => d(true)))
      if (m.op === 'ssh.host.check.cancel') return void checks.get(m.check)?.abort()
      const t = ptys.get(m.pty)
      if (m.op === 'pty.input') typeof m.data === 'string' && t?.terminal?.write(m.data)
      else if (m.op === 'pty.resize')
        Number.isInteger(m.cols)
          && Number.isInteger(m.rows)
          && m.cols > 0
          && m.rows > 0
          && t?.terminal?.resize(m.cols, m.rows)
      else if (t) kill(t)
      return
    }
    const r: FromServe = await handle(m, ws).then(
      (result) => ({ id: m.id, result }),
      (e) => errorFrame(m.id, e),
    )
    ws.send(JSON.stringify(r))
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, srv) {
      const origin = req.headers.get('origin')
      const ok = new URL(req.url).searchParams.get('token') === token && (!origin || ORIGIN.test(origin))
      return ok && srv.upgrade(req, { data: undefined }) ? undefined : new Response('forbidden', { status: 403 })
    },
    websocket: {
      maxPayloadLength: 32 << 20, // session.send with MAX_IMAGES images of MAX_IMAGE_BYTES: ~27 MB of base64 (Bun's default is 16 MB)
      // One UI at a time, and a live one keeps it: kicking the old one made two windows take turns forever. The old
      // one is pinged first: one that does not answer in UI_PING_MS (a hung window) gives way, as does a socket
      // already closing (a reload). Until then the new socket's frames wait.
      open(ws) {
        if (ui?.readyState !== 1) return take(ws)
        const old = ui
        waiting.set(ws, [])
        const decide = (alive: boolean) => {
          clearTimeout(timer)
          deciders.delete(decide)
          const frames = waiting.get(ws) ?? []
          waiting.delete(ws)
          if (ws.readyState !== 1) return
          if (alive && ui === old) return ws.close(BUSY.code, BUSY.reason)
          if (ui === old) (old.terminate(), release(old))
          if (ui) return ws.close(BUSY.code, BUSY.reason) // another took it meanwhile
          take(ws)
          for (const f of frames) void onFrame(ws, f)
        }
        const timer = setTimeout(() => decide(false), UI_PING_MS)
        deciders.add(decide)
        old.send(JSON.stringify({ type: 'ping' } satisfies FromServe))
      },
      close(ws) {
        waiting.delete(ws)
        release(ws)
      },
      message: (ws, raw) => onFrame(ws, raw),
    },
  })
  // ALIVE: the UI pinged; no pong for deadMs (uiSilence, a hung window), it loses serve.
  life.every(ALIVE.pingMs, () => send({ type: 'ping' }), { unref: true })
  life.add(() => clearTimeout(uiSilence))

  const shutdown = async () => {
    ui = null // removing hosts below must not reach the UI as an empty host list
    closePtys()
    await endLogins() // their browsers would outlive serve
    await Promise.all([...client.hosts()].map((h) => client.removeHost(h.name))) // kills ssh bridges; hostd/tmux stay
    void server.stop(true)
    life.stop()
    process.exit(0)
  }
  process.on('SIGTERM', shutdown)
  console.log(JSON.stringify({ port: server.port, token }))
  for await (const _ of Bun.stdin.stream());
  await shutdown()
}
