// In-memory Client for developing the TUI without hostd. Selected with DUCKDOCK_MOCK=1.
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { nativeOf, termOf, tmuxName } from '../../lib/tmux.ts'
import type {
  AgentEvent,
  AgentId,
  DockSettings,
  FileRef,
  HostSettings,
  HubLines,
  ImageRef,
  Method,
  Params,
  Project,
  ProjectId,
  Result,
  Session,
  SessionEvent,
  SessionId,
  Workspace,
  HostTerm,
} from '../../protocol.ts'
import {
  builderOf,
  type Helper,
  type HelperId,
  HostError,
  hubPlaced,
  inHubEpoch,
  needOf,
  ONCE,
  ONCE_MS,
} from '../../protocol.ts'
import { applyRow } from '../hosts/rows.ts'
import type { Client, ClientUpdate, HostState } from '../types.ts'
import { createAutomations, seedNotes } from './automations.ts'
import { createBots, seedBots } from './bots.ts'
import { createFactory } from './factory.ts'
import { createHelpers, seedHelpers } from './helpers.ts'
import { createHosts } from './hosts.ts'
import { createHub } from './hub.ts'
import { createKits } from './kits.ts'
import { createNotes } from './notes.ts'
import { mockScreen } from './screens.ts'
import { HOME, mockLimits, seedHosts, type Step } from './seed.ts'
import { createSessions } from './sessions.ts'
import { createWorkspaces } from './workspaces.ts'

// A handler answers at once, but tool.terminal's waits, as hostd's does, for its op to start.
type Answer<M extends Method> = M extends 'tool.terminal' ? Promise<Result<M>> : Result<M>
export type Handlers = { [M in Method]: (host: string, p: Params<M>) => Answer<M> }
// What the mock's modules share: the hosts and their lookups, the updates and a call of any handler (Deps), then each
// module's helpers for the others (Ctx), built once below.
export type Deps = {
  hosts: HostState[]
  terms: (HostTerm & { host: string; end?: () => void })[] // the terminals that run; end: lets their clients go
  natives: { host: string; session: SessionId; end?: () => void }[] // the chats' ones; end: its open terminal's
  endNatives(host: string, chats: readonly SessionId[]): void // as hostd's kill: their open terminals end
  H(host: string): HostState
  ws(host: string, id: string): Workspace
  proj(host: string, id: string): Project
  emit(u: ClientUpdate): void
  call<M extends Method>(host: string, m: M, p: Params<M>): Answer<M> // a host's own call of a handler: no once
  wire<M extends Method>(host: string, m: M, p: Params<M>): Answer<M> // a call from off the host (client, hub): once
}
export type Ctx = Deps & {
  // sessions.ts and its sessions-*.ts: the chats' events, their scripted turns and timers.
  find(host: string, id: string): { h: HostState; s: Session }
  push(host: string, id: string, e: AgentEvent): void
  play(host: string, id: string, steps: Step[]): void
  turn(host: string, id: string, text: string, prompt?: boolean): Step[] // prompt false: no user event of its own
  events(id: string): SessionEvent[]
  setEvents(id: string, evs: SessionEvent[]): void
  forget(id: string): void
  halt(id: string): void
  clearQueue(host: string, s: Session): void // hostd's: before a stop's idle, so it drains nothing
  boardChat(host: string, s: Session, note: 'hatch' | 'gone'): void // hostd's quiet line when a chat comes or leaves
  refreshLimits(host: string): void
  dockOf(host: string): DockSettings | undefined
  refeed(host: string): void // Session.feedOff again, after a level of the feed moved
  // factory.ts: the line's items.
  lineAsk(s: Session, id: string, input: unknown): void
  answered(session: string, ask: string): void
  onLine(session: string): boolean
  worksIn(workspace: string): boolean
  needsTree(workspace: string): boolean
  // hosts.ts: host settings and the agents' usage.
  hostOf(host: string): HostSettings | undefined
  envOf(host: string): Record<string, string> // the host's own over the shared one
  labsOn(host: string): boolean
  secretsOf(host: string): Map<string, { at: number; sha: string }>
  sharedOf(host: string): Map<string, { at: number; sha: string }>
  fromHub(host: string): void // throws on a hub's member
  relay(hub: string, member: string): void // the hub's shared settings to a member that joined it
  liveUsage(host: string, agent: AgentId): void
  letGo(host: string, to: string): void // factory.ts: a removed host's keys not started
  hubMembers(host: string): string[] // hub.ts: none, no hub
  joinedTo(hub: string): string[] // the connected members that took its join
  // hub.ts: a member's claim ask before its put (hostd/hub/line.ts ask); refused, thrown.
  hubAsk(member: string, epoch: number, hub: string, origin: string, key: string, placing: boolean): void
  hubDrop(member: string, hub: string, origin: string, key: string): void // its held claim whose put failed: gone
  kitsMoveDir(host: string): void // kits.ts: another kits.dir; throws while the library waits for a hub's move
  // workspaces.ts: the blobs a message's attachments come and go through (hostd's blobs.reader, blobs.hold).
  blobReader(tokens: string[]): {
    take(token: string, at: number, size: number, max: number): Buffer | null
    done(): void
  }
  blobHold(buf: Buffer): string
  helperAt(host: string, id: HelperId, project: ProjectId): Helper // helpers.ts
  talkTurn(host: string, s: Session, text: string, images?: ImageRef[], files?: FileRef[]): Step[]
  syncFolders(center: string): void // after its groups changed
}
export type Seed = ReturnType<typeof seedHosts>

// dock: the client's dock.json (prefs.ts readDock), sent to every host now and on dockChanged, as hosts/conn.ts does.
// db: the mock's own rows, as hostd's DB holds them; a test checks the wire's copies against them. hubLines: what a
// hub sees, read as its next look.
export function createMockClient(
  dock?: () => DockSettings | undefined | null,
  demo = false, // the running app's and TUI's: automations in the library, which a test starts without
): Client & { db(): HostState[]; hubLines(hub: string): HubLines } {
  const seed = seedHosts(),
    { hosts } = seed
  const listeners = new Set<(u: ClientUpdate) => void>()
  const H = (host: string) => hosts.find((h) => h.name === host)!
  // The wire, as hostd's: its modules change their rows in place, as hostd's DB does, and the client gets copies. A
  // row's update carries a copy of it, and hosts() folds those (applyRow) as hosts/conn.ts does. A whole host's update copies
  // that host, and a bare one every host. A snapshot read before an update never changes after it.
  let shown: HostState[] = [] // copied whole once the modules are built (their handles set)
  const publish = (u: ClientUpdate): ClientUpdate => {
    if (u.type !== 'hosts') return u
    if (!u.host) return ((shown = structuredClone(hosts)), u)
    const name = u.host
    if (u.change) {
      const change = structuredClone(u.change)
      shown = shown.map((h) => (h.name === name ? applyRow(h, change) : h))
      return { ...u, change }
    }
    const h = structuredClone(H(name))
    shown = shown.map((x) => (x.name === name ? h : x))
    return u
  }
  const deps = {
    hosts,
    terms: [],
    natives: [],
    endNatives: (host, chats) => {
      const mine = (y: Deps['natives'][number]) => y.host === host && chats.includes(y.session)
      const ends = cx.natives.filter(mine)
      cx.natives.splice(0, Infinity, ...cx.natives.filter((y) => !mine(y)))
      for (const y of ends) y.end?.()
    },
    H,
    ws: (host, id) => {
      const w = H(host).workspaces.find((x) => x.id === id)
      if (!w) throw new Error(`no workspace ${host}/${id}`)
      return w
    },
    proj: (host, id) => {
      const p = H(host).projects.find((x) => x.id === id)
      if (!p) throw new Error(`no project ${id}`)
      return p
    },
    emit: (u) => {
      const v = publish(u)
      listeners.forEach((fn) => fn(v))
    },
    call: (host, m, p) => handlers[m](host, p),
    // As hostd/server/requests.ts's dispatch: a hub's factory.enqueue and factory.release checked before their rid is looked up (its
    // name and epoch the member's, as hostd/hub/member.ts check), then a ONCE call runs once (once.ts). A handler's own calls
    // skip it, as hostd's do: an epic's children are not its rid's.
    wire: (host, m, p) => {
      const q = p as { hub?: string; epoch?: number },
        h = cx.hostOf(host)?.hub
      if (hubPlaced(m, q) && !inHubEpoch(h, q))
        throw new HostError(
          'hub',
          `this host's hub is ${h?.name ?? 'none'} in epoch ${h?.epoch ?? 0}, not ${q.hub} in epoch ${q.epoch ?? 'none'}: refused`,
        )
      const rid = ONCE.includes(m) && 'rid' in p ? p.rid : undefined
      return rid ? once(`${host}\0${rid}`, m, () => handlers[m](host, p)) : handlers[m](host, p)
    },
  } satisfies Deps
  // As once.ts: a rid's result kept as JSON (its retry gets the answer as it was then); past ONCE_MS the result goes and
  // a retry gets kind done, running nothing. A throw keeps nothing: the rid runs again. ran: every rid that ran, kept for
  // good as once.ts keeps its row; only the results are bounded (a result max dropped: its retry gets kind done).
  const done = ttlCache<string>(ONCE_MS, 1000),
    ran = new Set<string>()
  const once = <R>(key: string, m: Method, run: () => R): R => {
    const hit = done.get(key)
    if (hit !== undefined) return (JSON.parse(hit) as { r: R }).r
    if (ran.has(key))
      throw new HostError('done', `${m} ran over ${ONCE_MS / Duration.Day} days ago: its result is gone`)
    const r = run()
    ran.add(key)
    done.set(key, JSON.stringify({ r }))
    return r
  }
  // Called only once cx is built below (a call before it throws: cx not yet initialised).
  const mods = (): Ctx => cx
  const { api: factory, ...f } = createFactory(deps, mods)
  const { api: sessions, ...s } = createSessions(deps, mods, seed)
  // server-1 drops for 8s every 60s to exercise the disconnected look.
  const s1 = hosts[1]!
  setInterval(() => {
    s1.connected = false
    deps.emit({ type: 'hosts', host: s1.name })
    setTimeout(() => {
      s1.connected = true
      deps.emit({ type: 'hosts', host: s1.name })
    }, 8000)
  }, Duration.Minute)
  const { api: host, ...h } = createHosts(deps, mods, seed)
  const { api: workspaces, ...w } = createWorkspaces(deps, mods, seed)
  const { api: hub, ask: hubAsk, drop: hubDrop, hubMembers, joinedTo, lines: hubLines } = createHub(deps, mods)
  const automations = createAutomations(deps, mods)
  const {
    handlers: helperApi,
    helperAt,
    talkTurn,
    seedTalk,
  } = createHelpers(deps, mods, demo ? seedHelpers() : undefined)
  const { api: kits, moveDir: kitsMoveDir } = createKits(deps, mods, demo)
  const helpers: Omit<Ctx, keyof Deps> = {
    ...s,
    ...f,
    ...h,
    ...w,
    hubAsk,
    hubDrop,
    hubMembers,
    joinedTo,
    kitsMoveDir,
    helperAt,
    talkTurn,
  }
  const cx: Ctx = Object.assign(deps, helpers)
  const handlers: Handlers = {
    ...host,
    ...workspaces,
    ...sessions,
    ...factory,
    ...hub,
    ...kits,
    ...automations,
    ...createBots(deps, demo ? seedBots() : undefined),
    ...helperApi,
    ...createNotes(demo ? seedNotes() : undefined),
  }

  const facMarks = new Map<string, string>() // by host: factory.list as last said
  // As hosts/conn.ts: each host's refusal is its own, in failed; none to a hub's member; a hub off line waits (dockWait).
  const syncDock = async () => {
    const d = dock?.()
    if (!d) return []
    return hosts.flatMap((h) => {
      const hub = cx.hubMembers(h.name).length > 0
      if (!hub && cx.hostOf(h.name)?.hub?.name) return []
      const wait = (on: boolean) => {
        if (!!h.dockWait === on) return
        h.dockWait = on || undefined
        cx.emit({ type: 'hosts', host: h.name })
      }
      if (hub && !h.connected) return (wait(true), [])
      try {
        handlers['settings.dock'](h.name, { dock: d })
        wait(false)
        return []
      } catch (e) {
        return [{ host: h.name, error: (e as Error).message }]
      }
    })
  }
  void syncDock()
  if (demo) seedTalk()
  for (const x of hosts) {
    x.machine = cx.call(x.name, 'library.state', {}).id
    x.platform = cx.call(x.name, 'host.info', {}).platform
  }
  shown = structuredClone(hosts)
  return {
    dockChanged: syncDock,
    hosts: () => shown,
    db: () => hosts,
    hubLines,
    on(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async call(host, method, params) {
      await Bun.sleep(30)
      if (!hosts.find((h) => h.name === host)?.connected)
        throw new HostError('disconnected', `${host} is disconnected`, host)
      const r = structuredClone(await Promise.resolve(deps.wire(host, method, params))) as Result<typeof method> // a result as the wire carries it
      // As hostd: factory {project} once a factory.* call changed the line (a read changes nothing: no read loop).
      const project = (params as { project?: ProjectId }).project
      if (method.startsWith('factory.') && project) {
        const l = handlers['factory.list'](host, {}),
          m = JSON.stringify(l)
        if (facMarks.get(host) !== m) {
          facMarks.set(host, m)
          cx.emit({ type: 'factory', host, project })
          // As hostd's Session.owes: a builder chat whose item waits for the human.
          const ss = H(host).sessions
          for (const i of l.items) {
            const s = ss.find((x) => x.id === builderOf(i)?.session)
            if (s) needOf(i) ? (s.owes = true) : delete s.owes
          }
          cx.emit({ type: 'hosts', host }) // its line's chats
        }
      }
      return r
    },
    async interactive(host, argv) {
      if (argv[0] === 'sh' && argv[2]?.includes('VISUAL'))
        return Bun.spawn(argv, { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit', env: process.env }).exited // $VISUAL here, as on a host: Bun's spawn has the env as at start, not as set since
      return Bun.spawn(['sh', '-c', 'echo "[mock $0] \\$ $*"; sleep 1', host, ...argv], {
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
      }).exited
    },
    screen: mockScreen,
    // An echo: no tmux on its hosts. exit ends it.
    terminal({ host, argv, data, exit }) {
      const x = termOf(tmuxName(argv))
      const session = nativeOf(tmuxName(argv))
      const mine = (y: Deps['natives'][number]) => y.host === host && y.session === session
      if (session && !cx.natives.some(mine)) cx.natives.push({ host, session })
      let at = x && cx.terms.find((y) => y.host === host && y.workspace === x.workspace && y.n === x.n)
      if (x && !at)
        cx.terms.push((at = { ...x, id: crypto.randomUUID(), host, name: 'sh', busy: false, at: Date.now() }))
      let line = '',
        done = false
      const end = (code: number) => {
        if (!done) ((done = true), exit(code))
      }
      const own = at ?? (session && cx.natives.find(mine))
      if (own) {
        const before = own.end
        own.end = () => (before?.(), end(0)) // its session killed or moved: each attached client ends
      }
      const say = (s: string) => data(new TextEncoder().encode(s))
      setTimeout(() => done || say(`[mock ${host}] ${tmuxName(argv)}\r\n$ `)) // after serve's answer
      return {
        input(s) {
          if (done) return
          line += s
          if (!line.includes('\r')) return say(s)
          if (line.trim() === 'exit') {
            cx.terms.splice(
              0,
              Infinity,
              ...cx.terms.filter((y) => !(y.host === host && x && y.workspace === x.workspace && y.n === x.n)),
            )
            cx.natives.splice(0, Infinity, ...cx.natives.filter((y) => !mine(y)))
            return end(0)
          }
          line = ''
          say('\r\n$ ')
        },
        resize() {},
        close: () => end(-1),
      }
    },
    // As serve's mock PTY: it says what it would run, then succeeds.
    async hidden(host, argv, onData) {
      await new Promise((r) => setTimeout(r, 1000 / mockLimits.speed)) // its output after serve's answer, as a real run's
      onData(`[mock ${host}] $ ${argv.join(' ')}\n`)
      return 0
    },
    async addHost(name) {
      if (!hosts.some((h) => h.name === name))
        hosts.push({
          name,
          home: HOME(name),
          connected: true,
          projects: [],
          workspaces: [],
          sessions: [],
        })
      H(name).machine = cx.call(name, 'library.state', {}).id
      cx.emit({ type: 'hosts' })
    },
    async removeHost(name) {
      const i = hosts.findIndex((h) => h.name === name)
      if (i >= 0) hosts.splice(i, 1)
      cx.emit({ type: 'hosts' })
    },
  }
}
