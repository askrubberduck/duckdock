import { expect, test } from 'bun:test'

import { createdKeys, createdLine, type AgentEvent, type Session, type SessionEvent } from '../protocol.ts'
import {
  answerPlan,
  askChanges,
  askNetwork,
  changeOf,
  duckdockAsk,
  lineCall,
  planOf,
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
  expect(calls[0]![1]).toEqual({ project: 'p', mode: 'worktree' }) // the project menu's: none of the source's tree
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
    ['b', 'session.send', { session: 's9', text: 'Implement this plan:\n\n1. do it\n\nuse sqlite', planFrom: 's1' }],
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

test("a plan answer's text is the user's message: approve and deny carry it (hostd steers it in, or shows it on the plan)", async () => {
  const calls: [string, any][] = []
  const call = (async (_h: string, m: string, p: any) => (calls.push([m, p]), {})) as any
  const s = { id: 's1' } as unknown as Session
  await answerPlan(call, 'h', s, 'a', 'plan', 'approve', 'use sqlite')
  await answerPlan(call, 'h', s, 'b', 'plan', 'deny', 'no, postgres')
  expect(calls).toEqual([
    ['session.approve', { session: 's1', id: 'a', decision: 'allow', message: 'use sqlite' }],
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

// The builder's open factory_ask (the chat's line card): hostd refuses a second ask while one is open.
test('lineCall: the latest ask that succeeded; one still running only when none did; a refused one never', () => {
  const evs = (...es: AgentEvent[]) =>
    es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
  const ask = (id: string): AgentEvent => ({
    type: 'tool_call',
    id,
    name: 'mcp__duckdock__factory_ask',
    input: { to: 'human', question: id },
  })
  const ok = (id: string, isError = false): AgentEvent => ({ type: 'tool_result', id, output: '{}', isError })
  expect(
    [
      evs(ask('a1'), ok('a1'), ask('a2')),
      evs(ask('a1'), ok('a1'), ask('a2'), ok('a2', true)),
      evs(ask('a1'), ok('a1'), ask('a2'), ok('a2')),
      evs(ask('a1')),
      evs(ask('a1'), ok('a1', true)),
    ].map((es) => lineCall(es)?.id),
  ).toEqual(['a1', 'a1', 'a2', 'a1', undefined])
})
