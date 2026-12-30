// A disputed criterion and a document's acceptance (factory/answers.ts disputeOpen, acceptance): the human keeps or drops
// a criterion, and accepts a document. Scripted agents (reviewer chats apart).
import { afterEach, describe, expect, mock, test } from 'bun:test'

import * as oneshot from '../../adapters/claude-oneshot.ts'
import { git } from '../../node/git.ts'
import {
  AGENT_METHODS,
  type FactoryItem,
  type Result,
  type SessionEvent,
  type Talk,
  type Workspace,
  waitOf,
} from '../../protocol.ts'
import { asHelperId } from '../../protocol/ids.ts'
import { openDb } from '../db.ts'
import { act, agent, aTick, cleanup, client, commit, fakeGh, ids, line, start, until, seats } from '../hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// The builder disputes a criterion its review failed and the human keeps or drops it. Scripted agents (held: the test
// ends each turn; reviewer chats apart).
describe('a dispute and an acceptance', () => {
  const PROMPT =
    'ENG-1: the v2 export\n\n## Acceptance criteria\n- the CSV keeps the v1 columns\n- the export runs under 1 s for 10k rows'
  const DOC = '# Findings\n\nThe session lookup runs twice per request.'

  // ENG-1 working (kind, its prompt), its builder's token in hand; settings set first.
  async function on(factory: object, o: { kind?: string; prompt?: string } = {}) {
    const l = await line('held', { ...seats(1), ...factory })
    await l.enqueueText('ENG-1', o.prompt ?? PROMPT, { ...(o.kind && { kind: o.kind }) })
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
    const reasons = async () => (await l.list()).log.map((x) => x.reason ?? '')
    // A document kind's result handed in at turn n and passed by review round.
    const deliver = async (n: number, round: number) => {
      await l.c.call('factory.result', { token, text: DOC })
      await end(n)
      await judge(round)
      return l.reach('ENG-1', 'accept')
    }
    return { ...l, token, end, sent, work, judge, dispute, decide, reasons, deliver }
  }

  // Else a helper's opinion acts for the human, costs the foreman's dollars, or hides that it is missing.
  test("the foreman's advice on a dispute and on a question, both the human's at once, with their helpers' opinions", async () => {
    const real = { ...oneshot },
      cases: string[] = [],
      helper = (name: string) => ({
        id: asHelperId(crypto.randomUUID()),
        name,
        prompt: `Watch the ${name}.`,
        agent: 'claude' as const,
        permission: 'ask' as const,
        kinds: ['dispute' as const],
      }),
      [safety, product] = [helper('Safety'), helper('Product')]
    void mock.module('../../adapters/claude-oneshot.ts', () => ({
      ...real,
      oneShot: async (o: Parameters<typeof oneshot.oneShot>[0]) => {
        if (o.system.startsWith('You are "Safety"')) return { text: '{"do":"keep","why":"Links leak."}', usd: 0.01 }
        if (o.system.startsWith('You are "Product"')) return { text: 'I think so', usd: 0.02 }
        if (!o.system.startsWith('You are the foreman')) return { text: '{}', usd: 0.001 } // the cause's name
        cases.push(o.text)
        const does = o.text.includes('- answer:') ? { do: 'answer', note: 'Keep them.' } : { do: 'dropCriterion' }
        return { text: JSON.stringify({ ...does, reason: 'The proxy does it.', facts: [1] }), usd: 0.001 }
      },
    }))
    try {
      const { c, p, home, item, work, judge, sent, dispute, decide, token } = await on({})
      for (const x of [safety, product]) await c.call('helper.put', { helper: x })
      await work(0)
      await judge(1, ['c1'])
      await sent(1)
      await c.call('settings.setLocal', {
        project: p.id,
        patch: {
          factory: { foreman: { model: { agent: 'claude' }, facts: ['stats', 'broken', 'nowhere'] } },
          scripts: {
            run: {
              stats: { command: 'echo 212 failed logins' },
              broken: { command: 'echo half; exit 3' },
              nowhere: { command: 'true', cwd: 'none' },
            },
          },
        },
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
      expect(await advised('dispute')).toMatchObject({
        act: 'dropCriterion',
        quotes: [{}],
        usd: 0.001,
        opinions: [
          { helper: product.id, name: 'Product', usd: 0.02 },
          { helper: safety.id, name: 'Safety', act: 'keep', text: 'Links leak.', usd: 0.01 },
        ],
      })
      expect(cases[0]).toContain('Safety (keep): Links leak.')
      // a script's output is a fact; one that failed or cannot start gives none, and the advice comes without it
      expect(cases[0]).toMatch(/\(script, stats\):\n.*212 failed logins/s)
      expect(cases[0]).not.toContain('half')
      expect((await c.call<Result<'factory.foreman_past'>>('factory.foreman_past', { project: p.id })).fails).toEqual([
        { name: 'broken', late: false },
        { name: 'nowhere', late: false },
      ])
      const today = async () => (await c.call<Result<'helper.list'>>('helper.list')).today
      expect(await today()).toEqual({ [safety.id]: 0.01, [product.id]: 0.02 })
      expect(cases[0]).toContain('the builder disputes criterion c1')
      expect(cases[0]).toContain('The builder: the proxy redirects')
      await decide('drop')
      expect(openDb(home).raw.query('SELECT act, did FROM factory_advice').all()).toEqual([
        { act: 'dropCriterion', did: 'dropCriterion' },
      ])
      await c.call('factory.ask', { token, question: 'Keep the v1 columns?' })
      expect(await advised('question')).toMatchObject({ act: 'answer', note: 'Keep them.' })
      expect(cases[1]).toContain('Keep the v1 columns?')
      expect(await today()).toEqual({ [safety.id]: 0.01, [product.id]: 0.02 }) // no kind of theirs
    } finally {
      void mock.module('../../adapters/claude-oneshot.ts', () => real) // the worker's next file gets the real one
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

  test('2: a document waits for the human, whose accept ends it with no held window', async () => {
    const { c, p, item, deliver } = await on({}, { kind: 'research', prompt: 'ENG-1: why are logins slow?' })
    expect(waitOf(await deliver(0, 1), 'step')?.by).toBe('human')
    await act(c, p.id, 'ENG-1', { do: 'choose', outcome: 'accept' })
    expect(await item('ENG-1')).toMatchObject({ state: 'accepted', acceptedBy: 'human', heldUntil: null })
    await expect(act(c, p.id, 'ENG-1', { do: 'escape', reason: 'x' })).rejects.toThrow('only a merged run')
  }, 40_000)

  test("6: factory_dispute only from its own chat and state; the human's methods are no agent's", async () => {
    const { c, token, dispute, sent, judge, end } = await on(
      {},
      { kind: 'research', prompt: 'ENG-1: why are logins slow?\n\n## Acceptance criteria\n- names the slow call' },
    )
    await expect(dispute('c1', 'no verdict yet')).rejects.toThrow('no criterion the latest review failed')
    await c.call('factory.result', { token, text: DOC })
    await end(0)
    const i = await judge(1, ['c1'])
    await sent(1)
    await expect(dispute('c1', 'from the reviewer', i.token)).rejects.toThrow('this chat builds no item now')
    await c.call('factory.result', { token, text: DOC })
    await end(1)
    await judge(2)
    await until(
      async () =>
        (await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!.step === 'accept' ? true : null,
      10_000,
      'accept',
    )
    await expect(dispute('c1', 'delivered now')).rejects.toThrow('this chat builds no item now')
    expect(AGENT_METHODS).toContain('factory.dispute_open')
    expect(AGENT_METHODS).not.toContain('factory.act')
  }, 60_000)
})
