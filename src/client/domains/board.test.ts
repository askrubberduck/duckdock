import { afterEach, expect, test } from 'bun:test'

import { followBoard, pageKey, readBoard, sayOnBoard } from '../board/board.ts'
import { createMockClient } from '../mock.ts'
import { scope } from '../scope.ts'
import { resetStore } from '../store.ts'
import type { Client } from '../types.ts'

afterEach(resetStore)

// A project's board in the board domain over the mock (the human, 2026-11-29): a read held back while the human posts
// keeps that post (the push came during the read); an older read lands nowhere; the own post shows once, at once; a
// board opened again shows its last page, and the next read replaces it whole; a failed read keeps the page.
test("a board's page: pushes during a read stay, an older read lands nowhere, a reopen shows the last page", async () => {
  const c = createMockClient()
  followBoard(c)
  const host = 'local',
    project = c.hosts().find((h) => h.name === host)!.projects[0]!.id,
    k = pageKey(host, project),
    page = () => scope.read('board').pages[k]!
  // board.list answers only when let go
  const held: (() => void)[] = []
  const slow = ((h: string, m: string, p: never) =>
    m === 'board.list'
      ? new Promise((r) => held.push(() => r(c.call(h, m as never, p))))
      : c.call(h, m as never, p)) as Client['call']

  const first = readBoard(slow, host, project)
  const second = readBoard(slow, host, project)
  const mine = await sayOnBoard(c.call, host, { project, text: 'a post while the board reads' })
  expect(page().posts.filter((p) => p.id === mine.id)).toHaveLength(1) // at once, and its push made no second copy
  held[1]!()
  await second
  expect(page().loaded).toBe(true)
  expect(page().posts.some((p) => p.id === mine.id)).toBe(true) // the read's answer kept the post pushed meanwhile
  const shown = page().posts
  held[0]!()
  await first
  expect(page().posts).toBe(shown) // the older read landed nowhere

  // opened again: the last page at once; the read's answer replaces it whole (a post the answer lacks goes)
  const gone = { ...mine, id: 'not-on-the-host' }
  await scope.emit('board.post', { k, p: gone, fresh: false })
  const again = readBoard(slow, host, project)
  expect(page().posts.some((p) => p.id === gone.id)).toBe(true)
  held[2]!()
  await again
  expect(page().posts.some((p) => p.id === gone.id)).toBe(false)

  // a failed read keeps the page
  const kept = page().posts
  await readBoard((() => Promise.reject(new Error('local is disconnected'))) as never, host, project).catch(() => {})
  expect(page()).toMatchObject({ posts: kept, loaded: true, reading: false })
})
