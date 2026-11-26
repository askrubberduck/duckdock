import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { state } from '../client/store.ts'
import { LinkHost, Markdown, queueHighlight, TicketRefs, TicketText } from './markdown.tsx'

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }))

test('headings, emphasis, inline code', () => {
  const h = html('# One\n## Two\n###### Six\n\n**b** *i* ~~d~~ `x < y`')
  expect(h).toContain('<h1>One</h1>')
  expect(h).toContain('<h2>Two</h2>')
  expect(h).toContain('<h6>Six</h6>')
  expect(h).toContain('<strong>b</strong> <em>i</em> <del>d</del> <code>x &lt; y</code>')
})

test('lists: bullets, nested, ordered start, tasks', () => {
  const h = html('- a\n  - nested\n- b\n\n3. three\n4. four\n\n- [x] done\n- [ ] todo')
  expect(h).toContain('<ul><li><span>a</span><ul><li><span>nested</span></li></ul></li><li><span>b</span></li></ul>')
  expect(h).toContain('<ol start="3"><li><span>three</span></li>')
  expect(h).toMatch(
    /<li class="task"><input type="checkbox" disabled="" readonly="" checked=""\/><span>done<\/span><\/li>/i,
  )
})

// the block's markup before its code: the corner with the language and copy
const corner = (h: string) => h.slice(h.indexOf('class="md-code"'), h.indexOf('<pre>'))
const reserve = (h: string) => Number(/--corner:\s*(\d+)ch/.exec(corner(h))?.[1] ?? 0)

test('code fence → CodeBlock with lang and copy, plain before highlighting', () => {
  const h = html('```ts\nconst a = 1 < 2;\n```')
  expect(corner(h)).toContain('>ts</span>')
  expect(corner(h)).toContain('aria-label="Copy"')
  expect(h).toContain('<pre><code>const a = 1 &lt; 2;</code></pre>')
})

test('a code block shows its language only when set, and reserves the corner by its length', () => {
  const plain = html('```\nplain\n```'),
    ts = html('```ts\nx\n```'),
    long = html('```typescript\nx\n```')
  expect(corner(plain)).not.toContain('<span')
  expect(corner(plain)).toContain('aria-label="Copy"')
  expect(reserve(plain)).toBe(0)
  expect(reserve(long)).toBeGreaterThan(reserve(ts))
})

test('GFM table with alignment', () => {
  const h = html('| file | n |\n|---|---:|\n| a.ts | 4 |')
  expect(h).toContain(
    '<div class="md-table"><table><thead><tr><th>file</th><th style="text-align:right">n</th></tr></thead>',
  )
  expect(h).toContain('<tbody><tr><td>a.ts</td><td style="text-align:right">4</td></tr></tbody>')
})

test('links: only http(s) gets an href (mailto stays text); images never load', () => {
  const h = html(
    '[ok](https://e.com/x) [mail](mailto:a@b.c) [js](javascript:alert(1)) [js2]( JAVASCRIPT:x) [d](data:text/html,x) [f](file:///etc/passwd) ![pic](https://e.com/p.png)',
  )
  expect(h).toContain('<a href="https://e.com/x" title="https://e.com/x" rel="noreferrer">ok</a>')
  expect(h).toContain('<span title="mailto:a@b.c">mail</span>')
  expect(h).not.toMatch(/href="(javascript|data|file|JAVASCRIPT)/i)
  expect(h).toContain(' js ')
  expect(h).not.toContain('<img')
  expect(h).toContain('<a href="https://e.com/p.png" title="https://e.com/p.png" rel="noreferrer">pic</a>')
})

test('a URL alone in inline code links and stays code; other code, and code in a link, do not', () => {
  expect(
    html('see `https://e.com/x` and `npm i` and `https://e.com x` and [`https://e.com/y`](https://e.com/z)'),
  ).toContain(
    '<p>see <a href="https://e.com/x" title="https://e.com/x" rel="noreferrer"><code>https://e.com/x</code></a> and <code>npm i</code> and <code>https://e.com x</code> and <a href="https://e.com/z" title="https://e.com/z" rel="noreferrer"><code>https://e.com/y</code></a></p>',
  )
})

test("a link carries its chat's host (LinkHost), which a click opens it through", () => {
  const h = renderToStaticMarkup(
    createElement(LinkHost.Provider, { value: 'server-1' }, createElement(Markdown, { text: '[ok](https://e.com/x)' })),
  )
  expect(h).toContain('<a href="https://e.com/x" title="https://e.com/x" rel="noreferrer" data-host="server-1">ok</a>')
})

test('raw HTML stays text', () => {
  const h = html('hi <img src=x onerror="alert(1)"> <script>alert(2)</script>\n\n<div onclick="x()">block</div>')
  expect(h).not.toContain('<img')
  expect(h).not.toContain('<script')
  expect(h).not.toContain('<div onclick')
  expect(h).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
  expect(h).toContain('&lt;script&gt;')
  expect(h).toContain('<p class="md-raw">&lt;div onclick=&quot;x()&quot;&gt;block&lt;/div&gt;</p>')
})

test('partial input: unclosed fence is a code block, unclosed bold stays literal', () => {
  expect(html('before\n\n```py\nprint(1)\n')).toContain('<span>py</span>')
  expect(html('```py\nprint(1)\n')).toContain('<pre><code>print(1)</code></pre>')
  expect(html('**unclosed bold')).toBe('<div class="prose"><p>**unclosed bold</p></div>')
  expect(html('')).toBe('<div class="prose"></div>')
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

test('entities in text decode as text, not in code', () => {
  const h = html(
    'a &amp; b &lt;i&gt; &quot;q&quot; &#39;s&#39; &#x41;&#66;&nbsp;! &bogus; &#0; `&amp;`\n\n```\n&lt;\n```',
  )
  expect(h).toContain('a &amp; b &lt;i&gt; &quot;q&quot; &#x27;s&#x27; AB ! &amp;bogus; � <code>&amp;amp;</code>')
  expect(h).toContain('<pre><code>&amp;lt;</code></pre>')
  expect(h).not.toContain('<i>')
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

test('a listed ticket key links with its status dot, a key of a known prefix too; SHA-256 and a key in code do not', () => {
  state.tickets.set('o', {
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
  })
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
    state.tickets.clear()
  }
})
