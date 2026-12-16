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

// A stack's own layer: the layer below is rewritten on origin, this one moves onto it (its old commits of the lower
// layer left behind), a conflict stops it until no marker is left (staged or not), and it refuses to drop work: an
// uncommitted change, or a commit someone pushed to this branch. Another rebase is continued, not pushed.
test('workspace.git stackRebase and stackContinue', async () => {
  const { src, origin } = await moveRig()
  const c = await client((await start(await temp())).path)
  const s = await chat(c, src, 'worktree')
  const id = s.workspace.id,
    dir = s.workspace.dir
  const op = (o: object) => c.call<WorkspaceStatus>('workspace.git', { id, ...o })
  const log = async (d: string) => (await git(d, ['log', '--format=%s', 'HEAD'])).trim().split('\n')
  const put = async (d: string, f: string, text: string, msg: string) => {
    writeFileSync(join(d, f), text)
    await git(d, ['add', f])
    await commit(d, msg)
  }
  // the layer below, low, on origin; this workspace's branch on top of it, published
  const other = await temp()
  await git(other, ['clone', '-q', origin, '.'])
  await git(other, ['checkout', '-qb', 'low'])
  await put(other, 'low.txt', 'low\n', 'low')
  await git(other, ['push', '-q', '-u', 'origin', 'low'])
  await git(dir, ['fetch', '-q', 'origin'])
  await git(dir, ['reset', '-q', '--hard', 'origin/low'])
  await put(dir, 'mine.txt', 'mine\n', 'mine')
  const branch = (await op({ op: 'push' })).branch!

  // low rewritten (amended) on origin: mine moves onto it, the old low commit stays behind
  await put(other, 'low.txt', 'low 2\n', 'low 2')
  await git(other, ['reset', '-q', '--soft', 'HEAD~2'])
  await commit(other, 'low rewritten')
  await git(other, ['push', '-q', '-f'])
  let now = await op({ op: 'stackRebase', onto: 'low' })
  expect(now).toMatchObject({ op: null, sync: { ahead: 0, behind: 0 } })
  expect((await log(dir)).slice(0, 2)).toEqual(['mine', 'low rewritten'])
  expect(await log(dir)).not.toContain('low')

  // low changes mine.txt too: the rebase stops; markers refuse the continue; resolved, it goes on and pushes
  await put(other, 'mine.txt', 'theirs\n', 'low touches mine')
  await git(other, ['push', '-q'])
  now = await op({ op: 'stackRebase', onto: 'low' })
  expect(now).toMatchObject({ op: 'rebase', conflicts: ['mine.txt'] })
  await expect(op({ op: 'stackContinue' })).rejects.toThrow(/mine.txt still has conflict markers/)
  await git(dir, ['add', 'mine.txt'])
  await expect(op({ op: 'stackContinue' })).rejects.toThrow(/mine.txt still has conflict markers/)
  writeFileSync(join(dir, 'mine.txt'), 'both\n')
  now = await op({ op: 'stackContinue' })
  expect(now).toMatchObject({ op: null, conflicts: [], sync: { ahead: 0, behind: 0 } })
  expect((await log(dir)).slice(0, 2)).toEqual(['mine', 'low touches mine'])

  // a push that failed after a rebase leaves origin at this branch's old state: a retry pushes, nothing to pull
  writeFileSync(join(other, 'low.txt'), 'low 3\n')
  await git(other, ['commit', '-qa', '--amend', '-m', 'low amended'])
  await git(other, ['push', '-q', '-f'])
  await git(dir, ['fetch', '-q', 'origin'])
  await git(dir, ['rebase', '-q', '--onto', 'origin/low', 'HEAD~1'])
  now = await op({ op: 'stackRebase', onto: 'low' })
  expect(now).toMatchObject({ op: null, sync: { ahead: 0, behind: 0 } })
  expect((await log(dir)).slice(0, 2)).toEqual(['mine', 'low amended'])

  // a change not committed, then a commit pushed to this branch elsewhere: both refused, nothing moves
  await put(other, 'low.txt', 'low 4\n', 'low 4')
  await git(other, ['push', '-q'])
  writeFileSync(join(dir, 'mine.txt'), 'dirty\n')
  await expect(op({ op: 'stackRebase', onto: 'low' })).rejects.toThrow(/uncommitted changes/)
  await expect(op({ op: 'stackRebase', onto: 'low', check: true })).rejects.toThrow(/uncommitted changes/)
  await git(dir, ['checkout', '--', 'mine.txt'])
  // check (a stack sync asks each layer first): clean, so it passes, and nothing moves though low moved on
  const before = await log(dir)
  expect(await op({ op: 'stackRebase', onto: 'low', check: true })).toMatchObject({ op: null })
  expect(await log(dir)).toEqual(before)
  const third = await temp()
  await git(third, ['clone', '-q', '-b', branch, origin, '.'])
  await put(third, 'theirs.txt', 'theirs\n', 'theirs')
  await git(third, ['push', '-q'])
  await expect(op({ op: 'stackRebase', onto: 'low' })).rejects.toThrow(/1 commit\(s\) this workspace lacks/)
  expect((await log(dir)).slice(0, 2)).toEqual(['mine', 'low amended'])

  // a rebase that stackRebase did not start (a pull's) stops on a conflict: Continue finishes it and pushes nothing;
  // a file that holds a conflict marker as text does not stop it, a real block beside it does
  await put(third, 'doc.md', '<<<<<<< a quoted marker\n', 'doc')
  await git(third, ['push', '-q'])
  await put(dir, 'theirs.txt', 'mine\n', 'clash')
  await git(dir, ['-c', 'pull.rebase=true', 'pull', '-q']).catch(() => {})
  writeFileSync(join(dir, 'theirs.txt'), 'both\n')
  writeFileSync(join(dir, 'doc.md'), '<<<<<<< a quoted marker\n<<<<<<< HEAD\nmore\n')
  await git(dir, ['add', 'doc.md'])
  await expect(op({ op: 'stackContinue' })).rejects.toThrow(/doc.md still has conflict markers/)
  writeFileSync(join(dir, 'doc.md'), '<<<<<<< a quoted marker\nmore\n')
  await git(dir, ['add', 'doc.md'])
  now = await op({ op: 'stackContinue' })
  expect(now).toMatchObject({ op: null, sync: { ahead: 1, behind: 0 } })
  expect((await log(dir))[0]).toBe('clash')
  c.close()
}, 60_000)
