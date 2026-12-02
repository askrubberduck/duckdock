// The composer's line comments as draft threads (client/line-threads.ts): their cards in the diff and in the file view.
// A thread keeps its object while its chip stays, and a list keeps its array while its threads stay: a view draws a
// file again only when its comments change.
import { useRef } from 'react'

import type { LineThread } from '../../client/line-threads.ts'
import type { Chip } from '../../client/quotes.ts'
import type { useQuotes } from '../quote.tsx'

type Comment = ReturnType<typeof useQuotes>['comments'][number]
// k: the draft's chat; each chat numbers its own chips, and a file tab stays open across chats
export const draftId = (k: string, c: Pick<Chip, 'n'>) => `${k}#comment:${c.n}`

const same = (a: LineThread[], b: LineThread[]) => a.length === b.length && a.every((x, i) => x === b[i])

// k: the composer's chat; you: the author's name on the cards
export function useDraftThreads(
  q: Pick<ReturnType<typeof useQuotes>, 'comments' | 'retext' | 'drop'>,
  k: string | undefined,
  you: string,
) {
  const acts = useRef(q)
  acts.current = q
  const made = useRef(new WeakMap<Comment, LineThread>()) // a chip is its chat's own object: k stays its
  const of = (c: Comment) => {
    let th = made.current.get(c)
    if (!th) {
      th = {
        id: draftId(k ?? '', c),
        path: c.path,
        range: c.range,
        state: 'draft',
        notes: [{ by: you, text: c.text }],
        acts: { edit: (text) => acts.current.retext(c, text), drop: () => void acts.current.drop(c) },
      }
      made.current.set(c, th)
    }
    return th
  }
  const lists = useRef({ diff: [] as LineThread[], file: [] as LineThread[] })
  const next = {
    diff: q.comments.filter((c) => !c.file).map(of),
    file: q.comments.filter((c) => c.file).map(of),
  }
  if (!same(lists.current.diff, next.diff)) lists.current.diff = next.diff
  if (!same(lists.current.file, next.file)) lists.current.file = next.file
  return lists.current
}
