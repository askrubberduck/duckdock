import { hostname, tmpdir } from 'node:os'
import { posix } from 'node:path'

import type { ServerWebSocket, Subprocess } from 'bun'

import { archiveRunner } from '../client/archive-run.ts'
import { hostBrowse } from '../client/browse.ts'
import { clipAtts } from '../client/clip-files.ts'
import { BRIDGE_ALIVE, terminalArgv } from '../client/conn.ts'
import { check, deploy, keyLogin, newKey, setSshHost, sshHost, sshHosts, sshKeys, trustKey } from '../client/deploy.ts'
import { hostForward, hostUnforward } from '../client/forward.ts'
import { endLogins, loginLog } from '../client/held.ts'
import { hostLogin, type Relay } from '../client/hostlogin.ts'
import { addAlias, readHosts, remoteBin, removeAlias, restoreBlock, validAlias } from '../client/hosts.ts'
import { checkMembers, hubIn, membersOf, moveHub } from '../client/hub.ts'
import { upgradeCmd } from '../client/install.ts'
import { delta } from '../client/journal.ts'
import { kitSyncClient } from '../client/kit-sync.ts'
import { mockSsh } from '../client/mock.ts'
import { copyChat, moveWorkspace } from '../client/move.ts'
import {
  DOCK,
  dockRead,
  hostNames,
  PREFS,
  readDock,
  patchDock,
  readOff,
  readTrackers,
  setHostOn,
  watchLoadout,
  writeLinks,
  writeLoadout,
} from '../client/prefs.ts'
import { routeOf } from '../client/route.ts'
import { pollSelfUpdate } from '../client/self-update.ts'
import { openState, type Snapshot } from '../client/state.ts'
import type { SelfUpdate } from '../client/types.ts'
import { exitOf } from '../hostd/proc.ts'
import { INSTALLABLE, installCmd, updateCmd } from '../install-cmd.ts'
import { lifetime } from '../lifetime.ts'
import { ALIVE, type Method } from '../protocol.ts'
import { patchTrackers, trackersView } from '../tickets.ts'
import { tmuxVerb } from '../tmux.ts'
// `duckdock serve`: backend for the desktop webview. Runs the same Client as the TUI and exposes it,
// plus PTYs, over one token-guarded WebSocket on 127.0.0.1 (wire.ts). Exits when stdin closes.
import { localeOf } from './env.ts' // first: fixes PATH before anything spawns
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
import { panel } from './panel.ts'
import { prepArgv, setupKitFiles, tailnetName } from './prep.ts'
import { hostdWire, openTerm, type ServeTerm } from './terms.ts'
import { errorFrame, type FromServe, ptyFrame, type ToServe } from './wire.ts'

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
        trust: trustKey,
        keys: sshKeys,
        newKey,
        keyLogin,
        prep: prepArgv,
        tailnet: tailnetName,
        deploy: (a: string, log: (s: string) => void) => deploy(a, log).then(() => addAlias(a)),
      }
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex')
  // Every live page is served; a page owns its PTYs and checks, which go with it.
  type Page = {
    ptys: Set<number>
    checks: Map<number, AbortController> // ssh.host.check's in flight, by the page's id
    stateSent?: Snapshot // what its state was built from
    silence?: Timer // ALIVE.deadMs without its pong: closed; each pong restarts it
  }
  type Sock = ServerWebSocket<Page>
  const pages = new Set<Sock>()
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
  let ptyId = 0
  const to = (ws: Sock, m: FromServe) => sendFrame(ws, JSON.stringify(m))
  const send = (m: FromServe) => {
    const s = JSON.stringify(m)
    pages.forEach((ws) => sendFrame(ws, s))
  }

  const life = lifetime() // its subscriptions, stopped as it exits
  let seq = 0 // the last host-state frame's (wire.ts)
  life.add(client.on((u) => u.type !== 'ptyExit' && send(u.type === 'hosts' ? hostsFrame(client, u, ++seq) : u))) // ptyExit: ws.ts's own
  // The loadout file is shared with the TUI: its edits reach the UI; the UI's own writes are not echoed.
  // ponytail: last writer wins. Within one poll (250ms) of a UI write, a TUI write can land unseen by the
  // UI until the next change; a revision number on loadout.set if both ever edit at once.
  let sent = ''
  const linksSent = (...a: unknown[]) => JSON.stringify(a.map((x) => x ?? null))
  // force: to that page, changed or not
  let update: SelfUpdate | null = null // pollSelfUpdate's last answer
  // The loadout message and its signature, one for both a send and a UI write (sent): a write's own watch then sends nothing.
  const loadoutNow = () => {
    const msg = { ...loadoutMsg(), prefsFile: PREFS, update }
    return {
      msg,
      s: linksSent(
        msg.loadout,
        msg.openLinks,
        msg.openGitLinks,
        msg.hostBrowser,
        msg.browserProfile,
        msg.labs,
        msg.off,
        update,
      ),
    }
  }
  const sendLoadout = (force?: Sock) => {
    const { msg, s } = loadoutNow()
    if (force) to(force, msg)
    else if (s !== sent) send(msg)
    sent = s
  }
  const checkUpdate = pollSelfUpdate(life.every, (u) => ((update = u), sendLoadout()))
  // A CLI's host on or off (hosts.ts main) reaches this client too; local off, the CLI stopped it already.
  const syncHosts = () => {
    if (process.env.DUCKDOCK_MOCK) return // its hosts are made up: none in the hosts file
    const want = hostNames(),
      have = client.hosts().map((h) => h.name)
    for (const h of want) if (!have.includes(h)) void client.addHost(h)
    for (const h of have) if (!want.includes(h)) void client.removeHost(h)
  }
  life.add(watchLoadout(() => (sendLoadout(), syncHosts())))
  life.add(watchLoadout(() => send({ type: 'dock', ...dockRead() }), DOCK)) // the settings forms read it (dock.get)
  const archive = archiveRunner({
    client,
    dock: () => readDock(undefined, false, console.error),
    every: life.every,
    changed: () => send({ type: 'archive', ...archive.status() }),
  })
  life.add(archive.stop)
  life.add(kitSyncClient({ client, log: (s) => console.error(`duckdock serve: ${s}`) }).stop)
  // Seen marks, drafts and the shelf in state.db (client/state.ts; mock: a fresh one per run), shared with the TUIs:
  // a socket gets the snapshot once, then what changed since what it was sent (a full one is up to ~100 MB). The app
  // needs it: one that does not open stops serve.
  const store = openState()
  const stateTo = (s: Snapshot) =>
    pages.forEach((ws) => {
      if (!ws.data.stateSent) return // its snapshot not sent yet
      const d = delta(ws.data.stateSent, s)
      ws.data.stateSent = s
      if (d) to(ws, { type: 'state', state: 1, dbId: s.dbId, delta: d })
    })
  const fullState = (ws: Sock) => {
    if (!pages.has(ws)) return
    try {
      ws.data.stateSent = store.snapshot()
    } catch {
      return void setTimeout(fullState, 250, ws)
    } // BUSY
    to(ws, { type: 'state', state: 1, dbId: store.dbId, snapshot: ws.data.stateSent })
  }
  life.add(store.watch(stateTo))

  // Once per PTY, whoever asks (an overflow, its page gone, its login relay at shutdown): a reused group gets no SIGTERM.
  const killed = new WeakSet<Subprocess>()
  const kill = (p: Subprocess) => {
    if (killed.has(p)) return
    killed.add(p)
    p.terminal?.close() // SIGHUP to the pty's foreground group
    try {
      process.kill(-p.pid, 'SIGTERM') // its own session: the whole group
    } catch {}
  }
  const PTY_MAX = BACKPRESSURE / 4 // a page's queue past which a PTY's output ends that PTY (pty.open's out)
  const terms = new Map<number, ServeTerm>() // the pages' duckdock terminals, by pty id
  const TERM_MAX = BACKPRESSURE / 64 // a page's queue past which its terminals wait (terms.ts room)
  const closePtys = (ws: Sock) => {
    for (const id of ws.data.ptys) {
      terms.get(id)?.close()
      const p = ptys.get(id)
      if (p) kill(p)
      ptys.delete(id)
    }
    ws.data.ptys.clear()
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
    if (!posix.isAbsolute(dir)) throw new Error('dir must be an absolute path')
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
  async function handle(m: Extract<ToServe, { id: number }>, by: Sock): Promise<unknown> {
    const log = (text: string) => to(by, { type: 'log', text })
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
          const was = m.raw === undefined ? undefined : await sshOps.set(m.alias, m.raw, m.user)
          try {
            await sshOps.deploy(m.alias, log)
          } catch (e) {
            if (m.raw !== undefined) await sshOps.unset(m.alias, was, m.user) // a failed add leaves no block behind to refuse its name next time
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
        const ac = new AbortController(),
          checks = by.data.checks
        checks.get(m.check)?.abort()
        checks.set(m.check, ac)
        try {
          return {
            ok: await sshOps.check(
              { alias: m.alias, raw: m.raw },
              (s) => pages.has(by) && to(by, { type: 'check', check: m.check, ...s }),
              ac.signal,
            ),
          }
        } finally {
          if (checks.get(m.check) === ac) checks.delete(m.check)
        }
      }
      case 'ssh.host.trust':
        if (m.raw === undefined) alias(m.alias ?? '')
        await sshOps.trust({ alias: m.alias, raw: m.raw }, m.key)
        return {}
      case 'ssh.keys':
        return sshOps.keys()
      case 'ssh.key.new':
        return { path: await sshOps.newKey(m.name) }
      case 'host.prep':
        if (m.raw === undefined) alias(m.alias ?? '')
        return { argv: await sshOps.prep({ alias: m.alias, raw: m.raw }, m.prep) }
      case 'host.tailnet':
        alias(m.alias)
        return { name: await sshOps.tailnet(m.alias) }
      case 'kit.setup':
        return setupKitFiles(m.sel, m.name)
      case 'ssh.key.login':
        if (m.raw === undefined) alias(m.alias ?? '')
        return { argv: await sshOps.keyLogin({ alias: m.alias, raw: m.raw }, m.key) }
      case 'host.reconnect':
        known(client, m.alias)
        await client.addHost(m.alias)
        return {}
      case 'host.rm':
        alias(m.alias)
        return byAlias(m.alias, async () => {
          if (!process.env.DUCKDOCK_MOCK) await removeAlias(m.alias)
          await sshOps.unset(m.alias)
          await client.removeHost(m.alias)
          return {}
        })
      case 'host.enable': {
        const mock = !!process.env.DUCKDOCK_MOCK,
          named = mock ? [...client.hosts().map((h) => h.name), ...readOff()] : readHosts()
        if (m.alias !== 'local' && !named.includes(m.alias)) throw new Error(`unknown host ${JSON.stringify(m.alias)}`)
        const stop = mock
          ? async () => void (await client.call('local', 'host.shutdown', { force: true, hold: true }))
          : undefined
        return byAlias(m.alias, async () => {
          await setHostOn(m.alias, m.on, client, stop)
          sendLoadout() // its off list with the hosts message, not a poll later
          return {}
        })
      }
      case 'pty.open': {
        if (m.host !== 'local') known(client, m.host) // local runs here: no hostd needed (the self-update with local off)
        const id = ++ptyId
        // hidden (duckdock's own update, client/installs.ts): no terminal at all, so nothing can wait on one; the mock's says what
        // it would run. Its page gone, it runs to its end: a brew or apt cut midway is worse than a retry's lock.
        if (m.hidden) {
          const data = (s: string) => sendFrame(by, ptyFrame(id, Buffer.from(s)))
          void client
            .hidden(m.host, m.argv, data)
            .catch((e: unknown) => (data(`\n${e instanceof Error ? e.message : String(e)}\n`), -1))
            .then((code) => to(by, { type: 'pty.exit', pty: id, code }))
          return { pty: id }
        }
        const verb = tmuxVerb(m.argv)
        if ((verb === 'new' || verb === 'attach') && !process.env.DUCKDOCK_MOCK) {
          const me = hostname().replace(/\..*/, '')
          const end = (code: number, why?: string) => {
            by.data.ptys.delete(id)
            if (terms.delete(id)) to(by, { type: 'pty.exit', pty: id, code, ...(why && { why }) })
          }
          const term = openTerm({
            ...m,
            ...(m.host !== 'local'
              && !routeOf(m.host).shell && {
                wire: hostdWire(
                  routeOf(m.host).bridge(m.host, remoteBin(m.host), BRIDGE_ALIVE),
                  m.argv,
                  async () => (await client.call(m.host, 'host.terms', {})).terms,
                ),
              }),
            by: me,
            env: localeOf(m.host),
            data: (b) => sendFrame(by, ptyFrame(id, b)),
            size: (cols, rows, who) =>
              to(by, { type: 'pty.size', pty: id, cols, rows, ...(who && who !== me && { by: who }) }),
            exit: end,
            room: () => by.getBufferedAmount() <= TERM_MAX,
          })
          terms.set(id, term)
          by.data.ptys.add(id)
          if (!pages.has(by)) closePtys(by) // its page went while it opened
          return { pty: id }
        }
        const eof = Promise.withResolvers<void>()
        // mock: never ssh or tmux (mock hosts and paths aren't real). Agent logins, installs and updates print and exit (codex
        // fails; a login asks to open a page first, as its CLI would through the shims), `tmux new` is a plain shell in
        // a temp dir, other tmux commands report "no session".
        const mock = !!process.env.DUCKDOCK_MOCK
        // A page that does not keep up with this PTY (its queue past PTY_MAX): this PTY ends, with the reason, before the
        // queue reaches the limit and sendFrame cuts the socket with all its PTYs.
        const out = (b: Uint8Array) => {
          if (!ptys.has(id)) return
          if (by.getBufferedAmount() <= PTY_MAX) return sendFrame(by, ptyFrame(id, b))
          ptys.delete(id) // its exit below sends no second pty.exit
          by.data.ptys.delete(id)
          void relay?.close() // its fallback asks no more
          kill(p)
          to(by, { type: 'pty.exit', pty: id, code: -1, reason: 'overflow' })
        }
        // The UI asks how to open a login's URL, and answers with url.open; none once the PTY ended.
        const relay = m.relay
          ? hostLogin(
              m.host,
              m.argv,
              out,
              undefined,
              mock ? undefined : loginLog,
              (url) => void (ptys.has(id) && to(by, { type: 'openAsk', host: m.host, pty: id, url })),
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
              )
              || [upgradeCmd('cask'), upgradeCmd('formula')].some((a) => a[2] === m.argv[2]) // the script; a package is an argument
            ? [
                'sh',
                '-c',
                `echo "[mock] $0 $*"; ${relay ? "sleep 1; printf '\\033]1337;DuckdockOpen=https://example.com/login/mock\\007'; " : ''}sleep 3; exit ${m.argv[0] === 'codex' ? 1 : 0}`,
                ...m.argv,
              ]
            : tmuxVerb(m.argv)
              ? tmuxVerb(m.argv) === 'new'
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
        by.data.ptys.add(id)
        if (!pages.has(by)) closePtys(by) // its page went while it opened
        relay?.attach(() => kill(p))
        void exitOf(p).then(async (code) => {
          await Promise.race([eof.promise, Bun.sleep(500)]) // flush output; a background job may hold the pty open
          if (relay) await relay.close()
          relays.delete(id)
          by.data.ptys.delete(id)
          if (ptys.delete(id)) to(by, { type: 'pty.exit', pty: id, code: code ?? -1 }) // -1: exit event lost
        })
        return { pty: id }
      }
      case 'clip.files':
        return clipAtts(m)
      case 'editor.open':
        known(client, m.host)
        return openEditor(m.host, m.dir, m.file, m.editor, m.template)
      case 'selfUpdate.check':
        return checkUpdate()
      case 'loadout.set':
        writeLoadout(m.loadout)
        sent = loadoutNow().s
        return {}
      case 'links.set':
        writeLinks({
          openLinks: m.openLinks,
          openGitLinks: m.openGitLinks,
          hostBrowser: m.hostBrowser,
          browserProfile: m.browserProfile,
          labs: m.labs,
        })
        sendLoadout()
        return {}
      case 'dock.get':
        return dockRead()
      case 'archive.restore':
        known(client, m.to)
        await archive.restore(m.from, m.to)
        return {}
      case 'archive.now':
        known(client, m.host)
        await archive.now(m.host)
        return {}
      case 'dock.set': {
        const dock = patchDock(m.patch, undefined, console.error, m.ifEmpty === true)
        return { dock, failed: (await client.dockChanged?.()) ?? [] }
      }
      case 'trackers.get':
        return trackersView(readTrackers(undefined, false, console.error))
      case 'trackers.set':
        return saveTrackers(patchTrackers(readTrackers(undefined, true, console.error), m.patch), client, tickets)
      case 'trackers.test':
        return tickets.test(m.tracker)
      case 'state.apply':
        return applyState(store, m, stateTo)
      case 'state.lost':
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
        return remotePanel.pair(m.name)
      case 'devices.list':
        return remotePanel.list()
      case 'devices.revoke':
        await remotePanel.revoke(m.device)
        return {}
      case 'remote.status':
        return remotePanel.status()
      case 'remote.set':
        return remotePanel.setOn(m.on)
      case 'remote.move':
        if (m.to !== 'local' && !validAlias(m.to)) throw new Error(`invalid host alias ${JSON.stringify(m.to)}`)
        return remotePanel.move(m.to, log, hubIn(client.hosts()))
      case 'url.open': {
        if (m.url === undefined && m.host !== undefined && m.host !== 'local' && m.pty === undefined) {
          known(client, m.host)
          if (!process.env.DUCKDOCK_MOCK) await hostBrowse(m.host, undefined, undefined, loginLog)
          return { argv: [] }
        }
        const argv = urlArgv(m.url)
        if (m.pty !== undefined) {
          const r = by.data.ptys.has(m.pty) ? relays.get(m.pty) : undefined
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
        if (m.port < 1 || m.port > 65535) throw new Error('invalid port')
        if (m.host === 'local' || process.env.DUCKDOCK_MOCK) return { port: m.port }
        known(client, m.host)
        return hostForward(m.host, m.port, loginLog, m.v6 === true)
      case 'url.unforward':
        hostUnforward(m.forward)
        return {}
    }
  }

  function take(ws: Sock) {
    pages.add(ws)
    ws.data.silence = setTimeout(() => (ws.terminate(), release(ws)), ALIVE.deadMs)
    // First, before the hosts: the db's id (another one reloads the app: its unsent ops were for the old one).
    to(ws, { type: 'state', state: 1, dbId: store.dbId })
    fullState(ws)
    to(ws, { type: 'hosts', seq, hosts: client.hosts() })
    sendLoadout(ws)
    to(ws, { type: 'dock', ...dockRead() }) // a page back after a drop reads it again
    to(ws, { type: 'archive', ...archive.status() })
    // The client's projects date from its connect; a reload re-lists them so hostd re-reads each
    // project file and notifies any trust color that changed since.
    for (const h of client.hosts()) if (h.connected) client.call(h.name, 'project.list', {}).catch(() => {})
  }
  // A page gone: its PTYs and checks with it.
  function release(ws: Sock) {
    if (!pages.delete(ws)) return
    clearTimeout(ws.data.silence)
    closePtys(ws)
    ws.data.checks.forEach((c) => c.abort())
    ws.data.checks.clear()
  }
  async function onFrame(ws: Sock, raw: string | Buffer) {
    if (!pages.has(ws)) return
    const f = readFrame(raw)
    if (!f) return
    if (!('m' in f)) return void (f.id !== undefined && sendFrame(ws, JSON.stringify(errorFrame(f.id, f.error))))
    const { m } = f
    if (!('id' in m)) {
      // Only a pong answers a ping: a page whose other frames still go out (a timer) may hang otherwise.
      if (m.op === 'pong') return void ws.data.silence?.refresh()
      if (m.op === 'ssh.host.check.cancel') return void ws.data.checks.get(m.check)?.abort()
      const term = ws.data.ptys.has(m.pty) ? terms.get(m.pty) : undefined
      if (term)
        return m.op === 'pty.input'
          ? term.input(m.data)
          : m.op === 'pty.resize'
            ? term.resize(m.cols, m.rows)
            : term.close()
      const t = ws.data.ptys.has(m.pty) ? ptys.get(m.pty) : undefined
      if (m.op === 'pty.input') t?.terminal?.write(m.data)
      else if (m.op === 'pty.resize') t?.terminal?.resize(m.cols, m.rows)
      else if (t) kill(t)
      return
    }
    const r: FromServe = await handle(m, ws).then(
      (result) => ({ id: m.id, result }),
      (e) => errorFrame(m.id, e),
    )
    sendFrame(ws, JSON.stringify(r))
  }

  const server = Bun.serve<Page>({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, srv) {
      const origin = req.headers.get('origin')
      const ok = new URL(req.url).searchParams.get('token') === token && (!origin || ORIGIN.test(origin))
      return ok && srv.upgrade(req, { data: { ptys: new Set(), checks: new Map() } })
        ? undefined
        : new Response('forbidden', { status: 403 })
    },
    websocket: {
      maxPayloadLength: 32 << 20, // a session.send with inline images (the clients' go through blobs, a chunk a frame)
      backpressureLimit: BACKPRESSURE,
      open: take,
      close: release,
      message: (ws, raw) => onFrame(ws, raw),
    },
  })
  // ALIVE: each page pinged; one with no pong for deadMs (its silence, a hung window) is closed with its PTYs.
  life.every(ALIVE.pingMs, () => send({ type: 'ping' }), { unref: true })
  life.add(() => pages.forEach((ws) => clearTimeout(ws.data.silence)))

  const shutdown = async () => {
    const all = [...pages]
    pages.clear() // removing hosts below must not reach a page as an empty host list
    all.forEach(closePtys)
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
