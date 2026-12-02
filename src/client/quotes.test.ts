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
