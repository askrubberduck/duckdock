/** @jsxImportSource react */
import { AGENT_NAME } from '../../client/look.ts'
import {
  listNotes,
  searchable,
  searchNotes,
  snippetParts,
  authorOf,
  type Found,
  type MsgRow,
} from '../../client/search.ts'
import { ago, hitPath } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { MarkGlyph } from '../marks.tsx'
import type { PickItem } from '../ui/menu.tsx'

type SearchActions = { open: (x: MsgRow) => void; all?: () => void }
type Item = PickItem & { run: () => void }
const none = () => {}
const note = (id: string, label: string, group: string): Item => ({
  id,
  label,
  group,
  keywords: '',
  disabled: true,
  run: none,
})

// A message hit: its chat's path, the snippet under it (plain text, the matches marked), host, agent and age.
const hitItem = (x: MsgRow, group: string, q: string, open: (x: MsgRow) => void, now = Date.now()): Item => ({
  id: `m${x.id}`,
  group,
  label: hitPath(x.x),
  title: hitPath(x.x), // project › workspace › chat: hits of same-titled chats differ
  aside: AGENT_NAME[x.x.session.agent],
  asideSub: `${x.archived ? `${t('side.archivedTag')} · ` : ''}${ago(now - x.m.ts)}`,
  glyph: (
    <MarkGlyph
      m={x.x.mark}
      ask={x.x.ask}
    />
  ),
  keywords: q, // matched by the host, not by the list's filter
  sub: (
    <>
      {authorOf(x)}: {snippetParts(x.m.snippet).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}
    </>
  ),
  run: () => open(x),
})

// The hosts not searched, failed and still answering, as rows nothing runs.
const notes = (f: Found, group: string): Item[] => searchNotes(f).map((n) => note(n.id, n.text, group))

// The palette's group: the best hits, then the link to all of them. Nothing found: no group.
export function messageItems(f: Found, { open, all }: SearchActions): Item[] {
  if (!searchable(f.q)) return []
  const g = t('pal.inMessages')
  const rows = f.rows.map((x) => hitItem(x, g, f.q, open))
  const tail =
    f.total && all
      ? [{ id: 'm-all', group: g, label: t('pal.allMatches', { n: f.total }), keywords: f.q, run: all }]
      : []
  return rows.length || f.waiting || f.failed.length ? [...rows, ...tail, ...notes(f, g)] : []
}

// The full list: every hit newest first, its notes above it, a short query's hint, the page still coming below.
export function allItems(f: Found, { open }: SearchActions): Item[] {
  if (!searchable(f.q)) return [note('m-hint', t('pal.searchHint'), '')]
  const { head, more } = listNotes(f)
  return [
    ...head.map((n) => note(n.id, n.text, '')),
    ...f.rows.map((x) => hitItem(x, '', f.q, open)),
    ...more.map((n) => note(n.id, n.text, '')),
  ]
}
