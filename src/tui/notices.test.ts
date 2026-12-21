import { expect, test } from 'bun:test'

import { notify, type Notice, live } from '../client/notices.ts'
import { dismissShown, label, shown, take } from './notices.ts'

const n = (id: number, text: string, level: Notice['level']): Notice => ({ id, text, level, ts: 0, count: 1 })

test('the newest error shows, also over a newer info; with no error the newest info', () => {
  const e1 = n(1, 'first', 'error'),
    e2 = n(2, 'second', 'error'),
    i = n(3, 'archived', 'info'),
    ok = n(4, 'done', 'ok')
  expect([[e1, i, e2, ok], [i, ok], []].map((xs) => shown(xs).n)).toEqual([e2, ok, undefined])
})

test('store notices are logged once each, and esc dismisses every error but leaves infos', () => {
  const log: string[] = []
  notify('✕ first')
  take((s) => log.push(s))
  notify('✕ first') // counts up the same notice
  notify('info')
  take((s) => log.push(s))
  take((s) => log.push(s))
  expect(log).toEqual(['✕ first', 'info'])
  expect(label(shown(live()).n!)).toBe('✕ first ×2')
  expect(dismissShown()).toBe(true)
  expect(dismissShown()).toBe(false)
  expect(shown(live()).n?.text).toBe('info')
})
