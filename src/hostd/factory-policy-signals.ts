import { isDead, isOffLine, type Place, type Quote } from '../protocol.ts'
import { cut } from './factory-policy.ts'

// What the foreman's code sees in the line around a task before its model reads the case. No I/O.

interface LineTask {
  key: string
  title: string
  place: Place
  why: string | null // where it stands, in the journal's words
  blockedBy: readonly string[] // what it still waits for: none once they cleared
  done?: boolean // off the line because its ticket was closed in the tracker: it holds nothing
}
// me: the task that the case is about; dead: the blocker that will never land, which hostd parked it for; tasks: the
// project's, me too.
export interface LineView {
  me: Pick<LineTask, 'key'> & { dead: string | null }
  tasks: readonly LineTask[]
}
// A ticket's title starts with its key, a proposed task's does not. The lists are cut here: a fact cut later loses its end.
const NAMED = 8
const WHY_CHARS = 200
const named = (x: LineTask) => `"${x.title.startsWith(x.key) ? x.title : `${x.key}: ${x.title}`}"`
const list = (xs: readonly LineTask[]) =>
  `${xs.slice(0, NAMED).map(named).join(', ')}${xs.length > NAMED ? ` and ${xs.length - NAMED} more` : ''}`
// The tasks still on the line that cannot go on without key, through others too.
function waitingOn(key: string, v: LineView): LineTask[] {
  const found = new Set<LineTask>(), // a cycle ends here
    look = (k: string) => {
      for (const x of v.tasks)
        if (x.blockedBy.includes(k) && !isOffLine(x.place) && !found.has(x)) (found.add(x), look(x.key))
    }
  look(key)
  return [...found].filter((x) => x.key !== v.me.key)
}

// Each reads the line and says what it found, as facts of the line; a new signal is a row here.
const SIGNALS: Record<string, (v: LineView) => string[]> = {
  // one task that left the line holds several: the cause, and all that it holds
  deadBlocker: (v) =>
    v.tasks
      .filter((b) => b.key === v.me.dead && isDead(b.place))
      .map((b) => {
        const rest = waitingOn(b.key, v),
          before = v.tasks.filter((x) => b.blockedBy.includes(x.key) && isDead(x.place) && !x.done)
        return [
          `This task waits on ${named(b)}, which left the line unfinished (${b.place}${b.why ? `: ${cut(b.why, WHY_CHARS)}` : ''}).`,
          before.length && `That task itself waited on ${list(before)}, which left the line too.`,
          rest.length ? `The same cause holds ${list(rest)}.` : 'It holds no other task on the line.',
        ]
          .filter(Boolean)
          .join(' ')
      }),
  holds: (v) => {
    const xs = waitingOn(v.me.key, v)
    return xs.length ? [`These tasks on the line wait for this one: ${list(xs)}.`] : []
  },
}
export const signalFacts = (v: LineView): Quote[] =>
  Object.values(SIGNALS).flatMap((f) => f(v).map((text) => ({ from: 'line' as const, text })))
