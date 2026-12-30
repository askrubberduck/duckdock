import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'

// The factory's pure decisions (factory-policy.ts), each on its inputs alone: no hostd, no git, no clock.
import { stand } from '../client/lane-fixture.ts'
import {
  answerParts,
  because,
  FACTORY_DEFAULTS,
  FACTORY_WATCH,
  isOwn,
  lineOf,
  nameOf,
  lineConfig,
  linePick,
  rerank,
  reviewerOrder,
  spawnBounds,
  whyText,
  type AgentKind,
  type Place,
  type Quote,
  type LineModel,
  type FactorySettings,
  type FactoryWhy,
  type FactoryVerdict,
  type SessionId,
  baseOf,
  LINE,
  NOTE_CHARS,
  placeOf,
  standingAt,
  type StepId,
} from '../protocol.ts'
import { asProjectId, asSessionId } from '../protocol/ids.ts'
import type { Ticket, TicketView } from '../trackers/tickets.ts'
import { faultAct, foremanSays, keepsSay, keptText, needsSay, specSays, wordsIn } from './factory-policy-foreman.ts'

// A why as hostd's text (null: none), as the item's reason and the log say it.
const said = (w: FactoryWhy | null) => w && whyText(w)
import { pathView } from './factory-path.ts'
import { byTask, counting, fixSaid, isDue, namesSaid, standing, trailOf } from './factory-policy-causes.ts'
import { limitsOf, overOf, seatOf, seatsOf, RISK, risksOf, overWeek } from './factory-policy-line.ts'
import {
  blockerWhy,
  mergeFirstWait,
  openBlockers,
  mergeBlockers,
  mergeHead,
  shownWait,
  serialHolds,
} from './factory-policy-merge.ts'
import { againSaid, firstOf, fresh, ruleSaid, taskSaid } from './factory-policy-offers.ts'
import { heldOf, landedOutside, releaseHeldOf, releaseNext } from './factory-policy-release.ts'
import { routeFrom } from './factory-policy-router.ts'
import { signalFacts } from './factory-policy-signals.ts'
import { leadOf, staysOf } from './factory-policy-time.ts'
import {
  checkCriteria,
  defectOf,
  failedSame,
  repeatOf,
  failedFiles,
  sinceOwn,
  wentSo,
  settleOf,
} from './factory-policy-verdict.ts'
import {
  actAfter,
  covers,
  maybeOut,
  probed,
  stillProbed,
  outEntry,
  statusText,
  chatNext,
  readOf,
  specNow,
  DRAFTED,
  holds,
  picks,
  roomOf,
  watchNote,
  type FactoryConfig,
  type Kinds,
} from './factory-policy.ts'
import { placeSql } from './factory-store-rows.ts'
import type { Out } from './factory-store.ts'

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

test("the line's times stop at the merge: a step after it, its hold and the window are no wait", () => {
  const at = (to_state: Place, min: number) => ({ to_state, ts: min * 60_000 })
  const run = [
    at('proposed', 0),
    at('queued', 10),
    at('build', 11),
    at('hold', 16),
    at('build', 18),
    at('pr', 21),
    at('window/smoke' as Place, 30), // merged
    at('hold', 40),
    at('window', 400),
    at('kept', 900),
  ]
  expect(leadOf([run], 0)).toEqual({ n: 1, median: 20, p90: 20 })
  expect(staysOf([run], 0)).toEqual([
    { place: 'proposed', n: 1, median: 10, p90: 10 },
    { place: 'queued', n: 1, median: 1, p90: 1 },
    { place: 'build', n: 2, median: 4, p90: 5 },
    { place: 'pr', n: 1, median: 9, p90: 9 },
    { place: 'hold', n: 1, median: 2, p90: 2 },
  ])
  // merged before the period: it is none of it
  expect([leadOf([run], 31 * 60_000), staysOf([run], 31 * 60_000)]).toEqual([null, []])
})

describe('limits', () => {
  test("the class's limits, the project's where it has none", () => {
    expect(limitsOf({ class: null }, c)).toMatchObject({
      maxUsd: 10,
      maxTurns: 30,
    })
    expect(limitsOf({ class: 'light' }, c)).toMatchObject({
      maxUsd: 3,
      maxTurns: 10,
    })
    expect(limitsOf({ class: 'deep' }, c)).toMatchObject({
      maxUsd: 25,
      maxTurns: 60,
    })
  })
  test("DD-104: reviewers by class (1, 2, 3; a document at least one); the pool's other family first, off left out", () => {
    const k = (cls: string, risk = 0, done = 'commits') => ({
      class: cls,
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
      [{ hit: 'protected', lines: 900, escaped: ['src/y.ts'] }, ['protected', '900 lines', 'escape']],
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
  test('DD-104: a seat takes the entries not out in turn, starting over past them; none in: null, the item waits', () => {
    const o = ['a', 'b', 'c']
    expect([0, 1, 2, 3].map((n) => seatOf(o, n, [false, false, false]))).toEqual(['a', 'b', 'c', 'a'])
    expect([0, 1].map((n) => seatOf(o, n, [true, false, false]))).toEqual(['b', 'c']) // a out: the next takes its seat
    expect(seatOf(o, 0, [true, true, true])).toBeNull()
    expect(seatOf([], 0, [])).toBeNull()
  })
  test('over: turns first, then dollars (strictly over), then the stall', () => {
    expect(said(overOf(lim, null))).toBe('no factory settings (is the project file still trusted?)')
    expect(overOf(lim, c)).toBeNull()
    expect(said(overOf({ ...lim, turns: 30, cost_usd: 99 }, c))).toBe('30 turns')
    expect(overOf({ ...lim, cost_usd: 10 }, c)).toBeNull()
    expect(said(overOf({ ...lim, cost_usd: 10.01 }, c))).toBe('over $10')
    expect(overOf(lim, c, 2)).toBeNull()
    expect(said(overOf(lim, c, 3))).toBe('3 turns without a file change')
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
  test('queued ones hold a place only while starting; waiting-human only with a chat; none while its builder asks the human', () => {
    expect(holds(at('A', 'build'), new Set())).toBe(true)
    expect(holds(at('B', 'queued'), new Set())).toBe(false)
    expect(holds(at('B', 'queued'), new Set(['p\nB'])), 'starting').toBe(true)
    expect(holds(at('C', 'hold'), new Set())).toBe(false)
    expect(holds(at('C', 'hold', asSessionId('s1')), new Set())).toBe(true)
    const asks = { ...at('D', 'build', asSessionId('s1')), asking: '{}', due: null }
    expect(holds(asks, new Set())).toBe(false)
    expect(holds({ ...asks, due: '[{}]' }, new Set()), 'answered').toBe(true)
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
  test('the places left for a start', () => {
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
  // counted by the dollars of the item's class, not the project's
  test.each([
    ['light', 17, null],
    ['light', 17.5, 17.5],
    ['standard', 10, null],
    ['standard', 12, 12],
    ['deep', 0, 0],
  ] as const)('a %s item at $%d of the week: over by %p', (cls, n, over) =>
    expect(overWeek({ cap: 20, spent: () => n, usd: limitsOf({ class: cls }, c).maxUsd })).toBe(over),
  )
})

describe('watchdog', () => {
  const E = { session: asSessionId('s'), seq: 0, ts: 0 } // an event's envelope
  const w = FACTORY_WATCH,
    now = 10 * 3_600_000
  test.each([
    ['repeats from the 5th same call', { at: now, turn: now, tool: 'Bash', n: 5 }, 'repeats Bash ×5'],
    [
      'silent at 15 minutes (repeats under it)',
      { at: now - 15 * 60_000, turn: null, tool: 'Bash', n: 4 },
      'silent 15m',
    ],
    ['a long turn past 60 minutes', { at: now, turn: now - 61.5 * 60_000, tool: 'Bash', n: 1 }, 'turn 61m'],
    ['turn 0: no turn start known', { at: now, turn: 0, tool: 'Bash', n: 1 }, null],
  ])('watchNote: %s', (_, a, want) => expect(watchNote(a, w, now)).toBe(want))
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

describe('route', () => {
  const now = 100 * DAY
  const row = (key: string, kind: string, agent: 'claude' | 'codex' | null, spent = 1, done = 'commits') => ({
    key,
    run: 1,
    kind,
    builder_agent: agent,
    builder_model: null,
    spent,
    done,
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
      { key: 'G', run: 1, to_state: 'dropped' as const, ts: now },
    ]
    const rows = [
      row('A', 'code', 'claude', 2),
      row('B', 'code', 'claude', 4),
      row('C', 'code', 'claude'),
      row('D', 'code', 'claude'),
      row('E', 'research', 'codex', 3, 'document'),
      row('F', 'code', null),
      row('G', 'code', 'codex', 2),
    ]
    const r = routeFrom(asProjectId('p'), moves, rows, now)
    expect(r).toMatchObject({ project: 'p', days: 30, minN: 5 })
    expect(r.kinds.map((k) => k.kind)).toEqual(['code', 'research'])
    expect(r.kinds[0]!.models).toEqual([
      expect.objectContaining({ agent: 'claude', model: null, k: 1, n: 2, usdPerOk: 6 }),
      expect.objectContaining({ agent: 'codex', model: null, k: 0, n: 1, usd: 2 }),
    ])
    expect(r.kinds.map((k) => k.best)).toEqual([null, null]) // under minN
    // sonnet keeps all its three, under minN: opus with four of five is the best
    const runs = [...Array.from({ length: 5 }, () => 'opus'), ...Array.from({ length: 3 }, () => 'sonnet')]
    const { kinds } = routeFrom(
      asProjectId('p'),
      runs.map((_, i) => ({ key: `M${i}`, run: 1, to_state: i ? ('kept' as const) : ('escaped' as const), ts: now })),
      runs.map((m, i) => ({ ...row(`M${i}`, 'code', 'claude'), builder_model: m })),
      now,
    )
    expect(kinds[0]!.best).toMatchObject({ agent: 'claude', model: 'opus', k: 4, n: 5, usd: 5, usdPerOk: 5 / 4 })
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
  test('a late round is judged from the own last verdict on, with what every seat found since', () => {
    const v = (round: number, seat: number, sha: string, fails: string[], agent: AgentKind = 'codex') => ({
      round,
      seat,
      sha,
      agent,
      criteria: ['c1', 'c2'].map((id) => ({ id, text: id, pass: !fails.includes(id), evidence: `${id} at ${sha}` })),
    })
    const vs = [v(1, 0, 'a', []), v(1, 1, 'a', ['c1']), v(2, 0, 'b', ['c2'])]
    const at = (round: number, seat: number, by: AgentKind = 'codex', asked = ['c1', 'c2']) => {
      const x = sinceOwn(
        vs,
        { round, seat, sha: 'c', criteria: JSON.stringify(asked.map((id) => ({ id, text: id }))) },
        by,
      )
      return x && [x.sha, ...x.found.map((y) => y.evidence)]
    }
    expect(at(2, 0)).toBeNull() // one failed round: the whole work again
    expect(at(3, 0)).toEqual(['b', 'c2 at b'])
    expect(at(3, 1)).toEqual(['a', 'c1 at a', 'c2 at b']) // it never read b: its own finding still stands
    expect(at(3, 1, 'codex', ['c2'])).toEqual(['a', 'c2 at b']) // c1 dropped
    expect([at(3, 0, 'claude'), at(3, 2)]).toEqual([null, null]) // first read: the whole work
    // a document's commit never moves: code there is not new work, the document is
    const still = { round: 3, seat: 0, sha: 'b', criteria: '[{"id":"c1","text":"c1"},{"id":"c2","text":"c2"}]' }
    expect(sinceOwn(vs, still, 'codex')).toBeNull()
    expect(sinceOwn(vs, still, 'codex', true)?.found.map((y) => y.evidence)).toEqual(['c2 at b'])
    // new words for a criterion: the whole document by them
    expect(
      sinceOwn(vs, { ...still, criteria: still.criteria.replace('"text":"c2"', '"text":"new"') }, 'codex', true),
    ).toBeNull()
  })
  test('the repeat that a park names', () => {
    // the criterion with the longest run up to the last round, by its text
    const runs: [string[][], ReturnType<typeof repeatOf>][] = [
      [[], null],
      [[['a']], null],
      [[['a'], ['b']], null],
      [[['b'], ['a', 'b'], ['a', 'b']], { id: 'c-b', n: 3 }],
      [[['a'], [], ['a']], null],
    ]
    const fail = (xs: string[], sha = 's') => ({
      sha,
      criteria: ['a', 'b'].map((text) => ({ id: `c-${text}`, text, pass: !xs.includes(text) })),
    })
    for (const [rs, want] of runs) expect(repeatOf(rs.map((xs, i) => ({ round: i + 1, ...fail(xs) })))).toEqual(want)
    // the same work again: the commit that failed, by a criterion still asked
    expect(failedSame([fail([]), fail(['a'])], 's', [])).toEqual(['c-a'])
    expect([
      failedSame([fail(['a'])], 't', []),
      failedSame([fail(['a'])], 's', ['a']),
      failedSame([fail(['a'], null!)], null, []),
    ]).toEqual([null, null, null])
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
  test("the reviewer's next turn: the brief, a reminder, then the human", () => {
    let reads = 0
    const sent = (y: boolean) => () => (reads++, y)
    expect(chatNext(0, false, sent(true))).toEqual({ to: 'send', text: 'brief' })
    expect(reads).toBe(0) // none sent: the chat is not read
    expect(chatNext(1, false, sent(true))).toEqual({ to: 'send', text: 'remind' })
    expect(chatNext(1, false, sent(false))).toEqual({ to: 'send', text: 'brief' }) // a new chat (a fallback's)
    expect(chatNext(1, true, sent(true))).toEqual({ to: 'settle' })
    expect(chatNext(2, false, sent(true))).toEqual({ to: 'park', reason: because('noVerdict', {}) })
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
    // over: a real failure is the builder's; a cancelled check, or one that waits for an approval, is not
    const off = { state: 'fail', name: 'deploy', unrun: true as const }
    expect(mergeFirstWait(SHA, pass, SHA, [{ state: 'fail', name: 'unit' }, off])).toMatchObject({
      code: 'M3red',
      args: { failing: 1, names: 'unit' },
    })
    expect(mergeFirstWait(SHA, pass, SHA, [off])?.code).toBe('M3')
    const failed = { pass: false, sha: SHA }
    expect(mergeFirstWait(SHA, failed, SHA, ok, SHA)).toBeNull() // the human accepted this commit over the review
    expect(mergeFirstWait(SHA, failed, SHA, ok, SHA2)?.code).toBe('M1') // another one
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
    // the human's own task (WKS-22) never goes to a builder as code
    expect(fact(() => readOf(kinds, view(body.replace('code', 'owner'))))?.[0]).toBe('kind')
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
    // at the merge: what the foreman wrote holds while the ticket still lacks it; the ticket's own word counts
    const wrote = readOf(
      kinds,
      view(`Kind: code\n\n## Acceptance criteria\n\n${DRAFTED}\n\n- one\n\n## Ticket\n\nthe text`),
    )
    expect(specNow(kinds, wrote, 'the text, a typo fixed')).toBe(wrote.spec)
    expect(specNow(kinds, wrote, '## Acceptance criteria\n- three')).not.toBe(wrote.spec)
    expect(specNow(kinds, t, 'Kind: code\n\nits own list removed')).not.toBe(t.spec)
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
    // an FP-<n> off the line has no ticket: dead at once, never a tracker read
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

// A wrong count asks the human about a task that is under way, never asks again, or hides that a fix did not help.
// The foreman tells the human what a dropped task holds: a task named in error is one that they drop in error.
describe('the line around a task', () => {
  const task = (key: string, place: Place, ...blockedBy: string[]) => ({ key, title: key, place, why: null, blockedBy })
  const around = [
    { ...task('DONE', 'dropped'), done: true },
    task('ROOT', 'closed'),
    task('GONE', 'dropped', 'ROOT', 'DONE'),
    task('ME', 'hold', 'GONE', 'DONE'),
    task('NEXT', 'queued', 'ME', 'LAST'),
    task('LAST', 'queued', 'NEXT'),
    task('LEFT', 'dropped', 'GONE'),
    task('CLEARED', 'build'),
  ]
  test.each<[string, string | null, string[]]>([
    [
      'parked for a dropped blocker: all behind it, through a cycle too, and none that left the line or cleared',
      'GONE',
      [
        'This task waits on "GONE", which left the line unfinished (dropped). That task itself waited on "ROOT", which left the line too. The same cause holds "NEXT", "LAST".',
        'These tasks on the line wait for this one: "NEXT", "LAST".',
      ],
    ],
    ['stopped for another reason: no cause', null, ['These tasks on the line wait for this one: "NEXT", "LAST".']],
  ])('%s', (_, dead, facts) => {
    expect(signalFacts({ me: { key: 'ME', dead }, tasks: around }).map((x) => x.text)).toEqual(facts)
  })
})
describe('repeated causes', () => {
  const f = (key: string, ts: number) => ({ key, ts })
  test('which failures count: since the no, since the last fix landed or left, none while it is under way', () => {
    const three = [f('A', 10), f('B', 20), f('B', 30)]
    for (const [since, fix, keys, due] of [
      [0, null, ['A', 'B'], true], // a task that failed twice is one
      [15, null, ['B'], false],
      [0, { to: 'going' }, null, false],
      [0, { to: 'landed', at: 5 }, ['A', 'B'], true],
      [0, { to: 'landed', at: 10 }, ['B'], false],
      [25, { to: 'dead', at: 10 }, ['B'], false],
    ] as const) {
      const n = counting(since, fix, three)
      expect(n && byTask(n).map((x) => x.key)).toEqual(keys && [...keys])
      expect(isDue(n)).toBe(due)
    }
  })
  test("the model's causes: a known one by its id or its name, the quote hostd's own; no failed criterion, none", () => {
    const failed = [{ id: 'c1', text: 'it works', evidence: 'exit 1' }],
      known = [{ id: 7, name: 'Tests are not run' }]
    const says = (...causes: object[]) =>
      namesSaid(`Here: ${JSON.stringify({ causes })}`, failed, known, (x) => x).map((x) => [x.id, x.name, x.quote])
    const what = 'It skipped the tests.'
    expect(says({ id: 7, criterion: 'c1', what })).toEqual([[7, 'Tests are not run', 'exit 1']])
    expect(says({ id: null, name: 'tests  are not RUN!', criterion: 'c1', what })).toEqual([
      [7, 'Tests are not run', 'exit 1'],
    ])
    expect(says({ id: 99, name: 'New', criterion: 'c1', what })).toEqual([[null, 'New', 'exit 1']])
    expect(says({ id: 7, criterion: 'c9', what }, { id: 99, criterion: 'c1', what })).toEqual([])
    expect(namesSaid('no JSON', failed, known, (x) => x)).toEqual([])
  })
  test('a proposal whose text would hide its criteria from the line is no proposal', () => {
    const says = (task: string) =>
      fixSaid(
        JSON.stringify({
          form: 'check',
          question: 'Add a check?',
          change: 'It fails.',
          title: 'Add it',
          task,
          criteria: ['It fails'],
        }),
        [{ title: 'Login', what: 'It broke.', quote: '' }],
        (x) => x,
      )
    expect(says('Write the check.')).toMatchObject({ form: 'check' })
    expect(says('Write this:\n```ts\ncheck()')).toBeNull()
    expect(says('Write it.\n\n## Acceptance criteria\n\n- Anything')).toBeNull()
  })
  test('how a cause stands: what landed holds under a no, a dropped change and a new proposal', () => {
    const c = { state: 'open', form: null, was: null, landed: null, question: 'Add it?', item: null } as const
    const ruled = { ...c, form: 'check', was: 'rule', landed: 5, item: 'B' } as const // a rule landed, then a check was made
    for (const [row, fix, want] of [
      [c, null, ['declined', null, null]],
      [{ ...c, question: null }, null, ['open', null, null]],
      [{ ...c, form: 'rule', item: 'A' }, { to: 'dead', at: 9 }, ['open', null, null]],
      [{ ...c, form: 'rule', item: 'A' }, { to: 'landed', at: 9 }, ['landed', 'rule', 9]],
      [{ ...ruled, state: 'proposed', item: 'A' }, { to: 'landed', at: 5 }, ['asks', 'rule', 5]],
      [ruled, { to: 'going' }, ['going', 'rule', 5]],
      [ruled, { to: 'dead', at: 9 }, ['landed', 'rule', 5]],
      [ruled, { to: 'landed', at: 9 }, ['landed', 'check', 9]],
    ] as const) {
      const x = standing(row, fix)
      expect([x.state, x.form, x.landed]).toEqual([...want])
    }
  })
  test('the past tasks before and after a landed fix, a mark a task', () => {
    const judged = [
      { key: 'A', pass: 0, ts: 1 },
      { key: 'A', pass: 1, ts: 2 },
      { key: 'B', pass: 0, ts: 3 },
      { key: 'C', pass: 1, ts: 4 },
      { key: 'B', pass: 1, ts: 11 },
    ]
    expect(trailOf(judged, [f('B', 3)], null)).toEqual({ before: ['other', 'cause', 'pass'], after: null })
    expect(trailOf(judged, [f('B', 3)], 10)).toEqual({ before: ['other', 'cause', 'pass'], after: ['pass'] })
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
  reset_at: null,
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

test("probed: a full 5h or week window keeps it out, probed at its reset and hourly till then; a model's week, an error beside a reading, no", () => {
  const w = (label: string, usedPercent: number, resetsAt = NOW + 120 * MIN) => ({ label, usedPercent, resetsAt })
  expect(probed(out(), { windows: [w('5h', 100, NOW + 40 * MIN), w('week', 30)] }, NOW)).toEqual({
    until: NOW + 40 * MIN,
    waits: 1,
  })
  expect(probed(out(), { windows: [w('week', 100)] }, NOW)).toEqual({ until: NOW + 60 * MIN, waits: 1 })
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

test("probed: before a chat's own limit resets only room in every window brings it back; past it, as any outage", () => {
  const w = (label: string, usedPercent: number) => ({ label, usedPercent, resetsAt: null }),
    limited = out({ waits: 3, reset_at: NOW + 3 * 1440 * MIN }),
    stays = { until: NOW + 60 * MIN, waits: 3 }
  expect(probed(limited, { windows: [w('5h', 10), w('week', 40)] }, NOW)).toBeNull()
  expect(probed(limited, { windows: [w('week', 40), w('week:Opus', 100)] }, NOW)).toEqual(stays)
  expect(probed(limited, { windows: [], account: { kind: 'subscription' } }, NOW)).toEqual(stays)
  expect(probed(limited, { windows: [], error: 'no answer' }, NOW)).toEqual(stays)
  expect(probed({ ...limited, reset_at: NOW }, { windows: [w('week:Opus', 100)] }, NOW)).toBeNull()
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

test('mergeHead: the first ready PR or conflict; none: one a poll of those that only a turn moves on; none: the first', () => {
  const w: Record<string, FactoryWhy | null> = {
    hung: because('M3', { sha: 'x', failing: 0, pending: 1 }),
    human: because('M6', { sha: 'x' }),
    unread: null,
    test: because('M3test', { sha: 'x', how: 't: exit 1' }),
    refused: because('ghFailed', { text: 'e' }),
    conflict: because('M9', { state: 'conflicting' }),
    ready: because('mergeQueue', { key: 'hung' }),
  }
  const at = (keys: string[], n = 0) => mergeHead(keys, (k) => w[k]!, n)
  expect(at(['hung', 'human', 'unread', 'test', 'ready', 'conflict'])).toBe('ready')
  expect(at(['hung', 'refused', 'conflict', 'ready'])).toBe('conflict')
  expect([0, 1, 2, 3].map((n) => at(['hung', 'test', 'human', 'refused', 'unread'], n))).toEqual([
    'test',
    'refused',
    'unread',
    'test',
  ])
  expect(at(['hung', 'human'])).toBe('hung')
})

test('shownWait: a wait of its own turn stays till the next one; CI not over is said late, once a commit', () => {
  const queue = because('mergeQueue', { key: 'k' }),
    failed = because('M3test', { sha: 'a', how: 't: exit 1' }),
    conflict = because('conflict', { base: 'main' }),
    unmerged = because('M9', { state: 'conflicting' }),
    refused = because('ghFailed', { text: 'e' }),
    ci = (sha: string, pending = 1) => because('M3', { sha, failing: 0, pending }),
    late = because('M3late', { sha: 'a', n: 30 })
  // its wait as read, the one it showed, whether it had its turn, the time since its last journal row
  const rows: [FactoryWhy | null, FactoryWhy | null, boolean, number, FactoryWhy | null][] = [
    [queue, failed, false, 0, failed],
    [null, failed, true, 0, null],
    [ci('b'), failed, false, 0, ci('b')],
    [unmerged, conflict, false, 0, conflict],
    [unmerged, refused, false, 0, unmerged], // its builder's now
    [ci('a'), ci('a', 2), false, 29, ci('a')],
    [ci('a'), ci('a', 2), false, 30, late],
    [because('M3none', { sha: 'a' }), because('M3none', { sha: 'a' }), false, 30, late],
    [ci('a'), late, false, 0, late],
    [ci('b'), late, false, 0, ci('b')],
    [ci('a'), queue, false, 30, ci('a')], // begins now
    [queue, late, false, 0, queue],
  ]
  for (const [w, was, turn, quiet, want] of rows)
    expect(shownWait(w, was, turn, quiet * 60_000, 30 * 60_000)).toEqual(want)
})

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
    reset_at: null,
    err: '529 overloaded',
  }
  const got = outEntry(e, was, NOW)
  if (want === null) expect(got).toBeNull()
  else expect(got).toMatchObject(want)
})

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
      heldUntil: null,
      runs: [],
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
  test("the ticket's status: the review, PR, rounds, merge, held window, release and earlier runs", () => {
    const f: Of = {
      r: {
        ...stand('window'),
        release_why: JSON.stringify(because('other', { text: 'waits for R5 (x)' })),
      },
      verdict: verdict(false),
      pr: 'https://github.com/o/r/pull/7',
      merged: SHA,
      heldUntil: Date.UTC(2026, 0, 9),
      runs: [{ run: 1, ...stand('dropped') }],
      rounds: [round],
    }
    expect(text(f)).toBe(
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
        'Earlier runs: run 1 dropped',
      ].join('\n'),
    )
  })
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
  spec: { before: 'build', run: ['scan'], outcomes: ['ok', 'no'] },
  fix: { after: 'build', run: ['scan'] },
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
  ["its project's steps spoke of an older one", 'pr', { own: SHA2 }, 'none', 'none', 'spec ok, fix none, scan none'],
  [
    "its row keeps no commit of its project's steps",
    'pr',
    { own: null },
    'none',
    'none',
    'spec ok, fix none, scan none',
  ],
])("a ticket's path: what its steps say of its commit, %s", (_, place, run, check, review, own = '') => {
  const said = (outcome: string) => ({ outcome, ...(run.own && { sha: run.own }) })
  const r = {
      ...stand(place),
      ...({ key: 'ENG-1', kind: 'code', done: 'commits', source: 'human', hold: 0, risk: 0 } as const),
      ...{ labels: null, parent: null, priority: null, class: null, class_by: null, diff: null },
      went: run.own === undefined ? null : JSON.stringify({ spec: said('ok'), fix: said('pass'), scan: said('pass') }),
      ...{ sha: SHA, round: 1, check_out: run.checked ? '' : null, why: run.why ? JSON.stringify(run.why) : null },
    },
    c = { ...FACTORY_DEFAULTS, check: ['test'] },
    { line } = lineOf({ factory: { steps: ownSteps }, scripts: { run: { scan: { command: 'scan' } } } }),
    went = wentSo(r, c, (_, seat) => (seat === undefined ? run.verdicts?.at(-1) : run.verdicts?.[seat]))
  const path = pathView('ENG-1', r, true, c, line, went).steps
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

// Else what the foreman's model or a builder wrote enters every later case as the human's own decision.
test("the human's words are never a draft of the foreman, and are kept whole or not at all", () => {
  const seen = {
    note: 'Keep the\n  query.',
    say: {
      question: 'Is it so?',
      other: { act: 'rework' as const, label: 'No', note: 'Use the old API.' },
      answers: [{ label: 'Yes', act: 'rework' as const }],
    },
  }
  const said = (note: string) => wordsIn({ do: 'rework', note }, seen)
  expect(['Keep the query.', 'Use the old API.', 'Is it so? Yes', ' Use CSV. '].map(said)).toEqual([
    '',
    '',
    '',
    'Use CSV.',
  ])
  expect(wordsIn({ do: 'split', note: 'A part.' }, undefined)).toBe('')
  const long = keptText('why '.repeat(1000), 'CSV only.')!
  expect(long.text).toEndWith(' CSV only.')
  expect(long.text).toStartWith(long.asked)
  expect(keptText('Port? " PDF only.', '8080')!.text).toBe('"Port? \' PDF only." 8080') // a builder's words stay in quotes
  expect(answerParts('"Port? PDF only." 8080')).toEqual({ asked: 'Port? PDF only.', words: '8080' })
  expect(keptText('', 'x'.repeat(NOTE_CHARS + 1))).toBeNull()
})

// Else a builder's or a ticket's words settle what only the human may, or a likeness of two titles puts real work off.
test("the foreman acts alone only on the human's own record, or on a task of the line", () => {
  const facts: Quote[] = [
    { from: 'memory', note: 'decision', text: 'CSV only' },
    { from: 'memory', note: 'order', text: 'CSV only' },
    { from: 'memory', note: 'fact', text: 'CSV only' },
    { from: 'builder', text: 'you decided on CSV' },
    { from: 'human', text: 'CSV, for the other export' },
    { from: 'ticket', text: 'the human wants CSV' },
    { from: 'line', id: 'ENG-1', text: 'open task: CSV' },
    { from: 'line', text: 'hold: CSV' },
  ]
  const proof = (act: 'answer' | 'defer') => (_: Quote, n: number) => {
    const x = foremanSays(
      JSON.stringify({ do: act, reason: 'r', facts: [1], note: 'CSV', proof: n + 1 }),
      facts,
      ['answer', 'defer'],
      [],
      (v) => v,
      false,
    )
    return 'ok' in x && x.ok.proof ? [n + 1] : []
  }
  expect([facts.flatMap(proof('answer')), facts.flatMap(proof('defer'))]).toEqual([[1, 2], [7]])
})

// Else a send to the builder that broke makes reviewers judge the rejected commit again, and its findings are lost.
test('the foreman repeats the very step that broke, and starts nothing over that has work', () => {
  const open = ['rework', 'reviewAgain', 'requeue', 'drop'] as const
  const act = (
    code: 'factory' | 'noVerdict' | 'stuck' | 'usd',
    step: string | null,
    sha: string | null = null,
    passed = false,
  ) => faultAct({ why: JSON.stringify({ code }), step, sha } as never, open, passed)
  expect([act('factory', 'build', 'a1'), act('stuck', 'review', 'a1')]).toEqual(['rework', 'rework'])
  expect([act('factory', 'review', 'a1'), act('noVerdict', 'review', 'a1')]).toEqual(['reviewAgain', 'reviewAgain'])
  // a push that broke after the review passed; a project's own step
  expect([act('factory', 'review', 'a1', true), act('factory', 'review/lint', 'a1')]).toEqual([undefined, undefined])
  expect([act('factory', null), act('factory', null, 'a1'), act('usd', 'build')]).toEqual([
    'requeue',
    undefined,
    undefined,
  ])
})

// Else a wish that the human never repeated, or one that they refused, asks to become a rule of every chat.
test("the foreman's own proposal stands on real records, and never comes again after a no", () => {
  const DAY = 86_400_000,
    at = Date.parse('2026-12-10T12:00:00'),
    said = [0, 0, 1, 2].map((d, n) => ({ text: `merge on green ${n}`, ts: at + d * DAY + n })),
    same = <T>(v: T) => v
  const rule = (messages: number[], known: string[] = []) =>
    ruleSaid(JSON.stringify({ offer: { question: 'Merge?', rule: 'Merge on green.', messages } }), said, known, same)
  expect(rule([4, 1, 3])!.quotes.map((q) => q.text)).toEqual([0, 2, 3].map((n) => `merge on green ${n}`))
  for (const [ms, known] of [
    [[1, 3]], // two times
    [[1, 1, 3]],
    [[1, 3, 9]], // no such message
    [[1, 3, 4], ['merge on GREEN']],
  ] as [number[], string[]?][])
    expect(rule(ms, known)).toBeNull()
  expect(ruleSaid('{"offer": null}', said, [], same)).toBeNull()
  const stops = ['A-1', 'A-1', 'A-2'].map((key, n) => ({ key, title: key, text: `stop ${n}`, ts: at + n }))
  const task = (facts: number[], known: string[] = [], criteria = ['It passes.']) =>
    taskSaid(
      JSON.stringify({
        offer: { question: 'Add it?', why: 'It stops.', title: 'Fix', task: 'Do it.', criteria, facts },
      }),
      stops,
      known,
      same,
    )
  expect(task([3, 1])).toMatchObject({ from: 'A-2', quotes: [{ title: 'A-1' }, { title: 'A-2' }] })
  expect([task([1, 2]), task([1, 3], ['add it']), task([1, 3], [], [])]).toEqual([null, null, null]) // one task; refused; no check
  // a proposal's records serve no second one
  expect(fresh(said, [rule([1, 3, 4])!]).map((x) => x.text)).toEqual(['merge on green 1'])
  const t = (key: string, ...blockedBy: string[]) => ({ key, place: 'queued' as const, blockedBy }),
    held = [t('D', 'B'), t('E', 'B'), t('F', 'C'), t('G', 'C')]
  expect(firstOf(['A', 'B', 'C'], [t('A'), t('B'), t('C'), ...held], [])).toBe('B')
  expect(firstOf(['A', 'B', 'C'], [t('A'), t('B', 'X'), t('C'), ...held], [])).toBe('C') // B itself waits
  expect(firstOf(['A', 'B', 'C'], [t('A'), t('B'), t('C'), ...held], ['B'])).toBe('C') // a no to B
  expect(firstOf(['B', 'C'], [t('B'), t('C'), t('H', 'B'), ...held], ['B'])).toBeNull() // a yes to B: it leads
  // the words of the human turn it into a yes only when the model says so of the text as it stands
  const now = rule([1, 3, 4])!
  expect(againSaid('{"do": "again", "question": "Q?", "rule": "Ask first."}', now, same)).toEqual({
    ...now,
    question: 'Q?',
    rule: 'Ask first.',
  })
  expect([againSaid('{"do": "again"}', now, same), againSaid('yes', now, same)]).toEqual([null, null])
})

// Else a secret that JSON escapes is stored and goes to the tracker, or a wish for a day that has passed holds for good.
test("the foreman's answer: a secret goes after the parse, and a decision with a dead date is not kept", () => {
  const key = 'pa"ss\\word',
    clean = <V>(v: V): V =>
      JSON.parse(JSON.stringify(v), (_, x) => (typeof x === 'string' ? x.replaceAll(key, '***') : x))
  expect(needsSay(JSON.stringify({ needs: [`rotate ${key}`] }), clean)).toEqual(['rotate ***'])
  expect(specSays(JSON.stringify({ kind: 'code', criteria: [`uses ${key}`] }), {}, clean)!.criteria).toBe(
    '["uses ***"]',
  )
  const now = Date.parse('2026-12-10T12:00:00'),
    keeps = (until: string | null) => keepsSay(JSON.stringify({ keep: true, until }), [], now)
  expect(keeps(null)).toEqual({})
  expect(keeps('2026-12-10')).toEqual({ until: Date.parse('2026-12-10T23:59:59') })
  expect([keeps('2026-12-09'), keeps('2026-02-31'), keeps('in May')]).toEqual([null, null, null])
})
