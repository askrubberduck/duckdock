// How big a change is, and who merges it: one rule for the line, the foreman and the bots. hostd counts the size itself.
export const SIZES = ['small', 'usual', 'big'] as const
export type ChangeSize = (typeof SIZES)[number]
// What merges without the human ([factory.merge] alone): up to this size. A big change never does.
export const MERGES_ALONE = ['none', 'small', 'usual'] as const
export type MergesAlone = (typeof MERGES_ALONE)[number]
// The most lines of a small and of a usual change, unset.
export const SIZE_LINES = { small: 150, usual: 500 }
type Bounds = Partial<typeof SIZE_LINES>
export const sizeLines = (m: Bounds | null | undefined) => ({
  small: m?.small ?? SIZE_LINES.small,
  usual: m?.usual ?? SIZE_LINES.usual,
})
// By its lines alone.
export const sizeOf = (lines: number, m: Bounds | null | undefined): ChangeSize => {
  const most = sizeLines(m)
  return lines <= most.small ? 'small' : lines <= most.usual ? 'usual' : 'big'
}
export const mayAlone = (size: ChangeSize, up: MergesAlone) =>
  size !== 'big' && MERGES_ALONE.indexOf(size) <= MERGES_ALONE.indexOf(up)
// The log's code of a merge by hostd, by its size (why.ts).
export const MERGED = { small: 'mergedSmall', usual: 'mergedUsual', big: 'mergedBig' } as const
// The class of the line (FACTORY_CLASSES) of a task that is to be so big: its reviewers and its limits.
export const SIZE_CLASS = { small: 'light', usual: 'standard', big: 'deep' } as const satisfies Record<
  ChangeSize,
  string
>
// The human merges a size for days after bad merges of it in a row were undone.
export const MERGE_REST = { bad: 2, days: 7 }
// How the merges without the human went in the last days, by size. rests: till when the human merges that size (MERGE_REST).
export type AlonePast = Record<Exclude<ChangeSize, 'big'>, { n: number; undone: number; rests?: number }>
