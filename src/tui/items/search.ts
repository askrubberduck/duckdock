import { AGENT_NAME, MARK_LOOK } from '../../client/look.ts'
import { authorOf, searchable, snippetParts, type Found, type MsgRow } from '../../client/search.ts'
import { ago, hitPath } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { C } from '../views.tsx'
import type { Cell, Item } from './pop.ts'

// A message hit, one line cut on the right: its chat, the author and the snippet (plain text, the matches lit), then
// agent and age. sticky: the host matched it, the menu's filter does not.
function hitRow(x: MsgRow, open: (x: MsgRow) => void, now: number): Item {
  const mk = x.x.mark && MARK_LOOK[x.x.mark]
  const right = `${AGENT_NAME[x.x.session.agent]} ${ago(now - x.m.ts)}${x.archived ? ` ${t('tui.archived')}` : ''}`
  const cells: Cell[] = [
    [`${mk ? mk.glyph : ' '} `, mk ? C[mk.role] : C.dim],
    [hitPath(x.x), C.text],
    [` · ${authorOf(x)}: `, C.dim],
    ...snippetParts(x.m.snippet).map((p): Cell => [p.text, p.hit ? C.accentText : C.text]),
    [`  ${right}`, C.dim],
  ]
  return { left: hitPath(x.x), right, lines: [cells], sticky: true, run: () => open(x) }
}
const note = (left: string): Item => ({ left, right: '', fg: C.dim, sticky: true })
const notes = (f: Found) => [
  ...(f.waiting ? [note(t('pal.searching'))] : []),
  ...(f.offline.length ? [note(t('pal.searchOffline', { hosts: f.offline.join(', ') }))] : []),
  ...f.failed.map((x) => note(t('pal.searchFailed', { host: x.host }))),
]

// The palette's group: its heading, the best hits, the full list's row. Nothing found: none.
export function messageRows(f: Found, { open, all, now }: { open: (x: MsgRow) => void; all: () => void; now: number }) {
  if (!searchable(f.q) || !(f.rows.length || f.waiting || f.failed.length)) return []
  return [
    { left: `── ${t('pal.inMessages')} ──`, right: '', fg: C.text, sticky: true },
    ...f.rows.map((x) => hitRow(x, open, now)),
    ...(f.total ? [{ left: t('pal.allMatches', { n: f.total }), right: '', sticky: true, keep: true, run: all }] : []),
    ...notes(f),
  ] satisfies Item[]
}

// The full list (/search, ctrl+f): its notes, every hit newest first, the page still coming (App loads it when the
// selection reaches the last row).
export function searchItems(f: Found, { open, now }: { open: (x: MsgRow) => void; now: number }) {
  if (!searchable(f.q)) return [note(t('pal.searchHint'))]
  return [
    ...notes({ ...f, waiting: f.waiting && !f.rows.length }),
    ...f.rows.map((x) => hitRow(x, open, now)),
    ...(f.more || (f.loading && f.rows.length) ? [note(t('pal.loadingMore'))] : []),
  ]
}
