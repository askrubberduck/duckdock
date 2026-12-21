import { expect, test } from 'bun:test'

import { commandItems } from './commands.tsx'

test('New chat: on with an open workspace, or for a chats-layout project picked without one', () => {
  const fake = (o: object) => new Proxy(o, { get: (x: any, k) => (k in x ? x[k] : () => undefined) }) as never
  const off = (m: object) =>
    commandItems({ hostTerms: {}, ...m } as never, fake({ viewsOf: () => [] })).find((c) => c.id === 'newChat')!.off
  const here = { h: { name: 'h', workspaces: [] }, p: { id: 'p1' } }
  expect(off({ here, hereChats: false })).toBe(true)
  expect(off({ here, hereChats: true })).toBe(false)
  expect(
    off({ wsRow: { host: { name: 'h', sessions: [], projects: [] }, ws: { id: 'w', projectId: 'p1', dir: '/w' } } }),
  ).toBe(false)
})
