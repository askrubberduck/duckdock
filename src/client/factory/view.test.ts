import { expect, test } from 'bun:test'

import { type AdvisedAct, because, type FactoryItem, type NeedKind, type Result } from '../../protocol.ts'
import { asHelperId, asProjectId } from '../../protocol/ids.ts'
import { createMockClient } from '../mock.ts'
import { foremanOf } from './foreman.ts'
import { factoryItem, type LineItem, lineProject } from './lane-fixture.ts'
import { needsYou, pipsOf, queueIn, shownNeed, standing } from './lane.ts'
import { factoryScreen, failing, questionOf, type ScreenHosts, signoffText } from './screen.ts'

const p1 = asProjectId('p1'),
  p3 = asProjectId('p3')

// The Factory screen's model, the app's and the TUI's (the human, 2026-11-29), over the mock's own factory.list: the
// board's cells, the YOU strip, the queue, the week's FAILED, the empty screen and the broken settings.
test('the factory screen: the queue, the needs count, the cap, empty and broken settings', async () => {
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

  // the queue in hostd's order (queueIn), a queued one it does not start (blocked) after
  const queue = s.toks.filter((x) => x.f.phase === 'QUEUE')
  const q = queueIn(r.items, p1).map((i) => i.key)
  expect(keys(queue).slice(0, q.length)).toEqual(q)
  expect(queue.length).toBeGreaterThan(q.length)
  expect(s.yous.length + s.signoffs.length + s.others.length).toBe(needsYou(r, []))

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
          causes: [],
          offers: [],
          providers: [],
          projects: { [p1]: lineProject({ config: {} }) },
          host: { wip: null },
          ...o,
        } as unknown as Result<'factory.list'>,
      },
      h,
      0,
    )
  const asking = { question: 'which?', ts: 0 },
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
    ['step', 'accept', {}, 'accept code', 'Accept the document “fix it”?', false],
    ['hold', 'hold', { why: because('stopped', {}) }, 'resolve', 'stopped by you', true],
    ['go', 'proposed', {}, 'put on line?', 'Put “fix it” on the line?', false],
    ['watch', 'build', { watch: 'silent 15m' }, 'watch silent 15m', 'silent 15m', false],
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
      s = screen([i]),
      you = s.yous[0]
    expect([
      shownNeed(i)?.kind,
      s.yous.length,
      s.cells.find((c) => c.id === 'you')!.text,
      standing(i, [i]).tone,
      you && [you.f.detail, questionOf(you), failing(you.i)],
    ]).toEqual([kind, 1, 'YOU 1', 'need', [detail, q, fails]])
    // at the gate no step is begun
    if (at !== 'proposed') expect([kind, pipsOf(i).includes('w')]).toEqual([kind, true])
  }
  expect(new Set(rows.map(([k]) => k)).size).toBe(8)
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
  expect([s.yous.length, s.signoffs.map(signoffText)]).toEqual([0, ['Sign off release v1.3.0 at abc1234?']])
  expect(s.cells.filter((c) => c.id === 'you' || c.id === 'wait').map((c) => c.text)).toEqual(['YOU 1', 'WAIT 2'])
})

// Else the card hides that the human's helpers do not agree, or that an opinion is missing.
test('the card says how the helpers’ opinions stand to each other and to the foreman', async () => {
  const mock = createMockClient(),
    { items } = await mock.call('local', 'factory.list', {}),
    i = items.find((x) => x.key === 'ENG-161')!
  const views = (own: AdvisedAct | null, ...acts: (AdvisedAct | null | undefined)[]) =>
    foremanOf({
      ...i,
      waits: i.waits.map((w) =>
        'advice' in w && w.advice
          ? {
              ...w,
              advice: {
                ...w.advice,
                act: own,
                opinions: acts.map((act, n) => ({
                  ...{ helper: asHelperId(crypto.randomUUID()), name: `h${n}` },
                  ...(act !== undefined && { act, text: 'why' }),
                })),
              },
            }
          : w,
      ),
    })?.views
  const said = [
    views('rework', 'rework', 'rework'),
    views('rework', 'toPr', 'rework'),
    views('rework', 'toPr', 'toPr'),
    views('rework', 'rework', null),
    views('amend', 'amend', 'amend'), // each may mean other words
    views(null, 'toPr'),
    views('rework', undefined),
  ]
  expect(said.map((v) => [v?.open, v?.head])).toEqual([
    [false, 'h0 and h1 agree with the foreman.'],
    [true, 'The helpers do not agree with each other'],
    [true, 'h0 and h1 advise something else'],
    [false, 'h0 agrees with the foreman.'],
    [true, 'What the helpers think'],
    [true, 'The foreman picks nothing. h0 advises:'],
    [false, undefined],
  ])
  expect(said.at(-1)!.rows[0]!.text).toContain('No opinion came')
})
