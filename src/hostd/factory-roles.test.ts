// A builder's question (factory-roles.ts ask, roleStep, roleAnswer): to a role's read-only chat or the human, the
// answer its next message. Scripted agents (held: the test ends each turn).
import { afterEach, describe, expect, test } from 'bun:test'

import { lineReplyOf } from '../client/tools.ts'
import {
  type AdapterFactory,
  type AdapterStart,
  type FactoryMetrics,
  type Session,
  type SessionEvent,
  type Workspace,
  waitOf,
  type FactoryItem,
  isKind,
} from '../protocol.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import { act, agent, aTick, cleanup, client, commit, fakeGh, line, start, until, seats } from './hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// A builder's factory_ask in its own chat (DD-54): the chat's Session carries the item's open question (asking) while
// it is open, and the answer the builder gets next reads back as the line's (its user event's origin, lineReplyOf), the
// human's, a role's or the product's.
describe("a builder's question", () => {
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
      by: 'human',
      text: 'Keep the v1 columns?',
    })
    await expect(ask('human', 'Again?')).rejects.toThrow('a question is open already') // the rejected second ask changes nothing
    expect((await chat()).asking).toMatchObject({ text: 'Keep the v1 columns?' })
    await act(c, p.id, 'ENG-1', { do: 'answer', text: 'Keep them.' }) // its turn still runs: not sent yet
    await until(async () => ((await chat()).asking?.by === 'line' ? true : null), 10_000, 'answered on the chat')
    expect(waitOf(await item('ENG-1'), 'question')).toMatchObject({ by: 'line' })
    expect((await chat()).owes).toBeUndefined() // answered: the human owes nothing
    a.emits[0]!({ type: 'turn_complete' })
    expect(await replied(1)).toEqual({ by: 'human', text: 'Keep them.' })
    await cleared()
  }, 30_000)

  test("to a role: the chat carries it as the role's; the role's answer reads back as its", async () => {
    const { c, a, chat, cleared, replied, ask } = await asking(ARCHITECT)
    await ask('architect', 'Where does the store live?')
    expect((await chat()).asking).toMatchObject({ by: 'role', who: 'architect', text: 'Where does the store live?' })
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
    await until(async () => ((await chat()).asking?.by === 'human' ? true : null), 10_000, "the human's")
    expect((await chat()).asking).toMatchObject({
      by: 'human',
      unanswered: 'architect',
      text: 'Where do sessions live?',
    })
  }, 30_000)

  test("the product first, then escalated: the chat carries it as the product's, then as the human's", async () => {
    const { c, a, chat, ask } = await asking(
      { pm: { agent: 'claude', brief: 'You own the roadmap.' } },
      { product: { role: 'pm', goal: 'Fast logins' } },
    )
    await ask('human', 'Drop legacy_id?')
    expect((await chat()).asking).toMatchObject({ by: 'product' })
    const pm = await until(() => (a.products[0]?.sends.length ? a.products[0] : null), 10_000, "the product's chat")
    // A product chat starts with a role and a product: its kind is product (the human, 2026-12-06)
    expect((await c.call<Session[]>('session.list')).map((s) => s.kind)).toContain('product')
    await c.call('factory.decide', { token: pm.token, subject: 'ENG-1', verdict: 'escalate', reason: "the owner's" })
    await until(async () => ((await chat()).asking?.by === 'product' ? null : true), 10_000, "the human's")
    expect((await chat()).asking).toMatchObject({ by: 'human', text: 'Drop legacy_id?' })
  }, 30_000)

  test("the item leaves working (stopped, parked, then dropped): its chat's question is gone and stays so", async () => {
    for (const leave of ['stop', 'park'] as const) {
      const { c, p, a, chat, cleared, reach, ask } = await asking(undefined, { maxUsd: 1 })
      await ask('human', 'Keep the v1 columns?')
      expect((await chat()).asking).toBeTruthy()
      if (leave === 'stop') await act(c, p.id, 'ENG-1', { do: 'stop' })
      else a.emits[0]!({ type: 'turn_complete', costUsd: 2 }) // over $1: parked
      await cleared()
      await reach('ENG-1', 'waiting-human')
      await act(c, p.id, 'ENG-1', { do: 'drop' })
      await reach('ENG-1', 'dropped')
      expect((await chat()).asking).toBeUndefined()
      await cleanup()
    }
  }, 60_000)
})

// Roles and factory_ask (factory.ts ask, roleStep, roleAnswer, answer): a builder's question goes to a role's read-only
// chat in its worktree, or to the human; the answer comes as its next message, its turn's end meanwhile unjudged.
// Scripted agents (held: the test ends each turn; a role chat is apart, as a reviewer).
describe("a role's answer", () => {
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
    expect(waitOf(await item('ENG-1'), 'question')).toMatchObject({
      who: 'architect',
      text: 'Should the store live in src/store?',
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
    expect(await item('ENG-1')).toMatchObject({ state: 'working', waits: [], turns: 1, costUsd: 0.75 })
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
    expect(waitOf(await item('ENG-1'), 'question')?.options).toEqual([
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

  test('2: no such role: the question goes to the human; the answer reaches the builder; the wait is human minutes; the watchdog stays quiet', async () => {
    const { c, p, home, item, end, ask, sent, reasons } = await asking({ watch: { silentMin: 0.001 } }, null)
    await expect(act(c, p.id, 'ENG-1', { do: 'answer', text: 'x' })).rejects.toThrow('what this answers is closed')
    await ask('architect', 'Keep the v1 columns?')
    expect(waitOf(await item('ENG-1'), 'question')).toMatchObject({ by: 'human', text: 'Keep the v1 columns?' })
    expect((await reasons()).some((x) => x.startsWith('asked human (no role architect): Keep'))).toBe(true)
    await aTick() // the builder's turn still runs, silent: asking, it is the wait
    expect(waitOf(await item('ENG-1'), 'watch')).toBeUndefined()
    await end(0)
    openDb(home).raw.run("UPDATE factory_log SET ts = ts - 600000 WHERE reason LIKE 'asked human%'")
    const it = await act(c, p.id, 'eng-1', { do: 'answer', text: 'Keep them.' })
    expect(waitOf(it, 'question')?.by).toBe('line') // sent once the builder's turn is over (at once, here): no longer the human's
    const next = await sent(1)
    expect(next).toContain("the human's answer")
    expect(next).toContain('Keep them.')
    expect(waitOf(await item('ENG-1'), 'question')).toBeUndefined()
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
    await until(
      async () => (waitOf(await item('ENG-1'), 'question')?.by === 'human' ? true : null),
      10_000,
      'to the human',
    )
    expect(waitOf(await item('ENG-1'), 'question')).toMatchObject({
      by: 'human',
      text: 'Where do sessions live?',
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
    let last: string | undefined
    for (const n of [2, 3]) {
      await ask('human', `q${n}`)
      await end(n - 1)
      const open = waitOf(await item('ENG-1'), 'question')
      if (last) {
        // a late answer to q2 does not go to q3
        const late = { project: p.id, key: 'ENG-1', wait: last, act: { do: 'answer', text: 'late' } }
        expect(isKind(await c.call('factory.act', late).catch((e: unknown) => e), 'stale')).toBe(true)
        expect(waitOf(await item('ENG-1'), 'question')).toEqual(open)
      }
      last = open?.id
      await act(c, p.id, 'ENG-1', { do: 'answer', text: `a${n}` })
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
      [
        'session_list',
        'feed_post',
        'feed_read',
        'session_read',
        'session_start',
        'session_send',
        'session_stop',
        'session_options',
        'factory_enqueue',
      ],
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
      (await c2.call<{ items: FactoryItem[] }>('factory.list', {})).items.find((x) => x.key === 'ENG-1')!
    expect(waitOf(await it(), 'question')).toMatchObject({ who: 'architect' })
    // its role chat was mid-turn: asked again, in the same chat (resumed), once
    const r = await until(() => (b.roles[0]?.sends.length ? b.roles[0] : null), 10_000, 'the role asked again')
    expect(r.sends[0]).toContain('no answer yet')
    r.emits.at(-1)!({ type: 'turn_complete' })
    await until(async () => (waitOf(await it(), 'question')?.by === 'human' ? true : null), 10_000, 'to the human')
    expect(waitOf(await it(), 'question')).toMatchObject({ by: 'human', unanswered: 'architect' })
    // a stop: the ask closes; the human's answer then moves nothing
    await act(c2, p.id, 'ENG-1', { do: 'stop' })
    expect(
      (await c2.call<{ log: { reason: string | null }[] }>('factory.list', {})).log.map((x) => x.reason),
    ).toContain('ask closed (waiting-human)')
    await expect(act(c2, p.id, 'ENG-1', { do: 'answer', text: 'x' })).rejects.toThrow('what this answers is closed')
    expect([(await it()).state, waitOf(await it(), 'question')]).toEqual(['waiting-human', undefined])
  }, 30_000)

  test('[roles]: a plan-mode agent and a brief of at most 4000 characters, under a name that is not human', async () => {
    const { checkProject } = await import('./settings-layers.ts')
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
      factory: {},
      roles: { architect: { agent: 'codex', brief: 'b' } },
    })
    await ask('architect', 'Which store?')
    await until(
      async () => (waitOf(await item('ENG-1'), 'question')?.by === 'human' ? true : null),
      10_000,
      'to the human',
    )
    expect(await reasons()).toContain("to human: the role's agent is not claude (only claude's is read-only)")
    await aTick()
    expect([a.roles.length, (await c.call<Session[]>('session.list')).length]).toEqual([0, 1])
  }, 20_000)
})
