import { expect, test } from 'bun:test'

import { slashAt, slashMatches } from './slash.tsx'

test('slash popup: prefix matches before substring ones, first of a name wins, closed once a space is typed', () => {
  const c = (name: string, description = '') => ({ name, description })
  const cmds = [c('review'), c('compact', 'ours'), c('pr-comments'), c('compact', "agent's"), c('init')]
  expect(slashMatches(cmds, '/')?.map((x) => x.name)).toEqual(['review', 'compact', 'pr-comments', 'init'])
  expect(slashMatches(cmds, '/Co')).toEqual([c('compact', 'ours'), c('pr-comments')])
  expect(slashMatches(cmds, '/zz')).toEqual([])
  expect(slashMatches(cmds, '/compact ')).toBeNull()
  expect(slashMatches(cmds, 'hi /co')).toBeNull()
})

test('slash word: at the start or after a space, under the cursor; a pick replaces just it', () => {
  expect(slashAt('/rev', 4)).toEqual({ q: 'rev', from: 0, to: 4, whole: true })
  expect(slashAt('/', 1)).toEqual({ q: '', from: 0, to: 1, whole: true })
  expect(slashAt('please run /rev', 15)).toEqual({ q: 'rev', from: 11, to: 15, whole: false })
  expect(slashAt('please run /rev now', 13)).toEqual({ q: 'rev', from: 11, to: 15, whole: false }) // the cursor inside the word
  expect(slashAt('line\n/rev', 9)).toEqual({ q: 'rev', from: 5, to: 9, whole: false })
  expect(slashAt('please run /rev now', 19)).toBeNull() // the cursor on another word
  expect(slashAt('a/b', 3)).toBeNull()
  expect(slashAt('/rev ', 5)).toBeNull() // a space typed: done
  expect(slashAt('/rev now', 4)).toEqual({ q: 'rev', from: 0, to: 4, whole: false }) // more text: not a builtin
  expect(slashAt('', 0)).toBeNull()
  expect(slashAt('сделай /co', 10)).toEqual({ q: 'co', from: 7, to: 10, whole: false })
  expect(slashAt('中文 /co', 6)).toEqual({ q: 'co', from: 3, to: 6, whole: false })
})
