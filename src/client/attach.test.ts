import { expect, test } from 'bun:test'

import { uploaded } from './attach.ts'
import { createMockClient } from './mock.ts'

// A send's attachments go up in blob chunks (1 MiB) before the message: the composer's bar reads done of total,
// from 0, across every attachment.
test('uploaded reports chunked progress from 0 to total across attachments', async () => {
  const seen: [number, number][] = []
  const big = 'A'.repeat((1 << 20) + 12) // 2 chunks
  await uploaded(
    createMockClient().call,
    'local',
    { images: [{ mime: 'image/png', data: big, name: 'a.png', n: 1 }], files: [{ data: 'BBBB', name: 'b.txt', n: 2 }] },
    (done, total) => seen.push([done, total]),
  )
  const total = big.length + 4
  expect(seen).toEqual([
    [0, total],
    [1 << 20, total],
    [big.length, total],
    [total, total],
  ])
})
