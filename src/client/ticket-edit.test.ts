import { expect, test } from 'bun:test'

import { bodyOf, parseFile, splitBody } from './ticket-edit.ts'

const BODY =
  'Intro line.\n\nKind: code\n\nThe rest, *as written*.\n\n```\nKind: fenced\n## Acceptance criteria\n- not one\n```\n\n## Acceptance criteria\n- [ ] first\n- second\n\n## Notes\nkept too'
test("the description splits into its Kind, its criteria and the rest; fenced code is the rest's", () => {
  const s = splitBody(BODY)
  expect(s.kind).toBe('code')
  expect(s.crits).toEqual(['first', 'second'])
  expect(s.rest).toBe(
    'Intro line.\n\nThe rest, *as written*.\n\n```\nKind: fenced\n## Acceptance criteria\n- not one\n```\n\n## Notes\nkept too',
  )
})

test('saving rewrites only the Kind line and the criteria: every other line as it was, unchanged parts leave the body alone', () => {
  const s = splitBody(BODY)
  expect(bodyOf(BODY, s.kind, s.crits, s.rest)).toBe(BODY) // nothing changed: the tracker's text, byte for byte
  // a change: Kind first, the criteria a closing "## Acceptance criteria" list, every other line between as it was
  expect(bodyOf(BODY, 'research', s.crits, s.rest)).toBe(
    `Kind: research\n\n${s.rest}\n\n## Acceptance criteria\n- [ ] first\n- second`,
  )
  expect(bodyOf(BODY, 'code', [...s.crits, ' third ', ''], s.rest)).toBe(
    `Kind: code\n\n${s.rest}\n\n## Acceptance criteria\n- first\n- second\n- third`,
  )
  // hard breaks, blank-line runs, trailing spaces and unchanged criteria's own lines (a continuation) stay
  const odd =
    'Paragraph with hard break.  \nnext\n\n\n\nKind: code\n\n## Acceptance criteria\n- one\n  continued here\n- two\n\n## Notes\nkept  \n'
  expect(splitBody(odd).rest).toBe('Paragraph with hard break.  \nnext\n\n\n\n## Notes\nkept  ')
  expect(bodyOf(odd, 'research', splitBody(odd).crits, splitBody(odd).rest)).toBe(
    'Kind: research\n\nParagraph with hard break.  \nnext\n\n\n\n## Notes\nkept  \n\n## Acceptance criteria\n- one\n  continued here\n- two\n',
  )
  // a bold label heading becomes the closing "## Acceptance criteria"
  const bold = 'Intro\n\n**Acceptance criteria:**\n- a\n\nNotes'
  expect(bodyOf(bold, '', ['b'], splitBody(bold).rest)).toBe('Intro\n\nNotes\n\n## Acceptance criteria\n- b')
  // none there: Kind first, criteria last; emptied: removed with their blank line
  expect(bodyOf('Just text.', 'code', ['a'], 'Just text.')).toBe(
    'Kind: code\n\nJust text.\n\n## Acceptance criteria\n- a',
  )
  expect(bodyOf('Kind: code\n\nText.\n\n## Acceptance criteria\n- a', '', [], 'Text.')).toBe('Text.')
  // the rest edited: written anew, the rest as typed
  expect(bodyOf(BODY, 'research', ['x'], 'New text.  ')).toBe(
    'Kind: research\n\nNew text.  \n\n## Acceptance criteria\n- x',
  )
})

test("the TUI's file: the first line the title, the rest the description; empty cancels; the editor's newline is no change", () => {
  expect(parseFile('  \n\n', 'b')).toBeNull()
  expect(parseFile('T\n\nbody\n', 'body')).toEqual({ title: 'T', body: 'body' })
  expect(parseFile('T2\n\nnew body\n', 'body')).toEqual({ title: 'T2', body: 'new body\n' })
  expect(parseFile('only a title', 'x')).toEqual({ title: 'only a title', body: '' })
})
