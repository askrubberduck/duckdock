// A chat's events in memory: live and read events merged by seq, older pages on demand, the tail kept bounded, and the
// jump to a search hit.
// store.ts imports this module back: read its imports inside functions only, never at load.
import { t } from '../i18n/index.ts'
import type { Params, SessionEvent, SessionId } from '../protocol.ts'
import { notify, clear } from './notices.ts'
import { beside, bump, rows, state, taskRuns, type Slice } from './store.ts'
import { key, type Client, type Key } from './types.ts'

// When a live turn_start reached this UI ("host/session#seq"), for the running-turn timer. The latest turn per chat.
const received = new Map<string, number>()
export const forget = (k: Key) => {
  for (const r of received.keys()) if (r.startsWith(`${k}#`)) received.delete(r)
}
// A turn's start for its timer (app and TUI): hostd's clock may differ from ours, so when this UI got its turn_start,
// else its ts capped at now; or: with no turn_start loaded.
export const turnSince = (k: Key, start: { seq: number; ts: number } | undefined, or = Date.now()) =>
  (start && received.get(`${k}#${start.seq}`)) ?? Math.min(Date.now(), start?.ts ?? or)

// What a chat keeps in memory: the newest TAIL events (session.events limit), older pages of PAGE on demand
// (loadOlder), cut back to TAIL once the chat has not been selected for EVICT_MS. Tool output over OUT_CAP keeps
// its head and tail.
export const TAIL = 300
const PAGE = 300,
  EVICT_MS = 5 * 60_000,
  OUT_CAP = 64_000
function capped(e: SessionEvent): SessionEvent {
  if (e.type !== 'tool_result' || e.output.length <= OUT_CAP) return e
  const h = OUT_CAP / 2
  return {
    ...e,
    output: `${e.output.slice(0, h)}\n… ${t('common.charsCut', { n: e.output.length - OUT_CAP })} …\n${e.output.slice(-h)}`,
  }
}
// Puts e in its seq place: a push when it is the newest (live), a binary search otherwise. false: already there.
function insert(arr: SessionEvent[], e: SessionEvent) {
  let lo = arr.length
  if (lo && arr[lo - 1]!.seq >= e.seq) {
    let hi = lo
    lo = 0
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (arr[mid]!.seq < e.seq) lo = mid + 1
      else hi = mid
    }
    if (arr[lo]?.seq === e.seq) return false
  }
  arr.splice(lo, 0, e)
  return true
}

export function append(k: Key, evs: SessionEvent[], live: boolean) {
  // Live events can arrive before the backlog reply, so merge by seq. A new array per call (no sort): the TUI and
  // app memoize on its identity.
  const arr = state.events.get(k)?.slice() ?? []
  for (const raw of evs) {
    const e = capped(raw)
    if (!insert(arr, e)) continue
    // a call a background task carries on keeps its tail past its result (opencode's background shell)
    if ((e.type === 'tool_result' && !taskRuns(k, e.id)) || e.type === 'shell_end') state.outputs.delete(`${k}#${e.id}`)
    // A turn's end ends its calls (an interrupted one gets no result), as hostd's callsEnd: those whose latest
    // tool_call is before it (an older page's turn_end ends none of today's; a codex id may come again). ! shells and
    // calls a background task carries on run on.
    if (e.type === 'turn_end' && [...state.outputs.keys()].some((o) => o.startsWith(`${k}#`))) {
      const last = new Map<string, number>()
      arr.forEach((x, i) => x.type === 'tool_call' && last.set(`${k}#${x.id}`, i))
      const at = arr.indexOf(e)
      for (const o of state.outputs.keys())
        if ((last.get(o) ?? at) < at && !taskRuns(k, o.slice(k.length + 1))) state.outputs.delete(o)
    }
    if ((e.type === 'tool_call' && e.id === state.pending.get(k)?.id) || e.type === 'turn_end') state.pending.delete(k)
    if (e.type === 'turn_end' || e.type === 'turn_start') state.live.delete(k) // a start: what a gone process left
    else if (e.type === 'assistant_text' || e.type === 'thinking' || e.type === 'tool_result' || e.type === 'tool_call')
      for (const [id, x] of state.live.get(k) ?? [])
        if (
          e.type === 'tool_call'
            ? id === e.id // a call whose input streamed as text (claude's plan file)
            : e.type === 'tool_result'
              ? x.parent === e.id // a sub-agent's end
              : x.parent === e.parent && x.kind === (e.type === 'thinking' ? 'thinking' : 'text')
        )
          state.live.get(k)!.delete(id)
    if (live && e.type === 'turn_start') (forget(k), received.set(`${k}#${e.seq}`, Date.now()))
  }
  state.events.set(k, arr)
  if (live) trim(k)
}

// Whether a chat has events before the ones in memory (seqs start at 1 and have no gaps).
export const hasOlder = (k: Key) => (state.events.get(k)?.[0]?.seq ?? 1) > 1
// Loads the page before the oldest event in memory; clients call it when the transcript is scrolled to its top.
// Resolves when merged (or at once: nothing older, or already loading).
const loading = new Map<Key, Promise<void>>()
export let current: Client | undefined // connect()'s
// One session.events read per host at a time: hostd drops a connection whose unsent output passes limits.outBytes and
// a reply may be a quarter of that, so reading every chat at once (connect, a host back) cut the connection, failing
// every call on it, and again on each reconnect. go: still wanted when its turn comes. ponytail: a read that never
// answers holds the host's others; the connection's close rejects it. The open chat's read goes next, ahead of the
// others queued: on connect every chat queues, and over a phone's link the last one waited for all of them.
type Lane = { busy: boolean; q: { session: string; run: () => Promise<unknown> }[] }
const lanes = new Map<string, Lane>()
function nextRead(host: string, l: Lane) {
  if (l.busy || !l.q.length) return
  const i = Math.max(
    0,
    l.q.findIndex((j) => key(host, j.session) === state.selected),
  )
  l.busy = true
  void l.q
    .splice(i, 1)[0]!
    .run()
    .finally(() => ((l.busy = false), nextRead(host, l)))
}
export function readEvents(client: Client, host: string, p: Params<'session.events'>, go = () => true) {
  const l = lanes.get(host) ?? { busy: false, q: [] }
  lanes.set(host, l)
  return new Promise<SessionEvent[]>((done, fail) => {
    l.q.push({
      session: p.session,
      // current !== client: a later connect() (a test's next mount) took the store; this one's reads stop.
      run: () =>
        Promise.resolve()
          .then(() => (current === client && go() ? client.call(host, 'session.events', p) : []))
          .then(done, fail),
    })
    nextRead(host, l)
  })
}
export function loadOlder(k: Key): Promise<void> {
  const first = state.events.get(k)?.[0],
    r = rows().find((x) => x.key === k)
  if (!current || !r || !first || first.seq <= 1) return Promise.resolve()
  const client = current
  const p =
    loading.get(k)
    ?? readEvents(client, r.host.name, { session: r.session.id, since: 0, before: first.seq, limit: PAGE })
      .finally(() => loading.delete(k)) // before the bump: its render may load the next page
      .then(
        (evs) => {
          if (state.events.get(k)?.[0]?.seq !== first.seq) return // trimmed meanwhile: the page would leave a gap
          clear(`load:events:${k}`)
          append(k, evs, false)
          if (k === bottom) floors.set(k, state.events.get(k)!.length)
          bump(`chat:${k}`)
        },
        (err: Error) => void notify(err, 'error', { cause: `load:events:${k}` }),
      )
  loading.set(k, p)
  return p
}
// A chat's every event, page by page from the newest (an export): its own reads, the chat's window in memory
// untouched. A page may be short: hostd cuts a reply by bytes.
export async function allEvents(host: string, session: SessionId): Promise<SessionEvent[]> {
  const pages: SessionEvent[][] = []
  const client = current
  // before from the first page: a read without it subscribes the connection to the chat (hostd/server/server.ts)
  for (let before = Number.MAX_SAFE_INTEGER; ;) {
    if (!client) throw new Error(t('bar.offline'))
    const page = await readEvents(client, host, { session, since: 0, limit: PAGE, before })
    if (current !== client) throw new Error(t('bar.offline')) // a reconnect: its reads came back empty
    if (!page.length) break
    pages.unshift(page.map(capped))
    before = page[0]!.seq
    if (before <= 1) break
  }
  return pages.flat()
}
// The chat whose transcript sits at its bottom, as its client says (pinned): past its floor + PAGE it goes back to the
// floor, as live events come too, so a long chat renders a bounded tail. Scrolled up, loadOlder pages back in.
let bottom: Key | null = null
// A chat's floor, else TAIL: its length after a page loaded at its bottom. TAIL events fold into less than a screen
// there, and a cut back to TAIL would drop the page and load it again, over and over.
const floors = new Map<Key, number>()
export function pinned(k: Key, atBottom: boolean) {
  if (atBottom && reaching.has(k)) return // opened at its bottom on the way to a hit: the pages loaded stay
  if (atBottom) ((bottom = k), trim(k) && bump(`chat:${k}`))
  else if (bottom === k) bottom = null
}
function trim(k: Key) {
  const arr = state.events.get(k),
    floor = floors.get(k) ?? TAIL
  if (k !== bottom || !arr || arr.length <= floor + PAGE) return false
  state.events.set(k, arr.slice(-floor))
  return true
}
// Chats not selected for EVICT_MS go back to their newest TAIL events.
export const viewed = new Map<Key, number>() // when each chat stopped being the selected one
let evicting: ReturnType<typeof setInterval> | undefined
function evict() {
  const now = Date.now()
  const cut: Slice[] = []
  for (const [k, arr] of state.events) {
    if (
      k === state.selected
      || beside.has(k)
      || reaching.has(k)
      || arr.length <= TAIL
      || now - (viewed.get(k) ?? 0) < EVICT_MS
    )
      continue
    state.events.set(k, arr.slice(-TAIL))
    floors.delete(k)
    cut.push(`chat:${k}`)
  }
  if (cut.length) bump(...cut)
}

// Opening a chat at a search hit (DD-145 §8): its pages load back from the tail it opened with, as loadOlder does,
// until the hit's seq is in memory (ready: the view places the hit, then calls release). While k reaches, pinned and
// evict leave its pages alone. Two reads in a row that bring nothing (a failed read, no connection) give up.
// ponytail: waits up to 5 s for the chat's first read; a chat that never loads gives up then.
export type Target = { k: Key; seq: number; ready: boolean }
const reaching = new Set<Key>()
export function reach(k: Key, seq: number) {
  reaching.add(k)
  if (bottom === k) bottom = null
  const mine: Target = { k, seq, ready: false }
  state.target = mine
  bump(`chat:${k}`)
  const on = () => state.target === mine
  void (async () => {
    for (let i = 0; on() && !state.events.get(k)?.length && i < 50; i++) await new Promise((r) => setTimeout(r, 100))
    let idle = 0
    while (on()) {
      const first = state.events.get(k)?.[0]?.seq
      if (first !== undefined && first <= seq) return ((state.target = { ...mine, ready: true }), bump(`chat:${k}`))
      if (first === undefined || idle >= 2) return (notify(t('toast.matchNotReached'), 'error'), release(k))
      await loadOlder(k)
      idle = (state.events.get(k)?.[0]?.seq ?? first) < first ? 0 : idle + 1
    }
  })()
}
// The jump is over (placed, given up, cancelled): k's pages go back to pinned's rules.
export function release(k: Key) {
  reaching.delete(k)
  if (state.target?.k === k) ((state.target = null), bump(`chat:${k}`))
}

// connect()'s part: client reads from now on, and the eviction timer runs.
export function attachEvents(client: Client) {
  current = client
  evicting ??= setInterval(evict, 60_000)
  ;(evicting as { unref?: () => void }).unref?.()
}
// resetStore's part: no reads, pages, jump or eviction timer.
export function resetEvents() {
  clearInterval(evicting)
  for (const m of [received, loading, lanes, viewed, floors]) m.clear()
  evicting = current = undefined
  bottom = state.target = null
  reaching.clear()
}
