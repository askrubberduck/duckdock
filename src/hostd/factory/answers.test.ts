// A builder's question to the human (factory/answers.ts ask, reply): the answer is its next message, its turn's end
// meanwhile unjudged. Scripted agents (held: the test ends each turn).
import { afterEach, describe, expect, test } from 'bun:test'

import { lineReplyOf } from '../../client/chat/tools.ts'
import { git } from '../../node/git.ts'
import {
  placeOf,
  type FactoryMetrics,
  type Session,
  type SessionEvent,
  type Workspace,
  waitOf,
  type FactoryItem,
  isKind,
} from '../../protocol.ts'
import { openDb } from '../db.ts'
import { act, agent, aTick, cleanup, client, commit, fakeGh, line, start, until, seats } from '../hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// A builder's factory_ask in its own chat (DD-54): the chat's Session carries the item's open question (asking) while
// it is open, and the answer the builder gets next reads back as the line's (its user event's origin, lineReplyOf).
describe("a builder's question", () => {
  async function asking(factory: object = {}) {
    const l = await line('held', factory)
    await l.enqueue('ENG-1', 'x', { title: 'split the router' })
    await l.reach('ENG-1', 'build')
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
      sent,
      ask: (question: string, t = token) => l.c.call('factory.ask', { token: t, question }),
      end: async (n: number, costUsd = 0.5) =>
        (await until(() => l.a.emits[n] ?? null, 10_000, `builder turn ${n + 1}`))({ type: 'turn_complete', costUsd }),
      reasons: async () => (await l.list()).log.map((x) => x.reason ?? ''),
    }
  }

  test('the chat carries the question; answered, it says so till the builder gets it, then it is gone', async () => {
    const { c, p, a, chat, cleared, item, replied, ask } = await asking()
    expect([(await chat()).asking, (await chat()).owes]).toEqual([undefined, undefined])
    await ask('Keep the v1 columns?')
    expect((await chat()).owes).toBe(true) // its item waits for the human: the chat's mark is "!"
    expect((await chat()).asking).toMatchObject({
      project: p.id,
      key: 'ENG-1',
      by: 'human',
      text: 'Keep the v1 columns?',
    })
    await expect(ask('Again?')).rejects.toThrow('a question is open already') // the rejected second ask changes nothing
    expect((await chat()).asking).toMatchObject({ text: 'Keep the v1 columns?' })
    await act(c, p.id, 'ENG-1', { do: 'answer', text: 'Keep them.' }) // its turn still runs: not sent yet
    await until(async () => ((await chat()).asking?.by === 'line' ? true : null), 10_000, 'answered on the chat')
    expect(waitOf(await item('ENG-1'), 'question')).toMatchObject({ by: 'line' })
    expect((await chat()).owes).toBeUndefined() // answered: the human owes nothing
    a.emits[0]!({ type: 'turn_complete' })
    expect(await replied(1)).toEqual('Keep them.')
    await cleared()
  }, 30_000)

  test('options: capped, stored redacted, shown with the question', async () => {
    const { c, token, item } = await asking()
    await c.call('secret.set', { name: 'API_TOKEN', value: 'tok-s3cr3t-5521' })
    const ask = (options: unknown) =>
      c.call('factory.ask', { token, question: 'Where does the store live?', options } as never)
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
  }, 20_000)

  test('the waiting turn is unjudged, the wait is human minutes, the watchdog stays quiet', async () => {
    const { c, p, a, home, item, end, ask, sent, reasons } = await asking({ watch: { silentMin: 0.001 } })
    await expect(act(c, p.id, 'ENG-1', { do: 'answer', text: 'x' })).rejects.toThrow('what this answers is closed')
    await ask('Keep the v1 columns?')
    expect((await reasons()).some((x) => x.startsWith('asked human: Keep'))).toBe(true)
    await aTick() // the builder's turn still runs, silent: asking, it is the wait
    expect(waitOf(await item('ENG-1'), 'watch')).toBeUndefined()
    await end(0) // asked: no defect, no turn, no stall; its $ counts
    await until(async () => (await item('ENG-1')).costUsd === 0.5 || null, 10_000, "the turn's $")
    await aTick()
    expect(a.sends).toHaveLength(1)
    expect(await item('ENG-1')).toMatchObject({ state: 'build', turns: 0, attempts: 0 })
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

  test('three questions an attempt, one open at a time; factory_ask from a reviewer or another chat is refused', async () => {
    const { c, p, a, item, end, ask, sent, reasons } = await asking({ ...seats(1) })
    let last: string | undefined
    for (const n of [1, 2, 3]) {
      await ask(`q${n}`)
      await end(n - 1)
      const open = waitOf(await item('ENG-1'), 'question')
      if (last) {
        // a late answer to the question before does not go to this one
        const late = { project: p.id, key: 'ENG-1', wait: last, act: { do: 'answer', text: 'late' } }
        expect(isKind(await c.call('factory.act', late).catch((e: unknown) => e), 'stale')).toBe(true)
        expect(waitOf(await item('ENG-1'), 'question')).toEqual(open)
      }
      last = open?.id
      await act(c, p.id, 'ENG-1', { do: 'answer', text: `a${n}` })
      await sent(n)
    }
    await expect(ask('q4')).rejects.toThrow('3 questions asked this attempt already')
    // another chat
    const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'side' })
    const side = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await c.call('session.send', { session: side.id, text: 'hi' })
    const other = await until(() => a.tokens[1] ?? null, 10_000, 'the side chat')
    await expect(ask('from aside', other)).rejects.toThrow('this chat builds no item now')
    // the reviewer: the builder's work committed, its turn over
    const ws = (await item('ENG-1')).workspace,
      dir = (await c.call<Workspace[]>('workspace.list', { project: p.id })).find((x) => x.id === ws)!.dir
    await Bun.write(`${dir}/done.txt`, 'x\n')
    await git(dir, ['add', '.'])
    await commit(dir, 'work')
    await end(3)
    const i = await until(() => a.revs[0]?.token ?? null, 10_000, 'the reviewer')
    await expect(ask('from the reviewer', i)).rejects.toThrow('this chat builds no item now')
    // the tools: factory_ask in a builder's chat; none of the chats' own in a line chat
    const { listed } = await import('../../mcp/mcp.ts')
    const names = (reviewer: boolean, builder: boolean) =>
      listed({ write: true, tickets: true, reviewer, builder })
        .map((t) => t.name)
        .filter((n) => n.startsWith('factory') || n.startsWith('session'))
    expect([names(false, true), names(true, false)]).toEqual([
      ['factory_propose', 'factory_ask', 'factory_dispute', 'factory_blocked', 'factory_already'],
      ['factory_verdict'],
    ])
    expect((await reasons()).filter((x) => x.startsWith('asked '))).toHaveLength(3)
  }, 40_000)

  test('the open question outlives a restart; a stop closes it', async () => {
    const { c, p, home, s, ask, end } = await asking()
    await ask('Which store?')
    await end(0)
    c.close()
    await s.stop()
    const b = agent('held')
    const c2 = await client((await start(home, b.factory)).path)
    const it = async () =>
      (await c2.call<{ items: FactoryItem[] }>('factory.list', {})).items.find((x) => x.key === 'ENG-1')!
    await aTick()
    expect([waitOf(await it(), 'question')?.text, b.sends]).toEqual(['Which store?', []])
    // the human's answer after the stop moves nothing
    await act(c2, p.id, 'ENG-1', { do: 'stop' })
    expect(
      (await c2.call<{ log: { reason: string | null }[] }>('factory.list', {})).log.map((x) => x.reason),
    ).toContain('ask closed (hold)')
    await expect(act(c2, p.id, 'ENG-1', { do: 'answer', text: 'x' })).rejects.toThrow('what this answers is closed')
    expect([placeOf(await it()), waitOf(await it(), 'question')]).toEqual(['hold', undefined])
  }, 30_000)
})
