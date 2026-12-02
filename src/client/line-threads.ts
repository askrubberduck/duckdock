// Comments on a file's lines, from any source (a draft comment, a review's thread): each a card on its lines in the
// diff and the file view. A source gives only the acts that it has; the card shows a button for each.

// Lines that the gutter picked (@pierre/diffs). A range from one side to the other takes its end's side.
export type LineRange = {
  start: number
  end: number
  side?: 'additions' | 'deletions'
  endSide?: 'additions' | 'deletions'
}

// notes: oldest first; by: the author's name as the card shows it.
export type LineThread = {
  id: string
  path: string
  range: LineRange
  state: 'draft' | 'open' | 'resolved'
  notes: { by: string; text: string; at?: number }[]
  acts: {
    edit?: (text: string) => void
    drop?: () => void
    reply?: (text: string) => Promise<boolean> // true once its target took it
    resolve?: (open: boolean) => unknown
  }
}
