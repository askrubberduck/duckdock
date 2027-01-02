import { expect, test } from 'bun:test'

import { recordedEdits } from '../../adapters/recorded-edits.ts'
import { lastStates } from '../../lib/redraw.ts'
import type { AdapterEvent, SessionEvent } from '../../protocol.ts'
import { fromClaude, fromCodex, logged, recorded } from '../recorded-fixture.ts'
import { doneStep, type Step, stepOf, thinkStep } from './steps.ts'
import { groupTurns, type Item } from './transcript.ts'

// A log's steps as the app's rows make them: its turns' items (subagent steps after their Agent call), each tool
// call with its result, and thinking.
const rows = (items: Item[]): Step[] =>
  items.flatMap((i) =>
    i.k === 'think'
      ? [thinkStep(i.e.text)]
      : i.k === 'tool' && i.call
        ? [stepOf(i.call, i.result, i.call.ts), ...rows(i.sub ?? [])]
        : [],
  )
const steps = (es: SessionEvent[]) => groupTurns(es).flatMap((t) => rows(t.items))

const claude = (name: string) => recorded(`claude-${name}`)
const codex = (name: string) => recorded(`codex-${name}`)
const opencode = (name: string) => recorded(`opencode-v2-${name}`)
const row = (s: Step) => [
  s.kind,
  s.title,
  s.preview,
  s.isError,
  s.error ?? '',
  s.change ? `+${s.change.add} -${s.change.del}` : '',
  s.ms ?? null,
]

test('recorded claude turn: a command, then thinking; a result whose call is not in the log is no step', async () => {
  expect(steps(await claude('turn')).map(row)).toEqual([
    ['shell', 'Bash', 'touch a.txt', false, '', '', 1000],
    ['think', 'Thought', 'hm', false, '', '', null],
  ])
})

test("recorded codex turn: commands (one failing) and an added file's lines", async () => {
  expect(steps(await codex('turn')).map(row)).toEqual([
    ['shell', 'Bash', 'touch a.txt', false, '', '', 1000], // its shell's line, the wrapper cut
    ['shell', 'Bash', 'false', true, 'Exit code 1', '', 1000],
    ['edit', 'Write', '/tmp/x/b.txt:1', false, '', '+1 -0', 1000],
  ])
})

test('recorded opencode turns: reasoning and shell steps, a failed exit says its code', async () => {
  expect(steps(await opencode('bypass')).map(row)).toEqual([
    [
      'think',
      'Thought',
      'The user wants me to run `sleep 3 && echo first` and reply with the single word first. Let me run it.',
      false,
      '',
      '',
      null,
    ],
    ['shell', 'shell', 'sleep 3 && echo first', false, '', '', 1000],
    ['think', 'Thought', 'The user wants me to reply with the word second.', false, '', '', null],
  ])
  expect(
    steps(await opencode('exit3'))
      .filter((s) => s.kind === 'shell')
      .map(row),
  ).toEqual([['shell', 'shell', 'exit 3', true, 'Exited with code 3', '', 1000]])
  expect(
    steps(await opencode('reject'))
      .filter((s) => s.isError)
      .map((s) => s.error),
  ).toEqual(['The user declined this tool call'])
})

test('claude Edit, Write and MultiEdit count their lines; a description is the title; a cut patch keeps its totals', () => {
  const call = (id: string, name: string, input: object) => ({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_use', id, name, input }] },
  })
  const result = (id: string, r?: object) => ({
    type: 'user',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
    tool_use_result: r,
  })
  const plus = (n: number) => Array.from({ length: n }, (_, i) => `+l${i}`)
  const big = {
    structuredPatch: [
      { oldStart: 1, newStart: 1, lines: plus(300) },
      { oldStart: 9, newStart: 309, lines: ['-a', ...plus(150)] },
    ],
  } // the second hunk is cut
  const s = steps(
    logged(
      fromClaude([
        call('e', 'Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }),
        result('e', { structuredPatch: [{ oldStart: 3, newStart: 3, lines: [' k', '-x', '+y', '+z'] }] }),
        call('w', 'Write', { file_path: 'b.ts', content: '1\n2\n3\n' }),
        result('w'),
        call('m', 'MultiEdit', {
          file_path: 'c.ts',
          edits: [
            { old_string: 'a', new_string: 'b' },
            { old_string: 'c\nd', new_string: 'e' },
          ],
        }),
        result('m'),
        call('big', 'Edit', { file_path: 'd.ts', old_string: '', new_string: '' }),
        result('big', big),
        call('b', 'Bash', { command: 'gh pr view 1151 --json isDraft', description: 'Confirm drafts' }),
        result('b'),
        call('k', 'Skill', { skill: 'pr-body', args: 'draft' }),
        result('k'),
        call('q', 'mcp__github__get_pr', { n: 1 }),
        result('q'),
        call('g', 'Grep', { pattern: 'logger' }),
        result('g'),
        call('a', 'Agent', { description: 'Check handlers', prompt: '…' }),
      ]),
    ),
  )
  expect(s.map(row)).toEqual([
    ['edit', 'Update', 'a.ts:4', false, '', '+2 -1', 1000], // the line of its first change
    ['edit', 'Write', 'b.ts', false, '', '+3 -0', 1000],
    ['edit', 'Update', 'c.ts', false, '', '+2 -3', 1000],
    ['edit', 'Update', 'd.ts:1', false, '', '+450 -1', 1000],
    ['shell', 'Confirm drafts', '', false, '', '', 1000], // its name alone: the open row shows the command
    ['skill', 'pr-body', 'draft', false, '', '', 1000],
    ['mcp', 'github - get_pr (MCP)', 'n: 1', false, '', '', 1000],
    ['search', 'Grep', 'logger', false, '', '', 1000],
    ['agent', 'Check handlers', 'Check handlers', false, '', '', null], // running: no result yet
  ])
})

// Each agent's recorded edit turn: a.txt's one changed line, b.txt written; codex's one call also deletes c.txt.
test("recorded edit turns: each agent's edit and write count their lines; codex's call names every path", async () => {
  const edits = await recordedEdits()
  const of = (es: AdapterEvent[]) =>
    steps(logged(es))
      .filter((s) => s.kind === 'edit')
      .map((s) => [s.title, s.preview.replaceAll('/tmp/proj/', ''), `+${s.change?.add} -${s.change?.del}`])
  const one = [
    ['Update', 'a.txt:3', '+1 -1'],
    ['Write', 'b.txt:1', '+2 -0'],
  ]
  expect(Object.fromEntries(Object.entries(edits).map(([a, es]) => [a, of(es)]))).toEqual({
    claude: one,
    codex: [['Update', 'a.txt:3, b.txt:1, c.txt:1', '+3 -2']],
    opencode: one,
    antigravity: one,
  })
})

test('titles, previews and error lines are one line: \\r ends a line, control characters become spaces', () => {
  const r = { output: 'Exit code 2\r\x1b[0mmore', isError: true }
  const s = stepOf({ name: 'Bash', input: { description: '\r\nRun\x1b[31m tests\r\nsecond' } }, r)
  const c = stepOf({ name: 'Bash', input: { command: 'echo\ta\rrm -rf /' } }, r)
  expect([s.title, c.preview, s.error]).toEqual(['Run [31m tests', 'echo a', 'Exit code 2'])
})

// One rule for hostd's live output, the install log and both frontends. Its break: a command's output loses lines (DD-266).
test('a redrawn line shows its last state; \\r\\n ends a line and loses none', () => {
  for (const [out, shown] of [
    ['10%\r50%\r100%', '100%'],
    ['10%\r100%\r\ndone\r\n', '100%\ndone\n'],
    ['a\r\n\r\nb\r\r\n', 'a\n\nb\n'],
    ['a\n\n  b\n', 'a\n\n  b\n'],
  ] as const)
    expect(lastStates(out)).toBe(shown)
  // a command's alone, its late result's too: another tool's output keeps its text
  const r = { output: '10%\r50%\rno space', isError: true }
  for (const name of ['Bash', 'Read'])
    for (const s of [stepOf({ name, input: {} }, r), doneStep({ name, input: {} }, r)])
      expect(s.error).toBe(name === 'Bash' ? 'no space' : '10%')
})

test('codex: an added or deleted file is its content whatever it holds (an @@ line too); empty, it has no lines', () => {
  const item = (changes: object[]) => ({
    method: 'item/completed',
    params: { item: { type: 'fileChange', id: 'f', status: 'completed', changes } },
  })
  const count = (changes: object[]) => {
    const [s] = steps(logged(fromCodex([item(changes)])))
    return `+${s!.change?.add} -${s!.change?.del}`
  }
  expect(count([{ path: '/p/n.md', kind: { type: 'add' }, diff: '# notes\n@@ -1 +1 @@\n-a\n+b\nend\n' }])).toBe('+5 -0')
  expect(count([{ path: '/p/o.md', kind: { type: 'delete' }, diff: '@@ -1 +1 @@\nx\n' }])).toBe('+0 -2')
  expect(count([{ path: '/p/e.ts', kind: { type: 'add' }, diff: '' }])).toBe('+0 -0')
})
