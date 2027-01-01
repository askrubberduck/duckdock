import { expect, test } from 'bun:test'

import { because, landed, type FactoryItem, type Place } from '../../protocol.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import { mainAct } from './foreman.ts'
import { factoryItem, item as pageItem, type LineItem, log, view, stand } from './lane-fixture.ts'
import { blockersOf, critsOf, needsYou, openBlockers, itemOf, railOf, runsOf, shownNeed } from './lane.ts'

const now = 1_000_000_000
const item = (key: string, state: Place, o: Partial<LineItem> = {}): FactoryItem =>
  factoryItem(asProjectId('p'), key, state, now, { prompt: `${key}: do ${key}`, updatedAt: now - 5 * 60_000, ...o })

const NOT_READY = because('notReady', { fact: 'criteria', text: 'add them' })
// The human's rule (2026-11-22), the app's badge and serve's push alike: a proposal counts while it is ready and no
// one decides it; a chat waiting for an approval counts, unless it is a waiting item's own.
test('needsYou: one rule for what needs you', () => {
  const p = asProjectId('p1'),
    g = factoryItem(p, 'DD-1', 'proposed', now),
    w = factoryItem(p, 'DD-2', 'hold', now, { session: 'b2' as never })
  const n = (items: FactoryItem[], sessions: object[] = []) =>
    needsYou({ items, offers: [], projects: {} }, sessions as never)
  expect(n([g])).toBe(1) // ready: the human's go
  expect(n([factoryItem(p, 'DD-1', 'proposed', now, { why: NOT_READY })])).toBe(0) // not ready: its author's
  const chats = [
    { id: 'c1', status: 'needs-approval' },
    { id: 'b2', status: 'needs-approval' },
    { id: 'c3', status: 'working' },
  ]
  expect(n([], chats)).toBe(2) // each chat waiting for an approval
  expect(n([w], chats)).toBe(2) // DD-2 and c1: b2 is DD-2's own chat
  expect(needsYou({ items: [], offers: [{ id: 1 }], projects: {} })).toBe(1) // a proposal
  // settings that do not read: each project counts once
  const bad = { [p]: { settingsError: 'x' }, [asProjectId('p2')]: { settingsError: 'y' } }
  expect(needsYou({ items: [g], offers: [], projects: bad })).toBe(3)
})

// The human's decisions O1 and O2 (2026-11-23): Needs you counts a merge-PR sign, a release's sign-off once a project
// and chats awaiting approval, everywhere; a busy item (its To PR under way) needs nothing.
test('needsYou: a merge sign, one sign-off a project, none for a busy item', () => {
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
  const n = (items: FactoryItem[], o: object = {}) => needsYou({ items, offers: [], projects: {}, ...o })
  expect(n([merge])).toBe(1)
  expect(n([signed])).toBe(0) // signed: the rule's
  expect(n(rel, { projects: { [p]: { signoff: 'abc1234' }, [q]: { signoff: 'def5678' } } })).toBe(2) // one a project
  expect(n([r5(p, 'DD-2')])).toBe(0) // no candidate waits for the sign-off
  expect(n([busy])).toBe(0)
  expect(shownNeed(busy)).toMatchObject({ kind: 'push' }) // shown as it is, not counted
  // an owed item's chats are its entry: a PR waiting for its merge sign whose builder waits for an approval is one
  const built = (id: string) => [
    { role: 'builder' as const, seat: 0, session: asSessionId(id), agent: 'claude' as const },
  ]
  const chat = [{ id: 'b6', status: 'needs-approval' }] as never
  expect(needsYou({ items: [{ ...merge, chats: built('b6') }], offers: [], projects: {} }, chat)).toBe(1)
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
  expect(needsYou({ items: relChats, offers: [], projects }, chats2)).toBe(3)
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
  // another repo's issue, which the line keeps in upper case, is one blocker
  const core = { ...view.blockedBy![0]!, key: 'acme/core#5' }
  expect(blockersOf({ blockedBy: [core] }, pageItem({ blockedBy: ['ACME/CORE#5'] })).list.length).toBe(1)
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
    const f = itemOf(lists, { key: 'DD-1', projects: o })
    expect(`${why}: ${f?.h}/${f?.i.project}`).toBe(`${why}: ${want}`)
  }
  expect(itemOf(lists, { key: 'DD-2' })).toBeUndefined()
})

// The one act that a stop offers first: the accept only where nothing failed the work.
test('the main act of each stop (mainAct)', () => {
  const p = asProjectId('p1'),
    chat = { session: asSessionId('c1'), workspace: asWorkspaceId('w1') },
    failed = { run: 1, pass: false, criteria: [] } as never
  const i = (state: Place, o: Partial<LineItem> = {}) => factoryItem(p, 'DD-1', state, 0, o)
  const rows: [string, FactoryItem, ReturnType<typeof mainAct>][] = [
    [
      'a failed review',
      i('hold', { ...chat, why: because('reviewFailed', { ids: '' }), verdict: failed, sha: 'abc' }),
      'requeue',
    ],
    ['done already', i('hold', { ...chat, why: because('already', { ref: '' }), sha: 'abc' }), 'accept'],
    ['its chat failed for good', i('hold', { ...chat, why: because('chat', { status: 'error' }) }), 'requeue'],
    ['stopped, its commits there', i('hold', { ...chat, why: because('stopped', {}), sha: 'abc' }), 'requeue'],
    ['a document handed in', i('hold', { ...chat, why: because('stopped', {}), doc: true, result: 'r' }), 'requeue'],
    ["a project's step before its merge", i('pr', { ...chat, step: 'pr/e2e', hold: 1, sha: 'abc' }), 'requeue'],
    ["landed, at a project's step", i('window', { step: 'window/staging', hold: 1, heldUntil: 1 }), 'requeue'],
  ]
  for (const [name, item, want] of rows) expect([name, mainAct(item)]).toEqual([name, want])
})
