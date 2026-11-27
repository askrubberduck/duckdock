import { expect, test } from 'bun:test'

import { createdKeys, createdLine, type Session } from '../protocol.ts'
import {
  answerPlan,
  approvalQuestion,
  askChanges,
  askNetwork,
  askWhat,
  changeOf,
  duckdockAsk,
  diffChange,
  planOf,
  planSteps,
  readLines,
  toolArg,
  toolLabel,
} from './tools.ts'

test('a plan hand-off starts the new chat from the source, then denies it to that chat and stops it; a cut plan is no plan', async () => {
  const calls: [string, any][] = []
  const call = (async (_h: string, m: string, p: any) => (
    calls.push([m, p]),
    m === 'workspace.create' ? { id: 'w2' } : { id: 's2' }
  )) as any
  const s = {
    id: 's1',
    agent: 'claude',
    permission: 'ask',
    model: 'opus',
    workspace: { id: 'w1', projectId: 'p' },
  } as unknown as Session
  await answerPlan(call, 'h', s, 'a', '1. do it', 'toWorkspace', 'use sqlite')
  expect(calls.map(([m]) => m)).toEqual(['workspace.create', 'session.create', 'session.send', 'session.approve'])
  expect(calls[0]![1]).toMatchObject({ from: 'w1', mode: 'worktree' })
  expect(calls[1]![1]).toMatchObject({
    workspace: 'w2',
    permission: 'ask',
    plan: false,
    prompt: 'Implement this plan:\n\n1. do it',
    from: 's1', // linked both ways: no message in the source, its handoff row instead
  })
  expect(calls[2]![1]).toEqual({ session: 's2', text: 'use sqlite' })
  expect(calls[3]![1]).toEqual({
    session: 's1',
    id: 'a',
    decision: 'deny',
    message: 'The plan was handed off to another chat to implement; stop here.',
    to: 's2', // hostd stops the turn, shows no user message and names that chat on the plan
  })
  expect(planOf({ tool: 'ExitPlanMode', input: { plan: 'x' }, hidden: 9 })).toBeUndefined()
})

// The copy on host b runs the plan out of plan mode; the source's deny names it and its host, so hostd takes no chat of
// its own for it.
test('a plan hand-off to another host implements it in the copy there, then denies the source to it', async () => {
  const calls: [string, string, any][] = []
  const call = (async (h: string, m: string, p: any) => (calls.push([h, m, p]), {})) as any
  const s = { id: 's1' } as unknown as Session
  const copy = { id: 's9', plan: true } as unknown as Session
  const r = await answerPlan(
    call,
    'a',
    s,
    'q',
    '1. do it',
    { host: 'b', project: 'p2' as any },
    'use sqlite',
    {},
    (h, p) => (h === 'b' && p === 'p2' ? Promise.resolve(copy) : Promise.reject(new Error('wrong place'))),
  )
  expect(r).toEqual({ host: 'b', s: copy })
  expect(calls).toEqual([
    ['b', 'session.configure', { session: 's9', plan: false }],
    ['b', 'session.send', { session: 's9', text: 'Implement this plan:\n\n1. do it\n\nuse sqlite' }],
    [
      'a',
      'session.approve',
      {
        session: 's1',
        id: 'q',
        decision: 'deny',
        message: 'The plan was handed off to another chat to implement; stop here.',
        to: 's9',
        host: 'b',
      },
    ],
  ])
})

test("a plan answer's text is the user's message: approve sends it after, deny carries it (hostd shows it on the plan)", async () => {
  const calls: [string, any][] = []
  const call = (async (_h: string, m: string, p: any) => (calls.push([m, p]), {})) as any
  const s = { id: 's1' } as unknown as Session
  await answerPlan(call, 'h', s, 'a', 'plan', 'approve', 'use sqlite')
  await answerPlan(call, 'h', s, 'b', 'plan', 'deny', 'no, postgres')
  expect(calls).toEqual([
    ['session.approve', { session: 's1', id: 'a', decision: 'allow' }],
    ['session.send', { session: 's1', text: 'use sqlite' }],
    ['session.approve', { session: 's1', id: 'b', decision: 'deny', message: 'no, postgres' }],
  ])
})

test("a plan comment's images go up first, then the deny, then a message with them", async () => {
  const calls: [string, any][] = []
  const call = (async (_h: string, m: string, p: any) => (
    calls.push([m, p]),
    m === 'blob.write' ? { token: 't' } : {}
  )) as any
  const s = { id: 's1' } as unknown as Session
  await answerPlan(call, 'h', s, 'a', 'plan', 'deny', 'see this', { images: [{ mime: 'image/png', data: 'AAAA' }] })
  expect(calls.map(([m]) => m)).toEqual(['blob.write', 'session.approve', 'session.send'])
  expect(calls[1]![1]).toMatchObject({ decision: 'deny', message: 'see this' })
  expect(calls[2]![1]).toMatchObject({ session: 's1', images: [{ mime: 'image/png', token: 't', at: 0, size: 3 }] })
})

const show = (ls: { k: string; n: number; s: string }[]) => ls.map((l) => `${l.n || ''}${l.k}${l.s}`)

test('an MCP tool reads as server - tool (MCP) with its arguments', () => {
  expect(toolLabel('mcp__github__get_pull_request')).toBe('github - get_pull_request (MCP)')
  expect(toolLabel('Bash')).toBe('Bash')
  expect(toolArg('mcp__gh__x', { repo: 'd', n: 1 })).toBe('repo: "d", n: 1')
  expect(toolArg('Bash', { command: 'ls' })).toBe('ls')
})

test("duckdock's dispatcher asks its own question, under each agent's name for the tool", () => {
  for (const n of ['mcp__duckdock__session_start', 'duckdock.session_start', 'duckdock_session_start'])
    expect(duckdockAsk(n)).toBe('ap.sessionStart')
  expect(duckdockAsk('mcp__duckdock__factory_enqueue')).toBe('ap.factoryEnqueue')
  expect(duckdockAsk('mcp__duckdock__session_read')).toBeUndefined() // a read: never asked
})

test("a ticket_create's result: the keys the clients read back are the lines mcp.ts writes (DD-171)", () => {
  const out = [createdLine({ ref: 'a b', key: 'DD-170', url: 'https://x/DD-170' }), 'Stopped there: no'].join('\n')
  expect([...createdKeys(out)]).toEqual([['a b', 'DD-170']])
})

test('an Edit diffs old_string against new_string by line, numbered from a cat -n result', () => {
  const ch = changeOf(
    'Edit',
    { file_path: 'a.ts', old_string: 'a\n\nb', new_string: 'a\nx\n\nc' },
    '    10\ta\n    11\tx',
  )!
  expect([ch.path, ch.add, ch.del]).toEqual(['a.ts', 2, 1])
  expect(show(ch.lines)).toEqual(['10 a', '11+x', '12 ', '12-b', '13+c'])
  expect(show(changeOf('Edit', { old_string: 'a\nb', new_string: 'a\nc' })!.lines)).toEqual([' a', '-b', '+c'])
})

test("MultiEdit, Write and codex's unified diff; other tools have no change", () => {
  expect(
    changeOf('MultiEdit', {
      edits: [
        { old_string: 'a', new_string: 'b' },
        { old_string: 'c', new_string: '' },
      ],
    })!
      .lines.map((l) => l.k)
      .join(''),
  ).toBe('-+-+')
  expect(show(changeOf('Write', { file_path: 'w', content: 'x\ny\n' })!.lines)).toEqual(['1 x', '2 y'])
  const cx = changeOf(
    'Edit',
    { changes: [{ path: 'p.ts', kind: 'update' }] },
    '--- a/p.ts\n+++ b/p.ts\n@@ -4,2 +4,2 @@\n k\n-o\n+n',
  )!
  expect([cx.path, show(cx.lines)]).toEqual(['p.ts', ['4 k', '5-o', '5+n']])
  expect(changeOf('Bash', { command: 'ls' })).toBeNull()
})

test("a result's diff numbers the lines, its files' paths joined; a cut one keeps the whole totals", () => {
  const hunks = [{ oldStart: 7, newStart: 8, lines: [' k', '-o', '+n', '\\ No newline at end of file'] }]
  const ch = diffChange([{ path: 'a', hunks }])
  expect([ch.path, ch.write, ch.add, ch.del, show(ch.lines)]).toEqual(['a', false, 1, 1, ['8 k', '8-o', '9+n']])
  expect(diffChange([{ path: 'a', write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+x'] }] }]).write).toBe(
    true,
  )
  expect(
    diffChange([
      { path: 'a', hunks },
      { path: 'b', hunks: [{ oldStart: 0, newStart: 0, lines: ['-p', '+q'] }] },
    ]).path,
  ).toBe('a, b')
  const capped = diffChange([{ path: 'a', hunks }], { add: 90, del: 70 })
  expect([capped.capped, capped.add, capped.del]).toEqual([true, 90, 70])
  expect(diffChange([{ path: 'a', hunks: [] }], { add: 500, del: 0 })).toMatchObject({
    capped: true,
    add: 500,
    lines: [],
  })
})

test("a removed '-- x' line is a line, not a header; the next file's headers are not lines", () => {
  const d =
    '--- a/p.sql\n+++ b/p.sql\n@@ -1,2 +1,1 @@\n--- comment\n k\n\\ No newline at end of file\n--- a/q\n+++ b/q\n@@ -3 +3 @@\n-o\n+n'
  expect(show(changeOf('Edit', { changes: [{ path: 'p.sql' }] }, d)!.lines)).toEqual([
    '1--- comment',
    '1 k',
    '3-o',
    '3+n',
  ])
})

test('a long edit diffs only its changed middle', () => {
  const a = Array.from({ length: 1200 }, (_, i) => `l${i}`)
  const b = a.map((l, i) => (i === 600 ? 'changed' : l))
  const ch = changeOf('Edit', { old_string: a.join('\n'), new_string: b.join('\n') })!
  expect([ch.add, ch.del, ch.lines.length]).toEqual([1, 1, 8])
})

test('Read counts numbered lines', () => {
  expect(readLines('     1→a\n     2→b\n<system-reminder>x</system-reminder>')).toBe(2)
  expect(readLines('plain\ntext\n')).toBe(2)
  expect(readLines('')).toBe(0)
})

test("a plan's steps are its top-level numbered items, else its top-level bullets", () => {
  expect(planSteps('## Plan\n\n1. a\n   - detail\n2) b\n10. c')).toBe(3)
  expect(planSteps('- a\n  - nested\n* b')).toBe(2)
  expect(planSteps('Just do it.')).toBe(0)
})

test('codex approval extras: a rename shows both paths, a network ask its URL', () => {
  const cs = askChanges('Edit', {
    changes: [{ path: 'a.ts', kind: { type: 'update', move_path: 'b.ts' }, diff: '@@ -1 +1 @@\n-x\n+y' }],
  })
  expect(cs.map((c) => c.path)).toEqual(['a.ts → b.ts'])
  expect(askNetwork({ command: 'curl x', network: { host: 'example.com', protocol: 'https' } })).toBe(
    'https://example.com',
  )
  expect(askNetwork({ command: 'ls' })).toBeUndefined()
})

test('antigravity run_command approval asks the bash question and displays CommandLine', () => {
  expect(approvalQuestion({ tool: 'run_command', input: { CommandLine: 'ls -la' } })).toBe(
    approvalQuestion({ tool: 'Bash', input: { command: 'ls -la' } }),
  )
  expect(askWhat({ CommandLine: 'ls -la', WaitMsBeforeAsync: 5000 })).toBe('ls -la')
})
