import { expect, test } from 'bun:test'

import { handleFor, heldHandles, HANDLE_HELD_MS } from './ducks.ts'

// One rule for hostd and the mock: a chat's handle is its worktree's breed, an epithet when that one is held, else the
// first free breed. A live chat holds its handle and aliases; an archived one, or one of an archived workspace, for a
// week after.
test('handleFor and heldHandles: the breed, an epithet when held, else the first free; held a week after archive', () => {
  expect([
    handleFor('calm-teal', new Set()),
    handleFor('calm-teal', new Set(['teal'])),
    handleFor('main', new Set(['mallard'])),
  ]).toEqual(['teal', 'brave-teal', 'teal'])
  const now = 10 * HANDLE_HELD_MS,
    ws = { archivedAt: undefined }
  const held = heldHandles(
    [
      { handle: 'teal', aliases: ['zloy'], workspace: ws },
      { handle: 'smew', archivedAt: now - HANDLE_HELD_MS + 1, workspace: ws },
      { handle: 'eider', archivedAt: now - HANDLE_HELD_MS, workspace: ws },
      { handle: 'scaup', workspace: { archivedAt: now - 2 * HANDLE_HELD_MS } },
    ],
    now,
  )
  expect([...held]).toEqual(['teal', 'zloy', 'smew'])
})
