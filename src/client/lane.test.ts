import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import {
  because,
  canMove,
  HostError,
  landed,
  mergeQueueOf,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLog,
  type FactoryState,
  type FactoryWhy,
} from '../protocol.ts'
import { journal } from './factory-log.ts'
import {
  decision,
  factoryItem,
  fmtText,
  item as pageItem,
  type LineItem,
  log,
  logRow,
  tk,
  unsureClass,
  view,
} from './lane-fixture.ts'
import {
  acceptable,
  actsFor,
  type CardAct,
  roundLine,
  backlogOf,
  blockersOf,
  byText,
  candidateFacts,
  candidateOf,
  checklistOf,
  critsOf,
  elsewhere,
  escapable,
  refusalText,
  factGlyph,
  factoryCounts,
  needsYou,
  factsOf,
  MERGE_FACTS,
  nowOf,
  openBlockers,
  pagePips,
  isCurrent,
  itemOf,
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
  shownNeed,
  decidingOf,
  rungsOf,
  stagesOf,
  standing,
  toPrOk,
} from './lane.ts'
import { lookOf } from './look.ts'

const now = 1_000_000_000
const item = (key: string, state: FactoryState, o: Partial<LineItem> = {}): FactoryItem =>
  factoryItem(asProjectId('p'), key, state, now, { prompt: `${key}: do ${key}`, updatedAt: now - 5 * 60_000, ...o })

test("a host's Factory counts: Needs you (lost admission, lesson, pending decision, waiting item) and the Gate", () => {
  const r = {
    items: [item('N1', 'waiting-human'), item('Q1', 'queued'), item('G1', 'proposed'), item('G2', 'deferred')],
    lessons: [{ id: 1 }],
    decisions: [{ pending: true }, { pending: false }],
    projects: { p: { admission: { lost: true } }, q: { admission: { lost: false } } },
  } as never
  expect(factoryCounts(r)).toEqual({ needs: 5, gate: 2 }) // G1, proposed, waits for the human's go
})

const NOT_READY = because('notReady', { fact: 'criteria', text: 'add them' })
test("DD-165: a proposal decide was unsure of, no product asked, is the human's go: counted, YOU on its card", () => {
  const p = asProjectId('p1'),
    unready = factoryItem(p, 'DD-1', 'proposed', now, { why: NOT_READY }),
    asked = decision({ outcome: 'asked' }) // the product took the matter: its, not the human's
  const of = (decisions: FactoryDecision[]) =>
    factoryItem(p, 'DD-1', 'proposed', now, { decision: decisions.findLast((d) => !d.question) ?? null })
  const counts = (decisions: FactoryDecision[]) =>
    factoryCounts({ items: [of(decisions)], decisions, lessons: [], projects: {} }).needs
  expect([counts([unsureClass()]), counts([unsureClass(), asked]), counts([])]).toEqual([1, 0, 1])
  // not ready: its author's, not counted
  expect(factoryCounts({ items: [unready], decisions: [], lessons: [], projects: {} }).needs).toBe(0)
  // the card names the same party: the human's go, the product while it decides
  const card = (decisions: FactoryDecision[]) => fmtText(of(decisions), { now, decisions }).replace(/ +/g, ' ')
  expect(card([unsureClass()])).toMatch(/^GATE YOU put on line\?/)
  expect(card([unsureClass(), asked])).toMatch(/^GATE WAIT product gate/)
})

// The human's rule (2026-11-22), the app's badge and serve's push alike: a proposal counts while it is ready and no
// product or watch decides it; a chat waiting for an approval counts, unless it is a waiting item's own.
test('needsYou: one rule for what needs you', () => {
  const p = asProjectId('p1'),
    gate = (decision: FactoryDecision | null = null) => factoryItem(p, 'DD-1', 'proposed', now, { decision }),
    g = gate(),
    w = factoryItem(p, 'DD-2', 'waiting-human', now, { session: 'b2' as never })
  const n = (items: FactoryItem[], decisions: FactoryDecision[] = [], sessions: object[] = []) =>
    needsYou(
      // each item with its run's latest product decision, as hostd lists it
      { items: items.map((i) => (i === g ? gate(decisions.at(-1)) : i)), decisions, lessons: [], projects: {} },
      sessions as never,
    )
  expect(n([g])).toBe(1) // ready, no one deciding: the human's go
  expect(n([factoryItem(p, 'DD-1', 'proposed', now, { why: NOT_READY })])).toBe(0) // not ready: its author's
  expect(n([g], [decision({ outcome: 'asked' })])).toBe(0) // the product decides it
  expect(n([g], [decision({ outcome: 'watching' })])).toBe(0) // the watch decides it
  expect(n([g], [decision({ pending: true })])).toBe(1) // the product's decision waits for you: that one entry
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
  expect(factoryCounts({ items: [g, w], decisions: [], lessons: [], projects: {} }, chats as never)).toEqual({
    needs: 3,
    gate: 1,
  })
})

// The human's decision O5 (2026-11-23): a project whose settings do not read counts once, beside its items.
test('needsYou: a project whose settings do not read counts once', () => {
  const p = asProjectId('p1'),
    g = factoryItem(p, 'DD-1', 'proposed', now)
  const r = { items: [g], decisions: [], lessons: [], projects: {} }
  expect(
    needsYou({ ...r, projects: { [p]: { settingsError: 'x' }, [asProjectId('p2')]: { settingsError: 'y' } } }),
  ).toBe(3)
  expect(factoryCounts({ ...r, projects: { [p]: { settingsError: 'x' } } })).toEqual({ needs: 2, gate: 1 })
})

// The human's decisions O1 and O2 (2026-11-23): Needs you counts a merge-PR sign, a release's sign-off once a project
// and chats awaiting approval, everywhere; a busy item (its To PR under way) needs nothing.
test('needsYou: a merge sign, one sign-off a project, none for a busy item; fmt says YOU for the same items', () => {
  const p = asProjectId('p1'),
    q = asProjectId('p2'),
    sha = 'a'.repeat(40)
  const pr = (o: Partial<LineItem> = {}) =>
    factoryItem(p, 'DD-1', 'pr', now, { sha, mergeWhy: because('M5', { paths: 'x', sha: 'aaaaaaaaaaaa' }), ...o })
  const merge = pr(),
    signed = pr({ signed: sha })
  const r5 = (project: typeof p, key: string, signoff: string | null = 'abc1234') =>
    factoryItem(project, key, 'merged', now, { releaseWhy: because('R5', { sha: 'abc1234' }), signoff })
  const rel = [r5(p, 'DD-2'), r5(p, 'DD-3'), r5(q, 'DD-4')]
  const busy = factoryItem(p, 'DD-5', 'waiting-human', now, { busy: true })
  const n = (items: FactoryItem[], o: object = {}) =>
    needsYou({ items, decisions: [], lessons: [], projects: {}, ...o })
  expect(n([merge])).toBe(1)
  expect(n([signed])).toBe(0) // signed: the rule's
  expect(n(rel, { projects: { [p]: { signoff: 'abc1234' }, [q]: { signoff: 'def5678' } } })).toBe(2) // one a project
  expect(n([r5(p, 'DD-2', null)])).toBe(0) // no candidate waits for the sign-off
  expect(n([busy])).toBe(0)
  expect(shownNeed(busy)).toMatchObject({ kind: 'push' }) // shown as it is, not counted
  expect(n([busy], { decisions: [decision({ pending: true, project: q, key: 'DD-9' })] })).toBe(1) // of no item
  // a decision is the item's one entry only when the item is counted for it: a decide question pending on a working
  // item counts itself; the item's pending product decision is its "confirm"
  const work = factoryItem(p, 'DD-6', 'working', now)
  const on = (o: Partial<FactoryDecision>) => decision({ project: p, key: 'DD-6', run: work.run, pending: true, ...o })
  expect(n([work], { decisions: [on({ question: 'class' })] })).toBe(1)
  const ruled = factoryItem(p, 'DD-6', 'working', now, { decision: on({}) })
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
  const you = (i: FactoryItem, signoff?: string) => fmtText(i, { now, signoff }).includes('YOU')
  expect([you(merge), you(signed), you(rel[0]!, 'abc1234'), you(busy)]).toEqual([true, false, true, false])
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

test("To PR: a workspace's branch of an item hostd does not deliver as a document, whatever the kind", () => {
  const w = item('W', 'waiting-human', { workspace: asWorkspaceId('ws1') })
  expect([
    toPrOk(w),
    toPrOk({ ...w, workspace: null }),
    toPrOk({ ...w, kind: 'doc', doc: true }),
    toPrOk({ ...w, kind: 'doc' }),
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
  // merged: its PR merged, it stands at release in its held window (D4, the human, 2026-12-17), none ahead
  const merged = [
    ...prLog,
    { ...log[0]!, run: 2, ts: log.at(-1)!.ts + 50, from: 'pr' as const, to: 'merged' as const, reason: 'a'.repeat(40) },
  ]
  const held = railOf(card, pageItem({ state: 'merged', asking: null }), merged)
  expect(held.slice(-2).map((s) => `${s.kind}:${s.mark}`)).toEqual(['merge:d', 'release:h'])
  // released: the release station with its version, still held, none ahead
  const r4 = railOf(card, pageItem({ state: 'merged', asking: null, release: 'v1.2.3' }), merged)
  expect(r4.filter((s) => s.kind === 'release').map((s) => `${s.mark}:${s.reason}`)).toEqual(['h:v1.2.3'])
  // merged, its journal behind (its last row went to pr): held at release all the same
  const behind = railOf(card, pageItem({ state: 'merged', asking: null }), prLog)
  expect(behind.slice(-2).map((s) => `${s.kind}:${s.mark}`)).toEqual(['pr:d', 'release:h'])
  // accepted: held at release in its window, as merged (the human, 2026-12-17); done once the window ends
  const acc = (heldUntil: number) => pipsOf(item('A1', 'accepted', { heldUntil })).at(-1)
  expect([acc(Date.now() + 60_000), acc(Date.now() - 60_000)]).toEqual(['h', 'd'])
  // parked twice in one run: two human steps, not one
  const T = log.at(-1)!.ts,
    mv = (n: number, from: FactoryState, to: FactoryState) => ({
      ...log[0]!,
      run: 3,
      ts: T + n,
      from,
      to,
      reason: null,
    })
  const parked = railOf(card, pageItem({ state: 'waiting-human', run: 3, asking: null }), [
    ...log,
    mv(1, 'queued', 'working'),
    mv(2, 'working', 'waiting-human'),
    mv(3, 'waiting-human', 'working'),
    mv(4, 'working', 'waiting-human'),
  ])
  expect(parked.filter((s) => s.run === 3 && s.kind === 'human').map((s) => s.mark)).toEqual(['d', 'w'])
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

test("a queue row's path (pathOf) over its journal: the gate, rebuilds, who works it, reworks (DD-123), a wait for you (DD-117), the human's moves, revisions and runs (DD-122)", () => {
  {
    // a queue row's path: clarify, deferred and back at the gate, then go by a rule; queued now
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
  }
  {
    // a queue row's path: built again after a failed check, its reviewers current; nothing ahead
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
  }
  {
    // a queue row's path: who works it, the builder on its run, the reviewer on its reviewers, the class on its go (DD-122)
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
  }
  {
    // a path's reworks ↺ (DD-123): the moves that send an item back, on the step after them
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
  }
  {
    // a queue row's path: an item that waits for you stands at w; the path keeps it current (DD-117)
    const l = [step(0, null, 'proposed'), step(1, 'proposed', 'queued'), step(2, 'queued', 'working')]
    const i = item('Q1', 'working', { asking: { to: 'human', question: 'which?', ts: now } })
    expect(path(i, l).at(-1)).toBe('run:w')
    expect(
      pathOf(i, l)
        .filter((s) => !isCurrent(s))
        .map((s) => s.kind),
    ).not.toContain('run')
  }
  {
    // a queue row's path: the human's go and the line's own moves; by worded in src/client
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
  }
  {
    // a queue row's path: a product's revision, research, an epic's split, a requeue, a second run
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
  }
})

test("where a running item stands (nowOf): its wait, the human's question, a role's, its reviewer and the fallback", () => {
  const w = (o: Partial<LineItem>) => nowOf(item('Q1', 'working', { agent: 'claude', ...o }), now)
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

test("a fact's glyph: met ✓, the current ✋ when it is the human's, else ✕, ahead ·", () => {
  const g = (w: FactoryWhy) => factsOf(w, MERGE_FACTS).map(factGlyph).join('')
  expect(g(because('M6', { sha: 'x' }))).toBe('✓✓✓✓✓✋···')
  expect(g(because('M3none', { sha: 'x' }))).toBe('✓✓✕······')
  expect(g(because('M5', { paths: 'x', sha: 'x' }))).toBe('✓✓✓✓✋····')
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
  expect(candidateFacts(runs).map((f) => `${f.id} ${factGlyph(f)}`)).toEqual(['R1 ✓', 'R2 ✓', 'R3 ✕', 'R4 ·', 'R5 ·'])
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

test("rungsOf: a matter's steps in one order, the same for the app and the TUI", () => {
  const fast = [{ ...decision({ by: 'decide', verdict: 'yes' }), question: 'clear' as const }]
  const watch = { point: 'c1', answer: 'ok', p: 0.9, reason: 'r', model: 'm' }
  const steps = (s: Parameters<typeof rungsOf>[0]) =>
    rungsOf(s)
      .map((r) =>
        r.kind === 'settled'
          ? `settled:${r.what}`
          : `${r.kind}${r.kind === 'watch' && r.w ? `:${r.w.answer}` : ''}${'now' in r && r.now ? '…' : ''}`,
      )
      .join(' ')
  expect(
    [
      { fast, product: undefined },
      { fast, product: decision({ outcome: 'asked' }) },
      { fast: [], product: decision({ outcome: 'watching', verdict: 'go' }) },
      { fast: [], product: decision({ outcome: 'watching', verdict: 'go', watch }) },
      { fast, product: decision({ outcome: 'confirm', verdict: 'go', watch, pending: true }) },
      { fast: [], product: decision({ outcome: 'confirmed', verdict: 'go' }) },
      { fast: [], product: decision({ verdict: 'go', watch }) },
      // a dispute's keep from the opinion row's model: its rung names it, not decide
      {
        fast: [{ ...decision({ by: 'opinion:claude:o-m', verdict: 'keep' }), question: 'keep' as const }],
        product: undefined,
      },
    ].map(steps),
  ).toEqual([
    'decide settled:decide',
    'decide product…',
    'product watch…',
    'product watch:ok…',
    'decide product watch:ok human…',
    'product human',
    'product watch:ok settled:go · product + watch',
    'decide settled:keep · second opinion',
  ])
})

test("a direct enqueue of a key on another host's line warns which host", () => {
  const p = asProjectId('p1'),
    lines = { a: [factoryItem(p, 'ENG-1', 'queued', 0)], b: [factoryItem(p, 'ENG-2', 'merged', 0)] }
  expect(elsewhere('eng-1', 'b', lines)).toBe(t('factory.elsewhere', { key: 'ENG-1', host: 'a' }))
  expect([elsewhere('ENG-1', 'a', lines), elsewhere('ENG-2', 'a', lines)]).toEqual([null, null]) // here; off the line
})

test('a claimed refusal names the host that holds the key', () => {
  expect(refusalText('eng-1', new HostError('claimed', 'ENG-1 is claimed by m2', 'm2'))).toBe(
    t('factory.claimed', { key: 'ENG-1', host: 'm2' }),
  )
  expect(refusalText('ENG-1', new HostError('hub', 'no hub'))).toBe('no hub')
})

test("the ticket page's reviewers station: the round under way on the current one, never on a failed earlier one", () => {
  const r2 = [...log, logRow(2, 95, 'working', 'claimed'), logRow(2, 96, 'claimed', 'reviewing')]
  const round = { round: 2, seat: 1, seats: 2 }
  const i = pageItem({ state: 'reviewing', asking: null, run: 2, review: round, verdict: undefined })
  const revs = railOf(card, i, r2).filter((s) => s.kind === 'reviewers' && s.run === 2)
  expect(revs.map((s) => [s.mark, s.round])).toEqual([
    ['x', undefined], // round 1's, failed: keeps its own
    ['c', round],
  ])
  expect(roundLine(round)).toBe(t('lane.roundProgress', { round: 2, done: 1, n: 2 }))
  // the broadcast ahead of its log row: the last station is the failed one, and it stays as it was
  expect(
    railOf(card, i, log)
      .filter((s) => s.kind === 'reviewers' && s.run === 2)
      .map((s) => s.round),
  ).toEqual([undefined])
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
  const i = (state: FactoryState, o: Partial<LineItem> = {}) => factoryItem(p, 'DD-1', state, 0, o)
  const merge = { merge: {} } as never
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
    ['working', i('working'), {}, ['stop', 'class']],
    [
      'its builder asks you',
      i('working', { asking: { to: 'human', question: 'q?', ts: 0 } }),
      {},
      ['answer', 'stop', 'class'],
    ],
    ['a PR to accept', i('pr', { sha: 'abc' }), { config: merge }, ['acceptSha', 'drop', 'class']],
    ['a PR, no merge rule', i('pr', { sha: 'abc' }), {}, ['drop', 'class']],
    ['its release to sign', i('kept'), { signoff: true }, ['signoff']],
    ['a decision to confirm', i('working'), { ruling: true }, ['confirm', 'rejectDecision', 'stop', 'class']],
    [
      'a failed review',
      i('waiting-human', {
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
      i('waiting-human', { why: because('already', { ref: '' }), workspace: asWorkspaceId('w1'), sha: 'abc' }),
      {},
      ['already', 'requeue', 'drop', 'class'],
    ],
    [
      'its builder chat failed for good',
      i('waiting-human', { why: because('chat', { status: 'error' }), session: sid, workspace: asWorkspaceId('w1') }),
      {},
      ['requeue', 'toPr', 'drop', 'class'],
    ],
    [
      'stopped, its commits and chat there',
      i('waiting-human', {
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
      i('waiting-human', { why: because('stopped', {}), doc: true, result: 'r', workspace: asWorkspaceId('w1') }),
      {},
      ['reviewAgain', 'requeue', 'drop', 'class'],
    ],
    [
      'a document handed in, its workspace gone',
      i('waiting-human', { why: because('stopped', {}), doc: true, result: 'r' }),
      {},
      ['requeue', 'drop', 'class'],
    ],
    ['going to PR', i('waiting-human', { busy: true }), {}, ['class']],
    [
      'a dispute',
      i('waiting-human', { dispute: { criterion: 'C1', text: 't', why: 'w', evidence: '', ts: 0 } }),
      {},
      ['keep', 'dropCriterion', 'requeue', 'class'],
    ],
    ['a document for you', i('delivered', { acceptor: 'human' }), {}, ['accept', 'reject', 'class']],
    ['a document for a role', i('delivered', { acceptor: 'role+report:pm', report: true }), {}, ['seen', 'class']],
    ['held: its window open', i('merged', { heldUntil: now + 1 }), {}, ['escape']],
    ['held: its window shut', i('merged', { heldUntil: now - 1 }), {}, []],
    ['unsettled', i('merged', { heldUntil: now + 1, unsettled: true }), {}, ['settle']],
  ]
  for (const [name, item, o, want] of rows) expect([name, actsFor(item, o, now)]).toEqual([name, want])
})

test("a newer hostd's state renders under way at build, not a crash", () => {
  const s = 'pausing' as FactoryState, // a state this client's union lacks
    i = item('P1', s)
  expect(lookOf(s)).toEqual({ glyph: '◌', role: 'muted' })
  expect(pipsOf(i).join(',')).toBe('d,c,,,,,,')
  expect(fmtText(i).startsWith('BUILD')).toBe(true)
  expect(standing(i, [i], {}, now).text).toBeTruthy()
  expect(railOf(card, pageItem({ state: s, asking: null }), [logRow(1, 0, 'queued', s)]).length).toBeGreaterThan(0)
  expect(journal([logRow(1, 0, 'queued', s)], [])).toHaveLength(1)
})
