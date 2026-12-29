import { expect, test } from 'bun:test'

import type { Screen } from '../overlay.ts'
import { commandItems } from './commands.tsx'

test('New chat: on with an open workspace, or for a chats-layout project picked without one', () => {
  const fake = (o: object) => new Proxy(o, { get: (x: any, k) => (k in x ? x[k] : () => undefined) }) as never
  const off = (m: object) =>
    commandItems({ hostTerms: {}, botHosts: [], foreman: false, ...m } as never, fake({})).find(
      (c) => c.id === 'newChat',
    )!.off
  const here = { h: { name: 'h', workspaces: [] }, p: { id: 'p1' } }
  expect(off({ here, hereChats: false })).toBe(true)
  expect(off({ here, hereChats: true })).toBe(false)
  expect(
    off({ wsRow: { host: { name: 'h', sessions: [], projects: [] }, ws: { id: 'w', projectId: 'p1', dir: '/w' } } }),
  ).toBe(false)
  // picked over a page, it closes the page that would hide the new chat; Settings stays
  let leaves = (_: Screen) => false
  const acts = fake({ leaveScreen: (when: typeof leaves) => void (leaves = when) })
  commandItems({ hostTerms: {}, botHosts: [], foreman: false } as never, acts)
    .find((c) => c.id === 'newChat')!
    .run()
  expect([leaves({ k: 'work' }), leaves({ k: 'settings', tab: 'general' })]).toEqual([true, false])
})
