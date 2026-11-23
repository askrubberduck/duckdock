import { expect, test } from 'bun:test'

import { decision, factoryItem, unsureClass } from '../../client/lane-fixture.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../ids.ts'
import { because, type FactoryDecision, type FactoryItem, type Result } from '../../protocol.ts'
import { C } from '../views.tsx'
import { cardOf, factoryItems, factoryLayout, factoryOf, paint, type FactoryActions } from './factory.ts'
import type { Cell, Pop } from './pop.ts'

// /factory's screen (design-factory-floor §6) built from a host's list: the board line, the YOU strip, the Floor and
// the Board, the card's acts. The screen in the TUI itself: app-factory.test.tsx.
const p1 = asProjectId('p1')
const list = (items: FactoryItem[], o: Partial<Result<'factory.list'>> = {}): Result<'factory.list'> => ({
  items,
  log: [],
  events: [],
  halted: {},
  next: 'empty',
  paused: [],
  decisions: [],
  configured: { [p1]: {} },
  admission: {},
  lessons: [],
  providers: [],
  slots: { wip: 3, held: {} },
  week: {},
  mergeQueue: {},
  releases: {},
  ...o,
})
const none = () => {}
function acts(pops: Pop[], calls: unknown[][]): FactoryActions {
  return {
    setFac: none,
    setPop: (p) => void (p && typeof p !== 'function' && pops.push(p)),
    call: (...a) => (calls.push(a), Promise.resolve(a[1] === 'workspace.list' ? [] : { id: 'w1' }) as never),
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
const at = (n: number) => ({ updatedAt: n })
const asking = (q: string): Partial<FactoryItem> => ({
  asking: { to: 'human', question: q, ts: 0 } as FactoryItem['asking'],
})

test('the board line: its cells in order, a zero dim, a provider out only then', () => {
  const fac = {
    box: list(
      [
        factoryItem(p1, 'DD-1', 'working', 0, { agent: 'claude' }),
        factoryItem(p1, 'DD-2', 'escaped', 0),
        factoryItem(p1, 'DD-3', 'working', 0, asking('keep it?')),
      ],
      { providers: [{ key: 'claude:max', agent: 'claude', until: 0, probes: 0 } as never] },
    ),
  }
  const s = screen(fac)
  expect(s.text[0]).toBe('LINE RUN · WORK 2/3 · YOU 1 · WAIT 0 · FAIL 1 · CLAUDE OUT')
  const cells = s.rows[0] as Cell[]
  expect(cells.find((c) => c !== 'spin' && c[0] === 'WAIT 0')).toEqual(['WAIT 0', C.faint, 'b'])
  expect(cells.find((c) => c !== 'spin' && c[0] === 'YOU 1')).toEqual(['YOU 1', C.accentText, 'b'])
  expect(screen({ box: list([]) }).text[0]).toBe('LINE RUN · WORK 0/3 · YOU 0 · WAIT 0 · FAIL 0')
})

test('the YOU strip: its first three, a failure first, then the oldest; +N for the rest', () => {
  const fac = {
    box: list([
      factoryItem(p1, 'DD-1', 'working', 0, { ...asking('one?'), ...at(5) }),
      factoryItem(p1, 'DD-2', 'working', 0, { ...asking('two?'), ...at(1) }),
      factoryItem(p1, 'DD-3', 'waiting-human', 0, { why: because('other', { text: 'no commits' }), ...at(9) }),
      factoryItem(p1, 'DD-4', 'proposed', 0, at(2)),
      factoryItem(p1, 'DD-5', 'delivered', 0, { kind: 'research', ...at(3) }),
    ]),
  }
  const s = screen(fac, 160, 'floor', 'you/box/p1/DD-3')
  expect(s.text.slice(1, 5)).toEqual([
    expect.stringMatching(/^›YOU DD-3 · resolve +no commits$/),
    expect.stringMatching(/^ YOU DD-2 · answer +two\?$/),
    expect.stringMatching(/^ YOU DD-4 · put on line\? +Put “fix it” on the line\?$/),
    '  +2 more',
  ])
  expect(s.order.slice(0, 3).map((c) => c.id)).toEqual(['you/box/p1/DD-3', 'you/box/p1/DD-2', 'you/box/p1/DD-4'])
  // nothing owed: no strip
  expect(screen({ box: list([factoryItem(p1, 'DD-1', 'queued', 0)]) }).text[1]).toBe('')
})

const line = () =>
  list([
    factoryItem(p1, 'DD-1', 'working', 0, { agent: 'claude', updatedAt: 0 }),
    ...[2, 3, 4, 5, 6].map((n) => factoryItem(p1, `DD-${n}`, 'queued', n)),
    factoryItem(p1, 'DD-9', 'kept', 0, { release: 'v1.2.0' }),
    factoryItem(p1, 'DD-8', 'closed', 0),
  ])
test('the Floor: the stations as columns from 140, the queue three and +N; KEPT and FAILED under it', () => {
  const s = screen({ box: line() }, 160)
  const head = s.text.find((l) => l.startsWith('GATE'))!
  expect(head).toMatch(/^GATE 0 +QUEUE 5 +BUILD 1 +CHECK 0 +INSPECT 0 +REVIEW 0 +MERGE 0 +HELD 0 +RELEASE 0/)
  expect(s.text.join('\n')).toMatch(/ DD-2 +DD-1/)
  expect(s.text.join('\n')).toMatch(/#1 in queue +claude 0s/)
  expect(s.text.join('\n')).toContain('+2 more')
  expect(s.text.at(-1)).toBe('KEPT 1 · FAILED 1')
  expect(s.order.map((c) => c.id)).toEqual(['box/p1/DD-2', 'box/p1/DD-3', 'box/p1/DD-4', 'box/p1/DD-1'])
})

test('the Floor under 140 columns: a list by station, a ticket a line KEY COND DETAIL', () => {
  const s = screen({ box: line() }, 100, 'floor', 'box/p1/DD-1')
  const at = s.text.indexOf('QUEUE')
  expect(s.text.slice(at - 1, at + 7)).toEqual([
    'GATE       idle',
    'QUEUE',
    '   DD-2      #1 in queue',
    '   DD-3      #2 in queue',
    '   DD-4      #3 in queue',
    '   +2 more',
    'BUILD',
    '  ›DD-1      claude 0s',
  ])
})

test('the Board: the phase columns, j/k down a column then the next', () => {
  const s = screen({ box: line() }, 160, 'board')
  expect(s.text.find((l) => l.startsWith('BACKLOG'))).toMatch(
    /^BACKLOG 0 +GATE 0 +QUEUE 5 +WORK 1 +REVIEW 0 +MERGE 0 +HELD 0 +END 2/,
  )
  expect(s.order.map((c) => c.x.i.key)).toEqual(['DD-2', 'DD-3', 'DD-4', 'DD-5', 'DD-6', 'DD-1', 'DD-9', 'DD-8'])
  expect(s.text.join('\n')).toMatch(/FAIL reverted|FAIL PR closed/)
})

// The board's YOU counts what the badge and serve's push count (lane.ts needsYou): a lost admission, a lesson and a chat
// awaiting an approval too, though no card shows them.
test("the board's YOU: Needs you whole, the card-less ones too", () => {
  const fac = {
    box: list([factoryItem(p1, 'DD-1', 'waiting-human', 0)], {
      admission: { p1: { lost: true } } as never,
      lessons: [{ id: 1 }] as never,
    }),
  }
  const o = factoryOf(
    fac,
    { ...acts([], []), sessionsOf: () => [{ id: asSessionId('c1'), status: 'needs-approval' }] },
    0,
  )
  expect([o.yous.length, o.needs]).toEqual([1, 4])
  expect(o.cells.find((c) => c.id === 'you')?.text).toBe('YOU 4')
})

// The screen draws the same: its header's YOU is Needs you, a chat awaiting an approval alone is one.
test("the screen's header: YOU counts a chat awaiting an approval", () => {
  const l = factoryLayout(
    { fac: { box: list([]) }, cols: 160, lines: 48, now: 0 },
    { ...acts([], []), sessionsOf: () => [{ id: asSessionId('c1'), status: 'needs-approval' }] },
  )
  expect(txt(paint(l.rows[0]!))).toContain('YOU 1')
})

// The human's decisions O4 and O5 (2026-11-23): a project whose settings do not read, its line under the tabs in the
// error colour, cut to the width, no key; YOU counts it once.
test('a broken settings file: its line under the tabs, red, cut to the width; YOU counts it', () => {
  const fac = { box: list([], { settingsError: { [p1]: 'line 2:\n  duplicate key probe in table' } }) }
  const l = factoryLayout(
    { fac, cols: 60, lines: 48, now: 0 },
    { ...acts([], []), findProject: () => ({ name: 'site' }) as never },
  )
  const text = l.rows.map((r) => txt(paint(r)))
  const at = text.findIndex((x) => x.startsWith('! '))
  expect(text[at - 1]).toContain(`[${t('factory.tab.floor')}]`)
  const full = `! site · ${t('factory.settingsBroken', { error: 'line 2: duplicate key probe in table' })}` // one line: its newline a space
  expect(full).toStartWith(text[at]!.replace(/…$/, ''))
  expect(text[at]!.length).toBeLessThanOrEqual(56)
  expect(full.length).toBeGreaterThan(56)
  expect(l.rows[at]![0]).toEqual([expect.any(String), C.err])
  expect(text[0]).toContain('YOU 1')
})

// The card's acts, one per kind of what the human owes.
function card(i: FactoryItem, o: Partial<Result<'factory.list'>> = {}) {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const a = acts(pops, calls)
  const fac = { box: list([i], o) }
  const x = factoryOf(fac, a, 0).toks[0]!
  return { c: cardOf(x, a, 0), pops, calls, a, fac }
}
const pick = async (c: Extract<Pop, { k: 'choose' }>, k: string) => {
  expect(Object.keys(c.opts)).toContain(k)
  await c.opts[k]!()
}
test('the card: KEY · project · kind, its title, PHASE COND DETAIL, its history', () => {
  const { c } = card(factoryItem(p1, 'DD-1', 'working', 0, { agent: 'claude', ...asking('keep it?') }))
  expect(c.title).toBe('DD-1 · p1 · code')
  expect(c.text).toBe('fix it')
  expect(txt(c.fmt!)).toBe('BUILD    YOU  answer')
  expect(c.story!.map(txt)).toContainEqual(expect.stringMatching(/^History/))
  expect(c.ask?.question).toBe('keep it?')
  expect(c.hint).toContain('a Answer')
  expect(c.hint).toContain('i details ›')
})
test("the card's answer: a typed one to factory.answer", async () => {
  const { c, pops, calls } = card(factoryItem(p1, 'DD-1', 'working', 0, asking('keep it?')))
  await pick(c, 'a')
  const r = pops.at(-1)!
  expect(r.k).toBe('rename')
  if (r.k === 'rename') await r.save('keep them')
  expect(calls[0]).toEqual(['box', 'factory.answer', { project: p1, key: 'DD-1', text: 'keep them' }])
})
test("the card's document: accept or reject", async () => {
  const { c, calls } = card(factoryItem(p1, 'DD-1', 'delivered', 0, { kind: 'research', result: '# doc' }))
  expect(c.doc).toBe('# doc')
  await pick(c, 'r')
  expect(calls[0]).toEqual(['box', 'factory.accept', { project: p1, key: 'DD-1', verdict: 'reject' }])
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
    ['box', 'factory.gate', { project: p1, key: 'DD-1', verdict: 'go' }],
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
    ['box', 'factory.gate', { project: p1, key: 'DD-1', verdict: 'defer' }],
    ['box', 'factory.gate', { project: p1, key: 'DD-1', verdict: 'clarify', note: 'which page?' }],
  ])
  // deferred: only kill and research; a write batch never runs: no research
  expect(Object.keys(card(factoryItem(p1, 'DD-1', 'deferred', 0)).c.opts)).not.toContain('d')
  const w: FactoryItem['writes'] = [{ op: 'comment', args: { key: 'DD-9', text: 'x' }, why: 'y' }]
  expect(Object.keys(card(factoryItem(p1, 'FP-1', 'proposed', 0, { writes: w })).c.opts)).toEqual(
    expect.not.arrayContaining(['r']),
  )
})
test("the card's limits: cost, turns, turns without edits (M17)", () => {
  const { c } = card(factoryItem(p1, 'DD-1', 'working', 0, { turns: 4, costUsd: 1.1, stall: 1 }))
  expect(c.story!.map(txt)).toContain('cost $1.1 of $10 · turns 4 of 30 · without edits 1 of 3')
})
test("the card's D: its workspace's changes, by workspace, only while its host lists it unarchived (M17)", () => {
  const ws = asWorkspaceId('w9'),
    was = state.hosts
  const i = factoryItem(p1, 'DD-1', 'working', 0, { workspace: ws })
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
  const m = card(factoryItem(p1, 'DD-1', 'pr', 0, { sha: 'abc1234', mergeWhy: because('M6', { sha: 'abc1234' }) }), {
    configured: { [p1]: { merge: {} } as never },
  })
  await pick(m.c, 'a')
  expect(m.calls[0]).toEqual(['box', 'factory.accept', { project: p1, key: 'DD-1', verdict: 'accept' }])
  const r = card(factoryItem(p1, 'DD-1', 'merged', 0, { releaseWhy: because('R5', { sha: 'def5678' }) }), {
    signoff: { [p1]: 'def5678' },
    releases: { [p1]: { next: 'v1.3.0', tags: [] } as never },
  })
  expect(txt(r.c.fmt!)).toBe('RELEASE  YOU  sign off v1.3.0')
  await pick(r.c, 'l')
  expect(r.calls[0]).toEqual(['box', 'factory.release_signoff', { project: p1, sha: 'def5678' }])
})
test("the card's refine: a ticket held for its text gets a chat that fixes it, in the project's folder", async () => {
  const { c, calls } = card(
    factoryItem(p1, 'DD-132', 'waiting-human', 0, { why: because('unfit', { text: 'no criteria' }) }),
  )
  await pick(c, 'f')
  expect(calls.map((x) => x[1])).toEqual(['workspace.list', 'workspace.create', 'session.create'])
  expect(calls[1]![2]).toEqual({ project: p1, mode: 'folder' })
  const s = calls[2]![2] as { workspace: string; prompt: string }
  expect(s.workspace).toBe('w1')
  expect(s.prompt).toContain('DD-132: ticket not ready: no criteria')
  expect(Object.keys(card(factoryItem(p1, 'DD-1', 'waiting-human', 0)).c.opts)).not.toContain('f')
})
test("the card's dispute: keep or drop the criterion", async () => {
  const { c, calls } = card(
    factoryItem(p1, 'DD-1', 'working', 0, {
      dispute: { criterion: 'c2', text: 'fast', why: 'another ticket', evidence: '' } as FactoryItem['dispute'],
    }),
  )
  expect(c.dispute?.criterion).toBe('c2')
  await pick(c, 'k')
  await pick(c, 'd')
  expect(calls).toEqual([
    ['box', 'factory.dispute', { project: p1, key: 'DD-1', verdict: 'keep' }],
    ['box', 'factory.dispute', { project: p1, key: 'DD-1', verdict: 'drop' }],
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
  const { c, calls } = card(factoryItem(p1, 'DD-1', 'queued', 0), { decisions: [d as FactoryDecision] })
  expect(txt(c.fmt!)).toContain('YOU  confirm')
  await pick(c, 'n')
  expect(calls[0]).toEqual(['box', 'factory.confirm', { project: p1, decision: 8, ok: false }])
})
test('the card: seen and settle on keys of their own', async () => {
  const seen = card(factoryItem(p1, 'DD-1', 'accepted', 0, { report: true, acceptedBy: 'role:architect' }))
  await pick(seen.c, 's')
  expect(seen.calls[0]).toEqual(['box', 'factory.accept', { project: p1, key: 'DD-1', verdict: 'seen' }])
  const settle = card(factoryItem(p1, 'DD-2', 'escaped', 0, { unsettled: true } as Partial<FactoryItem>))
  expect(Object.keys(settle.c.opts)).not.toContain('s')
  await pick(settle.c, 'u')
  expect(settle.calls[0]).toEqual(['box', 'factory.settle', { project: p1, key: 'DD-2' }])
})
test('the card: a waiting one going to PR offers no requeue, PR or drop', () => {
  const { c } = card(
    factoryItem(p1, 'DD-1', 'waiting-human', 0, {
      reason: 'no commits',
      busy: 'pr',
      workspace: 'w',
    } as Partial<FactoryItem>),
  )
  for (const k of ['q', 'p', 'd']) expect(Object.keys(c.opts)).not.toContain(k)
  const w = card(factoryItem(p1, 'DD-1', 'waiting-human', 0, { reason: 'no commits' }))
  expect(Object.keys(w.c.opts)).toEqual(expect.arrayContaining(['q', 'd']))
})
test('the card: r reworks only a parked review fail with its builder chat, the note to factory.resolve', async () => {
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
  const { c, pops, calls } = card(factoryItem(p1, 'DD-1', 'waiting-human', 0, failed))
  await pick(c, 'r')
  const r = pops.at(-1)!
  expect(r.k).toBe('rename')
  if (r.k === 'rename') await r.save('mind the edge')
  expect(calls[0]).toEqual([
    'box',
    'factory.resolve',
    { project: p1, key: 'DD-1', to: 'rework', note: 'mind the edge' },
  ])
  for (const o of [{ session: null }, { why: because('other', { text: 'x' }) }])
    expect(Object.keys(card(factoryItem(p1, 'DD-1', 'waiting-human', 0, { ...failed, ...o })).c.opts)).not.toContain(
      'r',
    )
})
test('the card: h halts its project, or resumes it', async () => {
  const run = card(factoryItem(p1, 'DD-1', 'queued', 0))
  expect(run.c.hint).toContain('h Halt')
  await pick(run.c, 'h')
  expect(run.calls[0]).toEqual(['box', 'factory.halt', { project: p1, on: true }])
  const held = card(factoryItem(p1, 'DD-1', 'queued', 0), { halted: { [p1]: { by: 'human', ts: 0 } as never } })
  expect(held.c.hint).toContain('h Resume')
  await pick(held.c, 'h')
  expect(held.calls[0]).toEqual(['box', 'factory.halt', { project: p1, on: false }])
})

test("DD-165: a proposal decide was unsure of is the human's go, a YOU; one the product decides waits on it", () => {
  const s = screen({
    box: list([factoryItem(p1, 'DD-1', 'proposed', 0), factoryItem(p1, 'DD-2', 'proposed', 0)], {
      decisions: [
        unsureClass(),
        unsureClass({ id: 2, key: 'DD-2' }),
        decision({ id: 3, key: 'DD-2', outcome: 'asked' }),
      ],
    }),
  })
  expect(s.text[0]).toBe('LINE RUN · WORK 0/3 · YOU 1 · WAIT 1 · FAIL 0')
  expect(s.text.some((l) => /YOU .*DD-1/.test(l))).toBe(true)
})
