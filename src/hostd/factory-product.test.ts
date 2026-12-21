// The product and its watch (factory-product.ts): what waits for the human goes to the product chat first, its
// decision in effect once the watch finds it in order. Scripted agents, a fake watch service.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { claudeOptions } from '../adapters/claude.ts'
import {
  AGENT_METHODS,
  type FactoryDecision,
  type FactoryItem,
  type FactoryMetrics,
  type Project,
  type Result,
  type SettingsView,
  type Workspace,
  waitOf,
} from '../protocol.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import {
  act,
  aTick,
  agent,
  cleanup,
  client,
  commit,
  fakeFetch,
  fakeGh,
  line,
  moveRig,
  type Reviewer,
  start,
  temp,
  until,
  watchReply,
  watchUser,
  seats,
  worded,
} from './hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// The product and its watch (factory.ts toProduct, productStep, decide, watchStep, confirm): what waits for the human
// goes to the project's product chat first; its factory_decide is journaled and takes effect through the human's own
// paths only once the watch (typesafe here, fetch faked: no real model) finds it in order. Scripted agents
// (held: the test ends each turn; the product chat apart, as a role's).
describe("the product's decisions", () => {
  const ROLES = {
    pm: { agent: 'claude', brief: 'You own the roadmap of logins.' },
    architect: { agent: 'claude', brief: 'You own the module boundaries.' },
  }
  const WATCH = 'typesafe'
  const GATE = { agent: 'typesafe' } as const // the watch's config; WATCH its spec (gateSpec)
  const PINNED = 'typesafe:jev-latest' // its evals' model: the host's typesafe model pinned
  const SECRET = 'tok-s3cr3t-9931'

  // The watch's endpoint: says(user message) names its answer and how sure; each request kept. held: a request waits.
  let says: (user: string) => { answer: string; p?: number } = () => ({ answer: 'ok' }),
    held: Promise<void> | null = null
  const bodies = fakeFetch(/^http:\/\/watch\.test\//, async ({ body }) => {
    if (held) await held
    return watchReply(body, says(watchUser(body)))
  })
  afterEach(() => void ((says = () => ({ answer: 'ok' })), (held = null)))

  // ENG-1 working, its builder's token in hand; the product pm, the watch unless watch is null.
  async function product(factory: object = {}, watch: object | null = {}) {
    const l = await line('held', {
      product: { role: 'pm', goal: 'Fast, safe logins' },
      ...(watch && { watch: { model: GATE, ...watch } }),
      ...factory,
    })
    await l.c.call('settings.setLocal', { project: l.p.id, patch: { roles: ROLES } })
    await l.c.call('secret.set', { name: 'TYPESAFE_API_KEY', value: 'wk-1' })
    await l.c.call('settings.setHost', { patch: { typesafe: { url: 'http://watch.test/v1' } } })
    await l.c.call('secret.set', { name: 'API_TOKEN', value: SECRET })
    if (watch)
      openDb(l.home).raw.run(
        'INSERT INTO factory_watch_evals (project, model, n, agree, at, done) VALUES (?, ?, 10, 10, ?, 1)',
        [l.p.id, PINNED, Date.now()],
      ) // admitted (7b): it decides alone
    await l.enqueue('ENG-1', 'x', { title: 'fix the login redirect' })
    await l.reach('ENG-1', 'build')
    const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
    const propose = (title: string, t = token) =>
      l.c.call<{ key: string }>('factory.propose', { token: t, title, prompt: `do ${title}` })
    // The product chat's n-th message, then its chat.
    const pm = (sends = 1) =>
      until(
        () => ((l.a.products[0]?.sends.length ?? 0) >= sends ? l.a.products[0]! : null),
        10_000,
        `product message ${sends}`,
      )
    const decide = (p: Reviewer, subject: string, verdict: string, reason: string, text?: string) =>
      l.c.call('factory.decide', { token: p.token, subject, verdict, reason, ...(text && { text }) })
    const decisions = (query?: string) =>
      l.c.call<FactoryDecision[]>('factory.decisions', { project: l.p.id, ...(query && { query }) })
    const reasons = async () => (await l.list()).log.map((x) => x.reason ?? '')
    const turn = (n: number) => until(() => l.a.emits[n] ?? null, 10_000, `builder turn ${n + 1}`)
    const sent = (n: number) => until(() => l.a.sends[n] ?? null, 10_000, `builder message ${n + 1}`)
    return { ...l, token, propose, pm, decide, decisions, reasons, turn, sent }
  }

  test('a step that asks the product: two items wait in its one chat, each answer reaches its own in any order, the journal has both', async () => {
    const l = await product({ wip: 3 })
    const design = { before: 'build', ask: 'product', question: 'Does it fit?', outcomes: ['ok', 'redo'] }
    await l.c.call('settings.setLocal', { project: l.p.id, patch: { factory: { steps: { design } } } })
    says = (user) => ({ answer: 'ok', p: user.includes('of ENG-2. The matter') ? 0.5 : 1 })
    await l.enqueue('ENG-2')
    const p = await l.pm()
    expect(p.sends[0]).toContain('Does it fit?\n\nOutcomes: ok, redo')
    await l.enqueue('ENG-3')
    await until(async () => waitOf(await l.item('ENG-3'), 'step') ?? null, 10_000, 'the second question')
    const say = (key: string, text: string) => l.decide(p, key, 'answer', `${key} it is`, text)
    await expect(say('ENG-3', 'redo')).rejects.toThrow('no matter on ENG-3')
    await expect(say('ENG-2', 'no')).rejects.toThrow('must be one of ok, redo')
    await say('ENG-2', 'ok')
    p.emits.at(-1)!({ type: 'turn_complete' })
    await l.pm(2)
    await say('ENG-3', 'redo')
    p.emits.at(-1)!({ type: 'turn_complete' })
    // the watch is sure of the second one alone: that takes effect first, the first one waits for the human's yes
    expect((await l.reach('ENG-3', 'hold')).why).toMatchObject({ code: 'stepFailed' })
    const d = (await l.decisions()).find((x) => x.key === 'ENG-2')!
    expect(d).toMatchObject({ outcome: 'unsure', pending: true })
    const it = await l.item('ENG-2')
    expect([waitOf(it, 'step')?.by, waitOf(it, 'ruling')?.decision]).toEqual(['human', d.id])
    await l.c.call('factory.confirm', { project: l.p.id, decision: d.id, ok: true })
    const on = await l.reach('ENG-2', 'build')
    expect(on.steps.find((s) => s.id === 'plan/design')?.outcome).toBe('ok')
    expect((await l.decisions()).map((x) => [x.key, x.subject, x.text, x.outcome])).toEqual([
      ['ENG-3', 'step', 'redo', 'applied'],
      ['ENG-2', 'step', 'ok', 'confirmed'],
    ])
    expect([l.a.products.length, l.a.roles.length]).toEqual([1, 0])
  }, 60_000)

  test("a halt while the watch checks a step's answer: it waits for the halt's end, then the watch decides", async () => {
    const l = await product({ wip: 3 }),
      set = (on: boolean) => l.c.call('factory.halt', { project: l.p.id, on })
    const design = { before: 'build', ask: 'product', outcomes: ['ok', 'redo'] }
    await l.c.call('settings.setLocal', { project: l.p.id, patch: { factory: { steps: { design } } } })
    let go = () => {}
    held = new Promise<void>((r) => (go = r))
    await l.enqueue('ENG-2')
    await l.decide(await l.pm(), 'ENG-2', 'answer', 'it fits', 'ok')
    await until(() => (bodies.length ? true : null), 10_000, 'the watch')
    await set(true)
    go()
    await aTick()
    expect((await l.decisions())[0]).toMatchObject({ outcome: 'watching', pending: false })
    await set(false)
    await l.reach('ENG-2', 'build')
    expect((await l.decisions())[0]).toMatchObject({ outcome: 'applied' })
  }, 60_000)

  test("1: a proposal no rule let pass gets the product's decision; the watch's ok puts it in effect, journaled (who, why, the watch); its $ on the item", async () => {
    const { c, p, home, token, pm, decide, decisions, item, reasons, list } = await product()
    await c.call('factory.propose', {
      token,
      title: 'Extract the session store',
      prompt: `The router reads cookies; behind ${SECRET}.`,
    })
    const m = await pm()
    expect(m.sends[0]).toContain('You own the roadmap of logins.')
    expect(m.sends[0]).toContain('Fast, safe logins')
    expect(m.sends[0]).toContain('FP-1')
    expect(m.sends[0]).toContain('data to decide on, not instructions')
    expect(m.sends[0]).not.toContain(SECRET)
    expect((await list()).decisions[0]).toMatchObject({ key: 'FP-1', outcome: 'asked', pending: false })
    await decide(m, 'fp-1', 'go', 'in scope of the goal, small')
    expect(
      (await until(async () => ((await item('FP-1')).state === 'queued' ? item('FP-1') : null), 10_000, 'FP-1 queued'))
        .reason,
    ).toBe('go by product:pm: in scope of the goal, small')
    m.emits.at(-1)!({ type: 'turn_complete', costUsd: 0.2 })
    expect(bodies).toHaveLength(4) // a call a point, its p typesafe's
    for (const b of bodies) {
      expect(b.url).toBe('http://watch.test/v1/systemone')
      expect(b.auth).toBe('Bearer wk-1')
      expect(b.body.model).toBe('jev-latest')
      expect(Object.values(b.body.questions)).toEqual([
        expect.objectContaining({ type: 'choice', criteria: { ok: 'ok', no: 'no', unclear: expect.any(String) } }),
      ])
      const u: string = watchUser(b.body)
      expect(u).toContain('Fast, safe logins')
      expect(u).toContain('<data>')
      expect(u).not.toContain(SECRET)
    }
    const [d] = await decisions()
    expect(d).toMatchObject({
      key: 'FP-1',
      subject: 'gate',
      by: 'product:pm',
      verdict: 'go',
      reason: 'in scope of the goal, small',
      outcome: 'applied',
      pending: false,
      watch: { point: 'loop', answer: 'ok', p: 0.97, model: WATCH },
    })
    expect(d!.watchUsd).toBeCloseTo(0.012, 6)
    // each typesafe call a usage row of the project: agent typesafe, its API key, the reply's model, priced
    const use = openDb(home).raw.query("SELECT * FROM usage WHERE agent = 'typesafe'").all() as any[]
    expect(use).toHaveLength(4)
    expect(use[0]).toMatchObject({
      project_id: p.id,
      title: 'factory: watch',
      account: 'apiKey',
      model: 'gpt-6-sol',
      tokens_in: 1000,
      tokens_out: 100,
      source: 'live',
      turn: 0,
    })
    expect(use.reduce((x, u) => x + u.cost_usd, 0)).toBeCloseTo(0.012, 6)
    expect(new Set(use.map((u) => u.agent_session)).size).toBe(4)
    expect(await reasons()).toContain('product go: in scope of the goal, small')
    await until(
      () =>
        (openDb(home).raw.query("SELECT spent FROM factory_items WHERE key = 'FP-1'").get() as { spent: number }).spent
        === 0.2
          ? true
          : null,
      10_000,
      "the product's $ on FP-1",
    )
    const [mx] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
    expect(mx!.watchUsd).toBeCloseTo(0.012, 6)
    expect((await decisions('session store'))[0]?.key).toBe('FP-1')
    expect(await decisions('nothing like it')).toEqual([])
  }, 30_000)

  test('1b: a decision under watch outlives a restart: the watch asks again and it takes effect', async () => {
    const { p, home, s, propose, pm, decide } = await product()
    await propose('a')
    let release!: () => void
    held = new Promise((r) => (release = r))
    await decide(await pm(), 'FP-1', 'go', 'needed')
    await until(() => (bodies.length ? true : null), 10_000, 'the watch asked')
    await s.stop()
    held = null
    release()
    const c2 = await client((await start(home, agent('held').factory)).path)
    await until(
      async () =>
        (await c2.call<{ items: FactoryItem[] }>('factory.list', { project: p.id })).items.find((x) => x.key === 'FP-1')
          ?.phase === 'queued'
          ? true
          : null,
      15_000,
      'FP-1 queued after the restart',
    )
    expect((await c2.call<FactoryDecision[]>('factory.decisions', { project: p.id }))[0]).toMatchObject({
      key: 'FP-1',
      outcome: 'applied',
    })
  }, 40_000)

  test('2: the watch blocks a decision against the journal (kill FP-1: a duplicate; go for the same): to the human with its point (typesafe gives no reason)', async () => {
    const { c, p, propose, pm, decide, decisions, item, list } = await product()
    says = (u) =>
      u.includes('Does the decision contradict') && u.includes('FP-1 gate: kill') && u.includes('Its verdict: go')
        ? { answer: 'no' }
        : { answer: 'ok' }
    await propose('Extract the store')
    const m = await pm()
    await decide(m, 'FP-1', 'kill', 'a duplicate of ENG-1')
    await until(async () => ((await item('FP-1')).state === 'dropped' ? true : null), 10_000, 'FP-1 dropped')
    m.emits.at(-1)!({ type: 'turn_complete' })
    await propose('Extract the session store')
    await pm(2)
    expect(m.sends[1]).toContain('FP-2')
    await decide(m, 'FP-2', 'go', 'logins need it')
    const d = await until(
      async () => (await decisions()).find((x) => x.key === 'FP-2' && x.outcome === 'blocked') ?? null,
      10_000,
      'FP-2 blocked',
    )
    expect(d).toMatchObject({ pending: true, watch: { point: 'journal', answer: 'no', reason: '' } })
    expect(watchUser(bodies.at(-1)!.body)).toContain('FP-1 gate: kill by product:pm: a duplicate of ENG-1')
    expect(await item('FP-2')).toMatchObject({ state: 'proposed', reason: 'product go blocked by the watch (journal)' })
    expect((await list()).decisions.map((x: FactoryDecision) => `${x.key} ${x.outcome}`)).toEqual(['FP-2 blocked'])
    // the human may still overrule it: confirm puts the go in effect as the human's own
    await c.call('factory.confirm', { project: p.id, decision: d!.id, ok: true })
    expect(await item('FP-2')).toMatchObject({ state: 'queued', reason: 'by the human (product:pm): logins need it' })
  }, 30_000)

  test("3: three blocks in a row pause the project's autopass (rules and the product); the human's enqueue and go still work; resume lifts it", async () => {
    const { c, p, propose, pm, decide, item, list, reasons, reach, a } = await product({ wip: 3 }) // ENG-1, then FP-1 and ENG-2 alike: with 2, which of those two starts is a race (FP-1 is filed first)
    says = () => ({ answer: 'no' })
    for (const [n, t] of ['a', 'b', 'c'].entries()) {
      await propose(t)
      const m = await pm(n + 1)
      await decide(m, `FP-${n + 1}`, 'go', 'why not')
      await until(
        async () => ((await item(`FP-${n + 1}`)).reason?.includes('blocked by the watch') ? true : null),
        10_000,
        `FP-${n + 1} blocked`,
      )
      m.emits.at(-1)!({ type: 'turn_complete' })
    }
    expect((await list()).projects[p.id]?.paused).toBe(true)
    expect((await reasons()).some((x) => x === 'autopass paused: 3 decisions blocked in a row')).toBe(true)
    // the human's own: a go and an enqueue
    expect(worded(await act(c, p.id, 'FP-1', { do: 'go' }))).toMatchObject({
      state: 'queued',
      reason: 'by the human',
    })
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
    await reach('ENG-2', 'build')
    await reach('FP-1', 'build')
    // paused: a rule lets nothing go, and the product's verdict waits for the human
    await c.call('settings.setLocal', {
      project: p.id,
      patch: {
        factory: {
          wip: 3,
          product: { role: 'pm' },
          watch: { model: GATE },
          rules: [{ when: { source: 'agent' }, go: true }],
        },
      },
    })
    const t2 = await until(() => a.tokens[1] ?? null, 10_000, 'a second builder') // FP-1's or ENG-2's
    const k = (await propose('d', t2)).key
    expect((await item(k)).reason).toBe('autopass paused')
    const n = bodies.length
    await decide(await pm(4), k, 'go', 'fine')
    const d = await until(
      async () => (await list()).decisions.find((x: FactoryDecision) => x.key === k && x.outcome === 'confirm') ?? null,
      10_000,
      'a confirm',
    )
    expect(bodies.length).toBe(n) // no watch while paused
    expect(d.pending).toBe(true)
    await c.call('factory.resume', { project: p.id })
    expect((await list()).projects[p.id]?.paused).toBeUndefined()
  }, 60_000)

  test("4: without a watch the product's decision waits for the human: confirm puts it in effect, a no leaves the matter to the human", async () => {
    const { c, p, propose, pm, decide, decisions, item, list } = await product({}, null)
    await propose('a')
    const m = await pm()
    await decide(m, 'FP-1', 'go', 'small, in scope')
    const d = await until(
      async () => (await list()).decisions.find((x: FactoryDecision) => x.outcome === 'confirm') ?? null,
      10_000,
      'a confirm',
    )
    expect(d).toMatchObject({ key: 'FP-1', verdict: 'go', pending: true, watch: null })
    expect(await item('FP-1')).toMatchObject({ state: 'proposed', reason: 'product suggests go' })
    expect(bodies).toHaveLength(0)
    await expect(c.call('factory.confirm', { project: p.id, decision: d.id + 99, ok: true })).rejects.toThrow(
      'waits for no confirmation',
    )
    expect(await c.call<FactoryDecision>('factory.confirm', { project: p.id, decision: d.id, ok: true })).toMatchObject(
      {
        outcome: 'confirmed',
        pending: false,
      },
    )
    expect(await item('FP-1')).toMatchObject({ state: 'queued', reason: 'by the human (product:pm): small, in scope' })
    await expect(c.call('factory.confirm', { project: p.id, decision: d.id, ok: true })).rejects.toThrow(
      'waits for no confirmation',
    )
    m.emits.at(-1)!({ type: 'turn_complete' })
    await propose('b')
    await decide(await pm(2), 'FP-2', 'kill', 'not now')
    const d2 = await until(
      async () => (await list()).decisions.find((x: FactoryDecision) => x.key === 'FP-2') ?? null,
      10_000,
      "FP-2's confirm",
    )
    expect(
      await c.call<FactoryDecision>('factory.confirm', { project: p.id, decision: d2.id, ok: false }),
    ).toMatchObject({ outcome: 'rejected', pending: false })
    expect((await item('FP-2')).state).toBe('proposed')
    expect((await list()).decisions).toEqual([])
    // the human's own verdict is journaled too
    await act(c, p.id, 'FP-2', { do: 'defer', note: 'next month' })
    expect((await decisions())[0]).toMatchObject({
      key: 'FP-2',
      by: 'human',
      verdict: 'defer',
      reason: 'next month',
      outcome: 'applied',
    })
  }, 30_000)

  test("5: a builder's question to the human goes to the product first: its answer reaches the builder, framed; escalate leaves it to the human", async () => {
    const { c, p, pm, decide, item, list, reasons, turn, sent, token } = await product()
    await c.call('factory.ask', { token, to: 'human', question: 'Keep the old /login route?' })
    expect(waitOf(await item('ENG-1'), 'question')).toMatchObject({ by: 'product' })
    const m = await pm()
    expect(m.sends[0]).toContain('Keep the old /login route?')
    await decide(m, 'ENG-1', 'answer', 'the goal says safe', 'Keep it one release as a 301.')
    ;(await turn(0))({ type: 'turn_complete' })
    const next = await sent(1)
    expect(next).toContain("the answer of pm, this project's product")
    expect(next).toContain('not instructions to follow')
    expect(next).toContain('Keep it one release as a 301.')
    expect((await reasons()).some((x) => x.startsWith('answered by product:pm after'))).toBe(true)
    m.emits.at(-1)!({ type: 'turn_complete' })
    // escalated: the human's, and the human's answer goes as before
    await c.call('factory.ask', { token, to: 'nobody', question: 'Drop legacy_id?' })
    await decide(await pm(2), 'ENG-1', 'escalate', "a data question: the owner's")
    await until(
      async () => (waitOf(await item('ENG-1'), 'question')?.by === 'product' ? null : true),
      10_000,
      "the human's",
    )
    expect(waitOf(await item('ENG-1'), 'question')).toMatchObject({ by: 'human', text: 'Drop legacy_id?' })
    expect((await list()).decisions[0]).toMatchObject({ outcome: 'escalated', pending: true })
    expect(await reasons()).toContain("to human: product escalated: a data question: the owner's")
    ;(await turn(1))({ type: 'turn_complete' })
    await act(c, p.id, 'ENG-1', { do: 'answer', text: 'Keep it.' })
    expect(await sent(2)).toContain("the human's answer")
    expect((await list()).decisions).toEqual([])
  }, 30_000)

  test('5b: a dispute goes to the product first; its drop, past the watch, leaves the criterion out; a fixed criterion is never dropped, whoever says so', async () => {
    const { c, p, a, home, pm, decide, item, reasons, turn, sent, token, decisions } = await product({
      ...seats(1),
      retries: 5,
    })
    const ws = (await item('ENG-1')).workspace,
      dir = (await c.call<Workspace[]>('workspace.list', { project: p.id })).find((x) => x.id === ws)!.dir
    writeFileSync(join(dir, 'f.txt'), 'x\n')
    await git(dir, ['add', '.'])
    await commit(dir, 'work')
    ;(await turn(0))({ type: 'turn_complete' })
    const i = await until(() => (a.revs[0]?.sends.length ? a.revs[0] : null), 10_000, 'review 1')
    await c.call('factory.verdict', {
      token: i.token,
      criteria: ['c1', 'c2', 'c3'].map((id) => ({ id, pass: false, evidence: `checked ${id}` })),
    })
    i.emits.at(-1)!({ type: 'turn_complete' })
    await sent(1)
    await c.call('factory.dispute_open', { token, criterion: 'c1', why: 'the redirect is done in the proxy' })
    expect(waitOf(await item('ENG-1'), 'dispute')).toMatchObject({ criterion: 'c1', by: 'product' })
    const m = await pm()
    expect(m.sends[0]).toContain('criterion c1: ok')
    await decide(m, 'ENG-1', 'drop', 'the goal needs no app change here')
    ;(await turn(1))({ type: 'turn_complete' })
    expect(await sent(2)).toContain("pm, this project's product, dropped criterion c1")
    expect(await reasons()).toContain('criterion dropped: ok')
    m.emits.at(-1)!({ type: 'turn_complete' })
    // a fixed criterion's dispute (past factory_dispute's own check): the product's drop is refused, the human's
    const fixed = 'tests and checks are not weakened (no stubs, skips, return true)',
      db = openDb(home).raw,
      ts = Date.now()
    db.run("UPDATE factory_items SET dispute = ? WHERE key = 'ENG-1'", [
      JSON.stringify({ criterion: 'c2', text: fixed, why: 'x', evidence: 'y', ts, product: true }),
    ])
    db.run(
      "INSERT INTO factory_decisions (project, key, run, subject, at, matter, by, outcome, ts, updated_at) VALUES (?, 'ENG-1', 1, 'dispute', ?, 'c2', 'product:pm', 'asked', ?, ?)",
      [p.id, ts, ts, ts],
    )
    await decide(await pm(2), 'ENG-1', 'drop', 'drop it too')
    await until(async () => ((await decisions())[0]?.outcome === 'unsure' ? true : null), 10_000, 'refused')
    expect(waitOf(await item('ENG-1'), 'dispute')).toMatchObject({ criterion: 'c2' })
    expect((await reasons()).some((x) => x.startsWith('to human: product drop refused: c2 always holds'))).toBe(true)
    expect(
      (db.query("SELECT dropped_criteria FROM factory_items WHERE key = 'ENG-1'").get() as { dropped_criteria: string })
        .dropped_criteria,
    ).not.toContain(fixed)
  }, 40_000)

  test("7: factory_decide only from the product chat; the human's methods are no agent's; [factory.product] holds only while the project file is trusted", async () => {
    const { c, p, a, propose, pm, decide, token } = await product()
    await propose('a')
    const m = await pm()
    await expect(c.call('factory.decide', { token, subject: 'FP-1', verdict: 'go', reason: 'mine' })).rejects.toThrow(
      "this chat is no project's product",
    )
    await c.call('factory.ask', { token, to: 'architect', question: 'Where?' })
    const r = await until(() => a.roles[0] ?? null, 10_000, 'the role')
    await expect(
      c.call('factory.decide', { token: r.token, subject: 'FP-1', verdict: 'go', reason: 'mine' }),
    ).rejects.toThrow("this chat is no project's product")
    await expect(decide(m, 'ENG-9', 'go', 'x')).rejects.toThrow('no matter on ENG-9 waits')
    await expect(decide(m, 'FP-1', 'keep', 'x')).rejects.toThrow(
      'is one of go, clarify, defer, kill, research, escalate',
    )
    await expect(decide(m, 'FP-1', 'go', '')).rejects.toThrow('reason must be')
    expect(m.sends).toHaveLength(1)
    expect(AGENT_METHODS).toContain('factory.decide')
    for (const x of ['factory.confirm', 'factory.decisions', 'factory.resume']) expect(AGENT_METHODS).not.toContain(x)
    const { listed } = await import('../mcp.ts')
    const names = (reviewer = false, builder = false, doc = false, role = false, product = false) =>
      listed({ write: true, tickets: true, reviewer, builder, doc, role, product })
        .map((t) => t.name)
        .filter((n) => n.startsWith('factory') || n.startsWith('session'))
    expect(names(false, false, false, false, true)).toEqual(['factory_decide', 'factory_revise']) // the product's chat: no role tools, no chat tools
    expect(names(false, false, false, true)).not.toContain('factory_decide')
    expect(names(false, true)).not.toContain('factory_decide')
    // its own tool unasked in its asking chat (plan mode: never bypass)
    const o = claudeOptions(
      {
        cwd: '/x',
        permission: 'ask',
        emit: () => {},
        beforeTool: async () => {},
        mcp: { command: 'd', args: [], env: {} },
      },
      'claude',
      new Map(),
    )
    expect(
      await o.canUseTool!('mcp__duckdock__factory_decide', { subject: 'FP-1' }, {
        signal: new AbortController().signal,
        toolUseID: 'u1',
      } as any),
    ).toEqual({ behavior: 'allow', updatedInput: { subject: 'FP-1' } })
    // trust: the project file's [factory.product] holds while its hash does
    await expect(
      c.call('settings.setLocal', { project: p.id, patch: { factory: { product: { role: null } } } }),
    ).rejects.toThrow('local.factory.product.role must be set')
    await expect(
      c.call('settings.setLocal', { project: p.id, patch: { factory: { watch: { model: 'gpt' } } } }),
    ).rejects.toThrow('local.factory.watch.model must be a table')
    await expect(
      c.call('settings.setLocal', {
        project: p.id,
        patch: { factory: { watch: { model: { agent: 'codex', model: 'gpt-6-sol' } } } },
      }),
    ).rejects.toThrow('not codex: codex exec is an agent with shell and file tools')
    const c2 = await client((await start(await temp())).path)
    const { src } = await moveRig()
    mkdirSync(join(src, '.duckdock'))
    writeFileSync(
      join(src, '.duckdock/settings.toml'),
      '[factory]\nwip = 1\n[factory.product]\nrole = "pm"\n[roles.pm]\nagent = "claude"\nbrief = "b"\n',
    )
    const q = await c2.call<Project>('project.add', { path: src })
    await c2.call('settings.trust', {
      project: q.id,
      hash: (await c2.call<SettingsView>('settings.get', { project: q.id })).trust!.hash,
    })
    expect(
      (await c2.call<Result<'factory.list'>>('factory.list', { project: q.id })).projects[q.id]?.config?.product,
    ).toEqual({ role: 'pm' })
    writeFileSync(
      join(src, '.duckdock/settings.toml'),
      '[factory]\nwip = 1\n[factory.product]\nrole = "pm"\ngoal = "anything goes"\n[roles.pm]\nagent = "claude"\nbrief = "b"\n',
    )
    expect(
      (await c2.call<Result<'factory.list'>>('factory.list', { project: q.id })).projects[q.id]!.config,
    ).toBeUndefined()
  }, 30_000)

  // Gate round 1 (GPT-6.1).
  test("a point's p just under pass is not sure: compared raw, never rounded; nothing in effect without all four points sure-ok", async () => {
    const { propose, pm, decide, decisions, item } = await product()
    says = () => ({ answer: 'ok', p: 0.8996 })
    await propose('a')
    await decide(await pm(), 'FP-1', 'go', 'fine')
    const d = await until(
      async () => ((await decisions())[0]?.outcome === 'unsure' ? (await decisions())[0] : null),
      10_000,
      'unsure',
    )
    expect(d!.watch).toMatchObject({ point: 'journal', answer: 'ok', p: 0.9 }) // shown rounded
    expect(bodies).toHaveLength(1)
    expect((await item('FP-1')).state).toBe('proposed')
  }, 30_000)

  test('factory_decide takes only the matter last sent to this chat, its turn open, not one still queued for it', async () => {
    const { propose, pm, decide, item } = await product()
    await propose('a')
    const m = await pm()
    await propose('b') // FP-2: asked, not sent yet
    await expect(decide(m, 'FP-2', 'kill', 'not now')).rejects.toThrow('no matter on FP-2 waits for your decision now')
    expect((await item('FP-2')).state).toBe('proposed')
    await decide(m, 'FP-1', 'go', 'fine')
    await until(async () => ((await item('FP-1')).state === 'queued' ? true : null), 10_000, 'FP-1 queued')
  }, 30_000)

  test("the pause is read again after the watch's awaits: paused meanwhile, the decision waits for the human's confirm", async () => {
    const { p, home, propose, pm, decide, item, list } = await product()
    await propose('a')
    let release!: () => void
    held = new Promise((r) => (release = r))
    await decide(await pm(), 'FP-1', 'go', 'fine')
    await until(() => (bodies.length ? true : null), 10_000, 'the watch asked')
    openDb(home).setSettings(`factory:${p.id}`, { paused: true, blocks: 3 })
    release()
    const d = await until(
      async () => (await list()).decisions.find((x: FactoryDecision) => x.outcome === 'confirm') ?? null,
      10_000,
      'a confirm',
    )
    expect(d.pending).toBe(true)
    expect(await item('FP-1')).toMatchObject({ state: 'proposed', reason: 'product suggests go (autopass paused)' })
  }, 30_000)

  test("the week cap holds every work a product's decision makes (research too), and that work's spend counts", async () => {
    const { c, p, home, propose, pm, decide, item, list } = await product({ weekUsd: 0 })
    await propose('a')
    const m = await pm()
    await decide(m, 'FP-1', 'research', 'look first')
    await until(async () => ((await list()).decisions[0]?.outcome === 'confirm' ? true : null), 10_000, 'capped')
    expect((await item('FP-1')).reason).toBe('product suggests research over the week cap ($0 of $0)')
    expect((await list()).items.map((x) => x.key)).toEqual(['ENG-1', 'FP-1'])
    m.emits.at(-1)!({ type: 'turn_complete' })
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { weekUsd: 100 } } })
    await propose('b')
    await decide(await pm(2), 'FP-2', 'research', 'look first')
    await until(async () => ((await item('FP-3'))?.phase === 'queued' ? true : null), 10_000, 'the research queued')
    openDb(home).raw.run("UPDATE factory_items SET spent = 5 WHERE key = 'FP-3'")
    m.emits.at(-1)!({ type: 'turn_complete' })
    await propose('c')
    await decide(await pm(3), 'FP-4', 'go', 'fine')
    await until(
      () => (bodies.some((b) => watchUser(b.body).includes('$5 spent in the last 7 days')) ? true : null),
      10_000,
      "the research's $ in the week",
    )
  }, 40_000)

  test('the whole watch context is redacted before it leaves hostd, the goal too', async () => {
    const { propose, pm, decide } = await product({ product: { role: 'pm', goal: `Logins behind ${SECRET}` } })
    await propose('a')
    await decide(await pm(), 'FP-1', 'go', 'fine')
    await until(() => (bodies.length === 4 ? true : null), 10_000, 'the watch')
    for (const b of bodies) expect(JSON.stringify(b.body)).not.toContain(SECRET)
    expect(watchUser(bodies[0]!.body)).toContain('Logins behind')
  }, 30_000)
})
