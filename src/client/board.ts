// The project board as both frontends show it: order, filters, threads, what a post is, live updates. Rendering is
// theirs.
import { useEffect, useMemo, useRef, useState } from 'react'

import { ttlCache } from '../cache.ts'
import { t } from '../i18n/index.ts'
import {
  CHAT_NOTES,
  humanIn,
  type Channel,
  type Params,
  type ChannelId,
  factoryBody,
  type FactoryItem,
  type FactoryNote,
  type Post,
  type PostAuthor,
  type PostId,
  type PostTag,
  type ProjectId,
  type Session,
  type SessionEvent,
  type SessionId,
  type UserOrigin,
  tagsIn,
  chatNames,
  bareToolName,
  type FeedOff,
  type Project,
  type Workspace,
} from '../protocol.ts'
import { type BoardMarks, type Page } from './board-domain.ts'
import { duckLabel } from './ducks.ts'
import { useFactoryList } from './factory-reads.ts'
import { FROM_LOOK } from './look.ts'
import { clear, notify } from './notices.ts'
import { labOn, report, scope, useDomainValue } from './scope.ts'
import { groups } from './sidebar.ts'
import { ANSI, rows, state } from './store.ts'
import { disputeCallOf, firstLine, verdictCallOf } from './tools.ts'
import type { Client, HostState } from './types.ts'

// The board's views, filters of its one feed. all: a muted label's posts stay out; chat: a thread whole when one of
// its posts is the chat's, by it or tagging it; channel: a private channel's posts, which no other view shows.
export type BoardFilter =
  | { k: 'all' }
  | { k: 'chat'; id: SessionId }
  | { k: 'channel'; id: ChannelId }
  | { k: 'hidden' }
type BoardRow = { post: Post; reply: boolean }

export const tagsYou = (p: Post) => p.tags.some((t) => t.kind === 'human')
// A post that tells the human: new (its first broadcast) and tagging @human, theirs too (the human's choice, 2026-11-15).
export const toastable = (p: Post, fresh: boolean) => fresh && !p.hidden && tagsYou(p)
// An agent's text as a terminal shows it: no escape sequences, control characters as spaces, line breaks kept.
export const termText = (s: string) => s.replace(ANSI, '').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ')
// A channel as a terminal may show it: its name and purpose (a chat's) cleaned.
export const termChannel = (c: Channel): Channel => ({ ...c, name: termText(c.name), purpose: termText(c.purpose) })
// A post as a terminal may show it: termText on its text, its author's title and every string of its call.
export const termPost = (p: Post): Post => ({
  ...p,
  text: termText(p.text),
  ...(p.author.kind === 'chat' && { author: { ...p.author, title: termText(p.author.title) } }),
  ...(p.author.kind === 'remote' && {
    author: {
      ...p.author,
      host: termText(p.author.host),
      ...(p.author.title !== undefined && { title: termText(p.author.title) }),
    },
  }),
  ...(p.call && { call: { method: p.call.method, args: termIn(p.call.args) } }),
})
const termIn = (o: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).map(([k, x]) => [k, termDeep(x)]))
const termDeep = (v: unknown): unknown =>
  typeof v === 'string' ? termText(v) : Array.isArray(v) ? v.map(termDeep) : v && typeof v === 'object' ? termIn(v) : v
const keysOf = (p: Post) => p.tags.flatMap((t) => (t.kind === 'ticket' ? [t.ref] : []))
// The chats a post belongs to: its author, and every chat it tags. The chat view and the list's order share this.
const chatIds = (p: Post) => [
  ...(p.author.kind === 'chat' ? [p.author.id] : []),
  ...p.tags.flatMap((t) => (t.kind === 'chat' ? [t.ref] : [])),
]
function passes(p: Post, f: BoardFilter, muted: readonly string[]) {
  if (f.k === 'hidden') return p.hidden
  if (p.hidden) return false
  if (f.k === 'channel') return p.channel === f.id
  if (p.channel) return false // a channel keeps out of the feed's other views
  switch (f.k) {
    case 'all':
      return !mutedPost(p, muted)
    case 'chat':
      return chatIds(p).includes(f.id)
  }
}
// A post all of whose labels the human muted: out of All, and no toast.
export const mutedPost = (p: Post, muted: readonly string[]) => {
  const keys = keysOf(p)
  return !!keys.length && keys.every((k) => muted.includes(k))
}
// A post's labels: its ticket tags; inherited, a reply's that its text does not name (hostd gave it its post's).
export const labelsOf = (p: Post) =>
  keysOf(p).map((key) => ({ key, inherited: !!p.parent && !new RegExp(`\\b${key}\\b`, 'i').test(p.text) }))
// A post tagging the human that still waits for them: not hidden, and no post of theirs in its thread after it.
// ponytail: a scan of the page per post; index the threads once a board page outgrows a few hundred posts
export function youOpen(p: Post, posts: readonly Post[]) {
  if (p.hidden || !tagsYou(p)) return false
  const topOf = topIn(new Map(posts.map((x) => [x.id, x]))),
    top = topOf(p)
  return !posts.some((x) => x.author.kind === 'human' && x.ts > p.ts && topOf(x) === top)
}

// Oldest first, as a chat; a reply right under its post (one level: a reply to a reply sits under the same top post),
// in its own time order. A reply whose post is filtered out or not loaded stands alone, as a top post.
// The top post of p's thread among those loaded.
const topIn =
  (byId: ReadonlyMap<PostId, Post>) =>
  (p: Post): PostId => {
    let x = p
    for (let i = 0; x.parent && byId.has(x.parent) && i < 50; i++) x = byId.get(x.parent)!
    return x.id
  }
export function boardRows(posts: readonly Post[], f: BoardFilter, muted: readonly string[] = []): BoardRow[] {
  const topOf = topIn(new Map(posts.map((p) => [p.id, p])))
  const hit = posts.filter((p) => passes(p, f, muted))
  const whole = f.k === 'chat' ? new Set(hit.map(topOf)) : undefined
  const shown = (whole ? posts.filter((p) => !p.hidden && whole.has(topOf(p))) : hit).toSorted((a, b) => a.ts - b.ts)
  const tops = new Set(shown.map((p) => p.id))
  const under = new Map<PostId, Post[]>()
  const rows: BoardRow[] = []
  for (const p of shown) {
    const top = topOf(p)
    if (top !== p.id && tops.has(top)) under.set(top, [...(under.get(top) ?? []), p])
  }
  const placed = new Set([...under.values()].flat().map((p) => p.id))
  for (const p of shown) {
    if (placed.has(p.id)) continue
    rows.push({ post: p, reply: false })
    for (const r of under.get(p.id) ?? []) rows.push({ post: r, reply: true })
  }
  return rows
}

// A post with its replies (boardRows' reply rows), oldest first.
export type Thread = { post: Post; replies: Post[] }
export function threads(posts: readonly Post[], f: BoardFilter, muted: readonly string[] = []): Thread[] {
  const out: Thread[] = []
  for (const r of boardRows(posts, f, muted))
    if (r.reply && out.length) out.at(-1)!.replies.push(r.post)
    else out.push({ post: r.post, replies: [] })
  return out
}
// The whole thread of the post id (it heads it or replies in it), whatever the filter, hidden posts too.
export function threadOf(posts: readonly Post[], id: PostId): Thread | undefined {
  const byId = new Map(posts.map((p) => [p.id, p])),
    topOf = topIn(byId),
    at = byId.get(id)
  if (!at) return undefined
  const top = topOf(at)
  return {
    post: byId.get(top)!,
    replies: posts.filter((p) => p.id !== top && topOf(p) === top).toSorted((a, b) => a.ts - b.ts),
  }
}
// A thread's replies shown under its post; the rest behind "N more".
export const REPLIES_SHOWN = 2

// Who wrote a post: the human, the factory, or the chat by the title the human knows (chatViewName).
export const who = (a: PostAuthor, sessions: readonly Pick<Session, 'id' | 'title' | 'handle'>[] = []): string => {
  // another host's post (DD-236): its writer there, and the host
  if (a.kind === 'remote')
    return t('board.onHost', {
      who:
        a.who === 'chat'
          ? chatViewName({ id: '?', title: a.title ?? '', handle: a.handle })
          : t(a.who === 'human' ? 'board.me' : 'board.factory'),
      host: a.host,
    })
  if (a.kind !== 'chat') return t(a.kind === 'human' ? 'board.me' : 'board.factory')
  const s = sessions.find((x) => x.id === a.id)
  return chatViewName({ id: a.id, title: s?.title || a.title, handle: s?.handle ?? a.handle })
}

// Within this of the one before, by the same author, a post goes on without its head.
const GROUP_MS = 5 * 60_000
const authorKey = (a: PostAuthor) =>
  a.kind === 'chat' ? a.id : a.kind === 'remote' ? `${a.host}\n${a.who}\n${a.handle ?? a.title ?? ''}` : a.kind
export const groupHead = (prev: Post | undefined, p: Post) =>
  !prev || authorKey(prev.author) !== authorKey(p.author) || p.ts - prev.ts > GROUP_MS

// A chat tag's name: the live chat's title, else a chat note's own text (the title the chat had when it came or left).
export const tagName = (p: Post, ref: string, live?: string) =>
  live || (p.note && CHAT_NOTES.includes(p.note) ? factoryBody(p.text) : '') || ref

// FOLD_MIN or more chat notes in a row (one note, one project, no replies, GROUP_MS apart at most) fold into one row.
export const FOLD_MIN = 3
export type QuietFold = { note: FactoryNote; posts: Post[] }
export function foldQuiet(ths: readonly Thread[]): (Thread | QuietFold)[] {
  const out: (Thread | QuietFold)[] = []
  const chatNote = (x: Thread) =>
    !x.replies.length && x.post.note && CHAT_NOTES.includes(x.post.note) ? x.post.note : undefined
  for (let i = 0; i < ths.length;) {
    const note = chatNote(ths[i]!)
    let j = i + 1
    while (
      note
      && j < ths.length
      && chatNote(ths[j]!) === note
      && ths[j]!.post.project === ths[i]!.post.project
      && ths[j]!.post.ts - ths[j - 1]!.post.ts <= GROUP_MS
    )
      j++
    if (note && j - i >= FOLD_MIN) out.push({ note, posts: ths.slice(i, j).map((x) => x.post) })
    else out.push(...ths.slice(i, j))
    i = j
  }
  return out
}

// What a post is, as both frontends draw it. call: a line chat's factory_* call (verdict and dispute as their cards,
// any other as its fields); note: a factory message, its body (the prefix gone) folded under one line, a reminder
// quiet (no body); text: anything else.
type PostView =
  | {
      kind: 'call'
      method: string
      verdict?: NonNullable<ReturnType<typeof verdictCallOf>>
      score?: { k: number; n: number } // a verdict's: criteria passed of all
      dispute?: NonNullable<ReturnType<typeof disputeCallOf>>
      fields: [string, string][]
    }
  | { kind: 'note'; note: FactoryNote; summary: string; body: string; quiet: boolean }
  | { kind: 'text'; text: string }
// factory.dispute_open is the factory_dispute tool's method.
const toolName = (method: string) => `duckdock.${method.replace('.', '_').replace(/_open$/, '')}`
export function postView(p: Post): PostView {
  if (p.call) {
    const name = toolName(p.call.method),
      verdict = verdictCallOf(name, p.call.args),
      dispute = disputeCallOf(name, p.call.args)
    return {
      kind: 'call',
      method: p.call.method,
      ...(verdict && {
        verdict,
        score: { k: verdict.criteria.filter((c) => c.pass).length, n: verdict.criteria.length },
      }),
      ...(dispute && { dispute }),
      fields: Object.entries(p.call.args).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]),
    }
  }
  if (p.note)
    return {
      kind: 'note',
      note: p.note,
      summary: t(`board.note.${p.note}`),
      body: factoryBody(p.text),
      quiet: quiet(p.note),
    }
  return { kind: 'text', text: p.text }
}
// A factory message that only reminds or informs: a quiet post, a one-line received message.
const quiet = (n: FactoryNote) => n === 'remind' || n === 'notice' || CHAT_NOTES.includes(n)

// A message hostd sent the chat, not the human's (UserOrigin), as both frontends draw it. strip (V1): it asks for work
// (a task, a rework, a board post that woke the chat, another chat's message or task, a review brief), its text
// shown; else (V2) one line: it only reminds or informs. glyph, tone: its source's (FROM_LOOK; a failure's report err);
// label: the source's word ("·" after it, unless named: it reads on into the sender, "task from chat X · ws"); what:
// the head's words after the sender; chat: the sending chat, to link; by: a post's other
// author; ticket: the factory's; text: the message without the agent's frame.
interface FromView {
  glyph: string
  tone: (typeof FROM_LOOK)[keyof typeof FROM_LOOK]['tone'] | 'err'
  strip: boolean
  label: string
  named: boolean
  what?: string
  chat?: { id: SessionId; title: string }
  by?: string
  ticket?: string
  text: string
}
export function fromOf(o: UserOrigin): FromView {
  const base = { ...FROM_LOOK[o.kind], text: o.body, strip: true, named: o.kind === 'chat' }
  switch (o.kind) {
    case 'factory':
      return {
        ...base,
        ...(o.bad && { tone: 'err' as const }),
        strip: !quiet(o.note),
        label: t('msg.factory'),
        what: t(`board.note.${o.note}`),
        ticket: o.ticket,
      }
    case 'board':
      return {
        ...base,
        label: t('msg.board'),
        ...(o.author.kind === 'chat'
          ? { chat: { id: o.author.id, title: who(o.author) }, what: t(o.why === 'tag' ? 'msg.tagged' : 'msg.replied') }
          : o.author.kind === 'remote'
            ? { by: who(o.author), what: t(o.why === 'tag' ? 'msg.tagged' : 'msg.replied') }
            : o.why === 'tag' // the human's or the factory's tag, one phrase ("you tagged this chat")
              ? { what: t(o.author.kind === 'human' ? 'msg.youTagged' : 'msg.factoryTagged') }
              : { by: who(o.author), what: t('msg.replied') }),
      }
    case 'chat':
      return {
        ...base,
        label: t(o.task ? 'msg.taskFrom' : o.auto ? 'msg.fromSub' : 'msg.fromChat'),
        what: o.workspace,
        chat: { id: o.from, title: o.title },
      }
    case 'review':
      return {
        ...base,
        strip: !o.remind,
        label: t('msg.review'),
        what: t(`board.note.${o.remind ? 'remind' : 'review'}`),
      }
  }
}

// The ticket keys a page of posts tags, for the filter chips: most tagged first.
export function ticketsOf(posts: readonly Post[]): string[] {
  const n = new Map<string, number>()
  for (const p of posts) for (const t of p.tags) if (t.kind === 'ticket') n.set(t.ref, (n.get(t.ref) ?? 0) + 1)
  return [...n].toSorted((a, b) => b[1] - a[1]).map(([k]) => k)
}

// The tag a view puts in front of the human's post (its chat's), unless the text names it already.
export const viewTag = (f: BoardFilter) => (f.k === 'chat' ? `@${f.id}` : null)
// Named as tagsIn reads a tag: whole, a ticket's key in any case, a chat's id as it is.
export const withTag = (text: string, tag: string | null) =>
  tag
  && !new RegExp(
    `(?<![\\w@#])${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`,
    tag.startsWith('#') ? 'i' : '',
  ).test(text)
    ? `${tag} ${text}`
    : text
// The option the human answered a post with: their reply to it whose text is one of its labels.
export const pickedOf = (p: Post, posts: readonly Post[]) =>
  p.options?.length
    ? posts
        .find(
          (x) => x.author.kind === 'human' && x.parent === p.id && p.options!.some((o) => o.label === x.text.trim()),
        )
        ?.text.trim()
    : undefined
// The newest shown post whose options the human has not answered: the app's 1–9 pick it with no focus on it.
export const lastAsk = (shown: readonly Post[], posts: readonly Post[]) =>
  shown.findLast((p) => !!p.options?.length && pickedOf(p, posts) === undefined)

export type { BoardMarks }
export const NO_MARKS: BoardMarks = { read: {}, muted: [] }
// Where a client keeps a board's marks by pageKey: the app's localStorage, the TUI's prefs.json. The board domain holds
// the copy each frontend shows; a save and a toast read the store.
export type MarksStore = { load: (k: string) => BoardMarks; save: (k: string, m: BoardMarks) => void }
// The marks changed from the stored ones (another client may have saved since this one read them): into the domain
// and the store. Unchanged: nothing.
function saveMarks(store: MarksStore, k: string, f: (m: BoardMarks) => BoardMarks) {
  const cur = store.load(k),
    m = f(cur)
  if (m === cur) return
  scope.emit('board.marks', { k, m }).catch(report)
  store.save(k, m)
}
// A label muted on board k, or back.
export const muteLabel = (store: MarksStore, k: string, label: string, on: boolean) =>
  saveMarks(store, k, (m) => ({ ...m, muted: on ? [...m.muted, label] : m.muted.filter((x) => x !== label) }))
// A board's marks as a frontend shows them (as stored when it opens, then its own saves), and the view shown read
// up to its newest post once its page loaded.
// k undefined: no board (all projects'), no marks.
export function useBoardMarks(
  store: MarksStore,
  k: string | undefined,
  view: { posts: readonly Post[]; loaded: boolean; f: BoardFilter },
) {
  // read from the store at each open; the domain's copy wins once it changes after that (a save)
  const open = useMemo(() => ({ m: k ? store.load(k) : NO_MARKS, was: k && scope.read('board').marks[k] }), [k])
  const now = useDomainValue('board', (s) => (k ? s.marks[k] : undefined))
  const m = now && now !== open.was ? now : open.m
  useEffect(
    () => void (k && view.loaded && saveMarks(store, k, (x) => readAll(view.posts, view.f, x))),
    [k, view.posts, view.loaded, viewKey(view.f)],
  )
  return m
}
export const viewKey = (f: BoardFilter) => (f.k === 'chat' ? `c:${f.id}` : f.k === 'channel' ? `ch:${f.id}` : f.k)
// The view opened: read up to its newest post.
export const readAll = (posts: readonly Post[], f: BoardFilter, m: BoardMarks): BoardMarks => {
  const last = Math.max(0, ...boardRows(posts, f, m.muted).map((r) => r.post.ts))
  return last > (m.read[viewKey(f)] ?? 0) ? { ...m, read: { ...m.read, [viewKey(f)]: last } } : m
}
const unreadIn = (posts: readonly Post[], f: BoardFilter, m: BoardMarks) => {
  const since = m.read[viewKey(f)] ?? 0
  return boardRows(posts, f, m.muted).filter(
    (r) => r.post.ts > since && r.post.author.kind !== 'human' && !(r.post.note && CHAT_NOTES.includes(r.post.note)),
  ).length
}

// The chat's row in both lists: its title, or its duck's name when the title is empty.
export const chatViewName = (c: { id: string; title: string; handle?: string }) => {
  const title = c.title.trim()
  return title || (c.handle ? duckLabel(c.handle) : c.id)
}

// The posts that wait for the human, muted labels (a post's project's, in all projects) left out: each count and the jump
// share this.
export const waitingOf = (
  posts: readonly Post[],
  muted: readonly string[] | ((p: Post) => readonly string[]) = [],
): Post[] => posts.filter((p) => youOpen(p, posts) && !mutedPost(p, typeof muted === 'function' ? muted(p) : muted))
// The jump through the posts that wait: the next one each time, round.
export function useNextWait() {
  const n = useRef(0)
  return (ps: readonly Post[]) => (ps.length ? ps[n.current++ % ps.length] : undefined)
}
// The board's list beside its feed: the wait count, hidden posts, muted labels, and the project's chats (unread first,
// then the latest post, silent last).
export function sideOf(
  posts: readonly Post[],
  chats: readonly Pick<Session, 'id' | 'title' | 'status' | 'handle' | 'agent' | 'feedOff'>[],
  m: BoardMarks,
  channels: readonly Channel[] = [],
) {
  const spoken = new Map<string, number>()
  for (const p of posts) {
    if (p.hidden || p.channel) continue
    for (const id of chatIds(p)) spoken.set(id, Math.max(spoken.get(id) ?? 0, p.ts))
  }
  return {
    you: waitingOf(posts, m.muted).length,
    hidden: posts.filter((p) => p.hidden).length,
    chats: chats
      .map((c) => ({ ...c, unread: unreadIn(posts, { k: 'chat', id: c.id }, m) }))
      .toSorted((a, b) => {
        if (a.unread > 0 !== b.unread > 0) return a.unread > 0 ? -1 : 1
        return (spoken.get(b.id) ?? 0) - (spoken.get(a.id) ?? 0)
      }),
    channels: channels
      .filter((c) => !c.closed)
      .map((c) => ({ ...c, unread: unreadIn(posts, { k: 'channel', id: c.id }, m), human: humanIn(c) })),
    archived: channels.filter((c) => c.closed),
    muted: m.muted,
  }
}
export { humanIn }

// A project's board in the board domain (board-domain.ts), one copy for the app, the TUI and the all-projects feed.
export const pageKey = (host: string, project: ProjectId) => `${host}/${project}`
let boardN = 0 // a read's number: only the latest read of a page lands

// board.list of a project into its page: the posts pushed meanwhile stay in. A failure keeps the page, marks it loaded
// and says so in a toast, which the next good read clears.
export function readBoard(call: Client['call'], host: string, project: ProjectId): Promise<void> {
  const k = pageKey(host, project),
    n = ++boardN
  scope.emit('board.ask', { k, n }).catch(report)
  return call(host, 'board.list', { project }).then(
    (ps) => (hold(ps), clear(`load:board:${k}`), void scope.emit('board.listed', { k, n, posts: ps }).catch(report)),
    (e: unknown) => (
      notify(e, 'error', { cause: `load:board:${k}` }),
      void scope.emit('board.listed', { k, n }).catch(report)
    ),
  )
}
// channel.list of a project into its page; a failure keeps the page's.
export const readChannels = (call: Client['call'], host: string, project: ProjectId) =>
  call(host, 'channel.list', { project }).then(
    (cs) => void scope.emit('board.channels', { k: pageKey(host, project), cs }).catch(report),
    () => {},
  )
// The human's post, in its page at once (the human, 2026-11-29); its push then replaces it by id.
export const sayOnBoard = (call: Client['call'], host: string, params: Params<'board.say'>) =>
  call(host, 'board.say', params).then(
    (p) => (
      hold([p]),
      void scope.emit('board.post', { k: pageKey(host, params.project), p, fresh: false }).catch(report),
      p
    ),
  )
// A channel's join or close, in its page at once, as a post is.
export const channelAct = (
  call: Client['call'],
  host: string,
  m: 'channel.join' | 'channel.close',
  params: Params<'channel.join'>,
) =>
  call(host, m, params).then(
    (c) => (void scope.emit('board.channel', { k: pageKey(host, params.project), c }).catch(report), c),
  )
// The board's pushes into the domain, one listener for a client however many boards it shows.
const following = new WeakSet<object>()
export function followBoard(c: Pick<Client, 'on'>) {
  if (following.has(c)) return
  following.add(c)
  c.on((u) => {
    if (u.type === 'post') {
      const { type: _, host, new: fresh, ...p } = u
      hold([p])
      return void scope.emit('board.post', { k: pageKey(host, p.project), p, fresh: !!fresh }).catch(report)
    }
    if (u.type === 'channel') {
      const { type: _, host, ...c } = u
      return void scope.emit('board.channel', { k: pageKey(host, c.project), c }).catch(report)
    }
  })
}
// Live posts of one project of one host, as they land in its page; fresh: just written (Notifications.post new).
export const onPost = (host: string, project: ProjectId, fn: (p: Post, fresh: boolean) => void) =>
  scope.on('board.post', (a) => void (a.input.k === pageKey(host, project) && fn(a.input.p, a.input.fresh)))
// A project's page as the domain keeps it; undefined: never opened.
export const useBoardPage = (host: string | undefined, project: ProjectId | undefined): Page | undefined =>
  useDomainValue('board', (s) => (host && project ? s.pages[pageKey(host, project)] : undefined))

// A project's board open, one rule for the app and the TUI: its page read and followed, its factory items read, then
// seen (again as a fresh post tags the human), then its channels read. A failed seen is dropped: the next open asks
// again. read: this opening's read settled. No host or project (all projects'): nothing.
const NO_ITEMS: FactoryItem[] = []
export function useBoardOpen(client: Pick<Client, 'call' | 'on'>, host?: string, project?: ProjectId) {
  // the board whose read this opening settled: a closed or another board's read is not this one's
  const k = host && project ? pageKey(host, project) : undefined
  const [done, setDone] = useState<string>()
  useEffect(() => {
    setDone(undefined)
    if (!host || !project) return
    let live = true
    followBoard(client)
    void readBoard(client.call, host, project).then(() => live && setDone(k))
    return () => void (live = false)
  }, [host, project])
  const items = useFactoryList(client, host, project)?.v?.items ?? NO_ITEMS
  useEffect(() => {
    if (!host || !project) return
    const seen = () => void client.call(host, 'board.seen', { project }).catch(() => {})
    seen()
    const off = onPost(host, project, (p, fresh) => void (toastable(p, fresh) && seen()))
    void readChannels(client.call, host, project)
    return off
  }, [host, project])
  return { items, read: !!k && done === k }
}

// A fresh post that tags the human while its board is not shown (shown: the frontend's open board, or all projects'),
// none of its labels muted: a toast with its author, its project and its text's first line, cut. Its Open shows the
// board at the post, in the view that shows it (a private channel's post: its channel). term: the frontend's own copy of the post (the TUI's terminal-safe text); sent: its own call
// beside the toast (the app's desktop notification).
const TOAST_TEXT = 120
// The view a post shows in: its channel's, else the project stream (which leaves channels out).
export const viewOfPost = (p: Post): BoardFilter => (p.channel ? { k: 'channel', id: p.channel } : { k: 'all' })
export const onTagged = (
  client: Pick<Client, 'on'>,
  o: {
    store: MarksStore
    shown: (host: string, project: ProjectId) => boolean
    open: (host: string, project: ProjectId, at: PostId, view: BoardFilter) => void
    term?: (p: Post) => Post
    sent?: (by: string, project: string) => void
  },
) =>
  client.on((u) => {
    if (u.type !== 'post' || !labOn('board')) return
    const { type: _, host, new: fresh, ...raw } = u
    const p = o.term ? o.term(raw) : raw
    if (!toastable(p, !!fresh) || o.shown(host, p.project)) return
    if (mutedPost(p, o.store.load(pageKey(host, p.project)).muted)) return
    const h = state.hosts.find((x) => x.name === host),
      by = who(p.author, h?.sessions),
      project = h?.projects.find((x) => x.id === p.project)?.name ?? p.project
    notify(t('board.toast', { who: by, project, text: p.text.split('\n')[0]!.slice(0, TOAST_TEXT) }), 'info', {
      act: { label: t('board.open'), run: () => o.open(host, p.project, p.id, viewOfPost(p)) },
    })
    o.sent?.(by, project)
  })

// A project of the all-projects feed (DD-239): a sidebar group (one origin on several hosts is one), its feed on. It
// reads one host's board, the open one's, else its first connected: the hub relays the other hosts' posts to it. on:
// each connected copy, each read at once (board.seen); you: their posts for the human, the most of them (a relayed
// post counts on each); n: its colour, by its place.
export interface FeedScope {
  key: string
  name: string
  host: string
  project: ProjectId
  on: { host: string; project: ProjectId }[]
  you: number
  n: number
}
export function feedScopes(hosts: HostState[], cur?: { host: string; project: ProjectId }): FeedScope[] {
  return groups(hosts)
    .flatMap((g) => {
      const on = g.on.filter((x) => x.h.connected && x.p.feed !== false)
      const main = on.find((x) => x.h.name === cur?.host && x.p.id === cur.project) ?? on[0]
      return main
        ? [
            {
              key: g.key,
              name: g.name,
              host: main.h.name,
              project: main.p.id,
              on: on.map((x) => ({ host: x.h.name, project: x.p.id })),
              you: Math.max(...on.map((x) => x.p.boardYou ?? 0)),
            },
          ]
        : []
    })
    .map((s, n) => ({ ...s, n }))
}
// The scope a project of a host reads in, if any.
export const scopeOf = (scopes: readonly FeedScope[], host: string, project: ProjectId) =>
  scopes.find((s) => s.on.some((x) => x.host === host && x.project === project))

// The all-projects feed's posts, all or one project's (only, its key): a label muted in a post's project keeps the post out
// of shown and waiting, as in that project's own feed. youIn: how many wait in a project, or in all; muted: each label
// with its project. Each board's marks are read once.
export function feedAllView(
  store: MarksStore,
  scopes: readonly FeedScope[],
  { posts, where }: { posts: readonly Post[]; where: ReadonlyMap<PostId, FeedScope> },
  only?: string,
) {
  const by = new Map(scopes.map((s) => [s.key, store.load(pageKey(s.host, s.project)).muted]))
  const mutedOf = (p: Post) => by.get(where.get(p.id)?.key ?? '') ?? []
  const inScope = (ps: readonly Post[], key?: string) => ps.filter((p) => !key || where.get(p.id)?.key === key)
  const waits = waitingOf(posts, mutedOf)
  return {
    shown: inScope(posts, only).filter((p) => !mutedPost(p, mutedOf(p))),
    waiting: inScope(waits, only),
    youIn: (key?: string) => inScope(waits, key).length,
    muted: scopes.flatMap((s) => (!only || only === s.key ? by.get(s.key)! : []).map((label) => ({ s, label }))),
  }
}

// The posts this client loaded (a board's pages, merged) or heard live (onPost), for HELD_MS: what a chat's reply to
// one names. Each hold drops the stale ones.
const HELD_MS = 60 * 60_000
const held = ttlCache<Post>(HELD_MS, 1000)
function hold(ps: readonly Post[]) {
  held.clear((k) => held.age(k) === undefined)
  for (const p of ps) held.set(p.id, p)
}

// A chat's feed_post call as its bubble (DD-171): its text, the tags hostd makes of it (tagsIn over the chats of the
// chat's project), whether it replies, and to: the post it answers, from the wakes the chat got (boardSeen), else one
// this client holds.
type Said = { author: PostAuthor; body: string }
export interface BoardSay {
  text: string
  tags: PostTag[]
  reply: boolean
  to?: Said
}
export const boardSeen = (evs: readonly SessionEvent[]): ReadonlyMap<PostId, Said> =>
  new Map(evs.flatMap((e) => (e.type === 'user' && e.origin?.kind === 'board' ? [[e.origin.post, e.origin]] : [])))
export function boardSayOf(
  c: { name: string; input: unknown; session: SessionId },
  seen: ReadonlyMap<PostId, Said>,
): BoardSay | undefined {
  const o = (c.input && typeof c.input === 'object' ? c.input : {}) as { text?: unknown; parent?: unknown }
  if (bareToolName(c.name) !== 'feed_post' || typeof o.text !== 'string') return undefined
  const parent = typeof o.parent === 'string' && o.parent ? o.parent : undefined,
    p = parent ? held.get(parent) : undefined,
    to = (parent && seen.get(parent)) || (p && { author: p.author, body: p.text })
  return { text: o.text, tags: tagsIn(o.text, chatNames(projectChats(c.session))), reply: !!parent, ...(to && { to }) }
}
// The chats of the chat's project, as this client knows them.
const projectChats = (id: SessionId) => {
  const at = rows().find((r) => r.session.id === id)
  return at?.host.sessions.filter((s) => s.workspace.projectId === at.session.workspace.projectId) ?? []
}
// A bubble's quote of the post it answers: its first line.
export const quoteOf = (to: Said) => t('say.on', { text: firstLine(to.body) })

// A run of board posts between this chat and one other (DD-178): this chat's feed_post calls (to that chat: a reply
// to its post, else a post tagging it alone) and the wakes that chat's posts gave it, in a row: any other message this
// chat got (the human's, another chat's, a wake by another author) or a post to another chat ends it; a failed post is
// none and ends nothing. Its texts to the human are no part of it. Folded from THREAD_MIN; every member's event seq (a
// call's tool_call, a wake's user event) maps to it. title: the chat's, from its posts, else as this client knows it.
export interface BoardRun {
  chat: { id: SessionId; title: string }
  seqs: number[]
  last: string // the newest post's first line
  from: number
  to: number
}
const THREAD_MIN = 3
export function boardRuns(evs: readonly SessionEvent[]): ReadonlyMap<number, BoardRun> {
  const seen = boardSeen(evs),
    failed = new Set(evs.flatMap((e) => (e.type === 'tool_result' && e.isError ? [e.id] : []))),
    out = new Map<number, BoardRun>()
  let cur: BoardRun | undefined
  const end = () => {
    if (cur && cur.seqs.length >= THREAD_MIN) for (const s of cur.seqs) out.set(s, cur)
    cur = undefined
  }
  for (const e of evs) {
    let a: PostAuthor | undefined, text: string
    if (e.type === 'message') {
      end()
      continue
    }
    if (e.type === 'user') {
      if (e.origin?.kind !== 'board') {
        end()
        continue
      }
      ;((a = e.origin.author), (text = e.origin.body))
    } else if (e.type === 'tool_call' && !e.parent && !failed.has(e.id)) {
      const s = boardSayOf(e, seen)
      if (!s) continue
      const tagged = s.tags.filter((x) => x.kind === 'chat')
      a = s.to?.author ?? (tagged.length === 1 ? { kind: 'chat', id: tagged[0]!.ref, title: '' } : undefined)
      text = s.text
    } else continue
    if (a?.kind !== 'chat') {
      end()
      continue
    }
    if (cur?.chat.id !== a.id)
      (end(), (cur = { chat: { id: a.id, title: '' }, seqs: [], last: '', from: e.ts, to: e.ts }))
    cur.chat.title ||= a.title
    cur.seqs.push(e.seq)
    ;((cur.last = firstLine(text)), (cur.to = e.ts))
  }
  end()
  for (const r of out.values())
    r.chat.title ||= projectChats(evs[0]!.session).find((s) => s.id === r.chat.id)?.title || r.chat.id
  return out
}

// Where each frontend shows a run: at its last member ("a thread ending here"), the others gone from their places, so
// what came between (the texts to the human) reads before it. lists: the entries in order (the app's turns, the TUI's
// one list); seqOf: an entry's member seq, if it is one; make: the run's entry, of its members in order.
export function placeRuns<T, R>(
  lists: readonly (readonly T[])[],
  runs: ReadonlyMap<number, BoardRun>,
  seqOf: (x: T) => number | undefined,
  make: (run: BoardRun, members: T[]) => R,
): (T | R)[][] {
  const got = new Map<BoardRun, T[]>()
  return lists.map((list) =>
    list.flatMap((x): (T | R)[] => {
      const s = seqOf(x),
        run = s === undefined ? undefined : runs.get(s)
      if (!run) return [x]
      const members = [...(got.get(run) ?? []), x]
      got.set(run, members)
      return s === run.seqs.at(-1) ? [make(run, members)] : []
    }),
  )
}

// Who keeps a workspace's chats out of the feed, as its menu tells it: a wider level (one of its chats' feedOff, its
// project's feed), else its own flag (Workspace.feedOff). A workspace with no chat shows no Labs' off.
export const wsFeedOff = (
  h: { sessions: readonly Session[]; projects: readonly Pick<Project, 'id' | 'feed'>[] },
  w: Pick<Workspace, 'id' | 'projectId' | 'feedOff'>,
): FeedOff | undefined =>
  h.sessions.find((s) => s.workspace.id === w.id && (s.feedOff === 'labs' || s.feedOff === 'project'))?.feedOff
  ?? (h.projects.find((p) => p.id === w.projectId)?.feed === false ? 'project' : w.feedOff ? 'workspace' : undefined)
