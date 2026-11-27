// A transcript quote is plain markdown: what the composer adds reads back as the same quote.
import { expect, test } from 'bun:test'

import { expandQuotes, msgSegs, pasteTag, quoteSegs, quotesOut, withReply } from './quotes.ts'

test('segments read the quotes back', () => {
  expect(quoteSegs(withReply('a\n\nb', 'why?'))).toEqual([{ quote: 'a\n\nb' }, 'why?'])
  expect(quoteSegs(expandQuotes('a [Quote #1] b', [{ n: 1, text: 'q' }]))).toEqual(['a', { quote: 'q' }, 'b'])
  expect(quoteSegs('plain\ntext')).toEqual(['plain\ntext'])
  expect(quoteSegs('>not a quote')).toEqual(['>not a quote'])
  expect(quoteSegs('> one\n> two')).toEqual([{ quote: 'one\ntwo' }])
})

const log = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n')

test('a paste tag goes as a fenced block, its fence longer than the backticks in it', () => {
  const p = { n: 1, text: 'a\n```\nb' }
  expect(quotesOut({ added: [], pasted: [p] }, `see ${pasteTag(p)} why?`)).toBe('see\n````\na\n```\nb\n````\n\nwhy?')
})

test('segments read a big fenced block back as the paste, quotes in it stay its text', () => {
  const p = { n: 1, text: `> not a quote\n${log}` }
  const sent = quotesOut({ added: [{ n: 1, text: 'q' }], pasted: [p] }, `a [Quote #1] b ${pasteTag(p)} c`)
  expect(msgSegs(sent)).toEqual(['a', { quote: 'q' }, 'b', { paste: p.text }, 'c'])
  expect(msgSegs('```\nshort\n```')).toEqual(['```\nshort\n```'])
  expect(msgSegs(`\`\`\`\n${log}`)).toEqual([`\`\`\`\n${log}`]) // unclosed
})
