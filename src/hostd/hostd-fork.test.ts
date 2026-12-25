import { afterEach, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { fake, fakeForks, fakeSends } from '../adapters/fake.ts'
// A chat's history moved on: a fork (native or by a handoff), /clear, a rewind, and what the next send carries.
import { liveEvents } from '../protocol.ts'
import type { AgentEvent, Session, SessionEvent } from '../protocol.ts'
import { git } from './git.ts'
import { FORKED_EARLIER, handoffText } from './handoff.ts'
import { chat, cleanup, client, manual, repo, servers, start, temp, types, until, waitStatus } from './hostd-harness.ts'
import { startServer } from './server.ts'

afterEach(cleanup)

type User = Extract<SessionEvent, { type: 'user' }>

test("a fork's first send, its agent the source's, goes on in a fork of that agent's session at a turn's end; a cut mid-turn, another agent or a failed fork take the transcript", async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'idle')
  const listed = async (id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
  const src = await listed(s.id)
  const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(evs.findLast((e) => e.type === 'turn_end')).toMatchObject({
    native: { resume: src.agentSessionId!, at: 't1' },
  })
  const first = async (seq: number, agent?: string) => {
    let f = await c.call<Session>('session.fork', { session: s.id, seq })
    if (agent) f = await c.call<Session>('session.configure', { session: f.id, agent })
    await c.call('session.events', { session: f.id, since: 0 })
    await c.call('session.send', { session: f.id, text: 'two' })
    await waitStatus(c, f.id, 'idle')
    const fe = await c.call<SessionEvent[]>('session.events', { session: f.id, since: 0 })
    return { f: await listed(f.id), u: fe.findLast((e): e is User => e.type === 'user')! }
  }
  fakeForks.calls.length = 0

  const same = await first(src.lastSeq)
  expect(fakeForks.calls).toEqual([{ resume: src.agentSessionId!, at: 't1', cwd: same.f.workspace.dir }])
  expect(same.u.context).toBeUndefined() // the source's last turn: no note
  expect(same.u.native).toBe('claude')
  expect(same.f.agentSessionId).toStartWith('fake-fork-t1-')
  expect(fakeSends.at(-1)!.text).toBe('two') // the human's text alone

  const mid = await first(evs.find((e) => e.type === 'tool_call')!.seq) // the turn's end is after the cut
  expect(mid.u.context).toStartWith('You continue a chat that claude')
  expect(mid.u.native).toBeUndefined()

  const other = await first(src.lastSeq, 'codex')
  expect(other.u.context).toStartWith('You continue a chat that claude')
  expect(other.u.native).toBeUndefined()
  expect(fakeForks.calls).toHaveLength(1)

  fakeForks.fail = true
  try {
    const failed = await first(src.lastSeq)
    expect(fakeForks.calls).toHaveLength(2)
    expect(failed.u.context).toStartWith('You continue a chat that claude')
    expect(failed.u.native).toBeUndefined()
    expect(failed.f.agentSessionId).not.toStartWith('fake-fork-')
  } finally {
    fakeForks.fail = false
  }

  // a cut before the source's last turn end: native, with the note that files moved on since
  await c.call('session.send', { session: s.id, text: 'three' })
  await waitStatus(c, s.id, 'idle')
  const earlier = await first(src.lastSeq)
  expect(earlier.u.native).toBe('claude')
  expect(earlier.u.context).toBe(FORKED_EARLIER)
  expect(earlier.u.context).toContain('files were NOT reverted')
  expect(fakeSends.at(-1)!.text).toBe(`${FORKED_EARLIER}\n\ntwo`)
  c.close()
})

test('a native fork is decided once: a slash command first forks, the next message, after a restart too, does not', async () => {
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'idle')
  const at = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.lastSeq
  const f = await c.call<Session>('session.fork', { session: s.id, seq: at })
  await c.call('session.events', { session: f.id, since: 0 })
  fakeForks.calls.length = 0
  await c.call('session.send', { session: f.id, text: '/fake' })
  await waitStatus(c, f.id, 'idle')
  const forked = (await c.call<Session[]>('session.list')).find((x) => x.id === f.id)!.agentSessionId
  expect(forked).toStartWith('fake-fork-t1-')
  expect(fakeForks.calls).toHaveLength(1)

  c.close()
  await server.stop()
  server = await start(home)
  c = await client(server.path)
  await c.call('session.events', { session: f.id, since: 0 })
  await c.call('session.send', { session: f.id, text: 'then this' })
  await waitStatus(c, f.id, 'idle')
  const users = (await c.call<SessionEvent[]>('session.events', { session: f.id, since: 0 })).filter(
    (e): e is User => e.type === 'user',
  )
  expect(users.slice(-2).map((u) => [u.text, u.native, u.context])).toEqual([
    ['/fake', 'claude', undefined],
    ['then this', undefined, undefined],
  ])
  expect(fakeForks.calls).toHaveLength(1) // no second fork
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === f.id)!.agentSessionId).toBe(forked!) // it resumes
  c.close()
})

test("a fork's permission set after session.commands started its agent: that agent stops, the next start takes the new one", async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder', { permission: 'bypass' })
  await c.call('session.send', { session: s.id, text: 'go' })
  await until(() => m.seen.starts.length > 0, 5000, 'the agent')
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  const last = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.lastSeq
  const f = await c.call<Session>('session.fork', { session: s.id, seq: last })
  await c.call('session.commands', { session: f.id })
  expect(m.seen.starts.at(-1)).toMatchObject({ permission: 'bypass' })
  const n = m.seen.starts.length
  await c.call('session.configure', { session: f.id, agent: 'claude', permission: 'ask' })
  await c.call('session.send', { session: f.id, text: 'go on' })
  await until(() => m.seen.starts.length > n, 5000, 'a new start')
  expect(m.seen.starts.at(-1)).toMatchObject({ permission: 'ask' })
  c.close()
})

test("a plan's answer says its outcome: handed off names the chat that runs it, whose first message mirrors it; a deny keeps its reason", async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree', { permission: 'ask' })
  const create = (from: string) =>
    c.call<Session>('session.create', {
      workspace: s.workspace.id,
      agent: 'claude',
      from,
      handed: { plan: '1. do it' },
    })
  const stale = { kind: 'stale' }
  const before = (await c.call<Session[]>('session.list')).length
  await expect(create(s.id)).rejects.toMatchObject(stale) // no plan waits: no chat to run one
  await expect(create('nope')).rejects.toThrow('no session nope')
  expect(await c.call<Session[]>('session.list')).toHaveLength(before)
  // the plan's ask: its id, and the seq after which its answer comes
  const ask = async () => {
    await c.call('session.send', { session: s.id, text: '!plan' })
    await waitStatus(c, s.id, 'needs-approval')
    const e = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast(
      (x) => x.type === 'approval_request',
    )!
    return { id: (e as Extract<SessionEvent, { type: 'approval_request' }>).id, seq: e.seq }
  }
  const since = async (seq: number) =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).filter((e) => e.seq > seq)
  const { id: p, seq: at } = await ask()
  const n = await create(s.id)
  expect(n.handoffFrom).toBe(s.id)
  const other = await chat(c, await repo(), 'folder')
  const to = (decision: 'allow' | 'deny', id: string) =>
    c.call('session.approve', { session: s.id, id: p, decision, message: 'stop here', to: id })
  // not the chat this hand-off made, itself, or not a deny
  for (const [d, id] of [
    ['deny', 'nope'],
    ['deny', s.id],
    ['deny', other.id],
    ['allow', n.id],
  ] as const)
    await expect(to(d, id)).rejects.toMatchObject(stale)
  await to('deny', n.id)
  await waitStatus(c, s.id, 'idle')
  const out = await since(at)
  expect(out.find((e) => e.type === 'handoff')).toMatchObject({ to: n.id, agent: 'claude' })
  expect(out.find((e) => e.type === 'approval_resolved')).toMatchObject({ decision: 'deny', to: n.id })
  expect(out.find((e) => e.type === 'approval_resolved')).not.toHaveProperty('message') // the agent's alone
  expect(types(out)).not.toContain('user')
  const first = (await c.call<SessionEvent[]>('session.events', { session: n.id, since: 0 })).find(
    (e) => e.type === 'user',
  )
  expect(first).toMatchObject({ text: 'Implement this plan:\n\n1. do it', planFrom: s.id })
  await expect(create(s.id)).rejects.toMatchObject(stale) // a retry once answered runs no plan twice

  const again = await ask()
  await c.call('session.approve', {
    session: s.id,
    id: again.id,
    decision: 'deny',
    message: 'ask about the hub first',
  })
  await waitStatus(c, s.id, 'idle')
  const denied = await since(again.seq)
  expect(denied.find((e) => e.type === 'approval_resolved')).toMatchObject({
    decision: 'deny',
    message: 'ask about the hub first',
  })
  expect(types(denied)).not.toContain('user') // the reason is on the plan, not a bubble of its own

  // another agent, from a chat of another host (title): one message, no context, no link; hostd has no such plan to
  // check. A comment with a / is no command and takes files.
  const far = await c.call<Session>('session.create', {
    workspace: s.workspace.id,
    agent: 'codex',
    from: 'far1',
    handed: { plan: '1. do it', title: 'Schema move' },
    prompt: '/no tests',
    files: [{ name: 'a.txt', data: 'AAAA' }],
  })
  expect(far).toMatchObject({ agent: 'codex' })
  expect(far).not.toHaveProperty('handoffFrom')
  const sent = (await c.call<SessionEvent[]>('session.events', { session: far.id, since: 0 })).filter(
    (e) => e.type === 'user',
  )
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({
    text: 'Implement this plan:\n\n1. do it\n\n/no tests',
    planFrom: 'far1',
    planTitle: 'Schema move',
    planComment: '/no tests',
  })
  expect(sent[0]).not.toHaveProperty('context')
  const bare = (p: object) =>
    c.call('session.create', { workspace: s.workspace.id, agent: 'claude', prompt: 'x', ...p })
  await expect(bare({ from: s.id })).rejects.toThrow('from and handed go together')
  await expect(bare({ handed: { plan: '1. do it' } })).rejects.toThrow('from and handed go together')
})

test("a fork's agent changes before its first message; that send's context is stored apart from its text and reaches the agent first", async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree', { permission: 'ask' })
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: 'first ask' })
  await waitStatus(c, s.id, 'needs-approval')
  const req = c.events(s.id).find((e) => e.type === 'approval_request')!
  await c.call('session.approve', { session: s.id, id: (req as any).id, decision: 'allow' })
  await waitStatus(c, s.id, 'idle')
  const todos = [
    { text: 'step 1', status: 'done' },
    { text: 'step 2', status: 'pending' },
  ]
  await c.call('session.send', { session: s.id, text: `!todos ${JSON.stringify(todos)}` })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.send', { session: s.id, text: 'second ask' })
  await waitStatus(c, s.id, 'needs-approval')
  await c.call('session.approve', {
    session: s.id,
    id: (c.events(s.id).findLast((e) => e.type === 'approval_request') as any).id,
    decision: 'deny',
  })
  await waitStatus(c, s.id, 'idle')

  const last = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.lastSeq
  const f = await c.call<Session>('session.fork', { session: s.id, seq: last })
  expect(f).toMatchObject({ agent: 'claude', agentOpen: true, handoffFrom: s.id })
  // the same agent with a permission: that permission alone
  expect(await c.call('session.configure', { session: f.id, agent: 'claude', permission: 'bypass' })).toMatchObject({
    agent: 'claude',
    permission: 'bypass',
    title: 'first ask · fork',
  })
  const h = await c.call<Session>('session.configure', { session: f.id, agent: 'codex', permission: 'bypass' })
  expect(h).toMatchObject({ agent: 'codex', title: 'first ask · fork · codex', permission: 'bypass', agentOpen: true })
  expect(h.plan).toBe(true) // plan mode, the default, holds for the new agent too
  await c.call('session.events', { session: h.id, since: 0 })
  await c.call('session.send', { session: h.id, text: 'now add tests' })
  await waitStatus(c, h.id, 'idle')
  const evs = await c.call<SessionEvent[]>('session.events', { session: h.id, since: 0 })
  const first = evs.findLast((e) => e.type === 'user') as Extract<SessionEvent, { type: 'user' }>
  expect(first.text).toBe('now add tests')
  const text = first.context!
  expect(text).toStartWith('You continue a chat that claude (fake-default) started in this workspace.')
  const order = [
    "  HUMAN: the human's requests to this chat. They still stand.",
    '  PREVIOUS AGENT (claude): the earlier agent, not you. Check its claims.',
    '== where it stopped ==\nLast request of the human: second ask\nOpen todos: step 2\nLast reply of the previous agent: echo: second ask',
    'HUMAN: first ask',
    '--- turn 1 ---',
    'PREVIOUS AGENT (claude): echo: first ask',
    '[tool write] fake.txt',
    '[approval asked: write fake.txt]',
    '[approval: allow]',
    '  -> ok: ok',
    '--- turn 1 end: 1 file(s) +1 -0 (fake.txt) ---',
    'HUMAN: second ask',
    '[approval: deny]',
    '  -> error: denied',
    'git status --short:\n?? fake.txt',
  ]
  const at = order.map((x) => text.indexOf(x))
  expect(at.every((i) => i >= 0)).toBe(true)
  expect(at).toEqual([...at].sort((a, b) => a - b))
  expect(text).toEndWith("The human's instruction:")
  expect(text).not.toContain('now add tests')
  // the agent got the context, then the human's text (fake echoes what it got)
  const got = evs.findLast((e) => e.type === 'assistant_text') as Extract<SessionEvent, { type: 'assistant_text' }>
  expect(got.text).toBe(`echo: ${text}\n\nnow add tests`)

  const now = (await c.call<Session[]>('session.list')).find((x) => x.id === h.id)!
  expect(now.agentOpen).toBeUndefined()
  await expect(c.call('session.configure', { session: h.id, agent: 'claude', permission: 'bypass' })).rejects.toThrow(
    'a chat with messages keeps its permission',
  )
  await expect(c.call('session.configure', { session: h.id, permission: 'ask' })).rejects.toThrow(
    'permission changes only with agent',
  )
  // a fork of the fork: its context names the agent that wrote it
  const g = await c.call<Session>('session.fork', { session: h.id, seq: now.lastSeq })
  expect((await c.call<Session>('session.configure', { session: g.id, agent: 'claude' })).agent).toBe('claude')
  await c.call('session.send', { session: g.id, text: '' })
  await waitStatus(c, g.id, 'idle')
  const ctx = (
    (await c.call<SessionEvent[]>('session.events', { session: g.id, since: 0 })).findLast(
      (e) => e.type === 'user',
    ) as any
  ).context as string
  expect(ctx).toStartWith('You continue a chat that codex')
  expect(ctx).toEndWith("Continue the human's last request above.")
  c.close()
})

test('a started chat goes on with another agent: its title and permission stay, each agent gets the condensed transcript once with its writers named, the whole history in a file without secrets', async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree', { permission: 'ask' })
  await c.call('session.events', { session: s.id, since: 0 })
  const now = async (id: string = s.id) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
  const say = async (text: string, id: string = s.id) => {
    const n = fakeSends.length
    await c.call('session.send', { session: id, text })
    await waitStatus(c, id, 'needs-approval')
    const evs = await c.call<SessionEvent[]>('session.events', { session: id, since: 0 })
    const ask = evs.findLast((e) => e.type === 'approval_request') as Extract<AgentEvent, { type: 'approval_request' }>
    await expect(c.call('session.configure', { session: id, agent: 'codex' })).rejects.toThrow('only between turns')
    await c.call('session.approve', { session: id, id: ask.id, decision: 'allow' })
    await waitStatus(c, id, 'idle')
    return fakeSends[n]!.text
  }
  const to = (agent: string, id: string = s.id) => c.call<Session>('session.configure', { session: id, agent })

  await say(`first ask sk-switch-secret-1 ${'x'.repeat(3900)}`)
  const cut = (await now()).lastSeq
  for (let i = 0; i < 5; i++) await say(`ask ${i} ${'x'.repeat(3900)}`)
  await c.call('secret.set', { name: 'TOK', value: 'sk-switch-secret-1' }) // after it was stored: the log holds the value
  const claude = await now()
  expect(await to('codex')).toMatchObject({
    agent: 'codex',
    permission: 'ask',
    title: claude.title,
    agentSessionId: null,
  })

  const got = await say('go on')
  expect(got).toStartWith('You continue a chat that claude (fake-default) started in this workspace. The working tree')
  expect(got).toContain('PREVIOUS AGENT (claude): echo: ask 4')
  expect(got).not.toContain('ask 0 ')
  expect(got).toEndWith('go on')
  const file = `.duckdock/attachments/${s.id}/history.md`
  expect(got).toContain(`is in ${file}.`)
  const whole = readFileSync(join(claude.workspace.dir, file), 'utf8')
  expect(whole).toContain('HUMAN: ask 0 ')
  expect(whole).toContain('first ask ${secret:TOK}')
  expect(got + whole).not.toContain('sk-switch-secret-1')
  expect((await git(claude.workspace.dir, ['status', '--short'])).trim()).toBe('?? fake.txt') // git ignores it
  expect(await say('next')).toBe('next') // once

  // back: a new session of the first agent, both writers named
  const mid = (await now()).lastSeq
  expect((await to('claude')).agentSessionId).toBeNull()
  const back = await say('and back')
  expect(back).toStartWith('You continue a chat that codex (fake-default) worked on last in this workspace.')
  expect(back).toContain('PREVIOUS AGENT (claude): echo: first ask')
  expect(back).toContain('PREVIOUS AGENT (codex): echo: next')
  expect(back).toContain("[the human changed this chat's agent from claude to codex]")

  // a fork before the change is the first agent's work; the chat's agent now is that agent again: its own session goes on
  fakeForks.calls.length = 0
  const f = await c.call<Session>('session.fork', { session: s.id, seq: cut })
  await say('from the start', f.id)
  expect(fakeForks.calls.map((x) => x.resume)).toEqual([claude.agentSessionId!])
  // one at the other agent's turn is not
  const g = await c.call<Session>('session.fork', { session: s.id, seq: mid })
  expect(await say('from codex', g.id)).toStartWith('You continue a chat that codex (fake-default) worked on last')
  expect(fakeForks.calls).toHaveLength(1)

  // a rewind to before the changes: the turns left are still the first agent's, what it dropped is in neither text
  await to('codex')
  await c.call('session.rewind', { session: s.id, seq: cut })
  const rewound = await say('again')
  expect(rewound).toStartWith('You continue a chat that claude (fake-default) started')
  expect(rewound).not.toContain('PREVIOUS AGENT (codex)')
  expect(rewound).not.toContain('ask 4')
  c.close()
}, 20_000)

test('a change of agent waits for background tasks; a start that fails keeps the transcript for the next send; a directory link planted for the history file takes no text', async () => {
  let broken = false
  const server = await start(await temp(), async (o) => (broken ? Promise.reject(new Error('not signed in')) : fake(o)))
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.events', { session: s.id, since: 0 })
  const say = async (text: string) => {
    await c.call('session.send', { session: s.id, text })
    await waitStatus(c, s.id, 'idle')
  }
  const to = (agent: string) => c.call<Session>('session.configure', { session: s.id, agent })
  await say('!live 1')
  await expect(to('codex')).rejects.toThrow('background tasks')
  await say('!live 0')
  for (let i = 0; i < 5; i++) await say(`ask ${i} ${'x'.repeat(3900)}`)

  // a compaction and a change of agent at once: one goes first and the other is refused, never both
  const both = await Promise.allSettled([c.call('session.compact', { session: s.id }), to('codex')])
  expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
  await waitStatus(c, s.id, 'idle')

  const out = await temp()
  symlinkSync(out, join(s.workspace.dir, '.duckdock'))
  await to('codex')
  broken = true
  await expect(c.call('session.send', { session: s.id, text: 'lost?' })).rejects.toThrow('not signed in')
  broken = false
  const n = fakeSends.length
  await say('now')
  expect(fakeSends[n]!.text).toStartWith('You continue a chat that claude')
  expect(fakeSends[n]!.text).toContain('HUMAN: lost?')
  expect(fakeSends[n]!.text).not.toContain('history.md')
  expect(readdirSync(out)).toEqual([])
  c.close()
})

test("/clear: a cleared marker, the agent's new session id kept, a fork's context starting after it", async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: 'before the clear' })
  await waitStatus(c, s.id, 'idle')
  const old = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.agentSessionId
  await c.call('session.send', { session: s.id, text: '/clear' })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.send', { session: s.id, text: 'after the clear' })
  await waitStatus(c, s.id, 'idle')
  const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(types(evs).slice(types(evs).indexOf('cleared') - 2)).toEqual([
    'user',
    'turn_start',
    'cleared',
    'turn_end',
    'user',
    'turn_start',
    'assistant_text',
    'tool_call',
    'tool_result',
    'turn_end',
  ])
  const now = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.agentSessionId
  expect(old).toStartWith('fake-')
  expect(now).toStartWith('fake-')
  expect(now).not.toBe(old)
  const text = handoffText({ agent: 'claude', events: evs, status: null })
  expect(text).toContain('HUMAN: after the clear')
  expect(text).not.toContain('before the clear')
  expect(text).not.toContain('/clear')
  c.close()
})

test('session.rewind: later events rewound away, the agent session dropped; the next send carries the transcript up to seq; refused mid-turn, a fork not', async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree', { permission: 'ask' })
  await c.call('session.events', { session: s.id, since: 0 })
  const allow = async () => {
    await waitStatus(c, s.id, 'needs-approval')
    await c.call('session.approve', {
      session: s.id,
      id: (c.events(s.id).findLast((e) => e.type === 'approval_request') as any).id,
      decision: 'allow',
    })
    await waitStatus(c, s.id, 'idle')
  }
  await c.call('session.send', { session: s.id, text: 'keep me' })
  await waitStatus(c, s.id, 'needs-approval')
  await expect(c.call('session.rewind', { session: s.id, seq: 1 })).rejects.toThrow(
    'finish or interrupt the turn first',
  )
  expect(await c.call<Session>('session.fork', { session: s.id, seq: 1 })).toMatchObject({ handoffFrom: s.id }) // a fork is not
  await c.call('session.approve', {
    session: s.id,
    id: (c.events(s.id).findLast((e) => e.type === 'approval_request') as any).id,
    decision: 'allow',
  })
  await waitStatus(c, s.id, 'idle')
  const at = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast(
    (e) => e.type === 'turn_end',
  )!.seq
  await c.call('session.send', { session: s.id, text: 'drop me' })
  await allow()
  const before = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!
  await expect(c.call('session.rewind', { session: s.id, seq: before.lastSeq })).rejects.toThrow('before its last')
  await expect(c.call('session.rewind', { session: s.id, seq: 0 })).rejects.toThrow('seq must be an event')
  const r = await c.call<Session>('session.rewind', { session: s.id, seq: at })
  expect(r).toMatchObject({ agentSessionId: null, status: 'idle', lastSeq: before.lastSeq + 1 })
  expect((await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).at(-1)).toMatchObject({
    type: 'rewound',
    to: at,
  })
  await expect(c.call('session.fork', { session: s.id, seq: at + 1 })).rejects.toThrow('was rewound away')
  const n = fakeSends.length
  await c.call('session.send', { session: s.id, text: 'again' })
  await allow()
  const sent = fakeSends[n]!.text
  expect(sent).toContain('HUMAN: keep me')
  expect(sent).not.toContain('drop me')
  expect(sent).toContain('files were NOT reverted')
  expect(sent).toEndWith('again')
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.agentSessionId).not.toBe(
    before.agentSessionId,
  )
  await c.call('session.send', { session: s.id, text: 'plain' })
  await allow()
  expect(fakeSends.at(-1)!.text).toBe('plain') // once
  c.close()
})

test('session.fork: a new chat with the events up to seq, linked both ways; to a new workspace, a fresh one as the project menu makes', async () => {
  const src = await repo()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree', { prompt: 'one' })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.send', { session: s.id, text: 'two' })
  await waitStatus(c, s.id, 'idle')
  const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  const at = evs.find((e) => e.type === 'turn_end')!.seq
  const bare = (es: SessionEvent[]) => es.map(({ session: _, ...e }) => e)

  const f = await c.call<Session>('session.fork', { session: s.id, seq: at })
  expect(f).toMatchObject({
    agent: 'claude',
    permission: 'bypass',
    handoffFrom: s.id,
    title: 'one · fork',
    agentSessionId: null,
    workspace: { id: s.workspace.id },
  })
  const fe = await c.call<SessionEvent[]>('session.events', { session: f.id, since: 0 })
  expect(bare(fe.slice(0, -1))).toEqual(bare(evs.filter((e) => e.seq <= at)))
  expect(fe.at(-1)).toMatchObject({ type: 'forked', from: s.id, at, seq: at + 1 })
  expect((await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).at(-1)).toMatchObject({
    type: 'handoff',
    to: f.id,
    agent: 'claude',
  })
  await c.call('session.configure', { session: f.id, agent: 'codex' }) // another agent takes the transcript (hostd-fork.test.ts)
  const n = fakeSends.length
  await c.call('session.send', { session: f.id, text: 'three' })
  await waitStatus(c, f.id, 'idle')
  expect(fakeSends[n]!.text).toContain('HUMAN: one')
  expect(fakeSends[n]!.text).not.toContain('HUMAN: two')
  expect(fakeSends[n]!.text).toContain('files were NOT reverted')

  // A new workspace is the project menu's: none of the source's tree goes with it.
  const dir = s.workspace.dir
  writeFileSync(join(dir, 'README.md'), 'changed\n')
  writeFileSync(join(dir, 'new.txt'), 'untracked\n')
  const g = await c.call<Session>('session.fork', { session: s.id, seq: at, newWorkspace: true })
  const w = g.workspace
  expect(w).toMatchObject({ mode: 'worktree', projectId: s.workspace.projectId })
  expect(w.baseBranch).toBeString()
  expect(w.id).not.toBe(s.workspace.id)
  expect(w.branch).not.toBe(s.workspace.branch)
  expect(g).toMatchObject({ handoffFrom: s.id, title: 'one · fork', workspace: { label: 'one · fork' } }) // its duck workspace takes the chat's title
  expect(readFileSync(join(w.dir, 'README.md'), 'utf8')).not.toBe('changed\n')
  expect(existsSync(join(w.dir, 'new.txt'))).toBe(false)
  expect((await git(w.dir, ['status', '--porcelain'])).trim()).toBe('')
  expect((await git(w.dir, ['rev-parse', 'HEAD'])).trim()).toBe((await git(src, ['rev-parse', 'HEAD'])).trim())
  expect(bare((await c.call<SessionEvent[]>('session.events', { session: g.id, since: 0 })).slice(0, -1))).toEqual(
    bare(evs.filter((e) => e.seq <= at)),
  )
  c.close()
})

test('liveEvents: rewinds compose; one to before a clear brings what preceded it back into the transcript', () => {
  const at = (seq: number, e: AgentEvent) => ({ ...e, seq })
  const two = [
    at(1, { type: 'user', text: 'a' }),
    at(2, { type: 'assistant_text', text: 'A' }),
    at(3, { type: 'user', text: 'b' }),
    at(4, { type: 'assistant_text', text: 'B' }),
    at(5, { type: 'rewound', to: 2 }),
    at(6, { type: 'user', text: 'c' }),
    at(7, { type: 'assistant_text', text: 'C' }),
    at(8, { type: 'rewound', to: 6 }),
    at(9, { type: 'user', text: 'd' }),
  ]
  expect(liveEvents(two).map((e) => e.seq)).toEqual([1, 2, 5, 6, 8, 9])
  const clear = [
    at(1, { type: 'user', text: 'old' }),
    at(2, { type: 'cleared' }),
    at(3, { type: 'user', text: 'new' }),
    at(4, { type: 'rewound', to: 1 }),
  ]
  expect(liveEvents(clear).map((e) => e.seq)).toEqual([1, 4])
  const t = handoffText({ agent: 'claude', events: clear, status: '', earlier: true })
  expect(t).toContain('HUMAN: old')
  expect(t).not.toContain('HUMAN: new')
  expect(t).toContain('files were NOT reverted')
  expect(handoffText({ agent: 'claude', events: clear, status: '' })).toContain(
    'The working tree already contains its changes.',
  )
})

test('session.commands: a failed quiet start records nothing; an agent without commands spawns nothing', async () => {
  const src = await repo()
  const started: string[] = []
  const server = (await startServer(
    await temp(),
    (a) => async (o) => (started.push(a), a === 'opencode' ? Promise.reject(new Error('opencode missing')) : fake(o)),
  ))!
  servers.push(server)
  const c = await client(server.path)
  const s = await chat(c, src, 'folder', { agent: 'opencode' })
  expect(await c.call('session.commands', { session: s.id })).toEqual({ commands: [] })
  expect(await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).toEqual([])
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.status).toBe('idle')
  const x = await c.call<Session>('session.create', {
    workspace: s.workspace.id,
    agent: 'antigravity',
    permission: 'bypass',
  })
  expect(await c.call('session.commands', { session: x.id })).toEqual({ commands: [] })
  expect(started).toEqual(['opencode'])
  c.close()
})

test('opencode: context is held back from a command turn for the next plain send', async () => {
  const src = await repo()
  await git(src, ['branch', 'other'])
  const server = (await startServer(await temp(), () => fake))!
  servers.push(server)
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree', { agent: 'opencode', prompt: 'one' })
  await waitStatus(c, s.id, 'idle')
  await c.call('workspace.switch', { id: s.workspace.id, branch: 'other', force: true })
  const echoes = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).flatMap((e) =>
      e.type === 'assistant_text' ? [e.text] : [],
    )
  for (const text of ['/review x', 'two']) {
    await c.call('session.send', { session: s.id, text })
    await waitStatus(c, s.id, 'idle')
  }
  expect((await echoes()).slice(1)).toEqual([
    'echo: /review x',
    expect.stringMatching(/^echo: \[duckdock: workspace switched from branch \S+ to other; files changed\]\n\ntwo$/),
  ])
  c.close()
})
