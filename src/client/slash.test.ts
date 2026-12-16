import { expect, test } from 'bun:test'

import type { Lab } from './labs.ts'
import { setPrefs } from './scope.ts'
import { slashAt, slashList, slashMatches } from './slash.ts'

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

test("slash menu: duckdock's own only in a chat as the whole text, /btw by canSubchat, a lab's by the lab", () => {
  const c = (name: string) => ({ name, description: '' })
  const agent = [c('review'), c('compact'), c('btw')],
    extra = [c('model'), c('btw'), c('factory'), c('labs')]
  type Own = Parameters<typeof slashList>[2]
  const cases: [string, string, boolean, Own, Lab[], string[]][] = [
    // name, q, whole, own, labs on, want
    ["new chat: the agent's only", '', true, undefined, [], ['review', 'compact', 'btw']],
    ["mid-text: the agent's only", '', false, { btw: true, extra }, [], ['review', 'compact', 'btw']],
    ['chat: ours first, lab off hidden', '', true, { btw: true, extra }, [], ['compact', 'btw', 'model', 'review']],
    ['no aside: no /btw', 'bt', true, { btw: false, extra }, [], []],
    ['lab on', 'fa', true, { btw: true, extra }, ['factory'], ['factory']],
    ['/labs typed whole', 'labs', true, { btw: true, extra }, [], ['labs']],
    ['/labs typed in part', 'lab', true, { btw: true, extra }, [], []],
  ]
  for (const [name, q, whole, own, labs, want] of cases) {
    setPrefs({ labs })
    expect([name, slashList({ q, whole }, agent, own).map((x) => x.name)]).toEqual([name, want])
  }
  setPrefs({ labs: [] })
})
