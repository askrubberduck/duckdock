import {
  draftOf,
  ended,
  goneMeta,
  noRoom,
  noteMeta,
  type Notes,
  notesView,
  sizeText,
  termOf,
} from '../../client/notes.ts'
import { t } from '../../i18n/index.ts'
import { type Note, HUMAN_KINDS } from '../../protocol.ts'
import { C } from '../views.tsx'
import { type Cell, closeBoth, heading, type Item, type Run, type SetPop } from './pop.ts'

type NoteActions = { clock: () => number; run: Run; setPop: SetPop }
// A memory's notes by kind, then those that are gone: e changes one, d removes it (y), u brings one back. title: the
// heading's; none: what an empty memory says.
export function noteList(
  { title, host, notes, none }: { title: string; host: string; notes: Notes; none: string },
  a: NoteActions,
  text: (s: string, fg?: string) => Item[],
): Item[] {
  const all = notes.v?.notes ?? [],
    { groups, gone } = notesView(all)
  const row = (word: string, x: Note, meta: string, fg: string, keys: Item['keys']): Item => ({
    left: x.text,
    right: '',
    keep: true,
    lines: [
      ...text(x.text.replace(/\s+/g, ' ')).map((l, n): Cell[] => [
        [n ? '  ' : `${word}  `, C.dim],
        [l.left, fg],
      ]),
      [[`  ${meta}`, C.dim]],
    ],
    keys,
  })
  const drop = (x: Note) => () =>
    a.setPop((p) => ({
      k: 'choose',
      text: t('notes.removeAsk'),
      at: a.clock(),
      opts: { y: () => notes.forget(x.id) },
      up: p ?? undefined,
    }))
  return [
    heading([title, ...(notes.v ? [sizeText(all)] : [])].join(' · ')),
    ...(notes.up ? [] : text(t('notes.away', { host }), C.warn)),
    ...(notes.err ? text(notes.err, C.err) : []),
    ...(notes.up && !notes.v && !notes.err ? text(t('common.loading'), C.dim) : []),
    ...(notes.v && !groups.length ? text(none, C.dim) : []),
    ...groups.flatMap(({ kind, xs }) =>
      xs.map((x) =>
        row(t(`notes.kind.${kind}`), x, noteMeta(x, host), C.text, {
          e: () => write(a, notes, kind, x),
          d: drop(x),
        }),
      ),
    ),
    ...gone.map((x) =>
      row(
        t('notes.goneHead'),
        x,
        goneMeta(x, all),
        C.dim,
        // d and e are not the memory's owner's here: the note is gone already
        { d: () => {}, e: () => {}, ...(!ended(x) && { u: () => a.run(notes.restore(x.id)) }) },
      ),
    ),
  ]
}
// A popup's choices by their numbers.
export const numbered = (xs: readonly { label: string; act: () => unknown }[]) => ({
  hint: xs.map((x, i) => `${i + 1} ${x.label}`).join(' · '),
  opts: Object.fromEntries(xs.map((x, i) => [String(i + 1), x.act])),
})
// A new note, its kind first.
export const addNote = (notes: Notes, a: NoteActions) =>
  a.setPop((p) => ({
    k: 'choose',
    text: t('notes.kind'),
    note: t('notes.kindsNote'),
    at: a.clock(),
    ...numbered(HUMAN_KINDS.map((k) => ({ label: t(`notes.kind.${k}`), act: () => write(a, notes, k) }))),
    up: p ?? undefined,
  }))
const write = (a: NoteActions, notes: Notes, kind: Note['kind'], was?: Note) => {
  const old = was?.text.replace(/\s+/g, ' ') ?? '' // one line: saved as it is, it would lose the note's lines
  a.setPop((p) => ({
    k: 'rename',
    text: t(`notes.kind.${kind}`),
    q: old,
    note: t('notes.hint'),
    up: p ?? undefined,
    save: async (text) => {
      const full = noRoom(notes.v?.notes ?? [], text, was?.id)
      if (full) throw new Error(full)
      if (text.trim() && text !== old) await notes.put(draftOf(kind, text, termOf(was), was))
      if (!was) a.setPop(closeBoth)
    },
  }))
}
