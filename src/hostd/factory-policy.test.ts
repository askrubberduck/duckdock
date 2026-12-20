import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'

// The factory's pure decisions (factory-policy.ts), each on its inputs alone: no hostd, no git, no clock.
import { stand } from '../client/lane-fixture.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import {
  because,
  FACTORY_DEFAULTS,
  FACTORY_HEAD,
  FACTORY_WATCH,
  isOwn,
  lineOf,
  nameOf,
  lineConfig,
  linePick,
  plannerPick,
  rerank,
  reviewerOrder,
  spawnBounds,
  whyText,
  type Place,
  type LineModel,
  type FactoryRule,
  type FactorySettings,
  type FactoryWhy,
  type FactoryVerdict,
  type SessionId,
  baseOf,
  LINE,
  placeOf,
  standingAt,
  type StepId,
} from '../protocol.ts'
import type { Ticket, TicketView } from '../tickets.ts'

// A why as hostd's text (null: none), as the item's reason and the log say it.
const said = (w: FactoryWhy | null) => w && whyText(w)
import { closestLesson, lessonModel } from './factory-lessons.ts'
import { pathView } from './factory-path.ts'
import {
  blockerWhy,
  mergeFirstWait,
  openBlockers,
  mergeBlockers,
  headHeldOf,
  mergeHead,
  mergeStepOf,
  serialHolds,
} from './factory-policy-merge.ts'
import { heldUntil, nextTag, heldOf, landedOutside, releaseHeldOf, releaseNext } from './factory-policy-release.ts'
import { routeFrom } from './factory-policy-router.ts'
import {
  autopassOf,
  raiseOf,
  rulesOn,
  limitsOf,
  overOf,
  seatOf,
  fallbackOf,
  seatsOf,
  RISK,
  risksOf,
  raceOf,
  goUsd,
  overWeek,
} from './factory-policy-rules.ts'
import { checkCriteria, defectOf, divergeOf, failedFiles, wentSo, settleOf } from './factory-policy-verdict.ts'
import {
  acceptorFor,
  actAfter,
  admissionFrom,
  covers,
  maybeOut,
  probed,
  stillProbed,
  backoff,
  outEntry,
  statusText,
  unreadUntil,
  fastLines,
  chatNext,
  readOf,
  roleAcceptor,
  holds,
  nextStart,
  picks,
  roomOf,
  unready,
  watchLog,
  watchNote,
  zoneOf,
  type FactoryConfig,
  type Kinds,
} from './factory-policy.ts'
import { placeSql } from './factory-store-rows.ts'
import type { ItemRow, MergeStep, Out, WatchEvalRow } from './factory-store.ts'

const DAY = 86_400_000
const c: FactoryConfig = { ...FACTORY_DEFAULTS }
const SHA = 'a'.repeat(40),
  SHA2 = 'b'.repeat(40)
const lim = { class: null, max_usd: null, max_turns: null, reviewers: null, turns: 0, cost_usd: 0 }
const verdict = (pass: boolean, sha: string | null = SHA): FactoryVerdict => ({
  run: 1,
  round: 1,
  sha,
  pass,
  criteria: [
    { id: 'c1', text: 'one', pass: true, evidence: 'ran it' },
    { id: 'c2', text: 'two', pass, evidence: '' },
    { id: 'c3', text: 'three', pass, evidence: '' },
  ],
  notes: '',
  ts: 0,
})

describe('race', () => {
  test('A10: a sampled light or standard code item races the first fitting entry of another family, inside the week cap', () => {
    // ENG-8 is in the sampled share, ENG-1 is not (a hash of the key)
    const row = [
      { agent: 'claude' as const, model: 'opus' },
      { agent: 'claude' as const, model: 'sonnet' },
      { agent: 'codex' as const, model: 'x-m' },
      { agent: 'opencode' as const },
    ]
    const no: Parameters<typeof raceOf>[0] = {
      key: 'ENG-8',
      cls: 'standard',
      doc: false,
      seats: 2,
      first: 'claude',
      row,
      fit: (e) => e,
      week: { cap: 20, spent: () => 5, usd: 10 },
    }
    const codex = { agent: 'codex' as const, model: 'x-m' }
    const races: [Partial<typeof no>, ReturnType<typeof raceOf>][] = [
      [{}, codex],
      [{ cls: null }, codex], // the default class, standard
      [{ cls: 'light' }, codex],
      [{ cls: 'deep' }, null],
      [{ doc: true }, null],
      [{ seats: 0 }, null], // unreviewed: its claim goes to its PR, no pass to race to
      [{ key: 'ENG-1' }, null],
      [{ first: 'codex' }, { agent: 'claude', model: 'opus' }],
      [{ row: row.slice(0, 2) }, null], // one family
      [{ row: [] }, null], // no row: any agent, no rival named
      [{ row: null }, null],
      [{ fit: (e) => (e.agent === 'codex' ? null : e) }, { agent: 'opencode' }], // out, off or out of bounds: the next
      [{ fit: (e) => (e.model === 'x-m' ? { ...e, model: 'x-s' } : e) }, { agent: 'codex', model: 'x-s' }], // the bounds' form
      [{ week: { cap: 20, spent: () => 10, usd: 10 } }, codex],
      [{ week: { cap: 20, spent: () => 10.01, usd: 10 } }, null],
      [{ week: { cap: false, spent: () => 1e9, usd: 10 } }, codex],
    ]
    expect(races.map(([x]) => raceOf({ ...no, ...x }))).toEqual(races.map(([, out]) => out))
  })
})

describe('limits', () => {
  test("the class's limits under a rule's own", () => {
    expect(limitsOf({ class: null, max_usd: null, max_turns: null, reviewers: null }, c)).toMatchObject({
      maxUsd: 10,
      maxTurns: 30,
    })
    expect(limitsOf({ class: 'light', max_usd: null, max_turns: null, reviewers: null }, c)).toMatchObject({
      maxUsd: 3,
      maxTurns: 10,
    })
    expect(limitsOf({ class: 'deep', max_usd: 4, max_turns: 100, reviewers: null }, c)).toMatchObject({
      maxUsd: 4,
      maxTurns: 60,
    })
  })
  test("DD-104: reviewers by class (1, 2, 3; a document at least one); the pool's other family first, off left out", () => {
    const k = (cls: string, risk = 0, done = 'commits') => ({
      class: cls,
      max_usd: null,
      max_turns: null,
      reviewers: null,
      risk,
      done,
    })
    expect(['light', 'standard', 'deep'].map((x) => seatsOf(k(x), c))).toEqual([1, 2, 3])
    // A9: a seat a risk signal over the class's
    expect([seatsOf(k('standard', 2), c), seatsOf(k('light', 1, 'document'), c)]).toEqual([4, 2])
    const no: Parameters<typeof risksOf>[0] = {
      hit: null,
      lines: 10,
      paths: ['src/a.ts'],
      escaped: [],
      diverged: false,
    }
    const risks: [Partial<typeof no>, string[]][] = [
      [{}, []],
      [{ hit: 'protected' }, ['protected']],
      [{ hit: 'unlisted' }, ['unlisted']],
      [{ lines: RISK.lines }, []],
      [{ lines: RISK.lines + 1 }, [`${RISK.lines + 1} lines`]],
      [{ escaped: ['src/b.ts'] }, ['escape']],
      [{ escaped: ['docs/b.md', 'README.md', 'src/x/c.ts'] }, []],
      [{ paths: ['package.json'], escaped: ['README.md'] }, []],
      [{ paths: ['package.json', 'src/a.ts'], escaped: ['package.json'] }, ['escape']],
      [{ diverged: true }, ['diverged']],
      [
        { hit: 'protected', lines: 900, escaped: ['src/y.ts'], diverged: true },
        ['protected', '900 lines', 'escape', 'diverged'],
      ],
    ]
    expect(risks.map(([x]) => risksOf({ ...no, ...x }))).toEqual(risks.map(([, out]) => out))
    expect(reviewerOrder(c, 'claude')).toEqual([{ agent: 'codex' }, { agent: 'claude' }])
    expect(reviewerOrder(c, 'codex')).toEqual([{ agent: 'claude' }, { agent: 'codex' }])
    const pool = [
      { agent: 'claude' as const, model: 'opus' },
      { agent: 'codex' as const, off: true },
      { agent: 'opencode' as const },
    ]
    expect(reviewerOrder({ tasks: { review: pool } }, 'claude')).toEqual([
      { agent: 'opencode' },
      { agent: 'claude', model: 'opus' },
    ])
  })
  test("the builder by class from the matrix (2026-12-16): light the routine row, else code; the human's bounds; all out waits on the first on", () => {
    const claude = { agent: 'claude' as const, model: 'opus' },
      codex = { agent: 'codex' as const },
      haiku = { agent: 'claude' as const, model: 'haiku' }
    const all = () => true,
      free = spawnBounds([])
    const at = (routine: LineModel[], own?: LineModel[]) =>
      lineConfig(
        { ...(own && { tasks: { code: own } }) },
        { code: { models: [claude, codex] }, routine: { models: routine } },
      )
    const rows: [
      string,
      ReturnType<typeof at>,
      string | null,
      Parameters<typeof linePick>[2],
      ReturnType<typeof linePick>,
    ][] = [
      ['light: routine', at([haiku]), 'light', { bounds: free, on: all }, haiku],
      ['standard: code', at([haiku]), 'standard', { bounds: free, on: all }, claude],
      ['no class: code', at([haiku]), null, { bounds: free, on: all }, claude],
      ['routine empty: code', at([]), 'light', { bounds: free, on: all }, claude],
      ["the project's list over both rows", at([haiku], [codex]), 'light', { bounds: free, on: all }, codex],
      ['out: the next', at([]), null, { bounds: free, on: all, out: new Set(['claude']) }, codex],
      ['off: the next', at([]), null, { bounds: free, on: (a) => a !== 'claude' }, codex],
      [
        'outside the bounds: never',
        at([]),
        null,
        { bounds: spawnBounds([{ agents: [codex] }]), on: all, out: new Set(['codex']) },
        codex,
      ],
      ['none in the bounds', at([]), null, { bounds: spawnBounds([{ agents: [{ agent: 'grok' }] }]), on: all }, null],
      [
        'all out: waits on the first on',
        at([]),
        null,
        { bounds: free, on: all, out: new Set(['claude', 'codex']) },
        claude,
      ],
      ['none on: the first, off', at([]), null, { bounds: free, on: () => false }, claude],
      ['every entry off: none', at([], [{ ...codex, off: true }]), null, { bounds: free, on: all }, null],
    ]
    expect(rows.map(([name, cf, cls, x]) => [name, linePick(cf, cls, x)])).toEqual(
      rows.map(([name, , , , want]) => [name, want]),
    )
    expect(reviewerOrder(at([]), 'codex').map((e) => e.agent)).toEqual(['claude', 'codex']) // the default reviewers
  })
  test("A7: the planner (2026-12-16): a deep run alone, the plan row's models that can be held read-only, in the human's bounds, another family when the row says other", () => {
    const opus = { agent: 'claude' as const, model: 'opus' },
      codex = { agent: 'codex' as const }
    const all = () => true,
      free = spawnBounds([]),
      x = { bounds: free, on: all, author: opus }
    const at = (plan: object) => lineConfig({}, { plan })
    const rows: [
      string,
      ReturnType<typeof at>,
      string | null,
      Parameters<typeof plannerPick>[2],
      ReturnType<typeof plannerPick>,
    ][] = [
      ['standard: no plan stage', at({}), 'standard', x, null],
      ['light: none', at({}), 'light', x, null],
      ['no class: none', at({}), null, x, null],
      ['deep, no models: claude, the one held read-only', at({}), 'deep', x, { pick: { agent: 'claude' } }],
      ['deep: the row first that can be', at({ models: [codex, opus] }), 'deep', x, { pick: opus }],
      [
        'deep, none can be: why',
        at({ models: [codex] }),
        'deep',
        x,
        { why: 'no model of the plan row can be held read-only' },
      ],
      [
        'all out: the first, it waits for its provider',
        at({ models: [opus] }),
        'deep',
        { ...x, out: new Set(['claude']) },
        { pick: opus },
      ],
      [
        'claude off',
        at({ models: [opus] }),
        'deep',
        { ...x, on: (a) => a !== 'claude' },
        { why: 'each of its agents is off' },
      ],
      [
        'outside the bounds',
        at({ models: [opus] }),
        'deep',
        { ...x, bounds: spawnBounds([{ agents: [codex] }]) },
        { why: "none of its models is in the human's bounds" },
      ],
      [
        'other: not of the builder family',
        at({ models: [opus], other: true }),
        'deep',
        x,
        { why: "none of its models is of another family than this chat's" },
      ],
    ]
    expect(rows.map(([name, cf, cls, y]) => [name, plannerPick(cf, cls, y)])).toEqual(
      rows.map(([name, , , , want]) => [name, want]),
    )
  })
  test('DD-104: a seat takes the entries not out in turn, starting over past them; none in: null, the item waits', () => {
    const o = ['a', 'b', 'c']
    expect([0, 1, 2, 3].map((n) => seatOf(o, n, [false, false, false]))).toEqual(['a', 'b', 'c', 'a'])
    expect([0, 1].map((n) => seatOf(o, n, [true, false, false]))).toEqual(['b', 'c']) // a out: the next takes its seat
    expect(seatOf(o, 0, [true, true, true])).toBeNull()
    expect(seatOf([], 0, [])).toBeNull()
  })
  test('DD-122: the fallback a seat names is the entry it takes with none out, only when that one is out', () => {
    const o = [{ agent: 'codex' }, { agent: 'opencode' }, { agent: 'claude' }],
      out = [true, false, false]
    const fb = (n: number) => fallbackOf(o, n, out, seatOf(o, n, out)!)
    expect([0, 1].map((n) => seatOf(o, n, out)!.agent)).toEqual(['opencode', 'claude'])
    expect([fb(0), fb(1)]).toEqual(['codex', null]) // seat 2 takes claude, but its own (opencode) is in
    expect(fallbackOf(o, 0, [false, false, false], o[0]!)).toBeNull()
  })
  test('over: turns first, then dollars (strictly over), then the stall', () => {
    expect(said(overOf(lim, null))).toBe('no factory settings (is the project file still trusted?)')
    expect(overOf(lim, c)).toBeNull()
    expect(said(overOf({ ...lim, turns: 30, cost_usd: 99 }, c))).toBe('30 turns')
    expect(overOf({ ...lim, cost_usd: 10 }, c)).toBeNull()
    expect(said(overOf({ ...lim, cost_usd: 10.01 }, c))).toBe('over $10')
    expect(overOf(lim, c, 2)).toBeNull()
    expect(said(overOf(lim, c, 3))).toBe('3 turns without a file change')
    expect(said(overOf({ ...lim, max_turns: 0 }, c))).toBe('0 turns') // a limit of 0 turns allows none
  })
})

describe('wip room', () => {
  const at = (key: string, state: Place, session: SessionId | null = null, project = 'p', rank = 5) => ({
    project: asProjectId(project),
    key,
    ...stand(state),
    session,
    blocked: 0,
    rank,
    created_at: key.charCodeAt(0),
  })
  test('queued ones hold a place only while starting; waiting-human only with a chat', () => {
    expect(holds(at('A', 'build'), new Set())).toBe(true)
    expect(holds(at('B', 'queued'), new Set())).toBe(false)
    expect(holds(at('B', 'queued'), new Set(['p\nB'])), 'starting').toBe(true)
    expect(holds(at('C', 'hold'), new Set())).toBe(false)
    expect(holds(at('C', 'hold', asSessionId('s1')), new Set())).toBe(true)
  })
  test("a queued write item in busy (its file step, its project halted) holds no place: the host's one goes on", () => {
    const items = [
      { ...at('F', 'queued', null, 'q'), file: 1 },
      { ...at('B', 'queued'), file: 0 },
    ]
    expect(holds(items[0]!, new Set(['q\nF']))).toBe(false)
    expect(
      keys(
        picks(
          items,
          new Set(['q\nF']),
          (r) => !r.file,
          () => 1,
          1,
          null,
        ),
      ),
    ).toEqual(['B'])
  })
  test("the places left, one rule for a start and a race's twin", () => {
    const items = [
      at('A', 'build'),
      at('B', 'queued'),
      at('C', 'queued'),
      at('D', 'hold', asSessionId('s1')),
      at('E', 'hold'),
      at('F', 'review', null, 'q'),
    ]
    const cases: [string, Set<string>, number | undefined, [number, number, number]][] = [
      ['each held one counts: working, waiting-human with a chat', new Set(), undefined, [1, 2, Infinity]],
      ['a queued one starting counts', new Set(['p\nB']), undefined, [0, 2, Infinity]],
      ['the host counts every project', new Set(), 4, [1, 2, 1]],
      ['a full host', new Set(['p\nB', 'p\nC']), 4, [-1, 2, -1]],
    ]
    for (const [name, busy, host, want] of cases) {
      const r = roomOf(items, busy, () => 3, host)
      expect([name, r.project(asProjectId('p')), r.project(asProjectId('q')), r.host]).toEqual([name, ...want])
    }
  })
  const keys = (rs: { key: string }[]) => rs.map((r) => r.key)
  const pick = (
    items: ReturnType<typeof at>[],
    wip: Record<string, number>,
    host?: number,
    after: string | null = null,
  ) =>
    keys(
      picks(
        items,
        new Set(),
        () => true,
        (p) => wip[p] ?? 0,
        host,
        after === null ? null : asProjectId(after),
      ),
    )
  test('no host wip: each project fills its own wip, as before', () => {
    const items = [at('A', 'build'), at('B', 'queued'), at('C', 'queued'), at('D', 'queued', null, 'q')]
    expect(pick(items, { p: 2, q: 1 })).toEqual(['B', 'D'])
    expect(pick(items, { p: 1, q: 1 })).toEqual(['D'])
  })
  test("the host's places are shared by its projects, each under its own wip", () => {
    const items = [
      at('A', 'build', null, 'q'),
      at('B', 'queued'),
      at('C', 'queued'),
      at('D', 'queued'),
      at('E', 'queued', null, 'q'),
      at('F', 'queued', null, 'q'),
    ]
    expect(pick(items, { p: 5, q: 5 }, 1)).toEqual([]) // q's working one holds the host's one place
    expect(pick(items, { p: 5, q: 5 }, 3)).toEqual(['B', 'E'])
    expect(pick(items, { p: 1, q: 5 }, 6)).toEqual(['B', 'E', 'F']) // p's ceiling 1, q takes the rest
  })
  test('the projects take places in turn, starting after the last to get one', () => {
    const items = [at('B', 'queued'), at('C', 'queued'), at('E', 'queued', null, 'q'), at('F', 'queued', null, 'r')]
    expect(pick(items, { p: 5, q: 5, r: 5 }, 2)).toEqual(['B', 'E'])
    expect(pick(items, { p: 5, q: 5, r: 5 }, 2, 'p')).toEqual(['E', 'F'])
    expect(pick(items, { p: 5, q: 5, r: 5 }, 2, 'r')).toEqual(['B', 'E']) // past the last: the first again
    expect(pick(items, { p: 5, q: 5, r: 5 }, 9, 'q')).toEqual(['F', 'B', 'E', 'C'])
  })
  test("within a project by rank, then as put on; a rank orders only its own project's", () => {
    const items = [
      at('B', 'queued'),
      at('C', 'queued', null, 'p', 1),
      at('E', 'queued', null, 'q', 9),
      at('F', 'queued', null, 'q', 9),
    ]
    expect(pick(items, { p: 1, q: 1 }, 2)).toEqual(['C', 'E'])
    expect(pick(items, { p: 1, q: 1 }, 1, 'p')).toEqual(['E']) // q's rank 9 still has its turn
    expect(
      keys(
        picks(
          items,
          new Set(),
          (r) => r.key !== 'C',
          () => 1,
          undefined,
          null,
        ),
      ),
    ).toEqual(['B', 'E']) // can: C may not start
    expect(pick([{ ...at('A', 'queued', null, 'p', 1), blocked: 1 }, at('B', 'queued')], { p: 1 })).toEqual(['B']) // blocked: off the queue
  })
  test("the next start: picks' first, places or not; queued ones none can start: full; none queued: empty", () => {
    const items = [at('A', 'build'), at('B', 'queued'), at('E', 'queued', null, 'q')]
    expect(nextStart(items, new Set(), () => true, null)).toEqual({ project: asProjectId('p'), key: 'B' })
    expect(nextStart(items, new Set(), () => true, asProjectId('p'))).toEqual({ project: asProjectId('q'), key: 'E' })
    expect(
      nextStart(items, new Set(['p\nB', 'q\nE']), () => true, null),
      'both starting',
    ).toBe('full')
    expect(nextStart(items, new Set(), () => false, null)).toBe('full')
    expect(nextStart([at('A', 'build')], new Set(), () => true, null)).toBe('empty')
  })
  test('rerank: the middle of its new neighbours; ties make room', () => {
    const q = [
      { key: 'A', rank: 1 },
      { key: 'B', rank: 3 },
      { key: 'C', rank: 5 },
      { key: 'D', rank: 5 },
    ]
    expect(rerank(q, 'C', 'B')).toEqual([{ key: 'C', rank: 2 }])
    expect(rerank(q, 'B', 'A')).toEqual([{ key: 'B', rank: 0 }])
    expect(rerank(q, 'A', null)).toEqual([{ key: 'A', rank: 6 }])
    expect(rerank(q, 'A', 'D')).toEqual([
      { key: 'A', rank: 5.5 },
      { key: 'D', rank: 6 },
    ]) // C and D tie at 5: D goes halfway to 7, A between
    expect(rerank(q, 'A', 'A')).toEqual([])
    // too close to split: the queue renumbered 1..n, key in its new place
    const tight = [
      { key: 'A', rank: 1 },
      { key: 'B', rank: 1 + Number.EPSILON },
      { key: 'C', rank: 5 },
    ]
    expect(rerank(tight, 'C', 'B')).toEqual([
      { key: 'A', rank: 1 },
      { key: 'C', rank: 2 },
      { key: 'B', rank: 3 },
    ])
    expect(rerank(q, 'A', 'X')).toBeNull()
  })
  const go = (x: Partial<ItemRow>) => ({ source: 'agent', class: null, class_by: null, ...x }) as ItemRow
  const ruled = (weekUsd: number | false = 20): FactoryConfig => ({
    ...c,
    weekUsd,
    rules: [
      { when: { source: ['agent', 'tracker'] }, go: true },
      { when: { source: 'tracker' }, set: { maxUsd: 2, maxTurns: 5 }, go: true },
    ],
  })
  test('the last rule with go that matches, under the week cap', () => {
    const pass = (p: ReturnType<typeof autopassOf>) => ('why' in p ? whyText(p.why) : p.rule)
    let reads = 0
    const spent = (n: number) => () => (reads++, n)
    const todo = go({ source: 'tracker:Todo' }),
      none = 'no rule lets it go'
    expect(pass(autopassOf(todo, null, false, spent(0)))).toBe(none)
    expect(pass(autopassOf(go({ source: 'human' }), ruled(), false, spent(0)))).toBe(none)
    expect(reads).toBe(0) // no rule: the week is not read
    expect(pass(autopassOf(todo, ruled(), false, spent(18)))).toBe(2)
    expect(pass(autopassOf(todo, ruled(), false, spent(18.004)))).toBe('week cap ($18 of $20)')
    expect(pass(autopassOf(go({}), ruled(), false, spent(10.5)))).toBe('week cap ($10.5 of $20)') // the project's $10
    expect(pass(autopassOf(go({}), ruled(), true, spent(0)))).toBe('autopass paused')
    reads = 0
    expect(pass(autopassOf(go({}), ruled(false), false, spent(1e9)))).toBe(1)
    expect(reads).toBe(0) // no cap: the week is not read
    expect(pass(autopassOf(todo, ruled(0), false, spent(0)))).toBe('week cap ($0 of $0)') // 0: a cap, not none
    // what a ticket is not says nothing of an item that has none
    for (const not of [{ labels: 'risky' }, { parent: 'ENG-9' }, { priority: 'urgent' }]) {
      const safe = { ...c, rules: [{ when: { source: 'agent' as const, not }, go: true as const }] }
      expect(pass(autopassOf(go({ key: 'FP-1' }), safe, false, spent(0)))).toBe(none)
      expect(pass(autopassOf(go({ key: 'ENG-1' }), safe, false, spent(0)))).toBe(1)
    }
    // the dollars of the class that the rules give, not the project's
    const deep = { ...ruled(), rules: [...ruled().rules!, { set: { class: 'deep' } }] }
    expect(pass(autopassOf(go({}), deep, false, spent(0)))).toBe('week cap ($0 of $20)')
  })
  // the decide model's and the product's go count the same dollars (goUsd): the item's class's, not the project's
  test.each([
    ['light', 17, null],
    ['light', 17.5, 17.5],
    ['standard', 10, null],
    ['standard', 12, 12],
    ['deep', 0, 0],
  ] as const)('a %s go at $%d of the week: over by %p', (cls, n, over) =>
    expect(overWeek({ cap: 20, spent: () => n, usd: goUsd(go({ class: cls, class_by: 'human' }), c) })).toBe(over),
  )
})

describe('rules', () => {
  const row = (x: Partial<ItemRow> = {}) =>
    ({ kind: 'code', source: 'human', class: 'standard', class_by: 'default', labels: '["auth"]', ...x }) as ItemRow
  const diff = JSON.stringify({ paths: ['db/a.sql'], lines: 40 })
  const rules = (...rules: FactoryRule[]): FactoryConfig => ({ ...c, rules })
  const on = (w: FactoryRule['when'], set: FactoryRule['set']): FactoryRule => ({ when: w, set })
  const auth = on({ labels: 'auth' }, { class: 'deep', reviewers: 2 }),
    db = on({ paths: 'db/**' }, { class: 'deep' }),
    notDb = on({ not: { paths: 'db/**' } }, { class: 'light', reviewers: 1 })
  test.each<[string, Partial<ItemRow>, FactoryRule[], object]>([
    [
      'a later rule wins, key by key',
      {},
      [auth, on({}, { class: 'light', maxUsd: 1 })],
      { class: 'light', reviewers: 2, maxUsd: 1 },
    ],
    [
      'a rule reads the class that an earlier one set',
      {},
      [auth, on({ class: 'deep' }, { rank: 'first' })],
      { class: 'deep', reviewers: 2, rank: 'first' },
    ],
    [
      "the human's class stays, and is what a rule reads",
      { class: 'light', class_by: 'human' },
      [auth, on({ class: 'deep' }, { maxTurns: 1 })],
      { reviewers: 2 },
    ],
    [
      "a protected path's class goes no lower",
      { class: 'deep', class_by: 'protected' },
      [on({}, { class: 'light' })],
      {},
    ],
    [
      'what reads the work says nothing yet, its not neither',
      {},
      [db, notDb, on({ steps: { scan: 'pass' } }, { maxUsd: 1 })],
      {},
    ],
  ])('on the line: %s', (_, x, rs, want) => expect(rulesOn(row(x), rules(...rs), true).set).toEqual(want))
  test('a rule that reads the class is certain once it holds: a raise to come takes nothing back', () => {
    const rs = [on({ class: 'standard' }, { maxTurns: 1 }), on({ class: 'deep' }, { maxTurns: 2 })]
    expect(rulesOn(row({}), rules(...rs), true).rules.map((x) => x.is)).toEqual(['yes', 'unknown'])
  })
  test.each<[string, Partial<ItemRow>, FactoryRule[], object]>([
    ['a path raises the class', { diff }, [db], { class: 'deep' }],
    ['and no commit, nothing', {}, [db, notDb], {}],
    ['nothing goes down', { class: 'deep', diff: '{"paths":[],"lines":1}' }, [notDb], {}],
    ['one that the gate set is set still', { class: 'deep', class_by: 'rule', reviewers: 2, diff }, [auth], {}],
    [
      "its own reviewers give way to a higher class's",
      { class: 'light', reviewers: 1, diff },
      [db],
      { class: 'deep', reviewers: 3 },
    ],
    [
      "the human's class stays, its reviewers go up",
      { class: 'light', class_by: 'human', diff },
      [db, auth],
      { reviewers: 2 },
    ],
  ])('on a started item: %s', (_, x, rs, want) => {
    expect(raiseOf(row({ ...x, rules: JSON.stringify(rs) }), c)).toEqual(want)
  })
})

describe('watchdog', () => {
  const E = { session: asSessionId('s'), seq: 0, ts: 0 } // an event's envelope
  const w = FACTORY_WATCH,
    now = 10 * 3_600_000
  test.each([
    ['repeats from the 5th same call', { at: now, turn: now, tool: 'Bash', n: 5 }, 'repeats Bash ×5'],
    ['no repeats at 4', { at: now, turn: now, tool: 'Bash', n: 4 }, null],
    [
      'silent at 15 minutes (repeats under it)',
      { at: now - 15 * 60_000, turn: null, tool: 'Bash', n: 4 },
      'silent 15m',
    ],
    ['not silent 1 ms short of it', { at: now - 15 * 60_000 + 1, turn: null, tool: 'Bash', n: 1 }, null],
    ['a long turn past 60 minutes', { at: now, turn: now - 61.5 * 60_000, tool: 'Bash', n: 1 }, 'turn 61m'],
    ['no long turn at 59 minutes', { at: now, turn: now - 59 * 60_000, tool: 'Bash', n: 1 }, null],
    ['turn 0: no turn start known', { at: now, turn: 0, tool: 'Bash', n: 1 }, null],
  ])('watchNote: %s', (_, a, want) => expect(watchNote(a, w, now)).toBe(want))
  test('a note stored when it changes, logged once per kind; cleared by the next event', () => {
    expect(watchLog(null, null)).toEqual({ set: false, log: null })
    expect(watchLog('silent 0m', null)).toEqual({ set: true, log: 'watch: silent 0m' })
    expect(watchLog('silent 0m', 'silent 0m')).toEqual({ set: false, log: null }) // a tick past it: no second row
    expect(watchLog('silent 1m', 'silent 0m')).toEqual({ set: true, log: null }) // minutes rewrite it
    expect(watchLog('repeats Bash ×4', 'silent 1m')).toEqual({ set: true, log: 'watch: repeats Bash ×4' })
    expect(watchLog(null, 'silent 1m')).toEqual({ set: true, log: null })
    // any event is activity: a silent chat's next one leaves no note
    const a = { at: now - 15 * 60_000, turn: null, call: '', tool: '', n: 0 }
    expect(watchNote(a, w, now)).toBe('silent 15m')
    expect(watchNote({ ...a, ...actAfter(a, { type: 'assistant_text', ...E, text: 'hi' }, now) }, w, now)).toBeNull()
  })
  test("a chat's act after each event", () => {
    const a = { call: 'Bash\n{"command":"ls"}', n: 2 },
      call = (command: string) => ({
        type: 'tool_call' as const,
        ...E,
        id: 't',
        name: 'Bash',
        input: { command },
      })
    expect(actAfter(a, call('ls'), 5)).toEqual({ at: 5, n: 3, err: undefined }) // the same call counts on
    expect(actAfter(a, call('pwd'), 5)).toEqual({
      at: 5,
      call: 'Bash\n{"command":"pwd"}',
      tool: 'Bash',
      n: 1,
      err: undefined,
    })
    expect(actAfter(a, { type: 'error', ...E, message: '529' }, 5)).toEqual({ at: 5, err: '529' })
    expect(actAfter(a, { type: 'assistant_text', ...E, text: 'x' }, 5)).toEqual({ at: 5, err: undefined })
    expect(actAfter(a, { type: 'turn_start', ...E, turn: 1 }, 5)).toEqual({
      at: 5,
      turn: 5,
      call: '',
      n: 0,
      err: undefined,
      asked: new Map(),
    })
    expect(actAfter(a, { type: 'turn_end', ...E, turn: 1 }, 5)).toEqual({ at: 5 })
  })
})

describe('watch admission', () => {
  const ev = (n: number, agree: number, weekly = 0, model = 'claude:m'): WatchEvalRow => ({
    project: asProjectId('p'),
    model,
    n,
    agree,
    at: 5,
    weekly,
    watch_usd: 0,
    done: 1,
    question: '',
  })
  test('admitted on enough agreement with the pinned model; lost by a weekly run', () => {
    expect(admissionFrom('claude:m', 'claude:m', w(), undefined, undefined)).toEqual({
      model: 'claude:m',
      eval: null,
      admitted: false,
      lost: false,
    })
    expect(admissionFrom('claude:m', 'claude:m', w(), ev(10, 9), undefined)).toMatchObject({ admitted: true })
    expect(admissionFrom('claude:m', 'claude:m', w(), ev(9, 9), undefined)).toMatchObject({ admitted: false })
    expect(admissionFrom('claude:m', 'claude:x', w(), ev(10, 10), undefined)).toMatchObject({ admitted: false })
    expect(admissionFrom('claude:m', 'claude:m', w(), ev(10, 8, 1), ev(10, 10))).toEqual({
      model: 'claude:m',
      eval: { model: 'claude:m', n: 10, agree: 8, at: 5, weekly: true },
      admitted: false,
      lost: true,
    })
  })
  function w() {
    return FACTORY_WATCH
  }
})

describe('revise zone', () => {
  const x = (key: string, spawned_from: string | null, state: Place = 'build', max_usd: number | null = null) => ({
    key,
    spawned_from,
    ...stand(state),
    max_usd,
  })
  test('the spawn tree on the line, by count and dollars', () => {
    const r = x('A', null, 'window', 1)
    expect(zoneOf(r, [r], c)).toEqual({ n: 1, usd: 1, zone: 'simple' })
    expect(zoneOf(r, [r, x('B', 'A', 'build', 1)], c)).toEqual({ n: 2, usd: 2, zone: 'grey' })
    // ended ones carry the tree on, but do not count
    expect(zoneOf(r, [r, x('B', 'A', 'dropped'), x('C', 'B', 'queued', 1), x('D', 'C')], c)).toEqual({
      n: 3,
      usd: 12,
      zone: 'complex',
    })
    expect(zoneOf(x('A', null), [], c).zone).toBe('complex') // the project's $10 alone is over $5
  })
})

describe('route', () => {
  const now = 100 * DAY
  const row = (
    key: string,
    kind: string,
    agent: 'claude' | 'codex' | null,
    spent = 1,
    done = 'commits',
    why: string | null = null,
  ) => ({
    key,
    run: 1,
    kind,
    builder_agent: agent,
    builder_model: null,
    spent,
    done,
    why,
  })
  test('ends in the window by kind and builder; the best has enough runs and one ok', () => {
    const moves = [
      { key: 'A', run: 1, to_state: 'kept' as const, ts: now - DAY },
      { key: 'B', run: 1, to_state: 'escaped' as const, ts: now - DAY },
      { key: 'C', run: 1, to_state: 'kept' as const, ts: now - 31 * DAY }, // outside the 30 days
      { key: 'D', run: 1, to_state: 'kept' as const, ts: now },
      { key: 'D', run: 1, to_state: 'queued' as const, ts: now }, // moved on past its end: unfinished
      { key: 'E', run: 1, to_state: 'accepted' as const, ts: now },
      { key: 'F', run: 1, to_state: 'dropped' as const, ts: now }, // never built
      { key: 'G', run: 1, to_state: 'dropped' as const, ts: now }, // A10: a race's twin that lost: a run that kept nothing
      { key: 'H', run: 1, to_state: 'dropped' as const, ts: now }, // a twin whose race ended (raceOff): no run of its builder
    ]
    const rows = [
      row('A', 'code', 'claude', 2),
      row('B', 'code', 'claude', 4),
      row('C', 'code', 'claude'),
      row('D', 'code', 'claude'),
      row('E', 'research', 'codex', 3, 'document'),
      row('F', 'code', null),
      row('G', 'code', 'codex', 2, 'commits', JSON.stringify(because('raceLost', { to: 'claude' }))),
      row('H', 'code', 'codex', 2, 'commits', JSON.stringify(because('raceOff', { text: 'X is waiting-human' }))),
    ]
    const r = routeFrom(asProjectId('p'), moves, rows, now)
    expect(r).toMatchObject({ project: 'p', days: 30, minN: 5 })
    expect(r.kinds.map((k) => k.kind)).toEqual(['code', 'research'])
    expect(r.kinds[0]!.models).toEqual([
      expect.objectContaining({ agent: 'claude', model: null, k: 1, n: 2, usdPerOk: 6 }),
      expect.objectContaining({ agent: 'codex', model: null, k: 0, n: 1, usd: 2 }),
    ])
    expect(r.kinds.map((k) => k.best)).toEqual([null, null]) // under minN
  })
})

describe('claim and review', () => {
  test("a claim's defect", () => {
    expect(defectOf({ done: 'commits', doc: null, already: null }, { ahead: 2, dirty: 0 })).toBeNull()
    expect(defectOf({ done: 'commits', doc: null, already: null }, { ahead: 0, dirty: 0 })).toBe(
      'no commits on the branch',
    )
    expect(defectOf({ done: 'commits', doc: null, already: null }, { ahead: 1, dirty: 3 })).toBe(
      '3 uncommitted change(s)',
    )
    expect(defectOf({ done: 'commits', doc: null, already: null }, { ahead: 0, dirty: 2 })).toBe(
      'no commits on the branch',
    ) // written, not committed
    expect(defectOf({ done: 'document', doc: 4, already: null }, { ahead: 0, dirty: 9 })).toBeNull()
    expect(defectOf({ done: 'document', doc: null, already: null }, { ahead: 3, dirty: 0 })).toBe('no result document')
    const already = { done: 'commits', doc: null, already: '{"ref":"#189","evidence":"x"}' }
    expect(defectOf(already, { ahead: 0, dirty: 0 })).toBeNull() // done already: the base is the candidate
    expect(defectOf(already, { ahead: 0, dirty: 2 })).toBe('2 uncommitted change(s)')
    expect(defectOf(already, { ahead: 1, dirty: 0 })).toBeNull() // commits after all: a usual candidate
  })
  test('a verdict settled on the worktree as it is', () => {
    const code = { done: 'commits' },
      doc = { done: 'document' },
      clean = { head: { sha: SHA, subject: '', at: 0 }, dirty: 0 }
    expect(settleOf(code, verdict(true), { head: { sha: SHA2, subject: '', at: 0 }, dirty: 0 })).toEqual({
      to: 'park',
      reason: because('worktreeMoved', {}),
    })
    expect(settleOf(code, verdict(true), { head: { sha: SHA, subject: '', at: 0 }, dirty: 1 })).toMatchObject({
      to: 'park',
    })
    expect(settleOf(code, verdict(true), clean)).toEqual({ to: 'pr' })
    expect(settleOf(doc, verdict(true, null), { head: { sha: SHA2, subject: '', at: 0 }, dirty: 5 })).toEqual({
      to: 'deliver',
    })
    expect(settleOf(doc, verdict(false, null), { dirty: 0 })).toMatchObject({
      to: 'fail',
      what: because('reviewFailed', { ids: 'c2, c3' }),
    })
    const f = settleOf(code, verdict(false), clean)
    expect(f.to === 'fail' && f.failed.map((x) => x.id)).toEqual(['c2', 'c3'])
  })
  test('a review loop diverges: one criterion failing k rounds in a row, each time with new evidence', () => {
    // each round: its failed criteria, id and evidence; the rest pass
    const loop = (...rs: [string, string][][]) =>
      rs.map((fs, i) => ({
        round: i + 1,
        criteria: [
          { id: 'c1', pass: true, evidence: 'ok' },
          ...fs.map(([id, evidence]) => ({ id, pass: false, evidence })),
        ],
      }))
    const cases: [string, ReturnType<typeof loop>, ReturnType<typeof divergeOf>][] = [
      ['the same evidence: a retry', loop([['c6', 'a.ts:1']], [['c6', 'a.ts:1']], [['c6', ' a.ts:1 ']]), null],
      [
        'new evidence 3 times',
        loop([['c6', 'a.ts:1']], [['c6', 'b.ts:2']], [['c6', 'c.ts:3']]),
        { id: 'c6', rounds: 3, evidence: ['a.ts:1', 'b.ts:2', 'c.ts:3'] },
      ],
      ['new evidence k - 1 times', loop([['c6', 'a.ts:1']], [['c6', 'b.ts:2']]), null],
      ['criteria interleaved', loop([['c6', 'a.ts:1']], [['c7', 'b.ts:2']], [['c6', 'c.ts:3']]), null],
      ['an old evidence back breaks the run', loop([['c6', 'a.ts:1']], [['c6', 'b.ts:2']], [['c6', 'a.ts:1']]), null],
      [
        'the run counts from the last round back',
        loop([['c6', 'a']], [['c6', 'a']], [['c6', 'b']], [['c6', 'c']], [['c6', 'd']]),
        { id: 'c6', rounds: 3, evidence: ['b', 'c', 'd'] },
      ],
      [
        'reworded on the same file and line: a retry',
        loop(
          [['c6', 'src/a.ts:12 drops the error']],
          [['c6', 'the error is still lost in src/a.ts:12']],
          [['c6', 'src/a.ts:12: error swallowed again']],
        ),
        null,
      ],
      [
        'a new file each round',
        loop([['c6', 'src/a.ts lacks it']], [['c6', 'and src/b.ts']], [['c6', 'now docs/c.md']]),
        { id: 'c6', rounds: 3, evidence: ['src/a.ts lacks it', 'and src/b.ts', 'now docs/c.md'] },
      ],
      [
        'a new line in the same file each round',
        loop([['c6', 'src/a.ts:1 wrong']], [['c6', 'src/a.ts:2 wrong']], [['c6', 'src/a.ts:3 wrong']]),
        { id: 'c6', rounds: 3, evidence: ['src/a.ts:1 wrong', 'src/a.ts:2 wrong', 'src/a.ts:3 wrong'] },
      ],
      [
        'no / is no ref: e.g., JSON.parse, a.ts:1 change, the file and line stay',
        loop(
          [['c6', 'src/a.ts:3 calls JSON.parse']],
          [['c6', 'src/a.ts:3 calls JSON.stringify, e.g. on a.ts:1']],
          [['c6', 'src/a.ts:3 still, see example.com']],
        ),
        null,
      ],
      [
        "the round's notes name new files, the criterion's evidence the same: a retry",
        loop([['c6', 'src/a.ts:3']], [['c6', 'src/a.ts:3']], [['c6', 'src/a.ts:3']]).map((v, i) => ({
          ...v,
          notes: `see src/n${i}.ts`,
        })),
        null,
      ],
      [
        'no file named, the same text in other case and spacing: a retry',
        loop([['c6', 'Error is lost']], [['c6', 'error  is lost']], [['c6', 'ERROR is Lost']]),
        null,
      ],
      [
        'no file named, only its numbers and sha differ: a retry',
        loop(
          [['c6', '3 tests fail at abc1234def']],
          [['c6', '4 tests fail at 9f8e7d6c5b']],
          [['c6', '5 tests fail at 0123abcd']],
        ),
        null,
      ],
    ]
    for (const [what, vs, want] of cases) expect([what, divergeOf(vs)]).toEqual([what, want])
  })
  // bun test of 21 files, two failing and one skip (a run of many files repeats them at its end), captured as it was
  const LONG_RUN = `bun test v1.4.5 (a7733435c)

src/b.test.ts:
error: expect(received).toBe(expected)

Expected: 2
Received: 1

(fail) one [0.10ms]
(pass) two

src/p9.test.ts:
(pass) ok

src/p12.test.ts:
(pass) ok

src/c.test.ts:
(pass) ok
error: expect(received).toBe(expected)

Expected: 3
Received: 1

(fail) bad [0.02ms]
(skip) sk

src/p8.test.ts:
(pass) ok

src/p13.test.ts:
(pass) ok

src/p1.test.ts:
(pass) ok

src/p11.test.ts:
(pass) ok

src/p3.test.ts:
(pass) ok

src/p18.test.ts:
(pass) ok

src/p2.test.ts:
(pass) ok

src/p19.test.ts:
(pass) ok

src/p10.test.ts:
(pass) ok

src/p15.test.ts:
(pass) ok

src/p7.test.ts:
(pass) ok

src/p6.test.ts:
(pass) ok

src/p14.test.ts:
(pass) ok

src/p4.test.ts:
(pass) ok

src/z.test.ts:
(pass) ok

src/p16.test.ts:
(pass) ok

src/p17.test.ts:
(pass) ok

src/p5.test.ts:
(pass) ok

1 tests skipped:
(skip) sk


2 tests failed:
(fail) one [0.10ms]
(fail) bad [0.02ms]

 22 pass
 1 skip
 2 fail
 24 expect() calls
Ran 25 tests across 22 files. [6.00ms]
`
  test("a check's failed test files: bun test's, each once, with its (fail) lines; any doubt, none", () => {
    // each case: the failed step's own output; want: file and its (fail) count
    const cases: [string, string, string[]][] = [
      [
        'a failure under its file',
        'src/a.test.ts:\nerror: boom\n(fail) x [1ms]\n\n 1 fail\n 0 errors',
        ['src/a.test.ts 1'],
      ],
      [
        'two files, a pass between',
        'src/a.test.ts:\n(fail) x\n(fail) y\nsrc/b.test.tsx:\n(pass) z\nsrc/c_spec.js:\n(fail) w\n 1 pass\n 3 fail',
        ['src/a.test.ts 2', 'src/c_spec.js 1'],
      ],
      ['no header', '(fail) x\n 1 fail', []],
      ['no summary', 'src/a.test.ts:\n(fail) x', []],
      ['no failure', 'src/a.test.ts:\n(pass) x\n 0 fail', []],
      ['not a test file', 'src/a.ts:\n(fail) x\n 1 fail', []],
      ['a path with a space', 'src/a b.test.ts:\n(fail) x\n 1 fail', []],
      ['a name that reads as a flag', '-x.test.ts:\n(fail) x\n 1 fail', []],
      ['a failure no file covers', 'src/a.test.ts:\n(fail) x\nsrc/a b.test.ts:\n(fail) y\n 2 fail', []],
      ['an unmatched header after a matched one', 'src/a.test.ts:\n(fail) x\nsetup.log:\n(fail) y\n 2 fail', []],
      ['a load error with no (fail) line', 'src/a.test.ts:\n(fail) x\nsrc/b.test.ts:\n 1 fail\n 1 error', []],
      ['a count mismatch', 'src/a.test.ts:\n(fail) x\n 2 fail', []],
      ['an unhandled error', 'src/a.test.ts:\n(fail) x\n# Unhandled error between tests\n 1 fail', []],
      ['a bail', 'src/a.test.ts:\n(fail) x\nBailed out after 1 failure\n 1 fail', []],
      [
        "a long run's repeat blocks (bun 1.4.5, as it printed): each failure once",
        LONG_RUN,
        ['src/b.test.ts 1', 'src/c.test.ts 1'],
      ],
    ]
    for (const [what, out, want] of cases)
      expect([what, failedFiles(out).map((f) => `${f.file} ${f.fails.length}`)]).toEqual([what, want])
  })
  test("the reviewer's next turn: the brief, a reminder, then the human; a turn a restart cut short counts", () => {
    let reads = 0
    const sent = (y: boolean) => () => (reads++, y)
    const at = (sent: number, turns: number) => ({ sent, turns })
    expect(chatNext(at(0, 0), false, sent(true))).toEqual({ to: 'send', text: 'brief' })
    expect(reads).toBe(0) // none sent: the chat is not read
    expect(chatNext(at(1, 1), false, sent(true))).toEqual({ to: 'send', text: 'remind' })
    expect(chatNext(at(1, 1), false, sent(false))).toEqual({ to: 'send', text: 'brief' }) // a new chat (a fallback's)
    expect(chatNext(at(1, 1), true, sent(true))).toEqual({ to: 'settle' })
    expect(chatNext(at(2, 2), false, sent(true))).toEqual({ to: 'park', reason: because('noVerdict', {}) })
    expect(chatNext(at(1, 2), false, sent(true))).toEqual({ to: 'park', reason: because('noVerdict', {}) }) // its second turn ended, then a restart
    // a restart cut its turn short: it counts as one; its verdict settles, only its cost unknown
    expect(chatNext(at(1, 0), true, sent(true))).toEqual({ to: 'settle', cut: true })
    expect(chatNext(at(1, 0), false, sent(true))).toEqual({ to: 'send', text: 'remind', cut: true })
    expect(chatNext(at(2, 1), false, sent(true))).toEqual({
      to: 'park',
      reason: because('noVerdict', {}),
      cut: true,
    })
  })
})

describe('held window', () => {
  const merged = 1_000_000_000_000,
    until = merged + 7 * DAY,
    r = { reason: SHA, merged_at: merged }
  const commit = (hash: string, s: number, body: string) => `${hash} ${s}\n${body}\n\0`
  test('escaped by a revert inside the window, kept once it is over', () => {
    const inside = commit('r1', merged / 1000 + 60, `This reverts commit ${SHA}.`)
    expect(heldOf(r, inside, until, merged)).toEqual({ to: 'escaped', reason: because('revert', { sha: 'r1' }) })
    const merge = commit('r2', until / 1000, `This reverts commit ${SHA}, reversing\nchanges made to x.`)
    expect(heldOf(r, merge, until, merged)).toEqual({ to: 'escaped', reason: because('revert', { sha: 'r2' }) }) // its last second counts
    expect(heldOf(r, commit('r3', merged / 1000 - 1, `This reverts commit ${SHA}.`), until, merged)).toBeNull() // before the merge
    expect(heldOf(r, commit('r4', until / 1000 + 1, `This reverts commit ${SHA}.`), until, until + 1)).toEqual({
      to: 'kept',
    }) // after the window
    expect(heldOf(r, commit('r5', merged / 1000 + 1, `Revert "This reverts commit ${SHA}."`), until, merged)).toBeNull() // a quote
    const quoted = commit(
      'r6',
      merged / 1000 + 1,
      `Revert "This reverts commit ${SHA}."\n\nThis reverts commit ${SHA2}.`,
    )
    expect(heldOf(r, quoted, until, merged)).toBeNull() // its trailer names another SHA
    expect(heldOf(r, '', until, until - 1)).toBeNull()
    expect(heldOf(r, '', until, until)).toEqual({ to: 'kept' })
    expect(heldOf({ reason: null, merged_at: null }, null, until, until)).toEqual({ to: 'kept' }) // no landed SHA
  })
})

describe('release', () => {
  const cand = SHA,
    rel = { test: ['test'], signoff: true, recipe: 'release.sh' }
  test('R2, then a recorded cut', () => {
    const cut = { sha: cand, out: because('recipeRunning', { sha: 'x' }) }
    expect(said(releaseHeldOf({}, cand, ['ENG-1', 'ENG-2']))).toBe(
      'waits for R2 (ENG-1 escaped, ENG-2 escaped: settle it)',
    )
    expect(said(releaseHeldOf({ cut }, cand, ['ENG-1']))).toBe('waits for R2 (ENG-1 escaped: settle it)') // R2 wins
    expect(said(releaseHeldOf({ cut }, cand, []))).toBe('recipe running on x')
    expect(releaseHeldOf({ cut: { ...cut, sha: SHA2 } }, cand, [])).toBeNull() // another candidate's
  })
  test('R4, the test, R5, ready, the recipe', () => {
    const wait = (n: ReturnType<typeof releaseNext>) => ('wait' in n ? whyText(n.wait) : n)
    expect(wait(releaseNext({ ...rel, test: undefined }, {}, cand))).toBe('waits for R4 (no test in [factory.release])')
    expect(releaseNext(rel, { tested: { sha: SHA2, why: null } }, cand)).toEqual({ act: 'test' }) // another candidate's
    const failed = because('R4', { sha: 'aaaaaaaaaaaa', how: 'exit 1' })
    expect(wait(releaseNext(rel, { tested: { sha: cand, why: failed } }, cand))).toBe(
      'waits for R4 (test failed on aaaaaaaaaaaa: exit 1)',
    )
    const tested = { sha: cand, why: null }
    expect(wait(releaseNext(rel, { tested }, cand))).toBe("waits for R5 (the human's sign-off on aaaaaaaaaaaa)")
    expect(releaseNext(rel, { tested, signed: 'aaaaaaa' }, cand)).toEqual({ act: 'recipe' }) // a prefix signs
    expect(releaseNext(rel, { tested, signed: 'b' }, cand)).toMatchObject({ wait: { code: 'R5' } })
    expect(wait(releaseNext({ ...rel, signoff: false, recipe: undefined }, { tested }, cand))).toBe(
      'ready at aaaaaaaaaaaa',
    )
  })
})

describe('merge facts', () => {
  const pass = { pass: true, sha: SHA },
    ok = [{ state: 'pass' }]
  test('M1, M2, M3 in order', () => {
    expect(said(mergeFirstWait(null, pass, SHA, ok))).toBe('waits for M1 (no reviewer pass on every criterion at ?)')
    expect(said(mergeFirstWait(SHA, { pass: true, sha: SHA2 }, SHA, ok))).toBe(
      'waits for M1 (no reviewer pass on every criterion at aaaaaaaaaaaa)',
    )
    expect(said(mergeFirstWait(SHA, pass, SHA2, ok))).toBe(
      'waits for M2 (the PR head is bbbbbbbbbbbb, not aaaaaaaaaaaa)',
    )
    expect(said(mergeFirstWait(SHA, pass, undefined, ok))).toBe(
      'waits for M2 (the PR head is unknown, not aaaaaaaaaaaa)',
    )
    expect(said(mergeFirstWait(SHA, pass, SHA, []))).toBe('waits for M3 (CI: no checks on aaaaaaaaaaaa yet)')
    expect(said(mergeFirstWait(SHA, pass, SHA, [{ state: 'fail' }, { state: 'pending' }, { state: 'pending' }]))).toBe(
      'waits for M3 (CI: 1 failing, 2 pending on aaaaaaaaaaaa)',
    )
    expect(said(mergeFirstWait(SHA, pass, SHA, [{ state: 'pending' }]))).toBe(
      'waits for M3 (CI: 1 pending on aaaaaaaaaaaa)',
    )
    expect(said(mergeFirstWait(SHA, pass, SHA, ok))).toBeNull()
  })
})

describe('the gate read', () => {
  const kinds: Kinds = { code: { done: 'commits' }, research: { done: 'document' } }
  const ticket = (over: Partial<Ticket> = {}): Ticket => ({
    key: 'ENG-1',
    title: 'Do it',
    url: 'https://x/ENG-1',
    tracker: 'linear',
    state: 'Todo',
    category: 'todo',
    updatedAt: '2026-01-01T00:00:00Z',
    ...over,
  })
  const view = (body: string, over: Partial<TicketView> = {}): TicketView => ({
    ticket: ticket(),
    body,
    comments: [],
    fetchedAt: 0,
    ...over,
  })
  const body = 'Kind: code\n\nthe text\n\n## Acceptance criteria\n- one\n- two'
  const fact = (f: () => unknown) => {
    try {
      f()
    } catch (e) {
      return [(e as { fact?: string }).fact, (e as Error).message]
    }
    return null
  }
  test('each fact with what to fix', () => {
    expect(fact(() => readOf(kinds, view(body, { ticket: ticket({ category: 'done', state: 'Done' }) })))).toEqual([
      'open',
      'ENG-1 is Done in the tracker: only an open ticket goes on the line',
    ])
    expect(fact(() => readOf(kinds, view(body, { children: [ticket({ key: 'ENG-2' })] })))).toEqual([
      'epic',
      'ENG-1 is an epic: go puts its open tickets on, each on its own',
    ])
    expect(fact(() => readOf(kinds, view('no kind\n\n## Acceptance criteria\n- one')))).toEqual([
      'kind',
      'ENG-1 has no "Kind: <name>" line in its description: add one',
    ])
    expect(fact(() => readOf(kinds, view('Kind: poem\n\n## Acceptance criteria\n- one')))).toEqual([
      'kind',
      "ENG-1's Kind must be one of code, research",
    ])
    expect(fact(() => readOf(kinds, view('Kind: code\n\nno list')))).toEqual([
      'criteria',
      'ENG-1 has no list under an "Acceptance criteria" heading in its description: add its criteria',
    ])
  })
  test('a ready ticket as the line keeps it', () => {
    const blocked = [ticket({ key: 'eng-7' }), ticket({ key: 'ENG-7' }), ticket({ key: 'ENG-8' })]
    const t = readOf(kinds, view(body, { parent: 'eng-0', parentTitle: 'Epic', blockedBy: blocked }))
    expect(t).toMatchObject({
      kind: 'code',
      done: 'commits',
      acceptance: '["one","two"]',
      parent: 'ENG-0',
      parent_title: 'Epic',
      blockers: ['ENG-7', 'ENG-8'],
    })
    expect(t.spec).toBe(readOf(kinds, view(`${body}\n`)).spec) // the same kind and criteria
    expect(t.desc).not.toBe(readOf(kinds, view(`${body}\n`)).desc) // another text
    expect(readOf(kinds, view(body, { parentTitle: 'orphan' })).parent_title).toBeNull()
  })
  test('blockers open at the start', () => {
    const l = (key: string, category: Ticket['category']) => ticket({ key, category })
    const at = (p: Place) => ({ ...stand(p), done: 'commits' })
    const rows = new Map<string, ReturnType<typeof at> | null>([
      ['A', null],
      ['B', at('dropped')],
      ['C', at('window')],
      ['D', at('build')],
    ])
    // A, B: links off the line or dropped, by their tickets; C landed and cleared; D not landed; E unknown, uncleared
    expect(openBlockers(['A', 'B', 'C', 'D', 'E'], rows, [l('a', 'done'), l('B', 'started')], ['C', 'D'])).toEqual([
      'B',
      'D',
      'E',
    ])
    expect(openBlockers(['C'], rows, [], [])).toEqual(['C']) // landed, never cleared by blocks
    expect(openBlockers(['E'], rows, [], ['E'])).toEqual([])
  })
  test("a blocker's hold at a check: its ticket's off the line or dead, its state on it", () => {
    const b = (state: Place, done = 'commits') => ({ ...stand(state), done })
    // off the line: its ticket says
    expect(blockerWhy('ENG-9', null)).toBe('ticket')
    expect(blockerWhy('ENG-9', null, 'In Progress in the tracker')).toEqual({ wait: 'In Progress in the tracker' })
    expect(blockerWhy('ENG-9', undefined, null)).toBeNull() // done or canceled
    // closed or dropped by hand: its ticket done clears it, open needs the human, a tracker failure waits
    for (const s of ['closed', 'dropped', 'escaped'] as const) expect(blockerWhy('ENG-1', b(s))).toBe('ticket')
    const dead = (w: ReturnType<typeof blockerWhy>) => (w && typeof w === 'object' && 'dead' in w ? whyText(w.dead) : w)
    expect(dead(blockerWhy('ENG-1', b('closed'), 'Todo in the tracker'))).toBe(
      'blocker ENG-1 closed: mark ENG-1 done or drop the link in the tracker; it goes on by itself then',
    )
    expect(dead(blockerWhy('ENG-2', b('dropped'), 'Todo in the tracker'))).toBe(
      'blocker ENG-2 dropped: mark ENG-2 done or drop the link in the tracker; it goes on by itself then',
    )
    expect(blockerWhy('ENG-2', b('dropped'), null)).toBeNull()
    expect(blockerWhy('ENG-2', b('dropped'), 'tracker: linear: 503')).toEqual({ wait: 'tracker: linear: 503' })
    // an FP-<n> off the line has no ticket: dead at once, never a tracker read (a killed subtask's next)
    expect(dead(blockerWhy('FP-2', b('dropped')))).toBe(
      'blocker FP-2 dropped with no ticket: it never lands, so this task needs the human',
    )
    expect(blockerWhy('FP-2', b('pr'))).toEqual({ wait: 'pr' })
    // on the line: not landed waits by its state; a landed document clears; landed code by its SHA in the base
    expect(blockerWhy('ENG-1', b('pr'))).toEqual({ wait: 'pr' })
    expect(blockerWhy('ENG-1', b('accept', 'document'))).toEqual({ wait: 'accept' })
    expect(blockerWhy('ENG-1', b('accepted', 'document'))).toBeNull()
    expect(blockerWhy('ENG-1', b('window'))).toBe('landed')
    expect(blockerWhy('ENG-1', b('kept'))).toBe('landed')
  })
})

test("landedOutside: another PR from the run's branch, into the base, merged since the run started", () => {
  const sha = 'a'.repeat(40),
    start = Date.parse('2026-11-15T12:00:00Z')
  const pr = (o: object = {}) => ({
    number: 8,
    mergeSha: sha,
    mergedAt: '2026-11-15T13:00:00Z',
    base: 'main',
    crossRepo: false,
    ...o,
  })
  const hit = (o: object) => landedOutside([pr(o)], 7, 'main', start)
  expect(hit({})).toEqual({ n: 8, sha, at: Date.parse('2026-11-15T13:00:00Z') })
  expect(hit({ mergedAt: '2026-11-15T12:00:00Z' })?.n).toBe(8) // at the run's start counts
  expect(hit({ number: 7 })).toBeNull() // its own: prPoll's own path
  expect(hit({ crossRepo: true })).toBeNull() // a fork's branch of the same name
  expect(hit({ base: 'stack' })).toBeNull() // stacked into another branch
  expect(hit({ mergedAt: '2026-11-15T11:59:59Z' })).toBeNull() // an earlier run's, on the same branch name
  expect(landedOutside([pr({ number: 7 }), pr({ number: 9 })], 7, 'main', start)?.n).toBe(9)
})

describe('status', () => {
  test('fast decisions: typed answers with their outcome', () => {
    const d = (outcome: 'applied' | 'shadow' | 'unsure', criterion = '') => ({
      subject: 'gate' as const,
      criterion,
      question: 'clear' as const,
      verdict: 'yes',
      p: 0.956,
      outcome,
      by: 'decide:claude:m',
      hash: 'h1',
      watch_usd: 0.00125,
    })
    expect(fastLines([])).toEqual([])
    expect(fastLines([d('applied'), d('shadow', 'c2'), d('unsure')])).toEqual([
      '',
      'Fast decisions:',
      'gate clear: yes p=0.96 in effect (decide:claude:m, state h1, $0.0013)',
      'gate c2 clear: yes p=0.96 shadow (decide:claude:m, state h1, $0.0013)',
      'gate clear: yes p=0.96 passed on (decide:claude:m, state h1, $0.0013)',
    ])
  })
  test('unready only for a proposal', () => {
    const of = (state: Place, w: FactoryWhy) => unready(stand(state), w)
    expect(of('proposed', because('notReady', { fact: 'kind', text: 'add one' }))).toBe('not ready: kind: add one')
    expect(of('proposed', because('clarify', { note: 'J2' }))).toBe('not ready: clarify: J2')
    expect(of('proposed', because('other', { text: 'tracker status Todo' }))).toBeNull()
    expect(of('queued', because('notReady', { fact: 'x', text: 'y' }))).toBeNull()
  })
})

describe('acceptor', () => {
  test("a document's level by its kind, else default; code, lowered and a role [roles] lacks or not claude's: the human", () => {
    let reads = 0
    const doc = { done: 'document', lowered: 0, kind: 'research' },
      accept = (a: FactoryConfig['accept']) => () => (reads++, a),
      roles = () => ({ architect: { agent: 'claude' as const }, coder: { agent: 'codex' as const } })
    expect(acceptorFor({ ...doc, done: 'commits', kind: 'code' }, accept({ default: 'role:architect' }), roles)).toBe(
      'human',
    )
    expect(acceptorFor({ ...doc, lowered: 1 }, accept({ default: 'role:architect' }), roles)).toBe('human')
    expect(reads).toBe(0) // code or lowered: the settings are not read
    expect(acceptorFor(doc, accept(undefined), roles)).toBe('human')
    expect(acceptorFor(doc, accept({ research: 'role:architect' }), roles)).toBe('role:architect')
    expect(acceptorFor(doc, accept({ default: 'role+report:architect' }), roles)).toBe('role+report:architect')
    expect(acceptorFor(doc, accept({ research: 'human', default: 'role:architect' }), roles)).toBe('human') // its kind's wins
    expect(acceptorFor(doc, accept({ research: 'role:reviewer' }), roles)).toBe('human') // [roles] lacks it
    expect(acceptorFor(doc, accept({ research: 'role:coder' }), roles)).toBe('human') // not claude's: not read-only
    expect(acceptorFor({ ...doc, kind: 'constructor' }, accept({ default: 'role:architect' }), roles)).toBe(
      'role:architect',
    ) // own keys only
  })
  test('role:<name> and role+report:<name>; else the human', () => {
    expect(roleAcceptor('role:architect')).toEqual({ name: 'architect', report: false })
    expect(roleAcceptor('role+report:pm')).toEqual({ name: 'pm', report: true })
    expect([roleAcceptor('human'), roleAcceptor(null), roleAcceptor('role:')]).toEqual([null, null, null])
  })
})

describe('lessons', () => {
  test("the model that words one: the watch's on claude, else the product role's on claude; neither, none", () => {
    let reads = 0
    const roles = () => (
      reads++,
      { pm: { agent: 'claude' as const, model: 'opus-pm', effort: 'high' }, ux: { agent: 'claude' as const } }
    )
    const sonnet = { agent: 'claude', model: 'sonnet', fast: true } as const
    expect(lessonModel(sonnet, 'pm', roles)).toBe(sonnet)
    expect(reads).toBe(0) // the watch's: the roles are not read
    // free text is claude's
    expect(lessonModel({ agent: 'typesafe' }, 'pm', roles)).toEqual({
      agent: 'claude',
      model: 'opus-pm',
      effort: 'high',
    })
    expect(lessonModel(undefined, 'ux', roles)).toEqual({ agent: 'claude' })
    expect(lessonModel(undefined, undefined, roles)).toBeNull()
    expect(lessonModel({ agent: 'typesafe' }, undefined, roles)).toBeNull()
  })
  test('a repeat: the same text as normalized, whatever its words; else the closest at CLOSE', () => {
    const one = { id: 1, text: 'Use Bun, not npm.' },
      two = { id: 2, text: 'Run the login e2e test before you commit a router change; never skip it.' }
    let asked = 0
    const none = () => (asked++, [])
    expect(closestLesson('use  BUN — not npm!', [one, two], none)).toBe(one) // no word long enough to compare
    expect(asked).toBe(0) // the same: no search
    expect(closestLesson('Use npm.', [one], none)).toBeNull()
    expect(asked).toBe(0) // no word of 4 letters: no search either
    const near = 'Before committing a router change, run the login e2e test; never skip it.'
    expect(closestLesson(near, [], () => [one, two])).toBe(two)
    expect(closestLesson("Keep the router's cookie parsing in its own module.", [], () => [two])).toBeNull()
    const nearer = { id: 3, text: near }
    expect(closestLesson(near, [], () => [two, nearer])).toBe(nearer) // the closest first
  })
})

const NOW = 1_800_000_000_000,
  MIN = 60_000
const out = (o: Partial<Out> = {}): Out => ({
  key: 'claude:me',
  agent: 'claude',
  account: 'me',
  until: NOW,
  reason: 'x',
  waits: 1,
  project: asProjectId('p1'),
  ...o,
})

test("covers: its own account, and either side's unknown; another account or agent, no", () => {
  expect(covers(out(), 'claude', 'me')).toBe(true)
  expect(covers(out(), 'claude', 'you')).toBe(false)
  expect(covers(out(), 'codex', 'me')).toBe(false)
  expect(covers(out({ account: 'unknown' }), 'claude', 'you')).toBe(true)
  expect(covers(out(), 'claude', 'unknown')).toBe(true)
})

test("maybeOut: none of the agent's out, no; its account not known yet, maybe; known, as covers", () => {
  expect(maybeOut([out()], 'codex', undefined)).toBe(false)
  expect(maybeOut([out()], 'claude', undefined)).toBe(true)
  expect(maybeOut([out()], 'claude', 'you')).toBe(false)
  expect(maybeOut([out()], 'claude', 'me')).toBe(true)
})

test("probed: a full 5h or week window keeps it out till its reset; a model's week, an error beside a reading, no", () => {
  const w = (label: string, usedPercent: number, resetsAt = NOW + 120 * MIN) => ({ label, usedPercent, resetsAt })
  expect(probed(out(), { windows: [w('5h', 100), w('week', 30)] }, NOW)).toEqual({ until: NOW + 120 * MIN, waits: 2 })
  expect(probed(out(), { windows: [w('week:Opus', 100)], error: 'plan limits unavailable' }, NOW)).toBeNull()
  expect(probed(out(), { windows: [w('5h', 100, NOW - MIN)] }, NOW)).toEqual({ until: NOW + 10 * MIN, waits: 2 }) // reset past: the backoff
  expect(probed(out(), { windows: [], credits: { used: 5, limit: 5, source: 'codex' } }, NOW)).toEqual({
    until: NOW + 10 * MIN,
    waits: 2,
  })
})

test('probed: an unread reading keeps it out a few times, then it is back', () => {
  const unread = { windows: [], error: 'no answer from claude within 30 s' }
  expect(probed(out({ waits: 2 }), unread, NOW)).toEqual({ until: NOW + 20 * MIN, waits: 3 })
  expect(probed(out({ waits: 3 }), unread, NOW)).toBeNull()
  expect(probed(out(), { ...unread, account: { kind: 'subscription' } }, NOW)).toBeNull() // an account read: not unread
})

test('stillProbed: only the entry as it was probed', () => {
  expect(stillProbed(out({ until: 1 }), 1)).toBe(true)
  expect(stillProbed(null, 1)).toBe(false) // resumed meanwhile
  expect(stillProbed(out({ until: NOW + 5 * MIN }), 1)).toBe(false) // out again meanwhile
})

test('mergeBlockers: an open blocker on the line or in the tracker holds the merge; a merged or done one does not', () => {
  const rows = new Map([
    ['A-1', { ...stand('pr'), done: 'commits' }],
    ['A-2', { ...stand('window'), done: 'commits' }],
  ])
  const links = [
    { key: 'B-1', category: 'todo' as const, state: 'Todo' },
    { key: 'B-2', category: 'done' as const, state: 'Done' },
  ]
  expect(mergeBlockers(['A-1', 'A-2', 'B-1', 'B-2'], rows, links)).toEqual(['A-1 (pr)', 'B-1 (Todo)'])
  expect(mergeBlockers([], rows, links)).toEqual([])
})

test('serialHolds: only a code item, only with serial on, only while a PR is open', () => {
  expect(serialHolds(true, false, 1)).toBe(true)
  expect(serialHolds(true, false, 0)).toBe(false)
  expect(serialHolds(true, true, 1)).toBe(false)
  expect(serialHolds(undefined, false, 1)).toBe(false)
})

test("mergeHead: the first PR not stuck on red CI, the human's or a blocker, nor held; all so, the first", () => {
  const w: Record<string, FactoryWhy | null> = {
    human: because('M6', { sha: 'x' }),
    red: because('M3', { sha: 'x', failing: 1, pending: 0 }),
    held: because('headHeld', { wait: 'pending' }),
    pending: because('M3', { sha: 'x', failing: 0, pending: 2 }),
    met: null,
  }
  expect(mergeHead(['human', 'red', 'held', 'pending', 'met'], (k) => w[k]!)).toBe('pending')
  expect(mergeHead(['human', 'red', 'held', 'met'], (k) => w[k]!)).toBe('met')
  expect(mergeHead(['red', 'held'], (k) => w[k]!)).toBe('red')
})

test('headHeldOf: the queue head waits past its deadline, gh fails 3 times in a row, or no builder takes its own wait', () => {
  const H = FACTORY_HEAD
  const rows: [FactoryWhy | null, number, number, boolean][] = [
    [because('M1', { sha: 'x' }), H.pendingMs, 0, true],
    [because('M2', { head: 'y', sha: 'x' }), H.pendingMs - 1, 0, false],
    [because('M3none', { sha: 'x' }), H.pendingMs, 0, true],
    [because('M3', { sha: 'x', failing: 0, pending: 1 }), H.pendingMs, 0, true],
    [because('M3', { sha: 'x', failing: 1, pending: 0 }), H.pendingMs, 0, false], // stuck instead
    [because('M9', { state: 'blocked' }), H.blockedMs, 0, true],
    [because('M9', { state: 'blocked' }), H.blockedMs - 1, 0, false],
    [because('M9', { state: 'conflicting' }), H.pendingMs, 0, false], // to the builder, else conflict
    [because('updating', { base: 'main' }), H.updatingMs, 0, true],
    [because('updating', { base: 'main' }), H.updatingMs - 1, 0, false],
    [because('ghWait', { text: 'e' }), 0, H.ghFails, true],
    [because('ghFailed', { text: 'e' }), H.pendingMs, H.ghFails - 1, false],
    [because('M3test', { sha: 'x', how: 't: exit 1' }), 0, 0, true], // no chat or no attempt left
    [because('conflict', { base: 'main' }), 0, 0, true],
    [because('behind', { base: 'main' }), 0, 0, true],
    [because('M6', { sha: 'x' }), H.pendingMs, 0, false],
    [because('mergeQueue', { key: 'k' }), H.pendingMs, 0, false],
    [null, H.pendingMs, 0, false],
  ]
  expect(rows.map(([w, waited, fails]) => headHeldOf(w, 1000, fails, 1000 + waited))).toEqual(rows.map((r) => r[3]))
})

test('mergeStepOf: pending is one step counted from the head; a hold stays off the head till another fact; a gh step resumes with its fails', () => {
  const H = FACTORY_HEAD,
    M = 60_000,
    T = 10 * H.pendingMs,
    gh = because('ghWait', { text: 'e' }),
    queue = because('mergeQueue', { key: 'k' })
  // [sha, its wait, it heads the queue, now] → [step code, since, fails, held], each poll on the last one's step
  const walk = (polls: [string, FactoryWhy | null, boolean, number][]) => {
    let s: MergeStep | null = null
    return polls.map(([sha, w, head, now]) => {
      s = mergeStepOf(s, sha, w, head, now)
      return [s.code, s.since, s.fails, s.held]
    })
  }
  expect(
    walk([
      ['a', because('M1', { sha: 'a' }), false, 0],
      ['a', because('M3', { sha: 'a', failing: 0, pending: 1 }), true, M], // becomes the head: since now
      ['a', because('M2', { head: 'b', sha: 'a' }), true, M + H.pendingMs], // M1–M3 share one budget
      ['a', because('M1', { sha: 'a' }), false, M + H.pendingMs + M], // off the head: still held
      ['a', queue, false, M + H.pendingMs + 2 * M],
      ['a', because('M6', { sha: 'a' }), false, M + H.pendingMs + 3 * M], // another fact: released
    ]),
  ).toEqual([
    ['pending', 0, 0, false],
    ['pending', M, 0, false],
    ['pending', M, 0, true],
    ['pending', M, 0, true],
    ['pending', M, 0, true],
    ['M6', M + H.pendingMs + 3 * M, 0, false],
  ])
  expect(
    walk([
      ['a', gh, true, T],
      ['a', gh, true, T + M],
      ['a', because('updating', { base: 'main' }), true, T + 2 * M],
      ['a', because('ghFailed', { text: 'e' }), true, T + 3 * M], // back within sameMs: its since and fails
      ['a', queue, false, T + 4 * M], // the merge's failure is the head's own: off the head it holds
      ['a', null, false, T + 5 * M],
      ['b', because('M1', { sha: 'b' }), false, T + 6 * M], // a new sha begins anew
      ['b', because('M1', { sha: 'b' }), false, T + 6 * M + H.sameMs],
      ['b', because('M9', { state: 'blocked' }), false, T + 7 * M + H.sameMs],
      ['b', because('M1', { sha: 'b' }), false, T + 8 * M + 2 * H.sameMs], // back too late: anew
    ]),
  ).toEqual([
    ['gh', T, 1, false],
    ['gh', T, 2, false],
    ['updating', T + 2 * M, 0, false],
    ['gh', T, 3, true],
    ['gh', T, 3, true],
    ['gh', T, 3, true],
    ['pending', T + 6 * M, 0, false],
    ['pending', T + 6 * M, 0, false],
    ['blocked', T + 7 * M + H.sameMs, 0, false],
    ['pending', T + 8 * M + 2 * H.sameMs, 0, false],
  ])
})

test.each([
  ['the first reading', 0, 5],
  ['doubles', 1, 10],
  ['doubles again', 2, 20],
  ['and again', 3, 40],
  ['capped at an hour', 4, 60],
  ['still capped', 9, 60],
])('backoff: %s', (_, waits, min) => expect((backoff(waits, NOW) - NOW) / MIN).toBe(min))

test.each([
  ['afresh: out for 5 minutes, its reason', null, { until: NOW + 5 * MIN, waits: 1, reason: '529 overloaded' }],
  ['none while out', { until: NOW + MIN, waits: 1, back_at: null }, null],
  [
    'its probe due: on from its waits',
    { until: NOW - MIN, waits: 2, back_at: null },
    { until: NOW + 20 * MIN, waits: 3 },
  ],
  ['back within the hour: on from its waits', { until: null, waits: 2, back_at: NOW - 30 * MIN }, { waits: 3 }],
  ['back over an hour: afresh', { until: null, waits: 2, back_at: NOW - 61 * MIN }, { until: NOW + 5 * MIN, waits: 1 }],
] as const)('outEntry: %s', (_, was, want) => {
  const e = {
    key: 'claude:me',
    agent: 'claude' as const,
    account: 'me',
    project: asProjectId('p1'),
    err: '529 overloaded',
  }
  const got = outEntry(e, was, NOW)
  if (want === null) expect(got).toBeNull()
  else expect(got).toMatchObject(want)
})

test('outEntry: its reason cut at 300', () => {
  const e = {
    key: 'claude:me',
    agent: 'claude' as const,
    account: 'me',
    project: asProjectId('p1'),
    err: 'x'.repeat(400),
  }
  expect(outEntry(e, null, NOW)!.reason).toBe('x'.repeat(300))
})

test.each([
  [null, 1],
  [0, 1],
  [1, 2],
  [3, 8],
  [4, 15],
  [9, 15],
])("unreadUntil: an unreadable ticket's wait after %p waits is %p minutes, doubling to 15", (n, min) =>
  expect(unreadUntil(n, 1000) - 1000).toBe(min * 60_000),
)

test.each([
  ['v0.4.12', 'v0.4.13'],
  ['1.2', '1.3'],
  ['v1.0.0-rc1', null],
  [null, null],
])('nextTag: %p is followed by %p', (tag, want) => expect(nextTag(tag)).toBe(want))

test.each([
  ['a longer heldDays moves the end later', 9, 12 * DAY],
  ['a shorter one moves it earlier', 2, 5 * DAY],
])('heldUntil: %s', (_, days, want) => expect(heldUntil({ held_until: 10 * DAY, held_days: 7 }, days)).toBe(want))

describe('statusText', () => {
  const base: Parameters<typeof statusText>[0]['r'] = {
    key: 'ENG-1',
    ...stand('build'),
    run: 2,
    turns: 3,
    spent: 1.5,
    round: 1,
    criteria: null,
    sha: null,
    merge_why: null,
    held_until: null,
    release: null,
    release_why: null,
  }
  type Of = Partial<Omit<Parameters<typeof statusText>[0], 'r'>> & { r?: Partial<typeof base> }
  const text = (f: Of) =>
    statusText({
      edited: false,
      rounds: [],
      verdict: undefined,
      pr: null,
      merged: null,
      runs: [],
      fast: [],
      why: null,
      ...f,
      r: { ...base, ...f.r },
    })
  const HEAD = "duckdock factory: ENG-1's status (this comment is edited as it goes)\n\n"
  const round = {
    round: 1,
    reviewer: 'bob',
    sha: SHA2,
    verdict: 'changes' as const,
    findings: (['open', 'open', 'fixed'] as const).map((status) => ({
      path: 'a.ts',
      line: 1,
      text: '',
      status,
      url: null,
    })),
    changed: null,
    ts: 0,
    url: null,
  }
  // exact: the whole text, else a part of it. A rest parameter: a row without exact gets no done callback from bun.
  test.each<[string, Of, string, boolean?]>([
    ['the plain lines', {}, `${HEAD}State: build\nRun 2: 3 turns, $1.50, 1 review round`, true],
    [
      'rounds in the plural; an edited ticket said',
      { r: { round: 2 }, edited: true },
      `${HEAD}State: build\nRun 2: 3 turns, $1.50, 2 review rounds\nTicket edited after run 2 started: this run goes on with the text it read then`,
      true,
    ],
    [
      "the why of the human's, on one line",
      { r: stand('hold'), why: because('other', { text: 'a\n  b' }) },
      'State: hold (a b)',
    ],
    [
      "a dead end's why cut at 300",
      { r: stand('dropped'), why: because('other', { text: 'x'.repeat(400) }) },
      `(${'x'.repeat(299)}…)`,
    ],
    [
      'no why for a queued one',
      { r: stand('queued'), why: because('other', { text: 'waits for ENG-2' }) },
      'State: queued\n',
    ],
    [
      'the review, PR, rounds, merge, held window, release, fast decisions and earlier runs',
      {
        r: {
          ...stand('window'),
          held_until: Date.UTC(2026, 0, 9),
          release_why: JSON.stringify(because('other', { text: 'waits for R5 (x)' })),
        },
        verdict: verdict(false),
        pr: 'https://github.com/o/r/pull/7',
        merged: SHA,
        runs: [{ run: 1, ...stand('dropped') }],
        rounds: [round],
        fast: ['', 'Fast decisions:', 'gate J1: yes'],
      },
      [
        `${HEAD}State: window`,
        'Run 2: 3 turns, $1.50, 1 review round',
        '',
        'Review, round 1 at aaaaaaaaaaaa: failed',
        'pass c1: one',
        'FAIL c2: two',
        'FAIL c3: three',
        '',
        'PR: https://github.com/o/r/pull/7',
        'Review rounds: 1',
        '- round 1 by bob at bbbbbbbbbbbb: changes, 1 fixed, 2 open',
        `Merged: ${SHA}`,
        'Held till 2026-01-09: escapes if reverted before',
        'Release: waits for R5 (x)',
        '',
        'Fast decisions:',
        'gate J1: yes',
        '',
        'Earlier runs: run 1 dropped',
      ].join('\n'),
      true,
    ],
    [
      'kept, with its release',
      { r: { ...stand('kept'), release: 'v1.2.3' }, pr: 'a note' },
      'Kept: not reverted in its held window\nRelease: v1.2.3',
    ],
    [
      'escaped',
      { r: stand('escaped'), why: because('other', { text: 'revert r1' }) },
      'State: escaped (revert r1)\nRun 2: 3 turns, $1.50, 1 review round\nEscaped: reverted in its held window',
    ],
    [
      "a pr's merge wait",
      { r: { ...stand('pr'), merge_why: JSON.stringify(because('other', { text: 'waits for M3 (x)' })) } },
      'Merge: waits for M3 (x)',
    ],
    [
      'a review under way',
      { r: { ...stand('review'), criteria: '[]', sha: SHA, round: 2 }, verdict: verdict(true) },
      '\nReviewing: round 2 at aaaaaaaaaaaa\n',
    ],
  ])('%s', (...[, f, want, exact]: [string, Of, string, boolean?]) =>
    exact ? expect(text(f)).toBe(want) : expect(text(f)).toContain(want),
  )
})

test("a verdict's criteria: each asked one once, in the asked order, evidence on a pass, redacted", () => {
  const want = [
      { id: 'c1', text: 'one' },
      { id: 'c2', text: 'two' },
    ],
    redact = (s: string) => s.replace('tok-1', '***')
  const check = (criteria: { id: string; pass: boolean; evidence?: string }[]) => () =>
    checkCriteria(want, { criteria }, redact)
  expect(
    check([
      { id: 'c2', pass: false },
      { id: 'c1', pass: true, evidence: ' ran tok-1 ' },
    ])(),
  ).toEqual([
    { id: 'c1', text: 'one', pass: true, evidence: 'ran ***' },
    { id: 'c2', text: 'two', pass: false, evidence: '' },
  ])
  expect(check([{ id: 'c1', pass: true, evidence: 'x' }])).toThrow('factory_verdict: missing criteria c2')
  expect(check([{ id: 'c3', pass: false }])).toThrow('factory_verdict: no criterion c3')
  expect(
    check([
      { id: 'c1', pass: false },
      { id: 'c1', pass: false },
    ]),
  ).toThrow('factory_verdict: criterion c1 given twice')
  expect(
    check([
      { id: 'c1', pass: true, evidence: ' ' },
      { id: 'c2', pass: false },
    ]),
  ).toThrow('factory_verdict: criterion c1 passes without evidence')
})

const ok = (sha: string) => ({ pass: true, sha }),
  no = (sha: string) => ({ pass: false, sha })
const ownSteps: FactorySettings['steps'] = {
  spec: { before: 'build', ask: 'human', outcomes: ['ok', 'no'] },
  fix: { after: 'build', agent: { agent: 'claude', model: 'haiku' }, instruction: 'x', write: true },
  scan: { after: 'fix', run: ['scan'] },
}
// verdicts: by seat, the latest last. checked: the check passed on the commit (check_out).
// own: the commit that the outcomes of the project's steps are of, null: a row without it.
type Run = { checked?: true; why?: FactoryWhy; verdicts?: { pass: boolean; sha: string }[]; own?: string | null }
test.each<[string, 'build' | 'pr', Run, string, string, string?]>([
  ['both passed', 'pr', { checked: true, verdicts: [ok(SHA), ok(SHA)] }, 'done pass', 'done pass'],
  ['sent back by its review', 'build', { verdicts: [no(SHA)] }, 'ahead', 'failed fail'],
  ['To PR past a failed review', 'pr', { checked: true, verdicts: [ok(SHA), no(SHA)] }, 'done pass', 'done fail'],
  ['skipped past a failed check', 'pr', { why: because('checkFailed', { how: 'x' }) }, 'done fail', 'none'],
  ['To PR past a failed check', 'pr', { why: because('pr', { n: 7, url: 'u' }) }, 'none', 'none'],
  ['To PR from its build: nothing ran', 'pr', {}, 'none', 'none'],
  ['its review passed an older commit', 'pr', { verdicts: [ok(SHA2), ok(SHA2)] }, 'none', 'none'],
  ['its review failed an older commit', 'pr', { verdicts: [no(SHA2)] }, 'none', 'none'],
  ['one of its two reviewers passed', 'pr', { checked: true, verdicts: [ok(SHA)] }, 'done pass', 'none'],
  ["its project's steps spoke of it", 'pr', { own: SHA }, 'none', 'none', 'spec ok, fix pass, scan pass'],
  ["its project's steps spoke of an older one", 'pr', { own: SHA2 }, 'none', 'none', 'spec ok, fix pass, scan none'],
  [
    "its row keeps no commit of its project's steps",
    'pr',
    { own: null },
    'none',
    'none',
    'spec ok, fix pass, scan none',
  ],
])("a ticket's path: what its steps say of its commit, %s", (_, place, run, check, review, own = '') => {
  const said = (outcome: string) => ({ outcome, ...(run.own && { sha: run.own }) })
  const r = {
      ...stand(place),
      ...({ key: 'ENG-1', kind: 'code', done: 'commits', source: 'human', hold: 0, risk: 0 } as const),
      ...{ labels: null, parent: null, priority: null, class: null, class_by: null, plan: null, diff: null },
      ...{ max_usd: null, max_turns: null, reviewers: 2, rules: null },
      went: run.own === undefined ? null : JSON.stringify({ spec: said('ok'), fix: said('pass'), scan: said('pass') }),
      ...{ sha: SHA, round: 1, check_out: run.checked ? '' : null, why: run.why ? JSON.stringify(run.why) : null },
    },
    c = { ...FACTORY_DEFAULTS, check: ['test'] },
    { line } = lineOf({ factory: { steps: ownSteps }, scripts: { run: { scan: { command: 'scan' } } } }),
    went = wentSo(r, c, (_, seat) => (seat === undefined ? run.verdicts?.at(-1) : run.verdicts?.[seat]))
  const path = pathView('ENG-1', r, true, c, { paused: false, weekSpent: () => 0 }, line, went).steps
  const of = (id: string) => ((s) => [s.mark, s.outcome].filter(Boolean).join(' '))(path.find((s) => s.id === id)!)
  expect([of('check'), of('review')]).toEqual([check, review])
  const ours = path.filter((s) => isOwn(s.id) && s.mark && s.mark !== 'ahead')
  expect(ours.map((s) => `${nameOf(s.id)} ${s.outcome ?? s.mark}`).join(', ')).toBe(own)
})

test('placeSql reads each place as placeOf does, parked or not', () => {
  const db = new Database(':memory:')
  db.run('CREATE TABLE t (phase TEXT, step TEXT, end TEXT, hold INTEGER)')
  const steps = LINE.flatMap((s): StepId[] => [s.id, `${s.id}/x`])
  const rows = [
    ...(['queued', 'deferred', 'kept', 'accepted'] as const).map((p) => ({ ...standingAt(p), hold: 0 })),
    ...steps.flatMap((s) => [0, 1].map((hold) => ({ ...standingAt(s), hold }))),
  ]
  const bySql = rows.map(({ phase, step, end, hold }) => {
    db.run('DELETE FROM t')
    db.run('INSERT INTO t VALUES (?, ?, ?, ?)', [phase, step, end, hold])
    return db.query<{ p: Place }, []>(`SELECT ${placeSql()} AS p FROM t`).get()!.p
  })
  expect(bySql).toEqual(rows.map((r) => baseOf(placeOf(r))))
})
