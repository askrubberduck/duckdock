import { afterEach, expect, test } from 'bun:test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Result, WorkspaceStatus } from '../protocol.ts'
import { git } from './git.ts'
import { chat, cleanup, client, commit, moveRig, start, temp, until } from './hostd-harness.ts'
import { diffLimits } from './sessions-diff.ts'

afterEach(cleanup)

test('workspace.git pull retried with its rid after the remote moved does not pull again', async () => {
  const { src, origin } = await moveRig()
  const c = await client((await start(await temp())).path)
  const s = await chat(c, src, 'worktree')
  const id = s.workspace.id,
    dir = s.workspace.dir
  const status = await c.call<WorkspaceStatus>('workspace.git', { id, op: 'push' }) // publishes
  const other = await temp()
  await git(other, ['clone', '-q', '-b', status.branch!, origin, '.'])
  const push = async (f: string) => {
    writeFileSync(join(other, f), `${f}\n`)
    await git(other, ['add', f])
    await commit(other, f)
    await git(other, ['push', '-q'])
  }
  await push('b.txt')
  const pull = { id, op: 'pull', rid: 'r-pull' }
  const first = await c.call<WorkspaceStatus>('workspace.git', pull)
  expect(existsSync(join(dir, 'b.txt'))).toBe(true)
  await push('c.txt') // the remote moved
  expect(await c.call<WorkspaceStatus>('workspace.git', pull)).toEqual(first)
  expect(existsSync(join(dir, 'c.txt'))).toBe(false)
})

test('workspace.git: publish, push, fetch and pull against the upstream; a conflicting pull is shown and aborted', async () => {
  const { src, origin } = await moveRig() // no pull.rebase: the pull says how it joins a diverged branch
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  const id = s.workspace.id,
    dir = s.workspace.dir
  const st = (op?: 'fetch' | 'pull' | 'push' | 'abort') =>
    op ? c.call<WorkspaceStatus>('workspace.git', { id, op }) : c.call<WorkspaceStatus>('workspace.status', { id })

  let now = await st()
  expect(now).toMatchObject({ upstream: null, sync: null, op: null, conflicts: [] })
  expect(now.head?.subject).toBe('base')
  now = await st('push') // publishes
  expect(now).toMatchObject({ upstream: `origin/${now.branch}`, sync: { ahead: 0, behind: 0 } })

  writeFileSync(join(dir, 'a.txt'), 'mine\n')
  await git(dir, ['add', 'a.txt'])
  await commit(dir, 'mine')
  expect((await st()).sync).toEqual({ ahead: 1, behind: 0 })
  expect((await st('push')).sync).toEqual({ ahead: 0, behind: 0 })

  // Someone else pushes to the branch.
  const other = await temp()
  await git(other, ['clone', '-q', '-b', now.branch!, origin, '.'])
  writeFileSync(join(other, 'b.txt'), 'theirs\n')
  await git(other, ['add', 'b.txt'])
  await commit(other, 'theirs')
  await git(other, ['push', '-q'])
  expect((await st()).sync).toEqual({ ahead: 0, behind: 0 }) // not fetched yet
  now = await st('fetch')
  expect(now.sync).toEqual({ ahead: 0, behind: 1 })
  expect(now.fetchedAt).toBeGreaterThan(Date.now() - 60_000)
  now = await st('pull')
  expect(now.sync).toEqual({ ahead: 0, behind: 0 })
  expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('theirs\n')

  // Both change a.txt: the pull stops mid merge.
  writeFileSync(join(other, 'a.txt'), 'theirs again\n')
  await git(other, ['pull', '-q', '--ff-only'])
  await git(other, ['add', 'a.txt'])
  await commit(other, 'theirs again')
  await git(other, ['push', '-q'])
  writeFileSync(join(dir, 'a.txt'), 'mine again\n')
  await git(dir, ['add', 'a.txt'])
  await commit(dir, 'mine again')
  now = await st('pull')
  expect(now).toMatchObject({ op: 'merge', conflicts: ['a.txt'] })
  await expect(st('pull')).rejects.toThrow(/merge is under way/)
  now = await st('abort')
  expect(now).toMatchObject({ op: null, conflicts: [], sync: { ahead: 1, behind: 1 } })
  expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('mine again\n')
  c.close()
})

test("the sidebar's line count follows an edit outside a chat on the periodic sweep, and a workspace.status leaves it", async () => {
  const was = { ...diffLimits }
  try {
    const { src } = await moveRig()
    const run = async (
      sweepMs: number,
      look: (c: Awaited<ReturnType<typeof client>>, id: string) => Promise<unknown>,
      seen: boolean,
    ) => {
      Object.assign(diffLimits, { delayMs: 50, sweepMs })
      const server = await start(await temp())
      const c = await client(server.path)
      const s = await chat(c, src, 'worktree')
      const lines = () =>
        c.notes.filter((n) => n.method === 'workspace' && n.params.id === s.workspace.id).at(-1)?.params.diff?.added
      await until(() => lines() === 0, 3000, 'the first look')
      writeFileSync(join(s.workspace.dir, 'x.txt'), '1\n2\n')
      await look(c, s.workspace.id)
      if (seen) {
        await until(() => lines() === 2, 3000, 'the edit seen')
        await Bun.sleep(500) // quiet sweeps skip the look; a second edit of the same dirty file must not be skipped
        writeFileSync(join(s.workspace.dir, 'x.txt'), '1\n2\n3\n')
        await until(() => lines() === 3, 3000, 'the second edit seen')
      } else {
        await Bun.sleep(300) // past delayMs: status must not queue a snapshot
        expect(lines()).toBe(0)
      }
      c.close()
    }
    await run(60_000, (c, id) => c.call('workspace.status', { id }), false)
    await run(200, async () => {}, true)
  } finally {
    Object.assign(diffLimits, was)
  }
})

// A restart looks (Workspace.diff's start). Status does not, and the sweep is long, so only that look publishes the edit.
test('workspace.revert returns the sidebar line count; workspace.status leaves it', async () => {
  const was = { ...diffLimits }
  try {
    Object.assign(diffLimits, { delayMs: 50, sweepMs: 60_000 })
    const { src } = await moveRig()
    const home = await temp()
    let server = await start(home)
    let c = await client(server.path)
    const s = await chat(c, src, 'worktree')
    const id = s.workspace.id
    const file = join(s.workspace.dir, 'gone.txt')
    const added = () => c.notes.filter((n) => n.method === 'workspace' && n.params.id === id).at(-1)?.params.diff?.added
    await until(() => added() === 0, 3000, 'the first look')
    writeFileSync(file, `${readFileSync(file, 'utf8')}a\n`)
    await c.call('workspace.status', { id })
    await Bun.sleep(300) // past delayMs: status must not queue a snapshot
    expect(added()).toBe(0)
    c.close()
    await server.stop()
    server = await start(home)
    c = await client(server.path)
    await until(() => added() === 1, 3000, 'the edit seen')
    const at = (await c.call<Result<'workspace.diff'>>('workspace.diff', { id })).at!
    await c.call('workspace.revert', { id, path: 'gone.txt', at })
    await until(() => added() === 0, 3000, 'reverted before the sweep')
    expect(readFileSync(file, 'utf8')).toBe('bye\n')
    c.close()
  } finally {
    Object.assign(diffLimits, was)
  }
})

// A quiet fetch leaves the same JSON, so it writes nothing. This one moves the base: ahead can fall.
test('workspace.git fetch drops the sidebar ahead once the base on origin has the branch', async () => {
  const was = { ...diffLimits }
  try {
    Object.assign(diffLimits, { delayMs: 50, sweepMs: 60_000 })
    const { src, origin } = await moveRig()
    const home = await temp()
    let server = await start(home)
    let c = await client(server.path)
    const s = await chat(c, src, 'worktree')
    const id = s.workspace.id,
      dir = s.workspace.dir,
      branch = s.workspace.branch!
    const ahead = () => c.notes.filter((n) => n.method === 'workspace' && n.params.id === id).at(-1)?.params.diff?.ahead
    await until(() => ahead() === 0, 3000, 'the first look')
    writeFileSync(join(dir, 'gone.txt'), 'mine\n')
    await git(dir, ['add', 'gone.txt'])
    await commit(dir, 'mine')
    c.close()
    await server.stop()
    server = await start(home)
    c = await client(server.path)
    await until(() => ahead() === 1, 3000, 'the commit seen')
    await git(dir, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`])
    const other = await temp()
    await git(other, ['clone', '-q', origin, '.'])
    await git(other, ['merge', '-q', '--no-edit', `origin/${branch}`])
    await git(other, ['push', '-q'])
    expect(ahead()).toBe(1)
    await c.call('workspace.git', { id, op: 'fetch' })
    await until(() => ahead() === 0, 3000, 'fetched base')
    c.close()
  } finally {
    Object.assign(diffLimits, was)
  }
})
