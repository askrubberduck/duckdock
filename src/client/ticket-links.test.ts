import { afterEach, expect, test } from 'bun:test'

import { state } from './store.ts'
import { setTicketRepos, ticketRef, ticketSpans } from './ticket-links.ts'

const listed = (...keys: string[]) =>
  state.tickets.set('o', {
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
  })
afterEach(() => (state.tickets.clear(), setTicketRepos({})))
// The keys that link, as written.
const keys = (s: string) => ticketSpans(s).flatMap((x) => (typeof x === 'string' ? [] : [x.raw]))

test('a listed key and one of a listed prefix link; SHA-256, UTF-8 and an unknown prefix do not', () => {
  listed('DD-1')
  expect(ticketRef('DD-1')?.ticket?.key).toBe('DD-1')
  expect(ticketRef('DD-9')).toEqual({ key: 'DD-9' })
  expect(ticketRef('SHA-256')).toBeUndefined()
  expect(keys('#DD-1, DD-9, SHA-256, UTF-8, X-2')).toEqual(['#DD-1', 'DD-9'])
})

test("a mapped Linear team's or Jira project's keys link with no ticket listed", () => {
  expect(ticketRef('ENG-12')).toBeUndefined()
  setTicketRepos({ 'github.com/a/b': { tracker: 'linear', team: 'eng' } })
  expect(ticketRef('ENG-12')).toEqual({ key: 'ENG-12' })
})

test('keys in code, links and URLs stay text; the rest of the text keeps its characters', () => {
  listed('DD-1')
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

test('a long run of hyphened words or of stray backticks scans in linear time', () => {
  listed('DD-1')
  for (const s of [`${'a-'.repeat(10_000)} DD-1`, `${'` x '.repeat(5_000)} DD-1`, `\` ${'y '.repeat(10_000)}DD-1`]) {
    const t = performance.now()
    expect(keys(s)).toEqual(['DD-1'])
    expect(performance.now() - t).toBeLessThan(200)
  }
})
