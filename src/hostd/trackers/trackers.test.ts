import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'

import { fake } from '../../adapters/fake.ts'
import { git } from '../../node/git.ts'
import {
  type AdapterStart,
  HostError,
  isKind,
  type Params,
  type Project,
  type Result,
  type Session,
  type TodoItem,
  type Workspace,
} from '../../protocol.ts'
import { asProjectId, asSessionId } from '../../protocol/ids.ts'
import { loginsFor } from '../../trackers/config.ts'
import { openDb, type TodoNotes } from '../db.ts'
import { cleanup, client, commit, start, temp, until } from '../hostd-harness.ts'
import { createOnce } from '../once.ts'
import { createSettings } from '../settings/settings.ts'
import { createTrackers } from './trackers.ts'

afterEach(cleanup)

const session = (
  key: string | null,
  projectId = 'p1',
  todos?: TodoItem[],
  tracker: 'linear' | 'jira' | 'github' = 'linear',
) =>
  ({
    id: 's1',
    workspace: {
      id: 'w1',
      projectId,
      branch: 'duckdock/sturdy-musk-2',
      ticket: key ? { key, tracker } : null,
    },
    todos,
  }) as Session

// createTrackers with fake connections (strings) and settings; asks recorded by connection.
function unit(
  o: {
    synced?: object
    trusted?: boolean | Error // an Error: settings.trusted throws it
    tracker?: 'linear' | 'jira' | 'github'
    key?: string | null
    fetch?: any
    factory?: boolean
    write?: (...a: unknown[]) => Promise<unknown>
    todos?: TodoItem[]
    hub?: string
    login?: (host: string) => ((p: Params<'issues.api'>) => Promise<Result<'issues.api'>>) | undefined
  } = {},
) {
  const asked: { to: string; p: any }[] = [],
    notes = new Map<string, TodoNotes>()
  const t = createTrackers<string>({
    home: '/h',
    settings: {
      trackers: () => (o.synced ?? {}) as any,
      trusted: () => {
        if (o.trusted instanceof Error) throw o.trusted
        return o.trusted ?? true
      },
    },
    session: (id) => (id === 's1' ? session(o.key === undefined ? 'ENG-7' : o.key, 'p1', o.todos, o.tracker) : null),
    origin: () => 'git@github.com:acme/web.git',
    ask: (to, p) => asked.push({ to, p }),
    hub: (s) => s === o.hub,
    note: (ws) => notes.get(ws) ?? {},
    setNote: (ws, v) => notes.set(ws, v),
    factory: () => !!o.factory,
    ...(o.write && { write: o.write }),
    fetch: o.fetch,
    login: o.login,
    once: createOnce(new Database(':memory:')),
  })
  return { t, asked, notes, o }
}

test('spec: no ticket tools while nothing can serve a call; a per-chat token, dropped with the agent', async () => {
  const { t } = unit()
  expect(t.spec(asSessionId('s1'), true).env.DUCKDOCK_MCP_TICKETS).toBeUndefined()
  t.offer({ on: true }, 'app')
  const m = t.spec(asSessionId('s1'), true)!
  expect(m.args.at(-1)).toBe('mcp')
  expect(m.env).toMatchObject({
    DUCKDOCK_HOME: '/h',
    DUCKDOCK_MCP_TICKETS: '1',
    DUCKDOCK_MCP_WRITE: '1',
    DUCKDOCK_MCP_TOKEN: expect.stringMatching(/^[0-9a-f]{48}$/),
  })
  expect(t.spec(asSessionId('s1'), false)!.env.DUCKDOCK_MCP_WRITE).toBeUndefined() // untrusted: read tools only
  const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  await expect(t.call({ token: m.env.DUCKDOCK_MCP_TOKEN!, op: 'get' })).rejects.toThrow('tracker.call: invalid token') // replaced by the restart's
  t.drop(asSessionId('s1'))
  await expect(t.call({ token, op: 'get' })).rejects.toThrow('tracker.call: invalid token')
})

test('checks: unknown op, untrusted writes, no key', async () => {
  const u = unit({ trusted: false, key: null })
  u.t.offer({ on: true }, 'a')
  const token = u.t.spec(asSessionId('s1'), false)!.env.DUCKDOCK_MCP_TOKEN!
  await expect(u.t.call({ token, op: 'delete' as never })).rejects.toThrow('unknown tracker op delete')
  await expect(u.t.call({ token, op: 'move', args: { key: 'ENG-1', state: 'done' } })).rejects.toThrow(
    "ticket move is off: this project's settings file is not trusted",
  )
  await expect(u.t.call({ token, op: 'get' })).rejects.toThrow('no ticket key given or attached')
  await expect(u.t.call({ token, op: 'create', args: { items: [] } })).rejects.toThrow(
    "ticket create is off: this project's settings file is not trusted",
  )
  const searched = u.t.call({ token, op: 'search' }).catch((e: Error) => e.message)
  expect(u.asked.map((a) => a.p)).toEqual([
    { id: expect.any(String), op: 'search', args: { origin: 'git@github.com:acme/web.git' }, trusted: false },
  ])
  u.t.closed('a')
  expect(await searched).toBe('the duckdock client disconnected')
})

test("settings that do not read: every tracker call refuses with kind settings and their reason, never 'not trusted'", async () => {
  const why = 'JSON Parse error: Unexpected identifier "${secret:K}"'
  const u = unit({ trusted: new HostError('settings', why), todos: [{ text: 'a', status: 'pending' }] })
  u.t.offer({ on: true }, 'a')
  const token = u.t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  const p1 = asProjectId('p1')
  for (const go of [
    () => u.t.call({ token, op: 'comment', args: { text: 'x' } }),
    () => u.t.call({ token, op: 'search' }),
    () => u.t.move(p1, 'ENG-7', 'done'),
    () => u.t.get(p1, 'ENG-7'),
  ]) {
    const e = await go().catch((x: Error) => x)
    expect(isKind(e, 'settings')).toBe(true)
    expect((e as Error).message).toBe(why)
  }
  // the reads that answer null still do; nothing is asked of the client
  expect(await u.t.before(asSessionId('s1'), { title: 't' }, 'ask1')).toBeNull()
  // the task list's failure is said once while it stays, not at every turn_end
  const warn = console.warn,
    warned: string[] = []
  console.warn = (s: string) => void warned.push(s)
  try {
    for (let i = 0; i < 3; i++) await u.t.todos(asSessionId('s1'))
  } finally {
    console.warn = warn
  }
  expect(warned).toEqual([`duckdock hostd: task list to ENG-7 failed: ${why}`])
  expect(u.asked).toEqual([])
})

test('sync: synced trackers are served here, no client asked; the token is not in an error', async () => {
  const TOKEN = 'lin_api_SYNCEDSECRET'
  const seen: string[] = []
  const f = async (_url: string, init?: RequestInit) => {
    seen.push((init!.headers as Record<string, string>).Authorization!)
    const q = JSON.parse(String(init!.body)).query as string
    if (q.includes('commentCreate')) return new Response(JSON.stringify({ errors: [{ message: `bad key ${TOKEN}` }] }))
    return new Response(
      JSON.stringify({
        data: {
          issue: {
            id: 'u1',
            identifier: 'ENG-7',
            title: 'Fix',
            url: 'https://l/ENG-7',
            updatedAt: '2026-10-01',
            state: { name: 'Todo', type: 'unstarted' },
            description: 'd',
            comments: { nodes: [] },
          },
        },
      }),
    )
  }
  const { t, asked } = unit({ synced: { linear: { apiKey: TOKEN } }, fetch: f })
  const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN! // served here: a spec with no client offering
  expect(await t.call({ token, op: 'get' })).toMatchObject({ ticket: { key: 'ENG-7', category: 'todo' }, body: 'd' })
  const e = await (t.call({ token, op: 'comment', args: { text: 'x' } }) as Promise<unknown>).catch(
    (x: Error) => x.message,
  )
  expect(e).toContain('linear: 200 bad key')
  expect(e).not.toContain(TOKEN)
  expect(seen.every((a) => a === TOKEN)).toBe(true)
  expect(asked).toEqual([])
})

test('sync: the synced repos route as the client would: a key both trackers have, an attached Jira ticket overrides the Linear mapping', async () => {
  const home = await temp(),
    settings = createSettings(openDb(home), home, () => {})
  settings.syncTrackers({
    trackers: {
      linear: {},
      jira: { site: 'https://acme.atlassian.net', email: 'me@acme.com' },
      repos: { 'github.com/acme/web': { tracker: 'linear', team: 'ENG' } },
    },
  })
  settings.secretSet({ name: 'DUCKDOCK_LINEAR_KEY', value: 'lin_api_x' })
  settings.secretSet({ name: 'DUCKDOCK_JIRA_TOKEN', value: 'jira_x' })
  const urls: string[] = []
  const f = async (url: string) => (
    urls.push(url),
    new Response(JSON.stringify({ data: { issue: { id: 'u1' }, commentCreate: { success: true } } }))
  )
  const { t } = unit({ tracker: 'jira', synced: settings.trackers(), fetch: f })
  const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  await t.call({ token, op: 'comment', args: { text: 'x' } })
  expect(urls).toEqual(['https://acme.atlassian.net/rest/api/3/issue/ENG-7/comment'])
})

test('sync, a login on a host: that host serves its chats alone; another asks who reaches it, past one that cannot, and a write runs once', async () => {
  const synced = (host: string) => ({
    github: { site: 'https://github.com', host },
    repos: { 'github.com/acme/web': { tracker: 'github' } },
  })
  // its own login, or on a hub a member's
  for (const at of ['', 'm1']) {
    const ran: string[] = []
    const here = unit({
      synced: synced(at),
      key: null,
      login: (host) =>
        host !== at
          ? undefined
          : async (p) => {
              ran.push(`${p.method} ${p.path}`)
              return { status: 200, headers: {}, body: p.path === '/user' ? '{"login":"me","id":1}' : '[]' }
            },
    })
    const own = here.t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
    expect(await here.t.call({ token: own, op: 'search' })).toMatchObject({ tickets: [] })
    expect(ran.at(-1)).toStartWith('GET /repos/acme/web/issues?')
    expect(here.asked).toEqual([])
  }

  const { t, asked } = unit({
    synced: synced('box'),
    key: 'GH-7',
    tracker: 'github',
    hub: 'hub',
  })
  expect(t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TICKETS).toBeUndefined() // nobody has a way to box
  t.offer({ on: true }, 'app')
  t.offer({ on: true }, 'hub')
  const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  const said = t.call({ token, op: 'comment', args: { text: 'x' } }) as Promise<unknown>
  await until(() => asked.length === 1)
  expect(asked[0]!.to).toBe('hub')
  t.answer({ id: asked[0]!.p.id, error: 'not connected', pass: true }, 'hub')
  await until(() => asked.length === 2)
  expect(asked[1]).toMatchObject({ to: 'app', p: { op: 'comment', args: { key: 'GH-7', text: 'x' } } })
  t.answer({ id: asked[1]!.p.id, error: 'github: 500' }, 'app') // it may have run: nobody else is asked
  await expect(said).rejects.toThrow('github: 500')
  expect(asked.length).toBe(2)

  // all pass: nothing was written, so the same rid writes once the login is there
  t.closed('hub')
  const again = () => t.call({ token, op: 'comment', args: { text: 'y' }, rid: 'r1' }) as Promise<unknown>
  const none = again()
  await until(() => asked.length === 3)
  t.answer({ id: asked[2]!.p.id, error: 'box is not connected', pass: true }, 'app')
  await expect(none).rejects.toThrow('box is not connected')
  const kept = again()
  await until(() => asked.length === 4)
  t.answer({ id: asked[3]!.p.id, result: { id: 'c1' } }, 'app')
  expect(await kept).toEqual({ id: 'c1' })

  // a new ticket under a Linear parent needs no GitHub login
  const both = { linear: { apiKey: 'k' }, github: { site: 'https://github.com', host: 'box' } }
  const web = { origin: 'https://github.com/acme/web' }
  const mapped = {
    ...both,
    repos: {
      'github.com/acme/web': [{ tracker: 'linear' as const, team: 'ENG' }, { tracker: 'github' as const }],
    },
  }
  const under = (parent: string) => ({ ...web, items: [{ ref: 'a', title: 'a', body: '', parent }] })
  expect(loginsFor(mapped, under('ENG-1'), 'create')).toEqual([])
  expect(loginsFor(mapped, under('GH-1'), 'create')).toEqual(['box'])
  expect(loginsFor(mapped, { ...web, key: 'ENG-1' }, 'get')).toEqual([])
  expect(loginsFor(mapped, { ...web, key: 'OPS-5' }, 'get')).toEqual([])
  const jira = { site: 'https://acme.atlassian.net', email: 'me@acme.com', token: 't' }
  expect(
    loginsFor(
      {
        linear: { apiKey: 'k' },
        jira,
        github: both.github,
        repos: { 'github.com/acme/web': [{ tracker: 'linear' }, { tracker: 'jira' }] },
      },
      { ...web, key: 'GH-5' },
      'get',
    ),
  ).toEqual([])
  expect(
    loginsFor(
      {
        ...both,
        jira,
        repos: {
          'github.com/acme/web': [
            { tracker: 'linear', team: 'ENG' },
            { tracker: 'jira', project: 'API' },
          ],
        },
      },
      { ...web, items: [{ ref: 'a', title: 'a', body: '', parent: 'GH-1' }] },
      'create',
    ),
  ).toEqual([])
  expect(
    loginsFor(
      {
        linear: { apiKey: 'k' },
        jira,
        github: both.github,
        repos: {
          'github.com/acme/web': [
            { tracker: 'linear', team: 'ENG' },
            { tracker: 'jira', project: 'API' },
          ],
        },
      },
      { ...web, query: '' },
      'search',
    ),
  ).toEqual([])
  expect(
    loginsFor(
      {
        linear: { apiKey: 'k' },
        jira,
        github: both.github,
        repos: {
          'github.com/acme/web': [
            { tracker: 'linear', team: 'ENG' },
            { tracker: 'jira', project: 'API' },
          ],
        },
      },
      { ...web, key: 'GH-7', query: 'foo' },
      'search',
    ),
  ).toEqual([])
  expect(
    loginsFor(
      {
        linear: { apiKey: 'k' },
        jira,
        github: both.github,
        repos: {
          'github.com/acme/web': [
            { tracker: 'linear', team: 'ENG' },
            { tracker: 'jira', project: 'API' },
          ],
        },
      },
      { ...web, key: 'GH-7' },
      'search',
    ),
  ).toEqual([])
  expect(loginsFor(mapped, { ...web, key: 'ENG-42', query: 'foo' }, 'search')).toEqual(['box'])
  expect(loginsFor(mapped, { ...web, key: 'ENG-42' }, 'search')).toEqual(['box'])
  expect(
    loginsFor(
      { ...both, repos: { 'github.com/acme/web': { tracker: 'github' } } },
      { ...web, key: 'OPS-5', mapped: true },
      'get',
    ),
  ).toEqual([])
  expect(loginsFor(both, { ...web, key: 'GH-1', mapped: true }, 'get')).toEqual([])
  expect(
    loginsFor(
      { ...mapped, repos: { 'github.com/acme/web': [{ tracker: 'github' }, { tracker: 'linear', team: 'ENG' }] } },
      { ...web, items: [{ ref: 'a', title: 'a', body: '' }] },
      'create',
    ),
  ).toEqual(['box'])
})

// The whole path: hostd gives the agent the server once a client offered; the shim (as the agent runs it) calls with
// the chat's token; hostd asks the offering client, which answers; the token dies with the agent.
test("hostd: a chat's agent gets the duckdock server; its calls reach the offering client", async () => {
  const home = await temp(),
    src = await temp()
  await git(src, ['init', '-q', '-b', 'main'])
  await commit(src, 'init', '--allow-empty')
  const starts: AdapterStart[] = []
  const server = await start(home, async (o) => (starts.push(o), fake(o)))
  const app = await client(server.path),
    other = await client(server.path)
  const p = await app.call('project.add', { path: src })
  const ws: Workspace = await app.call('workspace.create', {
    project: p.id,
    mode: 'worktree',
    branch: 'eng-42-login',
    ticket: { tracker: 'linear', key: 'ENG-42' },
  })
  const s1: Session = await app.call('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
  await app.call('session.send', { session: s1.id, text: 'hi' })
  await until(() => starts.length > 0)
  expect(starts[0]!.mcp!.env.DUCKDOCK_MCP_TICKETS).toBeUndefined() // nothing could serve it

  await app.call('tracker.offer', { on: true })
  const s2: Session = await app.call('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
  await app.call('session.send', { session: s2.id, text: 'hi' })
  await until(() => starts.length >= 2)
  const mcp = starts[1]!.mcp!
  expect(mcp.env.DUCKDOCK_MCP_WRITE).toBeUndefined() // the project file is not trusted

  // The shim, as the agent would run it.
  const sh = Bun.spawn([mcp.command, ...mcp.args], {
    env: { ...process.env, ...mcp.env },
    stdin: 'pipe',
    stdout: 'pipe',
  })
  void sh.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'ticket_search', arguments: { query: 'login' } },
    }) + '\n',
  )
  void sh.stdin.flush()
  await until(() => app.notes.some((n) => n.method === 'tracker.ask'))
  const ask = app.notes.find((n) => n.method === 'tracker.ask')!.params
  expect(ask).toEqual({
    id: expect.any(String),
    op: 'search',
    args: { query: 'login' },
    trusted: false,
  })
  expect(other.notes.some((n) => n.method === 'tracker.ask')).toBe(false) // it never offered
  await app.call('tracker.answer', {
    id: ask.id,
    result: { tickets: [{ key: 'ENG-42', title: 'Login', url: 'https://l/ENG-42', state: 'Todo' }], fetchedAt: 1 },
  })
  void sh.stdin.end()
  const out = JSON.parse((await new Response(sh.stdout).text()).split('\n')[0]!)
  expect(out).toMatchObject({
    id: 1,
    result: { content: [{ type: 'text', text: 'ENG-42 [Todo] Login https://l/ENG-42, unassigned' }] },
  })

  await expect(
    app.call('tracker.call', { token: mcp.env.DUCKDOCK_MCP_TOKEN, op: 'move', args: { state: 'done' } }),
  ).rejects.toThrow('not trusted')
  await app.call('session.remove', { session: s2.id })
  await expect(app.call('tracker.call', { token: mcp.env.DUCKDOCK_MCP_TOKEN, op: 'search' })).rejects.toThrow(
    'invalid token',
  )
  app.close()
  other.close()
})

test('hostd: synced trackers (tracker.sync + their secret) give agents the server with no client; host settings hold neither', async () => {
  const home = await temp(),
    src = await temp()
  const starts: AdapterStart[] = []
  const ws = await client((await start(home, async (o) => (starts.push(o), fake(o)))).path)
  await expect(
    ws.call('tracker.sync', { trackers: { jira: { site: 'https://a.atlassian.net', email: 'e', token: 'x' } } }),
  ).rejects.toThrow('unknown setting trackers.jira.token')
  const repos = {
    a: { tracker: 'jira', project: 'DD', scope: 'free' },
    b: { tracker: 'linear', scope: 'all' },
  } as const
  expect(await ws.call('tracker.sync', { trackers: { linear: {}, repos } })).toEqual({})
  expect(openDb(home).settings('trackers')).toEqual({ linear: {}, repos })
  await expect(
    ws.call('tracker.sync', { trackers: { repos: { a: { tracker: 'jira', scope: 'mine' } } } }),
  ).rejects.toThrow('trackers.repos.a.scope')
  expect(await ws.call('tracker.sync', { trackers: { linear: {} } })).toEqual({})
  expect(await ws.call('settings.setHost', { patch: { shell: '/bin/sh' } })).toEqual({ shell: '/bin/sh' }) // what a rolled-back hostd reads
  const p: Project = await ws.call('project.add', { path: src })
  const w: Workspace = await ws.call('workspace.create', { project: p.id, mode: 'folder' })
  const chat = async () => {
    const x: Session = await ws.call('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    const n = starts.length
    await ws.call('session.send', { session: x.id, text: 'hi' })
    await until(() => starts.length > n)
    return starts.at(-1)!
  }
  expect((await chat()).mcp?.env.DUCKDOCK_MCP_TICKETS).toBeUndefined() // the setting alone: no token stored
  await ws.call('secret.set', { name: 'DUCKDOCK_LINEAR_KEY', value: 'lin_api_x' })
  expect((await chat()).mcp?.env.DUCKDOCK_MCP_TICKETS).toBe('1')
  expect(JSON.stringify(await ws.call('settings.get', {}))).not.toContain('lin_api_x')
  ws.close()
})

test('create needs no key and passes its items, not the attached key', async () => {
  const { t, asked } = unit()
  t.offer({ on: true }, 'a')
  const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  const items = [{ ref: 'a', title: 'A', body: '' }]
  void t.call({ token, op: 'create', args: { key: 'ENG-1', items } }).catch(() => {})
  expect(asked[0]!.p.args).toEqual({ origin: 'git@github.com:acme/web.git', items })
  t.closed('a')
})

test('link passes its keys, the attached key by default', async () => {
  const { t, asked } = unit()
  t.offer({ on: true }, 'a')
  const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  void t
    .call({ token, op: 'link', args: { blockedBy: ['ENG-2'], relates: ['ENG-3'], unlink: ['ENG-4'] } })
    .catch(() => {})
  expect(asked[0]!.p.args).toEqual({
    key: 'ENG-7',
    tracker: 'linear',
    origin: 'git@github.com:acme/web.git',
    blockedBy: ['ENG-2'],
    relates: ['ENG-3'],
    unlink: ['ENG-4'],
  })
  t.closed('a')
})

const SITE = 'https://acme.atlassian.net'

// Synced Jira: a POST makes comment 10001, 10002, …; a PUT answers the comment it edited.
function mirror(todos: TodoItem[]) {
  const sent: string[] = []
  let n = 10000
  const f = async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method} ${url.replace(`${SITE}/rest/api/3/issue/`, '')}`)
    return Response.json({ id: init?.method === 'PUT' ? url.split('/').at(-1) : String(++n) })
  }
  return {
    sent,
    ...unit({ tracker: 'jira', synced: { jira: { site: SITE, email: 'me@acme.com', token: 't' } }, fetch: f, todos }),
  }
}

test("todos: one comment in the attached ticket, sent when the list changed, edited in place; an agent can't name the comment", async () => {
  const todos: TodoItem[] = [{ text: 'Read', status: 'active' }]
  const u = mirror(todos)
  await u.t.todos(asSessionId('s1'))
  expect(u.sent).toEqual(['POST ENG-7/comment'])
  expect(u.notes.get('w1')).toEqual({
    'jira:ENG-7': { comment: `${SITE} 10001`, text: 'duckdock: agent task list (0/1 done)\n◐ Read' },
  })
  await Promise.all([u.t.todos(asSessionId('s1')), u.t.todos(asSessionId('s1'))])
  expect(u.sent.length).toBe(1) // unchanged: nothing sent
  todos[0]!.status = 'done'
  await u.t.todos(asSessionId('s1'))
  expect(u.sent.at(-1)).toBe('PUT ENG-7/comment/10001')
  expect(u.notes.get('w1')!['jira:ENG-7']!.text).toBe('duckdock: agent task list (1/1 done)\n☑ Read')

  const r = unit({ todos })
  r.t.offer({ on: true }, 'a')
  const token = r.t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  void r.t.call({ token, op: 'comment', args: { text: 'x', comment: '10001' } as never }).catch(() => {})
  expect(r.asked[0]!.p.args).toEqual({
    key: 'ENG-7',
    tracker: 'linear',
    origin: 'git@github.com:acme/web.git',
    text: 'x',
  })
  r.t.closed('a')
})

test('todos: a note per ticket, so back on ENG-7 its comment is edited; an emptied list edits, never creates', async () => {
  const todos: TodoItem[] = [{ text: 'Read', status: 'active' }]
  const u = mirror(todos)
  await u.t.todos(asSessionId('s1'))
  u.o.key = 'ENG-8'
  await u.t.todos(asSessionId('s1'))
  u.o.key = 'ENG-7'
  todos[0]!.status = 'done'
  await u.t.todos(asSessionId('s1'))
  todos.length = 0
  await u.t.todos(asSessionId('s1'))
  expect(u.sent).toEqual([
    'POST ENG-7/comment',
    'POST ENG-8/comment',
    'PUT ENG-7/comment/10001',
    'PUT ENG-7/comment/10001',
  ])
  expect(u.notes.get('w1')!['jira:ENG-7']!.text).toBe('duckdock: agent task list (0/0 done)')
  u.o.key = 'ENG-9'
  await u.t.todos(asSessionId('s1'))
  expect(u.sent.length).toBe(4) // no note for ENG-9: an empty list makes no comment
})

test('todos: trust revoked while queued sends nothing', async () => {
  const u = mirror([{ text: 'Read', status: 'active' }])
  const queued = u.t.todos(asSessionId('s1')) // trusted when asked; its turn in the chain comes after this
  ;(u.o as { trusted?: boolean }).trusted = false
  await queued
  expect([u.sent, [...u.notes]]).toEqual([[], []])
})

test('a factory chat reads tickets but never writes: no one approves its calls', async () => {
  const { t, asked } = unit({ factory: true })
  t.offer({ on: true }, 'a')
  const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  for (const op of ['comment', 'move', 'create'] as const)
    await expect(t.call({ token, op, args: { text: 'x', state: 'done', items: [] } })).rejects.toThrow(
      `ticket ${op} is off in a factory chat`,
    )
  void t.call({ token, op: 'get' }).catch(() => {})
  expect(asked.map((a) => a.p.op)).toEqual(['get'])
  t.closed('a')
})

test("edit: the ticket read for its question goes with the edit once, as was; an agent's own was never does", async () => {
  const { t, asked } = unit()
  t.offer({ on: true }, 'a')
  const token = t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN!
  const before = t.before(asSessionId('s1'), { body: 'new' }, 'q1') // no key: the branch's
  expect(asked[0]!.p).toMatchObject({ op: 'get', args: { key: 'ENG-7' } })
  t.answer({ id: asked[0]!.p.id, result: { ticket: { title: 'Fix' }, body: 'old' } }, 'a')
  expect(await before).toEqual({ key: 'ENG-7', title: 'Fix', body: 'old' })
  t.decided(asSessionId('s1'), 'q1', true)
  const edit = (args: object) => {
    const r = t.call({ token, op: 'edit', args: args as never })
    t.answer({ id: asked.at(-1)!.p.id, result: {} }, 'a')
    return r.then(() => asked.at(-1)!.p.args)
  }
  expect(await edit({ key: 'eng-7', body: 'new', was: { title: 'x', body: 'x' } })).toEqual({
    key: 'eng-7',
    tracker: 'linear',
    origin: 'git@github.com:acme/web.git',
    body: 'new',
    was: { title: 'Fix', body: 'old' },
  })
  expect(await edit({ title: 'T', was: { title: 'x', body: 'x' } })).toEqual({
    key: 'ENG-7',
    tracker: 'linear',
    origin: 'git@github.com:acme/web.git',
    title: 'T',
  }) // used up
  const failed = t.before(asSessionId('s1'), { key: 'ENG-9' }, 'q2')
  t.answer({ id: asked.at(-1)!.p.id, error: 'linear: no issue ENG-9' }, 'a')
  expect(await failed).toBeNull()
})

// A Linear stand-in whose description changes when the test says, counting writes.
function linearRig() {
  const r = { body: 'old', writes: 0 }
  const fetch = async (_u: string, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body))
    if (b.query.includes('issueUpdate'))
      return (
        r.writes++,
        (r.body = b.variables.input.description),
        Response.json({ data: { issueUpdate: { success: true } } })
      )
    if (b.query.includes('description'))
      return Response.json({
        data: {
          issue: {
            identifier: 'ENG-7',
            title: 'Fix',
            url: 'u',
            updatedAt: '',
            state: { name: 'Todo', type: 'unstarted' },
            description: r.body,
            comments: { nodes: [] },
            labels: { nodes: [] },
          },
        },
      })
    return Response.json({ data: { issue: { id: 'uuid-7' } } })
  }
  const { t } = unit({ synced: { linear: { apiKey: 'k' } }, fetch })
  return { r, t, token: t.spec(asSessionId('s1'), true)!.env.DUCKDOCK_MCP_TOKEN! }
}

test('edit: allowed after the tracker changed, it refuses and writes nothing; a second question while one is open is refused unasked', async () => {
  const { r, t, token } = linearRig()
  expect(await t.before(asSessionId('s1'), { body: 'same' }, 'A')).toMatchObject({ body: 'old' })
  r.body = 'external change'
  expect(await t.before(asSessionId('s1'), { body: 'same' }, 'B')).toBe('busy') // A's call must be the one that comes
  t.decided(asSessionId('s1'), 'B', true) // never asked: nothing
  t.decided(asSessionId('s1'), 'A', true)
  await expect(t.call({ token, op: 'edit', args: { body: 'same' } })).rejects.toThrow(
    'ENG-7 changed in the tracker since',
  )
  expect([r.writes, r.body]).toEqual([0, 'external change'])
  expect(await t.before(asSessionId('s1'), { body: 'same' }, 'C')).toMatchObject({ body: 'external change' }) // A's call done: asked anew
  t.decided(asSessionId('s1'), 'C', true)
  await t.call({ token, op: 'edit', args: { body: 'same' } })
  expect([r.writes, r.body]).toEqual([1, 'same'])
})

test("edit: a denied question, or a turn's end, closes it; another ticket is its own question", async () => {
  const { r, t, token } = linearRig()
  await t.before(asSessionId('s1'), { body: 'x' }, 'A')
  expect(await t.before(asSessionId('s1'), { key: 'ENG-8', body: 'x' }, 'B')).not.toBe('busy')
  t.decided(asSessionId('s1'), 'A', false)
  expect(await t.before(asSessionId('s1'), { body: 'x' }, 'C')).not.toBe('busy')
  t.decided(asSessionId('s1'), 'C', true)
  t.settled(asSessionId('s1')) // its call never came
  r.body = 'later'
  expect(await t.before(asSessionId('s1'), { body: 'y' }, 'D')).toMatchObject({ body: 'later' })
  await expect(t.call({ token, op: 'edit', args: { body: 'y' } })).rejects.toThrow(
    'another ticket_edit of ENG-7 is open',
  ) // D not answered yet
  t.decided(asSessionId('s1'), 'D', true)
  await expect(t.call({ token, op: 'edit', args: { body: 'x' } })).rejects.toThrow(
    'another ticket_edit of ENG-7 is open',
  ) // not D's edit
  await t.call({ token, op: 'edit', args: { body: 'y' } })
  expect([r.writes, r.body]).toEqual([1, 'y'])
  await t.call({ token, op: 'edit', args: { body: 'z' } }) // none open: unasked, unchecked
  expect(r.writes).toBe(2)
})
