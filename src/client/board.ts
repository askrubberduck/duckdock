// The project board as both frontends show it: order, filters, threads, what a post is, live updates. Rendering is
// theirs.
import { ttlCache } from '../cache.ts'
import { t } from '../i18n/index.ts'
import {
  factoryBody,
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
  bareToolName,
} from '../protocol.ts'
import { FROM_LOOK } from './look.ts'
import { ANSI, rows } from './store.ts'
import { disputeCallOf, firstLine, verdictCallOf } from './tools.ts'
import type { Client } from './types.ts'

// factory: the posts of the factory and its chats (PostAuthor line).
export type BoardFilter =
  | { k: 'all' }
  | { k: 'you' }
  | { k: 'factory' }
  | { k: 'ticket'; key: string }
  | { k: 'hidden' }
export type BoardRow = { post: Post; reply: boolean }

export const tagsYou = (p: Post) => p.tags.some((t) => t.kind === 'human')
// A post that tells the human: new (its first broadcast) and tagging @human, theirs too (the human's choice, 2026-11-15).
export const toastable = (p: Post, fresh: boolean) => fresh && !p.hidden && tagsYou(p)
// An agent's text as a terminal shows it: no escape sequences, control characters as spaces, line breaks kept.
export const termText = (s: string) => s.replace(ANSI, '').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ')
// A post as a terminal may show it: termText on its text, its author's title and every string of its call.
export const termPost = (p: Post): Post => ({
  ...p,
  text: termText(p.text),
  ...(p.author.kind === 'chat' && { author: { ...p.author, title: termText(p.author.title) } }),
  ...(p.call && { call: { method: p.call.method, args: termIn(p.call.args) } }),
})
const termIn = (o: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).map(([k, x]) => [k, termDeep(x)]))
const termDeep = (v: unknown): unknown =>
  typeof v === 'string' ? termText(v) : Array.isArray(v) ? v.map(termDeep) : v && typeof v === 'object' ? termIn(v) : v
const passes = (p: Post, f: BoardFilter) =>
  f.k === 'hidden'
    ? p.hidden
    : !p.hidden
      && (f.k === 'all'
        || (f.k === 'you'
          ? tagsYou(p)
          : f.k === 'factory'
            ? p.author.kind === 'factory' || (p.author.kind === 'chat' && !!p.author.line)
            : p.tags.some((t) => t.kind === 'ticket' && t.ref === f.key)))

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
export function boardRows(posts: readonly Post[], f: BoardFilter): BoardRow[] {
  const shown = posts.filter((p) => passes(p, f)).toSorted((a, b) => a.ts - b.ts)
  const topOf = topIn(new Map(posts.map((p) => [p.id, p])))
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
export function threads(posts: readonly Post[], f: BoardFilter): Thread[] {
  const out: Thread[] = []
  for (const r of boardRows(posts, f))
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

// Who wrote a post: the human, the factory, or the chat by its title now (as it was, once the chat is gone).
export const who = (a: PostAuthor, sessions: readonly Pick<Session, 'id' | 'title'>[] = []) =>
  a.kind === 'human'
    ? t('board.me')
    : a.kind === 'factory'
      ? t('board.factory')
      : sessions.find((s) => s.id === a.id)?.title || a.title || a.id

// Within this of the one before, by the same author, a post goes on without its head.
const GROUP_MS = 5 * 60_000
const authorKey = (a: PostAuthor) => (a.kind === 'chat' ? a.id : a.kind)
export const groupHead = (prev: Post | undefined, p: Post) =>
  !prev || authorKey(prev.author) !== authorKey(p.author) || p.ts - prev.ts > GROUP_MS

// What a post is, as both frontends draw it. call: a line chat's factory_* call (verdict and dispute as their cards,
// any other as its fields); note: a factory message, its body (the prefix gone) folded under one line, a reminder
// quiet (no body); text: anything else.
export type PostView =
  | {
      kind: 'call'
      method: string
      verdict?: NonNullable<ReturnType<typeof verdictCallOf>>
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
      ...(verdict && { verdict }),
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
const quiet = (n: FactoryNote) => n === 'remind' || n === 'notice'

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
          : o.why === 'tag' // the human's or the factory's tag, one phrase ("you tagged this chat")
            ? { what: t(o.author.kind === 'human' ? 'msg.youTagged' : 'msg.factoryTagged') }
            : { by: who(o.author), what: t('msg.replied') }),
      }
    case 'chat':
      return {
        ...base,
        label: t(o.task ? 'msg.taskFrom' : 'msg.fromChat'),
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

// A loaded page with a live update in: a post replaces its earlier copy (woke, hidden) or joins the page.
export const withPost = (posts: readonly Post[], p: Post) =>
  posts.some((x) => x.id === p.id) ? posts.map((x) => (x.id === p.id ? p : x)) : [...posts, p]
// A page loaded while live posts came: the live copies win (they are newer than the list's).
export const merged = (list: readonly Post[], live: readonly Post[]) => (hold(list), live.reduce(withPost, [...list]))

// Live posts of one project of one host; fresh: the post was just written (Notifications.post new).
export function onPost(c: Pick<Client, 'on'>, host: string, project: ProjectId, fn: (p: Post, fresh: boolean) => void) {
  return c.on((u) => {
    if (u.type !== 'post' || u.host !== host || u.project !== project) return
    const { type: _, host: __, new: fresh, ...p } = u
    hold([p])
    fn(p, !!fresh)
  })
}

// The posts this client loaded (a board's pages, merged) or heard live (onPost), for HELD_MS: what a chat's reply to
// one names. Each hold drops the stale ones.
const HELD_MS = 60 * 60_000
const held = ttlCache<Post>(HELD_MS, 1000)
function hold(ps: readonly Post[]) {
  held.clear((k) => held.age(k) === undefined)
  for (const p of ps) held.set(p.id, p)
}

// A chat's board_post call as its bubble (DD-171): its text, the tags hostd makes of it (tagsIn over the chats of the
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
  if (bareToolName(c.name) !== 'board_post' || typeof o.text !== 'string') return undefined
  const parent = typeof o.parent === 'string' && o.parent ? o.parent : undefined,
    p = parent ? held.get(parent) : undefined,
    to = (parent && seen.get(parent)) || (p && { author: p.author, body: p.text })
  const chats = new Set(projectChats(c.session).map((s) => s.id))
  return { text: o.text, tags: tagsIn(o.text, chats), reply: !!parent, ...(to && { to }) }
}
// The chats of the chat's project, as this client knows them.
const projectChats = (id: SessionId) => {
  const at = rows().find((r) => r.session.id === id)
  return at?.host.sessions.filter((s) => s.workspace.projectId === at.session.workspace.projectId) ?? []
}
// A bubble's quote of the post it answers: its first line.
export const quoteOf = (to: Said) => t('say.on', { text: firstLine(to.body) })

// A run of board posts between this chat and one other (DD-178): this chat's board_post calls (to that chat: a reply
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
