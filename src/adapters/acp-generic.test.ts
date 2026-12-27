// An agent over ACP that duckdock knows nothing of (acp-generic.ts), beside its rows in conformance.test.ts: a start that
// fails, what its words may not do, and its models.
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import { cleanup, temp } from '../hostd/hostd-harness.ts'
import { limits } from '../hostd/limits.ts'
import type { AdapterEvent, AdapterStart } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { module } from './acp-generic.ts'

afterEach(cleanup)

const own = { name: 'Agent', command: [process.execPath, join(import.meta.dir, 'fixtures/fake-acp.ts')] }

async function chat(env: Record<string, string>, o: Partial<AdapterStart> = {}) {
  const got: AdapterEvent[] = [],
    cwd = await temp(),
    file = join(cwd, 'log')
  const a = await module.start({
    ...{ cwd, own, trusted: true, permission: 'bypass', beforeTool: async () => {} },
    ...o,
    env: { ...env, FAKE_ACP_LOG: file },
    emit: (e) => void got.push(e),
  })
  const sent = async (): Promise<any[]> =>
    (await Bun.file(file).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
  return { a, got, sent }
}

// Catches: a hung agent that holds its chat for good; an exit whose reason the human cannot act on; a chat that forgets its
// session because a sign-in ran out, or keeps one that is gone and can never go on.
test('a start that fails ends the chat with its reason, and only a session that is gone is forgotten', async () => {
  const was = limits.acpStartMs
  try {
    for (const [fault, resume, message, gone] of [
      ['silent', 's-1', /^Agent initialize: no answer for 1.5 s: waiting for a browser$/, undefined],
      ['protocol', undefined, /^Agent speaks ACP version 2, duckdock speaks version 1$/, undefined],
      ['stubborn', undefined, /version 2/, undefined],
      ['auth', 's-1', /needs a sign-in\. Run `\/bin\/agent login`/, undefined],
      ['', 'gone', /Internal error/, true],
      ['bare', 's-1', /cannot take an earlier session back/, true],
    ] as const) {
      limits.acpStartMs = fault === 'silent' ? 1500 : was
      const c = await chat({ FAKE_ACP_FAULT: fault }, { resume })
      const sent = Promise.resolve(c.a.send('hi')).then(
        () => 'took',
        () => 'refused',
      )
      const exit = await until(() => c.got.find((e) => e.type === 'exit'))
      expect(exit).toMatchObject({ message: expect.stringMatching(message) })
      expect('resume' in exit! ? exit.resume : undefined).toBe(gone)
      expect(await sent).toBe('refused')
      await c.a.stop()
    }
  } finally {
    limits.acpStartMs = was
  }
})

// Catches: a bypass chat whose agent ends its own plan and edits; an ask chat whose agent takes a mode that asks nothing;
// instructions that never reach the agent, as a command came first; a repository's hooks run in a project nobody trusts; an agent that passes for duckdock's own tool by a title;
// an agent with no plan mode that works in a plan chat; one with no modes and no models that does not start.
test('an unknown agent gets no trust: not without the project’s, not by a title, not in a plan chat it cannot plan in', async () => {
  const untrusted = await chat({}, { trusted: false }).catch((e: Error) => e)
  expect(untrusted).toMatchObject({ message: expect.stringContaining('Trust the project') })

  const c = await chat({}, { permission: 'ask', instructions: 'Be brief.', mcp: { command: 'x', args: [], env: {} } })
  await c.a.send('/init') // a command goes alone, and the instructions with the next message
  await until(() => c.got.some((e) => e.type === 'turn_complete'))
  c.got.length = 0
  void c.a.send('spoof')
  const ask = await until(() => c.got.find((e) => e.type === 'approval_request'))
  expect(ask).toMatchObject({ tool: 'Tool', input: { title: 'mcp__duckdock__feed_read', input: { a: 1 } } })
  c.a.approve((ask as { id: string }).id, 'deny')
  await until(() => c.got.some((e) => e.type === 'turn_complete'))
  const prompts = (await c.sent()).filter((m) => m.method === 'session/prompt')
  expect(prompts[0].params.prompt).toHaveLength(1)
  expect(prompts[1].params.prompt[1].text).toEndWith('Be brief.')
  await c.a.stop()

  // its plan ends only by the human's word, in a bypass chat too, and then in the mode that asks
  for (const allow of [false, true]) {
    const p = await chat({}, { plan: true })
    void p.a.send('leave')
    const out = await until(() => p.got.find((e) => e.type === 'approval_request'))
    expect(out).toMatchObject({ human: true, input: { title: 'Ready to code?' } })
    p.a.approve((out as { id: string }).id, allow ? 'allow' : 'deny')
    const modes = async () =>
      (await p.sent()).flatMap((m) => (m.method === 'session/set_mode' ? [m.params.modeId] : []))
    await until(async () => (await modes()).length === 2)
    expect(await modes()).toEqual(['plan', allow ? 'default' : 'plan'])
    expect(p.got.some((e) => e.type === 'plan' && !e.on)).toBe(allow)
    await p.a.stop()
  }

  const plan = await chat({ FAKE_ACP_FAULT: 'bare' }, { plan: true })
  expect(await until(() => plan.got.find((e) => e.type === 'exit'))).toMatchObject({
    message: expect.stringContaining('has no plan mode'),
  })
  const bare = await chat({ FAKE_ACP_FAULT: 'bare' }, { model: 'picked-before' })
  void bare.a.send('hi')
  await until(() => bare.got.some((e) => e.type === 'turn_complete'))
  expect(bare.got.filter((e) => e.type === 'error' || e.type === 'exit')).toEqual([])
  await bare.a.stop()
})

// Catches: an agent's models or edits read from the wrong field, so the human cannot pick one or approves an edit unseen.
test.each([
  ['gemini', ['auto', 'gemini-2.5-pro'], '/tmp/work-738Spp/yes.txt'],
  ['kimi', ['k-1', 'k-2'], '/tmp/work-jhF9vR/yes.txt'],
])('%s: its models, and an edit whose file and text the ask shows', async (as, ids, file) => {
  const l = await module.listModels({ own, cwd: await temp(), env: { FAKE_ACP_AS: as } })
  expect(l.models.map((m) => m.id)).toEqual(ids)
  expect(l.models.find((m) => m.isDefault)?.id).toBe(ids[0])
  // one that waits for a sign-in says how to: the client's button runs it
  const due = await module
    .listModels({ own, cwd: await temp(), env: { FAKE_ACP_FAULT: 'auth' } })
    .catch((e: Error) => e)
  expect(due).toMatchObject({ login: ['/bin/agent', 'login'] })
  const c = await chat({ FAKE_ACP_AS: as }, { permission: 'ask' })
  void c.a.send('edit')
  const ask = await until(() => c.got.find((e) => e.type === 'approval_request'))
  const input = { file_path: file, content: 'hello\n' }
  expect(ask).toMatchObject({ tool: 'Write', input })
  c.a.approve((ask as { id: string }).id, 'allow')
  await until(() => c.got.some((e) => e.type === 'turn_complete'))
  expect(c.got.find((e) => e.type === 'tool_call')).toMatchObject({ name: 'Write', input })
  expect(c.got.filter((e) => e.type === 'output')).toEqual([]) // Kimi says its input as content
  expect(c.got.find((e) => e.type === 'turn_complete')).not.toHaveProperty('usage.0')
  await c.a.stop()
})
