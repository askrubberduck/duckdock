// The grok adapter on its fake CLI (fixtures/fake-grok.ts): what is grok's own beside conformance.test.ts's cases.
import { afterEach, expect, spyOn, test } from 'bun:test'
import { link, mkdir, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { cleanup, temp } from '../hostd/hostd-harness.ts'
import type { AdapterEvent, AdapterStart, DeniedCall } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { grok, listModels, listUsage } from './grok.ts'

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
  const c = await chat({ permission: 'bypass' }) // recorded unasked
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
    expect(done.costUsd).toBe(0.09868)
    expect(done.usage).toEqual([
      {
        model: 'grok-4.7',
        tokens: { in: 112517 - 86272, out: 509, cacheRead: 86272, cacheWrite: 0 },
        costUsd: 0.09868,
      },
    ])
    expect(await c.find('context')).toEqual({ type: 'context', used: 28647, window: 256000 })
  } finally {
    await c.stop()
  }
})

// Catches: text after the prompt returned lost; a message mid-turn held to its end; one after it in a turn with no end.
for (const [text, seen] of [
  ['late-answer', ['end', 'trees match', 'merged']],
  ['steer', ['got walrus', 'end']],
  ['steer-late', ['end', 'got walrus', 'end']],
  ['steer-stop', ['end', 'stopped']],
] as const)
  test(`${text}: what comes in or after the prompt's turn is kept, and each turn ends`, async () => {
    const c = await chat({ permission: 'bypass' })
    try {
      void c.a.send(text)
      if (text !== 'late-answer') await c.a.send('walrus')
      if (text === 'steer-stop') await c.a.interrupt()
      const got = () => c.got.flatMap((e) => ('text' in e ? [e.text] : e.type === 'turn_complete' ? ['end'] : []))
      await until(() => Bun.deepEquals(got(), seen), 5000, seen.join())
    } finally {
      await c.stop()
    }
  })

// Catches: the chat's env turning grok's Claude settings or its auto mode back on, so it runs tools unasked.
test("the ask env stays, whatever the chat's env says", async () => {
  const c = await chat({ env: { GROK_AUTO_PERMISSION_MODE: 'true', _GROK_CLAUDE_MARKER_OVERRIDE: '0' } })
  try {
    void c.a.send('hi')
    await c.find('turn_complete')
    expect((await c.log())[0].env).toEqual(['1', 'false'])
  } finally {
    await c.stop()
  }
})

// Catches: a deny rule of the human's that holds nothing in bypass, for a command that grok asks about or runs unasked.
test('bypass: a denied command is refused, and grok gets the denied lines', async () => {
  const denied = { check: (c: DeniedCall) => (c.tool === 'Bash' ? 'no' : undefined), lines: ['git push', 'a*'] }
  const c = await chat({ permission: 'bypass', denied })
  try {
    void c.a.send('rm')
    expect(await c.answer('perm')).toMatchObject({ result: { outcome: { optionId: 'reject-once' } } })
    const deny = ['--deny', 'Bash(git push)', '--deny', 'Bash(git push *)']
    expect((await c.log())[0].argv).toEqual([...deny, 'agent', '--no-leader', 'stdio'])
  } finally {
    await c.stop()
  }
})

// Catches: a grok that no longer asks (its settings, a new version) and edits on unseen; late text after the stop, which
// would let hostd send the queue on; a bypass turn or grok's own plan file stopped for nothing; a file or link by the
// plan file's name let through.
for (const [o, name, stops] of [
  [{}, 'a.ts', true],
  [{ plan: true, permission: 'bypass' }, 'a.ts', true],
  [{ permission: 'bypass' }, 'a.ts', false],
  [{ plan: true }, 'sessions/p/g-1/plan.md', false],
  [{}, 'sessions/p/g-1/plan.md', true],
  [{ plan: true }, 'repo/g-1/plan.md', true],
  [{ plan: true }, 'sessions/p/g-2/plan.md', true],
  [{ plan: true }, 'sessions/link/g-1/plan.md', true],
  [{ plan: true }, 'sessions/hard/g-1/plan.md', true],
] as [Partial<AdapterStart>, string, boolean][])
  test(`an unasked edit of ${name}, ${JSON.stringify(o)}: ${stops ? 'the turn stops' : 'the turn goes on'}`, async () => {
    const home = await realpath(await temp()),
      file = join(home, name)
    await mkdir(dirname(file), { recursive: true })
    if (name.includes('/link/')) await symlink(join(home, 'target'), file)
    await Bun.write(name.includes('/link/') ? join(home, 'target') : file, 'x')
    if (name.includes('/hard/')) await link(file, join(home, 'other'))
    const c = await chat({ ...o, env: { GROK_HOME: home } })
    try {
      void Promise.resolve(c.a.send(`unasked ${file}`)).catch(() => {})
      await c.find('turn_complete')
      expect((await c.log()).some((m) => m.method === 'session/cancel')).toBe(stops)
      const last = c.got.findLast((e) => e.type === 'error' || e.type === 'assistant_text')
      if (!stops) expect(last?.type).not.toBe('error')
      else {
        const told = last?.type === 'error' ? last.message : ''
        for (const f of name === 'a.ts' ? [file, '/open.ts'] : [file]) expect(told).toContain(f)
      }
    } finally {
      await c.stop()
    }
  })

// Catches: an allowed edit that ends after its turn, taken for an unasked one, so it stops the next turn.
test('an allowed edit may end in the next turn', async () => {
  const c = await chat()
  try {
    void Promise.resolve(c.a.send('late')).catch(() => {})
    c.a.approve((await c.find('approval_request')).id, 'allow')
    await c.answer('l1')
    await c.a.interrupt()
    const from = c.got.length
    void c.a.send('results')
    await until(() => c.got.slice(from).some((e) => e.type === 'turn_complete'))
    expect(c.got.some((e) => e.type === 'error')).toBe(false)
  } finally {
    await c.stop()
  }
})

// Catches: grok's write of its own plan file that ends after the plan's approval, so it stops the approved work.
test('the plan file may be written out after the approval', async () => {
  const home = await realpath(await temp()),
    file = join(home, 'sessions/p/g-1/plan.md')
  await mkdir(dirname(file), { recursive: true })
  await Bun.write(file, 'x')
  const c = await chat({ plan: true, env: { GROK_HOME: home } })
  try {
    void c.a.send(`plan-late ${file}`)
    c.a.approve((await c.find('approval_request')).id, 'allow')
    await c.find('turn_complete')
    expect(c.got.some((e) => e.type === 'error')).toBe(false)
  } finally {
    await c.stop()
  }
})

// Catches: a plan chat on bypass whose edits run unasked, as grok said by itself that plan mode is over.
test("grok's own word ends no plan mode; the human's switch does", async () => {
  const c = await chat({ plan: true, permission: 'bypass' })
  const modes = async () => (await c.log()).flatMap((m) => (m.method === 'session/set_mode' ? [m.params.modeId] : []))
  try {
    void c.a.send('leave')
    const ask = await c.find('approval_request')
    expect(ask.human).toBe(true)
    c.a.approve(ask.id, 'deny')
    await c.find('turn_complete')
    expect(c.got.some((e) => e.type === 'plan' && !e.on)).toBe(false)
    expect(await modes()).toEqual(['plan', 'plan']) // put back
    await c.a.configure!({ plan: false })
    void c.a.send('leave')
    expect((await until(async () => (await c.log()).filter((m) => m.answer === 'e')[1])).result.outcome.optionId).toBe(
      'allow-once',
    )
    expect(await modes()).toEqual(['plan', 'plan', 'default'])
  } finally {
    await c.stop()
  }
})

// Catches: an unasked edit of a plan chat on bypass let through, as a late update shows it again after the plan's approval.
test('a late update changes nothing of how an edit began', async () => {
  const c = await chat({ plan: true, permission: 'bypass' })
  try {
    void c.a.send('open')
    c.a.approve((await c.find('approval_request')).id, 'allow')
    await c.find('turn_complete')
    const from = c.got.length
    void Promise.resolve(c.a.send('again')).catch(() => {})
    await until(() => c.got.slice(from).some((e) => e.type === 'turn_complete'))
    const err = c.got.slice(from).find((e) => e.type === 'error')
    expect(err?.type === 'error' && err.message).toContain('/repo/o.ts')
  } finally {
    await c.stop()
  }
})

// Catches: an edit that went on unseen: told only after its turn, run though it was refused, a deletion, or run before the
// answer; and one told of again in a later turn. hold: hostd holds the queue on it.
for (const [text, file] of [
  ['after', '/repo/a.ts'],
  ['after-use', '/repo/a.ts'],
  ['denied-unseen', '/repo/del.ts'],
  ['denied', '/repo/a.ts'],
  ['early', '/repo/a.ts'],
  ['delete', '/repo/del.ts'],
])
  test(`an edit without approval, ${text}: told, and the queue held`, async () => {
    const c = await chat()
    try {
      void Promise.resolve(c.a.send(text!)).catch(() => {})
      if (text!.startsWith('denied')) c.a.approve((await c.find('approval_request')).id, 'deny')
      const e = await c.find('error')
      expect(e.hold).toBe(true)
      expect(e.message).toContain(file!)
      await c.find('turn_complete')
      const from = c.got.length
      if (text === 'after-use') {
        const calls = c.got.filter((x) => x.type === 'tool_call')
        expect(calls).toHaveLength(2)
        expect(calls[1]).toMatchObject({ name: 'fs__edit', input: { file_path: file } })
      }
      void Promise.resolve(c.a.send('hi')).catch(() => {})
      await until(() => c.got.slice(from).some((x) => x.type === 'turn_complete'))
      expect(c.got.filter((x) => x.type === 'error').length).toBe(1)
    } finally {
      await c.stop()
    }
  })

// Catches: a tool's result lost, as its last update repeats the name and not the input.
test('use_tool may end without its input', async () => {
  const c = await chat()
  try {
    void c.a.send('use-end')
    await c.find('turn_complete')
    expect(await c.find('tool_result')).toMatchObject({ output: 'ok', isError: false })
    expect(c.got.some((e) => e.type === 'error')).toBe(false)
  } finally {
    await c.stop()
  }
})

// Catches: duckdock's tools shown as use_tool, their input wrapped, their result lost.
test("duckdock's tool through use_tool has its own name, input and result", async () => {
  const c = await chat({ mcp: { command: 'x', args: [], env: {} } })
  try {
    void c.a.send('mcp')
    await c.find('turn_complete')
    expect(await c.find('tool_call')).toMatchObject({ name: 'mcp__duckdock__feed_read', input: { since: 1 } })
    expect(await c.find('tool_result')).toMatchObject({ output: 'posts', isError: false })
  } finally {
    await c.stop()
  }
})

// Catches: an edit in plan mode that runs unasked, also in a bypass chat or under an allow rule (human: no rule answers);
// a file the human is not shown, as the input names another: refused, not asked.
for (const permission of ['ask', 'bypass'] as const)
  test(`plan mode in a chat on ${permission}: each edit is the human's`, async () => {
    const c = await chat({ plan: true, permission })
    const cases = {
      own: { locations: [{ path: '/h/plan.md' }], rawInput: { file_path: '/h/plan.md' } },
      dot: { locations: [{ path: '/repo/x/../a.ts' }], rawInput: { file_path: '/repo/a.ts' } },
    }
    const refused = {
      location: { locations: [{ path: '/repo/b.ts' }], rawInput: { file_path: '/repo/a.ts' } },
      diff: {
        rawInput: { file_path: '/repo/a.ts' },
        content: [{ type: 'diff', path: '/repo/b.ts', oldText: '', newText: 'x' }],
      },
      noInput: { locations: [{ path: '/repo/a.ts' }] },
    }
    try {
      void c.a.send(`edits ${JSON.stringify({ ...refused, ...cases })}`)
      for (const [i, k] of Object.keys(cases).entries()) {
        const ask = await until(() => c.got.filter((e) => e.type === 'approval_request')[i])
        expect(ask.human).toBe(true)
        c.a.approve(ask.id, k === 'own' ? 'allow' : 'deny')
        expect((await c.answer(k)).result.outcome.optionId).toBe(k === 'own' ? 'allow-once' : 'reject-once')
      }
      for (const k of Object.keys(refused)) expect((await c.answer(k)).result.outcome.optionId).toBe('reject-once')
    } finally {
      await c.stop()
    }
  })

// Catches: a refusal that loses the human's words, or leaves plan mode.
test('a refused plan carries the words; plan mode stays', async () => {
  const c = await chat({ plan: true })
  try {
    void c.a.send('plan-only')
    const ask = await c.find('approval_request')
    expect(ask).toMatchObject({ tool: 'ExitPlanMode', input: { plan: '# Plan' } })
    c.a.approve(ask.id, 'deny', 'add tests')
    expect((await c.answer('exit')).result).toEqual({ outcome: 'cancelled', feedback: 'add tests' })
    expect(c.got.some((e) => e.type === 'plan' && !e.on)).toBe(false)
  } finally {
    await c.stop()
  }
})

// Catches: the answer to one request given to another whose id reads the same.
test('two requests of one call, ids 1 and "1", each get their own answer', async () => {
  const c = await chat()
  try {
    void c.a.send('same-id')
    const asks = await until(() => {
      const x = c.got.filter((e) => e.type === 'approval_request')
      return x.length === 2 ? x : null
    })
    c.a.approve(asks[0]!.id, 'allow')
    c.a.approve(asks[1]!.id, 'deny')
    const both = await until(async () => {
      const x = (await c.log()).filter((m) => m.answer === 71 || m.answer === '71')
      return x.length === 2 ? x : null
    })
    expect(new Map(both.map((m) => [m.answer, m.result.outcome.optionId]))).toEqual(
      new Map<unknown, string>([
        [71, 'allow-once'],
        ['71', 'reject-once'],
      ]),
    )
  } finally {
    await c.stop()
  }
})

// Catches: an old approval that fits a new process's plan, as grok numbers its requests from the start again.
test('a new process names its asks anew; an old approval does nothing', async () => {
  const one = await chat({ plan: true })
  void one.a.send('plan-only')
  const old = await one.find('approval_request')
  await one.stop()
  const two = await chat({ plan: true })
  try {
    void two.a.send('plan-only')
    const ask = await two.find('approval_request')
    expect(ask.id).not.toBe(old.id)
    two.a.approve(old.id, 'allow')
    two.a.approve(ask.id, 'deny')
    expect((await two.answer('exit')).result).toEqual({ outcome: 'cancelled' })
  } finally {
    await two.stop()
  }
})

// Catches: a turn's tokens lost on a resumed chat whose session names no model.
test('a resumed chat takes the model of its turn', async () => {
  const c = await chat({ resume: 'g-1' })
  try {
    void c.a.send('hi')
    expect(await c.find('turn_complete')).toMatchObject({ model: 'grok-4.7', usage: [{ model: 'grok-4.7' }] })
  } finally {
    await c.stop()
  }
})

// Catches: grok's commands missing from the chat's slash menu.
test("the chat's slash commands are the ones grok listed, with their hints", async () => {
  const c = await chat()
  try {
    expect(await c.a.commands!()).toEqual([
      { name: 'context', description: 'Show context window usage and session stats' },
      { name: 'always-approve', description: 'Toggle always-approve mode', argumentHint: 'on|off' },
    ])
  } finally {
    await c.stop()
  }
})

// Catches: an empty plan, which hostd takes for a plain tool call, approved by a permission rule.
test('an empty plan is not offered', async () => {
  const c = await chat({ plan: true })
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

// Catches: a tool of the human's own MCP server, or a title, taken for duckdock's read, so it runs unasked; or for a
// built-in tool, so its rules answer.
test("only duckdock's own read runs unasked; another server's tool keeps its own name", async () => {
  const c = await chat({ readOnly: false, mcp: { command: 'x', args: [], env: {} } })
  const call = (name: string | undefined, namespace?: string) => ({
    kind: 'other',
    title: 'duckdock__feed_read',
    _meta: { 'x.ai/tool': { name, namespace } },
  })
  const cases = {
    ours: call('duckdock__feed_read', 'duckdock'),
    spoof: call('mcp__duckdock__feed_read', 'mcp'),
    builtin: call('duckdock__feed_read', 'grok_build'),
    shell: call('run_terminal_command', 'x'),
    proto: call('constructor', 'grok_build'),
    title: call(undefined),
    useOurs: { ...call('use_tool', 'grok_build'), rawInput: { tool_name: 'duckdock__feed_read', tool_input: {} } },
    useSpoof: { ...call('use_tool', 'grok_build'), rawInput: { tool_name: 'mcp__duckdock__feed_read' } },
  }
  try {
    void c.a.send(`edits ${JSON.stringify(cases)}`)
    const tools: string[] = []
    for (const k of Object.keys(cases).filter((x) => !x.toLowerCase().endsWith('ours'))) {
      const ask = await until(() => c.got.filter((e) => e.type === 'approval_request')[tools.length])
      tools.push(ask.tool)
      c.a.approve(ask.id, 'deny')
      await c.answer(k)
    }
    for (const k of ['ours', 'useOurs']) expect((await c.answer(k)).result.outcome.optionId).toBe('allow-once')
    expect(tools).toEqual([
      'grok.mcp__duckdock__feed_read',
      'duckdock__feed_read',
      'grok.run_terminal_command',
      'constructor',
      'tool',
      'grok.mcp__duckdock__feed_read',
    ])
  } finally {
    await c.stop()
  }
})

// Catches: a todo_write that never becomes the chat's list, a failed one that does, a status patch that drops the rest.
test('a finished todo_write is the chat list; a failed one is not; a later one merges by id', async () => {
  const c = await chat()
  try {
    void c.a.send('todos')
    expect((await c.find('todos')).items).toEqual([
      { text: 'One', status: 'done' },
      { text: 'Two', status: 'active' },
      { text: 'Three', status: 'pending' },
    ])
    await c.find('turn_complete')
    void c.a.send('todos-fail')
    await until(() => c.got.filter((e) => e.type === 'turn_complete')[1])
    expect(c.got.filter((e) => e.type === 'todos')).toHaveLength(1)
    void c.a.send('todos-merge')
    const next = await until(() => c.got.filter((e) => e.type === 'todos')[1])
    expect(next.items).toEqual([
      { text: 'One', status: 'done' },
      { text: 'Two', status: 'done' },
      { text: 'Three', status: 'pending' },
    ])
  } finally {
    await c.stop()
  }
})

test('models come from initialize, with their efforts', async () => {
  const spy = fake()
  try {
    expect((await listModels({ cwd: tmpdir() })).models).toEqual([
      { id: 'grok-4.7', name: 'Grok 4.7', efforts: ['high', 'low'], defaultEffort: 'high', isDefault: true },
      { id: 'grok-4.7-fast', name: 'Grok 4.7 Fast', efforts: ['high', 'low'] },
    ])
  } finally {
    spy.mockRestore()
  }
})

test('the model goes as session/set_model, the effort as reasoning_effort, at start and on a change', async () => {
  const c = await chat({ model: 'grok-4.7', effort: 'low' })
  try {
    await c.a.configure!({ model: 'grok-4.7-fast', effort: 'high' })
    const sets = (await c.log()).filter(
      (m) => m.method === 'session/set_model' || m.method === 'session/set_config_option',
    )
    expect(sets.map((m) => [m.method, m.params])).toEqual([
      ['session/set_config_option', { sessionId: 'g-1', configId: 'reasoning_effort', value: 'low' }],
      ['session/set_model', { sessionId: 'g-1', modelId: 'grok-4.7-fast' }],
      ['session/set_config_option', { sessionId: 'g-1', configId: 'reasoning_effort', value: 'high' }],
    ])
  } finally {
    await c.stop()
  }
})

// Catches: context lost when prompt returns a suffixed modelId (-build) or omits modelId.
for (const prompt of ['build-model', 'no-model'])
  test(`context window resolves for ${prompt}`, async () => {
    const c = await chat()
    try {
      void c.a.send(prompt)
      const done = await c.find('turn_complete')
      expect(done.costUsd).toBe(0.09868)
      expect(await c.find('context')).toEqual({ type: 'context', used: 28647, window: 256000 })
    } finally {
      await c.stop()
    }
  })

test('Grok plan limits distinguish zero usage, a missing percentage and failed reads; an API key has no plan', async () => {
  const spy = fake()
  const read = (mode: string, signal?: AbortSignal) =>
    listUsage({ cwd: tmpdir(), env: { XAI_API_KEY: '', FAKE_GROK_USAGE: mode }, signal })
  try {
    expect(await read('ok')).toEqual({
      account: { kind: 'subscription', plan: 'Premium' },
      windows: [{ label: 'week', usedPercent: 0, resetsAt: Date.parse('2026-12-23T07:18:40Z') }],
    })
    expect((await read('partial')).windows).toEqual([
      { label: 'week', usedPercent: null, resetsAt: Date.parse('2026-12-09T07:18:40.288+00:00') },
    ])
    for (const mode of ['not signed in', 'service unavailable', 'empty']) {
      const message = await read(mode).then(
        () => '',
        (e: Error) => e.message,
      )
      expect(message).toContain(mode === 'empty' ? 'no data' : mode)
    }
    expect(await listUsage({ cwd: tmpdir(), env: { XAI_API_KEY: 'xai-test' } })).toEqual({
      account: { kind: 'apiKey' },
      windows: [],
    })
    const ac = new AbortController()
    const pending = read('hang', ac.signal)
    ac.abort()
    const error = await pending.catch((e: Error) => e)
    expect(error).toBe(ac.signal.reason)
  } finally {
    spy.mockRestore()
  }
})
