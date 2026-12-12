import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { scope } from '../client/scope.ts'
import { loadTickets } from '../client/store.ts'
import { LinkHost, liveProse, type Live, Markdown, queueHighlight, TicketRefs, TicketText } from './markdown.tsx'

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))

test("links: only http(s) gets an href (mailto stays text); images never load; a link carries its chat's host", () => {
  const h = html(
    '[ok](https://e.com/x) [mail](mailto:a@b.c) [js](javascript:alert(1)) [js2]( JAVASCRIPT:x) [d](data:text/html,x) [f](file:///etc/passwd) ![pic](https://e.com/p.png)',
  )
  expect(h).toContain('<a href="https://e.com/x" title="https://e.com/x" rel="noreferrer">ok</a>')
  expect(h).toContain('<span title="mailto:a@b.c">mail</span>')
  expect(h).not.toMatch(/href="(javascript|data|file|JAVASCRIPT)/i)
  expect(h).toContain(' js ')
  expect(h).not.toContain('<img')
  expect(h).toContain('<a href="https://e.com/p.png" title="https://e.com/p.png" rel="noreferrer">pic</a>')
  // LinkHost: a click opens it through the chat's host
  const hosted = renderToStaticMarkup(
    createElement(LinkHost.Provider, { value: 'server-1' }, createElement(Markdown, { text: '[ok](https://e.com/x)' })),
  )
  expect(hosted).toContain(
    '<a href="https://e.com/x" title="https://e.com/x" rel="noreferrer" data-host="server-1">ok</a>',
  )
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
const timed = (text: string) => {
  const t = process.threadCpuUsage()
  const h = html(text)
  const { user, system } = process.threadCpuUsage(t)
  return { h, ms: (user + system) / 1000 }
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
    const { h, ms } = timed(text)
    expect(ms).toBeLessThan(200)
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
    const { h, ms } = timed(text)
    expect(ms).toBeLessThan(1000)
    expect(h).toContain('x')
    expect((h.match(/<(ul|blockquote)>/g) ?? []).length).toBeLessThanOrEqual(34)
  }
})

// A chat opening with many code blocks: their highlights run one per task, not all in one long one.
test('highlights queue one per task, in order, a failed one not stopping the rest', async () => {
  const ran: number[] = []
  for (let i = 0; i < 4; i++)
    queueHighlight(async () => {
      ran.push(i)
      if (i === 1) throw new Error('no such lang')
    })
  expect(ran).toEqual([])
  await new Promise((r) => setTimeout(r, 0))
  expect(ran).toEqual([0])
  for (let i = 0; i < 10 && ran.length < 4; i++) await new Promise((r) => setTimeout(r, 1))
  expect(ran).toEqual([0, 1, 2, 3])
})

test("ticket keys: a known one (#KEY too) becomes the provider's chip; an unknown one, code, and no provider stay text", () => {
  const chip = (k: string) => k === 'DD-1' && createElement('b', null, k)
  const h = renderToStaticMarkup(
    createElement(
      TicketRefs.Provider,
      { value: chip },
      createElement(Markdown, { text: 'see #DD-1, DD-1 and X-2 `DD-1`' }),
    ),
  )
  expect(h).toContain('see <span><b>DD-1</b></span>, <span><b>DD-1</b></span> and X-2 <code>DD-1</code>')
  expect(html('see DD-1')).toContain('see DD-1')
  const link = renderToStaticMarkup(
    createElement(TicketRefs.Provider, { value: chip }, createElement(Markdown, { text: '[DD-1](https://x.dev)' })),
  )
  expect(link).not.toContain('<b>') // no button inside a link
})

test('a listed ticket key links with its status dot, a key of a known prefix too; SHA-256 and a key in code do not', async () => {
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
    expect(h).toContain(
      'see <a class="tk" href="https://t/DD-1" data-ticket="DD-1"><i class="st started"></i>#DD-1</a>',
    )
    expect(h).toContain('<a class="tk" data-ticket="DD-9">DD-9</a>, SHA-256, UTF-8 and <code>DD-1</code>')
    expect(h.match(/class="tk"/g)).toHaveLength(2)
    // plain text (a message, a call row, a tab): inline code stays text
    expect(renderToStaticMarkup(createElement(TicketText, { s: 'DD-1 `DD-1` SHA-256' }))).toBe(
      '<a class="tk" href="https://t/DD-1" data-ticket="DD-1"><i class="st started"></i>DD-1</a> `DD-1` SHA-256',
    )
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

test('a long code block is cut with a show-all button; a short one is whole and has none', () => {
  const block = (n: number) => html('```\n' + Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n```')
  expect(block(40)).toContain('class="output cut"')
  expect(block(40)).toContain('output-all')
  expect(block(5)).toContain('class="output"')
  expect(block(5)).not.toContain('output-all')
})
