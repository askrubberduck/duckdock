// Kinds by config and the model router (factory.ts kindsOf, builderOf, routeOf; design 8b): an owner's kind of work in
// [factory.kinds], its instruction and criteria; factory.route's shares by kind and builder model, and route.auto's pick.
// Scripted agents (held: the test ends each turn).
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { routeReport } from '../client/factory-cli.ts'
import type { AdapterFactory, FactoryItem, FactoryMetrics, FactoryRoute, Project, SettingsView } from '../protocol.ts'
import { wilson } from '../stats.ts'
import { openDb } from './db.ts'
import { agent, cleanup, client, line, moveRig, start, temp, tracker, until, seats, ids } from './hostd-harness.ts'

afterEach(cleanup)
const DAY = 86_400_000

test("1: a configured document kind takes the document path, its criteria in the review; an unknown kind is refused; a built-in kind's done is fixed", async () => {
  const kinds = { 'security-review': { done: 'document', criteria: ['no secret is logged'] } }
  const { c, p, a, reach, enqueue, enqueueText } = await line('held', {
    ...seats(1),
    kinds,
    accept: { 'security-review': 'human' },
  })
  expect((await enqueue('ENG-9', 'x', { kind: 'fuzz' })).reason).toBe(
    "not ready: kind: ENG-9's Kind must be one of code, research, analytics, experiment, plan, security-review",
  )
  await expect(
    c.call('settings.setLocal', { project: p.id, patch: { factory: { kinds: { research: { done: 'commits' } } } } }),
  ).rejects.toThrow(`local.factory.kinds.research.done must be "document" (a built-in kind's)`)
  await expect(
    c.call('settings.setLocal', { project: p.id, patch: { factory: { kinds: { migration: { instruction: 'x' } } } } }),
  ).rejects.toThrow('local.factory.kinds.migration.done must be set')
  await enqueueText('ENG-1', 'ENG-1: audit the login\n\n## Acceptance criteria\n- every endpoint is listed', {
    kind: 'security-review',
  })
  await reach('ENG-1', 'working')
  const token = await until(() => a.tokens[0] ?? null, 10_000, 'the builder')
  expect(await until(() => a.sends[0] ?? null, 10_000, 'the prompt')).toContain(
    'hand it in with the factory_result tool',
  )
  await c.call('factory.result', { token, text: '# Review\n\nNo secret is logged.' })
  ;(await until(() => a.emits[0] ?? null, 10_000, 'its turn'))({ type: 'turn_complete', costUsd: 0.5 })
  const i = await until(() => (a.revs[0]?.sends.length ? a.revs[0] : null), 10_000, 'the reviewer')
  expect(i.sends[0]).toContain(
    '- c1: every endpoint is listed\n- c2: no secret is logged\n- c3: its conclusions rest on sources or data',
  )
  await c.call('factory.verdict', {
    token: i.token,
    criteria: ids(i.sends[0]!).map((id) => ({ id, pass: true, evidence: 'read it' })),
  })
  i.emits.at(-1)!({ type: 'turn_complete' })
  expect(await reach('ENG-1', 'delivered')).toMatchObject({ kind: 'security-review', acceptor: 'human' })
  await c.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'accept' })
  const [m] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
  expect(m!.kinds).toEqual([{ kind: 'security-review', accepted: 1, rejected: 0, escaped: 0, usdPerAccepted: 0.5 }])
}, 30_000)

test("2: a kind's instruction is in the builder's prompt after the standard one, its prefix the same for two tasks of the kind", async () => {
  const { a, reach, enqueue } = await line('held', {
    wip: 2,
    kinds: { migration: { done: 'commits', instruction: 'Write the down migration too.' } },
  })
  for (const k of ['ENG-1', 'ENG-2']) await enqueue(k, 'x', { title: `migrate table ${k}`, kind: 'migration' })
  await reach('ENG-2', 'working')
  const [x, y] = await until(() => (a.sends.length >= 2 ? a.sends : null), 10_000, 'both prompts')
  const head = (s: string) => s.slice(0, s.indexOf('ENG-'))
  expect(head(x!)).toBe(head(y!))
  expect(head(x!).indexOf('Commit your work')).toBeLessThan(head(x!).indexOf('Write the down migration too.'))
  expect(head(x!)).toEndWith('Write the down migration too.\n\n---\n')
}, 30_000)

// Ended runs of the project, as the log and its rows have them: [key, kind, done, model, end, spent], all claude's.
function seed(home: string, project: string, runs: [string, string, string, string, string, number][]) {
  const db = openDb(home).raw,
    now = Date.now()
  for (const [key, kind, done, model, end, spent] of runs) {
    db.query(
      "INSERT INTO factory_items (project, key, state, prompt, kind, done, builder_agent, builder_model, spent, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'claude', ?, ?, 0, 0)",
    ).run(project, key, end, key, kind, done, model, spent)
    for (const [from, to, ago] of [
      [null, 'queued', 3],
      ['queued', 'working', 2],
      [done === 'document' ? 'delivered' : 'merged', end, 1],
    ] as const) {
      db.query(
        'INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run) VALUES (?, ?, ?, ?, ?, NULL, 1)',
      ).run(project, key, now - ago * DAY, from, to)
    }
  }
}

test('3: factory.route over seeded runs gives shares, intervals and the best model; under minN no best', async () => {
  const { c, p, home } = await line('hang')
  seed(home, p.id, [
    ...[1, 2, 3, 4].map(
      (n) =>
        [`R-${n}`, 'research', 'document', 'opus', 'accepted', 1] as [string, string, string, string, string, number],
    ),
    ['R-5', 'research', 'document', 'opus', 'escaped', 1],
    ...[1, 2, 3].map(
      (n) =>
        [`S-${n}`, 'research', 'document', 'sonnet', 'accepted', 0.5] as [
          string,
          string,
          string,
          string,
          string,
          number,
        ],
    ),
    ['C-1', 'code', 'commits', 'opus', 'kept', 2],
    ['C-2', 'code', 'commits', 'opus', 'closed', 2],
  ])
  // A run moved on past an end (a kill revised to go, working again) is unfinished: the router counts it nowhere.
  const db = openDb(home).raw,
    now = Date.now()
  db.query(
    "INSERT INTO factory_items (project, key, state, prompt, kind, done, builder_agent, builder_model, spent, created_at, updated_at) VALUES (?, 'R-6', 'working', 'R-6', 'research', 'document', 'claude', 'opus', 1, 0, 0)",
  ).run(p.id)
  for (const [from, to, ago] of [
    [null, 'proposed', 4],
    ['proposed', 'queued', 3],
    ['queued', 'dropped', 2],
    ['dropped', 'queued', 1],
    ['queued', 'working', 0.5],
  ] as const)
    db.query(
      "INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run) VALUES (?, 'R-6', ?, ?, ?, NULL, 1)",
    ).run(p.id, now - ago * DAY, from, to)
  const [r] = await c.call<FactoryRoute[]>('factory.route', { project: p.id })
  const [lo4, hi4] = wilson(4, 5),
    [lo3, hi3] = wilson(3, 3),
    [lo1, hi1] = wilson(1, 2)
  const opus = { agent: 'claude' as const, model: 'opus', k: 4, n: 5, lo: lo4, hi: hi4, usd: 5, usdPerOk: 5 / 4 }
  expect(r).toEqual({
    project: p.id,
    days: 30,
    minN: 5,
    auto: false,
    kinds: [
      {
        kind: 'code',
        models: [{ agent: 'claude', model: 'opus', k: 1, n: 2, lo: lo1, hi: hi1, usd: 4, usdPerOk: 4 }],
        best: null,
      },
      {
        kind: 'research',
        models: [{ agent: 'claude', model: 'sonnet', k: 3, n: 3, lo: lo3, hi: hi3, usd: 1.5, usdPerOk: 0.5 }, opus],
        best: opus,
      }, // sonnet's bound is higher, its n under 5
    ],
  })
  await c.call('settings.setLocal', { project: p.id, patch: { factory: { route: { minN: 3 } } } })
  expect((await c.call<FactoryRoute[]>('factory.route', { project: p.id }))[0]!.kinds[1]!.best).toMatchObject({
    model: 'sonnet',
  })
}, 30_000)

test("4: route.auto gives a new task the best model, logged why; the kind's own model wins; no candidate or auto off: the project's", async () => {
  const models: (string | null)[] = []
  const l = await line(
    'held',
    { wip: 9, builder: { agent: 'claude', model: 'sonnet-p' }, route: { auto: true } },
    undefined,
    (f): AdapterFactory =>
      async (o) => (models.push(o.model ?? null), f(o)),
  )
  const put = async (key: string, n: number) => {
    await l.enqueue(key, 'x', { title: 'look into it', kind: 'research' })
    return until(() => (models.length >= n ? models[n - 1] : null), 10_000, `${key}'s builder`)
  }
  const notes = async (key: string) =>
    (await l.list()).log.filter((x) => x.key === key && x.reason?.startsWith('model by route')).map((x) => x.reason)
  expect(await put('ENG-1', 1)).toBe('sonnet-p') // no candidate yet
  seed(
    l.home,
    l.p.id,
    [1, 2, 3, 4, 5].map((n) => [`R-${n}`, 'research', 'document', 'opus', 'accepted', 1]),
  )
  expect(await put('ENG-2', 2)).toBe('opus')
  expect(await notes('ENG-2')).toEqual(['model by route: claude opus (5/5, 57–100%)'])
  expect(
    openDb(l.home).raw.query("SELECT builder_agent, builder_model FROM factory_items WHERE key = 'ENG-2'").get(),
  ).toEqual({ builder_agent: 'claude', builder_model: 'opus' })
  await l.c.call('settings.setLocal', {
    project: l.p.id,
    patch: { factory: { kinds: { research: { builder: { agent: 'claude', model: 'haiku' } } } } },
  })
  expect(await put('ENG-3', 3)).toBe('haiku')
  await l.c.call('settings.setLocal', { project: l.p.id, patch: { factory: { kinds: null, route: null } } })
  expect(await put('ENG-4', 4)).toBe('sonnet-p') // auto is off by default
  expect([await notes('ENG-1'), await notes('ENG-3'), await notes('ENG-4')]).toEqual([[], [], []])
}, 30_000)

test("5: kinds and the router hold from the project file only while it is trusted: an agent's edit drops them", async () => {
  const c = await client((await start(await temp(), agent('hang').factory)).path)
  const tk = await tracker(c)
  const { src } = await moveRig()
  const file = (route: string) =>
    writeFileSync(
      join(src, '.duckdock/settings.toml'),
      `[factory]\nwip = 1\n[factory.kinds.security-review]\ndone = "document"\n[factory.route]\nauto = ${route}\n`,
    )
  mkdirSync(join(src, '.duckdock'))
  file('false')
  const p = await c.call<Project>('project.add', { path: src })
  await c.call('settings.trust', {
    project: p.id,
    hash: (await c.call<SettingsView>('settings.get', { project: p.id })).trust!.hash,
  })
  await c.call('factory.halt', { project: p.id, on: true }) // enqueued, not started
  tk.put('ENG-1', 'x', { kind: 'security-review' })
  expect(
    (await c.call<{ items: FactoryItem[] }>('factory.enqueue', { project: p.id, key: 'ENG-1' })).items[0],
  ).toMatchObject({ kind: 'security-review' })
  file('true') // an agent turning the router on
  expect((await c.call<SettingsView>('settings.get', { project: p.id })).trust!.state).toBe('changed')
  await expect(c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })).rejects.toThrow('no factory settings')
  expect((await c.call<FactoryRoute[]>('factory.route', { project: p.id }))[0]!.auto).toBe(false)
}, 30_000)

test("6: the builder's model as resolved (the factory's builder, then as it reports it), pinned when its chat is made again", async () => {
  const models: (string | null)[] = []
  const l = await line(
    'held',
    { builder: { agent: 'claude', model: 'opus-h' } },
    undefined,
    (f): AdapterFactory =>
      async (o) => (models.push(o.model ?? null), f(o)),
  )
  const pinned = () => openDb(l.home).raw.query("SELECT builder_model FROM factory_items WHERE key = 'ENG-1'").get()
  await l.enqueue('ENG-1', 'x', { title: 'fix it' })
  const turn = await until(() => l.a.emits[0] ?? null, 10_000, 'its turn')
  expect(pinned()).toEqual({ builder_model: 'opus-h' }) // the builder's, resolved
  turn({ type: 'turn_complete', model: 'claude-opus-h-1' })
  expect(
    await until(() => (pinned() as any)?.builder_model === 'claude-opus-h-1' || null, 10_000, 'the reported model'),
  ).toBe(true)
  expect(models).toEqual(['opus-h'])
  await l.c.call('settings.setLocal', {
    project: l.p.id,
    patch: { factory: { builder: { agent: 'claude', model: 'sonnet-h' } } },
  })
  await until(() => l.a.sends[1] ?? null, 10_000, 'the retry')
  await l.c.call('session.remove', { session: (await l.item('ENG-1')).session })
  await l.reach('ENG-1', 'waiting-human')
  await l.c.call('factory.resolve', { project: l.p.id, key: 'ENG-1', to: 'queued' })
  await until(() => (models.length > 1 ? true : null), 10_000, 'the new chat')
  expect(models[1]).toBe('claude-opus-h-1')
}, 30_000)

test("8: the human's model at enqueue wins over the kind's and the router's; stored on the run", async () => {
  const models: (string | null)[] = []
  const l = await line(
    'held',
    { wip: 9, route: { auto: true }, kinds: { research: { builder: { agent: 'claude', model: 'haiku' } } } },
    undefined,
    (f): AdapterFactory =>
      async (o) => (models.push(o.model ?? null), f(o)),
  )
  seed(
    l.home,
    l.p.id,
    [1, 2, 3, 4, 5].map((n) => [`R-${n}`, 'research', 'document', 'opus', 'accepted', 1]),
  )
  await expect(l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-9', agent: 'vim' })).rejects.toThrow(
    'agent must be one of',
  )
  await l.enqueue('ENG-1', 'x', { title: 'look', kind: 'research' }, { model: 'pick-m' })
  expect(await until(() => models[0] ?? null, 10_000, 'the builder')).toBe('pick-m')
  expect(
    openDb(l.home).raw.query("SELECT builder_agent, builder_model FROM factory_items WHERE key = 'ENG-1'").get(),
  ).toEqual({ builder_agent: 'claude', builder_model: 'pick-m' })
}, 30_000)

test('12: a builder agent turned off on the host parks its item with the reason; turned on and resolved, it starts', async () => {
  const l = await line('held')
  await l.c.call('settings.setHost', { patch: { agents: { claude: { off: true } } } })
  await l.enqueue('ENG-1', 'x', { title: 'fix it' })
  const parked = await l.reach('ENG-1', 'waiting-human')
  expect(parked.why).toEqual({ code: 'agentOff', args: { agent: 'claude' } })
  expect(l.a.sends).toEqual([])
  await l.c.call('settings.setHost', { patch: { agents: { claude: { off: null } } } })
  await l.c.call('factory.resolve', { project: l.p.id, key: 'ENG-1', to: 'queued' })
  await l.reach('ENG-1', 'working')
}, 30_000)

test("9: the CLI's route report marks the best model by agent and model (a JSON copy, as it comes over RPC)", () => {
  const m = (model: string, k: number) => ({
    agent: 'claude' as const,
    model,
    k,
    n: 5,
    lo: k / 10,
    hi: 1,
    usdPerOk: 1,
  })
  const r: FactoryRoute = JSON.parse(
    JSON.stringify({
      project: 'p',
      days: 30,
      minN: 5,
      auto: false,
      kinds: [{ kind: 'code', models: [m('sonnet', 4), m('opus', 3)], best: m('sonnet', 4) }],
    }),
  )
  expect(
    routeReport('p', r)
      .split('\n')
      .filter((x) => x.includes('*')),
  ).toEqual(['    * claude sonnet\t4/5 [40–100%]\t$1.00/ok'])
})

test("10: the human's pick is no builder till a chat is made: picked runs dropped unstarted count nowhere", async () => {
  const { c, p, home, enqueue } = await line('hang')
  await c.call('factory.halt', { project: p.id, on: true })
  for (const k of ['ENG-1', 'ENG-2', 'ENG-3', 'ENG-4'])
    await enqueue(k, 'x', { title: 'look', kind: 'research' }, { model: 'opus' })
  const db = openDb(home).raw
  db.query("UPDATE factory_items SET state = 'dropped' WHERE project = ?").run(p.id)
  for (const k of ['ENG-1', 'ENG-2', 'ENG-3', 'ENG-4'])
    db.query(
      "INSERT INTO factory_log (project, key, ts, from_state, to_state, reason, run) VALUES (?, ?, ?, 'queued', 'dropped', NULL, 1)",
    ).run(p.id, k, Date.now())
  seed(home, p.id, [['R-1', 'research', 'document', 'opus', 'accepted', 1]])
  expect((await c.call<FactoryRoute[]>('factory.route', { project: p.id }))[0]!.kinds[0]).toMatchObject({
    models: [{ model: 'opus', k: 1, n: 1 }],
    best: null,
  })
  expect(db.query("SELECT pick_agent, pick_model, builder_agent FROM factory_items WHERE key = 'ENG-1'").get()).toEqual(
    { pick_agent: 'claude', pick_model: 'opus', builder_agent: null },
  )
}, 30_000)

test("11: a late turn's reported model goes on its run after a stop, a drop and a new run of the key; a new chat asking so takes that form", async () => {
  const models: (string | null)[] = []
  const l = await line(
    'held',
    { builder: { agent: 'claude', model: 'opus' } },
    undefined,
    (f): AdapterFactory =>
      async (o) => (models.push(o.model ?? null), f(o)),
  )
  const db = openDb(l.home).raw
  await l.enqueue('ENG-1', 'x', { title: 'fix it' })
  const late = await until(() => l.a.emits[0] ?? null, 10_000, 'its turn')
  await l.c.call('factory.stop', { project: l.p.id, key: 'ENG-1' })
  await l.c.call('factory.resolve', { project: l.p.id, key: 'ENG-1', to: 'dropped' })
  await l.c.call('factory.halt', { project: l.p.id, on: true })
  await l.enqueue('ENG-1', 'x', { title: 'fix it again' }) // run 2, not started
  late({ type: 'turn_complete', model: 'claude-opus-5-5' })
  await until(
    () =>
      (db.query("SELECT builder_model FROM factory_runs WHERE key = 'ENG-1'").get() as any)?.builder_model
        === 'claude-opus-5-5' || null,
    10_000,
    "the archived run's model",
  )
  expect(db.query("SELECT builder_model FROM factory_items WHERE key = 'ENG-1'").get()).toEqual({
    builder_model: null,
  })
  await l.c.call('factory.halt', { project: l.p.id, on: false })
  await until(() => (models.length > 1 ? true : null), 10_000, "run 2's chat")
  expect(models[1]).toBe('opus') // asked as the settings say
  expect(db.query("SELECT builder_asked, builder_model FROM factory_items WHERE key = 'ENG-1'").get()).toEqual({
    builder_asked: 'opus',
    builder_model: 'claude-opus-5-5',
  }) // one model, one group
}, 30_000)
