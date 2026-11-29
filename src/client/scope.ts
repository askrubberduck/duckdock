// The client's eddy scope, one a process, and its hooks for the app and the TUI. New client state goes here as a
// domain (AGENTS.md).
import { createScope } from '@askrubberduck/eddy'
import { createScopeHooks } from '@askrubberduck/eddy/react'
import { useEffect } from 'react'

import type { AgentKind, AgentOption, AgentUsage, HostStatus, ModelInfo, ProjectId, SettingsView } from '../protocol.ts'
import { hosts, LIST_RETRY, LIST_TTL, off, type LoadKind } from './host-domain.ts'
import { lists } from './lists-domain.ts'
import { msg, type Client } from './types.ts'

export const scope = createScope({ name: 'client', domains: [hosts, lists] })
export const { useDomainValue } = createScopeHooks(scope)

// An emit fails only on a reducer's bug; the TUI must not write to the terminal, so it is dropped.
const report = () => {}

// Each of names' entries while on, watching their kind's load for as long as it renders; off: none.
export function useHostsLoad(names: string[], kind: LoadKind, on = true) {
  const key = on ? names.join('\n') : '' // the effect's dependency: names by value
  const hs = key ? key.split('\n') : []
  useEffect(() => {
    for (const host of hs) scope.emit('hosts.watch', { host, kind }).catch(report)
    return () => {
      for (const host of hs) scope.emit('hosts.unwatch', { host, kind }).catch(report)
    }
  }, [key, kind])
  return useDomainValue('hosts', (s) => Object.fromEntries(hs.map((h) => [h, s.by[h]])))
}

// Whether host is up, for an effect that reads its answers again once it is back (a drop cleared them).
export const useUp = (host: string | undefined) => useDomainValue('hosts', (s) => !!host && !!s.by[host]?.up)

// One host's entry, watching its kind's load while on.
export const useHostLoad = (host: string, kind: LoadKind, on = true) => useHostsLoad([host], kind, on)[host]

// A host's call at once, as the call it stands for; conn's throws for a host it does not know.
const now = <T>(f: () => Promise<T>): Promise<T> => {
  try {
    return f()
  } catch (e) {
    return Promise.reject(e)
  }
}
let readN = 0 // a read's number: a read's answer lands unless a later read's answer already did

// settings.get of a host, its answer kept in the hosts domain for every reader; a failure shows only while no later
// answer landed.
export function readSettings(call: Client['call'], host: string): Promise<SettingsView> {
  const n = ++readN
  return now(() => call(host, 'settings.get', {})).then(
    (v) => (scope.emit('hosts.settings', { host, n, v, at: Date.now() }).catch(report), v),
    (e: unknown) => {
      scope.emit('hosts.settings', { host, n, err: msg(e), at: Date.now() }).catch(report)
      throw e
    },
  )
}

// kit.list of the kits' source and kit.status of a host, kept by the hosts domain as readSettings keeps settings.
export function readKitLib(call: Client['call'], src: string) {
  const n = ++readN
  return now(() => call(src, 'kit.list', {})).then(
    (v) => (scope.emit('hosts.kitLib', { host: src, n, v, at: Date.now() }).catch(report), v),
    (e: unknown) => {
      scope.emit('hosts.kitLib', { host: src, n, err: msg(e), at: Date.now() }).catch(report)
      throw e
    },
  )
}
export function readKits(call: Client['call'], host: string) {
  const n = ++readN
  return now(() => call(host, 'kit.status', {})).then(
    (r) => (scope.emit('hosts.kits', { host, n, v: r.kits, at: Date.now() }).catch(report), r.kits),
    (e: unknown) => {
      scope.emit('hosts.kits', { host, n, at: Date.now() }).catch(report)
      throw e
    },
  )
}

// host.status of a host, kept as readSettings keeps settings; refresh: hostd looks again (its login PATH).
const asking = new Map<string, number>() // host -> its reads under way
const ask = (host: string, d: number) => asking.set(host, (asking.get(host) ?? 0) + d)
scope.on('hosts.reset', () => (asking.clear(), listing.clear()))
export function loadStatus(call: Client['call'], host: string, refresh = false): Promise<HostStatus> {
  const n = ++readN
  ask(host, 1)
  return now(() => call(host, 'host.status', refresh ? { refresh: true } : {})).then(
    (v) => (ask(host, -1), scope.emit('hosts.status', { host, n, v, at: Date.now() }).catch(report), v),
    (e: unknown) => {
      ask(host, -1)
      scope.emit('hosts.status', { host, n, err: msg(e), at: Date.now() }).catch(report)
      throw e
    },
  )
}
// A project's PR listing and an origin's ticket listing as last read (store.ts loadPrs, loadTickets).
export const peekPrs = (host: string, project: ProjectId) => scope.read('lists').prs[`${host}/${project}`]
export const peekTickets = (origin: string) => scope.read('lists').tickets[origin]
export const peekLists = () => scope.read('lists')
export const peekStatus = (host: string) => scope.read('hosts').by[host]?.status ?? undefined
// host.status again, hostd looking again: after a login, an install, on leaving settings, on focus.
export const refreshStatus = (call: Client['call'], host: string) => void loadStatus(call, host, true).catch(() => {})
// host.status once: unless it is known or under way.
export const needStatus = (call: Client['call'], host: string) =>
  void (peekStatus(host) || asking.get(host) || loadStatus(call, host).catch(() => {}))
// agent.usage of a host's agent (hostd caches it 60 s; refresh: past the cache), kept by the domain's keepUsage; a
// failure is a reading with its error. usage notifications land there too (store.connect).
export function loadUsage(call: Client['call'], host: string, agent: AgentKind, refresh = false) {
  return now(() => call(host, 'agent.usage', { agent, ...(refresh && { refresh }) }))
    .catch((e: unknown): AgentUsage => ({ windows: [], error: msg(e), fetchedAt: Date.now() }))
    .then((u) => (scope.emit('hosts.usage', { host, agent, u, at: Date.now() }).catch(report), u))
}
// agent.models per host, agent and project, asked on first need and again LIST_TTL after (hostd caches 10 min too).
// A failure keeps what was listed (its error shows while nothing was) and asks again only after LIST_RETRY: a render
// that asks must never become a call loop when the host refuses. It runs from a render: nothing lands before a
// microtask.
export { LIST_RETRY, LIST_TTL }
const listing = new Map<string, number>() // "host/agent/project" -> the read asked and not answered yet
const keyOf = (agent: AgentKind, project?: ProjectId) => `${agent}/${project ?? ''}`
export function loadModels(call: Client['call'], host: string, agent: AgentKind, project?: ProjectId, at = Date.now()) {
  const key = keyOf(agent, project),
    f = `${host}/${key}`,
    x = scope.read('hosts').by[host]?.models[key]
  const e = scope.read('hosts').by[host]
  // a host that dropped is asked nothing: a render would ask on every frame, its failures landing nowhere
  if (listing.has(f) || (x && at < x.until) || (e && off(e))) return
  const n = ++readN
  listing.set(f, n)
  // the readers show it under way; an answer that already went out clears it, so it is not marked after
  queueMicrotask(() => listing.get(f) === n && void scope.emit('hosts.asked', { host, key }).catch(report))
  // a read from before a reset, or overtaken, lands nowhere
  const put = (x: { r?: { models: ModelInfo[]; options?: AgentOption[]; error?: string }; err?: string }) =>
    listing.get(f) === n
    && void (listing.delete(f), scope.emit('hosts.models', { host, key, at: Date.now(), ...x }).catch(report))
  void now(() => call(host, 'agent.models', { agent, ...(project && { project }) })) // its answer lands after the render
    .then(
      (r) => put({ r: { models: r.models, options: r.options, error: r.error } }),
      (e: unknown) => put({ err: msg(e) }),
    )
}
// The listing as shown: null while one is under way and none landed; undefined: never asked.
export function peekModels(
  host: string,
  agent: AgentKind,
  project?: ProjectId,
): { models: ModelInfo[]; options?: AgentOption[]; error?: string } | null | undefined {
  const x = scope.read('hosts').by[host]?.models[keyOf(agent, project)]
  // listing: a read asked in this render, before its mark lands
  const asked = !!x?.asking || listing.has(`${host}/${keyOf(agent, project)}`)
  if (!x) return asked ? null : undefined
  if (!x.models) return asked ? null : { models: [], ...(x.error && { error: x.error }) }
  return { models: x.models, ...(x.options && { options: x.options }), ...(x.error && { error: x.error }) }
}
// A render's read of a listing (the TUI's menus): asks it as loadModels does, shows what is there.
export const modelsOf = (call: Client['call'], host: string, agent: AgentKind, project?: ProjectId, at?: number) => (
  loadModels(call, host, agent, project, at),
  peekModels(host, agent, project)?.models ?? []
)
export const optionsOf = (call: Client['call'], host: string, agent: AgentKind, project?: ProjectId) => (
  loadModels(call, host, agent, project),
  peekModels(host, agent, project)?.options ?? []
)
// The host's tool updates (hostd caches them 1 h), asked when a page that offers them opens; refresh after an update.
export async function loadUpdates(client: Pick<Client, 'call'>, host: string, refresh = false) {
  const r = await client
    .call(host, 'tool.updates', refresh ? { refresh } : {})
    .catch((e: Error) => ({ latest: {}, error: e.message, fetchedAt: Date.now() }))
  await scope.emit('hosts.updates', { host, v: r })
}
export const peekUpdates = (host: string) => scope.read('hosts').by[host]?.updates ?? undefined
// The hosts' answers that the peek reads above return: each frontend's root subscribes with this, and its tree's
// renders peek. A load tick keeps these references, so it renders nothing.
export const useHostReads = () =>
  useDomainValue('hosts', (s) => Object.values(s.by).flatMap((e) => [e.status, e.updates, e.models]))

// A host's settings as last read, read again as host or connected changes; err: the last read's failure while none is
// known.
export function useSettings(call: Client['call'], host: string, connected: boolean) {
  useEffect(() => void readSettings(call, host).catch(() => {}), [host, connected])
  // a load tick moves the entry, not these two
  const { v, err } = useDomainValue('hosts', (s) => ({
    v: s.by[host]?.settings ?? null,
    err: s.by[host]?.settingsErr ?? '',
  }))
  return { v, err: v ? '' : err }
}
