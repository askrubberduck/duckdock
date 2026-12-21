import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import type { FileContent } from '../protocol.ts'
import { Viewer } from './viewer.tsx'

const text = (path: string, t = 'x'): FileContent => ({ path, size: 1, binary: false, truncated: false, text: t })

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
