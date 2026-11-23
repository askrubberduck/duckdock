import { expect, test } from 'bun:test'

import { asWorkspaceId } from '../ids.ts'
import type { Workspace } from '../protocol.ts'
import { restoreHost } from './archive-pick.ts'
import { key, state, type Key } from './store.ts'
import type { HostState } from './types.ts'

test('a restore moves the pins of every workspace the target took, those of a source this client never saw too', async () => {
  const w = { id: asWorkspaceId('w1') } as Workspace
  const host = (name: string, workspaces: Workspace[]): HostState => ({
    name,
    connected: true,
    projects: [],
    workspaces,
    sessions: [],
  })
  state.hosts = [host('lost', []), host('fresh', [])] // lost: down since this client started; fresh: not yet listed again
  const moved: [Key, Key][] = []
  await restoreHost('lost', 'fresh', {
    restore: async () => {},
    workspaces: async (h) => (h === 'fresh' ? [w] : []),
    rekey: (a, b) => moved.push([a, b]),
    removeHost: async () => {},
  })
  expect(moved).toEqual([[key('lost', w.id), key('fresh', w.id)]])
})
