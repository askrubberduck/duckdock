import { expect, test } from 'bun:test'

import type { Att } from './composer-domain.ts'
import { composerOf, putComposer, scope, sweepComposers } from './scope.ts'

// A chat's composer slot (the human, 2026-12-07): two writes to one key each see the other's (a second send is refused
// while the first is sending); a slot with nothing left goes; an attachment goes with its tag, a slot with its chat.
test('a composer slot: writes see each other, an empty one goes, attachments end with their draft or chat', () => {
  const file = (n: number): Att => ({ name: `f${n}.txt`, bytes: 1, data: 'eA==', n })
  putComposer('a', (s) => ({ ...s, sending: true }))
  putComposer('a', (s) => (s.sending ? s : { ...s, pending: { text: 'twice', atts: [], baseSeq: 0, progress: null } }))
  expect(composerOf('a')).toEqual({ sending: true })

  putComposer('a', (s) => ({ ...s, sending: undefined }))
  expect('a' in scope.read('composers').by).toBe(false)

  putComposer('b', (s) => ({ ...s, atts: [file(1), file(2)] }))
  putComposer('c', (s) => ({ ...s, atts: [file(1)] }))
  const drafts: Record<string, string> = { b: 'see [File #2]' } // c: its chat removed
  sweepComposers((k) => drafts[k] ?? '')
  expect(composerOf('b').atts?.map((x) => x.n)).toEqual([2])
  expect('c' in scope.read('composers').by).toBe(false)

  drafts.b = ''
  sweepComposers((k) => drafts[k] ?? '')
  expect(scope.read('composers').by).toEqual({})
})
