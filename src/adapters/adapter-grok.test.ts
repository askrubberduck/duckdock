// The grok adapter on its fake CLI (fixtures/fake-grok.ts): what is grok's own beside conformance.test.ts's cases.
import { afterEach, expect, spyOn, test } from 'bun:test'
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

// Catches: plan mode that blocks its own plan file (no plan ever comes) or lets another file be edited.
for (const [text, verdict] of [
  ['plan', 'allow-once'],
  ['plan-edit', 'reject-once'],
])
  test(`plan mode, ${text}: ${verdict}`, async () => {
    const c = await chat({ plan: true })
    try {
      void c.a.send(text!)
      expect((await c.answer('write')).result.outcome.optionId).toBe(verdict)
      const ask = await c.find('approval_request')
      expect(ask).toMatchObject({ tool: 'ExitPlanMode', input: { plan: '# Plan' } })
      c.a.approve(ask.id, 'deny', 'add tests')
      expect((await c.answer('exit')).result).toEqual({ outcome: 'cancelled', feedback: 'add tests' })
      expect(c.got.some((e) => e.type === 'plan' && !e.on)).toBe(false) // refused: still planning
    } finally {
      await c.stop()
    }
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

// Catches: a tool of the human's own MCP server taken for duckdock's, so it runs unasked.
test("only our servers' tools are named mcp__", () => {
  const call = (name: string) => ({ toolCallId: 'x', _meta: { 'x.ai/tool': { name } } })
  expect(grokTool(call('duckdock__feed_read'), newAcpState(['duckdock']))).toBe('mcp__duckdock__feed_read')
  expect(grokTool(call('rea__xrefs'), newAcpState(['duckdock']))).toBe('rea__xrefs')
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
