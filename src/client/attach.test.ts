import { expect, test } from 'bun:test'

import { uploaded } from './attach.ts'
import type { Client } from './types.ts'

test('uploaded reports chunked progress from 0 to total across attachments', async () => {
  const seen: [number, number][] = []
  const call = (async (_host: string, m: string) => {
    expect(m).toBe('blob.write')
    return { token: 'tok-1' }
  }) as unknown as Client['call']
  const big = 'A'.repeat((1 << 20) + 12) // 2 chunks
  await uploaded(
    call,
    'h',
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
