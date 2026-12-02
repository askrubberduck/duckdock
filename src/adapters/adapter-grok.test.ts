// The grok adapter on its fake CLI (fixtures/fake-grok.ts): what is grok's own beside conformance.test.ts's cases.
import { afterEach, expect, spyOn, test } from 'bun:test'
import { mkdir, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { cleanup, temp } from '../hostd/hostd-harness.ts'
import type { AdapterEvent, AdapterStart } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { newAcpState } from './acp.ts'
import { grok, grokTool, listModels } from './grok.ts'

afterEach(cleanup)

const fake = () => {
  const spawn = Bun.spawn
  return spyOn(Bun, 'spawn').mockImplementation(((argv: string[], o: any) =>
    spawn([process.execPath, join(import.meta.dir, 'fixtures/fake-grok.ts'), ...argv.slice(1)], o)) as any)
}

async function chat(o: Partial<AdapterStart> = {}) {
  const file = join(await temp(), 'log'),
    spy = fake(),
    got: AdapterEvent[] = []
  const a = await grok({
    cwd: tmpdir(),
    permission: 'ask',
    beforeTool: async () => {},
    emit: (e) => got.push(e),
    ...o,
    env: { ...o.env, FAKE_GROK_LOG: file },
  })
  const log = async (): Promise<any[]> =>
    (await Bun.file(file).exists())
      ? (await Bun.file(file).text())
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : [] // the fake has not started
  const answer = (id: string) => until(async () => (await log()).find((m) => m.answer === id))
  const find = <T extends AdapterEvent['type']>(type: T) =>
    until(() => got.find((e): e is Extract<AdapterEvent, { type: T }> => e.type === type))
  const stop = async () => (await a.stop(), spy.mockRestore())
  return { a, got, log, answer, find, stop }
}

// Catches: the tool names, diffs, output or tokens of a real turn read wrongly.
test('a recorded turn: its tools, edits and usage', async () => {
  const c = await chat()
  try {
    void c.a.send('turn')
    const done = await c.find('turn_complete')
    expect(c.got.filter((e) => e.type === 'error')).toEqual([])
    expect(c.got.flatMap((e) => (e.type === 'tool_call' ? [[e.name, e.kind]] : []))).toEqual([
      ['read_file', 'read'],
      ['write', 'edit'],
      ['Edit', 'edit'],
      ['Bash', 'shell'],
    ])
    const results = c.got.filter((e) => e.type === 'tool_result')
    expect(JSON.stringify(results)).toContain('/tmp/proj/b.txt')
    expect(results.at(-1)).toMatchObject({ output: ' M a.txt\n?? b.txt', isError: false })
    expect(c.got.flatMap((e) => (e.type === 'output' ? [e.chunk] : []))).toEqual([' M a.txt\n?? b.txt']) // no call title in it
    expect(done.usage).toEqual([
      { model: 'grok-4.7', tokens: { in: 112517 - 86272, out: 509, cacheRead: 86272, cacheWrite: 0 } },
    ])
    expect(await c.find('context')).toEqual({ type: 'context', used: 28647, window: 256000 })
  } finally {
    await c.stop()
  }
})

// Catches: the human's env or Claude settings turning grok's auto mode on, so it runs tools unasked.
test('auto mode stays off, whatever the chat env says', async () => {
  const c = await chat({ env: { GROK_AUTO_PERMISSION_MODE: 'true' } })
  try {
    void c.a.send('hi')
    await c.find('turn_complete')
    expect((await c.log())[0].env).toBe('false')
  } finally {
    await c.stop()
  }
})

const home = async () => {
  const dir = await realpath(await temp())
  await mkdir(join(dir, 'sessions/proj/g-1'), { recursive: true })
  return dir
}

// Catches: plan mode that blocks its own plan file, so no plan ever comes; a refusal that loses the human's words.
test('plan mode: its plan file is written, a refusal carries the words', async () => {
  const c = await chat({ plan: true, env: { GROK_HOME: await home() } })
  try {
    void c.a.send('plan')
    expect((await c.answer('write')).result.outcome.optionId).toBe('allow-once')
    const ask = await c.find('approval_request')
    expect(ask).toMatchObject({ tool: 'ExitPlanMode', input: { plan: '# Plan' } })
    c.a.approve(ask.id, 'deny', 'add tests')
    expect((await c.answer('exit')).result).toEqual({ outcome: 'cancelled', feedback: 'add tests' })
    expect(c.got.some((e) => e.type === 'plan' && !e.on)).toBe(false) // refused: still planning
  } finally {
    await c.stop()
  }
})

// Catches: another file edited in plan mode under the plan file's name or beside it, unasked (the review's cases).
test('plan mode refuses every edit but its own plan file', async () => {
  const dir = await home(),
    plan = join(dir, 'sessions/proj/g-1/plan.md')
  await mkdir(join(dir, 'out/g-1'), { recursive: true })
  await symlink(join(dir, 'out'), join(dir, 'sessions/linked'))
  const own = { locations: [{ path: plan }], rawInput: { file_path: plan } }
  const at = (p: string) => ({ locations: [{ path: p }], rawInput: { file_path: p } })
  const cases = {
    repo: at('/repo/sessions/x/g-1/plan.md'),
    input: { ...own, rawInput: { file_path: '/repo/a.ts' } },
    location: { ...own, locations: [{ path: '/repo/a.ts' }] },
    diff: { ...own, content: [{ type: 'diff', path: '/repo/a.ts', oldText: '', newText: 'x' }] },
    noPath: { ...own, content: [{ type: 'diff', oldText: '', newText: 'x' }] },
    noInput: { locations: [{ path: plan }] },
    relative: at('../sessions/proj/g-1/plan.md'),
    dots: at(join(dir, 'sessions/proj/g-1') + '/../g-1/plan.md'),
    linked: at(join(dir, 'sessions/linked/g-1/plan.md')),
    other: at(join(dir, 'sessions/proj/g-2/plan.md')),
    delete: { ...own, kind: 'delete' },
    move: { ...own, kind: 'move' },
  }
  const c = await chat({ plan: true, env: { GROK_HOME: dir } })
  try {
    void c.a.send(`edits ${JSON.stringify(cases)}`)
    for (const k of Object.keys(cases))
      expect([k, (await c.answer(k)).result.outcome.optionId]).toEqual([k, 'reject-once'])
  } finally {
    await c.stop()
  }
})

// Catches: an empty plan, which hostd takes for a plain tool call, approved by a permission rule.
test('an empty plan is not offered', async () => {
  const c = await chat({ plan: true, env: { GROK_HOME: await home() } })
  try {
    void c.a.send('plan-empty')
    expect((await c.answer('exit')).result.outcome).toBe('cancelled')
    expect(c.got.some((e) => e.type === 'approval_request')).toBe(false)
  } finally {
    await c.stop()
  }
})

// Catches: a request grok waits on forever: one not of its shape, or the first of two by one tool call.
test('every request gets its answer', async () => {
  const c = await chat()
  try {
    void c.a.send('malformed')
    expect((await c.answer('m')).error.code).toBe(-32603)
    await c.find('turn_complete')
    void c.a.send('twice')
    const qs = await until(() => {
      const x = c.got.filter((e) => e.type === 'question')
      return x.length === 2 ? x : null
    })
    for (const q of qs) c.a.answer!(q.id, [['A']])
    expect((await c.answer('q1')).result.answers).toEqual({ a: ['A'] })
    expect((await c.answer('q2')).result.answers).toEqual({ b: ['A'] })
  } finally {
    await c.stop()
  }
})

// Catches: a stop's session/close before an open question's answer.
test('a stop answers an open question, then closes', async () => {
  const c = await chat()
  void c.a.send('question')
  await c.find('question')
  await c.stop()
  const l = (await c.log()).map((m) => m.answer ?? m.method)
  expect(l.indexOf('q')).toBeGreaterThan(0)
  expect(l.indexOf('q')).toBeLessThan(l.indexOf('session/close'))
})

// Catches: a read-only chat whose plan gets approved, so it starts to write.
test('a read-only chat leaves plan mode by no approval', async () => {
  const c = await chat({ readOnly: true, permission: 'bypass' })
  try {
    void c.a.send('plan')
    expect((await c.answer('exit')).result).toEqual({ outcome: 'cancelled' })
    expect(c.got.some((e) => e.type === 'approval_request')).toBe(false)
  } finally {
    await c.stop()
  }
})

// Catches: answers in a shape grok drops, so the turn hangs or the typed answer is lost.
test('a question: labels and a typed answer', async () => {
  const c = await chat()
  try {
    void c.a.send('question')
    const q = await c.find('question')
    expect(q.questions).toEqual([
      { text: 'Which?', options: [{ label: 'A', description: 'first' }, { label: 'B' }], multi: true, custom: true },
    ] as any)
    c.a.answer!(q.id, [['A', 'mine']])
    expect((await c.answer('q')).result).toEqual({
      outcome: 'accepted',
      answers: { 'Which?': ['A', 'Other'] },
      annotations: { 'Which?': { notes: 'mine' } },
    })
  } finally {
    await c.stop()
  }
})

// Catches: an open question left on screen, and grok left waiting, after an interrupt.
test('an interrupt closes an open question', async () => {
  const c = await chat()
  try {
    void c.a.send('question')
    const q = await c.find('question')
    await c.a.interrupt()
    expect((await c.answer('q')).result).toEqual({ outcome: 'cancelled' })
    expect(c.got).toContainEqual({ type: 'ask_closed', id: q.id })
  } finally {
    await c.stop()
  }
})

// Catches: a tool of the human's own MCP server, or a title, taken for duckdock's read, so it runs unasked.
test("only our servers' tools are named mcp__", () => {
  const st = newAcpState(['duckdock'])
  const named = (name: string, namespace?: string) =>
    grokTool({ toolCallId: 'x', _meta: { 'x.ai/tool': { name, namespace } } }, st)
  expect(named('duckdock__feed_read')).toBe('mcp__duckdock__feed_read')
  for (const n of [
    named('rea__xrefs'),
    named('mcp__duckdock__feed_read'),
    named('duckdock__feed_read', 'grok_build'),
    named('constructor'),
    grokTool({ toolCallId: 'x', title: 'duckdock__feed_read' }, st),
  ])
    expect(n.startsWith('mcp__')).toBe(false)
})

test('models come from initialize, with their efforts', async () => {
  const spy = fake()
  try {
    expect((await listModels({ cwd: tmpdir() })).models).toEqual([
      { id: 'grok-4.7', name: 'Grok 4.7', efforts: ['low', 'high'], defaultEffort: 'high', isDefault: true },
    ])
  } finally {
    spy.mockRestore()
  }
})
