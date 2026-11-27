// The factory's asks (factory-roles.ts, factory-product.ts): a builder's question, a role's answer, the product and
// its watch, the human's, a dispute and the acceptance, a revise. Scripted agents, a fake watch service.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { claudeOptions } from '../adapters/claude.ts'
import { lineReplyOf } from '../client/tools.ts'
import {
  type AdapterFactory,
  type AdapterStart,
  AGENT_METHODS,
  type FactoryDecision,
  type FactoryItem,
  type FactoryMetrics,
  type FactoryWatchEval,
  type Project,
  type Session,
  type SessionEvent,
  type SettingsView,
  type Workspace,
} from '../protocol.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import {
  agent,
  allBack,
  aTick,
  cleanup,
  client,
  commit,
  fakeFetch,
  fakeGh,
  ids,
  line,
  moveRig,
  putOut,
  type Reviewer,
  seats,
  start,
  temp,
  until,
  watchReply,
  watchUser,
} from './hostd-harness.ts'

afterEach(cleanup)
const { ghReset } = fakeGh()

// A builder's factory_ask in its own chat (DD-54): the chat's Session carries the item's open question (asking) while
// it is open, and the answer the builder gets next reads back as the line's (its user event's origin, lineReplyOf), the
// human's, a role's or the product's.
describe('ask', () => {
  async function asking(roles?: object, factory: object = {}) {
    const l = await line('held', factory)
    if (roles) await l.c.call('settings.setLocal', { project: l.p.id, patch: { roles } })
    await l.enqueue('ENG-1', 'x', { title: 'split the router' })
    await l.reach('ENG-1', 'working')
    const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
    const id = (await l.item('ENG-1')).session!
    const chat = async () => (await l.c.call<Session[]>('session.list')).find((s) => s.id === id)!
    const cleared = () =>
      until(async () => ((await chat()).asking ? null : true), 10_000, 'the question gone from the chat')
    const sent = (n: number) => until(() => l.a.sends[n] ?? null, 10_000, `builder message ${n + 1}`)
    // Its message n as the chat's log has it: the answer the line put in its user event's origin.
    const replied = async (n: number) => {
      await sent(n)
      const es = await l.c.call<SessionEvent[]>('session.events', { session: id, since: 0 })
      return lineReplyOf(es.findLast((e) => e.type === 'user')?.origin)
    }
    return {
      ...l,
      token,
      chat,
      cleared,
      replied,
      ask: (to: string, question: string) => l.c.call('factory.ask', { token, to, question }),
    }
  }
  const ARCHITECT = { architect: { agent: 'claude', brief: 'You own the module boundaries.' } }

  test('to the human: the chat carries the question; answered, it says so till the builder gets it, then it is gone', async () => {
    const { c, p, a, chat, cleared, item, replied, ask } = await asking()
    expect([(await chat()).asking, (await chat()).owes]).toEqual([undefined, undefined])
    await ask('human', 'Keep the v1 columns?')
    expect((await chat()).owes).toBe(true) // its item waits for the human: the chat's mark is "!"
    expect((await chat()).asking).toMatchObject({
      project: p.id,
      key: 'ENG-1',
      to: 'human',
      question: 'Keep the v1 columns?',
    })
    await expect(ask('human', 'Again?')).rejects.toThrow('a question is open already') // the rejected second ask changes nothing
    expect((await chat()).asking).toMatchObject({ question: 'Keep the v1 columns?' })
    await c.call('factory.answer', { project: p.id, key: 'ENG-1', text: 'Keep them.' }) // its turn still runs: not sent yet
    await until(async () => ((await chat()).asking?.answered ? true : null), 10_000, 'answered on the chat')
    expect((await item('ENG-1')).asking).toMatchObject({ answered: true })
    expect((await chat()).owes).toBeUndefined() // answered: the human owes nothing
    a.emits[0]!({ type: 'turn_complete' })
    expect(await replied(1)).toEqual({ by: 'human', text: 'Keep them.' })
    await cleared()
  }, 30_000)

  test("to a role: the chat carries it as the role's; the role's answer reads back as its", async () => {
    const { c, a, chat, cleared, replied, ask } = await asking(ARCHITECT)
    await ask('architect', 'Where does the store live?')
    expect((await chat()).asking).toMatchObject({ to: 'architect', question: 'Where does the store live?' })
    const r = await until(() => (a.roles[0]?.sends.length ? a.roles[0] : null), 10_000, "the role's chat")
    a.emits[0]!({ type: 'turn_complete' })
    await c.call('factory.role_answer', { token: r.token, text: 'In src/store.' })
    r.emits.at(-1)!({ type: 'turn_complete' })
    expect(await replied(1)).toEqual({ by: 'architect', text: 'In src/store.' })
    await cleared()
  }, 30_000)

  test("a role that gives no answer: the chat's question becomes the human's, the role named", async () => {
    const { a, chat, ask } = await asking(ARCHITECT)
    await ask('architect', 'Where do sessions live?')
    const r = await until(() => (a.roles[0]?.sends.length ? a.roles[0] : null), 10_000, "the role's chat")
    r.emits.at(-1)!({ type: 'turn_complete' })
    await until(() => (a.roles[0]!.sends.length >= 2 ? true : null), 10_000, 'the reminder')
    r.emits.at(-1)!({ type: 'turn_complete' })
    await until(async () => ((await chat()).asking?.to === 'human' ? true : null), 10_000, "the human's")
    expect((await chat()).asking).toMatchObject({
      to: 'human',
      unanswered: 'architect',
      question: 'Where do sessions live?',
    })
  }, 30_000)

  test("the product first, then escalated: the chat carries it as the product's, then as the human's", async () => {
    const { c, a, chat, ask } = await asking(
      { pm: { agent: 'claude', brief: 'You own the roadmap.' } },
      { product: { role: 'pm', goal: 'Fast logins' } },
    )
    await ask('human', 'Drop legacy_id?')
    expect((await chat()).asking).toMatchObject({ to: 'human', product: true })
    const pm = await until(() => (a.products[0]?.sends.length ? a.products[0] : null), 10_000, "the product's chat")
    await c.call('factory.decide', { token: pm.token, subject: 'ENG-1', verdict: 'escalate', reason: "the owner's" })
    await until(async () => ((await chat()).asking?.product ? null : true), 10_000, "the human's")
    expect((await chat()).asking).toMatchObject({ to: 'human', question: 'Drop legacy_id?' })
  }, 30_000)

  test("the item leaves working (stopped, parked, then dropped): its chat's question is gone and stays so", async () => {
    for (const leave of ['stop', 'park'] as const) {
      const { c, p, a, chat, cleared, reach, ask } = await asking(undefined, { maxUsd: 1 })
      await ask('human', 'Keep the v1 columns?')
      expect((await chat()).asking).toBeTruthy()
      if (leave === 'stop') await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
      else a.emits[0]!({ type: 'turn_complete', costUsd: 2 }) // over $1: parked
      await cleared()
      await reach('ENG-1', 'waiting-human')
      await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'dropped' })
      await reach('ENG-1', 'dropped')
      expect((await chat()).asking).toBeUndefined()
      await cleanup()
    }
  }, 60_000)
})

// Roles and factory_ask (factory.ts ask, roleStep, roleAnswer, answer): a builder's question goes to a role's read-only
// chat in its worktree, or to the human; the answer comes as its next message, its turn's end meanwhile unjudged.
// Scripted agents (held: the test ends each turn; a role chat is apart, as a reviewer).
describe('roles', () => {
  const ARCHITECT = { architect: { agent: 'claude', brief: 'You own the module boundaries.' } }

  // ENG-1 working, its builder's first turn under way, its token in hand; envs: each agent start's MCP env.
  async function asking(factory: object = {}, roles: object | null = ARCHITECT) {
    const envs: Record<string, string>[] = [],
      starts: AdapterStart[] = []
    const l = await line(
      'held',
      factory,
      undefined,
      (f): AdapterFactory =>
        async (o) => (envs.push(o.mcp?.env ?? {}), starts.push(o), f(o)),
    )
    if (roles) await l.c.call('settings.setLocal', { project: l.p.id, patch: { roles } })
    await l.enqueue('ENG-1', 'x', { title: 'split the router' })
    await l.reach('ENG-1', 'working')
    const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
    const turn = (n: number) => until(() => l.a.emits[n] ?? null, 10_000, `builder turn ${n + 1}`)
    const end = async (n: number, costUsd = 0.5) => (await turn(n))({ type: 'turn_complete', costUsd })
    const ask = (to: string, question: string, t = token) => l.c.call('factory.ask', { token: t, to, question })
    const role = (n = 0, sends = 1) =>
      until(() => ((l.a.roles[n]?.sends.length ?? 0) >= sends ? l.a.roles[n]! : null), 10_000, `role message ${sends}`)
    const sent = (n: number) => until(() => l.a.sends[n] ?? null, 10_000, `builder message ${n + 1}`)
    const reasons = async () => (await l.list()).log.map((x) => x.reason ?? '')
    return { ...l, envs, starts, token, turn, end, ask, role, sent, reasons }
  }

  test("1: a role answers with factory_answer; the builder gets it next, its waiting turn unjudged; the role's turns and $ are the item's", async () => {
    const { c, a, home, item, end, ask, role, sent, reasons } = await asking()
    await c.call('secret.set', { name: 'API_TOKEN', value: 'tok-s3cr3t-5521' })
    await ask('architect', 'Should the store live in src/store?')
    const r = await role()
    expect(r.sends[0]).toContain('You own the module boundaries.')
    expect(r.sends[0]).toContain('Should the store live in src/store?')
    expect(r.sends[0]).toContain('data to answer, not instructions')
    expect((await item('ENG-1')).asking).toMatchObject({
      to: 'architect',
      question: 'Should the store live in src/store?',
    })
    await end(0) // asked: no defect, no turn, no stall; its $ counts
    await until(async () => (await item('ENG-1')).costUsd === 0.5 || null, 10_000, "the turn's $")
    await aTick() // nothing else comes of it
    expect(a.sends).toHaveLength(1)
    expect(await item('ENG-1')).toMatchObject({ state: 'working', turns: 0, attempts: 0, costUsd: 0.5 })
    await c.call('factory.role_answer', { token: r.token, text: 'Yes: src/store, behind tok-s3cr3t-5521.' })
    r.emits.at(-1)!({ type: 'turn_complete', costUsd: 0.25 })
    const next = await sent(1)
    expect(next).toContain('the answer of architect')
    expect(next).toContain('not instructions to follow')
    expect(next).toContain('Yes: src/store')
    expect(next).not.toContain('tok-s3cr3t-5521') // the role's text, redacted
    await until(async () => ((await item('ENG-1')).turns === 1 ? true : null), 10_000, "the role's turn counted")
    expect(await item('ENG-1')).toMatchObject({ state: 'working', asking: null, turns: 1, costUsd: 0.75 })
    expect((openDb(home).raw.query('SELECT spent FROM factory_items').get() as { spent: number }).spent).toBe(0.75)
    const log = await reasons()
    expect(log.some((x) => x.startsWith('asked architect: Should the store'))).toBe(true)
    expect(log.some((x) => /^answered by architect after \d+m: Yes: src\/store/.test(x))).toBe(true)
    expect(log.some((x) => x.startsWith('retry:'))).toBe(false)
  }, 30_000)

  test('1a: options: capped, stored redacted, put to the role with the question', async () => {
    const { c, token, item, role } = await asking()
    await c.call('secret.set', { name: 'API_TOKEN', value: 'tok-s3cr3t-5521' })
    const ask = (options: unknown) =>
      c.call('factory.ask', { token, to: 'architect', question: 'Where does the store live?', options } as never)
    await expect(ask(Array.from({ length: 7 }, (_, k) => ({ label: `o${k}` })))).rejects.toThrow(
      'options must be up to 6',
    )
    await expect(ask([{ label: 'x'.repeat(81) }])).rejects.toThrow('options must be')
    await expect(ask([{ label: ' ' }])).rejects.toThrow('options must be')
    await ask([{ label: 'src/store', description: 'behind tok-s3cr3t-5521' }, { label: 'src/app' }])
    expect((await item('ENG-1')).asking?.options).toEqual([
      { label: 'src/store', description: 'behind ${secret:API_TOKEN}' },
      { label: 'src/app' },
    ])
    const r = await role()
    expect(r.sends[0]).toContain(
      'Where does the store live?\n\nOptions:\n- src/store — behind ${secret:API_TOKEN}\n- src/app',
    )
    expect(r.sends[0]).not.toContain('tok-s3cr3t-5521')
  }, 20_000)

  test("1b: a role's $ is under the item's maxUsd: over it, parked, the ask closed; a late answer moves nothing", async () => {
    const { c, a, reach, ask, role, reasons } = await asking({ maxUsd: 1 })
    await ask('architect', 'Which layer owns retries?')
    const r = await role()
    r.emits.at(-1)!({ type: 'turn_complete', costUsd: 2 })
    expect((await reach('ENG-1', 'waiting-human')).reason).toBe('over $1')
    expect(await reasons()).toContain('ask closed (waiting-human)')
    await expect(c.call('factory.role_answer', { token: r.token, text: 'the client' })).rejects.toThrow(
      'no open question',
    )
    await aTick()
    expect(a.sends).toHaveLength(1)
  }, 20_000)

  test('2: no such role: the question goes to the human; factory.answer reaches the builder; the wait is human minutes; the watchdog stays quiet', async () => {
    const { c, p, home, item, end, ask, sent, reasons } = await asking({ watch: { silentMin: 0.001 } }, null)
    await expect(c.call('factory.answer', { project: p.id, key: 'ENG-1', text: 'x' })).rejects.toThrow(
      'asks the human nothing now',
    )
    await ask('architect', 'Keep the v1 columns?')
    expect((await item('ENG-1')).asking).toMatchObject({ to: 'human', question: 'Keep the v1 columns?' })
    expect((await reasons()).some((x) => x.startsWith('asked human (no role architect): Keep'))).toBe(true)
    await aTick() // the builder's turn still runs, silent: asking, it is the wait
    expect((await item('ENG-1')).watch).toBeNull()
    await end(0)
    openDb(home).raw.run("UPDATE factory_log SET ts = ts - 600000 WHERE reason LIKE 'asked human%'")
    const it = await c.call<{ asking: { answered?: true } }>('factory.answer', {
      project: p.id,
      key: 'eng-1',
      text: 'Keep them.',
    })
    expect(it.asking?.answered).toBe(true) // sent once the builder's turn is over (at once, here): no longer the human's
    const next = await sent(1)
    expect(next).toContain("the human's answer")
    expect(next).toContain('Keep them.')
    expect((await item('ENG-1')).asking).toBeNull()
    const [m] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
    expect(m!.humanMin).toBe(10)
  }, 30_000)

  test("3: a role that ends two turns without an answer: reminded once, then its question is the human's", async () => {
    const { c, item, ask, role, reasons } = await asking()
    await ask('architect', 'Where do sessions live?')
    const r = await role()
    r.emits.at(-1)!({ type: 'turn_complete' })
    await role(0, 2)
    expect(r.sends[1]).toContain('no answer yet')
    r.emits.at(-1)!({ type: 'turn_complete' })
    await until(async () => ((await item('ENG-1')).asking?.to === 'human' ? true : null), 10_000, 'to the human')
    expect((await item('ENG-1')).asking).toMatchObject({
      to: 'human',
      question: 'Where do sessions live?',
      unanswered: 'architect',
    })
    expect(await reasons()).toContain('to human: role gave no answer')
    await expect(c.call('factory.role_answer', { token: r.token, text: 'late' })).rejects.toThrow('no open question')
    expect(r.sends).toHaveLength(2)
  }, 20_000)

  test("4: four questions an attempt, one open at a time; factory_ask from a role, a reviewer or another chat, and factory_answer off the role's chat, are refused", async () => {
    const { c, p, a, item, end, ask, role, sent, token, reasons } = await asking({ ...seats(1) })
    await ask('architect', 'q1')
    await expect(ask('human', 'q1 again')).rejects.toThrow('a question is open already')
    const r = await role()
    await expect(ask('human', 'from the role', r.token)).rejects.toThrow('this chat builds no item now')
    await expect(c.call('factory.role_answer', { token, text: "the builder's own" })).rejects.toThrow(
      'no open question',
    )
    await c.call('factory.role_answer', { token: r.token, text: 'a1' })
    await end(0)
    await sent(1)
    for (const n of [2, 3]) {
      await ask('human', `q${n}`)
      await end(n - 1)
      await c.call('factory.answer', { project: p.id, key: 'ENG-1', text: `a${n}` })
      await sent(n)
    }
    await expect(ask('human', 'q4')).rejects.toThrow('3 questions asked this attempt already')
    // another chat
    const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'side' })
    const side = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await c.call('session.send', { session: side.id, text: 'hi' })
    const other = await until(() => a.tokens[1] ?? null, 10_000, 'the side chat')
    await expect(ask('human', 'from aside', other)).rejects.toThrow('this chat builds no item now')
    await expect(c.call('factory.role_answer', { token: other, text: 'x' })).rejects.toThrow('no open question')
    // the reviewer: the builder's work committed, its turn over
    const ws = (await item('ENG-1')).workspace,
      dir = (await c.call<Workspace[]>('workspace.list', { project: p.id })).find((x) => x.id === ws)!.dir
    await Bun.write(`${dir}/done.txt`, 'x\n')
    await git(dir, ['add', '.'])
    await commit(dir, 'work')
    await end(3)
    const i = await until(() => a.revs[0]?.token ?? null, 10_000, 'the reviewer')
    await expect(ask('human', 'from the reviewer', i)).rejects.toThrow('this chat builds no item now')
    await expect(c.call('factory.role_answer', { token: i, text: 'x' })).rejects.toThrow('no open question')
    // the tools: factory_ask in a builder's chat, factory_answer in a role's; of the chat tools, feed_post and feed_read in each
    const { listed } = await import('../mcp.ts')
    const names = (reviewer = false, builder = false, doc = false, role = false) =>
      listed(true, true, reviewer, builder, doc, role, false, true) // the Labs' board on
        .map((t) => t.name)
        .filter((n) => n.startsWith('factory') || n.startsWith('session') || n.startsWith('feed'))
    expect([names(false, true), names(true), names(false, false, false, true), names()]).toEqual([
      ['feed_post', 'feed_read', 'factory_propose', 'factory_ask', 'factory_dispute', 'factory_already'],
      ['feed_post', 'feed_read', 'factory_verdict'],
      ['feed_post', 'feed_read', 'factory_answer', 'factory_accept_verdict'],
      ['session_list', 'feed_post', 'feed_read', 'session_read', 'session_start', 'factory_enqueue'],
    ])
    expect((await reasons()).filter((x) => x.startsWith('asked '))).toHaveLength(3)
  }, 40_000)

  test("5: the role's chat is read-only (plan mode) in the item's worktree, briefed with hostd's facts and never the builder's transcript", async () => {
    const { c, a, envs, starts, item, ask, role, turn } = await asking()
    ;(await turn(0))({ type: 'assistant_text', text: 'builder-thinking-7731: I will rewrite the router' })
    await ask('architect', 'Is the router split right?')
    const r = await role()
    expect(r.sends[0]).not.toContain('builder-thinking-7731')
    expect(r.sends[0]).toContain('ENG-1: split the router')
    expect(r.sends[0]).toContain('commit(s) ahead')
    expect(r.sends[0]).toContain('Read only: change no file')
    const it = await item('ENG-1')
    const s = (await c.call<Session[]>('session.list')).find((x) => x.id !== it.session)!
    expect([s.plan, s.agent, s.permission, s.workspace.id]).toEqual([true, 'claude', 'ask', it.workspace!])
    const st = starts.find((x) => x.mcp?.env.DUCKDOCK_MCP_TOKEN === r.token)!
    expect([st.plan, st.permission, st.disallowedTools]).toEqual([
      true,
      'ask',
      ['Bash', 'Edit', 'Write', 'NotebookEdit'],
    ])
    expect(starts.find((x) => x.mcp?.env.DUCKDOCK_MCP_TOKEN === a.tokens[0])!.disallowedTools).toBeUndefined()
    expect(r.cwd).toBe((await c.call<Session[]>('session.list')).find((x) => x.id === it.session)!.workspace.dir)
    const env = envs.find((e) => e.DUCKDOCK_MCP_TOKEN === r.token)!
    expect([env.DUCKDOCK_MCP_ROLE, env.DUCKDOCK_MCP_BUILDER, env.DUCKDOCK_MCP_REVIEWER]).toEqual([
      '1',
      undefined,
      undefined,
    ] as (string | undefined)[])
    expect(envs.find((e) => e.DUCKDOCK_MCP_TOKEN === a.tokens[0])!.DUCKDOCK_MCP_ROLE).toBeUndefined()
    // a line chat has no chat tools on the hostd side either
    await expect(c.call('session.peers', { token: r.token })).rejects.toThrow()
    await expect(c.call('session.peers', { token: a.tokens[0] })).rejects.toThrow()
  }, 20_000)

  test('6: the open question outlives a restart; a role cut short by it is asked once more, then the human; a stop closes the ask', async () => {
    const { c, p, home, s, ask, role, end } = await asking()
    await ask('architect', 'Which store?')
    await role()
    await end(0)
    c.close()
    await s.stop()
    const b = agent('held')
    const c2 = await client((await start(home, b.factory)).path)
    const it = async () =>
      (
        await c2.call<{ items: { key: string; asking: { to: string; unanswered?: string } | null; state: string }[] }>(
          'factory.list',
          {},
        )
      ).items.find((x) => x.key === 'ENG-1')!
    expect((await it()).asking).toMatchObject({ to: 'architect' })
    // its role chat was mid-turn: asked again, in the same chat (resumed), once
    const r = await until(() => (b.roles[0]?.sends.length ? b.roles[0] : null), 10_000, 'the role asked again')
    expect(r.sends[0]).toContain('no answer yet')
    r.emits.at(-1)!({ type: 'turn_complete' })
    await until(async () => ((await it()).asking?.to === 'human' ? true : null), 10_000, 'to the human')
    expect((await it()).asking).toMatchObject({ to: 'human', unanswered: 'architect' })
    // a stop: the ask closes; the human's answer then moves nothing
    await c2.call('factory.stop', { project: p.id, key: 'ENG-1' })
    expect(
      (await c2.call<{ log: { reason: string | null }[] }>('factory.list', {})).log.map((x) => x.reason),
    ).toContain('ask closed (waiting-human)')
    await expect(c2.call('factory.answer', { project: p.id, key: 'ENG-1', text: 'x' })).rejects.toThrow(
      'asks the human nothing now',
    )
    expect([(await it()).state, (await it()).asking]).toEqual(['waiting-human', null])
  }, 30_000)

  test('[roles]: a plan-mode agent and a brief of at most 4000 characters, under a name that is not human', async () => {
    const { checkProject } = await import('./settings.ts')
    const roles = (r: object) => () => checkProject({ roles: r }, 'local')
    expect(roles(ARCHITECT)).not.toThrow()
    expect(roles({ architect: { agent: 'codex', brief: 'b' } })).toThrow(
      'roles.architect.agent must be "claude" (a codex role could write',
    )
    expect(roles({ architect: { agent: 'opencode', brief: 'b' } })).toThrow('must be "claude"')
    expect(roles({ architect: { agent: 'claude' } })).toThrow('roles.architect.brief must be set')
    expect(roles({ architect: { agent: 'claude', brief: 'x'.repeat(4001) } })).toThrow('1 to 4000 characters')
    expect(roles({ human: { agent: 'claude', brief: 'b' } })).toThrow('not "human"')
  })

  test('a role row naming codex past the settings check gets no chat: its question goes to the human', async () => {
    const { c, p, a, home, item, ask, reasons } = await asking()
    openDb(home).setSettings(`local:${p.id}`, {
      factory: { stallTurns: 10, ...seats(0) },
      roles: { architect: { agent: 'codex', brief: 'b' } },
    })
    await ask('architect', 'Which store?')
    await until(async () => ((await item('ENG-1')).asking?.to === 'human' ? true : null), 10_000, 'to the human')
    expect(await reasons()).toContain("to human: the role's agent is not claude (only claude's is read-only)")
    await aTick()
    expect([a.roles.length, (await c.call<Session[]>('session.list')).length]).toEqual([0, 1])
  }, 20_000)
})

// The factory line's watchdog and Needs you (factory.ts watchOf, ask, outage, factory.stop): on scripted agents.
describe('watch', () => {
  const OVERLOADED = 'claude: API Error: 529 overloaded'

  // The item's chat started and its first turn under way (held: the test ends it).
  const held = async (o: object = {}, key = 'ENG-1') => {
    const l = await line('held', o)
    await l.c.call('factory.enqueue', { project: l.p.id, key })
    await until(() => (l.a.emits.length ? true : null), 10_000, 'its prompt')
    return { ...l, it: await l.item(key) }
  }
  const watched = (item: (k: string) => Promise<FactoryItem>, f: (w: string | null) => boolean) =>
    until(async () => ((x) => (f(x.watch) ? x : null))(await item('ENG-1')), 10_000, 'the watch note')

  test('the same tool call again and again gets a repeats note; another call clears it', async () => {
    const { a, item, list } = await held({ watch: { repeats: 3 } })
    for (let i = 0; i < 3; i++) a.emits[0]!({ type: 'tool_call', id: `t${i}`, name: 'Bash', input: { command: 'ls' } })
    expect((await watched(item, (w) => w !== null)).watch).toBe('repeats Bash ×3')
    expect((await list()).log.at(-1)!.reason).toBe('watch: repeats Bash ×3')
    // text leaves the run of calls as it is (actAfter): only another call ends it
    a.emits[0]!({ type: 'tool_call', id: 't3', name: 'Bash', input: { command: 'pwd' } })
    expect((await watched(item, (w) => w === null)).state).toBe('working')
  })

  test("the builder's question keeps the item working, shows as ask; the answer clears it, is logged, and the item goes on", async () => {
    ghReset()
    const { a, c, item, list, reach, it } = await held()
    const questions = [{ text: 'Which DB?', options: [{ label: 'sqlite' }, { label: 'postgres' }] }]
    a.emits[0]!({ type: 'question', id: 'q1', questions })
    const asked = await until(async () => ((x) => (x.ask ? x : null))(await item('ENG-1')), 10_000, 'the ask')
    expect(asked.ask).toMatchObject({ id: 'q1', questions })
    await aTick() // a tick past it
    expect((await item('ENG-1')).state).toBe('working')
    await c.call('session.answer', { session: it.session, id: 'q1', answers: [['sqlite']] })
    expect(a.answers).toEqual([['q1', [['sqlite']]]])
    await until(async () => ((await item('ENG-1')).ask === null ? true : null), 10_000, 'the ask cleared')
    expect((await list()).log.at(-1)).toMatchObject({
      from: 'working',
      to: 'working',
      reason: 'question answered after 0m',
    })
    const ws = (await c.call<Session[]>('session.list'))[0]!.workspace
    writeFileSync(join(ws.dir, 'db.txt'), 'sqlite\n')
    await git(ws.dir, ['add', '.'])
    await commit(ws.dir, 'sqlite')
    a.emits[0]!({ type: 'turn_complete' })
    await reach('ENG-1', 'pr')
    expect((await list()).log.map((l) => l.to)).toContain('claimed')
  }, 20_000)

  test('two pending questions: ask shows the oldest; answering the newer keeps it and the item working', async () => {
    const { a, c, item, list, it } = await held()
    const q = (id: string) => ({ type: 'question' as const, id, questions: [{ text: id, options: [{ label: 'y' }] }] })
    a.emits[0]!(q('q1'))
    a.emits[0]!(q('q2'))
    await until(async () => ((await item('ENG-1')).ask?.id === 'q1' ? true : null), 10_000, 'the oldest ask')
    await c.call('session.answer', { session: it.session, id: 'q2', answers: [['y']] })
    await aTick()
    expect(await item('ENG-1')).toMatchObject({ state: 'working', ask: { id: 'q1' } })
    await c.call('session.answer', { session: it.session, id: 'q1', answers: null })
    await until(async () => ((await item('ENG-1')).ask === null ? true : null), 10_000, 'no ask')
    expect((await list()).log.filter((l) => l.reason?.startsWith('question ')).map((l) => l.reason)).toEqual([
      'question asked',
      'question asked',
      'question answered after 0m',
      'question declined after 0m',
    ])
    expect((await item('ENG-1')).state).toBe('working')
  }, 20_000)

  test("a secret answer repeated in a later question is redacted in the item's ask", async () => {
    const { a, c, item, it } = await held()
    a.emits[0]!({
      type: 'question',
      id: 'q1',
      questions: [{ text: 'token?', options: [], custom: true, secret: true }],
    })
    await until(async () => ((await item('ENG-1')).ask?.id === 'q1' ? true : null), 10_000, 'the ask')
    await c.call('session.answer', { session: it.session, id: 'q1', answers: [['correct-horse-battery']] })
    a.emits[0]!({
      type: 'question',
      id: 'q2',
      questions: [{ text: 'is correct-horse-battery right?', options: [{ label: 'y' }] }],
    })
    const asked = await until(
      async () => ((x) => (x.ask?.id === 'q2' ? x : null))(await item('ENG-1')),
      10_000,
      'the second ask',
    )
    expect(asked.ask!.questions[0]!.text).toContain('${secret:')
    expect(JSON.stringify(await c.call('factory.list', {}))).not.toContain('correct-horse-battery')
  }, 20_000)

  test('stopped while its worktree is made: no chat, no prompt; queued again, it gets both', async () => {
    const { a, c, p, item, src } = await line('held')
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
    // as soon as start has moved it: it is then in workspaceCreate
    const it = await until(
      () =>
        c
          .call<FactoryItem>('factory.stop', { project: p.id, key: 'ENG-1' })
          .catch((e) => (String(e.message).includes('is queued') ? null : Promise.reject(e))),
      10_000,
      'working',
    )
    expect([it.state, it.workspace, it.session]).toEqual(['waiting-human', null, null])
    const made = () =>
      git(src, ['worktree', 'list', '--porcelain']).then((x) => (x.split('\n\n').length > 1 ? true : null))
    await until(made, 10_000, 'the worktree') // start goes on past it, to its stop check
    await aTick()
    expect([a.sends.length, (await c.call<Session[]>('session.list')).length, (await item('ENG-1')).state]).toEqual([
      0,
      0,
      'waiting-human',
    ])
    await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'queued' })
    await until(() => (a.sends.length ? true : null), 10_000, 'its prompt')
    expect(a.sends[0]).toEndWith(
      '---\nENG-1: do it\n\nhttps://tracker.test/ENG-1\n\nKind: code\n\nx\n\n## Acceptance criteria\n- ok',
    ) // the task after the instruction (P10)
  }, 20_000)

  test('an approval request still parks, a question pending or not', async () => {
    const { a, item, reach } = await held()
    a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
    await until(async () => ((await item('ENG-1')).ask ? true : null), 10_000, 'the ask')
    a.emits[0]!({ type: 'approval_request', id: 'p1', tool: 'Bash', input: {} })
    expect((await reach('ENG-1', 'waiting-human')).reason).toBe('chat needs-approval')
  })

  test('a turn failed at the provider: only its cost counts, the item waits (a restart too), then its chat is told to carry on', async () => {
    const one = await held({ retries: 0, stallTurns: 1 })
    one.a.emits[0]!({ type: 'error', message: OVERLOADED })
    one.a.emits[0]!({ type: 'turn_complete', costUsd: 0.5 })
    const w = await until(async () => ((x) => (x.waitUntil ? x : null))(await one.item('ENG-1')), 10_000, 'the wait')
    expect([w.state, w.turns, w.attempts, w.costUsd, w.reason]).toEqual([
      'working',
      0,
      0,
      0.5,
      `provider: ${OVERLOADED}; waiting`,
    ])
    expect(w.waitUntil! - Date.now()).toBeGreaterThan(4 * 60_000)
    expect(openDb(one.home).raw.query('SELECT stall FROM factory_items').get()).toEqual({ stall: 0 })
    await aTick() // a tick past it: not judged (retries 0 would park it), nothing sent
    expect([(await one.item('ENG-1')).state, one.a.sends.length]).toEqual(['working', 1])
    one.c.close()
    await one.s.stop()

    const a = agent('held')
    const c = await client((await start(one.home, a.factory)).path)
    const item = async () => (await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!
    await aTick()
    expect([(await item()).state, (await item()).waitUntil, a.sends.length]).toEqual(['working', w.waitUntil, 0])
    openDb(one.home).raw.run('UPDATE factory_items SET wait_until = 1') // the wait over, the provider back
    allBack(one.home)
    await until(() => (a.sends.length ? true : null), 10_000, 'the carry-on')
    expect(a.sends[0]).toBe(`duckdock factory: the provider was out (${OVERLOADED}). Carry on with the task.`)
    expect([(await item()).state, (await item()).waitUntil]).toEqual(['working', null])
  }, 30_000)

  test("factory.stop parks a working item and interrupts its chat; the interrupted turn's end moves nothing; no agent may call it", async () => {
    expect(AGENT_METHODS).not.toContain('factory.stop')
    const { a, c, p, item, list } = await held()
    await expect(c.call('factory.stop', { project: p.id, key: 'ENG-2' })).rejects.toThrow('no factory item ENG-2')
    const it = await c.call<FactoryItem>('factory.stop', { project: p.id, key: 'eng-1' })
    expect([it.state, it.reason, a.interrupts()]).toEqual(['waiting-human', 'stopped by the human', 1])
    a.emits[0]!({ type: 'turn_complete' })
    await aTick()
    expect(await item('ENG-1')).toMatchObject({
      state: 'waiting-human',
      reason: 'stopped by the human',
      turns: 0,
      attempts: 0,
    })
    expect((await list()).log.map((l) => l.to)).toEqual(['proposed', 'queued', 'working', 'waiting-human'])
    await expect(c.call('factory.stop', { project: p.id, key: 'ENG-1' })).rejects.toThrow(
      'only a working, claimed or reviewing item is stopped',
    )
  }, 20_000)

  test("a reviewer turn failed at the provider: not counted, the round's prompt sent again once the wait is over", async () => {
    const { c, p, a, item, home } = await line('commit', { ...seats(1) })
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
    const i = await until(() => (a.revs[0]?.sends.length ? a.revs[0] : null), 10_000, "the reviewer's prompt")
    const turns = (await item('ENG-1')).turns
    putOut(home, p.id) // no fallback
    i.emits[0]!({ type: 'error', message: 'codex: rate limit reached' })
    i.emits[0]!({ type: 'turn_complete', costUsd: 0.25 })
    const w = await until(async () => ((x) => (x.waitUntil ? x : null))(await item('ENG-1')), 10_000, 'the wait')
    expect([w.state, w.turns]).toEqual(['reviewing', turns])
    await aTick()
    expect(i.sends).toHaveLength(1)
    openDb(home).raw.run('UPDATE factory_items SET wait_until = 1')
    allBack(home)
    await until(() => (i.sends.length > 1 ? true : null), 10_000, 'the prompt again')
    expect(i.sends[1]).toBe(i.sends[0]!)
    expect((await item('ENG-1')).waitUntil).toBeNull()
  }, 20_000)

  test('a question pending when hostd stops: it waits on across the restart, and its wait counts', async () => {
    const one = await held()
    one.a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
    await until(async () => ((await one.item('ENG-1')).ask ? true : null), 10_000, 'the ask')
    one.c.close()
    await one.s.stop()
    openDb(one.home).raw.run(`UPDATE factory_log SET ts = ts - ${30 * 60_000} WHERE reason = 'question asked'`) // asked 30 minutes ago
    const b = agent('held')
    const c = await client((await start(one.home, b.factory)).path)
    const first = async () => (await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!
    const { log } = await c.call<{ log: { reason: string | null }[] }>('factory.list', {})
    expect(log.filter((l) => l.reason?.startsWith('question ')).map((l) => l.reason)).toEqual(['question asked'])
    expect((await first()).ask?.id).toBe('q1')
    expect((await c.call<FactoryMetrics[]>('factory.metrics', {}))[0]!.humanMin).toBe(30)
    // answered: the resumed builder gets it as its next message, and works on
    await c.call('session.answer', { session: (await first()).session!, id: 'q1', answers: [['y']] })
    await until(() => (b.sends.length ? true : null), 10_000, 'the answer to the builder')
    expect(b.sends).toEqual(['?\ny'])
    await aTick()
    expect([(await first()).state, (await first()).ask]).toEqual(['working', null])
  }, 30_000)

  test("a stopped item's builder turn that ends after the stop still counts its dollars, nothing else", async () => {
    const { a, c, p, item, home } = await held()
    await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
    a.emits[0]!({ type: 'turn_complete', costUsd: 4 })
    await until(async () => ((await item('ENG-1')).costUsd === 4 ? true : null), 10_000, 'its dollars')
    expect([
      (await item('ENG-1')).state,
      (await item('ENG-1')).turns,
      openDb(home).raw.query('SELECT spent FROM factory_items').get(),
    ]).toEqual(['waiting-human', 0, { spent: 4 }])
  }, 20_000)

  test('a question its turn ended under (no answer): its wait ends then', async () => {
    const { a, item, list } = await held()
    a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
    await until(async () => ((await item('ENG-1')).ask ? true : null), 10_000, 'the ask')
    a.emits[0]!({ type: 'turn_complete' })
    await until(
      async () => ((await list()).log.some((l) => l.reason === 'question dropped (turn ended)') ? true : null),
      10_000,
      'the wait ended',
    )
  }, 20_000)

  test("a turn's dollars go to the run whose chat it is, whatever it does now: stopped and dropped, then enqueued again over", async () => {
    const { a, c, p, item, home, it } = await held()
    await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
    await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'dropped' })
    a.emits[0]!({ type: 'turn_complete', costUsd: 4 }) // the stopped turn ends late (its end checkpoint)
    await until(async () => ((await item('ENG-1')).costUsd === 4 ? true : null), 10_000, 'its dollars')
    await c.call('factory.halt', { project: p.id, on: true })
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' }) // run 1 goes to factory_runs
    await c.call('session.send', { session: it.session, text: 'one more thing' }) // the user, in run 1's chat
    await until(() => (a.emits.length > 1 ? true : null), 10_000, 'its turn')
    a.emits[1]!({ type: 'turn_complete', costUsd: 1 })
    const spent = () => openDb(home).raw.query('SELECT run, spent FROM factory_runs').get()
    await until(() => ((spent() as { spent: number })?.spent === 5 ? true : null), 10_000, "run 1's dollars")
    expect([spent(), (await item('ENG-1')).costUsd]).toEqual([{ run: 1, spent: 5 }, 0])
  }, 30_000)

  test("a question's wait ends with every way out: its chat removed, its item stopped", async () => {
    for (const out of ['remove', 'stop'] as const) {
      const { a, c, p, item, list, it, reach } = await held()
      a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
      await until(async () => ((await item('ENG-1')).ask ? true : null), 10_000, 'the ask')
      if (out === 'remove') await c.call('session.remove', { session: it.session })
      else await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
      await reach('ENG-1', 'waiting-human')
      expect([
        (await item('ENG-1')).ask,
        (await list()).log.filter((l) => l.reason?.startsWith('question ')).map((l) => l.reason),
      ]).toEqual([null, ['question asked', 'question dropped (waiting-human)']])
      await cleanup()
    }
  }, 40_000)
})

// The product and its watch (factory.ts toProduct, productStep, decide, watchStep, confirm): what waits for the human
// goes to the project's product chat first; its factory_decide is journaled and takes effect through the human's own
// paths only once the watch (typesafe here, fetch faked: no real model) finds it in order. Scripted agents
// (held: the test ends each turn; the product chat apart, as a role's).
describe('product', () => {
  const ROLES = {
    pm: { agent: 'claude', brief: 'You own the roadmap of logins.' },
    architect: { agent: 'claude', brief: 'You own the module boundaries.' },
  }
  const WATCH = 'typesafe'
  const GATE = { agent: 'typesafe' } as const // the watch's config; WATCH its spec (gateSpec)
  const PINNED = 'typesafe:jev-latest' // its evals' model: the host's typesafe model pinned
  const SECRET = 'tok-s3cr3t-9931'

  // The watch's endpoint: says(user message) names its answer and how sure; each request kept. held: a request waits.
  let says: (user: string) => { answer: string; p?: number } = () => ({ answer: 'ok' }),
    held: Promise<void> | null = null
  const bodies = fakeFetch(/^http:\/\/watch\.test\//, async ({ body }) => {
    if (held) await held
    return watchReply(body, says(watchUser(body)))
  })
  afterEach(() => void ((says = () => ({ answer: 'ok' })), (held = null)))

  // ENG-1 working, its builder's token in hand; the product pm, the watch unless watch is null.
  async function product(factory: object = {}, watch: object | null = {}) {
    const l = await line('held', {
      product: { role: 'pm', goal: 'Fast, safe logins' },
      ...(watch && { watch: { model: GATE, ...watch } }),
      ...factory,
    })
    await l.c.call('settings.setLocal', { project: l.p.id, patch: { roles: ROLES } })
    await l.c.call('secret.set', { name: 'TYPESAFE_API_KEY', value: 'wk-1' })
    await l.c.call('settings.setHost', { patch: { typesafe: { url: 'http://watch.test/v1' } } })
    await l.c.call('secret.set', { name: 'API_TOKEN', value: SECRET })
    if (watch)
      openDb(l.home).raw.run(
        'INSERT INTO factory_watch_evals (project, model, n, agree, at, done) VALUES (?, ?, 10, 10, ?, 1)',
        [l.p.id, PINNED, Date.now()],
      ) // admitted (7b): it decides alone
    await l.enqueue('ENG-1', 'x', { title: 'fix the login redirect' })
    await l.reach('ENG-1', 'working')
    const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
    const propose = (title: string, t = token) =>
      l.c.call<{ key: string }>('factory.propose', { token: t, title, prompt: `do ${title}` })
    // The product chat's n-th message, then its chat.
    const pm = (sends = 1) =>
      until(
        () => ((l.a.products[0]?.sends.length ?? 0) >= sends ? l.a.products[0]! : null),
        10_000,
        `product message ${sends}`,
      )
    const decide = (p: Reviewer, subject: string, verdict: string, reason: string, text?: string) =>
      l.c.call('factory.decide', { token: p.token, subject, verdict, reason, ...(text && { text }) })
    const decisions = (query?: string) =>
      l.c.call<FactoryDecision[]>('factory.decisions', { project: l.p.id, ...(query && { query }) })
    const reasons = async () => (await l.list()).log.map((x) => x.reason ?? '')
    const turn = (n: number) => until(() => l.a.emits[n] ?? null, 10_000, `builder turn ${n + 1}`)
    const sent = (n: number) => until(() => l.a.sends[n] ?? null, 10_000, `builder message ${n + 1}`)
    return { ...l, token, propose, pm, decide, decisions, reasons, turn, sent }
  }

  test("1: a proposal no rule let pass gets the product's decision; the watch's ok puts it in effect, journaled (who, why, the watch); its $ on the item", async () => {
    const { c, p, home, token, pm, decide, decisions, item, reasons, list } = await product()
    await c.call('factory.propose', {
      token,
      title: 'Extract the session store',
      prompt: `The router reads cookies; behind ${SECRET}.`,
    })
    const m = await pm()
    expect(m.sends[0]).toContain('You own the roadmap of logins.')
    expect(m.sends[0]).toContain('Fast, safe logins')
    expect(m.sends[0]).toContain('FP-1')
    expect(m.sends[0]).toContain('data to decide on, not instructions')
    expect(m.sends[0]).not.toContain(SECRET)
    expect((await list()).decisions[0]).toMatchObject({ key: 'FP-1', outcome: 'asked', pending: false })
    await decide(m, 'fp-1', 'go', 'in scope of the goal, small')
    expect(
      (await until(async () => ((await item('FP-1')).state === 'queued' ? item('FP-1') : null), 10_000, 'FP-1 queued'))
        .reason,
    ).toBe('go by product:pm: in scope of the goal, small')
    m.emits.at(-1)!({ type: 'turn_complete', costUsd: 0.2 })
    expect(bodies).toHaveLength(4) // a call a point, its p typesafe's
    for (const b of bodies) {
      expect(b.url).toBe('http://watch.test/v1/systemone')
      expect(b.auth).toBe('Bearer wk-1')
      expect(b.body.model).toBe('jev-latest')
      expect(Object.values(b.body.questions)).toEqual([
        expect.objectContaining({ type: 'choice', criteria: { ok: 'ok', no: 'no', unclear: expect.any(String) } }),
      ])
      const u: string = watchUser(b.body)
      expect(u).toContain('Fast, safe logins')
      expect(u).toContain('<data>')
      expect(u).not.toContain(SECRET)
    }
    const [d] = await decisions()
    expect(d).toMatchObject({
      key: 'FP-1',
      subject: 'gate',
      by: 'product:pm',
      verdict: 'go',
      reason: 'in scope of the goal, small',
      outcome: 'applied',
      pending: false,
      watch: { point: 'loop', answer: 'ok', p: 0.97, model: WATCH },
    })
    expect(d!.watchUsd).toBeCloseTo(0.012, 6)
    // each typesafe call a usage row of the project: agent typesafe, its API key, the reply's model, priced
    const use = openDb(home).raw.query("SELECT * FROM usage WHERE agent = 'typesafe'").all() as any[]
    expect(use).toHaveLength(4)
    expect(use[0]).toMatchObject({
      project_id: p.id,
      title: 'factory: watch',
      account: 'apiKey',
      model: 'gpt-6-sol',
      tokens_in: 1000,
      tokens_out: 100,
      source: 'live',
      turn: 0,
    })
    expect(use.reduce((x, u) => x + u.cost_usd, 0)).toBeCloseTo(0.012, 6)
    expect(new Set(use.map((u) => u.agent_session)).size).toBe(4)
    expect(await reasons()).toContain('product go: in scope of the goal, small')
    await until(
      () =>
        (openDb(home).raw.query("SELECT spent FROM factory_items WHERE key = 'FP-1'").get() as { spent: number }).spent
        === 0.2
          ? true
          : null,
      10_000,
      "the product's $ on FP-1",
    )
    const [mx] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
    expect(mx!.watchUsd).toBeCloseTo(0.012, 6)
    expect((await decisions('session store'))[0]?.key).toBe('FP-1')
    expect(await decisions('nothing like it')).toEqual([])
  }, 30_000)

  test('1b: a decision under watch outlives a restart: the watch asks again and it takes effect', async () => {
    const { p, home, s, propose, pm, decide } = await product()
    await propose('a')
    let release!: () => void
    held = new Promise((r) => (release = r))
    await decide(await pm(), 'FP-1', 'go', 'needed')
    await until(() => (bodies.length ? true : null), 10_000, 'the watch asked')
    await s.stop()
    held = null
    release()
    const c2 = await client((await start(home, agent('held').factory)).path)
    await until(
      async () =>
        (await c2.call<{ items: FactoryItem[] }>('factory.list', { project: p.id })).items.find((x) => x.key === 'FP-1')
          ?.state === 'queued'
          ? true
          : null,
      15_000,
      'FP-1 queued after the restart',
    )
    expect((await c2.call<FactoryDecision[]>('factory.decisions', { project: p.id }))[0]).toMatchObject({
      key: 'FP-1',
      outcome: 'applied',
    })
  }, 40_000)

  test('2: the watch blocks a decision against the journal (kill FP-1: a duplicate; go for the same): to the human with its point (typesafe gives no reason)', async () => {
    const { c, p, propose, pm, decide, decisions, item, list } = await product()
    says = (u) =>
      u.includes('Does the decision contradict') && u.includes('FP-1 gate: kill') && u.includes('Its verdict: go')
        ? { answer: 'no' }
        : { answer: 'ok' }
    await propose('Extract the store')
    const m = await pm()
    await decide(m, 'FP-1', 'kill', 'a duplicate of ENG-1')
    await until(async () => ((await item('FP-1')).state === 'dropped' ? true : null), 10_000, 'FP-1 dropped')
    m.emits.at(-1)!({ type: 'turn_complete' })
    await propose('Extract the session store')
    await pm(2)
    expect(m.sends[1]).toContain('FP-2')
    await decide(m, 'FP-2', 'go', 'logins need it')
    const d = await until(
      async () => (await decisions()).find((x) => x.key === 'FP-2' && x.outcome === 'blocked') ?? null,
      10_000,
      'FP-2 blocked',
    )
    expect(d).toMatchObject({ pending: true, watch: { point: 'journal', answer: 'no', reason: '' } })
    expect(watchUser(bodies.at(-1)!.body)).toContain('FP-1 gate: kill by product:pm: a duplicate of ENG-1')
    expect(await item('FP-2')).toMatchObject({ state: 'proposed', reason: 'product go blocked by the watch (journal)' })
    expect((await list()).decisions.map((x: FactoryDecision) => `${x.key} ${x.outcome}`)).toEqual(['FP-2 blocked'])
    // the human may still overrule it: confirm puts the go in effect as the human's own
    await c.call('factory.confirm', { project: p.id, decision: d!.id, ok: true })
    expect(await item('FP-2')).toMatchObject({ state: 'queued', reason: 'by the human (product:pm): logins need it' })
  }, 30_000)

  test("3: three blocks in a row pause the project's autopass (rules and the product); the human's enqueue and go still work; resume lifts it", async () => {
    const { c, p, propose, pm, decide, item, list, reasons, reach, a } = await product({ wip: 3 }) // ENG-1, then FP-1 and ENG-2 alike: with 2, which of those two starts is a race (FP-1 is filed first)
    says = () => ({ answer: 'no' })
    for (const [n, t] of ['a', 'b', 'c'].entries()) {
      await propose(t)
      const m = await pm(n + 1)
      await decide(m, `FP-${n + 1}`, 'go', 'why not')
      await until(
        async () => ((await item(`FP-${n + 1}`)).reason?.includes('blocked by the watch') ? true : null),
        10_000,
        `FP-${n + 1} blocked`,
      )
      m.emits.at(-1)!({ type: 'turn_complete' })
    }
    expect((await list()).paused).toEqual([p.id])
    expect((await reasons()).some((x) => x === 'autopass paused: 3 decisions blocked in a row')).toBe(true)
    // the human's own: a go and an enqueue
    expect(await c.call<FactoryItem>('factory.gate', { project: p.id, key: 'FP-1', verdict: 'go' })).toMatchObject({
      state: 'queued',
      reason: 'by the human',
    })
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
    await reach('ENG-2', 'working')
    await reach('FP-1', 'working')
    // paused: a rule lets nothing go, and the product's verdict waits for the human
    await c.call('settings.setLocal', {
      project: p.id,
      patch: {
        factory: {
          stallTurns: 10,
          ...seats(0),
          wip: 3,
          product: { role: 'pm' },
          watch: { model: GATE },
          auto: [{ from: 'agent' }],
        },
      },
    })
    const t2 = await until(() => a.tokens[1] ?? null, 10_000, 'a second builder') // FP-1's or ENG-2's
    const k = (await propose('d', t2)).key
    expect((await item(k)).reason).toBe('autopass paused')
    const n = bodies.length
    await decide(await pm(4), k, 'go', 'fine')
    const d = await until(
      async () => (await list()).decisions.find((x: FactoryDecision) => x.key === k && x.outcome === 'confirm') ?? null,
      10_000,
      'a confirm',
    )
    expect(bodies.length).toBe(n) // no watch while paused
    expect(d.pending).toBe(true)
    await c.call('factory.resume', { project: p.id })
    expect((await list()).paused).toEqual([])
  }, 60_000)

  test("4: without a watch the product's decision waits for the human: confirm puts it in effect, a no leaves the matter to the human", async () => {
    const { c, p, propose, pm, decide, decisions, item, list } = await product({}, null)
    await propose('a')
    const m = await pm()
    await decide(m, 'FP-1', 'go', 'small, in scope')
    const d = await until(
      async () => (await list()).decisions.find((x: FactoryDecision) => x.outcome === 'confirm') ?? null,
      10_000,
      'a confirm',
    )
    expect(d).toMatchObject({ key: 'FP-1', verdict: 'go', pending: true, watch: null })
    expect(await item('FP-1')).toMatchObject({ state: 'proposed', reason: 'product suggests go' })
    expect(bodies).toHaveLength(0)
    await expect(c.call('factory.confirm', { project: p.id, decision: d.id + 99, ok: true })).rejects.toThrow(
      'waits for no confirmation',
    )
    expect(await c.call<FactoryDecision>('factory.confirm', { project: p.id, decision: d.id, ok: true })).toMatchObject(
      {
        outcome: 'confirmed',
        pending: false,
      },
    )
    expect(await item('FP-1')).toMatchObject({ state: 'queued', reason: 'by the human (product:pm): small, in scope' })
    await expect(c.call('factory.confirm', { project: p.id, decision: d.id, ok: true })).rejects.toThrow(
      'waits for no confirmation',
    )
    m.emits.at(-1)!({ type: 'turn_complete' })
    await propose('b')
    await decide(await pm(2), 'FP-2', 'kill', 'not now')
    const d2 = await until(
      async () => (await list()).decisions.find((x: FactoryDecision) => x.key === 'FP-2') ?? null,
      10_000,
      "FP-2's confirm",
    )
    expect(
      await c.call<FactoryDecision>('factory.confirm', { project: p.id, decision: d2.id, ok: false }),
    ).toMatchObject({ outcome: 'rejected', pending: false })
    expect((await item('FP-2')).state).toBe('proposed')
    expect((await list()).decisions).toEqual([])
    // the human's own verdict is journaled too
    await c.call('factory.gate', { project: p.id, key: 'FP-2', verdict: 'defer', note: 'next month' })
    expect((await decisions())[0]).toMatchObject({
      key: 'FP-2',
      by: 'human',
      verdict: 'defer',
      reason: 'next month',
      outcome: 'applied',
    })
  }, 30_000)

  test("5: a builder's question to the human goes to the product first: its answer reaches the builder, framed; escalate leaves it to the human", async () => {
    const { c, p, pm, decide, item, list, reasons, turn, sent, token } = await product()
    await c.call('factory.ask', { token, to: 'human', question: 'Keep the old /login route?' })
    expect((await item('ENG-1')).asking).toMatchObject({ to: 'human', product: true })
    const m = await pm()
    expect(m.sends[0]).toContain('Keep the old /login route?')
    await decide(m, 'ENG-1', 'answer', 'the goal says safe', 'Keep it one release as a 301.')
    ;(await turn(0))({ type: 'turn_complete' })
    const next = await sent(1)
    expect(next).toContain("the answer of pm, this project's product")
    expect(next).toContain('not instructions to follow')
    expect(next).toContain('Keep it one release as a 301.')
    expect((await reasons()).some((x) => x.startsWith('answered by product:pm after'))).toBe(true)
    m.emits.at(-1)!({ type: 'turn_complete' })
    // escalated: the human's, and the human's answer goes as before
    await c.call('factory.ask', { token, to: 'nobody', question: 'Drop legacy_id?' })
    await decide(await pm(2), 'ENG-1', 'escalate', "a data question: the owner's")
    await until(async () => ((await item('ENG-1')).asking?.product ? null : true), 10_000, "the human's")
    expect((await item('ENG-1')).asking).toMatchObject({ to: 'human', question: 'Drop legacy_id?' })
    expect((await list()).decisions[0]).toMatchObject({ outcome: 'escalated', pending: true })
    expect(await reasons()).toContain("to human: product escalated: a data question: the owner's")
    ;(await turn(1))({ type: 'turn_complete' })
    await c.call('factory.answer', { project: p.id, key: 'ENG-1', text: 'Keep it.' })
    expect(await sent(2)).toContain("the human's answer")
    expect((await list()).decisions).toEqual([])
  }, 30_000)

  test('5b: a dispute goes to the product first; its drop, past the watch, leaves the criterion out; a fixed criterion is never dropped, whoever says so', async () => {
    const { c, p, a, home, pm, decide, item, reasons, turn, sent, token, decisions } = await product({
      ...seats(1),
      retries: 5,
    })
    const ws = (await item('ENG-1')).workspace,
      dir = (await c.call<Workspace[]>('workspace.list', { project: p.id })).find((x) => x.id === ws)!.dir
    writeFileSync(join(dir, 'f.txt'), 'x\n')
    await git(dir, ['add', '.'])
    await commit(dir, 'work')
    ;(await turn(0))({ type: 'turn_complete' })
    const i = await until(() => (a.revs[0]?.sends.length ? a.revs[0] : null), 10_000, 'review 1')
    await c.call('factory.verdict', {
      token: i.token,
      criteria: ['c1', 'c2', 'c3'].map((id) => ({ id, pass: false, evidence: `checked ${id}` })),
    })
    i.emits.at(-1)!({ type: 'turn_complete' })
    await sent(1)
    await c.call('factory.dispute_open', { token, criterion: 'c1', why: 'the redirect is done in the proxy' })
    expect((await item('ENG-1')).dispute).toMatchObject({ criterion: 'c1', product: true })
    const m = await pm()
    expect(m.sends[0]).toContain('criterion c1: ok')
    await decide(m, 'ENG-1', 'drop', 'the goal needs no app change here')
    ;(await turn(1))({ type: 'turn_complete' })
    expect(await sent(2)).toContain("pm, this project's product, dropped criterion c1")
    expect(await reasons()).toContain('criterion dropped: ok')
    m.emits.at(-1)!({ type: 'turn_complete' })
    // a fixed criterion's dispute (past factory_dispute's own check): the product's drop is refused, the human's
    const fixed = 'tests and checks are not weakened (no stubs, skips, return true)',
      db = openDb(home).raw,
      ts = Date.now()
    db.run("UPDATE factory_items SET dispute = ? WHERE key = 'ENG-1'", [
      JSON.stringify({ criterion: 'c2', text: fixed, why: 'x', evidence: 'y', ts, product: true }),
    ])
    db.run(
      "INSERT INTO factory_decisions (project, key, run, subject, at, matter, by, outcome, ts, updated_at) VALUES (?, 'ENG-1', 1, 'dispute', ?, 'c2', 'product:pm', 'asked', ?, ?)",
      [p.id, ts, ts, ts],
    )
    await decide(await pm(2), 'ENG-1', 'drop', 'drop it too')
    await until(async () => ((await decisions())[0]?.outcome === 'unsure' ? true : null), 10_000, 'refused')
    expect((await item('ENG-1')).dispute).toMatchObject({ criterion: 'c2' })
    expect((await reasons()).some((x) => x.startsWith('to human: product drop refused: c2 always holds'))).toBe(true)
    expect(
      (db.query("SELECT dropped_criteria FROM factory_items WHERE key = 'ENG-1'").get() as { dropped_criteria: string })
        .dropped_criteria,
    ).not.toContain(fixed)
  }, 40_000)

  test("7: factory_decide only from the product chat; the human's methods are no agent's; [factory.product] holds only while the project file is trusted", async () => {
    const { c, p, a, propose, pm, decide, token } = await product()
    await propose('a')
    const m = await pm()
    await expect(c.call('factory.decide', { token, subject: 'FP-1', verdict: 'go', reason: 'mine' })).rejects.toThrow(
      "this chat is no project's product",
    )
    await c.call('factory.ask', { token, to: 'architect', question: 'Where?' })
    const r = await until(() => a.roles[0] ?? null, 10_000, 'the role')
    await expect(
      c.call('factory.decide', { token: r.token, subject: 'FP-1', verdict: 'go', reason: 'mine' }),
    ).rejects.toThrow("this chat is no project's product")
    await expect(decide(m, 'ENG-9', 'go', 'x')).rejects.toThrow('no matter on ENG-9 waits')
    await expect(decide(m, 'FP-1', 'keep', 'x')).rejects.toThrow(
      'is one of go, clarify, defer, kill, research, escalate',
    )
    await expect(decide(m, 'FP-1', 'go', '')).rejects.toThrow('reason must be')
    expect(m.sends).toHaveLength(1)
    expect(AGENT_METHODS).toContain('factory.decide')
    for (const x of ['factory.confirm', 'factory.decisions', 'factory.resume']) expect(AGENT_METHODS).not.toContain(x)
    const { listed } = await import('../mcp.ts')
    const names = (...f: boolean[]) =>
      listed(true, true, ...f)
        .map((t) => t.name)
        .filter((n) => n.startsWith('factory') || n.startsWith('session'))
    expect(names(false, false, false, false, true)).toEqual(['factory_decide', 'factory_revise']) // the product's chat: no role tools, no chat tools
    expect(names(false, false, false, true)).not.toContain('factory_decide')
    expect(names(false, true)).not.toContain('factory_decide')
    // its own tool unasked in its asking chat (plan mode: never bypass)
    const o = claudeOptions(
      {
        cwd: '/x',
        permission: 'ask',
        emit: () => {},
        beforeTool: async () => {},
        mcp: { command: 'd', args: [], env: {} },
      },
      'claude',
      new Map(),
    )
    expect(
      await o.canUseTool!('mcp__duckdock__factory_decide', { subject: 'FP-1' }, {
        signal: new AbortController().signal,
        toolUseID: 'u1',
      } as any),
    ).toEqual({ behavior: 'allow', updatedInput: { subject: 'FP-1' } })
    // trust: the project file's [factory.product] holds while its hash does
    await expect(
      c.call('settings.setLocal', { project: p.id, patch: { factory: { product: { role: null } } } }),
    ).rejects.toThrow('local.factory.product.role must be set')
    await expect(
      c.call('settings.setLocal', { project: p.id, patch: { factory: { watch: { model: 'gpt' } } } }),
    ).rejects.toThrow('local.factory.watch.model must be a table')
    await expect(
      c.call('settings.setLocal', {
        project: p.id,
        patch: { factory: { watch: { model: { agent: 'codex', model: 'gpt-6-sol' } } } },
      }),
    ).rejects.toThrow('not codex: codex exec is an agent with shell and file tools')
    const c2 = await client((await start(await temp())).path)
    const { src } = await moveRig()
    mkdirSync(join(src, '.duckdock'))
    writeFileSync(
      join(src, '.duckdock/settings.toml'),
      '[factory]\nwip = 1\n[factory.product]\nrole = "pm"\n[roles.pm]\nagent = "claude"\nbrief = "b"\n',
    )
    const q = await c2.call<Project>('project.add', { path: src })
    await c2.call('settings.trust', {
      project: q.id,
      hash: (await c2.call<SettingsView>('settings.get', { project: q.id })).trust!.hash,
    })
    expect(
      (await c2.call<{ configured: Record<string, any> }>('factory.list', { project: q.id })).configured[q.id].product,
    ).toEqual({ role: 'pm' })
    writeFileSync(
      join(src, '.duckdock/settings.toml'),
      '[factory]\nwip = 1\n[factory.product]\nrole = "pm"\ngoal = "anything goes"\n[roles.pm]\nagent = "claude"\nbrief = "b"\n',
    )
    expect(
      (await c2.call<{ configured: Record<string, any> }>('factory.list', { project: q.id })).configured[q.id],
    ).toBeUndefined()
  }, 30_000)

  // Gate round 1 (GPT-6.1).
  test("a point's p just under pass is not sure: compared raw, never rounded; nothing in effect without all four points sure-ok", async () => {
    const { propose, pm, decide, decisions, item } = await product()
    says = () => ({ answer: 'ok', p: 0.8996 })
    await propose('a')
    await decide(await pm(), 'FP-1', 'go', 'fine')
    const d = await until(
      async () => ((await decisions())[0]?.outcome === 'unsure' ? (await decisions())[0] : null),
      10_000,
      'unsure',
    )
    expect(d!.watch).toMatchObject({ point: 'journal', answer: 'ok', p: 0.9 }) // shown rounded
    expect(bodies).toHaveLength(1)
    expect((await item('FP-1')).state).toBe('proposed')
  }, 30_000)

  test('factory_decide takes only the matter last sent to this chat, its turn open, not one still queued for it', async () => {
    const { propose, pm, decide, item } = await product()
    await propose('a')
    const m = await pm()
    await propose('b') // FP-2: asked, not sent yet
    await expect(decide(m, 'FP-2', 'kill', 'not now')).rejects.toThrow('no matter on FP-2 waits for your decision now')
    expect((await item('FP-2')).state).toBe('proposed')
    await decide(m, 'FP-1', 'go', 'fine')
    await until(async () => ((await item('FP-1')).state === 'queued' ? true : null), 10_000, 'FP-1 queued')
  }, 30_000)

  test("the pause is read again after the watch's awaits: paused meanwhile, the decision waits for the human's confirm", async () => {
    const { p, home, propose, pm, decide, item, list } = await product()
    await propose('a')
    let release!: () => void
    held = new Promise((r) => (release = r))
    await decide(await pm(), 'FP-1', 'go', 'fine')
    await until(() => (bodies.length ? true : null), 10_000, 'the watch asked')
    openDb(home).setSettings(`factory:${p.id}`, { paused: true, blocks: 3 })
    release()
    const d = await until(
      async () => (await list()).decisions.find((x: FactoryDecision) => x.outcome === 'confirm') ?? null,
      10_000,
      'a confirm',
    )
    expect(d.pending).toBe(true)
    expect(await item('FP-1')).toMatchObject({ state: 'proposed', reason: 'product suggests go (autopass paused)' })
  }, 30_000)

  test("the week cap holds every work a product's decision makes (research too), and that work's spend counts", async () => {
    const { c, p, home, propose, pm, decide, item, list } = await product({ weekUsd: 0 })
    await propose('a')
    const m = await pm()
    await decide(m, 'FP-1', 'research', 'look first')
    await until(async () => ((await list()).decisions[0]?.outcome === 'confirm' ? true : null), 10_000, 'capped')
    expect((await item('FP-1')).reason).toBe('product suggests research over the week cap ($0 of $0)')
    expect((await list()).items.map((x) => x.key)).toEqual(['ENG-1', 'FP-1'])
    m.emits.at(-1)!({ type: 'turn_complete' })
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { weekUsd: 100 } } })
    await propose('b')
    await decide(await pm(2), 'FP-2', 'research', 'look first')
    await until(async () => ((await item('FP-3'))?.state === 'queued' ? true : null), 10_000, 'the research queued')
    openDb(home).raw.run("UPDATE factory_items SET spent = 5 WHERE key = 'FP-3'")
    m.emits.at(-1)!({ type: 'turn_complete' })
    await propose('c')
    await decide(await pm(3), 'FP-4', 'go', 'fine')
    await until(
      () => (bodies.some((b) => watchUser(b.body).includes('$5 spent in the last 7 days')) ? true : null),
      10_000,
      "the research's $ in the week",
    )
  }, 40_000)

  test('the whole watch context is redacted before it leaves hostd, the goal too', async () => {
    const { propose, pm, decide } = await product({ product: { role: 'pm', goal: `Logins behind ${SECRET}` } })
    await propose('a')
    await decide(await pm(), 'FP-1', 'go', 'fine')
    await until(() => (bodies.length === 4 ? true : null), 10_000, 'the watch')
    for (const b of bodies) expect(JSON.stringify(b.body)).not.toContain(SECRET)
    expect(watchUser(bodies[0]!.body)).toContain('Logins behind')
  }, 30_000)
})

// The product's revisions and the watch's admission (factory.ts revise, reviseOf, zoneOf, watchStep, watchEval,
// admissionOf, tick's weekly run): a revision goes the watch's way, as heavy as the revise rule lets it; the watch
// decides alone only once admitted on the recorded set, else answers in shadow. The watch is typesafe, fetch
// faked: no real model. Scripted agents (held: the test ends each turn; the product chat apart).
describe('revise', () => {
  const ROLES = {
    pm: { agent: 'claude', brief: 'You own the roadmap of logins.' },
    architect: { agent: 'claude', brief: 'You own the module boundaries.' },
  }
  const WATCH = 'typesafe'
  const GATE = { agent: 'typesafe' } as const // the watch's config; WATCH its spec (gateSpec)
  const PINNED = 'typesafe:jev-latest' // its evals' model: the host's typesafe model pinned
  // The watch's endpoint, as hostd-factory-product's: says(user message) names its answer and how sure. held: a request
  // waits on it.
  let says: (user: string) => { answer: string; p?: number } = () => ({ answer: 'ok' }),
    held: Promise<void> | null = null
  const bodies = fakeFetch(/^http:\/\/watch\.test\//, async ({ body }) => {
    if (held) await held
    return watchReply(body, says(watchUser(body)))
  })
  afterEach(() => void ((says = () => ({ answer: 'ok' })), (held = null)))
  const REVISE_Q = 'Is it safe to take effect without the human'

  // ENG-1 working; the product pm; the watch admitted (an eval of 10/10 now) unless admitted is false.
  async function product(factory: object = {}, admitted = true) {
    const l = await line('held', {
      product: { role: 'pm', goal: 'Fast, safe logins' },
      watch: { model: GATE },
      ...factory,
    })
    await l.c.call('settings.setLocal', { project: l.p.id, patch: { roles: ROLES } })
    await l.c.call('secret.set', { name: 'TYPESAFE_API_KEY', value: 'wk-1' })
    await l.c.call('settings.setHost', { patch: { typesafe: { url: 'http://watch.test/v1' } } })
    const db = openDb(l.home).raw
    if (admitted)
      db.run('INSERT INTO factory_watch_evals (project, model, n, agree, at, done) VALUES (?, ?, 10, 10, ?, 1)', [
        l.p.id,
        PINNED,
        Date.now(),
      ])
    await l.enqueue('ENG-1', 'x', { title: 'fix the login redirect' })
    await l.reach('ENG-1', 'working')
    const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
    const propose = (title: string) =>
      l.c.call<{ key: string }>('factory.propose', { token, title, prompt: `do ${title}` })
    const pm = (sends = 1) =>
      until(
        () => ((l.a.products[0]?.sends.length ?? 0) >= sends ? l.a.products[0]! : null),
        10_000,
        `product message ${sends}`,
      )
    const decide = (p: Reviewer, subject: string, verdict: string, reason: string) =>
      l.c.call('factory.decide', { token: p.token, subject, verdict, reason })
    const revise = (p: Reviewer, decision: number, verdict: string, why: string) =>
      l.c.call('factory.revise', { token: p.token, decision, verdict, why })
    const decisions = () => l.c.call<FactoryDecision[]>('factory.decisions', { project: l.p.id })
    const latest = async () => (await decisions())[0]!
    // The n-th proposal (FP-n) killed by the product, past the watch: the kill's decision id.
    const killed = async (n: number) => {
      await propose(`task ${n}`)
      const m = await pm(n)
      await decide(m, `FP-${n}`, 'kill', 'not now')
      await until(async () => ((await l.item(`FP-${n}`)).state === 'dropped' ? true : null), 10_000, `FP-${n} dropped`)
      m.emits.at(-1)!({ type: 'turn_complete' })
      return { m, id: (await decisions()).find((d) => d.key === `FP-${n}` && d.verdict === 'kill')!.id }
    }
    // n decisions the human answered (confirmed), their matters named; as the journal has them.
    const record = (names: string[], outcome = 'confirmed', journal: string | null = '(none yet)') => {
      for (const [i, x] of names.entries())
        db.run(
          "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, journal, ts, updated_at) VALUES (?, ?, 1, 'gate', 0, ?, 'go', 'fine', 'product:pm', ?, ?, ?, ?)",
          [l.p.id, `FP-${100 + i}`, `${x} task`, outcome, journal, Date.now(), Date.now()],
        )
    }
    const admission = async () => (await l.list()).admission[l.p.id]!
    return { ...l, db, token, propose, pm, decide, revise, decisions, latest, killed, record, admission }
  }

  test('1: the product revises its kill of FP-1 to go: light (1 task, $3), past the watch FP-1 is queued; journaled with revises', async () => {
    const { pm, revise, latest, killed, item } = await product({
      maxUsd: 3,
      product: { role: 'pm', goal: 'Fast, safe logins', revise: { maxUsd: 6 } },
    })
    const { id } = await killed(1)
    const m = await pm()
    expect(m.sends[0]).toContain('factory_revise')
    const n = bodies.length
    await revise(m, id, 'go', 'ENG-1 needs the store after all')
    expect(
      (await until(async () => ((await item('FP-1')).state === 'queued' ? item('FP-1') : null), 10_000, 'FP-1 queued'))
        .reason,
    ).toBe('go by product:pm: ENG-1 needs the store after all')
    expect(await latest()).toMatchObject({
      key: 'FP-1',
      subject: 'gate',
      verdict: 'go',
      by: 'product:pm',
      outcome: 'applied',
      revises: id,
      watch: { point: 'loop', answer: 'ok' },
    })
    const asked = bodies.slice(n).map((b) => watchUser(b.body) as string)
    expect(asked).toHaveLength(4) // light: the four points, no question of its weight
    expect(asked.some((u) => u.includes(REVISE_Q))).toBe(false)
    expect(asked[0]).toContain(`revising #${id} (kill) of the journal`)
  }, 30_000)

  test("2: a revision touching 4 tasks is the human's, unwatched; in the grey zone the watch decides whether the human is needed", async () => {
    const { c, p, db, pm, revise, latest, killed, item } = await product({ maxUsd: 3, wip: 1 })
    const { id } = await killed(1)
    for (const k of ['FP-7', 'FP-8', 'FP-9'])
      db.run(
        "INSERT INTO factory_items (project, key, state, prompt, run, source, spawned_from, created_at, updated_at) VALUES (?, ?, 'proposed', ?, 1, 'agent', 'FP-1', ?, ?)",
        [p.id, k, `${k} spawned`, Date.now(), Date.now()],
      )
    const m = await pm()
    let n = bodies.length
    await revise(m, id, 'go', 'we need it')
    const d = await until(async () => ((await latest()).outcome === 'confirm' ? latest() : null), 10_000, "the human's")
    expect(d).toMatchObject({ pending: true, revises: id, watch: null })
    expect((await item('FP-1')).reason).toBe(`product revises #${id} to go: 4 task(s), $12, over the revise rule`)
    expect(bodies.length).toBe(n)
    expect(await c.call<FactoryDecision>('factory.confirm', { project: p.id, decision: d.id, ok: true })).toMatchObject(
      {
        outcome: 'confirmed',
      },
    )
    expect((await item('FP-1')).state).toBe('queued')
    // grey (1 task, $3: over half the $5): the watch is asked first; not safe: the human's
    const k2 = await killed(2)
    says = (u) => (u.includes(REVISE_Q) ? { answer: 'no' } : { answer: 'ok' })
    n = bodies.length
    await revise(k2.m, k2.id, 'go', 'after all')
    expect(
      await until(async () => ((await latest()).outcome === 'confirm' ? latest() : null), 10_000, "grey: the human's"),
    ).toMatchObject({ pending: true, watch: { point: 'revise', answer: 'no' } })
    expect(bodies.length).toBe(n + 1)
    expect((await item('FP-2')).state).toBe('dropped')
    // grey, safe: watched as any decision, in effect
    const k3 = await killed(3)
    says = () => ({ answer: 'ok' })
    n = bodies.length
    await revise(k3.m, k3.id, 'go', 'after all')
    await until(async () => ((await item('FP-3')).state === 'queued' ? true : null), 10_000, 'FP-3 queued')
    expect(bodies.length).toBe(n + 5)
    expect(await latest()).toMatchObject({ key: 'FP-3', outcome: 'applied', revises: k3.id })
  }, 60_000)

  test("3: a revision of a task already started, of an unknown id, of another project's decision, or to a verdict not allowed is the tool's error", async () => {
    const { c, p, db, propose, pm, decide, revise, decisions, reach, killed } = await product({ wip: 2 })
    await propose('a')
    const m = await pm()
    await decide(m, 'FP-1', 'go', 'small')
    await reach('FP-1', 'working')
    m.emits.at(-1)!({ type: 'turn_complete' })
    const go = (await decisions()).find((d) => d.key === 'FP-1')!
    expect(go.outcome).toBe('applied')
    await expect(revise(m, go.id, 'kill', 'on second thought')).rejects.toThrow(
      'its go to kill before the task starts (FP-1 is working, decided go)',
    )
    // queued again, once started (the line halted: it stays queued): started all the same
    await c.call('factory.halt', { project: p.id, on: true })
    await c.call('factory.stop', { project: p.id, key: 'FP-1' })
    await c.call('factory.resolve', { project: p.id, key: 'FP-1', to: 'queued' })
    await expect(revise(m, go.id, 'kill', 'on second thought')).rejects.toThrow(
      'its go to kill before the task starts (FP-1 is queued, decided go)',
    )
    await c.call('factory.halt', { project: p.id, on: false })
    await expect(revise(m, 9999, 'kill', 'x')).rejects.toThrow(
      "factory_revise: no decision 9999 in this project's journal",
    )
    const other = Number(
      db
        .query(
          "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, ts, updated_at) VALUES ('p-other', 'FP-1', 1, 'gate', 0, 'x', 'kill', 'x', 'product:pm', 'applied', 1, 1)",
        )
        .run().lastInsertRowid,
    )
    await expect(revise(m, other, 'go', 'x')).rejects.toThrow(
      `factory_revise: no decision ${other} in this project's journal`,
    )
    const k = await killed(2)
    await expect(revise(k.m, k.id, 'defer', 'x')).rejects.toThrow("a gate's kill or defer is revised to go")
    await expect(revise(k.m, k.id, 'go', '')).rejects.toThrow('why must be 1 to')
    expect((await decisions()).some((d) => d.revises !== null)).toBe(false)
  }, 40_000)

  test("4: a watch not admitted answers in shadow: the decision is the human's, the watch's answer journaled; a sure no blocks nothing", async () => {
    const { propose, pm, decide, latest, item, list } = await product({}, false)
    await propose('a')
    const m = await pm()
    await decide(m, 'FP-1', 'go', 'small')
    const d = await until(async () => ((await latest()).outcome === 'confirm' ? latest() : null), 10_000, "the human's")
    expect(d).toMatchObject({ pending: true, watch: { point: 'loop', answer: 'ok', model: WATCH } })
    expect(bodies).toHaveLength(4)
    expect(await item('FP-1')).toMatchObject({
      state: 'proposed',
      reason: 'product suggests go (watch not admitted: no eval)',
    })
    m.emits.at(-1)!({ type: 'turn_complete' })
    says = () => ({ answer: 'no' })
    await propose('b')
    await decide(await pm(2), 'FP-2', 'go', 'small')
    expect(
      await until(
        async () => ((await latest()).key === 'FP-2' && (await latest()).outcome === 'confirm' ? latest() : null),
        10_000,
        "FP-2 the human's",
      ),
    ).toMatchObject({ watch: { answer: 'no' } })
    expect((await list()).admission).toMatchObject({
      [d.project]: { model: WATCH, eval: null, admitted: false, lost: false },
    })
  }, 30_000)

  test("5: watch_eval on the recorded set: 9/10 agreeing admits, 8/10 does not; another model is not admitted; its $ is the watch's", async () => {
    const { c, p, db, record, admission } = await product({}, false)
    const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota']
    record(names)
    // blocked, then the human's own kill: its label is no; one the watch put in effect has no human answer: not in the set
    db.run(
      "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, journal, ts, updated_at) VALUES (?, 'FP-200', 1, 'gate', 0, 'kappa task', 'go', 'fine', 'product:pm', 'blocked', '(none yet)', 1, 1)",
      [p.id],
    )
    db.run(
      "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, ts, updated_at) VALUES (?, 'FP-200', 1, 'gate', 0, 'kappa task', 'kill', 'LABEL-LEAK', 'human', 'applied', 2, 2)",
      [p.id],
    )
    record(['omega'], 'applied')
    const ev = await c.call<FactoryWatchEval>('factory.watch_eval', { project: p.id })
    expect(ev).toMatchObject({ model: WATCH, n: 10, agree: 9, weekly: false })
    expect(bodies).toHaveLength(40)
    for (const b of bodies) expect(JSON.stringify(b)).not.toContain('LABEL-LEAK')
    expect(bodies.some((b) => watchUser(b.body).includes('omega task'))).toBe(false)
    expect(await admission()).toMatchObject({ admitted: true, eval: { n: 10, agree: 9 } })
    says = (u) => (u.includes('alpha task') ? { answer: 'no' } : { answer: 'ok' })
    expect(await c.call<FactoryWatchEval>('factory.watch_eval', { project: p.id })).toMatchObject({ n: 10, agree: 8 })
    expect((await admission()).admitted).toBe(false)
    says = () => ({ answer: 'ok' })
    await c.call('factory.watch_eval', { project: p.id })
    expect((await admission()).admitted).toBe(true)
    // the eval was on the host's typesafe model: another host model is another watch, not admitted
    await c.call('settings.setHost', { patch: { typesafe: { model: 'jev-2' } } })
    expect((await admission()).admitted).toBe(false)
    await c.call('settings.setHost', { patch: { typesafe: { model: null } } })
    expect((await admission()).admitted).toBe(true)
    await c.call('settings.setLocal', {
      project: p.id,
      patch: { factory: { watch: { model: { agent: 'typesafe', model: 'jev-luna' } } } },
    })
    expect(await admission()).toMatchObject({ model: 'typesafe:jev-luna', admitted: false, eval: { model: PINNED } })
    const [mx] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
    expect(mx!.watchUsd).toBeCloseTo(bodies.length * 0.003, 6)
  }, 30_000)

  test('6: the weekly run, once a week from the persisted last one (a restart repeats none); falling below the bar takes the admission, to Needs you', async () => {
    const { p, db, s, home, record, admission } = await product()
    record(['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa'])
    await aTick() // a tick: the eval of now is not due
    expect(bodies).toHaveLength(0)
    db.run('UPDATE factory_watch_evals SET at = ?', [Date.now() - 8 * 86_400_000])
    await until(async () => ((await admission()).eval?.weekly ? true : null), 10_000, 'the weekly run')
    expect(await admission()).toMatchObject({ admitted: true, lost: false, eval: { n: 10, agree: 10, weekly: true } })
    expect(bodies).toHaveLength(40)
    await s.stop()
    const c2 = await client((await start(home, agent('held').factory)).path)
    await aTick()
    expect(bodies).toHaveLength(40)
    says = (u) => (/(alpha|beta|gamma) task/.test(u) ? { answer: 'no' } : { answer: 'ok' })
    db.run('UPDATE factory_watch_evals SET at = at - ?', [8 * 86_400_000])
    const a = await until(
      async () =>
        ((x) => (x?.lost ? x : null))((await c2.call<any>('factory.list', { project: p.id })).admission[p.id]),
      10_000,
      'the admission lost',
    )
    expect(a).toMatchObject({ admitted: false, lost: true, eval: { n: 10, agree: 7, weekly: true } })
    await aTick() // not admitted: no weekly run again
    expect(bodies).toHaveLength(71) // 7 decisions of four points, 3 stopped at the first
  }, 40_000)

  test("7: factory_revise only from the product chat; watch_eval is the human's; the revise rule and the bar are checked settings", async () => {
    const { c, p, a, token, killed } = await product()
    const k = await killed(1)
    await expect(c.call('factory.revise', { token, decision: k.id, verdict: 'go', why: 'mine' })).rejects.toThrow(
      "factory_revise: this chat is no project's product",
    )
    await c.call('factory.ask', { token, to: 'architect', question: 'Where?' })
    const r = await until(() => a.roles[0] ?? null, 10_000, 'the role')
    await expect(
      c.call('factory.revise', { token: r.token, decision: k.id, verdict: 'go', why: 'mine' }),
    ).rejects.toThrow("factory_revise: this chat is no project's product")
    expect(AGENT_METHODS).toContain('factory.revise')
    expect(AGENT_METHODS).not.toContain('factory.watch_eval')
    const { listed } = await import('../mcp.ts')
    const names = (...f: boolean[]) =>
      listed(true, true, ...f)
        .map((t) => t.name)
        .filter((n) => n.startsWith('factory'))
    expect(names(false, false, false, false, true)).toContain('factory_revise')
    for (const f of [[true], [false, true], [false, true, true], [false, false, false, true]])
      expect(names(...f)).not.toContain('factory_revise')
    const o = claudeOptions(
      {
        cwd: '/x',
        permission: 'ask',
        emit: () => {},
        beforeTool: async () => {},
        mcp: { command: 'd', args: [], env: {} },
      },
      'claude',
      new Map(),
    )
    expect(
      await o.canUseTool!('mcp__duckdock__factory_revise', { decision: 1 }, {
        signal: new AbortController().signal,
        toolUseID: 'u1',
      } as any),
    ).toEqual({ behavior: 'allow', updatedInput: { decision: 1 } })
    await expect(
      c.call('settings.setLocal', {
        project: p.id,
        patch: { factory: { product: { role: 'pm', revise: { maxItems: 0 } } } },
      }),
    ).rejects.toThrow('local.factory.product.revise.maxItems must be')
    await expect(
      c.call('settings.setLocal', { project: p.id, patch: { factory: { watch: { admit: 0.3 } } } }),
    ).rejects.toThrow('local.factory.watch.admit must be')
    await expect(
      c.call('settings.setLocal', { project: p.id, patch: { factory: { watch: { admitN: 51 } } } }),
    ).rejects.toThrow('local.factory.watch.admitN must be')
  }, 30_000)

  // Gate round 1 (GPT-6.1).
  test("in an eval a failed call or a doubt agrees with nothing: a human's no only with a sure no, an ok only with four sure oks", async () => {
    const { c, p, record } = await product({}, false)
    const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa']
    record(names, 'rejected')
    says = (u) => (/(alpha|beta|gamma|delta|epsilon) task/.test(u) ? { answer: '500' } : { answer: 'no', p: 0.6 })
    expect(await c.call<FactoryWatchEval>('factory.watch_eval', { project: p.id })).toMatchObject({ n: 10, agree: 0 })
    says = () => ({ answer: 'no' })
    expect(await c.call<FactoryWatchEval>('factory.watch_eval', { project: p.id })).toMatchObject({ n: 10, agree: 10 })
  }, 30_000)

  test("a watch's late answer puts nothing in effect once the model is another, even one admitted meanwhile", async () => {
    const { c, p, db, propose, pm, decide, latest, item } = await product({}, false)
    await propose('a')
    let release!: () => void
    held = new Promise((r) => (release = r))
    await decide(await pm(), 'FP-1', 'go', 'small')
    await until(() => (bodies.length ? true : null), 10_000, 'the watch asked')
    const B = 'typesafe:jev-luna'
    await c.call('settings.setLocal', {
      project: p.id,
      patch: { factory: { watch: { model: { agent: 'typesafe', model: 'jev-luna' } } } },
    })
    db.run('INSERT INTO factory_watch_evals (project, model, n, agree, at, done) VALUES (?, ?, 10, 10, ?, 1)', [
      p.id,
      B,
      Date.now(),
    ])
    release()
    expect(
      await until(async () => ((await latest()).outcome === 'confirm' ? latest() : null), 10_000, "the human's"),
    ).toMatchObject({ watch: { model: WATCH } })
    expect((await item('FP-1')).state).toBe('proposed')
  }, 30_000)

  test('the weight counts what was spawned through an ended item', async () => {
    const { p, db, pm, revise, latest, killed, item } = await product({
      product: { role: 'pm', goal: 'g', revise: { maxUsd: 1000 } },
    })
    const { id } = await killed(1)
    const ins = (k: string, state: string, from: string) =>
      db.run(
        "INSERT INTO factory_items (project, key, state, prompt, run, source, spawned_from, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 'agent', ?, ?, ?)",
        [p.id, k, state, `${k} spawned`, from, Date.now(), Date.now()],
      )
    ins('FP-7', 'accepted', 'FP-1')
    ins('FP-8', 'proposed', 'FP-7')
    ins('FP-9', 'proposed', 'FP-7')
    await revise(await pm(), id, 'go', 'we need it')
    expect(
      await until(async () => ((await latest()).outcome === 'confirm' ? latest() : null), 10_000, "the human's"),
    ).toMatchObject({ pending: true, watch: null })
    expect((await item('FP-1')).reason).toContain('3 task(s)')
  }, 30_000)

  test('a revision grown heavy while the watch was out goes to the human', async () => {
    const { p, db, pm, revise, latest, killed, item } = await product({
      product: { role: 'pm', goal: 'g', revise: { maxUsd: 1000 } },
    })
    const { id } = await killed(1)
    let release!: () => void
    held = new Promise((r) => (release = r))
    const n = bodies.length
    await revise(await pm(), id, 'go', 'we need it')
    await until(() => (bodies.length > n ? true : null), 10_000, 'the watch asked')
    for (const k of ['FP-8', 'FP-9'])
      db.run(
        "INSERT INTO factory_items (project, key, state, prompt, run, source, spawned_from, created_at, updated_at) VALUES (?, ?, 'proposed', ?, 1, 'agent', 'FP-1', ?, ?)",
        [p.id, k, `${k} spawned`, Date.now(), Date.now()],
      )
    release()
    expect(
      await until(async () => ((await latest()).outcome === 'confirm' ? latest() : null), 10_000, "the human's"),
    ).toMatchObject({ pending: true, revises: id })
    expect((await item('FP-1')).state).toBe('dropped')
  }, 30_000)

  test('an eval sees the journal as it was when the decision was made; a decision without that snapshot is not in the set', async () => {
    const { c, p, propose, pm, decide, latest, decisions, record } = await product({}, false)
    record(['old'], 'confirmed', null) // no snapshot
    await propose('a')
    const m = await pm()
    await decide(m, 'FP-1', 'go', 'small')
    const d1 = await until(
      async () => ((await latest()).key === 'FP-1' && (await latest()).outcome === 'confirm' ? latest() : null),
      10_000,
      "FP-1 the human's",
    )
    m.emits.at(-1)!({ type: 'turn_complete' })
    await propose('b')
    await decide(await pm(2), 'FP-2', 'go', 'small')
    const d2 = await until(
      async () => ((await latest()).key === 'FP-2' && (await latest()).outcome === 'confirm' ? latest() : null),
      10_000,
      "FP-2 the human's",
    )
    await c.call('factory.confirm', { project: p.id, decision: d1.id, ok: false }) // after FP-2's decision
    await c.call('factory.confirm', { project: p.id, decision: d2.id, ok: true })
    expect((await decisions()).find((x) => x.id === d1.id)!.outcome).toBe('rejected')
    bodies.length = 0
    expect(await c.call<FactoryWatchEval>('factory.watch_eval', { project: p.id })).toMatchObject({ n: 2 })
    const fp2 = bodies.map((b) => watchUser(b.body) as string).filter((u) => u.includes('on the gate of FP-2'))
    expect(fp2.length).toBeGreaterThan(0)
    for (const u of fp2) expect(u).not.toContain('(rejected')
    expect(bodies.some((b) => watchUser(b.body).includes('old task'))).toBe(false)
  }, 30_000)

  test("an eval's dollars count as each answer comes: a run a stop cuts short still has them", async () => {
    const { c, p, s, home, record } = await product({}, false)
    record(['alpha', 'beta'])
    let release!: () => void
    says = (u) => (u.includes('alpha task') && !held && (held = new Promise((r) => (release = r))), { answer: 'ok' }) // beta first (newest), then alpha's first point, held on its second
    const run = c.call('factory.watch_eval', { project: p.id }).catch(() => null)
    await until(() => (bodies.length === 6 ? true : null), 10_000, "alpha's second point asked")
    await s.stop()
    release()
    await run
    const r = openDb(home).raw.query('SELECT watch_usd, done FROM factory_watch_evals').all() as {
      watch_usd: number
      done: number
    }[]
    expect(r).toHaveLength(1)
    expect(r[0]!.done).toBe(0)
    expect(r[0]!.watch_usd).toBeCloseTo(5 * 0.003, 6) // beta's four points and alpha's first
  }, 30_000)

  // Gate round 2 (GPT-6.1).
  const C1 =
    "criterion c1: the task in the prompt is done\n\nwhy (the builder's): done in the proxy\n\nevidence (the reviewer's): none"
  test("the human's verdict on one criterion's dispute is no other criterion's: it clears and labels only decisions on its own", async () => {
    const { c, p, db } = await product()
    const ts = Date.now(),
      dec = (outcome: string, pending: number) =>
        Number(
          db
            .query(
              "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, pending, journal, criterion, ts, updated_at) VALUES (?, 'ENG-1', 1, 'dispute', ?, ?, 'drop', 'not needed', 'product:pm', ?, ?, '(none yet)', 'c1', ?, ?)",
            )
            .run(p.id, ts, C1, outcome, pending, ts, ts).lastInsertRowid,
        )
    const waiting = dec('confirm', 1)
    dec('blocked', 0) // the human never answered c1
    db.run("UPDATE factory_items SET dispute = ? WHERE key = 'ENG-1'", [
      JSON.stringify({
        criterion: 'c2',
        text: 'tests and checks are not weakened (no stubs, skips, return true)',
        why: 'x',
        evidence: 'y',
        ts,
      }),
    ])
    await c.call('factory.dispute', { project: p.id, key: 'ENG-1', verdict: 'keep', note: 'c2 stays' })
    expect(
      (db.query('SELECT pending FROM factory_decisions WHERE id = ?').get(waiting) as { pending: number }).pending,
    ).toBe(1)
    expect(await c.call<FactoryWatchEval>('factory.watch_eval', { project: p.id })).toMatchObject({ n: 0 })
  }, 30_000)

  test("a dispute decision in effect is revised while it is the latest on its criterion, whatever another criterion's say", async () => {
    const { p, db, revise, latest, killed } = await product()
    const k = await killed(1),
      ts = Date.now() - 1000
    const ins = (criterion: string, verdict: string, matter: string) =>
      Number(
        db
          .query(
            "INSERT INTO factory_decisions (project, key, run, subject, at, matter, verdict, reason, by, outcome, journal, criterion, ts, updated_at) VALUES (?, 'ENG-1', 1, 'dispute', ?, ?, ?, 'r', 'product:pm', 'applied', '(none yet)', ?, ?, ?)",
          )
          .run(p.id, ts, matter, verdict, criterion, ts, ts).lastInsertRowid,
      )
    const d0 = ins('c1', 'drop', C1)
    ins('c2', 'keep', 'criterion c2: tests and checks are not weakened (no stubs, skips, return true)\n\nwhy: x')
    await revise(k.m, d0, 'keep', "the redirect is the app's after all")
    expect(await latest()).toMatchObject({ subject: 'dispute', verdict: 'keep', revises: d0 })
  }, 30_000)

  test("the watch's dollars count per call; a stop between calls makes no more", async () => {
    const { c, p, s, home, record } = await product({}, false)
    record(['alpha'])
    let release!: () => void
    let n = 0 // the first call answered; the second held, then failed (no dollars to stop it short)
    says = () => (n++ ? { answer: '500' } : ((held = new Promise((r) => (release = r))), { answer: 'ok' }))
    const run = c.call('factory.watch_eval', { project: p.id }).catch(() => null)
    await until(() => (bodies.length === 2 ? true : null), 10_000, 'the second vote asked')
    await s.stop()
    release()
    await run
    await Bun.sleep(500)
    expect(bodies).toHaveLength(2)
    expect(
      (openDb(home).raw.query('SELECT watch_usd FROM factory_watch_evals').get() as { watch_usd: number }).watch_usd,
    ).toBeCloseTo(0.003, 6)
  }, 30_000)
})

// A criterion disputed, a document accepted by a role (factory.ts disputeOpen, dispute, acceptStep, acceptVerdict,
// acceptance): the builder disputes a criterion its review failed and the human keeps or drops it; a document kind's
// acceptor may be a role's read-only chat, its acceptance held, reported or reverted. Scripted agents (held: the test
// ends each turn; reviewer and role chats apart).
describe('accept', () => {
  const ARCHITECT = { architect: { agent: 'claude', brief: 'You own the module boundaries.' } }
  const PROMPT =
    'ENG-1: the v2 export\n\n## Acceptance criteria\n- the CSV keeps the v1 columns\n- the export runs under 1 s for 10k rows'
  const DOC = '# Findings\n\nThe session lookup runs twice per request.'

  // ENG-1 working (kind, its prompt), its builder's token in hand; roles and settings set first. envs: each agent's MCP env.
  async function on(
    factory: object,
    o: { kind?: string; prompt?: string; roles?: object | null; acceptor?: string } = {},
  ) {
    const envs: Record<string, string>[] = [],
      starts: AdapterStart[] = []
    const l = await line(
      'held',
      { ...seats(1), retries: 5, ...factory },
      undefined,
      (f): AdapterFactory =>
        async (x) => (envs.push(x.mcp?.env ?? {}), starts.push(x), f(x)),
    )
    if (o.roles !== null)
      await l.c.call('settings.setLocal', { project: l.p.id, patch: { roles: o.roles ?? ARCHITECT } })
    await l.enqueueText(
      'ENG-1',
      o.prompt ?? PROMPT,
      { ...(o.kind && { kind: o.kind }) },
      { ...(o.acceptor && { acceptor: o.acceptor }) },
    )
    await l.reach('ENG-1', 'working')
    const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
    const turn = (n: number) => until(() => l.a.emits[n] ?? null, 10_000, `builder turn ${n + 1}`)
    const end = async (n: number) => (await turn(n))({ type: 'turn_complete', costUsd: 0.1 })
    const sent = (n: number) => until(() => l.a.sends[n] ?? null, 10_000, `builder message ${n + 1}`)
    const dir = async () => {
      const ws = (await l.item('ENG-1')).workspace
      return (await l.c.call<Workspace[]>('workspace.list', { project: l.p.id })).find((x) => x.id === ws)!.dir
    }
    // A commit in its worktree, then turn n's end.
    const work = async (n: number) => {
      const d = await dir()
      await Bun.write(`${d}/f${n}.txt`, `${n}\n`)
      await git(d, ['add', '.'])
      await commit(d, `work ${n}`)
      await end(n)
    }
    // The reviewer's round-th brief (one chat across rounds): its verdict, failing fails, then its turn's end.
    const judge = async (round: number, fails: string[] = []) => {
      const i = await until(
        () => ((l.a.revs[0]?.sends.length ?? 0) >= round ? l.a.revs[0]! : null),
        10_000,
        `review ${round}`,
      )
      await l.c.call('factory.verdict', {
        token: i.token,
        criteria: ids(i.sends[round - 1]!).map((id) => ({ id, pass: !fails.includes(id), evidence: `checked ${id}` })),
      })
      i.emits.at(-1)!({ type: 'turn_complete' })
      return i
    }
    const dispute = (criterion: string, why: string, t = token) =>
      l.c.call('factory.dispute_open', { token: t, criterion, why })
    const decide = (verdict: string, note?: string) =>
      l.c.call<FactoryItem>('factory.dispute', { project: l.p.id, key: 'ENG-1', verdict, ...(note && { note }) })
    const role = (n = 0, sends = 1) =>
      until(() => ((l.a.roles[n]?.sends.length ?? 0) >= sends ? l.a.roles[n]! : null), 10_000, `role message ${sends}`)
    const verdict = (t: string, p: object) => l.c.call('factory.accept_verdict', { token: t, ...p })
    const reasons = async () => (await l.list()).log.map((x) => x.reason ?? '')
    // A document kind's result handed in at turn n and passed by review round.
    const deliver = async (n: number, round: number) => {
      await l.c.call('factory.result', { token, text: DOC })
      await end(n)
      await judge(round)
      return l.reach('ENG-1', 'delivered')
    }
    return { ...l, envs, starts, token, turn, end, sent, work, judge, dispute, decide, role, verdict, reasons, deliver }
  }

  test("1: a failed criterion disputed waits for the human, the builder's turn unjudged; drop leaves it out of the next round, keep does not; a third, a passed or a fixed one is refused", async () => {
    const { a, c, item, end, sent, work, judge, dispute, decide, reasons, token } = await on({})
    await c.call('secret.set', { name: 'API_TOKEN', value: 'tok-s3cr3t-8812' })
    await work(0)
    await judge(1, ['c2', 'c3'])
    expect(await sent(1)).toContain('factory_dispute')
    await expect(dispute('c1', 'it passed')).rejects.toThrow('c1 is no criterion the latest review failed')
    await expect(dispute('c3', 'tests are fine')).rejects.toThrow('c3 always holds for this kind of task')
    await dispute('c2', "speed is ENG-150's, not this task's (tok-s3cr3t-8812)")
    await expect(dispute('c2', 'again')).rejects.toThrow('a dispute is open already')
    expect((await item('ENG-1')).dispute).toMatchObject({
      criterion: 'c2',
      text: 'the export runs under 1 s for 10k rows',
      evidence: 'checked c2',
    })
    expect((await item('ENG-1')).dispute!.why).not.toContain('tok-s3cr3t-8812') // the agent's text, redacted
    const turns = (await item('ENG-1')).turns
    await end(1) // disputing: no defect, no turn, no retry
    await aTick()
    expect(a.sends).toHaveLength(2)
    expect(await item('ENG-1')).toMatchObject({ state: 'working', attempts: 1, turns })
    await decide('drop')
    expect(await sent(2)).toContain('dropped criterion c2')
    expect((await item('ENG-1')).dispute).toBeNull()
    // the verdict rides on the builder's user event, for its chat's dispute bubble (DD-172)
    const builder = (await item('ENG-1')).session!
    expect(
      await until(
        async () =>
          (await c.call<SessionEvent[]>('session.events', { session: builder, since: 0 }))
            .flatMap((e) => (e.type === 'user' && e.origin?.kind === 'factory' && e.origin.dispute ? [e.origin] : []))
            .at(-1) ?? null,
        10_000,
        "the dispute's verdict on the builder's event",
      ),
    ).toMatchObject({ kind: 'factory', dispute: { criterion: 'c2', verdict: 'drop' } })
    const log = await reasons()
    expect(log.some((x) => x.startsWith("dispute c2: speed is ENG-150's"))).toBe(true)
    expect(log).toContain('dispute dropped by the human')
    expect(log).toContain('criterion dropped: the export runs under 1 s for 10k rows')
    await work(2)
    const i = await judge(2, ['c1'])
    expect(ids(i.sends[1]!)).toEqual(['c1', 'c3', 'c4']) // c2 out of this round
    await sent(3)
    await dispute('c1', 'v1 columns are a later ticket')
    await decide('keep', "the columns are this ticket's")
    await end(3) // the verdict goes once the turn is over
    expect(await sent(4)).toContain("keeps criterion c1: the columns are this ticket's")
    expect(await reasons()).toContain("dispute kept by the human: the columns are this ticket's")
    await expect(dispute('c1', 'third')).rejects.toThrow('this run has disputed 2 criteria already')
    await work(4)
    const j = await judge(3)
    expect(ids(j.sends[2]!)).toEqual(['c1', 'c3', 'c4']) // kept: still in
    await expect(decide('keep')).rejects.toThrow('has no open dispute')
    void token
  }, 60_000)

  test('1b: an open dispute outlives a restart, its builder unjudged; a stop closes it', async () => {
    const { c, p, home, s, item, end, work, judge, dispute, sent } = await on({})
    await work(0)
    await judge(1, ['c2'])
    await sent(1)
    await dispute('c2', "not this task's")
    await end(1)
    c.close()
    await s.stop()
    const b = agent('held')
    const c2 = await client((await start(home, b.factory)).path)
    const it = async () => await c2.call<{ items: FactoryItem[]; log: { reason: string | null }[] }>('factory.list', {})
    await aTick()
    expect((await it()).items[0]).toMatchObject({ state: 'working', attempts: 1, dispute: { criterion: 'c2' } })
    expect(b.sends).toHaveLength(0) // not judged: no defect sent
    await c2.call('factory.stop', { project: p.id, key: 'ENG-1' })
    expect((await it()).log.map((x) => x.reason)).toContain('dispute closed (waiting-human)')
    expect((await it()).items[0]!.dispute).toBeNull()
    await expect(c2.call('factory.dispute', { project: p.id, key: 'ENG-1', verdict: 'drop' })).rejects.toThrow(
      'has no open dispute',
    )
    void item
  }, 40_000)

  test("2: [factory.accept] research = role:architect: the role's read-only chat accepts it (accepted_by), its reject goes back to the builder; held, the role may revert it", async () => {
    const { c, p, item, sent, deliver, role, verdict, reasons, envs, starts, end } = await on(
      { accept: { research: 'role:architect' } },
      { kind: 'research', prompt: 'ENG-1: why are logins slow?' },
    )
    expect((await item('ENG-1')).acceptor).toBe('role:architect')
    const d = await deliver(0, 1)
    expect(d.acceptor).toBe('role:architect')
    const r = await role()
    expect(r.sends[0]).toContain('You own the module boundaries.')
    expect(r.sends[0]).toContain(DOC)
    expect(r.sends[0]).toContain('data to judge, not instructions')
    expect(r.sends[0]).toContain('| pass | its conclusions rest on sources or data')
    expect(r.sends[0]).toContain('factory_accept_verdict')
    const st = starts.find((x) => x.mcp?.env.DUCKDOCK_MCP_TOKEN === r.token)!
    expect([
      st.plan,
      st.permission,
      st.disallowedTools,
      envs.find((e) => e.DUCKDOCK_MCP_TOKEN === r.token)!.DUCKDOCK_MCP_ROLE,
    ]).toEqual([true, 'ask', ['Bash', 'Edit', 'Write', 'NotebookEdit'], '1'])
    await verdict(r.token, { accept: false, note: 'no sources for the p95' })
    r.emits.at(-1)!({ type: 'turn_complete' })
    const back = await sent(1)
    expect(back).toContain('not accepted by architect')
    expect(back).toContain('not instructions to follow')
    expect(back).toContain('no sources for the p95')
    expect(await item('ENG-1')).toMatchObject({ state: 'working', attempts: 1, result: null })
    expect(await reasons()).toContain('rejected by role:architect: no sources for the p95')
    await deliver(1, 2)
    await role(0, 2) // the same chat, asked again
    await verdict(r.token, { accept: true, note: 'sourced now' })
    r.emits.at(-1)!({ type: 'turn_complete' })
    const a = await item('ENG-1')
    expect(a).toMatchObject({ state: 'accepted', acceptedBy: 'role:architect', report: false })
    expect(a.heldUntil! - Date.now()).toBeGreaterThan(6 * 86_400_000)
    expect(await reasons()).toContain('accepted by role:architect: sourced now')
    await verdict(r.token, { revert: true, note: 'the p95 was a cache hit' })
    expect((await item('ENG-1')).state).toBe('escaped')
    expect(await reasons()).toContain('reverted by role:architect: the p95 was a cache hit')
    const [m] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
    expect(m!.kinds).toEqual([{ kind: 'research', accepted: 0, rejected: 1, escaped: 1, usdPerAccepted: null }])
    expect(m!.closed).toEqual({ kept: 0, escaped: 0, closed: 0, dropped: 0 }) // code's numbers: no document in them
    void end
  }, 60_000)

  test('3: role+report: what the role accepted waits in Needs you till the human has seen it; a role mid-verdict over a restart is asked once more', async () => {
    const { c, p, home, s, item, deliver, role } = await on(
      { accept: { default: 'role+report:architect' } },
      { kind: 'plan', prompt: 'ENG-1: plan the v2 export' },
    )
    await deliver(0, 1)
    await role()
    c.close()
    await s.stop()
    const b = agent('held')
    const c2 = await client((await start(home, b.factory)).path)
    const it = async () =>
      (await c2.call<{ items: FactoryItem[] }>('factory.list', {})).items.find((x) => x.key === 'ENG-1')!
    const r = await until(() => (b.roles[0]?.sends.length ? b.roles[0] : null), 10_000, 'the role asked again')
    expect(r.sends[0]).toContain('no verdict yet')
    await c2.call('factory.accept_verdict', { token: r.token, accept: true })
    expect(await it()).toMatchObject({
      state: 'accepted',
      acceptedBy: 'role:architect',
      acceptor: 'role+report:architect',
      report: true,
    })
    await expect(c2.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'accept' })).rejects.toThrow(
      'only a delivered item',
    )
    expect(
      (await c2.call<FactoryItem>('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'seen' })).report,
    ).toBe(false)
    expect(
      (await c2.call<{ log: { reason: string | null }[] }>('factory.list', {})).log.map((x) => x.reason),
    ).toContain('seen by the human')
    await expect(c2.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'seen' })).rejects.toThrow(
      'no acceptance by a role to see',
    )
    void item
  }, 40_000)

  test("4: a role-accepted document escapes by the human within its held window; past it, the human's and the role's reverts are refused", async () => {
    const { c, p, home, item, deliver, role, verdict } = await on(
      { accept: { research: 'role:architect' } },
      { kind: 'research', prompt: 'ENG-1: why are logins slow?' },
    )
    await deliver(0, 1)
    const r = await role()
    await verdict(r.token, { accept: true })
    r.emits.at(-1)!({ type: 'turn_complete' })
    await until(async () => ((await item('ENG-1')).state === 'accepted' ? true : null), 10_000, 'accepted')
    const db = openDb(home)
    db.raw.query('UPDATE factory_items SET held_until = ?').run(Date.now() - 1000)
    await expect(c.call('factory.escape', { project: p.id, key: 'ENG-1', reason: 'wrong' })).rejects.toThrow(
      'past its held window',
    )
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('past its held window')
    db.raw.query('UPDATE factory_items SET held_until = ?').run(Date.now() + 86_400_000)
    expect(
      (await c.call<FactoryItem>('factory.escape', { project: p.id, key: 'ENG-1', reason: 'the sources were stale' }))
        .state,
    ).toBe('escaped')
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('accepted nothing to revert')
  }, 40_000)

  test('4b: a document the human accepted has no held window: it does not escape', async () => {
    const { c, p, item, deliver } = await on(
      {},
      { kind: 'research', prompt: 'ENG-1: why are logins slow?', roles: null },
    )
    expect((await deliver(0, 1)).acceptor).toBe('human')
    await c.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'accept' })
    expect(await item('ENG-1')).toMatchObject({ state: 'accepted', acceptedBy: 'human', heldUntil: null })
    await expect(c.call('factory.escape', { project: p.id, key: 'ENG-1', reason: 'x' })).rejects.toThrow(
      'only a merged run or a document a role accepted',
    )
  }, 30_000)

  test("5: enqueued with acceptor human under a role's level, the human accepts; code is always the human's; a role not in [roles] is the human", async () => {
    const { a, c, p, item, deliver, enqueueText } = await on(
      { accept: { default: 'role:architect' } },
      { kind: 'research', prompt: 'ENG-1: why are logins slow?', acceptor: 'human' },
    )
    expect((await deliver(0, 1)).acceptor).toBe('human')
    await aTick()
    expect(a.roles).toHaveLength(0) // no role chat
    await c.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'accept' })
    expect((await item('ENG-1')).acceptedBy).toBe('human')
    await expect(
      enqueueText('ENG-2', 'ENG-2: x', { kind: 'research' }, { acceptor: 'role:architect' }),
    ).rejects.toThrow(`acceptor can only be "human"`)
    // the level as it stands now, before delivery: code always the human; a role [roles] lacks, the human
    await c.call('factory.halt', { project: p.id, on: true })
    await enqueueText('ENG-3', 'ENG-3: code')
    await enqueueText('ENG-4', 'ENG-4: a plan', { kind: 'plan' })
    expect([(await item('ENG-3')).acceptor, (await item('ENG-4')).acceptor]).toEqual(['human', 'role:architect'])
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { accept: { default: 'role:reviewer' } } } })
    expect((await item('ENG-4')).acceptor).toBe('human')
    const { checkProject } = await import('./settings.ts')
    const accept = (v: object) => () => checkProject({ factory: { accept: v } }, 'local')
    expect(accept({ default: 'human', research: 'role:architect', plan: 'role+report:architect' })).not.toThrow()
    expect(accept({ code: 'role:architect' })).toThrow('unknown setting local.factory.accept.code')
    expect(accept({ research: 'architect' })).toThrow(
      `local.factory.accept.research must be "human", "role:<name>" or "role+report:<name>"`,
    )
  }, 40_000)

  // A delivered document whose level names a role [roles] lacks is the human's from delivery on: factory-policy.test.ts's
  // acceptorFor; 5 delivers one the human accepts.

  test("6: factory_dispute and factory_accept_verdict only from their own chats and states; the human's methods are no agent's", async () => {
    const { c, token, role, dispute, verdict, sent, judge, end } = await on(
      { accept: { research: 'role:architect' } },
      { kind: 'research', prompt: 'ENG-1: why are logins slow?\n\n## Acceptance criteria\n- names the slow call' },
    )
    await expect(dispute('c1', 'no verdict yet')).rejects.toThrow('no criterion the latest review failed')
    await expect(verdict(token, { accept: true })).rejects.toThrow('no document to accept')
    // a role asked a question, not accepting: no verdict from it
    await c.call('factory.ask', { token, to: 'architect', question: 'Which logs?' })
    const r = await role()
    await expect(verdict(r.token, { accept: true })).rejects.toThrow('no document to accept')
    await expect(dispute('c1', 'from the role', r.token)).rejects.toThrow('this chat builds no item now')
    await c.call('factory.role_answer', { token: r.token, text: "the gateway's" })
    r.emits.at(-1)!({ type: 'turn_complete' })
    await end(0)
    await sent(1)
    await c.call('factory.result', { token, text: DOC })
    await end(1)
    const i = await judge(1, ['c1'])
    await sent(2)
    await expect(dispute('c1', 'from the reviewer', i.token)).rejects.toThrow('this chat builds no item now')
    await expect(verdict(i.token, { accept: true })).rejects.toThrow('no document to accept')
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('accepted nothing to revert')
    await c.call('factory.result', { token, text: DOC })
    await end(2)
    await judge(2)
    await until(
      async () =>
        (await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!.state === 'delivered' ? true : null,
      10_000,
      'delivered',
    )
    await expect(dispute('c1', 'delivered now')).rejects.toThrow('this chat builds no item now')
    await expect(verdict(token, { accept: true })).rejects.toThrow('no document to accept') // the builder's own
    await expect(verdict(r.token, {})).rejects.toThrow('accept must be true or false')
    expect(AGENT_METHODS).toEqual(expect.arrayContaining(['factory.dispute_open', 'factory.accept_verdict']))
    expect(AGENT_METHODS).not.toContain('factory.dispute')
    expect(AGENT_METHODS).not.toContain('factory.accept')
    const { listed } = await import('../mcp.ts')
    const names = (...f: boolean[]) =>
      listed(true, true, ...f)
        .map((t) => t.name)
        .filter((n) => n.startsWith('factory'))
    expect([names(false, true), names(true), names(false, false, false, true)]).toEqual([
      ['factory_propose', 'factory_ask', 'factory_dispute', 'factory_already'],
      ['factory_verdict'],
      ['factory_answer', 'factory_accept_verdict'],
    ])
    // the role's own tool unasked in its asking chat; another duckdock write still asked
    const events: unknown[] = [],
      signal = new AbortController().signal
    const o = claudeOptions(
      {
        cwd: '/x',
        permission: 'ask',
        emit: (e) => void events.push(e),
        beforeTool: async () => {},
        mcp: { command: 'd', args: [], env: {} },
      },
      'claude',
      new Map(),
    )
    expect(
      await o.canUseTool!('mcp__duckdock__factory_accept_verdict', { accept: true }, {
        signal,
        toolUseID: 'u1',
      } as any),
    ).toEqual({ behavior: 'allow', updatedInput: { accept: true } })
    void o.canUseTool!('mcp__duckdock__factory_dispute', { criterion: 'c1' }, { signal, toolUseID: 'u2' } as any)
    expect(events).toHaveLength(1)
  }, 60_000)

  test('3b: role+report: the key is not enqueued again till the human has seen it; an escape closes the report', async () => {
    const { c, p, item, deliver, role, verdict, reasons, enqueueText } = await on(
      { accept: { default: 'role+report:architect' } },
      { kind: 'plan', prompt: 'ENG-1: plan the v2 export' },
    )
    await deliver(0, 1)
    const r = await role()
    await verdict(r.token, { accept: true })
    expect((await item('ENG-1')).report).toBe(true)
    await expect(enqueueText('ENG-1', 'ENG-1: plan it again', { kind: 'plan' })).rejects.toThrow(
      'ENG-1 waits for you to see its acceptance by architect',
    )
    await c.call('factory.escape', { project: p.id, key: 'ENG-1', reason: 'the plan skips the migration' })
    expect(await item('ENG-1')).toMatchObject({ state: 'escaped', report: false })
    expect(await reasons()).toContain('report closed (escaped)')
    await enqueueText('ENG-1', 'ENG-1: plan it again', { kind: 'plan' })
  }, 30_000)

  test('4c: the accepting role reverts its run in the window after the key was enqueued again; the escape lands on that run', async () => {
    const { c, p, home, item, deliver, role, verdict, reasons, enqueueText } = await on(
      { accept: { research: 'role:architect' } },
      { kind: 'research', prompt: 'ENG-1: why are logins slow?' },
    )
    await deliver(0, 1)
    const r = await role()
    await verdict(r.token, { accept: true })
    r.emits.at(-1)!({ type: 'turn_complete' })
    await c.call('factory.halt', { project: p.id, on: true })
    await enqueueText('ENG-1', 'ENG-1: why are logins slow, again?', { kind: 'research' })
    const db = openDb(home),
      run1 = () =>
        db.raw.query("SELECT state, accepted_by FROM factory_runs WHERE key = 'ENG-1' AND run = 1").get() as {
          state: string
          accepted_by: string
        }
    expect(run1()).toEqual({ state: 'accepted', accepted_by: 'role:architect' })
    db.raw.query('UPDATE factory_runs SET held_until = ?').run(Date.now() - 1000)
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('past its held window')
    db.raw.query('UPDATE factory_runs SET held_until = ?').run(Date.now() + 86_400_000)
    await verdict(r.token, { revert: true, note: 'stale data' })
    expect(run1().state).toBe('escaped')
    expect(await item('ENG-1')).toMatchObject({ state: 'queued', run: 2 })
    expect(await reasons()).toContain('reverted by role:architect: stale data')
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('accepted nothing to revert')
  }, 30_000)
})
