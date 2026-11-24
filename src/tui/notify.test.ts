import { expect, test } from 'bun:test'

import { notifySeq } from './notify.ts'

test('notifySeq: OSC 9 in a known terminal, OSC 777 in foot, the bell elsewhere or by choice, nothing when off', () => {
  const ghostty = { TERM_PROGRAM: 'ghostty' }
  expect(notifySeq('a: waits', 'notify', ghostty)).toBe('\x1b]9;a: waits\x07')
  expect(notifySeq('a;b', 'notify', { TERM: 'foot' })).toBe('\x1b]777;notify;duckdock;a；b\x1b\\')
  expect(notifySeq('a', 'notify', { TERM_PROGRAM: 'Apple_Terminal' })).toBe('\x07')
  expect(notifySeq('a', 'bell', ghostty)).toBe('\x07')
  expect(notifySeq('a', 'off', ghostty)).toBe('')
  expect(notifySeq('a\x1b]0;x\x07b', 'notify', ghostty)).toBe('\x1b]9;a ]0;x b\x07') // no escape out of the body
})

test('notifySeq: inside tmux wrapped for passthrough, its escapes doubled; the terminal found by vars tmux keeps', () => {
  expect(notifySeq('a', 'notify', { TMUX: '/tmp/t', TERM_PROGRAM: 'tmux', LC_TERMINAL: 'iTerm2' })).toBe(
    '\x1bPtmux;\x1b\x1b]9;a\x07\x1b\\',
  )
})

test('notifySeq: the body cut to 255 bytes on a character boundary', () => {
  const s = notifySeq('я'.repeat(300), 'notify', { TERM_PROGRAM: 'ghostty' })
  const body = s.slice(4, -1)
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(255)
  expect(body.endsWith('я…')).toBe(true)
})
