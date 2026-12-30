import { expect, jest, test } from 'bun:test'

import type { BgTask } from '../protocol.ts'
import { deniedBy } from './chat/steps.ts'
import { pollTask } from './running.ts'

const task = (
  id: string,
  kind: BgTask['kind'],
  description: string,
  startedAt: number,
  x: Partial<BgTask> = {},
): BgTask => ({ id, kind, description, status: 'running', startedAt, ...x })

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

// hostd's check denies a start with a reason from "duckdock: "; each agent wraps it in its own hook error.
test('a subagent start that duckdock denied is told by its reason, in either agent', () => {
  const why = "duckdock: opus is outside the human's bounds for subagents. Allowed: haiku."
  for (const output of [
    `PreToolUse:Agent hook error: ${why}`,
    `<tool_use_error>PreToolUse:Agent hook error: ${why}</tool_use_error>`,
    `Tool call blocked by PreToolUse hook: ${why}`,
  ])
    expect(deniedBy({ output, isError: true })).toBe(why)
  expect(deniedBy({ output: `PreToolUse:Agent hook error: ${why}`, isError: false })).toBeUndefined()
  expect(deniedBy({ output: 'Error: the file has duckdock: in it', isError: true })).toBeUndefined()
})
