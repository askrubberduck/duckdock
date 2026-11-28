import { expect, test } from 'bun:test'

import { recordedEdits } from '../adapters/recorded-edits.ts'
import { locale, setLang, t } from '../i18n/index.ts'
import type { AdapterEvent, SessionEvent } from '../protocol.ts'
import { fromClaude, fromCodex, logged, recorded } from './recorded-fixture.ts'
import { foldCaption, foldHead, nowStep, readNote, type Step, stepOf, thinkStep } from './steps.ts'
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

test("every recorded turn's steps have a kind, a title and, for commands, a preview", async () => {
  const all = [
    ...steps(await claude('turn')),
    ...steps(await codex('turn')),
    ...(
      await Promise.all(
        ['ask', 'bypass', 'command', 'exit3', 'interrupt', 'reject'].map(async (n) => steps(await opencode(n))),
      )
    ).flat(),
  ]
  expect(all.length).toBeGreaterThan(12)
  for (const s of all) {
    expect(s.title).not.toBe('')
    if (s.kind === 'shell' || s.kind === 'think') expect(s.preview).not.toBe('')
  }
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

test("the working line's step: a call still being written by its row's title; a running call or ! shell is carded", () => {
  const ev = (e: object, seq: number) => ({ session: 's', seq, ts: seq * 1000, ...e }) as SessionEvent
  const evs = [
    ev({ type: 'turn_start', turn: 1 }, 1),
    ev({ type: 'tool_call', id: 'a', name: 'Read', input: { file_path: 'src/x.ts' } }, 2),
    ev({ type: 'tool_result', id: 'a', output: '', isError: false }, 3),
  ]
  expect(nowStep(evs)).toBeUndefined()
  // a running call or ! shell: its row names it, the working line not
  expect(
    nowStep([...evs, ev({ type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'npm test' } }, 4)]),
  ).toEqual({
    carded: true,
  })
  expect(nowStep([...evs, ev({ type: 'shell', id: 'd', command: 'ls' }, 4)])).toEqual({ carded: true })
  expect(nowStep([...evs, ev({ type: 'shell', id: 'd', command: 'ls' }, 4)], { name: 'Read', at: 5000 })).toEqual({
    text: t('step.readLive'),
    at: 5000,
    carded: true,
  })
  // a call still being written: its row's title (stepOf), never the raw name
  const now = (name: string) => nowStep(evs, { name, at: 5000 })
  expect([now('edit'), now('mcp__duckdock__feed_post'), now('mcp__linear__get_issue')]).toEqual([
    { text: 'Editing', at: 5000 },
    { text: 'posting to the feed', at: 5000 },
    { text: 'linear - get_issue (MCP)', at: 5000 },
  ])
  // ToolSearch is no step: neither written nor running
  const ts = ev({ type: 'tool_call', id: 't', name: 'ToolSearch', input: { query: 'select:x' } }, 5)
  expect(nowStep([...evs, ts])).toBeUndefined()
  expect(nowStep(evs, { name: 'ToolSearch', at: 6000 })).toBeUndefined()
})

test("a fold's head: each kind once in step order, at most 4; the failed steps; the lines its edits changed", () => {
  const step = (kind: Step['kind'], isError = false, add = 0, del = 0): Step => ({
    kind,
    title: '',
    preview: '',
    isError,
    change: add || del ? { path: 'a.ts', write: false, capped: false, add, del, lines: [] } : null,
    done: true,
  })
  expect(
    foldHead([
      step('shell'),
      step('read'),
      step('shell', true),
      step('think'),
      step('edit', false, 3, 1),
      step('search'),
      step('edit', true),
    ]),
  ).toEqual({ count: '6 tool uses', kinds: ['shell', 'read', 'think', 'edit'], failed: 2, add: 3, del: 1 })
})

test('readNote hides empty read output and counts non-empty reads only', () => {
  const was = locale()
  try {
    setLang('en')
    const ok = { kind: 'read' as const, isError: false }
    expect(readNote(ok, '')).toBe('')
    expect(readNote(ok, '     1→a\n     2→b\n')).toBe('Read 2 lines')
    expect(readNote(ok, 'plain\n')).toBe('Read 1 line')
    expect(readNote({ kind: 'read', isError: true }, '     1→a\n')).toBe('')
    expect(readNote(ok, '     1→a\n', true)).toBe('')
    expect(readNote({ kind: 'skill', isError: false }, '     1→a\n')).toBe('')
  } finally {
    setLang(was)
  }
})

test('reading a skill or an instruction file shows as a skill or an instruction and folds as one', () => {
  const was = locale()
  const ok = { output: '', isError: false }
  const read = (path: string, name = 'read_file') => stepOf({ name, input: { Path: path }, locations: [{ path }] }, ok)
  try {
    setLang('en')
    const skill = read('/Users/vk/.agents/skills/caveman-help/SKILL.md')
    expect(skill).toMatchObject({ kind: 'skill', title: 'caveman-help', preview: '', fromRead: true })
    expect(skill.files).toBeUndefined()
    expect(readNote(skill, '')).toBe('')
    expect(readNote(skill, '1→body\n')).toBe('Read 1 line')

    const rule = read('/repo/.agents/rules/frontends.md')
    expect(rule).toMatchObject({
      kind: 'read',
      title: 'Instruction',
      preview: 'frontends.md',
      instruction: '/repo/.agents/rules/frontends.md',
    })
    expect(rule.files).toBeUndefined()
    expect(read('/repo/.claude/rules/sql.md', 'Read')).toMatchObject({ title: 'Instruction', preview: 'sql.md' })
    expect(read('/repo/.gemini/rules/sub/a.md')).toMatchObject({ title: 'Instruction', preview: 'sub/a.md' })
    expect(read('/repo/AGENTS.md')).toMatchObject({ title: 'Instruction', preview: 'AGENTS.md' })
    expect(read('/repo/CLAUDE.md', 'Read')).toMatchObject({ title: 'Instruction', preview: 'CLAUDE.md' })
    expect(read('/repo/GEMINI.md')).toMatchObject({ title: 'Instruction', preview: 'GEMINI.md' })
    // editing an instruction or skill file stays an edit
    expect(
      stepOf({ name: 'edit_file', input: { Path: '/repo/AGENTS.md' }, locations: [{ path: '/repo/AGENTS.md' }] }, ok)
        .kind,
    ).toBe('edit')
    expect(
      stepOf(
        {
          name: 'edit_file',
          input: { Path: '/repo/.agents/skills/x/SKILL.md' },
          locations: [{ path: '/repo/.agents/skills/x/SKILL.md' }],
        },
        ok,
      ).kind,
    ).toBe('edit')

    const plain = read('/repo/src/a.ts')
    const group = [skill, read('/Users/vk/.agents/skills/caveman-help/SKILL.md'), rule, read('/repo/AGENTS.md'), plain]
    expect(foldCaption(group)).toBe('read 1 file, 1 skill, 2 instructions')
    setLang('ru')
    const ruRule = read('/repo/.agents/rules/frontends.md')
    expect(ruRule.title).toBe('Инструкция')
    expect(foldCaption(group)).toBe('прочитал 1 файл, 1 скилл, 2 инструкции')
  } finally {
    setLang(was)
  }
})
