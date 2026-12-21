import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import {
  because,
  landed,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLog,
  type FactoryLogCode,
  type Place,
  type FactoryWhy,
} from '../protocol.ts'
import {
  decision,
  factoryItem,
  fmtText,
  item as pageItem,
  type LineItem,
  log,
  tk,
  unsureClass,
  view,
  stand,
} from './lane-fixture.ts'
import {
  actsFor,
  type CardAct,
  backlogOf,
  blockersOf,
  critsOf,
  elsewhere,
  factoryCounts,
  needsYou,
  factsOf,
  MERGE_FACTS,
  openBlockers,
  isCurrent,
  itemOf,
  pathOf,
  railOf,
  type Station,
  rankBefore,
  RELEASE_FACTS,
  reworkOf,
  runsOf,
  shownNeed,
  decidingOf,
  stagesOf,
} from './lane.ts'

const now = 1_000_000_000
const item = (key: string, state: Place, o: Partial<LineItem> = {}): FactoryItem =>
  factoryItem(asProjectId('p'), key, state, now, { prompt: `${key}: do ${key}`, updatedAt: now - 5 * 60_000, ...o })

const NOT_READY = because('notReady', { fact: 'criteria', text: 'add them' })
// The human's rule (2026-11-22), the app's badge and serve's push alike: a proposal counts while it is ready and no
// product or watch decides it; a chat waiting for an approval counts, unless it is a waiting item's own.
test('needsYou: one rule for what needs you', () => {
  const p = asProjectId('p1'),
    gate = (decision: FactoryDecision | null = null) => factoryItem(p, 'DD-1', 'proposed', now, { decision }),
    g = gate(),
    w = factoryItem(p, 'DD-2', 'hold', now, { session: 'b2' as never })
  const n = (items: FactoryItem[], decisions: FactoryDecision[] = [], sessions: object[] = []) =>
    needsYou(
      // each item with its run's latest product decision, as hostd lists it
      {
        items: items.map((i) => (i === g ? gate(decisions.findLast((d) => !d.question)) : i)),
        decisions,
        lessons: [],
        projects: {},
      },
      sessions as never,
    )
  expect(n([g])).toBe(1) // ready, no one deciding: the human's go
  expect(n([factoryItem(p, 'DD-1', 'proposed', now, { why: NOT_READY })])).toBe(0) // not ready: its author's
  expect(n([g], [decision({ outcome: 'asked' })])).toBe(0) // the product decides it
  // decide was unsure of it (DD-165): the human's go, unless the product took the matter
  expect([n([g], [unsureClass()]), n([g], [unsureClass(), decision({ outcome: 'asked' })])]).toEqual([1, 0])
  expect(n([g], [decision({ outcome: 'watching' })])).toBe(0) // the watch decides it
  expect(n([g], [decision({ outcome: 'confirm', pending: true })])).toBe(1) // the product's decision waits for you: that one entry
  const chats = [
    { id: 'c1', status: 'needs-approval' },
    { id: 'b2', status: 'needs-approval' },
    { id: 'c3', status: 'working' },
  ]
  expect(n([], [], chats)).toBe(2) // each chat waiting for an approval
  expect(n([w], [], chats)).toBe(2) // DD-2 and c1: b2 is DD-2's own chat
  expect(
    needsYou({
      items: [],
      decisions: [],
      lessons: [{ id: 1 }],
      projects: { [p]: { admission: { lost: true } }, [asProjectId('p2')]: { admission: { lost: false } } },
    }),
  ).toBe(2) // a proposed lesson, a lost admission
  // settings that do not read: each project counts once
  const bad = { [p]: { settingsError: 'x' }, [asProjectId('p2')]: { settingsError: 'y' } }
  expect(factoryCounts({ items: [g], decisions: [], lessons: [], projects: bad })).toEqual({ needs: 3, gate: 1 })
  expect(factoryCounts({ items: [g, w], decisions: [], lessons: [], projects: {} }, chats as never)).toEqual({
    needs: 3,
    gate: 1,
  })
})

// The human's decisions O1 and O2 (2026-11-23): Needs you counts a merge-PR sign, a release's sign-off once a project
// and chats awaiting approval, everywhere; a busy item (its To PR under way) needs nothing.
test('needsYou: a merge sign, one sign-off a project, none for a busy item; fmt says YOU for the same items', () => {
  const p = asProjectId('p1'),
    q = asProjectId('p2'),
    sha = 'a'.repeat(40)
  const pr = (o: Partial<LineItem> = {}) =>
    factoryItem(p, 'DD-1', 'pr', now, {
      sha,
      merges: true,
      mergeWhy: because('M5', { paths: 'x', sha: 'aaaaaaaaaaaa' }),
      ...o,
    })
  const merge = pr(),
    signed = pr({ signed: sha })
  const r5 = (project: typeof p, key: string) =>
    factoryItem(project, key, 'window', now, { releaseWhy: because('R5', { sha: 'abc1234' }) })
  const rel = [r5(p, 'DD-2'), r5(p, 'DD-3'), r5(q, 'DD-4')]
  const busy = factoryItem(p, 'DD-5', 'hold', now, { busy: true })
  const n = (items: FactoryItem[], o: object = {}) =>
    needsYou({ items, decisions: [], lessons: [], projects: {}, ...o })
  expect(n([merge])).toBe(1)
  expect(n([signed])).toBe(0) // signed: the rule's
  expect(n(rel, { projects: { [p]: { signoff: 'abc1234' }, [q]: { signoff: 'def5678' } } })).toBe(2) // one a project
  expect(n([r5(p, 'DD-2')])).toBe(0) // no candidate waits for the sign-off
  expect(n([busy])).toBe(0)
  expect(shownNeed(busy)).toMatchObject({ kind: 'push' }) // shown as it is, not counted
  expect(n([busy], { decisions: [decision({ pending: true, project: q, key: 'DD-9' })] })).toBe(1) // of no item
  // a decision is the item's one entry only when the item is counted for it: a decide question pending on a working
  // item counts itself; the item's pending product decision is its "confirm"
  const work = factoryItem(p, 'DD-6', 'build', now)
  const on = (o: Partial<FactoryDecision>) =>
    decision({ project: p, key: 'DD-6', run: work.run, outcome: 'confirm', pending: true, ...o })
  expect(n([work], { decisions: [on({ question: 'class' })] })).toBe(1)
  const ruled = factoryItem(p, 'DD-6', 'build', now, { decision: on({}) })
  expect(n([ruled], { decisions: [on({})] })).toBe(1)
  // an owed item's chats are its entry: a PR waiting for its merge sign whose builder waits for an approval is one
  const built = (id: string) => [
    { role: 'builder' as const, seat: 0, session: asSessionId(id), agent: 'claude' as const },
  ]
  const chat = [{ id: 'b6', status: 'needs-approval' }] as never
  expect(needsYou({ items: [{ ...merge, chats: built('b6') }], decisions: [], lessons: [], projects: {} }, chat)).toBe(
    1,
  )
  // ...but a release's sign-off is the project's one entry: its items' chats awaiting approval count each
  const chats2 = [
    { id: 'r2', status: 'needs-approval' },
    { id: 'r3', status: 'needs-approval' },
  ] as never
  const projects = { [p]: { signoff: 'abc1234' } }
  const relChats = [
    { ...rel[0]!, chats: built('r2') },
    { ...rel[1]!, chats: built('r3') },
  ]
  expect(needsYou({ items: relChats, decisions: [], lessons: [], projects }, chats2)).toBe(3)
  // every pending product decision of an owed item's run is that item's entry, not only the latest
  expect(n([ruled], { decisions: [on({ id: 1 }), on({ id: 2 })] })).toBe(1)
  const you = (i: FactoryItem) => fmtText(i, { now }).includes('YOU')
  expect([you(merge), you(signed), you(rel[0]!), you(busy)]).toEqual([true, false, false, false])
})

test("a queued row's moves follow its project's queue, by rank, then as put on", () => {
  const items = [
    item('Q1', 'queued', { rank: 6 }),
    item('Q2', 'queued', { createdAt: now + 1 }),
    item('B1', 'queued', { blocked: true, blockedBy: ['X-1'], createdAt: now - 1 }),
    item('Q3', 'queued'),
  ]
  const [q1, q2, b1, q3] = items as [FactoryItem, FactoryItem, FactoryItem, FactoryItem]
  expect([rankBefore(items, q3, 1), rankBefore(items, q2, -1), rankBefore(items, q2, 1)]).toEqual(['Q1', 'Q3', null])
  expect([rankBefore(items, q3, -1), rankBefore(items, q1, 1), rankBefore(items, b1, -1)]).toEqual([
    undefined,
    undefined,
    undefined,
  ]) // an end, or blocked: off the queue
})

// The ticket page's model.

const card = { key: 'DD-29', workspaces: [], prs: [] }

test('blockers: the open one open, the done one not; started, an open one holds the merge', () => {
  const b = blockersOf(view, pageItem())
  expect(b.list.map((x) => [x.key, x.open, x.ticket?.state])).toEqual([
    ['DD-27', true, 'In Progress'],
    ['DD-28', false, 'Done'],
  ])
  expect(b.holds).toBe('merge')
  expect(blockersOf(view, pageItem({ ...stand('queued'), blocked: true })).holds).toBe('start')
  expect(blockersOf({ blockedBy: [view.blockedBy![1]!] }).holds).toBeUndefined()
})

test("criteria: the ticket's with the latest verdict (✓, ✕ with its evidence, ○ not judged), then the line's own", () => {
  expect(
    critsOf(view.body, pageItem().verdict).map((c) => [c.text, c.mark, c.mark === 'fail' ? c.evidence : undefined]),
  ).toEqual([
    ['Two consecutive full runs green', 'pass', undefined],
    ['No timeout raised above 5 s', 'pass', undefined],
    ['A regression test reproduces the leak', 'fail', 'no test fails on the old code'],
    ['CI green on the reviewed sha', 'none', undefined],
    ['tests and checks are not weakened (no stubs, skips, return true)', 'pass', undefined],
  ])
  expect(critsOf(view.body).every((c) => c.mark === 'none')).toBe(true)
})

test('the rail in time order: the earlier run folded, the current run with its failed review, its PR review rounds, then its held window', () => {
  const r = railOf(card, pageItem(), log)
  expect(r.slice(0, 5).map((s) => `${s.kind}${s.run ?? ''}:${s.mark}`)).toEqual([
    'in1:d',
    'run1:x',
    'run2:w', // it asks you
    'check2:d',
    'review2:x',
  ])
  expect(r[1]!.folded!.map((s) => `${s.kind}:${s.mark}`)).toEqual(['check:d', 'review:x'])
  expect(r[4]!.verdict?.round).toBe(1)
  expect(runsOf(pageItem(), log)).toBe(2)
  // its PR in review, its rounds read (factory.reviews): a review station each, in place of the PR's review state
  const pr = {
    number: 7,
    title: 'x',
    url: 'https://github.com/me/x/pull/7',
    author: 'me',
    head: 'dd-29',
    base: 'main',
    state: 'open' as const,
    draft: false,
    crossRepo: false,
    review: 'changes' as const,
    checks: 'pass' as const,
    mergeable: 'clean' as const,
    updatedAt: '',
  } as never
  const prLog = [
    ...log,
    {
      ...log[0]!,
      run: 2,
      ts: log.at(-1)!.ts + 1,
      from: 'review' as const,
      to: 'pr' as const,
      reason: 'https://github.com/me/x/pull/7',
    },
  ]
  const round = (n: number, verdict: 'changes' | 'approve') => ({
    round: n,
    reviewer: 'bob',
    sha: `${n}`.repeat(40),
    verdict,
    ts: log.at(-1)!.ts + 10 * n,
    changed: null,
    url: `https://github.com/me/x/pull/7#pullrequestreview-${n}`,
    findings: [
      { path: 'src/a.ts', line: n, text: 'why?', status: n === 1 ? ('fixed' as const) : ('open' as const), url: null },
    ],
  })
  const reviewed = railOf({ ...card, prs: [pr] }, pageItem({ ...stand('pr'), asking: null }), prLog, [
    round(1, 'changes'),
    round(2, 'approve'),
  ])
  expect(reviewed.slice(-4).map((s) => `${s.kind}:${s.mark}:${s.review?.round ?? ''}`)).toEqual([
    'pr:c:',
    'prReview:x:1',
    'prReview:d:2',
    'window:f:',
  ])
  // merged: it stands in its held window (D4, the human, 2026-12-17), none ahead
  const merged = [
    ...prLog,
    { ...log[0]!, run: 2, ts: log.at(-1)!.ts + 50, from: 'pr' as const, to: 'window' as const, reason: 'a'.repeat(40) },
  ]
  const held = railOf(card, pageItem({ ...stand('window'), asking: null }), merged)
  expect(held.slice(-2).map((s) => `${s.kind}:${s.mark}`)).toEqual(['merge:d', 'window:h'])
})

test('landed, by the place and the done of an item; an accepted document blocks no more', () => {
  expect([landed('window', false), landed('kept', false), landed('accepted', false)]).toEqual([true, true, false])
  expect([landed('accepted', true), landed('window', true)]).toEqual([true, false])
  const blocked = item('B', 'queued', { blocked: true, blockedBy: ['D', 'C'] })
  expect(openBlockers(blocked, [blocked, item('D', 'accepted', { doc: true }), item('C', 'accepted')])).toEqual(['C'])
})

// A queue row's path (pathOf): journal rows of one item, m minutes in.
const step = (m: number, from: Place | null, to: Place, o: Partial<FactoryLog> = {}): FactoryLog => ({
  project: asProjectId('p'),
  key: 'Q1',
  run: 1,
  ts: now + m * 60_000,
  from,
  to,
  reason: null,
  by: null,
  p: null,
  ...o,
})

test("a queue row's path (pathOf): the moves that send an item back mark the step after them (DD-123)", () => {
  // a path's reworks ↺ (DD-123): the moves that send an item back, on the step after them
  const rw = (from: Place, to: Place, code: FactoryLogCode | null = null) => reworkOf({ from, to, code })
  expect([
    rw('review', 'build'),
    rw('check', 'build'),
    rw('accept', 'build'),
    rw('build', 'build', 'retry'),
    rw('pr', 'review'),
    rw('hold', 'queued'),
    rw('build', 'build', 'blockers'),
    rw('build', 'check'),
    rw('dropped', 'queued'),
    reworkOf({ from: null, to: 'queued', code: null }),
  ]).toEqual(['fail', 'fail', 'fail', 'retry', 'rereview', 'requeue', null, null, null, null])
  const built = [
    step(0, null, 'proposed'),
    step(1, 'proposed', 'queued'),
    step(2, 'queued', 'build'),
    step(10, 'build', 'check'),
    step(12, 'check', 'build', { reason: 'check failed: exit 1' }),
    step(20, 'build', 'check'),
    step(21, 'check', 'review'),
    step(22, 'review', 'build', { reason: 'review failed' }),
    step(30, 'build', 'check'),
    step(31, 'check', 'review'),
    step(40, 'review', 'pr'),
    step(50, 'pr', 'review'),
  ]
  const marks = (ps: Station[]) => ps.map((s) => `${s.kind}${s.back ? ` ↺${s.back.kind}` : ''}`)
  const ps = pathOf(item('Q1', 'review'), built)
  expect(marks(ps)).toEqual([
    'in',
    'gate',
    'run',
    'check',
    'check ↺fail',
    'review',
    'check ↺fail',
    'review',
    'pr',
    'review ↺rereview',
  ])
  expect(ps[4]!.back!.why).toBe('check failed: exit 1')
  // built again now: the ↺ on its current step, the run's head; requeued: on the next run
  const now = pathOf(item('Q1', 'build'), built.slice(0, 5))
  expect(now.find(isCurrent)?.back?.kind).toBe('fail')
  const again = [
    ...built.slice(0, 3),
    step(5, 'build', 'hold', { reason: 'stuck' }),
    step(6, 'hold', 'queued', { by: 'the human' }),
    step(7, 'queued', 'build', { run: 2 }),
  ]
  expect(marks(pathOf(item('Q1', 'build', { run: 2 }), again)).at(-1)).toBe('run ↺requeue')
})

test('the merge and release scales from the wait hostd wrote: met before it, current at it, ahead after; else all met', () => {
  const marks = (w: FactoryWhy | null, ids: readonly string[]) =>
    factsOf(w, ids)
      .map((f) => f.mark || '.')
      .join('')
  expect(marks(because('M6', { sha: '7c41d0e2a9b8' }), MERGE_FACTS)).toBe('dddddc...')
  expect(marks(because('R5', { sha: '3f2a9c1e7b5d' }), RELEASE_FACTS)).toBe('ddddc')
  expect(marks(because('R3', { sha: '3f2a9c1e7b5d' }), RELEASE_FACTS)).toBe('ddc..')
  expect(marks(because('releaseReady', { sha: '3f2a9c1e7b5d' }), RELEASE_FACTS)).toBe('ddddd')
  expect(marks(null, MERGE_FACTS)).toBe('ddddddddd')
})

test("the backlog: the tracker's todo tickets not on the line (a dropped item's back), newest updated first, n of all", () => {
  const at = (key: string, day: number, category: 'todo' | 'started' = 'todo') => ({
    ...tk(key, key, 'To Do', category),
    updatedAt: `2026-11-0${day}T00:00:00.000Z`,
  })
  const tickets = [at('DD-1', 1), at('DD-2', 3), at('DD-3', 2), at('DD-4', 4, 'started'), at('DD-5', 5), at('DD-6', 6)]
  const items = [item('DD-5', 'queued'), item('DD-3', 'dropped')]
  expect(backlogOf(tickets, items).rows.map((x) => x.key)).toEqual(['DD-6', 'DD-2', 'DD-3', 'DD-1'])
  const b = backlogOf(tickets, items, 2)
  expect([b.rows.map((x) => x.key), b.of]).toEqual([['DD-6', 'DD-2'], 4])
})

test("stagesOf: the run's decide answers in question order, the latest a question, and the product's latest", () => {
  const p = asProjectId('p1'),
    i = factoryItem(p, 'FP-1', 'proposed', 0, { run: 2 })
  let id = 0
  const d = (o: Partial<FactoryDecision>): FactoryDecision => ({
    id: ++id,
    project: p,
    key: 'FP-1',
    run: 2,
    subject: 'gate',
    matter: '',
    verdict: 'yes',
    reason: null,
    text: null,
    by: 'decide:typesafe',
    watch: null,
    outcome: 'applied',
    pending: false,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
    ...o,
  })
  const ds = [
    d({ question: 'duplicate', p: 0.93, outcome: 'shadow' }),
    d({ question: 'one_task', p: 0.5, outcome: 'unsure' }),
    d({ by: 'product:pm', verdict: 'go', outcome: 'asked' }),
    d({ question: 'one_task', p: 0.96 }), // asked again: this one stands
    d({ by: 'product:pm', verdict: 'kill', outcome: 'watching' }),
    d({ question: 'clear', p: 0.8, run: 1 }), // another run's
    d({ question: 'clear', p: 0.8, key: 'FP-2' }), // another item's
  ]
  const s = stagesOf(ds, i)
  expect(s.fast.map((x) => [x.question, x.p])).toEqual([
    ['one_task', 0.96],
    ['duplicate', 0.93],
  ])
  expect(s.product?.verdict).toBe('kill')
  // one that waits for the human's confirm stands over a newer matter the product has
  const kept = d({ by: 'product:pm', verdict: 'drop', outcome: 'confirm', pending: true })
  expect(stagesOf([kept, ...ds, d({ by: 'product:pm', outcome: 'asked' })], i).product).toBe(kept)
  expect(stagesOf([], i)).toEqual({ fast: [], product: undefined })
})

test("decidingOf: who decides a matter now: you, the product, the watch; none on decide's answers alone or once settled", () => {
  const d = (o: Partial<FactoryDecision>): FactoryDecision => ({
    id: 1,
    project: asProjectId('p'),
    key: 'K',
    run: 1,
    subject: 'gate',
    matter: 'm',
    verdict: null,
    reason: null,
    text: null,
    by: 'product:pm',
    watch: null,
    outcome: 'applied',
    pending: false,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
    ...o,
  })
  const q = (outcome: FactoryDecision['outcome']) => ({ ...d({ outcome, by: 'decide' }), question: 'clear' as const })
  expect(
    [
      { fast: [], product: d({ pending: true }) },
      { fast: [], product: d({ outcome: 'asked' }) },
      { fast: [q('unsure')], product: undefined },
      { fast: [], product: d({ outcome: 'watching' }) },
      { fast: [q('applied')], product: undefined },
      { fast: [], product: d({}) },
    ].map(decidingOf),
  ).toEqual(['you', 'product', null, 'watch', null, null])
})

test("a direct enqueue of a key on another host's line warns which host", () => {
  const p = asProjectId('p1'),
    lines = { a: [factoryItem(p, 'ENG-1', 'queued', 0)], b: [factoryItem(p, 'ENG-2', 'window', 0)] }
  expect(elsewhere('eng-1', 'b', lines)).toBe(t('factory.elsewhere', { key: 'ENG-1', host: 'a' }))
  expect([elsewhere('ENG-1', 'a', lines), elsewhere('ENG-2', 'a', lines)]).toEqual([null, null]) // here; off the line
})

// One rule for a key's item over the hosts' lists (the Work page, the TUI's ticket page): its card's own project beats a
// later item elsewhere; with none of its own, the latest.
test("a key's item: the card's own project first, else the latest", () => {
  const at = (project: string, updatedAt: number) =>
    factoryItem(asProjectId(project), 'DD-1', 'queued', now, { updatedAt })
  const lists = [
    { h: 'a', r: { items: [at('p1', 1)], log: [] } },
    { h: 'b', r: { items: [at('p2', 2)], log: [] } },
  ]
  const own = (h: string, p: string) => [{ on: [{ h: { name: h }, p: { id: asProjectId(p) } }] }] as never
  const rows: [string, ReturnType<typeof own> | undefined, string][] = [
    ['no own project', undefined, 'b/p2'],
    ['own project older', own('a', 'p1'), 'a/p1'],
    ['own project the latest', own('b', 'p2'), 'b/p2'],
    ['own project on no list', own('c', 'p3'), 'b/p2'],
  ]
  for (const [why, o, want] of rows) {
    const f = itemOf(lists, 'DD-1', o)
    expect(`${why}: ${f?.h}/${f?.i.project}`).toBe(`${why}: ${want}`)
  }
  expect(itemOf(lists, 'DD-2')).toBeUndefined()
})

// One set of a card's acts for the app and the TUI, by the TUI's rules (the human, 2026-11-29): a row a case.
test("a factory card's acts (actsFor): one row a case", () => {
  const p = asProjectId('p1'),
    now = 1_000_000,
    sid = asSessionId('c1'),
    failed = { run: 1, pass: false, criteria: [] } as never
  const i = (state: Place, o: Partial<LineItem> = {}) => factoryItem(p, 'DD-1', state, 0, o)
  const write = (changed: boolean) => ({ changed }) as never
  const rows: [string, FactoryItem, Parameters<typeof actsFor>[1], CardAct[]][] = [
    ['a proposal', i('proposed'), {}, ['go', 'kill', 'defer', 'clarify', 'research', 'class']],
    ['a deferred one', i('deferred'), {}, ['go', 'kill', 'research', 'class']],
    [
      'a write batch',
      i('proposed', { writes: [write(false), write(true)] }),
      {},
      ['go', 'goAll', 'kill', 'defer', 'clarify'],
    ],
    ['all rows changed', i('proposed', { writes: [write(true)] }), {}, ['goAll', 'kill', 'defer', 'clarify']],
    ['queued', i('queued'), {}, ['class']],
    ['build', i('build'), {}, ['stop', 'class']],
    [
      'its builder asks you',
      i('build', { asking: { to: 'human', question: 'q?', ts: 0 } }),
      {},
      ['answer', 'stop', 'class'],
    ],
    ['a PR to accept', i('pr', { sha: 'abc', merges: true }), {}, ['sign', 'drop', 'class']],
    ['a PR, no merge rule', i('pr', { sha: 'abc' }), {}, ['drop', 'class']],
    ['its release to sign', i('kept'), { signoff: true }, ['signoff']],
    ['a decision to confirm', i('build'), { ruling: true }, ['confirm', 'rejectDecision', 'stop', 'class']],
    [
      'a failed review',
      i('hold', {
        why: because('reviewFailed', { ids: '' }),
        session: sid,
        verdict: failed,
        workspace: asWorkspaceId('w1'),
      }),
      {},
      ['rework', 'requeue', 'toPr', 'drop', 'class'],
    ],
    [
      'done already',
      i('hold', { why: because('already', { ref: '' }), workspace: asWorkspaceId('w1'), sha: 'abc' }),
      {},
      ['already', 'requeue', 'drop', 'class'],
    ],
    [
      'its builder chat failed for good',
      i('hold', { why: because('chat', { status: 'error' }), session: sid, workspace: asWorkspaceId('w1') }),
      {},
      ['requeue', 'toPr', 'drop', 'class'],
    ],
    [
      'stopped, its commits and chat there',
      i('hold', {
        why: because('stopped', {}),
        session: sid,
        sha: 'abc',
        workspace: asWorkspaceId('w1'),
      }),
      {},
      ['rework', 'reviewAgain', 'requeue', 'toPr', 'drop', 'class'],
    ],
    [
      'a document handed in, its chat gone',
      i('hold', { why: because('stopped', {}), doc: true, result: 'r', workspace: asWorkspaceId('w1') }),
      {},
      ['reviewAgain', 'requeue', 'drop', 'class'],
    ],
    [
      'a document handed in, its workspace gone',
      i('hold', { why: because('stopped', {}), doc: true, result: 'r' }),
      {},
      ['requeue', 'drop', 'class'],
    ],
    ['going to PR', i('hold', { busy: true }), {}, ['class']],
    [
      'a dispute',
      i('hold', { dispute: { criterion: 'C1', text: 't', why: 'w', evidence: '', ts: 0 } }),
      {},
      ['keep', 'dropCriterion', 'requeue', 'class'],
    ],
    ['a document for you', i('accept', { acceptor: 'human' }), {}, ['choose', 'class']],
    [
      "a project's step that asks you",
      {
        ...i('review', { step: 'review/design' }),
        waits: [{ kind: 'step', by: 'human', id: '1', outcomes: ['ok', 'redo'], question: 'Fits?' }],
      },
      {},
      ['choose', 'stop', 'class'],
    ],
    ['a document for a role', i('accept', { acceptor: 'role+report:pm', report: true }), {}, ['seen', 'class']],
    ['held: its window open', i('window', { heldUntil: now + 1 }), {}, ['escape']],
    ['held: its window shut', i('window', { heldUntil: now - 1 }), {}, []],
    ['unsettled', i('window', { heldUntil: now + 1, unsettled: true }), {}, ['settle']],
    [
      "at a project's step before its merge, yours",
      i('pr', { step: 'pr/e2e', hold: 1, workspace: asWorkspaceId('w1'), sha: 'abc' }),
      {},
      ['rerun', 'skip', 'drop', 'class'],
    ],
    [
      "landed, at a project's step, yours",
      i('window', { step: 'window/staging', hold: 1, heldUntil: now + 1 }),
      {},
      ['rerun', 'skip', 'escape'],
    ],
  ]
  for (const [name, item, o, want] of rows) expect([name, actsFor(item, o, now)]).toEqual([name, want])
})
