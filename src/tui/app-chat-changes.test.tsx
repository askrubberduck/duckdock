import { expect, test } from 'bun:test'

import { fresh, onPr42 } from './app-harness.tsx'

// The TUI's changes tab in-process (app-harness.tsx): its base, its steps through the commits, its files and diff.

test("b in changes switches the diff's base among the app's, asking hostd for that diff; ] steps to what is not committed, then each of the branch's commits, newest first", async () => {
  const h = await onPr42('C-d') // the changes tab
  await h.until('the branch diff', (s) => s.includes('2 files changed +8 −1 · diff · branch · ↑1'))
  await h.keys('b')
  await h.until('the diff against the trunk', (s) => s.includes('2 files changed +8 −1 · diff · branch · vs main'))
  await h.keys('b') // this PR's own branch: only what is not pushed, another diff asked
  await h.until(
    "the diff against the PR's head",
    (s) => s.includes('1 file changed +2 −1 · diff · branch · vs #42') && /M README\.md\s+\+2 −1 │/.test(s),
  )
  await h.keys('b')
  await h.until("the workspace's own base again", (s) => s.includes('2 files changed +8 −1 · diff · branch · ↑1'))
  await h.keys(']')
  await h.until('the uncommitted diff', (s) => s.includes('· diff · uncommitted'))
  await h.keys(']')
  await h.until('the newest commit', (s) => s.includes('· diff · commit c200000 wire the p')) // the info cut beside the tabs
  await h.keys(']')
  await h.until('the one before', (s) => s.includes('· diff · commit c100000 start'))
  await h.keys('[')
  await h.until('the newest commit again', (s) => s.includes('· diff · commit c200000'))
  await h.keys('[')
  await h.until('the uncommitted diff again', (s) => s.includes('· diff · uncommitted'))
  await h.keys('[')
  await h.until('the whole branch again', (s) => s.includes('· diff · branch · ↑1'))
})

// The changes are a tab beside the chat's: the file list on the left (status, name, dir, +/-), every file's diff on
// the right under its header. An edit mid-turn shows without leaving it.
test('changes: a main-view tab with the file list and the stacked diff; t tree, enter folds; a mid-turn edit refreshes it', async () => {
  const h = await fresh({ speed: 3 }) // the turn's write lands after the keys below: at 10x it would come first
  await h.keys('Escape') // end the demo's opening turn so write notes.md starts its own turn rather than queueing
  await h.until('opening turn stopped', (s) => s.includes('interrupted by user'))
  const left = (s: string) =>
    s
      .split('\n')
      .map((l) => l.slice(0, 44))
      .join('\n')
  expect(left(await h.frame())).not.toMatch(/changes|scripts/) // the left column: the workspaces only
  await h.type('write notes.md')
  await h.keys('Enter', 'C-d') // sent: ^d (nothing to delete) is the changes tab
  let s = await h.until(
    'the changes tab',
    (s) =>
      /│ \+ │ changes \d+ │ scripts/.test(s)
      && /│ M app\.ts src\s+\+5 −1 │ ▾ M app\.ts src\s+\+5 −1 │/.test(s)
      && /│ A log\.ts src\s+\+3 −0 │/.test(s),
  )
  expect(s).toMatch(/▾ A log\.ts src\s+\+3 −0 │\n.*1 \+ export function log/)
  expect(s).toContain('enter fold/unfold  t tree/flat')
  await h.keys('j') // log.ts, before the turn writes
  s = await h.until(
    'the file the turn wrote, while it still runs',
    (s) => /│ A notes\.md\s+\+1 −0 │/.test(s) && s.includes('3 files changed +9 −1'),
  )
  expect(s).not.toContain('echo: write notes.md') // the turn has not ended (nor is its chat on screen)
  expect(s.indexOf('A notes.md')).toBeLessThan(s.indexOf('M app.ts')) // listed before the file picked
  await h.keys('Enter') // still log.ts, by its path
  await h.until('log.ts folded', (s) => /│ ▸ A log\.ts/.test(s) && /│ ▾ M app\.ts/.test(s) && /│ ▾ A notes\.md/.test(s))
  await h.keys('t')
  await h.until(
    'the tree',
    (s) => /│ src\/\s+│/.test(s) && /│   M app\.ts\s+\+5 −1 │/.test(s) && /│ A notes\.md\s+\+1 −0 │/.test(s),
  )
  await h.keys('k', 'Enter') // app.ts: above log.ts in the tree
  await h.until('app.ts folded', (s) => /│ ▸ M app\.ts src\s+\+5 −1 │/.test(s) && /│ ▸ A log\.ts/.test(s))
  await h.keys('j', 'j', 'Space') // notes.md, after the src folder
  await h.until('all folded', (s) => /│ ▸ M app\.ts/.test(s) && /│ ▸ A log\.ts/.test(s) && /│ ▸ A notes\.md/.test(s))
  await h.keys('Left') // the chat's tab again (esc would interrupt the turn)
  await h.until('the chat again', (s) => s.includes('› message (enter to send)') && !/│ ▸ M app\.ts/.test(s))
})

// The working line names the running turn's files and M-t opens their diff; the pick stays when the turn ends.
test('M-t on a running turn opens the changes at that turn, its diff live; its end keeps the pick', async () => {
  const h = await fresh({ speed: 3 })
  await h.keys('Escape') // end the demo's opening turn so write notes.md starts its own
  await h.until('opening turn stopped', (s) => s.includes('interrupted by user'))
  await h.type('write notes.md')
  await h.keys('Enter')
  await h.until('the working line with its files and key', (s) => /1 file \+1 −0 · M-t diff/.test(s))
  await h.keys('M-t')
  const s = await h.until(
    "the running turn's diff",
    (s) => /· diff · turn \d+ \(running\)/.test(s) && /│ A notes\.md\s+\+1 −0 │/.test(s),
  )
  const n = /· diff · turn (\d+) \(running\)/.exec(s)![1]
  await h.until('the turn ended, its pick kept', (s) => s.includes(`· diff · turn ${n}`) && !s.includes('(running)'))
})
