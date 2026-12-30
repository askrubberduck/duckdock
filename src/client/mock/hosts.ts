// The hosts' own: their tools, agents and usage, settings, project trust and secrets.
import { AGENT_TRAITS, isAgent, traitsOf } from '../../agents.ts'
import {
  installCmd,
  installResult,
  isEngineTool,
  launches,
  npmAgentCmd,
  SUDO_EXIT,
  type Updatable,
  updateCmd,
} from '../../install-cmd.ts'
import { envOver } from '../../lib/env-over.ts'
import {
  checkHost,
  checkProject,
  effective,
  fileLayer,
  layersFrom,
  underOf,
  mcpMissing,
  merge,
  originMoved,
  repoApplies,
  repoEnv,
  repoLayer,
  trustColor,
  trustState,
} from '../../node/settings-layers.ts'
import {
  type AcpId,
  type CatalogAgent,
  AGENTS,
  isAcpId,
  agentOn,
  agentSettingsOf,
  atWork,
  channelOf,
  KIT_LOG,
  LOAD_HISTORY,
  OP_DONE,
  TERMINAL_MS,
  TRUST_MODES,
  boxLimits,
} from '../../protocol.ts'
import type {
  AgentId,
  AgentKind,
  AgentUsage,
  DockSettings,
  HostOp,
  HostSettings,
  HostStatus,
  Result,
  Params,
  Project,
  ProjectSettings,
  BoxList,
  BoxRow,
  PeerHost,
  PoolHost,
  SettingsSource,
  ToolStatus,
  Trust,
} from '../../protocol.ts'
import {
  DEFAULT_REMOTE,
  HostError,
  hubJoins,
  hubLeaves,
  keyMoved,
  keyPatch,
  layoutOf,
  SECRET_REF,
  withCharge,
} from '../../protocol.ts'
import { SECRET_NAME } from '../../schema/kit.ts'
import { dockInput, knownDock, parse, quoted } from '../../schema/settings.ts'
import type { Ctx, Deps, Handlers, Seed } from './index.ts'
import { MOCK_REMOTES } from './projects.ts'
import { HOME, mockInstall, modelsOf, providersOf, usageOf, usageReportOf } from './seed.ts'
import { noAgents } from './workspaces-core.ts'

export function createHosts(cx: Deps, mods: () => Ctx, { demo, app, notes, legacy }: Seed) {
  const { proj, emit } = cx
  const usage = new Map<string, AgentUsage>() // "host/agent", once a live update came
  // Project files (no parsing): demo asks for approval, app is approved, legacy is unsafe, notes has none.
  const files = new Map<
    string,
    { source: SettingsSource; text: string; settings: ProjectSettings | null; error?: string; warning?: string }
  >([
    [
      'p1',
      {
        source: 'duckdock',
        text: '[scripts]\nsetup = "bun install"\nrun.dev = { command = "bun run dev", default = true }\nrun.test = { command = "bun test" }\n\n[env]\nLOG_LEVEL = "debug"\n',
        settings: {
          scripts: {
            setup: 'bun install',
            run: { dev: { command: 'bun run dev', default: true }, test: { command: 'bun test' } },
          },
          env: { LOG_LEVEL: 'debug' },
        },
      },
    ],
    [
      'p2',
      {
        source: 'conductor.json',
        text: '{ "scripts": { "setup": "make deps" } }\n',
        settings: { scripts: { setup: 'make deps' } },
      },
    ],
    [
      'p4',
      {
        source: 'duckdock',
        text: '[scripts]\nbogus = "rm -rf /"\n',
        settings: { scripts: {} },
        warning: 'ignored unknown setting project.scripts.bogus',
      },
    ],
  ])
  const approved = new Map<string, string>() // project -> approved hash
  const labs = new Map<string, boolean>() // host -> the Labs' feed as the client sent it
  const hashOf = (id: string) => {
    const f = files.get(id)
    return f ? Bun.hash(`${f.source}\0${f.text}`).toString(16) : null
  }
  const trustOf = (p: Project): Trust => {
    const source = files.get(p.id)?.source ?? null
    const hash = hashOf(p.id)
    return { state: trustState(p.trustMode, hash, approved.get(p.id)), hash, source }
  }
  // Project.layout as hostd's view derives it, again after a layer changed: the gated layers' layout, else by git.
  const relayout = (host: string) => {
    for (const x of cx.H(host).projects) {
      const eff = cx.call(host, 'settings.get', { project: x.id }).effective
      x.layout = layoutOf(x.git, eff.layout)
      if (eff.subchats) x.subchats = true
      else delete x.subchats
      if (eff.feed === false) x.feed = false
      else delete x.feed
    }
    mods().refeed(host) // Project.feed moved its chats' Session.feedOff
    emit({ type: 'hosts', host }) // every project of the host
  }
  const recolor = (host: string, p: Project) => {
    const t = trustOf(p)
    p.trustColor = trustColor(p.trustMode, t.source, t.state)
    emit({ type: 'hosts', host, change: { project: p } })
    return p
  }
  approved.set('p2', hashOf('p2')!)
  legacy.trustMode = 'unsafe'
  ;[demo, app, notes, legacy].forEach((p) => recolor(cx.hosts.find((h) => h.projects.includes(p))!.name, p))

  // Each demo copy's remotes' URLs, its origin's as seeded: what project.setRemote reads back.
  const remoteUrls: Record<string, Record<string, string | null>> = {}

  let logins = 0
  // agent.login's open ones: their cancel, and send when the sign-in takes the page's code
  const signins = new Map<string, { cancel: () => void; send?: (code: string) => void }>()
  const hostSettings = new Map<string, HostSettings>([
    [
      'local',
      {
        env: { GITHUB_TOKEN: '${secret:GITHUB_TOKEN}' },
        agents: {
          codex: { env: { CODEX_API_KEY: '${secret:CODEX_API_KEY}' } },
        },
      },
    ],
  ])
  // The factory line: local's demo runs one, server-1's app is set up with nothing on it, legacy is not set up.
  const localSettings = new Map<string, ProjectSettings>([
    ['local/p1', { factory: { wip: 1, merge: { signoff: 'always' }, release: { test: ['test'], signoff: true } } }],
    ['server-1/p2', { factory: { wip: 2, tasks: { code: [{ agent: 'codex' }] } } }],
  ]) // "host/project"
  const dock = new Map<string, DockSettings>() // by host: the app layer its client sent (settings.dock)
  const group = new Map<string, Params<'settings.group'>>() // by host: its group's env and MCP servers (settings.group)
  // As hostd's settings.ts app: the group's env and MCP servers over dock.json's, once one came.
  const appOf = (host: string): DockSettings => {
    const d = dock.get(host) ?? {},
      g = group.get(host)
    if (!g) return d
    const { env: _e, mcp: _m, ...rest } = d
    return { ...rest, ...g }
  }
  const useRepo = new Set<string>() // "host/project": opted in to the repo layer (settings.useRepo)
  // As hostd's approvedOf: a copy that never had an origin adopts its first; past that, settings.approveOrigin alone.
  const movedOf = (x: Project) => {
    if (!x.approvedOrigin && x.origin) x.approvedOrigin = x.origin
    return originMoved(x.approvedOrigin, x.origin)
  }
  // host -> name -> its time and its value's sha256 (values are dropped): the host's own, and the shared layer
  const secrets = new Map<string, Map<string, { at: number; sha: string }>>(),
    shared = new Map<string, Map<string, { at: number; sha: string }>>()
  const secretsOf = (host: string) => secrets.get(host) ?? secrets.set(host, new Map()).get(host)!
  const sharedOf = (host: string) => shared.get(host) ?? shared.set(host, new Map()).get(host)!
  // As hostd's server/server.ts fromHub: the mock's client is no hub.
  const fromHub = (host: string) => {
    if (hostSettings.get(host)?.hub?.name && !mods().hubMembers(host).length)
      throw new HostError('hub', "this host's kits, secrets, folders and shared settings come from its hub; refused")
  }
  const setLabs = (host: string, board: boolean) => (labs.set(host, board), mods().refeed(host))
  const setDock = (host: string, d: DockSettings) => {
    dock.set(host, d)
    mods().refreshLimits(host)
    relayout(host)
  }
  // As hostd's hub.ts relay: the hub's copy to a member, nothing without one.
  const relay = (hub: string, m: string) => {
    const d = dock.get(hub),
      on = labs.get(hub)
    if (on !== undefined) setLabs(m, on)
    if (d) setDock(m, d)
  }
  const hasSecret = (host: string, n: string) => secretsOf(host).has(n) || sharedOf(host).has(n)
  // Whether an agent's env on the host (the host's, then the agent's) reads: each ${secret:…} it names is set.
  const resolves = (host: string, a: AgentKind) =>
    Object.values(
      envOver({
        shared: repoEnv(appOf(host).env, (n) => hasSecret(host, n)).env,
        host: hostSettings.get(host),
        agent: a,
      }),
    ).every((v) => [...v.matchAll(SECRET_REF)].every((m) => hasSecret(host, m[1]!)))
  // As hostd's host-ops.ts: one queue a host, each op's change to the clients (hostOps). put: what an op installed,
  // found by host.status after it.
  const ops = new Map<string, Map<string, { op: HostOp; log: string }>>()
  const opsOf = (host: string) => ops.get(host) ?? ops.set(host, new Map()).get(host)!
  const opList = (host: string) => [...opsOf(host).values()].map((r) => ({ ...r.op }))
  // One run at a time a host; a front one (tool.terminal) before the queued ones, as hostd's.
  const queues = new Map<string, { f: () => Promise<unknown>; front: boolean }[]>(),
    busy = new Set<string>()
  const enqueue = (host: string, f: () => Promise<unknown>, front = false) => {
    const q = queues.get(host) ?? queues.set(host, []).get(host)!,
      at = front ? q.findIndex((y) => !y.front) : -1
    q.splice(at < 0 ? q.length : at, 0, { f, front })
    void (async () => {
      if (busy.has(host)) return
      busy.add(host)
      // a run starts after its handler returned, as hostd's
      for (let x; (x = q.shift());)
        await Promise.resolve()
          .then(x.f)
          .catch(() => {})
      busy.delete(host)
    })()
  }
  const terms = new Map<string, { run: string; up: boolean; end: (code: number) => void }>() // by host/tool
  // A new op of tool, queued; set: its change to the clients; argv: the hidden one, or the terminal's.
  function newOp(host: string, p: { tool: Updatable; up?: boolean }) {
    const m = opsOf(host)
    m.delete(p.tool)
    const op: HostOp = { key: p.tool, kind: p.up ? 'update' : 'install', tool: p.tool, state: 'queued', at: Date.now() }
    const rec = { op, log: '' }
    m.set(p.tool, rec)
    const set = (x: Partial<HostOp>) => (
      Object.assign(op, x, { at: Date.now() }),
      emit({ type: 'hostOps', host, ops: opList(host) })
    )
    set({})
    const via = p.up ? toolOn(host, p.tool)?.via : undefined
    // the catalog's own: an install where none is set up and the host has a build, an update of a uv one or an archive
    const takes =
      isAcpId(p.tool)
      && (p.up
        ? via?.by === 'uv' || via?.by === 'archive'
        : !isThere(host, p.tool) && !!CATALOG.find((x) => x.id === p.tool)?.by)
    return {
      set,
      say: (s: string) => void (rec.log = (rec.log + s).slice(-KIT_LOG)),
      argv: (hidden: boolean): string[] | null =>
        takes
          ? npmAgentCmd(p.tool.slice(4), '/tmp/out', { hidden })
          : p.up
            ? updateCmd(p.tool, via, { hidden })
            : isAcpId(p.tool)
              ? null
              : installCmd(p.tool, { hidden }),
    }
  }
  const ACP_NEXT = '1.1.0' // an agent over ACP: its update
  const put = new Map<string, Set<Updatable>>()
  // hostd's: gVisor and Apple's container are no tools of host.status, the containers' engine's state has them
  const toolOn = (host: string, t: Updatable): ToolStatus | null | undefined => {
    if (isEngineTool(t)) return putOf(host).has(t) ? { path: t, version: null } : null
    const st = api['host.status'](host)
    return isAcpId(t) ? st.acp[t] : st.tools[t]
  }
  const acpOn = (host: string, a: AcpId, cmd: string): ToolStatus => {
    const pkg = cmd.split('/').at(-1)!,
      path = cmd.startsWith('/') ? cmd : `/usr/local/bin/${cmd}`
    if (launches(cmd)) return { path, version: null }
    const by = CATALOG.find((x) => x.id === a)?.by ?? 'npm',
      via: ToolStatus['via'] = by === 'archive' ? { by } : { by, pkg }
    return { path, version: putOf(host).has(a) ? ACP_NEXT : '1.0.0', via }
  }
  // As hostd's acp-registry.ts: one of each way, one with no build for the host, one with no checksum.
  const CATALOG: CatalogAgent[] = [
    { id: 'acp:gemini', name: 'Gemini CLI', version: '1.0.0', by: 'npm', description: "Google's agent" },
    { id: 'acp:goose', name: 'goose', version: '1.0.0', by: 'archive', description: 'An open source agent' },
    { id: 'acp:cursor', name: 'Cursor', version: '1.0.0', by: 'archive', unverified: true },
    { id: 'acp:fast-agent', name: 'fast-agent', version: '1.0.0', by: 'uv' },
    { id: 'acp:amp-acp', name: 'Amp', version: '1.0.0', by: null },
  ]
  // What a good run left: a catalog's agent is an entry of the host's settings.
  const settled = (host: string, t: Updatable, up: boolean) => {
    const s = hostSettings.get(host) ?? {},
      a = isAcpId(t) && !up ? CATALOG.find((x) => x.id === t) : undefined
    if (a)
      hostSettings.set(host, {
        ...s,
        agents: { ...s.agents, [a.id]: { name: a.name, command: [a.id.slice(4), '--acp'] } },
      })
    else putOf(host).add(t)
  }
  const isThere = (host: string, t: Updatable) => !!toolOn(host, t)
  const putOf = (host: string) => put.get(host) ?? put.set(host, new Set()).get(host)!

  // hostd's containers (hostd/box/box.ts): on this Mac Docker Desktop isolates a sandbox, a Linux host needs gVisor first.
  const boxes = new Map<string, BoxRow[]>()
  const boxesOf = (host: string) => {
    const ago = (h: number) => Date.now() - h * 3_600_000
    const seeded = (): BoxRow[] => [
      ...(cx.hosts.find((h) => h.name === host)?.workspaces ?? []).slice(0, 2).map((w, i) => ({
        ...{ name: w.id, from: '', project: demo.name, workspace: w.id, sandbox: true, disk: 840 * 2 ** 20 },
        ...(i
          ? { state: 'stopped' as const, at: ago(5), cpu: 0, rss: 0 }
          : { state: 'run' as const, at: ago(0), cpu: 186.2, rss: 1.2 * 2 ** 30 }),
      })),
      {
        ...{
          machine: cx.call(cx.hosts.at(-1)!.name, 'library.state', {}).id,
          name: 'a',
          from: 'devbox',
          project: 'duckdock / main',
          sandbox: false,
        },
        ...{ state: 'idle', at: ago(0.1), cpu: 0, rss: 210 * 2 ** 20, disk: 1.9 * 2 ** 30 },
      },
    ]
    return boxes.get(host) ?? boxes.set(host, host === 'local' ? seeded() : []).get(host)!
  }
  const grants = new Map<string, PeerHost[]>()
  const pools = new Map<string, Record<string, { hosts: PoolHost[]; name: string; at: number }>>() // each host's, by who gave the list
  const poolOn = (host: string) => Object.keys(pools.get(host) ?? {}).length > 0
  const poolOf = (host: string) => Object.values(pools.get(host) ?? {}).flatMap((l) => l.hosts)

  const GB = 2 ** 30
  const poolNow = (host: string): Pick<NonNullable<BoxList['pool']>, 'room' | 'runs' | 'more'> => {
    const mine = host === 'local',
      runs = mine
        ? [{ cmd: 'bun run check', from: '', cores: 2, memory: 2 * GB, at: Date.now() - 40_000 }]
        : ['bun run test:ui', 'bun run test:hostd'].map((cmd) => ({
            ...{ cmd, from: 'macbook', cores: 4, memory: 6 * GB, at: Date.now() - 70_000 },
          }))
    const total = mine ? { cores: 9, memory: 12 * GB } : { cores: 11, memory: 24 * GB }
    const left = (k: 'cores' | 'memory') => total[k] - runs.reduce((n, r) => n + r[k], 0)
    const room = { cores: left('cores'), memory: left('memory'), total, running: runs.length, waiting: 0 }
    return { room, runs, more: Math.floor(Math.min(room.cores / 4, room.memory / (6 * GB))) }
  }

  const noLink = (): never => {
    throw new Error('no other hosts in mock mode')
  }
  const api = {
    'box.join': noLink,
    'box.use': noLink,
    'box.check': (host, { to }) => {
      const machine = (h: string) => cx.call(h, 'library.state', {}).id
      const there = cx.hosts.find((h) => machine(h.name) === to.machine)?.name
      if (!there) throw new HostError('disconnected', `${to.name} is not connected`)
      if (![...(grants.get(there) ?? []), ...poolOf(there)].some((x) => x.machine === machine(host)))
        throw new HostError(
          'refused',
          'this host does not run commands for that one: the human chooses it in the chat again',
        )
      return cx.call(there, 'box.list', {}).engine
    },
    'box.grant': (host, { from }) => {
      const had = grants.get(host) ?? []
      grants.set(host, [...had.filter((x) => x.machine !== from.machine), from])
      return { fresh: !had.some((x) => x.machine === from.machine) }
    },
    'box.pool': (host, { set }) => {
      if (set) {
        const { [set.by]: was, ...rest } = pools.get(host) ?? {}
        const next = [...(set.hosts ?? []), ...(was?.hosts ?? []).filter((x) => set.away?.includes(x.name))]
        pools.set(host, set.hosts ? { ...rest, [set.by]: { hosts: next, name: set.name ?? '', at: Date.now() } } : rest)
      }
      return { machine: cx.call(host, 'library.state', {}).id, on: poolOn(host) }
    },
    'box.revoke': (host, p) => {
      grants.set(
        host,
        (grants.get(host) ?? []).filter((x) => x.machine !== p.machine),
      )
      return {}
    },
    'box.list': (host) => ({
      machine: cx.call(host, 'library.state', {}).id,
      hostname: host === 'local' ? 'macbook' : host,
      engine: {
        state: host === 'local' || isThere(host, 'gvisor') ? 'ready' : 'gvisor',
        version: '29.1.3',
        ...(host === 'local' && { apple: isThere(host, 'apple-container') }),
        ...(host === 'local'
          && isThere(host, 'apple-container')
          && hostSettings.get(host)?.box?.apple !== false && { kind: 'apple', version: '1.8.0' }),
      },
      limits: boxLimits(
        hostSettings.get(host)?.box,
        host === 'local' ? { memory: 16, cpus: 10 } : { memory: 32, cpus: 12 },
      ),
      from: grants.get(host) ?? [],
      boxes: boxesOf(host),
      auto: true,
      pool: {
        hosts: poolOf(host),
        by: Object.entries(pools.get(host) ?? {}).map(([by, l]) => ({ ...l, by, hosts: l.hosts.length })),
        give: hostSettings.get(host)?.box?.give !== false,
        ...(poolOn(host) && poolNow(host)),
      },
    }),
    'box.stop': (host, p) => {
      for (const b of boxesOf(host))
        if (b.name === p.name && b.machine === p.machine) Object.assign(b, { state: 'stopped', cpu: 0, rss: 0 })
      return {}
    },
    'box.drop': (host, p) => {
      const l = boxesOf(host)
      if (l.some((b) => b.name === p.name && b.machine === p.machine && b.state === 'run'))
        throw new HostError('busy', 'a command runs there: stop it first')
      l.splice(0, l.length, ...l.filter((b) => b.name !== p.name || b.machine !== p.machine))
      return {}
    },
    'box.run': noAgents,
    'pool.explain': (host, p) => ({
      cmd: p.command,
      heavy: true,
      need: { cores: 4, memory: 6 * 2 ** 30 },
      hosts: [
        { host: '', chosen: !poolOf(host).length, why: { k: 'cores', need: 4, free: 2 } },
        ...poolOf(host).map((x, i) => ({ host: x.name, chosen: !i, why: { k: 'first' as const, sec: 79 } })),
      ],
    }),
    'heavy.start': noAgents,
    'heavy.end': noAgents,
    'host.bootstrap': (host, p) => ({
      ...cx.call(host, 'host.info', {}),
      projects: p.chatsOnly ? [] : cx.call(host, 'project.list', {}),
      workspaces: p.chatsOnly ? [] : cx.call(host, 'workspace.list', {}),
      sessions: cx.call(host, 'session.list', {}),
    }),
    'host.info': (host) => ({
      version: 'mock',
      home: HOME(host),
      machine: cx.call(host, 'library.state', {}).id,
      pid: 0,
      busy: { sessions: cx.H(host).sessions.filter(atWork).length, scripts: 0 }, // the mock runs no scripts
      platform: process.platform,
      tools: {
        git: '2',
        tmux: '3',
        chrome: host === 'local' ? 'Google Chrome 159.0.8154.112' : null,
        adb: null,
        gh: '2.102.0',
        glab: host === 'local' ? '1.50.0' : null,
        codegraph: '0.9.9',
        graphify: null,
        floorplan: '0.6.3',
        claude: '2',
        codex: '0.1',
        opencode: 'opencode v2.0.32',
        antigravity: '1.4.8',
        grok: '1.0.97',
      },
    }),
    // hold: hostd's next start halts every factory line (hostd/server/server.ts); the mock keeps its state over a stop, so at once.
    'host.shutdown': (host, p) => {
      if (p.hold)
        for (const x of cx.H(host).projects)
          if (cx.call(host, 'settings.get', { project: x.id }).effective.factory)
            cx.call(host, 'factory.halt', { project: x.id, on: true })
      return {}
    },
    // one load sample for host.system and host.procs, as hostd's
    'host.system': (host) => ({
      ...cx.call(host, 'host.procs', {}).load,
      hist: cx.call(host, 'host.procs', {}).hist,
      hostname: `${host}.mock`,
      os: 'Mock OS 1.0',
      kernel: '1.0.0',
      arch: 'arm64',
      uptimeS: 86400,
      ips: [{ iface: 'en0', address: '192.168.1.42' }],
      hostd: { version: 'mock', pid: 4242, startedAt: Date.now() - 3600_000 },
    }),
    // hostd, each chat's agent with its MCP server, a script under the first workspace
    'host.procs': (host) => {
      const h = cx.H(host),
        mb = 2 ** 20
      const chats = h.sessions.slice(0, 3).flatMap((x, i) => [
        {
          pid: 5000 + i * 10,
          ppid: 4242,
          name: x.agent,
          cpu: [4.8, 0.3, 0][i]!,
          rss: [330, 140, 90][i]! * mb,
          session: x.id,
        },
        { pid: 5001 + i * 10, ppid: 5000 + i * 10, name: 'duckdock', cpu: 0, rss: 40 * mb },
      ])
      const ws = h.workspaces[0]
      const procs = [
        { pid: 4242, ppid: 1, name: 'duckdock', cpu: 0.1, rss: 88 * mb },
        ...chats,
        ...(ws
          ? [{ pid: 6000, ppid: 4242, name: 'sh', cpu: 0, rss: 2 * mb, script: { workspace: ws.id, name: 'dev' } }]
          : []),
        ...(ws ? [{ pid: 6001, ppid: 6000, name: 'bun', cpu: 0.8, rss: 86 * mb }] : []),
      ]
      const load = {
        cpus: 8,
        cpuModel: 'Mock CPU',
        cpuSpeed: 2400,
        cpuUsage: 0.42,
        ownCpu: procs.reduce((n, r) => n + r.cpu, 0) / 100,
        memTotal: 16 * 2 ** 30,
        memAvailable: 6 * 2 ** 30,
        ownMem: procs.reduce((n, r) => n + r.rss, 0),
        gpu: null,
        disks: [
          { mount: '/', total: 460 * 2 ** 30, free: 10 * 2 ** 30 },
          { mount: '/data', total: 2 * 2 ** 40, free: 0.8 * 2 ** 40 },
        ],
        io: { read: 12.4 * mb, write: 3.1 * mb },
        net: { rx: 1.2 * mb, tx: 240 * 1024 },
      }
      return { procs, load, hist: Array<typeof load>(LOAD_HISTORY).fill(load) }
    },
    'host.load': () => ({}), // its hist stays as host.procs gives it: no load notification
    'host.here': (_host, p) => ({ here: p.on }),
    'git.signing': () => ({ on: true, format: 'ssh', key: '~/.ssh/id_ed25519.pub' }),
    'project.setTrust': (host, p) => {
      const x = proj(host, p.project)
      if (!TRUST_MODES.includes(p.mode)) throw new Error(`mode must be ${quoted(TRUST_MODES)}`)
      x.trustMode = p.mode
      recolor(host, x)
      relayout(host)
      return x
    },
    // As hostd: the remote's URL is the copy's origin (upstream's another repository: approved origin stays). A folder
    // has no remotes.
    'project.setRemote': (host, p) => {
      const x = proj(host, p.project)
      if (p.remote !== null && (!x.git || !MOCK_REMOTES.includes(p.remote)))
        throw new Error(`no remote ${p.remote} in ${x.path}`)
      const urls = (remoteUrls[x.id] ??= { [DEFAULT_REMOTE]: x.origin })
      const r = p.remote ?? DEFAULT_REMOTE
      if (r === DEFAULT_REMOTE) delete x.remote
      else x.remote = r
      x.origin = urls[r] ??= `https://github.com/${r}/${x.name}.git`
      emit({ type: 'hosts', host, change: { project: x } })
      return x
    },
    'agent.models': (host, p) => {
      const cmd = isAcpId(p.agent) ? agentSettingsOf(hostSettings.get(host), p.agent)?.command : undefined
      // an agent over ACP: cursor waits for a sign-in, goose lists none, a program outside /opt does not start
      if (!cmd) return modelsOf(host, p.agent)
      const r = { models: [], fetchedAt: Date.now() }
      if (cmd[0] === 'cursor') return { ...r, error: 'cursor: sign in first', login: ['cursor', 'login'] }
      if (!CATALOG.some((x) => x.id === p.agent) && !cmd[0]!.startsWith('/opt/'))
        return { ...r, error: `${cmd[0]}: no such program` }
      return p.agent === 'acp:gemini'
        ? { ...r, models: [{ id: 'gemini-3.8-pro', name: 'Pro 3.8', efforts: [], isDefault: true }] }
        : r
    },
    'typesafe.models': () => ({ models: ['jev-latest', 'jev-2', 'jev-mini'] }),
    'agent.usage': (host, p) => {
      if (p.refresh) usage.delete(`${host}/${p.agent}`)
      const u = usage.get(`${host}/${p.agent}`) ?? usageOf(host, p.agent),
        a = u.account
      const own = a?.id ? hostSettings.get(host)?.accounts?.[`${p.agent}:${a.id}`] : undefined
      return a && (own?.charge || own?.hidden)
        ? {
            ...u,
            account: {
              ...a,
              billing: withCharge(a.billing, own.charge, Date.now()),
              ...(own.hidden && { hidden: true as const }),
            },
          }
        : u
    },
    // hostd's sign-ins (AGENT_LOGIN). One with a device code (codex): the page and the code; signed in 4 s later
    // unless cancelled. One without (claude): its code page; a code signs it in, "bad" fails as claude says.
    'agent.login': (host, p) => {
      if (!AGENT_TRAITS[p.agent].hostLogin) throw new HostError('refused', `${p.agent} signs in through its CLI`)
      const id = `login-${++logins}`
      let checked: ReturnType<typeof setTimeout> | undefined
      const end = (ok: boolean, error?: string) => (
        clearTimeout(t),
        clearTimeout(checked),
        signins.delete(id),
        emit({ type: 'login', host, id, ok, ...(error && { error }) })
      )
      const paste = !AGENT_TRAITS[p.agent].deviceLogin
      const t = paste ? undefined : setTimeout(() => end(true), 4000)
      signins.set(id, {
        cancel: () => end(false, 'cancelled'),
        ...(paste && {
          send: (code: string) =>
            void (checked = setTimeout(
              () => (code === 'bad' ? end(false, "That code wasn't accepted.") : end(true)),
              800,
            )),
        }),
      })
      if (paste) return { id, url: 'https://claude.ai/oauth/authorize?code=true&client_id=mock', paste: true }
      return p.how === 'device'
        ? { id, url: 'https://auth.openai.com/codex/device', code: 'K7QF-29LM' }
        : { id, url: 'https://auth.openai.com/oauth/authorize?client_id=mock' }
    },
    'agent.loginCode': (_host, p) => {
      const send = signins.get(p.id)?.send
      if (!send) throw new HostError('refused', 'no sign-in that takes a code')
      return (send(p.code), {})
    },
    'agent.loginCancel': (_host, p) => (signins.get(p.id)?.cancel(), {}),
    'usage.report': (host, p) => usageReportOf(host, p, hostSettings.get(host)?.accounts),
    // the Work board's $: ENG-142 over two branches, API-91 on server-1, one branch naming no ticket
    'usage.byBranch': (host) =>
      host === 'local'
        ? [
            { branch: 'eng-142-fix-login-redirect', costUsd: 3.42, turns: 18, estimated: false, unpriced: false },
            { branch: 'eng-142-first-try', costUsd: 0.58, turns: 4, estimated: false, unpriced: false },
            { branch: 'dd/a3f9', costUsd: 1.1, turns: 6, estimated: false, unpriced: false },
          ]
        : [{ branch: 'api-91-retry-failed-payouts', costUsd: 2.07, turns: 11, estimated: true, unpriced: false }], // codex: from the price table
    'agent.providers': (host, p) =>
      AGENT_TRAITS[p.agent].providers ? providersOf(host, hostSettings.get(host)?.agents?.[p.agent]?.env) : [],
    'agent.commands': (_, p) => ({
      commands: traitsOf(p.agent).commands
        ? [
            { name: 'review', description: 'Review the current changes', argumentHint: '[pr]' },
            { name: 'init', description: 'Write an AGENTS.md for this repository' },
          ]
        : [],
      fetchedAt: Date.now(),
    }),
    'host.status': (host): HostStatus => {
      const tools: HostStatus['tools'] = {
        git: { path: '/usr/bin/git', version: 'git version 2.47.0' },
        tmux: { path: '/usr/bin/tmux', version: 'tmux 3.5a' },
        chrome:
          host === 'local'
            ? {
                path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
                version: 'Google Chrome 159.0.8154.112',
              }
            : null,
        adb: null,
        codegraph: {
          path: '/usr/local/bin/codegraph',
          version: '0.9.9',
          via: { by: 'npm', pkg: '@colbymchenry/codegraph' },
        },
        graphify: null,
        floorplan: { path: '/Users/me/.claude/plugins/cache/floorplan/floorplan/0.6.3', version: '0.6.3' },
        glab:
          host === 'local'
            ? { path: '/opt/homebrew/bin/glab', version: 'glab 1.50.0', via: { by: 'brew', pkg: 'glab', cask: false } }
            : null,
        gh:
          host === 'local'
            ? {
                path: '/opt/homebrew/bin/gh',
                version: 'gh version 2.102.0 (2026-09-30)',
                via: { by: 'brew', pkg: 'gh', cask: false },
              }
            : null,
        claude: { path: '/usr/local/bin/claude', version: '2.1.0 (Claude Code)' },
        codex:
          host === 'local'
            ? {
                path: '/opt/homebrew/bin/codex',
                version: 'codex-cli 0.50.0',
                via: { by: 'brew', pkg: 'codex', cask: true },
              }
            : null,
        opencode: host === 'local' ? { path: '/opt/homebrew/bin/opencode', version: 'opencode v2.0.32' } : null,
        antigravity: host === 'local' ? { path: '/opt/homebrew/bin/agy', version: '1.4.8' } : null,
        grok: host === 'local' ? { path: '/opt/homebrew/bin/grok', version: 'grok 1.0.97' } : null,
      }
      const home = HOME(host)
      const files = {
        claude: `${home}/.claude/settings.json`,
        codex: `${home}/.codex/config.toml`,
        opencode: `${home}/.config/opencode/opencode.json`,
        grok: `${home}/.grok/config.toml`,
      }
      const v = (a: AgentKind): [string, string][] => (tools[a] ? [['version', tools[a]!.version!]] : [])
      const st: Omit<HostStatus, 'acp'> =
        host === 'local'
          ? {
              tools,
              agents: {
                claude: {
                  auth: 'ok',
                  detail: 'claude.ai (max)',
                  warning: "ANTHROPIC_API_KEY is set in hostd's environment; it overrides the subscription login",
                  info: [
                    ...v('claude'),
                    ['provider', 'firstParty'],
                    ['login', 'claude.ai (max)'],
                    ['org', 'Example Org'],
                    ['email', 'me@example.com'],
                  ],
                  configFile: files.claude,
                },
                codex: {
                  auth: 'ok',
                  detail: 'Logged in using ChatGPT',
                  info: [...v('codex'), ['login', 'Logged in using ChatGPT']],
                  configFile: files.codex,
                  // its config.toml's forced_login_method = "chatgpt", forced_chatgpt_workspace_id (codexPolicy); as
                  // hostd's policyOf, none while the agent's env names a secret the host lacks
                  ...(resolves(host, 'codex') && { policy: { only: 'login' as const, workspaces: ['ws-example'] } }),
                },
                opencode: {
                  auth: 'missing',
                  detail:
                    'no integrations (duckdock env and secrets are not seen here); run `opencode auth login` on this host',
                  info: [...v('opencode'), ['credentials', '0'], ['envKeys', '0']],
                  configFile: files.opencode,
                },
                antigravity: { auth: 'ok', detail: 'signed in', info: v('antigravity') },
                grok: {
                  auth: 'ok',
                  detail: 'signed in',
                  info: [...v('grok'), ['login', 'grok.com']],
                  configFile: files.grok,
                },
              },
              forges: {
                github: {
                  auth: 'ok',
                  detail: 'octocat',
                  info: [
                    ['version', tools.gh!.version!],
                    ['account', 'octocat'],
                    ['credentials', 'keyring'],
                  ],
                  logins: [{ host: 'github.com', account: 'octocat', source: 'keyring' }],
                },
                gitlab: {
                  auth: 'ok',
                  detail: 'octocat@gitlab.com',
                  info: [
                    ['version', tools.glab!.version!],
                    ['account', 'octocat@gitlab.com'],
                  ],
                  logins: [{ host: 'gitlab.com', account: 'octocat' }],
                },
              },
            }
          : {
              tools,
              agents: {
                claude: {
                  auth: 'missing',
                  detail: 'not logged in; run `claude auth login` on this host',
                  info: v('claude'),
                  configFile: files.claude,
                },
                codex: { auth: 'unknown', detail: 'codex not found' },
                opencode: { auth: 'unknown', detail: 'opencode not found' },
                antigravity: { auth: 'unknown', detail: 'agy not found' },
                grok: { auth: 'unknown', detail: 'grok not found' },
              },
              forges: {
                github: { auth: 'unknown', detail: 'gh not found', logins: [] },
                gitlab: { auth: 'unknown', detail: 'glab not found', logins: [] },
              },
            }
      for (const t of putOf(host))
        if (!isEngineTool(t) && !isAcpId(t)) tools[t] ??= { path: `/usr/local/bin/${t}`, version: '1.0.0' }
      for (const a of AGENTS) if (!agentOn(hostSettings.get(host), a)) st.agents[a].off = true // hostd's hostStatus
      // an agent over ACP: as one installed from npm, unless its command only launches it
      const acp = Object.fromEntries(
        Object.entries(hostSettings.get(host)?.agents ?? {}).flatMap(([a, x]) =>
          isAcpId(a) && x?.command ? [[a, acpOn(host, a, x.command[0]!)]] : [],
        ),
      )
      return { ...st, acp }
    },
    'tool.install': (host, p) => {
      const m = opsOf(host),
        was = m.get(p.tool)
      if (was && !OP_DONE.has(was.op.state)) return { key: p.tool }
      const { set, say, argv } = newOp(host, p)
      const run = async () => {
        set({ state: 'running' })
        const a = argv(true)
        const code = a ? await mockInstall.run(host, a, say).catch((e: Error) => (say(`${e.message}\n`), -1)) : -1
        if (code === SUDO_EXIT) return set({ state: 'password', code })
        if (code === 0) settled(host, p.tool, !!p.up)
        set({ state: installResult(isThere(host, p.tool), code, !!p.up), code })
      }
      enqueue(host, run)
      return { key: p.tool }
    },
    'tool.terminal': (host, p) => {
      const was = opsOf(host).get(p.tool)
      if (was && !OP_DONE.has(was.op.state)) throw new Error(`${p.tool} is still ${was.op.state}`)
      const { set, argv } = newOp(host, p),
        k = `${host}/${p.tool}`
      return new Promise((res, rej) =>
        enqueue(
          host,
          async () => {
            set({ state: 'terminal' })
            const a = argv(false)
            if (!a) {
              rej(new Error(`duckdock: ${p.tool} has no update the way it was installed`))
              return set({ state: 'failed', code: -1 })
            }
            const code = await new Promise<number>((end) => {
              const run = crypto.randomUUID(),
                timer = setTimeout(() => (terms.delete(k), end(-1)), TERMINAL_MS)
              terms.set(k, { run, up: !!p.up, end: (c) => (clearTimeout(timer), end(c)) })
              res({ key: p.tool, run, argv: a })
            })
            set({ state: installResult(isThere(host, p.tool), code, !!p.up), code })
          },
          true,
        ),
      )
    },
    'tool.terminalDone': (host, p) => {
      const k = `${host}/${p.tool}`,
        w = terms.get(k)
      if (w?.run !== p.run) throw new Error(`${p.tool} has no terminal run ${p.run}`)
      terms.delete(k)
      if (p.code === 0) settled(host, p.tool, w.up)
      const state = installResult(isThere(host, p.tool), p.code, w.up)
      w.end(p.code)
      return { state }
    },
    'host.ops': (host) => opList(host),
    'host.opLog': (host, p) => {
      const r = opsOf(host).get(p.key)
      if (!r) throw new Error(`no op ${p.key} on this host`)
      return { text: r.log }
    },
    'host.opDrop': (host, p) => {
      const r = opsOf(host).get(p.key)
      if (r && !OP_DONE.has(r.op.state)) throw new Error(`${p.key} is still ${r.op.state}`)
      if (r) (opsOf(host).delete(p.key), emit({ type: 'hostOps', host, ops: opList(host) }))
      return {}
    },
    'agent.catalog': () => ({ agents: CATALOG, fetchedAt: Date.now() }),
    // channels: as hostd reads them back after it writes the human's (channelOf); an agent's own default is latest.
    'tool.updates': (host): Result<'tool.updates'> => ({
      latest: {
        claude: '2.1.5',
        ...(host === 'local' && { codex: '0.52.0' }),
        ...Object.fromEntries(
          Object.entries(api['host.status'](host).acp ?? {}).flatMap(([a, x]) =>
            x?.via && x.version !== ACP_NEXT ? [[a, ACP_NEXT]] : [],
          ),
        ),
      },
      channels: Object.fromEntries(
        AGENTS.filter((a) => AGENT_TRAITS[a].channel).map((a) => {
          const c = channelOf(appOf(host), hostSettings.get(host) ?? {}, a)
          return [a, { channel: c === 'unset' ? 'latest' : c }]
        }),
      ),
      fetchedAt: Date.now(),
    }),
    'settings.get': (host, p) => {
      const h = hostSettings.get(host) ?? {},
        a = appOf(host),
        run = repoEnv(a.env, (n) => hasSecret(host, n)),
        shared = { ...a, ...(a.env && { env: run.env }) }
      if (!p.project) {
        const missing = mcpMissing(
          { ...a.mcp, ...h.mcp },
          (n) => hasSecret(host, n),
          envOver({ shared: run.env, host: h }),
        )
        return {
          app: a,
          host: h,
          ...(run.missing.length && { sharedMissing: run.missing }),
          effective: effective(h, null, undefined, shared),
          source: null,
          from: layersFrom(h, null, undefined, a),
          ...(poolOn(host) && { pool: true as const }),
          ...(Object.keys(missing).length && { mcpMissing: missing }),
        }
      }
      const x = proj(host, p.project)
      const f = files.get(x.id)
      const trust = trustOf(x)
      const local = localSettings.get(`${host}/${p.project}`) ?? {}
      const trusted = x.trustMode !== 'unsafe' && trust.state === 'trusted'
      const gated = trusted ? f?.settings : null
      const opted = useRepo.has(`${host}/${x.id}`)
      // as hostd's layers: a trusted or opted-in copy's only, at its approved origin, its env without a missing secret
      const moved = movedOf(x)
      const stored = repoLayer(a, x.approvedOrigin)
      const own =
        repoApplies(x.trustMode, trust.state, opted) && !moved && stored
          ? repoEnv(stored.env, (n) => hasSecret(host, n))
          : null
      const repo = own ? { ...stored, ...(stored!.env && { env: own.env }) } : undefined
      return {
        app: a,
        host: h,
        ...(stored && { repo: stored }),
        ...(stored && !repo && { repoHeld: true as const }),
        ...(opted && { useRepo: true as const }),
        ...(moved && { originChanged: moved }),
        ...(own?.missing.length && { repoMissing: own.missing }),
        ...(run.missing.length && { sharedMissing: run.missing }),
        local,
        effective: effective(h, gated, local, shared, repo),
        under: underOf(h, gated, a, repo),
        source: f?.source ?? null,
        trust,
        ...(f && { fileText: f.text }),
        ...(f?.error && { error: f.error }),
        ...(fileLayer(f?.settings) && { file: fileLayer(f?.settings) }),
        from: layersFrom(h, gated, local, a, repo),
        ...(f?.warning && { warning: f.warning }),
        ...(x.id === 'p1'
          && trust.state !== 'trusted' && { warning: 'branchPrefix ignored: must be a valid git ref prefix' }),
      }
    },
    'settings.setHost': (host, p) => {
      const v = checkHost(merge(hostSettings.get(host) ?? {}, p.patch)),
        was = hostSettings.get(host)?.kits?.dir
      // As hostd's library move; the mock keeps no folders, so it cannot refuse a target that holds a library.
      if (v.kits?.dir !== was) mods().kitsMoveDir(host)
      hostSettings.set(host, v)
      mods().refreshLimits(host)
      // as hostd: the kits' redo (a group moved: its content goes, the old group's leaves)
      emit({ type: 'kits', host, library: !!p.patch && typeof p.patch === 'object' && 'kits' in p.patch })
      return v
    },
    'settings.labs': (host, p) => {
      fromHub(host)
      setLabs(host, p.board)
      mods()
        .joinedTo(host)
        .forEach((m) => relay(host, m))
      return {}
    },
    'settings.dock': (host, p) => {
      const d = knownDock(parse(dockInput, p.dock, 'dock')).dock // hostd/server/server.ts dispatch's parse, then hostd's setDock
      fromHub(host)
      setDock(host, d)
      mods()
        .joinedTo(host)
        .forEach((m) => relay(host, m))
      return {}
    },
    // As hostd's setGroup: an empty env or mcp goes. No limits refreshed (the human, 2026-12-05).
    'settings.group': (host, p) => {
      fromHub(host)
      const full = (t: object | undefined) => !!t && Object.keys(t).length > 0
      group.set(host, {
        ...(full(p.env) && { env: p.env }),
        ...(full(p.mcp) && { mcp: p.mcp }),
        ...(p.autoUpdate && { autoUpdate: p.autoUpdate }),
      })
      return {}
    },
    'host.forget': (host) => {
      sharedOf(host).clear()
      const h = hostSettings.get(host)
      if (h?.hub?.name) {
        hostSettings.set(host, { ...h, hub: { epoch: h.hub.epoch + 1 } })
        mods().letGo(host, h.hub.name)
      }
      return {}
    },
    // As hostd's: an edit judged by the view as it is now.
    'settings.setLocal': (host, p) => {
      const x = proj(host, p.project)
      let patch = p.patch
      if (p.edit) {
        const now = api['settings.get'](host, { project: x.id })
        if (keyMoved(now, p.edit.path, p.edit.x, p.edit.seen, x.trustMode === 'unsafe'))
          throw new HostError('stale', `factory.${p.edit.path} changed since it was shown: look again`)
        patch = keyPatch(now, p.edit.path, 'local', p.edit.x)
      }
      const v = checkProject(merge(localSettings.get(`${host}/${x.id}`) ?? {}, patch), 'local')
      localSettings.set(`${host}/${p.project}`, v)
      relayout(host)
      return v
    },
    'settings.trust': (host, p) => {
      const x = proj(host, p.project)
      if (files.get(x.id)?.error) throw new Error('fix the project settings file before trusting it')
      if (!hashOf(x.id)) throw new Error('project has no settings file to trust')
      if (p.hash !== hashOf(x.id)) throw new Error('project settings file changed since it was shown; review it again')
      approved.set(x.id, p.hash)
      relayout(host)
      return trustOf(recolor(host, x))
    },
    'settings.untrust': (host, p) => {
      const x = proj(host, p.project)
      approved.delete(x.id)
      relayout(host)
      return trustOf(recolor(host, x))
    },
    'settings.useRepo': (host, p) => {
      const k = `${host}/${proj(host, p.project).id}`
      if (p.on) useRepo.add(k)
      else useRepo.delete(k)
      relayout(host)
      return {}
    },
    'settings.approveOrigin': (host, p) => {
      const x = proj(host, p.project)
      if (x.origin !== p.now)
        throw new HostError('stale', `the origin is ${x.origin ?? 'none'} now, not ${p.now}: look again`)
      x.approvedOrigin = x.origin
      relayout(host)
      return {}
    },
    'secret.set': (host, p) => {
      if (!SECRET_NAME.test(p.name)) throw new Error(`secret name must match ${SECRET_NAME.source}`)
      const sha = new Bun.CryptoHasher('sha256').update(p.value).digest('hex')
      return (secretsOf(host).set(p.name, { at: Date.now(), sha }), {})
    },
    'secret.delete': (host, p) => {
      if (!secretsOf(host).has(p.name) && sharedOf(host).has(p.name)) {
        // as hostd's: the shared copy only while the host's hub does not answer
        const hub = hostSettings.get(host)?.hub?.name
        if (!hub || cx.hosts.find((h) => h.name === hub)?.connected)
          throw new Error(`${p.name} is the vault's: delete it there`)
        sharedOf(host).delete(p.name)
      }
      secretsOf(host).delete(p.name)
      return {}
    },
    'secret.list': (host) => [
      ...[...secretsOf(host)].map(([name, s]) => ({
        name,
        updatedAt: s.at,
        ...(sharedOf(host).has(name) && { over: true as const }),
      })),
      ...[...sharedOf(host)].flatMap(([name, s]) =>
        secretsOf(host).has(name) ? [] : [{ name, updatedAt: s.at, from: 'vault' as const }],
      ),
    ],
    'hub.join': (host, p) => {
      const h = hostSettings.get(host) ?? {}
      if (!hubJoins(h.hub, p))
        throw new HostError(
          'hub',
          `this host's hub is ${h.hub?.name ?? 'none'} in epoch ${h.hub?.epoch ?? 0}, not ${p.hub} in epoch ${p.epoch}`,
        )
      return (hostSettings.set(host, { ...h, hub: { name: p.hub, epoch: p.epoch } }), {})
    },
    'hub.leave': (host, p) => {
      const h = hostSettings.get(host) ?? {}
      if (hubLeaves(h.hub, p)) {
        hostSettings.set(host, { ...h, hub: { epoch: Math.max(p.epoch, h.hub?.epoch ?? 0) } })
        if (p.removed) mods().letGo(host, p.hub)
      }
      return {}
    },
    // The mock's members ask their hub in the same call (hub.ts ask): no ask waits for an answer.
    'hub.answer': (_, p) => {
      throw new HostError('hub', `no hub.ask ${p.id}`)
    },
    // No agents run here to call trackers or MCP servers.
    'mcp.offer': () => ({}),
    // The agents' own servers: one on every host, one on local alone.
    'mcp.found': (host) => ({
      servers: [
        {
          name: 'github',
          agent: 'claude',
          from: '~/.claude.json',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          env: { GITHUB_TOKEN: '${secret:GITHUB_TOKEN}' },
        },
        ...(host === 'local'
          ? [{ name: 'linear', agent: 'codex' as const, from: '~/.codex/config.toml', command: 'linear-mcp' }]
          : []),
      ],
    }),
    'mcp.answer': (_, p) => {
      throw new Error(`no MCP ask ${p.id}`)
    },
    'mcp.relay': () => {
      throw new Error('mcp.relay: invalid token')
    },
    // No agent holds a token here: hostd's first refusal (hostd/mcp/agent.ts)
    'mcp.agent_list': () => {
      throw new Error('mcp: invalid token')
    },
    'mcp.agent_put': () => {
      throw new Error('mcp: invalid token')
    },
    'tracker.offer': () => ({}),
    pong: () => ({}),
    'tracker.sync': () => ({}),
    'tracker.answer': () => ({}),
    'tracker.call': () => {
      throw new Error('no trackers in mock mode')
    },
  } satisfies Partial<Handlers>
  return {
    api,
    hostOf: (host: string) => hostSettings.get(host),
    envOf: (host: string) => ({
      ...repoEnv(appOf(host).env, (n) => hasSecret(host, n)).env,
      ...hostSettings.get(host)?.env,
    }),
    dockOf: (host: string) => dock.get(host),
    labsOn: (host: string) => labs.get(host) ?? true, // the client's Labs feed (settings.labs); the mock's own: on
    secretsOf, // the vault's host side (kits.ts vault.state, vault.secrets)
    sharedOf,
    fromHub,
    relay,
    // a running chat's rate-limit update
    liveUsage: (host: string, agent: AgentId) => {
      if (!isAgent(agent)) return
      const u = usage.get(`${host}/${agent}`) ?? usageOf(host, agent)
      const windows = u.windows.map((w) =>
        w.label === '5h' ? { ...w, usedPercent: Math.min(100, (w.usedPercent ?? 0) + 3) } : w,
      )
      const next = { ...u, windows, fetchedAt: Date.now(), live: true }
      usage.set(`${host}/${agent}`, next)
      emit({ type: 'usage', host, agent, usage: next })
    },
  }
}
