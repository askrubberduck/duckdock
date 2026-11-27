import { expect, jest, test } from 'bun:test'

import type { AgentEvent, BgTask, Session, SessionEvent } from '../protocol.ts'
import { detailsOf, pollTask, runningOf, strip } from './running.ts'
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
const now = 1_000_000

test("a chat's running work: shell tasks, subagents with their latest step, scripts; newest first", () => {
  const es = log([
    // claude: a subagent in the turn, its own steps nested under it
    { type: 'tool_call', id: 'ag1', name: 'Agent', input: { description: 'Check handlers' } },
    { type: 'tool_call', id: 's1', name: 'Glob', input: { pattern: 'src/**' }, parent: 'ag1' },
    { type: 'tool_result', id: 's1', output: '', isError: false, parent: 'ag1' },
    { type: 'tool_call', id: 's2', name: 'Read', input: { file_path: 'src/server.ts' }, parent: 'ag1' },
    { type: 'tool_call', id: 'ts', name: 'ToolSearch', input: { query: 'select:x' }, parent: 'ag1' }, // neither its step nor a use
    // a background one: answered at once (the placeholder), running while its task runs; known by progress reports
    {
      type: 'tool_call',
      id: 'ag2',
      name: 'Agent',
      input: { description: 'Run the slow suite', run_in_background: true },
    },
    { type: 'tool_result', id: 'ag2', output: 'Async agent launched successfully.', isError: false },
    { type: 'progress', text: 'Bash bun test e2e', tools: 4, parent: 'ag2' },
    // codex: a sub-agent's spawn, its task named by thread
    { type: 'tool_call', id: 'sp1', name: 'Agent', input: { description: 'Audit the API\nin depth' } },
    { type: 'tool_call', id: 'c1', name: 'Bash', input: { command: 'rg fetch' }, parent: 'sp1' },
    // done, and an ended background one: not running
    { type: 'tool_call', id: 'ag3', name: 'Agent', input: { description: 'Done already' } },
    { type: 'tool_result', id: 'ag3', output: 'ok', isError: false },
    { type: 'tool_call', id: 'ag4', name: 'Agent', input: { description: 'Ended in background' } },
    { type: 'tool_result', id: 'ag4', output: 'Async agent launched successfully.', isError: false },
  ])
  const s = chat('working', [
    task('b1', 'bash', 'bun run dev', now - 12 * 60_000, { tool: 't1' }),
    task('a2', 'agent', 'Run the slow suite', 7000, { tool: 'ag2' }),
    task('th', 'agent', 'Audit the API', 9500, { tool: 'sp1' }),
    task('a4', 'agent', 'Ended in background', 13_000, { tool: 'ag4', status: 'completed', endedAt: 14_000 }),
    task('lone', 'agent', 'Its call not loaded', 100, { tool: 'gone' }),
  ])
  expect(runningOf(s, es, [{ name: 'dev', title: 'Dev server' }])).toEqual([
    { kind: 'bash', task: 'b1', startedAt: now - 12 * 60_000, text: '⧗ bun run dev' },
    { kind: 'agent', task: 'th', call: 'sp1', text: '◐ Audit the API · 1 tool use · Bash rg fetch' },
    { kind: 'agent', task: 'a2', call: 'ag2', text: '◐ Run the slow suite · 4 tool uses · Bash bun test e2e' },
    { kind: 'agent', task: undefined, call: 'ag1', text: '◐ Check handlers · 2 tool uses · Read src/server.ts' },
    { kind: 'agent', task: 'lone', startedAt: 100, text: '◐ Its call not loaded' },
    { kind: 'script', script: 'dev', text: '▶ Dev server' }, // the title shown, the id kept
  ])
  // The turn ended (interrupted): its unanswered subagent stops counting; background ones go on.
  expect(runningOf({ ...s, status: 'idle' }, es, []).map((x) => x.text)).not.toContain(
    '◐ Check handlers · 2 tool uses · Read src/server.ts',
  )
  expect(runningOf(chat('idle', []), [], [])).toEqual([])
  // The strip: three lines, then how many more.
  expect(strip(runningOf(s, es, [{ name: 'dev' }]))).toMatchObject({
    lines: [{ task: 'b1' }, { task: 'th' }, { task: 'a2' }],
    more: 3,
  })
  expect(strip([]).more).toBe(0)
})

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

test('a usage limit keeps its own row between folded steps', () => {
  const es = log([
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'a', name: 'Read', input: { file_path: 'a.ts' } },
    { type: 'tool_call', id: 'b', name: 'Read', input: { file_path: 'b.ts' } },
    { type: 'tool_call', id: 'c', name: 'Read', input: { file_path: 'c.ts' } },
    { type: 'usage_limit', message: 'Usage limit reached', resetAt: null },
    { type: 'tool_call', id: 'd', name: 'Read', input: { file_path: 'd.ts' } },
  ])
  expect(collapse(groupTurns(es)[0]!).map((i) => i.k)).toEqual(['group', 'usage_limit', 'tool'])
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
