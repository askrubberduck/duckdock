import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import {
  because,
  canMove,
  landed,
  mergeQueueOf,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLog,
  type FactoryMetrics,
  type FactoryState,
  type FactoryWhy,
} from '../protocol.ts'
import { factoryItem, item as pageItem, log, tk, view } from './lane-fixture.ts'
import {
  acceptable,
  andon,
  backlogOf,
  blockersOf,
  byText,
  candidateFacts,
  candidateOf,
  checklistOf,
  critsOf,
  escapable,
  factGlyph,
  factoryCounts,
  factsOf,
  HUMAN_FACTS,
  lineStats,
  MERGE_FACTS,
  needKind,
  needOf,
  needsHuman,
  nowOf,
  openBlockers,
  pagePips,
  isCurrent,
  pathOf,
  pathText,
  pipsOf,
  pipText,
  railOf,
  type Station,
  rankBefore,
  RELEASE_FACTS,
  releaseLine,
  reworkOf,
  runsOf,
  decidingOf,
  spark,
  stagesOf,
  standing,
  toPrOk,
} from './lane.ts'
import { fmtTime } from './look.ts'

const now = 1_000_000_000
const item = (key: string, state: FactoryState, o: Partial<FactoryItem> = {}): FactoryItem =>
  factoryItem(asProjectId('p'), key, state, now, { prompt: `${key}: do ${key}`, updatedAt: now - 5 * 60_000, ...o })

test("a host's Factory counts: Needs you (lost admission, lesson, pending decision, waiting item) and the Gate", () => {
  const r = {
    items: [item('N1', 'waiting-human'), item('Q1', 'queued'), item('G1', 'proposed'), item('G2', 'deferred')],
    lessons: [{ id: 1 }],
    decisions: [{ pending: true }, { pending: false }],
    admission: { p: { lost: true }, q: { lost: false } },
  } as never
  expect(factoryCounts(r)).toEqual({ needs: 4, gate: 2 })
})

test("the line's numbers: summed over hosts, $ of the days over kept, decisions within the metrics' days, by day aligned on today", () => {
  const m = (o: Partial<FactoryMetrics>): FactoryMetrics => ({
    project: asProjectId('p'),
    days: 7,
    closed: { kept: 0, escaped: 0, closed: 0, dropped: 0 },
    held: null,
    usdPerKept: null,
    fpy: { k: 0, n: 0 },
    limited: { k: 0, n: 0 },
    humanMin: 0,
    inWindow: 0,
    daily: [],
    ...o,
  })
  const by = (b: string | null, ts = now): FactoryLog => ({
    project: asProjectId('p'),
    key: 'K',
    run: 1,
    ts,
    from: null,
    to: 'queued',
    reason: null,
    by: b,
    p: null,
  })
  const lists = [
    {
      items: [item('B1', 'queued', { blocked: true }), item('N1', 'waiting-human')],
      log: [
        by('decide:claude'),
        by('product:p'),
        by('the human'),
        by('the human', now - 8 * 86_400_000),
        by('rule 1'),
        by(null),
      ],
      configured: { p: { merge: {} }, q: {} },
      halted: { q: { at: 1, by: 'the human' } },
      paused: [asProjectId('q')],
      next: 'full',
      slots: { wip: 3, held: { p: 1, q: 1 } },
      decisions: [
        { project: 'p', key: 'N1', matter: 'gate' },
        { project: 'p', key: 'N1', matter: 'gate' }, // one matter, two answers
      ],
    },
    {
      items: [],
      log: [by('decide:claude')],
      configured: { r: {} },
      halted: {},
      paused: [asProjectId('r')],
      next: 'empty',
      slots: { wip: 2, held: {} },
    },
  ] as never
  const metrics = [
    m({
      closed: { kept: 1, escaped: 1, closed: 2, dropped: 0 },
      usdPerKept: 4,
      fpy: { k: 1, n: 2 },
      humanMin: 5,
      inWindow: 2,
      daily: [
        { kept: 0, usd: 1, fpy: { k: 0, n: 1 }, humanMin: 2 },
        { kept: 1, usd: 3, fpy: { k: 1, n: 1 }, humanMin: 3 },
      ],
    }),
    m({
      closed: { kept: 3, escaped: 0, closed: 3, dropped: 0 },
      usdPerKept: 2,
      fpy: { k: 2, n: 2 },
      humanMin: 10,
      inWindow: 1,
      daily: [
        { kept: 1, usd: 2, fpy: { k: 1, n: 1 }, humanMin: 4 },
        { kept: 0, usd: 0, fpy: { k: 0, n: 0 }, humanMin: 0 },
        { kept: 2, usd: 4, fpy: { k: 1, n: 1 }, humanMin: 6 },
      ],
    }),
  ]
  expect(lineStats(lists, metrics, now)).toEqual({
    usdPerKept: 2.5,
    fpy: 0.75,
    humanMin: 15,
    by: { decide: 2, product: 1, human: 1 },
    autonomy: 0.75,
    wip: { n: 2, max: 5 },
    live: 1,
    merge: true,
    release: false,
    merged: 3,
    kept: 4,
    escaped: 1,
    blocked: 1,
    needs: 1,
    stopped: 2, // q halted and paused, r paused
    projects: 3,
    running: 0,
    next: 'full',
    halt: { at: 1, by: 'the human' },
    trend: { usd: [2, null, 7 / 3], fpy: [1, 0, 1], human: [4, 2, 9], auto: [null, null, 0.75] },
  })
  // the andon: a paused project is stopped too, all stopped the line's stop
  expect([
    andon(lineStats(lists, metrics, now)).stopped,
    andon({ ...lineStats(lists, metrics, now), stopped: 3 }).stopped,
  ]).toEqual([false, true])
  // nothing kept, nothing judged: no $ and no fpy
  expect(lineStats([], [m({})], now)).toMatchObject({ usdPerKept: null, fpy: null, projects: 0 })
})

test("the andon: running, its items, the next start (a host's key, else full, else empty); stopped: who and when", () => {
  const stats = (halted: Record<string, { at: number; by: string }>, next: unknown, items: FactoryItem[] = []) =>
    lineStats(
      [
        { items, log: [], configured: { p: {}, q: {} }, halted, paused: [], next, slots: { wip: null, held: {} } },
      ] as never,
      [],
    )
  const at = Date.now()
  expect(andon(stats({}, { project: 'p', key: 'DD-7' }, [item('W1', 'working')]), 'mini')).toEqual({
    stopped: false,
    head: `${t('factory.stats.running')} · ${t('factory.stats.inWork', { n: 1 })}`,
    sub: `${t('factory.stats.next', { key: 'DD-7', project: 'p' })} → mini · ${t('factory.term.none')}`,
  })
  expect(andon(stats({}, 'full')).sub).toStartWith(t('factory.stats.full'))
  expect(andon(stats({ q: { at, by: 'the human' } }, 'empty')).sub).toStartWith(
    `${t('factory.stats.empty')} · ${t('factory.stats.nStopped', { n: 1 })}`,
  )
  const stopped = andon(stats({ p: { at: at - 60_000, by: 'the human' }, q: { at, by: 'the human' } }, 'full'))
  expect(stopped.stopped).toBe(true)
  // the sign: who halted it and when (the newest), what the halt holds
  expect([stopped.head, stopped.sub]).toEqual([
    `${t('factory.stats.stopped')} · ${t('factory.by.human')} · ${fmtTime(at)}`,
    t('factory.stopRules'),
  ])
  // lineStats merges the hosts' next: the first key, else full, else empty
  const next = (...ns: unknown[]) =>
    lineStats(
      ns.map((next) => ({
        items: [],
        log: [],
        configured: {},
        halted: {},
        paused: [],
        next,
        slots: { wip: 1, held: {} },
      })) as never,
      [],
    ).next
  expect(next('empty', 'full', { project: 'p', key: 'A' }, { project: 'q', key: 'B' })).toEqual({
    project: asProjectId('p'),
    key: 'A',
  })
  expect(next('empty', 'full')).toBe('full')
  expect(next('empty', 'empty')).toBe('empty')
})

test('a spark: a block a value, lowest to highest; all equal the lowest; null a blank', () => {
  expect(spark([2, null, 7 / 3])).toBe('▁ █')
  expect(spark([4, 2, 9])).toBe('▃▁█')
  expect(spark([5, 5])).toBe('▁▁')
  expect(spark([null])).toBe(' ')
  expect(spark([])).toBe('')
})

test("within a lane by rank, then as put on; a queued row's position and moves follow its project's queue", () => {
  const items = [
    item('Q1', 'queued', { rank: 6 }),
    item('Q2', 'queued', { createdAt: now + 1 }),
    item('B1', 'queued', { blocked: true, blockedBy: ['X-1'], createdAt: now - 1 }),
    item('Q3', 'queued'),
  ]
  const [q1, q2, b1, q3] = items as [FactoryItem, FactoryItem, FactoryItem, FactoryItem]
  expect([q3, q2, q1].map((i) => standing(i, items, undefined, now).text)).toEqual(
    [1, 2, 3].map((n) => t('factory.lane.queued', { n })),
  ) // the blocked one, put on first, counts for none
  expect([rankBefore(items, q3, 1), rankBefore(items, q2, -1), rankBefore(items, q2, 1)]).toEqual(['Q1', 'Q3', null])
  expect([rankBefore(items, q3, -1), rankBefore(items, q1, 1), rankBefore(items, b1, -1)]).toEqual([
    undefined,
    undefined,
    undefined,
  ]) // an end, or blocked: off the queue
})

test("where it stands, one sentence per state; the human's in accent, a blocked one red naming its open blockers", () => {
  const blocker = item('B-1', 'merged'),
    open = item('B-2', 'working')
  const items = [blocker, open, item('Q1', 'queued'), item('Q2', 'queued', { createdAt: now + 1 })]
  const s = (i: FactoryItem) => standing(i, items.includes(i) ? items : [...items, i], { heldDays: 7 }, now)
  expect(s(item('W', 'waiting-human', { why: because('defect', { text: 'no commits on the branch' }) }))).toEqual({
    text: 'needs you: defect: no commits on the branch',
    tone: 'need',
  })
  expect(s(item('A', 'working', { asking: { to: 'human', question: '?', ts: now - 120_000 } }))).toEqual({
    text: 'needs you: asks you · 2m',
    tone: 'need',
  })
  expect(s(item('D', 'delivered', { kind: 'research' }))).toEqual({
    text: 'needs you: Document delivered: read it, then accept or reject',
    tone: 'need',
  })
  // its cleared blocker (merged) is not named; one off the line is (the tracker's to say)
  expect(s(item('BL', 'queued', { blocked: true, blockedBy: ['B-1', 'B-2', 'OFF-9'] }))).toEqual({
    text: '⛔ waits on B-2 · OFF-9',
    tone: 'blocked',
  })
  expect(s(item('R', 'working', { turns: 12 })).text).toBe('building · turn 12 · 5m')
  expect(s(item('C', 'claimed')).text).toBe('check running · 5m')
  expect(s(item('I', 'reviewing')).text).toBe('reviewers reading · 5m')
  expect(s(items[3]!)).toEqual({ text: 'queued · position 2', tone: '' })
  expect(s(item('G', 'proposed', { why: because('noRule', {}) })).text).toBe('at the gate · no auto rule matches')
  expect(s(item('P', 'pr')).text).toBe('PR open, waits for its merge')
  expect(s(item('RD', 'delivered', { kind: 'plan', acceptor: 'role:architect' })).text).toBe('architect accepts')
  expect(s(item('M', 'merged', { heldUntil: now + 2 * 86_400_000 })).text).toBe('held · 2d left of 7d')
  expect(s(item('K', 'kept')).text).toBe('held ✓')
  expect(s(item('AC', 'accepted', { acceptedBy: 'role:architect' })).text).toBe('accepted by architect')
  expect(s(item('E', 'escaped', { why: because('revert', { sha: 'abc123' }) })).text).toBe('escaped: revert abc123')
  expect(s(item('X', 'closed')).text).toBe('PR closed')
  // [factory.merge], [factory.release]: the waits by their code, the human's accept on its sha
  const m3 = because('M3', { sha: 'abcdef012345', failing: 0, pending: 1 })
  expect(s(item('PM', 'pr', { sha: 'abcdef0123456789', mergeWhy: m3 })).text).toBe(
    'PR open, waits for its merge · merge M3: CI on abcdef012345: 0 failing, 1 pending',
  )
  expect(s(item('PS', 'pr', { sha: 'abcdef0123456789', signed: 'abcdef0123456789' })).text).toBe(
    'PR open, waits for its merge · accepted at abcdef012345',
  )
  expect(s(item('MR', 'merged', { releaseWhy: because('R5', { sha: 'abcdef012345' }) })).text).toBe(
    'merged · release R5: your sign-off on abcdef012345',
  )
})

test("the human's accept on a pr item's sha: only under [factory.merge], till it has it", () => {
  const pr = item('P', 'pr', { sha: 'abc1234' })
  expect([
    acceptable(pr, {}),
    acceptable(pr, { merge: {} }),
    acceptable({ ...pr, signed: 'abc1234' }, { merge: {} }),
    acceptable({ ...pr, sha: null }, { merge: {} }),
  ]).toEqual([false, true, false, false])
})

test("To PR: a workspace's code, or a kind its project's [factory] does by commits", () => {
  const w = item('W', 'waiting-human', { workspace: asWorkspaceId('ws1') })
  const commits = { kinds: { doc: { done: 'commits' } } } as const
  expect([
    toPrOk(w),
    toPrOk({ ...w, workspace: null }),
    toPrOk({ ...w, kind: 'doc' }),
    toPrOk({ ...w, kind: 'doc' }, commits),
  ]).toEqual([true, false, false, true])
})
test('the stage pips: done up to its station, current there (waiting for you: w), failed in red, held while its window is open', () => {
  const p = (i: FactoryItem) =>
    pipsOf(i)
      .map((x) => x || '-')
      .join('')
  expect(p(item('a', 'proposed'))).toBe('c-------')
  expect(p(item('a', 'queued'))).toBe('d-------')
  expect(p(item('a', 'queued', { blocked: true }))).toBe('--------')
  expect(p(item('a', 'working'))).toBe('dc------')
  expect(p(item('a', 'waiting-human'))).toBe('dw------') // current and waiting for you: the accent (DD-117)
  const failed = { run: 1, round: 1, sha: 'x', pass: false, notes: '', ts: 0, criteria: [] }
  expect(p(item('a', 'working', { verdict: failed }))).toBe('dc-x----') // built again after a failed review
  expect(p(item('a', 'reviewing', { verdict: failed }))).toBe('dddc----') // the next round under way
  expect(p(item('a', 'claimed'))).toBe('ddc-----')
  expect(p(item('a', 'pr'))).toBe('dddddc--')
  expect(p(item('a', 'closed'))).toBe('dddddx--')
  expect(p(item('a', 'merged'))).toBe('dddddddh')
  expect(p(item('a', 'kept'))).toBe('dddddddd')
  expect(p(item('a', 'escaped'))).toBe('dddddddx')
  expect(pipText(item('a', 'pr'))).toBe('●●●●●◉○○')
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
  expect(blockersOf(view, pageItem({ state: 'queued', blocked: true })).holds).toBe('start')
  expect(blockersOf({ blockedBy: [view.blockedBy![1]!] }).holds).toBeUndefined()
})

test("criteria: the ticket's with the latest verdict (✓, ✗ with its evidence, ○ not judged), then the line's own", () => {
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

test("the description's checklist leaves its criteria out", () => {
  expect(checklistOf(view.body)).toEqual([
    { text: 'tui-palette esc hint', done: true },
    { text: 'new-chat form click', done: true },
    { text: 'factory review', done: false },
  ])
})

test('a ticket off the line: its pips by its category', () => {
  expect(pagePips(undefined, view.children![1]).every((p) => p === 'd')).toBe(true)
  expect(pagePips(undefined, view.children![0]).join(',')).toBe('d,c,,,,,,')
  expect(pagePips(pageItem()).join(',')).toBe('d,w,,x,,,,') // on the line: the item's (it asks you: w)
})

test('the rail in time order: in, the earlier run folded, the current run open, its check and failed review, then what is ahead dashed', () => {
  const r = railOf(card, pageItem(), log)
  expect(r.map((s) => `${s.kind}${s.run ?? ''}:${s.mark}`)).toEqual([
    'in1:d',
    'run1:x',
    'run2:w', // it asks you
    'check2:d',
    'reviewers2:x',
    'check:f',
    'reviewers:f',
    'review:f',
    'pr:f',
    'merge:f',
    'release:f',
  ])
  expect(r[1]!.folded!.map((s) => `${s.kind}:${s.mark}`)).toEqual(['check:d', 'reviewers:x'])
  expect(r[4]!.verdict?.round).toBe(1)
  expect(r.filter((s) => s.ts).map((s) => s.ts)).toEqual(
    r
      .filter((s) => s.ts)
      .map((s) => s.ts)
      .sort((a, b) => a! - b!),
  )
  expect(runsOf(pageItem(), log)).toBe(2)
  // its PR in review: the PR and its review on the rail, merge and release ahead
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
  const r2 = railOf({ ...card, prs: [pr] }, pageItem({ state: 'pr', asking: null }), [
    ...log,
    {
      ...log[0]!,
      run: 2,
      ts: log.at(-1)!.ts + 1,
      from: 'reviewing',
      to: 'pr',
      reason: 'https://github.com/me/x/pull/7',
    },
  ])
  expect(r2.slice(-4).map((s) => `${s.kind}:${s.mark}`)).toEqual(['pr:c', 'review:x', 'merge:f', 'release:f'])
  // its rounds read (factory.reviews): a review station each, in time order, in place of the PR's review state
  const prLog = [
    ...log,
    {
      ...log[0]!,
      run: 2,
      ts: log.at(-1)!.ts + 1,
      from: 'reviewing' as const,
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
  const r3 = railOf({ ...card, prs: [pr] }, pageItem({ state: 'pr', asking: null }), prLog, [
    round(1, 'changes'),
    round(2, 'approve'),
  ])
  expect(r3.slice(-5).map((s) => `${s.kind}:${s.mark}:${s.review?.round ?? ''}`)).toEqual([
    'pr:c:',
    'review:x:1',
    'review:d:2',
    'merge:f:',
    'release:f:',
  ])
  // released: the release station with its version, none ahead
  const r4 = railOf(card, pageItem({ state: 'merged', asking: null, release: 'v1.2.3' }), [
    ...prLog,
    { ...log[0]!, run: 2, ts: log.at(-1)!.ts + 50, from: 'pr', to: 'merged', reason: 'a'.repeat(40) },
  ])
  expect(r4.filter((s) => s.kind === 'release').map((s) => `${s.mark}:${s.reason}`)).toEqual(['d:v1.2.3'])
})

test('needs you: one per item, gone once answered', () => {
  expect(needKind(pageItem())).toBe('asking')
  expect(needKind(pageItem({ asking: null }))).toBeUndefined()
  expect(needKind(pageItem({ asking: null, state: 'waiting-human' }))).toBe('waiting')
  // an answered question owes the human nothing more: off Needs you and its count
  const answered = pageItem()
  answered.asking = { ...answered.asking!, answered: true }
  expect([needKind(answered), needOf(answered), needsHuman(answered)]).toEqual([undefined, null, false])
  expect(factoryCounts({ items: [answered] } as never).needs).toBe(0)
  // a To PR under way keeps the need under it in Needs you; with none under it, none
  expect(needsHuman(pageItem({ asking: null, state: 'waiting-human', busy: 'pr' }))).toBe(true)
  expect(needsHuman(pageItem({ asking: null, busy: 'pr' }))).toBe(false)
})

test("one state machine: deliver only from reviewing; landed by the item's done", () => {
  expect([canMove('reviewing', 'delivered'), canMove('claimed', 'delivered')]).toEqual([true, false])
  expect([landed('merged', false), landed('kept', false), landed('accepted', false)]).toEqual([true, true, false])
  expect([landed('accepted', true), landed('merged', true)]).toEqual([true, false])
  const blocked = item('B', 'queued', { blocked: true, blockedBy: ['D', 'C'] })
  expect(openBlockers(blocked, [blocked, item('D', 'accepted', { doc: true }), item('C', 'accepted')])).toEqual(['C'])
  expect([
    escapable(item('M', 'merged', { heldUntil: now + 1 }), now),
    escapable(item('A', 'accepted', { heldUntil: now + 1 }), now),
    escapable(item('A', 'accepted', { heldUntil: now - 1 }), now),
    escapable(item('K', 'kept', { heldUntil: now + 1 }), now),
  ]).toEqual([true, true, false, false])
})

// A queue row's path (pathOf): journal rows of one item, m minutes in.
const step = (m: number, from: FactoryState | null, to: FactoryState, o: Partial<FactoryLog> = {}): FactoryLog => ({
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
const path = (i: FactoryItem, l: FactoryLog[]) =>
  pathOf(i, l).map((s) => [`${s.kind}:${s.mark}`, s.gate, s.by].filter(Boolean).join(' '))

test("a queue row's path: clarify, deferred and back at the gate, then go by a rule; queued now", () => {
  const l = [
    step(0, null, 'proposed'),
    step(1, 'proposed', 'proposed', { reason: 'clarify: which flag?', by: 'the human' }),
    step(2, 'proposed', 'deferred', { by: 'decide:typesafe', p: 0.9 }),
    step(3, 'deferred', 'proposed', { by: 'the human' }),
    step(4, 'proposed', 'queued', { reason: 'by rule 2', by: 'rule 2' }),
  ]
  expect(path(item('Q1', 'queued'), l)).toEqual([
    'in:d',
    'gate:x clarify you',
    'gate:d defer decide .90',
    'gate:d go rule 2',
    'queue:c',
  ])
  // still at the gate: its current step is the gate, no verdict
  expect(path(item('Q1', 'proposed'), l.slice(0, 2)).at(-1)).toBe('gate:c')
})

test("a queue row's path: built again after a failed check, its reviewers current; nothing ahead", () => {
  const l = [
    step(0, null, 'proposed'),
    step(1, 'proposed', 'queued', { by: 'decide:typesafe', p: 0.96 }),
    step(2, 'queued', 'working'),
    step(10, 'working', 'claimed'),
    step(11, 'claimed', 'reviewing'),
    step(12, 'reviewing', 'working', { reason: 'check failed: exit 1' }),
    step(20, 'working', 'claimed'),
    step(21, 'claimed', 'reviewing'),
  ]
  const i = item('Q1', 'reviewing')
  expect(path(i, l)).toEqual([
    'in:d',
    'gate:d go decide .96',
    'run:d',
    'check:d',
    'reviewers:x',
    'check:d',
    'reviewers:c',
  ])
  expect(pathText(pathOf(i, l)[1]!)).toBe('Gate · go · decide .96')
})

test("a queue row's path: who works it, the builder on its run, the reviewer on its reviewers, the class on its go (DD-122)", () => {
  const l = [
    step(0, null, 'proposed'),
    step(1, 'proposed', 'queued', { by: 'decide:typesafe', p: 0.96 }),
    step(2, 'queued', 'working'),
    step(10, 'working', 'claimed'),
    step(11, 'claimed', 'reviewing'),
  ]
  const ps = pathOf(item('Q1', 'reviewing', { agent: 'claude', reviewerAgent: 'codex', class: 'standard' }), l)
  expect(ps.map((s) => [s.kind, s.agent])).toEqual([
    ['in', undefined],
    ['gate', undefined],
    ['run', 'claude'],
    ['check', undefined],
    ['reviewers', 'codex'],
  ])
  expect(pathText(ps[1]!)).toBe('Gate · go · decide .96 · standard')
})

test("a path's reworks ↺ (DD-123): the moves that send an item back, on the step after them", () => {
  const rw = (from: FactoryState, to: FactoryState, reason: string | null = null) => reworkOf({ from, to, reason })
  expect([
    rw('reviewing', 'working'),
    rw('delivered', 'working'),
    rw('working', 'working', 'retry: no commit'),
    rw('pr', 'reviewing'),
    rw('waiting-human', 'queued'),
    rw('working', 'working', 'blockers'),
    rw('working', 'claimed'),
    rw('dropped', 'queued'),
    reworkOf({ from: null, to: 'queued', reason: null }),
  ]).toEqual(['fail', 'fail', 'retry', 'rereview', 'requeue', null, null, null, null])
  const built = [
    step(0, null, 'proposed'),
    step(1, 'proposed', 'queued'),
    step(2, 'queued', 'working'),
    step(10, 'working', 'claimed'),
    step(11, 'claimed', 'reviewing'),
    step(12, 'reviewing', 'working', { reason: 'check failed: exit 1' }),
    step(20, 'working', 'claimed'),
    step(21, 'claimed', 'reviewing'),
    step(22, 'reviewing', 'working', { reason: 'review failed' }),
    step(30, 'working', 'claimed'),
    step(31, 'claimed', 'reviewing'),
    step(40, 'reviewing', 'pr'),
    step(50, 'pr', 'reviewing'),
  ]
  const marks = (ps: Station[]) => ps.map((s) => `${s.kind}${s.back ? ` ↺${s.back.kind}` : ''}`)
  const ps = pathOf(item('Q1', 'reviewing'), built)
  expect(marks(ps)).toEqual([
    'in',
    'gate',
    'run',
    'check',
    'reviewers',
    'check ↺fail',
    'reviewers',
    'check ↺fail',
    'reviewers',
    'pr',
    'reviewers ↺rereview',
  ])
  expect(ps[5]!.back!.why).toBe('check failed: exit 1')
  // built again now: the ↺ on its current step, the run's head; requeued: on the next run
  const now = pathOf(item('Q1', 'working'), built.slice(0, 6))
  expect(now.find(isCurrent)?.back?.kind).toBe('fail')
  const again = [
    ...built.slice(0, 3),
    step(5, 'working', 'waiting-human', { reason: 'stuck' }),
    step(6, 'waiting-human', 'queued', { by: 'the human' }),
    step(7, 'queued', 'working', { run: 2 }),
  ]
  expect(marks(pathOf(item('Q1', 'working', { run: 2 }), again)).at(-1)).toBe('run ↺requeue')
})

test("where a running item stands (nowOf): its wait, the human's question, a role's, its reviewer and the fallback", () => {
  const w = (o: Partial<FactoryItem>) => nowOf(item('Q1', 'working', { agent: 'claude', ...o }), now)
  expect(w({ waitUntil: now + 1, ask: { id: 'q', questions: [], ts: now } })).toEqual({ agent: 'claude', mark: 'wait' })
  expect(w({ waitUntil: now - 1 })).toEqual({ agent: 'claude' })
  expect(w({ asking: { to: 'human', question: 'which?', ts: now } })).toEqual({ agent: 'claude', mark: 'ask' })
  expect(w({ ask: { id: 'q', questions: [], ts: now } })).toEqual({ agent: 'claude', mark: 'ask' })
  expect(w({ asking: { to: 'architect', question: 'which?', ts: now } })).toEqual({ agent: 'claude' })
  expect(nowOf(item('Q1', 'reviewing', { reviewerAgent: 'claude', fallback: 'codex' }), now)).toEqual({
    agent: 'claude',
    fallback: 'codex',
  })
  expect(nowOf(item('Q1', 'reviewing', { reviewerAgent: 'codex', waitUntil: now + 1 }), now)).toEqual({
    agent: 'codex',
    mark: 'wait',
    fallback: null,
  })
  expect(nowOf(item('Q1', 'pr'), now)).toBeNull()
})

test("a fact's glyph: met ✓, the current ✋ when it is the human's, else ✗, ahead ·", () => {
  const g = (w: FactoryWhy) => factsOf(w, MERGE_FACTS).map(factGlyph).join('')
  expect(g(because('M6', { sha: 'x' }))).toBe('✓✓✓✓✓✋···')
  expect(g(because('M3none', { sha: 'x' }))).toBe('✓✓✗······')
  expect(HUMAN_FACTS).toEqual(['M5', 'M6', 'R5'])
})

test("a queue row's path: an item that waits for you stands at w; the path keeps it current (DD-117)", () => {
  const l = [step(0, null, 'proposed'), step(1, 'proposed', 'queued'), step(2, 'queued', 'working')]
  const i = item('Q1', 'working', { asking: { to: 'human', question: 'which?', ts: now } })
  expect(path(i, l).at(-1)).toBe('run:w')
  expect(
    pathOf(i, l)
      .filter((s) => !isCurrent(s))
      .map((s) => s.kind),
  ).not.toContain('run')
})

test("a queue row's path: the human's go and the line's own moves; by worded in src/client", () => {
  const l = [step(0, null, 'proposed'), step(1, 'proposed', 'queued', { by: 'the human' })]
  expect(path(item('Q1', 'queued'), l)).toEqual(['in:d', 'gate:d go you', 'queue:c'])
  // the line's own (null by): no by on its step
  expect(path(item('Q1', 'queued', { blocked: true }), [l[0]!, { ...l[1]!, by: null }])).toEqual([
    'in:d',
    'gate:d go',
    'queue:x',
  ])
  expect([
    byText('product:pm', null),
    byText('role:architect', null),
    byText('rule merge', null),
    byText('decide:x', 1),
    byText(null, 0.5),
  ]).toEqual(['product + watch', 'architect', 'rule merge', 'decide 1.0', ''])
})

test("a queue row's path: a product's revision, research, an epic's split, a requeue, a second run", () => {
  const P = { by: 'product:pm' }
  // killed, then the product's revision goes it again
  expect(
    path(item('Q1', 'queued'), [
      step(0, null, 'proposed'),
      step(1, 'proposed', 'dropped', P),
      step(2, 'dropped', 'queued', P),
    ]),
  ).toEqual(['in:d', 'gate:x kill product + watch', 'gate:d go product + watch', 'queue:c'])
  // research, from the gate and again while deferred
  expect(
    path(item('Q1', 'deferred'), [
      step(0, null, 'proposed'),
      step(1, 'proposed', 'deferred', { reason: 'after FP-1', by: 'the human' }),
      step(2, 'deferred', 'deferred', { reason: 'after FP-2', by: 'the human' }),
    ]),
  ).toEqual(['in:d', 'gate:d research you', 'gate:d research you', 'gate:c'])
  // an epic's go: split into its tickets
  expect(
    path(item('Q1', 'dropped'), [
      step(0, null, 'proposed'),
      step(1, 'proposed', 'dropped', { reason: 'split into its tickets: Q2', by: 'the human' }),
    ]),
  ).toEqual(['in:d', 'gate:d go you'])
  // the human's own notes read as a kill and a defer, whatever they say
  expect(
    path(item('Q1', 'dropped'), [
      step(0, null, 'proposed'),
      step(1, 'proposed', 'deferred', { reason: 'after the release', by: 'the human' }),
      step(2, 'deferred', 'dropped', { reason: 'split into two, by hand', by: 'the human' }),
    ]),
  ).toEqual(['in:d', 'gate:d defer you', 'gate:x kill you'])
  // requeued by the human: its wait passed, the queue current
  expect(
    path(item('Q1', 'queued'), [
      step(0, null, 'proposed'),
      step(1, 'proposed', 'queued', { by: 'the human' }),
      step(2, 'queued', 'working'),
      step(5, 'working', 'waiting-human', { reason: 'no commits' }),
      step(6, 'waiting-human', 'queued', { by: 'the human' }),
    ]),
  ).toEqual(['in:d', 'gate:d go you', 'run:d', 'human:d', 'queue:c'])
  // run 1 killed, run 2 put on again: an entry each
  expect(
    path(item('Q1', 'queued', { run: 2 }), [
      step(0, null, 'proposed'),
      step(1, 'proposed', 'dropped', { by: 'the human' }),
      step(2, null, 'proposed', { run: 2 }),
      step(3, 'proposed', 'queued', { run: 2, by: 'the human' }),
    ]),
  ).toEqual(['in:d', 'gate:x kill you', 'in:d', 'gate:d go you', 'queue:c'])
  expect([byText('decide:x', 0.996), byText('decide:x', 0.994)]).toEqual(['decide 1.0', 'decide .99'])
})

test('the merge and release scales from the wait hostd wrote: met before it, current at it, ahead after; else all met', () => {
  const marks = (w: FactoryWhy | null, ids: readonly string[]) =>
    factsOf(w, ids)
      .map((f) => f.mark || '.')
      .join('')
  expect(marks(because('M6', { sha: '7c41d0e2a9b8' }), MERGE_FACTS)).toBe('dddddc...')
  expect(marks(because('R5', { sha: '3f2a9c1e7b5d' }), RELEASE_FACTS)).toBe('ddddc')
  expect(marks(because('releaseReady', { sha: '3f2a9c1e7b5d' }), RELEASE_FACTS)).toBe('ddddd')
  expect(marks(null, MERGE_FACTS)).toBe('ddddddddd')
})

test('the release candidate: its runs, its R1–R5 by id from their wait or the sign-off, and the line after them', () => {
  const wait = because('R3', { sha: '3f2a9c1e7b5d' })
  const runs = candidateOf([item('A1', 'merged', { releaseWhy: wait }), item('A2', 'merged'), item('A3', 'kept')])
  expect(runs.map((i) => i.key)).toEqual(['A1'])
  expect(candidateFacts(runs).map((f) => `${f.id} ${factGlyph(f)}`)).toEqual(['R1 ✓', 'R2 ✓', 'R3 ✗', 'R4 ·', 'R5 ·'])
  expect(candidateFacts([], 'a81f3c9e').map(factGlyph).join('')).toBe('✓✓✓✓✋') // only the sign-off left
  expect([
    releaseLine(wait),
    releaseLine(because('recipeRunning', { sha: '3f2a9c1e7b5d' })),
    releaseLine(null),
  ]).toEqual(["R3: the candidate's tree at 3f2a9c1e7b5d is not clean", 'hold', null])
})

test("DD-131: the merge queue: a project's PRs by rank, then as put on; its line is hostd's order", () => {
  const prs = [
    item('P3', 'pr', { rank: 2, createdAt: 1 }),
    item('P2', 'pr', { rank: 1, createdAt: 2 }),
    item('P1', 'pr', { rank: 1, createdAt: 1 }),
    item('M1', 'merged'),
  ]
  const q = mergeQueueOf(prs, (x) => x.createdAt)[prs[0]!.project]!
  expect(q).toEqual(['P1', 'P2', 'P3'])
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
  expect(stagesOf([], i)).toEqual({ fast: [], product: undefined })
})

test('decidingOf: who decides a matter now: you, the product, the watch, decide; none once settled', () => {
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
  ).toEqual(['you', 'product', 'product', 'watch', 'decide', null])
})
