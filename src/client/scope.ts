// The client's eddy scope, one a process, and its hooks for the app and the TUI. New client state goes here as a
// domain (client/domains/, .agents/rules/client.md).
import { createScope } from '@askrubberduck/eddy'
import { createScopeHooks } from '@askrubberduck/eddy/react'
import { useEffect, useMemo, useRef } from 'react'

import { byEffort, isAgent } from '../agents.ts'
import { t } from '../i18n/index.ts'
import { flights, ttlCache } from '../lib/cache.ts'
import type { Lab } from '../lib/labs.ts'
import {
  isKind,
  silentSource,
  type AgentId,
  type AgentKind,
  type AgentOption,
  type AgentUsage,
  type AutomationId,
  type ModelInfo,
  type Result,
  type ProjectId,
  type WorkspaceId,
  type WorkspaceStatus,
  type HostTerm,
} from '../protocol.ts'
import { kept } from './chat/tags.ts'
import { answers, type AnswerDraft, type GatePicks, type ItemDraft } from './domains/answers.ts'
import { board } from './domains/board.ts'
import { chips } from './domains/chips.ts'
import { composers, type ComposerSlot, type PendingSend } from './domains/composer.ts'
import { gitOps, type GitOp } from './domains/git-ops.ts'
import { hidden } from './domains/hidden.ts'
import { hosts, LIST_RETRY, LIST_TTL, off, type LoadKind, type ReadKind, type Reads } from './domains/host.ts'
import { hub } from './domains/hub.ts'
import { installs } from './domains/installs.ts'
import { layouts } from './domains/layout.ts'
import { lists } from './domains/lists.ts'
import { hostMoves } from './domains/moves.ts'
import { notices } from './domains/notices.ts'
import { prefs, type Prefs } from './domains/prefs.ts'
import { stackSyncs } from './domains/stack-sync.ts'
import { termEnds } from './domains/term-ends.ts'
import { portForwards } from './ports/forwards.ts'
import { wsPorts } from './ports/ports.ts'
import { scriptPorts } from './ports/script-ports.ts'
import { key, msg, type Client } from './types.ts'

export const scope = createScope({
  name: 'client',
  domains: [
    hosts,
    lists,
    board,
    scriptPorts,
    portForwards,
    answers,
    chips,
    hidden,
    hub,
    termEnds,
    hostMoves,
    layouts,
    installs,
    composers,
    notices,
    prefs,
    gitOps,
    stackSyncs,
  ],
})
export const { useDomainValue } = createScopeHooks(scope)

// An emit fails only on a reducer's bug; the TUI must not write to the terminal, so it is dropped.
export const report = () => {}

// The prefs (domains/prefs.ts): read now, a lab's switch, and a change of some fields.
export const prefsRead = (): Prefs => scope.read('prefs')
export const labOn = (id: Lab) => scope.read('prefs').labs.includes(id)
export const setPrefs = (v: Partial<Prefs>) => void scope.emit('prefs.set', v).catch(report)

// The terminals that ended (domains/term-ends.ts): gone, till when a list naming one is stale (Infinity: ending); dying,
// till when the number of one that ended by itself is not free.
export const goneUntil = (k: string): number => scope.read('termEnds').gone[k] ?? 0
const dyingUntil = (k: string): number => scope.read('termEnds').dying[k] ?? 0
export const setGone = (k: string, until: number | null) => void scope.emit('termEnds.gone', { k, until }).catch(report)
export const clearEnds = () => void scope.emit('termEnds.clear').catch(report)
export const setDying = (k: string, until: number) => void scope.emit('termEnds.dying', { k, until }).catch(report)

// A draft's composer state (domains/composer.ts), and its change by f; an empty slot goes. Read and written at once: a
// second Enter sees the first send's guard.
const EMPTY: ComposerSlot = {}
export const composerOf = (k: string): ComposerSlot => scope.read('composers').by[k] ?? EMPTY
export function putComposer(k: string, f: (was: ComposerSlot) => ComposerSlot) {
  const by = scope.read('composers').by,
    was = by[k] ?? EMPTY,
    next = f(was)
  if (next === was) return
  const { [k]: _, ...rest } = by
  const kept = Object.values(next).some((v) => v !== undefined)
  void scope.emit('composers.set', kept ? { ...rest, [k]: next } : rest).catch(report)
}
// A draft's send in flight (its guard: read at once) and its bubble, as each frontend sets them.
export const isSending = (k: string | undefined) => !!k && !!composerOf(k).sending
export const setSending = (k: string | undefined, on: boolean) =>
  k && putComposer(k, (s) => (!!s.sending === on ? s : { ...s, sending: on || undefined }))
export const setPendingSend = (
  k: string | undefined,
  v: PendingSend | null | ((was: PendingSend | undefined) => PendingSend | null),
) =>
  k
  && putComposer(k, (s) => {
    const next = typeof v === 'function' ? v(s.pending) : v
    return !next && !s.pending ? s : { ...s, pending: next ?? undefined }
  })
// The subagents the human hid from a chat's children list (domains/hidden.ts), and hiding more or showing them again.
// keepHidden: the app's storage, loaded now and saved on each change; the TUI has none: they last till it quits.
const NONE: string[] = []
let saveHidden: ((by: Record<string, string[]>) => void) | undefined
export function keepHidden(store: { load(): Record<string, string[]>; save(by: Record<string, string[]>): void }) {
  saveHidden = store.save
  void scope.emit('hidden.set', store.load()).catch(report)
}
export const useHidden = (k: string) => useDomainValue('hidden', (s) => s.by[k] ?? NONE)
export const hiddenOf = (k: string) => scope.read('hidden').by[k] ?? NONE
function setHidden(k: string, ids: string[]) {
  const { [k]: _, ...rest } = scope.read('hidden').by,
    by = ids.length ? { ...rest, [k]: ids } : rest
  void scope.emit('hidden.set', by).catch(report)
  saveHidden?.(by)
}
export const hideSubs = (k: string, ids: string[]) => setHidden(k, [...new Set([...hiddenOf(k), ...ids])])
export const unhideSubs = (k: string, ids: string[]) =>
  setHidden(
    k,
    hiddenOf(k).filter((x) => !ids.includes(x)),
  )
export const useComposerSlot = (k: string | undefined) => useDomainValue('composers', (s) => (k && s.by[k]) || EMPTY)
// The one rule of a slot's end: its attachments last while its draft (draftOf: '' for a chat that is gone) tags them;
// a slot left with no attachment, no send and no hand-off goes.
export function sweepComposers(draftOf: (k: string) => string) {
  const by = scope.read('composers').by,
    out: Record<string, ComposerSlot> = {}
  let changed = false
  for (const [k, s] of Object.entries(by)) {
    const atts = kept(s.atts ? draftOf(k) : '', s.atts ?? []),
      next = atts.length < (s.atts?.length ?? 0) ? { ...s, atts: atts.length ? atts : undefined } : s
    if (next !== s) changed = true
    if (Object.values(next).some((v) => v !== undefined)) out[k] = next
    else changed = true
  }
  if (changed) void scope.emit('composers.set', out).catch(report)
}

// A question card's unsent answer: the one kept under k as the card mounts; keep: each change as it is made, so that the
// card which takes this one's place in the same render reads it, and the last as it unmounts.
export const keptAnswer = (k: string): AnswerDraft | undefined => scope.read('answers').by[k]
export function useKeepAnswer(k: string, draft: () => AnswerDraft | null) {
  const last = useRef(draft)
  last.current = draft
  const said = useRef('null')
  useEffect(() => {
    const d = draft(),
      s = JSON.stringify(d)
    if (s === said.current) return
    said.current = s
    void scope.emit('answers.keep', { k, draft: d }).catch(report)
  })
  useEffect(() => () => void scope.emit('answers.keep', { k, draft: last.current() }).catch(report), [k])
}

// An answer sent as its card had gone: nothing of it comes back.
export const dropAnswer = (k: string) => void scope.emit('answers.keep', { k, draft: null }).catch(report)

// The unsent words and picks on the factory items' own forms (domains/answers.ts), by host/project/key.
export const useItemDrafts = () => useDomainValue('answers', (s) => s.items)
const setItemDraft = (k: string, draft: ItemDraft | null) => void scope.emit('answers.item', { k, draft }).catch(report)
export const itemDraft = (k: string): ItemDraft => scope.read('answers').items[k] ?? {}
// The note as typed; wait: the one open now, kept from the first letter on.
export function typeNote(k: string, note: string, wait: string | undefined) {
  const d = itemDraft(k)
  setItemDraft(k, { ...d, note, wait: note.trim() && d.note?.trim() ? d.wait : wait })
}
// The note that the form shows, undefined: none, the foreman's draft stands. One cleared hides the draft of its own wait
// alone.
export const noteOf = (d: ItemDraft | undefined, wait: string | undefined) =>
  d?.note?.trim() || d?.wait === wait ? d?.note : undefined
// Its send landed: gone, but for words typed meanwhile. The picks stay, for an act that leaves the item at the gate.
export function noteSent(k: string, sent: string | undefined) {
  const d = itemDraft(k)
  if (d.note === sent) setItemDraft(k, d.picks ? { picks: d.picks } : null)
}
// Refused as stale and seen: the words stay, for the wait open now.
export const noteMoved = (k: string, wait: string | undefined) => setItemDraft(k, { ...itemDraft(k), wait })
export const picksOf = (d: ItemDraft | undefined, run: number): GatePicks =>
  d?.picks && d.picks.run === run ? d.picks : {}
export const pickGate = (k: string, run: number, p: GatePicks) =>
  setItemDraft(k, { ...itemDraft(k), picks: { ...picksOf(itemDraft(k), run), ...p, run } })

// The hub's move (client/hub.ts moveHub, by go) to a host; one refused as both sides hold is kept for the Kits banner.
export const setRefused = (to: string | null) => void scope.emit('hub.refused', to).catch(report)
export const hubMove = async (to: string | null, go: () => Promise<unknown>) => {
  await go().catch((e: unknown) => {
    if (isKind(e, 'choose') && !silentSource(e)) setRefused(to ?? 'local')
    throw e
  })
  setRefused(null)
}
// What the human confirmed of a move (client/hub.ts moveHub).
export type MoveOk = { own?: true; behind?: true }
// The question that a refused move puts, and what its yes confirms; null: the human cannot go on with it.
export const moveAsk = (e: unknown, to: string | null): { text: string; label: string; ok: MoveOk } | null => {
  const from = silentSource(e)
  if (from)
    return {
      text: t(from === 'unknown' ? 'hub.unknownAsk' : 'hub.silentAsk', { from, to: to ?? 'local' }),
      label: t('hub.ownGo'),
      ok: { own: true },
    }
  return isKind(e, 'behind') // its message names the folders (client/hub.ts askBehind)
    ? {
        text: t('hub.behindAsk', { what: msg(e), to: to ?? 'local' }),
        label: t('hub.behindGo'),
        ok: { behind: true },
      }
    : null
}

// Each of names' entries while on, watching their kind's load for as long as it renders; off: none.
export function useHostsLoad(names: string[], kind: LoadKind, on = true) {
  const hs = useWatches(names, kind, on)
  return useDomainValue('hosts', (s) => Object.fromEntries(hs.map((h) => [h, s.by[h]])))
}
function useWatches(names: string[], kind: LoadKind, on: boolean) {
  const key = on ? names.join('\n') : '' // the effect's dependency: names by value
  const hs = key ? key.split('\n') : []
  // only what changed: an unwatched host's load is dropped, so the others' would blink as one comes or goes
  const held = useRef(new Set<string>()).current
  useEffect(() => {
    for (const host of hs) if (!held.has(host)) scope.emit('hosts.watch', { host, kind }).catch(report)
    for (const host of held) if (!hs.includes(host)) scope.emit('hosts.unwatch', { host, kind }).catch(report)
    held.clear()
    hs.forEach((h) => held.add(h))
  }, [key, kind])
  useEffect(
    () => () => {
      for (const host of held) scope.emit('hosts.unwatch', { host, kind }).catch(report)
      held.clear()
    },
    [kind],
  )
  return hs
}
// One host's load watched while its reader renders ('': none).
const useWatch = (h: string, kind: LoadKind) =>
  useEffect(() => {
    if (!h) return
    scope.emit('hosts.watch', { host: h, kind }).catch(report)
    return () => void scope.emit('hosts.unwatch', { host: h, kind }).catch(report)
  }, [h, kind])
// A workspace's listening ports, its host's ports load watched while on; none while off. It takes the ports alone, so
// its reader renders when they change, not on every change of the host's entry.
export function usePorts(host: string | undefined, ws: WorkspaceId | undefined, on = true) {
  const h = on && host ? host : ''
  useWatch(h, 'ports')
  return wsPorts(
    useDomainValue('hosts', (s) => (h ? s.by[h]?.ports : null)),
    ws,
  )
}

// The terminals of a workspace, or the host's own (no ws), as the host lists them (hostd's host.terms), watched while on;
// null till a list lands.
export function useTerms(host: string | undefined, ws: WorkspaceId | undefined, on = true): HostTerm[] | null {
  const h = on && host ? host : ''
  useWatch(h, 'terms')
  const all = useDomainValue('hosts', (s) => (h ? s.by[h]?.terms : null))
  return useMemo(() => all?.filter((x) => x.workspace === ws) ?? null, [all, ws])
}

// The hosts' own terminals, by host, watched while on; null: its list is not read.
export function useHostsTerms(names: string[], on: boolean): Record<string, HostTerm[] | null> {
  const hs = useWatches(names, 'terms', on)
  const all = useDomainValue('hosts', (s) => Object.fromEntries(hs.map((h) => [h, s.by[h]?.terms ?? null])))
  return useMemo(
    () => Object.fromEntries(Object.entries(all).map(([h, xs]) => [h, xs?.filter((x) => !x.workspace) ?? null])),
    [all],
  )
}

// The human's name for a terminal, on its host; the list is read anew, so the name shows at once.
export async function renameTerm(
  call: Client['call'],
  host: string,
  x: Pick<HostTerm, 'workspace' | 'n'>,
  label: string,
) {
  await call(host, 'term.rename', { ...x, label })
  await readTerms(call, host)
}
// A host's terminals now, for those who watch its list too.
export async function readTerms(call: Client['call'], host: string) {
  const { terms } = await call(host, 'host.terms', {})
  await scope.emit('hosts.terms', { host, terms }).catch(report)
  return terms
}

// A terminal's key in the terminal ends.
export const endKey = (host: string, ws: WorkspaceId | undefined, n: number) => `${key(host, ws ?? '')}/${n}`
// The lowest terminal number of a workspace, or of the host itself, that is not taken: listed or used by the caller,
// ending, or just ended.
export function pickTerm(host: string, ws: WorkspaceId | undefined, taken: (n: number) => boolean) {
  let n = 1
  const ended = (k: string) => goneUntil(k) === Infinity || Date.now() < dyingUntil(k)
  while (taken(n) || ended(endKey(host, ws, n))) n++
  return n
}

// Whether host is up, for an effect that reads its answers again once it is back (a drop marked them down).
export const useUp = (host: string | undefined) => useDomainValue('hosts', (s) => !!host && !!s.by[host]?.up)

// One host's entry, watching its kind's load while on.
export const useHostLoad = (host: string, kind: LoadKind, on = true) => useHostsLoad([host], kind, on)[host]

let readN = 0 // a read's number: a read's answer lands unless a later read's answer already did

// Each read's call; refresh: hostd looks again (host.status: its login PATH); project, key, run: its sub key (a
// project's factory.list or settings.get, a key's factory.ready, a run's factory.reviews).
type ReadOpts = {
  refresh?: boolean
  project?: ProjectId
  key?: string
  run?: number
  ws?: WorkspaceId
  auto?: AutomationId
}
const READ: { [K in ReadKind]: (call: Client['call'], host: string, o: ReadOpts) => Promise<Reads[K]> } = {
  settings: (call, host, o) => call(host, 'settings.get', o.project ? { project: o.project } : {}),
  kits: (call, host) => call(host, 'kit.status', {}),
  kitLib: (call, host) => call(host, 'kit.list', {}),
  groups: (call, host) => call(host, 'group.list', {}),
  status: (call, host, o) => call(host, 'host.status', o.refresh ? { refresh: true } : {}),
  factory: (call, host, o) => call(host, 'factory.list', o.project ? { project: o.project } : {}),
  reviews: (call, host, o) => call(host, 'factory.reviews', { project: o.project!, key: o.key! }),
  talk: (call, host, o) => call(host, 'factory.talk', { project: o.project!, key: o.key! }),
  ready: (call, host, o) => call(host, 'factory.ready', { project: o.project!, key: o.key! }),
  line: (call, host, o) => call(host, 'factory.line', { project: o.project!, ...(o.key && { key: o.key }) }),
  artifacts: (call, host, o) => call(host, 'workspace.artifacts', { id: o.ws! }),
  threads: (call, host, o) => call(host, 'artifact.threads', { id: o.ws! }),
  scripts: (call, host, o) => call(host, 'script.list', { workspace: o.ws! }).then((r) => r.run),
  counts: (call, host) => call(host, 'factory.counts', {}),
  files: (call, host, o) => call(host, 'workspace.files', { id: o.ws! }).then((r) => r.files),
  remote: (call, host, o) => call(host, 'board.remote', { project: o.project! }),
  secrets: (call, host) => call(host, 'secret.list', {}),
  wsStatus: (call, host, o) => call(host, 'workspace.status', { id: o.ws! }),
  autos: (call, host) => call(host, 'automation.list', {}),
  autoRuns: (call, host, o) => call(host, 'automation.runs', o.auto ? { id: o.auto, limit: 200 } : {}),
  helpers: (call, host) => call(host, 'helper.list', {}),
  library: (call, host) => call(host, 'library.state', {}),
  bots: (call, host) => call(host, 'bot.list', {}),
  catalog: (call, host, o) => call(host, 'agent.catalog', o.refresh ? { refresh: true } : {}),
}
// A read's key in the hosts domain: kind, then its project, key and run that are set.
export function readKey<K extends ReadKind>(kind: K, o: Omit<ReadOpts, 'refresh'> = {}): K | `${K}/${string}` {
  const sub = [o.project, o.key, o.run, o.ws, o.auto].filter((x) => x !== undefined).join('/')
  return sub ? `${kind}/${sub}` : kind
}
// A read of a host, its answer kept in the hosts domain for every reader by kind, or kind/project; a failure shows
// only while no later answer landed. The call goes out at once; one that throws is a rejection. The same read asked
// again in the same tick (several readers' effects of one render) joins it: only within the tick, so a read after an
// act never gets an answer sent before it.
const sameTick = flights<unknown>()
export function readHost<K extends ReadKind>(
  call: Client['call'],
  host: string,
  kind: K,
  o: ReadOpts = {},
): Promise<Reads[K]> {
  const key = readKey(kind, o),
    k = `${host}\n${key}${o.refresh ? '\nrefresh' : ''}`
  return sameTick.run(k, () => {
    queueMicrotask(() => sameTick.drop(k)) // by the call that started the flight only: a joiner's drop would take a newer one
    const n = ++readN
    scope.emit('hosts.ask', { host, kind: key }).catch(report)
    return new Promise<Reads[K]>((r) => r(READ[kind](call, host, o))).then(
      (v) => (scope.emit('hosts.answer', { host, kind: key, n, v, at: Date.now() }).catch(report), v),
      (e: unknown) => {
        scope.emit('hosts.answer', { host, kind: key, n, err: msg(e), at: Date.now() }).catch(report)
        throw e
      },
    )
  }) as Promise<Reads[K]>
}
// A workspace's status that an act answered with (workspace.git): kept as its read's newest answer.
export const keepWsStatus = (host: string, ws: WorkspaceId, v: WorkspaceStatus) =>
  void scope
    .emit('hosts.answer', { host, kind: readKey('wsStatus', { ws }), n: ++readN, v, at: Date.now() })
    .catch(report)
// The workspace.git op that runs on a workspace (domains/git-ops.ts), and one run: its op kept till it settles.
export const gitBusyOf = (host: string, ws: WorkspaceId): GitOp | undefined => scope.read('gitOps').by[key(host, ws)]
export const useGitBusy = (host: string, ws: WorkspaceId) => useDomainValue('gitOps', (s) => s.by[key(host, ws)])
export function runGit(
  call: Client['call'],
  host: string,
  ws: WorkspaceId,
  op: GitOp,
  force = false,
  o: { onto?: string; from?: string } = {},
) {
  const k = key(host, ws)
  scope.emit('gitOps.start', { k, op }).catch(report)
  return call(host, 'workspace.git', { id: ws, op, ...o, ...(force && { force }) }).finally(
    () => void scope.emit('gitOps.end', { k }).catch(report),
  )
}
export const readSettings = (call: Client['call'], host: string) => readHost(call, host, 'settings')
// A host's settings once, unless they are known or under way.
export function needSettings(call: Client['call'], host: string) {
  const a = scope.read('hosts').by[host]?.reads.settings
  void (a?.v || a?.asking || a?.err || readSettings(call, host).catch(() => {}))
}
// A host's settings for a render that reads them: asked as it asks, and again LIST_RETRY after.
const settingsAsks = ttlCache<Promise<unknown>>(LIST_RETRY, 100)
export function askSettings(call: Client['call'], host: string) {
  const e = scope.read('hosts').by[host]
  if (!(e && off(e))) void settingsAsks.once(host, false, () => readSettings(call, host)).catch(() => {})
}
// kit.list of the kits' source and kit.status of a host
export const readKitLib = (call: Client['call'], src: string) => readHost(call, src, 'kitLib')
// group.list of the kits' source: the frontends' groups (kits/reads.ts useGroups)
export const readGroups = (call: Client['call'], src: string) => readHost(call, src, 'groups')
export const readKits = (call: Client['call'], host: string) => readHost(call, host, 'kits')
export const loadStatus = (call: Client['call'], host: string, refresh = false) =>
  readHost(call, host, 'status', { refresh })
scope.on('hosts.reset', () => listing.clear())
// A project's PR listing and an origin's ticket listing as last read (store.ts loadPrs, loadTickets).
export const peekPrs = (host: string, project: ProjectId) => scope.read('lists').prs[`${host}/${project}`]
export const peekTickets = (origin: string) => scope.read('lists').tickets[origin]
export const peekLists = () => scope.read('lists')
// The listings and the trackers' map that the peeks above return: each frontend's root subscribes with this.
const listReads = (s: ReturnType<typeof peekLists>) => [s.prs, s.tickets, s.repos]
export const useListReads = () => useDomainValue('lists', listReads)
export const peekStatus = (host: string) => scope.read('hosts').by[host]?.reads.status?.v ?? undefined
// A workspace's listening ports as last read (the hosts domain's 'ports' load, while a reader watches its host).
export const peekPorts = (host: string, ws: WorkspaceId) => wsPorts(scope.read('hosts').by[host]?.ports, ws)
// host.status again, hostd looking again: after a login, an install, on leaving settings, on focus.
export const refreshStatus = (call: Client['call'], host: string) => void loadStatus(call, host, true).catch(() => {})
// host.status once: unless it is known and current (not kept from before a drop) or under way.
export const needStatus = (call: Client['call'], host: string) => {
  const a = scope.read('hosts').by[host]?.reads.status
  void ((a?.v && !a.stale) || a?.asking || loadStatus(call, host).catch(() => {}))
}
// agent.usage of a host's agent (hostd caches it 60 s; refresh: past the cache), kept by the domain's keepUsage; a
// failure is a reading with its error. usage notifications land there too (store.connect).
export function loadUsage(call: Client['call'], host: string, agent: AgentId, refresh = false) {
  if (!isAgent(agent)) return Promise.resolve<AgentUsage>({ windows: [], fetchedAt: Date.now() }) // it tells none
  return call(host, 'agent.usage', { agent, ...(refresh && { refresh }) })
    .catch((e: unknown): AgentUsage => ({ windows: [], error: msg(e), fetchedAt: Date.now() }))
    .then((u) => (scope.emit('hosts.usage', { host, agent, u, at: Date.now() }).catch(report), u))
}
// agent.models per host, agent and project, asked on first need and again LIST_TTL after (hostd caches 10 min too).
// A failure keeps what was listed (its error shows while nothing was) and asks again only after LIST_RETRY: a render
// that asks must never become a call loop when the host refuses. It runs from a render: nothing lands before a
// microtask.
export { LIST_RETRY, LIST_TTL }
const listing = new Map<string, number>() // "host/agent/project" -> the read asked and not answered yet
const keyOf = (agent: AgentId, project?: ProjectId) => `${agent}/${project ?? ''}`
export function loadModels(call: Client['call'], host: string, agent: AgentId, project?: ProjectId, at = Date.now()) {
  const key = keyOf(agent, project),
    f = `${host}/${key}`,
    x = scope.read('hosts').by[host]?.models[key]
  const e = scope.read('hosts').by[host]
  // a host that dropped is asked nothing: a render would ask on every frame, its failures landing nowhere
  if (listing.has(f) || (x && at < x.until) || (e && off(e))) return
  void list(call, host, agent, project).catch(() => {})
}
// It asked now, past hostd's cache too: a check that the human asks for, or after a sign-in.
export const readModels = (call: Client['call'], host: string, agent: AgentId) =>
  list(call, host, agent, undefined, true)
function list(call: Client['call'], host: string, agent: AgentId, project?: ProjectId, refresh = false) {
  const key = keyOf(agent, project),
    f = `${host}/${key}`,
    n = ++readN
  listing.set(f, n)
  // the readers show it under way; an answer that already went out clears it, so it is not marked after
  queueMicrotask(() => listing.get(f) === n && void scope.emit('hosts.asked', { host, key }).catch(report))
  // a read from before a reset, or overtaken, lands nowhere
  const put = (x: { r?: Omit<Result<'agent.models'>, 'fetchedAt'>; err?: string }) =>
    listing.get(f) === n
    && void (listing.delete(f), scope.emit('hosts.models', { host, key, at: Date.now(), ...x }).catch(report))
  // its answer lands after the render
  return call(host, 'agent.models', { agent, ...(project && { project }), ...(refresh && { refresh }) }).then(
    // the agents list levels in their own orders; the menus show them from the lowest up
    (r) => {
      const { error, login, options } = r
      put({ r: { models: r.models.map((m) => ({ ...m, efforts: byEffort(m.efforts) })), options, error, login } })
      return r
    },
    (e: unknown) => {
      put({ err: msg(e) })
      throw e
    },
  )
}
// The listing as shown (asking: read again): null while one is under way and none landed; undefined: never asked.
export function peekModels(
  host: string,
  agent: AgentId,
  project?: ProjectId,
):
  | { models: ModelInfo[]; options?: AgentOption[]; error?: string; login?: string[]; asking?: true }
  | null
  | undefined {
  const x = scope.read('hosts').by[host]?.models[keyOf(agent, project)]
  // listing: a read asked in this render, before its mark lands
  const asked = !!x?.asking || listing.has(`${host}/${keyOf(agent, project)}`)
  if (!x) return asked ? null : undefined
  if (!x.models) return asked ? null : { models: [], ...(x.error && { error: x.error }) }
  return {
    models: x.models,
    ...(x.options && { options: x.options }),
    ...(x.error && { error: x.error }),
    ...(x.login && { login: x.login }),
    ...(asked && { asking: true as const }),
  }
}
// The host's tool updates (hostd caches them 1 h), asked when a page that offers them opens; refresh after an update;
// needs: with what that agent's models need.
export async function loadUpdates(client: Pick<Client, 'call'>, host: string, refresh = false, needs?: AgentKind) {
  const r = await client
    .call(host, 'tool.updates', { ...(refresh && { refresh }), ...(needs && { needs }) })
    .catch((e: Error) => ({ latest: {}, error: e.message, fetchedAt: Date.now() }))
  await scope.emit('hosts.updates', { host, v: r })
}
export const peekUpdates = (host: string) => scope.read('hosts').by[host]?.updates ?? undefined
// The hosts' answers that the peek reads above return: each frontend's root subscribes with this, and its tree's
// renders peek. A load tick keeps these references, so it renders nothing.
export const useHostReads = () =>
  useDomainValue('hosts', (s) =>
    Object.values(s.by).flatMap((e) => [e.reads.status?.v, e.reads.settings?.v, e.updates, e.models]),
  )

// A read of host for a page, read again as host or its key changes, as host comes back, and as again changes: its
// answer as the page shows it: while host is down, the kept one with the down text (read-only); back up, none till a
// read lands (the kept one would show as live), then the answer, with the failure while none is known. reload reads
// again and resolves once it landed.
export function usePageRead<K extends ReadKind>(
  call: Client['call'],
  host: string,
  kind: K,
  o: Omit<ReadOpts, 'refresh'> = {},
  again?: unknown,
) {
  const key = readKey(kind, o)
  const reload = () =>
    readHost(call, host, kind, o).then(
      () => {},
      () => {},
    )
  // a load tick moves the entry, not these
  const { a, up } = useDomainValue('hosts', (s) => ({ a: s.by[host]?.reads[key], up: !!s.by[host]?.up }))
  useEffect(() => void reload(), [host, key, up, again])
  const v = (up && a?.stale ? null : a?.v) ?? null
  return { v, err: v && up ? '' : (a?.err ?? ''), reload }
}
// A host's settings as a page shows them.
export const useSettings = (call: Client['call'], host: string) => usePageRead(call, host, 'settings')
// Hosts' answers of a read kind for one view, from the hosts domain: read asks a host's, and the answer lands there for
// every reader. A known answer shows at once. fresh: not while the host's newest read failed, so a form or a save is
// never built on settings that newer ones may have replaced.
export function useViewReads<K extends 'settings' | 'secrets'>(
  call: Client['call'],
  kind: K,
  hosts: readonly string[],
  fresh = false,
) {
  const known = useDomainValue('hosts', (s) =>
    Object.fromEntries(
      hosts.flatMap((h) => {
        const a = s.by[h]?.reads[kind]
        return a?.v && !(fresh && a.fails) ? [[h, a.v] as const] : []
      }),
    ),
  )
  const read = (h: string) => readHost(call, h, kind)
  return { known, read }
}

// A script this client starts: its first listening port within a minute is said, with Open (ports/script-ports.ts). A
// restart's old process may still listen a moment: its pids, as last read, are not the new run's.
export const waitPort = (host: string, ws: WorkspaceId, name: string) =>
  scope
    .emit('scriptPorts.started', {
      host,
      ws,
      name,
      at: Date.now(),
      skip: peekPorts(host, ws)
        .filter((p) => p.script === name)
        .map((p) => p.pid),
    })
    .catch(report)
