import { expect, test } from 'bun:test'

import type { FactorySettings } from '../settings-schema.ts'
import {
  canMove,
  hasPr,
  hasWindow,
  holdsTree,
  isAfterMerge,
  isBegun,
  isDead,
  isEnd,
  isJudging,
  isLive,
  isOffLine,
  isStarted,
  LINE,
  type LineFacts,
  lineOf,
  movedOf,
  nextOf,
  notStarted,
  pathOf,
  type Place,
  PLACES,
  placesWhere,
  placeOf,
  reaches,
  standingAt,
  type StepId,
  stepsOf,
  takesWip,
  walkOf,
} from './factory-steps.ts'
import type { When, WhenFacts } from './factory-when.ts'
import { readWhen, whenOf } from './factory-when.ts'

// What hostd counts, polls and refuses by, as the line's positions give it: a step moved or put in shows here.
test('what each place means, from its position on the line', () => {
  const at = (f: (p: Place) => boolean) => placesWhere(f).join(' ')
  expect({
    notStarted: at(notStarted),
    takesWip: at(takesWip),
    isBegun: at(isBegun),
    isJudging: at(isJudging),
    holdsTree: at(holdsTree),
    hasPr: at(hasPr),
    isLive: at(isLive),
    isStarted: at(isStarted),
    isEnd: at(isEnd),
    isOffLine: at(isOffLine),
    isDead: at(isDead),
    hasWindow: at(hasWindow),
    isAfterMerge: at(isAfterMerge),
  }).toEqual({
    notStarted: 'proposed deferred queued',
    takesWip: 'plan build check review',
    isBegun: 'plan build',
    isJudging: 'check review',
    holdsTree: 'check review pr merge',
    hasPr: 'pr merge',
    isLive: 'plan build check review pr merge hold',
    isStarted: 'plan build check review pr merge accept hold',
    isEnd: 'kept escaped closed dropped accepted already applied',
    isOffLine: 'window kept escaped closed dropped accepted already applied',
    isDead: 'escaped closed dropped',
    hasWindow: 'window accepted',
    isAfterMerge: 'window kept escaped',
  })
})

test('each place reads back from its fields, and an ended one moves only by the human or a revert', () => {
  for (const p of PLACES) if (p !== 'hold') expect(placeOf(standingAt(p))).toBe(p)
  expect(placeOf({ ...standingAt('review'), hold: 1 })).toBe('hold')
  expect(PLACES.filter(isEnd).flatMap((a) => PLACES.filter((b) => canMove(a, b)).map((b) => `${a} ${b}`))).toEqual([
    'dropped queued',
    'accepted escaped',
  ])
})

const code: LineFacts = { doc: false, plan: false, reviewers: 1, check: true, merge: true }
test.each<[string, Partial<LineFacts>, string]>([
  ['code, all rules set', {}, 'build check review pr merge window'],
  ['a deep one', { plan: true }, 'plan build check review pr merge window'],
  ['no check, no merge rule', { check: false, merge: false }, 'build review pr window'],
  ['no reviewer', { reviewers: 0 }, 'build check pr merge window'],
  ['no reviewer, no check', { reviewers: 0, check: false }, 'build pr merge window'],
  ['a document', { doc: true }, 'build review accept'],
])('the line of %s', (_, o, want) =>
  expect(
    walkOf({ ...code, ...o })
      .map((s) => s.id)
      .join(' '),
  ).toBe(want),
)

// Where each outcome of the built-in line leads. A merge, a close and a moved head leave the line or judge it again; a way
// back is one of the attempts, or the human's with none left.
test.each<[string, Partial<LineFacts> & { retryLeft?: boolean }, string]>([
  ['plan', {}, 'pass:build split:dropped'],
  ['build', {}, 'pass:check already:check'],
  ['build', { check: false }, 'pass:review already:review'],
  ['build', { check: false, reviewers: 0 }, 'pass:pr already:pr'],
  ['build', { doc: true }, 'pass:review already:review'],
  ['check', {}, 'pass:review fail:build!'],
  ['check', { reviewers: 0, retryLeft: false }, 'pass:pr fail:hold'],
  ['review', {}, 'pass:pr fail:build! diverge:build already:already unchecked:check'],
  ['review', { doc: true, retryLeft: false }, 'pass:accept fail:hold diverge:build already:already unchecked:review'],
  ['pr', {}, 'pass:merge merged:window moved:check closed:closed'],
  ['pr', { merge: false, check: false }, 'pass:window merged:window moved:review closed:closed'],
  ['merge', {}, 'merged:window moved:check conflict:build! behind:build fail:build! off:pr closed:closed'],
  [
    'merge',
    { retryLeft: false },
    'merged:window moved:check conflict:hold behind:build fail:hold off:pr closed:closed',
  ],
  ['window', {}, 'kept:kept escaped:escaped'],
  ['accept', { doc: true }, 'accept:accepted reject:build!'],
])('from %s with %j', (step, o, want) => {
  const s = LINE.find((x) => x.id === step)!,
    f = { ...code, retryLeft: true, ...o }
  expect(
    s.outcomes
      .map((x) => {
        const n = nextOf(LINE, s.id, x, f)
        return `${x}:${n.to}${n.spends ? '!' : ''}`
      })
      .join(' '),
  ).toBe(want)
})

// The machine's refusals: a place that neither a fixed move nor an outcome of the step reaches.
test('no step is skipped: an item reaches a place only by its line', () => {
  const f = { ...code, retryLeft: true },
    to = (from: Place, o: Partial<typeof f> = {}) =>
      PLACES.filter((p) => reaches(LINE, from, p, { ...f, ...o })).join(' ')
  expect(to('build')).toBe('check review window hold dropped')
  expect(to('build', { check: false, reviewers: 0 })).toBe('review pr window hold dropped')
  expect(to('check')).toBe('build review window hold dropped')
  expect(to('review', { retryLeft: false })).toBe('build check pr window hold dropped already')
  // A document comes to its acceptor only from its review.
  expect(to('build', { doc: true })).toBe('review window hold dropped')
  expect(to('review', { doc: true })).toBe('build review window accept hold dropped already')
  expect(to('pr', { merge: false })).toBe('check window closed dropped')
  expect(to('window')).toBe('kept escaped')
})

// d done, N now, x failed, . ahead, over build check review pr merge window.
interface Went {
  verdict: boolean | null
  checkFailed: boolean
}
const none: Went = { verdict: null, checkFailed: false }
test.each<[string, Exclude<Place, 'hold'>, Partial<Went>, string]>([
  ['not started', 'queued', {}, '......'],
  ['at its review', 'review', {}, 'ddN...'],
  ['sent back by its review', 'build', { verdict: false }, 'N.x...'],
  ['sent back by its check', 'build', { checkFailed: true }, 'Nx....'],
  ['in its window', 'window', { verdict: true }, 'dddddN'],
  ['kept', 'kept', { verdict: true }, 'dddddd'],
  ['reverted', 'escaped', { verdict: true }, 'dddddx'],
  ['its PR closed', 'closed', { verdict: true }, 'ddddx.'],
  ['dropped', 'dropped', {}, '......'],
])('the steps of an item %s', (_, p, o, want) => {
  const marks = { done: 'd', now: 'N', failed: 'x', ahead: '.' }
  const steps = stepsOf(standingAt(p), { ...code, ...none, ...o })
  expect(steps.map((s) => marks[s.mark]).join('')).toBe(want)
  for (const s of steps)
    if (s.outcome && !isEnd(p)) expect(LINE.find((x) => x.id === s.id)!.outcomes).toContain(s.outcome)
})

type Steps = NonNullable<FactorySettings['steps']>
const docs = { agent: { agent: 'claude' as const, model: 'haiku' }, instruction: 'Check the docs.' }
const project = (steps: Steps) => ({
  factory: { merge: {}, steps },
  scripts: { run: { scan: { command: 'scan' }, risk: { command: 'risk' } } },
  roles: { designer: { agent: 'claude' as const, brief: 'b' } },
})
const made = (steps: Steps) => lineOf(project(steps))
const scan = { run: ['scan'] }

test.each<[string, Steps, string]>([
  ['no steps of its own', {}, 'plan build check review pr merge window accept'],
  [
    'one after each place: its word is the place and its name',
    {
      a: { after: 'plan', ...scan },
      b: { after: 'build', ...scan },
      c: { after: 'review', ...scan },
      d: { after: 'pr', ...scan },
      e: { after: 'merge', ...scan },
    },
    'plan plan/a build check/b check review review/c pr pr/d merge window/e window accept',
  ],
  [
    'before, and by another own step, in the order of the settings',
    {
      legal: { after: 'risk', ask: 'human' },
      risk: { before: 'review', run: ['risk'] },
      x: { after: 'risk', ...scan },
      y: { before: 'legal', ...scan },
    },
    'plan build check check/risk check/y check/legal check/x review pr merge window accept',
  ],
])('the line of a project with %s', (_, steps, want) =>
  expect(
    made(steps)
      .line?.map((s) => s.id)
      .join(' '),
  ).toBe(want),
)

test.each<[Steps, string]>([
  [{ docs: { after: 'lint', ...scan } }, 'docs.after must be a step of the line'],
  [{ docs: { ...scan } }, 'docs must be a step with one of after and before'],
  [{ docs: { after: 'build' } }, 'docs must be a step with one of run, ask and agent'],
  [{ docs: { after: 'build', ...scan, ...docs } }, 'docs must be a step with one of run, ask and agent'],
  [{ docs: { after: 'build', ...docs, row: 'plan' } }, 'docs.row must be left out: agent names its model'],
  [{ docs: { after: 'build', row: 'none', instruction: 'x' } }, 'docs.row must be a row of the model matrix'],
  [{ docs: { after: 'build', agent: docs.agent } }, 'docs.instruction must be what its agent does'],
  [{ docs: { after: 'build', ...scan, write: true } }, 'docs.write must be left out: a step with run has none'],
  [{ docs: { after: 'build', ...docs, question: 'x' } }, 'docs.question must be left out: a step with agent has none'],
  [
    { docs: { before: 'build', ...docs, write: true } },
    'docs.write must be left out before the build: the builder makes the first commit',
  ],
  // a new commit after the verdict would void it
  [
    { docs: { after: 'review', ...docs, write: true } },
    'docs.write must be left out after the review: a new commit would void its verdict',
  ],
  [
    { docs: { after: 'build', agent: { agent: 'opencode' }, instruction: 'x' } },
    'docs.agent must be an agent that can be held read-only, or the step one with write = true',
  ],
  [{ docs: { after: 'window', ...scan } }, 'docs.after must be a step up to merge'],
  [{ docs: { before: 'plan', ...scan } }, 'docs.before must be a step after plan'],
  [
    { a: { after: 'b', ...scan }, b: { after: 'a', ...scan } },
    'a.after must be a step that does not stand by this one',
  ],
  [{ sec: { after: 'check', run: ['rm -rf /'] } }, 'sec.run must be names of [scripts.run]'],
  [{ sec: { after: 'check', ask: 'role:boss' } }, 'sec.ask must be a role of [roles]'],
  [{ build: { off: true } }, 'build.off must be left out: the line always has build'],
  [{ pr: { off: true } }, 'pr.off must be left out: the line always has pr'],
  [{ check: { run: ['scan'] } }, 'check.run must be left out: check is a built-in step'],
  [{ review: { row: 'none' } }, 'review.row must be a row of the model matrix'],
  [{ accept: { ask: 'role:boss' } }, 'accept.ask must be a role of [roles]'],
  [{ accept: { outcomes: ['ok'] } }, 'accept.outcomes must be left out: accept is a built-in step'],
  // Z1: no merge of work that no one reviewed
  [{ review: { off: true } }, 'review.off must be false: [factory.merge] merges reviewed work alone'],
  [
    { d: { after: 'review', ask: 'human', outcomes: ['ok', 'redo'], on: { redo: 'nowhere' } } },
    'd.on.redo must be a step, "hold" or "end"',
  ],
  [
    { d: { after: 'review', ...scan, on: { low: 'hold' } } },
    "d.on.low must be left out: the step's outcomes are pass, fail",
  ],
  [{ d: { after: 'build', ...scan, on: { fail: 'pr' } } }, 'd.on.fail must be no step past review'],
  [
    { d: { after: 'merge', ...scan, on: { fail: 'window' } }, e: { after: 'd', ...scan, on: { fail: 'd' } } },
    'e.on.fail must be a later step or "hold": the work has landed',
  ],
  [
    { d: { after: 'review', ...scan, outcomes: ['merged'] } },
    'd.outcomes must be without "merged": a word of the line\'s own',
  ],
  [
    { d: { after: 'plan', ...scan, when: { paths: 'src/**' } } },
    'd.when must be without paths and lines before the build',
  ],
  [
    { d: { after: 'check', ...scan, when: { steps: { late: 'pass' } } }, late: { after: 'review', ...scan } },
    "d.when.steps.late must be left out: no earlier step of the project's has this name",
  ],
])('a line that cannot be: %j', (steps, want) => expect(made(steps).error).toBe(`factory.steps.${want}`))

test('a rule reads the outcomes of the steps of the line alone', () => {
  const rule = (steps: Record<string, string>) => {
    const s = project({ risk: { after: 'review', run: ['risk'], outcomes: ['low', 'high'] } })
    return lineOf({ ...s, factory: { ...s.factory, rules: [{ set: {} }, { when: { not: { steps } } }] } }).error
  }
  expect([rule({ risk: 'high' }), rule({ risk: 'mid' }), rule({ scan: 'pass' })]).toEqual([
    undefined,
    'factory.rules[1].when.steps.risk must be one of pass, fail, low, high',
    "factory.rules[1].when.steps.scan must be left out: no step of the project's has this name",
  ])
})

test("a hook names events and scripts of the project's line", () => {
  const hook = (on: string, run = ['risk']) => {
    const s = project({ risk: { after: 'review', run: ['risk'], outcomes: ['low', 'high'] } })
    return lineOf({ ...s, factory: { ...s.factory, hooks: [{ on: [on], run }] } }).error
  }
  for (const ok of ['held', 'ended:escaped', 'step:review', 'step:review:fail', 'step:risk:high'])
    expect([ok, hook(ok)]).toEqual([ok, undefined])
  expect(hook('step:risk:mid')).toBe(
    'factory.hooks[0].on must be step:risk, or it with one of :pass, :fail, :low, :high',
  )
  // the forge's outcomes are events of their own
  for (const no of ['step:merge:merged', 'step:review:pass:x']) expect(hook(no)).toContain('or it with one of')
  for (const no of ['ended:gone', 'step:scan', 'step', 'merge'])
    expect(hook(no)).toEndWith('or step:<step> with a step of the line')
  expect(hook('held', ['nope'])).toBe('factory.hooks[0].run must be names of [scripts.run]')
})

test('who accepts a document is set in one place', () => {
  const s = project({ accept: { ask: 'role:designer' } })
  expect(lineOf(s).line?.at(-1)).toMatchObject({ id: 'accept', ask: 'role:designer' })
  expect(lineOf({ ...s, factory: { ...s.factory, accept: { default: 'human' } } }).error).toBe(
    'factory.steps.accept must be left out while [factory.accept] is set',
  )
})

test("a project's steps on the way: an outcome's goal, a step passed over, the attempts and the forge", () => {
  const { line } = made({
    sec: { after: 'build', ...scan, when: { labels: 'auth' } },
    risk: { before: 'review', run: ['risk'], outcomes: ['low', 'high'] },
    legal: { after: 'risk', ask: 'human', when: { steps: { risk: 'high' } } },
    design: { after: 'review', ask: 'role:designer', outcomes: ['ok', 'redo', 'stop'], on: { stop: 'end' } },
    pre: { after: 'pr', ...scan },
    stage: { after: 'merge', ...scan },
  })
  const f = (about: Partial<WhenFacts> = {}, o: Partial<LineFacts> & { retryLeft?: boolean } = {}) => ({
    ...code,
    retryLeft: true,
    ...o,
    about: { ...facts, ...about },
  })
  const to = (step: StepId, outcome: string, x = f()) => {
    const n = nextOf(line!, step, outcome, x)
    return `${n.to}${n.spends ? '!' : ''}`
  }
  expect([to('build', 'pass'), to('build', 'pass', f({ labels: ['Auth'] }))]).toEqual(['check', 'check/sec'])
  expect([
    to('check/risk', 'high', f({ steps: { risk: 'high' } })),
    to('check/risk', 'low', f({ steps: { risk: 'low' } })),
  ]).toEqual(['check/legal', 'review'])
  // Z5: each way back takes an attempt, the human's with none left
  expect([to('check/risk', 'fail'), to('check/risk', 'fail', f({}, { retryLeft: false }))]).toEqual(['build!', 'hold'])
  expect(['ok', 'redo', 'stop'].map((o) => to('review/design', o))).toEqual(['pr', 'build!', 'dropped'])
  expect([to('pr', 'pass'), to('pr', 'moved'), to('pr', 'merged')]).toEqual(['pr/pre', 'check', 'window/stage'])
  expect([to('pr/pre', 'pass'), to('pr/pre', 'merged'), to('pr/pre', 'moved', f({ labels: ['auth'] }))]).toEqual([
    'merge',
    'window/stage',
    'check/sec',
  ])
  expect([to('window/stage', 'pass'), to('window/stage', 'fail')]).toEqual(['window', 'hold'])
  // with no rule to merge it, nothing of the project's stands between its PR and the human's merge
  expect(walkOf(f({}, { merge: false }), null, line).map((s) => s.id)).not.toContain('pr/pre')
  expect(
    stepsOf({ phase: 'running', step: 'review/design', end: null }, { ...f(), ...none }, line).find(
      (s) => s.mark === 'now',
    ),
  ).toMatchObject({ id: 'review/design', title: 'design', type: 'ask' })
})

test("an agent's commit goes back to the first step that judged the one before, for free", () => {
  const { line } = made({
    lint: { after: 'build', ...scan },
    docs: { before: 'review', ...docs, write: true },
    legal: { after: 'docs', ...docs, write: true },
  })
  const f = { ...code, retryLeft: false, about: facts }
  expect(nextOf(line!, 'check/docs', 'moved', f)).toEqual({ to: 'check/lint', spends: false })
  expect(nextOf(line!, 'check/legal', 'moved', f)).toEqual({ to: 'check/lint', spends: false })
  // a document has no commit to add
  expect(walkOf({ ...f, doc: true }, null, line).map((s) => s.id)).not.toContain('check/docs')
})

test("an agent's commit and its outcome: the earlier of the two goals, the outcome's attempt spent", () => {
  const { line } = made({
    a: { after: 'build', ...scan },
    lint: { after: 'a', ...scan },
    docs: {
      before: 'review',
      ...docs,
      write: true,
      outcomes: ['ok', 'redo', 'again', 'late', 'stop'],
      on: { redo: 'build', again: 'lint', late: 'docs', stop: 'hold' },
    },
  })
  const f = { ...code, retryLeft: true, about: facts }
  const to = (outcome: string, x = f, of = line!) => {
    const m = movedOf(of, 'check/docs', outcome, x)
    return `${m.to}${m.spends ? '!' : ''}${m.back ? ' back' : ''}`
  }
  expect(['ok', 'redo', 'again', 'late', 'stop'].map((o) => to(o))).toEqual([
    'check/a back',
    'build!',
    'check/a! back',
    'check/a! back',
    'hold',
  ])
  expect(to('again', { ...f, retryLeft: false })).toBe('hold')
  // the first judge of the line itself goes on
  const alone = made({ check: { off: true }, docs: { after: 'build', ...docs, write: true } }).line!
  expect(to('pass', f, alone)).toBe('review')
})

test("a step and an outcome named as Object's own keys are words like any other", () => {
  const { line, error } = made({
    constructor: { after: 'build', ...scan, outcomes: ['constructor', 'fail'] },
    late: { after: 'constructor', ...scan, when: { steps: { constructor: 'pass' } } },
  })
  expect(error).toBeUndefined()
  const x = { ...code, retryLeft: true, about: facts }
  expect(nextOf(line!, 'check/constructor', 'constructor', x).to).toBe('check')
  expect(made({ a: { after: 'constructor', ...scan } }).error).toBe('factory.steps.a.after must be a step of the line')
})

const facts: WhenFacts = {
  kind: 'code',
  class: 'standard',
  source: 'tracker:Ready',
  labels: ['api', 'ops'],
  parent: 'ENG-1',
  priority: 'High',
  touches: (g) => g === 'src/auth/**',
  lines: 120,
  steps: { risk: 'high' },
  facts: { score: '82', team: 'core' },
}
test.each<[When | undefined, boolean, Partial<WhenFacts>?]>([
  [undefined, true],
  [{}, true],
  [{ kind: 'code', class: ['deep', 'standard'] }, true],
  [{ kind: 'code', class: 'deep' }, false], // all the keys
  [{ source: 'tracker' }, true],
  [{ labels: ['hotfix', 'API'] }, true], // one of a list
  [{ labels: 'hotfix' }, false],
  [{ priority: 'high', parent: 'eng-1' }, true],
  [{ parent: 'eng-1' }, false, { parent: null }],
  [{ paths: ['docs/**', 'src/auth/**'] }, true],
  [{ lines: { over: 100, under: 200 } }, true],
  [{ lines: { over: 120 } }, false],
  [{ lines: { under: 200 } }, false, { lines: null }], // no commit yet
  [{ steps: { risk: ['high', 'fail'] } }, true],
  [{ steps: { risk: 'high' } }, false, { steps: {} }],
  [{ facts: { score: { over: 50 }, team: 'core' } }, true],
  [{ facts: { team: { over: 50 } } }, false], // not a number
  [{ not: { labels: 'hotfix' } }, true],
  [{ kind: 'code', not: { class: 'standard', labels: 'ops' } }, false],
  [{ not: { class: 'standard', labels: 'hotfix' } }, true], // not all of them hold
  [{ class: 'standard' }, true, { yet: { class: ['deep'] } }], // the line goes by the class it has
  [{ not: { class: 'standard' } }, false, { yet: { class: ['deep'] } }],
])('when %j is %p', (w, want, o = {}) => expect(whenOf(w, { ...facts, ...o })).toBe(want))

const unborn = { lines: null, steps: {}, facts: {} }
test.each<[When, string, Partial<WhenFacts>?]>([
  [{ kind: 'code' }, 'yes'],
  [{ kind: 'doc', labels: 'hotfix', class: 'standard' }, 'no kind labels'],
  [{ kind: 'doc', paths: 'a' }, 'no kind', unborn], // what is known decides first
  [{ kind: 'code', paths: 'a', lines: { over: 1 } }, 'unknown paths lines', unborn],
  [{ paths: 'a' }, 'no paths', { ...unborn, yet: { diff: false } }],
  [{ class: 'deep' }, 'unknown class', { yet: { class: ['deep'] } }], // a raise may come
  [{ class: 'standard' }, 'unknown class', { yet: { class: ['deep'] } }], // or pass it over
  [{ class: ['standard', 'deep'] }, 'yes', { yet: { class: ['deep'] } }],
  [{ not: { class: 'standard' } }, 'unknown not.class', { yet: { class: ['deep'] } }],
  [{ class: 'light' }, 'no class', { yet: { class: ['deep'] } }], // and goes up alone
  [{ steps: { risk: 'low' } }, 'no steps.risk'],
  [{ steps: { risk: 'low' } }, 'unknown steps.risk', { ...unborn, yet: { steps: ['risk'] } }],
  [{ steps: { risk: 'low' } }, 'no steps.risk', { ...unborn, yet: { steps: ['scan'] } }], // it was passed over
  [{ facts: { score: { over: 5 } } }, 'unknown facts.score', { ...unborn, yet: { steps: ['scan'] } }],
  [{ facts: { score: { over: 5 } } }, 'no facts.score', { ...unborn, yet: { steps: [] } }],
  [{ not: { labels: 'ops' } }, 'no not'],
  [{ not: { paths: 'a' } }, 'unknown not.paths', unborn],
  [{ not: { labels: 'hotfix', paths: 'a' } }, 'yes', unborn], // one key that fails is enough
])('when %j says %s', (w, want, o = {}) => {
  const { is, keys = [] } = readWhen(w, { ...facts, ...o })
  expect([is, ...keys].join(' ')).toBe(want)
})

test('the way on a line: what passes each step over, and what is not known yet', () => {
  const { line } = made({
    check: { off: true },
    sec: { after: 'build', ...scan, when: { labels: 'auth' } },
    risk: { before: 'review', run: ['risk'], outcomes: ['low', 'high'] },
    legal: { after: 'risk', ask: 'human', when: { steps: { risk: 'high' } } },
    audit: { after: 'legal', ask: 'human', when: { steps: { sec: 'fail' } } },
    review: { when: { paths: 'src/**' } },
    pre: { after: 'pr', ...scan },
  })
  const way = (f: Partial<LineFacts>, about: Partial<WhenFacts>, at?: StepId) =>
    pathOf(line!, { ...code, ...f, about: { ...facts, ...about } }, at)
      .filter((s) => s.is !== 'yes')
      .map((s) => [s.id, s.is, s.by, ...(s.keys ?? [])].join(' '))
  expect(way({ merge: false }, unborn)).toEqual([
    'plan no class',
    'check/sec no when labels',
    'check no off',
    'check/legal unknown when steps.risk',
    'check/audit no when steps.sec', // sec is passed over: nothing can say it
    'review unknown when paths',
    'pr/pre no merge',
    'merge no rule',
    'accept no work',
  ])
  expect(way({}, { ...unborn, lines: 3, steps: { risk: 'low' } }, 'review')).toEqual([
    'plan no class',
    'check/sec no when labels',
    'check no off',
    'check/legal no when steps.risk',
    'check/audit no when steps.sec',
    'accept no work',
  ])
  // a step that is past was walked, by its word on this commit, or passed over: no diff now leaves neither unknown
  expect(way({}, { ...unborn, labels: ['auth'], steps: { risk: 'high' } }, 'pr')).toEqual([
    'plan no class',
    'check/sec no went',
    'check no off',
    'check/legal no went',
    'check/audit no when steps.sec',
    'review no when paths',
    'accept no work',
  ])
  // a raise to come may bring the first reviewer, and the class that a step waits for; not to a step that is past
  const up = { more: true, reviewers: 0 },
    deep = { lines: 3, yet: { class: ['deep'] } }
  const of = (at?: StepId) =>
    pathOf(
      made({ sec: { after: 'build', ...scan, when: { class: 'deep' } } }).line!,
      { ...code, ...up, about: { ...facts, ...deep } },
      at,
    )
      .filter((s) => ['check/sec', 'review'].includes(s.id))
      .map((s) => [s.is, s.by, ...(s.keys ?? [])].join(' '))
  expect(of('build')).toEqual(['unknown when class', 'unknown class'])
  expect(of('pr')).toEqual(['no when class', 'no class'])
  // it may also pass a step over, but only one after the build: a raise comes with a commit
  const own = { ...scan, when: { class: 'standard' } },
    both = made({ pre: { before: 'build', ...own }, sec: { after: 'build', ...own } })
  const is = pathOf(both.line!, { ...code, about: { ...facts, ...deep } }).filter(
    (s) => s.id.includes('/') && s.by === 'when',
  )
  expect(is).toEqual([{ id: 'check/sec', is: 'unknown', by: 'when', keys: ['class'] }])
})
