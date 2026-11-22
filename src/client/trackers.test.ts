// The client's side of agent ticket access (conn.ts): the agents mode applied to a host on connect and on change,
// and tracker.ask answered; the app layer (dock.json) sent the same way. Against a fake hostd that records what it is told.
import { afterAll, expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import type { Socket } from 'bun'

import { VERSION, type DockSettings, type SyncedTrackers } from '../protocol.ts'
import { testHome, until } from '../test-hostd.ts'
import type { Trackers } from '../tickets.ts'
import { createClient } from './conn.ts'
import { dockRead, patchDock, readDock } from './prefs.ts'

const home = await testHome('dd-ctrk-')
const was = process.env.DUCKDOCK_HOME
process.env.DUCKDOCK_HOME = home

const secrets = new Map<string, string>()
let synced: SyncedTrackers | null = null
const offers: boolean[] = [],
  answers: any[] = [],
  docks: DockSettings[] = []
let sock: Socket<{ buf: string }> | undefined
let lag = 0 // ms before each answer: a slow host
const handlers: Record<string, (p: any) => unknown> = {
  'host.info': () => ({ version: VERSION, platform: 'test', tools: {} }),
  'project.list': () => [],
  'workspace.list': () => [],
  'session.list': () => [],
  'secret.list': () => [...secrets.keys()].map((name) => ({ name, updatedAt: 1 })),
  'secret.set': (p) => (secrets.set(p.name, p.value), {}),
  'secret.delete': (p) => (secrets.delete(p.name), {}),
  'tracker.sync': (p) => ((synced = p.trackers), {}),
  'tracker.offer': (p) => (offers.push(p.on), {}),
  'tracker.answer': (p) => (answers.push(p), {}),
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
        const out = JSON.stringify({ id: m.id, result: handlers[m.method]?.(m.params) ?? {} }) + '\n'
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
const client = createClient(['local'], { read: () => cfg, fetch: fakeFetch }, undefined, undefined, () => dock)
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
})

test('relay: what sync left is removed, the client offers and answers asks with its own trackers', async () => {
  cfg = { agents: 'relay', linear: { apiKey: 'lin-tok' } }
  void client.trackersChanged!()
  await until(() => offers.length === 3)
  expect(offers.at(-1)).toBe(true)
  expect(secrets.size).toBe(0)
  expect(synced).toBeNull()

  ask({ id: 'a1', op: 'search', args: { query: 'fix' }, trusted: false })
  await until(() => answers.length === 1)
  expect(answers[0]).toMatchObject({ id: 'a1', result: { tickets: [{ key: 'ENG-1', title: 'Fix' }] } })
  expect(fetched).toEqual(['https://api.linear.app/graphql'])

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
  ask({ id: 'a1', op: 'search', args: { query: 'fix' }, trusted: false })
  await until(() => answers.length === 1104)
  expect(answers.at(-1)).toEqual(answers[0])
  expect(fetched.length).toBe(1)
  answers.splice(3) // the next tests count from a3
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

test('readDock: missing, blank or unparseable is undefined (nothing to send); dock.set starts a missing one from none, refuses an unparseable one', async () => {
  const f = join(home, 'dock.json')
  expect([readDock(f), readDock(f, true), dockRead(f)]).toEqual([undefined, {}, { dock: {}, missing: true }])
  await Bun.write(f, ' \n')
  expect([readDock(f), readDock(f, true)]).toEqual([undefined, {}])
  await Bun.write(f, '{ "branchPrefix": ')
  expect(readDock(f)).toBeUndefined()
  expect(() => readDock(f, true)).toThrow('fix or remove it before saving app settings')
  expect(dockRead(f)).toEqual({ error: expect.stringContaining(`${f}: `) })
  await Bun.write(f, JSON.stringify({ branchPrefix: 'x/', factory: { on: true, wip: 2, maxUsd: 1 } }))
  expect(readDock(f)).toEqual({ branchPrefix: 'x/', factory: { maxUsd: 1 } })
})

test('patchDock: a patch merges into dock.json, checked whole; a file that does not parse is refused and kept', async () => {
  const f = join(home, 'dock-patch.json')
  await Bun.write(f, JSON.stringify({ branchPrefix: 'x/', factory: { maxUsd: 2 } }))
  expect(patchDock({ factory: { maxUsd: 5, retries: 1 } }, f)).toEqual({
    branchPrefix: 'x/',
    factory: { maxUsd: 5, retries: 1 },
  })
  expect(patchDock({ factory: { retries: null } }, f)).toEqual({ branchPrefix: 'x/', factory: { maxUsd: 5 } })
  expect(await Bun.file(f).json()).toEqual({ branchPrefix: 'x/', factory: { maxUsd: 5 } })
  await Bun.write(f, '{ broken')
  expect(() => patchDock({ factory: { maxUsd: 6 } }, f)).toThrow('fix or remove it before saving app settings')
  expect(await Bun.file(f).text()).toBe('{ broken')
})
