// The New workspace screen's rows (places.tsx): a project's spots by git, a source pick's name on its row, and what a
// row's act does.
import { expect, test } from 'bun:test'

import { project } from '../../client/lane-fixture.ts'
import { FOLDER, type Placed } from '../../client/new-ws.ts'
import { placeRows } from './places.tsx'

const git = project('p', '/r/dd'),
  plain = project('q', '/r/notes', { git: false })
const pr: Placed = { spot: 'pr', at: { k: 'create', params: { mode: 'worktree', pr: 7 } }, name: '#7 Fix' }

test.each([
  ['outside git: the folder only', plain, FOLDER, [['folder', '1', true]]],
  [
    'git: every spot, a new branch first',
    git,
    FOLDER,
    [
      ['new', '1', false],
      ['folder', '2', true],
      ['branch', '3', false],
      ['pr', '4', false],
      ['ticket', '5', false],
    ],
  ],
  [
    "a PR picked: its row selected with the PR's name",
    git,
    pr,
    [
      ['new', '1', false],
      ['folder', '2', false],
      ['branch', '3', false],
      ['pr', '4', true, '#7 Fix'],
      ['ticket', '5', false],
    ],
  ],
] as const)('%s', (_, p, value, spots) => {
  const did: unknown[] = []
  const rows = placeRows({ p, dir: '~/dd', value }, { pick: (s) => did.push(s) })
  expect(rows.map((r) => [r.id, r.key, !!r.sel, ...(r.id === 'pr' && r.sel ? [r.hint] : [])])).toEqual(
    spots.map((x) => [...x]),
  )
  rows.at(-1)!.act()
  expect(did).toEqual([spots.at(-1)![0]])
})
