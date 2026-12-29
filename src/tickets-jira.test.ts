import { beforeEach, describe, expect, test } from 'bun:test'

import { fakeFetch, type Req } from './hostd/hostd-harness.ts'
import { originKey } from './protocol.ts'
import { runOp } from './tickets-acts.ts'
import { patchTrackers } from './tickets-config.ts'
import { trackerPace } from './tickets-port.ts'
import { acceptanceOf, adfOf, adfToMd, createTickets, kindOfBody, type Trackers } from './tickets.ts'
const LIN = 'lin_api_SECRETSECRET123'
const JT = 'ATATT3xJIRASECRET456'
const S = 'https://acme.atlassian.net'
const JIRA = { site: S, email: 'me@acme.com', token: JT }
const BOTH: Trackers = { linear: { apiKey: LIN }, jira: JIRA }
const ORIGIN = 'https://github.com/acme/web'
const MAPPED: Trackers = { jira: JIRA, repos: { 'github.com/acme/web': { tracker: 'jira', project: 'api' } } }
// both, neither by a team or project: a key says nothing of its tracker
const LOOSE: Trackers = { ...BOTH, repos: { 'github.com/acme/web': [{ tracker: 'linear' }, { tracker: 'jira' }] } }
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
const STATUS = { new: 'To Do', indeterminate: 'In Progress', done: 'Done' } as const
type Cat = keyof typeof STATUS
const TRANSITIONS: Record<Cat, { id: string; name: string; to: Cat }[]> = {
  new: [
    { id: '11', name: 'Start', to: 'indeterminate' },
    { id: '31', name: 'Finish', to: 'done' },
  ],
  indeterminate: [{ id: '31', name: 'Finish', to: 'done' }],
  done: [],
}
type Issue = {
  summary: string
  cat: Cat
  level: number
  assignee?: string
  updated: string
  created?: string
  priority?: string
  labels?: string[]
  reporter?: string
  description: unknown
  parent?: string
  comments: { id: string; author: string; created: string; body: unknown }[]
}
let issues = new Map<string, Issue>(),
  links: { id: string; type: string; inward: string; outward: string }[] = [],
  made = 10,
  answer: ((r: Req) => unknown) | null = null
const put = (key: string, summary: string, o: Partial<Issue> = {}) =>
  issues.set(key, {
    summary,
    cat: 'new',
    level: 0,
    updated: '2026-10-01T00:00:00.000+0000',
    description: null,
    comments: [],
    ...o,
  })
function seed() {
  issues = new Map()
  ;((made = 10), (answer = null))
  put('API-7', 'Paginate', {
    assignee: 'Me',
    priority: 'Major',
    labels: ['ops'],
    created: '2026-09-29T09:00:00.000+0000',
    reporter: 'Lee',
    description: adfOf('Hi'),
    parent: 'API-1',
    comments: [{ id: '10000', author: 'Dana', created: '2026-10-01T10:00:00.000+0000', body: adfOf('ok') }],
  })
  put('API-1', 'Ops', { level: 1 })
  for (const k of ['API-2', 'API-3', 'API-4', 'API-5', 'API-6', 'OPS-3', 'OPS-9']) put(k, k)
  const l = (id: string, type: string, inward: string, outward: string) => ({ id, type, inward, outward })
  links = [
    l('1', 'Blocks', 'API-1', 'API-7'),
    l('2', 'Blocks', 'API-7', 'API-2'),
    l('3', 'Relates', 'API-3', 'API-7'),
    l('4', 'Relates', 'API-7', 'API-4'),
    l('5', 'Cloners', 'API-7', 'API-5'),
    l('6', 'Duplicate', 'API-7', 'API-2'),
    l('7', 'Relates', 'API-7', 'API-2'),
  ]
}
const LINK_TYPES: Record<string, object> = {
  Blocks: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  Relates: { name: 'Relates', inward: 'relates to', outward: 'relates to' },
  Cloners: { name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
  Duplicate: { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
}
const brief = (key: string) => {
  const i = issues.get(key)!
  return {
    key,
    fields: {
      summary: i.summary,
      updated: i.updated,
      ...(i.created && { created: i.created }),
      status: { name: STATUS[i.cat], statusCategory: { key: i.cat } },
      assignee: i.assignee ? { displayName: i.assignee } : null,
    },
  }
}
const issuelinks = (key: string) =>
  links.flatMap((x): object[] =>
    x.inward === key
      ? [{ id: x.id, type: LINK_TYPES[x.type], outwardIssue: brief(x.outward) }]
      : x.outward === key
        ? [{ id: x.id, type: LINK_TYPES[x.type], inwardIssue: brief(x.inward) }]
        : [],
  )
const none = () => new Response(null, { status: 204 })
function jira({ url, method, body }: Req): unknown {
  const u = new URL(url),
    p = u.pathname.replace('/rest/api/3', '')
  if (p === '/search/jql') {
    const jql = u.searchParams.get('jql')!,
      parent = /^parent = "([^"]+)"/.exec(jql)?.[1],
      project = /project = "([^"]+)"/.exec(jql)?.[1]?.toUpperCase()
    const keys = [...issues.keys()].filter((k) =>
      parent
        ? issues.get(k)!.parent === parent
        : issues.get(k)!.assignee === 'Me'
          && issues.get(k)!.cat !== 'done'
          && (!project || k.startsWith(`${project}-`)),
    )
    return { issues: keys.map(brief) }
  }
  if (p === '/myself') return { displayName: 'Me' }
  if (p.startsWith('/issue/createmeta/'))
    return {
      issueTypes: [
        { id: '10', name: 'Epic', hierarchyLevel: 1 },
        { id: '11', name: 'Bug', hierarchyLevel: 0 },
        { id: '12', name: 'Task', hierarchyLevel: 0 },
        { id: '13', name: 'Subtask', subtask: true, hierarchyLevel: -1 },
      ],
    }
  if (p === '/issue' && method === 'POST') {
    const f = body.fields,
      key = `${f.project.key}-${++made}`
    put(key, f.summary, {
      description: f.description ?? null,
      level: { '10': 1, '12': 0, '13': -1 }[f.issuetype.id as string],
      ...(f.parent && { parent: f.parent.key }),
    })
    return { id: String(10_000 + made), key, self: `${S}/rest/api/3/issue/${key}` }
  }
  if (p === '/issueLink' && method === 'POST') {
    links.push({
      id: String(100 + ++made),
      type: body.type.name,
      inward: body.inwardIssue.key,
      outward: body.outwardIssue.key,
    })
    return new Response(null, { status: 201 })
  }
  if (p.startsWith('/issueLink/') && method === 'DELETE')
    return ((links = links.filter((x) => x.id !== p.slice('/issueLink/'.length))), none())
  const m = /^\/issue\/([^/]+)(\/.*)?$/.exec(p)
  const key = decodeURIComponent(m?.[1] ?? ''),
    rest = m?.[2] ?? '',
    i = issues.get(key)
  if (!i)
    return Response.json(
      { errorMessages: ['Issue does not exist or you do not have permission to see it.'] },
      { status: 404 },
    )
  if (rest === '/transitions' && method === 'GET')
    return {
      transitions: TRANSITIONS[i.cat].map((x) => ({
        id: x.id,
        name: x.name,
        to: { name: STATUS[x.to], statusCategory: { key: x.to } },
      })),
    }
  if (rest === '/transitions')
    return ((i.cat = TRANSITIONS[i.cat].find((x) => x.id === body.transition.id)!.to), none())
  if (rest === '/comment' && method === 'POST') {
    const id = String(10_000 + ++made)
    i.comments.push({ id, author: 'Me', created: '2026-10-09T00:00:00.000+0000', body: body.body })
    return { id, body: body.body }
  }
  if (rest.startsWith('/comment/') && method === 'PUT') {
    const id = rest.slice('/comment/'.length),
      c = i.comments.find((x) => x.id === id)
    if (id === '500') return new Response('{}', { status: 500 }) // the site down
    if (!c) return Response.json({ errorMessages: ['Can not find a comment for the id'] }, { status: 404 })
    c.body = body.body
    return { id, body: body.body }
  }
  if (rest === '' && method === 'PUT') {
    if (body.fields.summary !== undefined) i.summary = body.fields.summary
    if (body.fields.description !== undefined) i.description = body.fields.description
    return none()
  }
  if (rest === '' && method === 'GET') {
    const fields = u.searchParams.get('fields')
    if (fields === 'issuetype') return { key, fields: { issuetype: { hierarchyLevel: i.level } } }
    if (fields === 'issuelinks') return { key, fields: { issuelinks: issuelinks(key) } }
    return {
      key,
      fields: {
        ...brief(key).fields,
        description: i.description,
        comment: {
          comments: i.comments.map((c) => ({ author: { displayName: c.author }, created: c.created, body: c.body })),
        },
        ...(i.parent && { parent: { key: i.parent, fields: { summary: issues.get(i.parent)!.summary } } }),
        ...(i.priority && { priority: { name: i.priority } }),
        labels: i.labels ?? [],
        ...(i.reporter && { reporter: { displayName: i.reporter } }),
        issuelinks: issuelinks(key),
      },
    }
  }
  return Response.json({ errorMessages: [`the fake has no ${method} ${p}`] }, { status: 400 })
}
const calls = fakeFetch(/^https:\/\/(acme\.atlassian\.net|api\.linear\.app)\//, (r) => (answer ? answer(r) : jira(r)))
beforeEach(seed)
const tickets = (c: Trackers) => createTickets(() => c)
const keys = (ts?: { key: string }[]) => ts?.map((x) => x.key)
const path = (c: Req) => c.url.replace(`${S}/rest/api/3`, '')
const writes = () => calls.filter((c) => c.method !== 'GET')
const EDITED =
  'Kind: code\n\nWhen a PR opens, the item moves to pr.\n\n## Acceptance criteria\n- a moved head starts a new review\n- a hostd test covers it'
describe('a Jira ticket from the list to its links', () => {
  test('list, view, create under parents with links, comment, edit (a stale one refused), move, link', async () => {
    const t = tickets(MAPPED)
    const listed = (await t.list(ORIGIN)).tickets
    expect(listed.map((x) => [x.key, x.tracker, x.category])).toEqual([['API-7', 'jira', 'todo']])
    expect(calls[0]!.auth).toBe(`Basic ${btoa(`me@acme.com:${JT}`)}`)
    expect(new URL(calls.at(-1)!.url).searchParams.get('jql')).toBe(
      'assignee = currentUser() AND statusCategory != Done AND project = "api" ORDER BY updated DESC',
    )
    calls.splice(0)
    const v = await t.view('API-7')
    expect(calls.map((c) => c.url)).toContain(
      `${S}/rest/api/3/issue/API-7?fields=summary,status,assignee,updated,description,comment,parent,issuelinks,priority,labels,created,reporter`,
    )
    expect(new URL(calls.at(-1)!.url).searchParams.get('jql')).toBe('parent = "API-7" ORDER BY created ASC')
    expect([v.priority, v.labels, v.reporter, v.createdAt, v.parent, v.parentTitle]).toEqual([
      'Major',
      ['ops'],
      'Lee',
      '2026-09-29T09:00:00.000+0000',
      'API-1',
      'Ops',
    ])
    expect([v.ticket.url, v.body, v.comments]).toEqual([
      `${S}/browse/API-7`,
      'Hi',
      [{ author: 'Dana', body: 'ok', createdAt: '2026-10-01T10:00:00.000+0000' }],
    ])
    expect([v.blockedBy, v.blocks, v.related].map(keys)).toEqual([['API-1'], ['API-2'], ['API-3', 'API-4', 'API-2']])
    calls.splice(0)
    expect(
      await t.create(
        [
          { ref: 'e', title: 'Epic', body: 'why\n\nmore', epic: true },
          { ref: 'a', title: 'A', body: '', parent: 'e' },
          { ref: 's', title: 'S', body: '', parent: 'a' },
        ],
        ORIGIN,
      ),
    ).toEqual({
      created: [
        { ref: 'e', key: 'API-11', url: `${S}/browse/API-11` },
        { ref: 'a', key: 'API-12', url: `${S}/browse/API-12` },
        { ref: 's', key: 'API-13', url: `${S}/browse/API-13` },
      ],
    })
    expect(calls[0]!.url).toBe(`${S}/rest/api/3/issue/createmeta/API/issuetypes`)
    const tree = writes().map((x) => x.body.fields)
    expect(tree.map((x) => [x.issuetype.id, x.parent?.key])).toEqual([
      ['10', undefined],
      ['12', 'API-11'],
      ['13', 'API-12'],
    ])
    expect(tree[0]).toMatchObject({ project: { key: 'API' }, summary: 'Epic', description: adfOf('why\n\nmore') })
    expect('description' in tree[1]!).toBe(false) // an empty body sends none: Jira refuses an empty ADF doc
    expect(keys((await t.view('API-11')).children)).toEqual(['API-12'])
    calls.splice(0)
    await t.create(
      [
        { ref: 'a', title: 'A', body: '', parent: 'API-1' },
        { ref: 's', title: 'S', body: '', parent: 'API-2' },
      ],
      ORIGIN,
    )
    expect(writes().map((x) => [x.body.fields.issuetype.id, x.body.fields.parent.key])).toEqual([
      ['12', 'API-1'],
      ['13', 'API-2'],
    ])
    calls.splice(0)
    await expect(
      t.create(
        [
          { ref: 'a', title: 'A', body: '' },
          { ref: 'e', title: 'E', body: '', epic: true, parent: 'API-2' },
        ],
        ORIGIN,
      ),
    ).rejects.toThrow("jira: e can't be an epic under API-2")
    await expect(
      t.create(
        [
          { ref: 'a', title: 'A', body: '' },
          { ref: 's', title: 'S', body: '', parent: 'OPS-3' },
        ],
        ORIGIN,
      ),
    ).rejects.toThrow("jira: subtask s must be in OPS-3's project, not API")
    expect(writes()).toEqual([])
    calls.splice(0)
    expect(
      await t.create(
        [
          { ref: 'a', title: 'A', body: '', blockedBy: ['b'], relates: ['b'] },
          { ref: 'b', title: 'B', body: '', relates: ['a', 'OPS-9'] },
        ],
        ORIGIN,
      ),
    ).toEqual({
      created: [
        { ref: 'a', key: 'API-16', url: `${S}/browse/API-16` },
        { ref: 'b', key: 'API-17', url: `${S}/browse/API-17` },
      ],
    })
    expect(calls.findIndex((x) => x.url.endsWith('/issueLink'))).toBe(3) // after both creates
    expect(calls.filter((x) => x.url.endsWith('/issueLink')).map((x) => x.body)).toEqual([
      { type: { name: 'Blocks' }, inwardIssue: { key: 'API-17' }, outwardIssue: { key: 'API-16' } }, // b blocks a: a "is blocked by" b
      { type: { name: 'Relates' }, inwardIssue: { key: 'API-16' }, outwardIssue: { key: 'API-17' } },
      { type: { name: 'Relates' }, inwardIssue: { key: 'API-17' }, outwardIssue: { key: 'OPS-9' } },
    ])
    expect(keys((await t.view('API-16')).blockedBy)).toEqual(['API-17'])
    calls.splice(0)
    expect(await t.comment('API-7', 'line one\nline two\n\nnext')).toEqual({ id: `${S} 10021` })
    expect(calls[0]).toMatchObject({
      url: `${S}/rest/api/3/issue/API-7/comment`,
      body: { body: adfOf('line one\nline two\n\nnext') },
    })
    expect(await runOp(t, 'comment', { key: 'API-7', text: 'v2', comment: `${S} 10021` })).toEqual({ id: `${S} 10021` })
    expect(await t.comment('API-7', 'v3', undefined, undefined, false, `${S} 404`)).toEqual({ id: `${S} 10022` })
    expect(await t.comment('API-7', 'moved', undefined, undefined, false, 'https://old.atlassian.net 10000')).toEqual({
      id: `${S} 10023`,
    }) // never PUT onto this site's 10000
    await expect(t.comment('API-7', 'v4', undefined, undefined, false, `${S} 500`)).rejects.toThrow('jira: 500')
    expect(calls.map((c) => `${c.method} ${path(c).replace('/issue/API-7', '')}`)).toEqual([
      'POST /comment',
      'PUT /comment/10021',
      'PUT /comment/404',
      'POST /comment',
      'POST /comment',
      'PUT /comment/500',
    ])
    expect((await t.view('API-7', undefined, true)).comments.map((c) => c.body)).toEqual(['ok', 'v2', 'v3', 'moved'])
    calls.splice(0)
    await runOp(t, 'edit', { key: 'API-7', title: 'Paginate by cursor', body: EDITED })
    const put = writes()[0]!
    expect(put.url).toBe(`${S}/rest/api/3/issue/API-7`)
    expect(put.body).toEqual({ fields: { summary: 'Paginate by cursor', description: adfOf(EDITED) } })
    const ed = await t.view('API-7', undefined, true)
    expect([ed.ticket.title, ed.body, kindOfBody(ed.body), acceptanceOf(ed.body).length]).toEqual([
      'Paginate by cursor',
      EDITED,
      'code',
      2,
    ])
    await runOp(t, 'edit', { key: 'API-7', title: 'T' })
    expect(writes().at(-1)!.body).toEqual({ fields: { summary: 'T' } })
    calls.splice(0)
    await expect(runOp(t, 'edit', { key: 'API-7', body: 'mine', was: { title: 'T', body: 'then' } })).rejects.toThrow(
      'API-7 changed in the tracker since the question was asked',
    )
    await expect(runOp(t, 'edit', { key: 'API-7', body: 'mine', was: { title: 'T?', body: EDITED } })).rejects.toThrow(
      'changed in the tracker since',
    )
    expect(writes()).toEqual([])
    await runOp(t, 'edit', { key: 'API-7', body: 'mine', was: { title: 'T', body: EDITED } })
    expect(writes().at(-1)!.body).toEqual({ fields: { description: adfOf('mine') } })
    expect(await t.statuses('API-7')).toEqual([
      { id: '11', name: 'In Progress', category: 'started' },
      { id: '31', name: 'Done', category: 'done' },
    ])
    expect(await t.moveTo('API-7', '11')).toEqual({ state: 'In Progress' })
    expect(await t.move('API-7', 'done')).toEqual({ state: 'Done' })
    expect(calls.at(-1)).toMatchObject({
      url: `${S}/rest/api/3/issue/API-7/transitions`,
      body: { transition: { id: '31' } },
    })
    await expect(t.move('API-7', 'started')).rejects.toThrow('jira: API-7 has no transition to a started status')
    expect((await t.view('API-7', undefined, true)).ticket.state).toBe('Done')
    calls.splice(0)
    await runOp(t, 'link', {
      key: 'api-7',
      blockedBy: ['API-1', 'API-5'],
      relates: ['API-2', 'API-6'],
      unlink: ['API-2'],
    })
    expect(writes().map((x) => [path(x), x.body])).toEqual([
      ['/issueLink', { type: { name: 'Blocks' }, inwardIssue: { key: 'API-5' }, outwardIssue: { key: 'API-7' } }],
      ['/issueLink', { type: { name: 'Relates' }, inwardIssue: { key: 'API-7' }, outwardIssue: { key: 'API-6' } }],
      ['/issueLink/2', undefined],
      ['/issueLink/7', undefined],
    ])
    const after = await t.view('API-7', undefined, true)
    expect([after.blockedBy, after.blocks, after.related].map(keys)).toEqual([
      ['API-1', 'API-5'],
      undefined,
      ['API-3', 'API-4', 'API-6'],
    ])
  })
  test('links after the creates: a refused one is named and the rest are made; an outage stops there', async () => {
    let status = 400
    const no = () => Response.json({ errorMessages: ['no link type'] }, { status })
    answer = (r) => (r.url.endsWith('/issueLink') && r.body.type.name === 'Blocks' ? no() : jira(r))
    const x = { ref: 'x', title: 'X', body: '', blockedBy: ['OPS-1', 'OPS-2'], relates: ['OPS-3'] }
    const made = { created: [{ ref: 'x', key: 'API-11', url: `${S}/browse/API-11` }] }
    const refused = 'jira: 400 no link type (not linked: OPS-1 blocks API-11, OPS-2 blocks API-11)'
    expect(await tickets(MAPPED).create([x], ORIGIN)).toEqual({ ...made, error: refused, unlinked: true })
    expect([calls.at(-1)!.body.type.name, (status = 502)]).toEqual(['Relates', 502])
    expect((await tickets(MAPPED).create([x], ORIGIN)).error).toBe('jira: 502 no link type')
  })
  test('a reply with a null or empty body: a 2xx is success, any other status an error naming it', async () => {
    for (const body of ['null', '']) {
      for (const [status, ok] of [
        [201, true],
        [500, false],
      ] as const) {
        answer = (r) => (r.url.endsWith('/issueLink') ? new Response(body, { status }) : jira(r))
        const link = runOp(tickets(MAPPED), 'link', { key: 'API-7', blockedBy: ['API-6'] })
        if (ok) expect(await link).toEqual({})
        else await expect(link).rejects.toThrow('jira: 500')
      }
    }
  })
})
describe('both trackers', () => {
  // the bug it guards: one account's token sent to the other's site, or a ticket read and written in the wrong Jira
  test('two Jiras on one repo: each key goes to its own site with its own token; one that both could have goes to neither', async () => {
    const other = { site: 'https://client.atlassian.net', email: 'me@client.com', token: 'CLIENTTOKEN789' }
    const repos: Trackers['repos'] = {
      'github.com/acme/web': [
        { tracker: 'jira', project: 'API' },
        { tracker: 'jira-c1', project: 'CL' },
      ],
    }
    const c: Trackers = { jira: JIRA, 'jira-c1': other, repos }
    const sent: string[] = []
    const t = createTickets(
      () => c,
      async (url, init) => {
        const auth = (init!.headers as Record<string, string>).Authorization!.slice('Basic '.length)
        sent.push(`${new URL(url).hostname} ${atob(auth)}`)
        const key = /issue\/([^?/]+)/.exec(url)?.[1]
        return Response.json(key ? { key, fields: { summary: key } } : { issues: [] })
      },
    )
    const went = async (run: Promise<unknown>) => (await run, [...new Set(sent.splice(0))].sort())
    const acme = `acme.atlassian.net me@acme.com:${JT}`,
      client = 'client.atlassian.net me@client.com:CLIENTTOKEN789'
    expect(await went(t.list(ORIGIN))).toEqual([acme, client])
    expect(await went(t.view('API-7', ORIGIN))).toEqual([acme])
    expect(await went(t.edit('CL-7', { title: 'x' }, ORIGIN))).toEqual([client])
    expect((await t.view('CL-7', ORIGIN)).ticket.tracker).toBe('jira-c1')
    sent.length = 0
    // a project that no repo names, in both: a write picks neither
    await expect(t.edit('OPS-1', { title: 'x' }, ORIGIN)).rejects.toThrow('more than one mapped tracker')
    sent.length = 0
    // named in a repo without a tracker: the one repo that maps its project says whose it is, two that differ do not
    const far = 'https://github.com/acme/far'
    expect(await went(t.view('CL-8', far))).toEqual([client])
    repos['github.com/acme/two'] = { tracker: 'jira', project: 'CL' }
    await expect(t.view('CL-9', far)).rejects.toThrow('no tracker is chosen')
    expect(sent).toEqual([])
  })
  test('lists merge by update time; a listed key keeps its tracker past many views', async () => {
    answer = (r) =>
      r.url.includes('linear') ? { data: { viewer: { assignedIssues: { nodes: [LIN_NODE] } } } } : jira(r)
    const two = {
      ...BOTH,
      repos: {
        'github.com/acme/web': [
          { tracker: 'linear' as const, team: 'ENG' },
          { tracker: 'jira' as const, project: 'API' },
        ],
      },
    }
    const t = tickets(two)
    expect((await t.list(ORIGIN)).tickets.map((x) => [x.key, x.tracker, x.category])).toEqual([
      ['ENG-1', 'linear', 'started'],
      ['API-7', 'jira', 'todo'],
    ])
    for (let i = 0; i < 600; i++) await t.view('API-7', `https://github.com/acme/r${i}`)
    calls.splice(0)
    await t.view('API-7', undefined, true)
    expect([...new Set(calls.map((c) => new URL(c.url).host))]).toEqual(['acme.atlassian.net'])
    answer = (r) =>
      !r.url.includes('linear')
        ? jira(r)
        : String((r.body as { query?: string }).query ?? '').includes('assignedIssues')
          ? { data: { viewer: { assignedIssues: { nodes: [] } } } }
          : {
              data: {
                issue:
                  (r.body as { variables?: { id?: string } }).variables?.id === 'ENG-1' ? { id: 'lin-eng-1' } : null,
              },
            }
    const loose = tickets(LOOSE)
    expect((await loose.list(ORIGIN, '', true)).tickets.map((x) => [x.key, x.tracker])).toEqual([['API-7', 'jira']])
    expect((await loose.view('API-7', ORIGIN)).ticket.tracker).toBe('jira')
    calls.splice(0)
    expect(await runOp(loose, 'comment', { key: 'API-7', text: 'status', origin: ORIGIN, mapped: true })).toEqual({
      id: expect.any(String),
    })
    expect(calls.some((c) => c.method === 'POST' && c.url.includes('/issue/API-7/comment'))).toBe(true)
    expect(JSON.stringify(calls).includes('commentCreate')).toBe(false)
    put('ENG-1', 'Same key')
    await expect(loose.view('ENG-1', ORIGIN, true)).rejects.toThrow('more than one mapped tracker')
  })
  test('view: cached per tracker and origin; a key Linear has does not answer for a repo mapped to Jira', async () => {
    put('ENG-7', 'Same key')
    answer = (r) =>
      r.url.includes('linear')
        ? { data: { issue: { ...LIN_NODE, identifier: 'ENG-7', description: '', comments: { nodes: [] } } } }
        : jira(r)
    const t = tickets({
      ...BOTH,
      repos: { 'github.com/acme/api': { tracker: 'jira' }, 'github.com/acme/web': { tracker: 'linear', team: 'ENG' } },
    })
    expect((await t.view('ENG-7')).ticket.tracker).toBe('linear')
    expect((await t.view('ENG-7', 'git@github.com:acme/api.git')).ticket.tracker).toBe('jira')
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual([
      'api.linear.app',
      'acme.atlassian.net',
      'acme.atlassian.net',
    ]) // Jira: the issue and its children
  })
  test('errors never carry a token; none configured is unset', async () => {
    answer = (r) => {
      if (r.url.includes('linear')) return Response.json({ errors: [{ message: `bad key ${LIN}` }] }, { status: 401 })
      throw new Error(`fetch failed: Basic ${btoa(`me@acme.com:${JT}`)} ${JT}`)
    }
    const t = tickets(LOOSE)
    const r = await t.list(ORIGIN)
    expect(r.tickets).toEqual([])
    expect(r.error).toContain('linear: 401 bad key')
    expect(r.error).toContain('jira: fetch failed')
    for (const s of [LIN, JT, btoa(`me@acme.com:${JT}`)]) expect(r.error).not.toContain(s)
    await expect(t.test('jira')).rejects.toThrow(/^jira: fetch failed: Basic \$\{secret:JIRA_BASIC\}/)
    answer = () => {
      throw new Error(`refused ${JT}`)
    }
    const e = await tickets(MAPPED)
      .comment('API-7', 'x')
      .catch((x: Error) => x.message)
    expect(e).toContain('jira: refused')
    expect(e).not.toContain(JT)
    expect(await tickets({}).list()).toMatchObject({ tickets: [], unset: true })
  })
  test('a poll of many tickets goes a few requests at a time; a 429 pauses each, and the reads go again', async () => {
    let now = 0,
      most = 0,
      refused = 0
    const t = createTickets(
      () => ({ jira: JIRA }),
      async (url) => {
        most = Math.max(most, ++now)
        await Bun.sleep(1)
        now--
        if (refused < 3) return (refused++, new Response('{}', { status: 429, headers: { 'Retry-After': '0' } }))
        const key = /issue\/([^?]+)/.exec(url)?.[1]
        return Response.json(key ? { key, fields: { summary: key } } : { issues: [] })
      },
    )
    const got = await Promise.all(Array.from({ length: 30 }, (_, i) => t.view(`API-${i}`, undefined, true, 'jira')))
    expect(got.map((v) => v.ticket.title)).toEqual(got.map((_, i) => `API-${i}`))
    expect([refused, most]).toEqual([3, trackerPace.atOnce])
    let asked = 0
    const far = createTickets(
      () => ({ jira: JIRA }),
      async () => (asked++, new Response('{}', { status: 429, headers: { 'Retry-After': '90' } })),
    )
    const e = await far.view('API-1', undefined, true, 'jira').catch((x: Error) => x.message)
    expect(e).toMatch(/^jira: 429 rate-limited: again in (90|89) s$/)
    expect(asked).toBeLessThanOrEqual(2) // the view's two requests, sent together
    await far.view('API-2', undefined, true, 'jira').catch(() => {})
    expect(asked).toBeLessThanOrEqual(2)
    const sent: string[] = [],
      stuck = Promise.withResolvers<void>()
    const full = createTickets(
      () => ({ jira: JIRA }),
      async (url, init) => {
        sent.push(init?.method ?? 'GET')
        await stuck.promise
        return Response.json(init?.method ? { id: '1' } : { key: 'API-1', fields: { summary: 'x' } })
      },
    )
    const reads = Array.from({ length: 5 }, (_, i) => full.view(`API-${i}`, undefined, true, 'jira').catch(() => {}))
    const say = () => full.comment('API-1', 'hi', undefined, 'jira')
    const { writeMs } = trackerPace
    trackerPace.writeMs = 5
    await expect(say()).rejects.toThrow('jira: too many requests wait')
    trackerPace.writeMs = writeMs
    const said = say()
    stuck.resolve()
    await Promise.all([said, ...reads])
    expect(sent.filter((x) => x !== 'GET')).toHaveLength(1)
    expect(sent[trackerPace.atOnce]).toBe('POST')
  })
  test("a response not of the expected shape fails as the tracker's error, naming the field", async () => {
    answer = (r) =>
      r.url.includes('linear')
        ? { data: { viewer: { assignedIssues: { nodes: [{ ...LIN_NODE, identifier: 7 }] } } } }
        : { issues: [{ fields: {} }] }
    const r = await tickets(LOOSE).list(ORIGIN)
    expect(r.error).toContain('linear: response.data.viewer.assignedIssues.nodes[0].identifier must be a string')
    expect(r.error).toContain('jira: response.issues[0].key must be a string')
    answer = () => ({
      data: {
        viewer: {
          assignedIssues: { nodes: [{ ...LIN_NODE, state: null, assignee: null, branchName: null, priority: null }] },
        },
      },
    })
    const own: Trackers = { linear: { apiKey: LIN }, repos: { 'github.com/acme/web': { tracker: 'linear' } } }
    expect((await tickets(own).list(ORIGIN)).tickets).toMatchObject([{ key: 'ENG-1', state: '', category: 'todo' }])
  })
  test('a repo mapped to a tracker not set up says so; a Jira project saved by its origin key scopes the JQL', async () => {
    const r = await tickets({ linear: { apiKey: LIN }, repos: { 'github.com/acme/api': { tracker: 'jira' } } }).list(
      'git@github.com:acme/api.git',
    )
    expect(r).toEqual({ tickets: [], error: 'jira is mapped for this repo but not set up', fetchedAt: r.fetchedAt })
    expect(calls).toEqual([])
    answer = () => ({ data: { viewer: { assignedIssues: { nodes: [LIN_NODE] } } } })
    const h: Trackers = {
      linear: { apiKey: LIN },
      repos: { 'github.com/acme/web': [{ tracker: 'linear' }, { tracker: 'jira' }] },
    }
    await expect(runOp(tickets(h), 'search', { origin: ORIGIN, query: '', mapped: true })).resolves.toMatchObject({
      error: 'jira is mapped for this repo but not set up',
    })
    calls.splice(0)
    const c = patchTrackers(
      { jira: JIRA },
      { repos: { [originKey('git@github.com:Acme/API.git')!]: { tracker: 'jira', project: 'DD' } } },
    )
    await tickets(c).list('https://github.com/acme/api')
    expect(new URL(calls[0]!.url).searchParams.get('jql')).toBe(
      'assignee = currentUser() AND statusCategory != Done AND project = "DD" ORDER BY updated DESC',
    )
  })
  test("a repo's scope widens the default query past my tickets", async () => {
    const at = (tracker: 'jira' | 'linear', scope: 'free' | 'all') => ({
      ...BOTH,
      repos: {
        'github.com/acme/api': { tracker, scope, ...(tracker === 'jira' ? { project: 'DD' } : { team: 'ENG' }) },
      },
    })
    answer = (r) => (r.body ? { data: { issues: { nodes: [LIN_NODE] } } } : { issues: [] })
    for (const s of ['free', 'all'] as const) await tickets(at('jira', s)).list('github.com/acme/api')
    expect(calls.map((c) => new URL(c.url).searchParams.get('jql'))).toEqual([
      '(assignee = currentUser() OR assignee is EMPTY) AND statusCategory != Done AND project = "DD" ORDER BY updated DESC',
      'statusCategory != Done AND project = "DD" ORDER BY updated DESC',
    ])
    const base = { state: { type: { nin: ['completed', 'canceled'] } }, team: { key: { eq: 'ENG' } } }
    expect(keys((await tickets(at('linear', 'free')).list('github.com/acme/api')).tickets)).toEqual(['ENG-1'])
    expect(calls[2]!.body.query).toContain('{ issues(first: 100')
    expect(calls[2]!.body.variables.filter).toEqual({
      ...base,
      or: [{ assignee: { isMe: { eq: true } } }, { assignee: { null: true } }],
    })
    await tickets(at('linear', 'all')).list('github.com/acme/api')
    expect([calls[3]!.body.query.includes('assignedIssues'), calls[3]!.body.variables.filter]).toEqual([false, base])
  })
  test('create with both mapped goes to the one that has the parent; Linear down or a DNS "not found" is no absence', async () => {
    const opsJira = (r: Req) =>
      r.url.includes('createmeta') ? { issueTypes: [{ id: '13', name: 'Subtask', hierarchyLevel: -1 }] } : jira(r)
    put('OPS-1', 'Ops ticket')
    answer = (r) => (r.url.includes('linear') ? { data: { issue: null } } : opsJira(r))
    const r = await tickets(LOOSE).create([{ ref: 'a', title: 'A', body: '', parent: 'OPS-1' }], ORIGIN)
    expect(keys(r.created)).toEqual(['OPS-11'])
    expect(writes().find((x) => x.body?.fields)!.body.fields).toMatchObject({
      project: { key: 'OPS' },
      issuetype: { id: '13' },
      parent: { key: 'OPS-1' },
    })
    for (const down of ['503 upstream', 'Host not found']) {
      calls.splice(0)
      answer = (r) => {
        if (r.url.includes('linear')) throw new Error(down)
        return opsJira(r)
      }
      await expect(
        tickets(LOOSE).create([{ ref: 'a', title: 'A', body: '', parent: 'OPS-1' }], ORIGIN),
      ).rejects.toThrow(`linear: ${down}`)
      expect(calls.some((x) => x.url.includes('atlassian'))).toBe(false)
    }
    answer = (r) =>
      r.url.includes('linear')
        ? { errors: [{ message: 'Entity not found: Issue', extensions: { type: 'invalid input' } }] }
        : opsJira(r)
    expect(
      keys((await tickets(LOOSE).create([{ ref: 'a', title: 'A', body: '', parent: 'OPS-1' }], ORIGIN)).created),
    ).toEqual(['OPS-12'])
  })
})
test('ADF to markdown: each node type; adfOf round trips', () => {
  const p = (...content: object[]) => ({ type: 'paragraph', content })
  const txt = (text: string, ...marks: object[]) => ({ type: 'text', text, ...(marks.length && { marks }) })
  const doc = (...content: object[]) => ({ type: 'doc', content })
  const cases: [unknown, string][] = [
    [null, ''],
    [
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [txt('Steps')] },
        p(
          txt('Ask '),
          { type: 'mention', attrs: { text: '@Dana' } },
          txt(' about '),
          txt('this', { type: 'link', attrs: { href: 'https://x.io' } }),
          { type: 'text', text: ' and ', marks: [] },
          txt('run', { type: 'code' }),
        ),
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                p(txt('one', { type: 'strong' })),
                { type: 'orderedList', content: [{ type: 'listItem', content: [p(txt('sub'))] }] },
              ],
            },
            { type: 'listItem', content: [p(txt('two'))] },
          ],
        },
        { type: 'codeBlock', attrs: { language: 'sh' }, content: [txt('bun test')] },
        { type: 'panel', content: [p(txt('note'))] },
      ),
      '## Steps\n\nAsk @Dana about [this](https://x.io) and `run`\n\n- **one**\n  1. sub\n- two\n\n```sh\nbun test\n```\n\nnote',
    ],
    [
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [txt('Acceptance criteria')] },
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { state: 'TODO' }, content: [txt('one')] },
            { type: 'taskItem', attrs: { state: 'DONE' }, content: [txt('two')] },
          ],
        },
      ),
      '## Acceptance criteria\n\n- [ ] one\n- [x] two',
    ],
    [adfOf('line one\nline two\n\nnext'), 'line one\nline two\n\nnext'],
    [adfOf(EDITED), EDITED],
  ]
  expect(cases.map(([d]) => adfToMd(d as never))).toEqual(cases.map(([, md]) => md))
  expect(acceptanceOf(cases[2]![1])).toEqual(['one', 'two'])
})
