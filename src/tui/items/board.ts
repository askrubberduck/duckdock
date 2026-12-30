import { isAgent } from '../../agents.ts'
import {
  chatViewName,
  foldQuiet,
  tagName,
  humanIn,
  labelsOf,
  pickedOf,
  postView,
  REPLIES_SHOWN,
  threads,
  viewKey,
  who,
  type BoardFilter,
  type FeedScope,
  type sideOf,
} from '../../client/board/board.ts'
import { chatNamed } from '../../client/hosts/rows.ts'
import { memberLook } from '../../client/look.ts'
import { state } from '../../client/store.ts'
import { clock, clockWidth } from '../../client/time.ts'
import { t } from '../../i18n/index.ts'
import { type Channel, type GoneChats, type Post, type Session } from '../../protocol.ts'
import { cut } from '../keys.ts'
import { C, SERIES } from '../views.tsx'
import type { Cell, Item, Pop } from './pop.ts'

export const filterOf = (p: Pop): BoardFilter => (p.k === 'menu' && p.bf) || { k: 'all' }
// The board's list is beside its feed from this many columns; under it, a line of tabs over the feed.
export const BOARD_WIDE = 100
export const LIST_W = 30
// The feed's width in a board popup cols wide: less its border and padding, and the list beside it.
export const boardFeedW = (cols: number) => cols - 6 - (cols >= BOARD_WIDE ? LIST_W + 1 : 0)
type Side = ReturnType<typeof sideOf>
export type BoardPop = Extract<Pop, { k: 'menu' }> & { host: string; project: Post['project'] }

// The board open in the popup chain (a post's view over it keeps it open).
export function boardOf(p: Pop | null | undefined): BoardPop | undefined {
  for (let x = p; x; x = x.up) if (x.k === 'menu' && x.kind === 'board' && x.host && x.project) return x as BoardPop
}
export const goneOf = (host: string) => state.hosts.find((h) => h.name === host)?.gone
export const sessionsOf = (host: string) => state.hosts.find((h) => h.name === host)?.sessions ?? []

// A post's options: [n] label each, the human's pick bright and the rest dim once they answered.
const optionsLine = (p: Post, picked: string | undefined, pad: string): Cell[] => [
  [pad, C.dim],
  ...p.options!.flatMap((o, i): Cell[] => [
    [`${i ? '   ' : ''}[${i + 1}] ${o.label}`, picked === undefined ? C.accent : picked === o.label ? C.bright : C.dim],
  ]),
]
// The board's views in its list's order (↑↓ walks them): the project stream, the channels, the chats, Hidden when a
// post is hidden; each with its glyph, name, colour and count.
// key: the list's own (viewKey of f, else ALL, a project's p:<key> in all projects or a muted label's m:…); only: the
// project it filters to.
type View = {
  f: BoardFilter
  glyph: string
  name: string
  fg: string
  n: number
  key?: string
  only?: string
  quiet?: true
  mute?: { at: string; label: string } // a muted label and its board's marks (pageKey): no view, u unmutes it
}
const keyOf = (v: Pick<View, 'f' | 'key'>) => v.key ?? viewKey(v.f)
// The board's key of the view it shows.
export const shownKey = (b: Pick<BoardPop, 'bf' | 'only' | 'ml'>) =>
  b.ml ?? (b.only ? `p:${b.only}` : viewKey(b.bf ?? { k: 'all' }))
// A muted label's row, last in the list.
export const mutedRow = (at: string, label: string, fg = C.dim): View => ({
  key: `m:${at}:${label}`,
  f: { k: 'all' },
  glyph: '×',
  name: `${label} · ${t('tui.boardUnmute')}`,
  fg,
  n: 0,
  mute: { at, label },
})
// All projects' row, over a project's list: its posts for the human, summed.
export const ALL = 'projects'
export const allRow = (n = 0): View => ({
  key: ALL,
  f: { k: 'all' },
  glyph: '◇',
  name: t('board.allProjects'),
  fg: C.text,
  n,
  quiet: true,
})
// All projects' list (DD-239): the combined stream, then each project, a filter of it; you: the posts waiting for the
// human in that project, a quiet count.
export function allViewsOf(scopes: readonly FeedScope[], you: (key?: string) => number): View[] {
  return [
    { f: { k: 'all' }, glyph: '', name: t('board.allProjects'), fg: C.text, n: you(), quiet: true },
    ...scopes.map((s) => ({
      key: `p:${s.key}`,
      only: s.key,
      f: { k: 'all' as const },
      glyph: '■',
      name: s.name,
      fg: projectFg(s),
      n: you(s.key),
      quiet: true as const,
    })),
  ]
}
export const projectFg = (s: Pick<FeedScope, 'n'>) => SERIES[s.n % SERIES.length]!
export function viewsOf(side: Side, name: string): View[] {
  return [
    { f: { k: 'all' }, glyph: '', name, fg: C.text, n: side.you, quiet: true },
    ...side.channels.map((c) => ({
      f: { k: 'channel' as const, id: c.id },
      glyph: '◈',
      name: c.name,
      fg: c.human === 'in' ? C.text : C.dim,
      n: c.unread,
    })),
    ...side.chats.map((c) => ({
      f: { k: 'chat' as const, id: c.id },
      glyph: memberLook(c.status).glyph,
      name:
        (c.handle ? '▟ ' : '')
        + chatViewName(c)
        + (c.feedOff ? `  ${t('board.outOf', { why: t(`board.off.${c.feedOff}`) })}` : ''),
      fg: c.feedOff ? C.dim : isAgent(c.agent) ? C[`agent-${c.agent}`] : C.text,
      n: c.unread,
    })),
    ...side.archived.map((c) => ({
      f: { k: 'channel' as const, id: c.id },
      glyph: '◇',
      name: c.name,
      fg: C.dim,
      n: 0,
    })),
    ...(side.hidden ? [{ f: { k: 'hidden' as const }, glyph: '–', name: t('board.hidden'), fg: C.dim, n: 0 }] : []),
  ]
}
// The view ↑ or ↓ of the one shown (its key) in the list.
export function stepView(vs: readonly View[], on: string, d: number): View {
  const i = vs.findIndex((v) => keyOf(v) === on)
  return vs[Math.max(0, Math.min(vs.length - 1, i + d))]!
}
// The list beside the feed, w wide: the view shown reversed (bright while the list has the keys), each count at the end.
export function boardList(vs: readonly View[], at: string, focus: boolean, w: number): Cell[][] {
  return vs.map((v) => {
    const on = keyOf(v) === at,
      n = v.n ? ` ${v.n}` : ''
    return [
      [
        `${cut(`${v.glyph} ${v.name}`, w - n.length).padEnd(w - n.length)}`,
        on ? C.bright : v.fg,
        ...(on && focus ? (['rev'] as const) : on ? (['b'] as const) : []),
      ] as Cell,
      [n, v.quiet ? C.dim : C.warn],
    ]
  })
}
// The list as one line of tabs (a narrow board): from the view shown on, cut to w.
export function boardTabs(vs: readonly View[], at: string, focus: boolean, w: number): Cell[] {
  const i = Math.max(
    0,
    vs.findIndex((v) => keyOf(v) === at),
  )
  let left = w
  const out: Cell[] = []
  for (const v of [...vs.slice(i), ...vs.slice(0, i)]) {
    const s = ` ${v.name}${v.n ? ` ${v.n}` : ''} `
    if (s.length > left) break
    left -= s.length
    const on = v === vs[i]
    out.push([s, on ? C.bright : v.fg, ...(on ? ([focus ? 'rev' : 'b'] as const) : [])] as Cell)
  }
  return out
}
// A channel's head: its name, its members now, its purpose, and where the human is (in, called: e joins, reading).
export function channelHead(c: Channel, sessions: readonly Session[]): Cell[] {
  const ms = c.members
    .filter((m) => m.left === undefined)
    .map((m) => (m.member === 'human' ? t('board.me') : who({ kind: 'chat', id: m.member, title: m.member }, sessions)))
  const h = c.closed
    ? 'board.chArchived'
    : ((x) => (x === 'in' ? 'board.chIn' : x === 'called' ? 'board.chCalled' : 'board.chReads'))(humanIn(c))
  return [
    [`◈ ${c.name}`, C.text, 'b'],
    [` · ${ms.join(', ')}`, C.dim],
    ...(c.purpose ? [[` · ${c.purpose}`, C.dim] satisfies Cell] : []),
    [` · ${t(h)}`, c.closed || humanIn(c) !== 'in' ? C.warn : C.ok],
  ]
}
// A post's second line: what it is (postView), in a word or its text's first line.
function gist(p: Post): [string, string] {
  const v = postView(p)
  if (v.kind === 'note') return [v.summary, C.dim]
  if (v.kind === 'text') return [p.text.split('\n')[0]!, p.hidden ? C.dim : C.text]
  if (v.score) return [t('factory.verdict', v.score), v.score.k === v.score.n ? C.ok : C.err]
  if (v.dispute) return [`${t('factory.disputes', { id: v.dispute.criterion })}: ${v.dispute.why}`, C.warn]
  return [`${v.method}  ${v.fields.map(([k, x]) => `${k}: ${x}`).join(' · ')}`, C.dim]
}

// A post (its replies too) as the → view shows it, markdown: each one's author, time and what it is.
export function threadDoc(ps: readonly Post[], sessions: readonly Session[]) {
  return ps
    .map((p) => {
      const v = postView(p)
      const body =
        v.kind === 'text'
          ? v.text
          : v.kind === 'note'
            ? `*${v.summary}*\n\n${v.body}`
            : v.verdict
              ? [
                  ...v.verdict.criteria.map((c) => `- ${c.pass ? '✓' : '✕'} ${c.id}: ${c.evidence}`),
                  v.verdict.notes,
                ].join('\n')
              : v.fields.map(([k, x]) => `- ${k}: ${x}`).join('\n')
      return `**${who(p.author, sessions)}** ${clock(p.ts)}\n\n${body}`
    })
    .join('\n\n---\n\n')
}

// The posts as threads (B), oldest first. A post is two lines: time, author → the chats it tags (✓ woke), its tickets,
// @you, a stopped chain; then what it is cut to w. A factory reminder is one dim line. Under a post its last
// REPLIES_SHOWN replies (│), the rest one "N more" line; → on a post or that line views the whole thread.
export function boardItems(
  {
    posts,
    filter,
    muted = [],
    sessions: all,
    gone,
    w,
    where,
  }: {
    posts: readonly Post[]
    filter: BoardFilter
    muted?: readonly string[]
    sessions: Session[]
    gone?: GoneChats // the host's removed chats
    w: number
    where?: (p: Post) => { name: string; fg: string; sessions: Session[]; gone?: GoneChats } | undefined // all projects': its project
  },
  { view }: { view: (ps: Post[]) => unknown },
): Item[] {
  const ths = threads(posts, filter, muted)
  const cw = clockWidth() // the time column, one width for every row
  if (!ths.length) return [{ left: t('board.empty'), right: '', fg: C.dim }]
  const item = (p: Post, pad: string, open: () => unknown): Item => {
    const at = where?.(p),
      sessions = at?.sessions ?? all,
      title = (id: string) => tagName(p, id, chatNamed({ sessions, gone: at ? at.gone : gone }, id)?.title)
    const a = p.author,
      muted = a.kind === 'chat' && !!sessions.find((s) => s.id === a.id)?.muted,
      to = p.tags.flatMap((x) => (x.kind === 'chat' ? [`${title(x.ref)}${p.woke.includes(x.ref) ? ' ✓' : ''}`] : []))
    const head: Cell[] = [
      [`${clock(p.ts).padEnd(cw)} `, C.dim],
      [pad, C.dim],
      ...(at ? [[`${at.name} `, at.fg] satisfies Cell] : []),
      [who(a, sessions), a.kind === 'human' ? C.accentText : C.text, 'b'],
      ...(muted ? [[` ${t('board.muted')}`, C.dim] satisfies Cell] : []),
      ...(to.length ? [[` → ${to.join(', ')}`, C.dim] satisfies Cell] : []),
      ...labelsOf(p).map((l): Cell => (l.inherited ? [` ↳${l.key}`, C.dim] : [` ${l.key}`, C.accent])),
      ...(p.tags.some((x) => x.kind === 'human') ? [[` ${t('board.you')}`, C.warn] satisfies Cell] : []),
      ...(p.stopped ? [[`  ${t('board.stopped')}`, C.err] satisfies Cell] : []),
    ]
    const [g, fg] = gist(p),
      v = postView(p)
    return {
      id: p.id,
      left: `${who(a, sessions)} ${p.text}`,
      right: '',
      lines:
        v.kind === 'note' && v.quiet
          ? [
              [
                [
                  cut(
                    `${clock(p.ts).padEnd(cw)} ${pad}${at ? `${at.name} ` : ''}${who(a, sessions)} → ${to.join(', ')} · ${v.summary}`,
                    w,
                  ),
                  C.dim,
                ],
              ],
            ]
          : [
              head,
              [[cut(`${' '.repeat(cw + 1)}${pad}${g}`, w), fg]],
              ...(p.options?.length ? [optionsLine(p, pickedOf(p, posts), `${' '.repeat(cw + 1)}${pad}`)] : []),
            ],
      view: open,
    }
  }
  return foldQuiet(ths).flatMap((x): Item[] => {
    if ('note' in x) {
      const first = x.posts[0]!,
        last = x.posts.at(-1)!,
        at = where?.(first),
        span = clock(first.ts) === clock(last.ts) ? clock(first.ts) : `${clock(first.ts)}–${clock(last.ts)}`,
        n = t(x.note === 'gone' ? 'board.fold.gone' : 'board.fold.hatch', { n: x.posts.length })
      return [
        {
          id: first.id,
          left: n,
          right: '',
          lines: [
            [
              [
                cut(
                  `${clock(first.ts).padEnd(cw)} ${at ? `${at.name} ` : ''}${t('board.factory')} · ${n} › ${span}`,
                  w,
                ),
                C.dim,
              ],
            ],
          ],
          view: () => view(x.posts),
        },
      ]
    }
    const { post, replies } = x,
      all = () => view([post, ...replies]),
      more = replies.length - REPLIES_SHOWN
    return [
      item(post, '', all),
      ...(more > 0
        ? [
            {
              id: `${post.id}+`,
              left: t('board.replies', { n: more }),
              right: '',
              lines: [[[`${' '.repeat(cw + 1)}│ ${t('board.replies', { n: more })}`, C.dim] satisfies Cell]],
              view: all,
            },
          ]
        : []),
      ...replies.slice(-REPLIES_SHOWN).map((r) => item(r, '│ ', () => view([r]))),
    ]
  })
}
