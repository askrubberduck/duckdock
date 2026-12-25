import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Workspace } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { appHarness, PREFS_DIR } from './app-harness.tsx'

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

// A task (client/task-folder.ts): n in a folder with repositories, its repositories as rows under it, each with its own
// changes. The task's verbs (archive) are not a repository's.
test('n in a folder with repositories: a task in the checked ones, their changes under it, its archive', async () => {
  const { createMockClient } = await import('../client/mock.ts') // it reads the harness's env
  const client = createMockClient()
  await client.call('local', 'project.add', { path: '/Users/me/code' })
  const h = await appHarness({ client })
  const at = (name: string) => new RegExp(`│›[^│]*\\s${name}\\s`)
  const go = async (name: string, key: string) => {
    for (let i = 0; i < 20 && !at(name).test(await h.frame()); i++) await h.keys(key)
    expect(await h.frame()).toMatch(at(name))
  }
  await h.until('the folder', (s) => /│[^│]*\scode\s/.test(s))
  await h.idle()
  await h.keys('Tab')
  await go('code', 'Down')
  await h.keys('n')
  await h.until('the repositories, all on', (s) => s.includes('[x] demo') && s.includes('[x] legacy'))
  await h.keys('Down', 'Enter')
  await h.until('one off', (s) => s.includes('[ ] demo') && s.includes('[x] legacy'))
  await h.keys('Enter', 'Up', 'Enter')
  await h.until('its form', (s) => s.includes('New task: demo, legacy'))
  await h.type('add a flag')
  await h.keys('Enter')
  await h.until('its chat', (s) => s.includes('❯ add a flag'))
  await h.keys('Tab')
  await go('legacy', 'Down')
  await h.keys('C-k')
  await h.type('its workspace picked')
  await h.keys('Enter')
  await h.until('the new-chat form in its task', (s) => /\[code\/[^\]]+\]/.test(s))
  await h.keys('Escape', 'Escape') // the form, then the palette under it
  await h.until('the row again', (s) => !s.includes('[code/') && !s.includes('┌─palette'))
  await h.keys('d')
  expect(await h.frame()).not.toContain('confirm')
  await h.keys('Enter')
  const made = (await client.call('local', 'workspace.list', {})) as Workspace[]
  const task = made.find((w) => w.mode === 'task')!,
    legacy = made.find((w) => w.parent === task.id && w.dir.endsWith('/legacy'))!
  await h.until('its own diff', () =>
    h.calls.some(([, m, p]) => m === 'workspace.diff' && (p as { id: string }).id === legacy.id),
  )
  await h.keys('Tab')
  await go('add a flag', 'Up')
  const chat = (await client.call('local', 'session.list', {})).find((s) => s.workspace.id === task.id)!
  await client.call('local', 'session.send', { session: chat.id, text: 'ask which build' })
  await until(
    async () =>
      (await client.call('local', 'session.list', {})).some((s) => s.id === chat.id && s.status === 'needs-approval'),
    5000,
    'the task chat to ask a question',
  )
  await h.keys('d')
  await h.until('the question', (s) => s.includes('confirm'))
  h.later(450) // CONFIRM_DELAY
  await h.keys('a')
  await h.until('the busy confirmation', (s) => s.includes('stop it and archive'))
  h.later(450)
  await h.keys('y')
  await h.until('the task is archived', (s) => s.includes('Archived add a flag'))
  const archived = (await client.call('local', 'workspace.list', {})).filter(
    (w) => w.id === task.id || w.parent === task.id,
  )
  expect(archived).toHaveLength(3)
  expect(archived.every((w) => w.archivedAt)).toBe(true)
})
