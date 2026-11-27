import { expect, test } from 'bun:test'
import { join } from 'node:path'

import { mapClaudeMessage } from '../adapters/claude.ts'
import { mapCodexNotification } from '../adapters/codex.ts'
import { mapOpencodeEvent, newState } from '../adapters/opencode.ts'
import { locale, setLang, t, type MsgKey } from '../i18n/index.ts'
import type { AdapterEvent, SessionEvent } from '../protocol.ts'
import {
  agentNow,
  exitCode,
  failReason,
  foldCaption,
  foldHead,
  liveLines,
  nowStep,
  readNote,
  runEnd,
  saidBySub,
  type Step,
  stepOf,
  thinkStep,
} from './steps.ts'
import { toolLabel } from './tools.ts'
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

const lines = async (name: string) =>
  (await Bun.file(join(import.meta.dir, '../adapters/fixtures', name)).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
// As hostd logs them: one second apart.
const logged = (es: AdapterEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: (i + 1) * 1000 }) as SessionEvent)
const claude = (ms: unknown[]) => {
  const cost = { total: 0 }
  return logged(ms.flatMap((m) => mapClaudeMessage(m as never, cost)))
}
const codex = (ms: { method: string; params: unknown; id?: number }[]) => {
  const started = new Set<string>()
  return logged(ms.filter((m) => m.id === undefined).flatMap((m) => mapCodexNotification(m.method, m.params, started)))
}
const opencode = async (name: string) => {
  const evs = await lines(`opencode-v2-${name}.jsonl`)
  const st = newState(evs.find((e) => e.type === 'session.execution.started')!.data.sessionID)
  return logged(evs.flatMap((e) => mapOpencodeEvent(e, st)))
}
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
  expect(steps(claude(await lines('claude-turn.jsonl'))).map(row)).toEqual([
    ['shell', 'Bash', 'touch a.txt', false, '', '', 1000],
    ['think', 'Thought', 'hm', false, '', '', null],
  ])
})

test("recorded codex turn: commands (one failing) and an added file's lines", async () => {
  expect(steps(codex(await lines('codex-turn.jsonl'))).map(row)).toEqual([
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
    ...steps(claude(await lines('claude-turn.jsonl'))),
    ...steps(codex(await lines('codex-turn.jsonl'))),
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
    claude([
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
  )
  expect(s.map(row)).toEqual([
    ['edit', 'Update', 'a.ts:4', false, '', '+2 -1', 1000], // the line of its first change
    ['edit', 'Write', 'b.ts', false, '', '+3 -0', 1000],
    ['edit', 'Update', 'c.ts', false, '', '+2 -3', 1000],
    ['edit', 'Update', 'd.ts:1', false, '', '+450 -1', 1000],
    ['shell', 'Confirm drafts', 'gh pr view 1151 --json isDraft', false, '', '', 1000],
    ['skill', 'pr-body', 'draft', false, '', '', 1000],
    ['mcp', 'github - get_pr (MCP)', 'n: 1', false, '', '', 1000],
    ['search', 'Grep', 'logger', false, '', '', 1000],
    ['agent', 'Check handlers', 'Check handlers', false, '', '', null], // running: no result yet
  ])
})

test("opencode edit, write and apply_patch; a codex update's unified diff; codex reasoning", () => {
  const st = newState('s')
  const ev = (type: string, data: object) => ({ type, data: { sessionID: 's', ...data } })
  const tool = (id: string, name: string, input: object) => [
    ev('session.tool.input.started', { id, name }),
    ev('session.tool.called', { id, input }),
    ev('session.tool.success', { id, content: [] }),
  ]
  const patch = '*** Begin Patch\n*** Update File: src/x.ts\n@@\n-old\n+new\n+more\n context\n*** End Patch'
  const oc = logged(
    [
      ...tool('1', 'edit', { filePath: '/p/a.ts', oldString: 'a\nb', newString: 'a\nc\nd' }),
      ...tool('2', 'write', { filePath: '/p/n.ts', content: 'x\ny' }),
      ...tool('3', 'apply_patch', { patchText: patch }),
    ].flatMap((e) => mapOpencodeEvent(e, st)),
  )
  expect(steps(oc).map((s) => [s.kind, s.preview, `+${s.change?.add} -${s.change?.del}`])).toEqual([
    ['edit', '/p/a.ts', '+2 -1'],
    ['edit', '/p/n.ts:1', '+2 -0'],
    ['edit', 'src/x.ts', '+2 -1'],
  ])
  const item = (item: object) => ({ method: 'item/completed', params: { item } })
  const cx = codex([
    item({ type: 'reasoning', id: 'r', summary: ['**Planning** the change', 'then more'], content: [] }),
    item({
      type: 'fileChange',
      id: 'f',
      status: 'completed',
      changes: [
        { path: '/p/u.ts', kind: { type: 'update' }, diff: '--- a/u.ts\n+++ b/u.ts\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n' },
      ],
    }),
  ])
  expect(steps(cx).map(row)).toEqual([
    ['think', 'Thought', '**Planning** the change', false, '', '', null],
    ['edit', 'Update', '/p/u.ts:2', false, '', '+1 -1', 1000],
  ])
})

test('codex: several files added, deleted and updated count together, every path named; a cut diff keeps its whole totals', () => {
  const item = (changes: object[]) => ({
    method: 'item/completed',
    params: { item: { type: 'fileChange', id: 'f', status: 'completed', changes } },
  })
  const [multi] = steps(
    codex([
      item([
        { path: '/p/a.ts', kind: { type: 'add' }, diff: 'x\ny\n' },
        { path: '/p/b.ts', kind: { type: 'delete' }, diff: 'z\n' },
        { path: '/p/c.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-a\n+b\n' },
      ]),
    ]),
  )
  expect([multi!.preview, multi!.change?.add, multi!.change?.del]).toEqual(['/p/a.ts:1, /p/b.ts:1, /p/c.ts:1', 3, 2])
  // 1000 added lines: the adapter sends the first DIFF_LINES
  const [s] = steps(
    codex([
      item([
        {
          path: '/p/big.ts',
          kind: { type: 'add' },
          diff: Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\n'),
        },
      ]),
    ]),
  )
  expect([s!.change?.add, s!.change?.del, s!.change?.capped]).toEqual([1000, 0, true])
})

test('titles, previews and error lines are one line: \\r ends a line, control characters become spaces', () => {
  const s = stepOf(
    { name: 'Bash', input: { command: 'echo\ta\rrm -rf /', description: '\r\nRun\x1b[31m tests\r\nsecond' } },
    { output: 'Exit code 2\r\x1b[0mmore', isError: true },
  )
  expect([s.title, s.preview, s.error]).toEqual(['Run [31m tests', 'echo a', 'Exit code 2'])
})

test('codex: an added or deleted file is its content whatever it holds (an @@ line too); empty, it has no lines', () => {
  const item = (changes: object[]) => ({
    method: 'item/completed',
    params: { item: { type: 'fileChange', id: 'f', status: 'completed', changes } },
  })
  const count = (changes: object[]) => {
    const [s] = steps(codex([item(changes)]))
    return `+${s!.change?.add} -${s!.change?.del}`
  }
  expect(count([{ path: '/p/n.md', kind: { type: 'add' }, diff: '# notes\n@@ -1 +1 @@\n-a\n+b\nend\n' }])).toBe('+5 -0')
  expect(count([{ path: '/p/o.md', kind: { type: 'delete' }, diff: '@@ -1 +1 @@\nx\n' }])).toBe('+0 -2')
  expect(count([{ path: '/p/e.ts', kind: { type: 'add' }, diff: '' }])).toBe('+0 -0')
})

test("a command's end, exit code, live lines; the working line's step is the latest call or ! shell still running", () => {
  expect([runEnd(3240, true), runEnd(41_000, false, 1), runEnd(2000, false, null), runEnd(500, false)]).toEqual([
    '3.2s',
    '✕ exit 1 · 41.0s',
    '✕ killed · 2.0s',
    '✕ 0.5s',
  ])
  expect([
    exitCode('Exit code 2\nboom'),
    exitCode('Error: Exit code 1'),
    exitCode('process exited with code 127'),
    exitCode('boom'),
  ]).toEqual([2, 1, 127, undefined])
  expect(liveLines('a\nb\nc\n\n', 2)).toEqual(['b', 'c'])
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

test("an Agent call's report its sub-agent's last text already says shows once", () => {
  expect(saidBySub('Ducks swim.\n', 'Ducks swim.')).toBe(true)
  expect(saidBySub('Ducks swim.', 'Geese fly.')).toBe(false)
  expect(saidBySub(undefined, 'Ducks swim.')).toBe(false)
  expect(saidBySub('', '')).toBe(false) // no report: nothing to hide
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

// A failed command's row: a reason that only restates its end mark's exit code goes; a reason of its own stays.
test('a failure reason that repeats the exit code of its end mark hides; another stays', () => {
  expect(failReason('Exit code 128', 128)).toBeUndefined()
  expect(failReason('3 tests failed', 1)).toBe('3 tests failed')
  expect(failReason('Exit code 2', 1)).toBe('Exit code 2') // another code: not a repeat
  expect(failReason('Exit code 1: database connection refused', 1)).toBe('Exit code 1: database connection refused')
  expect(failReason('exited with code 1.', 1)).toBeUndefined()
  expect(failReason('Exit code 1', undefined)).toBe('Exit code 1') // no end mark: the reason is all there is
})

// A step without its result: running (runs true) a live title, asking or cut (false) a neutral one, not known
// (undefined: a subagent's latest step) the done one. The working line and a subagent's line read the same.
test("a step's title by whether it runs, asks or was cut, or is not known; in both languages", () => {
  const ok = { output: 'ok', isError: false }
  const label = (name: string) => () => toolLabel(name)
  const key = (k: MsgKey) => () => t(k)
  // a call; its title running, asking or cut, not known, done
  const calls: [string, object, ...(() => string)[]][] = [
    [
      'mcp__duckdock__feed_post',
      { text: 'hi' },
      key('act.postLive'),
      label('mcp__duckdock__feed_post'),
      key('act.post'),
      key('act.post'),
    ],
    [
      'mcp__duckdock__ticket_get',
      { key: 'DD-1' },
      key('act.readLive'),
      label('mcp__duckdock__ticket_get'),
      key('act.read'),
      key('act.read'),
    ],
    ['Read', { file_path: 'a.ts' }, key('step.readLive'), label('Read'), key('step.read'), key('step.read')],
    [
      'Edit',
      { file_path: 'a.ts', old_string: 'a', new_string: 'b' },
      key('step.editLive'),
      key('step.edit'),
      label('Edit'),
      key('step.edit'),
    ],
    [
      'write',
      { filePath: 'a.ts', content: 'x' },
      key('step.writeLive'),
      key('step.write'),
      label('write'),
      key('step.write'),
    ],
    ['Bash', { command: 'ls' }, key('step.shellLive'), label('Bash'), label('Bash'), label('Bash')],
    ['Grep', { pattern: 'x' }, key('step.searchLive'), label('Grep'), label('Grep'), label('Grep')],
  ]
  const was = locale()
  try {
    for (const lang of ['en', 'ru'] as const) {
      setLang(lang)
      expect(
        calls.map(([name, input]) => [
          stepOf({ name, input }, undefined, 0, true).title,
          stepOf({ name, input }, undefined, 0, false).title,
          stepOf({ name, input }).title,
          stepOf({ name, input }, ok).title,
        ]),
      ).toEqual(calls.map(([, , ...want]) => want.map((f) => f())))
      // the working line: a call still being written runs; a subagent's latest step is not known
      expect(nowStep([], { name: 'Read', at: 1 })).toEqual({ text: t('step.readLive'), at: 1 })
      const get = { type: 'tool_call', id: 'g', name: 'mcp__duckdock__ticket_get', input: { key: 'DD-1' } }
      expect(
        agentNow(undefined, { session: 's', seq: 1, ts: 1, ...get } as Extract<SessionEvent, { type: 'tool_call' }>),
      ).toBe(`${t('act.read')} DD-1`)
    }
  } finally {
    setLang(was)
  }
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
    expect(read('/Users/vk/.gemini/config/rules/global.md')).toMatchObject({
      title: 'Instruction',
      preview: 'global.md',
    })
    expect(read('/repo/.agent/rules/a.md')).toMatchObject({ title: 'Instruction', preview: 'a.md' })
    expect(read('/repo/_agents/rules/b.md')).toMatchObject({ title: 'Instruction', preview: 'b.md' })
    expect(read('/repo/_agent/rules/c.md')).toMatchObject({ title: 'Instruction', preview: 'c.md' })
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
