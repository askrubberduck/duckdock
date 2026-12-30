import { expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import type { FileContent } from '../../protocol.ts'
import { Viewer } from './viewer.tsx'

const text = (path: string, t = 'x'): FileContent => ({ path, size: 1, binary: false, truncated: false, text: t })

// An agent's html is untrusted: no script till the human asks for its page, an opaque origin always.
test('Viewer: html is sandboxed, its page too', () => {
  const html = renderToStaticMarkup(
    <Viewer
      file={text('r.html', '<script>alert(1)</script>')}
      source={false}
    />,
  )
  expect(html).toMatch(/<iframe[^>]* sandbox=""/)
  expect(html).not.toContain('allow-')
  const page = renderToStaticMarkup(
    <Viewer
      file={text('r.html')}
      source={false}
      page={{ url: 'http://127.0.0.1:1/html/t/r.html' }}
    />,
  )
  expect(page).toMatch(/<iframe[^>]* sandbox="allow-scripts"/)
  const whole = renderToStaticMarkup(
    <Viewer
      file={text('r.html')}
      source={false}
      page={{ html: '<script>alert(1)</script>' }}
    />,
  )
  expect(whole).toMatch(/<iframe[^>]* sandbox="allow-scripts"/)
})
