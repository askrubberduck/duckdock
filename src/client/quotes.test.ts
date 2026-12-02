// A transcript quote is plain markdown: what the composer adds reads back as the same quote.
import { expect, test } from 'bun:test'

import { chipTag, expandChips, msgSegs, quoteSegs, quotesOut, withReply } from './quotes.ts'

test('segments read the quotes back', () => {
  expect(quoteSegs(withReply('a\n\nb', 'why?'))).toEqual([{ kind: 'quote', text: 'a\n\nb' }, 'why?'])
  expect(quoteSegs(expandChips('a [Quote #1] b', [{ kind: 'quote', n: 1, text: 'q' }]))).toEqual([
    'a',
    { kind: 'quote', text: 'q' },
    'b',
  ])
  expect(quoteSegs('plain\ntext')).toEqual(['plain\ntext'])
  expect(quoteSegs('>not a quote')).toEqual(['>not a quote'])
  expect(quoteSegs('> one\n> two')).toEqual([{ kind: 'quote', text: 'one\ntwo' }])
})

const log = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n')

test('a paste tag goes as a fenced block, its fence longer than the backticks in it', () => {
  const p = { kind: 'paste' as const, n: 1, text: 'a\n```\nb' }
  expect(quotesOut({ chips: [p] }, `see ${chipTag(p)} why?`)).toBe('see\n````\na\n```\nb\n````\n\nwhy?')
})

test('segments read a big fenced block back as the paste, quotes in it stay its text', () => {
  const p = { kind: 'paste' as const, n: 1, text: `> not a quote\n${log}` }
  const sent = quotesOut({ chips: [{ kind: 'quote', n: 1, text: 'q' }, p] }, `a [Quote #1] b ${chipTag(p)} c`)
  expect(msgSegs(sent)).toEqual(['a', { kind: 'quote', text: 'q' }, 'b', { kind: 'paste', text: p.text }, 'c'])
  expect(msgSegs('```\nshort\n```')).toEqual(['```\nshort\n```'])
  expect(msgSegs(`\`\`\`\n${log}`)).toEqual([`\`\`\`\n${log}`]) // unclosed
})

test('a comment chip goes out as a path line and a quote, and reads back as the comment', () => {
  const c = {
    kind: 'comment' as const,
    n: 1,
    path: 'src/a.ts',
    range: { start: 5, end: 3, side: 'deletions' as const },
    text: 'why\nthis?',
  }
  const sent = quotesOut({ chips: [c] }, `see ${chipTag(c)} ok`)
  expect(sent).toBe('see\n`src/a.ts:3-5` (old)\n> why\n> this?\n\nok')
  expect(msgSegs(sent)).toEqual([
    'see',
    { kind: 'comment', path: 'src/a.ts', range: { start: 3, end: 5, side: 'deletions' }, text: 'why\nthis?' },
    'ok',
  ])
})

test("a chip's own text that holds another chip's tag goes as typed", () => {
  const a = { kind: 'quote' as const, n: 1, text: 'see [Quote #2]' },
    b = { kind: 'quote' as const, n: 2, text: 'b' }
  expect(quotesOut({ chips: [b, a] }, '[Quote #1] [Quote #2]')).toBe('> see [Quote #2]\n\n> b\n\n')
})

test('a reply chip goes out as the old reply: its quote, then its text, read back as a quote and the text', () => {
  const r = { kind: 'reply' as const, n: 1, quote: 'the line', text: 'why?', at: { seq: 7, from: 0, to: 8 } }
  const sent = quotesOut({ chips: [r] }, `${chipTag(r)} and more`)
  expect(sent).toBe('> the line\n\nwhy?\n\nand more')
  expect(msgSegs(sent)).toEqual([{ kind: 'quote', text: 'the line' }, 'why?\n\nand more'])
})
