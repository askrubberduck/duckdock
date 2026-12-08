// The New workspace screen's rows (places.tsx): a project's spots by git, a source pick's name on its row, the live
// workspaces but the folder one, and what a row's act does.
import { expect, test } from 'bun:test'

import { project, workspace } from '../../client/lane-fixture.ts'
import { FOLDER, type Placed } from '../../client/new-ws.ts'
import { placeRows } from './places.tsx'

const git = project('p', '/r/dd'),
  plain = project('q', '/r/notes', { git: false })
const tree = workspace('quiet-teal', git, { branch: 'dd/x' }),
  folder = workspace('dd', git, { mode: 'folder' })
const pr: Placed = { spot: 'pr', at: { k: 'create', params: { mode: 'worktree', pr: 7 } }, name: '#7 Fix' }

test.each([
  ['outside git: the folder only', plain, FOLDER, [], [['folder', 'f', true]], []],
  [
    'git: every spot, the folder workspace not among the workspaces',
    git,
    FOLDER,
    [tree, folder],
    [
      ['folder', 'f', true],
      ['new', 'n', false],
      ['branch', 'b', false],
      ['pr', 'p', false],
      ['ticket', 't', false],
    ],
    ['quiet-teal'],
  ],
  [
    "a PR picked: its row selected with the PR's name",
    git,
    pr,
    [],
    [
      ['folder', 'f', false],
      ['new', 'n', false],
      ['branch', 'b', false],
      ['pr', 'p', true, '#7 Fix'],
      ['ticket', 't', false],
    ],
    [],
  ],
] as const)('%s', (_, p, value, wss, spots, wsIds) => {
  const did: unknown[] = []
  const rows = placeRows(
    { p, dir: '~/dd', wss: [...wss], value, chats: () => 1 },
    { pick: (s) => did.push(['pick', s]), open: (w) => did.push(['open', w.id]) },
  )
  expect(rows.spots.map((r) => [r.id, r.key, !!r.sel, ...(r.id !== 'folder' && r.hint ? [r.hint] : [])])).toEqual(
    spots.map((x) => [...x]),
  )
  expect(rows.wss.map((r) => r.id)).toEqual([...wsIds])
  rows.spots.at(-1)!.act()
  rows.wss[0]?.act()
  expect(did).toEqual([['pick', spots.at(-1)![0]], ...wsIds.map((id) => ['open', id])])
})
