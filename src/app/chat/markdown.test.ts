import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { scope } from '../../client/scope.ts'
import { loadTickets } from '../../client/store.ts'
import { LinkHost, liveProse, type Live, Markdown, TicketText } from './markdown.tsx'

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))

test("links: only http(s) gets an href (mailto stays text); images never load; a link carries its chat's host", () => {
  const h = html(
    '[ok](https://e.com/x) [mail](mailto:a@b.c) [js](javascript:alert(1)) [js2]( JAVASCRIPT:x) [d](data:text/html,x) [f](file:///etc/passwd) ![pic](https://e.com/p.png)',
  )
  expect([...h.matchAll(/href="([^"]*)"/g)].map((x) => x[1])).toEqual(['https://e.com/x', 'https://e.com/p.png'])
  expect(h).toContain(' js ')
  expect(h).not.toContain('<img')
  // LinkHost: a click opens it through the chat's host
  const hosted = renderToStaticMarkup(
    createElement(LinkHost.Provider, { value: 'server-1' }, createElement(Markdown, { text: '[ok](https://e.com/x)' })),
  )
  expect(hosted).toMatch(/<a href="https:\/\/e\.com\/x"[^>]* data-host="server-1"/)
  expect(hosted).toContain('rel="noreferrer"')
})

test('raw HTML stays text', () => {
  const h = html('hi <img src=x onerror="alert(1)"> <script>alert(2)</script>\n\n<div onclick="x()">block</div>')
  expect(h).not.toContain('<img')
  expect(h).not.toContain('<script')
  expect(h).not.toContain('<div onclick')
  expect(h).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
  expect(h).toContain('&lt;script&gt;')
  expect(h).toContain('<p class="md-raw">&lt;div onclick=&quot;x()&quot;&gt;block&lt;/div&gt;</p>')
  // an entity decodes as text, never as a tag
  expect(html('b &lt;i&gt; x')).toContain('b &lt;i&gt; x')
  expect(html('b &lt;i&gt; x')).not.toContain('<i>')
})

// This thread's CPU time, not the wall clock: under a loaded machine the wall counts the waits for a core.
const cpu = (text: string) => {
  const t = process.threadCpuUsage()
  const h = html(text)
  const { user, system } = process.threadCpuUsage(t)
  return { h, us: user + system }
}
// Against an ordinary text of the longest length: a slow machine is slow at both. The best of three: a pause of the
// collector or of a virtual machine hits one.
const PROSE = 'A paragraph with **bold**, `code` and a [link](https://e.com).\n\n- one\n- two *three*\n\n'
const best = (text: string) => Math.min(...[1, 2, 3].map(() => cpu(text).us))
let base = 0
const ordinary = () => (base ||= best(PROSE.repeat(700)))
function within(times: number, text: string) {
  const limit = ordinary() * times,
    { h, us } = cpu(text)
  if (us >= limit) expect(best(text)).toBeLessThan(limit)
  return h
}

test('pathological input renders in bounded time', () => {
  let seed = 1
  const rand = (n: number) =>
    Array.from({ length: n }, () => 'ab []()!*_`<>\\#-|~\n:&'[(seed = (seed * 16807) % 2147483647) % 22]).join('')
  for (const text of [
    '![a]('.repeat(1000),
    '[a]('.repeat(2000),
    '_a\n'.repeat(3000),
    ('![a]('.repeat(60) + '\n\n').repeat(150),
    rand(200_000),
    rand(60_000),
  ]) {
    const h = within(2, text)
    expect(h.length).toBeGreaterThan(0)
  }
  expect(html('![a]('.repeat(1000))).toContain('![a](![a](')
})

test('deep nesting is capped instead of overflowing the stack', () => {
  const indented = Array.from({ length: 200 }, (_, i) => `${' '.repeat(2 * i)}- x`).join('\n')
  for (const text of [
    '- '.repeat(2000) + 'x',
    '> '.repeat(3000) + 'x',
    '- '.repeat(20000) + 'x',
    '1. > '.repeat(5000) + 'x',
    '>'.repeat(20000) + 'x',
    indented,
  ]) {
    const h = within(8, text)
    expect(h).toContain('x')
    expect((h.match(/<(ul|blockquote)>/g) ?? []).length).toBeLessThanOrEqual(34)
  }
})

test('a listed ticket key links to its ticket, a key of a known prefix too; SHA-256 and a key in code do not', async () => {
  await loadTickets(
    async () => ({
      tickets: [
        {
          key: 'DD-1',
          title: 't',
          url: 'https://t/DD-1',
          tracker: 'jira',
          state: '',
          category: 'started',
          updatedAt: '',
        },
      ],
      fetchedAt: 1,
    }),
    'o',
  )
  try {
    const h = html('see #DD-1, DD-9, SHA-256, UTF-8 and `DD-1`\n\n```\nDD-1\n```')
    const keys = (s: string) => [...s.matchAll(/data-ticket="([^"]*)"/g)].map((x) => x[1])
    expect(keys(h)).toEqual(['DD-1', 'DD-9'])
    expect(h).toMatch(/<a [^>]*href="https:\/\/t\/DD-1" data-ticket="DD-1"/)
    // plain text (a message, a call row, a tab): inline code stays text
    const plain = renderToStaticMarkup(createElement(TicketText, { s: 'DD-1 `DD-1` SHA-256' }))
    expect(keys(plain)).toEqual(['DD-1'])
    expect(plain).toEndWith('</a> `DD-1` SHA-256')
  } finally {
    scope.emit('lists.reset').catch(() => {})
  }
})

// Live text keeps the blocks before its last two and lexes only the rest: at each step of a stream it must render as
// the whole text does, across a list that goes on after a blank line, a fence with blank lines, a setext heading.
test('live text renders as the whole text at every step of its stream', () => {
  const text =
    'Intro **bold**\n\n- one\n- two\n\n- three, loose\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nTitle\n===\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nEnd [x](https://e.com).'
  const k: Live = { head: '', done: [] }
  for (let n = 1; n <= text.length; n += 3) {
    const part = text.slice(0, n)
    expect(renderToStaticMarkup(liveProse(k, part))).toBe(html(part))
  }
  expect(renderToStaticMarkup(liveProse(k, text))).toBe(html(text))
  expect(k.head.length).toBeGreaterThan(0) // it kept blocks, so the test checks the split
  // a reference definition that links a kept block, CRLF, nesting past DEPTH, text past lex's limit
  for (const tail of [
    '\n\n[r]: https://e.com/r',
    '\r\nmore\r\n\r\nlast',
    '\n\n' + '> '.repeat(40) + 'x',
    'y'.repeat(64_000),
  ])
    expect(renderToStaticMarkup(liveProse(k, text + '\n\nSee [it][r].' + tail))).toBe(
      html(text + '\n\nSee [it][r].' + tail),
    )
})
