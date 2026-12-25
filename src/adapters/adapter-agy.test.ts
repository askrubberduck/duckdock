// The antigravity (agy) adapter: ACP updates as duckdock's events, its plan mode, asks, limits and usage.
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { stepOf } from '../client/steps.ts'
import { cleanup, temp } from '../hostd/hostd-harness.ts'
import type { AdapterEvent, AdapterStart, SessionEvent } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { flushAcp, newAcpState } from './acp.ts'
import {
  antigravity,
  listModels as listAgyModels,
  agyUsage,
  listUsage as listAgyUsage,
  mapAgyUpdate,
} from './antigravity.ts'
import { lines, recordedEdits } from './recorded-edits.ts'

afterEach(cleanup)

// fake-agy.ts in agy's place; log: each message duckdock sent it.
async function withAgy<T>(f: (sent: () => Promise<any[]>) => Promise<T>) {
  const dir = await temp()
  const log = join(dir, 'log'),
    spawn = Bun.spawn
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], o: any) =>
    spawn([process.execPath, join(import.meta.dir, 'fixtures/fake-agy.ts'), ...argv.slice(1)], {
      ...o,
      env: { ...o.env, FAKE_AGY_LOG: log },
    })) as any)
  const sent = async () =>
    (await Bun.file(log).exists())
      ? (await Bun.file(log).text())
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : []
  try {
    return await f(sent)
  } finally {
    fake.mockRestore()
  }
}

const agyChat = (o: Partial<AdapterStart>) => {
  const got: AdapterEvent[] = []
  let ended = Promise.withResolvers<void>()
  const start = antigravity({
    cwd: tmpdir(),
    permission: 'bypass',
    emit: (e) => (got.push(e), e.type === 'turn_complete' && ended.resolve()),
    beforeTool: async () => {},
    ...o,
  })
  const turn = async (
    a: Awaited<typeof start>,
    text: string,
    images?: Parameters<Awaited<typeof start>['send']>[1],
    exitPlan?: true,
  ) => {
    ended = Promise.withResolvers()
    got.length = 0
    await a.send(text, images, exitPlan)
    await ended.promise
    return got.filter((e) => e.type !== 'delta') // the chunks as they come: their own test
  }
  return { start, got, turn }
}

const rows = (es: AdapterEvent[]) => {
  const calls = es.filter((e) => e.type === 'tool_call') as Extract<SessionEvent, { type: 'tool_call' }>[]
  return calls.map((c) => {
    const r = es.find((e) => e.type === 'tool_result' && e.id === c.id) as
      | Extract<SessionEvent, { type: 'tool_result' }>
      | undefined
    const s = stepOf(c, r)
    return [s.kind, s.title, s.preview, s.change ? `+${s.change.add} -${s.change.del}` : '']
  })
}

const edit = { oldStart: 1, newStart: 1, lines: [' one', ' two', '-three', '+THREE', ' four', ' five'] }

test('antigravity ACP updates -> events: streamed text whole, an MCP call under its claude name, title, context, todos', async () => {
  const st = newAcpState(['duckdock'])
  const all = (await lines('antigravity-mcp.jsonl'))
    .filter((m) => m.method === 'session/update')
    .flatMap((m) => mapAgyUpdate(m.params, st))
  const es = [...all.filter((e) => e.type !== 'delta'), ...flushAcp(st)]
  // each chunk as it came too: the last block's deltas make the answer's whole text
  const last = all.findLast((e) => e.type === 'delta' && e.kind === 'text'),
    text = es.findLast((e) => e.type === 'assistant_text')
  const deltas = all.filter((e) => e.type === 'delta' && last?.type === 'delta' && e.id === last.id)
  expect(
    deltas
      .map((e) => (e.type === 'delta' ? e.chunk : ''))
      .join('')
      .trimEnd(),
  ).toBe(text?.type === 'assistant_text' ? text.text : '')
  expect(es).toEqual([
    { type: 'context', used: 0, window: 1048576 },
    { type: 'title', title: 'Duckduck MCP Secret Word Tool' },
    { type: 'context', used: 9680, window: 1048576 },
    {
      type: 'tool_call',
      id: 'call_14071422484199307788',
      name: 'mcp__duckdock__secret_word',
      input: { toolSummary: 'Fetch secret word', why: 'test' },
      kind: 'mcp',
    },
    { type: 'tool_result', id: 'call_14071422484199307788', output: '', isError: false },
    { type: 'context', used: 9809, window: 1048576 },
    {
      type: 'assistant_text',
      text: 'The secret word returned by the `duckdock` MCP server is **`pelican-42`**. QUACK',
    },
  ])
  const up = (update: object) => mapAgyUpdate({ sessionId: 's', update }, st).filter((e) => e.type !== 'delta')
  expect(
    mapAgyUpdate(
      { sessionId: 's', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } } },
      st,
    ),
  ).toEqual([{ type: 'delta', kind: 'thinking', id: '1:h', chunk: 'hmm' }]) // as it comes, the block's whole at its flush
  expect(
    mapAgyUpdate(
      { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'so' } } },
      st,
    ),
  ).toEqual([
    { type: 'thinking', text: 'hmm' },
    { type: 'delta', kind: 'text', id: '2:t', chunk: 'so' }, // the next block
  ])
  expect(up({ sessionUpdate: 'plan', entries: [{ content: 'a', priority: 'high', status: 'in_progress' }] })).toEqual([
    { type: 'assistant_text', text: 'so' },
    { type: 'todos', items: [{ text: 'a', status: 'active' }] },
  ])
  expect(up({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })).toEqual([{ type: 'plan', on: true }])
  expect(
    up({ sessionUpdate: 'tool_call', toolCallId: 'x', name: 'run_command', status: 'failed', rawInput: {} }),
  ).toMatchObject([
    { type: 'tool_call', kind: 'shell' },
    { type: 'tool_result', id: 'x', isError: true },
  ])
  expect(up({ sessionUpdate: 'available_commands_update', availableCommands: [] })).toEqual([])
  // a block of blanks so far sends nothing; its first word brings what it held
  const chunk = (text: string) =>
    mapAgyUpdate(
      { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
      st,
    )
  expect(chunk('\n')).toEqual([])
  expect(chunk('ok')).toMatchObject([{ type: 'delta', kind: 'text', chunk: '\nok' }])
})

// ACP's tool_call_update: its content replaces the call's content whole.
test("antigravity: a running call's content is its output as it grows; its end is its result", () => {
  const st = newAcpState()
  const up = (status: string, text?: string) =>
    mapAgyUpdate(
      {
        sessionId: 's',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'r',
          name: 'run_command',
          status,
          rawInput: {},
          ...(text !== undefined && { content: [{ type: 'content', content: { type: 'text', text } }] }),
        },
      },
      st,
    )
  expect(up('in_progress', 'a\n')).toMatchObject([
    { type: 'tool_call', id: 'r' },
    { type: 'output', id: 'r', chunk: 'a\n' },
  ])
  expect(up('in_progress')).toEqual([]) // no content: nothing new
  expect(up('in_progress', 'a\nb\n')).toEqual([{ type: 'output', id: 'r', chunk: 'b\n' }])
  expect(up('in_progress', 'c\n')).toEqual([]) // rewritten: hostd only appends, so nothing goes
  expect(up('in_progress', 'c\nd\n')).toEqual([{ type: 'output', id: 'r', chunk: 'd\n' }]) // gains of the rewrite
  expect(up('completed', 'c\nd\n')).toEqual([{ type: 'tool_result', id: 'r', output: 'c\nd\n', isError: false }])
})

test("antigravity MCP names: the longest server that fits is the tool's", () => {
  const name = (servers: string[], n: string) =>
    (
      mapAgyUpdate({ update: { sessionUpdate: 'tool_call', toolCallId: n, name: n } }, newAcpState(servers))[0] as {
        name: string
      }
    ).name
  const both = ['duckdock', 'duckdock_ticket', 'gh_enterprise', 'gh']
  expect(name(both, 'mcp_duckdock_ticket_get')).toBe('mcp__duckdock_ticket__get') // not duckdock's ticket_get, asked unasked
  expect(name(both, 'mcp_gh_enterprise_pr')).toBe('mcp__gh_enterprise__pr')
  expect(name(both, 'mcp_gh_pr')).toBe('mcp__gh__pr')
  expect(name(['duckdock'], 'mcp_duckdock_ticket_get')).toBe('mcp__duckdock__ticket_get')
  expect(name(both, 'mcp_other_x')).toBe('mcp_other_x') // agy's own server: its split is not known
})

test('antigravity: session/new takes the MCP servers and the project prompt; a turn per prompt, with its usage', () =>
  withAgy(async (sent) => {
    const c = agyChat({
      model: 'gemini-3.8-flash-low', // a full id with its level, not in the list: it runs as it is
      instructions: 'Be brief.',
      mcp: { command: 'duckdock', args: ['mcp'], env: { DUCKDOCK_MCP_TOKEN: 't' } },
      servers: { gh: { command: 'duckdock', args: ['mcp', '--relay', 'gh'], env: {} } },
    })
    const a = await c.start
    expect(a.agentSessionId).toBeNull() // lazy init: session/new runs in background
    expect(await c.turn(a, 'hi')).toEqual([
      { type: 'turn_started' },
      { type: 'context', used: 9000, window: 1048576 },
      { type: 'assistant_text', text: 'hi there' },
      {
        type: 'turn_complete',
        model: 'gemini-3.8-flash',
        usage: [{ model: 'gemini-3.8-flash', tokens: { in: 10, out: 2, cacheRead: 5, cacheWrite: 0 } }],
      },
    ])
    expect(a.agentSessionId).toBe('s-1')
    await a.configure!({ model: 'gemini-3.8-flash-low', plan: true }) // the same model: not sent again
    await a.stop()
    expect((await sent()).map((m) => m.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_model',
      'session/prompt',
      'session/set_mode',
      'session/close',
    ])
    expect((await sent())[1].params).toEqual({
      cwd: tmpdir(),
      mcpServers: [
        { name: 'duckdock', command: 'duckdock', args: ['mcp'], env: [{ name: 'DUCKDOCK_MCP_TOKEN', value: 't' }] },
        { name: 'gh', command: 'duckdock', args: ['mcp', '--relay', 'gh'], env: [] },
      ],
      _meta: { antigravity: { systemPrompt: { append: 'Be brief.' } } },
    })
    expect((await sent())[2].params).toEqual({ sessionId: 's-1', modelId: 'gemini-3.8-flash-low' })
    expect((await sent())[4].params).toEqual({ sessionId: 's-1', modeId: 'plan' })
  }))

test('antigravity: images go as ACP image blocks, with text or alone, without error', () =>
  withAgy(async (sent) => {
    const img = { mime: 'image/png' as const, data: 'iVBORw0K', path: '/h/images/s1/ab.png' }
    const c = agyChat({})
    const a = await c.start
    expect((await c.turn(a, 'look', [img])).some((e) => e.type === 'error')).toBe(false)
    expect((await c.turn(a, '', [img])).some((e) => e.type === 'error')).toBe(false)
    await a.stop()
    expect((await sent()).filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt)).toEqual([
      [
        { type: 'text', text: 'look' },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0K' },
      ],
      [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0K' }],
    ])
  }))

test('antigravity: a resume is session/resume in its work mode; an id agy cannot read emits exit with resume', () =>
  withAgy(async (sent) => {
    const a = await agyChat({ resume: 'c-9' }).start
    expect(a.agentSessionId).toBe('c-9')
    await a.configure!({}) // waits for lazy init before stop
    await a.stop()
    expect((await sent()).slice(1, 3)).toEqual([
      { method: 'session/resume', params: { sessionId: 'c-9', cwd: tmpdir(), mcpServers: [] } },
      { method: 'session/set_mode', params: { sessionId: 'c-9', modeId: 'default' } },
    ])
    const exited = Promise.withResolvers<AdapterEvent>()
    const b = await agyChat({
      resume: 'gone',
      emit: (e) => e.type === 'exit' && exited.resolve(e),
    }).start
    await expect(b.send('hi')).rejects.toThrow('Failed to read session gone')
    expect(await exited.promise).toEqual({
      type: 'exit',
      message: 'agy session/resume: Failed to read session gone',
      resume: true,
    })
  }))

test('antigravity: lazy start returns immediately; interrupt during init drops the queued send cleanly', () =>
  withAgy(async (sent) => {
    const prev = process.env.FAKE_AGY_DELAY_INIT_MS
    process.env.FAKE_AGY_DELAY_INIT_MS = '250'
    try {
      const got: AdapterEvent[] = []
      const t0 = Date.now()
      const a = await antigravity({
        cwd: tmpdir(),
        permission: 'bypass',
        model: 'm1',
        emit: (e) => got.push(e),
        beforeTool: async () => {},
      })
      expect(Date.now() - t0).toBeLessThan(200)
      const x = a.send('x')
      await a.interrupt()
      await expect(x).rejects.toThrow('interrupted before agy took the text')
      expect(got).toEqual([{ type: 'turn_complete', model: 'm1' }])
      await a.stop()
      expect((await sent()).some((m) => m.method === 'session/prompt')).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.FAKE_AGY_DELAY_INIT_MS
      else process.env.FAKE_AGY_DELAY_INIT_MS = prev
    }
  }))

test("antigravity: an ask chat's permission requests are its approvals; a bypass chat's are allowed unasked", () =>
  withAgy(async (sent) => {
    const asked: string[] = []
    const c = agyChat({
      permission: 'ask',
      emit: (e) => {
        c.got.push(e)
        if (e.type === 'approval_request') (asked.push(e.tool), a.approve(e.id, asked.length === 1 ? 'allow' : 'never'))
        if (e.type === 'turn_complete') done.resolve()
      },
    })
    const done = Promise.withResolvers<void>()
    const a = await c.start
    await a.send('edit')
    await done.promise
    await a.stop()
    expect(asked).toEqual(['edit_file', 'write_file'])
    expect((await sent()).filter((m) => m.answer).map((m) => m.result.outcome.optionId)).toEqual(['allow', 'deny'])
    const b = agyChat({})
    const by = await b.start
    expect((await b.turn(by, 'edit')).some((e) => e.type === 'approval_request')).toBe(false)
    await by.stop()
    expect((await sent()).filter((m) => m.answer).map((m) => m.result.outcome.optionId)).toEqual([
      'allow',
      'deny',
      'allow',
      'allow',
    ])
  }))

for (const known of [false, true])
  test(`antigravity: an ACP limit uses only a reset for its model when available (${known})`, () =>
    withAgy(async () => {
      const resetAt = known ? Date.now() + 60_000 : null
      const finished = Promise.withResolvers<void>()
      const c = agyChat({
        env: { GEMINI_API_KEY: '', ...(resetAt !== null && { FAKE_AGY_RESET: new Date(resetAt).toISOString() }) },
        emit: (e) => (c.got.push(e), e.type === 'turn_complete' && finished.resolve()),
      })
      const a = await c.start
      await expect(a.send('limit')).rejects.toThrow()
      await finished.promise
      expect(c.got).toContainEqual({
        type: 'usage_limit',
        message: 'antigravity: agy session/prompt: Too many requests',
        resetAt,
      })
      await a.stop()
    }))

test("antigravity: a turn that ends on agy's quota text is a usage limit with its relative reset", () =>
  withAgy(async () => {
    const c = agyChat({})
    const a = await c.start
    const at = Date.now()
    const es = await c.turn(a, 'quota')
    expect(es.some((e) => e.type === 'assistant_text')).toBe(false)
    const limit = es.find((e) => e.type === 'usage_limit')
    expect(limit).toMatchObject({
      message:
        'antigravity: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 18m4s.',
    })
    expect((limit as { resetAt: number }).resetAt - at).toBeWithin(1_084_000, 1_090_000)
    expect(es.at(-1)).toMatchObject({ type: 'turn_complete' })
    await a.stop()
  }))

test("antigravity: a turn that ends on agy's unknown-model text is one exit after the process dies, and a resume works", () =>
  withAgy(async (sent) => {
    let pid = 0,
      alive = false // the process, at its exit event
    const es: AdapterEvent[] = [],
      gone = Promise.withResolvers<void>(),
      exited = Promise.withResolvers<void>()
    const a = await antigravity({
      cwd: tmpdir(),
      permission: 'ask',
      spawned: (p) => ((pid = p), () => gone.resolve()),
      emit: (e) => {
        es.push(e)
        if (e.type !== 'exit') return
        try {
          process.kill(pid, 0)
          alive = true
        } catch {}
        exited.resolve()
      },
      beforeTool: async () => {},
    })
    const first = a.send('stale model'),
      next = a.send('next')
    void Promise.resolve(first).catch(() => {})
    await expect(Promise.resolve(next)).rejects.toThrow()
    await Promise.all([gone.promise, exited.promise])
    await a.stop()
    expect(es.filter((e) => e.type === 'exit')).toEqual([
      {
        type: 'exit',
        message: 'antigravity: failed to construct executor: unknown model key MODEL_PLACEHOLDER_M533: model not found',
      },
    ])
    expect(es.some((e) => e.type === 'assistant_text' || e.type === 'turn_complete')).toBe(false)
    expect((await sent()).filter((m) => m.method === 'session/prompt')).toHaveLength(1)
    const c = agyChat({ resume: 's-1' })
    const b = await c.start
    expect((await c.turn(b, 'hi')).some((e) => e.type === 'assistant_text' && e.text === 'hi there')).toBe(true)
    await b.stop()
    expect(alive).toBe(false)
    expect((await sent()).some((m) => m.method === 'session/resume')).toBe(true)
  }))

test('antigravity: a send while the interrupt waits runs after its turn_complete', () =>
  withAgy(async (sent) => {
    const seq: string[] = [],
      done = Promise.withResolvers<void>()
    let completes = 0
    const a = await antigravity({
      cwd: tmpdir(),
      permission: 'ask',
      emit: (e) => e.type === 'turn_complete' && (seq.push('complete'), ++completes === 2 && done.resolve()),
      beforeTool: async () => void seq.push('before'),
    })
    void a.send('hang')
    await until(async () => (await sent()).some((m) => m.method === 'session/prompt'))
    const int = a.interrupt()
    void a.send('again')
    await int
    await done.promise
    await a.stop()
    expect(seq).toEqual(['before', 'complete', 'before', 'complete'])
  }))

test("antigravity: a queued send's checkpoint waits for the previous turn's end", () =>
  withAgy(async () => {
    const seq: string[] = [],
      done = Promise.withResolvers<void>()
    let completes = 0
    const a = await antigravity({
      cwd: tmpdir(),
      permission: 'ask',
      emit: (e) => e.type === 'turn_complete' && (seq.push('complete'), ++completes === 2 && done.resolve()),
      beforeTool: async () => void seq.push('before'),
    })
    void a.send('a')
    void a.send('b')
    await done.promise
    await a.stop()
    expect(seq).toEqual(['before', 'complete', 'before', 'complete'])
  }))

// An ask open in the chat when the turn is interrupted or agy stopped is answered cancelled; an interrupt closes it in
// the chat at once (a stop's chat drops its asks with the adapter).
for (const how of ['interrupt', 'stop'] as const)
  test(`antigravity: a ${how} answers an open ask cancelled`, () =>
    withAgy(async (sent) => {
      const asked = Promise.withResolvers<string>(),
        closed: string[] = []
      const a = await antigravity({
        cwd: tmpdir(),
        permission: 'ask',
        emit: (e) => (
          e.type === 'approval_request' && asked.resolve(e.id),
          e.type === 'ask_closed' && closed.push(e.id)
        ),
        beforeTool: async () => {},
      })
      void a.send('edit')
      const id = await asked.promise
      await a[how]()
      expect(closed).toEqual(how === 'interrupt' ? [id] : [])
      if (how === 'interrupt') await a.stop()
      const answers = (await sent()).filter((m) => m.answer).map((m) => m.result.outcome)
      expect(answers.length).toBeGreaterThan(0) // an ask agy sends after the cancel is cancelled at once
      expect(answers.every((o) => o.outcome === 'cancelled')).toBe(true)
    }))

// A send still waiting on its checkpoint when the turn is interrupted or agy stopped is dropped, never prompted.
for (const how of ['interrupt', 'stop'] as const)
  test(`antigravity: a ${how} while a send waits on beforeTool drops it`, () =>
    withAgy(async (sent) => {
      const got: AdapterEvent[] = [],
        gate = Promise.withResolvers<void>()
      const a = await antigravity({
        cwd: tmpdir(),
        permission: 'ask',
        model: 'm1',
        emit: (e) => got.push(e),
        beforeTool: () => gate.promise,
      })
      const x = a.send('x')
      await a[how]()
      gate.resolve()
      await expect(x).rejects.toThrow('interrupted before agy took the text')
      await a.stop()
      expect(got).toEqual(how === 'interrupt' ? [{ type: 'turn_complete', model: 'm1' }] : [])
      expect((await sent()).some((m) => m.method === 'session/prompt')).toBe(false)
    }))

test("antigravity models: agy models' id\\tname lines, a model's levels as its efforts, medium else the middle", async () => {
  expect((await withAgy(() => listAgyModels({ cwd: tmpdir() }))).models).toEqual([
    { id: 'gemini-4-argon', name: 'Argon 4', efforts: ['high', 'low'], defaultEffort: 'low' },
    { id: 'gemini-3.8-flash', name: 'Flash 3.8', efforts: ['high', 'medium', 'low'], defaultEffort: 'medium' },
    { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)', efforts: [] },
  ])
  // agy's failure is an error, not an empty list
  const bad = join(await temp(), 'agy')
  await writeFile(bad, "#!/bin/sh\necho 'not signed in' >&2\nexit 1\n", { mode: 0o755 })
  const e = await listAgyModels({ cwd: tmpdir(), binary: bad }).catch((x: Error) => x)
  expect(e).toMatchObject({ message: 'not signed in' })
})

test("antigravity: the effort goes in agy's model id, from the models session/new lists; never as thought_level", () =>
  withAgy(async (sent) => {
    const c = agyChat({ model: 'gemini-4-argon' }) // no effort: its default, the lower middle of low and high
    const a = await c.start
    expect((await c.turn(a, 'hi')).at(-1)).toMatchObject({
      type: 'turn_complete',
      model: 'gemini-4-argon',
      usage: [{ model: 'gemini-4-argon' }],
    })
    await a.configure!({ model: 'gemini-4-argon', effort: 'high' })
    await a.configure!({ model: 'gemini-4-argon', effort: 'xhigh' }) // not one of its levels: the default
    await a.configure!({ model: 'gemini-3.8-flash' })
    await a.configure!({ effort: 'low' }) // the chat's model, at that level
    await a.configure!({ model: 'gemini-pro-orchestrator' })
    await a.stop()
    const ms = await sent()
    expect(ms.filter((m) => m.method === 'session/set_model').map((m) => m.params.modelId)).toEqual([
      'gemini-4-argon-low',
      'gemini-4-argon-high',
      'gemini-4-argon-low',
      'gemini-3.8-flash-medium',
      'gemini-3.8-flash-low',
      'gemini-pro-orchestrator',
    ])
    expect(ms.some((m) => m.method === 'session/set_config_option')).toBe(false)
  }))

test("antigravity: agy's own model reads back without the level; a resume maps the effort; no listing keeps agy's model", () =>
  withAgy(async (sent) => {
    const c = agyChat({})
    const a = await c.start
    expect((await c.turn(a, 'hi')).at(-1)).toMatchObject({ type: 'turn_complete', model: 'gemini-4-argon' })
    await a.stop()
    const r = await agyChat({ resume: 'c-9' }).start
    await r.configure!({ model: 'gemini-4-argon', effort: 'high' }) // agy's current id: not sent
    await r.configure!({ model: 'gemini-4-argon', effort: 'low' })
    await r.stop()
    const n = await agyChat({ model: 'gemini-4-argon', effort: 'high', env: { FAKE_AGY_NO_MODELS: '1' } }).start
    await n.configure!({ model: 'gemini-3.8-flash' })
    await n.stop()
    expect((await sent()).filter((m) => m.method === 'session/set_model').map((m) => m.params.modelId)).toEqual([
      'gemini-4-argon-low',
    ])
  }))

test('antigravity plan: RequestFeedback artifacts yield proposal on end_turn; false, cancelled and readOnly do not', () =>
  withAgy(async () => {
    const c = agyChat({ plan: true })
    const a = await c.start
    expect((await c.turn(a, 'plan')).at(-1)).toMatchObject({
      type: 'turn_complete',
      proposal: { id: 'plan:c-plan-1', text: '# Plan\n1. Edit file' },
    })
    // edit_file without ArtifactMetadata on a tracked plan path still updates the proposal
    expect((await c.turn(a, 'plan-revise')).at(-1)).toMatchObject({
      type: 'turn_complete',
      proposal: { id: 'plan:c-plan-2', text: '# Plan\n1. Update file' },
    })
    // RequestFeedback: false drops the path from tracked plans and yields no proposal
    expect((await c.turn(a, 'plan-walkthrough')).at(-1)).not.toHaveProperty('proposal')
    expect((await c.turn(a, 'plan-revise')).at(-1)).not.toHaveProperty('proposal')
    // cancelled turn yields no proposal even after writing a plan artifact
    expect((await c.turn(a, 'plan-cancel')).at(-1)).not.toHaveProperty('proposal')
    await a.stop()

    // read-only chats never emit a plan proposal
    const ro = agyChat({ readOnly: true })
    const r = await ro.start
    expect((await ro.turn(r, 'plan')).at(-1)).not.toHaveProperty('proposal')
    await r.stop()
  }))

test('antigravity plan permissions: bypass + plan allows all but project edits, unasked', () =>
  withAgy(async (sent) => {
    const asked: { tool: string; input: unknown }[] = []
    const done = Promise.withResolvers<void>()
    const c = agyChat({
      plan: true,
      permission: 'bypass',
      mcp: { command: 'duckdock', args: ['mcp'], env: {} },
      emit: (e) => {
        c.got.push(e)
        if (e.type === 'approval_request') (asked.push({ tool: e.tool, input: e.input }), a.approve(e.id, 'allow'))
        if (e.type === 'turn_complete') done.resolve()
      },
    })
    const a = await c.start
    await a.send('plan-perms')
    await done.promise
    await a.stop()
    expect(asked).toEqual([])
    expect((await sent()).filter((m) => m.answer).map((m) => [m.answer, m.result.outcome.optionId])).toEqual([
      ['p-read', 'allow'],
      ['p-mcp', 'allow'],
      ['p-edit', 'deny'],
      ['p-cmd', 'allow'],
    ])
  }))

test('antigravity: a bypass chat asks the human before a command with adb', () =>
  withAgy(async (sent) => {
    const c = agyChat({
      env: { FAKE_AGY_CMD: 'adb devices' },
      adb: { hook: '' },
      emit: (e) => {
        c.got.push(e)
        if (e.type === 'approval_request') a.approve(e.id, 'deny')
        if (e.type === 'turn_complete') done.resolve()
      },
    })
    const done = Promise.withResolvers<void>()
    const a = await c.start
    await a.send('plan-perms')
    await done.promise
    await a.stop()
    expect(c.got.filter((e) => e.type === 'approval_request')).toEqual([expect.objectContaining({ human: true })])
    expect((await sent()).filter((m) => m.answer).at(-1).result.outcome.optionId).toBe('deny')
  }))

test('antigravity exitPlan: switches mode to default before prompt, restores bypass edits, and keeps plan on failure', () =>
  withAgy(async (sent) => {
    const c = agyChat({ plan: true, permission: 'bypass', mcp: { command: 'duckdock', args: ['mcp'], env: {} } })
    const a = await c.start
    // exitPlan right after a plan turn's turn_complete must not trip the mid-turn guard
    expect((await c.turn(a, 'plan')).at(-1)).toMatchObject({ type: 'turn_complete', proposal: { id: 'plan:c-plan-1' } })
    const es = await c.turn(a, 'plan-perms', undefined, true)
    expect(es.some((e) => e.type === 'approval_request')).toBe(false)
    // exitPlan mid-turn rejects and emits an error
    const hang = a.send('hang')
    await until(async () => (await sent()).filter((m) => m.method === 'session/prompt').length === 3)
    await expect(a.send('later', undefined, true)).rejects.toThrow(
      'finish the current turn before implementing the plan',
    )
    expect(c.got.some((e) => e.type === 'error' && e.message.includes('finish the current turn'))).toBe(true)
    await a.interrupt()
    await expect(hang).rejects.toThrow('the turn ended before agy took the text')
    await a.stop()

    const msgs = await sent()
    const setDefault = msgs.findIndex((m) => m.method === 'session/set_mode' && m.params.modeId === 'default')
    const implPrompt = msgs.findIndex((m) => m.method === 'session/prompt' && m.params.prompt[0]?.text === 'plan-perms')
    expect(setDefault).toBeGreaterThan(-1)
    expect(setDefault).toBeLessThan(implPrompt)
    expect(msgs.filter((m) => m.answer).map((m) => m.result.outcome.optionId)).toEqual([
      'allow',
      'allow',
      'allow',
      'allow',
    ])

    // set_mode failure rejects send, restores plan in hostd, and keeps adapter in plan mode
    const f = agyChat({
      plan: true,
      env: { FAKE_AGY_FAIL_MODE: 'default' },
    })
    const fa = await f.start
    await expect(fa.send('hi', undefined, true)).rejects.toThrow('mode switch refused')
    await until(() => f.got.some((e) => e.type === 'turn_complete'))
    expect(f.got).toContainEqual({ type: 'plan', on: true })
    expect(f.got.some((e) => e.type === 'error' && e.message.includes('mode switch refused'))).toBe(true)
    // still in plan mode: a subsequent plan turn still produces a proposal
    expect((await f.turn(fa, 'plan')).at(-1)).toMatchObject({
      type: 'turn_complete',
      proposal: { id: 'plan:c-plan-1', text: '# Plan\n1. Edit file' },
    })
    await fa.stop()

    // interrupt or beforeTool error before session/set_mode restores plan: true and keeps agy in plan mode
    const gate = Promise.withResolvers<void>()
    let failBefore = false
    const g = agyChat({
      plan: true,
      beforeTool: () => (failBefore ? Promise.reject(new Error('checkpoint failed')) : gate.promise),
    })
    const ga = await g.start
    const interrupted = ga.send('go', undefined, true)
    await ga.interrupt()
    gate.resolve()
    await expect(interrupted).rejects.toThrow('interrupted before agy took the text')
    expect(g.got).toContainEqual({ type: 'plan', on: true })

    g.got.length = 0
    failBefore = true
    await expect(ga.send('go', undefined, true)).rejects.toThrow('checkpoint failed')
    await until(() => g.got.some((e) => e.type === 'turn_complete'))
    expect(g.got).toContainEqual({ type: 'plan', on: true })
    expect(g.got.some((e) => e.type === 'error' && e.message.includes('checkpoint failed'))).toBe(true)

    // mid-turn exitPlan while in plan mode also restores plan: true
    failBefore = false
    g.got.length = 0
    const active = ga.send('hang')
    await until(async () =>
      (await sent()).some((m) => m.method === 'session/prompt' && m.params.prompt[0]?.text === 'hang'),
    )
    await expect(ga.send('impl', undefined, true)).rejects.toThrow(
      'finish the current turn before implementing the plan',
    )
    expect(g.got).toContainEqual({ type: 'plan', on: true })
    await ga.interrupt()
    await expect(active).rejects.toThrow('the turn ended before agy took the text')
    await ga.stop()
  }))

// agy's /usage and /credits JSON as usage windows: one table of its shapes.
test('agyUsage: multi-group windows, single-group bare labels, epoch 0 reset, disabled buckets and credits', () => {
  const multi = agyUsage(
    {
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  window: 'weekly',
                  remaining_fraction: 0.935,
                  reset_time: '2026-12-03T10:29:53Z',
                },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.7406, reset_time: '2026-11-26T15:29:53Z' },
                { id: 'gemini-off', window: '5h', remaining_fraction: 0, disabled: true },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
                { id: '3p-5h', window: '5h', remaining_fraction: 0, reset_time: '2026-11-26T18:00:00Z' },
              ],
            },
          ],
        },
      },
    },
    { status: 'SUCCESS', command: { data: { remaining_credits: 42 } } },
  )
  expect(multi).toEqual({
    account: { kind: 'subscription' },
    windows: [
      { label: '5h', usedPercent: 26, resetsAt: Date.parse('2026-11-26T15:29:53Z') },
      { label: 'week', usedPercent: 6, resetsAt: Date.parse('2026-12-03T10:29:53Z') },
      {
        label: '5h:Claude and GPT',
        usedPercent: 100,
        resetsAt: Date.parse('2026-11-26T18:00:00Z'),
        status: 'rejected',
      },
      { label: 'week:Claude and GPT', usedPercent: 0, resetsAt: null },
    ],
    credits: { balance: '42', source: 'antigravity' },
  })
  const single = agyUsage({
    status: 'SUCCESS',
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-12-03T10:29:53Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.8, reset_time: '2026-11-26T15:29:53Z' },
            ],
          },
        ],
      },
    },
  })
  expect(single.windows.map((w) => [w.label, w.usedPercent])).toEqual([
    ['5h', 20],
    ['week', 50],
  ])
})

test('antigravity listUsage: reads -p /usage and /credits JSON; GEMINI_API_KEY skips spawning', async () => {
  const dir = await temp()
  const bin = join(dir, 'agy')
  await writeFile(
    bin,
    `#!/bin/sh
if [ "$2" = "/usage" ]; then
  printf '{"status":"SUCCESS","command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.75,"reset_time":"2026-11-26T15:00:00Z"}]}]}}}'
  exit 0
fi
exit 2
`,
  )
  chmodSync(bin, 0o755)
  const sub = await listAgyUsage({ binary: bin, cwd: dir, env: { GEMINI_API_KEY: '' } })
  expect(sub).toEqual({
    account: { kind: 'subscription' },
    windows: [{ label: '5h', usedPercent: 25, resetsAt: Date.parse('2026-11-26T15:00:00Z') }],
  })
  const key = await listAgyUsage({ binary: '/nonexistent/agy', cwd: dir, env: { GEMINI_API_KEY: 'gm-key' } })
  expect(key).toEqual({ account: { kind: 'apiKey' }, windows: [] })
})

test("antigravity: a repo's own agy folder starts no chat until the human trusts the project", async () => {
  const o = { permission: 'ask' as const, emit: () => {}, beforeTool: async () => {} }
  const refused = (cwd: string) =>
    antigravity({ ...o, cwd }).then(
      () => null,
      (e: Error) => e.message,
    )
  for (const name of ['.agents', '.agent', '_agents', '_agent']) {
    const dir = await temp()
    await mkdir(join(dir, name))
    expect(await refused(dir)).toContain(join(dir, name))
  }
  // a subfolder of a repository: agy reads the folders above it too, up to the repository's root and no further
  const top = await temp()
  await mkdir(join(top, '.agents'))
  await mkdir(join(top, 'repo/.git'), { recursive: true })
  await mkdir(join(top, 'repo/sub'))
  await mkdir(join(top, 'repo/_agent'))
  expect(await refused(join(top, 'repo/sub'))).toContain(join(top, 'repo/_agent'))
  await withAgy(async () => {
    await rm(join(top, 'repo/_agent'), { recursive: true })
    await (await antigravity({ ...o, cwd: join(top, 'repo/sub') })).stop()
    await (await antigravity({ ...o, cwd: top, trusted: true })).stop()
    // a plain folder under the home folder: the human's own ~/.agents refuses nothing
    await mkdir(join(top, 'plain'))
    await (await antigravity({ ...o, cwd: join(top, 'plain'), env: { HOME: top } })).stop()
  })
})

describe('diffs', () => {
  test("antigravity: a finished call's diff content, the file before and after (a new file: none before)", async () => {
    const es = (await recordedEdits()).antigravity
    expect(es.filter((e) => e.type === 'tool_result' && e.diff)).toMatchObject([
      { diff: [{ path: '/tmp/proj/a.txt', hunks: [edit] }] },
      {
        diff: [
          { path: '/tmp/proj/b.txt', write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+hello', '+world'] }] },
        ],
      },
    ])
    expect(rows(es)).toEqual([
      ['edit', 'Update', '/tmp/proj/a.txt:3', '+1 -1'],
      ['edit', 'Write', '/tmp/proj/b.txt:1', '+2 -0'],
    ])
  })
})
