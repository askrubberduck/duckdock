// The map of a project's line, pure: its rail, the arcs over the steps that a ticket may pass over, and the returns of
// one step. Column 0 is the way in, step n stands in column n + 1. Arcs and returns join the rail between two stations,
// so that none of them crosses a name.
export interface MapStep {
  off: boolean // the settings turn it off: every ticket passes it over
  open: boolean // it has a condition: some tickets pass it over
  state?: 'done' | 'none' | 'failed' | 'now' | 'ahead' | 'skip' | 'later' // the picked ticket's
  back: readonly number[] // the steps that its outcomes go back to, with an attempt spent
}
type Look = '' | 'lit' | 'maybe'
const COL = 100,
  BEND = 12,
  APART = 5, // an arc from the edge of its columns: two neighbours have two verticals
  CLEAR = 16, // the tickets over the rail, and an arc over its tickets
  WORDS = 24, // an arc's
  LANE = 34 // between two returns: the line, its words under it
// stacks: the height of each column's tickets. from: the step whose returns are drawn.
export function lineMap(steps: readonly MapStep[], stacks: readonly number[], from?: number) {
  const left = (n: number) => (n + 1) * COL,
    w = left(steps.length),
    right = (n: number) => Math.min(left(n) + COL, w - 1),
    at = steps.findLastIndex((s) => s.state === 'done' || s.state === 'now')
  // a run of steps that the ticket passes over is one arc
  const spans: { from: number; to: number; look: Look; passed: boolean }[] = []
  steps.forEach((s, n) => {
    const last = spans.at(-1)
    if (s.state === 'skip' && last?.to === n - 1 && steps[n - 1]!.state === 'skip') last.to = n
    else if (s.open || s.state === 'skip' || s.state === 'later')
      spans.push({
        from: n,
        to: n,
        look: s.state === 'later' ? 'maybe' : s.state === 'skip' && n < at ? 'lit' : '',
        passed: s.state ? s.state === 'skip' : s.off,
      })
  })
  const rise = (x: { from: number; to: number }) => Math.max(...stacks.slice(x.from + 1, x.to + 2)) + 2 * CLEAR,
    y = Math.max(...stacks.map((h) => h + CLEAR + 4), ...spans.map((x) => rise(x) + WORDS)), // the rail
    foot = y + 92 // under the names
  const rail: { d: string; look: Look }[] = [{ d: `M${COL / 2} ${y}H${COL}`, look: at >= 0 ? 'lit' : '' }]
  steps.forEach((s, n) => {
    const mid = left(n) + COL / 2,
      walked = n <= at && s.state !== 'skip'
    rail.push(
      { d: `M${left(n)} ${y}H${mid}`, look: walked ? 'lit' : '' },
      { d: `M${mid} ${y}H${right(n)}`, look: walked && s.state !== 'now' ? 'lit' : '' },
    )
  })
  const arcs = spans.map((x) => {
    const a = left(x.from) + APART,
      b = right(x.to) - APART,
      top = y - rise(x)
    return {
      ...x,
      x: (a + b) / 2,
      top,
      d: `M${a - APART} ${y}H${a}V${top + BEND}Q${a} ${top} ${a + BEND} ${top}H${b - BEND}Q${b} ${top} ${b} ${top + BEND}V${y}H${b + APART}`,
    }
  })
  const returns = (from === undefined ? [] : [...new Set(steps[from]?.back)]).map((to, k) => {
    const a = left(to),
      b = right(from!),
      low = foot + k * LANE
    return {
      to,
      x: b - BEND, // its words end at the step that it leaves: in sight with it
      low,
      d: `M${b} ${y}V${low - BEND}Q${b} ${low} ${b - BEND} ${low}H${a + BEND}Q${a} ${low} ${a} ${low - BEND}V${y}`,
    }
  })
  // room for the returns of any step: the map keeps its height as another one is picked
  return { w, h: foot + Math.max(0, ...steps.map((s) => new Set(s.back).size)) * LANE, y, rail, arcs, returns }
}
