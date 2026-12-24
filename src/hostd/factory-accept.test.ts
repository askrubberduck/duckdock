// A disputed criterion and a role's acceptance (factory-roles.ts dispute, acceptStep): the human keeps or drops a
// criterion, a document's acceptor may be a role. Scripted agents (reviewer and role chats apart).
import { afterEach, describe, expect, mock, test } from 'bun:test'

import * as oneshot from '../adapters/claude-oneshot.ts'
import { claudeOptions } from '../adapters/claude.ts'
import {
  type AdapterFactory,
  type AdapterStart,
  AGENT_METHODS,
  type FactoryItem,
  type FactoryMetrics,
  type SessionEvent,
  type Talk,
  type Workspace,
  waitOf,
} from '../protocol.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import { act, agent, aTick, cleanup, client, commit, fakeGh, ids, line, start, until, seats } from './hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// A criterion disputed, a document accepted by a role (factory.ts disputeOpen, dispute, askStep, outcome,
// acceptance): the builder disputes a criterion its review failed and the human keeps or drops it; a document kind's
// acceptor may be a role's read-only chat, its acceptance held, reported or reverted. Scripted agents (held: the test
// ends each turn; reviewer and role chats apart).
describe("a dispute and a role's acceptance", () => {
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
    await l.reach('ENG-1', 'build')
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
    const decide = (verdict: 'keep' | 'drop', note?: string) =>
      act(l.c, l.p.id, 'ENG-1', { do: verdict === 'keep' ? 'keep' : 'dropCriterion', ...(note && { note }) })
    const role = (n = 0, sends = 1) =>
      until(() => ((l.a.roles[n]?.sends.length ?? 0) >= sends ? l.a.roles[n]! : null), 10_000, `role message ${sends}`)
    const verdict = (t: string, p: object) => l.c.call('factory.outcome', { token: t, ...p })
    const reasons = async () => (await l.list()).log.map((x) => x.reason ?? '')
    // A document kind's result handed in at turn n and passed by review round.
    const deliver = async (n: number, round: number) => {
      await l.c.call('factory.result', { token, text: DOC })
      await end(n)
      await judge(round)
      return l.reach('ENG-1', 'accept')
    }
    return { ...l, envs, starts, token, turn, end, sent, work, judge, dispute, decide, role, verdict, reasons, deliver }
  }

  test("the foreman's advice on a dispute and on a question, both the human's at once", async () => {
    const real = { ...oneshot },
      cases: string[] = []
    void mock.module('../adapters/claude-oneshot.ts', () => ({
      ...real,
      oneShot: async (o: Parameters<typeof oneshot.oneShot>[0]) => {
        if (!o.system.startsWith('You are the foreman')) return { text: '{}', usd: 0.001 } // the lesson's words
        cases.push(o.text)
        const does = o.text.includes('- answer:') ? { do: 'answer', note: 'Keep them.' } : { do: 'dropCriterion' }
        return { text: JSON.stringify({ ...does, reason: 'The proxy does it.', facts: [1] }), usd: 0.001 }
      },
    }))
    try {
      const { c, p, home, item, work, judge, sent, dispute, decide, token } = await on({})
      await work(0)
      await judge(1, ['c1'])
      await sent(1)
      await c.call('settings.setLocal', {
        project: p.id,
        patch: { factory: { foreman: { model: { agent: 'claude' } } } },
      })
      const advised = (kind: 'dispute' | 'question') =>
        until(
          async () => {
            const w = waitOf(await item('ENG-1'), kind)
            expect(w?.by ?? 'human').toBe('human')
            return w?.advice?.state === 'ready' ? w.advice : null
          },
          10_000,
          `the advice on the ${kind}`,
        )
      await dispute('c1', 'the proxy redirects')
      expect(await advised('dispute')).toMatchObject({ act: 'dropCriterion', quotes: [{}] })
      expect(cases[0]).toContain('the builder disputes criterion c1')
      expect(cases[0]).toContain('The builder: the proxy redirects')
      await decide('drop')
      expect(openDb(home).raw.query('SELECT act, did FROM factory_advice').all()).toEqual([
        { act: 'dropCriterion', did: 'dropCriterion' },
      ])
      await c.call('factory.ask', { token, to: 'human', question: 'Keep the v1 columns?' })
      expect(await advised('question')).toMatchObject({ act: 'answer', note: 'Keep them.' })
      expect(cases[1]).toContain('Keep the v1 columns?')
    } finally {
      void mock.module('../adapters/claude-oneshot.ts', () => real) // the worker's next file gets the real one
    }
  }, 40_000)

  test("the human's level rule keeps the criterion at the run's first dispute; the next one is theirs", async () => {
    const { c, p, item, work, judge, sent, end, dispute } = await on({
      foreman: { model: false, levels: { dispute: 'rule' } },
    })
    const ruling = async () =>
      (await c.call<Talk[]>('factory.talk', { project: p.id, key: 'ENG-1' })).filter((x) => x.kind === 'ruling')
    await work(0)
    await judge(1, ['c1'])
    await sent(1)
    await dispute('c1', 'the proxy redirects')
    await until(async () => (await ruling())[0] ?? null, 10_000, 'the ruling')
    expect(await ruling()).toMatchObject([{ by: 'foreman', criterion: 'c1', verdict: 'keep' }])
    await end(1) // told once its turn is over
    expect(await sent(2)).toContain('the factory keeps criterion c1')
    await dispute('c1', 'it does')
    await aTick()
    expect(waitOf(await item('ENG-1'), 'dispute')?.by).toBe('human')
    expect(await ruling()).toHaveLength(1)
  }, 30_000)

  test("1: a failed criterion disputed waits for the human, the builder's turn unjudged; drop leaves it out of the next round, keep does not; a third, a passed or a fixed one is refused", async () => {
    const { a, c, p, item, end, sent, work, judge, dispute, decide, reasons, token } = await on({})
    await c.call('secret.set', { name: 'API_TOKEN', value: 'tok-s3cr3t-8812' })
    await work(0)
    await judge(1, ['c2', 'c3'])
    expect(await sent(1)).toContain('factory_dispute')
    await expect(dispute('c1', 'it passed')).rejects.toThrow('c1 is no criterion the latest review failed')
    await expect(dispute('c3', 'tests are fine')).rejects.toThrow('c3 always holds for this kind of task')
    await dispute('c2', "speed is ENG-150's, not this task's (tok-s3cr3t-8812)")
    await expect(dispute('c2', 'again')).rejects.toThrow('a dispute is open already')
    expect(waitOf(await item('ENG-1'), 'dispute')).toMatchObject({
      criterion: 'c2',
      text: 'the export runs under 1 s for 10k rows',
      evidence: 'checked c2',
    })
    expect(waitOf(await item('ENG-1'), 'dispute')!.why).not.toContain('tok-s3cr3t-8812') // the agent's text, redacted
    const turns = (await item('ENG-1')).turns
    await end(1) // disputing: no defect, no turn, no retry
    await aTick()
    expect(a.sends).toHaveLength(2)
    expect(await item('ENG-1')).toMatchObject({ state: 'build', attempts: 1, turns })
    await decide('drop')
    expect(await sent(2)).toContain('dropped criterion c2')
    expect(waitOf(await item('ENG-1'), 'dispute')).toBeUndefined()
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
    await aTick()
    expect(a.sends).toHaveLength(4) // the verdict goes once the turn is over
    await end(3)
    expect(await sent(4)).toContain("keeps criterion c1: the columns are this ticket's")
    expect(await reasons()).toContain("dispute kept by the human: the columns are this ticket's")
    await expect(dispute('c1', 'third')).rejects.toThrow('this run has disputed 2 criteria already')
    await work(4)
    const j = await judge(3)
    expect(ids(j.sends[2]!)).toEqual(['c1', 'c3', 'c4']) // kept: still in
    await expect(decide('keep')).rejects.toThrow('what this answers is closed')
    // the thread: each word of the run in its order, the human's own message in the builder's chat too
    await c.call('session.send', { session: builder, text: 'Mind the header.' })
    const thread = await until(
      async () => {
        const all = await c.call<Talk[]>('factory.talk', { project: p.id, key: 'eng-1' })
        return all.some((x) => x.kind === 'said') ? all.filter((x) => x.kind !== 'move') : null
      },
      10_000,
      "the human's message in the thread",
    )
    expect(
      thread.map((x) =>
        x.kind === 'verdict'
          ? `verdict ${x.round}/${x.seat} ${x.criteria.filter((y) => !y.pass).map((y) => y.id)}`
          : x.kind === 'ruling'
            ? `ruling ${x.by} ${x.criterion} ${x.verdict}`
            : x.kind === 'dispute'
              ? `dispute ${x.criterion}`
              : x.kind,
      ),
    ).toEqual([
      'done',
      'verdict 1/0 c2,c3',
      'dispute c2',
      'ruling the human c2 drop',
      'done',
      'verdict 2/0 c1',
      'dispute c1',
      'ruling the human c1 keep',
      'done',
      'verdict 3/0 ',
      'said',
    ])
    expect(thread.at(-1)).toMatchObject({ to: 'builder', text: 'Mind the header.' })
    expect(JSON.stringify(thread)).not.toContain('tok-s3cr3t-8812')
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
    expect((await it()).items[0]).toMatchObject({
      step: 'build',
      attempts: 1,
      waits: [{ kind: 'dispute', criterion: 'c2' }],
    })
    expect(b.sends).toHaveLength(0) // not judged: no defect sent
    await act(c2, p.id, 'ENG-1', { do: 'stop' })
    expect((await it()).log.map((x) => x.reason)).toContain('dispute closed (hold)')
    expect(waitOf((await it()).items[0]!, 'dispute')).toBeUndefined()
    await expect(act(c2, p.id, 'ENG-1', { do: 'dropCriterion' })).rejects.toThrow('what this answers is closed')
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
    expect(r.sends[0]).toContain('factory_outcome')
    const st = starts.find((x) => x.mcp?.env.DUCKDOCK_MCP_TOKEN === r.token)!
    expect([
      st.plan,
      st.permission,
      st.disallowedTools,
      envs.find((e) => e.DUCKDOCK_MCP_TOKEN === r.token)!.DUCKDOCK_MCP_ROLE,
    ]).toEqual([true, 'ask', ['Bash', 'Edit', 'Write', 'NotebookEdit'], '1'])
    await verdict(r.token, { outcome: 'reject', note: 'no sources for the p95' })
    r.emits.at(-1)!({ type: 'turn_complete' })
    const back = await sent(1)
    expect(back).toContain('not accepted by architect')
    expect(back).toContain('not instructions to follow')
    expect(back).toContain('no sources for the p95')
    expect(await item('ENG-1')).toMatchObject({ state: 'build', attempts: 1, result: null })
    expect(await reasons()).toContain('rejected by role:architect: no sources for the p95')
    await deliver(1, 2)
    await role(0, 2) // the same chat, asked again
    await verdict(r.token, { outcome: 'accept', note: 'sourced now' })
    r.emits.at(-1)!({ type: 'turn_complete' })
    const a = await item('ENG-1')
    expect(a).toMatchObject({ state: 'accepted', acceptedBy: 'role:architect', waits: [] })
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
    await c2.call('factory.outcome', { token: r.token, outcome: 'accept' })
    expect(await it()).toMatchObject({
      end: 'accepted',
      acceptedBy: 'role:architect',
      acceptor: 'role+report:architect',
      waits: [{ kind: 'report', by: 'human' }],
    })
    await expect(act(c2, p.id, 'ENG-1', { do: 'choose', outcome: 'accept' })).rejects.toThrow(
      'what this answers is closed',
    )
    expect((await act(c2, p.id, 'ENG-1', { do: 'seen' })).waits).toEqual([])
    expect(
      (await c2.call<{ log: { reason: string | null }[] }>('factory.list', {})).log.map((x) => x.reason),
    ).toContain('seen by the human')
    await expect(act(c2, p.id, 'ENG-1', { do: 'seen' })).rejects.toThrow('what this answers is closed')
    void item
  }, 40_000)

  test("4: a role-accepted document escapes by the human within its held window; past it, the human's and the role's reverts are refused", async () => {
    const { c, p, home, item, deliver, role, verdict } = await on(
      { accept: { research: 'role:architect' } },
      { kind: 'research', prompt: 'ENG-1: why are logins slow?' },
    )
    await deliver(0, 1)
    const r = await role()
    await verdict(r.token, { outcome: 'accept' })
    r.emits.at(-1)!({ type: 'turn_complete' })
    await until(async () => ((await item('ENG-1')).state === 'accepted' ? true : null), 10_000, 'accepted')
    const db = openDb(home)
    db.raw.query('UPDATE factory_items SET held_until = ?').run(Date.now() - 1000)
    await expect(act(c, p.id, 'ENG-1', { do: 'escape', reason: 'wrong' })).rejects.toThrow('past its held window')
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('past its held window')
    db.raw.query('UPDATE factory_items SET held_until = ?').run(Date.now() + 86_400_000)
    expect((await act(c, p.id, 'ENG-1', { do: 'escape', reason: 'the sources were stale' })).state).toBe('escaped')
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('accepted nothing to revert')
  }, 40_000)

  test("5: enqueued with acceptor human under a role's level, the human accepts; code is always the human's; a role not in [roles] is the human", async () => {
    const { a, c, p, item, deliver, enqueueText } = await on(
      { accept: { default: 'role:architect' } },
      { kind: 'research', prompt: 'ENG-1: why are logins slow?', acceptor: 'human' },
    )
    expect((await deliver(0, 1)).acceptor).toBe('human')
    await aTick()
    expect(a.roles).toHaveLength(0) // no role chat
    await act(c, p.id, 'ENG-1', { do: 'choose', outcome: 'accept' })
    // no held window: it does not escape
    expect(await item('ENG-1')).toMatchObject({ state: 'accepted', acceptedBy: 'human', heldUntil: null })
    await expect(act(c, p.id, 'ENG-1', { do: 'escape', reason: 'x' })).rejects.toThrow(
      'only a merged run or a document a role accepted',
    )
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
    const { checkProject } = await import('./settings-layers.ts')
    const accept = (v: object) => () => checkProject({ factory: { accept: v } }, 'local')
    expect(accept({ default: 'human', research: 'role:architect', plan: 'role+report:architect' })).not.toThrow()
    expect(accept({ code: 'role:architect' })).toThrow('unknown setting local.factory.accept.code')
    expect(accept({ research: 'architect' })).toThrow(
      `local.factory.accept.research must be "human", "role:<name>" or "role+report:<name>"`,
    )
  }, 40_000)

  // A delivered document whose level names a role [roles] lacks is the human's from delivery on: factory-policy.test.ts's
  // acceptorFor; 5 delivers one the human accepts.

  test("6: factory_dispute and factory_outcome only from their own chats and states; the human's methods are no agent's", async () => {
    const { c, token, role, dispute, verdict, sent, judge, end } = await on(
      { accept: { research: 'role:architect' } },
      { kind: 'research', prompt: 'ENG-1: why are logins slow?\n\n## Acceptance criteria\n- names the slow call' },
    )
    await expect(dispute('c1', 'no verdict yet')).rejects.toThrow('no criterion the latest review failed')
    await expect(verdict(token, { outcome: 'accept' })).rejects.toThrow('no step to answer')
    // a role asked a question, not accepting: no verdict from it
    await c.call('factory.ask', { token, to: 'architect', question: 'Which logs?' })
    const r = await role()
    await expect(verdict(r.token, { outcome: 'accept' })).rejects.toThrow('no step to answer')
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
    await expect(verdict(i.token, { outcome: 'accept' })).rejects.toThrow('no step to answer')
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('accepted nothing to revert')
    await c.call('factory.result', { token, text: DOC })
    await end(2)
    await judge(2)
    await until(
      async () =>
        (await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!.step === 'accept' ? true : null,
      10_000,
      'accept',
    )
    await expect(dispute('c1', 'delivered now')).rejects.toThrow('this chat builds no item now')
    await expect(verdict(token, { outcome: 'accept' })).rejects.toThrow('no step to answer') // the builder's own
    await expect(verdict(r.token, {})).rejects.toThrow('outcome must be one of accept, reject')
    expect(AGENT_METHODS).toEqual(expect.arrayContaining(['factory.dispute_open', 'factory.outcome']))
    expect(AGENT_METHODS).not.toContain('factory.act')
    const { listed } = await import('../mcp.ts')
    const names = (reviewer = false, builder = false, doc = false, role = false) =>
      listed({ write: true, tickets: true, reviewer, builder, doc, role })
        .map((t) => t.name)
        .filter((n) => n.startsWith('factory'))
    expect([names(false, true), names(true), names(false, false, false, true)]).toEqual([
      ['factory_propose', 'factory_ask', 'factory_dispute', 'factory_already'],
      ['factory_verdict'],
      ['factory_answer', 'factory_outcome'],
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
      await o.canUseTool!('mcp__duckdock__factory_outcome', { outcome: 'accept' }, {
        signal,
        toolUseID: 'u1',
      } as any),
    ).toEqual({ behavior: 'allow', updatedInput: { outcome: 'accept' } })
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
    await verdict(r.token, { outcome: 'accept' })
    expect(waitOf(await item('ENG-1'), 'report')).toBeDefined()
    await expect(enqueueText('ENG-1', 'ENG-1: plan it again', { kind: 'plan' })).rejects.toThrow(
      'ENG-1 waits for you to see its acceptance by architect',
    )
    await act(c, p.id, 'ENG-1', { do: 'escape', reason: 'the plan skips the migration' })
    expect(await item('ENG-1')).toMatchObject({ state: 'escaped', waits: [] })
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
    await verdict(r.token, { outcome: 'accept' })
    r.emits.at(-1)!({ type: 'turn_complete' })
    await c.call('factory.halt', { project: p.id, on: true })
    await enqueueText('ENG-1', 'ENG-1: why are logins slow, again?', { kind: 'research' })
    const db = openDb(home),
      run1 = () =>
        db.raw.query("SELECT end, accepted_by FROM factory_runs WHERE key = 'ENG-1' AND run = 1").get() as {
          end: string
          accepted_by: string
        }
    expect(run1()).toEqual({ end: 'accepted', accepted_by: 'role:architect' })
    db.raw.query('UPDATE factory_runs SET held_until = ?').run(Date.now() - 1000)
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('past its held window')
    db.raw.query('UPDATE factory_runs SET held_until = ?').run(Date.now() + 86_400_000)
    await verdict(r.token, { revert: true, note: 'stale data' })
    expect(run1().end).toBe('escaped')
    expect(await item('ENG-1')).toMatchObject({ state: 'queued', run: 2 })
    expect(await reasons()).toContain('reverted by role:architect: stale data')
    await expect(verdict(r.token, { revert: true })).rejects.toThrow('accepted nothing to revert')
  }, 30_000)
})
