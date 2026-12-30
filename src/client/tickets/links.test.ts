import { afterEach, expect, test } from 'bun:test'

import { asProjectId } from '../../protocol/ids.ts'
import { factoryItem } from '../factory/lane-fixture.ts'
import { itemOf } from '../factory/lane.ts'
import { mockTickets } from '../mock/tickets.ts'
import { scope } from '../scope.ts'
import { loadTickets, state } from '../store.ts'
import { setTrackers, ticketRef, ticketSpans } from './links.ts'
import { ticketChoices } from './workspace-ticket.ts'

const listed = (...keys: string[]) =>
  loadTickets(
    async () => ({
      tickets: keys.map((key) => ({
        key,
        title: key,
        url: `https://t/${key}`,
        tracker: 'jira' as const,
        state: '',
        category: 'todo' as const,
        updatedAt: '',
      })),
      fetchedAt: Math.random(),
    }),
    'o',
  )
afterEach(async () => (await scope.emit('lists.reset'), setTrackers({}), (state.hosts = [])))
// The keys that link, as written.
const keys = (s: string) => ticketSpans(s).flatMap((x) => (typeof x === 'string' ? [] : [x.raw]))

test('keys in code, links and URLs stay text; the rest of the text keeps its characters', async () => {
  await listed('DD-1')
  const cases: [string, string[]][] = [
    ['see https://x.io/browse/DD-1 and DD-1', ['DD-1']],
    ['www.x.io/DD-1 and linear.app/acme/DD-1', []],
    ['[DD-1](https://x.io) and [label](DD-1)', []],
    ['a stray ` then DD-1', ['DD-1']],
    ['`DD-1` and ``a `DD-1` b``', []],
    ['`open\n\nDD-1 past a blank line`', ['DD-1']],
    ['```\nDD-1\n```\nDD-1', ['DD-1']],
    ['~~~ts\nDD-1', []],
    ['text\n\n    DD-1 indented\n\tDD-1 tab\n\nDD-1', ['DD-1']],
    ['text\n    DD-1 a lazy continuation, no code', ['DD-1']],
    ['see DD-1    and DD-2', ['DD-1', 'DD-2']], // four spaces mid-line: no indented code
  ]
  for (const [s, want] of cases) {
    expect(keys(s)).toEqual(want)
    expect(
      ticketSpans(s)
        .map((x) => (typeof x === 'string' ? x : x.raw))
        .join(''),
    ).toBe(s)
  }
})

test('a long run of hyphened words or of stray backticks scans in linear time', async () => {
  await listed('DD-1')
  for (const s of [`${'a-'.repeat(10_000)} DD-1`, `${'` x '.repeat(5_000)} DD-1`, `\` ${'y '.repeat(10_000)}DD-1`]) {
    const t = performance.now()
    expect(keys(s)).toEqual(['DD-1'])
    expect(performance.now() - t).toBeLessThan(200)
  }
})

test('suggest only verified keys for the current project, without changing the workspace link', async () => {
  const origin = 'https://github.com/me/duck.git'
  await scope.emit('lists.repos', {
    'github.com/me/duck': { tracker: 'linear', team: 'ENG' },
    'github.com/me/other': { tracker: 'jira', project: 'API' },
  })
  const tickets = mockTickets()
  const cases: [string, boolean, string | undefined][] = [
    ['duckdock/sturdy-musk-2', false, undefined],
    ['api-91', false, undefined],
    ['eng-137', false, 'ENG-137'],
    ['eng-137', true, undefined],
  ]
  for (const [branch, offline, want] of cases) {
    const w = { branch, ticket: null }
    const choices = await ticketChoices(
      w,
      origin,
      () => tickets.list(origin),
      (k) => (offline ? Promise.reject(new Error('offline')) : tickets.view(k)),
    )
    expect(choices.suggested?.key).toBe(want)
    expect(w.ticket).toBeNull()
  }
  await scope.emit('lists.repos', {
    'github.com/me/duck': [
      { tracker: 'linear', team: 'ENG' },
      { tracker: 'jira', project: 'API' },
    ],
  })
  const two = await ticketChoices(
    { branch: 'eng-137', ticket: null },
    origin,
    () => tickets.list(origin),
    (k) => tickets.view(k),
  )
  expect(two.suggested?.key).toBe('ENG-137')
})

test("an issue key links to the ticket of the project the text is in, not another repo's of that number", async () => {
  for (const o of ['https://github.com/me/duck', 'https://github.com/me/goose'])
    await loadTickets(
      async () => ({
        tickets: [
          {
            key: 'GH-12',
            repo: o.slice(8),
            title: o,
            url: `${o}/issues/12`,
            tracker: 'github',
            state: '',
            category: 'todo',
            updatedAt: '',
          },
        ],
        fetchedAt: Math.random(),
      }),
      o,
    )
  const at = (o?: string) => ticketRef('GH-12', o)
  expect(at('https://github.com/me/goose')).toMatchObject({
    id: 'github.com/me/goose#GH-12',
    ticket: { title: 'https://github.com/me/goose' },
  })
  expect(at('https://github.com/me/swan')).toEqual({ key: 'GH-12', id: 'github.com/me/swan#GH-12' })
  expect(at()).toEqual({ key: 'GH-12', id: 'GH-12' }) // no project: no guess
})

test("a key in two trackers links to the one of the text's own repo; a repo with neither guesses only while one has it", async () => {
  const of = (o: string) => `https://github.com/me/${o}`
  const map = (tracker: 'jira' | 'jira-c1') => ({ tracker, project: 'ENG' })
  const list = (o: string, tracker: 'jira' | 'jira-c1') =>
    loadTickets(
      async () => ({
        tickets: [{ key: 'ENG-1', title: o, url: '', tracker, state: '', category: 'todo', updatedAt: '' }],
        fetchedAt: Math.random(),
      }),
      of(o),
    )
  await list('duck', 'jira')
  setTrackers({ repos: { 'github.com/me/duck': map('jira') } })
  expect(ticketRef('ENG-1', of('swan'))).toMatchObject({ id: 'jira#ENG-1', ticket: { title: 'duck' } })
  await list('goose', 'jira-c1')
  setTrackers({ repos: { 'github.com/me/duck': map('jira'), 'github.com/me/goose': map('jira-c1') } })
  expect(['duck', 'goose'].map((o) => ticketRef('ENG-1', of(o))?.ticket?.title)).toEqual(['duck', 'goose'])
  expect(ticketRef('ENG-9', of('goose'))).toEqual({ key: 'ENG-9', id: 'jira-c1#ENG-9' }) // not listed: the map's
  expect(ticketRef('ENG-1', of('swan'))).toEqual({ key: 'ENG-1', id: 'ENG-1' })
  // beside a linked ticket: its tracker, though the repo maps another
  expect(ticketRef('ENG-1', of('duck'), { key: 'ENG-7', tracker: 'jira-c1' })?.ticket?.title).toBe('goose')
  const project = asProjectId('p'),
    lists = [{ h: 'a', r: { items: [factoryItem(project, 'ENG-1', 'queued', 0)], log: [] } }]
  state.hosts = [{ name: 'a', projects: [{ id: project, approvedOrigin: of('goose') }] }] as never
  const projects = [{ on: [{ h: { name: 'a' }, p: { id: project } }] }] as never
  const on = (tracker: 'jira' | 'jira-c1') => itemOf(lists, { key: 'ENG-1', tracker, projects })?.h
  expect([on('jira'), on('jira-c1')]).toEqual([undefined, 'a']) // though a goose workspace links jira's
})
