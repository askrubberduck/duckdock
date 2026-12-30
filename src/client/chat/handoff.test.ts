import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import { HostError, implementPlan } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { until } from '../../test-hostd.ts'
import { createMockClient, mockLimits } from '../mock.ts'
import type { Client } from '../types.ts'
import { type HandoffAt, handoffOf, handoffProject, startHandoff } from './handoff.ts'
import { planOf } from './tools.ts'

// A claude chat whose plan waits, on the mock; calls: what the hand-off sends.
async function planned() {
  mockLimits.speed = 50
  const c = createMockClient(),
    calls: [string, string][] = []
  const call = ((host, m, p) => {
    calls.push([host, m])
    return c.call(host, m, p)
  }) as Client['call']
  const list = (host: string) => c.call(host, 'session.list', {})
  const first = (await list('local')).find((s) => s.agent === 'claude' && s.status === 'idle' && !s.parent)!
  await c.call('local', 'session.send', { session: first.id, text: 'plan logging' })
  const src = await until(async () => (await list('local')).find((s) => s.id === first.id && planOf(s.approval)))
  const h = handoffOf('local', src, planOf(src.approval)!, src.approval!)
  const row = async (host: string, id: string) => (await list(host)).find((s) => s.id === id)
  return { c, call, calls, h, src, list, row }
}

// The plan alone goes: the human's agent, no copy of the chat, none of the source's agent or permission.
test('a plan goes to another agent here, in a new workspace and on another host, with the comment in its one message', async () => {
  const places = [
    ['local', 'chat'],
    ['local', 'workspace'],
    ['server-1', { host: 'server-1', project: asProjectId('') }],
  ] as [string, HandoffAt][]
  for (const [host, place] of places) {
    const x = await planned()
    const far = (await x.c.call(host, 'project.list', {}))[0]!.id
    const at = typeof place === 'object' ? { ...place, project: far } : place
    const to = handoffProject('local', x.src, at)
    const ws = to
      ? (await x.call(to.host, 'workspace.create', { project: to.project, mode: 'worktree' })).id
      : x.src.workspace.id
    expect(planOf((await x.row('local', x.src.id))!.approval)).toBe(x.h.plan) // the place alone starts nothing
    x.calls.length = 0
    const { s, warn } = await startHandoff(x.call, x.h, host, {
      workspace: ws,
      agent: 'opencode',
      permission: 'ask',
      prompt: 'use sqlite',
    })
    expect(warn).toBeUndefined()
    expect(x.calls).toEqual([
      ['local', 'session.list'],
      [host, 'session.create'],
      [host, 'session.list'],
      ['local', 'session.approve'],
    ])
    const away = host !== 'local'
    expect(s).toMatchObject({ agent: 'opencode', permission: 'ask', workspace: { id: ws } })
    expect([s.plan, s.handoffFrom]).toEqual([undefined, away ? undefined : x.src.id])
    const users = (await x.c.call(host, 'session.events', { session: s.id, since: 0 })).filter((e) => e.type === 'user')
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({
      text: `${implementPlan(x.h.plan)}\n\nuse sqlite`,
      planFrom: x.src.id,
      planComment: 'use sqlite',
      ...(away && { planTitle: x.h.title }),
    })
    const evs = await x.c.call('local', 'session.events', { session: x.src.id, since: x.h.waits!.seq })
    expect(evs.find((e) => e.type === 'approval_resolved')).toMatchObject({
      decision: 'deny',
      to: s.id,
      ...(away && { host }),
    })
    expect(evs.some((e) => e.type === 'handoff')).toBe(!away)
  }
})

test('an answered plan makes no chat; a failed create leaves the plan waiting', async () => {
  const x = await planned()
  const go = (call: Client['call']) =>
    startHandoff(call, x.h, 'local', { workspace: x.src.workspace.id, agent: 'codex' })
  const before = (await x.list('local')).length
  const down = ((h, m, p) =>
    m === 'session.create' ? Promise.reject(new Error('no')) : x.c.call(h, m, p)) as Client['call']
  await expect(go(down)).rejects.toThrow('no')
  expect(planOf((await x.row('local', x.src.id))!.approval)).toBe(x.h.plan)
  await x.c.call('local', 'session.approve', { session: x.src.id, id: x.h.waits!.ask, decision: 'deny' })
  const err = await go(x.call).catch((e: HostError) => e)
  expect(err).toMatchObject({ kind: 'stale' })
  expect(await x.list('local')).toHaveLength(before)
  // the answered plan handed off again: a new chat with it, the source's answer left as it was
  const answers = async () =>
    (await x.c.call('local', 'session.events', { session: x.src.id, since: 0 })).filter(
      (e) => e.type === 'approval_resolved',
    )
  const was = await answers()
  x.calls.length = 0
  const { s } = await startHandoff(x.call, { ...x.h, waits: undefined }, 'local', {
    workspace: x.src.workspace.id,
    agent: 'codex',
  })
  expect(x.calls).toEqual([
    ['local', 'session.create'],
    ['local', 'session.list'],
  ])
  expect(s.handoffFrom).toBe(x.src.id)
  expect(await answers()).toEqual(was)
})

// The create's answer lost: the chat may be there, so a resend is the first one again (review 2, finding 1: ONCE gave
// the first chat back and the edit was gone).
test('a lost create is sent again as it was and says the edit did not go; a removed chat makes the next try a new one', async () => {
  const x = await planned()
  const before = (await x.list('local')).length
  let lost = true
  const call = (async (host, m, p) => {
    const r = await x.c.call(host, m, p)
    if (m === 'session.create' && lost) throw new HostError('disconnected', 'connection lost')
    return r
  }) as Client['call']
  const go = (prompt: string) =>
    startHandoff(call, x.h, 'local', { workspace: x.src.workspace.id, agent: 'codex', prompt })
  await expect(go('use sqlite')).rejects.toThrow('connection lost')
  const made = (await x.list('local')).find((s) => s.handoffFrom === x.src.id)!
  await x.c.call('local', 'session.remove', { session: made.id })
  lost = false
  await expect(go('use sqlite')).rejects.toMatchObject({ kind: 'stale' })
  expect((await x.row('local', x.src.id))!.planSeq).toBe(x.h.waits!.seq) // not denied
  lost = true
  await expect(go('use sqlite')).rejects.toThrow('connection lost')
  lost = false
  const two = await go('use postgres')
  expect([two.edited, two.warn]).toEqual([true, undefined])
  const user = (await x.c.call('local', 'session.events', { session: two.s.id, since: 0 })).find(
    (e) => e.type === 'user',
  )
  expect(user).toMatchObject({ planComment: 'use sqlite' })
  expect(await x.list('local')).toHaveLength(before + 1)
})

test('a deny that failed: the chat comes with what the source says now', async () => {
  for (const [how, warn] of [
    ['lost', t('ap.handoffHeld', { why: 'connection lost' })],
    ['taken', undefined],
    ['answered', t('ap.handoffBoth')],
  ] as const) {
    const x = await planned()
    const call = (async (host, m, p) => {
      if (m !== 'session.approve') return x.c.call(host, m, p)
      if (how === 'taken') await x.c.call(host, m, p)
      if (how === 'answered')
        await x.c.call('local', 'session.approve', { session: x.src.id, id: x.h.waits!.ask, decision: 'allow' })
      throw new Error('connection lost')
    }) as Client['call']
    const r = await startHandoff(call, x.h, 'local', { workspace: x.src.workspace.id, agent: 'codex' })
    expect([how, r.warn]).toEqual([how, warn])
  }
})
