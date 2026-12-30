import { expect, test } from 'bun:test'

import type { Project, PullRequest, Session, SessionStatus, Workspace } from '../protocol.ts'
import { asProjectId, asWorkspaceId } from '../protocol/ids.ts'
import { keyOf, type Ticket, type TicketList } from '../trackers/tickets.ts'
import type { HostState } from './types.ts'
import { closed, dropAct, workCards, type Card, type Column } from './work.ts'

const proj = (id: string, name: string, origin: string | null = `git@github.com:me/${name}.git`): Project => ({
  id: asProjectId(id),
  path: `/code/${name}`,
  name,
  git: true,
  createdAt: 0,
  trustMode: 'ask',
  trustColor: 'grey',
  origin,
  approvedOrigin: origin,
  layout: 'workspaces',
})
const ws = (id: string, p: Project, branch: string, o: Partial<Workspace> = {}): Workspace => ({
  id: asWorkspaceId(id),
  projectId: p.id,
  name: id,
  repoPath: p.path,
  dir: `${p.path}/${id}`,
  mode: 'worktree',
  branch,
  ticket: keyOf(branch) ? { tracker: 'linear', key: keyOf(branch)! } : null,
  baseBranch: null,
  ...o,
})
const chat = (id: string, w: Workspace, status: SessionStatus = 'idle') =>
  ({ id, status, workspace: w, title: id }) as Session
const host = (name: string, projects: Project[], workspaces: Workspace[], sessions: Session[]): HostState => ({
  name,
  connected: true,
  projects,
  workspaces,
  sessions,
})
const pr = (number: number, head: string, state: PullRequest['state'] = 'open'): PullRequest =>
  ({
    number,
    head,
    state,
    title: `pr ${number}`,
    base: 'main',
    draft: false,
    crossRepo: false,
    updatedAt: '2026-10-01',
    ...(state === 'merged' && { mergedAt: '2026-10-02' }),
  }) as PullRequest
const tk = (key: string): Ticket => ({
  key,
  title: `${key} title`,
  url: '',
  tracker: 'linear',
  state: 'Todo',
  category: 'todo',
  updatedAt: '',
})
const list = (...keys: string[]): TicketList => ({ tickets: keys.map(tk), fetchedAt: 0 })

const duck = proj('p1', 'duck'),
  goose = proj('p2', 'goose'),
  notes = proj('p3', 'notes')
const DUCK = 'github.com/me/duck',
  GOOSE = 'github.com/me/goose'
const linear = { tracker: 'linear' as const }

test("the project rule: a workspace's; else the one mapped listing; several: ambiguous; none (unmapped never counts)", () => {
  const w = ws('w1', notes, 'eng-1-x')
  const hosts = [host('local', [duck, goose, notes], [w], [])]
  // every project lists ENG-1..4; duck and goose are mapped, notes is not
  const tickets = Object.fromEntries([
    [duck.origin!, list('ENG-1', 'ENG-2', 'ENG-3')],
    [goose.origin!, list('ENG-1', 'ENG-3')],
    [notes.origin!, list('ENG-1', 'ENG-2', 'ENG-3', 'ENG-4')],
  ])
  const cards = workCards(hosts, {}, tickets, { [DUCK]: linear, [GOOSE]: linear })
  const of = (k: string) => cards.find((c) => c.key === k)!
  const rule = (k: string) => [of(k).rule, of(k).projects.map((g) => g.name)]
  expect(rule('ENG-1')).toEqual(['fixed', ['notes']]) // 1: its workspace's, though two mapped projects list it
  expect(rule('ENG-2')).toEqual(['suggested', ['duck']]) // 2
  expect(rule('ENG-3')).toEqual(['ambiguous', ['duck', 'goose']]) // 3
  expect(rule('ENG-4')).toEqual(['none', []]) // 4: only the unmapped notes lists it
})

test('columns: backlog, in progress, needs you (asking, failed, or done with changes and no PR), in review, merged', () => {
  const wProg = ws('a', duck, 'eng-2-x'),
    wAsk = ws('b', duck, 'eng-3-x'),
    wErr = ws('c', duck, 'eng-4-x'),
    wDone = ws('d', duck, 'eng-5-x', { diff: { added: 3, removed: 1, ahead: 1 } })
  const wReview = ws('e', duck, 'eng-6-x', { diff: { added: 3, removed: 1, ahead: 1 } }),
    wMerged = ws('f', duck, 'eng-7-x', { archivedAt: 1 }),
    wIdle = ws('g', duck, 'eng-8-x', { diff: { added: 3, removed: 1, ahead: 0 } }),
    wBuild = ws('h', duck, 'eng-10-x')
  // a factory builder's turn asking the human (factory_ask) waits for you as an approval does (hostd's Session.owes, store.ts waits)
  const build = {
    ...chat('h', wBuild, 'working'),
    asking: { kind: 'question', by: 'human', id: '1', since: 1, text: 'q', project: asProjectId('p1'), key: 'ENG-10' },
    owes: true,
  } as Session
  const hosts = [
    host(
      'local',
      [duck],
      [wProg, wAsk, wErr, wDone, wReview, wMerged, wIdle, wBuild],
      [
        chat('a', wProg, 'working'),
        chat('b', wAsk, 'needs-approval'),
        chat('c', wErr, 'error'),
        chat('d', wDone),
        chat('e', wReview),
        chat('g', wIdle),
        build,
      ],
    ),
  ]
  const prs = Object.fromEntries([['local/p1', { prs: [pr(6, 'eng-6-x'), pr(7, 'eng-7-x', 'merged')], fetchedAt: 0 }]])
  const cards = workCards(hosts, prs, Object.fromEntries([[duck.origin!, list('ENG-1', 'ENG-2')]]))
  const col = Object.fromEntries(cards.map((c) => [c.key, c.column]))
  // ENG-8: idle with uncommitted edits and no commits is not done
  expect(col).toEqual({
    'ENG-1': 'backlog',
    'ENG-2': 'progress',
    'ENG-3': 'needs',
    'ENG-4': 'needs',
    'ENG-5': 'needs',
    'ENG-6': 'review',
    'ENG-7': 'merged',
    'ENG-8': 'progress',
    'ENG-10': 'needs',
  })
})

test("unlinked: a workspace without a key, a PR without a workspace; a ticket's two workspaces are one card in the furthest column", () => {
  // ENG-9 is not listed (done), ENG-1 is: ENG is a tracker's prefix, patch is not
  const solo = ws('s1', duck, 'dd/solo'),
    w1 = ws('t1', duck, 'eng-9-a'),
    w2 = ws('t2', goose, 'ENG-9-b')
  const hosts = [
    host('local', [duck], [solo, w1], [chat('s1', solo), chat('t1', w1, 'needs-approval')]),
    host('box', [goose], [w2], [chat('t2', w2)]),
  ]
  const prs = Object.fromEntries([
    ['local/p1', { prs: [pr(3, 'patch-1', 'merged')], fetchedAt: 0 }],
    ['box/p2', { prs: [pr(4, 'ENG-9-b')], fetchedAt: 0 }],
  ])
  const cards = workCards(hosts, prs, Object.fromEntries([[duck.origin!, list('ENG-1')]]))
  expect(cards.map((c) => [c.key, c.column])).toEqual([
    ['ws:local/s1', 'progress'],
    ['ENG-9', 'review'],
    ['pr:o:github.com/me/duck#3', 'merged'],
    ['ENG-1', 'backlog'],
  ])
  const nine = cards.find((c) => c.key === 'ENG-9')!
  expect(nine.workspaces.map((w) => `${w.host.name}/${w.ws.id}`)).toEqual(['local/t1', 'box/t2']) // asking on one, in review on the other
  expect(nine.prs.map((p) => p.number)).toEqual([4])
  expect([nine.rule, nine.projects.map((g) => g.name)]).toEqual(['fixed', ['duck', 'goose']])
})

test('a repo on two hosts lists its PRs once', () => {
  const twin = { ...proj('p9', 'duck'), origin: 'https://github.com/me/duck.git' }
  const prs = Object.fromEntries([
    ['local/p1', { prs: [pr(5, 'x/y')], fetchedAt: 0 }],
    ['box/p9', { prs: [pr(5, 'x/y')], fetchedAt: 0 }],
  ])
  expect(workCards([host('local', [duck], [], []), host('box', [twin], [], [])], prs, {}).map((c) => c.key)).toEqual([
    'pr:o:github.com/me/duck#5',
  ])
})

test('$ and turns: usage rows by the key in their branch, summed across branches and hosts; none recorded: undefined', () => {
  const u = (branch: string, costUsd: number, turns: number, estimated = false, unpriced = false) => ({
    branch,
    costUsd,
    turns,
    estimated,
    unpriced,
  })
  const usage = [
    u('eng-1-first', 1.25, 3), // local
    u('duckdock/ENG-1-again', 0.5, 2, true, true), // a second branch, another host: estimated, a turn unpriced
    u('main', 9, 9),
  ]
  const cards = workCards(
    [host('local', [duck], [], [])],
    {},
    Object.fromEntries([[duck.origin!, list('ENG-1', 'ENG-2')]]),
    {},
    usage,
  )
  expect(cards.map((c) => [c.key, c.costUsd, c.turns, c.estimated, c.unpriced])).toEqual([
    ['ENG-1', 1.75, 5, true, true],
    ['ENG-2', undefined, undefined, undefined, undefined],
  ])
})

test('a drop: start a backlog ticket, merge the one open PR in review, archive live workspaces back to backlog; else none', () => {
  const live = { ws: ws('a', duck, 'eng-1-x') },
    gone = { ws: ws('b', duck, 'eng-1-y', { archivedAt: 1 }) }
  const c = (column: Column, o: Partial<Card> = {}) =>
    ({ key: 'ENG-1', rule: 'fixed', projects: [], workspaces: [], prs: [], column, ...o }) as Card
  const cases: [Card, Column, ReturnType<typeof dropAct>][] = [
    [c('backlog', { ticket: tk('ENG-1') }), 'progress', 'start'],
    [c('backlog'), 'progress', undefined], // no ticket
    [c('backlog', { ticket: tk('ENG-1') }), 'review', undefined],
    [c('review', { prs: [pr(4, 'x'), pr(3, 'y', 'merged')] }), 'merged', 'merge'],
    [c('review', { prs: [pr(4, 'x'), pr(5, 'y')] }), 'merged', undefined], // which one?
    [c('review', { prs: [{ ...pr(4, 'x'), draft: true }] }), 'merged', undefined], // a draft can't merge
    [c('progress', { workspaces: [live, gone] as never }), 'backlog', 'archive'],
    [c('needs', { workspaces: [live] as never }), 'backlog', 'archive'],
    [c('progress', { workspaces: [gone] as never }), 'backlog', undefined],
    [c('progress', { workspaces: [live] as never }), 'merged', undefined],
    [c('merged', { workspaces: [live] as never }), 'backlog', undefined],
  ]
  for (const [card, to, want] of cases) expect([card.column, to, dropAct(card, to)]).toEqual([card.column, to, want])
})

test('an open ticket whose workspaces are all archived is back in Backlog; archived unlinked work and a closed ticket without any are hidden', () => {
  const a = ws('a', duck, 'eng-1-x', { archivedAt: 1 }),
    b = ws('b', duck, 'eng-2-x', { archivedAt: 1 }),
    u = ws('u', duck, 'spike', { archivedAt: 1 })
  const done = { ...tk('ENG-2'), category: 'done' as const },
    gone = { ...tk('ENG-3'), category: 'canceled' as const }
  const tickets = Object.fromEntries([[duck.origin!, { tickets: [tk('ENG-1'), done, gone], fetchedAt: 0 }]])
  const cards = workCards([host('local', [duck], [a, b, u], [])], {}, tickets) // every ticket's card: its page reads them
  expect(cards.map((c) => [c.key, c.column, closed(c)])).toEqual([
    ['ENG-1', 'backlog', false],
    ['ENG-2', 'backlog', true],
    ['ENG-3', 'backlog', true],
  ])
})

test('a workspace links only by its stored ticket, even when the branch names another listed ticket', () => {
  for (const ticket of [null, undefined, tk('ENG-1')]) {
    const w = ws('w', duck, 'duckdock/sturdy-musk-2', { ticket })
    const cards = workCards([host('local', [duck], [w], [])], {}, { [duck.origin!]: list('MUSK-2') })
    expect(cards.find((c) => c.workspaces.length)?.key).toBe(ticket ? 'ENG-1' : 'ws:local/w')
  }
})

// DD-255: one card took both trackers' tickets, and the second one opened the first one's
test("one key of two repos or two trackers is two cards, each with its own workspace and PR; a branch's cost is neither's", () => {
  const map = (tracker: Ticket['tracker']) => ({ tracker, project: 'ENG' })
  const cases: [string, Partial<Ticket>, Partial<Ticket>, Parameters<typeof workCards>[3], string[]][] = [
    ['GH-12', { tracker: 'github', repo: DUCK }, { tracker: 'github', repo: GOOSE }, {}, [DUCK, GOOSE]],
    [
      'ENG-1',
      { tracker: 'jira' },
      { tracker: 'jira-c1' },
      { [DUCK]: map('jira'), [GOOSE]: map('jira-c1') },
      ['jira', 'jira-c1'],
    ],
  ]
  for (const [key, a, b, repos, at] of cases) {
    const listed = (title: string, o: Partial<Ticket>) => ({ tickets: [{ ...tk(key), title, ...o }], fetchedAt: 0 })
    const w = ws('w1', duck, `${key}-x`, { ticket: { tracker: a.tracker!, key } })
    const tickets = { [duck.origin!]: listed('Quack', a), [goose.origin!]: listed('Honk', b) },
      prs = { 'local/p2': { prs: [pr(5, `${key}-y`)], fetchedAt: 0 } },
      usage = [{ branch: `${key}-x`, costUsd: 3, turns: 1, estimated: false, unpriced: false }]
    const cards = workCards([host('local', [duck, goose], [w], [])], prs, tickets, repos, usage)
    const of = (c: Card) => [c.id, c.ticket?.title, c.rule, c.projects.map((g) => g.name), c.costUsd]
    expect(cards.map((c) => [...of(c), c.workspaces.length, c.prs.length])).toEqual([
      [`${at[0]}#${key}`, 'Quack', 'fixed', ['duck'], undefined, 1, 0],
      [`${at[1]}#${key}`, 'Honk', 'fixed', ['goose'], undefined, 0, 1],
    ])
  }
})
