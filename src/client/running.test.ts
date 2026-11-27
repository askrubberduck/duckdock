import { expect, jest, test } from 'bun:test'

import type { AgentEvent, BgTask, Session, SessionEvent } from '../protocol.ts'
import { detailsOf, pollTask, runningOf } from './running.ts'
import { callsInView, collapse, groupTurns } from './transcript.ts'

const log = (es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: (i + 1) * 1000 }) as SessionEvent)
const chat = (status: Session['status'], tasks: BgTask[]) => ({ status, tasks }) as Session
const task = (
  id: string,
  kind: BgTask['kind'],
  description: string,
  startedAt: number,
  x: Partial<BgTask> = {},
): BgTask => ({ id, kind, description, status: 'running', startedAt, ...x })

test('a subagent left unanswered by an earlier, interrupted turn is not running in a later one', () => {
  const es = log([
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'old', name: 'Agent', input: { description: 'Cut off' } },
    { type: 'turn_end', turn: 1 },
    { type: 'turn_start', turn: 2 },
    { type: 'tool_call', id: 'new', name: 'Agent', input: { description: "This turn's" } },
  ])
  expect(runningOf(chat('working', []), es, []).map((x) => x.text)).toEqual(["◐ This turn's · 0 tool uses"])
  // its task, were it a background one, still counts
  expect(
    runningOf(chat('working', [task('a', 'agent', 'Cut off', 1, { tool: 'old' })]), es, []).map((x) => x.text),
  ).toEqual(["◐ This turn's · 0 tool uses", '◐ Cut off · 0 tool uses'])
})

// DD-240: a background command shows once, in its row while the running turn shows it, else in the strip.
test('a background command whose row shows leaves the strip; a fold that hides it, or the turn end, brings it back', () => {
  const latest = (more: AgentEvent[], end = false) => {
    const es = log([
      { type: 'turn_start', turn: 1 },
      { type: 'tool_call', id: 'c', name: 'Bash', input: { command: 'bun run dev' } },
      ...more,
      { type: 'tool_call', id: 'r', name: 'Read', input: { file_path: 'a.ts' } },
      { type: 'tool_result', id: 'r', output: '', isError: false },
      ...(end ? [{ type: 'turn_end', turn: 1 } as AgentEvent] : []),
    ])
    const turn = groupTurns(es)[0]!
    return { turn, shown: collapse(turn, [], true) }
  }
  const run = latest([])
  expect(run.shown.map((x) => x.k)).toEqual(['group'])
  expect([...callsInView(run, () => false)]).toEqual(['r'])
  expect([...callsInView(run, () => true)]).toEqual(['c', 'r'])
  const placeholder = latest([{ type: 'tool_result', id: 'c', output: 'Running in background', isError: false }])
  expect([...callsInView(placeholder, () => false)]).toEqual(['r'])
  expect([...callsInView(placeholder, () => true)]).toEqual(['c', 'r']) // opened by the human
  expect(callsInView(latest([], true), () => true).size).toBe(0) // the turn ended
  const s = chat('working', [task('b', 'bash', 'bun run dev', 1, { tool: 'c' }), task('x', 'bash', 'no row', 2)])
  expect(runningOf(s, [], [], new Set(['c'])).map((x) => x.task)).toEqual(['x'])
  expect(runningOf(s, [], [], new Set()).map((x) => x.task)).toEqual(['x', 'b'])
  // the details keep it: its output and Stop
  expect(detailsOf(s, runningOf(s, [], [], new Set(['c']))).map((x) => x.id)).toEqual(['x', 'b'])
})

// An open task's output polls while the task runs; an ended one till two answers match, at most 5 reads (hostd
// re-reads up to 1 MiB a read). The cleanup drops a late answer of the run it ends.
test('a picked task polls its output while it runs, then till it settles', async () => {
  jest.useFakeTimers()
  const secs = async (n: number) => {
    for (let i = 0; i < n; i++) {
      jest.advanceTimersByTime(1000)
      for (let j = 0; j < 5; j++) await Promise.resolve()
    }
  }
  const poll = (status: BgTask['status'], answers: string[]) => {
    const shown: string[] = []
    let reads = 0
    const stop = pollTask(
      task('a', 'bash', 'dev', 0, { status }),
      async () => answers[Math.min(reads++, answers.length - 1)]!,
      (x) => shown.push(x),
    )
    return { shown, stop, reads: () => reads }
  }
  const run = poll('running', ['a'])
  await secs(6)
  expect(run.reads()).toBe(4)
  run.stop()
  const settles = poll('completed', ['a', 'b', 'b'])
  await secs(60)
  expect([settles.reads(), settles.shown]).toEqual([3, ['a', 'b', 'b']])
  const moves = poll('stopped', ['a', 'b', 'c', 'd', 'e', 'f', 'g'])
  await secs(60)
  expect([moves.reads(), moves.shown.at(-1)]).toEqual([5, 'e'])
  let late!: (x: string) => void
  const shown: string[] = []
  const stop = pollTask(
    task('a', 'bash', 'dev', 0, { status: 'completed' }),
    () => new Promise<string>((r) => (late = r)),
    (x) => shown.push(x),
  )
  stop()
  late('old')
  await secs(1)
  expect(shown).toEqual([])
  jest.useRealTimers()
})
