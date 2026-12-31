// decide() (decide.ts): the schema, the votes, and no backend handing the model a tool;
// ask(): typed questions, typesafe's one systemone call as its recorded fixture.
// fetch faked; no model is called.
import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { oneShotOptions } from '../adapters/claude-oneshot.ts'
import { TYPESAFE_CREDIT_USD, providerOf } from '../protocol.ts'
import {
  ask,
  askerOf,
  backendOf,
  decide,
  loopAsker,
  parse,
  readsOf,
  SYSTEMONE_SYSTEM,
  systemoneAnswers,
  systemonePort,
  UNCLEAR,
  type Backend,
  type Question,
} from './decide.ts'

const real = globalThis.fetch
afterEach(() => void (globalThis.fetch = real))
const env = { env: () => ({ env: {} }), secret: () => 'k', cwd: '/tmp' }

test('a broken answer is unclear: not JSON, an answer outside the options, no reason; a fenced one is read', () => {
  const o = ['ok', 'no', UNCLEAR]
  expect(parse('sure, ok', o).answer).toBe(UNCLEAR)
  expect(parse('{"answer": "maybe", "reason": "x"}', o).answer).toBe(UNCLEAR)
  expect(parse('{"answer": "ok"}', o).answer).toBe(UNCLEAR)
  expect(parse('{"answer": "no", "reason": " a dupe "}', o)).toEqual({ answer: 'no', reason: 'a dupe' })
  expect(parse('```json\n{"answer": "ok", "reason": "fine"}\n```', o).answer).toBe('ok')
})

test("votes: the plurality's share of runs is p; a broken or failed run is an unclear vote; unclear is always an option", async () => {
  const replies = [
    '{"answer":"ok","reason":"a"}',
    '{"answer":"ok","reason":"b"}',
    'garbage',
    '{"answer":"ok","reason":"c"}',
    null,
  ]
  let n = 0,
    options: string[] = []
  const b: Backend = {
    model: 'm',
    call: async (_s, _u, o) => {
      options = o
      const r = replies[n++]
      if (r === null) throw new Error('down')
      return { text: r!, usd: 0.01 }
    },
  }
  const d = await decide('Q?', ['ok', 'no'], 'ctx', b, 5)
  expect(d).toMatchObject({ answer: 'ok', p: 0.6, reason: 'a', calls: 5 })
  expect(d.usd).toBeCloseTo(0.04, 6)
  expect(options).toEqual(['ok', 'no', UNCLEAR])
  n = 0
  replies.splice(0, 5, 'x', 'y', 'z')
  expect(await decide('Q?', ['ok', 'no'], 'ctx', b, 3)).toMatchObject({ answer: UNCLEAR, p: 1 })
})

test('no backend gives the model a tool: claude one turn with tools [] and no settings; codex (an agent with tools) is none; typesafe words nothing', () => {
  const o = oneShotOptions({
    system: 's',
    model: 'claude-haiku-5-5',
    exe: '/bin/claude',
    cwd: '/tmp',
    abortController: new AbortController(),
  })
  expect(o).toMatchObject({ tools: [], maxTurns: 1, settingSources: [], persistSession: false, systemPrompt: 's' })
  expect(o.verbatimPrompts).toBe(true) // the text is data: the CLI reads no file or command out of it
  expect(o.mcpServers).toBeUndefined()
  expect(o.permissionMode).toBeUndefined()
  for (const c of [{ agent: 'typesafe' }, { agent: 'typesafe', model: 'm' }] as const)
    expect(() => backendOf(c, env)).toThrow('not claude')
})

test('a backend that may read files: Read, Grep and Glob alone, in its turns, and nothing outside its folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reads-'))
  writeFileSync(join(dir, 'a.ts'), '')
  symlinkSync('/etc', join(dir, 'out'))
  const o = oneShotOptions({
    ...{ system: 's', model: 'm', exe: '/bin/claude', cwd: dir, abortController: new AbortController() },
    reads: readsOf(dir, 4),
  })
  expect(o).toMatchObject({
    tools: ['Read', 'Grep', 'Glob'],
    maxTurns: 4,
    permissionMode: 'default',
    verbatimPrompts: true,
  })
  const hook = o.hooks!.PreToolUse![0]!.hooks[0]!
  const refused = async (tool_name: string, tool_input: object) => {
    const said = await hook({ hook_event_name: 'PreToolUse', tool_name, tool_input } as never, undefined, {
      signal: new AbortController().signal,
    })
    return 'hookSpecificOutput' in said && said.hookSpecificOutput?.hookEventName === 'PreToolUse'
      ? said.hookSpecificOutput.permissionDecision === 'deny'
      : false
  }
  const calls: [string, object, boolean][] = [
    ['Read', { file_path: join(dir, 'a.ts') }, false],
    ['Grep', { pattern: '/api/v1' }, false], // what it looks for names no file
    ['Grep', { pattern: 'x', glob: '../*' }, true],
    ['Glob', { pattern: 'src/**/*.ts' }, false],
    ['Read', { file_path: '/etc/hosts' }, true],
    ['Read', { file_path: '../x' }, true],
    ['Read', { file_path: join(dir, 'out', 'hosts') }, true], // a link out of the folder
    ['Grep', { pattern: 'x', path: '/etc' }, true],
    ['Grep', { pattern: 'x', path: ' /etc' }, true], // the tool drops the space
    ['Glob', { pattern: '/etc/*' }, true],
    ['Glob', { pattern: '../*' }, true],
    ['Write', { file_path: join(dir, 'b.ts'), content: '' }, true],
    ['Bash', { command: 'cat /etc/hosts' }, true],
  ]
  for (const [tool, input, no] of calls) expect([tool, input, await refused(tool, input)]).toEqual([tool, input, no])
  // what would ask a human has nobody to ask
  expect(await o.canUseTool!('Read', {}, {} as never)).toMatchObject({ behavior: 'deny' })
})

test('typesafe: one POST of the state and all questions to the default url, as the recorded fixture; its answers typed, each with p; the key TYPESAFE_API_KEY', async () => {
  const fx = await Bun.file(new URL('./fixtures/systemone.json', import.meta.url)).json()
  const calls: any[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => (
    calls.push({ url, init, body: JSON.parse(String(init.body)) }),
    Response.json(fx.response)
  )) as typeof fetch
  const qs: Question[] = [
    { id: 'one_task', type: 'yesno', text: 'Is this one task for one agent session?' },
    {
      id: 'duplicate',
      type: 'choice',
      text: 'Is it the same task as one of the open ones?',
      options: ['none', 'DD-10'],
    },
    { id: 'size', type: 'score', text: 'How big is it?', options: ['an hour', 'a day', 'a week'] },
  ]
  const a = askerOf({ agent: 'typesafe' }, { ...env, secret: (n) => (n === 'TYPESAFE_API_KEY' ? 'dk' : undefined) }, 5)
  const out = await ask(fx.state, qs, a)
  expect(calls.length).toBe(1)
  expect(calls[0].url).toBe('https://api.typesafe.ai/v1/systemone')
  expect((calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer dk')
  expect(calls[0].body.state).toBe(`${SYSTEMONE_SYSTEM}\n\n${fx.state}`)
  expect(calls[0].body).toEqual(fx.request) // what it sends now is what was sent live
  expect(out.answers.map(({ id, answer, p }) => ({ id, answer, p }))).toEqual([
    { id: 'one_task', answer: 'yes', p: 0.65 },
    { id: 'duplicate', answer: 'DD-10', p: 1 },
    { id: 'size', answer: '0', p: 0.79 },
  ])
  // A no: 1 − P(true); a broken or missing answer, a failed call, no key: unclear with p 0.
  expect(systemoneAnswers({ answers: { one_task: { noul: 0.02 } } }, qs.slice(0, 1))).toEqual([
    { id: 'one_task', answer: 'no', p: 0.98, reason: '' },
  ])
  // a bad answer drops its question only
  expect(
    systemoneAnswers(
      { answers: { one_task: 'yes', duplicate: { choice: 7 }, size: { probabilities: { 0: null, 1: 0.6 } } } },
      qs,
    ),
  ).toEqual([{ id: 'size', answer: '1', p: 0.6, reason: '' }])
  globalThis.fetch = (async () =>
    Response.json({
      answers: { one_task: { noul: 7 }, duplicate: { choice: 'DD-99', probabilities: { 'DD-99': 1 } } },
    })) as unknown as typeof fetch
  expect((await ask('s', qs, a)).answers.map((x) => [x.answer, x.p])).toEqual([
    [UNCLEAR, 0],
    [UNCLEAR, 0],
    [UNCLEAR, 0],
  ])
  globalThis.fetch = (async () => new Response('down', { status: 503 })) as unknown as typeof fetch
  expect((await ask('s', qs, a)).answers[0]).toMatchObject({ answer: UNCLEAR, p: 0, reason: 'decide: HTTP 503' })
  expect(
    (await ask('s', qs, askerOf({ agent: 'typesafe', model: 'm' }, { ...env, secret: () => undefined }, 5))).answers[0],
  ).toMatchObject({
    answer: UNCLEAR,
    p: 0,
    reason: 'no host secret TYPESAFE_API_KEY',
  })
})

test("typesafe: the host's url and model, typesafe:<model> over the model; each call's model, tokens and dollars (its credits) to used", async () => {
  const calls: any[] = [],
    used: unknown[][] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => (
    calls.push({ url, body: JSON.parse(String(init.body)) }),
    Response.json(
      { model: 'jev-7', answers: { q: { noul: 0.9 } }, usage: { input_tokens: 1000, output_tokens: 10 } },
      { headers: { 'X-System-One-Credits': '12' } },
    )
  )) as typeof fetch
  const o = {
    ...env,
    decision: { typesafe: { model: 'jev-host', url: 'https://typesafe.example/v2//' } },
    used: (...x: unknown[]) => void used.push(x),
  }
  const q: Question[] = [{ id: 'q', type: 'yesno', text: 'Q?' }]
  expect((await ask('s', q, askerOf({ agent: 'typesafe' }, o, 5))).answers[0]).toMatchObject({ answer: 'yes', p: 0.9 })
  await ask('s', q, askerOf({ agent: 'typesafe', model: 'jev-pinned' }, o, 5))
  expect(calls.map((c) => [c.url, c.body.model])).toEqual([
    ['https://typesafe.example/v2/systemone', 'jev-host'],
    ['https://typesafe.example/v2/systemone', 'jev-pinned'],
  ])
  expect(used[0]).toEqual(['jev-7', { in: 1000, out: 10 }, 12 * TYPESAFE_CREDIT_USD])
})

test('typesafe: credits only from a finite X-System-One-Credits, charged even when the body breaks; none is unpriced', async () => {
  const used: unknown[][] = [],
    q: Question[] = [{ id: 'q', type: 'yesno', text: 'Q?' }]
  const o = { ...env, used: (...x: unknown[]) => void used.push(x) }
  for (const [h, body] of [
    ['4', '{broken'],
    ['Infinity', '{}'],
    [null, '{}'],
  ] as const) {
    globalThis.fetch = (async () =>
      new Response(body, { headers: h === null ? {} : { 'X-System-One-Credits': h } })) as unknown as typeof fetch
    await ask('s', q, askerOf({ agent: 'typesafe', model: 'm' }, o, 5))
  }
  expect(used.map((x) => x[2])).toEqual([4 * TYPESAFE_CREDIT_USD, undefined, undefined])
})

test('[decision.respan] of protocol systemone: respan:span-02 posts there with its key; a name the host lacks is unclear; reasoning goes into the body', async () => {
  const calls: any[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => (
    calls.push({
      url,
      auth: (init.headers as Record<string, string>).authorization,
      body: JSON.parse(String(init.body)),
    }),
    Response.json({ model: 'span-02', answers: { q: { noul: 0.95 } } })
  )) as typeof fetch
  const o = {
    ...env,
    secret: (n: string) => (n === 'RESPAN_KEY' ? 'rk' : undefined),
    decision: { respan: { protocol: 'systemone', url: 'https://respan.example/v1/', key: 'RESPAN_KEY' } } as const,
  }
  const q: Question[] = [{ id: 'q', type: 'yesno', text: 'Q?' }]
  expect((await ask('s', q, askerOf({ agent: 'respan', model: 'span-02' }, o, 5))).answers[0]).toMatchObject({
    answer: 'yes',
    p: 0.95,
  })
  expect(calls[0]).toMatchObject({
    url: 'https://respan.example/v1/systemone',
    auth: 'Bearer rk',
    body: { model: 'span-02' },
  })
  expect(calls[0].body.reasoning).toBeUndefined()
  expect((await ask('s', q, askerOf({ agent: 'nope', model: 'x' }, o, 5))).answers[0]).toMatchObject({
    answer: UNCLEAR,
    p: 0,
    reason: 'no decision provider nope on this host',
  })
  await systemonePort(providerOf(o.decision, 'respan')!, o).ask('s', q, {
    model: 'span-02',
    reasoning: 'on',
    budgetMs: 800,
  })
  expect(calls[1].body.reasoning).toEqual({ mode: 'on', budget_ms: 800 })
})

test("claude: ask loops decide() a question at a time; a score's levels are its options by index", async () => {
  const seen: { user: string; options: string[] }[] = []
  const b: Backend = {
    model: 'm',
    call: async (_s, user, options) => (
      seen.push({ user, options }),
      { text: `{"answer": "${options[0]}", "reason": "r"}`, usd: 0.01 }
    ),
  }
  const out = await ask(
    'STATE',
    [
      { id: 'a', type: 'yesno', text: 'A?' },
      { id: 's', type: 'score', text: 'S?', options: ['low', 'high'] },
    ],
    loopAsker(b, 1),
  )
  expect(out.answers.map((x) => [x.id, x.answer, x.p])).toEqual([
    ['a', 'yes', 1],
    ['s', '0', 1],
  ])
  expect(out.usd).toBeCloseTo(0.02, 6)
  expect(seen.map((x) => x.options)).toEqual([
    ['yes', 'no', UNCLEAR],
    ['0', '1', UNCLEAR],
  ])
  expect(seen[1]!.user).toContain('Levels:\n0: low\n1: high')
  expect(seen[0]!.user.startsWith('STATE')).toBe(true)
})

test('typesafe: a call cut at its deadline or by its caller counts once, its price unknown; a failed send does not', async () => {
  const used: unknown[][] = []
  globalThis.fetch = ((_u: string, init: RequestInit) =>
    new Promise((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)))) as typeof fetch
  const stop = new AbortController()
  const a = askerOf({ agent: 'typesafe' }, { ...env, signal: stop.signal, used: (...x) => void used.push(x) }, 1)
  const q: Question[] = [{ id: 'q', type: 'yesno', text: 'q?' }]
  const out = ask('s', q, a)
  stop.abort()
  expect((await out).answers[0]).toMatchObject({ answer: UNCLEAR, p: 0 })
  expect(used).toEqual([['jev-latest', { in: 0, out: 0 }, undefined]])
  globalThis.fetch = (async () => {
    throw new TypeError('fetch failed')
  }) as unknown as typeof fetch
  await ask('s', q, a)
  expect(used.length).toBe(1)
})
