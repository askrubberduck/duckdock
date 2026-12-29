import { expect, test } from 'bun:test'

import { hostState, project, session, workspace } from '../factory/lane-fixture.ts'
import { type Movers, moveRow, movingOf } from './move-project.ts'

const p = project('p1', '/home/me/notes', { git: false, layout: 'chats' })
const other = project('p2', '/home/me/other')
const folder = workspace('folder', p, { mode: 'folder' }),
  busy = workspace('busy', p),
  split = workspace('split', p),
  tree = workspace('tree', p)
const chat = session('chat', folder),
  sub = session('sub', folder, { parent: chat.id }),
  gone = session('gone', folder, { archivedAt: 1 })
const h = hostState(
  'a',
  [p, other],
  [folder, busy, split, tree, workspace('old', p, { archivedAt: 1 }), workspace('else', other)],
  [chat, sub, gone, session('in-tree', tree)],
)

test('a project moves its live workspaces, then its folder chats; a refused one is named and the rest go on', async () => {
  const went: string[] = []
  const by: Movers = {
    moveWorkspace: async (_, __, o) => {
      if (o.workspace === busy.id) throw new Error('workspace busy')
      return o.workspace === split.id
        ? { diverged: 'split' }
        : { workspace: tree, missingSecrets: ['KEY'], envDropped: [] }
    },
    moveChat: async () => ({ session: chat, missingSecrets: ['KEY'], envDropped: ['LANG'] }),
  }
  const r = await moveRow(
    by,
    h,
    { k: 'project', p },
    'b',
    p.id,
    (from) => void went.push(from.id),
    () => {},
  )
  if (!('left' in r)) throw new Error('no project result')
  expect(went).toEqual(['tree', 'chat']) // the subchat goes with its parent, the worktree's chat with its workspace
  expect(r.left).toEqual(['workspace busy', expect.stringContaining('split')])
  expect([r.missingSecrets, r.envDropped]).toEqual([['KEY'], ['LANG']])
})

test('what a row moves: a worktree chat its workspace, a folder chat itself, a subchat nothing', () => {
  expect(movingOf({ p, w: tree, s: session('in-tree', tree) })).toEqual({ k: 'ws', w: tree })
  expect(movingOf({ p, w: folder, s: chat })).toEqual({ k: 'chat', s: chat })
  expect(movingOf({ p, w: folder, s: sub })).toBeNull()
  expect(movingOf({ p, w: folder })).toBeNull()
  expect([movingOf({ p }), movingOf({ p: other })]).toEqual([{ k: 'project', p }, null])
})
