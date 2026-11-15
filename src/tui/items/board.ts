import { boardRows, tagsYou, type BoardFilter } from '../../client/board.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Post, PostAuthor, Session } from '../../protocol.ts'
import { cut } from '../keys.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Pop } from './pop.ts'

// tab: all → @you → hidden → all (the ticket filter is the app's).
export const FILTERS = ['all', 'you', 'hidden'] as const satisfies BoardFilter['k'][]
export type BoardKind = (typeof FILTERS)[number]
export const filterOf = (p: Pop) => (p.k === 'menu' && p.bf) || 'all'
export const nextFilter = (f: BoardKind) => FILTERS[(FILTERS.indexOf(f) + 1) % FILTERS.length]!
export type BoardPop = Extract<Pop, { k: 'menu' }> & { host: string; project: Post['project'] }

// The board open in the popup chain (a post's view over it keeps it open).
export function boardOf(p: Pop | null | undefined): BoardPop | undefined {
  for (let x = p; x; x = x.up) if (x.k === 'menu' && x.kind === 'board' && x.host && x.project) return x as BoardPop
}
export const who = (a: PostAuthor, sessions: readonly Session[] = []) =>
  a.kind === 'human'
    ? t('board.me')
    : a.kind === 'factory'
      ? t('board.factory')
      : sessions.find((s) => s.id === a.id)?.title || a.title
export const sessionsOf = (host: string) => state.hosts.find((h) => h.name === host)?.sessions ?? []
export const hhmm = (ts: number) => new Date(ts).toTimeString().slice(0, 5)

// The filter line over the posts: the one on bright, @you with its count.
export function boardHead(posts: readonly Post[], f: BoardKind): Cell[] {
  const you = posts.filter((p) => !p.hidden && tagsYou(p)).length
  return FILTERS.flatMap((k, i): Cell[] => [
    ...(i ? [[' · ', C.dim] satisfies Cell] : []),
    [
      `${t(`board.${k}`)}${k === 'you' && you ? ` ${you}` : ''}`,
      k === f ? C.bright : C.dim,
      ...(k === f ? (['b'] as const) : []),
    ] as Cell,
  ])
}

// The posts oldest first, two lines each: time, author, tag chips, the chats it woke (or its chain stopped); then its
// text's first line cut to w. A reply sits under its post, ↳.
export function boardItems(
  {
    posts,
    filter,
    sessions,
    w,
  }: { posts: readonly Post[]; filter: BoardKind; sessions: readonly Session[]; w: number },
  { view }: { view: (p: Post) => unknown },
): Item[] {
  const rows = boardRows(posts, { k: filter })
  if (!rows.length) return [{ left: t('board.empty'), right: '', fg: C.dim }]
  return rows.map(({ post: p, reply }) => {
    const pad = reply ? '  ↳ ' : '',
      a = p.author,
      muted = a.kind === 'chat' && !!sessions.find((s) => s.id === a.id)?.muted
    const head: Cell[] = [
      [`${hhmm(p.ts)} `, C.dim],
      [pad, C.dim],
      [who(a, sessions), a.kind === 'human' ? C.accentText : C.text, 'b'],
      ...(muted ? [[` ${t('board.muted')}`, C.dim] satisfies Cell] : []),
      ...p.tags.flatMap((x): Cell[] =>
        x.kind === 'ticket' ? [[` #${x.ref}`, C.accent]] : x.kind === 'human' ? [[` ${t('board.you')}`, C.warn]] : [],
      ),
      ...(p.woke.length
        ? [
            [
              `  → ${t('board.woke', { who: p.woke.map((id) => sessions.find((s) => s.id === id)?.title || id).join(', ') })}`,
              C.dim,
            ] satisfies Cell,
          ]
        : []),
      ...(p.stopped ? [[`  ${t('board.stopped')}`, C.err] satisfies Cell] : []),
    ]
    const text = `${' '.repeat(6)}${reply ? '  ' : ''}${p.text.split('\n')[0]}`
    return {
      id: p.id,
      left: `${who(a, sessions)} ${p.text}`,
      right: '',
      lines: [head, [[cut(text, w), p.hidden ? C.dim : C.text]]],
      view: () => view(p),
    }
  })
}
