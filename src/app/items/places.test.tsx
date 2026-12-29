// The New workspace screen's rows (places.tsx): a project's spots by git, a source pick's name on its row, and what a
// row's act does.
import { expect, test } from 'bun:test'

import { project } from '../../client/factory/lane-fixture.ts'
import { FOLDER, taskPlace, type Placed } from '../../client/new-ws.ts'
import { reposIn } from '../../client/task-folder.ts'
import { placeRows } from './places.tsx'

const git = project('p', '/r/dd'),
  plain = project('q', '/r/notes', { git: false }),
  acme = project('t', '/r', { git: false })
const pr: Placed = { spot: 'pr', at: { k: 'create', params: { mode: 'worktree', pr: 7 } }, name: '#7 Fix' }

test.each([
  ['outside git: the folder only', plain, FOLDER, [['folder', '1', true]]],
  [
    'a folder with repositories: a new task first',
    acme,
    taskPlace([git.id]),
    [
      ['task', '1', true],
      ['folder', '2', false],
    ],
  ],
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
  const rows = placeRows(
    { p, repos: reposIn({ projects: [git, plain, acme] }, p), dir: '~/dd', value },
    { pick: (s) => did.push(s) },
  )
  expect(rows.map((r) => [r.id, r.key, !!r.sel, ...(r.id === 'pr' && r.sel ? [r.hint] : [])])).toEqual(
    spots.map((x) => [...x]),
  )
  rows.at(-1)!.act()
  expect(did).toEqual([spots.at(-1)![0]])
})
