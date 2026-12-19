import { expect, test } from 'bun:test'

import { commandItems } from './commands.tsx'

test("the Board command opens the open project's board; off without one", () => {
  const opened: unknown[] = []
  const fake = (o: object) => new Proxy(o, { get: (x: any, k) => (k in x ? x[k] : () => undefined) }) as never
  const board = (here: unknown) =>
    commandItems(
      { here, hostTerms: {} } as never,
      fake({ setOverlay: (o: unknown) => opened.push(o), viewsOf: () => [] }),
    ).find((c) => c.id === 'board')!
  expect(board(undefined).off).toBe(true)
  board({ h: { name: 'h', workspaces: [] }, p: { id: 'p1' } }).run()
  expect(opened).toEqual([{ k: 'board', host: 'h', project: 'p1' }])
})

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
