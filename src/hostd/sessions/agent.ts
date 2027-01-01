// A chat's agent process: its adapter's start, resume and stop, its options (configure), its names and settings drift.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { moduleOf } from '../../adapters/index.ts'
import { usageLimit } from '../../adapters/usage-limit.ts'
import {
  agentSwitchCheck,
  boxCheck,
  boxSet,
  keepWarmCheck,
  permissionCheck,
  planning,
  planPicks,
  traitsOf,
} from '../../agents.ts'
import { sha256 } from '../../kits/kit.ts'
import { capRedacted } from '../../lib/redact.ts'
import { deniedLines } from '../../lib/rules.ts'
import { quoted } from '../../lib/shell-words.ts'
import { self } from '../../node/bridge.ts'
import { mark } from '../../node/watchdog.ts'
import {
  FILE_TOOLS,
  READ_DENIED_TOOLS,
  HostError,
  HOOK_MS,
  type OwnAgent,
  ROUTE_MS,
  agentOffText,
  midTurn,
  planOn,
  type Adapter,
  type AdapterEvent,
  type AdapterStart,
  type AgentPermission,
  type PermissionMode,
  type NativeMcp,
  type AgentId,
  type Params,
  type ProjectId,
  type Session,
  type SessionId,
  type SessionStatus,
  type StopReason,
  handoffTitle,
} from '../../protocol.ts'
import { nativeCut } from '../../protocol/handoff.ts'
import { resolveAccount } from '../agents/accounts.ts'
import { readsOnly } from '../db.ts'
import { makeShim } from '../heavy/shim.ts'
import { bgCount, knownAccounts, ref, type Live } from './live.ts'
import type { Check, Ctx, Deps } from './sessions.ts'

const FORK_MS = 30_000 // a native fork that hangs (an app-server that never answers) takes the transcript
// What the agent needs of createTurns' own closure: its live chats, events, turn end and the output's end.
type Port = {
  lives: Map<SessionId, Live>
  live: (id: SessionId) => Live
  append: (id: SessionId, e: Parameters<Deps['db']['appendEvent']>[1]) => unknown
  onEvent: (id: SessionId, e: AdapterEvent) => unknown
  hitLimit: (id: SessionId, live: Live, e: Extract<AdapterEvent, { type: 'usage_limit' }>) => void
  endTurn: (id: SessionId) => Promise<void>
  setStatus: (id: SessionId, status: SessionStatus) => void
  safeCheckpoint: (id: SessionId, name: string) => Promise<unknown>
  callsEnd: (l: Live) => void
  liveSession: (id: SessionId) => Session
  secretsOf: (a: AgentId, project: ProjectId, o: object) => Record<string, string>
  dropAsks: (id: SessionId, l: Live) => void
  dropLimit: (id: SessionId) => void
}

// What the instructions say to a chat whose commands run in a container. Not where: the human may change it mid-turn.
const BOX_RULES =
  "The human chose to run this chat's commands in a container, on this host or on another one, and may change where at any time. Run builds, tests and all other commands with duckdock's box_run tool, not with your own shell. Keep your own shell for git, and your own tools to read and edit files. The first line of box_run's answer says where the command ran."
const SANDBOX_RULES =
  "The human chose to run this chat's commands in a sandbox, as the code may not be trusted. You have no shell of your own here. Run builds, tests and all other commands with duckdock's box_run tool, and git, gh and glab with its git_run tool. Read and edit files with your own tools: they work only in the workspace. If none of them reads a file, read it with box_run. The first line of box_run's answer says where the command ran. If box_run fails, tell the human: look for no other way to run the command on the host. The project's own settings for you are not loaded: if you have not got the instructions of its AGENTS.md or CLAUDE.md, read them first."

export const WAKE_RULES =
  "To wait for CI, a deploy or a time, call duckdock's wake_me tool and end your turn. Do not hold the turn with sleep, a watch command or polling."

export function createAgent(cx: Deps, mods: () => Ctx, t: Port) {
  const { db, factory, settings, scripts, mcp, memory, helpers, must, redact, broadcast } = cx
  const {
    lives,
    live,
    append,
    onEvent,
    hitLimit,
    endTurn,
    setStatus,
    safeCheckpoint,
    callsEnd,
    liveSession,
    secretsOf,
  } = t
  let adapterStarts = 0
  // agent_session_id cleared, and the id the live chat kept with it: its adapter's next event stores its id again.
  function resetAgent(id: SessionId) {
    db.resetAgent(id)
    const l = lives.get(id)
    if (l) l.agentId = undefined
  }
  // Every event calls it: the row is read only when the adapter's id is not the one this adapter last had here.
  function syncAgentId(id: SessionId, l: Live, a: Adapter) {
    if (a.agentSessionId === l.agentId) return
    const s = db.get(id)
    if (s && a.agentSessionId && a.agentSessionId !== s.agentSessionId) {
      db.setAgentSessionId(id, a.agentSessionId)
      broadcast('session', must(id))
      nameAgent(id) // a chat renamed before its agent had a session
    }
    l.agentId = a.agentSessionId
  }

  // The agent could not take its stored session back. Only a session the agent says is gone is forgotten, so the next
  // send starts a new one; one it still has (a broken binary, a bad hook, OOM), or one it cannot be asked about, is an
  // ordinary failure and the id stays. Asked with the host layers' env, not a project's. An agent whose sessions
  // cannot be read (importer.session null) is not asked: its own resume failure (resume: true) says the session is gone.
  // starts: the failed adapter's start (Live.starts); one started since makes the failure moot, its id is the row's now.
  async function resumeFailed(id: SessionId, agent: AgentId, agentSessionId: string, message: string, starts: number) {
    const kept = await import('../../adapters/import.ts')
      .then(async (m) =>
        (await (await import('../../adapters/index.ts')).moduleOf(agent)).importer.session
          ? m.agentSession(agent, agentSessionId, settings.listEnv(agent), false)
          : null,
      )
      .catch(() => true)
    if (!db.has(id) || lives.get(id)?.starts !== starts) return
    if (kept) {
      append(id, { type: 'error', message })
      return setStatus(id, 'error')
    }
    resetAgent(id)
    append(id, {
      type: 'error',
      message: `cannot resume agent session ${agentSessionId}: ${message}; the next message starts a new one, without this chat's earlier context`,
    })
    setStatus(id, 'error')
  }

  // duckdock's MCP server for the chat's agent, with a fresh token, and the project's servers beside it.
  const mcpFor = (s: Session, trusted: boolean, inFeed: boolean) => {
    const labs = settings.nativeOn(s.workspace.projectId) && (traitsOf(s.agent).longMcp ? 'wait' : 'start')
    const screen = settings.screenOn() && settings.screen().agents
    const server = mcp?.spec(
      s.id,
      trusted,
      inFeed,
      mods().artifactsFor(s),
      labs,
      mods().boxFor(s)?.sandbox ? 'sandbox' : !!mods().boxFor(s),
      screen,
      memory(s.id)?.may ?? false,
      s.helper ? (s.talk ? 'talk' : 'task') : false,
      settings.termAgents(),
    )
    return { server, servers: server && mcp?.servers?.(s.id, server) }
  }

  // A keep-warm request for the chat (sessions/turns.ts keepWarm): its agent's start as last made (Live.opts), on its
  // agent session. A stopped agent's MCP token is void: a new one, dropped after unless an agent started meanwhile.
  async function warmChat(s: Session, signal: AbortSignal) {
    const l = live(s.id),
      warm = factory(s.agent).warm
    if (!l.opts || !warm || !s.agentSessionId) throw new Error('no start to warm')
    const stopped = !l.adapter
    const fresh = stopped && l.opts.mcp ? mcpFor(s, !!l.trusted, !mods().feedOff(s)) : undefined
    const { model, effort, fast, options } = settings.spawn(s.agent, s.workspace.projectId, db.sessionOpts(s.id)) // a configure since
    try {
      return await warm({
        ...l.opts,
        model,
        effort,
        fast,
        options,
        ...(fresh?.server && { mcp: fresh.server }),
        ...(fresh?.servers && { servers: fresh.servers }),
        resume: s.agentSessionId,
        signal,
      })
    } finally {
      if (fresh && !l.adapter) mcp?.drop(s.id)
    }
  }

  // hostd answers an auto chat's asks first
  const agentPermission = (p: PermissionMode): AgentPermission => (p === 'auto' ? 'ask' : p)
  // quiet: a failed start is recorded only if a turn began meanwhile (session.commands starts one unasked).
  function adapterFor(was: Session, quiet = false): Promise<Adapter> {
    const s = must(was.id) // the row as it is now: a configure may have changed its agent or permission since
    mods().liveWs(liveSession(s.id).workspace.id)
    const l = live(s.id)
    l.last = Date.now()
    if (l.adapter) return l.adapter
    const gen = (l.gen = {}),
      starts = (l.starts = ++adapterStarts)
    const resumed = s.agentSessionId
    // async: a settings failure (missing secret, broken project file) takes the start-failed path.
    const p = (async () => {
      const sandbox = !!mods().boxFor(s)?.sandbox
      boxCheck(s.agent, { sandbox }) // one of before 0.18.0
      const { secrets, ...start } = settings.spawn(s.agent, s.workspace.projectId, db.sessionOpts(s.id))
      l.secrets = secretsNow(l, secrets) // before the factory runs: its errors are redacted too
      l.trusted = start.trusted
      l.envKey = envKeyOf(start, s)
      const inFeed = (l.inFeed = !mods().feedOff(s))
      // The env the agent process gets (the adapters spread hostd's own under it).
      const acc = (l.account = resolveAccount(s.agent, { ...process.env, ...start.env }, { binary: start.binary }))
      acc.then(
        (a) => knownAccounts.set(acc, a),
        () => {},
      )
      const agentPid = (pid: number) => void (l.gen === gen && (l.pid ??= pid)) // the first: a later child is not the agent
      const o = db.sessionOpts(s.id)
      const { server, servers } = mcpFor(s, start.trusted, inFeed)
      // A command in the agent's shell that opens a browser (gh auth login --web, python -m webbrowser) runs
      // `duckdock open` instead: the link goes on the chat as a card (url.ask), never into a browser. A BROWSER of the
      // human's settings wins. None for a process chats share (sharedServer): its env is no one chat's.
      const shared = !!settings.host().permissions?.codexServer,
        mcpOff = Object.keys(settings.host().mcpOff ?? {})
      const script =
        server && !(shared && traitsOf(s.agent).sharedServer) && browserCmd(s.id, server.env.DUCKDOCK_MCP_TOKEN!)
      // gh splits BROWSER into words and Python on ':' as well: a path with a space or a colon gets none
      const browser = script && /^[\w./-]+$/.test(script) ? { BROWSER: script } : undefined
      // only with duckdock's MCP server: the hook calls hostd with that server's token
      const denies = deniesOf(s),
        checked = mods().subagentsChecked(s)
      const hook =
        server
        && (denies.length || checked || sandbox)
        && callHook(
          s.id,
          server.env.DUCKDOCK_MCP_TOKEN!,
          settings.spawnOf(s.workspace.projectId).native === 'duckdock' ? ROUTE_MS + HOOK_MS : HOOK_MS,
        )
      // The pool: wrappers of the heavy programs, first on the PATH of the agent's shell (heavy/shim.ts).
      const env = { ...process.env, ...start.env }
      const heavy =
        server
        && mods().boxWay(s) === 'auto'
        && makeShim(shimDir(s.id), askWith(s.id, server.env.DUCKDOCK_MCP_TOKEN!), env)
      const plain = (l.opts = {
        ...(heavy && { heavy }),
        ...(server && { mcp: server }),
        ...(servers && { servers }),
        ...(mcpOff.length && { mcpOff }),
        // a bot's conversation looks and asks, with the human's services too; what changes a file is a task's work
        ...(readsOnly(o)
          ? { disallowedTools: READ_DENIED_TOOLS, readOnly: true }
          : s.talk && { disallowedTools: FILE_TOOLS }),
        ...(sandbox && { noShell: true }),
        ...(shared && { shared: true }),
        cwd: s.workspace.dir,
        permission: agentPermission(s.permission),
        ...(resumed && { costUsd: db.cost(s.id) }),
        ...start,
        // the project's own settings have hooks, and those run here
        ...(sandbox && { trusted: false }),
        env: { ...browser, ...start.env },
        instructions: [
          start.instructions,
          server && mods().boardRules(s.id),
          sandbox ? SANDBOX_RULES : server?.env?.DUCKDOCK_MCP_BOX && BOX_RULES,
          server && !o.factory && !readsOnly(o) && !s.talk && WAKE_RULES,
          s.helper && helpers.brief(s.helper, s.talk),
          server && memory(s.id)?.brief(),
        ]
          .filter(Boolean)
          .join('\n\n'),
      })
      return factory(s.agent)({
        ...plain,
        resume: resumed ?? undefined,
        ...(o.handoffFrom && { forked: true }),
        // a paid suggestion only where the human writes: no reviewer's, read-only or factory chat
        ...(traitsOf(s.agent).suggest === 'paid' && !readsOnly(o) && !o.factoryKey && { suggest: settings.suggest }),
        ...(hook && checked && { subagent: { check: (x) => mods().subagentAsk(s.id, x), hook } }),
        ...((denies.length || sandbox) && {
          denied: { check: (x) => mods().denied(s.id, x), ...(hook && { hook }), lines: deniedLines(denies) },
        }),
        // an adapter's long-lived child is its agent (codex app-server, opencode serve, agy acp)
        spawned: (pid) => (agentPid(pid), scripts.track(pid)),
        agentPid,
        emit: (e) => {
          if (l.gen !== gen) return
          mark(`event ${e.type} ${s.id}`)
          // An agent that resumes lazily (claude) exits saying so.
          if (e.type === 'exit' && e.resume && resumed && !usageLimit(e.message))
            return void (stopAdapter(s.id, 'exited'), resumeFailed(s.id, s.agent, resumed, e.message, starts))
          onEvent(s.id, e)
        },
        beforeTool: async () => {
          await l.ending // a turn begun behind the last one's end: its turn_start first, so this is its checkpoint
          if (l.gen !== gen || l.startTaken) return
          l.startTaken = true
          await safeCheckpoint(s.id, ref(s.id, l.turn, 'start'))
        },
      })
    })().then(
      (a) => {
        if (l.gen !== gen) return a // stopped as it started: its stop ends it, the chat may have another agent
        l.instance = a
        l.quietFailed = false
        syncAgentId(s.id, l, a)
        cx.remote?.started(s.id, a)
        return a
      },
      async (e) => {
        l.adapter = l.gen = undefined
        mcp?.drop(s.id)
        const message = redact((e as Error).message, l.secrets)
        // Reported before the rejection: a caller (the factory's outage) reads the chat's error as it catches it.
        const limit = usageLimit(`agent start failed: ${message}`, { retry: true })
        if (limit && midTurn(must(s.id).status)) {
          hitLimit(s.id, l, limit)
          await endTurn(s.id)
        } else if (resumed && (e as { resume?: unknown }).resume === true)
          await resumeFailed(s.id, s.agent, resumed, `agent start failed: ${message}`, starts)
        else if (!quiet || midTurn(must(s.id).status)) {
          append(s.id, { type: 'error', message: `agent start failed: ${message}` })
          setStatus(s.id, 'error')
        }
        throw new Error(message)
      },
    )
    return (l.adapter = p)
  }

  // The command an agent's own hook runs to ask hostd about a subagent start or a call (mcp/hook.ts): its token goes in a file
  // that the human alone reads, never in argv. One path per chat, so a restart's command stays the same for codex's trust;
  // a stopped agent's token is void, so the file stays till its chat goes (dropHook), or a start finds it without one.
  const hooks = join(cx.home, 'hooks'),
    hookFile = (id: SessionId) => join(hooks, `${id}.json`)
  const browserFile = (id: SessionId) => join(hooks, `${id}.browser`),
    askFile = (id: SessionId) => join(hooks, `${id}.open.json`),
    mcpFile = (id: SessionId) => join(hooks, `${id}.mcp.json`),
    shimDir = (id: SessionId) => join(hooks, `${id}.heavy`)
  const dropHook = (id: SessionId) => {
    natives.delete(id)
    for (const f of [hookFile(id), browserFile(id), askFile(id), mcpFile(id), shimDir(id)])
      rmSync(f, { force: true, recursive: true })
  }
  {
    // hostd's start: the files of chats gone meanwhile
    const ids = new Set<string>(db.list().map((s) => s.id))
    const files = (() => {
      try {
        return readdirSync(hooks)
      } catch {
        return [] // none made yet
      }
    })()
    for (const f of files) if (!ids.has(f.split('.')[0]!)) rmSync(join(hooks, f), { force: true, recursive: true })
  }
  // ms: how long the hook waits for hostd: a routed start (spawn.native duckdock) may ask a classifier first.
  function callHook(id: SessionId, token: string, ms: number) {
    const file = hookFile(id)
    mkdirSync(hooks, { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify({ token, home: cx.home, ms }), { mode: 0o600 })
    return [...self(), 'hook', file].map(quoted).join(' ')
  }

  // A released chat's own TUI gets the MCP servers its chat had (duckdock's, the relayed ones), as its agent's module
  // adds them for one run. Its token, a fresh one that the chat's next start voids, goes in a file: the TUI's argv and
  // env show in the human's terminal. None: a module with no such way, no MCP, or a failure (settings, the file): the TUI
  // starts without them, never not at all.
  const natives = new Map<SessionId, NativeMcp>()
  async function nativeMcp(s: Session) {
    natives.delete(s.id)
    rmSync(mcpFile(s.id), { force: true })
    try {
      const add = (await moduleOf(s.agent)).nativeMcp
      if (!add) return undefined
      const { trusted } = settings.spawn(s.agent, s.workspace.projectId, db.sessionOpts(s.id))
      const { server, servers } = mcpFor(s, trusted, !mods().feedOff(s))
      if (!server) return undefined
      mkdirSync(hooks, { recursive: true, mode: 0o700 })
      const token = { token: server.env.DUCKDOCK_MCP_TOKEN, home: cx.home }
      writeFileSync(mcpFile(s.id), JSON.stringify(token), { mode: 0o600 })
      const filed = ({ env: { DUCKDOCK_MCP_TOKEN: _, ...env }, ...x }: NonNullable<AdapterStart['mcp']>) => ({
        ...x,
        env: { ...env, DUCKDOCK_MCP_TOKEN_FILE: mcpFile(s.id) },
      })
      const named = servers && Object.fromEntries(Object.entries(servers).map(([n, v]) => [n, filed(v)]))
      const x = add(filed(server), named)
      natives.set(s.id, x)
      return x
    } catch {
      mcp?.drop(s.id)
      return undefined
    }
  }

  // A chat's BROWSER: one executable (a consumer may run BROWSER as one program: the node open package, an older
  // Python), a script that runs `duckdock open --ask <file>`. The token goes in that file, as the hook's: never in the
  // env of each process the agent starts, nor in argv. One path per chat; a start writes its token.
  function askWith(id: SessionId, token: string) {
    mkdirSync(hooks, { recursive: true, mode: 0o700 })
    writeFileSync(askFile(id), JSON.stringify({ token, home: cx.home }), { mode: 0o600 })
    return askFile(id)
  }
  function browserCmd(id: SessionId, token: string) {
    const script = browserFile(id)
    askWith(id, token)
    writeFileSync(script, `#!/bin/sh\nexec ${[...self(), 'open', '--ask', askFile(id)].map(quoted).join(' ')} "$@"\n`, {
      mode: 0o700,
    })
    return script
  }

  const RESTARTS = 'project trust changed: the agent restarts with it'
  // What an agent's env comes from, hashed (it holds secret values): its env and binary (its command), every settings layer's and
  // the secrets' part in them.
  // The human's deny rules, which an agent gets at its start (AdapterStart.denied).
  const deniesOf = (s: Session) => settings.commandRules(s.workspace.projectId).filter((r) => r.decision === 'deny')
  const envKeyOf = (x: { env: Record<string, string>; binary?: string; own?: OwnAgent }, s: Session) =>
    sha256(JSON.stringify([x.env, x.binary ?? x.own ?? null, deniesOf(s)]))
  // The settings this agent's env comes from moved since its start. A start that fails now (a broken secrets.json)
  // moves nothing: the agent keeps running on what it has.
  const envMoved = (s: Session, l: Live) => {
    if (!l.envKey) return false
    try {
      return envKeyOf(settings.spawn(s.agent, s.workspace.projectId, db.sessionOpts(s.id)), s) !== l.envKey
    } catch {
      return false
    }
  }
  // The chat went out of the feed or came back since this agent's start: its tools and rules are as they were.
  const feedMoved = (s: Session, l: Live) => l.inFeed !== undefined && l.inFeed === !!mods().feedOff(s)
  // The project's trust moved since this agent's start. Settings that do not read now (kind settings) move nothing, as
  // envMoved: the agent keeps running with its trust.
  const trustMoved = (s: Session, l: Live) => {
    try {
      return l.trusted !== settings.trusted(s.workspace.projectId)
    } catch {
      return false
    }
  }
  // A settings write (settings/settings.ts writes): a held agent whose env's settings moved shows it; an idle one restarts at its
  // next send (retrust).
  settings.writes.after = () => {
    for (const [id, l] of lives) {
      const s = l.adapter && db.get(id)
      if (s) setStale(id, l, (midTurn(s.status) || !!bgCount(l)) && (envMoved(s, l) || feedMoved(s, l)))
    }
  }
  // A chat's secrets as its agent starts: those it starts with and its secret answers, and each value an earlier start
  // had that these lack (a rotated one): the transcript and the human may still show it. Kept as NAME:n, a name no
  // stored secret has.
  const secretsNow = (l: Live, fresh: Record<string, string>) => {
    const now = { ...fresh, ...l.answers },
      vals = new Set(Object.values(now))
    const was = Object.entries(l.secrets ?? {}).filter(([, v]) => !vals.has(v))
    // the earlier ones keep their NAME:n, so a transcript's label stays; a value just left behind takes the next n
    for (const [n, v] of was) if (n.includes(':')) ((now[n] = v), vals.add(v))
    for (const [n, v] of was) {
      if (n.includes(':') || vals.has(v)) continue
      let i = 0
      while (Object.hasOwn(now, `${n}:${i}`)) i++
      now[`${n}:${i}`] = v
      vals.add(v)
    }
    return now
  }
  // Session.newSettings, broadcast when it flips.
  const setStale = (id: SessionId, l: Live, on: boolean) => {
    if (!!l.stale === on) return
    l.stale = on
    if (db.has(id)) broadcast('session', must(id))
  }
  // The human chose a sandbox after this agent's start: its shell on the host goes, with the background tasks there, and
  // before one of them begins a turn by its end.
  const shellLeft = (s: Session, l: Live) => !!mods().boxFor(s)?.sandbox && !!l.opts && !l.opts.noShell
  async function dropShell(id: SessionId) {
    const l = lives.get(id)
    if (l?.adapter && l.restart && shellLeft(must(id), l)) await retrust(must(id))
  }
  // The project's trust or the settings the agent's env comes from moved since this idle chat's agent started, or
  // configure set options it can't take live (l.restart): it stops, to start with them as now, unless background tasks
  // run (they would die with it, a dev server say); then it waits for them, said once. A turn or background tasks
  // holding a settings restart: the chat shows it (Session.newSettings) till it runs.
  async function retrust(s: Session) {
    const l = lives.get(s.id)
    if (!l?.adapter) return
    const trust = trustMoved(s, l),
      env = !trust && (envMoved(s, l) || feedMoved(s, l))
    if (midTurn(s.status)) return setStale(s.id, l, env)
    if (!trust && !env && !l.restart && l.outdated && !bgCount(l)) return stopAdapter(s.id, 'trust') // no news: the chat said why
    if (!trust && !env && !l.restart) return void ((l.retrustSaid = false), setStale(s.id, l, false)) // changed back
    if (bgCount(l) && !shellLeft(s, l)) {
      if (!l.retrustSaid)
        append(s.id, {
          type: 'error',
          message: trust
            ? 'project trust changed: the agent keeps the old trust until its background tasks end'
            : env
              ? "settings changed: they apply once the agent's background tasks end"
              : "agent options changed: they apply once the agent's background tasks end, and till then it works as before",
        })
      l.retrustSaid = true
      setStale(s.id, l, env)
      return
    }
    l.retrustSaid = false
    await stopAdapter(s.id, 'trust')
    append(s.id, {
      type: 'error',
      message: trust
        ? RESTARTS
        : env
          ? 'settings changed: the agent restarts with them'
          : 'agent options changed: the agent restarts with them',
    })
  }

  // reason: said in the chat when background work ends with the agent.
  async function stopAdapter(id: SessionId, reason: StopReason) {
    const l = lives.get(id)
    const asked = !!l?.asks.size
    if (l) t.dropAsks(id, l) // dead ones too, no adapter holding them
    // its reviews went with it: a later adapter's ask under the same id is its own (a queued ask's record stays with
    // its run, so a close the agent made of it is logged when it comes up)
    l?.reviewing?.clear()
    const p = l?.adapter
    if (!l || !p) return
    const n = bgCount(l)
    const had = !!l.mcp
    l.adapter =
      l.instance =
      l.gen =
      l.bgLive =
      l.restart =
      l.outdated =
      l.agentId =
      l.envKey =
      l.inFeed =
      l.pid =
      l.mcp =
        undefined
    l.stale = false
    callsEnd(l)
    mcp?.drop(id)
    mods().boxStop(id)
    // Its background tasks die with the agent process.
    const running = [...(l.tasks?.values() ?? [])].filter((x) => x.task.status === 'running')
    for (const x of running) x.task = { ...x.task, status: 'stopped', endedAt: Date.now() }
    if (n && db.has(id)) append(id, { type: 'agent_stopped', reason, tasks: n })
    if ((n || had || asked) && db.has(id)) broadcast('session', must(id)) // its tasks stopped, its asks, .bg and .mcp gone
    if (n) mods().bgEnded(id)
    await (await p.catch(() => null))?.stop()
  }

  // The fork's agent session at its cut (protocol/handoff.ts nativeCut, AdapterFactory.fork), the chat's to resume; the agent
  // its create started stops; returns its id. Undefined: no such cut, no fork, or it failed: the chat takes the
  // transcript instead.
  async function nativeFork(s: Session) {
    const fork = factory(s.agent).fork
    const at = fork && nativeCut(db.events(s.id, 0))
    if (!at) return undefined
    const was = db.get(s.id)?.agentSessionId
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const opts = db.sessionOpts(s.id)
      const { binary, env } = settings.spawn(s.agent, s.workspace.projectId, opts)
      const { resume } = await Promise.race([
        fork(at, { cwd: s.workspace.dir, binary, env, signal: stop.signal, ...(opts.aside && { aside: true }) }),
        new Promise<never>(
          (_, no) => (timer = setTimeout(() => (stop.abort(), no(new Error('fork timed out'))), FORK_MS)),
        ),
      ])
      // a configure or another start meanwhile: that agent stays, the transcript goes
      if (liveSession(s.id).agent !== s.agent || db.get(s.id)?.agentSessionId !== was) return undefined
      await stopAdapter(s.id, 'switched')
      db.setAgentSessionId(s.id, resume)
      broadcast('session', must(s.id))
      return resume
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  // A rename in duckdock names the agent's session too: through the running agent (one without rename is left alone),
  // else as import reads it. Without an agent session yet, the first one takes it (syncAgentId). Best-effort: a failure
  // is only logged, and the agent's names keep waiting (agentTitle) until a later rename gets through.
  function nameAgent(id: SessionId) {
    const l = live(id)
    l.naming = (l.naming ?? Promise.resolve()).then(async () => {
      const s = db.get(id)
      if (!s?.agentSessionId || !db.renamed(id)) return
      const o = settings.listEnv(s.agent) // host layers only, as import
      try {
        const a = l.instance
        if (a?.agentSessionId === s.agentSessionId) {
          if (!a.rename) return
          await a.rename(s.title)
        } else
          await (await import('../../adapters/import.ts')).renameAgentSession(s.agent, s.agentSessionId, s.title, o)
        if (db.get(id)?.title === s.title) db.setRenamed(id, false)
      } catch (e) {
        console.warn(
          `duckdock hostd: agent rename for ${id}: ${capRedacted(String((e as Error)?.message ?? e), (x) => settings.redact(x, o.secrets, l.secrets ?? {}), 2000, 'head')}`,
        )
      }
    })
  }

  // The chat's model changed, its agent as it was: said in a chat with messages. was, now: its choice, none the default.
  function modelSwitched(s: Session, was: string | undefined, now: string | undefined) {
    const from = was ?? db.ranOf(s.id, {})
    if (was === now || from === now || s.agentOpen || !db.lastEvent(s.id, 'user')) return
    const { agent } = s
    append(s.id, {
      type: 'model_switch',
      from: { agent, ...(from && { model: from }) },
      to: { agent, ...(now && { model: now }) },
    })
  }
  // A chat keeps its permission as its agent changes: never a wider one. ask where the new agent refuses to start in
  // bypass (its CLI as root, AGENT_TRAITS rootBypass).
  const keptPermission = (s: Session, to: AgentId, env: Record<string, string>) => {
    const v = traitsOf(to).rootBypass
    return s.permission === 'bypass' && v && process.getuid?.() === 0 && (env[v] ?? process.env[v]) !== '1'
      ? 'ask'
      : s.permission
  }

  // agents.ts agentHeld on the chat as it runs here: a row holds neither its background tasks nor its limit
  const switchCheck = (s: Session, p: Params<'session.configure'>) =>
    agentSwitchCheck(
      {
        agentOpen: s.agentOpen,
        kind: s.kind,
        status: s.status,
        bg: bgCount(lives.get(s.id)),
        resuming: !!db.sessionOpts(s.id).limit?.resuming,
      },
      p,
    )

  const configuring = new Map<string, Promise<Session>>() // session.configure calls in flight, by chat
  async function configureNow(p: Params<'session.configure'>, check: Check) {
    if (p.agent) {
      await lives.get(p.session)?.compacting?.catch(() => {}) // one starting its agent: its turn begins, or it failed
      await lives.get(p.session)?.ending // the last turn's end, still on its way
    }
    const s = liveSession(p.session)
    if (p.aside === false) {
      // Keep: only the aside's flag, its agent untouched
      if (Object.keys(p).some((k) => k !== 'session' && k !== 'aside')) throw new Error('aside changes alone')
      const opts = db.sessionOpts(s.id)
      delete opts.aside
      db.setSessionOpts(s.id, opts)
      broadcast('session', must(s.id))
      return must(s.id)
    }
    if (p.keepWarm !== undefined) {
      // Only the chat's flag: the idle sweep (sessions/turns.ts) reads it, its agent untouched
      keepWarmCheck(s.agent, p)
      const opts = db.sessionOpts(s.id)
      if (p.keepWarm) opts.keepWarm = true
      else delete opts.keepWarm
      db.setSessionOpts(s.id, opts)
      broadcast('session', must(s.id))
      return must(s.id)
    }
    if (p.box !== undefined) {
      if (Object.keys(p).some((k) => k !== 'session' && k !== 'box')) throw new Error('box changes alone')
      const opts = db.sessionOpts(s.id),
        way = () => [mods().boxWay(s), !!mods().boxFor(s)?.sandbox].join(),
        had = way()
      boxCheck(s.agent, p.box)
      if (boxSet(p.box)) opts.box = p.box
      else delete opts.box
      db.setSessionOpts(s.id, opts)
      mods().boxPicked(opts.box)
      // The next command goes there. The tool itself and the agent's own shell come and go with its start: before its next turn.
      const l = lives.get(s.id)
      if (l?.adapter && way() !== had) l.restart = true
      await dropShell(s.id)
      broadcast('session', must(s.id))
      return must(s.id)
    }
    if (p.permission && !p.agent) permissionCheck(s)
    if (p.agent) switchCheck(s, p)
    // A new agent: its own picks from p alone, plan as session.create sets it.
    const to = p.agent && p.agent !== s.agent ? p.agent : undefined
    const agent = to ?? s.agent
    if (to && !settings.agentOn(to)) throw new HostError('refused', agentOffText(to))
    if (to) boxCheck(to, db.sessionOpts(s.id).box)
    const fresh = (opts: ReturnType<typeof db.sessionOpts>) => {
      if (!to) return
      const plans = s.agentOpen
        ? traitsOf(to).plan === true && planOn(settings.effective(s.workspace.projectId).plan) && { plan: true }
        : planning({ agent: s.agent, ...opts }) && planPicks(to) // a started chat plans on, or not, as it did
      for (const k of ['model', 'effort', 'fast', 'options', 'plan'] as const) delete opts[k]
      Object.assign(opts, plans)
      if (!traitsOf(to).keepWarm) delete opts.keepWarm
    }
    // p's changes, applied to the opts as read now and again, at the end, to the opts as they are then (the agent may
    // have ended plan mode meanwhile)
    const change = (opts: ReturnType<typeof db.sessionOpts>) => {
      fresh(opts)
      for (const k of ['model', 'effort'] as const) {
        const v = p[k]
        if (v === null) delete opts[k]
        else if (v !== undefined) opts[k] = v
      }
      if (p.fast === null || p.fast === false) delete opts.fast
      else if (p.fast) opts.fast = true
      if (p.plan === null || p.plan === false) delete opts.plan
      else if (p.plan) {
        if (!traitsOf(agent).plan) throw new Error(`${agent} has no plan mode`)
        opts.plan = true
      }
      if (p.readOnly === false) {
        delete opts.readOnly
        if (!p.plan) delete opts.plan // the plan mode read-only put on (antigravity's)
      } else if (p.readOnly) {
        if (!s.parent) throw new Error('only a subchat is made read-only')
        opts.readOnly = true
      }
      if (p.options !== undefined) {
        const o: Record<string, string> = { ...opts.options }
        for (const [k, v] of Object.entries(p.options)) {
          if (v === null) delete o[k]
          else o[k] = v
        }
        if (Object.keys(o).length) opts.options = o
        else delete opts.options
      }
    }
    const opts = db.sessionOpts(s.id)
    change(opts)
    if (traitsOf(agent).providers && opts.model !== undefined && !/^[^/]+\/.+$/.test(opts.model))
      throw new Error(`${agent} model must be provider/model, got ${opts.model}`)
    const v = settings.spawn(agent, s.workspace.projectId, opts)
    await check(agent, s.workspace.projectId, v.model, v.effort, v.fast, v.options)
    // after an await: still at rest, no message on its way, and no other agent took it meanwhile
    const open = () => {
      liveSession(s.id)
      const n = must(s.id)
      if (n.agent !== s.agent) throw new HostError('busy', `chat ${n.title} changed its agent; try again`)
      switchCheck(n, p)
      mods().notDelivering(n)
      return n
    }
    if (to) {
      open()
      await stopAdapter(s.id, 'switched') // an idle one, or one session.commands started: it is the old agent's
      const n = open() // synchronously from here on: a send waits for this configure (configuring)
      const l = lives.get(s.id)
      if (l) {
        l.secrets = secretsNow(l, secretsOf(to, s.workspace.projectId, db.sessionOpts(s.id))) // the old ones kept
        l.warm = l.opts = l.quietFailed = undefined // the old agent's
      }
      const was = n.model ?? db.ranOf(s.id, {})
      db.raw.transaction(() => {
        if (n.agentOpen)
          db.setAgent(
            s.id,
            to,
            p.permission ?? settings.defaultPermission(to, s.workspace.projectId),
            handoffTitle(n, to),
          )
        else db.setAgent(s.id, to, keptPermission(n, to, v.env), n.title)
        resetAgent(s.id)
        const opts = db.sessionOpts(s.id)
        change(opts)
        db.setSessionOpts(s.id, opts)
        if (!n.agentOpen && db.lastEvent(s.id, 'user'))
          append(s.id, {
            type: 'model_switch',
            from: { agent: s.agent, ...(was && { model: was }) },
            to: { agent: to, ...(opts.model && { model: opts.model }) },
          })
      })()
      t.dropLimit(s.id) // the old agent's
      broadcast('session', must(s.id))
      return must(s.id)
    }
    // after the awaited check: the opts as they are now (plan may have ended), with p's changes
    let now = db.sessionOpts(s.id)
    change(now)
    const { model, effort, fast, options, plan } = settings.spawn(s.agent, s.workspace.projectId, now)
    const l = lives.get(s.id),
      started = l?.adapter
    const a = await started?.catch(() => null)
    const r = await a
      ?.configure?.({
        model,
        effort,
        ...(fast && { fast }),
        ...(options && { options }),
        ...(plan && { plan }),
        ...(p.permission && { permission: agentPermission(p.permission) }),
      })
      .catch((e: Error) => {
        throw new Error(redact(e.message, l?.secrets))
      })
    const after = lives.get(s.id)
    // An adapter started meanwhile took the opts stored before this: it restarts with these before the next turn. Its
    // read-only switch is the agent's start: it restarts too.
    const flipped = p.readOnly !== undefined && !!p.readOnly !== !!s.readOnly
    const untold = !!p.permission && !a?.configure // an adapter that takes no change live
    if (after?.adapter && (r === 'restart' || after.adapter !== started || flipped || untold)) after.restart = true
    now = db.sessionOpts(s.id)
    const was = now.model
    change(now)
    db.setSessionOpts(s.id, now)
    if (p.permission) db.setAgent(s.id, s.agent, p.permission, must(s.id).title) // its permission alone
    modelSwitched(must(s.id), was, now.model)
    broadcast('session', must(s.id))
    return must(s.id)
  }

  const api = {
    // One at a time per chat: each reads, checks, applies and stores the opts the last one left (options merge per id).
    async configure(p: Params<'session.configure'>, check: Check = () => {}) {
      const run = (configuring.get(p.session) ?? Promise.resolve()).catch(() => {}).then(() => configureNow(p, check))
      configuring.set(p.session, run)
      try {
        return await run
      } finally {
        if (configuring.get(p.session) === run) configuring.delete(p.session)
      }
    },
  }
  return {
    api,
    configuring,
    adapterFor,
    stopAdapter,
    resetAgent,
    syncAgentId,
    nativeFork,
    warmChat,
    nameAgent,
    retrust,
    dropShell,
    secretsNow,
    trustMoved,
    dropHook,
    nativeMcp,
    nativeOf: (id: SessionId) => natives.get(id),
    modelSwitched,
    RESTARTS,
  }
}
