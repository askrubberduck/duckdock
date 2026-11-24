import { expect, test } from 'bun:test'

import { breedOf, handleFor, heldHandles, HANDLE_HELD_MS } from './ducks.ts'

test('breedOf: the duck a worktree name carries; handleFor: that breed, an epithet when held, else the first free', () => {
  expect([breedOf('chipper-cinnamon'), breedOf('teal-2'), breedOf('sly-wood-duck'), breedOf('main')]).toEqual([
    'cinnamon',
    'teal',
    'wood-duck',
    undefined,
  ])
  expect(handleFor('calm-teal', new Set())).toBe('teal')
  expect(handleFor('calm-teal', new Set(['teal']))).toBe('brave-teal')
  expect(handleFor('main', new Set(['mallard']))).toBe('teal')
})

test('heldHandles: a live chat holds its handle and aliases; an archived one for a week after', () => {
  const now = 10 * HANDLE_HELD_MS,
    ws = { archivedAt: undefined }
  const held = heldHandles(
    [
      { handle: 'teal', aliases: ['zloy'], workspace: ws },
      { handle: 'smew', archivedAt: now - HANDLE_HELD_MS + 1, workspace: ws },
      { handle: 'eider', archivedAt: now - HANDLE_HELD_MS, workspace: ws },
      { handle: 'scaup', workspace: { archivedAt: now - 2 * HANDLE_HELD_MS } },
    ] as never,
    now,
  )
  expect([...held]).toEqual(['teal', 'zloy', 'smew'])
})
