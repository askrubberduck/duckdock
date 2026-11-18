import { expect, test } from 'bun:test'

import { setPrefs } from '../prefs.ts'
import { commandItems } from './commands.tsx'

// The Dock command with the right column hidden shows it the one way main.tsx has (unfoldSide: a tablet's drawer opened).
test('the Dock command shows a hidden right column through unfoldSide', () => {
  let shown = 0
  const fake = (o: object) => new Proxy(o, { get: (x: any, k) => (k in x ? x[k] : () => undefined) }) as never
  const cmds = commandItems(
    { rightOpen: false, wsRow: { host: { name: 'h' }, ws: { id: 'w', projectId: 'p', dir: '/w' } } } as never,
    fake({ unfoldSide: () => shown++, viewsOf: () => [] }),
  )
  cmds.find((c) => c.id === 'dock')!.run()
  expect(shown).toBe(1)
  setPrefs({ sideOpen: true, dockMin: false })
})

test("the Board command opens the open project's board; off without one", () => {
  const opened: unknown[] = []
  const fake = (o: object) => new Proxy(o, { get: (x: any, k) => (k in x ? x[k] : () => undefined) }) as never
  const board = (here: unknown) =>
    commandItems({ here } as never, fake({ setOverlay: (o: unknown) => opened.push(o), viewsOf: () => [] })).find(
      (c) => c.id === 'board',
    )!
  expect(board(undefined).off).toBe(true)
  board({ h: { name: 'h', workspaces: [] }, p: { id: 'p1' } }).run()
  expect(opened).toEqual([{ k: 'board', host: 'h', project: 'p1' }])
})

test('New chat: on with an open workspace, or for a chats-layout project picked without one', () => {
  const fake = (o: object) => new Proxy(o, { get: (x: any, k) => (k in x ? x[k] : () => undefined) }) as never
  const off = (m: object) => commandItems(m as never, fake({ viewsOf: () => [] })).find((c) => c.id === 'newChat')!.off
  const here = { h: { name: 'h', workspaces: [] }, p: { id: 'p1' } }
  expect(off({ here, hereChats: false })).toBe(true)
  expect(off({ here, hereChats: true })).toBe(false)
  expect(off({ wsRow: { host: { name: 'h' }, ws: { id: 'w', projectId: 'p1', dir: '/w' } } })).toBe(false)
})
