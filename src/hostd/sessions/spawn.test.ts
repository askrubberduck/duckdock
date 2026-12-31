// A chat's subchats (protocol.ts session.start, tell, close): what the human's bounds let it start, and that each news of
// a subchat reaches it once, by itself, when it is free. Scripted agents.
import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Duration } from '../../lib/time.ts'
import { spawnBounds, TYPESAFE_CREDIT_USD } from '../../protocol.ts'
import type {
  Adapter,
  AdapterFactory,
  AdapterStart,
  ProjectId,
  Result,
  Session,
  SessionEvent,
  SubagentStart,
  Workspace,
} from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import type { SpawnSettings } from '../../schema/settings.ts'
import {
  cleanup,
  client,
  fakeFetch,
  ghFixture,
  prView,
  repo,
  start,
  temp,
  until,
  waitStatus,
} from '../hostd-harness.ts'

afterEach(cleanup)
const gh = ghFixture()
// The host's gate model for spawn.native duckdock: a fake TypeSafe, which picks a task by the start's text.
const routes = fakeFetch(/^http:\/\/route\.test\//, ({ body }) => {
  const choice = /say_hi/.test(body.state) ? 'quick' : /review the diff/.test(body.state) ? 'review' : null
  return Response.json(
    { model: 'jev-1', answers: choice ? { task: { type: 'choice', choice, probabilities: { [choice]: 0.9 } } } : {} },
    { headers: { 'X-System-One-Credits': '5' } },
  )
})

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
  const chat = async (permission = 'ask', plan = false, agent = 'claude', workspace = ws.id) => {
    const x = await c.call<Session>('session.create', { workspace, agent, permission, plan })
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

// duck-review's seats, 2026-12-20: a codex reviewer read and wrote the feed against its brief, as duckdock's rules told it to.
test('a subchat started alone has no feed and sees no other chat; one started without it has both', async () => {
  const r = await rig()
  await r.c.call('settings.labs', { board: true, artifacts: false })
  const me = await r.chat()
  const seat = await r.go(me.token, { alone: true }),
    a = await r.taken(1)
  const other = await r.go(me.token),
    b = await r.taken(2)
  const feed = (x: Agent) => [!!x.o.mcp!.env.DUCKDOCK_MCP_BOARD, !!x.o.instructions?.includes('duckdock feed')]
  expect([feed(a), feed(b)]).toEqual([
    [false, false],
    [true, true],
  ])
  expect((await r.row(seat.id)).feedOff).toBe('chat')
  const token = a.o.mcp!.env.DUCKDOCK_MCP_TOKEN!,
    no = 'this chat works on its own: it sees no other chat'
  await expect(r.c.call('session.peers', { token })).rejects.toThrow(no)
  await expect(r.c.call('session.read', { token, session: other.id })).rejects.toThrow(no)
  await expect(r.c.call('session.review', { token })).rejects.toThrow(no)
  await expect(r.c.call('session.review_read', { token })).rejects.toThrow(no)
  await expect(r.c.call('board.read', { token })).rejects.toThrow()
  expect(await r.c.call<unknown[]>('session.peers', { token: b.o.mcp!.env.DUCKDOCK_MCP_TOKEN! })).not.toEqual([])
  r.end(a, 'VERDICT: APPROVE') // its answer still reaches the chat that started it
  r.end(me.ag)
  await until(() => me.ag.sends.some((t) => t.includes('VERDICT: APPROVE')) || null, 10_000, 'its news')
})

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

test("built-in subagents: a subchat's first message holds an own agent's instructions and the chat's redacted history", async () => {
  const r = await rig({
    '.claude/agents/critic.md': '---\nname: critic\ndescription: "Finds faults"\nmodel: opus\n---\nFind every fault.\n',
  })
  const host = await temp()
  mkdirSync(join(host, 'agents'))
  writeFileSync(join(host, 'agents', 'helper.md'), 'Help.\n')
  await r.c.call('settings.setHost', { patch: { env: { CLAUDE_CONFIG_DIR: host } } })
  await r.bounds({ max: 10 })
  // native as-is: refused, and no session_wait listed
  const off = await r.chat()
  expect(off.ag.o.mcp!.env.DUCKDOCK_MCP_SUBAGENTS).toBeUndefined()
  await expect(r.go(off.token, { history: true })).rejects.toThrow('spawn.native')
  await expect(r.go(off.token, { as: 'critic' })).rejects.toThrow('spawn.native')
  const plain = await r.go(off.token)
  await expect(r.c.call('session.wait', { token: off.token, session: plain.id })).rejects.toThrow('spawn.native')
  await r.bounds({ native: 'agent' })
  const me = await r.chat()
  expect(me.ag.o.mcp!.env.DUCKDOCK_MCP_SUBAGENTS).toBe('wait')
  // another chat's subchat is no one's to wait for
  await expect(r.c.call('session.wait', { token: me.token, session: plain.id })).rejects.toThrow('no open subchat')
  me.ag.o.emit({ type: 'assistant_text', text: 'the key is tok-value-123' })
  await r.c.call('secret.set', { name: 'TOK', value: 'tok-value-123' })
  const s = await r.go(me.token, { history: true, as: 'critic', prompt: 'look at the parser' })
  expect((await r.row(s.id)).child).toMatchObject({ history: true, as: 'critic' })
  const first = (await until(
    () => r.agents.find((a) => a.sends[0]?.includes('look at the parser'))?.sends[0] ?? null,
    10_000,
    'its first message',
  ))!
  const at = (x: string) => first.indexOf(x)
  expect(at('Act as the agent critic. Its description: Finds faults Its instructions:')).toBeGreaterThan(-1)
  expect(first).toContain('Find every fault.')
  expect(first).not.toContain('model: opus')
  expect(at('This is the history of the chat that started you')).toBeGreaterThan(at('Find every fault.'))
  expect(first).toContain('HUMAN: hi')
  expect(first).toContain('not yours to carry out')
  expect(first).not.toContain('Last request of the human')
  expect(first).toContain('git status --short') // its own workspace's
  expect(first).not.toContain('tok-value-123')
  expect(at('look at the parser')).toBeGreaterThan(at('Your own task follows the history.'))
  // the host's own agents too; a name not found lists those there are; no path
  await r.go(me.token, { as: 'helper' })
  await expect(r.go(me.token, { as: 'nope' })).rejects.toThrow('no agent nope of claude: critic, helper')
  await expect(r.go(me.token, { as: '../critic' })).rejects.toThrow('as must be a name')
  // a link out of the agents dir, a huge file: refused
  const agents = join(r.ws.dir, '.claude', 'agents')
  writeFileSync(join(host, 'secret.txt'), 'not an agent\n')
  symlinkSync(join(host, 'secret.txt'), join(agents, 'leak.md'))
  await expect(r.go(me.token, { as: 'leak' })).rejects.toThrow('a link out of its agents dir')
  writeFileSync(join(agents, 'big.md'), 'x'.repeat(300 << 10))
  await expect(r.go(me.token, { as: 'big' })).rejects.toThrow('over 256 KB')
}, 30_000)

test('built-in subagents: session.wait gets a subchat answer in the turn, once; a timeout or a stop leaves it a message', async () => {
  const r = await rig()
  await r.bounds({ native: 'agent' })
  const me = await r.chat()
  const wait = (o: object = {}) =>
    r.c.call<Result<'session.wait'>>('session.wait', { token: me.token, session: s.id, ...o })
  const s = await r.go(me.token)
  const kid = await r.taken(1)
  const w = wait()
  await until(async () => ((await r.row(s.id)).child?.wait ? true : null), 10_000, 'the wait')
  r.end(kid, 'found it')
  expect(await w).toMatchObject({ waited: 'done', result: 'found it', status: 'idle' })
  expect((await r.row(s.id)).child?.wait).toBeUndefined()
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  await Bun.sleep(200)
  expect(me.ag.sends).toHaveLength(1) // not again as a message
  // a timeout: the answer comes as a message after all
  await r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'and?' })
  await until(() => (kid.sends.length > 1 ? true : null), 10_000, 'the message')
  expect((await wait({ timeoutSec: 1 })).waited).toBe('timeout')
  r.end(kid, 'that too')
  await until(() => (me.ag.sends.length > 1 ? true : null), 10_000, 'the answer')
  expect(me.ag.sends[1]).toContain('that too')
  // settled with its news still waiting for the busy chat: at once, and the news is taken
  await r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'more' })
  await until(() => (kid.sends.length > 2 ? true : null), 10_000, 'the message')
  r.end(kid, 'third')
  await until(
    async () => ((await r.evs(me.id)).some((e) => e.type === 'message' && e.text === 'third') ? true : null),
    10_000,
    'the news',
  )
  const t0 = Date.now()
  expect(await wait()).toMatchObject({ waited: 'done', result: 'third' })
  expect(Date.now() - t0).toBeLessThan(2000)
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  await Bun.sleep(200)
  expect(me.ag.sends).toHaveLength(2)
  // the human stops the waiting turn: the wait ends, the news comes as a message
  await r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'four' })
  await until(() => (kid.sends.length > 3 ? true : null), 10_000, 'the message')
  const stopped = wait()
  await until(async () => ((await r.row(s.id)).child?.wait ? true : null), 10_000, 'the wait')
  await r.c.call('session.interrupt', { session: me.id })
  expect((await stopped).waited).toBe('stopped')
  r.end(kid, 'four done')
  await until(
    async () => ((await r.evs(me.id)).some((e) => e.type === 'message' && e.text === 'four done') ? true : null),
    10_000,
    'the news',
  )
  // a follow-up on its way: the turn before it does not end the wait, the turn that answers it does
  await r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'five' })
  await until(() => (kid.sends.length > 4 ? true : null), 10_000, 'the message')
  await r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'six' })
  let over = false
  const six = wait().then((x) => ((over = true), x))
  await until(async () => ((await r.row(s.id)).child?.wait ? true : null), 10_000, 'the wait')
  r.end(kid, 'five done')
  await until(() => (kid.sends.length > 5 ? true : null), 10_000, 'the follow-up')
  expect(over).toBe(false)
  r.end(kid, 'six done')
  expect(await six).toMatchObject({ waited: 'done', result: 'six done' })
  // the subchat archived: the wait ends, with what is known of it
  await r.c.call('session.tell', { token: me.token, session: s.id, prompt: 'seven' })
  await until(() => (kid.sends.length > 6 ? true : null), 10_000, 'the message')
  const gone = wait()
  await until(async () => ((await r.row(s.id)).child?.wait ? true : null), 10_000, 'the wait')
  await r.c.call('session.archive', { session: s.id })
  expect(await gone).toMatchObject({ waited: 'stopped', id: s.id })
  // a task that waits for the human's Deliver: refused at once
  await r.bounds({ mode: 'ask' })
  const held = await r.go(me.token)
  await expect(r.c.call('session.wait', { token: me.token, session: held.id })).rejects.toThrow(
    'waits there for the human to deliver',
  )
  // an agent whose MCP client gives up sooner: no session_wait
  const oc = await r.chat('ask', false, 'opencode')
  expect(oc.ag.o.mcp!.env.DUCKDOCK_MCP_SUBAGENTS).toBe('start')
  const ocKid = await r.go(oc.token)
  await expect(r.c.call('session.wait', { token: oc.token, session: ocKid.id })).rejects.toThrow(
    'stops a tool call before a wait ends',
  )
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

test("built-in subagents: the agent's own subagent starts keep to the bounds, through its hook and session.subagent", async () => {
  const r = await rig()
  const bounds = {
    native: 'agent',
    agents: [
      { agent: 'claude', model: 'claude-sonnet-5-5' },
      { agent: 'claude', model: 'haiku' },
      { agent: 'codex', model: 'gpt-5.5' },
    ],
    max: 3,
  }
  expect((await r.chat()).ag.o.subagent).toBeUndefined() // native as-is: the agent's own subagents as they are
  await r.bounds(bounds)
  const me = await r.chat()
  const sub = me.ag.o.subagent!
  const why = (s: NonNullable<AdapterStart['subagent']>, x: SubagentStart) => s.check(x).then((r) => r.deny)
  expect(sub.hook).toMatch(/ hook .*\.json'?$/)
  expect(await why(sub, { tool: 'Agent', check: 'model', model: 'opus' })).toBe(
    "duckdock: opus is outside the human's bounds for subagents. Allowed: claude-sonnet-5-5, haiku.",
  )
  // an alias is the id it names now, as the agent says (claude's model menu): never an older id of its family
  const aliases = { sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5' },
    model = async (m: string, a?: object) => !(await why(sub, { tool: 'Agent', check: 'model', model: m, ...a }))
  expect(
    await Promise.all([
      model('sonnet', { aliases }),
      model('claude-haiku-5', { aliases }),
      model('sonnet'),
      model('claude-haiku-4-5', { aliases }),
      model('claude-sonnet-5', { aliases }),
    ]),
  ).toEqual([true, true, false, false, false])
  expect(await why(sub, { tool: 'Agent', check: 'none' })).toBe(
    'duckdock: only a Workflow starts without a model check.',
  )
  // the chat's own model (a fork): here the agent's default, which the bounds leave out
  expect(await why(sub, { tool: 'Agent', check: 'chat' })).toStartWith(
    "duckdock: the default model is outside the human's bounds",
  )
  expect(await why(sub, { tool: 'Agent', check: 'unknown', type: 'mine' })).toStartWith(
    "duckdock: subagent type mine, whose model duckdock cannot tell, is outside the human's bounds",
  )
  // no alias but claude's: a model id matches exactly
  const cx = await r.chat('ask', false, 'codex')
  expect(await why(cx.ag.o.subagent!, { tool: 'spawn_agent', check: 'model', model: 'gpt-5.5-mini' })).toBe(
    "duckdock: gpt-5.5-mini is outside the human's bounds for subagents. Allowed: gpt-5.5.",
  )
  // a role, which may set its own model, through codex's hook: refused while the bounds name models
  const hook = (cmd: string, input: object) =>
    new Response(Bun.spawn(['sh', '-c', cmd], { stdin: new Blob([JSON.stringify(input)]), stdout: 'pipe' }).stdout)
      .text()
      .then((t) => JSON.parse(t) as { hookSpecificOutput: Record<string, string> })
  const role = await hook(cx.ag.o.subagent!.hook, {
    tool_name: 'spawn_agent',
    tool_input: { agent_type: 'worker', message: 'x' },
  })
  expect(role.hookSpecificOutput.permissionDecisionReason).toStartWith(
    'duckdock: subagent type worker, whose model duckdock cannot tell',
  )
  const ask = (call: string, tool = 'Agent') =>
    r.c.call<Result<'session.subagent'>>('session.subagent', {
      token: me.token,
      tool,
      ...(tool === 'Workflow' ? { check: 'none' } : { check: 'model', model: 'haiku' }),
      call,
    })
  // a session.start under way holds its place: max 1, and the agent asks while the start makes its worktree
  await r.bounds({ ...bounds, max: 1, write: true })
  const going = r.go(me.token, { write: true })
  expect(await ask('b1')).toEqual({
    deny: 'duckdock: this chat runs 1 subagents and subchats, and the human allows 1. Wait for one to end.',
  })
  await going
  await r.bounds(bounds)
  // one live subchat, then three starts in a row: each allowed one runs from its check on, so the third is over max
  expect([await ask('a1'), await ask('a2', 'Workflow'), await ask('a3')]).toEqual([
    {},
    {},
    { deny: 'duckdock: this chat runs 3 subagents and subchats, and the human allows 3. Wait for one to end.' },
  ])
  await expect(r.go(me.token)).rejects.toThrow('3 subchats and subagents already') // session.start counts them too
  // a1 ends; a2, a Workflow, went to the background: its task is that call, counted once
  me.ag.o.emit({ type: 'tool_result', id: 'a1', output: 'done', isError: false })
  me.ag.o.emit({ type: 'tool_result', id: 'a2', output: 'running in the background', isError: false })
  me.ag.o.emit({
    type: 'task',
    task: {
      id: 'w',
      kind: 'agent',
      agentType: 'workflow',
      tool: 'a2',
      description: 'spec',
      status: 'running',
      startedAt: 1,
    },
  })
  expect(await until(async () => ((await ask('a3')).deny ? null : true), 10_000, 'a place')).toBe(true)
  expect((await ask('a4')).deny).toStartWith('duckdock: this chat runs 3 subagents')
  await r.bounds({ mode: 'off' })
  // codex's way: its hook runs the command, the call on stdin, and reads the deny on stdout
  const input = await Bun.file(join(import.meta.dir, '../../adapters/fixtures/codex-hook-input.json')).json() // recorded
  expect(await hook(sub.hook, input)).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: "duckdock: the human's settings let no chat start a subagent.",
    },
  })
  // its token file goes with the chat
  const file = sub.hook.split(' ').at(-1)!.replaceAll("'", '')
  expect(existsSync(file)).toBe(true)
  await r.c.call('session.remove', { session: me.id })
  expect(existsSync(file)).toBe(false)
}, 30_000)

test("built-in subagents, duckdock picks: an open start runs its task's model, by its type or the gate model; another agent's task is denied", async () => {
  const r = await rig()
  await r.c.call('secret.set', { name: 'TYPESAFE_API_KEY', value: 'k' })
  await r.c.call('settings.setHost', {
    patch: {
      decision: { typesafe: { url: 'http://route.test/v1' } },
      factory: { decide: { model: { agent: 'typesafe' } } },
      tasks: {
        search: { models: [{ agent: 'claude', model: 'claude-haiku-5', effort: 'low' }] },
        plan: { models: [{ agent: 'claude', effort: 'minimal' }] },
        review: { models: [{ agent: 'claude' }, { agent: 'codex' }] },
        quick: { when: 'A short errand.', models: [{ agent: 'codex', model: 'gpt-5.5', effort: 'low' }] },
      },
    },
  })
  const bounds = {
    native: 'duckdock',
    tasks: true,
    agents: [
      { agent: 'claude', model: 'claude-haiku-5' },
      { agent: 'claude', model: 'claude-sonnet-5-5' },
      { agent: 'codex' },
    ],
    max: 4,
  }
  await r.bounds(bounds)
  const me = await r.chat()
  const at = {
    tool: 'Agent',
    takes: ['sonnet', 'opus', 'haiku', 'fable'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    aliases: { haiku: 'claude-haiku-5', sonnet: 'claude-sonnet-5-5' },
  }
  // each open start but a0 runs the human's default subagent model, sonnet, which the bounds allow (the chat's own is
  // outside them)
  const ask = (x: object, token = me.token) =>
    r.c.call<Result<'session.subagent'>>('session.subagent', { token, ...at, ...x })
  const routed = async (id = me.id) =>
    (await r.evs(id)).flatMap((e) =>
      e.type === 'subagent_route' ? [(({ type: _, session: _s, seq: _q, ts: _t, ...x }) => x)(e)] : [],
    )
  // the start as the agent chose must fit first: a swap never gets it through
  expect((await ask({ call: 'a0', check: 'model', model: 'opus', open: true, type: 'Explore' })).deny).toStartWith(
    "duckdock: opus is outside the human's bounds",
  )
  // the rule: Explore is a search, no model call; claude's input takes the alias of the row's model
  expect(
    await ask({ call: 'a1', check: 'model', model: 'sonnet', open: true, type: 'Explore', about: 'find the parser' }),
  ).toEqual({
    model: 'haiku',
    effort: 'low',
    context: "duckdock: this subagent runs haiku low, the human's pick for search tasks.",
  })
  expect(routes).toEqual([])
  // a model the agent named stays its choice: only the bounds' check
  expect(await ask({ call: 'a2', check: 'model', model: 'claude-sonnet-5-5', type: 'Explore' })).toEqual({})
  // the classifier: a review runs in codex here, so the native start is denied with a subchat offered; a retry of the
  // same start pays no second call
  const review = {
    deny: 'duckdock: this is a review task, and the human runs it in codex. Start a subchat: session_start with task "review" and history true. session_wait gets its answer in this turn.',
  }
  expect(await ask({ call: 'a3', check: 'model', model: 'sonnet', open: true, about: 'review the diff' })).toEqual(
    review,
  )
  expect(await ask({ call: 'a3b', check: 'model', model: 'sonnet', open: true, about: 'review the diff' })).toEqual(
    review,
  )
  expect(routes.map((x) => [x.auth, Object.keys(x.body.questions.task.criteria)])).toEqual([
    ['Bearer k', ['search', 'plan', 'code', 'routine', 'review', 'opinion', 'quick', 'unclear']],
  ])
  // an effort the input does not take is left out (the bounds fill in the row's model)
  expect(await ask({ call: 'a4', check: 'model', model: 'sonnet', open: true, type: 'Plan' })).toEqual({
    model: 'haiku',
    context: "duckdock: this subagent runs haiku, the human's pick for plan tasks.",
  })
  // unclear: as the agent chose (the human's default subagent model here), held as running
  expect(await ask({ call: 'a5', check: 'model', model: 'haiku', open: true, about: 'something' })).toEqual({})
  expect(routes).toHaveLength(2)
  // four run (a1, a2, a4, a5): denied before any route, no classifier call
  for (const x of [{ type: 'Explore' }, { about: 'review the diff again' }])
    expect((await ask({ call: 'a6', check: 'model', model: 'sonnet', open: true, ...x })).deny).toStartWith(
      'duckdock: this chat runs 4 subagents',
    )
  expect(routes).toHaveLength(2)
  const usd = 5 * TYPESAFE_CREDIT_USD,
    a3 = {
      task: 'review',
      by: 'typesafe',
      from: 'sonnet',
      reason: 'the typesafe classifier',
      agent: 'codex',
    } as const
  expect(await routed()).toEqual([
    {
      call: 'a1',
      task: 'search',
      by: 'rule',
      from: 'sonnet',
      reason: 'subagent type Explore',
      to: 'haiku',
      effort: 'low',
    },
    { call: 'a3', ...a3, usd },
    { call: 'a3b', ...a3 }, // the kept answer: paid once
    { call: 'a4', task: 'plan', by: 'rule', from: 'sonnet', reason: 'subagent type Plan', to: 'haiku' },
  ])
  // codex: a fork (the recorded input: fork_turns omitted) runs the chat's model, untouched; a fresh start's pick goes
  // back as the input's model and reasoning_effort
  await r.bounds({ ...bounds, max: 20 })
  const cx = await r.chat('ask', false, 'codex')
  const input = await Bun.file(join(import.meta.dir, '../../adapters/fixtures/codex-hook-input.json')).json() // recorded
  const hook = (x: object) =>
    new Response(
      Bun.spawn(['sh', '-c', cx.ag.o.subagent!.hook], { stdin: new Blob([JSON.stringify(x)]), stdout: 'pipe' }).stdout,
    ).text()
  expect(await hook(input)).toBe('')
  const fresh = { ...input, tool_use_id: 'call_2', tool_input: { ...input.tool_input, fork_turns: 'none' } }
  expect(JSON.parse(await hook(fresh))).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: { ...fresh.tool_input, model: 'gpt-5.5', reasoning_effort: 'low' },
    },
  })
  expect(await routed(cx.id)).toEqual([
    {
      call: 'call_2',
      task: 'quick',
      by: 'typesafe',
      reason: 'the typesafe classifier',
      usd,
      to: 'gpt-5.5',
      effort: 'low',
    },
  ])
  // a subchat starts no subchat: another agent's task is no deny there, only the bounds' check
  const n = r.agents.length
  const k = await r.go(me.token)
  const kid = await r.taken(n)
  const kidToken = kid.o.mcp!.env.DUCKDOCK_MCP_TOKEN!
  expect(
    await ask({ tool: 'spawn_agent', call: 'k1', check: 'chat', open: true, about: 'review the diff' }, kidToken),
  ).toEqual({})
  expect([routes.length, await routed(k.id)]).toEqual([4, []]) // it was asked: a review, of claude here
  // a repo's file turns the check on or routing off, never routing on: a classifier call is the human's dollars
  const fold = (own: SpawnSettings['native'], file: SpawnSettings['native']) =>
    spawnBounds([{ native: own }], { native: file }).native
  expect([
    fold('agent', 'duckdock'),
    fold('as-is', 'duckdock'),
    fold('duckdock', 'agent'),
    fold('duckdock', 'as-is'),
  ]).toEqual(['agent', 'agent', 'agent', 'duckdock'])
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
  const oc = await r.chat('ask', false, 'opencode') // its own Plan is plan mode too
  await r.c.call('session.configure', { session: oc.id, options: { agent: 'plan' } })
  await expect(r.go(oc.token, { write: true })).rejects.toThrow('plan mode')
  // a subchat starts none
  const kid = await r.taken(1)
  await expect(r.go(kid.o.mcp!.env.DUCKDOCK_MCP_TOKEN!)).rejects.toThrow('starts no subchats')
  const plain = await rig({}, false)
  await plain.bounds({ write: true })
  const x = await plain.chat()
  await expect(plain.go(x.token, { write: true })).rejects.toThrow('not a git repo')
  expect((await plain.go(x.token)).workspace.id).toBe(plain.ws.id)
  // a task's chat: a task of its own, of the same repositories
  const path = plain.ws.dir,
    repos: ProjectId[] = []
  for (const n of ['api', 'web'])
    repos.push((await plain.c.call<{ id: ProjectId }>('project.add', { path: await repo({}, join(path, n)) })).id)
  const task = await plain.c.call<Workspace>('workspace.create', { project: plain.p.id, mode: 'task', repos })
  const lead = await plain.chat('ask', false, 'claude', task.id),
    mine = (await plain.go(lead.token, { write: true })) as Session
  expect([mine.workspace.mode, mine.workspace.id === task.id]).toEqual(['task', false])
  const trees = (await plain.c.call<Workspace[]>('workspace.list')).filter((w) => w.parent === mine.workspace.id)
  expect(trees.map((w) => w.projectId).sort()).toEqual([...repos].sort())
  for (const w of trees) writeFileSync(join(w.dir, 'new.txt'), 'new\n')
  const seen = await plain.c.call<Result<'session.read'>>('session.read', { token: lead.token, session: mine.id })
  expect(seen.stat!.map((f) => f.path).sort()).toEqual(['api/new.txt', 'web/new.txt'])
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
  await r.bounds({ max: 20, tasks: true })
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
  // spawn.tasks off: no task, a named agent still
  await r.bounds({ tasks: false })
  await expect(pick('search')).rejects.toThrow('spawn.tasks')
  await r.go(me.token)
}, 30_000)

test("spawn.tasks: the human's layers turn the matrix on for a project, a trusted repo file only turns it off", async () => {
  const r = await rig({ '.duckdock/settings.toml': '[spawn]\ntasks = false\n' })
  const me = await r.chat()
  const review = () => r.go(me.token, { agent: undefined, task: 'review' })
  await expect(review()).rejects.toThrow('spawn.tasks')
  await r.c.call('settings.setLocal', { project: r.p.id, patch: { spawn: { tasks: true } } })
  expect((await review()).agent).toBe('codex') // the matrix's pick: another family than the chat's claude
  const v = await r.c.call<Result<'settings.get'>>('settings.get', { project: r.p.id })
  await r.c.call('settings.trust', { project: r.p.id, hash: v.trust!.hash })
  await expect(review()).rejects.toThrow('spawn.tasks')
}, 30_000)

test('session.wake: the end of the checks wakes a chat once, over a restart; a subchat answers after its wait for a time; Stop and a rewind end one', async () => {
  const r = await rig()
  const ci = (o: object, ...checks: [string, string][]) =>
    gh({
      view: {
        7: prView('feat', 'main', {
          ...o,
          statusCheckRollup: checks.map(([name, conclusion]) => ({
            __typename: 'CheckRun',
            ...{ name, conclusion, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS' },
          })),
        }),
      },
    })
  await ci({}, ['lint', 'SUCCESS'], ['test', ''])
  const wake = (token: string, o: object) => r.c.call<Result<'session.wake'>>('session.wake', { token, ...o })
  const me = await r.chat()
  const none = await wake(me.token, { prs: [9] }).catch((e: Error) => e.message)
  expect(none).toContain('no wait is set.\n- #9: not read')
  expect((await wake(me.token, { prs: [7], note: 'merge it' })).now).toEqual(['- #7: 1 still run; 1 passed'])
  r.end(me.ag)
  await waitStatus(r.c, me.id, 'idle')
  await r.again()
  expect((await r.row(me.id)).alarm?.prs).toEqual([7])
  await ci({}, ['lint', 'SUCCESS'], ['test', 'SUCCESS'])
  const woken = await until(() => r.agents.slice(1).find((a) => a.sends.length) ?? null, 10_000, 'the wake')
  expect(woken.sends[0]).toContain('the checks ended.\n- #7: 2 passed\nYour note: merge it')
  expect((await r.row(me.id)).alarm).toBeUndefined()
  expect((await r.evs(me.id)).findLast((e) => e.type === 'user')).toMatchObject({ alarm: true, own: true })
  const token = woken.o.mcp!.env.DUCKDOCK_MCP_TOKEN!
  await ci({}, ['test', 'FAILURE'], ['deploy', 'ACTION_REQUIRED'], ['e2e', ''])
  await wake(token, { prs: [7] })
  r.end(woken)
  await until(() => woken.sends[1] ?? null, 10_000, 'the failure')
  expect(woken.sends[1]).toContain('- #7: failed: test; cancelled, or waits for an approval: deploy; 1 still run')
  await ci({ mergeable: 'CONFLICTING' }, ['e2e', '']) // a check that may never end
  await wake(token, { prs: [7] })
  r.end(woken)
  await until(() => woken.sends[2] ?? null, 10_000, 'the conflict')
  expect(woken.sends[2]).toContain('conflicts with its base.\n- #7: 1 still run; it conflicts with its base')
  await gh({ view: { 7: prView('feat', 'main', { state: 'MERGED' }) } })
  expect(await wake(token, { prs: [7] })).toEqual({ now: ['- #7: merged'] })
  expect((await r.row(me.id)).alarm).toBeUndefined()
  // a subchat's answer is that of the turn after its wait, not of the turn that began it
  const n = r.agents.length,
    kidRow = await r.go(token),
    kid = await r.taken(n)
  await wake(kid.o.mcp!.env.DUCKDOCK_MCP_TOKEN!, { minutes: 30 })
  r.end(kid, 'I wait')
  r.end(woken)
  await waitStatus(r.c, kidRow.id, 'idle')
  setSystemTime(Date.now() + 31 * Duration.Minute)
  try {
    await until(() => kid.sends[1] ?? null, 10_000, 'the time')
  } finally {
    setSystemTime()
  }
  r.end(kid, 'it is ready')
  await until(() => woken.sends[3] ?? null, 10_000, 'the answer')
  expect(woken.sends[3]).toContain('it is ready')
  r.end(woken)
  await waitStatus(r.c, me.id, 'idle')
  for (const [method, o] of [['session.interrupt'], ['session.rewind', { seq: 1 }]] as const) {
    await wake(token, { minutes: 30 })
    await r.c.call(method, { session: me.id, ...o })
    expect((await r.row(me.id)).alarm).toBeUndefined()
  }
}, 30_000)

test('session.away: over a restart its time and the end of the checks bring a chat back; a question does at once, a reply only a done one', async () => {
  const r = await rig()
  const ci = (conclusion: string) =>
    gh({
      view: {
        7: prView('feat', 'main', {
          statusCheckRollup: [
            { __typename: 'CheckRun', name: 'test', conclusion, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS' },
          ],
        }),
      },
    })
  await ci('')
  const put = (id: string, until?: unknown) =>
    r.c.call('session.away', { sessions: [id], away: { ...(until !== undefined && { until }) } })
  const back = (id: string) =>
    until(async () => ((x) => (x.away ? null : x))(await r.row(id)), 10_000, `chat ${id} back`)
  const [timed, checked, asks, done] = [await r.chat(), await r.chat(), await r.chat(), await r.chat()]
  await put(timed.id, Date.now() + 30 * Duration.Minute)
  await put(checked.id, { pr: 7, project: asProjectId(r.p.id) })
  await put(asks.id, Date.now() + 30 * Duration.Minute)
  await put(done.id)
  r.end(asks.ag, 'a reply')
  r.end(done.ag, 'a reply')
  expect((await back(done.id)).back).toBeUndefined()
  await waitStatus(r.c, asks.id, 'idle')
  expect((await r.row(asks.id)).away).toBeDefined()
  asks.ag.o.emit({ type: 'approval_request', id: 'a1', tool: 'Bash', input: { command: 'ls' } })
  expect((await back(asks.id)).approval?.id).toBe('a1')
  r.end(timed.ag)
  r.end(checked.ag)
  await waitStatus(r.c, timed.id, 'idle')
  await waitStatus(r.c, checked.id, 'idle')
  await r.again()
  expect((await r.row(checked.id)).away?.until).toEqual({ pr: 7, project: asProjectId(r.p.id) })
  await ci('SUCCESS')
  expect((await back(checked.id)).back).toBeNumber()
  expect((await r.row(timed.id)).away).toBeDefined()
  setSystemTime(Date.now() + 31 * Duration.Minute)
  try {
    expect((await back(timed.id)).back).toBeNumber()
  } finally {
    setSystemTime()
  }
}, 30_000)
