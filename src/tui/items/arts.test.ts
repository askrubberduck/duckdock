import { expect, test } from 'bun:test'

import { artsItems } from './arts.ts'

// The artifacts popup's rows over each kind of file: md and text show in the main view; pdf, an image and html, whose
// viewers are the app's, say so on the notice line.
test("the artifacts popup: md and text open in the terminal, the app's types say to open them there", () => {
  const shown: string[] = [],
    said: string[] = []
  const paths = ['a.md', 'notes.markdown', 'b.txt', 'c.pdf', 'd.png', 'e.svg', 'f.html']
  const rows = artsItems(
    { arts: paths.map((path, i) => ({ path, kind: i ? 'auto' : 'published', at: i, ...(!i && { title: 'A' }) })) },
    { show: (a) => void shown.push(a.path), note: (x) => void said.push(x) },
  )
  for (const r of rows) r.run!()
  expect(rows.map((r) => [r.left, r.right])).toEqual([['● A', 'a.md'], ...paths.slice(1).map((p) => [`○ ${p}`, p])])
  expect(shown).toEqual(['a.md', 'notes.markdown', 'b.txt'])
  expect(said.map((x) => x.split(' ')[1])).toEqual(['c.pdf', 'd.png', 'e.svg', 'f.html'])
})
