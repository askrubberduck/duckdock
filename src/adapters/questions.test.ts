import { afterEach, expect, spyOn, test } from 'bun:test'
import { chmodSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AdapterEvent, AdapterStart, ApprovalDecision } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { claudeOptions } from './claude.ts'
import { codex } from './codex.ts'
import { formAnswer, formQuestions, opencode } from './opencode.ts'
import { schemaContent, schemaQuestions } from './questions.ts'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})
const temp = async () => {
  const d = await mkdtemp(join(tmpdir(), 'dd-q-'))
  dirs.push(d)
  return d
}
const fixture = (n: string) => join(import.meta.dir, 'fixtures', n)
const jsonl = async (f: string) =>
  (await Bun.file(f).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
// The foreign form elicitation of codex-question.jsonl (constructed: no MCP server at hand asked one).
const form = (await jsonl(fixture('codex-question.jsonl'))).find((m) => m.id === 'q2').params

test("an MCP form's schema as questions, and their answers as its typed content", () => {
  expect(schemaQuestions(form.requestedSchema, form.message)).toEqual([
    {
      header: 'Environment',
      text: 'Deploy where?\n\nEnvironment',
      options: [{ label: 'Staging' }, { label: 'Production' }],
    },
    { header: 'Regions', text: 'Regions', options: [{ label: 'Europe' }, { label: 'US' }], multi: true },
    { text: 'How many replicas?', options: [], custom: true },
    { header: 'Dry run', text: 'Dry run', options: [{ label: 'Yes' }, { label: 'No' }] },
  ])
  expect(schemaContent(form.requestedSchema, [['Production'], ['Europe', 'US'], ['3'], []])).toEqual({
    env: 'prod',
    regions: ['eu', 'us'],
    replicas: 3,
  })
  expect(schemaContent(form.requestedSchema, [['Staging'], [], [], ['No']])).toEqual({ env: 'staging', dry: false })
  // No properties: one question to accept with; nothing to send.
  expect(schemaQuestions({ type: 'object', properties: {} }, 'Run wipe?')).toEqual([
    { text: 'Run wipe?', options: [{ label: 'Accept' }] },
  ])
  expect(schemaContent({ type: 'object', properties: {} }, [['Accept']])).toEqual({})
})

// The canUseTool input claude 2.1 (SDK 0.3.296) gave for AskUserQuestion under bypassPermissions, recorded live.
test('claude: AskUserQuestion is a question, also in bypass; the answer goes back as its answers, a decline or abort denies', async () => {
  const rec = await Bun.file(fixture('claude-question.json')).json()
  const events: AdapterEvent[] = []
  const asked = new Map<string, (a: string[][] | null) => void>()
  const o = claudeOptions(
    { cwd: '/x', permission: 'bypass', emit: (e) => events.push(e), beforeTool: async () => {} },
    'claude',
    new Map(),
    asked,
  )
  expect(o.disallowedTools).toBeUndefined()
  const ask = (id: string, signal = new AbortController().signal) =>
    o.canUseTool!(rec.tool, rec.input, { signal, toolUseID: id, requestId: 'r', suggestions: [] })
  let r = ask('toolu_1')
  expect(events).toEqual([
    {
      type: 'question',
      id: 'toolu_1',
      questions: [
        {
          header: 'Color',
          text: 'Which color do you prefer?',
          options: [
            { label: 'Red', description: 'Choose red' },
            { label: 'Blue', description: 'Choose blue' },
          ],
          multi: false,
          custom: true,
        },
      ],
    },
  ])
  asked.get('toolu_1')!([['Red', 'my own']])
  expect(await r).toEqual({
    behavior: 'allow',
    updatedInput: { ...rec.input, answers: { 'Which color do you prefer?': 'Red, my own' } },
  })
  r = ask('toolu_2')
  asked.get('toolu_2')!(null)
  expect(await r).toEqual({ behavior: 'deny', message: 'The human declined to answer' })
  const ac = new AbortController()
  r = ask('toolu_3', ac.signal)
  ac.abort()
  expect(await r).toMatchObject({ behavior: 'deny' })
  expect(asked.size).toBe(0)
})

test('claude: an approval shows why the CLI asks; the tool runs with its own input', async () => {
  const events: AdapterEvent[] = []
  const pending = new Map<string, (d: ApprovalDecision) => void>()
  const o = claudeOptions(
    { cwd: '/x', permission: 'bypass', emit: (e) => events.push(e), beforeTool: async () => {} },
    'claude',
    pending,
    new Map(),
  )
  const input = { command: 'python3 - <<EOF' }
  const r = o.canUseTool!('Bash', input, {
    signal: new AbortController().signal,
    toolUseID: 'toolu_1',
    requestId: 'r',
    decisionReason: 'unparsable command',
  })
  expect(events).toEqual([
    { type: 'approval_request', id: 'toolu_1', tool: 'Bash', input: { ...input, reason: 'unparsable command' } },
  ])
  pending.get('toolu_1')!('allow')
  expect(await r).toEqual({ behavior: 'allow', updatedInput: input })
  // a tool's own reason stays
  void o.canUseTool!(
    'mcp__duckdock__factory_decide',
    { reason: 'mine' },
    {
      signal: new AbortController().signal,
      toolUseID: 'toolu_2',
      requestId: 'r',
      decisionReason: 'cli',
    },
  )
  expect(events[1]).toMatchObject({ id: 'toolu_2', input: { reason: 'mine' } })
})

test('claude: an MCP form elicitation is asked and accepted with its content, or declined; a url one is declined', async () => {
  const events: AdapterEvent[] = []
  const asked = new Map<string, (a: string[][] | null) => void>()
  const o = claudeOptions(
    { cwd: '/x', permission: 'ask', emit: (e) => events.push(e), beforeTool: async () => {} },
    'claude',
    new Map(),
    asked,
  )
  const elicit = (r: object) =>
    o.onElicitation!(
      { serverName: 'user-owned', message: form.message, ...r },
      { signal: new AbortController().signal, requestId: 'r' },
    )
  let r = elicit({ mode: 'form', requestedSchema: form.requestedSchema })
  const id = (events[0] as { id: string }).id
  asked.get(id)!([['Production'], ['US'], ['2'], ['Yes']])
  expect(await r).toEqual({ action: 'accept', content: { env: 'prod', regions: ['us'], replicas: 2, dry: true } })
  r = elicit({ mode: 'form', requestedSchema: form.requestedSchema })
  asked.get((events[1] as { id: string }).id)!(null)
  expect(await r).toEqual({ action: 'decline' })
  expect(await elicit({ mode: 'url', url: 'https://example.com' })).toEqual({ action: 'decline' })
  expect(events.length).toBe(2)
})

// codex() against fixtures/fake-codex.ts replaying codex-question.jsonl: the requestUserInput codex 0.166 sent in plan
// mode, recorded live (ids renamed), then a foreign form elicitation. The fake replays it all at once.
async function codexAsks(o: Partial<AdapterStart>) {
  const log = join(await temp(), 'log')
  const spawn = Bun.spawn
  const spy = spyOn(Bun, 'spawn').mockImplementation(((_: string[], x: any) =>
    spawn([process.execPath, fixture('fake-codex.ts')], x)) as any)
  const events: AdapterEvent[] = []
  try {
    const a = await codex({
      cwd: tmpdir(),
      permission: 'bypass',
      env: { FAKE_CODEX_TURN: 'codex-question.jsonl', FAKE_CODEX_LOG: log },
      emit: (e) => events.push(e),
      beforeTool: async () => {},
      ...o,
    })
    void a.send('hi')
    const qs = await until(() => {
      const q = events.filter((e) => e.type === 'question')
      return q.length === 2 && q
    })
    const replies = async () => (await jsonl(log)).filter((m) => m.id === 'q1' || m.id === 'q2')
    return { a, qs: qs as Extract<AdapterEvent, { type: 'question' }>[], replies }
  } finally {
    spy.mockRestore()
  }
}

test("codex: requestUserInput and a foreign form elicitation are questions, also in bypass; answers go back in codex's shapes", async () => {
  const { a, qs, replies } = await codexAsks({})
  expect(qs).toEqual([
    {
      type: 'question',
      id: 'call_122bcf2218f540ae827add1361d24baa',
      questions: [
        {
          header: 'Color',
          text: 'Which color do you prefer?',
          options: [
            { label: 'Red', description: 'Choose Red.' },
            { label: 'Blue', description: 'Choose Blue.' },
          ],
          custom: true,
        },
      ],
    },
    { type: 'question', id: expect.any(String), questions: schemaQuestions(form.requestedSchema, form.message) },
  ])
  a.answer!(qs[0]!.id, [['Blue']])
  a.answer!(qs[1]!.id, [['Staging'], [], ['1'], []])
  const got = await until(async () => {
    const r = await replies()
    return r.length === 2 && r
  })
  expect(got).toEqual([
    { id: 'q1', result: { answers: { color: { answers: ['Blue'] } } } },
    { id: 'q2', result: { action: 'accept', content: { env: 'staging', replicas: 1 }, _meta: null } },
  ])
  await a.stop()
})

test('codex: an interrupt declines the pending questions', async () => {
  const { a, replies } = await codexAsks({ permission: 'ask' })
  await a.interrupt()
  const got = await until(async () => {
    const r = await replies()
    return r.length === 2 && r
  })
  expect(got).toEqual([
    { id: 'q1', result: { answers: {} } }, // codex 0.166 took this as no answer ("declined"), recorded live
    { id: 'q2', result: { action: 'decline', content: null, _meta: null } },
  ])
  await a.stop()
})

test("opencode: a form's fields as questions, and the answers as its reply", () => {
  const f = {
    fields: [
      {
        key: 'a',
        type: 'string',
        title: 'Pick',
        description: 'Which?',
        options: [{ value: 'x', label: 'X', description: 'the x' }],
        custom: false,
      },
      {
        key: 'b',
        type: 'multiselect',
        options: [
          { value: '1', label: 'One' },
          { value: '2', label: 'Two' },
        ],
      },
      { key: 'c', type: 'boolean', title: 'Sure?' },
      { key: 'd', type: 'integer', description: 'How many?' },
      { key: 'h', type: 'string', hidden: true },
    ],
  }
  expect(formQuestions(f)).toEqual([
    { header: 'Pick', text: 'Which?', options: [{ label: 'X', description: 'the x' }] },
    { text: 'b', options: [{ label: 'One' }, { label: 'Two' }], multi: true },
    { header: 'Sure?', text: 'Sure?', options: [{ label: 'Yes' }, { label: 'No' }] },
    { text: 'How many?', options: [], custom: true },
  ])
  expect(formAnswer(f, [['X'], ['Two', 'One'], ['No'], ['4']])).toEqual({ a: 'x', b: ['2', '1'], c: false, d: 4 })
  expect(formAnswer(f, [[], ['typed'], [], []])).toEqual({ b: ['typed'] })
})

// opencode() against fixtures/fake-opencode.ts replaying opencode-v2-question(-reject).jsonl, recorded live from a real
// 2.2.5 serve: its question tool asks with form.created; a reply continues, a cancel ("dismissed") interrupts the turn.
async function opencodeAsks(answers: string[][] | null) {
  const d = await temp(),
    log = join(d, 'log'),
    bin = join(d, 'opencode')
  await Bun.write(bin, `#!/bin/sh\necho "opencode v2.2.5"\n`)
  chmodSync(bin, 0o755)
  const spawn = Bun.spawn
  const spy = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], so: any) =>
    argv[0] === 'sh'
      ? spawn(argv, so)
      : spawn([process.execPath, fixture('fake-opencode.ts')], {
          ...so,
          env: { ...so.env, FAKE_OPENCODE_LOG: log },
        })) as any)
  const events: AdapterEvent[] = []
  const { promise: done, resolve } = Promise.withResolvers<void>()
  try {
    const a = await opencode({
      cwd: tmpdir(),
      binary: bin,
      permission: 'ask',
      emit: (e) => (
        events.push(e),
        e.type === 'question' && a.answer!(e.id, answers),
        e.type === 'turn_complete' && resolve()
      ),
      beforeTool: async () => {},
    })
    void a.send('question')
    await done
    await a.stop()
  } finally {
    spy.mockRestore()
  }
  return { events, reqs: (await jsonl(log)).filter((r) => r.path.includes('/form/')) }
}

test("opencode: its question tool's form is a question; an answer is replied, a decline cancels it", async () => {
  const q = {
    type: 'question' as const,
    id: 'frm_19a7eb05a001SoDTjAs4R4qMaA',
    questions: [
      {
        header: 'Color preference',
        text: 'Which color do you prefer?',
        options: [
          { label: 'Red', description: 'Prefer the color red.' },
          { label: 'Blue', description: 'Prefer the color blue.' },
        ],
        custom: true,
      },
    ],
  }
  const yes = await opencodeAsks([['Blue']])
  expect(yes.events.filter((e) => e.type === 'question')).toEqual([q])
  expect(yes.reqs).toEqual([
    { method: 'POST', path: `/api/session/ses_fake/form/${q.id}/reply`, body: { answer: { q0: 'Blue' } } },
  ])
  expect(yes.events.filter((e) => e.type === 'assistant_text')).toEqual([{ type: 'assistant_text', text: 'Blue' }])
  const no = await opencodeAsks(null)
  expect(no.reqs).toEqual([{ method: 'DELETE', path: `/api/session/ses_fake/form/${q.id}` }])
  expect(no.events.map((e) => e.type)).toContain('turn_complete') // opencode interrupts the turn
  expect(no.events.some((e) => e.type === 'assistant_text')).toBe(false)
})
