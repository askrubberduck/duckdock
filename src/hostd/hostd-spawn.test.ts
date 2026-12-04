// A chat's subchats (protocol.ts session.start, tell, close): what the human's bounds let it start, and that each news of
// a subchat reaches it once, by itself, when it is free. Scripted agents.
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import type { Adapter, AdapterFactory, AdapterStart, Result, Session, SessionEvent, Workspace } from '../protocol.ts'
import { cleanup, client, repo, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

type Agent = { o: AdapterStart; sends: string[]; a: Adapter }
// Agents that only take texts: a test ends their turns. Reopened on the same home by again(), as after a hostd restart.
async function rig(files: Record<string, string> = {}, git = true) {
  const home = await temp()
  const agents: Agent[] = []
  const restart: { agent?: Adapter } = {} // set: what each later start gives
  const factory: AdapterFactory = async (o) => {
    if (restart.agent) {
      const emit = o.emit
      Object.assign(agents[0]!.o, { emit })
      return restart.agent
    }
    const sends: string[] = []
    const a: Adapter = {
      agentSessionId: o.resume ?? `x-${agents.length}`,
      send: (t) => void sends.push(t),
      interrupt: async () => o.emit({ type: 'turn_complete' }),
      approve: () => {},
      stop: async () => {},
    }
    agents.push({ o, sends, a })
    return a
  }
  let s = await start(home, factory)
  let c = await client(join(home, 'hostd.sock'))
  const dir = git ? await repo(files) : await temp()
  const p = await c.call<{ id: string }>('project.add', { path: dir })
  const ws = await c.call<Workspace>('workspace.create', { project: p.id, mode: git ? 'worktree' : 'folder' })
  const bounds = (spawn: object) => c.call('settings.setHost', { patch: { spawn } })
  // A chat whose agent ran a turn that ended: it holds a token.
  const chat = async (permission = 'ask', plan = false) => {
    const x = await c.call<Session>('session.create', { workspace: ws.id, agent: 'claude', permission, plan })
    const n = agents.length
    await c.call('session.send', { session: x.id, text: 'hi' })
    const ag = await until(() => (agents[n]?.sends.length ? agents[n] : null), 10_000, 'the agent')
    return { id: x.id, ag: ag!, token: ag!.o.mcp!.env.DUCKDOCK_MCP_TOKEN! }
  }
  const go = (token: string, o: object = {}) =>
    c.call<Result<'session.start'>>('session.start', { token, agent: 'codex', prompt: 'look', ...o })
  const row = async (id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
  return {
    get c() {
      return c
    },
    restart,
    p,
    ws,
    agents,
    bounds,
    chat,
    go,
    row,
    evs: (id: string) => c.call<SessionEvent[]>('session.events', { session: id, since: 0 }),
    // The agent of the n-th start, once it has its first text.
    taken: (n: number) => until(() => (agents[n]?.sends.length ? agents[n]! : null), 10_000, `agent ${n}`),
    end: (a: Agent, text?: string) => {
      if (text) a.o.emit({ type: 'assistant_text', text })
      a.o.emit({ type: 'turn_complete', costUsd: 1 })
    },
    again: async () => {
      c.close()
      await s.stop()
      s = await start(home, factory)
      c = await client(join(home, 'hostd.sock'))
    },
  }
}

test('in the bounds a chat starts a read-only subchat of another agent, which gets its task at once; its answer wakes the chat once', async () => {
  const r = await rig()
  const me = await r.chat()
  const s = await r.go(me.token)
  expect([s.agent, s.parent as string, s.readOnly, s.permission, s.workspace.id, s.queued]).toEqual([
    'codex',
    me.id,
    true,
    'ask',
    r.ws.id,
    false,
  ])
  const kid = await r.taken(1)
  expect(kid.o.readOnly).toBe(true)
  expect(kid.sends[0]).toContain("as the human's settings allow")
  r.end(kid, 'found it')
  await waitStatus(r.c, s.id, 'idle')
  // the chat's own turn still runs: the answer waits for its end
  await Bun.sleep(100)
  expect(me.ag.sends).toHaveLength(1)
  r.end(me.ag)
  await until(() => (me.ag.sends.length > 1 ? true : null), 10_000, 'the answer')
  expect(me.ag.sends[1]).toContain('the human did not pick it')
  expect(me.ag.sends[1]).toContain('found it')
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  await Bun.sleep(100)
  expect(me.ag.sends).toHaveLength(2)
  expect((await r.row(me.id)).pending ?? 0).toBe(0)
  expect((await r.row(s.id)).child).toMatchObject({ costUsd: 1 })
  // one more message to it: one more answer
  await r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'and?' })
  await until(() => (kid.sends.length > 1 ? true : null), 10_000, 'the message')
  r.end(kid, 'that too')
  await until(() => (me.ag.sends.length > 2 ? true : null), 10_000, 'the second answer')
}, 30_000)

test('outside the bounds a start is refused with what they allow; a repo narrows them, never widens', async () => {
  const r = await rig({
    '.duckdock/settings.toml': '[spawn]\nmode = "on"\nwrite = true\nmax = 50\n[[spawn.agents]]\nagent = "claude"\n',
  })
  const me = await r.chat()
  await expect(r.go(me.token, { write: true })).rejects.toThrow('let a subchat only read')
  await r.bounds({ agents: [{ agent: 'codex', model: 'm1' }, { agent: 'claude' }], max: 1 })
  await expect(r.go(me.token, { agent: 'opencode' })).rejects.toThrow('codex m1, claude')
  await expect(r.go(me.token, { model: 'm2' })).rejects.toThrow('codex m1, claude')
  expect((await r.c.call<Result<'session.options'>>('session.options', { token: me.token })).only).toBe(
    'codex m1, claude',
  )
  const v = await r.c.call<Result<'settings.get'>>('settings.get', { project: r.p.id })
  await r.c.call('settings.trust', { project: r.p.id, hash: v.trust!.hash })
  await expect(r.go(me.token, { agent: 'claude', write: true })).rejects.toThrow('let a subchat only read')
  await expect(r.go(me.token, { model: 'm1' })).rejects.toThrow('chats start: claude')
  await r.go(me.token, { agent: 'claude' })
  await expect(r.go(me.token, { agent: 'claude' })).rejects.toThrow('has 1 subchats already')
  await r.bounds({ mode: 'off' })
  await expect(r.go(me.token)).rejects.toThrow('let no chat start')
  await r.bounds({ mode: 'on', max: 5, maxUsd: 0.5 })
  r.end(me.ag) // a dollar
  await waitStatus(r.c, me.id, 'idle')
  await expect(r.go(me.token, { agent: 'claude' })).rejects.toThrow('spent their $0.5')
}, 30_000)

test('parallel starts never pass max; a stopped subchat frees its place', async () => {
  const r = await rig()
  await r.bounds({ max: 2 })
  const me = await r.chat()
  const all = await Promise.allSettled(Array.from({ length: 4 }, () => r.go(me.token)))
  const made = all.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))
  expect(made).toHaveLength(2)
  await r.c.call('session.close', { token: me.token, session: made[0]!.id })
  await r.go(me.token)
  const other = await r.chat()
  await expect(r.c.call('session.tell', { token: other.token, session: made[1]!.id, prompt: 'x' })).rejects.toThrow(
    'no open subchat',
  )
  await expect(r.c.call('session.close', { token: other.token, session: made[1]!.id })).rejects.toThrow(
    'no open subchat',
  )
}, 30_000)

test("write: a worktree of its own, the parent's rights and no more; none from plan mode or outside git", async () => {
  const r = await rig()
  await r.bounds({ write: true })
  const me = await r.chat()
  const s = await r.go(me.token, { write: true })
  expect([s.permission, s.readOnly ?? false]).toEqual(['ask', false])
  expect(s.workspace.id).not.toBe(r.ws.id)
  await expect(r.go(me.token, { write: true, workspace: 'same' })).rejects.toThrow('a new workspace')
  const planner = await r.chat('ask', true)
  await expect(r.go(planner.token, { write: true })).rejects.toThrow('plan mode')
  // a subchat starts none
  const kid = await r.taken(1)
  await expect(r.go(kid.o.mcp!.env.DUCKDOCK_MCP_TOKEN!)).rejects.toThrow('starts no subchats')
  const plain = await rig({}, false)
  await plain.bounds({ write: true })
  const x = await plain.chat()
  await expect(plain.go(x.token, { write: true })).rejects.toThrow('not a git repo')
  expect((await plain.go(x.token)).workspace.id).toBe(plain.ws.id)
}, 30_000)

test('a restart loses no news and repeats none', async () => {
  const r = await rig()
  const me = await r.chat()
  const s = await r.go(me.token)
  r.end(await r.taken(1), 'found it')
  await waitStatus(r.c, s.id, 'idle')
  await r.again() // the chat's turn was cut: its news still waits
  const me2 = await until(() => r.agents.slice(2).find((a) => a.sends.length) ?? null, 10_000, 'the news')
  expect(me2.sends[0]).toContain('found it')
  r.end(me2)
  await waitStatus(r.c, me.id, 'idle')
  await r.again()
  await Bun.sleep(200)
  expect(r.agents.flatMap((a) => a.sends).filter((x) => x.includes('found it'))).toHaveLength(1)
}, 30_000)

test('a subchat that asks tells its chat once; once the human writes to it, its ends return no more', async () => {
  const r = await rig()
  const me = await r.chat()
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  const s = await r.go(me.token)
  const kid = await r.taken(1)
  kid.o.emit({ type: 'approval_request', id: 'a1', tool: 'Bash', input: { command: 'ls' } })
  await until(() => (me.ag.sends.length > 1 ? true : null), 10_000, 'the ask')
  expect(me.ag.sends[1]).toContain('who alone answers it')
  await expect(
    r.c.call('session.approve', { token: me.token, session: s.id, id: 'nope', decision: 'allow' }),
  ).rejects.toThrow()
  r.end(me.ag)
  await r.c.call('session.approve', { session: s.id, id: 'a1', decision: 'allow' })
  r.end(kid, 'done')
  await until(() => (me.ag.sends.length > 2 ? true : null), 10_000, 'the end')
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  await r.c.call('session.send', { session: s.id, text: 'mine now' })
  await until(() => (kid.sends.length > 1 ? true : null), 10_000, "the human's message")
  r.end(kid, 'yours')
  await waitStatus(r.c, s.id, 'idle')
  await Bun.sleep(150)
  expect(me.ag.sends).toHaveLength(3)
  await expect(r.c.call('session.close', { token: me.token, session: s.id })).rejects.toThrow('theirs to archive')
}, 30_000)

test("ask: the task waits for the human's Deliver; a discarded one is told; a stopped chat is not woken", async () => {
  const r = await rig()
  await r.bounds({ mode: 'ask' })
  const me = await r.chat()
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  const a = await r.go(me.token),
    b = await r.go(me.token)
  expect([a.queued, b.queued]).toEqual([true, true])
  await Bun.sleep(100)
  expect(r.agents).toHaveLength(1)
  await r.c.call('session.deliver', { session: a.id, deliver: true })
  const kid = await r.taken(1)
  await r.c.call('session.deliver', { session: b.id, deliver: false })
  await until(() => (me.ag.sends.length > 1 ? true : null), 10_000, 'the discard')
  expect(me.ag.sends[1]).toContain('discarded')
  await r.c.call('session.interrupt', { session: me.id })
  await waitStatus(r.c, me.id, 'idle')
  r.end(kid, 'late')
  await waitStatus(r.c, a.id, 'idle')
  await Bun.sleep(150)
  expect(me.ag.sends).toHaveLength(2)
  await r.c.call('session.send', { session: me.id, text: 'go on' })
  await until(() => (me.ag.sends.length > 2 ? true : null), 10_000, "the human's message")
  r.end(me.ag)
  await until(() => (me.ag.sends.some((x) => x.includes('late')) ? true : null), 10_000, 'the late news')
}, 30_000)

test("a chat's archive stops its subchats and takes them along; their end wakes nobody", async () => {
  const r = await rig()
  const me = await r.chat()
  const s = await r.go(me.token)
  await r.taken(1)
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  await r.c.call('session.archive', { session: me.id })
  expect((await r.row(s.id)).archivedAt).toBeTruthy()
  expect(me.ag.sends).toHaveLength(1)
}, 30_000)

test('an error ends a turn as failed; plan mode stops a chat driving its writer; a failing agent is not tried on and on', async () => {
  const r = await rig()
  await r.bounds({ write: true })
  const me = await r.chat()
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  const s = await r.go(me.token, { write: true })
  const kid = await r.taken(1)
  kid.o.emit({ type: 'error', message: 'model overloaded' })
  r.end(kid)
  await until(() => (me.ag.sends.length > 1 ? true : null), 10_000, 'the failure')
  expect(me.ag.sends[1]).toContain('Failed: model overloaded')
  await r.bounds({ write: false })
  await expect(r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'x' })).rejects.toThrow(
    'may not drive',
  )
  // an agent that takes no news: tried a few times, never on and on
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  let n = 0
  me.ag.a.send = () => {
    n++
    // as claude's on a session it cannot resume: the send fails first, the exit comes after
    setTimeout(() => me.ag.o.emit({ type: 'exit', message: 'gone', resume: true }), 20)
    return Promise.reject(new Error('gone'))
  }
  r.restart.agent = me.ag.a
  await r.bounds({ write: true })
  await r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'again' })
  await until(() => (kid.sends.length > 1 ? true : null), 10_000, 'the second task')
  r.end(kid, 'ok')
  await Bun.sleep(1500)
  expect(n).toBeGreaterThan(0)
  expect(n).toBeLessThanOrEqual(3)
}, 30_000)

test("a task's pick: its order, another family, no limited agent; a named agent goes over it, never over the bounds", async () => {
  const r = await rig()
  await r.bounds({ max: 20 })
  const me = await r.chat()
  const tasks = (t: object) => r.c.call('settings.setHost', { patch: { tasks: t } })
  const pick = async (task: string, o: object = {}) => {
    const s = await r.go(me.token, { agent: undefined, task, ...o })
    return [s.agent, s.model ?? ''].join(' ').trim()
  }
  const two = [
    { agent: 'claude', model: 'opus' },
    { agent: 'codex', model: 'gpt' },
  ]
  // no list: the first agent on; a review: the first of another family than claude
  expect(await pick('search')).toBe('claude')
  expect(await pick('review')).toBe('codex')
  await tasks({ search: { models: two }, review: { models: two }, mine: { models: [two[0]], other: true } })
  expect(await pick('search')).toBe('claude opus')
  expect(await pick('review')).toBe('codex gpt')
  await expect(pick('mine')).rejects.toThrow('another family')
  await expect(pick('constructor')).rejects.toThrow('no task constructor')
  // its project's row, key by key, and the bounds over it
  await r.c.call('settings.setLocal', { project: r.p.id, patch: { tasks: { search: { models: [two[1]] } } } })
  expect(await pick('search')).toBe('codex gpt')
  expect(await pick('search', { agent: 'claude' })).toBe('claude')
  await expect(pick('code')).rejects.toThrow('only read')
  await r.bounds({ agents: [two[0]] })
  await expect(pick('search')).rejects.toThrow('bounds')
  await expect(pick('search', { agent: 'codex' })).rejects.toThrow('not one the human lets')
  await r.bounds({ agents: null })
  const opts = await r.c.call<Result<'session.options'>>('session.options', { token: me.token })
  expect(opts.tasks.find((x) => x.name === 'mine')!.runs).toContain('another family')
  expect(opts.tasks.find((x) => x.name === 'code')!.runs).toContain('only read')
  // a default model of any provider is of no known family; a task's name is no key of a pick; a task picks its model
  await tasks({ mine: { models: [{ agent: 'opencode' }] }, model: { when: 'a', write: false } })
  await tasks({ model: { other: true } })
  await expect(pick('mine')).rejects.toThrow('another family')
  expect((await r.c.call<Result<'settings.get'>>('settings.get', {})).host.tasks!.model!).toEqual({
    when: 'a',
    write: false,
    other: true,
  })
  await expect(pick('search', { model: 'x' })).rejects.toThrow('go with an agent')
  await tasks({ mine: { models: [two[0]] } })
  // the agent's usage limit: the next of the list, none left is a refusal
  await r.c.call('settings.setLocal', { project: r.p.id, patch: { tasks: null } })
  const kid = await r.taken(1)
  kid.o.emit({ type: 'usage_limit', message: 'Limit', resetAt: Date.now() + 3_600_000 })
  r.end(kid)
  await until(async () => ((await pick('search')) === 'codex gpt' ? true : null), 10_000, 'the limit')
  await expect(pick('search', { agent: undefined, task: 'mine' })).rejects.toThrow('out of usage')
  // Labs off: no task, a named agent still
  await r.c.call('settings.labs', { board: true, artifacts: true, tasks: false })
  await expect(pick('search')).rejects.toThrow('Labs')
  await r.go(me.token)
}, 30_000)
