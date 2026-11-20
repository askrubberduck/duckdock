import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import type { Project, Workspace } from '../protocol.ts'
import { git, tryGit } from './git.ts'
import { cleanup, client, commit, moveRig, repo, start, temp } from './hostd-harness.ts'

afterEach(cleanup)

async function rig() {
  const { src, origin } = await moveRig()
  const s = await start(join(await temp(), 'home'))
  const c = await client(s.path)
  const p = await c.call<Project>('project.add', { path: src })
  return { src, origin, c, p }
}
// origin's main a commit ahead of src's local main, made in another clone.
async function ahead(origin: string, file: string, branch = 'main') {
  const other = await temp()
  await git(other, ['clone', '-q', '-b', branch, origin, '.'])
  await Bun.write(join(other, file), 'x\n')
  await git(other, ['add', '.'])
  await commit(other, file)
  await git(other, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`])
  return git(other, ['rev-parse', 'HEAD'])
}

test("a new worktree starts at origin's base, fetched, tracking nothing; its plain push sets the upstream", async () => {
  const { src, origin, c, p } = await rig()
  await git(src, ['remote', 'set-head', 'origin', 'main'])
  const tip = await ahead(origin, 'new.txt')
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  expect(await git(w.dir, ['rev-parse', 'HEAD'])).toBe(tip)
  expect(w.baseBranch).toBe('main')
  expect(await tryGit(w.dir, ['rev-parse', '--abbrev-ref', '@{upstream}'])).toBeNull()
  expect((await git(w.dir, ['config', '--worktree', 'push.autoSetupRemote'])).trim()).toBe('true')
  await git(w.dir, ['push', '-q'])
  expect(await tryGit(w.dir, ['rev-parse', '--abbrev-ref', '@{upstream}'])).toBe(`origin/${w.branch}`)
  expect(await tryGit(src, ['config', 'push.autoSetupRemote'])).toBeNull() // the project checkout untouched

  await c.call('settings.setLocal', { project: p.id, patch: { pushUpstream: false } })
  const off = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  expect(await tryGit(off.dir, ['config', '--worktree', 'push.autoSetupRemote'])).toBeNull()
})

test('baseBranch picks the branch; one origin lacks is refused', async () => {
  const { src, origin, c, p } = await rig()
  await git(src, ['push', '-q', 'origin', 'HEAD:refs/heads/dev'])
  const tip = await ahead(origin, 'dev.txt', 'dev') // dev ahead of main, fetched only at create
  await c.call('settings.setLocal', { project: p.id, patch: { baseBranch: 'dev' } })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  expect(w.baseBranch).toBe('dev')
  expect(await git(w.dir, ['rev-parse', 'HEAD'])).toBe(tip)
  await c.call('settings.setLocal', { project: p.id, patch: { baseBranch: 'nope' } })
  await expect(c.call('workspace.create', { project: p.id, mode: 'worktree' })).rejects.toThrow(
    'base branch nope is not on origin',
  )
})

test('a repo without origin cuts from its HEAD', async () => {
  const s = await start(join(await temp(), 'home'))
  const c = await client(s.path)
  const r = await repo()
  const p = await c.call<Project>('project.add', { path: r })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  expect(await git(w.dir, ['rev-parse', 'HEAD'])).toBe(await git(r, ['rev-parse', 'HEAD']))
})

test('deleteBranchOnArchive deletes the branch duckdock made, not one it adopted; restore makes it again', async () => {
  const { src, c, p } = await rig()
  await c.call('settings.setLocal', { project: p.id, patch: { deleteBranchOnArchive: true } })
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  await Bun.write(join(w.dir, 'a.txt'), 'a\n')
  await git(w.dir, ['add', '.'])
  await commit(w.dir, 'a')
  const tip = await git(w.dir, ['rev-parse', 'HEAD'])
  await c.call('workspace.archive', { id: w.id })
  expect(await tryGit(src, ['rev-parse', '-q', '--verify', `refs/heads/${w.branch}`])).toBeNull()
  await c.call('workspace.restore', { id: w.id })
  expect(await git(w.dir, ['rev-parse', 'HEAD'])).toBe(tip)
  expect((await git(w.dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe(w.branch!)

  await git(src, ['branch', 'mine'])
  const own = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'mine' })
  await c.call('workspace.archive', { id: own.id })
  expect(await tryGit(src, ['rev-parse', '-q', '--verify', 'refs/heads/mine'])).not.toBeNull()
})

test('project.setRemote: the copy fetches, cuts, pushes and lists on that remote; its URL is the origin', async () => {
  const { src, origin, c, p } = await rig()
  await git(src, ['remote', 'rename', 'origin', 'up'])
  await expect(c.call('project.setRemote', { project: p.id, remote: 'nope' })).rejects.toThrow('no remote nope')
  const set = await c.call<Project>('project.setRemote', { project: p.id, remote: 'up' })
  expect(set.remote).toBe('up')
  expect(set.origin).toBe(origin)
  const other = await temp()
  await git(other, ['init', '-q', '--bare'])
  await git(src, ['remote', 'add', 'origin', other]) // beside it: git's default for a plain push, were it not for pushDefault
  const tip = await ahead(origin, 'up.txt')
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  expect(await git(w.dir, ['rev-parse', 'HEAD'])).toBe(tip)
  expect(w.baseBranch).toBe('main')
  await git(w.dir, ['push', '-q'])
  expect(await tryGit(w.dir, ['rev-parse', '--abbrev-ref', '@{upstream}'])).toBe(`up/${w.branch}`)
  const pushed = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  await c.call('workspace.git', { id: pushed.id, op: 'push' })
  expect(await tryGit(pushed.dir, ['rev-parse', '--abbrev-ref', '@{upstream}'])).toBe(`up/${pushed.branch}`)
  const br = await c.call<{ remote: string[]; remotes: string[] }>('project.branches', { project: p.id })
  expect(br.remotes).toEqual(['origin', 'up'])
  expect(br.remote).toContain(w.branch!)
  expect((await c.call<Project>('project.setRemote', { project: p.id, remote: null })).remote).toBeUndefined()
})

test("deleteBranchOnArchive: a branch checked out elsewhere stays and the archive goes on; a deleted one's name stays the workspace's", async () => {
  const { src, c, p } = await rig()
  await c.call('settings.setLocal', { project: p.id, patch: { deleteBranchOnArchive: true } })
  const busy = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const other = join(await temp(), 'wt')
  await git(src, ['worktree', 'add', '-q', '--detach', other])
  await git(busy.dir, ['checkout', '-q', '--detach'])
  await git(other, ['checkout', '-q', busy.branch!]) // the human tries it out in another worktree
  await c.call('workspace.archive', { id: busy.id, force: true })
  expect(await tryGit(src, ['rev-parse', '-q', '--verify', `refs/heads/${busy.branch}`])).not.toBeNull()

  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  await c.call('workspace.archive', { id: w.id })
  await expect(c.call('workspace.create', { project: p.id, mode: 'worktree', branch: w.branch! })).rejects.toThrow(
    `branch ${w.branch} is archived workspace ${w.name}'s`,
  )
})
