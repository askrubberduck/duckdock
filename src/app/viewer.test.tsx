import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import type { FileContent } from '../protocol.ts'
import { viewOf, Viewer } from './viewer.tsx'

const text = (path: string, t = 'x'): FileContent => ({ path, size: 1, binary: false, truncated: false, text: t })
const bytes = (path: string): FileContent => ({
  path,
  size: 1,
  binary: true,
  truncated: false,
  text: null,
  data: 'AA==',
})

// Each type's renderer; source shows the text of md and html.
test('viewOf: a renderer per type', () => {
  const cases: [FileContent, boolean, ReturnType<typeof viewOf>][] = [
    [text('a.md'), false, 'md'],
    [text('a.MARKDOWN'), false, 'md'],
    [text('a.md'), true, 'text'],
    [text('a.html'), false, 'html'],
    [text('a.htm'), false, 'html'],
    [text('a.html'), true, 'text'],
    [text('a.ts'), false, 'text'],
    [text('a.svg'), false, 'text'], // read as text: no bytes, no image
    [bytes('a.pdf'), false, 'pdf'],
    [bytes('a.PNG'), false, 'image'],
    [bytes('a.svg'), true, 'image'],
    [bytes('a.webp'), false, 'image'],
  ]
  for (const [f, source, want] of cases) expect([f.path, source, viewOf(f, source)]).toEqual([f.path, source, want])
})

// An agent's html is untrusted: no script, an opaque origin.
test('Viewer: html runs in an empty sandbox', () => {
  const html = renderToStaticMarkup(
    <Viewer
      file={text('r.html', '<script>alert(1)</script>')}
      source={false}
    />,
  )
  expect(html).toMatch(/<iframe[^>]* sandbox=""/)
  expect(html).not.toContain('allow-')
})
