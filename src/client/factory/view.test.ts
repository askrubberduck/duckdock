import { expect, test } from 'bun:test'

import { because, type FactoryItem, type NeedKind, type Result } from '../../protocol.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { createMockClient } from '../mock.ts'
import { fieldFor, fieldOf, type Given, giveTask } from './field.ts'
import { factoryItem, type LineItem, lineProject } from './lane-fixture.ts'
import { needsYou, pipsOf, queueIn, shownNeed, standing } from './lane.ts'
import { factoryPage } from './page.ts'
import { factoryScreen, type ScreenHosts } from './screen.ts'

const p1 = asProjectId('p1')

test('the page: every owed thing is one card, the queue in its order, an empty line only once every host answered', async () => {
  const c = createMockClient()
  const r = await c.call('local', 'factory.list', {}),
    local = c.hosts().find((h) => h.name === 'local')!
  const hosts = (connected: string[]): ScreenHosts => ({
    connected,
    projectsOf: (h) => (h === 'local' ? local.projects : []),
    sessionsOf: (h) => (h === 'local' ? local.sessions : []),
  })
  const s = factoryScreen({ local: r }, hosts(['local'])),
    page = factoryPage(s, Date.now())
  expect(page.needs.length).toBe(needsYou(r, local.sessions))
  // the queue in hostd's order (queueIn), a queued one it does not start (blocked) after
  const q = queueIn(r.items, p1).map((i) => i.key)
  expect(page.queue.map((x) => x.i.key).slice(0, q.length)).toEqual(q)
  // no ticket shows twice
  const shown = [page.needs, page.doing, page.queue, page.off, page.ideas, page.done]
    .flat()
    .flatMap((x) => x.i?.key ?? [])
  expect(shown.length).toBe(new Set(shown).size)

  const none: Result<'factory.list'> = { ...r, items: [], projects: {} }
  expect(factoryScreen({ local: none }, hosts(['local'])).none).toBe(true)
  expect(factoryScreen({ local: none }, hosts(['local', 'server-1'])).none).toBe(false)
})

// One wait, one order (the human, 2026-12-19): what an item owes the human is the same on its pips, its line, the page
// and the counts, for each kind. A release's sign-off is its project's one entry, never a ticket's.
test('each kind of need: its question, its main press, and the same count everywhere', () => {
  const h = { connected: ['a'], projectsOf: () => [], sessionsOf: () => [] } satisfies ScreenHosts
  const pageOf = (items: FactoryItem[], o: Partial<Result<'factory.list'>> = {}) =>
    factoryPage(
      factoryScreen(
        {
          a: {
            ...{ items, log: [], events: [], offers: [], providers: [], did: [] },
            projects: { [p1]: lineProject({ config: {} }) },
            host: { wip: null },
            ...o,
          } as unknown as Result<'factory.list'>,
        },
        h,
      ),
      0,
    )
  const sha = 'a'.repeat(40),
    asking = { question: 'which?', ts: 0 },
    merge = (code: 'M5' | 'M1unmet' | 'M4' | 'M3timeout', args = {}) => ({
      sha,
      merges: true,
      mergeWhy: because(code, { sha, ...args } as never),
    })
  // kind, where, its facts, the question, its presses
  const rows: [NeedKind, Parameters<typeof factoryItem>[2], Partial<LineItem>, string, string[]][] = [
    ['question', 'build', { asking }, 'which?', ['own']],
    ['approval', 'build', { ask: { id: 'q', questions: [{ text: 'ok?' }] as never, ts: 0 } }, 'ok?', ['chat']],
    ['step', 'accept', {}, 'Do you accept this document?', ['accept', 'reject']],
    ['hold', 'hold', { why: because('stopped', {}) }, 'The task stopped. What is next?', ['requeue']],
    ['go', 'proposed', {}, 'Start work on this ticket?', ['go']],
    ['watch', 'build', { watch: 'silent 15m' }, 'The agent looks stuck', ['chat', 'requeue']],
    ['merge', 'merge', merge('M5', { paths: 'x' }), 'Accept this work?', ['sign', 'return']],
    ['merge', 'merge', merge('M1unmet', { what: 'docs' }), 'Accept the work without this?', ['sign', 'return']],
    ['merge', 'merge', merge('M3timeout', { n: 20 }), 'Run the merge test again?', ['retest']],
  ]
  for (const [kind, at, o, q, presses] of rows) {
    const i = factoryItem(p1, 'DD-1', at, 0, o),
      { needs, doing } = pageOf([i])
    const n = needs[0]
    expect([
      shownNeed(i)?.kind,
      needs.length + doing.length,
      standing(i, [i]).tone,
      n?.q,
      n && [...(n.own ? [n.own.id] : []), ...n.acts.map((a) => a.id)],
    ]).toEqual([kind, 1, 'need', q, presses])
    if (at !== 'proposed') expect([kind, pipsOf(i).includes('w')]).toEqual([kind, true]) // at the gate no step is begun
  }
  const rel = ['DD-1', 'DD-2'].map((k) =>
    factoryItem(p1, k, 'window', 0, { releaseWhy: because('R5', { sha: 'abc1234' }) }),
  )
  const { needs, done } = pageOf(rel, {
    projects: {
      [p1]: lineProject({ config: {}, signoff: 'abc1234', releases: { next: 'v1.3.0', sha: 'abc1234', tags: [] } }),
    },
  })
  expect([needs.map((n) => n.acts.map((a) => a.id)), done.length]).toEqual([[['signoff']], 2])
})

test('the field: a key or a link is a ticket, a question is the foreman’s, the rest is a task', () => {
  const rows: [string, ReturnType<typeof fieldOf>][] = [
    ['  ', null],
    [' eng-12 ', { is: 'ticket', key: 'ENG-12' }],
    ['https://x.atlassian.net/browse/ENG-12?a=1', { is: 'ticket', key: 'ENG-12' }],
    ['https://x.atlassian.net/jira/boards/1?selectedIssue=ENG-12', { is: 'ticket', key: 'ENG-12' }],
    ['https://linear.app/team-1/issue/ENG-12/phase-2', { is: 'ticket', key: 'ENG-12' }],
    ['https://github.com/O/r/issues/12', { is: 'ticket', key: 'GH-12', repo: 'github.com/o/r' }],
    ['https://gitlab.com/g/s/p/-/issues/7', { is: 'ticket', key: 'GL-7', repo: 'gitlab.com/g/s/p' }],
    ['https://example.com/a', { is: 'link' }],
    ['Why is ENG-12 late?', { is: 'question' }],
    ['Fix ENG-12 again\nIt broke.', { is: 'task', title: 'Fix ENG-12 again', body: 'It broke.' }],
  ]
  for (const [text, f] of rows) expect(fieldOf(text)).toEqual(f)
  const project = (id: string, keys: string[], config: object | null = {}) =>
    ({ id, config, items: keys.map((key) => ({ key, url: 'u' })) }) as never
  const ps = [project('a', ['ENG-1']), project('b', ['WEB-1']), project('c', ['WEB-9'], null)]
  const ids = (text: string) => fieldFor(fieldOf(text) as Given, ps).map((p) => p.id as string)
  expect([ids('ENG-7'), ids('WEB-1'), ids('OPS-1'), ids('a task')]).toEqual([['a'], ['b'], ['a', 'b'], ['a', 'b']])
  const own = { ...(project('d', []) as object), origin: 'git@github.com:o/r.git' } as never
  expect(fieldFor(fieldOf('https://github.com/o/r/issues/12') as Given, [...ps, own])).toEqual([own])
})

test('a task that the line refused is one ticket, however often the human presses', async () => {
  const p = { host: 'h', id: p1, name: 'a', origin: 'git@github.com:o/r.git', items: [] } as never
  let made = 0,
    down = true
  const call = (async () => {
    if (down) throw new Error('no link')
    return { items: [], skipped: [] }
  }) as never
  const give = () => giveTask(call, { is: 'task', title: 'Trim the log', body: '' }, p, async () => `ENG-${++made}`)
  const said = await Promise.all([give(), give()].map((x) => x.catch((e: Error) => e.message)))
  expect(said.every((x) => x.includes('ENG-1') && x.includes('no link'))).toBe(true)
  down = false
  expect([await give(), made]).toEqual(['ENG-1', 1])
})
