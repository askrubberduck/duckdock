// Where the line's tickets spend their time, without I/O: from the moves of the runs that went on it.
import { Duration } from '../../../lib/time.ts'
import { baseOf, isEnd, type Place, PLACES } from '../../../protocol.ts'

type Moves = readonly { to_state: Place; ts: number }[]
// The middle value, and the one that nine of ten do not pass; none of no values.
const spread = (xs: number[]) => {
  const by = [...xs].sort((a, b) => a - b),
    n = by.length
  return { n, median: (by[(n - 1) >> 1]! + by[n >> 1]!) / 2, p90: by[Math.ceil(n * 0.9) - 1]! }
}
// The move that merged a run: its first to a window, a step of the project's after the merge being one too.
const mergeAt = (ms: Moves) => ms.findIndex((m) => baseOf(m.to_state) === 'window')
// The minutes of each stay before the merge that ended since then, a place each in the line's order. A stay under way
// counts once it ends.
export const staysOf = (runs: readonly Moves[], since: number) => {
  const by = Map.groupBy(
    runs.flatMap((all) => {
      const at = mergeAt(all),
        ms = at < 0 ? all : all.slice(0, at + 1)
      return ms.slice(1).flatMap((m, i) => {
        const { to_state: place, ts } = ms[i]!
        return m.ts < since || isEnd(place) ? [] : [{ place, min: (m.ts - ts) / Duration.Minute }]
      })
    }),
    (x) => x.place,
  )
  const rank = (p: Place) => ((i) => (i < 0 ? PLACES.length : i))(PLACES.indexOf(baseOf(p)))
  return [...by]
    .map(([place, xs]) => ({ place, ...spread(xs.map((x) => x.min)) }))
    .sort((a, b) => rank(a.place) - rank(b.place))
}
// The minutes from the go to the merge, of the runs merged since then: the line's speed.
export const leadOf = (runs: readonly Moves[], since: number) => {
  const xs = runs.flatMap((ms) => {
    const go = ms.find((m) => m.to_state === 'queued'),
      merged = ms[mergeAt(ms)]
    return go && merged && merged.ts >= since ? [(merged.ts - go.ts) / Duration.Minute] : []
  })
  return xs.length ? spread(xs) : null
}
