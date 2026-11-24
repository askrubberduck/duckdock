import { afterAll, expect, test } from 'bun:test'
import { statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { mockTickets } from './client/mock.ts'
import { readTrackers, writeTrackers } from './client/prefs.ts'
import { KEY } from './params-schema.ts'
import { originKey, type FactoryState } from './protocol.ts'
import {
  acceptanceOf,
  adfOf,
  adfToMd,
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

test("onLineOf: a key's item on the line as factory.enqueue refuses it, the gate's and a finished one's free", () => {
  const of = (state: FactoryState, report = false) => onLineOf({ state, report })
  expect([of('working'), of('pr'), of('delivered'), of('waiting-human'), of('queued')]).toEqual([
    'working',
    'pr',
    'delivered',
    'waiting-human',
    'queued',
  ])
  expect([onLineOf(null), of('proposed'), of('deferred'), of('merged'), of('kept'), of('dropped')]).toEqual([
    '',
    '',
    '',
    '',
    '',
    '',
  ])
  expect(of('accepted', true)).toBe('report') // a role's acceptance the human has yet to see
})

const dir = await mkdtemp(join(tmpdir(), 'dd-tickets-'))
afterAll(() => rm(dir, { recursive: true, force: true }))

const LIN = 'lin_api_SECRETSECRET123'
const JT = 'ATATT3xJIRASECRET456'
const cfg: Trackers = {
  linear: { apiKey: LIN },
  jira: { site: 'https://acme.atlassian.net', email: 'me@acme.com', token: JT },
}

// A fake fetch: answers by URL, records what was asked.
function fake(answer: (url: string, body: any) => unknown, status = 200) {
  const calls: { url: string; auth: string; body: any }[] = []
  const f = async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, auth: (init!.headers as Record<string, string>).Authorization!, body })
    const a = answer(url, body)
    if (a instanceof Error) throw a
    return new Response(JSON.stringify(a), { status })
  }
  return { f, calls }
}

const LIN_NODE = {
  identifier: 'ENG-1',
  title: 'Fix login',
  url: 'https://linear.app/acme/issue/ENG-1',
  branchName: 'me/eng-1-fix-login',
  priority: 2,
  updatedAt: '2026-10-02T00:00:00.000Z',
  state: { name: 'In Progress', type: 'started' },
  assignee: { name: 'Me' },
}
const JIRA_ISSUE = {
  key: 'API-7',
  fields: {
    summary: 'Paginate',
    updated: '2026-10-01T00:00:00.000+0000',
    status: { name: 'To Do', statusCategory: { key: 'new' } },
    assignee: { displayName: 'Me' },
  },
}

test('keyOf and slugOf', () => {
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

test('ADF to markdown', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Steps' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Ask ' },
          { type: 'mention', attrs: { text: '@Dana' } },
          { type: 'text', text: ' about ' },
          { type: 'text', text: 'this', marks: [{ type: 'link', attrs: { href: 'https://x.io' } }] },
          { type: 'text', text: ' and ', marks: [] },
          { type: 'text', text: 'run', marks: [{ type: 'code' }] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'one', marks: [{ type: 'strong' }] }] },
              {
                type: 'orderedList',
                content: [
                  { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'sub' }] }] },
                ],
              },
            ],
          },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] },
        ],
      },
      { type: 'codeBlock', attrs: { language: 'sh' }, content: [{ type: 'text', text: 'bun test' }] },
      { type: 'panel', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'note' }] }] },
    ],
  }
  expect(adfToMd(doc)).toBe(
    '## Steps\n\nAsk @Dana about [this](https://x.io) and `run`\n\n- **one**\n  1. sub\n- two\n\n```sh\nbun test\n```\n\nnote',
  )
  expect(adfToMd(null)).toBe('')
})

test("Linear: list normalized, filtered by the repo's team, cached 60 s; view with comments; the draft", async () => {
  const { f, calls } = fake((_, b) =>
    b.query.includes('assignedIssues')
      ? { data: { viewer: { assignedIssues: { nodes: [LIN_NODE] } } } }
      : {
          data: {
            issue: {
              ...LIN_NODE,
              parent: { identifier: 'ENG-0', title: 'Logins' },
              description: 'Body **md**',
              priorityLabel: 'High',
              createdAt: '2026-09-30',
              creator: { name: 'Ann' },
              labels: { nodes: [{ name: 'bug' }] },
              comments: {
                nodes: [
                  { body: 'later', createdAt: '2026-10-03', user: { name: 'B' } },
                  { body: 'first', createdAt: '2026-10-01', user: { name: 'A' } },
                ],
              },
            },
          },
        },
  )
  const c: Trackers = { linear: cfg.linear, repos: { 'github.com/acme/web': { tracker: 'linear', team: 'ENG' } } }
  const tk = createTickets(() => c, f)
  const r = await tk.list('git@github.com:acme/web.git')
  expect(r).toEqual({
    tickets: [
      {
        key: 'ENG-1',
        title: 'Fix login',
        url: LIN_NODE.url,
        tracker: 'linear',
        state: 'In Progress',
        category: 'started',
        assignee: 'Me',
        priority: 2,
        branch: 'me/eng-1-fix-login',
        updatedAt: LIN_NODE.updatedAt,
      },
    ],
    fetchedAt: r.fetchedAt,
  })
  expect(calls[0]!.auth).toBe(LIN) // a personal key goes bare
  expect(calls[0]!.body.variables.filter).toEqual({
    state: { type: { nin: ['completed', 'canceled'] } },
    team: { key: { eq: 'ENG' } },
  })
  await tk.list('https://github.com/acme/web')
  expect(calls.length).toBe(1) // same repo, cached
  expect((await tk.list('https://github.com/acme/web', 'nothing')).tickets).toEqual([])
  await tk.list('https://github.com/acme/web', '', true)
  expect(calls.length).toBe(2)
  const v = await tk.view('ENG-1')
  expect([v.body, v.comments.map((x) => x.author)]).toEqual(['Body **md**', ['A', 'B']])
  expect([v.priority, v.labels, v.reporter, v.createdAt, v.parent, v.parentTitle]).toEqual([
    'High',
    ['bug'],
    'Ann',
    '2026-09-30',
    'ENG-0',
    'Logins',
  ])
  expect(draftOf(v)).toBe(
    `ENG-1: Fix login\n\n${LIN_NODE.url}\n\nBody **md**\n\nComments:\n\nA (2026-10-01):\nfirst\n\nB (2026-10-03):\nlater`,
  )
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

// The listing says which tracker owns a key: views, however many, never evict it, so a key keeps going to its owner.
test('a listed key keeps its tracker past many views', async () => {
  const { f, calls } = fake((url, b) =>
    b
      ? { data: { viewer: { assignedIssues: { nodes: [LIN_NODE] } } } }
      : url.includes('/search/jql')
        ? { issues: [JIRA_ISSUE] }
        : JIRA_ISSUE,
  )
  const tk = createTickets(() => cfg, f)
  await tk.list()
  for (let i = 0; i < 600; i++) await tk.view('API-7', `https://github.com/acme/r${i}`)
  calls.length = 0
  await tk.view('API-7', undefined, true)
  expect([...new Set(calls.map((c) => new URL(c.url).host))]).toEqual(['acme.atlassian.net'])
})

test('Jira: list by JQL, Basic auth, ADF view; both trackers merge by update time', async () => {
  const { f, calls } = fake((url, b) =>
    b
      ? { data: { viewer: { assignedIssues: { nodes: [LIN_NODE] } } } }
      : url.includes('/search/jql')
        ? { issues: [JIRA_ISSUE] }
        : {
            ...JIRA_ISSUE,
            fields: {
              ...JIRA_ISSUE.fields,
              parent: { key: 'API-1', fields: { summary: 'Ops' } },
              priority: { name: 'Major' },
              labels: ['ops'],
              created: '2026-09-29T09:00:00.000+0000',
              reporter: { displayName: 'Lee' },
              description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] },
              comment: {
                comments: [
                  {
                    author: { displayName: 'Dana' },
                    created: '2026-10-01T10:00:00.000+0000',
                    body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok' }] }] },
                  },
                ],
              },
            },
          },
  )
  const tk = createTickets(() => cfg, f)
  const r = await tk.list()
  expect(r.tickets.map((x) => [x.key, x.tracker, x.category])).toEqual([
    ['ENG-1', 'linear', 'started'],
    ['API-7', 'jira', 'todo'],
  ])
  const j = calls.find((c) => c.url.includes('/search/jql'))!
  expect(new URL(j.url).searchParams.get('jql')).toBe(
    'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
  )
  expect(j.auth).toBe(`Basic ${btoa(`me@acme.com:${JT}`)}`)
  const v = await tk.view('API-7') // listed by Jira: asked there only
  expect(
    calls.some(
      (c) =>
        c.url
        === 'https://acme.atlassian.net/rest/api/3/issue/API-7?fields=summary,status,assignee,updated,description,comment,parent,issuelinks,priority,labels,created,reporter',
    ),
  ).toBe(true)
  expect([v.priority, v.labels, v.reporter, v.createdAt, v.parent, v.parentTitle]).toEqual([
    'Major',
    ['ops'],
    'Lee',
    '2026-09-29T09:00:00.000+0000',
    'API-1',
    'Ops',
  ])
  expect(new URL(calls.at(-1)!.url).searchParams.get('jql')).toBe('parent = "API-7" ORDER BY created ASC')
  expect(v.children?.map((x) => x.key)).toEqual(['API-7'])
  expect([v.ticket.url, v.body, v.comments]).toEqual([
    'https://acme.atlassian.net/browse/API-7',
    'Hi',
    [{ author: 'Dana', body: 'ok', createdAt: '2026-10-01T10:00:00.000+0000' }],
  ])
})

test('errors never carry a token; none configured is unset', async () => {
  const echo = fake(
    (url) =>
      url.includes('linear')
        ? { errors: [{ message: `bad key ${LIN}` }] }
        : new Error(`fetch failed: Basic ${btoa(`me@acme.com:${JT}`)} ${JT}`),
    401,
  )
  const tk = createTickets(() => cfg, echo.f)
  const r = await tk.list()
  expect(r.tickets).toEqual([])
  expect(r.error).toContain('linear: 401 bad key')
  expect(r.error).toContain('jira: fetch failed')
  for (const s of [LIN, JT, btoa(`me@acme.com:${JT}`)]) expect(r.error).not.toContain(s)
  await expect(tk.test('jira')).rejects.toThrow(/^jira: fetch failed: Basic \$\{secret:JIRA_BASIC\}/)
  expect(await createTickets(() => ({}), echo.f).list()).toMatchObject({ tickets: [], unset: true })
})

test("a response not of the expected shape fails as the tracker's error, naming the field", async () => {
  const { f } = fake((url) =>
    url.includes('linear')
      ? { data: { viewer: { assignedIssues: { nodes: [{ ...LIN_NODE, identifier: 7 }] } } } }
      : { issues: [{ fields: {} }] },
  )
  const r = await createTickets(() => cfg, f).list()
  expect(r.error).toContain('linear: response.data.viewer.assignedIssues.nodes[0].identifier must be a string')
  expect(r.error).toContain('jira: response.issues[0].key must be a string')
  // optional fields absent or null still map
  const ok = fake(() => ({
    data: {
      viewer: {
        assignedIssues: { nodes: [{ ...LIN_NODE, state: null, assignee: null, branchName: null, priority: null }] },
      },
    },
  }))
  expect((await createTickets(() => ({ linear: cfg.linear }), ok.f).list()).tickets).toMatchObject([
    { key: 'ENG-1', state: '', category: 'todo' },
  ])
})

test('a repo mapped to a tracker not set up says so; a Jira project scopes the default JQL', async () => {
  const { f, calls } = fake(() => ({ issues: [] }))
  const r = await createTickets(
    () => ({ linear: cfg.linear, repos: { 'github.com/acme/api': { tracker: 'jira' } } }),
    f,
  ).list('git@github.com:acme/api.git')
  expect(r).toEqual({ tickets: [], error: 'jira is mapped for this repo but not set up', fetchedAt: r.fetchedAt })
  expect(calls).toEqual([])
  // saved as Settings saves it (the origin's key), listed by another form of the same origin
  const c = patchTrackers(
    { jira: cfg.jira },
    { repos: { [originKey('git@github.com:Acme/API.git')!]: { tracker: 'jira', project: 'DD' } } },
  )
  await createTickets(() => c, f).list('https://github.com/acme/api')
  expect(new URL(calls[0]!.url).searchParams.get('jql')).toBe(
    'assignee = currentUser() AND statusCategory != Done AND project = "DD" ORDER BY updated DESC',
  )
})

test("a repo's scope widens the default query past my tickets; a bad scope is refused", async () => {
  const at = (tracker: 'jira' | 'linear', scope: 'free' | 'all') => ({
    ...cfg,
    repos: { 'github.com/acme/api': { tracker, scope, ...(tracker === 'jira' ? { project: 'DD' } : { team: 'ENG' }) } },
  })
  const { f, calls } = fake((_, b) => (b ? { data: { issues: { nodes: [LIN_NODE] } } } : { issues: [] }))
  for (const s of ['free', 'all'] as const) await createTickets(() => at('jira', s), f).list('github.com/acme/api')
  expect(calls.map((c) => new URL(c.url).searchParams.get('jql'))).toEqual([
    '(assignee = currentUser() OR assignee is EMPTY) AND statusCategory != Done AND project = "DD" ORDER BY updated DESC',
    'statusCategory != Done AND project = "DD" ORDER BY updated DESC',
  ])
  const base = { state: { type: { nin: ['completed', 'canceled'] } }, team: { key: { eq: 'ENG' } } }
  expect(
    (await createTickets(() => at('linear', 'free'), f).list('github.com/acme/api')).tickets.map((x) => x.key),
  ).toEqual(['ENG-1'])
  expect(calls[2]!.body.query).toContain('{ issues(first: 100')
  expect(calls[2]!.body.variables.filter).toEqual({
    ...base,
    or: [{ assignee: { isMe: { eq: true } } }, { assignee: { null: true } }],
  })
  await createTickets(() => at('linear', 'all'), f).list('github.com/acme/api')
  expect([calls[3]!.body.query.includes('assignedIssues'), calls[3]!.body.variables.filter]).toEqual([false, base])
  expect(patchTrackers({}, { repos: { k: { tracker: 'jira', scope: 'all' } } }).repos).toEqual({
    k: { tracker: 'jira', scope: 'all' },
  })
  expect(() => patchTrackers({}, { repos: { k: { tracker: 'jira', scope: 'mine' as never } } })).toThrow(/scope/)
  expect(() => patchTrackers({}, { repos: { k: { tracker: 'jira', scope: 'all', project: false as never } } })).toThrow(
    /project/,
  ) // not dropped, widening the query
})

test("trackers.json repos: keys are used as is, so a repo whose origin is another's key stays its own", () => {
  const short = { tracker: 'jira' as const, project: 'SHORT' },
    long = { tracker: 'linear' as const, team: 'LONG' }
  const keys = ['/srv/git/foo.git', '/srv/git/foo.git.git'].map((o) => originKey(o)!) // /srv/git/foo, /srv/git/foo.git
  let c = patchTrackers({}, { repos: { [keys[0]!]: short, [keys[1]!]: long } })
  expect(c.repos).toEqual({ '/srv/git/foo': short, '/srv/git/foo.git': long })
  c = patchTrackers(c, { repos: { [keys[0]!]: null } }) // Clear on the foo.git row
  expect(c.repos).toEqual({ '/srv/git/foo.git': long })
  expect(() => patchTrackers({}, { repos: { '': short } })).toThrow(/non-empty/)
})

test('trackers.json: patched, validated, shown without secrets, written 0600', () => {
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

test('trackers.json off its shape: a stray key or a bad repo map drops alone, tokens and repos survive a trackers.set', () => {
  const f = join(dir, 'odd', 'trackers.json'),
    logs: string[] = []
  const good = {
    linear: { apiKey: LIN },
    jira: { site: 'https://acme.atlassian.net', email: 'me@acme.com', token: JT },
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

test("Linear comment and move: the issue's id, then commentCreate / issueUpdate to the team's first state of that type", async () => {
  const states = [
    { id: 's-review', name: 'In Review', type: 'started', position: 3 },
    { id: 's-prog', name: 'In Progress', type: 'started', position: 2 },
    { id: 's-done', name: 'Done', type: 'completed', position: 5 },
  ]
  const { f, calls } = fake((_u, b) =>
    b.query.includes('commentCreate')
      ? { data: { commentCreate: { success: true, comment: { id: 'c-1' } } } }
      : b.query.includes('issueUpdate')
        ? { data: { issueUpdate: { success: true } } }
        : { data: { issue: { id: 'uuid-1', team: { states: { nodes: states } } } } },
  )
  const t = createTickets(() => ({ linear: cfg.linear }), f)
  expect(await t.comment('ENG-1', 'Done in #12')).toEqual({ id: 'linear c-1' })
  expect(calls[1]!.body).toMatchObject({ variables: { input: { issueId: 'uuid-1', body: 'Done in #12' } } })
  expect(await t.move('ENG-1', 'started')).toEqual({ state: 'In Progress' })
  expect(calls[3]!.body).toMatchObject({ variables: { id: 'uuid-1', input: { stateId: 's-prog' } } })
  expect(await t.move('ENG-1', 'done')).toEqual({ state: 'Done' })
  expect(calls.every((c) => c.auth === LIN && c.url === 'https://api.linear.app/graphql')).toBe(true)
})

test("the app's statuses and moveTo: Linear's team states in order, Jira's transitions; an id not offered is refused, nothing sent", async () => {
  const states = [
    { id: 's-done', name: 'Done', type: 'completed', position: 5 },
    { id: 's-todo', name: 'Todo', type: 'unstarted', position: 1 },
  ]
  const { f, calls } = fake((_u, b) =>
    b.query.includes('issueUpdate')
      ? { data: { issueUpdate: { success: true } } }
      : { data: { issue: { id: 'uuid-1', team: { states: { nodes: states } } } } },
  )
  const t = createTickets(() => ({ linear: cfg.linear }), f)
  expect(await t.statuses('ENG-1')).toEqual([
    { id: 's-todo', name: 'Todo', category: 'todo' },
    { id: 's-done', name: 'Done', category: 'done' },
  ])
  expect(await t.moveTo('ENG-1', 's-done')).toEqual({ state: 'Done' })
  expect(calls.at(-1)!.body).toMatchObject({ variables: { id: 'uuid-1', input: { stateId: 's-done' } } })
  const n = calls.length
  await expect(t.moveTo('ENG-1', 's-other-team')).rejects.toThrow("can't move to that status")
  expect(calls.slice(n).some((c) => String(c.body?.query).includes('issueUpdate'))).toBe(false)
  const j = fake((u) =>
    u.endsWith('/transitions')
      ? { transitions: [{ id: '31', name: 'Finish', to: { name: 'Done', statusCategory: { key: 'done' } } }] }
      : {},
  )
  const jt = createTickets(() => ({ jira: cfg.jira }), j.f)
  expect(await jt.statuses('API-7')).toEqual([{ id: '31', name: 'Done', category: 'done' }])
  expect(await jt.moveTo('API-7', '31')).toEqual({ state: 'Done' })
  expect(j.calls.at(-1)).toMatchObject({
    url: 'https://acme.atlassian.net/rest/api/3/issue/API-7/transitions',
    body: { transition: { id: '31' } },
  })
})

test('ticketAct: each param checked before anything reaches a tracker; create makes one ticket under an existing parent', async () => {
  const seen: unknown[] = []
  const t = {
    ...mockTickets(),
    comment: async (...a: unknown[]) => (seen.push(['comment', ...a]), { id: 'c' }),
    create: async (items: unknown) => (
      seen.push(['create', items]),
      { created: [{ ref: 'new', key: 'ENG-9', url: 'u' }] }
    ),
  } as never
  await expect(ticketAct(t, { op: 'ticket.comment', key: 'ENG-1', text: '  ' })).rejects.toThrow('text must be')
  await expect(ticketAct(t, { op: 'ticket.comment', key: '../x', text: 'hi' })).rejects.toThrow('key must be')
  await expect(ticketAct(t, { op: 'ticket.move', key: 'ENG-1', status: '' })).rejects.toThrow('status must be')
  await expect(ticketAct(t, { op: 'ticket.create', title: 'x', body: '', parent: 'nope' })).rejects.toThrow(
    'parent must be',
  )
  await expect(ticketAct(t, { op: 'ticket.create', title: '', body: '' })).rejects.toThrow('title must be')
  await expect(ticketAct(t, { op: 'trackers.set' } as never)).rejects.toThrow('unknown ticket act')
  expect(seen).toEqual([])
  expect(await ticketAct(t, { op: 'ticket.comment', key: 'eng-1', text: 'hi', origin: 'o' })).toEqual({ id: 'c' })
  expect(await ticketAct(t, { op: 'ticket.create', title: ' T ', body: 'b', parent: 'eng-1' })).toEqual({
    ref: 'new',
    key: 'ENG-9',
    url: 'u',
  })
  expect(seen).toEqual([
    ['comment', 'ENG-1', 'hi', 'o'],
    ['create', [{ ref: 'new', title: 'T', body: 'b', parent: 'ENG-1' }]],
  ])
})

test('Jira comment (ADF body) and move (a transition into the status category); failures name no token', async () => {
  const { f, calls } = fake((u) =>
    u.endsWith('/transitions')
      ? {
          transitions: [
            { id: '11', name: 'Start', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
            { id: '31', name: 'Finish', to: { name: 'Done', statusCategory: { key: 'done' } } },
          ],
        }
      : {},
  )
  const t = createTickets(() => ({ jira: cfg.jira }), f)
  await t.comment('API-7', 'line one\nline two\n\nnext')
  expect(calls[0]).toMatchObject({
    url: 'https://acme.atlassian.net/rest/api/3/issue/API-7/comment',
    body: { body: adfOf('line one\nline two\n\nnext') },
  })
  expect(adfToMd(adfOf('line one\nline two\n\nnext'))).toBe('line one\nline two\n\nnext')
  expect(await t.move('API-7', 'done')).toEqual({ state: 'Done' })
  expect(calls.at(-1)).toMatchObject({
    url: 'https://acme.atlassian.net/rest/api/3/issue/API-7/transitions',
    body: { transition: { id: '31' } },
  })
  const none = createTickets(() => ({ jira: cfg.jira }), fake(() => ({ transitions: [] })).f)
  await expect(none.move('API-7', 'started')).rejects.toThrow('jira: API-7 has no transition to a started status')
  const leak = createTickets(() => ({ jira: cfg.jira }), fake(() => new Error(`refused ${JT}`)).f)
  const e = await leak.comment('API-7', 'x').catch((x: Error) => x.message)
  expect(e).toContain('jira: refused')
  expect(e).not.toContain(JT)
})

test("comment with an id edits it (Linear commentUpdate, Jira PUT); one deleted, or another site's, is created anew; runOp passes the id", async () => {
  const lin = fake((_u, b) =>
    b.query.includes('commentUpdate')
      ? b.variables.id === 'gone'
        ? { errors: [{ message: 'Entity not found: Comment' }] }
        : { data: { commentUpdate: { success: true } } }
      : b.query.includes('commentCreate')
        ? { data: { commentCreate: { success: true, comment: { id: 'c-2' } } } }
        : { data: { issue: { id: 'uuid-1' } } },
  )
  const lt = createTickets(() => ({ linear: cfg.linear }), lin.f)
  expect(await runOp(lt, 'comment', { key: 'ENG-1', text: 'v2', comment: 'linear c-1' })).toEqual({ id: 'linear c-1' })
  expect(lin.calls.map((c) => c.body.variables)).toEqual([{ id: 'c-1', input: { body: 'v2' } }])
  expect(await lt.comment('ENG-1', 'v3', undefined, false, 'linear gone')).toEqual({ id: 'linear c-2' })
  expect(lin.calls.length).toBe(4) // the failed edit, the issue, the create

  const S = 'https://acme.atlassian.net',
    sent: string[] = []
  const jt = createTickets(
    () => ({ jira: cfg.jira }),
    async (url, init) => {
      sent.push(`${init?.method} ${url.replace(`${S}/rest/api/3/issue/API-7`, '')}`)
      if (/\/(404|500)$/.test(url)) return new Response('{}', { status: Number(url.slice(-3)) })
      return Response.json({ id: url.endsWith('/comment') ? '10002' : '10001' })
    },
  )
  expect(await jt.comment('API-7', 'v2', undefined, false, `${S} 10001`)).toEqual({ id: `${S} 10001` })
  expect(await jt.comment('API-7', 'v3', undefined, false, `${S} 404`)).toEqual({ id: `${S} 10002` })
  expect(await jt.comment('API-7', 'first')).toEqual({ id: `${S} 10002` })
  expect(await jt.comment('API-7', 'moved', undefined, false, 'https://old.atlassian.net 10001')).toEqual({
    id: `${S} 10002`,
  }) // never PUT onto this site's 10001
  await expect(jt.comment('API-7', 'v4', undefined, false, `${S} 500`)).rejects.toThrow('jira: 500') // only "deleted" makes a new one
  expect(sent).toEqual([
    'PUT /comment/10001',
    'PUT /comment/404',
    'POST /comment',
    'POST /comment',
    'POST /comment',
    'PUT /comment/500',
  ])
})

test('runOp checks what an agent asked: key shape, text, state, op', async () => {
  const t = createTickets(() => ({}), fake(() => ({})).f)
  await expect(runOp(t, 'get', { key: '../x' })).rejects.toThrow('key must be a ticket key')
  await expect(runOp(t, 'comment', { key: 'ENG-1', text: ' ' })).rejects.toThrow('text must be')
  await expect(runOp(t, 'move', { key: 'ENG-1', state: 'canceled' as never })).rejects.toThrow(
    'state must be started or done',
  )
  await expect(runOp(t, 'delete' as never, {})).rejects.toThrow('unknown tracker op delete')
  await expect(runOp(t, 'create', {})).rejects.toThrow('items must be 1 to 30 tickets')
  await expect(
    runOp(t, 'create', {
      items: [
        { ref: 'a', title: 'A', body: '' },
        { ref: 'a', title: 'B', body: '' },
      ],
    }),
  ).rejects.toThrow('items[1].ref must be a unique')
  await expect(
    runOp(t, 'create', {
      items: [
        { ref: 'a', title: 'A', body: '', parent: 'b' },
        { ref: 'b', title: 'B', body: '' },
      ],
    }),
  ).rejects.toThrow("items[0].parent must be an earlier item's ref or a ticket key")
  await expect(runOp(t, 'create', { items: [{ ref: 'a', title: ' ', body: '' }] })).rejects.toThrow(
    'items[0].title must be',
  )
  await expect(runOp(t, 'create', { items: [{ ref: 'a', title: 'A', body: '' }] })).rejects.toThrow(
    'no tracker is set up',
  )
  expect(await runOp(t, 'search', {})).toMatchObject({ tickets: [], unset: true })
})

test('view: cached per tracker and origin; a key Linear has does not answer for a repo mapped to Jira', async () => {
  const { f, calls } = fake((url) =>
    url.includes('linear')
      ? { data: { issue: { ...LIN_NODE, identifier: 'ENG-7', description: '', comments: { nodes: [] } } } }
      : { ...JIRA_ISSUE, key: 'ENG-7' },
  )
  const tk = createTickets(() => ({ ...cfg, repos: { 'github.com/acme/api': { tracker: 'jira' } } }), f)
  expect((await tk.view('ENG-7')).ticket.tracker).toBe('linear')
  expect((await tk.view('ENG-7', 'git@github.com:acme/api.git')).ticket.tracker).toBe('jira')
  expect(calls.map((c) => new URL(c.url).hostname)).toEqual([
    'api.linear.app',
    'acme.atlassian.net',
    'acme.atlassian.net',
  ]) // Jira: the issue and its children
})

test("Linear create: the repo's team, parents by id (an existing key looked up), a failure returns what was created", async () => {
  let n = 0
  const { f, calls } = fake((_, b) =>
    b.query.includes('teams')
      ? { data: { teams: { nodes: [{ id: 'team-eng' }] } } }
      : b.query.includes('issue(id')
        ? { data: { issue: { id: 'id-eng-1', team: { id: 'team-other' } } } }
        : ++n === 3
          ? { errors: [{ message: 'title too long' }] }
          : {
              data: {
                issueCreate: {
                  success: true,
                  issue: { id: `id-${n}`, identifier: `ENG-${10 + n}`, url: `https://l/ENG-${10 + n}` },
                },
              },
            },
  )
  const c: Trackers = {
    linear: cfg.linear,
    jira: cfg.jira,
    repos: { 'github.com/acme/web': { tracker: 'linear', team: 'ENG' } },
  }
  const r = await createTickets(() => c, f).create(
    [
      { ref: 'e', title: 'Epic', body: 'why', epic: true },
      { ref: 'a', title: 'A', body: 'do a', parent: 'e' },
      { ref: 'b', title: 'B', body: '', parent: 'ENG-1' },
    ],
    'https://github.com/acme/web',
  )
  expect(r).toEqual({
    created: [
      { ref: 'e', key: 'ENG-11', url: 'https://l/ENG-11' },
      { ref: 'a', key: 'ENG-12', url: 'https://l/ENG-12' },
    ],
    error: 'linear: 200 title too long',
  })
  const made = calls.filter((x) => x.body.query.includes('issueCreate')).map((x) => x.body.variables.input)
  expect(made).toEqual([
    { teamId: 'team-eng', title: 'Epic', description: 'why' },
    { teamId: 'team-eng', title: 'A', description: 'do a', parentId: 'id-1' },
    { teamId: 'team-eng', title: 'B', description: '', parentId: 'id-eng-1' },
  ])
})

test("Linear create with no team mapped takes the existing parent's; with neither it says where to set one", async () => {
  const { f, calls } = fake((_, b) =>
    b.query.includes('issue(id')
      ? { data: { issue: { id: 'id-eng-1', team: { id: 'team-p' } } } }
      : { data: { issueCreate: { success: true, issue: { id: 'x', identifier: 'ENG-2', url: 'u' } } } },
  )
  const tk = createTickets(() => ({ linear: cfg.linear }), f)
  expect((await tk.create([{ ref: 'a', title: 'A', body: '', parent: 'ENG-1' }])).created).toEqual([
    { ref: 'a', key: 'ENG-2', url: 'u' },
  ])
  expect(calls.at(-1)!.body.variables.input).toMatchObject({ teamId: 'team-p', parentId: 'id-eng-1' })
  await expect(tk.create([{ ref: 'a', title: 'A', body: '' }])).rejects.toThrow(
    "linear: no team: set this repo's team in Settings › Trackers",
  )
  await expect(createTickets(() => cfg, f).create([{ ref: 'a', title: 'A', body: '' }])).rejects.toThrow(
    'which tracker?',
  )
  // a mapped team that isn't there fails; the parent's never stands in for it
  const none = fake((_, b) =>
    b.query.includes('teams')
      ? { data: { teams: { nodes: [] } } }
      : { data: { issue: { id: 'id-eng-1', team: { id: 'team-p' } } } },
  )
  const mapped: Trackers = {
    linear: cfg.linear,
    repos: { 'github.com/acme/web': { tracker: 'linear', team: 'enng' } },
  }
  await expect(
    createTickets(() => mapped, none.f).create(
      [{ ref: 'a', title: 'A', body: '', parent: 'ENG-1' }],
      'https://github.com/acme/web',
    ),
  ).rejects.toThrow('linear: no team enng')
  expect(none.calls[0]!.body.variables).toEqual({ k: 'ENNG' })
})

test("Jira create: the repo's project, issue types by hierarchy, parent keys, ADF bodies", async () => {
  let n = 0
  const { f, calls } = fake((url) =>
    url.includes('createmeta')
      ? {
          issueTypes: [
            { id: '10', name: 'Epic', hierarchyLevel: 1 },
            { id: '11', name: 'Bug', hierarchyLevel: 0 },
            { id: '12', name: 'Task', hierarchyLevel: 0 },
            { id: '13', name: 'Subtask', subtask: true, hierarchyLevel: -1 },
          ],
        }
      : { key: `API-${++n}` },
  )
  const c: Trackers = { jira: cfg.jira, repos: { 'github.com/acme/web': { tracker: 'jira', project: 'API' } } }
  const r = await createTickets(() => c, f).create(
    [
      { ref: 'e', title: 'Epic', body: 'why\n\nmore', epic: true },
      { ref: 'a', title: 'A', body: '', parent: 'e' },
      { ref: 's', title: 'S', body: '', parent: 'a' },
    ],
    'https://github.com/acme/web',
  )
  expect(r).toEqual({
    created: [
      { ref: 'e', key: 'API-1', url: 'https://acme.atlassian.net/browse/API-1' },
      { ref: 'a', key: 'API-2', url: 'https://acme.atlassian.net/browse/API-2' },
      { ref: 's', key: 'API-3', url: 'https://acme.atlassian.net/browse/API-3' },
    ],
  })
  expect(calls[0]!.url).toBe('https://acme.atlassian.net/rest/api/3/issue/createmeta/API/issuetypes')
  const made = calls.slice(1).map((x) => x.body.fields)
  expect(made.map((x) => [x.issuetype.id, x.parent?.key])).toEqual([
    ['10', undefined],
    ['12', 'API-1'],
    ['13', 'API-2'],
  ])
  expect(made[0]).toMatchObject({ project: { key: 'API' }, summary: 'Epic', description: adfOf('why\n\nmore') })
  expect('description' in made[1]!).toBe(false) // an empty body sends none: Jira refuses an empty ADF doc
})

test('Jira create under existing tickets: one level under each, read from it; a misfit refused before any write', async () => {
  let n = 0
  const level = { 'API-1': 1, 'API-2': 0 } as Record<string, number>
  const { f, calls } = fake((url, b) =>
    url.includes('createmeta')
      ? {
          issueTypes: [
            { id: '10', name: 'Epic', hierarchyLevel: 1 },
            { id: '12', name: 'Task', hierarchyLevel: 0 },
            { id: '13', name: 'Subtask', hierarchyLevel: -1 },
          ],
        }
      : url.includes('fields=issuetype')
        ? { fields: { issuetype: { hierarchyLevel: level[url.match(/issue\/([^?]+)/)![1]!] } } }
        : b
          ? { key: `API-${10 + ++n}` }
          : {},
  )
  const c: Trackers = { jira: cfg.jira, repos: { 'github.com/acme/web': { tracker: 'jira', project: 'api' } } } // mapped in lower case
  const tk = createTickets(() => c, f)
  await tk.create(
    [
      { ref: 'a', title: 'A', body: '', parent: 'API-1' },
      { ref: 's', title: 'S', body: '', parent: 'API-2' },
    ],
    'https://github.com/acme/web',
  )
  expect(calls.filter((x) => x.body).map((x) => [x.body.fields.issuetype.id, x.body.fields.parent.key])).toEqual([
    ['12', 'API-1'],
    ['13', 'API-2'],
  ])
  const before = calls.length
  await expect(
    tk.create(
      [
        { ref: 'a', title: 'A', body: '' },
        { ref: 'e', title: 'E', body: '', epic: true, parent: 'API-2' },
      ],
      'https://github.com/acme/web',
    ),
  ).rejects.toThrow("jira: e can't be an epic under API-2")
  expect(calls.slice(before).some((x) => x.body)).toBe(false)
  level['OPS-3'] = 0 // a subtask can't live in another project than its parent's
  await expect(
    tk.create(
      [
        { ref: 'a', title: 'A', body: '' },
        { ref: 's', title: 'S', body: '', parent: 'OPS-3' },
      ],
      'https://github.com/acme/web',
    ),
  ).rejects.toThrow("jira: subtask s must be in OPS-3's project, not API")
  expect(calls.slice(before).some((x) => x.body)).toBe(false)
})

test("create: a parent naming a later or its own item's ref is refused, even shaped like a key", async () => {
  const t = createTickets(() => ({}), fake(() => ({})).f)
  await expect(
    runOp(t, 'create', {
      items: [
        { ref: 'ENG-1', title: 'A', body: '', parent: 'ENG-2' },
        { ref: 'ENG-2', title: 'B', body: '', parent: 'ENG-1' },
      ],
    }),
  ).rejects.toThrow('items[0].parent must be')
  await expect(
    runOp(t, 'create', { items: [{ ref: 'ENG-1', title: 'A', body: '', parent: 'ENG-1' }] }),
  ).rejects.toThrow('items[0].parent must be')
  await expect(
    runOp(t, 'create', {
      items: [
        { ref: 'root', title: 'R', body: '' },
        { ref: 'c', title: 'C', body: '', parent: 'ops-3' },
        { ref: 'OPS-3', title: 'L', body: '' },
      ],
    }),
  ).rejects.toThrow('items[1].parent must be')
  await expect(
    runOp(t, 'create', {
      items: [
        { ref: 'root', title: 'R', body: '' },
        { ref: 'c', title: 'C', body: '', parent: 'OPS-3' },
        { ref: 'ops-3', title: 'L', body: '' },
      ],
    }),
  ).rejects.toThrow('items[1].parent must be')
  await expect(
    runOp(t, 'create', {
      items: [
        { ref: 'step', title: 'A', body: '' },
        { ref: 'STEP', title: 'B', body: '' },
      ],
    }),
  ).rejects.toThrow('items[1].ref must be a unique')
  // an earlier ref named in another case is that item: the drafts pass, on to (here) no tracker
  await expect(
    runOp(t, 'create', {
      items: [
        { ref: 'TASK-1', title: 'A', body: '' },
        { ref: 's', title: 'S', body: '', parent: 'task-1' },
      ],
    }),
  ).rejects.toThrow('no tracker is set up')
})

test('Linear create looks up every existing parent before the first write', async () => {
  const { f, calls } = fake((_, b) =>
    b.query.includes('issue(id')
      ? { data: { issue: b.variables.id === 'ENG-1' ? { id: 'id-1', team: { id: 't' } } : null } }
      : { data: { issueCreate: { success: true, issue: { id: 'x', identifier: 'ENG-5', url: 'u' } } } },
  )
  await expect(
    createTickets(() => ({ linear: cfg.linear }), f).create([
      { ref: 'a', title: 'A', body: '', parent: 'ENG-1' },
      { ref: 'b', title: 'B', body: '', parent: 'ENG-404' },
    ]),
  ).rejects.toThrow('linear: no issue ENG-404')
  expect(calls.some((x) => x.body.query.includes('issueCreate'))).toBe(false)
})

test('create with both trackers and no mapping goes to the one that has the parent, with nothing listed first', async () => {
  let n = 0
  const { f, calls } = fake((url, b) =>
    url.includes('linear')
      ? { data: { issue: null } }
      : url.includes('createmeta')
        ? {
            issueTypes: [
              { id: '12', name: 'Task', hierarchyLevel: 0 },
              { id: '13', name: 'Subtask', hierarchyLevel: -1 },
            ],
          }
        : url.includes('search/jql')
          ? { issues: [] }
          : b
            ? { key: `OPS-${++n}` }
            : { ...JIRA_ISSUE, key: 'OPS-1', fields: { ...JIRA_ISSUE.fields, issuetype: { hierarchyLevel: 0 } } },
  )
  const r = await createTickets(() => cfg, f).create([{ ref: 'a', title: 'A', body: '', parent: 'OPS-1' }])
  expect(r.created.map((x) => x.key)).toEqual(['OPS-1'])
  expect(calls.find((x) => x.body?.fields)!.body.fields).toMatchObject({
    project: { key: 'OPS' },
    issuetype: { id: '13' },
    parent: { key: 'OPS-1' },
  })
  await expect(createTickets(() => cfg, f).create([{ ref: 'a', title: 'A', body: '' }])).rejects.toThrow(
    'which tracker?',
  )
  // Linear down is not Linear without it: no write goes to Jira instead
  const down = fake((url) => (url.includes('linear') ? new Error('503 upstream') : { key: 'OPS-1' }))
  await expect(
    createTickets(() => cfg, down.f).create([{ ref: 'a', title: 'A', body: '', parent: 'OPS-1' }]),
  ).rejects.toThrow('linear: 503 upstream')
  expect(down.calls.some((x) => x.url.includes('atlassian'))).toBe(false)
  // nor is a proxy's or DNS's "not found": only Linear's own GraphQL not-found counts as absent
  const dns = fake((url) => (url.includes('linear') ? new Error('Host not found') : { key: 'OPS-1' }))
  await expect(
    createTickets(() => cfg, dns.f).create([{ ref: 'a', title: 'A', body: '', parent: 'OPS-1' }]),
  ).rejects.toThrow('linear: Host not found')
  expect(dns.calls.some((x) => x.url.includes('atlassian'))).toBe(false)
  const gone = fake((url, b) =>
    url.includes('linear')
      ? { errors: [{ message: 'Entity not found: Issue', extensions: { type: 'invalid input' } }] }
      : url.includes('createmeta')
        ? { issueTypes: [{ id: '13', name: 'Subtask', hierarchyLevel: -1 }] }
        : b
          ? { key: 'OPS-2' }
          : { ...JIRA_ISSUE, key: 'OPS-1', fields: { ...JIRA_ISSUE.fields, issuetype: { hierarchyLevel: 0 } } },
  )
  expect(
    (await createTickets(() => cfg, gone.f).create([{ ref: 'a', title: 'A', body: '', parent: 'OPS-1' }])).created.map(
      (x) => x.key,
    ),
  ).toEqual(['OPS-2'])
})

test('view: Linear parent and children; the breakdown draft lists them', async () => {
  const { f } = fake(() => ({
    data: {
      issue: {
        ...LIN_NODE,
        description: 'Goal',
        parent: { identifier: 'ENG-0' },
        children: { nodes: [{ ...LIN_NODE, identifier: 'ENG-2', title: 'Part' }] },
        comments: { nodes: [] },
      },
    },
  }))
  const v = await createTickets(() => ({ linear: cfg.linear }), f).view('ENG-1')
  expect([v.parent, v.children?.map((x) => x.key)]).toEqual(['ENG-0', ['ENG-2']])
  const d = decomposeDraft(v)
  expect(d).toStartWith(
    `Break down this epic into work items.\n\n${draftOf(v)}\n\nIts tickets so far:\n- ENG-2 [In Progress] Part`,
  )
  expect(d).toContain('one ticket_create call (parent ENG-1)')
  expect(decomposeDraft()).toContain('(the epic first, epic: true)')
  expect(d).toContain('blockedBy')
  expect(d).not.toContain('Depends on')
})

test('view: relations both ways, Linear and Jira; the draft lists them', async () => {
  const lin = fake(() => ({
    data: {
      issue: {
        ...LIN_NODE,
        description: '',
        comments: { nodes: [] },
        relations: {
          nodes: [
            { id: 'r1', type: 'blocks', relatedIssue: { ...LIN_NODE, identifier: 'ENG-2' } },
            { id: 'r2', type: 'related', relatedIssue: { ...LIN_NODE, identifier: 'ENG-3' } },
            { id: 'r3', type: 'duplicate', relatedIssue: { ...LIN_NODE, identifier: 'ENG-9' } },
          ],
        },
        inverseRelations: {
          nodes: [
            {
              id: 'r4',
              type: 'blocks',
              issue: { ...LIN_NODE, identifier: 'ENG-0', title: 'Auth', state: { name: 'Todo', type: 'unstarted' } },
            },
            { id: 'r5', type: 'related', issue: { ...LIN_NODE, identifier: 'ENG-4' } },
          ],
        },
      },
    },
  }))
  const v = await createTickets(() => ({ linear: cfg.linear }), lin.f).view('ENG-1')
  expect([v.blockedBy, v.blocks, v.related].map((ts) => ts?.map((x) => x.key))).toEqual([
    ['ENG-0'],
    ['ENG-2'],
    ['ENG-3', 'ENG-4'],
  ])
  expect(draftOf(v)).toContain(
    'Blocked by:\n- ENG-0 [Todo] Auth\n\nBlocks:\n- ENG-2 [In Progress] Fix login\n\nRelated:',
  )
  const out = (key: string) => ({
    key,
    fields: { summary: key, status: { name: 'To Do', statusCategory: { key: 'new' } } },
  })
  const jr = fake((url) =>
    url.includes('search/jql')
      ? { issues: [] }
      : {
          ...JIRA_ISSUE,
          fields: {
            ...JIRA_ISSUE.fields,
            issuelinks: [
              {
                id: '1',
                type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
                inwardIssue: out('API-1'),
              },
              {
                id: '2',
                type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
                outwardIssue: out('API-2'),
              },
              { id: '3', type: { name: 'Relates' }, inwardIssue: out('API-3') },
              { id: '4', type: { name: 'Relates' }, outwardIssue: out('API-4') },
              { id: '5', type: { name: 'Cloners', outward: 'clones' }, outwardIssue: out('API-5') },
            ],
          },
        },
  )
  const j = await createTickets(() => ({ jira: cfg.jira }), jr.f).view('API-7')
  expect([j.blockedBy, j.blocks, j.related].map((ts) => ts?.map((x) => x.key))).toEqual([
    ['API-1'],
    ['API-2'],
    ['API-3', 'API-4'],
  ])
  expect(jr.calls[0]!.url).toContain('issuelinks')
})

test('Jira create: relations after every item, keys resolved, blocker as inwardIssue, a mutual relates once; a failing one returns what was made', async () => {
  let n = 0
  const { f, calls } = fake((url) =>
    url.includes('createmeta')
      ? { issueTypes: [{ id: '12', name: 'Task', hierarchyLevel: 0 }] }
      : url.endsWith('/issueLink')
        ? calls.filter((x) => x.url.endsWith('/issueLink')).length === 4
          ? { errorMessages: ['no link type'] }
          : {}
        : { key: `API-${++n}` },
  )
  const c: Trackers = { jira: cfg.jira, repos: { 'github.com/acme/web': { tracker: 'jira', project: 'API' } } }
  const tk = createTickets(() => c, f)
  const items = [
    { ref: 'a', title: 'A', body: '', blockedBy: ['b'], relates: ['b'] },
    { ref: 'b', title: 'B', body: '', relates: ['a', 'OPS-9'] },
  ]
  expect(await tk.create(items, 'https://github.com/acme/web')).toEqual({
    created: [
      { ref: 'a', key: 'API-1', url: 'https://acme.atlassian.net/browse/API-1' },
      { ref: 'b', key: 'API-2', url: 'https://acme.atlassian.net/browse/API-2' },
    ],
  })
  const links = calls.filter((x) => x.url.endsWith('/issueLink')).map((x) => x.body)
  expect(calls.findIndex((x) => x.url.endsWith('/issueLink'))).toBe(3) // after both creates
  expect(links).toEqual([
    { type: { name: 'Blocks' }, inwardIssue: { key: 'API-2' }, outwardIssue: { key: 'API-1' } }, // b blocks a: a "is blocked by" b
    { type: { name: 'Relates' }, inwardIssue: { key: 'API-1' }, outwardIssue: { key: 'API-2' } },
    { type: { name: 'Relates' }, inwardIssue: { key: 'API-2' }, outwardIssue: { key: 'OPS-9' } },
  ])
  const r = await tk.create([{ ref: 'x', title: 'X', body: '', relates: ['OPS-1'] }], 'https://github.com/acme/web')
  expect(r).toEqual({
    created: [{ ref: 'x', key: 'API-3', url: 'https://acme.atlassian.net/browse/API-3' }],
    error: 'jira: 200 no link type',
  })
})

test('Linear create: relations by issue id, the blocker as issueId, an existing key looked up', async () => {
  let n = 0
  const { f, calls } = fake((_, b) =>
    b.query.includes('teams')
      ? { data: { teams: { nodes: [{ id: 'team-eng' }] } } }
      : b.query.includes('issueRelationCreate')
        ? { data: { issueRelationCreate: { success: true } } }
        : b.query.includes('issue(id')
          ? { data: { issue: { id: `id-${b.variables.id}` } } }
          : {
              data: {
                issueCreate: { success: true, issue: { id: `id-${++n}`, identifier: `ENG-${10 + n}`, url: 'u' } },
              },
            },
  )
  const c: Trackers = { linear: cfg.linear, repos: { 'github.com/acme/web': { tracker: 'linear', team: 'ENG' } } }
  await createTickets(() => c, f).create(
    [
      { ref: 'a', title: 'A', body: '', blockedBy: ['b', 'ENG-1'] },
      { ref: 'b', title: 'B', body: '', relates: ['a'] },
    ],
    'https://github.com/acme/web',
  )
  expect(calls.filter((x) => x.body.query.includes('issueRelationCreate')).map((x) => x.body.variables.input)).toEqual([
    { issueId: 'id-2', relatedIssueId: 'id-1', type: 'blocks' },
    { issueId: 'id-ENG-1', relatedIssueId: 'id-1', type: 'blocks' },
    { issueId: 'id-2', relatedIssueId: 'id-1', type: 'related' }, // b relates a: from b
  ])
})

test('create: blockedBy and relates name other items or keys, never the item itself', async () => {
  const t = createTickets(() => ({}), fake(() => ({})).f)
  await expect(runOp(t, 'create', { items: [{ ref: 'a', title: 'A', body: '', blockedBy: ['a'] }] })).rejects.toThrow(
    "items[0].blockedBy must name other items' refs or ticket keys",
  )
  await expect(runOp(t, 'create', { items: [{ ref: 'a', title: 'A', body: '', relates: ['nope'] }] })).rejects.toThrow(
    'items[0].relates must name',
  )
  await expect(
    runOp(t, 'create', { items: [{ ref: 'a', title: 'A', body: '', blockedBy: 'b' as never }] }),
  ).rejects.toThrow('items[0].blockedBy must be up to 30')
  // a later item's ref in any case, and a key: the drafts pass, on to (here) no tracker
  await expect(
    runOp(t, 'create', {
      items: [
        { ref: 'a', title: 'A', body: '', blockedBy: ['B', 'ops-1'] },
        { ref: 'b', title: 'B', body: '' },
      ],
    }),
  ).rejects.toThrow('no tracker is set up')
  await expect(runOp(t, 'link', { key: 'ENG-1' })).rejects.toThrow('give blockedBy, relates or unlink')
  await expect(runOp(t, 'link', { key: 'ENG-1', relates: ['eng-1'] })).rejects.toThrow("ENG-1 can't relate to itself")
  await expect(runOp(t, 'link', { key: 'ENG-1', unlink: ['x'] })).rejects.toThrow('unlink must be up to 30 ticket keys')
})

test('Jira link: an existing link skipped, the blocker inward, unlink deletes blocks and relates links to those keys', async () => {
  const out = (key: string) => ({ key, fields: { summary: key } })
  const { f, calls } = fake((url) =>
    url.includes('fields=issuelinks')
      ? {
          ...JIRA_ISSUE,
          fields: {
            issuelinks: [
              { id: '1', type: { name: 'Blocks' }, inwardIssue: out('API-1') },
              { id: '2', type: { name: 'Relates' }, outwardIssue: out('API-2') },
              { id: '3', type: { name: 'Blocks' }, outwardIssue: out('API-2') },
              { id: '4', type: { name: 'Duplicate' }, outwardIssue: out('API-2') },
            ],
          },
        }
      : {},
  )
  await runOp(
    createTickets(() => ({ jira: cfg.jira }), f),
    'link',
    { key: 'api-7', blockedBy: ['API-1', 'API-5'], relates: ['API-2', 'API-6'], unlink: ['API-2'] },
  )
  expect(calls.slice(1).map((x) => [x.url.replace(cfg.jira!.site, ''), x.body])).toEqual([
    [
      '/rest/api/3/issueLink',
      { type: { name: 'Blocks' }, inwardIssue: { key: 'API-5' }, outwardIssue: { key: 'API-7' } },
    ],
    [
      '/rest/api/3/issueLink',
      { type: { name: 'Relates' }, inwardIssue: { key: 'API-7' }, outwardIssue: { key: 'API-6' } },
    ],
    ['/rest/api/3/issueLink/2', undefined],
    ['/rest/api/3/issueLink/3', undefined],
  ])
})

test('Jira replies with a null or empty body: a 2xx is success, any other status an error naming it', async () => {
  const at = (body: string, status: number) =>
    createTickets(
      () => ({ jira: cfg.jira }),
      async (url) =>
        url.includes('fields=issuelinks')
          ? Response.json({ ...JIRA_ISSUE, fields: { issuelinks: [] } })
          : new Response(body, { status }),
    )
  for (const body of ['null', '']) {
    expect(await runOp(at(body, 201), 'link', { key: 'API-7', blockedBy: ['API-5'] })).toEqual({})
    await expect(runOp(at(body, 500), 'link', { key: 'API-7', blockedBy: ['API-5'] })).rejects.toThrow('jira: 500')
  }
})

test('Linear link: existing relations skipped, others by id, unlink deletes relations either way', async () => {
  const { f, calls } = fake((_, b) =>
    b.query.includes('relations')
      ? {
          data: {
            issue: {
              id: 'id-self',
              relations: { nodes: [{ id: 'r1', type: 'related', relatedIssue: { ...LIN_NODE, identifier: 'ENG-2' } }] },
              inverseRelations: {
                nodes: [
                  { id: 'r2', type: 'blocks', issue: { ...LIN_NODE, identifier: 'ENG-3' } },
                  { id: 'r3', type: 'related', issue: { ...LIN_NODE, identifier: 'ENG-4' } },
                ],
              },
            },
          },
        }
      : b.query.includes('issue(id')
        ? { data: { issue: { id: `id-${b.variables.id}` } } }
        : { data: { issueRelationCreate: { success: true }, issueRelationDelete: { success: true } } },
  )
  await createTickets(() => ({ linear: cfg.linear }), f).link('ENG-1', {
    blockedBy: ['ENG-3', 'ENG-5'],
    relates: ['ENG-4'],
    unlink: ['ENG-2', 'ENG-3'],
  })
  expect(calls.filter((x) => x.body.query.startsWith('mutation')).map((x) => x.body.variables)).toEqual([
    { input: { issueId: 'id-ENG-5', relatedIssueId: 'id-self', type: 'blocks' } },
    { id: 'r1' },
    { id: 'r2' },
  ])
})

// The factory line's comment (runOp, as a relaying client runs it too): the repo's mapped tracker and team only.
test("a mapped comment: nothing sent unmapped or to another team's key; the mapped team's key gets it", async () => {
  const origin = 'git@github.com:acme/app.git'
  const { f, calls } = fake((_, b) => ({
    data: b.query.includes('commentCreate') ? { commentCreate: { success: true } } : { issue: { id: 'u1' } },
  }))
  for (const [repos, sent] of [
    [undefined, 0],
    [{ tracker: 'linear', team: 'OPS' }, 0],
    [{ tracker: 'linear', team: 'ENG' }, 2],
  ] as const) {
    calls.length = 0
    const t = createTickets(
      () => ({ linear: { apiKey: LIN }, ...(repos && { repos: { [originKey(origin)!]: repos } }) }) as Trackers,
      f,
    )
    await runOp(t, 'comment', { key: 'ENG-1', text: 'the document', origin, mapped: true })
    expect(calls.length).toBe(sent)
  }
})

// The factory's criteria are the description's own list: a relation row or a comment after it never becomes one.
test("criteria: the description's list only, not its blocker rows or a comment's list; task lists and boxes parse", () => {
  const t = {
    key: 'DD-35',
    title: 'Spec',
    url: 'https://x/DD-35',
    tracker: 'jira' as const,
    state: 'To Do',
    category: 'todo' as const,
    updatedAt: '',
  }
  const v = {
    ticket: t,
    body: 'Kind: code\n\n## Acceptance criteria\n- a\n- [ ] b\n  more of b\n* [x] c',
    blockedBy: [{ ...t, key: 'DD-44', title: 'Frame' }],
    comments: [{ author: 'A', body: '## Acceptance criteria\n- d', createdAt: '2026-11-04' }],
  }
  expect(acceptanceOf(v.body)).toEqual(['a', 'b', 'c'])
  expect(acceptanceOf(draftOf(v))).toEqual(['a', 'b', 'c']) // the section ends at the "Blocked by:" row
  expect(acceptanceOf('## Acceptance criteria\n- a\n\nSome prose.\n- not one')).toEqual(['a'])
  const jira = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Acceptance criteria' }] },
      {
        type: 'taskList',
        content: [
          { type: 'taskItem', attrs: { state: 'TODO' }, content: [{ type: 'text', text: 'one' }] },
          { type: 'taskItem', attrs: { state: 'DONE' }, content: [{ type: 'text', text: 'two' }] },
        ],
      },
    ],
  }
  expect(adfToMd(jira)).toBe('## Acceptance criteria\n\n- [ ] one\n- [x] two')
  expect(acceptanceOf(adfToMd(jira))).toEqual(['one', 'two'])
  expect([kindOfBody(v.body), kindOfBody('Goal\nKind: research\nKind: code'), kindOfBody('kind of code')]).toEqual([
    'code',
    'research',
    undefined,
  ])
})

test('criteria: an intro line before the list, a bold label; fenced code is no criterion and no Kind', () => {
  expect(acceptanceOf('## Acceptance criteria\nDone when:\n\n- a\n- b\nAfter the list.\n- not one')).toEqual(['a', 'b'])
  expect(acceptanceOf('**Acceptance criteria:**\n- a\n- b')).toEqual(['a', 'b'])
  expect(acceptanceOf('__Acceptance criteria__\n1. a')).toEqual(['a'])
  expect(acceptanceOf('**Acceptance criteria**\n- a\n\n**Out of scope**\n- b')).toEqual(['a'])
  expect([
    kindOfBody('Kind: code\n```\nKind: research'),
    acceptanceOf('## Acceptance criteria\n- a\n```\n- b'),
  ]).toEqual(['code', ['a']]) // a fence never closed: to the end
  const fenced =
    'Goal\n\n```md\nKind: research\n\n## Acceptance criteria\n- quoted\n```\n\nKind: code\n\n## Acceptance criteria\n- real'
  expect([kindOfBody(fenced), acceptanceOf(fenced)]).toEqual(['code', ['real']])
  expect([kindOfBody('```\nKind: code\n```'), acceptanceOf('~~~\n## Acceptance criteria\n- x\n~~~')]).toEqual([
    undefined,
    [],
  ])
})

const EDITED =
  'Kind: code\n\nWhen a PR opens, the item moves to pr.\n\n## Acceptance criteria\n- a moved head starts a new review\n- a hostd test covers it'

test("edit, Linear: issueUpdate on the issue's id with title and description; one of them alone sends only it", async () => {
  let desc = 'old',
    title = 'Old'
  const { f, calls } = fake((_u, b) => {
    if (b.query.includes('issueUpdate')) {
      ;({ title = title, description: desc = desc } = b.variables.input)
      return { data: { issueUpdate: { success: true } } }
    }
    if (b.query.includes('description'))
      return { data: { issue: { ...LIN_NODE, title, description: desc, comments: { nodes: [] } } } }
    return { data: { issue: { id: 'uuid-1' } } }
  })
  const t = createTickets(() => ({ linear: cfg.linear }), f)
  expect(await runOp(t, 'edit', { key: 'eng-1', title: ' New ', body: EDITED })).toEqual({})
  expect(calls.at(-1)!.body).toMatchObject({
    variables: { id: 'uuid-1', input: { title: 'New', description: EDITED } },
  })
  const v = await t.view('ENG-1')
  expect([v.ticket.title, kindOfBody(v.body), acceptanceOf(v.body)]).toEqual([
    'New',
    'code',
    ['a moved head starts a new review', 'a hostd test covers it'],
  ])
  await runOp(t, 'edit', { key: 'ENG-1', body: 'x' })
  expect(calls.at(-1)!.body.variables.input).toEqual({ description: 'x' })
})

test("edit, Jira: PUT the issue's summary and its description as ADF; read back, Kind and criteria parse", async () => {
  let fields: any = { ...JIRA_ISSUE.fields, description: adfOf('old') }
  const { f, calls } = fake((u, b) => {
    if (b) return ((fields = { ...fields, ...b.fields }), null) // the PUT (Jira answers 204)
    return u.includes('/search/jql') ? { issues: [] } : { key: 'API-7', fields }
  })
  const t = createTickets(() => ({ jira: cfg.jira }), f)
  await runOp(t, 'edit', { key: 'API-7', title: 'Paginate by cursor', body: EDITED })
  const put = calls.find((c) => c.body)!
  expect(put.url).toBe('https://acme.atlassian.net/rest/api/3/issue/API-7')
  expect(put.body).toEqual({ fields: { summary: 'Paginate by cursor', description: adfOf(EDITED) } })
  const v = await t.view('API-7')
  expect([v.ticket.title, v.body, kindOfBody(v.body), acceptanceOf(v.body).length]).toEqual([
    'Paginate by cursor',
    EDITED,
    'code',
    2,
  ])
  await runOp(t, 'edit', { key: 'API-7', title: 'T' })
  expect(calls.at(-1)!.body).toEqual({ fields: { summary: 'T' } })
})

test('edit: the ticket changed in the tracker since its question refuses and writes nothing; unchanged, it writes', async () => {
  const { f, calls } = fake((u, b) =>
    b
      ? null
      : u.includes('/search/jql')
        ? { issues: [] }
        : { key: 'API-7', fields: { ...JIRA_ISSUE.fields, description: adfOf('now') } },
  )
  const t = createTickets(() => ({ jira: cfg.jira }), f)
  await expect(
    runOp(t, 'edit', { key: 'API-7', body: 'mine', was: { title: 'Paginate', body: 'then' } }),
  ).rejects.toThrow('API-7 changed in the tracker since the question was asked')
  await expect(
    runOp(t, 'edit', { key: 'API-7', body: 'mine', was: { title: 'Paginate?', body: 'now' } }),
  ).rejects.toThrow('changed in the tracker since')
  expect(calls.some((c) => c.body)).toBe(false)
  await runOp(t, 'edit', { key: 'API-7', body: 'mine', was: { title: 'Paginate', body: 'now' } })
  expect(calls.at(-1)!.body).toEqual({ fields: { description: adfOf('mine') } })
})

test('runOp edit checks title and body', async () => {
  const t = createTickets(() => ({}), fake(() => ({})).f)
  await expect(runOp(t, 'edit', { key: 'ENG-1' })).rejects.toThrow('give title, body or both')
  await expect(runOp(t, 'edit', { key: 'ENG-1', title: ' ' })).rejects.toThrow('title must be 1 to 255 characters')
  await expect(runOp(t, 'edit', { key: 'ENG-1', body: 'x'.repeat(30_001) })).rejects.toThrow(
    'body must be up to 30000 characters',
  )
})
