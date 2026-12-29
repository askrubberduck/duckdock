// The board domain (eddy): each project's board as this client knows it, one copy for the app, the TUI and the
// all-projects feed. A page shows at once when it opens again (the human, 2026-11-29), and its read's answer replaces
// it, with the posts pushed while that read was under way; a failed one keeps it. Only the latest read lands. The posts of a host
// that dropped stay readable (as its PRs). Reads and pushes: board/board.ts. Beside the pages, each board's marks as the
// client keeps them (MarksStore, board/board.ts).
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { Channel, Post } from '../../protocol.ts'

export type Page = {
  posts: Post[]
  channels: Channel[]
  loaded: boolean // an answer or a failure of board.list landed: "not loaded" is not "empty"
  n: number // the board.list read whose answer lands
  reading: boolean // that read is under way
  live: Post[] // posts pushed while it is
}
// What the human read of a board, and the labels they muted. read: a view's key (viewKey) -> the newest post's ts it
// showed.
export type BoardMarks = { read: Record<string, number>; muted: string[] }
type BoardState = { pages: Record<string, Page>; marks: Record<string, BoardMarks> } // by "host/project"
type BoardActions = {
  ask: Reduce<{ k: string; n: number }>
  listed: Reduce<{ k: string; n: number; posts?: Post[] }>
  post: Reduce<{ k: string; p: Post; fresh: boolean }>
  channels: Reduce<{ k: string; cs: Channel[] }>
  channel: Reduce<{ k: string; c: Channel }>
  marks: Reduce<{ k: string; m: BoardMarks }>
  feed: Reduce<Record<string, BoardMarks>>
  reset: Reduce
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    board: DomainType<BoardState, BoardActions>
  }
}

// A page with a live update in: a post replaces its earlier copy (woke, hidden) or joins it.
const withPost = (posts: readonly Post[], p: Post) =>
  posts.some((x) => x.id === p.id) ? posts.map((x) => (x.id === p.id ? p : x)) : [...posts, p]
// A page read while live posts came: the live copies win (they are newer than the read's).
const merged = (list: readonly Post[], live: readonly Post[]) => live.reduce(withPost, [...list])
// A list of channels with one changed (an answer or a live update) in.
const withChannel = (cs: readonly Channel[], c: Channel) =>
  cs.some((x) => x.id === c.id) ? cs.map((x) => (x.id === c.id ? c : x)) : [...cs, c]

const BLANK: Page = { posts: [], channels: [], loaded: false, n: 0, reading: false, live: [] }
const put = (s: BoardState, k: string, f: (pg: Page) => Partial<Page> | undefined, open = true) => {
  const pg = s.pages[k]
  if (!pg && !open) return undefined
  const p = f(pg ?? BLANK)
  return p && { ...s, pages: { ...s.pages, [k]: { ...(pg ?? BLANK), ...p } } }
}

export const board = defineDomain('board', [], {
  state: { pages: {}, marks: {} },
  actions: {
    ask: reduce((s, { input: { k, n } }) => put(s, k, () => ({ n, reading: true, live: [] }))),
    // a failure (no posts) keeps the page's posts
    listed: reduce((s, { input: { k, n, posts } }) =>
      put(s, k, (pg) =>
        pg.n !== n
          ? undefined
          : { ...(posts && { posts: merged(posts, pg.live) }), loaded: true, reading: false, live: [] },
      ),
    ),
    // a push for a page nobody opened is not kept
    post: reduce((s, { input: { k, p } }) =>
      put(s, k, (pg) => ({ posts: withPost(pg.posts, p), ...(pg.reading && { live: withPost(pg.live, p) }) }), false),
    ),
    channels: reduce((s, { input: { k, cs } }) => put(s, k, () => ({ channels: cs }))),
    channel: reduce((s, { input: { k, c } }) => put(s, k, (pg) => ({ channels: withChannel(pg.channels, c) }), false)),
    marks: reduce((s, { input: { k, m } }) => ({ ...s, marks: { ...s.marks, [k]: m } })),
    // the store's marks, whole: a board the store has none of keeps none
    feed: reduce((s, { input }) => ({ ...s, marks: input })),
    reset: reduce({ pages: {}, marks: {} }),
  },
})
