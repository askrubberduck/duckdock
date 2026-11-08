import { expect, test } from 'bun:test'

import type { Notice } from '../client/store.ts'
import { shown, sync } from './notices.ts'

const n = (id: number, text: string, level: Notice['level'] = 'info', count = 1): Notice => ({
  id,
  text,
  level,
  ts: id,
  count,
})

test("the newest three of the store's notices are shown; one the store dropped stays in the history", () => {
  let l = sync([], [n(1, 'a'), n(2, 'boom', 'error'), n(3, 'b'), n(4, 'c')])
  expect(shown(l).map((x) => x.id)).toEqual([2, 3, 4])
  l = sync(l, [n(2, 'boom', 'error', 2), n(4, 'c')]) // 1 and 3 expired, 2 repeated
  expect(shown(l).map((x) => [x.id, x.count])).toEqual([
    [2, 2],
    [4, 1],
  ])
  expect(l.map((x) => [x.id, !!x.gone])).toEqual([
    [1, true],
    [2, false],
    [3, true],
    [4, false],
  ])
})

test("serve going away is the banner's, not a toast", () => {
  expect(
    shown(sync([], [{ ...n(1, 'serve is disconnected', 'error'), offline: true }, n(2, 'boom', 'error')])).map(
      (x) => x.id,
    ),
  ).toEqual([2])
})

test("a notice is in the log at once, not only after the store's next frame (a render in between showed no toast)", async () => {
  const { dismiss, notify } = await import('../client/store.ts')
  const { notices } = await import('./notices.ts')
  const id = notify('✕ login failed')
  expect(shown(notices()).map((x) => x.text)).toContain('login failed')
  dismiss(id) // the store is shared with the other test files
})

test('notices with an action of their own (Undo) never count up into one: each keeps its id', async () => {
  const { dismiss, notify } = await import('../client/store.ts')
  const a = notify('Archived w', 'ok', true),
    b = notify('Archived w', 'ok', true)
  expect(a).not.toBe(b)
  const c = notify('plain', 'ok')
  expect(notify('plain', 'ok')).toBe(c)
  ;[a, b, c].forEach(dismiss)
})
