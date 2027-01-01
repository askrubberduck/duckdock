import { expect, test } from 'bun:test'

import { factoryItem } from '../../client/factory/lane-fixture.ts'
import { shownNeed } from '../../client/factory/lane.ts'
import { createMockClient } from '../../client/mock.ts'
import { state } from '../../client/store.ts'
import { because, type FactoryItem } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { laneAnswer } from './lane-answer.ts'
import type { Pop } from './pop.ts'
import { talkLines, talkPop } from './talk.ts'

// A ticket's own answers from its chat (^a) and its dialogue, without a screen.
const p1 = asProjectId('p1')
const none = () => {}
const pick = (c: Extract<Pop, { k: 'choose' }>, k: string) => c.opts[k]!() as Promise<unknown>

test("^a: the gate's and a merge's answers, on /factory's keys", async () => {
  const ask = (i: FactoryItem) => {
    const pops: Pop[] = [],
      calls: unknown[][] = []
    const lane = { item: i, pin: { need: shownNeed(i) } } as never
    laneAnswer(
      { cur: { host: { name: 'box' } } as never, lane, mainW: 80, now: 0 },
      {
        setPop: (p) => void (p && typeof p !== 'function' && pops.push(p)),
        call: (...a) => (calls.push(a), Promise.resolve({}) as never),
        run: (p) => p.catch(none),
        focusOn: none,
        laneBump: none,
      },
    )
    return { c: pops[0] as Extract<Pop, { k: 'choose' }>, calls }
  }
  const rows: [FactoryItem, string[], string, unknown][] = [
    [factoryItem(p1, 'DD-1', 'proposed', 0), ['g', 'k', 'd'], 'g', { do: 'go' }],
    [
      factoryItem(p1, 'DD-1', 'pr', 0, { sha: 'abc', merges: true, mergeWhy: because('M6', { sha: 'abc' }) }),
      ['a'],
      'a',
      { do: 'sign' },
    ],
  ]
  for (const [i, keys, k, sent] of rows) {
    const { c, calls } = ask(i)
    expect(Object.keys(c.opts)).toEqual(keys)
    await pick(c, k)
    const p = calls[0]![2] as { act?: unknown }
    expect(p.act ?? p).toMatchObject(sent as object)
  }
  // the foreman's question on a proposal: its answers go first, and it is read again while the choice is open
  const advice = {
    id: 1,
    wait: shownNeed(rows[0]![0])!.id,
    state: 'ready',
    act: null,
    reason: 'no store',
    quotes: [],
    say: { question: 'Which store?', answers: [{ label: 'Its own', act: 'go' }] },
  }
  const i = (label: string) => {
    const say = { ...advice.say, answers: [{ label, act: 'go' }] }
    return factoryItem(p1, 'DD-1', 'proposed', 0, {
      why: because('asks', { text: say.question }),
      advice: { ...advice, say } as never,
    })
  }
  const { c } = ask(i('Its own'))
  const next = (await c.relist!([{ h: 'box', r: { items: [i('The cache')] } as never }])) as typeof c
  expect(Object.keys(next.opts)).toEqual(['1', 'g', 'k', 'd', 'w'])
  expect(next.hint).toContain('1 The cache')
  expect(next.card).toBe('Which store?')
})

test("a ticket's dialogue: w sends to its builder", async () => {
  const mock = createMockClient(),
    pops: Pop[] = []
  state.hosts = mock.hosts()
  const i = (await mock.call('local', 'factory.list', {})).items.find((x) => x.key === 'ENG-167')!,
    q = { project: i.project, key: i.key }
  const pop = talkPop(
    { host: 'local', i, talk: await mock.call('local', 'factory.talk', q) },
    { setPop: (p) => void (p && typeof p !== 'function' && pops.push(p)), call: mock.call, again: none },
  ) as Extract<Pop, { k: 'choose' }>
  expect(talkLines(pop.talk!, 94).map((l) => l.map(([x]) => x).join(''))).toContainEqual(
    expect.stringMatching(/Seat 1 · Codex +✕ Failed c2, c3/),
  )
  pop.opts.w!()
  await (pops.at(-1) as Extract<Pop, { k: 'rename' }>).save('Mind the header.')
  expect((await mock.call('local', 'factory.talk', q)).at(-1)).toMatchObject({ kind: 'said', text: 'Mind the header.' })
})
