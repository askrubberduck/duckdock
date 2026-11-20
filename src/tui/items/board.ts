import { postView, REPLIES_SHOWN, tagsYou, threads, who, type BoardFilter } from '../../client/board.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Post, Session } from '../../protocol.ts'
import { cut } from '../keys.ts'
import { C } from '../views.tsx'
import type { Cell, Item, Pop } from './pop.ts'

// tab: all → @you → factory → hidden → all (the ticket filter is the app's).
export const FILTERS = ['all', 'you', 'factory', 'hidden'] as const satisfies BoardFilter['k'][]
export type BoardKind = (typeof FILTERS)[number]
export const filterOf = (p: Pop) => (p.k === 'menu' && p.bf) || 'all'
export const nextFilter = (f: BoardKind) => FILTERS[(FILTERS.indexOf(f) + 1) % FILTERS.length]!
export type BoardPop = Extract<Pop, { k: 'menu' }> & { host: string; project: Post['project'] }

// The board open in the popup chain (a post's view over it keeps it open).
export function boardOf(p: Pop | null | undefined): BoardPop | undefined {
  for (let x = p; x; x = x.up) if (x.k === 'menu' && x.kind === 'board' && x.host && x.project) return x as BoardPop
}
export const sessionsOf = (host: string) => state.hosts.find((h) => h.name === host)?.sessions ?? []
export const hhmm = (ts: number) => new Date(ts).toTimeString().slice(0, 5)

// The filter line over the posts: the one on bright, @you with its count.
export function boardHead(posts: readonly Post[], f: BoardKind): Cell[] {
  const you = posts.filter((p) => !p.hidden && tagsYou(p)).length
  return FILTERS.flatMap((k, i): Cell[] => [
    ...(i ? [[' · ', C.dim] satisfies Cell] : []),
    [
      `${t(k === 'factory' ? 'board.factoryFilter' : `board.${k}`)}${k === 'you' && you ? ` ${you}` : ''}`,
      k === f ? C.bright : C.dim,
      ...(k === f ? (['b'] as const) : []),
    ] as Cell,
  ])
}

// A post's second line: what it is (postView), in a word or its text's first line.
function gist(p: Post): [string, string] {
  const v = postView(p)
  if (v.kind === 'note') return [v.summary, C.dim]
  if (v.kind === 'text') return [p.text.split('\n')[0]!, p.hidden ? C.dim : C.text]
  if (v.verdict) {
    const k = v.verdict.criteria.filter((c) => c.pass).length,
      n = v.verdict.criteria.length
    return [t('factory.verdict', { k, n }), k === n ? C.ok : C.err]
  }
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
                  ...v.verdict.criteria.map((c) => `- ${c.pass ? '✓' : '✗'} ${c.id}: ${c.evidence}`),
                  v.verdict.notes,
                ].join('\n')
              : v.fields.map(([k, x]) => `- ${k}: ${x}`).join('\n')
      return `**${who(p.author, sessions)}** ${hhmm(p.ts)}\n\n${body}`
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
    sessions,
    w,
  }: { posts: readonly Post[]; filter: BoardKind; sessions: readonly Session[]; w: number },
  { view }: { view: (ps: Post[]) => unknown },
): Item[] {
  const ths = threads(posts, { k: filter })
  if (!ths.length) return [{ left: t('board.empty'), right: '', fg: C.dim }]
  const title = (id: string) => sessions.find((s) => s.id === id)?.title || id
  const item = (p: Post, pad: string, open: () => unknown): Item => {
    const a = p.author,
      muted = a.kind === 'chat' && !!sessions.find((s) => s.id === a.id)?.muted,
      to = p.tags.flatMap((x) => (x.kind === 'chat' ? [`${title(x.ref)}${p.woke.includes(x.ref) ? ' ✓' : ''}`] : []))
    const head: Cell[] = [
      [`${hhmm(p.ts)} `, C.dim],
      [pad, C.dim],
      [who(a, sessions), a.kind === 'human' ? C.accentText : C.text, 'b'],
      ...(muted ? [[` ${t('board.muted')}`, C.dim] satisfies Cell] : []),
      ...(to.length ? [[` → ${to.join(', ')}`, C.dim] satisfies Cell] : []),
      ...p.tags.flatMap((x): Cell[] =>
        x.kind === 'ticket' ? [[` ${x.ref}`, C.accent]] : x.kind === 'human' ? [[` ${t('board.you')}`, C.warn]] : [],
      ),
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
          ? [[[cut(`${hhmm(p.ts)} ${pad}${who(a, sessions)} → ${to.join(', ')} · ${v.summary}`, w), C.dim]]]
          : [head, [[cut(`${' '.repeat(6)}${pad}${g}`, w), fg]]],
      view: open,
    }
  }
  return ths.flatMap(({ post, replies }) => {
    const all = () => view([post, ...replies]),
      more = replies.length - REPLIES_SHOWN
    return [
      item(post, '', all),
      ...(more > 0
        ? [
            {
              id: `${post.id}+`,
              left: t('board.replies', { n: more }),
              right: '',
              lines: [[[`${' '.repeat(6)}│ ${t('board.replies', { n: more })}`, C.dim] satisfies Cell]],
              view: all,
            },
          ]
        : []),
      ...replies.slice(-REPLIES_SHOWN).map((r) => item(r, '│ ', () => view([r]))),
    ]
  })
}
