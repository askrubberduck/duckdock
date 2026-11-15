// The project board as both frontends show it: order, filters, live updates. Rendering is theirs.
import type { Post, PostId, ProjectId } from '../protocol.ts'
import { ANSI } from './store.ts'
import type { Client } from './types.ts'

export type BoardFilter = { k: 'all' } | { k: 'you' } | { k: 'ticket'; key: string } | { k: 'hidden' }
export type BoardRow = { post: Post; reply: boolean }

export const tagsYou = (p: Post) => p.tags.some((t) => t.kind === 'human')
// A post that tells the human: new (its first broadcast) and tagging @human, theirs too (the human's choice, 2026-11-15).
export const toastable = (p: Post, fresh: boolean) => fresh && !p.hidden && tagsYou(p)
// An agent's text as a terminal shows it: no escape sequences, control characters as spaces, line breaks kept.
export const termText = (s: string) => s.replace(ANSI, '').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ')
const passes = (p: Post, f: BoardFilter) =>
  f.k === 'hidden'
    ? p.hidden
    : !p.hidden
      && (f.k === 'all' || (f.k === 'you' ? tagsYou(p) : p.tags.some((t) => t.kind === 'ticket' && t.ref === f.key)))

// Oldest first, as a chat; a reply right under its post (one level: a reply to a reply sits under the same top post),
// in its own time order. A reply whose post is filtered out or not loaded stands alone, as a top post.
export function boardRows(posts: readonly Post[], f: BoardFilter): BoardRow[] {
  const shown = posts.filter((p) => passes(p, f)).toSorted((a, b) => a.ts - b.ts)
  const byId = new Map(posts.map((p) => [p.id, p]))
  const topOf = (p: Post): PostId => {
    let x = p
    for (let i = 0; x.parent && byId.has(x.parent) && i < 50; i++) x = byId.get(x.parent)!
    return x.id
  }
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
export const merged = (list: readonly Post[], live: readonly Post[]) => live.reduce(withPost, [...list])

// Live posts of one project of one host; fresh: the post was just written (Notifications.post new).
export function onPost(c: Pick<Client, 'on'>, host: string, project: ProjectId, fn: (p: Post, fresh: boolean) => void) {
  return c.on((u) => {
    if (u.type !== 'post' || u.host !== host || u.project !== project) return
    const { type: _, host: __, new: fresh, ...p } = u
    fn(p, !!fresh)
  })
}
