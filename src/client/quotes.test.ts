// A transcript quote is plain markdown: what the composer adds reads back as the same quote.
import { expect, test } from 'bun:test'

import { expandQuotes, freeQuote, quote, quoteSegs, withReply } from './quotes.ts'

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
