import { expect, test } from 'bun:test'

import { expandQuotes } from '../../client/quotes.ts'
import { chatActs, type ChatDeps } from './chat.ts'

// A message sent while a plan waits is a comment on it: the plan is denied with the text, never approved, and the
// agent keeps planning; images cannot go with it.
test('a send while a plan waits denies it with the text; its images follow the deny; !shell runs', async () => {
  const calls: [string, unknown][] = []
  const deps = (atts: unknown[], text = 'why sqlite?') =>
    ({
      cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
      wsRow: { host: { name: 'h' } },
      pending: { id: 'pl1' },
      thePlan: '1. do it',
      text,
      bang: text.startsWith('!'),
      att: { atts, clear() {} },
      quotes: { out: (x: string) => x, clear() {} },
      sending: { current: false },
      setDraft: () => {},
      call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), m === 'blob.write' ? { token: 't' } : {}),
    }) as unknown as ChatDeps
  chatActs(deps([])).send()
  await Bun.sleep(0)
  expect(calls).toEqual([['session.approve', { session: 's1', id: 'pl1', decision: 'deny', message: 'why sqlite?' }]])
  calls.length = 0
  chatActs(deps([{ mime: 'image/png', data: 'AAAA' }])).send()
  while (calls.length < 3) await Bun.sleep(1)
  expect(calls.map(([m]) => m)).toEqual(['blob.write', 'session.approve', 'session.send'])
  calls.length = 0
  chatActs(deps([], '!ls')).send() // a shell command runs as ever
  await Bun.sleep(0)
  expect(calls).toEqual([['session.shell', { session: 's1', command: 'ls' }]])
})

// Quotes from the transcript (sel-pop.tsx) go out as markdown, each chip in place; sent, they clear.
test('a send expands its quotes and clears them once hostd took it', async () => {
  const calls: [string, unknown][] = []
  let cleared = 0
  const deps = {
    cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
    wsRow: { host: { name: 'h' } },
    text: 'see [Quote #1] why?',
    att: { atts: [], clear() {} },
    quotes: {
      out: (x: string) => expandQuotes(x, [{ n: 1, text: 'a chip' }]),
      clear: () => cleared++,
    },
    sending: { current: false },
    setDraft: () => {},
    call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), {}),
  } as unknown as ChatDeps
  chatActs(deps).send()
  await Bun.sleep(0)
  expect(calls).toEqual([['session.send', { session: 's1', text: 'see\n> a chip\n\nwhy?' }]])
  expect(cleared).toBe(1)
})

// A reply typed in the selection's popup goes at once, the quote first; the composer's draft is not touched.
test('replyQuote sends the quote and its answer and leaves the draft', async () => {
  const calls: [string, unknown][] = []
  let drafts = 0
  const deps = {
    cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
    text: 'a draft',
    sending: { current: false },
    setDraft: () => drafts++,
    call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), {}),
  } as unknown as ChatDeps
  expect(await chatActs(deps).replyQuote('the line', '  ')).toBe(false)
  expect(await chatActs(deps).replyQuote('the line', 'why?')).toBe(true)
  expect(calls).toEqual([['session.send', { session: 's1', text: '> the line\n\nwhy?' }]])
  expect(drafts).toBe(0)
})
