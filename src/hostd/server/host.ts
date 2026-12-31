import type { ttlCache } from '../../lib/cache.ts'
import { gitSigning } from '../../node/git.ts'
import { reloadPath } from '../../node/proc.ts'
import {
  AGENTS,
  type AgentKind,
  HostError,
  type HostSettings,
  type Params,
  type ProjectId,
  providerOf,
} from '../../protocol.ts'
import { isObj } from '../../schema/settings.ts'
import type { createAgentCatalog } from '../agents/catalog.ts'
import { homeEnv, hostInfo, hostStatus } from '../agents/host-status.ts'
import { watchLoginLoss } from '../agents/login-loss.ts'
import type { createArchive } from '../archive/archive.ts'
import type { createRestore, takeRestore } from '../archive/restore.ts'
import type { Blobs } from '../blob.ts'
import type { createBoxes } from '../box/box.ts'
import type { Db } from '../db.ts'
import { typesafeModels } from '../decide.ts'
import type { createFactory } from '../factory/factory.ts'
import type { HostOps } from '../host-ops.ts'
import type { createHub } from '../hub/hub.ts'
import type { createHubMember } from '../hub/member.ts'
import type { createKitLibrary } from '../kits/library.ts'
import { workspacePorts } from '../ports.ts'
import type { Scripts } from '../scripts.ts'
import { listDirs } from '../sessions/projects.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { Broadcast, Settings } from '../settings/settings.ts'
import { type End, splice } from '../splice.ts'
import { hostProcs, hostSystem } from '../system.ts'
import { hostTerms, termEnd, termKill, termMove, termOpen, termProcess, termRename, type termsWatch } from '../terms.ts'
import { issuesApi } from '../trackers/issues-api.ts'
import type { createScanner } from '../usage/scan.ts'
import { usageByBranch, usageReport } from '../usage/usage.ts'
import type { Sock } from './connections.ts'
import type { Handlers } from './requests.ts'

type Catalog = ReturnType<typeof createAgentCatalog>
type HostDeps = Pick<
  Catalog,
  'agentModels' | 'agentCommands' | 'agentUsage' | 'agentLogin' | 'agentProviders' | 'signins'
> & {
  home: string
  db: Db
  settings: Settings
  sessions: Sessions
  workspaceList: () => Handlers['workspace.list']
  scripts: Scripts
  hub: ReturnType<typeof createHub>
  member: ReturnType<typeof createHubMember<Sock>>
  line: ReturnType<typeof createFactory>
  boxes: Pick<ReturnType<typeof createBoxes<Sock>>, 'pool' | 'settingsChanged'>
  library: ReturnType<typeof createKitLibrary>
  blobs: Blobs
  archive: ReturnType<typeof createArchive>
  restore: ReturnType<typeof createRestore>
  scanner: ReturnType<typeof createScanner>
  ops: HostOps
  restored: ReturnType<typeof takeRestore>
  conns: Set<Sock>
  presence: () => { here: boolean }
  outLast: ReturnType<typeof ttlCache<Promise<AgentKind[]>>>
  broadcast: Broadcast
  terms: ReturnType<typeof termsWatch>
  stop: () => Promise<void> // the server's: it is made after the handlers
  onShutdown: () => void
  drop: (s: Sock) => void
  raw: (s: Sock) => End
  updates: Handlers['tool.updates']
  catalog: Handlers['agent.catalog']
  failure: (e: unknown, secrets: Record<string, string>) => string
  kitsDir: (s: HostSettings) => string
  trusted: <T>(project: ProjectId, r: T) => T
  mcpChanged: <T>(r: T, ...secrets: string[]) => T
  factorySeen: (all?: boolean) => void
  forgetAutomations: () => void
  botsTurned: () => void // the Labs' switch moved
  channelsChanged: () => void // the agents' channels into their configs (server/server.ts)
}

// The host's own methods: its info and stop, tools, terminals, agents, usage, blobs, archive, settings and secrets.
export function hostHandlers(d: HostDeps) {
  const {
    home,
    db,
    settings,
    sessions,
    scripts,
    hub,
    member,
    line,
    boxes,
    library,
    blobs,
    archive,
    restore,
    scanner,
    ops,
    restored,
    conns,
    presence,
    stop,
    outLast,
    broadcast,
    terms,
    onShutdown,
    drop,
    raw,
    updates,
    catalog,
    failure,
    kitsDir,
    trusted,
    mcpChanged,
    factorySeen,
    channelsChanged,
    agentModels,
    agentCommands,
    agentUsage,
    agentLogin,
    agentProviders,
    signins,
    forgetAutomations,
    botsTurned,
    workspaceList,
  } = d
  const busy = () => ({ sessions: sessions.busy(), scripts: scripts.running() })
  const observeLogin = watchLoginLoss()
  let loginCheck = 0
  // Its library's file edited into something broken: the host still answers, unnamed.
  const machine = () => {
    try {
      return { machine: library.id() }
    } catch {}
  }
  const listTerms = async () => {
    const live = db.workspaces().filter((w) => !w.archivedAt)
    const r = await hostTerms(new Set(live.map((w) => w.id)))
    if (r.terms.length) terms.watch()
    return r
  }
  void listTerms().catch(() => {}) // those that outlived the last hostd
  const info = async () => {
    const members = hub.members()
    const joined = db.settings('host').hub
    return {
      ...(await hostInfo(busy())),
      ...machine(),
      ...(members.length && { hub: members, hubSince: hub.since() }),
      ...(joined && { member: joined }),
      ...(restored && { restored }),
      ...(db.settings('trees').on && { trees: true as const }),
    }
  }
  return {
    'host.info': info,
    // The awaits first, then the lists read in one tick: a notification written after the reply is newer. The
    // workspaces' git read is async, as in workspace.list: one changed meanwhile can come in before the reply.
    'host.bootstrap': async (p, s) => {
      const [i, workspaces] = await Promise.all([info(), p.chatsOnly ? [] : workspaceList()({}, s)])
      return {
        ...i,
        workspaces,
        projects: p.chatsOnly ? [] : sessions.projectList(),
        sessions: sessions.list(),
        ...(!p.chatsOnly && { gone: db.goneChats() }),
      }
    },
    'host.shutdown': (p) => {
      const b = busy()
      if (!p.force && b.sessions + b.scripts)
        throw new Error(
          `hostd is busy: ${b.sessions} chats working or with background tasks, ${b.scripts} running scripts`,
        )
      if (p.hold) db.setSettings('hold', { on: true })
      // after the reply is written. A stop that fails leaves this hostd running: no hold for a later start.
      setTimeout(
        () =>
          void stop().then(onShutdown, (e: Error) => {
            if (p.hold) db.deleteSettings('hold')
            console.error(`duckdock hostd: shutdown: ${e.message}`)
          }),
      )
      return {}
    },
    'fs.mkdir': sessions.fsMkdir,
    'forge.repos': sessions.forgeRepos,
    'issues.api': (p) => issuesApi(p, settings.hostEnv().env),
    'fs.list': listDirs,
    // refresh (after a login or an install): the login shell's PATH again too, so a tool just installed is found.
    'host.status': async (p) => {
      const check = ++loginCheck
      if (p?.refresh) await reloadPath(console.error)
      if (p?.refresh) outLast.clear()
      const host = settings.get({}).host
      const { loginReads, ...st } = await hostStatus(
        home,
        host,
        () => settings.hostEnv().env,
        (a) => settings.listEnv(a).env,
        settings.sharedEnv(),
        !!p?.refresh,
      )
      // opencode's auth list ran with the agent's resolved secrets: its output may echo one
      const agents = { ...st.agents, opencode: settings.redact(st.agents.opencode) }
      for (const a of AGENTS) {
        const read = loginReads[a]
        agents[a] = observeLogin(
          a,
          read?.scope ?? JSON.stringify(homeEnv(host, a)),
          read?.sample ?? check,
          agents[a],
          Date.now(),
        )
      }
      // secrets.json does not read: no agent starts (spawn's kind settings), each says why
      const bad = settings.secrets.error()
      if (bad)
        for (const a of AGENTS)
          agents[a] = { ...agents[a], warning: [agents[a].warning, bad].filter(Boolean).join('; ') }
      return { ...st, agents }
    },
    'tool.updates': updates,
    'agent.catalog': catalog,
    'host.system': hostSystem,
    'host.procs': () => hostProcs(sessions.agentPids(), scripts.pids()),
    'host.ports': async () => ({
      ports: await workspacePorts({
        workspaces: db.workspaces().filter((w) => !w.archivedAt),
        agents: sessions.agentPids(),
        scripts: scripts.pids(),
      }),
    }),
    'host.terms': listTerms,
    'term.attach': (p, s) => {
      // No await up to the spawn: a chat taken back meanwhile starts no agent here. Not open: one that runs is attached
      // whatever became of its workspace, and tmux says if it is gone.
      const start = !p.open
        ? undefined
        : p.session !== undefined
          ? sessions.native(p.session)
          : p.workspace !== undefined
            ? sessions.workspaceTerm(p.workspace)
            : {}
      const term = termEnd(termProcess(p, start)) // first: one that throws leaves s an RPC connection
      void splice(raw(s), term)
      return {}
    },
    'term.kill': (p) => {
      if (p.workspace !== undefined && !db.workspaces().some((w) => w.id === p.workspace))
        throw new Error(`no workspace ${p.workspace}`)
      return termKill(p)
    },
    'term.open': async (p) => {
      const r = await termOpen(p, p.workspace === undefined ? undefined : sessions.workspaceTerm(p.workspace).dir)
      terms.watch()
      return r
    },
    'term.rename': termRename,
    'term.move': (p) => {
      if (p.to !== undefined) sessions.workspaceTerm(p.to) // it takes a new terminal
      return termMove(p)
    },
    'host.load': (p, s) => ((s.data.load = p.on ? (p.idle ? 'idle' : 'shown') : undefined), {}),
    'host.here': (p, s) => ((s.data.here = p.on), presence()),
    'git.signing': () => gitSigning(),
    'agent.models': agentModels,
    'agent.commands': agentCommands,
    'agent.usage': agentUsage,
    'agent.login': agentLogin,
    'agent.loginCode': (p) => {
      const send = signins.get(p.id)?.send
      if (!send) throw new HostError('refused', 'no sign-in that takes a code')
      return (send(p.code), {})
    },
    'agent.loginCancel': (p) => (signins.get(p.id)?.cancel(), {}),
    'agent.providers': agentProviders,
    // its error redacted as the listings' (the key, a URL's user:pass)
    'typesafe.models': () =>
      (async () => {
        const p = providerOf(settings.get({}).host.decision, 'typesafe')!
        return typesafeModels(p.url, settings.secretValue(p.key))
      })().then(
        (models) => ({ models }),
        (e) => ({ models: [], error: failure(e, {}) }),
      ),
    // A scan first (what changed since the last), waited for up to 2 s; past that the report says it is still running.
    'usage.report': async (p) => {
      await Promise.race([scanner.run(), Bun.sleep(2000)])
      return {
        ...usageReport(db.raw, p, home, settings.get({}).host.accounts),
        missing: scanner.missing(),
        scanning: scanner.running(),
      }
    },
    'usage.byBranch': (p) => usageByBranch(db.raw, p),
    'settings.get': (p) => ({ ...settings.get(p), ...(!p.project && boxes.pool.on() && { pool: true as const }) }),
    // an agent on or off, an agent's dir moved: the kits' redo (kit-sync reads kit.status again)
    'settings.setHost': (p) => {
      const r = mcpChanged(settings.setHost(p, (v) => library.move(kitsDir(v))))
      boxes.settingsChanged()
      sessions.limitsChanged()
      channelsChanged()
      factorySeen(true)
      const moved = isObj(p.patch) && 'kits' in p.patch // kits.dir moved the library
      broadcast('kits', { library: moved })
      hub.kitsChanged(moved)
      return r
    },
    'settings.dock': (p) => {
      const r = mcpChanged(settings.setDock(p))
      sessions.limitsChanged()
      channelsChanged()
      factorySeen(true)
      hub.copyChanged()
      return r
    },
    'settings.labs': (p) => {
      const was = settings.botsOn(),
        r = settings.setLabs(p)
      if (settings.botsOn() !== was) botsTurned()
      hub.copyChanged()
      return r
    },
    'settings.group': (p) => {
      const r = mcpChanged(settings.setGroup(p))
      factorySeen(true)
      channelsChanged() // the shared env can move an agent's config dir
      return r
    },
    'settings.setLocal': settings.setLocal,
    'settings.trust': (p: Params<'settings.trust'>) => trusted(p.project, settings.trust(p)),
    'settings.untrust': (p: Params<'settings.untrust'>) => trusted(p.project, settings.untrust(p)),
    'settings.useRepo': settings.useRepo,
    'settings.approveOrigin': settings.approveOrigin,
    // a server's secret: it runs now, or no longer; factory.list's text is redacted with it
    'secret.set': (p) => ((r) => (factorySeen(true), r))(mcpChanged(settings.secretSet(p), p.name)),
    'secret.delete': (p) =>
      ((r) => (factorySeen(true), r))(mcpChanged(settings.secretDelete(p, member.down()), p.name)),
    'secret.list': settings.secretList,
    'host.forget': () => {
      // a push of the shared secrets already under way, from any connection, comes after the erase
      for (const c of conns) c.data.forgot = true
      const gone = settings.secretUnshare()
      if (gone.length) (mcpChanged({}, ...gone), factorySeen(true))
      const hub = db.settings('host').hub?.name
      const s = member.forget()
      // as a hub.leave of a removed host, which may be lost: what it had not started is the other members'
      if (hub) line.letGo(hub)
      boxes.pool.forget()
      forgetAutomations() // no one could turn them off any more
      if (s) queueMicrotask(() => drop(s))
      return {}
    },
    pong: () => ({}), // its bytes already restarted its silence timer
    'blob.read': blobs.read,
    'blob.write': blobs.write,
    'archive.list': archive.list,
    'archive.read': archive.read,
    'archive.status': () => hub.archiveStatus(),
    'archive.now': (p) => hub.archiveNow(p),
    'archive.restoreTo': (p) => hub.archiveRestore(p),
    'archive.write': restore.write,
    'archive.clean': archive.clean,
    'archive.restore': (p) => {
      restore.commit(p.stamp)
      db.setSettings('hold', { on: true })
      setTimeout(() => void stop().then(onShutdown)) // after the reply; the next start takes it
      return {}
    },
    'tool.install': ops['tool.install'],
    'tool.terminal': ops['tool.terminal'],
    'tool.terminalDone': ops['tool.terminalDone'],
    'host.ops': ops['host.ops'],
    'host.opLog': ops['host.opLog'],
    'host.opDrop': ops['host.opDrop'],
  } satisfies Partial<Handlers>
}
