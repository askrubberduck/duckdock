// The client's side of agent ticket access (hosts/conn.ts): the agents mode applied to a host on connect and on change,
// and tracker.ask answered; the app layer (dock.json) sent the same way. Against a fake hostd that records what it is told.
import { afterAll, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import type { Socket } from 'bun'

import { VERSION, type DockSettings, type SyncedTrackers } from '../protocol.ts'
import { testHome, until } from '../test-hostd.ts'
import { syncedOf } from '../trackers/config.ts'
import type { Trackers } from '../trackers/tickets.ts'
import { createClient } from './hosts/conn.ts'

const home = await testHome('dd-ctrk-')
const was = process.env.DUCKDOCK_HOME
process.env.DUCKDOCK_HOME = home

const secrets = new Map<string, string>()
let synced: SyncedTrackers | null = null
const offers: boolean[] = [],
  answers: any[] = [],
  issued: string[] = [],
  docks: DockSettings[] = []
let sock: Socket<{ buf: string }> | undefined
let lag = 0 // ms before each answer: a slow host
const handlers: Record<string, (p: any) => unknown> = {
  'host.info': () => ({
    version: VERSION,
    pid: 1,
    busy: { sessions: 0, scripts: 0 },
    home: home,
    platform: 'test',
    tools: {},
  }),
  'host.bootstrap': () => ({ ...(handlers['host.info']!({}) as object), projects: [], workspaces: [], sessions: [] }),
  'secret.list': () => [...secrets.keys()].map((name) => ({ name, updatedAt: 1 })),
  'secret.set': (p) => (secrets.set(p.name, p.value), {}),
  'secret.delete': (p) => (secrets.delete(p.name), {}),
  'tracker.sync': (p) => ((synced = p.trackers), {}),
  'tracker.offer': (p) => (offers.push(p.on), {}),
  'tracker.answer': (p) => (answers.push(p), {}),
  'issues.api': (p) => (
    issued.push(`${p.method} ${p.path}`),
    { status: 200, headers: {}, body: p.path === '/user' ? '{"login":"me","id":1}' : '[]' }
  ),
  'settings.dock': (p) => (docks.push(p.dock), {}),
}
const server = Bun.listen<{ buf: string }>({
  unix: join(home, 'hostd.sock'),
  socket: {
    open: (s) => void ((s.data = { buf: '' }), (sock = s)),
    data(s, chunk) {
      const lines = (s.data.buf + chunk.toString()).split('\n')
      s.data.buf = lines.pop()!
      for (const l of lines) {
        const m = JSON.parse(l)
        let r: object
        try {
          r = { result: handlers[m.method]?.(m.params) ?? {} }
        } catch (e) {
          r = { error: { message: (e as Error).message } }
        }
        const out = JSON.stringify({ id: m.id, ...r }) + '\n'
        if (lag) setTimeout(() => s.write(out), lag)
        else s.write(out)
      }
    },
  },
})

const JIRA = { site: 'https://acme.atlassian.net', email: 'me@acme.com', token: 'jira-tok' }
let cfg: Trackers = { agents: 'sync', linear: { apiKey: 'lin-tok' }, jira: JIRA } // as the client connects
const fetched: string[] = []
const fakeFetch = (async (url: string) => {
  fetched.push(url)
  return new Response(
    JSON.stringify({
      data: {
        viewer: {
          assignedIssues: {
            nodes: [
              {
                identifier: 'ENG-1',
                title: 'Fix',
                url: 'https://l/ENG-1',
                updatedAt: '2026-10-01',
                state: { name: 'Todo', type: 'unstarted' },
              },
            ],
          },
        },
      },
    }),
  )
}) as unknown as typeof fetch
let dock: DockSettings | undefined = { branchPrefix: 'app/' }
let known = true
let broken = false // a hub's secrets.json does not read: only a strict read fails
const read = (strict?: boolean) => {
  if (strict && broken) throw new Error('secrets.json is not valid JSON')
  return cfg
}
let took: string | undefined
const client = createClient(
  ['local'],
  { read, known: () => known, fetch: fakeFetch },
  undefined,
  undefined,
  () => dock,
  { read: () => took, write: (_, v) => void (took = v ?? undefined) },
)
afterAll(async () => {
  await client.removeHost('local')
  server.stop(true)
  if (was === undefined) delete process.env.DUCKDOCK_HOME
  else process.env.DUCKDOCK_HOME = was
  await rm(home, { recursive: true, force: true })
})

const ask = (p: object) => sock!.write(JSON.stringify({ method: 'tracker.ask', params: p }) + '\n')

test('sync on connect: tokens as secrets, which trackers synced, no offer', async () => {
  await until(() => offers.length === 1)
  expect(Object.fromEntries(secrets)).toEqual({ DUCKDOCK_LINEAR_KEY: 'lin-tok', DUCKDOCK_JIRA_TOKEN: 'jira-tok' })
  expect(synced).toEqual({ linear: {}, jira: { site: JIRA.site, email: JIRA.email } })
  expect(offers).toEqual([false])

  cfg = { agents: 'sync', linear: { apiKey: 'lin-tok2' } } // Jira cleared, Linear rotated
  void client.trackersChanged!()
  await until(() => offers.length === 2)
  expect(Object.fromEntries(secrets)).toEqual({ DUCKDOCK_LINEAR_KEY: 'lin-tok2' })
  expect(synced).toEqual({ linear: {} })

  const gh = { site: 'https://github.com' },
    repos = { 'github.com/a/b': { tracker: 'github' as const }, 'github.com/a/c': { tracker: 'linear' as const } }
  cfg = { ...cfg, github: { ...gh, token: 'gh-tok' }, repos }
  await client.trackersChanged!()
  expect(synced).toEqual({ linear: {}, github: gh, repos })
  // a second Linear: its key goes by its own name and leaves with it; a host before 0.17.0 refuses it and gets the rest
  const added = [{ tracker: 'linear' as const, team: 'ENG' }, { tracker: 'linear-c1' as const, team: 'CL' }] // prettier-ignore
  cfg = { ...cfg, 'linear-c1': { apiKey: 'cl-tok', name: 'Client' }, repos: { ...repos, 'github.com/a/d': added } }
  await client.trackersChanged!()
  expect(synced).toEqual({ linear: {}, 'linear-c1': {}, github: gh, repos: { ...repos, 'github.com/a/d': added } })
  expect(secrets.get('DUCKDOCK_TRACKER_LINEAR_C1')).toBe('cl-tok')
  const sync = handlers['tracker.sync']!
  handlers['tracker.sync'] = (p) => {
    if ('linear-c1' in p.trackers) throw new Error('trackers.linear-c1: unknown setting')
    return sync(p)
  }
  await client.trackersChanged!()
  expect(synced).toEqual({ linear: {}, github: gh, repos: { ...repos, 'github.com/a/d': added[0]! } })
  expect(secrets.has('DUCKDOCK_TRACKER_LINEAR_C1')).toBe(false)
  handlers['tracker.sync'] = sync
  cfg = { agents: 'sync', linear: { apiKey: 'lin-tok2' } }
  await client.trackersChanged!()
  expect(Object.fromEntries(secrets)).toEqual({ DUCKDOCK_LINEAR_KEY: 'lin-tok2' })
  offers.splice(2) // as the tests below count them
})

test("a client without a trackers.json leaves the hub's tokens; a host that became a member loses them, one promoted gets them", async () => {
  const now = async () => {
    await client.trackersChanged!()
    return Object.fromEntries(secrets)
  }
  const note = (method: string, params: object) => sock!.write(JSON.stringify({ method, params }) + '\n')
  const had = { DUCKDOCK_LINEAR_KEY: 'lin-tok2' }
  const n = offers.length
  cfg = {}
  known = false
  expect(await now()).toEqual(had)
  cfg = { agents: 'sync', linear: { apiKey: 'lin-tok2' } }
  known = true
  note('member', { hub: { name: 'h', epoch: 1 } })
  await until(() => secrets.size === 0)
  expect(synced).toBeNull()
  note('hub', { members: ['m'] }) // promoted: the hub's leave of it still to come
  await until(() => secrets.size === 1)
  note('hub', { members: [] })
  note('member', { hub: { epoch: 2 } })
  expect(await now()).toEqual(had)
  offers.length = n // the next test counts its own
}, 10_000)

test('relay: what sync left is removed, the client offers and answers asks with its own trackers', async () => {
  cfg = { agents: 'relay', linear: { apiKey: 'lin-tok' }, repos: { 'github.com/a/b': { tracker: 'linear' } } }
  const search = { query: 'fix', origin: 'https://github.com/a/b.git' }
  void client.trackersChanged!()
  await until(() => offers.length === 3)
  expect(offers.at(-1)).toBe(true)
  expect(secrets.size).toBe(0)
  expect(synced).toBeNull()

  ask({ id: 'a1', op: 'search', args: search, trusted: false })
  await until(() => answers.length === 1)
  expect(answers[0]).toMatchObject({ id: 'a1', result: { tickets: [{ key: 'ENG-1', title: 'Fix' }] } })
  expect(fetched).toEqual(['https://api.linear.app/graphql'])

  broken = true // a relayed call takes no last good token
  ask({ id: 'a1b', op: 'search', args: { ...search, query: 'other' }, trusted: false })
  await until(() => answers.length === 2)
  expect(answers[1].error).toContain('secrets.json')
  broken = false
  answers.length = 1

  ask({ id: 'a2', op: 'delete', args: {}, trusted: true })
  ask({ id: 'a3', op: 'comment', args: { key: 'ENG-1', text: 'x' }, trusted: false })
  await until(() => answers.length === 3)
  expect(answers.slice(1)).toEqual([
    { id: 'a2', error: 'tracker op delete refused' },
    { id: 'a3', error: 'ticket comment refused: the project is not trusted' },
  ])
  expect(fetched.length).toBe(1)

  // An ask answered stays answered within its ttl, however many asks come after: a1 again runs nothing.
  for (let b = 0; b < 110; b++) {
    for (let i = 0; i < 10; i++) ask({ id: `n${b}-${i}`, op: 'delete', args: {}, trusted: true })
    await until(() => answers.length === 13 + 10 * b) // a write the socket takes whole
  }
  ask({ id: 'a1', op: 'search', args: search, trusted: false })
  await until(() => answers.length === 1104)
  expect(answers.at(-1)).toEqual(answers[0])
  expect(fetched.length).toBe(1)
  answers.splice(3) // the next tests count from a3
})

test('sync, a login on a host: no secret goes out, the client answers through that host, or passes while it is off', async () => {
  const n = offers.length,
    a = answers.length
  const repos = { 'github.com/a/b': { tracker: 'github' as const } },
    args = { origin: 'https://github.com/a/b.git' }
  cfg = { agents: 'sync', github: { site: 'https://github.com', host: 'local' }, repos }
  await client.trackersChanged!()
  expect(secrets.size).toBe(0)
  expect(synced).toEqual({ github: { site: 'https://github.com', host: '' }, repos })
  ask({ id: 'g1', op: 'search', args, trusted: false })
  await until(() => answers.length === a + 1)
  expect(answers.at(-1)).toMatchObject({ id: 'g1', result: { tickets: [] } })
  expect(issued.at(-1)).toStartWith('GET /repos/a/b/issues?')

  cfg = { ...cfg, github: { site: 'https://github.com', host: 'box' } }
  await client.trackersChanged!()
  expect(synced).toMatchObject({ github: { host: 'box' } })
  // a hub's own login is no member's own
  expect(syncedOf({ github: { site: 'https://github.com', host: '' } }, 'm').github?.host).toBe('the hub')
  expect(offers.slice(n)).toEqual([true, true])
  ask({ id: 'g2', op: 'comment', args: { ...args, key: 'GH-1', text: 'x' }, trusted: true })
  await until(() => answers.length === a + 2)
  expect(answers.at(-1)).toEqual({ id: 'g2', error: expect.stringContaining('box'), pass: true })
  offers.length = n // the next test counts its own
  answers.length = a
})

test('off: no offer, nothing synced, asks refused', async () => {
  secrets.set('DUCKDOCK_JIRA_TOKEN', 'old')
  cfg = { agents: 'off', jira: JIRA }
  void client.trackersChanged!()
  await until(() => offers.length === 4)
  expect(offers.at(-1)).toBe(false)
  expect(secrets.size).toBe(0)
  ask({ id: 'a4', op: 'get', args: { key: 'ENG-1' }, trusted: true })
  await until(() => answers.length === 4)
  expect(answers[3]).toEqual({ id: 'a4', error: 'this duckdock client does not relay tickets' })
})

test('runs on one host never overlap: sync then relay on a slow host ends with nothing synced', async () => {
  lag = 30
  try {
    const n = offers.length
    cfg = { agents: 'sync', linear: { apiKey: 'lin-tok' }, jira: JIRA }
    void client.trackersChanged!()
    cfg = { agents: 'relay', linear: { apiKey: 'lin-tok' } } // while the sync is on its way
    void client.trackersChanged!()
    await until(() => offers.length === n + 2)
    expect(secrets.size).toBe(0)
    expect(synced).toBeNull()
    expect(offers.at(-1)).toBe(true)
  } finally {
    lag = 0
  }
})

test('the app layer: the whole dock.json on connect, again on dockChanged', async () => {
  await until(() => docks.length >= 1)
  expect(docks[0]).toEqual({ branchPrefix: 'app/' })
  dock = { branchPrefix: 'app/', factory: { maxUsd: 4 } }
  expect(await client.dockChanged!()).toEqual([])
  expect(docks.at(-1)).toEqual(dock)
  // dock.json unparseable (readDock's undefined): nothing sent, the hosts keep the layer they have
  const n = docks.length
  dock = undefined
  expect(await client.dockChanged!()).toEqual([])
  expect(docks.length).toBe(n)
})

const say = (method: string, params: object) => sock!.write(JSON.stringify({ method, params }) + '\n')

test("a hub's member gets no app layer from a client; the hub does, and the edit it has not taken is said till it has", async () => {
  const me = () => client.hosts()[0]!
  dock = { branchPrefix: 'member/' }
  say('member', { hub: { name: 'h', connected: true } })
  await until(() => me().member?.name)
  const n = docks.length
  expect(await client.dockChanged!()).toEqual([])
  expect(docks.length).toBe(n)

  say('member', { hub: null })
  say('hub', { members: ['m'] })
  await until(() => took && docks.at(-1)?.branchPrefix === 'member/')
  expect(me().dockWait).toBeUndefined()

  lag = 200 // the hub is slow to take the next one
  try {
    dock = { branchPrefix: 'next/' }
    const sent = client.dockChanged!()
    await until(() => me().dockWait)
    expect(await sent).toEqual([])
    expect(me().dockWait).toBeUndefined()
  } finally {
    lag = 0
  }

  // refused: it still waits
  const ok = handlers['settings.dock']!
  handlers['settings.dock'] = () => {
    throw new Error('busy')
  }
  try {
    dock = { branchPrefix: 'third/' }
    expect(await client.dockChanged!()).toMatchObject([{ host: 'local' }])
    expect(me().dockWait).toBe(true)
  } finally {
    handlers['settings.dock'] = ok
  }
  expect(await client.dockChanged!()).toEqual([])
  expect(me().dockWait).toBeUndefined()
  // off line: an edit waits too, and goes with the connection
  sock!.end()
  await until(() => !me().connected)
  dock = { branchPrefix: 'fourth/' }
  await client.dockChanged!()
  expect(me().dockWait).toBe(true)
  await until(() => docks.at(-1)?.branchPrefix === 'fourth/' && !me().dockWait, 15_000)
}, 30_000)
