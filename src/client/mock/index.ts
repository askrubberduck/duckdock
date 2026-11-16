// In-memory Client for developing the TUI without hostd. Selected with DUCKDOCK_MOCK=1.
import { ttlCache } from '../../cache.ts'
import type {
  AgentEvent,
  AgentKind,
  HostSettings,
  Method,
  Params,
  Project,
  ProjectId,
  Result,
  Session,
  SessionEvent,
  Workspace,
} from '../../protocol.ts'
import { HostError, ONCE, ONCE_MS } from '../../protocol.ts'
import type { Client, ClientUpdate, HostState } from '../types.ts'
import { createFactory } from './factory.ts'
import { createHosts } from './hosts.ts'
import { createHub } from './hub.ts'
import { seedHosts, type Step } from './seed.ts'
import { createSessions } from './sessions.ts'
import { createWorkspaces } from './workspaces.ts'

export type Handlers = { [M in Method]: (host: string, p: Params<M>) => Result<M> }
// What the mock's modules share: the hosts and their lookups, the updates and a call of any handler (Deps), then each
// module's helpers for the others (Ctx), built once below.
export type Deps = {
  hosts: HostState[]
  H(host: string): HostState
  ws(host: string, id: string): Workspace
  proj(host: string, id: string): Project
  emit(u: ClientUpdate): void
  call<M extends Method>(host: string, m: M, p: Params<M>): Result<M>
}
export type Ctx = Deps & {
  // sessions.ts: the chats' events, their scripted turns and timers.
  find(host: string, id: string): { h: HostState; s: Session }
  push(host: string, id: string, e: AgentEvent): void
  play(host: string, id: string, steps: Step[]): void
  turn(host: string, id: string, text: string): Step[]
  events(id: string): SessionEvent[]
  setEvents(id: string, evs: SessionEvent[]): void
  forget(id: string): void
  halt(id: string): void
  // factory.ts: the line's items.
  lineAsk(s: Session, id: string, input: unknown): void
  answered(session: string, ask: string): void
  // hosts.ts: host settings and the agents' usage.
  hostOf(host: string): HostSettings | undefined
  liveUsage(host: string, agent: AgentKind): void
}
export type Seed = ReturnType<typeof seedHosts>

export function createMockClient(): Client {
  const seed = seedHosts(),
    { hosts } = seed
  const listeners = new Set<(u: ClientUpdate) => void>()
  const H = (host: string) => hosts.find((h) => h.name === host)!
  const deps = {
    hosts,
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
    emit: (u) => listeners.forEach((fn) => fn(u)),
    call: (host, m, p) => handlers[m](host, p),
  } satisfies Deps
  // Called only once cx is built below (a call before it throws: cx not yet initialised).
  const mods = (): Ctx => cx
  const { api: factory, ...f } = createFactory(deps, mods)
  const { api: sessions, ...s } = createSessions(deps, mods, seed)
  // server-1 drops for 8s every 60s to exercise the disconnected look.
  const s1 = hosts[1]!
  setInterval(() => {
    s1.connected = false
    deps.emit({ type: 'hosts' })
    setTimeout(() => {
      s1.connected = true
      deps.emit({ type: 'hosts' })
    }, 8000)
  }, 60000)
  const { api: host, ...h } = createHosts(deps, mods, seed)
  const { api: workspaces } = createWorkspaces(deps, mods, seed)
  const { api: hub } = createHub(deps)
  const helpers: Omit<Ctx, keyof Deps> = { ...s, ...f, ...h }
  const cx: Ctx = Object.assign(deps, helpers)
  const handlers: Handlers = { ...host, ...workspaces, ...sessions, ...factory, ...hub }

  const facMarks = new Map<string, string>() // by host: factory.list as last said
  const done = ttlCache<unknown>(ONCE_MS) // as hostd's once: a ONCE call's result by host and rid
  return {
    hosts: () => hosts,
    on(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    async call(host, method, params) {
      await Bun.sleep(30)
      if (!hosts.find((h) => h.name === host)?.connected) throw new HostError('disconnected', `${host} is disconnected`)
      const run = () => (handlers[method] as (h: string, p: typeof params) => Result<typeof method>)(host, params)
      // factory.enqueue runs its rid itself: its hub checked first, as server.ts's before
      const rid = ONCE.includes(method) && method !== 'factory.enqueue' && 'rid' in params ? params.rid : undefined
      const r = rid ? done.once(`${host}\0${rid}`, false, run) : run()
      // As hostd: factory {project} once a factory.* call changed the line (a read changes nothing: no read loop).
      const project = (params as { project?: ProjectId }).project
      if (method.startsWith('factory.') && project) {
        const m = JSON.stringify(handlers['factory.list'](host, {}))
        if (facMarks.get(host) !== m) (facMarks.set(host, m), cx.emit({ type: 'factory', host, project }))
      }
      return r
    },
    async interactive(host, argv) {
      if (argv[1] === 'has-session') return 1 // tmux gone: native reclaims
      if (argv[0] === 'sh' && argv[2]?.includes('VISUAL'))
        return Bun.spawn(argv, { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }).exited // $VISUAL here, as on a host
      return Bun.spawn(['sh', '-c', 'echo "[mock $0] \\$ $*"; sleep 1', host, ...argv], {
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
      }).exited
    },
    async addHost(name) {
      if (!hosts.some((h) => h.name === name))
        hosts.push({ name, connected: true, projects: [], workspaces: [], sessions: [] })
      cx.emit({ type: 'hosts' })
    },
    async removeHost(name) {
      const i = hosts.findIndex((h) => h.name === name)
      if (i >= 0) hosts.splice(i, 1)
      cx.emit({ type: 'hosts' })
    },
  }
}
