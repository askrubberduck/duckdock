// A transcript quote is plain markdown: what the composer adds reads back as the same quote.
import { expect, test } from 'bun:test'

import {
  bigPaste,
  expandQuotes,
  finderMatches,
  freePaste,
  freeQuote,
  msgSegs,
  pasteTag,
  quote,
  quoteSegs,
  quotesOut,
  withReply,
} from './quotes.ts'

test('a quote marks each line, a blank one with ">" alone', () => {
  expect(quote('  one\n\ntwo  \n')).toBe('> one\n>\n> two')
})

test('a reply goes first; none or blank leaves the text', () => {
  expect(withReply('a\nb', 'why?')).toBe('> a\n> b\n\nwhy?')
  expect(withReply(undefined, 'x')).toBe('x')
  expect(withReply('  ', 'x')).toBe('x')
})

test('a quote tag expands on lines of its own; a tag with no quote stays text', () => {
  const q = [{ n: 1, text: 'q' }]
  expect(expandQuotes('[Quote #1] ', q)).toBe('> q\n\n')
  expect(expandQuotes('a [Quote #1] b', q)).toBe('a\n> q\n\nb')
  expect(expandQuotes('a\n[Quote #1]\nb', q)).toBe('a\n> q\n\nb')
  expect(expandQuotes('see [Quote #1] why? [Quote #2]', q)).toBe('see\n> q\n\nwhy? [Quote #2]')
  expect(freeQuote(1, 'typed [Quote #1]')).toBe(2)
})

test('segments read the quotes back', () => {
  expect(quoteSegs(withReply('a\n\nb', 'why?'))).toEqual([{ quote: 'a\n\nb' }, 'why?'])
  expect(quoteSegs(expandQuotes('a [Quote #1] b', [{ n: 1, text: 'q' }]))).toEqual(['a', { quote: 'q' }, 'b'])
  expect(quoteSegs('plain\ntext')).toEqual(['plain\ntext'])
  expect(quoteSegs('>not a quote')).toEqual(['>not a quote'])
  expect(quoteSegs('> one\n> two')).toEqual([{ quote: 'one\ntwo' }])
})

const log = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n')

test('a paste is big over 10 lines or 1000 characters', () => {
  expect(bigPaste(log)).toBe(true)
  expect(bigPaste('a\n'.repeat(9) + 'a')).toBe(false)
  expect(bigPaste('x'.repeat(1001))).toBe(true)
  expect(pasteTag({ n: 2, text: log })).toBe('[Pasted text #2 +12 lines]')
  expect(freePaste(1, 'typed [Pasted text #1 +3 lines]')).toBe(2)
})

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

test('a paste is the Finder files only when its text names them all, a line each, or its files are some of them', () => {
  const names = ['first.png', 'second.png']
  expect(finderMatches('ordinary text', [], names)).toBe(false)
  expect(finderMatches('first.png second.png', [], names)).toBe(false)
  expect(finderMatches('old.png', [{ name: 'old.png' }], names)).toBe(false)
  expect(finderMatches('first.png\nsecond.png', [], names)).toBe(true)
  expect(finderMatches('first.png\rsecond.png', [], names)).toBe(true)
  expect(finderMatches('', [{ name: 'first.png' }], names)).toBe(true)
  expect(finderMatches('', [], [])).toBe(false)
})
