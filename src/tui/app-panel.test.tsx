import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { appHarness, PREFS_DIR } from './app-harness.tsx'

// Enter on a project row folds its workspaces and opens them again (panel.tsx toggleRow), through the key router.
test('enter on a project row folds it; again opens it', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.idle()
  await h.keys('Tab')
  for (let i = 0; i < 8 && !/›\s*▾ demo/.test(await h.frame()); i++) await h.keys('Up')
  expect(await h.frame()).toMatch(/›\s*▾ demo/)
  await h.keys('Enter')
  await h.until('demo folded', (s) => /›\s*▸ demo/.test(s) && !s.includes('Request logging'))
  await h.keys('Enter')
  await h.until('demo open', (s) => /›\s*▾ demo/.test(s) && s.includes('Request logging'))
})

// n: the places, as the app's New workspace screen, the cursor on a new branch (client defaultPlace). A new branch is
// made as the chat starts; a branch's form sent empty makes the workspace alone.
test('n: a new branch made with its chat, or a branch picked and sent empty: the workspace alone', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.idle()
  await h.keys('Tab', 'n')
  await h.until('the places', (s) => s.includes('New workspace in demo') && s.includes('Branch…'))
  await h.keys('Enter') // the cursor on a new branch
  await h.until('the new-chat form', (s) => s.includes('› new chat') && s.includes('[New branch]'))
  expect(h.calls.some(([, m]) => m === 'workspace.create')).toBe(false)
  await h.type('tidy')
  await h.keys('Enter')
  await h.until('sent', () => h.calls.some(([, m]) => m === 'session.create'))
  expect(h.calls.filter(([, m]) => m === 'workspace.create').at(-1)).toEqual([
    'local',
    'workspace.create',
    expect.objectContaining({ mode: 'worktree' }),
  ])
  await h.until('the chat open', (s) => s.includes('❯ tidy'))
  await h.keys('Tab', 'n', 'Down', 'Enter')
  await h.until('the branches, fetched', (s) => s.includes('[Branch]') && s.includes('feat/log-rotate'))
  await h.type('rotate')
  await h.keys('Enter')
  await h.until('its new-chat form', (s) => s.includes('› new chat'))
  await h.keys('Enter')
  await h.until('the form closed', (s) => !s.includes('› new chat'))
  expect(h.calls.filter(([, m]) => m === 'workspace.create').at(-1)).toEqual([
    'local',
    'workspace.create',
    expect.objectContaining({ mode: 'worktree', branch: 'feat/log-rotate' }),
  ])
  expect(h.calls.filter(([, m]) => m === 'session.create')).toHaveLength(1)
})

// A branch some workspace already has: the form in that workspace (client/new-ws.ts), no second one.
test('n: a branch held by a workspace starts the chat there', async () => {
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.idle()
  await h.keys('Tab', 'n', 'Down', 'Enter')
  await h.until('the held branch', (s) => /dd\/a3f9\s+in /.test(s))
  await h.type('a3f9')
  await h.keys('Enter')
  await h.until('its form there', (s) => s.includes('[Request logging]'))
  expect(h.calls.some(([, m]) => m === 'workspace.create')).toBe(false)
})

// A document the agent published (the mock's demo play: artifact.publish's event): a line in its chat, and a row of the
// workspace's artifacts (workspace.artifacts) in its info, newest first.
test("a published document: a line in its chat, a row of the workspace's artifacts", async () => {
  const h = await appHarness({ prefs: { labs: ['artifacts'] } })
  await h.until('the line in the chat', (s) => s.includes('The agent published a document: Logging notes'))
  // the lab turned off elsewhere (the app writes the same prefs file): the line goes, though its entry is memo'd
  writeFileSync(join(PREFS_DIR, 'prefs.json'), JSON.stringify({ labs: [] }))
  await h.until('the line gone', (s) => !s.includes('The agent published a document'))
  writeFileSync(join(PREFS_DIR, 'prefs.json'), JSON.stringify({ labs: ['artifacts'] }))
  await h.until('the line back', (s) => s.includes('The agent published a document: Logging notes'))
  await h.keys('Tab')
  for (let i = 0; i < 8 && !/│›[^│]*Request logging/.test(await h.frame()); i++) await h.keys('Up')
  await h.keys('w') // its details
  const s = await h.until(
    'the artifacts in its info',
    (s) => s.includes('Artifacts') && /● Logging notes README\.md/.test(s),
  )
  expect(s).toMatch(/● Logging notes README\.md · /)
  // o: the workspace's artifacts; enter shows the md in the main view, esc goes back to the info
  await h.keys('o')
  await h.until('the artifacts popup', (s) => /● Logging notes\s+README\.md/.test(s) && !s.includes('git sync'))
  await h.keys('Enter')
  await h.until(
    'the file in the main view',
    (s) => s.includes('README.md · ') && s.includes('mock contents of README.md'),
  )
  expect(h.calls.some(([, m, p]) => m === 'workspace.read' && (p as { path: string }).path === 'README.md')).toBe(true)
  // q: its menu. A new thread on the file (step 5): the note's prompt, then the thread under the file
  await h.keys('q')
  // the demo publish names its original (url): Original opens it as any chat link, first in the menu
  await h.until(
    'the comment menu',
    (s) => /Original\s/.test(s) && s.includes('Comment in the chat') && s.includes('New thread on the file'),
  )
  await h.keys('Down', 'Down', 'Enter')
  await h.type('add tests')
  await h.keys('Enter')
  await h.until(
    'the thread under the file',
    (s) => /▤ whole file · waits for the agent/.test(s) && /You .*add tests/.test(s),
  )
  expect(h.calls.find(([, m]) => m === 'artifact.comment')?.[2]).toMatchObject({
    path: 'README.md',
    session: 'a3f9',
    text: 'add tests',
  })
  // q, its first row: a comment in the chat that published it, its path quoted as the reply (step 4)
  await h.keys('q')
  await h.until('the comment menu again', (s) => s.includes('Comment in the chat'))
  await h.keys('Down', 'Enter')
  await h.until(
    'the reply quote',
    (s) => /[│┃▎] *README\.md *[│┃]?$/m.test(s) && !s.includes('mock contents of README.md'),
  )
  await h.type('add a usage example')
  await h.keys('Enter')
  await h.until('the comment sent', () =>
    h.calls.some(
      ([, m, p]) => m === 'session.send' && (p as { text: string }).text === '> README.md\n\nadd a usage example',
    ),
  )
  expect(h.calls.findLast(([, m]) => m === 'session.send')?.[2]).toMatchObject({ session: 'a3f9' })
})
