// Links (factory.ts blocks, blockersOf, cycleOf): an item waits for its blockers, its ticket's blocked-by links read
// again at each check (an FP-<n>'s: the gate's), each cleared by fact (a commit in origin/main, a document accepted, a
// ticket done), not by its state. Scripted agents, a fake gh, a real origin, the tracker as a relaying client has it.
import { expect, test } from 'bun:test'
import { join } from 'node:path'

import type { FactoryItem, Project, TicketDraft } from '../protocol.ts'
import type { Ticket } from '../tickets.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import {
  agent,
  client,
  fakeGh,
  moveRig,
  polls,
  servers,
  temp,
  tracker,
  until,
  type Mode,
  seats,
  shared,
} from './hostd-harness.ts'
import { startServer } from './server.ts'

const { prIs } = fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

async function rig(mode: Mode = 'commit', factory: object = {}) {
  const l = await h.line(mode, factory)
  // key's ticket, blocked by blockedBy's (keys: open tickets)
  const enqueue = (key: string, blockedBy?: (string | Partial<Ticket>)[], kind?: string, parent?: string) =>
    l.enqueue(key, 'x', { ...(blockedBy && { blockedBy }), ...(kind && { kind }), ...(parent && { parent }) })
  const why = (key: string, reason: string) =>
    until(async () => ((await l.item(key)).reason === reason ? l.item(key) : null), 10_000, `${key}: ${reason}`)
  const left = (key: string) =>
    until(async () => ((await l.item(key)).state !== 'queued' ? l.item(key) : null), 10_000, `${key} started`)
  const cleared = async (key: string, what: string) =>
    expect((await l.list()).log.some((x) => x.key === key && x.reason === `blockers cleared: ${what}`)).toBe(true)
  return { ...l, enqueue, why, left, cleared }
}

test('1: a code blocker merged but its commit not in origin/main holds its dependent; the commit in main starts it', async () => {
  const { enqueue, reach, list, why, left, cleared, src, item } = await rig()
  expect(await enqueue('ENG-1')).toMatchObject({ parent: null })
  expect(await enqueue('ENG-2', ['ENG-1'], undefined, 'eng-9')).toMatchObject({
    state: 'queued',
    blockedBy: ['ENG-1'],
    blocked: true,
    parent: 'ENG-9',
  }) // its epic, as its ticket names it
  await reach('ENG-1', 'pr')
  await why('ENG-2', 'waits for ENG-1 (pr)')
  const sha = (await list()).log.find((x) => x.key === 'ENG-1' && x.to === 'claimed')!.reason! // its candidate, pushed to its branch only
  prIs({ state: 'MERGED', mergeCommit: { oid: sha }, baseRefName: 'main' })
  await reach('ENG-1', 'merged')
  const base = (await git(src, ['symbolic-ref', '--short', 'HEAD'])).trim()
  await git(src, ['push', '-q', 'origin', `HEAD:refs/heads/${base}`]) // the project's branch on origin, without the commit
  await why('ENG-2', `waits for ENG-1 (merged, not in origin/${base})`)
  await polls(3) // polls past it
  expect((await item('ENG-2')).state).toBe('queued')
  await git(src, ['push', '-q', 'origin', `${sha}:refs/heads/${base}`])
  expect((await left('ENG-2')).blocked).toBe(false)
  await cleared('ENG-2', 'ENG-1')
}, 30_000)

test('2: a document blocker delivered holds its dependent; accepted, it starts', async () => {
  const { c, p, enqueue, home, why, left, cleared, reach } = await rig('hang')
  await enqueue('ENG-1', undefined, 'research')
  await reach('ENG-1', 'working')
  openDb(home).raw.run("UPDATE factory_items SET state = 'delivered' WHERE key = 'ENG-1'") // its review passed
  await enqueue('ENG-2', ['ENG-1'])
  await why('ENG-2', 'waits for ENG-1 (delivered)')
  await c.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'accept' })
  await left('ENG-2')
  await cleared('ENG-2', 'ENG-1')
}, 30_000)

// A dropped blocker's why: factory-policy.test.ts's blockerWhy.
// A blocker closed parks its dependent; the tracker fixed (done, or the link gone), it goes back by itself.
for (const [n, fix, what] of [
  ['3', 'its ticket done', 'ENG-1'],
  ['3b', 'the link gone', 'none left'],
] as const)
  test(`${n}: a blocker closed sends its dependent to the human, with why; ${fix}, the dependent goes by itself`, async () => {
    const { enqueue, reach, list, tk } = await rig()
    await enqueue('ENG-1')
    await enqueue('ENG-2', ['ENG-1'])
    await reach('ENG-1', 'pr')
    prIs({ state: 'CLOSED', mergeCommit: null })
    await reach('ENG-1', 'closed')
    expect((await reach('ENG-2', 'waiting-human')).reason).toBe(
      'blocker ENG-1 closed: mark ENG-1 done or drop the link in the tracker; it goes on by itself then',
    )
    tk.put('ENG-2', 'x', n === '3' ? { blockedBy: [{ key: 'ENG-1', category: 'done', state: 'Done' }] } : {})
    const logged = (reason: string) =>
      until(
        async () => (await list()).log.some((x) => x.key === 'ENG-2' && x.reason === reason) || null,
        10_000,
        reason,
      )
    await logged(`blockers cleared (${n === '3' ? 'ENG-1' : 'none'}): back in the queue`)
    await logged(`blockers cleared: ${what}`)
  }, 30_000)

test('4: a ticket off the line: open, it waits; its own ticket unreadable, it waits; the link gone, done or canceled, it starts', async () => {
  const { enqueue, why, left, cleared, item, tk } = await rig('hang')
  await enqueue('ENG-2', [
    { key: 'ENG-9', category: 'started', state: 'In Progress' },
    { key: 'ENG-8', category: 'canceled', state: 'Canceled' },
  ]) // canceled: cleared, as the card has it
  await why('ENG-2', 'waits for ENG-9 (In Progress in the tracker)')
  tk.fail = 'linear: 503'
  await why('ENG-2', 'ticket unreadable: linear: 503')
  await polls(3)
  expect((await item('ENG-2')).state).toBe('queued')
  tk.fail = null
  tk.put('ENG-2', 'x', {
    blockedBy: [
      { key: 'ENG-9', category: 'done', state: 'Done' },
      { key: 'ENG-8', category: 'canceled', state: 'Canceled' },
    ],
  }) // read at each check: no copy
  await left('ENG-2')
  await cleared('ENG-2', 'ENG-9, ENG-8')
}, 30_000)

test("5: a link added after enqueue holds the run's start; one removed lets it go", async () => {
  const { c, p, enqueue, why, left, tk, item } = await rig('hang')
  await c.call('factory.halt', { project: p.id, on: true })
  await enqueue('ENG-2')
  tk.put('ENG-2', 'x', { blockedBy: ['ENG-7'] })
  await c.call('factory.halt', { project: p.id, on: false })
  await why('ENG-2', 'waits for ENG-7 (Todo in the tracker)')
  expect(await item('ENG-2')).toMatchObject({ blocked: true, blockedBy: ['ENG-7'], workspace: null })
  tk.put('ENG-2', 'x')
  await left('ENG-2')
}, 30_000)

test("6: a cycle at any depth is not ready (or refused), through the tickets' links or a proposal's; so is a gate's key neither on the line nor in the tracker", async () => {
  const { c, p, a, enqueue, reach, item, tk, why } = await rig('hang')
  await enqueue('ENG-3', ['ENG-2'])
  expect(await enqueue('ENG-2', ['ENG-3'])).toMatchObject({
    state: 'proposed',
    reason: 'not ready: blockers: blockedBy makes a cycle: ENG-2 → ENG-3 → ENG-2',
    notReady: true,
  })
  expect(await enqueue('ENG-4', ['ENG-4'])).toMatchObject({
    state: 'proposed',
    reason: 'not ready: blockers: blockedBy makes a cycle: ENG-4 → ENG-4',
    notReady: true,
  })
  expect((await item('ENG-3')).notReady).toBeUndefined()
  await enqueue('ENG-1')
  await reach('ENG-1', 'working')
  const token = await until(() => a.tokens[0] ?? null, 10_000, "the builder's agent")
  const propose = async (title: string) =>
    (await c.call<{ key: string }>('factory.propose', { token, title, prompt: `do ${title}` })).key
  const [one, two] = [await propose('split'), await propose('merge')]
  // each filed as a ticket on its go (ENG-42, ENG-43: a Kind line and a criteria section written)
  await c.call('project.setTrust', { project: p.id, mode: 'trusted' })
  const made: TicketDraft[] = []
  tk.create = (items) => {
    const key = `ENG-${42 + made.length}`
    made.push(...items)
    tk.put(key, items[0]!.body, { title: items[0]!.title })
    return { created: [{ ref: 'p', key, url: `https://tracker.test/${key}` }] }
  }
  await c.call('factory.gate', { project: p.id, key: two, verdict: 'go', blockedBy: [one] })
  await reach('ENG-42', 'queued')
  await expect(
    c.call('factory.gate', { project: p.id, key: one, verdict: 'go', blockedBy: ['ENG-42'] }),
  ).rejects.toThrow(`blockedBy makes a cycle: ${one} → ENG-42 → ${one}`)
  expect((await item(one)).state).toBe('proposed')
  await expect(
    c.call('factory.gate', { project: p.id, key: 'ENG-3', verdict: 'go', blockedBy: ['ENG-1'] }),
  ).rejects.toThrow("ENG-3's kind and blockers are its ticket's")
  tk.strict = true
  await expect(
    c.call('factory.gate', { project: p.id, key: one, verdict: 'go', blockedBy: ['ENG-99'] }),
  ).rejects.toThrow('blocker ENG-99 is neither on the line nor in the tracker')
  tk.fail = 'linear: no issue ENG-99'
  await expect(
    c.call('factory.gate', { project: p.id, key: one, verdict: 'go', blockedBy: ['ENG-99'] }),
  ).rejects.toThrow('blocker ENG-99: linear: no issue ENG-99')
  tk.fail = null
  // the blocker filed after its dependent: no tracker link names an FP-<n>, the gate's wait is kept under its new key
  await c.call('factory.gate', { project: p.id, key: one, verdict: 'go' })
  await reach('ENG-43', 'queued')
  await why('ENG-42', 'waits for ENG-43 (queued)')
  expect((await item('ENG-42')).blockedBy).toEqual(['ENG-43'])
  expect(made.map((x) => [x.title, x.body])).toEqual([
    ['merge', 'Kind: code\n\ndo merge'],
    ['split', 'Kind: code\n\ndo split'],
  ])
}, 30_000)

test("7: a waiting item holds no wip place: the project's next item starts", async () => {
  const { enqueue, reach, item, why } = await rig('hang', { wip: 2 })
  await enqueue('ENG-1')
  await reach('ENG-1', 'working')
  await enqueue('ENG-2', ['ENG-1'])
  await enqueue('ENG-3')
  await reach('ENG-3', 'working')
  await why('ENG-2', 'waits for ENG-1 (working)')
  expect((await item('ENG-2')).state).toBe('queued')
}, 30_000)

test("8: duckdock factory enqueue <project> <KEY>: the ticket's blockers, no --after", async () => {
  const home = await temp()
  servers.push(
    (await startServer(
      home,
      () => agent('hang').factory,
      undefined,
      undefined,
      undefined,
      undefined,
      () => false,
    ))!,
  ) // the CLI is this process's child
  const c = await client(join(home, 'hostd.sock'))
  const p = await c.call<Project>('project.add', { path: (await moveRig()).src })
  await c.call('settings.setLocal', { project: p.id, patch: { factory: { ...seats(0) } } })
  const tk = await tracker(c)
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  tk.put('ENG-2', 'do it', { blockedBy: ['ENG-1'] })
  const cli = (...args: string[]) =>
    Bun.spawn([process.execPath, join(import.meta.dir, '../main.ts'), 'factory', ...args], {
      env: { ...process.env, DUCKDOCK_HOME: home },
      stdout: 'pipe',
      stderr: 'pipe',
    })
  const ok = cli('enqueue', p.id, 'ENG-2')
  expect([await ok.exited, await new Response(ok.stderr).text()]).toEqual([0, ''])
  expect(await new Response(ok.stdout).text()).toStartWith('ENG-2\tqueued\tcode')
  expect(
    (await c.call<{ items: FactoryItem[] }>('factory.list', { project: p.id })).items.find((i) => i.key === 'ENG-2'),
  ).toMatchObject({ blockedBy: ['ENG-1'], blocked: true })
  expect(await cli('enqueue', '--after', 'ENG-1', p.id, 'ENG-3').exited).toBe(2) // the usage
}, 30_000)
