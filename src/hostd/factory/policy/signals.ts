import { type Place, type Quote, waitingOn } from '../../../protocol.ts'

// What the foreman's code sees in the line around a task before its model reads the case. No I/O.

interface LineTask {
  key: string
  title: string
  place: Place
  blockedBy: readonly string[] // what it still waits for: none once they cleared
}
// me: the key of the task that the case is about; tasks: the project's, me too.
interface LineView {
  me: string
  tasks: readonly LineTask[]
}
// A ticket's title starts with its key, a proposed task's does not. The lists are cut here: a fact cut later loses its end.
const NAMED = 8
const titled = (x: LineTask) => (x.title.startsWith(x.key) ? x.title : `${x.key}: ${x.title}`)
const bare = (x: LineTask) => (x.title.startsWith(`${x.key}: `) ? x.title.slice(x.key.length + 2) : x.title) // the human reads no keys
const named = (x: LineTask) => `"${titled(x)}"`
const shown = (xs: readonly LineTask[]) => ({
  tasks: xs.slice(0, NAMED).map(bare),
  more: Math.max(0, xs.length - NAMED),
})
const list = (xs: readonly LineTask[]) =>
  `${xs.slice(0, NAMED).map(named).join(', ')}${xs.length > NAMED ? ` and ${xs.length - NAMED} more` : ''}`
const waiting = (key: string, v: LineView) => waitingOn(key, v.tasks).filter((x) => x.key !== v.me)

// Each reads the line and says what it found, as facts of the line; a new signal is a row here.
const SIGNALS: Record<string, (v: LineView) => Omit<Quote, 'from'>[]> = {
  holds: (v) => {
    const xs = waiting(v.me, v)
    return xs.length
      ? [{ text: `These tasks on the line wait for this one: ${list(xs)}.`, signal: { code: 'holds', ...shown(xs) } }]
      : []
  },
}
export const signalFacts = (v: LineView): Quote[] =>
  Object.values(SIGNALS).flatMap((f) => f(v).map((x) => ({ from: 'line' as const, ...x })))
