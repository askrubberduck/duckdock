// An agent's relay tools (mcp.ts mcp_relay_put): hostd asks the human itself, in a bypass chat too, then writes the
// host's own layer; a plain secret and a reviewer's chat are refused unasked. A stored duckdock… server is not run.
import { afterEach, expect, test } from 'bun:test'

import { fake } from '../adapters/fake.ts'
import { opencodeEnv } from '../adapters/opencode.ts'
import type { AdapterStart, Result, Session, SessionEvent, Workspace } from '../protocol.ts'
import { openDb } from './db.ts'
import { agent, cleanup, client, fakeGh, moveRig, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)
fakeGh()

test("mcp.agent_put: a bypass chat's put waits for the human, lands in the host layer and the next chat's servers; a plain secret and a reviewer are refused", async () => {
  const a = agent('commit'),
    starts: AdapterStart[] = []
  const c = await client((await start(await temp(), async (o) => (starts.push(o), a.factory(o)))).path)
  const p = await c.call('project.add', { path: (await moveRig()).src })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const chat = await c.call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'add a server',
  })
  await waitStatus(c, chat.id, 'idle')
  const token = a.tokens.at(-1)!
  const asks = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: chat.id, since: 0 })).filter(
      (e) => e.type === 'approval_request',
    )

  await expect(
    c.call('mcp.agent_put', { token, name: 'echo', command: 'echo', env: { API_TOKEN: 'abc' } }),
  ).rejects.toThrow('API_TOKEN=${secret:')
  expect(await asks()).toEqual([])

  const put = c.call('mcp.agent_put', { token, name: 'echo', command: 'echo', args: ['hi'] })
  const ask = await until(async () => (await asks())[0], 5000, 'the ask')
  expect(ask).toMatchObject({ tool: 'mcp__duckdock__mcp_relay_put', input: { name: 'echo', repos: ['*'] } })
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).host.mcp?.echo).toBeUndefined()
  await c.call('session.approve', { session: chat.id, id: ask.id, decision: 'allow' })
  expect(await put).toEqual({})
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).host.mcp?.echo).toEqual({
    command: 'echo',
    args: ['hi'],
    repos: ['*'],
  })

  const next = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', prompt: 'hi' })
  await waitStatus(c, next.id, 'idle')
  expect(Object.keys(starts.at(-1)!.servers ?? {})).toContain('echo')

  await c.call('session.review', { token })
  const rev = await until(() => a.revs[0], 10_000, 'the reviewer')
  await expect(c.call('mcp.agent_put', { token: rev.token, name: 'x', command: 'echo' })).rejects.toThrow(
    "a reviewer's or a role's chat has no MCP relay tools",
  )
}, 30_000)

test("mcp.agent_put: the human's deny changes nothing and its message reaches the agent; deny and stop interrupts the turn; an archive mid-ask is no allow", async () => {
  const a = agent('held')
  const c = await client((await start(await temp(), a.factory)).path)
  const p = await c.call('project.add', { path: (await moveRig()).src })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const chat = await c.call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'add a server',
  })
  const token = await until(() => a.tokens.at(-1), 5000, 'the agent')
  const events = () => c.call<SessionEvent[]>('session.events', { session: chat.id, since: 0 })
  const ask = async (n: number) => {
    const put = c.call('mcp.agent_put', { token, name: 'echo', command: 'echo' })
    put.catch(() => {})
    const ev = await until(
      async () => (await events()).filter((e) => e.type === 'approval_request')[n],
      5000,
      `ask ${n}`,
    )
    return { put, id: ev.id }
  }

  const one = await ask(0)
  await c.call('session.approve', { session: chat.id, id: one.id, decision: 'deny', message: 'not now' })
  await expect(one.put).rejects.toThrow('The human declined: nothing changed.\n\nThe human said: not now')
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).host.mcp?.echo).toBeUndefined()

  const two = await ask(1)
  await c.call('session.approve', { session: chat.id, id: two.id, decision: 'deny', stop: true })
  await expect(two.put).rejects.toThrow('The human declined')
  expect(a.interrupts()).toBe(1)
  expect((await events()).find((e) => e.type === 'approval_resolved' && e.id === two.id)).toMatchObject({ stop: true })

  const three = await ask(2)
  await c.call('session.archive', { session: chat.id })
  await expect(three.put).rejects.toThrow("The chat's turn or agent ended before the human answered")
  expect((await events()).find((e) => e.type === 'approval_resolved' && e.id === three.id)).toMatchObject({
    decision: 'deny',
  })
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).host.mcp?.echo).toBeUndefined()
}, 30_000)

test('a stored server named duckdock… is not run: no opencode chat gets it, and settings.get says why', async () => {
  const home = await temp(),
    starts: AdapterStart[] = []
  const srv = { command: 'echo', repos: ['*'] }
  openDb(home).setSettings('dock', { mcp: { 'duckdock-x': srv, echo: srv } }) // saved by 0.9.0
  const c = await client((await start(home, async (o) => (starts.push(o), fake(o)))).path)
  const p = await c.call('project.add', { path: (await moveRig()).src })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const chat = await c.call<Session>('session.create', { workspace: w.id, agent: 'opencode', prompt: 'hi' })
  await waitStatus(c, chat.id, 'idle')
  const s = starts.at(-1)!
  const mcp = s.mcp ?? { command: 'duckdock', args: ['mcp'], env: {} }
  expect(Object.keys(JSON.parse(opencodeEnv(undefined, mcp, s.servers)!.OPENCODE_CONFIG_CONTENT!).mcp)).toEqual([
    'echo',
    'duckdock',
  ])
  expect((await c.call<Result<'settings.get'>>('settings.get', {})).warning).toContain(
    'MCP server duckdock-x not run: names starting with duckdock are reserved',
  )
}, 30_000)
