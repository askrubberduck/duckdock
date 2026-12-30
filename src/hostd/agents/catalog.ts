// A host's agent catalog: agent.models, agent.commands, agent.providers, agent.usage and agent.login, with their
// caches, the effort and option check of a chat's model (checkModel), and a running chat's live usage update.

import { modules } from '../../adapters/index.ts'
import { AGENT_TRAITS } from '../../agents.ts'
import { byEffort } from '../../agents.ts'
import { sha256 } from '../../kits/kit.ts'
import { flights, ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { limits } from '../../node/limits.ts'
import {
  AGENTS,
  HostError,
  SignInError,
  withCharge,
  type Account,
  type AdapterEvent,
  type AgentId,
  type AgentKind,
  type AgentLogin,
  type AgentProvider,
  type AgentUsage,
  type ListCommands,
  type ListModels,
  type ListUsage,
  type Params,
  type ProjectId,
  type SlashCommand,
  type Result,
  type UsageWindow,
} from '../../protocol.ts'
import type { Db } from '../db.ts'
import type { Broadcast, Settings } from '../settings/settings.ts'
import { spentOf } from '../usage/usage.ts'

const LOGIN_MS = 15 * Duration.Minute // a device code's life

export function createAgentCatalog(o: {
  db: Db
  home: string
  settings: Settings
  broadcast: Broadcast
  hostAccount: (a: AgentKind) => Promise<Account>
  lister: (a: AgentId) => ListModels
  usager: (a: AgentKind) => ListUsage
  commander: (a: AgentId) => ListCommands
  loginer: (a: AgentKind) => AgentLogin | undefined
  redact: Settings['redact']
  failure: (e: unknown, secrets: Record<string, string>) => string // an error's text, redacted and capped
}) {
  const { db, home, settings, broadcast, hostAccount, lister, usager, commander, loginer, redact, failure } = o
  // Runs f, aborting it when it takes longer than modelsTimeout.
  const timed = <T>(agent: AgentId, f: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const ac = new AbortController()
    let timer: Timer | undefined
    const timeout = new Promise<never>((_, fail) => {
      timer = setTimeout(() => {
        ac.abort()
        fail(new Error(`no answer from ${agent} within ${limits.modelsTimeout / 1000} s`))
      }, limits.modelsTimeout)
    })
    return Promise.race([f(ac.signal), timeout]).finally(() => clearTimeout(timer))
  }

  // agent.models: by agent + binary + cwd + env (hashed: it holds secrets). One listing per key at a time.
  type Models = Result<'agent.models'>
  // Its ttl is the listing's fetchedAt against limits.modelsTtl, read at each call; the cache bounds the keys.
  const modelCache = ttlCache<Models>(Infinity, 200)
  const modelRuns = flights<Models>()
  const listing = (agent: AgentId, project?: ProjectId) => {
    // Not the user's home: an agent started there may look into its Music, Documents… (macOS consent prompts).
    const path = project === undefined ? home : db.project(project)?.path
    if (!path) throw new Error(`no project ${project}`)
    const { env, binary, own, secrets, trusted } = settings.listEnv(agent, project)
    const cwd = trusted ? path : home
    const key = sha256(JSON.stringify([agent, own ?? binary, cwd, trusted, Object.entries(env).sort()]))
    return { env, binary, own, secrets, cwd, untrusted: !trusted, key }
  }
  // An effort (or fast mode) the cached listing says the model lacks is refused; an unlisted model is the CLI's to judge.
  // So is an option id or value the listing lacks; options are always checked, listing first when nothing is cached.
  async function checkModel(
    agent: AgentId,
    project: ProjectId,
    model?: string,
    effort?: string,
    fast?: boolean,
    options?: Record<string, string>,
  ) {
    let cached = modelCache.peek(listing(agent, project).key)
    if (!cached && options && Object.keys(options).length) {
      const r = await agentModels({ agent, project })
      if (r.error) throw new Error(`cannot check ${agent}'s options: ${r.error}`)
      cached = r
    }
    for (const [id, v] of Object.entries(options ?? {})) {
      const o = cached!.options?.find((x) => x.id === id)
      if (!o) throw new Error(`${agent} has no option ${id}`)
      if (!o.values.some((x) => x.id === v))
        throw new Error(`${o.name} has no value ${v}; one of ${o.values.map((x) => x.id).join(', ')}`)
    }
    const m = cached?.models.find((x) => (model === undefined ? x.isDefault : x.id === model))
    if (effort !== undefined && m && !m.efforts.includes(effort)) {
      throw new Error(
        `${m.id} takes no effort ${effort}${m.efforts.length ? `; one of ${byEffort(m.efforts).join(', ')}` : ''}`,
      )
    }
    if (fast && m && !m.fast) throw new Error(`${m.id} has no fast mode`)
  }
  function agentModels(p: Params<'agent.models'>): Models | Promise<Models> {
    const { env, binary, own, secrets, cwd, untrusted, key } = listing(p.agent, p.project)
    const hit = modelCache.peek(key) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.modelsTtl) return hit
    return modelRuns.run(key, () =>
      timed(p.agent, (signal) => lister(p.agent)({ binary, own, env, cwd, signal, untrusted })).then(
        (l) => {
          const r = { ...l, fetchedAt: Date.now() }
          modelCache.set(key, r)
          return r
        },
        (e) => ({
          models: [],
          error: failure(e, secrets),
          ...(e instanceof SignInError && { login: redact(e.login, secrets) }),
          fetchedAt: Date.now(),
        }),
      ),
    )
  }

  // agent.commands: as agent.models, same key and lifetime. A stale list answers at once and is listed again behind
  // it. An empty listing keeps the last list: an agent that lists none without a session (grok) keeps what its
  // chats listed (noteCommands).
  type Commands = Result<'agent.commands'>
  const commandCache = ttlCache<Commands>(Infinity, 200)
  const commandRuns = flights<Commands>()
  function agentCommands(p: Params<'agent.commands'>): Commands | Promise<Commands> {
    const { env, binary, own, secrets, cwd, untrusted, key } = listing(p.agent, p.project)
    const hit = commandCache.peek(key) // live by fetchedAt, against today's limits
    if (hit && !p.refresh && Date.now() - hit.fetchedAt < limits.modelsTtl) return hit
    const run = commandRuns.run(key, () =>
      timed(p.agent, (signal) => commander(p.agent)({ binary, own, env, cwd, signal, untrusted })).then(
        (commands) => {
          // ponytail: an agent whose list really empties keeps its old one until a kits change clears the cache
          const r = {
            commands: commands.length ? commands : (commandCache.peek(key)?.commands ?? []),
            fetchedAt: Date.now(),
          }
          commandCache.set(key, r)
          return r
        },
        (e) => ({ commands: [], error: failure(e, secrets), fetchedAt: Date.now() }),
      ),
    )
    return hit && !p.refresh ? hit : run
  }
  // A chat's own list (session.commands) as its project's listing, for the next new chat's composer.
  const noteCommands = (agent: AgentId, project: ProjectId, commands: SlashCommand[]) =>
    void (commands.length && commandCache.set(listing(agent, project).key, { commands, fetchedAt: Date.now() }))

  // agent.providers: an agent's provider catalog with this host's connections, from the user's home with the env its
  // chats get; kept as agent.models is, refresh after a key changes. One without providers of its own (AGENT_TRAITS)
  // lists none, its module unloaded.
  const providerCache = ttlCache<Promise<AgentProvider[]>>(limits.modelsTtl, 100)
  const agentProviders = (p: Params<'agent.providers'>) =>
    providerCache.once(p.agent, p.refresh, () => {
      const { env, binary, secrets } = settings.listEnv(p.agent)
      const list = async (signal: AbortSignal) =>
        AGENT_TRAITS[p.agent].providers
          ? ((await (await modules[p.agent]()).providers?.({ binary, env, cwd: home, signal })) ?? [])
          : []
      return timed(p.agent, list).catch((e) => {
        throw new Error(failure(e, secrets))
      })
    })

  // agent.usage: per agent (the host's account), from the user's home with the host layers' env.
  const usageCache = ttlCache<AgentUsage>(Infinity, 50) // by agent; a stale one still carries a live update (peek)
  const usageRuns = flights<AgentUsage>()
  // Credits with nothing to show: no balance, nothing used, no limit. A reading carries none then.
  const blank = (c: NonNullable<AgentUsage['credits']>) =>
    !c.unlimited && !Number(c.balance ?? 0) && !c.used && !c.limit
  const shown = (u: AgentUsage): AgentUsage => {
    if (!u.credits || !blank(u.credits)) return u
    const { credits: _, ...rest } = u
    return rest
  }
  // An API key's spend, read fresh each time: never in usageCache.
  const withSpent = (agent: AgentKind, u: AgentUsage): AgentUsage =>
    u.account?.kind === 'apiKey' && u.account.id ? { ...u, spent: spentOf(db.raw, agent, u.account.id, Date.now()) } : u
  // Two readings of one window: they end together (sources round a reset by up to a second), or one names no reset and
  // the other's is still to come. A window after its reset is a new one.
  const sameWindow = (a: UsageWindow, b: UsageWindow) =>
    a.label === b.label
    && (a.resetsAt !== null && b.resetsAt !== null
      ? Math.abs(a.resetsAt - b.resetsAt) < Duration.Minute
      : (a.resetsAt ?? b.resetsAt ?? Infinity) > Date.now())
  // Windows with what others say of them: a percentage that they lack, with its reset, and the windows that they lack.
  const filled = (windows: UsageWindow[], from: UsageWindow[]) => [
    ...from.filter((w) => !windows.some((x) => x.label === w.label)),
    ...windows.map((x) => {
      const w = x.usedPercent === null ? from.find((w) => sameWindow(w, x)) : undefined
      // a percentage comes with its reset, so that it ends with its window
      return w ? { ...x, usedPercent: w.usedPercent, resetsAt: x.resetsAt ?? w.resetsAt } : x
    }),
  ]
  const probe = (agent: AgentKind) =>
    usageRuns.run(agent, () => {
      const { env, binary, secrets } = settings.listEnv(agent)
      const who = hostAccount(agent).catch(() => null)
      const before = usageCache.peek(agent)
      return timed(agent, (signal) => usager(agent)({ binary, env, cwd: home, signal }))
        .then(
          (u) => redact(u, secrets),
          (e) => ({ windows: [], error: failure(e, secrets) }),
        )
        .then(async (u: Omit<AgentUsage, 'fetchedAt'>) => withAccount(u, await who))
        .then((u) => {
          // A live update that came while it read is newer than the read: it stays, and the read fills what it lacks.
          // Not told by the time: the update that asked for this read (liveUsage) may be of the same millisecond.
          const now = usageCache.peek(agent),
            live = now?.live && now !== before && now
          const { error, ...read } = u
          const r = shown(
            live
              ? { ...read, ...live, windows: filled(live.windows, u.windows) }
              : // A failed read says nothing new of the windows that a live update told.
                { ...u, ...(error && before?.live && { windows: before.windows, live: true }), fetchedAt: Date.now() },
          )
          usageCache.set(agent, r)
          return r
        })
    })
  // A read behind the answer, off the caller's stack: every client gets its result.
  const behind = (agent: AgentKind) =>
    void Promise.resolve(agent)
      .then(probe)
      .then((u) => broadcast('usage', { agent, usage: withSpent(agent, u) }))
      .catch((e: unknown) => console.warn(`duckdock hostd: usage read of ${agent}: ${String(e)}`))
  // A stale reading answers at once and is read again behind it; refresh waits for the read.
  function agentUsage(p: Params<'agent.usage'>): AgentUsage | Promise<AgentUsage> {
    const hit = usageCache.peek(p.agent) // live by fetchedAt, against today's limits
    if (hit && !p.refresh) {
      if (Date.now() - hit.fetchedAt >= limits.usageTtl && !usageRuns.has(p.agent)) behind(p.agent)
      return withSpent(p.agent, hit)
    }
    return probe(p.agent).then((u) => withSpent(p.agent, u))
  }
  // Every agent whose last reading showed a login or limits, read again (limits.usagePollMs), so a page opens fresh.
  const pollUsage = () => {
    for (const a of AGENTS) {
      const u = usageCache.peek(a)
      if (u && !u.error && (u.account?.id || u.windows.length) && !usageRuns.has(a)) behind(a)
    }
  }
  // agent.login: a sign-in this host runs, with the host layers' env (the home its chats use). Its end goes to every
  // client; a good one reads the agent's usage again. Given up after LOGIN_MS; a stop ends those still open.
  // send: the page's code typed back, for a sign-in that takes one (agent.loginCode)
  const signins = new Map<string, { cancel: () => void; send?: (code: string) => void }>()
  async function agentLogin(p: Params<'agent.login'>) {
    const f = loginer(p.agent)
    if (!f) throw new HostError('refused', `${p.agent} signs in through its CLI`)
    const { env, binary, secrets } = settings.listEnv(p.agent)
    const ways = { ...(p.console && { console: true }), ...(p.sso && { sso: true }) }
    const l = await f({ binary, env, cwd: home }, p.how, ways).catch((e) => {
      throw new Error(failure(e, secrets))
    })
    const id = crypto.randomUUID()
    const late = setTimeout(l.cancel, LOGIN_MS)
    signins.set(id, { cancel: () => (clearTimeout(late), l.cancel()), ...(l.send && { send: l.send }) })
    void l.done.then((r) => {
      clearTimeout(late)
      signins.delete(id)
      broadcast('login', { id, ...redact(r, secrets) })
      if (r.ok) behind(p.agent)
    })
    return { id, url: l.url, ...(l.code && { code: l.code }), ...(l.send && { paste: true as const }) }
  }
  // The login's id, name and plan facts onto the adapter's reading: the login's plan name wins over the adapter's
  // (claude's SDK says "max" for Ultra). Only a subscription's label is a plan; a key's is its provider.
  function withAccount(u: Omit<AgentUsage, 'fetchedAt'>, a: Account | null): Omit<AgentUsage, 'fetchedAt'> {
    if (!a || a.id === 'unknown') return u
    const { id, kind, label, email, tier, org, role } = a
    const own = settings.get({}).host.accounts?.[`${a.agent}:${id}`],
      name = own?.name
    const billing = withCharge(a.billing, own?.charge, Date.now())
    const plan = kind === 'subscription' ? (label ?? u.account?.plan) : u.account?.plan
    return {
      ...u,
      account: {
        kind: u.account?.kind ?? kind,
        ...u.account,
        id,
        ...(plan && { plan }),
        ...((email ?? u.account?.email) && { email: email ?? u.account?.email }),
        ...(name && { name }),
        ...(tier && { tier }),
        ...(org && { org }),
        ...(role && { role }),
        ...(billing && { billing }),
        ...(own?.hidden && { hidden: true as const }),
      },
    }
  }
  // A running chat's update: windows replace theirs by label, credits replace; everyone is told.
  // A live update often has no percentage (claude's rate_limit_event while allowed): the last known one stays, and
  // with none read yet (hostd just started) the full reading is fetched, else its fresh cache would hide it.
  function liveUsage(agent: AgentKind, e: Extract<AdapterEvent, { type: 'usage' }>) {
    const cached = usageCache.peek(agent),
      old = cached ?? { windows: [], fetchedAt: 0 }
    if (!cached && !usageRuns.has(agent)) behind(agent)
    const { error: _, ...rest } = old
    const usage = shown({
      ...rest,
      windows: filled(e.windows, old.windows),
      ...(e.credits && { credits: e.credits }), // blank ones replace the old too, then go
      fetchedAt: Date.now(),
      live: true,
    })
    usageCache.set(agent, usage)
    broadcast('usage', { agent, usage: withSpent(agent, usage) })
  }

  return {
    timed,
    checkModel,
    agentModels,
    agentCommands,
    noteCommands,
    agentProviders,
    agentUsage,
    pollUsage,
    agentLogin,
    liveUsage,
    commandCache,
    signins,
  }
}
