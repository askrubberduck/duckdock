// The opencode adapter: its serve's events as duckdock's events, its commands, asks, questions, diffs and todos.
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { stepOf } from '../client/chat/steps.ts'
import { cleanup, temp } from '../hostd/hostd-harness.ts'
import {
  type AdapterEvent,
  type AdapterStart,
  type ApprovalDecision,
  type DeniedCall,
  isV1,
  NEEDS_V2,
  type SessionEvent,
} from '../protocol.ts'
import { oc as OC } from '../schema/external/opencode.ts'
import { parse } from '../schema/settings.ts'
import { until } from '../test-hostd.ts'
import { COMPACTION_LOOP, mapOpencodeEvent, newState, ours } from './opencode-events.ts'
import {
  commandLimits,
  granted,
  listCommands as listOpencodeCommands,
  listModels as listOpencodeModels,
  modelLimits,
  listUsage as opencodeListUsage,
  opencode,
  opencodeAuthOf,
  opencodeLimits,
  opencodeModels,
  opencodeProviders,
  opencodeRules,
  openrouterUsage,
  replyOf,
  STILL_LOADING,
  wildcard,
} from './opencode.ts'
import { lines } from './recorded-edits.ts'

afterEach(cleanup)
const still = modelLimits.stillMs
beforeAll(() => void (modelLimits.stillMs = 200)) // over one step: the fake's late model still comes in time
afterAll(() => void (modelLimits.stillMs = still))

// Streams recorded from a real opencode 2.0.32 serve (free model, no credentials) through the mapper.
const recorded = async (name: string) => {
  const evs = await lines(`opencode-v2-${name}.jsonl`)
  const st = newState(
    evs.find((e) => e.type === 'session.execution.started')!.data.sessionID,
    opencodeLimits((await fixture('opencode-v2-models.json')).data),
  )
  st.busy = true // hostd's send
  return evs.flatMap((e) => mapOpencodeEvent(e, st))
}

const T = 'turn_complete' as const

// A stand-in binary that reports v2 (or the given version) to the adapter's version check.
async function fakeBin(version = 'opencode v2.0.32') {
  const d = await temp()
  await Bun.write(join(d, 'opencode'), `#!/bin/sh\necho "${version}"\n`)
  chmodSync(join(d, 'opencode'), 0o755)
  return join(d, 'opencode')
}

// hold: answer approvals only once that many are waiting, all together.
async function fakeOpencode(
  permission: 'bypass' | 'ask',
  text = 'hi',
  o: { decide?: ApprovalDecision; hold?: number } & Partial<AdapterStart> = {},
) {
  const spawn = Bun.spawn
  const logFile = join(await temp(), 'log')
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], so: any) =>
    argv[0] === 'sh'
      ? spawn(argv, so) // runFile: the version check
      : spawn([process.execPath, join(import.meta.dir, 'fixtures/fake-opencode.ts')], {
          ...so,
          env: { ...so.env, FAKE_OPENCODE_LOG: logFile },
        })) as any)
  const log: AdapterEvent[] = []
  const order: string[] = []
  const { promise: done, resolve } = Promise.withResolvers<void>()
  const held: string[] = []
  try {
    const a = await opencode({
      cwd: tmpdir(),
      binary: await fakeBin(),
      permission,
      ...(o.instructions && { instructions: o.instructions }),
      ...(o.model && { model: o.model }),
      ...(o.resume && { resume: o.resume }),
      ...(o.denied && { denied: o.denied }),
      emit(e: AdapterEvent) {
        log.push(e)
        order.push(e.type)
        if (e.type === 'approval_request' && held.push(e.id) >= (o.hold ?? 1))
          for (const id of held.splice(0)) a.approve(id, o.decide ?? 'allow', 'why')
        if (e.type === 'turn_complete') resolve()
      },
      beforeTool: async () => (await Bun.sleep(50), void order.push('checkpoint')),
    })
    if (text === '/compact') a.compact!()
    else void a.send(text)
    await done
    await a.stop()
  } finally {
    fake.mockRestore()
  }
  const reqs: { method: string; path: string; body: any }[] = await jsonl(logFile)
  return { log, order, reqs }
}

// What hostd redacts must reach it whole: an adapter cuts no text that may hold a secret.
const K = 'Zq7w-0123456789-mnbvcxlkjh'

const fixture = (name: string) => Bun.file(join(import.meta.dir, 'fixtures', name)).json()

// Runs the fake CLI in place of any Bun.spawn while f runs.
async function withFake<T>(script: string, f: () => Promise<T>) {
  const spawn = Bun.spawn
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], o: any) =>
    spawn(argv[0] === 'sh' ? argv : [process.execPath, join(import.meta.dir, 'fixtures', script)], o)) as any) // sh: runFile
  try {
    return await f()
  } finally {
    fake.mockRestore()
  }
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

const fixturePath = (n: string) => join(import.meta.dir, 'fixtures', n)

const jsonl = async (f: string): Promise<any[]> =>
  (await Bun.file(f).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

// opencode() against fixtures/fake-opencode.ts replaying opencode-v2-question(-reject).jsonl, recorded live from a real
// 2.2.5 serve: its question tool asks with form.created; a reply continues, a cancel ("dismissed") interrupts the turn.
// answers 'interrupt': the question is left to the chat's interrupt
async function opencodeAsks(answers: string[][] | null | 'interrupt') {
  const d = await temp(),
    log = join(d, 'log'),
    bin = join(d, 'opencode')
  await Bun.write(bin, `#!/bin/sh\necho "opencode v2.2.5"\n`)
  chmodSync(bin, 0o755)
  const spawn = Bun.spawn
  const spy = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], so: any) =>
    argv[0] === 'sh'
      ? spawn(argv, so)
      : spawn([process.execPath, fixturePath('fake-opencode.ts')], {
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
        e.type === 'question'
          && (answers === 'interrupt'
            ? void a.interrupt().catch(() => {})
            : a.answer!(
                e.id,
                answers,
              )), // its POST may meet the fake serve stopped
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

const todos = (es: AdapterEvent[]) => es.filter((e) => e.type === 'todos')

const kinds = (es: AdapterEvent[]) =>
  es.flatMap((e) => (e.type === 'tool_call' || e.type === 'tool_result' || e.type === 'todos' ? [e.type] : []))

// Recorded (opencode 2.3.2): a subagent call starts a background sub-agent session (session.tool.progress names it);
// the call's result comes at once, the chat's turn ends, then the sub-agent works and ends.
test("opencode: a subagent call's session goes under the call, its runs a background task of the chat", async () => {
  const st = newState('ses_2')
  st.busy = true // hostd's send
  const evs = (await lines('opencode-v2-subagent.jsonl')).flatMap((e) => mapOpencodeEvent(e, st))
  const call = evs.find((e) => e.type === 'tool_call')
  if (call?.type !== 'tool_call') throw new Error('no call')
  expect([call.name, call.kind]).toEqual(['subagent', 'agent'])
  const shown = evs
    .filter((e) => e.type !== 'delta' && e.type !== 'pending' && e.type !== 'context' && e.type !== 'thinking')
    .map((e) =>
      e.type === 'task'
        ? `task ${e.task.status} ${e.task.tool === call.id}`
        : `${e.type}${'parent' in e && e.parent === call.id ? ' sub' : ''}`,
    )
  expect(shown).toEqual([
    'title',
    'tool_call',
    'task running true', // its session named
    'tool_result',
    'assistant_text',
    'turn_complete',
    'tool_call sub',
    'assistant_text sub', // its text ends after its call starts
    'tool_result sub',
    'assistant_text sub',
    'task completed true',
    'turn_started', // its end wakes the chat's agent
  ])
  expect(evs.filter((e) => e.type === 'delta' && e.parent === call.id).length).toBeGreaterThan(0)
  const task = evs.find((e) => e.type === 'task')
  expect(task).toMatchObject({ task: { kind: 'agent', agentType: 'general' } })
  // another round of its work, stopped (stopTask interrupts its session)
  const run = (type: string) =>
    mapOpencodeEvent({ type, data: { sessionID: task?.type === 'task' && task.task.id } }, st)
  expect(run('session.execution.started')).toMatchObject([{ task: { status: 'running' } }])
  expect(run('session.execution.interrupted')).toMatchObject([
    { task: { status: 'stopped', endedAt: expect.any(Number) } },
  ])
  // its own sub-agent is the chat's too: else its asks are never answered, and its commands are read without their words
  const at = (sessionID: string, type: string, data: object) =>
    mapOpencodeEvent({ type: `session.tool.${type}`, data: { sessionID, ...data } }, st)
  const child = [...st.subs!.keys()][0]!
  at(child, 'input.started', { id: 'k', name: 'subagent' })
  at(child, 'called', { id: 'k', input: { agent: 'general' } })
  expect(at(child, 'progress', { id: 'k', metadata: { sessionID: 'ses_deep' } })).toMatchObject([{ type: 'task' }])
  at('ses_deep', 'input.started', { id: 'b', name: 'duckdock_box_run' })
  at('ses_deep', 'called', { id: 'b', input: { command: 'rm x' } })
  expect(ours(st, 'ses_deep') && st.subs!.get('ses_deep')!.st.inputs!.get('b')).toEqual({ command: 'rm x' })
})

// Recorded (opencode 2.3.2): a foreground shell, then one its call moves to the background (status running): a task
// with its output file till the shell exits, whose end wakes the agent in a turn hostd did not prompt.
test('opencode: a background shell is a task till it exits, and the turn its end starts opens', async () => {
  const st = newState('ses_ded34bef3ffeNA6RBMUxZEgO0V')
  st.busy = true // hostd's send
  const evs = (await lines('opencode-v2-bgshell.jsonl')).flatMap((e) => mapOpencodeEvent(e, st))
  const shown = evs.flatMap((e) =>
    e.type === 'task'
      ? [`task ${e.task.status}`]
      : e.type === 'turn_started' || e.type === 'turn_complete'
        ? [e.type]
        : [],
  )
  expect(shown).toEqual(['task running', 'turn_complete', 'task completed', 'turn_started', 'turn_complete'])
  const calls = evs.filter((e) => e.type === 'tool_call')
  expect(evs.find((e) => e.type === 'task')).toEqual({
    type: 'task',
    task: {
      id: 'sh_212cba151001LGMdRTD0aOyc1x',
      kind: 'bash',
      description: 'for i in 1 2 3; do echo bg$i; sleep 3; done',
      command: 'for i in 1 2 3; do echo bg$i; sleep 3; done',
      tool: calls[1]?.type === 'tool_call' ? calls[1].id : '',
      status: 'running',
      startedAt: expect.any(Number),
    },
    outputFile: '/home/u/.local/share/opencode/shell/global/sh_212cba151001LGMdRTD0aOyc1x.out',
  })
  expect(st.shells?.size).toBe(0) // both exited
  // a request sent again; a stopped shell (stopTask) ends its task as stopped
  expect(
    mapOpencodeEvent(
      { type: 'session.retry.scheduled', data: { sessionID: st.sid, attempt: 2, error: { message: 'overloaded' } } },
      st,
    ),
  ).toEqual([{ type: 'notice', kind: 'retry', text: 'overloaded', n: 2 }])
  // its end is its call's second result, as claude's notification: the chat shows it
  st.shells!.set('sh_x', {
    task: { id: 'sh_x', kind: 'bash', description: '', tool: 'c1', status: 'running', startedAt: 1 },
  })
  expect(mapOpencodeEvent({ type: 'shell.exited', data: { id: 'sh_x', status: 'killed' } }, st)).toMatchObject([
    { task: { status: 'stopped' } },
    { type: 'tool_result', id: 'c1', output: 'killed', isError: true },
  ])
  expect(mapOpencodeEvent({ type: 'shell.exited', data: { id: 'sh_other', status: 'killed' } }, st)).toEqual([])
})

test('opencode v2 events -> events: a turn, a mid-turn steer, a failing command, a rejection, an interrupt, a bad model', async () => {
  // native: the turn's last assistant message, in its session
  const done = {
    type: T,
    costUsd: 0,
    model: 'opencode/big-pickle',
    native: { resume: expect.stringMatching(/^ses_/), at: expect.stringMatching(/^msg_/) },
  }
  expect(await recorded('bypass')).toEqual([
    // a second prompt sent mid-turn joined the same turn
    { type: 'title', title: 'Running shell command test' }, // opencode names the session itself
    { type: 'pending', id: 'call_403c3d25b86249de865876fa', name: 'shell' }, // its input still coming
    {
      type: 'thinking',
      text: 'The user wants me to run `sleep 3 && echo first` and reply with the single word first. Let me run it.',
    },
    {
      type: 'tool_call',
      id: 'call_403c3d25b86249de865876fa',
      name: 'shell',
      input: { command: 'sleep 3 && echo first' },
      kind: 'shell',
    },
    { type: 'tool_result', id: 'call_403c3d25b86249de865876fa', output: 'first\n', isError: false },
    { type: 'context', used: 5925, window: 200000 },
    { type: 'thinking', text: 'The user wants me to reply with the word second.' },
    { type: 'assistant_text', text: 'second' },
    { type: 'context', used: 5960, window: 200000 },
    {
      ...done,
      usage: [
        { model: 'opencode/big-pickle', costUsd: 0, tokens: { in: 2986, out: 67, cacheRead: 8832, cacheWrite: 0 } },
      ],
      native: { resume: 'ses_eac68f568ffeXbm6ci7A1ZZ8c9', at: 'msg_1539729a7001psg05ubLo5rLX3' },
    },
  ])
  expect((await recorded('exit3')).filter((e) => e.type === 'tool_result')).toEqual([
    {
      type: 'tool_result',
      id: 'call_1a9d4302d5d64bbb84944d83',
      output: '(no output)\nExited with code 3',
      isError: true,
    },
  ])
  // A failed step's tokens count (session.step.failed).
  const spent = (i: number, o: number, c: number) => ({
    ...done,
    usage: [{ model: 'opencode/big-pickle', costUsd: 0, tokens: { in: i, out: o, cacheRead: c, cacheWrite: 0 } }],
  })
  expect((await recorded('reject')).slice(3)).toEqual([
    {
      type: 'tool_result',
      id: 'call_9823c9352b70433184b25adf',
      output: 'The user declined this tool call',
      isError: true,
    },
    spent(1179, 49, 4096), // a declined call ends the turn (session.execution.interrupted)
  ])
  expect((await recorded('interrupt')).slice(3)).toEqual([
    { type: 'title', title: 'Running sleep 30 shell command' },
    { type: 'tool_result', id: 'call_ef12eeffe483434692ab80ef', output: 'Tool execution interrupted', isError: true },
    spent(28, 57, 5248),
  ])
  expect(await recorded('badmodel')).toEqual([
    { type: 'error', message: 'opencode: Model unavailable: nope/nothing' },
    { type: T, costUsd: 0 },
  ])
  expect(await recorded('compact')).toEqual([
    { type: 'notice', kind: 'compact', text: '' },
    { ...spent(575, 121, 5248), native: undefined },
  ]) // a manual compaction is a turn of its own, its summary billed; no message to fork after
  expect(await recorded('command')).toEqual([
    { type: 'title', title: expect.any(String) },
    {
      type: 'thinking',
      text: 'The user wants me to say hello to duck in one word. Just a simple greeting in one word.',
    },
    { type: 'assistant_text', text: 'Quack!' },
    { type: 'context', used: 5288, window: 200000 },
    {
      ...done,
      usage: [
        { model: 'opencode/big-pickle', costUsd: 0, tokens: { in: 13, out: 27, cacheRead: 5248, cacheWrite: 0 } },
      ],
    },
  ])
})

test("opencode v2: another session's events, a re-sent tool end and step costs", () => {
  const st = newState('s')
  const ev = (type: string, data: object) => ({ type, data: { sessionID: 's', ...data } })
  expect(mapOpencodeEvent({ type: 'session.execution.started', data: { sessionID: 'other' } }, st)).toEqual([])
  mapOpencodeEvent(ev('session.execution.started', {}), st)
  mapOpencodeEvent(ev('session.tool.input.started', { id: 'c1', name: 'subagent' }), st)
  const end = ev('session.tool.success', {
    id: 'c1',
    content: [{ type: 'text', text: 'done' }],
    metadata: { exit: 0 },
  })
  expect(
    [ev('session.tool.called', { id: 'c1', input: {} }), end, end]
      .flatMap((e) => mapOpencodeEvent(e, st))
      .map((e) => e.type),
  ).toEqual(['tool_call', 'tool_result'])
  for (const cost of [0.25, 0.125]) mapOpencodeEvent(ev('session.step.ended', { cost }), st)
  const failed = { id: 'e0', ...ev('session.step.failed', { cost: 0.125 }) }
  ;(mapOpencodeEvent(failed, st), mapOpencodeEvent(failed, st)) // a re-sent end counts once
  const compacted = { id: 'e1', ...ev('session.compaction.ended', { cost: 0.5 }) }
  ;(mapOpencodeEvent(compacted, st), mapOpencodeEvent(compacted, st))
  expect(mapOpencodeEvent(ev('session.execution.succeeded', {}), st)).toEqual([{ type: T, costUsd: 1 }])
  expect(mapOpencodeEvent(ev('session.execution.succeeded', {}), st)).toEqual([]) // not busy: no second end
})

test('opencode rules and replies', () => {
  expect(opencodeRules('bypass')).toEqual([{ action: '*', resource: '*', effect: 'allow' }])
  expect(opencodeRules('ask').map((r) => `${r.action}:${r.effect}`)).toEqual([
    '*:ask',
    'read:allow',
    'glob:allow',
    'grep:allow',
    'skill:allow',
    'question:allow',
    'duckdock_ticket_get:allow',
    'duckdock_ticket_search:allow',
    'duckdock_session_list:allow',
    'duckdock_feed_post:allow',
    'duckdock_feed_read:allow',
    'duckdock_channel_create:allow',
    'duckdock_channel_invite:allow',
    'duckdock_channel_leave:allow',
    ...'session_read session_wait wake_me session_start session_send session_stop session_options'
      .split(' ')
      .map((x) => `duckdock_${x}:allow`),
    'duckdock_review_read:allow',
    'duckdock_artifact_publish:allow',
    ...'automation_draft memory_save memory_forget chat_find bot_answer bot_build bot_change bot_look bot_retry bot_say bot_task bot_watch'
      .split(' ')
      .map((x) => `duckdock_${x}:allow`),
    'duckdock_artifact_threads:allow',
    'duckdock_artifact_reply:allow',
    'duckdock_open_url:allow',
    'duckdock_kit_list:allow',
    'duckdock_kit_read:allow',
    'duckdock_mcp_relay_list:allow',
    'duckdock_screen_look:allow',
    'duckdock_screen_logs:allow',
    ...'list read wait'.split(' ').map((x) => `duckdock_term_${x}:allow`),
    'duckdock_mcp_relay_put:allow',
    'duckdock_device_open:allow',
    'duckdock_device_act:allow',
    'subagent:deny',
  ])
  // read-only (a subchat): what ask would ask is denied, bypass too
  for (const p of ['ask', 'bypass'] as const) {
    const ro = opencodeRules(p, true)
    expect(ro[0]).toEqual({ action: '*', resource: '*', effect: 'deny' })
    expect(ro.slice(1)).toEqual(opencodeRules('ask').slice(1))
  }
  // without a shell: what is not named may run a command on the host
  const bare = opencodeRules('bypass', false, ['api']).flatMap((r) => (r.effect === 'allow' ? [r.action] : r.effect))
  expect([bare[0], bare.filter((x) => /^(\*|shell|subagent)$/.test(x))]).toEqual(['deny', []])
  const rule = (path: string, tool = 'edit') =>
    opencodeRules('ask', false, [], true).findLast((r) => wildcard(r.action, tool) && wildcard(r.resource, path))
  const effects = [rule('../r/.git/a'), rule('a'), rule('a', 'read')].map((r) => r?.effect)
  expect(effects).toEqual(['deny', 'ask', 'ask'])
  // "always" is never sent: opencode would keep it for the project; duckdock grants it to the session itself
  expect((['allow', 'always', 'deny'] as const).map(replyOf)).toEqual(['once', 'once', 'reject'])
})

test('opencode in an untrusted project starts with its project config off', async () => {
  const envs: Record<string, string>[] = []
  const binary = await fakeBin()
  const spawn = Bun.spawn
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], o: any) => {
    if (argv[0] === 'sh') return spawn(argv, o) // runFile: the version check
    envs.push(o.env)
    throw new Error('stop')
  }) as any)
  try {
    for (const trusted of [false, true])
      await opencode({
        cwd: tmpdir(),
        binary,
        permission: 'ask',
        trusted,
        emit() {},
        beforeTool: async () => {},
      }).catch(() => {})
    await listOpencodeModels({ cwd: tmpdir(), binary, untrusted: true }).catch(() => {})
  } finally {
    fake.mockRestore()
  }
  expect(envs.map((e) => e.OPENCODE_DISABLE_PROJECT_CONFIG)).toEqual(['1', undefined, '1'])
})

test('opencode v1 is refused before its serve starts, saying v2 is needed', async () => {
  const binary = await fakeBin('1.19.3')
  const spawned = spyOn(Bun, 'spawn')
  try {
    await expect(
      opencode({ cwd: tmpdir(), binary, permission: 'ask', emit() {}, beforeTool: async () => {} }),
    ).rejects.toThrow(NEEDS_V2('1.19.3'))
    await expect(listOpencodeModels({ cwd: tmpdir(), binary })).rejects.toThrow('duckdock needs opencode v2')
    const old = { cwd: tmpdir(), binary: await fakeBin('2.4.3'), noShell: true, permission: 'ask' as const }
    await expect(opencode({ ...old, emit() {}, beforeTool: async () => {} })).rejects.toThrow('2.4.4 or newer')
    expect(spawned.mock.calls.filter((c) => c[0][0] !== 'sh')).toEqual([]) // only the version check ran
  } finally {
    spawned.mockRestore()
  }
  expect(['1.19.3', 'opencode 1.0.0', 'v1.2.3', 'opencode v2.0.32', '2.1.0', '', null].map(isV1)).toEqual([
    true,
    true,
    true,
    false,
    false,
    false,
    false,
  ])
})

test('opencode takes the start checkpoint before the turn, so it precedes every tool; instructions are a synthetic message', async () => {
  const { order, log, reqs } = await fakeOpencode('bypass', 'hi', {
    instructions: 'be brief',
    model: 'opencode/big-pickle',
  })
  expect(order).toEqual([
    'checkpoint',
    'title',
    'pending',
    'thinking',
    'tool_call',
    'tool_result',
    'context',
    'thinking',
    'assistant_text',
    'context',
    'turn_complete',
  ])
  expect(log.filter((e) => e.type === 'context')).toEqual([
    { type: 'context', used: 5925, window: 200000 },
    { type: 'context', used: 5960, window: 200000 },
  ])
  const create = reqs.find((r) => r.path === '/api/session')!
  expect(create.body).toEqual({
    location: { directory: tmpdir() },
    permissions: opencodeRules('bypass'),
    model: { providerID: 'opencode', id: 'big-pickle' },
  })
  expect(reqs.find((r) => r.path.endsWith('/synthetic'))!.body).toEqual({
    text: 'be brief',
    description: 'duckdock instructions',
    resume: false,
  })
  expect(reqs.findIndex((r) => r.path.endsWith('/synthetic'))).toBeLessThan(
    reqs.findIndex((r) => r.path.endsWith('/prompt')),
  )
  expect(reqs.find((r) => r.path.endsWith('/prompt'))!.body).toEqual({ text: 'hi', files: [] })
})

test('opencode runs a listed slash command through /command; others stay prompts', async () => {
  const { order } = await fakeOpencode('bypass', '/hello duck')
  expect(order).toEqual(['checkpoint', 'title', 'thinking', 'assistant_text', 'context', 'turn_complete'])
  expect((await fakeOpencode('bypass', '/nope x')).order).toEqual([
    'checkpoint',
    'title',
    'pending',
    'thinking',
    'tool_call',
    'tool_result',
    'context',
    'thinking',
    'assistant_text',
    'context',
    'turn_complete',
  ])
  const bad = await fakeOpencode('bypass', '/hello other')
  expect(bad.order).toEqual(['checkpoint', 'error', 'turn_complete'])
  expect(bad.log[0]).toMatchObject({ message: expect.stringContaining('POST /api/session/ses_fake/command: 400') })
})

test("opencode ask: the approval, under the permission's own id, is answered once", async () => {
  const { log, reqs } = await fakeOpencode('ask')
  expect(log.filter((e) => e.type === 'approval_request')).toEqual([
    {
      type: 'approval_request',
      id: 'per_15394c1e5001LFXL2A8QTumqfw',
      tool: 'shell',
      input: { command: 'echo duckdock-probe', patterns: ['echo duckdock-probe'], metadata: undefined },
      always: "shell matching echo * until this chat's agent stops",
      prefix: ['echo'],
    },
  ])
  expect(reqs.filter((r) => r.path.includes('/permission/')).map((r) => r.body)).toEqual([{ decision: 'once' }])
  // Else a deny rule holds nothing in bypass, or ends the turn: a reject with no message does.
  const check = (c: DeniedCall) => ((c.input as { command: string }).command.startsWith('echo') ? 'no echo' : undefined)
  const no = await fakeOpencode('bypass', 'hi', { denied: { check, lines: [] } })
  expect(no.reqs.flatMap((r) => (r.path.includes('/permission/') ? [r.body] : []))).toEqual([
    { decision: 'reject', message: 'no echo' },
  ])
  expect(no.log.filter((e) => e.type === 'approval_request')).toEqual([])
})

// An ask or a form opencode closed itself (its own TUI answered it, an interrupt rejected it) closes in the chat; duckdock
// sends no reply of its own.
test('opencode: an ask or a form closed elsewhere is closed, unanswered or allowed', async () => {
  const { log, reqs } = await fakeOpencode('ask', 'withdraw', { hold: 3 })
  expect(
    log.filter((e) => e.type !== 'turn_complete' && e.type !== 'approval_request' && e.type !== 'question'),
  ).toEqual([
    { type: 'ask_closed', id: 'per_a' },
    { type: 'ask_closed', id: 'per_b', allowed: true }, // opencode's own allow: the call runs
    { type: 'ask_closed', id: 'frm_w' },
  ])
  expect(reqs.filter((r) => r.path.includes('/permission/') || r.path.includes('/form/'))).toEqual([])
})

// shell asks external_directory, then shell, both under one tool call (source.id): each is its own approval.
test('opencode: two asks of one tool call stay apart, one after the other and both at once', async () => {
  for (const [text, hold] of [
    ['seq', 1],
    ['par', 2],
  ] as const) {
    const { log, reqs } = await fakeOpencode('ask', text, { hold })
    expect(log.filter((e) => e.type === 'approval_request').map((e) => e.id)).toEqual(['per_out', 'per_sh'])
    expect(
      reqs
        .filter((r) => r.path.includes('/permission/'))
        .map((r) => r.path.split('/')[5])
        .sort(),
    ).toEqual(['per_out', 'per_sh'])
    expect(log.at(-1)!.type).toBe('turn_complete')
  }
})

test('opencode always: kept by the adapter, which answers matching asks once; never stored in opencode', async () => {
  const replies = (reqs: { path: string; body: any }[]) =>
    reqs.filter((r) => r.path.includes('/permission/')).map((r) => `${r.path.split('/')[5]} ${r.body.decision}`)
  const first = await fakeOpencode('ask', 'twice', { decide: 'always' })
  expect(first.log.filter((e) => e.type === 'approval_request').map((e) => e.id)).toEqual(['per_a']) // echo b matches echo *
  expect(replies(first.reqs)).toEqual(['per_a once', 'per_b once'])
  const again = await fakeOpencode('ask', 'twice', { resume: 'ses_fake' }) // a new agent asks again
  expect(again.log.filter((e) => e.type === 'approval_request').map((e) => e.id)).toEqual(['per_a', 'per_b'])
  // The only rules sent are duckdock's own: at the session's create, or replacing them on resume.
  for (const r of [...first.reqs, ...again.reqs].filter((r) => r.body?.permissions))
    expect(r.body.permissions).toEqual(opencodeRules('ask'))
  expect(again.reqs.filter((r) => r.method === 'PATCH')).toHaveLength(1)
  expect(first.reqs.filter((r) => r.method === 'PATCH')).toEqual([])
})

test("opencode ticket_edit: its ask carries the call's arguments, for hostd's read and the diff", async () => {
  const { log } = await fakeOpencode('ask', 'edit')
  expect(log.find((e) => e.type === 'approval_request')).toMatchObject({
    id: 'per_ed',
    tool: 'duckdock_ticket_edit',
    input: { key: 'DD-74', title: 'New', body: 'Kind: code' },
  })
})

test('opencode never: rejected, and so is a later ask the same patterns cover, unasked', async () => {
  const { log, reqs } = await fakeOpencode('ask', 'twice', { decide: 'never' })
  expect(log.filter((e) => e.type === 'approval_request').map((e) => e.id)).toEqual(['per_a']) // echo b matches echo *
  expect(
    reqs.filter((r) => r.path.includes('/permission/')).map((r) => `${r.path.split('/')[5]} ${r.body.message}`),
  ).toEqual(['per_a why', 'per_b undefined']) // a reject without the reason ends the turn
})

test('opencode: an ask not of its shape is rejected, so its turn never waits on it, and is an error in the chat', async () => {
  const { log, reqs } = await fakeOpencode('ask', 'odd')
  expect(
    reqs.filter((r) => r.path.includes('/permission/')).map((r) => `${r.path.split('/')[5]} ${r.body.decision}`),
  ).toEqual(['per_odd reject'])
  expect(log.filter((e) => e.type === 'approval_request')).toEqual([])
  expect(log.some((e) => e.type === 'error' && e.message.includes('opencode event'))).toBe(true)
})

// opencode lists nothing until the location has loaded: the listing and the chat both wait (readyCommands).
test('opencode commands wait for the location: listed after it loads; still loading past the bound is an error, not an empty list', async () => {
  const binary = await fakeBin()
  const names = ['init', 'review', 'jsonhi', 'hello']
  expect(
    (
      await withFake('fake-opencode.ts', () =>
        listOpencodeCommands({ cwd: tmpdir(), binary, env: { FAKE_OPENCODE_LATE: '2' } }),
      )
    ).map((c) => c.name),
  ).toEqual(names)
  const was = { ...commandLimits }
  commandLimits.readyMs = 600
  try {
    await expect(
      withFake('fake-opencode.ts', () =>
        listOpencodeCommands({ cwd: tmpdir(), binary, env: { FAKE_OPENCODE_LATE: '1000' } }),
      ),
    ).rejects.toThrow(STILL_LOADING)
  } finally {
    Object.assign(commandLimits, was)
  }
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env: { FAKE_OPENCODE_LATE: '1' },
      permission: 'bypass',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  try {
    expect((await a.commands!()).map((c) => c.name)).toEqual(names) // the chat's own menu, right after start
  } finally {
    await a.stop()
  }
})

test('opencode: a slash command as the very first message waits for the list and goes through /command', async () => {
  const binary = await fakeBin()
  const log: AdapterEvent[] = []
  const ended = Promise.withResolvers<void>()
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env: { FAKE_OPENCODE_LATE: '2' },
      permission: 'bypass',
      emit: (e) => (log.push(e), e.type === 'turn_complete' && ended.resolve()),
      beforeTool: async () => {},
    }),
  )
  try {
    void a.send('/hello duck') // nothing listed yet; the fake refuses a command sent as a prompt
    await ended.promise
    expect(log.map((e) => e.type)).toEqual(['title', 'thinking', 'assistant_text', 'context', 'turn_complete'])
  } finally {
    await a.stop()
  }
})

// Interrupted while a "/name" message waits for the list: the wait ends, nothing is posted, the turn ends. The listing
// itself goes on (bounded by readyMs) for the next send.
test('opencode: an interrupt during the command-list wait cancels the send', async () => {
  const binary = await fakeBin()
  const dir = await temp()
  const env = { FAKE_OPENCODE_LATE: '100000', FAKE_OPENCODE_LOG: join(dir, 'log') }
  const reqs = () => jsonl(env.FAKE_OPENCODE_LOG)
  const log: AdapterEvent[] = []
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      permission: 'bypass',
      emit: (e) => void log.push(e),
      beforeTool: async () => {},
    }),
  )
  try {
    void a.send('/hello duck')
    await until(async () => (await reqs()).some((r) => r.path === '/api/command'), 10_000, 'the command list request')
    await a.interrupt()
    await Bun.sleep(commandLimits.stepMs * 3)
    const after = (await reqs()).slice((await reqs()).findIndex((r) => r.path.endsWith('/interrupt')) + 1)
    expect(after.filter((r) => r.method === 'POST')).toEqual([]) // nothing sent
    expect(log.filter((e) => e.type === 'turn_complete')).toHaveLength(1)
  } finally {
    await a.stop()
  }
})

// The listing outlives a cancelled send: the next "/name" right after the interrupt still goes to /command.
test('opencode: a slash command sent right after an interrupt in the command-list wait goes through /command', async () => {
  const binary = await fakeBin()
  const dir = await temp()
  const env = { FAKE_OPENCODE_LATE: '3', FAKE_OPENCODE_LOG: join(dir, 'log') }
  const reqs = () => jsonl(env.FAKE_OPENCODE_LOG)
  const log: AdapterEvent[] = []
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      permission: 'bypass',
      emit: (e) => void log.push(e),
      beforeTool: async () => {},
    }),
  )
  try {
    void a.send('/hello duck')
    await until(async () => (await reqs()).some((r) => r.path === '/api/command'), 10_000, 'the command list request')
    await a.interrupt()
    void a.send('/hello duck')
    await until(() => log.some((e) => e.type === 'assistant_text'), 10_000, "the command's turn")
    const sent = (await reqs()).filter((r) => r.method === 'POST' && /\/(command|prompt)$/.test(r.path))
    expect(sent).toEqual([
      { method: 'POST', path: '/api/session/ses_fake/command', body: { name: 'hello', text: 'duck', files: [] } },
    ])
    expect(log.filter((e) => e.type === 'error')).toEqual([])
  } finally {
    await a.stop()
  }
})

// No command list to be had (the endpoint missing here): a message starting with "/" still goes, as a prompt.
test('opencode: without a command list, text starting with / is sent as a prompt', async () => {
  const binary = await fakeBin()
  const log: AdapterEvent[] = []
  const ended = Promise.withResolvers<void>()
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env: { FAKE_OPENCODE_NOCMD: '1' },
      permission: 'bypass',
      emit: (e) => (log.push(e), e.type === 'turn_complete' && ended.resolve()),
      beforeTool: async () => {},
    }),
  )
  try {
    void a.send('/tmp/example.ts please explain')
    await ended.promise
    expect(log.map((e) => e.type)).toEqual([
      'title',
      'pending',
      'thinking',
      'tool_call',
      'tool_result',
      'context',
      'thinking',
      'assistant_text',
      'context',
      'turn_complete',
    ])
  } finally {
    await a.stop()
  }
})

test('opencode: the default model is sent as the model it stands for, after another one and on resume', async () => {
  const binary = await fakeBin()
  const dir = await temp()
  const env = { FAKE_OPENCODE_LOG: join(dir, 'log') }
  const models = async () =>
    (await jsonl(env.FAKE_OPENCODE_LOG))
      .filter((r) => r.method === 'POST' && r.path.endsWith('/model'))
      .map((r) => r.body.model)
  const a = await withFake('fake-opencode.ts', () =>
    opencode({ cwd: tmpdir(), binary, env, permission: 'ask', emit() {}, beforeTool: async () => {} }),
  )
  try {
    await a.configure!({ model: 'opencode/beam-free' })
    await a.configure!({})
    await a.configure!({ effort: 'high' })
  } finally {
    await a.stop()
  }
  const big = { providerID: 'opencode', id: 'big-pickle' }
  expect(await models()).toEqual([{ providerID: 'opencode', id: 'beam-free' }, big, { ...big, variant: 'high' }])
  const b = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      resume: 'ses_fake',
      permission: 'ask',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  await b.stop()
  expect((await models()).at(-1)).toEqual(big)
})

test('opencode: the agent option goes on create, a change to /agent (default: the one listed first), and on resume', async () => {
  const binary = await fakeBin()
  const dir = await temp()
  const env = { FAKE_OPENCODE_LOG: join(dir, 'log') }
  const reqs = async () => (await jsonl(env.FAKE_OPENCODE_LOG)).filter((r) => r.method === 'POST')
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      options: { agent: 'plan' },
      permission: 'ask',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  try {
    await a.configure!({ options: { agent: 'plan' } }) // unchanged: no switch
    await a.configure!({})
    await a.configure!({ options: { agent: 'plan' } })
  } finally {
    await a.stop()
  }
  const r = await reqs()
  expect(r.find((x) => x.path === '/api/session')?.body.agent).toBe('plan')
  expect(r.filter((x) => x.path.endsWith('/agent')).map((x) => x.body.agent)).toEqual(['build', 'plan'])
  const b = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      resume: 'ses_fake',
      options: { agent: 'plan' },
      permission: 'ask',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  await b.stop()
  expect((await reqs()).filter((x) => x.path.endsWith('/agent')).at(-1)?.body.agent).toBe('plan')
  // cleared while stopped: the resume sends the default back (the session kept plan)
  const c = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      resume: 'ses_fake',
      permission: 'ask',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  await c.stop()
  expect((await reqs()).filter((x) => x.path.endsWith('/agent')).at(-1)?.body.agent).toBe('build')
})

test('opencode: a failed codemode script is an error, its shell exit status too', () => {
  const st = newState('s')
  const ev = (id: string, metadata: object) => ({
    type: 'session.tool.success',
    data: { sessionID: 's', id, content: [{ type: 'text', text: 'x' }], metadata },
  })
  expect(
    [ev('e1', { error: true }), ev('e2', { error: false }), ev('e3', { exit: 2 }), ev('e4', {})]
      .flatMap((e) => mapOpencodeEvent(e, st))
      .map((e) => e.type === 'tool_result' && e.isError),
  ).toEqual([true, false, true, false])
})

test("opencode's wildcard, as its own util/wildcard.ts", () => {
  expect(
    ['echo *', 'echo *', 'echo *', '/a/*', 'git ?tatus', 'a.b'].map((p, i) =>
      wildcard(p, ['echo hi', 'echo', 'echoes', '/a/b/c', 'git status', 'axb'][i]!),
    ),
  ).toEqual([true, true, false, true, true, false])
  expect(granted([{ action: 'shell', pattern: 'echo *' }], { action: 'shell', resources: ['echo a', 'echo b'] })).toBe(
    true,
  )
  expect(granted([{ action: 'shell', pattern: 'echo *' }], { action: 'shell', resources: ['echo a', 'rm x'] })).toBe(
    false,
  )
  expect(granted([{ action: 'shell', pattern: 'echo *' }], { action: 'edit', resources: ['echo a'] })).toBe(false)
  expect(granted([{ action: 'shell', pattern: '*' }], { action: 'shell', resources: [] })).toBe(false)
})

test("opencode: the answer and its reasoning as they are written are deltas, a block by message and ordinal; another session's stay out", () => {
  const st = newState('s1')
  const ev = (type: string, data: object) => mapOpencodeEvent({ type, data: { sessionID: 's1', ...data } }, st)
  expect(ev('session.text.delta', { assistantMessageID: 'msg_1', ordinal: 0, delta: 'Blue' })).toEqual([
    { type: 'delta', kind: 'text', id: 'msg_1:0', chunk: 'Blue' },
  ])
  expect(ev('session.reasoning.delta', { assistantMessageID: 'msg_1', ordinal: 0, delta: 'User wants' })).toEqual([
    { type: 'delta', kind: 'thinking', id: 'r:msg_1:0', chunk: 'User wants' },
  ])
  expect(ev('session.text.delta', { assistantMessageID: 'msg_1', ordinal: 0, delta: '' })).toEqual([])
  expect(
    mapOpencodeEvent(
      { type: 'session.text.delta', data: { sessionID: 's2', assistantMessageID: 'm', ordinal: 0, delta: 'x' } },
      st,
    ),
  ).toEqual([])
})

test('opencode compact: its own execution ends the turn', async () => {
  const { log, reqs } = await fakeOpencode('bypass', '/compact')
  const model = 'opencode/big-pickle' // the summary's own call is billed
  expect(log).toEqual([
    { type: 'notice', kind: 'compact', text: '' },
    {
      type: 'turn_complete',
      costUsd: 0,
      model,
      usage: [{ model, costUsd: 0, tokens: { in: 575, out: 121, cacheRead: 5248, cacheWrite: 0 } }],
    },
  ])
  expect(reqs.find((r) => r.path.endsWith('/compact'))!.body).toEqual({})
})

test('opencode interrupts a compaction loop and closes the turn', async () => {
  const { log, reqs } = await fakeOpencode('bypass', 'loop') // 5 automatic compactions are sent; the 3rd trips it
  expect(log).toEqual([
    { type: 'error', message: expect.stringContaining('opencode: JSON Parse error') }, // the stream survives it
    ...Array(3).fill({ type: 'notice', kind: 'compact', text: '' }),
    { type: 'error', message: COMPACTION_LOOP },
    ...Array(2).fill({ type: 'notice', kind: 'compact', text: '' }), // the fake sends all 5
    { type: 'turn_complete', costUsd: 0 },
  ])
  expect(reqs.some((r) => r.path.endsWith('/interrupt'))).toBe(true)
})

test("opencode passes an HTTP error's body and serve's stderr lines whole, a secret across the old cut included", async () => {
  // the error body echoes the command's text: K straddles the 200 characters an earlier version kept
  const bad = await fakeOpencode('bypass', `/hello ${'x'.repeat(165)}${K}`)
  expect((bad.log[0] as { message: string }).message).toContain(K)
  const spawn = Bun.spawn
  const binary = await fakeBin()
  // K starts serve's stderr, 2017 characters long: a 2000-character tail would start inside it
  const fake = spyOn(Bun, 'spawn').mockImplementation(((_: string[], o: any) =>
    spawn(
      [process.execPath, '-e', `console.error(${JSON.stringify(`${K}${'x'.repeat(1990)}`)}); process.exit(1)`],
      o,
    )) as any)
  try {
    const e = await opencode({
      cwd: tmpdir(),
      binary,
      permission: 'bypass',
      emit: () => {},
      beforeTool: async () => {},
    }).catch((x: Error) => x)
    expect((e as Error).message).toContain(K)
  } finally {
    fake.mockRestore()
  }
})

test("opencode retries a start that hit a locked opencode.db, and reports serve's stderr", async () => {
  const spawn = Bun.spawn
  let n = 0
  const binary = await fakeBin()
  const failing = (msg: string) => [process.execPath, '-e', `console.error(${JSON.stringify(msg)}); process.exit(1)`]
  const fake = spyOn(Bun, 'spawn').mockImplementation(((_: string[], o: any) =>
    spawn(
      ++n === 1
        ? failing('Error: database is locked')
        : [process.execPath, join(import.meta.dir, 'fixtures/fake-opencode.ts')],
      o,
    )) as any)
  try {
    const a = await opencode({
      cwd: tmpdir(),
      binary,
      permission: 'bypass',
      emit: () => {},
      beforeTool: async () => {},
    })
    expect(n).toBe(2)
    await a.stop()
    fake.mockImplementation(((_: string[], o: any) => spawn(failing('boom: bad config'), o)) as any)
    await expect(
      opencode({ cwd: tmpdir(), binary, permission: 'bypass', emit: () => {}, beforeTool: async () => {} }),
    ).rejects.toThrow('did not start\nboom: bad config')
  } finally {
    fake.mockRestore()
  }
})

test('opencode drops an over-long stderr line to its newline: no later piece of it reaches the error', async () => {
  const spawn = Bun.spawn
  const binary = await fakeBin()
  // the line's first 64 KB and a secret's start, then the secret's end and the newline in a later write
  const js = `process.stderr.write("x".repeat(65536) + "PREFIX-SENSITIVE-"); setTimeout(() => (process.stderr.write("SUFFIX\\nlast line\\n"), setTimeout(() => process.exit(1), 100)), 200)`
  const fake = spyOn(Bun, 'spawn').mockImplementation(((_: string[], o: any) =>
    spawn([process.execPath, '-e', js], o)) as any)
  try {
    const e = await opencode({
      cwd: tmpdir(),
      binary,
      permission: 'bypass',
      emit: () => {},
      beforeTool: async () => {},
    }).catch((x: Error) => x)
    expect((e as Error).message).toContain('last line')
    expect((e as Error).message).not.toContain('SUFFIX')
  } finally {
    fake.mockRestore()
  }
})

// GET /api/integration (2.2.5): the env a key goes in, a login of its own, what this env and opencode's store connect.
test('opencode integrations: env names, own login, connections', () => {
  const x = (id: string, methods: unknown[], connections: unknown[] = []) => ({
    id,
    name: id.toUpperCase(),
    methods,
    connections,
  })
  expect(
    opencodeProviders(
      parse(
        OC.integrations,
        {
          data: [
            x(
              'deepseek',
              [{ type: 'key' }, { type: 'env', names: ['DEEPSEEK_API_KEY'] }],
              [{ type: 'env', name: 'DEEPSEEK_API_KEY' }],
            ),
            x(
              'github-copilot',
              [
                { type: 'env', names: ['GITHUB_TOKEN'] },
                { id: 'device', type: 'oauth', label: 'Login' },
              ],
              [{ type: 'credential' }],
            ),
            x('claude-agent', [{ id: 'claude-login', type: 'external', label: 'Claude Code login' }]),
          ],
        },
        'opencode integrations',
      ).data,
    ),
  ).toEqual([
    { id: 'deepseek', name: 'DEEPSEEK', env: ['DEEPSEEK_API_KEY'], login: false, via: 'DEEPSEEK_API_KEY' },
    { id: 'github-copilot', name: 'GITHUB-COPILOT', env: ['GITHUB_TOKEN'], login: true, saved: true },
    { id: 'claude-agent', name: 'CLAUDE-AGENT', env: [], login: true },
  ])
})

test('opencode auth list --format json', async () => {
  const f = (n: string) => Bun.file(join(import.meta.dir, 'fixtures', n)).text()
  expect(opencodeAuthOf(await f('opencode-v2-auth-none.json'))).toMatchObject({
    auth: 'missing',
    detail: expect.stringContaining('opencode auth login'),
    info: [
      ['credentials', '0'],
      ['envKeys', '0'],
    ],
  })
  expect(opencodeAuthOf(await f('opencode-v2-auth-env.json'))).toEqual({
    auth: 'ok',
    detail: 'Anthropic',
    info: [
      ['credentials', '0'],
      ['envKeys', '1'],
      ['provider', 'Anthropic'],
    ],
  })
  expect(opencodeAuthOf('[{"id":"x","name":"X","connections":[{"type":"credential"}]}]')).toMatchObject({
    auth: 'ok',
    info: [
      ['credentials', '1'],
      ['envKeys', '0'],
      ['provider', 'X'],
    ],
  })
  expect(opencodeAuthOf('error: boom')).toEqual({ auth: 'unknown', detail: 'error: boom' })
})

test("opencode models -> models: variants as efforts, the default marked, never a provider's settings", async () => {
  const ms = opencodeModels(
    (await fixture('opencode-v2-models.json')).data,
    (await fixture('opencode-v2-model-default.json')).data,
    (await fixture('opencode-v2-providers.json')).data,
  )
  expect(ms).toHaveLength(10)
  expect(ms[0]).toEqual({
    id: 'opencode/big-pickle',
    name: 'Big Pickle',
    provider: 'OpenCode',
    efforts: [],
    isDefault: true,
  })
  expect(ms.find((m) => m.id === 'opencode/beam-free')?.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  expect(ms.filter((m) => m.isDefault)).toHaveLength(1)
  expect(JSON.stringify(ms)).not.toContain('apiKey')
  expect(opencodeModels([{ providerID: 'p', id: 'off', name: 'Off', enabled: false, variants: [] }], null, [])).toEqual(
    [],
  )
})

test('opencode listModels waits for the models that come late, and takes the default, the providers and the agents', async () => {
  const binary = await fakeBin()
  const { models: ms, options } = await withFake('fake-opencode.ts', () =>
    listOpencodeModels({ cwd: tmpdir(), binary }),
  )
  expect(ms).toHaveLength(10)
  expect(ms.filter((m) => m.isDefault).map((m) => m.id)).toEqual(['opencode/big-pickle'])
  // primary, visible agents only
  expect(options).toEqual([
    {
      id: 'agent',
      name: 'Agent',
      default: 'build',
      values: [
        {
          id: 'build',
          name: 'Build',
          description: 'The default agent. Executes tools based on configured permissions.',
        },
        { id: 'plan', name: 'Plan', description: 'Plan mode. Disallows all edit tools.' },
      ],
    },
  ])
})

test("opencode usage: OpenRouter key credits only with a key in duckdock's env", async () => {
  expect(await opencodeListUsage({ cwd: tmpdir() })).toEqual({ windows: [], error: 'no usage API for opencode' })
  expect(openrouterUsage({ data: { limit: 20, limit_remaining: 7.5, usage: 12.5 } })).toEqual({
    windows: [],
    credits: { used: 12.5, limit: 20, balance: '7.50', currency: 'USD', source: 'openrouter' },
  })
  expect(openrouterUsage({ data: { limit: null, limit_remaining: null, usage: 3 } }).credits).toEqual({
    used: 3,
    limit: null,
    currency: 'USD',
    source: 'openrouter',
  })
})

describe('diffs', () => {
  test("opencode: edit's metadata.files patch, write's content", async () => {
    const evs = await lines('opencode-v2-edit.jsonl')
    const st = newState(evs.find((e) => e.type === 'session.execution.started')!.data.sessionID)
    const es = evs.flatMap((e) => mapOpencodeEvent(e, st))
    expect(es.filter((e) => e.type === 'tool_result' && e.diff)).toMatchObject([
      {
        diff: [
          { path: '/tmp/proj/b.txt', write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+hello', '+world'] }] },
        ],
      },
      { diff: [{ path: '/tmp/proj/a.txt', hunks: [edit] }] },
    ])
    expect(rows(es)).toEqual([
      ['read', 'Read', '/tmp/proj/a.txt', ''],
      ['edit', 'Update', '/tmp/proj/a.txt:3', '+1 -1'],
      ['edit', 'Write', '/tmp/proj/b.txt:1', '+2 -0'],
    ])
  })
})

describe('questions', () => {
  test("opencode: its question tool's form is a question; an answer is replied, a decline cancels it", async () => {
    const q = {
      type: 'question' as const,
      id: 'frm_19a7eb05a001SoDTjAs4R4qMaA',
      questions: [
        {
          ...{ form: true as const, header: 'Color preference' },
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

  test("opencode: an interrupt cancels the chat's open form and closes its question", async () => {
    const { events, reqs } = await opencodeAsks('interrupt')
    const q = events.find((e) => e.type === 'question')!
    expect(events.filter((e) => e.type === 'ask_closed')).toEqual([{ type: 'ask_closed', id: 'id' in q ? q.id : '' }])
    expect(reqs.map((r) => r.method)).toEqual(['DELETE'])
  })
})

describe('todos', () => {
  test('opencode todowrite -> its call, then todos once it succeeded (cancelled counts as done); a failed one: none', async () => {
    const st = newState('ses_1')
    const es = (await lines('opencode-v2-todos.jsonl')).flatMap((m) => mapOpencodeEvent(m, st))
    expect(es[1]).toMatchObject({ type: 'tool_call', name: 'todowrite' })
    expect(kinds(es)).toEqual(['tool_call', 'tool_result', 'todos', 'tool_call', 'tool_result'])
    expect(todos(es)).toEqual([
      {
        type: 'todos',
        items: [
          { text: 'Find the handler', status: 'done' },
          { text: 'Fix the guard', status: 'active' },
          { text: 'Old idea', status: 'done' },
          { text: 'Run the tests', status: 'pending' },
        ],
      },
    ])
  })
})

// The next-message suggestion: a /generate after a completed turn, its tokens on the next turn's usage.
async function suggesting(o: Partial<AdapterStart>, env: Record<string, string> = {}) {
  const spawn = Bun.spawn
  const logFile = join(await temp(), 'log')
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], so: any) =>
    argv[0] === 'sh'
      ? spawn(argv, so)
      : spawn([process.execPath, join(import.meta.dir, 'fixtures/fake-opencode.ts')], {
          ...so,
          env: { ...so.env, ...env, FAKE_OPENCODE_LOG: logFile },
        })) as any)
  const log: AdapterEvent[] = []
  try {
    const a = await opencode({
      cwd: tmpdir(),
      binary: await fakeBin(),
      permission: 'bypass',
      emit: (e) => void log.push(e),
      beforeTool: async () => {},
      ...o,
    })
    const paths = async () =>
      (await Bun.file(logFile).text())
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as { path: string }).path)
    const ends = (n: number) => until(() => log.filter((e) => e.type === 'turn_complete').length === n)
    return { a, log, paths, ends }
  } finally {
    fake.mockRestore()
  }
}

test('opencode suggests the next message after a completed turn; the next turn bills its tokens', async () => {
  const { a, log, ends } = await suggesting({ suggest: () => true })
  try {
    void a.send('hi')
    await ends(1)
    expect(await until(() => log.find((e) => e.type === 'suggestion'))).toEqual({
      type: 'suggestion',
      text: 'Run the tests',
    })
    const first = log.find((e) => e.type === 'turn_complete') as Extract<AdapterEvent, { type: 'turn_complete' }>
    const m = first.usage!.at(-1)!
    void a.send('hang')
    await Bun.sleep(100)
    await a.interrupt()
    await ends(2)
    expect((log.filter((e) => e.type === 'turn_complete')[1] as typeof first).usage).toEqual([
      { model: m.model, tokens: { in: 20, out: 5, cacheRead: 80, cacheWrite: 0 }, costUsd: 0.01 },
    ])
  } finally {
    await a.stop()
  }
})

test('opencode: a send drops a running suggestion; the switch off or a read-only chat asks for none', async () => {
  const slow = await suggesting({ suggest: () => true }, { FAKE_OPENCODE_GENERATE_MS: '2000' })
  try {
    void slow.a.send('hi')
    await slow.ends(1)
    await until(async () => (await slow.paths()).some((p) => p.endsWith('/generate')))
    void slow.a.send('hang')
    await Bun.sleep(2500)
    expect(slow.log.some((e) => e.type === 'suggestion')).toBe(false)
  } finally {
    await slow.a.stop()
  }
  for (const o of [{ suggest: () => false }, { suggest: () => true, readOnly: true }]) {
    const { a, paths, ends } = await suggesting(o)
    try {
      void a.send('hi')
      await ends(1)
      await Bun.sleep(100)
      expect((await paths()).some((p) => p.endsWith('/generate'))).toBe(false)
    } finally {
      await a.stop()
    }
  }
})
