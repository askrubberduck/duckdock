import type { ClipboardFiles } from '../client-schema.ts'
import { t } from '../i18n/index.ts'
// Client over `duckdock serve` (wire.ts), for the web UI and tests. Browser-safe: global WebSocket only.
// A dropped socket rejects pending calls (never retried) and reconnects with backoff; what a chat missed
// meanwhile its store reads again (store.ts).
import { type DockSettings, HostError, type Method, type Params, type Result } from '../protocol.ts'
import type { ArchiveStatus, WorkspaceId } from '../protocol.ts'
import type { PushKinds, RemoteAddr } from '../serve-schema.ts'
import type { Device } from '../serve/devices.ts'
import type { Moved } from '../serve/panel.ts'
import type { Prep } from '../serve/prep.ts'
import type { RemoteStatus } from '../serve/remote-cli.ts'
import {
  type FromServe,
  type Issued,
  PROTOCOL,
  readPtyFrame,
  REVOKED,
  type SshAlias,
  type SshHost,
  type SshKey,
  type ToServe,
} from '../serve/wire.ts'
import type { Created, Status, TicketList, TicketView, Tracker, TrackersPatch, TrackersView } from '../tickets.ts'
import type { LocalAtt } from './clip-files.ts'
import type { CheckStep } from './deploy.ts'
import { applyRow } from './host-rows.ts'
import type { Batch } from './journal.ts'
import type { Slot } from './models.ts'
import type { CopyOpts, CopyResult, MoveChatOpts, MoveChatResult, MoveOpts, MoveResult } from './move.ts'
import type { DockRead, Links, WayId } from './prefs.ts'
import type { SocketLike } from './rtc-socket.ts'
import type { MoveOk } from './scope.ts'
import type { SetupSelection } from './setup-kit.ts'
import {
  type Client,
  type ClientUpdate,
  type HostState,
  type Passthrough,
  passes,
  type Screen,
  type SelfUpdate,
} from './types.ts'

type Req = ToServe extends infer T ? (T extends { id: number } ? Omit<T, 'id'> : never) : never
export interface Pty {
  write(data: string): void
  resize(cols: number, rows: number): void
  close(): void
}

// serve is down (disconnected): changes.tsx skips these quietly; the store folds their notices into its standing one.
export const offline = () => new HostError('disconnected', t('bar.offline'))

export const wsLimits = { retryMs: 250 } // the reconnect backoff's start

// remote: serve --remote's socket, a paired device's (its token as the subprotocol, or socket: rtc-socket.ts's); revoked: its device was revoked,
// no more retries; paired: whether the token still pairs, asked when a connection attempt fails.
// remote.up: each time a paired device's socket opens (the first time and every reconnect).
export function createWsClient(
  url: string,
  remote?: {
    token: string
    revoked: () => void
    paired: () => Promise<boolean>
    up?: () => void
    socket?: () => SocketLike
  },
) {
  let sock: SocketLike | null = null
  let hosts: HostState[] = []
  let archive: Record<string, ArchiveStatus> = {} // serve's last archive update
  let root = '' // its archive's root dir there
  let id = 0
  let stopped = false
  let delay = wsLimits.retryMs
  let upAt = 0 // when the socket opened
  let flapped = false // the last socket closed within 1 s of opening: counts as a failed attempt
  let reconnecting: Promise<void> | null = null
  let log = (_: string) => {}
  const checks = new Map<number, (s: CheckStep) => void>() // by its id: a check's frames never reach another's
  let checkId = 0
  const pending = new Map<number, { res: (r: unknown) => void; rej: (e: Error) => void }>()
  const listeners = new Set<(u: ClientUpdate) => void>()
  const emit = (u: ClientUpdate) => listeners.forEach((fn) => fn(u))
  const ptys = new Map<
    number,
    {
      onData: (b: Uint8Array) => void
      onExit: (code: number, reason?: 'overflow' | 'offline', why?: string) => void
      onSize?: (cols: number, rows: number, by?: string) => void
    }
  >()
  const screens = new Map<number, { onData: (b: Uint8Array) => void; onExit: () => void }>()
  const send = (m: ToServe) => sock?.send(JSON.stringify(m))
  // R: the op's result, as its caller declares it (wire.ts says each op's).
  const rpc = <R>(m: Req) =>
    new Promise<R>((res, rej) => {
      if (!sock) return rej(offline())
      pending.set(++id, { res: (r) => res(r as R), rej })
      send({ ...m, id } as ToServe)
    })

  let seq = 0 // the last host-state frame's (wire.ts)
  const passed = (m: FromServe): m is Extract<FromServe, { type: Passthrough }> => 'type' in m && passes(m.type)
  const onMessage = (ws: SocketLike, e: MessageEvent) => {
    if (e.data instanceof ArrayBuffer) {
      const { pty, data } = readPtyFrame(new Uint8Array(e.data))
      return void (ptys.get(pty) ?? screens.get(pty))?.onData(data)
    }
    const m = JSON.parse(e.data) as FromServe
    if (!('type' in m)) {
      // a reply (an output update has an id too)
      const p = pending.get(m.id)
      pending.delete(m.id)
      if ('error' in m)
        p?.rej(
          m.kind
            ? new HostError(
                m.kind,
                m.kind === 'refused' ? t('devices.refused', { what: m.what ?? '' }) : m.error,
                m.host,
              )
            : new Error(m.error),
        )
      else p?.res(m.result)
    } else if (m.type === 'hosts') {
      seq = m.seq
      hosts = m.hosts
      emit({ type: 'hosts' })
    } else if (m.type === 'host' || m.type === 'row') {
      // A frame lost on the way (serve dropped a send): the reconnect's snapshot mends it. Till then all are off by one.
      if (m.seq !== seq + 1) return void ws.close()
      seq = m.seq
      if (m.type === 'row') {
        hosts = hosts.map((h) => (h.name === m.host ? applyRow(h, m.change) : h))
        emit({ type: 'hosts', host: m.host, change: m.change })
      } else {
        const { host } = m
        hosts = hosts.some((h) => h.name === host.name)
          ? hosts.map((h) => (h.name === host.name ? host : h))
          : [...hosts, host]
        emit({ type: 'hosts', host: host.name })
      }
    } else if (m.type === 'archive') {
      archive = m.hosts
      root = m.root
      emit(m)
    } else if (
      m.type === 'event'
      || passed(m)
      || m.type === 'loadout'
      || m.type === 'dock'
      || m.type === 'openAsk'
      || m.type === 'state'
    )
      emit(m)
    else if (m.type === 'ping') send({ op: 'pong' })
    else if (m.type === 'log') log(m.text)
    else if (m.type === 'check') checks.get(m.check)?.(m)
    else if (m.type === 'pty.size') ptys.get(m.pty)?.onSize?.(m.cols, m.rows, m.by)
    else if (m.type === 'pty.exit') {
      ptys.get(m.pty)?.onExit(m.code, m.reason, m.why)
      ptys.delete(m.pty)
      emit({ type: 'ptyExit', pty: m.pty })
    } else if (m.type === 'screen.exit') {
      screens.get(m.screen)?.onExit()
      screens.delete(m.screen)
    }
  }

  const open = () =>
    new Promise<void>((res, rej) => {
      const ws: SocketLike = remote?.socket?.() ?? new WebSocket(url, remote && [PROTOCOL, remote.token])
      ws.binaryType = 'arraybuffer'
      ws.onmessage = (e) => onMessage(ws, e)
      // Given up while it was opening.
      ws.onopen = () => (stopped ? ws.close() : ((sock = ws), (upAt = Date.now()), res(), remote?.up?.()))
      ws.onclose = (e) => {
        if (sock !== ws) {
          // A refused upgrade reaches the page as a bare 1006, the same as the Mac being away: a device revoked while its
          // socket was down (a suspended PWA) asks whether it still pairs, else it would retry into a 403 forever.
          if (remote)
            void remote.paired().then(
              (ok) => !ok && !stopped && ((stopped = true), remote.revoked()),
              () => {},
            )
          return rej(new Error(`cannot connect to ${url}`))
        }
        sock = null
        for (const p of pending.values()) p.rej(offline())
        pending.clear()
        for (const [pty, p] of ptys) (p.onExit(-1, 'offline'), emit({ type: 'ptyExit', pty })) // serve kills a UI's PTYs with its socket; a hidden run (duckdock's own update) runs on
        ptys.clear()
        screens.forEach((s) => s.onExit()) // serve closes them with the socket
        screens.clear()
        hosts = hosts.map((h) => ({ ...h, connected: false }))
        emit({ type: 'hosts' })
        if (remote && e.code === REVOKED.code) return void ((stopped = true), remote.revoked())
        flapped = Date.now() - upAt < 1000
        if (!flapped) delay = wsLimits.retryMs
        if (!stopped) void reconnect()
      }
    })

  let skip: (() => void) | null = null // the backoff's wait, cut short
  const backoff = async () => {
    await new Promise<void>((r) => {
      const tm = setTimeout(r, delay)
      skip = () => (clearTimeout(tm), r())
    })
    skip = null
    delay = Math.min(delay * 2, 5000)
  }
  // A paired device's page back (the phone woke, its network returned): the next try now, not after the backoff's wait.
  // stopped: revoked; it does not retry by itself.
  const wake = () => {
    if (sock || stopped || document.hidden) return
    delay = wsLimits.retryMs
    skip ? skip() : void reconnect()
  }
  if (remote && typeof document !== 'undefined')
    (document.addEventListener('visibilitychange', wake), addEventListener('online', wake))
  const reconnect = () =>
    (reconnecting ??= (async () => {
      stopped = false
      if (!sock && flapped) await backoff()
      flapped = false
      while (!sock && !stopped) await open().catch(backoff)
    })().finally(() => {
      reconnecting = null
      if (!sock && !stopped) void reconnect() // dropped again meanwhile: its onclose found us still busy
    }))

  const client = {
    ready: open(), // first connection; rejects (no retry) if serve refuses it
    hosts: () => hosts,
    archive: () => archive,
    archiveRoot: () => root,
    on(fn: (u: ClientUpdate) => void) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    call<M extends Method>(host: string, method: M, params: Params<M>): Promise<Result<M>> {
      return rpc({ op: 'call', host, method, params })
    },
    async interactive(): Promise<number> {
      throw new Error('interactive() is not available over serve; use openPty')
    },
    async addHost(alias: string, onLog: (s: string) => void = () => {}, raw?: string, user?: boolean) {
      log = onLog // ponytail: one log sink; concurrent host.adds share it
      await rpc({ op: 'host.add', alias, raw, user })
    },
    // Runs in serve (move.ts); progress lines go to onLog.
    moveWorkspace(from: string, to: string, o: MoveOpts, onLog: (s: string) => void = () => {}): Promise<MoveResult> {
      log = onLog
      return rpc({ op: 'workspace.move', from, to, ...o })
    },
    moveChat(
      from: string,
      to: string,
      o: MoveChatOpts,
      onLog: (s: string) => void = () => {},
    ): Promise<MoveChatResult> {
      log = onLog
      return rpc({ op: 'chat.move', from, to, ...o })
    },
    copyChat(from: string, to: string, o: CopyOpts, onLog: (s: string) => void = () => {}): Promise<CopyResult> {
      log = onLog
      return rpc({ op: 'chat.copy', from, to, ...o })
    },
    sshAliases: (): Promise<SshAlias[]> => rpc({ op: 'ssh.aliases' }),
    sshHost: (alias: string): Promise<SshHost> => rpc({ op: 'ssh.host.get', alias }),
    setSshHost: (alias: string, raw: string): Promise<unknown> => rpc({ op: 'ssh.host.set', alias, raw }),
    sshKeys: (): Promise<SshKey[]> => rpc({ op: 'ssh.keys' }),
    newSshKey: (name: string): Promise<{ path: string }> => rpc({ op: 'ssh.key.new', name }),
    sshKeyLogin: (target: { alias?: string; raw?: string }, key: string): Promise<{ argv: string[] }> =>
      rpc({ op: 'ssh.key.login', key, ...target }),
    prepArgv: (target: { alias?: string; raw?: string }, prep: Prep): Promise<{ argv: string[] }> =>
      rpc({ op: 'host.prep', prep, ...target }),
    tailnetName: (alias: string): Promise<{ name: string | null }> => rpc({ op: 'host.tailnet', alias }),
    setupKit: (sel: SetupSelection, name: string): Promise<{ toml: string }> => rpc({ op: 'kit.setup', sel, name }),
    trustSsh: (target: { alias?: string; raw?: string }, key: string): Promise<unknown> =>
      rpc({ op: 'ssh.host.trust', key, ...target }),
    // Check connection's steps go to onStep; resolves to whether every step passed. signal: its UI gone, serve kills its ssh.
    checkSsh(
      target: { alias?: string; raw?: string },
      onStep: (s: CheckStep) => void,
      signal?: AbortSignal,
    ): Promise<boolean> {
      const check = ++checkId
      checks.set(check, onStep)
      const cancel = () => (checks.delete(check), send({ op: 'ssh.host.check.cancel', check }))
      signal?.addEventListener('abort', cancel, { once: true })
      return rpc<{ ok: boolean }>({ op: 'ssh.host.check', check, ...target })
        .then((r) => r.ok)
        .finally(() => (checks.delete(check), signal?.removeEventListener('abort', cancel)))
    },
    async reconnectHost(alias: string) {
      await rpc({ op: 'host.reconnect', alias })
    },
    async removeHost(alias: string) {
      await rpc({ op: 'host.rm', alias })
    },
    async enableHost(alias: string, on: boolean) {
      await rpc({ op: 'host.enable', alias, on })
    },
    async openPty(
      host: string,
      argv: string[],
      cols: number,
      rows: number,
      onData: (b: Uint8Array) => void,
      onExit: (code: number, reason?: 'overflow' | 'offline', why?: string) => void,
      relay?: boolean,
      onSize?: (cols: number, rows: number, by?: string) => void,
    ): Promise<Pty> {
      const { pty } = await rpc<{ pty: number }>({ op: 'pty.open', host, argv, cols, rows, relay })
      ptys.set(pty, { onData, onExit, onSize })
      return {
        write: (data) => send({ op: 'pty.input', pty, data }),
        resize: (cols, rows) => send({ op: 'pty.resize', pty, cols, rows }),
        close: () => send({ op: 'pty.close', pty }),
      }
    },
    // A workspace's screen; onData: the stream's bytes. onExit: it ended, by close too or with serve's socket.
    async openScreen(
      host: string,
      params: Params<'screen.attach'>,
      onData: (b: Uint8Array) => void,
      onExit: () => void,
    ): Promise<Screen> {
      const { screen } = await rpc<{ screen: number }>({ op: 'screen.open', host, ...params })
      screens.set(screen, { onData, onExit })
      return {
        input: (input) => send({ op: 'screen.input', screen, input }),
        close: () => send({ op: 'screen.close', screen }),
      }
    },
    // serve's Client.hidden (pty.open hidden): no terminal there, its output as pty frames, decoded.
    async hidden(host: string, argv: string[], onData: (s: string) => void) {
      const dec = new TextDecoder()
      const done = Promise.withResolvers<number>()
      const { pty } = await rpc<{ pty: number }>({ op: 'pty.open', host, argv, cols: 0, rows: 0, hidden: true })
      ptys.set(pty, { onData: (b) => onData(dec.decode(b, { stream: true })), onExit: done.resolve })
      return done.promise
    },
    clipFiles(selection: ClipboardFiles): Promise<{ atts: LocalAtt[]; why: string }> {
      return rpc({ op: 'clip.files', ...selection })
    },
    openEditor(
      host: string,
      dir: string,
      file?: string,
      editor?: 'code' | 'zed' | 'custom',
      template?: string,
    ): Promise<{ argv: string[]; fallback: boolean }> {
      return rpc({ op: 'editor.open', host, dir, file, editor, template })
    },
    openUrl(url: string | undefined, via: { pty?: number; host?: string } = {}): Promise<{ argv: string[] }> {
      return rpc({ op: 'url.open', url, ...via })
    },
    openHtml(host: string, ws: WorkspaceId, path: string): Promise<{ url: string }> {
      return rpc({ op: 'html.open', host, ws, path })
    },
    forwardPort(host: string, port: number, v6?: boolean): Promise<{ port: number; id?: number }> {
      return rpc({ op: 'url.forward', host, port, ...(v6 && { v6 }) })
    },
    unforwardPort(forward: number): Promise<unknown> {
      return rpc({ op: 'url.unforward', forward })
    },
    setLinks(links: Links): Promise<unknown> {
      return rpc({ op: 'links.set', ...links })
    },
    // serve's dock.json, as the settings forms show it; its changes come as dock updates.
    getDock: (): Promise<DockRead> => rpc({ op: 'dock.get' }),
    // A merge patch into serve's dock.json (the app layer); answers once the connected hosts have it.
    setDock: (
      patch: unknown,
      ifEmpty?: boolean,
    ): Promise<{ dock: DockSettings; failed: { host: string; error: string }[] }> =>
      rpc({ op: 'dock.set', patch, ifEmpty }),
    archiveNow: (host: string): Promise<unknown> => rpc({ op: 'archive.now', host }),
    archiveRestore: (from: string, to: string): Promise<unknown> => rpc({ op: 'archive.restore', from, to }),
    checkUpdate: (): Promise<SelfUpdate | null> => rpc({ op: 'selfUpdate.check' }),
    setLoadout: (loadout: Slot[]): Promise<unknown> => rpc({ op: 'loadout.set', loadout }),
    stateApply: (b: Batch): Promise<{ hi: number; revs: Record<string, number> } | { busy: true }> =>
      rpc({ op: 'state.apply', by: b.client, from: b.from, ops: b.ops }),
    lostText: (lost: number): Promise<{ text: string | null }> => rpc({ op: 'state.lost', lost }),
    // serve's trackers.json and the tickets it reaches (tickets.ts).
    tickets: {
      config: (): Promise<TrackersView> => rpc({ op: 'trackers.get' }),
      configure: (patch: TrackersPatch): Promise<TrackersView> => rpc({ op: 'trackers.set', patch }),
      test: (tracker: Tracker): Promise<{ user: string }> => rpc({ op: 'trackers.test', tracker }),
      list: (origin?: string, refresh?: boolean): Promise<TicketList> => rpc({ op: 'tickets.list', origin, refresh }),
      view: (key: string, origin?: string, refresh?: boolean, tracker?: Tracker): Promise<TicketView> =>
        rpc({ op: 'ticket.view', key, origin, refresh, tracker }),
      statuses: (key: string, origin?: string, tracker?: Tracker): Promise<Status[]> =>
        rpc({ op: 'ticket.statuses', key, origin, tracker }),
      comment: (key: string, text: string, origin?: string, tracker?: Tracker): Promise<{ id: string }> =>
        rpc({ op: 'ticket.comment', key, text, origin, tracker }),
      move: (key: string, status: string, origin?: string, tracker?: Tracker): Promise<{ state: string }> =>
        rpc({ op: 'ticket.move', key, status, origin, tracker }),
      create: (d: { title: string; body: string; parent?: string }, origin?: string): Promise<Created> =>
        rpc({ op: 'ticket.create', ...d, origin }),
      edit: (
        key: string,
        e: { title?: string; body?: string },
        origin?: string,
        was?: { title: string; body: string },
        tracker?: Tracker,
      ): Promise<{}> => rpc({ op: 'ticket.edit', key, ...e, origin, was, tracker }),
      link: (
        key: string,
        a: { blockedBy: string[]; relates: string[]; unlink: string[] },
        origin?: string,
        tracker?: Tracker,
      ): Promise<{}> => rpc({ op: 'ticket.link', key, ...a, origin, tracker }),
    },
    // The dock's hub (Settings › Hub), set up over serve's ssh.
    hub: {
      check: (hub: string): Promise<{ members: { name: string; ok: boolean; why?: string }[] }> =>
        rpc({ op: 'hub.check', hub }),
      set: (hub: string | null, ok: MoveOk = {}): Promise<{}> => rpc({ op: 'hub.set', hub, ...ok }),
    },
    // serve --remote's paired devices (Settings › Remote access).
    devices: {
      pair: (way?: WayId): Promise<Issued> => rpc({ op: 'devices.pair', way }),
      list: (): Promise<Device[]> => rpc({ op: 'devices.list' }),
      rename: (device: string, name: string): Promise<unknown> => rpc({ op: 'devices.rename', device, name }),
      revoke: (device: string): Promise<unknown> => rpc({ op: 'devices.revoke', device }),
      term: (device: string, on: boolean): Promise<unknown> => rpc({ op: 'devices.term', device, on }),
      screen: (device: string, on: boolean): Promise<unknown> => rpc({ op: 'devices.screen', device, on }),
      status: (): Promise<RemoteStatus> => rpc({ op: 'remote.status' }),
      setOn: (on: boolean): Promise<RemoteStatus> => rpc({ op: 'remote.set', on }),
      addr: (a: RemoteAddr): Promise<RemoteStatus> => rpc({ op: 'remote.addr', ...a }),
      move: (to: string, onLog: (s: string) => void = () => {}): Promise<Moved> => (
        (log = onLog),
        rpc({ op: 'remote.move', to })
      ),
    },
    // serve --remote's Web Push for this device (push.ts).
    push: {
      key: (): Promise<{ key: string }> => rpc({ op: 'push.key' }),
      subscribe: (s: {
        endpoint: string
        p256dh: string
        auth: string
        lang: string
        notify: PushKinds
      }): Promise<unknown> => rpc({ op: 'push.subscribe', ...s }),
      unsubscribe: (): Promise<unknown> => rpc({ op: 'push.unsubscribe' }),
    },
    here: (on: boolean): Promise<unknown> => rpc({ op: 'here', on }),
    reconnect,
    connected: () => sock !== null,
    disconnect() {
      stopped = true
      sock?.close()
    },
  }
  return client satisfies Client
}
