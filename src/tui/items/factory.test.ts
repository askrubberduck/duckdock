import { expect, test } from 'bun:test'

import { decision, factoryItem, type LineItem, lineProject, unsureClass } from '../../client/lane-fixture.ts'
import { shownNeed } from '../../client/lane.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../ids.ts'
import { because, type FactoryDecision, type FactoryItem, type Result } from '../../protocol.ts'
import {
  cardOf,
  factoryItems,
  factoryLayout,
  paint,
  screenOf,
  type FactoryActions,
  type FactoryModel,
} from './factory.ts'
import { laneAnswer } from './lane-answer.ts'
import type { Cell, Pop } from './pop.ts'

// /factory's screen (design-factory-floor §6) built from a host's list: the board line, the YOU strip, the Floor and
// the Board, the card's acts. The screen in the TUI itself: app-factory.test.tsx.
const p1 = asProjectId('p1')
const list = (items: FactoryItem[], o: Partial<Result<'factory.list'>> = {}): Result<'factory.list'> => ({
  items,
  log: [],
  events: [],
  projects: { [p1]: lineProject({ config: {} }) },
  host: { wip: 3, next: 'empty' },
  decisions: [],
  lessons: [],
  providers: [],
  ...o,
})
const none = () => {}
function acts(pops: Pop[], calls: unknown[][]): FactoryActions {
  return {
    setPop: (p) => void ((p = typeof p === 'function' ? p(pops.at(-1) ?? null) : p) && pops.push(p)),
    call: (...a) => (
      calls.push(a),
      Promise.resolve(a[1] === 'workspace.list' ? [] : a[1] === 'factory.list' ? list([]) : { id: 'w1' }) as never
    ),
    run: (p) => p.catch(none),
    tabTo: none,
    changesOf: none,
    connectedHosts: () => ['box'],
    sessionsOf: () => [],
    findProject: () => undefined,
    showTicket: async () => {},
    viewsOf: () => [],
    openView: none,
    viewsPop: none,
    rebuildView: none,
  }
}
const txt = (l: Cell[]) => l.map((x) => (x === 'spin' ? '⠋' : x[0])).join('')
const screen = (fac: Record<string, Result<'factory.list'>>, cols = 160, fv?: 'floor' | 'board', sel?: string) => {
  const l = factoryLayout({ fac, cols, lines: 48, now: 0, fv, sel }, acts([], []))
  return { ...l, text: l.rows.map((r) => txt(paint(r, sel))) }
}
const asking = (q: string): Partial<LineItem> => ({
  asking: { to: 'human', question: q, ts: 0 },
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

// The board's YOU counts what the badge and serve's push count (lane.ts needsYou): a lost admission, a lesson and a chat
// awaiting an approval too. The strip has an entry for each, folded to its first and +N.
test("the board's YOU: Needs you whole, an entry each", async () => {
  const lesson = { id: 1, project: p1, text: 'pin it', source: { key: 'DD-7' } }
  const fac = {
    box: list([factoryItem(p1, 'DD-1', 'hold', 0)], {
      projects: { [p1]: lineProject({ config: {}, admission: { lost: true, model: 'm' } as never }) },
      lessons: [lesson] as never,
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
  expect([o.yous.length, o.others.length, o.counts.needs]).toEqual([1, 3, 4])
  expect(o.cells.find((c) => c.id === 'you')?.text).toBe('YOU 4')
  const m = { fac, cols: 160, lines: 48, now: 0 }
  const strip = (x: FactoryModel) =>
    factoryLayout(x, a)
      .rows.slice(1, 6)
      .map((r) => txt(paint(r)).trim().replace(/ +/g, ' '))
  const all = [
    expect.stringMatching(/^YOU DD-1 · resolve/),
    expect.stringMatching(/^YOU p1 · admission the weekly run/),
    'YOU p1 · approval fix it',
    expect.stringMatching(/^YOU L1 · lesson lesson proposed from DD-7/),
  ]
  expect(strip(m).slice(0, 4)).toEqual([...all.slice(0, 3), t('factory.floor.more', { n: 1 })])
  expect(strip({ ...m, all: true })).toEqual([...all, t('factory.you.less')])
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
  await opts()['e']!()
  await rows[1]!.run!()
  expect(tabs).toEqual(['box/c1'])
  await rows[2]!.run!()
  await opts()['y']!()
  const r = pops.at(-1) as Extract<Pop, { k: 'rename' }>
  expect(r.q).toBe('pin it')
  await r.save('pin the version')
  expect(calls.filter(([, k]) => k !== 'factory.list')).toEqual([
    ['box', 'factory.watch_eval', { project: p1 }],
    ['box', 'factory.lesson', { project: p1, id: 1, verdict: 'approve', text: 'pin the version' }],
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
  const next = { to: 'human', question: 'drop it?', ts: 9 }
  fac.box = list([factoryItem(p1, 'DD-1', 'build', 0, { asking: next })])
  if (r.k === 'rename') await r.save('keep them')
  expect(calls[0]).toEqual([
    'box',
    'factory.act',
    { project: p1, key: 'DD-1', wait: '0', act: { do: 'answer', text: 'keep them' } },
  ])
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
test("the card's gate: go, kill; the product's ruling confirmed", async () => {
  const d = {
    id: 7,
    project: p1,
    key: 'DD-1',
    run: 1,
    pending: true,
    outcome: 'confirm',
    matter: 'fix it',
    reason: 'small',
  }
  const { c, calls } = card(factoryItem(p1, 'DD-1', 'proposed', 0), { decisions: [d as FactoryDecision] })
  await pick(c, 'g')
  await pick(c, 'y')
  expect(calls).toEqual([
    ['box', 'factory.act', { project: p1, key: 'DD-1', wait: expect.any(String), act: { do: 'go' } }],
    ['box', 'factory.confirm', { project: p1, decision: 7, ok: true }],
  ])
  expect(Object.keys(c.opts)).toContain('k')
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
test("the card's merge accept (M5, M6) and the release's sign-off (R5)", async () => {
  const m = card(
    factoryItem(p1, 'DD-1', 'pr', 0, { sha: 'abc1234', merges: true, mergeWhy: because('M6', { sha: 'abc1234' }) }),
  )
  await pick(m.c, 'a')
  expect(m.calls[0]).toEqual(['box', 'factory.act', { project: p1, key: 'DD-1', wait: 'abc1234', act: { do: 'sign' } }])
  const r = card(factoryItem(p1, 'DD-1', 'window', 0, { releaseWhy: because('R5', { sha: 'def5678' }) }), {
    projects: {
      [p1]: lineProject({ config: {}, signoff: 'def5678', releases: { next: 'v1.3.0', sha: 'def5678', tags: [] } }),
    },
  })
  expect(txt(r.c.fmt!)).toBe('RELEASE  WAIT sign-off  R5 v1.3.0')
  await pick(r.c, 'l')
  expect(r.calls[0]).toEqual(['box', 'factory.release_signoff', { project: p1, sha: 'def5678' }])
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
test("^a: the gate's, a decision's and a merge's answers, on /factory's keys", async () => {
  const d = {
    id: 7,
    project: p1,
    key: 'DD-1',
    run: 1,
    pending: true,
    outcome: 'confirm',
    by: 'product:pm',
    matter: 'fix it',
    reason: 'small',
  }
  const ask = (i: FactoryItem) => {
    const pops: Pop[] = [],
      calls: unknown[][] = [],
      a = acts(pops, calls)
    const lane = { item: i, pin: { need: shownNeed(i) }, ruling: { ...d, subject: shownNeed(i)?.kind } } as never
    laneAnswer(
      { cur: { host: { name: 'box' } } as never, lane, mainW: 80, now: 0 },
      { ...a, focusOn: () => {}, laneBump: () => {} },
    )
    return { c: pops[0] as Extract<Pop, { k: 'choose' }>, calls }
  }
  const rows: [FactoryItem, string[], string, unknown][] = [
    [factoryItem(p1, 'DD-1', 'proposed', 0), ['g', 'k', 'd', 'c', 'r'], 'g', { do: 'go' }],
    [
      factoryItem(p1, 'DD-1', 'build', 0, { decision: d as FactoryDecision }),
      ['y', 'n'],
      'n',
      { decision: 7, ok: false },
    ],
    [
      factoryItem(p1, 'DD-1', 'pr', 0, { sha: 'abc', merges: true, mergeWhy: because('M6', { sha: 'abc' }) }),
      ['a'],
      'a',
      { do: 'sign' },
    ],
    // what a product suggests to a question or a dispute: confirmed there, beside the form's own answer
    [
      factoryItem(p1, 'DD-1', 'build', 0, { ...asking('keep it?'), decision: d as FactoryDecision }),
      ['a', 'y', 'n'],
      'y',
      { decision: 7, ok: true },
    ],
    [
      factoryItem(p1, 'DD-1', 'build', 0, {
        dispute: { criterion: 'c2', text: 'fast', why: '', evidence: '', ts: 0 },
        decision: d as FactoryDecision,
      }),
      ['k', 'd', 'y', 'n', 's'],
      'y',
      { decision: 7, ok: true },
    ],
  ]
  for (const [i, keys, k, sent] of rows) {
    const { c, calls } = ask(i)
    expect(Object.keys(c.opts)).toEqual(keys)
    await pick(c, k)
    const p = calls[0]![2] as { act?: unknown }
    expect(p.act ?? p).toMatchObject(sent as object)
  }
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
  const items = factoryItems({ fac: { box: line() }, cols: 160, lines: 48, now: 0 }, acts(pops, []))
  items[0]!.run!()
  expect(pops[0]).toMatchObject({ k: 'choose', title: 'DD-2 · p1 · code' })
  expect(items[0]!.shift).toBeDefined()
  expect(items.find((x) => x.id === 'box/p1/DD-1')!.shift).toBeUndefined()
})

test("the card: a product's decision pending the human's confirm offers y/n off the gate too", async () => {
  const d = {
    id: 8,
    project: p1,
    key: 'DD-1',
    run: 1,
    pending: true,
    outcome: 'confirm',
    matter: 'requeue',
    reason: 'r',
  }
  const { c, calls } = card(factoryItem(p1, 'DD-1', 'queued', 0, { decision: d as FactoryDecision }), {
    decisions: [d as FactoryDecision],
  })
  expect(txt(c.fmt!)).toContain('YOU  confirm')
  await pick(c, 'n')
  expect(calls[0]).toEqual(['box', 'factory.confirm', { project: p1, decision: 8, ok: false }])
})
test('the card: seen and settle on keys of their own', async () => {
  const seen = card(factoryItem(p1, 'DD-1', 'accepted', 0, { report: true, acceptedBy: 'role:architect' }))
  await pick(seen.c, 's')
  expect(seen.calls[0]).toEqual([
    'box',
    'factory.act',
    { project: p1, key: 'DD-1', wait: expect.any(String), act: { do: 'seen' } },
  ])
  const settle = card(factoryItem(p1, 'DD-2', 'escaped', 0, { unsettled: true } as Partial<FactoryItem>))
  expect(Object.keys(settle.c.opts)).not.toContain('s')
  await pick(settle.c, 'u')
  expect(settle.calls[0]).toEqual(['box', 'factory.act', { project: p1, key: 'DD-2', act: { do: 'settle' } }])
})
test('the card: a waiting one going to PR offers no requeue, PR or drop', () => {
  const { c } = card(
    factoryItem(p1, 'DD-1', 'hold', 0, {
      why: because('defect', { text: 'no commits' }),
      busy: true,
      workspace: asWorkspaceId('w'),
    }),
  )
  for (const k of ['q', 'p', 'd']) expect(Object.keys(c.opts)).not.toContain(k)
  const w = card(factoryItem(p1, 'DD-1', 'hold', 0, { why: because('defect', { text: 'no commits' }) }))
  expect(Object.keys(w.c.opts)).toEqual(expect.arrayContaining(['q', 'd']))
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

test("DD-165: a proposal decide was unsure of is the human's go, a YOU; one the product decides waits on it", () => {
  const asked = decision({ id: 3, key: 'DD-2', outcome: 'asked' })
  const s = screen({
    box: list([factoryItem(p1, 'DD-1', 'proposed', 0), factoryItem(p1, 'DD-2', 'proposed', 0, { decision: asked })], {
      decisions: [unsureClass(), unsureClass({ id: 2, key: 'DD-2' }), asked],
    }),
  })
  expect(s.text[0]).toBe('LINE RUN · WORK 0/3 · YOU 1 · WAIT 1 · FAIL 0')
  expect(s.text.some((l) => /YOU .*DD-1/.test(l))).toBe(true)
})
