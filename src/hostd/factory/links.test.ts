// An item's links (factory/factory.ts blocks, cycleOf): it waits for its blockers, a cycle goes to the human. Scripted agents,
// a fake gh, a real origin, the tracker as a relaying client.
import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'

import { heldBy } from '../../client/factory/held-by.ts'
import { needsYou } from '../../client/factory/lane.ts'
import { factoryScreen } from '../../client/factory/screen.ts'
import type { Client } from '../../client/types.ts'
import { git } from '../../node/git.ts'
import { deadBlockerOf, type FactoryItem, type Method, type Project, type TicketDraft, waitOf } from '../../protocol.ts'
import { type Ticket } from '../../trackers/tickets.ts'
import {
  act,
  agent,
  cleanup,
  client,
  fakeGh,
  line,
  type Mode,
  moveRig,
  polls,
  servers,
  temp,
  tracker,
  until,
  seats,
  tune,
} from '../hostd-harness.ts'
import { startServer } from '../server/server.ts'

afterEach(cleanup)
const { prIs } = fakeGh()

// Links (factory/factory.ts blocks, blockersOf, cycleOf): an item waits for its blockers, its ticket's blocked-by links read
// again at each check (an FP-<n>'s: the gate's), each cleared by fact (a commit in origin/main, a document accepted, a
// ticket done), not by its state. Scripted agents, a fake gh, a real origin, the tracker as a relaying client has it.
describe('blockers and cycles', () => {
  async function rig(mode: Mode = 'commit', factory: object = {}) {
    const l = await line(mode, factory)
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
      waits: [{ kind: 'blockers' }],
      parent: 'ENG-9',
    }) // its epic, as its ticket names it
    await reach('ENG-1', 'pr')
    await why('ENG-2', 'waits for ENG-1 (pr)')
    const sha = (await list()).log.find((x) => x.key === 'ENG-1' && x.from === 'build')!.reason! // its candidate, pushed to its branch only
    prIs({ state: 'MERGED', mergeCommit: { oid: sha }, baseRefName: 'main' })
    await reach('ENG-1', 'window')
    const base = (await git(src, ['symbolic-ref', '--short', 'HEAD'])).trim()
    await git(src, ['push', '-q', 'origin', `HEAD:refs/heads/${base}`]) // the project's branch on origin, without the commit
    await why('ENG-2', `waits for ENG-1 (merged, not in origin/${base})`)
    await polls(3) // polls past it
    expect((await item('ENG-2')).state).toBe('queued')
    await git(src, ['push', '-q', 'origin', `${sha}:refs/heads/${base}`])
    expect(waitOf(await left('ENG-2'), 'blockers')).toBeUndefined()
    await cleared('ENG-2', 'ENG-1')
  }, 30_000)

  // A dropped blocker's why: factory/policy/policy.test.ts's blockerWhy.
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
      expect((await reach('ENG-2', 'hold')).reason).toBe(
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

  // Else the human answers the same question once for each task, or a drop of the parked ones parks those behind them.
  test('3c: one blocker off the line asks one question for all that wait for it; its drop takes them all, its return frees them', async () => {
    const { c, p, enqueue, reach, list, item } = await rig('hang', { wip: 1 })
    await enqueue('ENG-1')
    await reach('ENG-1', 'build')
    await enqueue('ENG-2', ['ENG-1'])
    await enqueue('ENG-3', ['ENG-1'])
    await enqueue('ENG-4', ['ENG-3'])
    const off = async () => {
      await act(c, p.id, 'ENG-1', { do: 'stop' })
      await reach('ENG-1', 'hold')
      await act(c, p.id, 'ENG-1', { do: 'drop' })
      for (const k of ['ENG-2', 'ENG-3']) await reach(k, 'hold')
      const r = await list(),
        s = factoryScreen({ local: r }, { connected: ['local'], projectsOf: () => [p], sessionsOf: () => [] }, 0)
      expect([s.yous.length, needsYou(r)]).toEqual([1, 1])
      return heldBy(s.yous[0]!)!
    }
    const call = ((_: string, m: Method, x: object) => c.call(m, x)) as Client['call'],
      one = await off()
    expect(one.held.map((i) => i.key).toSorted()).toEqual(['ENG-2', 'ENG-3', 'ENG-4'])
    await one.answers[1]!.send(call)
    for (const k of ['ENG-2', 'ENG-3']) await reach(k, 'queued')
    await reach('ENG-1', 'build')
    await (await off()).answers[0]!.send(call)
    for (const k of ['ENG-2', 'ENG-3', 'ENG-4']) expect((await item(k)).state).toBe('dropped')
    // two off the line hold one task: once the first is back, it asks about the second
    await enqueue('ENG-5', ['ENG-3', 'ENG-4'])
    const asks = async (k: string) => until(async () => deadBlockerOf((await item('ENG-5')).why) === k, 10_000, k)
    await asks('ENG-3')
    await enqueue('ENG-3')
    await asks('ENG-4')
  }, 40_000)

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
    expect(await item('ENG-2')).toMatchObject({
      waits: [{ kind: 'blockers', keys: ['ENG-7'], off: ['ENG-7'] }],
      workspace: null,
    })
    // off: only what the human may queue, an epic by its open tickets
    tk.put('ENG-8', 'x', { children: ['ENG-10'] })
    tk.put('ENG-2', 'x', {
      blockedBy: [
        'ENG-7',
        'ENG-8',
        { key: 'ACME/CORE#5', category: 'todo', state: 'Todo' }, // another repository's
        { key: 'ENG-6', category: 'started', state: 'In Progress' }, // someone works on it
      ],
    })
    await until(
      async () => (waitOf(await item('ENG-2'), 'blockers')?.off.join() === 'ENG-7,ENG-10' ? true : null),
      10_000,
      'the tickets to queue',
    )
    tk.put('ENG-2', 'x')
    await left('ENG-2')
  }, 30_000)

  test("6: a cycle at any depth is not ready (or refused), through the tickets' links or a proposal's; so is a gate's key neither on the line nor in the tracker", async () => {
    const { c, p, a, enqueue, reach, item, tk, why } = await rig('hang')
    await enqueue('ENG-3', ['ENG-2'])
    expect(await enqueue('ENG-2', ['ENG-3'])).toMatchObject({
      state: 'proposed',
      reason: 'not ready: blockers: blockedBy makes a cycle: ENG-2 → ENG-3 → ENG-2',
      waits: [{ kind: 'go', by: 'ticket' }],
    })
    expect(await enqueue('ENG-4', ['ENG-4'])).toMatchObject({
      state: 'proposed',
      reason: 'not ready: blockers: blockedBy makes a cycle: ENG-4 → ENG-4',
      waits: [{ kind: 'go', by: 'ticket' }],
    })
    expect(waitOf(await item('ENG-3'), 'go')).toBeUndefined()
    await enqueue('ENG-1')
    await reach('ENG-1', 'build')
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
    await act(c, p.id, two, { do: 'go', blockedBy: [one] })
    await reach('ENG-42', 'queued')
    await expect(act(c, p.id, one, { do: 'go', blockedBy: ['ENG-42'] })).rejects.toThrow(
      `blockedBy makes a cycle: ${one} → ENG-42 → ${one}`,
    )
    expect((await item(one)).state).toBe('proposed')
    await expect(act(c, p.id, 'ENG-4', { do: 'go', blockedBy: ['ENG-1'] })).rejects.toThrow(
      "ENG-4's kind and blockers are its ticket's",
    )
    tk.strict = true
    await expect(act(c, p.id, one, { do: 'go', blockedBy: ['ENG-99'] })).rejects.toThrow(
      'blocker ENG-99 is neither on the line nor in the tracker',
    )
    tk.fail = 'linear: no issue ENG-99'
    await expect(act(c, p.id, one, { do: 'go', blockedBy: ['ENG-99'] })).rejects.toThrow(
      'blocker ENG-99: linear: no issue ENG-99',
    )
    tk.fail = null
    // the blocker filed after its dependent: no tracker link names an FP-<n>, the gate's wait is kept under its new key
    await act(c, p.id, one, { do: 'go' })
    await reach('ENG-43', 'queued')
    await why('ENG-42', 'waits for ENG-43 (queued)')
    expect((await item('ENG-42')).blockedBy).toEqual(['ENG-43'])
    expect(made.map((x) => [x.title, x.body])).toEqual([
      ['merge', 'Kind: code\n\ndo merge'],
      ['split', 'Kind: code\n\ndo split'],
    ])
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
    tune(seats(0))
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { on: true } } })
    const tk = await tracker(c)
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
    tk.put('ENG-2', 'do it', { blockedBy: ['ENG-1'] })
    const cli = (...args: string[]) =>
      Bun.spawn([process.execPath, join(import.meta.dir, '../../main.ts'), 'factory', ...args], {
        env: { ...process.env, DUCKDOCK_HOME: home },
        stdout: 'pipe',
        stderr: 'pipe',
      })
    const ok = cli('enqueue', p.id, 'ENG-2')
    expect([await ok.exited, await new Response(ok.stderr).text()]).toEqual([0, ''])
    expect(await new Response(ok.stdout).text()).toStartWith('ENG-2\tqueued\tcode')
    expect(
      (await c.call<{ items: FactoryItem[] }>('factory.list', { project: p.id })).items.find((i) => i.key === 'ENG-2'),
    ).toMatchObject({ waits: [{ kind: 'blockers', keys: ['ENG-1'] }] })
    expect(await cli('enqueue', '--after', 'ENG-1', p.id, 'ENG-3').exited).toBe(2) // the usage
  }, 30_000)
})
