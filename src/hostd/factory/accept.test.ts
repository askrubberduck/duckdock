// A disputed criterion and a document's acceptance (factory/answers.ts disputeOpen, acceptance): the next review weighs a
// builder's dispute, and a document that passed its review is accepted. Scripted agents (reviewer chats apart).
import { afterEach, describe, expect, test } from 'bun:test'

import { git } from '../../node/git.ts'
import { AGENT_METHODS, type FactoryItem, type Workspace } from '../../protocol.ts'
import { act, cleanup, commit, fakeGh, ids, line, until, seats } from '../hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// Scripted agents (held: the test ends each turn; reviewer chats apart).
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
    const reasons = async () => (await l.list()).log.map((x) => x.reason ?? '')
    // A document kind's result handed in at turn n and passed by review round.
    const deliver = async (n: number, round: number) => {
      await l.c.call('factory.result', { token, text: DOC })
      await end(n)
      await judge(round)
      return l.reach('ENG-1', 'accepted')
    }
    return { ...l, token, end, sent, work, judge, dispute, reasons, deliver }
  }

  test('1: a failed criterion disputed goes to the next review with its reason, no new commit asked; a passed or a fixed one is refused', async () => {
    const { a, c, item, end, sent, work, judge, dispute, reasons } = await on({})
    await c.call('secret.set', { name: 'API_TOKEN', value: 'tok-s3cr3t-8812' })
    await work(0)
    await judge(1, ['c2', 'c3'])
    expect(await sent(1)).toContain('factory_dispute')
    await expect(dispute('c1', 'it passed')).rejects.toThrow('c1 is no criterion the latest review failed')
    await expect(dispute('c3', 'tests are fine')).rejects.toThrow('c3 always holds for this kind of task')
    await dispute('c2', "speed is ENG-150's, not this task's (tok-s3cr3t-8812)")
    await expect(dispute('c2', 'again')).rejects.toThrow('a dispute is open already')
    expect((await item('ENG-1')).waits.filter((w) => w.by === 'human')).toEqual([])
    await end(1)
    const brief = (await judge(2)).sends[1]!
    expect(brief).toContain('criterion c2 is wrong for this task')
    expect(brief).toContain("speed is ENG-150's, not this task's")
    expect(brief).not.toContain('tok-s3cr3t-8812') // the agent's text, redacted
    expect(ids(brief)).toEqual(['c1', 'c2', 'c3', 'c4'])
    await until(async () => ((await item('ENG-1')).state === 'pr' ? true : null), 10_000, 'the PR')
    expect(a.sends).toHaveLength(2)
    expect((await reasons()).some((x) => x.startsWith("dispute c2: speed is ENG-150's"))).toBe(true)
  }, 40_000)

  test('2: a document that passed its review is accepted by that; the human returns it to its builder with a note', async () => {
    const { c, p, item, deliver, sent, end, judge, token } = await on(
      {},
      { kind: 'research', prompt: 'ENG-1: why are logins slow?' },
    )
    expect(await deliver(0, 1)).toMatchObject({ acceptedBy: 'review', heldUntil: null })
    await expect(act(c, p.id, 'ENG-1', { do: 'escape', reason: 'x' })).rejects.toThrow('only a merged run')
    await act(c, p.id, 'ENG-1', { do: 'return', note: 'Name the query.' })
    expect(await item('ENG-1')).toMatchObject({ state: 'build', attempts: 0 })
    expect(await sent(1)).toContain('the human returned your document: Name the query.')
    await c.call('factory.result', { token, text: `${DOC}\n\nThe query is q1.` })
    await end(1)
    await judge(2)
    await until(async () => ((await item('ENG-1')).state === 'accepted' ? true : null), 10_000, 'accepted again')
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
        (await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!.end === 'accepted' ? true : null,
      10_000,
      'accepted',
    )
    await expect(dispute('c1', 'delivered now')).rejects.toThrow('this chat builds no item now')
    expect(AGENT_METHODS).toContain('factory.dispute_open')
    expect(AGENT_METHODS).not.toContain('factory.act')
  }, 60_000)
})
