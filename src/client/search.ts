// Search across chats (DD-91, its screen DD-145): the hosts' session.search answers merged into one list. Each host
// ranks by its own bm25, which does not compare across hosts: the order between them is (ts, host, session, seq),
// newest first. best: the palette's few, grouped by chat; recent: the full list, paged per host without reordering
// what is shown.
import { t } from '../i18n/index.ts'
import { ttlCache } from '../lib/cache.ts'
import { HIT_OFF, HIT_ON, SEARCH_MIN, SEARCH_PAGE, type MessageHit, type SearchMode } from '../protocol.ts'
import { ANSI } from './format.ts'
import { notify } from './notices.ts'
import { askOf, chatMark, key, msg, reach, rows, state, type Hit } from './store.ts'
import type { Client, HostState } from './types.ts'

// A query that searches messages: SEARCH_MIN characters, and not a project path (the palette's addAt).
export const searchable = (q: string) => q.trim().length >= SEARCH_MIN && !/^[/~]/.test(q.trim())

// A snippet as text runs, the matched ones hit: one line, never markup.
export function snippetParts(s: string) {
  let hit = false
  return s
    .replace(ANSI, '')
    .replace(/\s+/g, ' ')
    .replace(/[\x00\x01\x04-\x1f\x7f-\x9f]/g, '') // control characters (not the markers): plain text in a terminal
    .split(/([\u0002\u0003])/)
    .flatMap((x) => {
      if (x === HIT_ON || x === HIT_OFF) return ((hit = x === HIT_ON), [])
      return x ? [{ text: x, hit }] : []
    })
}

// A host's hit, and the chat it opens: the copy a move made of it where there is one (seq kept by the move).
export type Raw = { host: string; m: MessageHit }
export type MsgRow = { x: Hit & { session: NonNullable<Hit['session']> }; m: MessageHit; archived: boolean; id: string }
// Newest first; equal ts by host, session and seq, so the order is total.
const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0)
const order = (a: Raw, b: Raw) =>
  b.m.ts - a.m.ts || desc(a.host, b.host) || desc(a.m.session, b.m.session) || b.m.seq - a.m.seq

function chatOf(h: HostState, id: string): MsgRow['x'] | undefined {
  const s = h.sessions.find((x) => x.id === id)
  const ws = s && (h.workspaces.find((w) => w.id === s.workspace.id) ?? s.workspace)
  const project = ws && h.projects.find((p) => p.id === ws.projectId)
  if (!s || !ws || !project) return undefined
  return {
    host: h,
    project,
    ws,
    session: s,
    key: key(h.name, s.id),
    mark: chatMark(h.name, s),
    ask: askOf(s),
    unread: 0,
    at: s.activeAt ?? s.createdAt,
  }
}
function resolve(r: Raw, hosts = state.hosts): MsgRow | undefined {
  const h = hosts.find((x) => x.name === r.host),
    x = h && chatOf(h, r.m.session)
  if (!x) return undefined
  const ws = x.ws.movedTo,
    to = x.session.movedTo ?? ws, // the chat moved alone, or with its workspace
    th = to && hosts.find((y) => y.name === to.host && y.connected),
    copy = th?.sessions.find(
      (s) =>
        (to !== ws || s.workspace.id === ws!.workspace)
        && s.movedFrom?.session === x.session.id
        && s.movedFrom.host === r.host,
    ),
    y = (copy && chatOf(th!, copy.id)) ?? x
  return { x: y, m: r.m, archived: !!y.ws.archivedAt, id: `${y.key}#${r.m.seq}` }
}
// Resolved, one row per (chat, seq): a copy's own hit and its source's are one.
export function rowsOf(raws: Raw[], hosts = state.hosts) {
  const seen = new Set<string>()
  return raws
    .flatMap((r) => resolve(r, hosts) ?? [])
    .map((x) => ({ x, r: { host: x.x.host.name, m: { ...x.m, session: x.x.session.id } } }))
    .sort((a, b) => order(a.r, b.r))
    .flatMap(({ x }) => (seen.has(x.id) ? [] : (seen.add(x.id), [x])))
}
// The palette's: by chat, the chat of the newest hit first, archived chats after the others; 3 a chat, 5 in all.
function bestRows(raws: Raw[], hosts = state.hosts) {
  const by = new Map<string, MsgRow[]>()
  for (const x of rowsOf(raws, hosts)) by.set(x.x.key, [...(by.get(x.x.key) ?? []), x])
  const gs = [...by.values()]
  return [...gs.filter((g) => !g[0]!.archived), ...gs.filter((g) => g[0]!.archived)]
    .flatMap((g) => g.slice(0, 3))
    .slice(0, 5)
}

// What a search shows: rows, the hosts not searched (offline) or failed (with why), waiting while a host has not
// answered. more: the full list has pages left; loading: one is coming.
export interface Found {
  q: string
  rows: MsgRow[]
  total: number
  waiting: boolean
  offline: string[]
  failed: { host: string; why: string }[]
  more: boolean
  loading: boolean
}
// The notes a search shows besides its hits: hosts not searched, failed, still answering. id is the app's row key.
export const searchNotes = (f: Found) => [
  ...(f.waiting ? [{ id: 'm-wait', text: t('pal.searching') }] : []),
  ...(f.offline.length ? [{ id: 'm-off', text: t('pal.searchOffline', { hosts: f.offline.join(', ') }) }] : []),
  ...f.failed.map((x) => ({ id: `m-fail${x.host}`, text: t('pal.searchFailed', { host: x.host }) })),
]
// The full list's notes: the wait counts only while no hit shows; then the page still coming.
export const listNotes = (f: Found) => ({
  head: searchNotes({ ...f, waiting: f.waiting && !f.rows.length }),
  more: f.more || (f.loading && f.rows.length) ? [{ id: 'm-more', text: t('pal.loadingMore') }] : [],
})
const NO_FOUND: Found = {
  q: '',
  rows: [],
  total: 0,
  waiting: false,
  offline: [],
  failed: [],
  more: false,
  loading: false,
}
const WAIT_MS = 200
type Answer = { hits: MessageHit[]; total: number }
type Page = { got: Raw[]; total: number; more: boolean; busy: boolean; error?: string }

// One search box's: set(q) searches q once typing pauses (WAIT_MS); more() loads the full list's next pages until
// SEARCH_PAGE more rows show or none is left. The same query asked again within 30 s is the cached answer.
export function messageSearch(client: Pick<Client, 'call'>, mode: SearchMode, onChange: () => void) {
  const cache = ttlCache<Promise<Answer>>(30_000, 100)
  let q = '',
    gen = 0,
    timer: ReturnType<typeof setTimeout> | undefined,
    pages = new Map<string, Page>(),
    offline: string[] = []
  const ask = (host: string, after?: Raw) => {
    const p = { q, mode, ...(after && { after: { ts: after.m.ts, session: after.m.session, seq: after.m.seq } }) }
    return cache.once(`${host}\n${JSON.stringify(p)}`, false, () => client.call(host, 'session.search', p))
  }
  // The newest last key of the hosts with pages left: any row not below it is in its final place.
  const edge = () =>
    [...pages.entries()]
      .filter(([, p]) => p.more && !p.error)
      .map(([host, p]) => ({ host, r: p.got.at(-1)! }))
      .sort((a, b) => order(a.r, b.r))[0]
  const shown = () => {
    const all = [...pages.values()].flatMap((p) => p.got).sort(order),
      e = edge()
    return e ? all.filter((r) => order(r, e.r) <= 0) : all
  }
  const fetch = (my: number, host: string, after?: Raw) => {
    const p = pages.get(host)!
    p.busy = true
    return ask(host, after).then(
      (a) => {
        if (my !== gen) return
        Object.assign(p, {
          got: [...p.got, ...a.hits.map((m) => ({ host, m }))],
          total: a.total,
          more: mode === 'recent' && a.hits.length >= SEARCH_PAGE,
          busy: false,
        })
        onChange()
      },
      (e: unknown) => {
        if (my !== gen) return
        Object.assign(p, { error: msg(e), more: false, busy: false })
        onChange()
      },
    )
  }
  const start = (my: number) => {
    pages = new Map()
    offline = state.hosts.filter((h) => !h.connected).map((h) => h.name)
    const on = state.hosts.filter((h) => h.connected).map((h) => h.name)
    for (const h of on) pages.set(h, { got: [], total: 0, more: false, busy: true })
    onChange()
    for (const h of on) void fetch(my, h)
  }
  return {
    set(next: string) {
      if (next === q) return
      q = next
      const my = ++gen
      clearTimeout(timer)
      pages = new Map()
      onChange()
      if (searchable(q)) timer = setTimeout(() => my === gen && start(my), WAIT_MS)
    },
    async more() {
      const my = gen,
        from = shown().length
      while (my === gen && shown().length < from + SEARCH_PAGE) {
        const e = edge()
        if (!e || [...pages.values()].some((p) => p.busy)) return
        await fetch(my, e.host, e.r)
      }
    },
    get(hosts = state.hosts): Found {
      if (!searchable(q)) return { ...NO_FOUND, q }
      const ps = [...pages.entries()]
      const raws = mode === 'best' ? ps.flatMap(([, p]) => p.got) : shown()
      return {
        q,
        rows: mode === 'best' ? bestRows(raws, hosts) : rowsOf(raws, hosts),
        total: ps.reduce((n, [, p]) => n + p.total, 0),
        waiting: !ps.length || ps.every(([, p]) => p.busy),
        offline,
        failed: ps.flatMap(([host, p]) => (p.error ? [{ host, why: p.error }] : [])),
        more: !!edge(),
        loading: ps.some(([, p]) => p.busy),
      }
    },
    stop: () => (gen++, clearTimeout(timer)),
  }
}

// A row's author: "You", else the chat's agent.
export const authorOf = (x: MsgRow) => (x.m.role === 'user' ? t('pal.you') : x.x.session.agent)

// Picking a hit (DD-145 §8.1): a chat gone since says so; else open opens it and the store reaches the hit's seq.
export function openHit(x: MsgRow, open: () => void) {
  if (!rows().some((r) => r.key === x.x.key)) return void notify(t('toast.matchGone'), 'error')
  open()
  reach(x.x.key, x.m.seq)
}
