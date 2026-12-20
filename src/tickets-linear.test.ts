// Linear through createTickets (tickets.ts, tickets-linear.ts) on the harness's fakeFetch: a Linear workspace that keeps
// its issues, comments, states and relations, so one flow reads what the steps before it wrote. Also the ops' checks
// before any write, the shared rules (keys, criteria) and trackers.json, which hold for both trackers.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { stand } from './client/lane-fixture.ts'
import { readTrackers, writeTrackers } from './client/prefs.ts'
import { changedSince, saveTicket, type EditOps } from './client/ticket-edit.ts'
import { fakeFetch, type Req } from './hostd/hostd-harness.ts'
import { KEY } from './params-schema.ts'
import { originKey, type Place } from './protocol.ts'
import { toServe } from './serve-schema.ts'
import { parse } from './settings-schema.ts'
import {
  acceptanceOf,
  createTickets,
  decomposeDraft,
  draftOf,
  keyOf,
  kindOfBody,
  onLineOf,
  patchTrackers,
  runOp,
  slugOf,
  STATUS_HEAD,
  ticketAct,
  trackersView,
  type Trackers,
} from './tickets.ts'

const LIN = 'lin_api_SECRETSECRET123'
const JT = 'ATATT3xJIRASECRET456'
const JIRA = { site: 'https://acme.atlassian.net', email: 'me@acme.com', token: JT }
const ORIGIN = 'https://github.com/acme/web'
const MAPPED: Trackers = {
  linear: { apiKey: LIN },
  repos: { 'github.com/acme/web': { tracker: 'linear', team: 'ENG' } },
}

// Linear's workspace: team ENG and its states, issues by identifier (their id "id-<identifier>"), comments, relations
// (from blocks/relates to). answer: a test's own reply in its place, while set.
const STATES = [
  { id: 's-review', name: 'In Review', type: 'started', position: 3 },
  { id: 's-prog', name: 'In Progress', type: 'started', position: 2 },
  { id: 's-done', name: 'Done', type: 'completed', position: 5 },
  { id: 's-todo', name: 'Todo', type: 'unstarted', position: 1 },
]
type Issue = {
  identifier: string
  title: string
  state: string
  description?: string
  assignee?: string
  priority?: number
  priorityLabel?: string
  branchName?: string
  creator?: string
  labels?: string[]
  createdAt?: string
  updatedAt: string
  parent?: string
  comments: { id: string; body: string; createdAt: string; user: string }[]
}
let issues = new Map<string, Issue>(),
  rels: { id: string; type: string; from: string; to: string }[] = [],
  made = 10,
  relN = 100,
  answer: ((r: Req) => unknown) | null = null
const put = (identifier: string, title: string, o: Partial<Issue> = {}) =>
  issues.set(identifier, {
    identifier,
    title,
    state: 's-todo',
    updatedAt: '2026-10-01T00:00:00.000Z',
    comments: [],
    ...o,
  })
function seed() {
  issues = new Map()
  ;((made = 10), (relN = 100), (answer = null))
  put('ENG-1', 'Fix login', {
    state: 's-prog',
    assignee: 'Me',
    priority: 2,
    priorityLabel: 'High',
    branchName: 'me/eng-1-fix-login',
    creator: 'Ann',
    labels: ['bug'],
    createdAt: '2026-09-30T09:00:00.000Z',
    updatedAt: '2026-10-02T00:00:00.000Z',
    parent: 'ENG-0',
    description: 'Body **md**',
    comments: [
      { id: 'c-0', body: 'later', createdAt: '2026-10-03T10:00:00.000Z', user: 'B' },
      { id: 'c-00', body: 'first', createdAt: '2026-10-01T10:00:00.000Z', user: 'A' },
    ],
  })
  put('ENG-0', 'Logins')
  put('ENG-2', 'Fix logout', { state: 's-prog' })
  for (const k of ['ENG-3', 'ENG-4', 'ENG-5', 'ENG-9']) put(k, `Part ${k}`)
  put('ENG-6', 'Auth')
  put('ENG-7', 'Sessions', { description: '' })
  put('ENG-20', 'Save me', { description: 'Kind: code\n\nThe rest.' })
  put('ENG-21', 'Two ways', { description: '' })
  rels = [
    { id: 'r1', type: 'blocks', from: 'ENG-7', to: 'ENG-2' },
    { id: 'r2', type: 'related', from: 'ENG-7', to: 'ENG-3' },
    { id: 'r3', type: 'duplicate', from: 'ENG-7', to: 'ENG-9' },
    { id: 'r4', type: 'blocks', from: 'ENG-6', to: 'ENG-7' },
    { id: 'r5', type: 'related', from: 'ENG-4', to: 'ENG-7' },
    { id: 'r6', type: 'blocks', from: 'ENG-2', to: 'ENG-20' },
    { id: 'r7', type: 'related', from: 'ENG-20', to: 'ENG-3' },
    { id: 'r8', type: 'blocks', from: 'ENG-2', to: 'ENG-21' },
    { id: 'r9', type: 'related', from: 'ENG-21', to: 'ENG-2' },
  ]
}
const byId = (id: string) => issues.get(id) ?? [...issues.values()].find((i) => `id-${i.identifier}` === id)
const node = (i: Issue) => {
  const st = STATES.find((s) => s.id === i.state)!
  return {
    identifier: i.identifier,
    title: i.title,
    url: `https://linear.app/acme/issue/${i.identifier}`,
    branchName: i.branchName ?? null,
    priority: i.priority ?? 0,
    updatedAt: i.updatedAt,
    createdAt: i.createdAt ?? null,
    state: { name: st.name, type: st.type },
    assignee: i.assignee ? { name: i.assignee } : null,
  }
}
const relations = (i: Issue) => ({
  relations: {
    nodes: rels
      .filter((r) => r.from === i.identifier)
      .map((r) => ({ id: r.id, type: r.type, relatedIssue: node(issues.get(r.to)!) })),
  },
  inverseRelations: {
    nodes: rels
      .filter((r) => r.to === i.identifier)
      .map((r) => ({ id: r.id, type: r.type, issue: node(issues.get(r.from)!) })),
  },
})
const ok = (name: string, extra: object = {}) => ({ data: { [name]: { success: true, ...extra } } })
function linear({ body: { query: q, variables: v } }: Req): unknown {
  if (q.includes('assignedIssues'))
    return {
      data: {
        viewer: {
          assignedIssues: {
            nodes: [...issues.values()]
              .filter((i) => i.assignee === 'Me' && !['s-done'].includes(i.state))
              .filter((i) => !v.filter.team || i.identifier.startsWith(`${v.filter.team.key.eq}-`))
              .map(node),
          },
        },
      },
    }
  if (q.includes('teams(filter')) return { data: { teams: { nodes: v.k === 'ENG' ? [{ id: 'team-eng' }] : [] } } }
  if (q.startsWith('query') && q.includes('issue(id: $id)')) {
    const i = byId(v.id)
    if (!i) return { data: { issue: null } }
    const id = `id-${i.identifier}`
    if (q.includes('description'))
      return {
        data: {
          issue: {
            ...node(i),
            description: i.description ?? null,
            priorityLabel: i.priorityLabel ?? null,
            creator: i.creator ? { name: i.creator } : null,
            labels: { nodes: (i.labels ?? []).map((name) => ({ name })) },
            parent: i.parent ? { identifier: i.parent, title: issues.get(i.parent)!.title } : null,
            children: { nodes: [...issues.values()].filter((x) => x.parent === i.identifier).map(node) },
            comments: {
              nodes: i.comments.map((c) => ({ body: c.body, createdAt: c.createdAt, user: { name: c.user } })),
            },
            ...relations(i),
          },
        },
      }
    if (q.includes('states')) return { data: { issue: { id, team: { states: { nodes: STATES } } } } }
    if (q.includes('relations')) return { data: { issue: { id, ...relations(i) } } }
    if (q.includes('team { id }')) return { data: { issue: { id, team: { id: 'team-eng' } } } }
    return { data: { issue: { id } } }
  }
  if (q.includes('commentCreate')) {
    const i = byId(v.input.issueId)!,
      id = `c-${i.comments.length + 1}`
    i.comments.push({ id, body: v.input.body, createdAt: '2026-10-09T10:00:00.000Z', user: 'Me' })
    return ok('commentCreate', { comment: { id } })
  }
  if (q.includes('commentUpdate')) {
    const c = [...issues.values()].flatMap((i) => i.comments).find((x) => x.id === v.id)
    if (!c) return { errors: [{ message: 'Entity not found: Comment' }] }
    c.body = v.input.body
    return ok('commentUpdate')
  }
  if (q.includes('issueUpdate')) {
    const i = byId(v.id)!
    if (v.input.stateId) i.state = v.input.stateId
    if (v.input.title !== undefined) i.title = v.input.title
    if (v.input.description !== undefined) i.description = v.input.description
    return ok('issueUpdate')
  }
  if (q.includes('issueCreate')) {
    const identifier = `ENG-${++made}`
    put(identifier, v.input.title, {
      description: v.input.description,
      ...(v.input.parentId && { parent: byId(v.input.parentId)!.identifier }),
    })
    return ok('issueCreate', {
      issue: { id: `id-${identifier}`, identifier, url: `https://linear.app/acme/issue/${identifier}` },
    })
  }
  if (q.includes('issueRelationCreate')) {
    const { issueId, relatedIssueId, type } = v.input
    rels.push({
      id: `r${++relN}`,
      type,
      from: byId(issueId)!.identifier,
      to: byId(relatedIssueId)!.identifier,
    })
    return ok('issueRelationCreate')
  }
  if (q.includes('issueRelationDelete')) return ((rels = rels.filter((r) => r.id !== v.id)), ok('issueRelationDelete'))
  return { errors: [{ message: `the fake has no ${q}` }] }
}
const calls = fakeFetch(/^https:\/\/api\.linear\.app\//, (r) => (answer ? answer(r) : linear(r)))
beforeEach(seed)
const tickets = (c: Trackers) => createTickets(() => c)
const keys = (ts?: { key: string }[]) => ts?.map((x) => x.key)
const mutations = () => calls.filter((c) => String(c.body?.query).startsWith('mutation'))

const dir = await mkdtemp(join(tmpdir(), 'dd-tickets-'))
afterAll(() => rm(dir, { recursive: true, force: true }))

const EDITED =
  'Kind: code\n\nWhen a PR opens, the item moves to pr.\n\n## Acceptance criteria\n- a moved head starts a new review\n- a hostd test covers it'

describe('a Linear ticket from the list to its links', () => {
  test('list, view, create under parents with relations, comment, edit (a stale one refused), move, link', async () => {
    const t = tickets(MAPPED)

    // The list: my open issues of the repo's team, a personal key sent bare; cached 60 s, refresh asks again.
    const r = await t.list('git@github.com:acme/web.git')
    expect(r).toEqual({
      tickets: [
        {
          key: 'ENG-1',
          title: 'Fix login',
          url: 'https://linear.app/acme/issue/ENG-1',
          tracker: 'linear',
          state: 'In Progress',
          category: 'started',
          assignee: 'Me',
          priority: 2,
          branch: 'me/eng-1-fix-login',
          updatedAt: '2026-10-02T00:00:00.000Z',
          createdAt: '2026-09-30T09:00:00.000Z',
        },
      ],
      fetchedAt: r.fetchedAt,
    })
    expect(calls[0]!.auth).toBe(LIN)
    expect(calls[0]!.body.variables.filter).toEqual({
      state: { type: { nin: ['completed', 'canceled'] } },
      team: { key: { eq: 'ENG' } },
    })
    await t.list(ORIGIN)
    expect(calls.length).toBe(1) // same repo, cached
    expect((await t.list(ORIGIN, 'nothing')).tickets).toEqual([])
    await t.list(ORIGIN, '', true)
    expect(calls.length).toBe(2)

    // The view: comments oldest first, its meta and parent; the draft an agent gets.
    const v = await t.view('ENG-1')
    expect([v.body, v.comments.map((x) => x.author)]).toEqual(['Body **md**', ['A', 'B']])
    expect([v.priority, v.labels, v.reporter, v.createdAt, v.parent, v.parentTitle]).toEqual([
      'High',
      ['bug'],
      'Ann',
      '2026-09-30T09:00:00.000Z',
      'ENG-0',
      'Logins',
    ])
    expect(draftOf(v)).toBe(
      'ENG-1: Fix login\n\nhttps://linear.app/acme/issue/ENG-1\n\nBody **md**\n\nComments:\n\nA (2026-10-01):\nfirst\n\nB (2026-10-03):\nlater',
    )

    // One ticket under an existing parent (ticketAct, the app's act): no repo given, the parent's team.
    calls.splice(0)
    expect(await ticketAct(t, { op: 'ticket.create', title: ' T ', body: 'b', parent: 'eng-1' })).toEqual({
      ref: 'new',
      key: 'ENG-11',
      url: 'https://linear.app/acme/issue/ENG-11',
    })
    expect(mutations().map((x) => x.body.variables.input)).toEqual([
      { teamId: 'team-eng', title: 'T', description: 'b', parentId: 'id-ENG-1' },
    ])

    // An epic and its tickets in the repo's team: parents by id, an existing key looked up, then the relations by id,
    // the blocker as issueId.
    calls.splice(0)
    const tree = await t.create(
      [
        { ref: 'e', title: 'Epic', body: 'why', epic: true },
        { ref: 'a', title: 'A', body: 'do a', parent: 'e', blockedBy: ['b', 'ENG-1'] },
        { ref: 'b', title: 'B', body: '', parent: 'ENG-1', relates: ['a'] },
      ],
      ORIGIN,
    )
    expect(tree).toEqual({
      created: [
        { ref: 'e', key: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12' },
        { ref: 'a', key: 'ENG-13', url: 'https://linear.app/acme/issue/ENG-13' },
        { ref: 'b', key: 'ENG-14', url: 'https://linear.app/acme/issue/ENG-14' },
      ],
    })
    expect(calls.filter((x) => x.body.query.includes('issueCreate')).map((x) => x.body.variables.input)).toEqual([
      { teamId: 'team-eng', title: 'Epic', description: 'why' },
      { teamId: 'team-eng', title: 'A', description: 'do a', parentId: 'id-ENG-12' },
      { teamId: 'team-eng', title: 'B', description: '', parentId: 'id-ENG-1' },
    ])
    expect(
      calls.filter((x) => x.body.query.includes('issueRelationCreate')).map((x) => x.body.variables.input),
    ).toEqual([
      { issueId: 'id-ENG-14', relatedIssueId: 'id-ENG-13', type: 'blocks' },
      { issueId: 'id-ENG-1', relatedIssueId: 'id-ENG-13', type: 'blocks' },
      { issueId: 'id-ENG-14', relatedIssueId: 'id-ENG-13', type: 'related' }, // b relates a: from b
    ])
    expect(keys((await t.view('ENG-13')).blockedBy)).toEqual(['ENG-14', 'ENG-1'])

    // The epic's view lists its children; the breakdown draft lists them too.
    const epic = await t.view('ENG-12')
    expect(keys(epic.children)).toEqual(['ENG-13'])
    const d = decomposeDraft(epic)
    expect(d).toStartWith(
      `Break down this epic into work items.\n\n${draftOf(epic)}\n\nIts tickets so far:\n- ENG-13 [Todo] A`,
    )
    expect(d).toContain('one ticket_create call (parent ENG-12)')
    expect(decomposeDraft()).toContain('(the epic first, epic: true)')
    expect(d).toContain('blockedBy')
    expect(d).not.toContain('Depends on')

    // A comment (ticketAct: its key normalized) on the issue's id; with its id, an edit of it; a deleted one made anew.
    calls.splice(0)
    expect(await ticketAct(t, { op: 'ticket.comment', key: 'eng-1', text: 'Done in #12', origin: 'o' })).toEqual({
      id: 'linear c-3',
    })
    expect(calls[1]!.body).toMatchObject({ variables: { input: { issueId: 'id-ENG-1', body: 'Done in #12' } } })
    calls.splice(0)
    expect(await runOp(t, 'comment', { key: 'ENG-1', text: 'v2', comment: 'linear c-3' })).toEqual({ id: 'linear c-3' })
    expect(calls.map((c) => c.body.variables)).toEqual([{ id: 'c-3', input: { body: 'v2' } }])
    expect(await t.comment('ENG-1', 'v3', undefined, false, 'linear gone')).toEqual({ id: 'linear c-4' })
    expect(calls.length).toBe(4) // the edit, the failed edit, the issue, the create
    expect((await t.view('ENG-1', undefined, true)).comments.map((c) => c.body).slice(-2)).toEqual(['v2', 'v3'])

    // An edit: issueUpdate on the issue's id with title and description, read back; one of them alone sends only it.
    expect(await runOp(t, 'edit', { key: 'eng-1', title: ' New ', body: EDITED })).toEqual({})
    expect(calls.at(-1)!.body).toMatchObject({
      variables: { id: 'id-ENG-1', input: { title: 'New', description: EDITED } },
    })
    const ed = await t.view('ENG-1', undefined, true)
    expect([ed.ticket.title, kindOfBody(ed.body), acceptanceOf(ed.body)]).toEqual([
      'New',
      'code',
      ['a moved head starts a new review', 'a hostd test covers it'],
    ])
    await runOp(t, 'edit', { key: 'ENG-1', body: 'x' })
    expect(calls.at(-1)!.body.variables.input).toEqual({ description: 'x' })
    // The ticket changed in the tracker since its question: refused, nothing written; as it is, it writes.
    const n = mutations().length
    await expect(runOp(t, 'edit', { key: 'ENG-1', body: 'mine', was: { title: 'New', body: EDITED } })).rejects.toThrow(
      'ENG-1 changed in the tracker since the question was asked',
    )
    expect(mutations().length).toBe(n)
    await runOp(t, 'edit', { key: 'ENG-1', body: 'mine', was: { title: 'New', body: 'x' } })
    expect(mutations().at(-1)!.body.variables.input).toEqual({ description: 'mine' })

    // Move: the team's first state of that type; the app's statuses in order and moveTo; an id not offered is
    // refused, nothing sent.
    expect(await t.move('ENG-1', 'started')).toEqual({ state: 'In Progress' })
    expect(calls.at(-1)!.body).toMatchObject({ variables: { id: 'id-ENG-1', input: { stateId: 's-prog' } } })
    expect(await t.move('ENG-1', 'done')).toEqual({ state: 'Done' })
    expect(await t.statuses('ENG-1')).toEqual([
      { id: 's-todo', name: 'Todo', category: 'todo' },
      { id: 's-prog', name: 'In Progress', category: 'started' },
      { id: 's-review', name: 'In Review', category: 'started' },
      { id: 's-done', name: 'Done', category: 'done' },
    ])
    expect(await t.moveTo('ENG-1', 's-review')).toEqual({ state: 'In Review' })
    expect(calls.at(-1)!.body).toMatchObject({ variables: { id: 'id-ENG-1', input: { stateId: 's-review' } } })
    const m = mutations().length
    await expect(t.moveTo('ENG-1', 's-other-team')).rejects.toThrow("can't move to that status")
    expect(mutations().length).toBe(m)
    expect((await t.view('ENG-1', undefined, true)).ticket.state).toBe('In Review')
    expect(calls.every((c) => c.auth === LIN && c.url === 'https://api.linear.app/graphql')).toBe(true)

    // Relations both ways (a duplicate is none of them), the draft lists them; link skips what exists, makes the
    // others by id, and unlink deletes relations either way.
    const s = await t.view('ENG-7')
    expect([s.blockedBy, s.blocks, s.related].map(keys)).toEqual([['ENG-6'], ['ENG-2'], ['ENG-3', 'ENG-4']])
    expect(draftOf(s)).toContain(
      'Blocked by:\n- ENG-6 [Todo] Auth\n\nBlocks:\n- ENG-2 [In Progress] Fix logout\n\nRelated:',
    )
    calls.splice(0)
    await t.link('ENG-7', { blockedBy: ['ENG-6', 'ENG-5'], relates: ['ENG-4'], unlink: ['ENG-3', 'ENG-6'] })
    expect(mutations().map((x) => x.body.variables)).toEqual([
      { input: { issueId: 'id-ENG-5', relatedIssueId: 'id-ENG-7', type: 'blocks' } },
      { id: 'r2' },
      { id: 'r4' },
    ])
    const after = await t.view('ENG-7', undefined, true)
    expect([after.blockedBy, after.blocks, after.related].map(keys)).toEqual([['ENG-5'], ['ENG-2'], ['ENG-4']])
  })

  // The app's and the TUI's edit form (client/ticket-edit.ts) on the tracker they use: tickets' view, edit, moveTo, link.
  test('save the edit form: one edit, a move, a link per change; nothing for what is unchanged or changed since', async () => {
    const t = tickets(MAPPED),
      log: unknown[][] = []
    const ops: EditOps = {
      view: (...a) => (log.push(['view', ...a]), t.view(...a)),
      edit: (...a) => (log.push(['edit', ...a]), t.edit(...a)),
      move: (...a) => (log.push(['move', ...a]), t.moveTo(...a)),
      link: (...a) => (log.push(['link', ...a]), t.link(...a)),
    }
    const v = await t.view('ENG-20', ORIGIN)
    const links = { blockedBy: ['ENG-2', 'eng-9'], related: [], blocks: ['ENG-7'] }
    expect(await saveTicket(ops, v, { title: ' New ', body: 'b', status: 's-prog', links }, ORIGIN)).toEqual({
      wrote: ['edit', 'move', 'unlink ENG-3', 'blockedBy ENG-9', 'blocks ENG-7'],
    })
    expect(log).toEqual([
      ['view', 'ENG-20', ORIGIN, true, 'linear'],
      [
        'edit',
        'ENG-20',
        { title: 'New', body: 'b' },
        ORIGIN,
        { title: 'Save me', body: 'Kind: code\n\nThe rest.' },
        'linear',
      ],
      ['move', 'ENG-20', 's-prog', ORIGIN, 'linear'],
      ['link', 'ENG-20', { blockedBy: [], relates: [], unlink: ['ENG-3'] }, ORIGIN, 'linear'],
      ['link', 'ENG-20', { blockedBy: ['ENG-9'], relates: [], unlink: [] }, ORIGIN, 'linear'],
      ['link', 'ENG-7', { blockedBy: ['ENG-20'], relates: [], unlink: [] }, ORIGIN, 'linear'], // it blocks ENG-7: ENG-7 is blocked by it
    ])
    const saved = await t.view('ENG-20', ORIGIN, true)
    expect([saved.ticket.title, saved.body, saved.ticket.state]).toEqual(['New', 'b', 'In Progress'])
    expect([saved.blockedBy, saved.related, saved.blocks].map(keys)).toEqual([['ENG-2', 'ENG-9'], undefined, ['ENG-7']])

    // Unchanged: the read alone.
    log.length = 0
    const n = mutations().length
    expect(await saveTicket(ops, saved, { title: 'New', body: 'b' }, ORIGIN)).toEqual({ wrote: [] })
    expect([log.map((c) => c[0]), mutations().length]).toEqual([['view'], n])

    // Removing one of two relations to a ticket keeps the other: unlink takes both, the kept one is made again.
    const two = await t.view('ENG-21', ORIGIN)
    log.length = 0
    expect(
      await saveTicket(
        ops,
        two,
        { title: two.ticket.title, body: two.body, links: { blockedBy: [], related: ['ENG-2'], blocks: [] } },
        ORIGIN,
      ),
    ).toEqual({ wrote: ['unlink ENG-2', 'related ENG-2'] })
    expect(log.slice(1)).toEqual([
      ['link', 'ENG-21', { blockedBy: [], relates: [], unlink: ['ENG-2'] }, ORIGIN, 'linear'],
      ['link', 'ENG-21', { blockedBy: [], relates: ['ENG-2'], unlink: [] }, ORIGIN, 'linear'],
    ])
    const kept = await t.view('ENG-21', ORIGIN, true)
    expect([kept.blockedBy, kept.related].map(keys)).toEqual([undefined, ['ENG-2']])

    // Changed in the tracker since it was read (another client's edit, move and unlink): nothing written, and what
    // changed said. A later read alone is no change.
    await t.edit('ENG-20', { title: 'Theirs' })
    await t.moveTo('ENG-20', 's-done')
    await t.link('ENG-20', { blockedBy: [], relates: [], unlink: ['ENG-9'] })
    log.length = 0
    const m = mutations().length
    const r = await saveTicket(ops, saved, { title: 'Mine', body: 'x', status: 's-todo' }, ORIGIN)
    expect(r).toEqual({
      changed: [
        { field: 'title', was: 'New', now: 'Theirs' },
        { field: 'state', was: 'In Progress', now: 'Done' },
        { field: 'links', was: '→ ENG-7, ⊘ ENG-2, ⊘ ENG-9', now: '→ ENG-7, ⊘ ENG-2' },
      ],
    })
    expect([log.map((c) => c[0]), mutations().length]).toEqual([['view'], m])
    expect(changedSince(saved, await t.view('ENG-20', ORIGIN, true))).toHaveLength(3)
    expect(changedSince(kept, await t.view('ENG-21', ORIGIN, true))).toEqual([])
  })
})

describe('Linear create, its other teams and failures', () => {
  test('a create that fails part way returns what was created, and the error', async () => {
    let n = 0
    answer = (r) =>
      r.body.query.includes('issueCreate') && ++n === 3 ? { errors: [{ message: 'title too long' }] } : linear(r)
    const r = await tickets(MAPPED).create(
      [
        { ref: 'e', title: 'Epic', body: 'why', epic: true },
        { ref: 'a', title: 'A', body: 'do a', parent: 'e' },
        { ref: 'b', title: 'B', body: '', parent: 'ENG-1' },
      ],
      ORIGIN,
    )
    expect(r).toEqual({
      created: [
        { ref: 'e', key: 'ENG-11', url: 'https://linear.app/acme/issue/ENG-11' },
        { ref: 'a', key: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12' },
      ],
      error: 'linear: 200 title too long',
    })
  })

  test("no team mapped and no parent says where to set one; a mapped team that isn't there fails, never the parent's", async () => {
    await expect(tickets({ linear: { apiKey: LIN } }).create([{ ref: 'a', title: 'A', body: '' }])).rejects.toThrow(
      "linear: no team: set this repo's team in Settings › Trackers",
    )
    await expect(
      tickets({ linear: { apiKey: LIN }, jira: JIRA }).create([{ ref: 'a', title: 'A', body: '' }]),
    ).rejects.toThrow('which tracker?')
    const mapped: Trackers = {
      linear: { apiKey: LIN },
      repos: { 'github.com/acme/web': { tracker: 'linear', team: 'enng' } },
    }
    await expect(tickets(mapped).create([{ ref: 'a', title: 'A', body: '', parent: 'ENG-1' }], ORIGIN)).rejects.toThrow(
      'linear: no team enng',
    )
    expect(calls[0]!.body.variables).toEqual({ k: 'ENNG' })
    expect(mutations()).toEqual([])
  })

  test('every existing parent is looked up before the first write', async () => {
    await expect(
      tickets({ linear: { apiKey: LIN } }).create([
        { ref: 'a', title: 'A', body: '', parent: 'ENG-1' },
        { ref: 'b', title: 'B', body: '', parent: 'ENG-404' },
      ]),
    ).rejects.toThrow('linear: no issue ENG-404')
    expect(mutations()).toEqual([])
  })

  // The factory line's comment (runOp, as a relaying client runs it too): the repo's mapped tracker and team only.
  test("a mapped comment: nothing sent unmapped or to another team's key; the mapped team's key gets it", async () => {
    const origin = 'git@github.com:acme/app.git'
    for (const [repos, sent] of [
      [undefined, 0],
      [{ tracker: 'linear', team: 'OPS' }, 0],
      [{ tracker: 'linear', team: 'ENG' }, 2],
    ] as const) {
      calls.splice(0)
      const t = tickets({
        linear: { apiKey: LIN },
        ...(repos && { repos: { [originKey(origin)!]: repos } }),
      } as Trackers)
      await runOp(t, 'comment', { key: 'ENG-1', text: 'the document', origin, mapped: true })
      expect(calls.length).toBe(sent)
    }
  })
})

// What an agent or the app asks, checked before anything reaches a tracker (runOp's parse, serve's toServe). A message
// "no tracker is set up": the ask passed, on to no tracker.
test('the ops check each param before any write: one table of refusals', async () => {
  const t = tickets({})
  const create = (items: object[]) => runOp(t, 'create', { items } as never)
  const act = async (m: object) => parse(toServe, { id: 1, ...m }, '') // a page's ticket act, as serve reads it
  const cases: [() => Promise<unknown>, string][] = [
    [() => act({ op: 'ticket.comment', key: 'ENG-1', text: '  ' }), 'text must be'],
    [() => act({ op: 'ticket.comment', key: '../x', text: 'hi' }), 'key must be'],
    [() => act({ op: 'ticket.move', key: 'ENG-1', status: '' }), 'status must be'],
    [() => ticketAct(t, { op: 'ticket.create', title: 'x', body: '', parent: 'nope' }), 'parent must be'], // drafts'
    [() => ticketAct(t, { op: 'ticket.create', title: '', body: '' }), 'title must be'],
    [() => act({ op: 'ticket.delete', key: 'ENG-1' }), 'op must be a serve op'],
    [() => runOp(t, 'get', { key: '../x' }), 'key must be a ticket key'],
    [() => runOp(t, 'comment', { key: 'ENG-1', text: ' ' }), 'text must be'],
    [() => runOp(t, 'move', { key: 'ENG-1', state: 'canceled' as never }), 'state must be started or done'],
    [() => runOp(t, 'delete' as never, {}), 'unknown tracker op delete'],
    [() => runOp(t, 'create', {}), 'items must be 1 to 30 tickets'],
    [
      () =>
        create([
          { ref: 'a', title: 'A', body: '' },
          { ref: 'a', title: 'B', body: '' },
        ]),
      'items[1].ref must be a unique',
    ],
    [
      () =>
        create([
          { ref: 'step', title: 'A', body: '' },
          { ref: 'STEP', title: 'B', body: '' },
        ]),
      'items[1].ref must be a unique',
    ],
    [
      () =>
        create([
          { ref: 'a', title: 'A', body: '', parent: 'b' },
          { ref: 'b', title: 'B', body: '' },
        ]),
      "items[0].parent must be an earlier item's ref or a ticket key",
    ],
    // a parent naming a later or its own item's ref is refused, even shaped like a key
    [
      () =>
        create([
          { ref: 'ENG-1', title: 'A', body: '', parent: 'ENG-2' },
          { ref: 'ENG-2', title: 'B', body: '', parent: 'ENG-1' },
        ]),
      'items[0].parent must be',
    ],
    [() => create([{ ref: 'ENG-1', title: 'A', body: '', parent: 'ENG-1' }]), 'items[0].parent must be'],
    [
      () =>
        create([
          { ref: 'root', title: 'R', body: '' },
          { ref: 'c', title: 'C', body: '', parent: 'ops-3' },
          { ref: 'OPS-3', title: 'L', body: '' },
        ]),
      'items[1].parent must be',
    ],
    [
      () =>
        create([
          { ref: 'root', title: 'R', body: '' },
          { ref: 'c', title: 'C', body: '', parent: 'OPS-3' },
          { ref: 'ops-3', title: 'L', body: '' },
        ]),
      'items[1].parent must be',
    ],
    [() => create([{ ref: 'a', title: ' ', body: '' }]), 'items[0].title must be'],
    // blockedBy and relates name other items or keys, never the item itself
    [
      () => create([{ ref: 'a', title: 'A', body: '', blockedBy: ['a'] }]),
      "items[0].blockedBy must name other items' refs or ticket keys",
    ],
    [() => create([{ ref: 'a', title: 'A', body: '', relates: ['nope'] }]), 'items[0].relates must name'],
    [() => create([{ ref: 'a', title: 'A', body: '', blockedBy: 'b' }]), 'items[0].blockedBy must be up to 30'],
    [() => runOp(t, 'link', { key: 'ENG-1' }), 'give blockedBy, relates or unlink'],
    [() => runOp(t, 'link', { key: 'ENG-1', relates: ['eng-1'] }), "ENG-1 can't relate to itself"],
    [() => runOp(t, 'link', { key: 'ENG-1', unlink: ['x'] }), 'unlink must be up to 30 ticket keys'],
    [() => runOp(t, 'edit', { key: 'ENG-1' }), 'give title, body or both'],
    [() => runOp(t, 'edit', { key: 'ENG-1', title: ' ' }), 'title must be 1 to 255 characters'],
    [() => runOp(t, 'edit', { key: 'ENG-1', body: 'x'.repeat(30_001) }), 'body must be up to 30000 characters'],
    // passed: an earlier ref named in another case is that item; a later item's ref in any case, and a key
    [
      () =>
        create([
          { ref: 'TASK-1', title: 'A', body: '' },
          { ref: 's', title: 'S', body: '', parent: 'task-1' },
        ]),
      'no tracker is set up',
    ],
    [
      () =>
        create([
          { ref: 'a', title: 'A', body: '', blockedBy: ['B', 'ops-1'] },
          { ref: 'b', title: 'B', body: '' },
        ]),
      'no tracker is set up',
    ],
    [() => create([{ ref: 'a', title: 'A', body: '' }]), 'no tracker is set up'],
  ]
  const got = await Promise.all(
    cases.map(([f]) =>
      f().then(
        () => 'passed',
        (e: Error) => e.message,
      ),
    ),
  )
  expect(got.map((m, i) => [i, m.includes(cases[i]![1])])).toEqual(cases.map((_, i) => [i, true]))
  expect(calls).toEqual([])
  expect(await runOp(t, 'search', {})).toMatchObject({ tickets: [], unset: true })
})

test("onLineOf: a key's item on the line as factory.enqueue refuses it, the gate's and a finished one's free", () => {
  const of = (p: Place, report = false) => onLineOf({ ...stand(p), report })
  expect([of('build'), of('pr'), of('accept'), of('hold'), of('queued')]).toEqual([
    'build',
    'pr',
    'accept',
    'hold',
    'queued',
  ])
  expect([onLineOf(null), of('proposed'), of('deferred'), of('window'), of('kept'), of('dropped')]).toEqual([
    '',
    '',
    '',
    '',
    '',
    '',
  ])
  expect(of('accepted', true)).toBe('report') // a role's acceptance the human has yet to see
})

test('keyOf, KEY and slugOf: a branch names its key, one key shape everywhere', () => {
  expect(
    [
      'eng-123-fix-login',
      'feature/ENG-42',
      'me/eng-1-x',
      'x-7-one-letter-team',
      'plan-a-2',
      'dd/a3f9',
      'main',
      null,
    ].map(keyOf),
  ).toEqual(['ENG-123', 'ENG-42', 'ENG-1', 'X-7', 'A-2', undefined, undefined, undefined])
  // A-2: a renamed branch's -2 after a one-letter word reads as a key, the cost of one-letter teams
  // one key shape for the ticket tools and factory params alike: a one-letter team's too
  expect(['X-1', 'ENG-12', 'ENG', '1-2', 'ENG-1a'].map((k) => KEY.test(k))).toEqual([true, true, false, false, false])
  expect(slugOf({ key: 'API-7', title: 'Paginate the audit-log export: CSV & JSON!' })).toBe(
    'api-7-paginate-the-audit-log-export-csv-json',
  )
})

// The factory's criteria are the description's own list: a relation row, a comment's list or fenced code never becomes
// one; nor a Kind line. criteria and kind of each body.
test("criteria and Kind: the description's list and line only", () => {
  const t = {
    key: 'DD-35',
    title: 'Spec',
    url: 'https://x/DD-35',
    tracker: 'jira' as const,
    state: 'To Do',
    category: 'todo' as const,
    updatedAt: '',
  }
  const body = 'Kind: code\n\n## Acceptance criteria\n- a\n- [ ] b\n  more of b\n* [x] c'
  const draft = draftOf({
    ticket: t,
    body,
    blockedBy: [{ ...t, key: 'DD-44', title: 'Frame' }],
    comments: [{ author: 'A', body: '## Acceptance criteria\n- d', createdAt: '2026-11-04' }],
  })
  const fenced =
    'Goal\n\n```md\nKind: research\n\n## Acceptance criteria\n- quoted\n```\n\nKind: code\n\n## Acceptance criteria\n- real'
  const cases: [string, string[], string | undefined][] = [
    [body, ['a', 'b', 'c'], 'code'], // task lists and boxes parse
    [draft, ['a', 'b', 'c'], 'code'], // the section ends at the "Blocked by:" row; the comment's list is none
    ['## Acceptance criteria\n- a\n\nSome prose.\n- not one', ['a'], undefined],
    ['## Acceptance criteria\nDone when:\n\n- a\n- b\nAfter the list.\n- not one', ['a', 'b'], undefined], // an intro line
    ['**Acceptance criteria:**\n- a\n- b', ['a', 'b'], undefined], // a bold label
    ['__Acceptance criteria__\n1. a', ['a'], undefined],
    ['**Acceptance criteria**\n- a\n\n**Out of scope**\n- b', ['a'], undefined],
    ['Kind: code\n```\nKind: research', [], 'code'], // a fence never closed: to the end
    ['## Acceptance criteria\n- a\n```\n- b', ['a'], undefined],
    [fenced, ['real'], 'code'],
    ['```\nKind: code\n```', [], undefined],
    ['~~~\n## Acceptance criteria\n- x\n~~~', [], undefined],
    ['Goal\nKind: research\nKind: code', [], 'research'],
    ['kind of code', [], undefined],
  ]
  expect(cases.map(([b]) => [acceptanceOf(b), kindOfBody(b)])).toEqual(cases.map(([, c, k]) => [c, k]))
})

// The factory's status comment is edited in place and the brief already carries the run: it takes no comment slot.
test("draftOf drops the factory's own status comment before it keeps the last five", () => {
  const c = (body: string, i: number) => ({ author: 'A', createdAt: `2026-10-0${i}`, body })
  const status = `${STATUS_HEAD('ENG-1')}\n\nState: building`
  const comments = [1, 2, 3, 4, 5].map((i) => c(`n${i}`, i)).concat(c(status, 6))
  const ticket = {
    key: 'ENG-1',
    title: 'T',
    url: 'u',
    tracker: 'jira' as const,
    state: 'Todo',
    category: 'todo' as const,
    updatedAt: '',
  }
  const d = draftOf({ ticket, body: '', comments })
  expect(d).not.toContain('edited as it goes')
  expect(d).toContain('n1')
})

describe('trackers.json', () => {
  test("repos: keys are used as is, so a repo whose origin is another's key stays its own", () => {
    const short = { tracker: 'jira' as const, project: 'SHORT' },
      long = { tracker: 'linear' as const, team: 'LONG' }
    const ks = ['/srv/git/foo.git', '/srv/git/foo.git.git'].map((o) => originKey(o)!) // /srv/git/foo, /srv/git/foo.git
    let c = patchTrackers({}, { repos: { [ks[0]!]: short, [ks[1]!]: long } })
    expect(c.repos).toEqual({ '/srv/git/foo': short, '/srv/git/foo.git': long })
    c = patchTrackers(c, { repos: { [ks[0]!]: null } }) // Clear on the foo.git row
    expect(c.repos).toEqual({ '/srv/git/foo.git': long })
    expect(() => patchTrackers({}, { repos: { '': short } })).toThrow(/non-empty/)
    // a repo's scope: free or all; another refused, and a bad project not dropped (it would widen the query)
    expect(patchTrackers({}, { repos: { k: { tracker: 'jira', scope: 'all' } } }).repos).toEqual({
      k: { tracker: 'jira', scope: 'all' },
    })
    expect(() => patchTrackers({}, { repos: { k: { tracker: 'jira', scope: 'mine' as never } } })).toThrow(/scope/)
    expect(() =>
      patchTrackers({}, { repos: { k: { tracker: 'jira', scope: 'all', project: false as never } } }),
    ).toThrow(/project/)
  })

  test('patched, validated, shown without secrets, written 0600', () => {
    let c = patchTrackers(
      {},
      {
        linear: { apiKey: ` ${LIN} ` },
        jira: { site: 'acme.atlassian.net/', email: 'me@acme.com', token: JT },
        repos: { 'github.com/acme/web': { tracker: 'jira', project: 'API' } },
      },
    )
    expect(c.jira!.site).toBe('https://acme.atlassian.net')
    expect(Object.keys(c.repos!)).toEqual(['github.com/acme/web'])
    c = patchTrackers(c, { jira: { email: 'new@acme.com' } }) // the token stays
    expect(c.jira).toEqual({ site: 'https://acme.atlassian.net', email: 'new@acme.com', token: JT })
    expect(() => patchTrackers({}, { jira: { site: 'https://x.atlassian.net', email: 'a@b.c' } })).toThrow(/token/)
    expect(() => patchTrackers({}, { agents: 'on' as never })).toThrow()
    // the saved token never goes to another site: a new one needs its own
    expect(() => patchTrackers(c, { jira: { site: 'evil.example' } })).toThrow('a new Jira site needs its API token')
    expect(patchTrackers(c, { jira: { site: 'acme.atlassian.net' } }).jira).toEqual(c.jira)
    expect(patchTrackers(c, { jira: { site: 'b.atlassian.net', token: 'b-token' } }).jira).toEqual({
      site: 'https://b.atlassian.net',
      email: 'new@acme.com',
      token: 'b-token',
    })
    const v = trackersView(c)
    expect(v).toEqual({
      linear: { set: true },
      jira: { site: 'https://acme.atlassian.net', email: 'new@acme.com', set: true },
      repos: { 'github.com/acme/web': { tracker: 'jira', project: 'API' } },
      agents: 'relay',
    })
    expect(JSON.stringify(v)).not.toContain(LIN)
    expect(trackersView(patchTrackers(c, { linear: null, agents: 'relay' }))).toMatchObject({ agents: 'relay' })
    const f = join(dir, 'sub', 'trackers.json')
    expect(readTrackers(f)).toEqual({})
    writeTrackers(c, f)
    expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(readTrackers(f)).toEqual(c)
  })

  test('off its shape: a stray key or a bad repo map drops alone, tokens and repos survive a trackers.set', () => {
    const f = join(dir, 'odd', 'trackers.json'),
      logs: string[] = []
    const good = {
      linear: { apiKey: LIN },
      jira: JIRA,
      repos: { 'github.com/acme/web': { tracker: 'jira' as const, project: 'API' } },
    }
    writeTrackers({ ...good, stray: 1, repos: { ...good.repos, bad: { tracker: 'jira', project: false } } } as never, f)
    expect(readTrackers(f, false, (s) => logs.push(s))).toEqual(good)
    expect(logs.join()).toContain('repos.bad')
    writeTrackers(patchTrackers(readTrackers(f, true), { agents: 'off' }), f) // trackers.set's read and save
    expect(readTrackers(f)).toEqual({ ...good, agents: 'off' })
    writeFileSync(f, '{"linear":')
    expect(readTrackers(f, false, () => {})).toEqual({})
    expect(() => readTrackers(f, true)).toThrow('fix or remove it before saving trackers')
  })
})
