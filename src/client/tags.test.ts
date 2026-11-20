import { expect, test } from 'bun:test'

import type { FileRef, ImageRef } from '../protocol.ts'
import { freeN, kept, segments, tag, tagBefore } from './tags.ts'

test('placeholders: the text decides which images go and in what order; ⌫ takes a live one whole', () => {
  const pic = (n: number) => ({ mime: 'image/png', n })
  const [p1, p2, p3] = [pic(1), pic(2), pic(3)]
  const f4 = { n: 4 }
  expect(tag(f4)).toBe('[File #4]')
  expect(kept(`see ${tag(p3)} and ${tag(f4)} ${tag(p1)} twice ${tag(p1)}`, [p1, p2, p3, f4])).toEqual([p3, f4, p1])
  expect(kept('[Image #1', [p1])).toEqual([])
  expect(freeN(2, `pasted [Image #2] and [File #3]`)).toBe(4)
  expect(freeN(2, '')).toBe(2)
  expect(tagBefore(`hi ${tag(p2)}`, [p1, p2])).toBe(tag(p2).length)
  expect(tagBefore(`hi ${tag(f4)}`, [p1, f4])).toBe(tag(f4).length)
  expect(tagBefore(`hi ${tag(p2)} `, [p1, p2])).toBe(0)
  expect(tagBefore(`hi ${tag(pic(5))}`, [p1, p2])).toBe(0) // typed, no image: plain text
})

test("a sent message's tags are its attachments in order; a repeat is the same one; refs no tag names are the rest", () => {
  const img = (id: string): ImageRef => ({ id, mime: 'image/png', bytes: 1 })
  const doc: FileRef = { id: 'x-a.json', name: 'a.json', bytes: 2 }
  const [a, b, c] = [img('a'), img('b'), img('c')]
  expect(segments('see [Image #3] and [File #1], again [Image #3], then [Image #1]', [a, b, c], [doc])).toEqual({
    segs: ['see ', { image: a }, ' and ', { file: doc }, ', again ', { image: a }, ', then ', { image: b }],
    rest: { images: [c], files: [] },
  })
  expect(segments('[Image #9] typed', [], [])).toEqual({ segs: ['[Image #9] typed'], rest: { images: [], files: [] } })
  // numbered: a typed tag of no attachment stays text
  const f1: FileRef = { ...doc, n: 1 }
  expect(segments('literal [File #99] then [File #1]', [], [f1]).segs).toEqual([
    'literal [File #99] then ',
    { file: f1 },
  ])
})
