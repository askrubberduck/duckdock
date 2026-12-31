// The state that both frontends draw: the hosts' rows, each chat's events, output and marks, and the slices that a change
// bumps. store.ts and events.ts change it, and store.ts re-exports it for the frontends.
import type { LiveKind, Session, SessionEvent } from '../protocol.ts'
import type { Target } from './events.ts'
import { notify } from './notices.ts'
import { scope } from './scope.ts'
import { key, type HostState, type Key } from './types.ts'

export const state = {
  // The hosts as the hosts domain keeps them (domains/host.ts), in the client's order: frozen snapshots that a change
  // replaces, never changes. A test's assignment puts its hosts there as a client's update would.
  get hosts(): HostState[] {
    return shownHosts()
  },
  set hosts(hs: HostState[]) {
    const at = Date.now()
    scope.emit('hosts.order', { names: hs.map((h) => h.name), at }).catch(notify)
    for (const host of hs)
      scope.emit('hosts.snapshot', { host, at }).catch((e) => notify(e, 'error', { cause: `host:${host.name}` }))
  },
  events: new Map<Key, SessionEvent[]>(),
  seen: new Map<Key, number>(), // the last reply seq the user has looked at; see SeenStore
  selected: null as Key | null,
  live: new Map<Key, Map<string, { kind: LiveKind; text: string; end: number; parent?: string }>>(), // by chat, then block id: Notifications.live; end: its at plus its text's length
  outputs: new Map<string, string>(), // "host/session#id": a running command's output so far (Notifications.output), escapes dropped
  pending: new Map<Key, { id: string; name: string; at: number }>(), // a tool call the agent is still writing (Notifications.pending); at: our clock
  target: null as Target | null, // a search hit being opened (reach)
  inView: new Map<Key, ReadonlySet<string>>(), // the calls a chat's transcript shows in its running turn (callsInView)
}
// The names of the hosts that a client is connected to now, in its order.
export const connectedHosts = (hosts: readonly Pick<HostState, 'name' | 'connected'>[] = state.hosts) =>
  hosts.filter((h) => h.connected).map((h) => h.name)
// The projection: one array while the hosts' snapshots stay the same (a load tick moves the domain, not them), each with
// its drop time (HostEntry.downSince) as one object for as long as both stay.
let shownCut: { s: object | null; v: readonly HostState[] } = { s: null, v: [] }
const withDown = new WeakMap<HostState, HostState>()
function shownHosts(): HostState[] {
  const s = scope.read('hosts')
  if (shownCut.s === s) return shownCut.v as HostState[]
  const v = s.order.flatMap((name) => {
    const e = s.by[name],
      h = e?.host
    if (!h) return []
    if (!e.downSince) return [h]
    const x = withDown.get(h)
    if (x?.downSince === e.downSince) return [x]
    const y = Object.freeze({ ...h, downSince: e.downSince })
    withDown.set(h, y)
    return [y]
  })
  const same = v.length === shownCut.v.length && v.every((h, i) => h === shownCut.v[i])
  shownCut = { s, v: same ? shownCut.v : Object.freeze(v) }
  return shownCut.v as HostState[]
}
// A running ! shell's or tool call's output so far, until its end came.
export const outputOf = (k: Key, id: string) => state.outputs.get(`${k}#${id}`)
// The blocks a chat's agent is still writing (Notifications.live), oldest first: its text, and its thinking as its
// latest line; the main thread's, or with parent a sub-agent's (its call's id). Callers show them while its turn runs
// (midTurn). Their own slice (live:k): a tick redraws them alone.
export const liveBlocks = (k: Key, parent?: string) =>
  [...(state.live.get(k)?.values() ?? [])]
    .filter((x) => x.parent === parent)
    .map((x) => ({ ...x, line: x.text.trimEnd().split('\n').at(-1) ?? '' }))

// What a change touched: tree (hosts, projects, workspaces, session membership and marks, selected, seen),
// one chat's transcript (chat:k: events, pending, target), one session row's own fields (row:k), one chat's
// streaming blocks and command tails (live:k), drafts (the app's composer drafts, app/shared.ts), app (anything
// else: changed()).
export type Slice = 'tree' | 'drafts' | 'app' | `chat:${Key}` | `row:${Key}` | `live:${Key}`
let version = 0
// ponytail: an entry per chat:k and row:k ever bumped, kept for the process's life (one number each): dropping one
// would take versionOf back down, no longer a valid snapshot. Fold dropped ones into a base sum if it ever counts.
const versions = new Map<Slice, number>(),
  dirty = new Set<Slice>()
const subs = new Set<{ want: (s: Slice) => boolean; fn: () => void }>()
// A subscriber hears only a frame whose bumps include a slice it wants.
export function subscribeTo(want: (s: Slice) => boolean, fn: () => void) {
  const x = { want, fn }
  subs.add(x)
  return () => void subs.delete(x)
}
// The sum of the wanted slices' versions: it only rises, a useSyncExternalStore snapshot. One slice reads its own;
// a predicate walks them once per bump (version), as a render asks for it again between bumps.
const sums = new WeakMap<(s: Slice) => boolean, { version: number; n: number }>()
export const versionOf = (want: Slice | ((s: Slice) => boolean)) => {
  if (typeof want === 'string') return versions.get(want) ?? 0
  const was = sums.get(want)
  if (was?.version === version) return was.n
  let n = 0
  for (const [s, v] of versions) if (want(s)) n += v
  sums.set(want, { version, n })
  return n
}
// The versions move at once; subscribers hear once per frame, so a burst of events re-renders once.
let flushing: ReturnType<typeof setTimeout> | undefined
export function bump(...ss: Slice[]) {
  version++
  for (const s of ss) (versions.set(s, (versions.get(s) ?? 0) + 1), dirty.add(s))
  flushing ??= setTimeout(() => {
    flushing = undefined
    const d = [...dirty]
    dirty.clear()
    for (const x of subs) if (d.some(x.want)) x.fn()
  }, 16)
}
// Tests only (resetStore): the frame that waits is dropped.
export function dropFlush() {
  clearTimeout(flushing)
  flushing = undefined
}
export const changed = () => bump('app')

export function rows(): { host: HostState; session: Session; key: Key }[] {
  return state.hosts.flatMap((host) =>
    host.sessions.map((session) => ({ host, session, key: key(host.name, session.id) })),
  )
}
export const selectedRow = () => rows().find((r) => r.key === state.selected)
export const sessionOf = (k: Key) => {
  const i = k.lastIndexOf('/')
  return state.hosts.find((h) => h.name === k.slice(0, i))?.sessions.find((s) => s.id === k.slice(i + 1))
}

// A call a running background task of its chat carries on (BgTask.tool): a codex terminal, a codex sub-agent's spawn.
// It runs past its turn (callRuns) and keeps its output tail.
export const taskRuns = (k: Key, id: string) =>
  !!sessionOf(k)?.tasks?.some((x) => x.status === 'running' && x.tool === id)

// Chats on screen beside the selected one (the app's child panes: a chat's slot, a moved-out child), each as see() for
// that one while on: it reads its events once, counts as seen, and keeps its loaded pages (evict).
export const beside = new Set<Key>()
