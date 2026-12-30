// The composer's line comments as draft threads (client/factory/line-threads.ts): their cards in the diff and in the file view.
// A thread keeps its object while its chip stays, and a list keeps its array while its threads stay: a view draws a
// file again only when its comments change.
import { useRef } from 'react'

import type { Chip } from '../../client/chat/quotes.ts'
import type { LineThread } from '../../client/factory/line-threads.ts'
import type { useQuotes } from '../chat/quote.tsx'

type Comment = ReturnType<typeof useQuotes>['comments'][number]
// k: the draft's chat; each chat numbers its own chips, and a file tab stays open across chats
export const draftId = (k: string, c: Pick<Chip, 'n'>) => `${k}#comment:${c.n}`

const same = (a: LineThread[], b: LineThread[]) => a.length === b.length && a.every((x, i) => x === b[i])

// k: the composer's chat; you: the author's name on the cards; repo: the folder of the task's repository whose diff
// shows (a comment's path starts with it, the diff's own does not)
export function useDraftThreads(
  q: Pick<ReturnType<typeof useQuotes>, 'comments' | 'retext' | 'drop'>,
  k: string | undefined,
  you: string,
  repo?: string,
) {
  const acts = useRef(q)
  acts.current = q
  const made = useRef(new WeakMap<Comment, LineThread>()) // a chip is its chat's own object: k stays its
  const of = (c: Comment, path = c.path) => {
    let th = made.current.get(c)
    if (th?.path !== path) {
      th = {
        id: draftId(k ?? '', c),
        path,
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
    diff: q.comments.flatMap((c) =>
      c.file ? [] : !repo ? [of(c)] : c.path.startsWith(`${repo}/`) ? [of(c, c.path.slice(repo.length + 1))] : [],
    ),
    file: q.comments.flatMap((c) => (c.file ? [of(c)] : [])),
  }
  if (!same(lists.current.diff, next.diff)) lists.current.diff = next.diff
  if (!same(lists.current.file, next.file)) lists.current.file = next.file
  return lists.current
}
