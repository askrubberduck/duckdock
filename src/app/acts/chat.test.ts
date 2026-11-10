import { expect, test } from 'bun:test'

import { chatActs, type ChatDeps } from './chat.ts'

// A message sent while a plan waits is a comment on it: the plan is denied with the text, never approved, and the
// agent keeps planning; images cannot go with it.
test('a send while a plan waits denies it with the text; with images it sends nothing; !shell runs', async () => {
  const calls: [string, unknown][] = []
  const deps = (atts: unknown[], text = 'why sqlite?') =>
    ({
      cur: { key: 'h/s1', host: { name: 'h', connected: true }, session: { id: 's1' } },
      wsRow: { host: { name: 'h' } },
      pending: { id: 'pl1' },
      thePlan: '1. do it',
      text,
      bang: text.startsWith('!'),
      att: { atts },
      sending: { current: false },
      setDraft: () => {},
      call: async (_h: string, m: string, p: unknown) => (calls.push([m, p]), {}),
    }) as unknown as ChatDeps
  chatActs(deps([])).send()
  await Bun.sleep(0)
  expect(calls).toEqual([['session.approve', { session: 's1', id: 'pl1', decision: 'deny', message: 'why sqlite?' }]])
  calls.length = 0
  chatActs(deps([{ mime: 'image/png', data: 'x' }])).send()
  await Bun.sleep(0)
  expect(calls).toEqual([])
  chatActs(deps([], '!ls')).send() // a shell command runs as ever
  await Bun.sleep(0)
  expect(calls).toEqual([['session.shell', { session: 's1', command: 'ls' }]])
})
