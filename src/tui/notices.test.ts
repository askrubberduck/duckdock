import { expect, test } from 'bun:test'

import { notify, live } from '../client/notices.ts'
import { dismissShown, label, shown, take } from './notices.ts'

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
