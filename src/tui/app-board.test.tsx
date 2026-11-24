import { expect, test } from 'bun:test'

import { onPr42 } from './app-harness.tsx'

// B on a workspaces row opens its project's board (seen on open); typing goes to its prompt, enter posts with
// board.say; r on the selected post (nothing typed) replies to it; h hides it, the list's Hidden view (tab, ↓) shows it.
test('the board: B opens it, enter posts, r replies, h hides, the list shows Hidden', async () => {
  const h = await onPr42('B', { labs: ['board'] })
  await h.until('the board', (s) => /Board · \S+/.test(s) && s.includes('No posts yet.') && s.includes('post: '))
  const says = () => h.calls.filter(([, m]) => m === 'board.say').map(([, , p]) => p)
  expect(h.calls.some(([, m]) => m === 'board.seen')).toBe(true)
  await h.type('hello board')
  await h.keys('Enter')
  await h.until('the post', (s) => /\d\d:\d\d You/.test(s) && s.includes('hello board') && !s.includes('No posts yet.'))
  expect(says()).toEqual([expect.objectContaining({ text: 'hello board' })])
  expect(says()[0]).not.toHaveProperty('parent')
  await h.keys('r')
  await h.until('replying', (s) => /replying to You · \d\d:\d\d/.test(s))
  await h.type('a reply')
  await h.keys('Enter')
  await h.until('the reply', (s) => s.includes('│ You') && s.includes('a reply'))
  const first = (await h.idle(), says())
  expect(first[1]).toMatchObject({ text: 'a reply', parent: expect.any(String) })
  await h.keys('h') // the newest, the reply, selected
  await h.until('hidden', (s) => !s.includes('a reply') && s.includes('hello board'))
  await h.keys('Tab', ...Array(12).fill('Down')) // the list of views, down to Hidden, its last
  await h.until('the hidden view', (s) => s.includes('a reply') && !s.includes('hello board'))
})

test('a paste goes to the board prompt, its lines as one line, and posts with enter', async () => {
  const h = await onPr42('B', { labs: ['board'] })
  await h.until('the board', (s) => s.includes('post: '))
  await h.paste('pasted\r\nlines\r\x07')
  await h.until('the pasted text', (s) => s.includes('post: pasted lines '))
  await h.keys('Enter')
  await h.until('posted', (s) => /\d\d:\d\d You/.test(s))
  expect(h.calls.filter(([, m]) => m === 'board.say').map(([, , p]) => p)).toEqual([
    expect.objectContaining({ text: 'pasted lines' }), // trimmed by enter
  ])
})
