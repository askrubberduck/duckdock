import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import { because, type FactoryDecision, type FactoryItem, type NeedKind, placeOf, type Result } from '../protocol.ts'
import { factoryScreen, failing, questionOf, type ScreenHosts, signoffText } from './factory-screen.ts'
import { factoryItem, type LineItem, lineProject } from './lane-fixture.ts'
import { needsYou, pipsOf, queueIn, shownNeed, standing, titleOf } from './lane.ts'
import { createMockClient } from './mock.ts'

const p1 = asProjectId('p1'),
  p3 = asProjectId('p3')

// The Factory screen's model, the app's and the TUI's (the human, 2026-11-29), over the mock's own factory.list: the
// board's cells, the YOU strip, the queue, the week's FAILED, the empty screen and the broken settings.
test('the factory screen: one model for both frontends, case by case', async () => {
  const c = createMockClient()
  const r = await c.call('local', 'factory.list', {}),
    known = c.hosts().find((h) => h.name === 'local')!.projects
  const hosts = (connected: string[]): ScreenHosts => ({
    connected,
    projectsOf: (h) => (h === 'local' ? known : []),
    sessionsOf: () => [],
  })
  const s = factoryScreen({ local: r }, hosts(['local']), Date.now())
  const keys = (xs: { i: { key: string } }[]) => xs.map((x) => x.i.key)

  // the queue in hostd's order (queueIn), a queued one it does not start (blocked) after; the week's FAILED by its phase
  const q = queueIn(r.items, p1).map((i) => i.key)
  expect(keys(s.queue).slice(0, q.length)).toEqual(q)
  expect(s.queue.length).toBeGreaterThan(q.length)
  expect(keys(s.failed)).toEqual(keys(s.toks.filter((x) => x.f.phase === 'FAILED')))
  expect(s.failed.length).toBeGreaterThan(0)
  // the YOU strip: a failure's first; each its question in a line
  const gate = s.yous.find((x) => placeOf(x.i) === 'proposed')!
  expect(questionOf(gate)).toBe(t('factory.q.gate', { title: titleOf(gate.i) }))
  const fails = s.yous.map((x) => failing(x.i)) // a failure's first
  expect(fails.indexOf(false) === -1 || fails.lastIndexOf(true) < fails.indexOf(false)).toBe(true)
  expect(s.counts.needs).toBe(needsYou(r, []))
  expect(s.cells.find((x) => x.id === 'you')!.text).toBe(`YOU ${s.counts.needs}`)

  // WIP: a host's cap once, however many of its projects show
  const two: Result<'factory.list'> = {
    ...r,
    host: { ...r.host, wip: 2 },
    projects: { ...r.projects, [p3]: lineProject({ config: r.projects[p1]!.config! }) },
  }
  const w = factoryScreen({ local: two }, hosts(['local']), Date.now())
  expect(w.projects.length).toBe(2)
  expect(w.cells.find((x) => x.id === 'work')!.text).toMatch(/\/2$/)

  // empty: once every connected host answered and no project is on a line; before, it loads
  const none: Result<'factory.list'> = { ...r, items: [], projects: {} }
  expect(factoryScreen({ local: none }, hosts(['local']), 0).none).toBe(true)
  expect(factoryScreen({ local: none }, hosts(['local', 'server-1']), 0).none).toBe(false)

  // broken settings: a project its host knows, the picked one's alone
  const bad = {
    ...r,
    projects: {
      [p1]: { ...r.projects[p1]!, settingsError: 'bad toml' },
      [asProjectId('p9')]: lineProject({ settingsError: 'bad toml' }),
    },
  }
  const broken = (project?: string) =>
    factoryScreen({ local: bad }, hosts(['local']), 0, { project }).broken.map((b) => b.id)
  expect([broken(), broken('local/p1'), broken('server-1/p2')]).toEqual([[p1], [p1], []])
})

// One wait, one order (the human, 2026-12-19): what an item owes the human is the same on its pips, its line, the board,
// the YOU strip and the counts, for each kind. A release's sign-off is its project's one entry, never a ticket's.
test('each kind of need: the pips, the line, the board, the strip and the count agree', () => {
  const h = { connected: ['a'], projectsOf: () => [], sessionsOf: () => [] } satisfies ScreenHosts
  const screen = (items: FactoryItem[], o: Partial<Result<'factory.list'>> = {}) =>
    factoryScreen(
      {
        a: {
          items,
          log: [],
          events: [],
          decisions: [],
          lessons: [],
          providers: [],
          projects: { [p1]: lineProject({ config: {} }) },
          host: { wip: null },
          ...o,
        } as unknown as Result<'factory.list'>,
      },
      h,
      0,
    )
  const decision = {
    id: 9,
    project: p1,
    key: 'DD-1',
    run: 1,
    ts: 0,
    by: 'product:pm',
    verdict: 'drop',
    pending: true,
    outcome: 'confirm',
  } as FactoryDecision
  const asking = { to: 'human', question: 'which?', ts: 0 },
    failed = { run: 1, round: 1, sha: 'a', pass: false, criteria: [], notes: '', ts: 0 }
  // kind, where, its facts, the board's detail, the strip's question, a failure's entry
  const rows: [NeedKind, Parameters<typeof factoryItem>[2], Partial<LineItem>, string, string, boolean][] = [
    ['question', 'build', { asking }, 'answer', 'which?', false],
    ['question', 'build', { asking, verdict: failed }, 'answer', 'which?', true],
    [
      'dispute',
      'build',
      { dispute: { criterion: 'c2', text: 'fast', why: '', evidence: '', ts: 0 } },
      'keep c2?',
      'c2: fast',
      true,
    ],
    ['approval', 'build', { ask: { id: 'q', questions: [{ text: 'ok?' }] as never, ts: 0 } }, 'answer', 'ok?', false],
    ['ruling', 'build', { decision }, 'confirm', 'pm suggests drop: confirm?', false],
    // the decision is what waits first, not the park (a role's question is not the human's)
    ['ruling', 'hold', { decision }, 'confirm', 'pm suggests drop: confirm?', false],
    ['step', 'accept', {}, 'accept code', 'Accept the document “fix it”?', false],
    ['report', 'accepted', { report: true }, 'seen code', 'a report to see', false],
    ['hold', 'hold', { why: because('stopped', {}) }, 'resolve', 'stopped by you', true],
    ['go', 'proposed', {}, 'put on line?', 'Put “fix it” on the line?', false],
    ['watch', 'build', { watch: 'silent 15m' }, 'watch silent 15m', 'silent 15m', false],
    [
      'watch',
      'build',
      { watch: 'silent 15m', asking: { ...asking, to: 'architect' } },
      'watch silent 15m',
      'silent 15m',
      false,
    ],
    [
      'merge',
      'pr',
      { sha: 'abc', merges: true, mergeWhy: because('M6', { sha: 'abc' }) },
      'merge PR?',
      'Accept the merge at abc: M6: your accept on abc',
      false,
    ],
  ]
  for (const [kind, at, o, detail, q, fails] of rows) {
    const i = factoryItem(p1, 'DD-1', at, 0, o),
      s = screen([i], { decisions: o.decision ? [decision] : [] }),
      you = s.yous[0]
    expect([
      shownNeed(i)?.kind,
      s.counts.needs,
      s.cells.find((c) => c.id === 'you')!.text,
      standing(i, [i]).tone,
      you && [you.f.detail, questionOf(you), failing(you.i)],
    ]).toEqual([kind, 1, 'YOU 1', 'need', [detail, q, fails]])
    // at the gate no step is begun, past the line none is the current one
    if (at !== 'proposed' && at !== 'accepted') expect([kind, pipsOf(i).includes('w')]).toEqual([kind, true])
  }
  expect(new Set(rows.map(([k]) => k)).size).toBe(9 + 1)
  // a kill that the product takes back waits for your confirm on a dropped ticket: an entry too
  const back = screen([factoryItem(p1, 'DD-1', 'dropped', 0, { decision })], { decisions: [decision] })
  expect([back.counts.needs, back.yous.length, back.cells.find((c) => c.id === 'you')!.text]).toEqual([1, 1, 'YOU 1'])

  const rel = ['DD-1', 'DD-2'].map((k) =>
    factoryItem(p1, k, 'window', 0, { releaseWhy: because('R5', { sha: 'abc1234' }) }),
  )
  const s = screen(rel, {
    projects: {
      [p1]: lineProject({
        config: {},
        signoff: 'abc1234',
        releases: { next: 'v1.3.0', sha: 'abc1234', tags: [] },
      }),
    },
  })
  expect([s.yous.length, s.counts.needs, s.signoffs.map(signoffText)]).toEqual([
    0,
    1,
    ['Sign off release v1.3.0 at abc1234?'],
  ])
  expect(s.cells.filter((c) => c.id === 'you' || c.id === 'wait').map((c) => c.text)).toEqual(['YOU 1', 'WAIT 2'])
})
