import { afterEach, expect, test } from 'bun:test'

import { fakeCalls } from '../adapters/fake.ts'
import { CODEX_PLAN, type Project, type Session, type SessionEvent, type Workspace } from '../protocol.ts'
import { chat, cleanup, client, manual, start, temp, types, until, waitStatus } from './hostd-harness.ts'

afterEach(async () => {
  fakeCalls.length = 0
  await cleanup()
})

test('a completed Codex plan survives hostd restart and implements once in a new turn', async () => {
  const home = await temp(),
    m = manual(),
    first = await start(home, m.factory),
    c0 = await client(first.path)
  const s = await chat(c0, await temp(), 'folder', { agent: 'codex' })
  await c0.call('session.send', { session: s.id, text: 'plan it' })
  m.emit({ type: 'turn_complete', proposal: { id: 'p', text: '1. Check the result.' } })
  expect((await waitStatus(c0, s.id, 'needs-approval')).approval).toMatchObject({ id: 'p', tool: CODEX_PLAN })
  c0.close()
  await first.stop()

  const c = await client((await start(home, m.factory)).path)
  expect(await waitStatus(c, s.id, 'needs-approval')).toMatchObject({ plan: true, approval: { id: 'p' } })
  const approve = { session: s.id, id: 'p', decision: 'allow', message: 'check twice' }
  await c.call('session.approve', approve)
  await expect(c.call('session.approve', approve)).rejects.toThrow('no pending approval')
  expect(m.seen.sends).toEqual(['plan it', 'Implement this plan:\n\n1. Check the result.\n\ncheck twice'])
  expect(m.seen.starts.at(-1)?.plan).toBeUndefined()
  expect((await waitStatus(c, s.id, 'working')).plan).toBeUndefined()
  const events = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(types(events).slice(-4)).toEqual(['approval_request', 'turn_end', 'approval_resolved', 'turn_start'])
  c.close()
})

test('a Codex plan whose implementation fails to send leaves the chat in plan mode', async () => {
  const home = await temp(),
    m = manual(),
    first = await start(home, m.factory),
    c0 = await client(first.path)
  const s = await chat(c0, await temp(), 'folder', { agent: 'codex' })
  await c0.call('session.send', { session: s.id, text: 'plan it' })
  m.emit({ type: 'turn_complete', proposal: { id: 'p', text: '1. Check the result.' } })
  await waitStatus(c0, s.id, 'needs-approval')
  c0.close()
  await first.stop()

  const c = await client((await start(home, () => Promise.reject(new Error('no agent')))).path)
  await waitStatus(c, s.id, 'needs-approval')
  await expect(c.call('session.approve', { session: s.id, id: 'p', decision: 'allow' })).rejects.toThrow('no agent')
  expect(await waitStatus(c, s.id, 'error')).toMatchObject({ plan: true })
  c.close()
})

test('a message sent while a Codex plan waits declines the plan and opens a turn, live and after a restart', async () => {
  const home = await temp(),
    m = manual()
  let h = await start(home, m.factory),
    c = await client(h.path)
  const s = await chat(c, await temp(), 'folder', { agent: 'codex' })
  for (const [i, restart] of [false, true].entries()) {
    await c.call('session.send', { session: s.id, text: `plan ${i}` })
    m.emit({ type: 'turn_complete', proposal: { id: `p${i}`, text: '1. Check the result.' } })
    await waitStatus(c, s.id, 'needs-approval')
    if (restart) {
      c.close()
      await h.stop()
      h = await start(home, m.factory)
      c = await client(h.path)
      await waitStatus(c, s.id, 'needs-approval')
    }
    await c.call('session.send', { session: s.id, text: `other ${i}` })
    expect(await waitStatus(c, s.id, 'working')).toMatchObject({ plan: true })
    const events = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
    expect(types(events).slice(-3)).toEqual(['approval_resolved', 'user', 'turn_start'])
    m.emit({ type: 'turn_complete' })
    await waitStatus(c, s.id, 'idle')
  }
  c.close()
})

test('a Codex plan can be revised or handed off while its source stays in plan mode', async () => {
  const m = manual(),
    c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder', { agent: 'codex' })
  await c.call('session.send', { session: s.id, text: 'plan it' })
  m.emit({ type: 'turn_complete', proposal: { id: 'p', text: '1. Check the result.' } })
  await waitStatus(c, s.id, 'needs-approval')
  await c.call('session.approve', { session: s.id, id: 'p', decision: 'deny', message: 'smaller steps' })
  expect(m.seen.sends).toEqual(['plan it', 'smaller steps'])
  expect((await waitStatus(c, s.id, 'working')).plan).toBe(true)

  m.emit({ type: 'turn_complete', proposal: { id: 'p2', text: '1. Inspect.\n2. Check.' } })
  await waitStatus(c, s.id, 'needs-approval')
  const target = await c.call<Session>('session.create', { workspace: s.workspace.id, agent: 'claude', from: s.id })
  await c.call('session.approve', { session: s.id, id: 'p2', decision: 'deny', to: target.id })
  const source = await waitStatus(c, s.id, 'idle')
  expect(source.plan).toBe(true)
  expect(source.approval).toBeUndefined()
  expect(m.seen.sends).toEqual(['plan it', 'smaller steps'])

  // To a copy on another host, which this one cannot see: only a deny hands it off, and the plan names it.
  await c.call('session.send', { session: s.id, text: 'again' })
  m.emit({ type: 'turn_complete', proposal: { id: 'p3', text: '1. Go.' } })
  await waitStatus(c, s.id, 'needs-approval')
  await expect(
    c.call('session.approve', { session: s.id, id: 'p3', decision: 'allow', to: 'far1', host: 'b' }),
  ).rejects.toMatchObject({ kind: 'stale' })
  await c.call('session.approve', { session: s.id, id: 'p3', decision: 'deny', to: 'far1', host: 'b' })
  await waitStatus(c, s.id, 'idle')
  const events = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(events.findLast((e) => e.type === 'approval_resolved')).toMatchObject({ to: 'far1', host: 'b' })
  c.close()
})

test('plan mode: on by default, host setting and project override, configure, and the agent leaving it', async () => {
  const c = await client((await start(await temp())).path)
  const project = await c.call<Project>('project.add', { path: await temp() })
  const ws = await c.call<Workspace>('workspace.create', { project: project.id, mode: 'folder' })
  const make = (extra: object = {}) =>
    c.call<Session>('session.create', { workspace: ws.id, agent: 'claude', ...extra })

  const s = await make()
  expect(s.plan).toBe(true)
  expect((await make({ plan: false })).plan).toBeUndefined()
  expect((await make({ agent: 'opencode' })).plan).toBeUndefined()
  await expect(make({ agent: 'opencode', plan: true })).rejects.toThrow('opencode has no plan mode')
  await expect(make({ plan: 'yes' })).rejects.toThrow('plan')

  await c.call('settings.setHost', { patch: { plan: false } })
  expect((await make()).plan).toBeUndefined()
  await c.call('settings.setLocal', { project: project.id, patch: { plan: true } })
  expect((await make()).plan).toBe(true)

  await c.call('session.send', { session: s.id, text: 'a' })
  await waitStatus(c, s.id, 'idle')
  expect(fakeCalls[0]).toEqual({ call: 'start', plan: true })
  expect((await c.call<Session>('session.configure', { session: s.id, plan: false })).plan).toBeUndefined()
  expect(fakeCalls.at(-1)).toEqual({ call: 'configure' })
  expect((await c.call<Session>('session.configure', { session: s.id, plan: true })).plan).toBe(true)
  expect(fakeCalls.at(-1)).toEqual({ call: 'configure', plan: true })

  await c.call('session.send', { session: s.id, text: '!planned' }) // the agent's plan approved
  await until(async () => !(await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.plan)
  c.close()
})

test("session.approve with a message: the agent gets it and the chat shows it as the user's", async () => {
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder', { permission: 'ask' })
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'needs-approval')
  const req = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).find(
    (e) => e.type === 'approval_request',
  ) as { id: string }
  await expect(c.call('session.approve', { session: s.id, id: req.id, decision: 'deny', message: 1 })).rejects.toThrow(
    'message must be a string',
  )
  await c.call('session.approve', { session: s.id, id: req.id, decision: 'deny', message: 'use sqlite' })
  await waitStatus(c, s.id, 'idle')
  const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  const at = evs.findIndex((e) => e.type === 'approval_resolved')
  expect(evs[at + 1]).toMatchObject({ type: 'user', text: 'use sqlite' })
  expect(evs.find((e) => e.type === 'tool_result')).toMatchObject({ output: 'denied: use sqlite' })
  c.close()
})

test('a Codex plan as it is written goes live, and its approval ends it', async () => {
  const m = manual(),
    c = await client((await start(await temp(), m.factory)).path)
  await c.call('settings.setHost', { patch: { stream: true } })
  const s = await chat(c, await temp(), 'folder', { agent: 'codex' })
  await c.call('session.events', { session: s.id, since: 0 }) // subscribes
  await c.call('session.send', { session: s.id, text: 'plan it' })
  const lives = () => c.notes.filter((n) => n.method === 'live' && n.params.session === s.id)
  m.emit({ type: 'delta', kind: 'text', id: 'p', chunk: '1. Check the result.\n' })
  await until(() => lives().length > 0, 2000)
  m.emit({ type: 'delta', kind: 'text', id: 'p', chunk: '2. Late.\n' })
  m.emit({ type: 'turn_complete', proposal: { id: 'p', text: '1. Check the result.' } })
  await waitStatus(c, s.id, 'needs-approval')
  await Bun.sleep(150) // its timer (LIVE_MS 100) went with the turn: what it gained last never goes out
  expect(JSON.stringify(lives())).not.toContain('Late.')
  c.close()
})
