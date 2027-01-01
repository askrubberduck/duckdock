import { expect, test } from 'bun:test'

import { factoryItem, type LineItem, lineProject } from '../../client/factory/lane-fixture.ts'
import { shownNeed } from '../../client/factory/lane.ts'
import { createMockClient } from '../../client/mock.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { because, type FactoryItem, HostError, type Result } from '../../protocol.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import {
  cardOf,
  factoryItems,
  factoryLayout,
  paint,
  screenOf,
  type FactoryActions,
  type FactoryModel,
  type FactoryView,
} from './factory.ts'
import { laneAnswer } from './lane-answer.ts'
import type { Cell, Pop } from './pop.ts'
import { talkLines, talkPop } from './talk.ts'

// /factory's screen (design-factory-floor §6) built from a host's list: the board line, the YOU strip, the Floor and
// the Board, the card's acts. The screen in the TUI itself: app-factory.test.tsx.
const p1 = asProjectId('p1')
const list = (items: FactoryItem[], o: Partial<Result<'factory.list'>> = {}): Result<'factory.list'> => ({
  items,
  log: [],
  events: [],
  projects: { [p1]: lineProject({ config: {} }) },
  host: { wip: 3, next: 'empty' },
  causes: [],
  offers: [],
  did: [],
  providers: [],
  ...o,
})
const none = () => {}
function acts(pops: Pop[], calls: unknown[][]): FactoryActions {
  return {
    setPop: (p) => void ((p = typeof p === 'function' ? p(pops.at(-1) ?? null) : p) && pops.push(p)),
    call: (...a) => (
      calls.push(a),
      Promise.resolve(
        a[1] === 'workspace.list' ? [] : a[1] === 'factory.list' ? list([]) : { id: 'w1', items: [], skipped: [] },
      ) as never
    ),
    run: (p) => p.catch(none),
    tabTo: none,
    changesOf: none,
    connectedHosts: () => ['box'],
    sessionsOf: () => [],
    findProject: () => undefined,
    showTicket: async () => {},
  }
}
const txt = (l: Cell[]) => l.map((x) => (x === 'spin' ? '⠋' : x[0])).join('')
const screen = (fac: Record<string, Result<'factory.list'>>, cols = 160, fv: FactoryView = 'floor', sel?: string) => {
  const l = factoryLayout({ fac, cols, lines: 48, now: 0, fv, sel }, acts([], []))
  return { ...l, text: l.rows.map((r) => txt(paint(r, sel))) }
}
const asking = (q: string): Partial<LineItem> => ({
  asking: { question: q, ts: 0 },
})

const line = () =>
  list([
    factoryItem(p1, 'DD-1', 'build', 0, { agent: 'claude', updatedAt: 0 }),
    ...[2, 3, 4, 5, 6].map((n) => factoryItem(p1, `DD-${n}`, 'queued', n)),
    factoryItem(p1, 'DD-9', 'kept', 0, { release: 'v1.2.0' }),
    factoryItem(p1, 'DD-8', 'closed', 0),
  ])

test('the Board: the phase columns, j/k down a column then the next', () => {
  const s = screen({ box: line() }, 160, 'board')
  expect(s.text.find((l) => l.startsWith('BACKLOG'))).toMatch(
    /^BACKLOG 0 +GATE 0 +QUEUE 5 +WORK 1 +REVIEW 0 +MERGE 0 +HELD 0 +END 2/,
  )
  expect(s.order.map((c) => c.x?.i.key)).toEqual(['DD-2', 'DD-3', 'DD-4', 'DD-5', 'DD-6', 'DD-1', 'DD-9', 'DD-8'])
  expect(s.text.join('\n')).toMatch(/FAIL reverted|FAIL PR closed/)
})

// The board's YOU counts what the badge and serve's push count (client/factory/lane.ts needsYou): a repeated cause and a chat
// awaiting an approval too. The strip has an entry for each, folded to its first and +N.
test("the board's YOU: Needs you whole, an entry each", async () => {
  const trail = { before: ['cause', 'pass'], after: null }
  const cause = {
    id: 1,
    project: p1,
    name: 'Loose versions',
    question: 'Pin it?',
    form: 'check',
    change: 'It is pinned.',
    fails: [],
    task: 'Pin it',
    updatedAt: 5,
  }
  const fac = {
    box: list([factoryItem(p1, 'DD-1', 'hold', 0)], {
      projects: { [p1]: lineProject({ config: {} }) },
      causes: [
        { ...cause, trail },
        { ...cause, trail, id: 2, question: 'Test it?', task: 'Test it' },
      ] as never,
    }),
  }
  const pops: Pop[] = [],
    calls: unknown[][] = [],
    tabs: unknown[] = []
  const a = {
    ...acts(pops, calls),
    tabTo: (k: unknown) => tabs.push(k),
    sessionsOf: () => [
      { id: asSessionId('c1'), status: 'needs-approval', title: 'fix it', workspace: { projectId: p1 } as never },
    ],
  } satisfies FactoryActions
  const o = screenOf(fac, a, 0)
  expect([o.yous.length, o.others.length]).toEqual([1, 3])
  expect(o.cells.find((c) => c.id === 'you')?.text).toBe('YOU 4')
  const m = { fac, fv: 'floor', cols: 160, lines: 48, now: 0 } satisfies FactoryModel
  const strip = (x: FactoryModel) =>
    factoryLayout(x, a)
      .rows.slice(1, 6)
      .map((r) => txt(paint(r)).trim().replace(/ +/g, ' '))
  const all = [
    expect.stringMatching(/^YOU DD-1 · resolve/),
    'YOU p1 · approval fix it',
    'YOU Loose versions · cause Pin it?',
    'YOU Loose versions · cause Test it?',
  ]
  expect(strip(m).slice(0, 4)).toEqual([...all.slice(0, 3), t('factory.floor.more', { n: 1 })])
  expect(strip({ ...m, all: true })).toEqual([...all, t('factory.you.less')])
  // the foreman's page: each entry in place of the strip
  const feed = factoryLayout({ ...m, boss: true }, a)
  expect(feed.order.map((c) => c.id)).toEqual([
    ...factoryLayout({ ...m, all: true }, a)
      .order.slice(0, 4)
      .map((c) => c.id),
    'talk',
  ])
  expect(feed.rows.map((r) => txt(paint(r))).join('\n')).toContain(t('factory.feed.waits', { n: 4 }))
  // settings that do not read, on no line yet: still an entry
  const unread = { box: list([], { projects: { [p1]: lineProject({ settingsError: 'line 2' }) } }) }
  expect(factoryLayout({ ...m, fac: unread, boss: true }, acts([], [])).order.map((c) => c.other?.what)).toEqual([
    'settings',
  ])
  // the foreman's own proposal: 1 says yes
  const offer = { id: 7, project: p1, kind: 'first', key: 'DD-3', title: 'Log in', waits: 2, place: 4 }
  const offered = { box: list([], { offers: [{ ...offer, quotes: [], usd: 0, ts: 1, updatedAt: 9 }] as never }) }
  const cards: Pop[] = [],
    said: unknown[][] = []
  factoryItems({ ...m, fac: offered, boss: true }, acts(cards, said)).at(-2)!.run!()
  const card = cards.at(-1)
  if (card?.k !== 'choose') throw new Error(`the proposal, not ${card?.k}`)
  card.opts['1']!()
  expect(said).toContainEqual(['box', 'factory.offer', { project: p1, id: 7, at: 9, do: 'take' }])
  // what it did without the human: u takes it back, an answer's with the right one
  const act = { project: p1, key: 'DD-3', title: 'Log in', ts: 1, words: 'CSV', result: null }
  const did = [
    { ...act, id: 1, kind: 'question', act: 'answer', undo: 'answer' },
    { ...act, id: 2, kind: 'twin', act: 'defer', of: 'Sign in', undo: 'return' },
  ]
  const undone: unknown[][] = []
  for (const [n, text] of ['PDF', undefined].entries()) {
    const shown: Pop[] = []
    const rows = factoryItems({ ...m, fac: { box: list([], { did: did as never }) }, boss: true }, acts(shown, undone))
    rows.find((r) => r.id === `did/box/${n + 1}`)!.run!()
    ;(shown.at(-1) as Extract<Pop, { k: 'choose' }>).opts.u!()
    if (text) await (shown.at(-1) as Extract<Pop, { k: 'rename' }>).save(` ${text} `)
    expect(undone).toContainEqual(['box', 'factory.foreman_undo', { project: p1, id: n + 1, ...(text && { text }) }])
  }
  // under them the talk about the line: an answer's step by its number, w asks
  const line = { id: 4, ts: Date.now(), ask: 'what waits?', say: 'Two tasks.', state: 'ready', did: null, order: null },
    first = { do: 'first', key: 'DD-3', title: 'Log in' },
    talks: Pop[] = [],
    told: unknown[][] = [],
    talker = acts(talks, told),
    reply = { lines: [{ ...line, acts: [{ ...first, project: p1 }] }], off: false, spent: false, maxUsd: 5 }
  const call = ((...x: unknown[]) => (
    told.push(x),
    Promise.resolve(x[1] === 'factory.chat' ? reply : x[1] === 'factory.list' ? list([]) : {})
  )) as never
  const hosts = state.hosts
  state.hosts = [{ name: 'box', connected: true, sessions: [], projects: [{ id: p1, name: 'demo' }] }] as never
  await factoryItems({ ...m, fac: offered, boss: true }, { ...talker, call }).at(-1)!.run!()
  const talk = talks.at(-1)
  if (talk?.k !== 'choose') throw new Error(`the talk, not ${talk?.k}`)
  expect(talk.doc).toContain('Two tasks.')
  talk.opts['1']!()
  expect(told).toContainEqual(['box', 'factory.chat_do', { project: p1, id: 4, do: 'first', key: 'DD-3' }])
  talk.opts.w!()
  await (talks.at(-1) as Extract<Pop, { k: 'rename' }>).save(' and now? ')
  expect(told).toContainEqual(['box', 'factory.chat_ask', { text: 'and now?' }])
  // DD-259: refused as stale, a step names its task, by its key without a title; the order names the foreman
  const errs: string[] = [],
    order = { text: 'no releases', state: 'open' }
  reply.lines = [
    { ...line, order, acts: [first, { ...first, key: 'DD-4', title: '' }].map((x) => ({ ...x, project: p1 })) },
  ] as never
  const stale = ((...x: unknown[]) =>
    x[1] === 'factory.chat_do' ? Promise.reject(new HostError('stale', 'it moved')) : (call as any)(...x)) as never
  const run = (p: Promise<unknown>) => p.catch((e: Error) => void errs.push(e.message))
  await factoryItems({ ...m, fac: offered, boss: true }, { ...talker, call: stale, run }).at(-1)!.run!()
  const steps = (talks.at(-1) as Extract<Pop, { k: 'choose' }>).opts
  for (const n of ['1', '2', '3', '4']) await steps[n]!()
  expect(errs).toEqual(['Log in', 'DD-4', 'Foreman', 'Foreman'].map((x) => t('factory.stale', { key: x })))
  state.hosts = hosts
  // tickets that hold the queue off the line: an entry of the page, l queues them
  const why = because('blockers', { keys: 'DD-20 (Backlog)', off: 'DD-20' })
  const stuck = {
    box: list([factoryItem(p1, 'DD-9', 'queued', 1, { blocked: true, blockedBy: ['DD-20'], why })], {
      projects: { [p1]: lineProject({ config: {} }) },
    }),
  }
  const asked: Pop[] = [],
    sent: unknown[][] = []
  factoryItems({ ...m, fac: stuck, boss: true }, acts(asked, sent)).at(-2)!.run!()
  const put = asked.at(-1)
  if (put?.k !== 'choose') throw new Error(`the tickets to queue, not ${put?.k}`)
  put.opts.l!()
  expect(sent).toContainEqual(['box', 'factory.enqueue', { project: p1, key: 'DD-20' }])
  // a low screen: a window of it, the selected entry in view, each still one of j/k's
  const low = factoryLayout({ ...m, lines: 12, all: true, sel: 'you/more' }, a)
  expect(low.rows.map((r) => txt(paint(r))).join()).toContain(t('factory.you.less'))
  expect(low.order.filter((c) => c.id.startsWith('you/'))).toHaveLength(5)
  // enter on +N unfolds it
  pops.push({ k: 'menu', kind: 'factory', q: '', idx: 3 } as Pop)
  await factoryItems(m, a)[3]!.run!()
  expect(pops.at(-1)).toMatchObject({ kind: 'factory', unfold: true })
  const rows = factoryItems({ ...m, all: true }, a).slice(1)
  const opts = () => (pops.at(-1) as Extract<Pop, { k: 'choose' }>).opts
  await rows[0]!.run!()
  expect(tabs).toEqual(['box/c1'])
  await rows[1]!.run!()
  await opts()['a']!()
  await (pops.at(-1) as Extract<Pop, { k: 'rename' }>).save('pin the version')
  await rows[1]!.run!()
  await opts()['y']!()
  expect(calls.filter(([, k]) => k !== 'factory.list')).toEqual([
    ['box', 'factory.cause', { project: p1, id: 1, at: 5, do: 'ask', text: 'pin the version' }],
    ['box', 'factory.cause', { project: p1, id: 1, at: 5, do: 'make' }],
  ])
})

// The card's acts, one per kind of what the human owes.
function card(i: FactoryItem, o: Partial<Result<'factory.list'>> = {}) {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const a = acts(pops, calls)
  const fac = { box: list([i], o) }
  const x = screenOf(fac, a, 0).toks[0]!
  return { c: cardOf(x, a, 0), pops, calls, a, fac }
}
const pick = async (c: Extract<Pop, { k: 'choose' }>, k: string) => {
  expect(Object.keys(c.opts)).toContain(k)
  await c.opts[k]!()
}
test("the card's answer: a typed one, to the question that the card shows, not one asked meanwhile", async () => {
  const { c, pops, calls, fac } = card(factoryItem(p1, 'DD-1', 'build', 0, asking('keep it?')))
  await pick(c, 'a')
  const r = pops.at(-1)!
  expect(r.k).toBe('rename')
  const next = { question: 'drop it?', ts: 9 }
  fac.box = list([factoryItem(p1, 'DD-1', 'build', 0, { asking: next })])
  if (r.k === 'rename') await r.save('keep them')
  expect(calls[0]).toEqual([
    'box',
    'factory.act',
    { project: p1, key: 'DD-1', wait: '0', act: { do: 'answer', text: 'keep them' } },
  ])
})
test("the foreman's answers on 1 and 2: a dispute's; none on a builder's question, whose own options have the numbers", async () => {
  const advice = (act: 'answer' | 'dropCriterion', other: 'answer' | 'keep') => ({
    id: 1,
    wait: '0',
    state: 'ready' as const,
    act,
    reason: 'r',
    note: 'JSON',
    quotes: [],
    say: { question: 'Which?', label: 'first', other: { act: other, label: 'second', note: 'CSV' } },
  })
  const dispute = { criterion: 'c2', text: 'fast', why: 'another ticket', evidence: '', ts: 0 }
  const d = card(factoryItem(p1, 'DD-1', 'build', 0, { dispute, advice: advice('dropCriterion', 'keep') }))
  expect(d.c.doc).toContain('1 first')
  await pick(d.c, '1')
  await pick(d.c, '2')
  expect(d.calls.map((x) => (x[2] as { act: unknown }).act)).toEqual([{ do: 'dropCriterion' }, { do: 'keep' }])
  const q = card(factoryItem(p1, 'DD-1', 'build', 0, { ...asking('Which?'), advice: advice('answer', 'answer') }))
  expect(q.c.doc).toContain('– first')
  expect(Object.keys(q.c.opts).filter((k) => /\d/.test(k))).toEqual([])
})
test("the card's document: accept or reject", async () => {
  const { c, calls } = card(factoryItem(p1, 'DD-1', 'accept', 0, { kind: 'research', result: '# doc' }))
  expect(c.doc).toBe('# doc')
  await pick(c, 'r')
  expect(calls[0]).toEqual([
    'box',
    'factory.act',
    { project: p1, key: 'DD-1', wait: expect.any(String), act: { do: 'choose', outcome: 'reject' } },
  ])
})
test("the card's gate: the app's verdict keys k d c r, c's note asked; its class on C (M18)", async () => {
  const { c, calls, pops } = card(factoryItem(p1, 'DD-1', 'proposed', 0))
  expect(Object.keys(c.opts)).toEqual(expect.arrayContaining(['g', 'k', 'd', 'c', 'r', 'C']))
  await pick(c, 'd')
  await pick(c, 'c')
  const r = pops.at(-1)!
  if (r.k === 'rename') await r.save('which page?')
  expect(calls.slice(0, 2)).toEqual([
    ['box', 'factory.act', { project: p1, key: 'DD-1', wait: expect.any(String), act: { do: 'defer' } }],
    [
      'box',
      'factory.act',
      { project: p1, key: 'DD-1', wait: expect.any(String), act: { do: 'clarify', note: 'which page?' } },
    ],
  ])
  // deferred: only kill and research; a write batch never runs: no research
  expect(Object.keys(card(factoryItem(p1, 'DD-1', 'deferred', 0)).c.opts)).not.toContain('d')
  const w: FactoryItem['writes'] = [{ op: 'comment', args: { key: 'DD-9', text: 'x' }, why: 'y' }]
  expect(Object.keys(card(factoryItem(p1, 'FP-1', 'proposed', 0, { writes: w })).c.opts)).toEqual(
    expect.not.arrayContaining(['r']),
  )
  // kill, drop and stop ask first: no call goes out on the key alone
  for (const [st, k, ask] of [
    ['proposed', 'k', 'factory.killAsk'],
    ['hold', 'd', 'factory.dropAsk'],
    ['build', 'x', 'factory.stopAsk'],
  ] as const) {
    const x = card(factoryItem(p1, 'DD-1', st, 0))
    await pick(x.c, k)
    expect(x.pops.at(-1)).toMatchObject({ k: 'choose', text: t(ask, { key: 'DD-1' }) })
    expect(x.calls).toEqual([])
  }
})
test("the card's D: its workspace's changes, by workspace, only while its host lists it unarchived (M17)", () => {
  const ws = asWorkspaceId('w9'),
    was = state.hosts
  const i = factoryItem(p1, 'DD-1', 'build', 0, { workspace: ws })
  state.hosts = [{ name: 'box', sessions: [], workspaces: [{ id: ws }] }] as never
  const opened: unknown[] = []
  const x = card(i)
  x.a.changesOf = (...y) => void opened.push(y)
  void x.c.opts.D!()
  expect(opened).toEqual([['box', ws]])
  state.hosts = [{ name: 'box', sessions: [], workspaces: [{ id: ws, archivedAt: 1 }] }] as never
  expect(Object.keys(card(i).c.opts)).not.toContain('D')
  state.hosts = was
  expect(Object.keys(card(i).c.opts)).not.toContain('D')
})
test("the card's merge accept (M5, M6)", async () => {
  const m = card(
    factoryItem(p1, 'DD-1', 'pr', 0, { sha: 'abc1234', merges: true, mergeWhy: because('M6', { sha: 'abc1234' }) }),
  )
  await pick(m.c, 'a')
  expect(m.calls[0]).toEqual(['box', 'factory.act', { project: p1, key: 'DD-1', wait: 'abc1234', act: { do: 'sign' } }])
})
test("the strip's release: one entry a project, whatever its tickets; l signs it off", async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const box = list(
    [1, 2].map((n) => factoryItem(p1, `DD-${n}`, 'window', 0, { releaseWhy: because('R5', { sha: 'def5678' }) })),
    {
      projects: {
        [p1]: lineProject({ config: {}, signoff: 'def5678', releases: { next: 'v1.3.0', sha: 'def5678', tags: [] } }),
      },
    },
  )
  expect(screen({ box }).text.filter((l) => l.includes('YOU '))).toEqual([
    expect.stringContaining('YOU 1'),
    expect.stringContaining('YOU v1.3.0 · sign off'),
  ])
  const row = factoryItems({ fac: { box }, cols: 160, lines: 48, now: 0 }, acts(pops, calls))[0]!
  row.run!()
  await pick(pops[0] as Extract<Pop, { k: 'choose' }>, 'l')
  expect(calls[0]).toEqual(['box', 'factory.release_signoff', { project: p1, sha: 'def5678' }])
})
test("^a: the gate's and a merge's answers, on /factory's keys", async () => {
  const ask = (i: FactoryItem) => {
    const pops: Pop[] = [],
      calls: unknown[][] = [],
      a = acts(pops, calls)
    const lane = { item: i, pin: { need: shownNeed(i) } } as never
    laneAnswer(
      { cur: { host: { name: 'box' } } as never, lane, mainW: 80, now: 0 },
      { ...a, focusOn: () => {}, laneBump: () => {} },
    )
    return { c: pops[0] as Extract<Pop, { k: 'choose' }>, calls }
  }
  const rows: [FactoryItem, string[], string, unknown][] = [
    [factoryItem(p1, 'DD-1', 'proposed', 0), ['g', 'k', 'd', 'c', 'r'], 'g', { do: 'go' }],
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
  // the foreman's advice comes while the choice is open: its act goes first, and its draft with it
  const { c } = ask(rows[0]![0]),
    wait = shownNeed(rows[0]![0])!.id,
    advice = { id: 1, wait, state: 'ready', act: 'clarify', reason: 'no store', note: 'Which store?', quotes: [] }
  const items = [factoryItem(p1, 'DD-1', 'proposed', 0, { advice: advice as never })]
  const next = (await c.relist!([{ h: 'box', r: { items } as never }])) as typeof c
  expect(Object.keys(next.opts)).toEqual(['c', 'g', 'k', 'd', 'r', 'w'])
  expect(next.note).toBeTruthy()
})
test("the card's refine: a ticket held for its text gets a chat that fixes it, in the project's folder", async () => {
  const { c, calls } = card(factoryItem(p1, 'DD-132', 'hold', 0, { why: because('unfit', { text: 'no criteria' }) }))
  await pick(c, 'f')
  expect(calls.map((x) => x[1])).toEqual(['workspace.list', 'workspace.create', 'session.create'])
  expect(calls[1]![2]).toEqual({ project: p1, mode: 'folder' })
  const s = calls[2]![2] as { workspace: string; prompt: string }
  expect(s.workspace).toBe('w1')
  expect(s.prompt).toContain('DD-132: ticket not ready: no criteria')
  expect(Object.keys(card(factoryItem(p1, 'DD-1', 'hold', 0)).c.opts)).not.toContain('f')
})
test("the card's dispute: keep or drop the criterion", async () => {
  const { c, calls } = card(
    factoryItem(p1, 'DD-1', 'build', 0, {
      dispute: { criterion: 'c2', text: 'fast', why: 'another ticket', evidence: '', ts: 0 },
    }),
  )
  expect(c.dispute?.criterion).toBe('c2')
  await pick(c, 'k')
  await pick(c, 'd')
  expect(calls).toEqual([
    ['box', 'factory.act', { project: p1, key: 'DD-1', wait: expect.any(String), act: { do: 'keep' } }],
    ['box', 'factory.act', { project: p1, key: 'DD-1', wait: expect.any(String), act: { do: 'dropCriterion' } }],
  ])
})
test("the rows: enter opens a ticket's card, a queued one's shift reranks it", () => {
  const pops: Pop[] = []
  const items = factoryItems({ fac: { box: line() }, fv: 'floor', cols: 160, lines: 48, now: 0 }, acts(pops, []))
  items[0]!.run!()
  expect(pops[0]).toMatchObject({ k: 'choose', title: 'DD-2 · p1 · code' })
  expect(items[0]!.shift).toBeDefined()
  expect(items.find((x) => x.id === 'box/p1/DD-1')!.shift).toBeUndefined()
})

test('the card: settle on a key of its own', async () => {
  const settle = card(factoryItem(p1, 'DD-2', 'escaped', 0, { unsettled: true } as Partial<FactoryItem>))
  await pick(settle.c, 'u')
  expect(settle.calls[0]).toEqual(['box', 'factory.act', { project: p1, key: 'DD-2', act: { do: 'settle' } }])
})
test('the card: r reworks a parked item with its builder chat, the note with it', async () => {
  const failed = {
    why: because('reviewFailed', { ids: 'c2' }),
    session: asSessionId('s1'),
    verdict: {
      run: 1,
      round: 1,
      sha: 'abc1234',
      pass: false,
      notes: '',
      ts: 0,
      criteria: [{ id: 'c2', text: 'a test covers it', pass: false, evidence: 'none' }],
    },
  }
  const { c, pops, calls } = card(factoryItem(p1, 'DD-1', 'hold', 0, failed))
  await pick(c, 'r')
  const r = pops.at(-1)!
  expect(r.k).toBe('rename')
  if (r.k === 'rename') await r.save('mind the edge')
  expect(calls[0]).toEqual([
    'box',
    'factory.act',
    { project: p1, key: 'DD-1', wait: expect.any(String), act: { do: 'rework', note: 'mind the edge' } },
  ])
  expect(Object.keys(card(factoryItem(p1, 'DD-1', 'hold', 0, { ...failed, session: null })).c.opts)).not.toContain('r')
})
test('the card: h halts its project, or resumes it', async () => {
  const run = card(factoryItem(p1, 'DD-1', 'queued', 0))
  expect(run.c.hint).toContain('h Halt')
  await pick(run.c, 'h')
  expect(run.calls[0]).toEqual(['box', 'factory.halt', { project: p1, on: true }])
  const held = card(factoryItem(p1, 'DD-1', 'queued', 0), {
    projects: { [p1]: lineProject({ config: {}, halted: { by: 'human', at: 0 } }) },
  })
  expect(held.c.hint).toContain('h Resume')
  await pick(held.c, 'h')
  expect(held.calls[0]).toEqual(['box', 'factory.halt', { project: p1, on: false }])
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
