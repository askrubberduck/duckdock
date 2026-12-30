// workspace.revert: a path of a workspace's diff put back as its base has it, through git, never over what git
// ignores or through a link; and the diff's revertable marks that say which. workspace.blob: a file of a diff's side.
import { afterEach, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import * as gitModule from '../../node/git.ts'
import { git } from '../../node/git.ts'
import type { Project, Result, Workspace } from '../../protocol.ts'
import {
  cleanup,
  client,
  commit,
  ghFixture,
  mainRepo,
  PR_VIEWS,
  prOrigin,
  realTemp,
  start,
  until,
} from '../hostd-harness.ts'

afterEach(cleanup)

const gh = ghFixture()

const hostd = async () => client((await start(await realTemp())).path)

type Hostd = Awaited<ReturnType<typeof hostd>>

// workspace.revert with the at of a diff taken just before (the UI's order).
async function revert(call: Hostd['call'], id: string, path: string, base?: string, from?: string) {
  const at = (await call<Result<'workspace.diff'>>('workspace.diff', { id, ...(base && { base }) })).at!
  return call('workspace.revert', { id, path, at, ...(base && { base }), ...(from && { from }) })
}

test('workspace.revert: tracked paths only, through git restore (written, or removed when the base lacks them), checkpointed first; the rest refused', async () => {
  const { src } = await prOrigin()
  await gh(PR_VIEWS)
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', pr: 7 })
  const outside = join(await realTemp(), 'keep.txt')
  writeFileSync(outside, 'keep\n')
  symlinkSync(outside, join(w.dir, 'link')) // tracked, not in the base
  await git(w.dir, ['add', 'link'])
  await commit(w.dir, 'link')
  writeFileSync(join(w.dir, 'README.md'), 'changed\n')
  rmSync(join(w.dir, 'a.txt'))
  writeFileSync(join(w.dir, 'new.txt'), 'n\n')
  writeFileSync(join(w.dir, '.gitignore'), 'private.txt\n')
  writeFileSync(join(w.dir, 'private.txt'), 'irreplaceable\n')
  const paths = async (o: object = {}) =>
    (await call('workspace.diff', { id: w.id, ...o })).stat.map((d: { path: string }) => d.path)
  expect(await paths()).toEqual(['.gitignore', 'README.md', 'a.txt', 'b.txt', 'link', 'new.txt']) // untracked new files show too

  for (const path of ['README.md', 'a.txt', 'b.txt', 'link']) expect(await revert(call, w.id, path)).toEqual({})
  expect(await paths()).toEqual(['.gitignore', 'new.txt'])
  expect(readFileSync(join(w.dir, 'README.md'), 'utf8')).toBe('hi\n')
  expect(readFileSync(join(w.dir, 'a.txt'), 'utf8')).toBe('a.txt\n')
  expect(['b.txt', 'link'].map((f) => existsSync(join(w.dir, f)))).toEqual([false, false])
  expect(readFileSync(outside, 'utf8')).toBe('keep\n') // the link went, not what it pointed at
  expect(
    (await git(w.dir, ['for-each-ref', '--format=%(refname)', `refs/duckdock-checkpoints/revert-${w.id}-*`]))
      .trim()
      .split('\n'),
  ).toHaveLength(4)

  // Untracked or ignored: never touched (a checkpoint would not hold an ignored one). Refusals change nothing: one
  // diff's at serves them all (each diff is a dozen git spawns).
  let at = (await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })).at
  for (const path of ['new.txt', 'private.txt', '.gitignore'])
    await expect(call('workspace.revert', { id: w.id, path, at })).rejects.toThrow(`${path} is not tracked by git`)
  expect(['new.txt', 'private.txt'].map((f) => existsSync(join(w.dir, f)))).toEqual([true, true])
  // A directory where the base has a file.
  rmSync(join(w.dir, 'a.txt'))
  mkdirSync(join(w.dir, 'a.txt'))
  writeFileSync(join(w.dir, 'a.txt', 'inner'), 'x\n')
  await expect(revert(call, w.id, 'a.txt')).rejects.toThrow('a.txt is a directory here')
  expect(existsSync(join(w.dir, 'a.txt', 'inner'))).toBe(true)
  rmSync(join(w.dir, 'a.txt'), { recursive: true })
  expect(await revert(call, w.id, 'a.txt')).toEqual({})
  expect(await revert(call, w.id, 'a.txt', 'main')).toEqual({}) // main has no a.txt
  expect(existsSync(join(w.dir, 'a.txt'))).toBe(false)

  at = (await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })).at
  for (const path of [
    '../keep.txt',
    outside,
    '.git/config',
    '.GIT',
    '.Git/HEAD',
    '.git.',
    '.g\u200cit',
    '',
    'x/../../y',
    './README.md',
  ]) {
    await expect(call('workspace.revert', { id: w.id, path, at })).rejects.toThrow(
      'path must be relative to the workspace, outside .git',
    )
  }
  expect(existsSync(join(w.dir, '.git'))).toBe(true)

  // No checkpoint, no change.
  writeFileSync(join(w.dir, 'README.md'), 'changed again\n')
  const cp = spyOn(gitModule, 'checkpoint').mockResolvedValue(null)
  try {
    await expect(revert(call, w.id, 'README.md')).rejects.toThrow('could not save a checkpoint first')
  } finally {
    cp.mockRestore()
  }
  expect(readFileSync(join(w.dir, 'README.md'), 'utf8')).toBe('changed again\n')
}, 30_000)

test('script.run waits for a revert under way, and a revert waits for a script start; then sees it running', async () => {
  const { src } = await prOrigin()
  await gh(PR_VIEWS)
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', pr: 7 })
  await call('settings.setLocal', {
    project: p.id,
    patch: { scripts: { run: { writer: { command: 'printf newer > README.md; sleep 5' } } } },
  })
  writeFileSync(join(w.dir, 'README.md'), 'changed\n')
  const entered = Promise.withResolvers<void>(),
    gate = Promise.withResolvers<void>()
  const real = gitModule.checkpoint
  const cp = spyOn(gitModule, 'checkpoint').mockImplementation(
    async (...a) => (a[1].startsWith('revert-') && (entered.resolve(), await gate.promise), real(...a)),
  )
  try {
    const reverting = revert(call, w.id, 'README.md')
    await entered.promise
    const run = call('script.run', { workspace: w.id, name: 'writer' })
    await Bun.sleep(300)
    expect(readFileSync(join(w.dir, 'README.md'), 'utf8')).toBe('changed\n') // not started meanwhile
    gate.resolve()
    await reverting
    expect((await run).running).toBe(true)
    await until(() => readFileSync(join(w.dir, 'README.md'), 'utf8') === 'newer', 2000, "the script's write") // after the revert, not undone by it
    await expect(revert(call, w.id, 'README.md')).rejects.toThrow('workspace busy: 1 script(s) running')
  } finally {
    gate.resolve()
    cp.mockRestore()
    await call('script.stop', { workspace: w.id, name: 'writer' })
  }
})

// git rm unlinks through a parent dir swapped for a symlink (git 2.56); revert goes through git restore, which won't.
for (const inBase of [false, true]) {
  test(`workspace.revert never writes or removes through a parent swapped for a link (path in the base: ${inBase})`, async () => {
    const src = await mainRepo()
    if (inBase) {
      mkdirSync(join(src, 'parent'))
      writeFileSync(join(src, 'parent', 'victim'), 'base\n')
      await git(src, ['add', '.'])
      await commit(src, 'base')
    }
    const { call } = await hostd()
    const p = await call<Project>('project.add', { path: src })
    const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
    mkdirSync(join(w.dir, 'parent'), { recursive: true })
    writeFileSync(join(w.dir, 'parent', 'victim'), 'inside\n')
    await git(w.dir, ['add', '.'])
    await commit(w.dir, 'victim')
    const outside = await realTemp()
    writeFileSync(join(outside, 'victim'), 'outside\n')
    const real = gitModule.checkpoint
    let swapped = false
    const cp = spyOn(gitModule, 'checkpoint').mockImplementation(async (...a) => {
      const r = await real(...a)
      swapped = true
      renameSync(join(w.dir, 'parent'), join(w.dir, 'saved'))
      symlinkSync(outside, join(w.dir, 'parent'))
      return r
    })
    try {
      await revert(call, w.id, 'parent/victim').catch(() => {})
    } finally {
      cp.mockRestore()
    }
    expect(swapped).toBe(true)
    expect(readFileSync(join(outside, 'victim'), 'utf8')).toBe('outside\n')
  })
}

test('workspace.revert: an ignored file in place of a base-tracked one is never overwritten; diff says which rows revert; a moved HEAD refuses', async () => {
  const { src } = await prOrigin()
  await gh(PR_VIEWS)
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', pr: 7 })
  // Codex's case: tracked at the base, dropped from the index, ignored, private contents in its place.
  await git(w.dir, ['rm', '-q', '--cached', 'README.md'])
  const exclude = (await git(w.dir, ['rev-parse', '--git-path', 'info/exclude'])).trim()
  mkdirSync(join(w.dir, exclude, '..'), { recursive: true })
  writeFileSync(join(w.dir, exclude), 'README.md\n')
  writeFileSync(join(w.dir, 'README.md'), 'private\n')
  // A staged rename reverts as a pair; a plain mv (destination untracked) does not; a gitlink is a submodule.
  await git(w.dir, ['mv', 'a.txt', 'a2.txt'])
  writeFileSync(join(w.dir, 'u.txt'), 'u\n')
  const d = await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })
  expect(d.at).toEqual({
    base: (await git(w.dir, ['merge-base', 'HEAD', 'origin/feat-a'])).trim(),
    head: (await git(w.dir, ['rev-parse', 'HEAD'])).trim(),
    branch: 'feat-b',
  })
  expect(d.stat.map((x) => [x.path, x.from ?? null, x.revertable])).toEqual([
    ['README.md', null, false],
    ['a2.txt', 'a.txt', true],
    ['b.txt', null, true],
    ['u.txt', null, false],
  ])
  await expect(revert(call, w.id, 'README.md')).rejects.toThrow('README.md is not tracked by git')
  expect(readFileSync(join(w.dir, 'README.md'), 'utf8')).toBe('private\n')
  expect(await revert(call, w.id, 'a2.txt', undefined, 'a.txt')).toEqual({})
  expect([existsSync(join(w.dir, 'a2.txt')), readFileSync(join(w.dir, 'a.txt'), 'utf8')]).toEqual([false, 'a.txt\n'])
  renameSync(join(w.dir, 'a.txt'), join(w.dir, 'a3.txt')) // unstaged: a3.txt untracked, so the pair is not revertable
  expect(
    (await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })).stat.find((x) => x.path === 'a3.txt'),
  ).toMatchObject({ from: 'a.txt', revertable: false })
  renameSync(join(w.dir, 'a3.txt'), join(w.dir, 'a.txt'))
  await git(w.dir, [
    'update-index',
    '--add',
    '--cacheinfo',
    `160000,${(await git(w.dir, ['rev-parse', 'HEAD'])).trim()},sub`,
  ])
  await expect(revert(call, w.id, 'sub')).rejects.toThrow(
    "submodules can't be reverted here; use git inside the submodule",
  )
  await git(w.dir, ['rm', '-q', '--cached', 'sub'])

  // The diff's at is the server's check: a commit since, or another base, and the list is out of date.
  const old = (await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })).at!
  writeFileSync(join(w.dir, 'c.txt'), 'c\n')
  await git(w.dir, ['add', 'c.txt'])
  await commit(w.dir, 'c')
  await expect(call('workspace.revert', { id: w.id, path: 'c.txt', at: old })).rejects.toThrow(
    'the changes list is out of date; refresh',
  )
  await expect(
    call('workspace.revert', {
      id: w.id,
      path: 'c.txt',
      base: 'main',
      at: { ...old, head: (await git(w.dir, ['rev-parse', 'HEAD'])).trim() },
    }),
  ).rejects.toThrow('the changes list is out of date')
  await expect(call('workspace.revert', { id: w.id, path: 'c.txt' })).rejects.toThrow(
    "at: the diff's own (workspace.diff) is needed",
  )
  expect(await revert(call, w.id, 'c.txt')).toEqual({})
  expect(existsSync(join(w.dir, 'c.txt'))).toBe(false)
}, 30_000)

// Fable's T7: restore would unlink a file sitting where a parent dir of the path goes; none is in the checkpoint.
test('workspace.revert: a file or link where a parent directory goes is refused, and kept', async () => {
  const src = await mainRepo()
  mkdirSync(join(src, 'parent'))
  writeFileSync(join(src, 'parent', 'victim'), 'base\n')
  await git(src, ['add', '.'])
  await commit(src, 'base')
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  writeFileSync(join(w.dir, 'parent', 'victim'), 'changed\n')
  rmSync(join(w.dir, 'parent'), { recursive: true })
  writeFileSync(join(w.dir, '.gitignore'), 'parent\n')
  writeFileSync(join(w.dir, 'parent'), 'my ignored notes\n')
  await expect(revert(call, w.id, 'parent/victim')).rejects.toThrow('parent is a file or link here; move it first')
  expect(readFileSync(join(w.dir, 'parent'), 'utf8')).toBe('my ignored notes\n')
  rmSync(join(w.dir, 'parent'))
  symlinkSync(await realTemp(), join(w.dir, 'parent'))
  await expect(revert(call, w.id, 'parent/victim')).rejects.toThrow('parent is a file or link here; move it first')
})

// A rename goes back in one request, one checkpoint, one restore: an untracked file showing up at the old path
// since the diff refuses the whole pair, never half of it.
test('workspace.revert {from}: a rename pair goes back whole or not at all; neither a/b -> a nor a case-only rename does', async () => {
  const src = await mainRepo()
  mkdirSync(join(src, 'd'))
  writeFileSync(join(src, 'd', 'b'), 'deep\n')
  writeFileSync(join(src, 'Foo.txt'), 'foo\n')
  await git(src, ['add', '.'])
  await commit(src, 'base')
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const cps = async () =>
    (await git(w.dir, ['for-each-ref', '--format=%(refname)', `refs/duckdock-checkpoints/revert-${w.id}-*`]))
      .trim()
      .split('\n')
      .filter(Boolean).length
  await git(w.dir, ['mv', 'README.md', 'R.md'])
  const at = (await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })).at!
  writeFileSync(join(w.dir, 'README.md'), 'mine\n') // untracked, after the diff
  await expect(call('workspace.revert', { id: w.id, path: 'R.md', from: 'README.md', at })).rejects.toThrow(
    'README.md is not tracked by git',
  )
  expect([
    readFileSync(join(w.dir, 'R.md'), 'utf8'),
    readFileSync(join(w.dir, 'README.md'), 'utf8'),
    await cps(),
  ]).toEqual(['hi\n', 'mine\n', 0])
  rmSync(join(w.dir, 'README.md'))
  expect(await revert(call, w.id, 'R.md', undefined, 'README.md')).toEqual({})
  expect([existsSync(join(w.dir, 'R.md')), readFileSync(join(w.dir, 'README.md'), 'utf8'), await cps()]).toEqual([
    false,
    'hi\n',
    1,
  ])

  // d/b -> d: restore would bring back all of the base's directory d, not just d/b.
  await git(w.dir, ['mv', 'd/b', 'x'])
  rmSync(join(w.dir, 'd'), { recursive: true })
  await git(w.dir, ['mv', 'x', 'd'])
  const caseless = existsSync(join(w.dir, 'D'))
  await git(w.dir, ['mv', 'Foo.txt', 'foo.txt'])
  const rows = (await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })).stat.map((x) => [
    x.path,
    x.from ?? null,
    x.revertable,
  ])
  // On a case-insensitive filesystem Foo.txt is foo.txt, which git doesn't track as Foo.txt (restore would delete it).
  expect(rows).toEqual([
    ['d', 'd/b', false],
    ['foo.txt', 'Foo.txt', !caseless],
  ])
  await expect(revert(call, w.id, 'd', undefined, 'd/b')).rejects.toThrow('d is a directory at the base')
  if (caseless) {
    await expect(revert(call, w.id, 'foo.txt', undefined, 'Foo.txt')).rejects.toThrow('Foo.txt is not tracked by git')
    expect(readFileSync(join(w.dir, 'foo.txt'), 'utf8')).toBe('foo\n')
  }
}, 30_000)

// ls-tree recursing into p for p/f drops p's own tree entry unless -t.
test('workspace.diff: a file where the base has a directory is not revertable when a path under it is listed too', async () => {
  const src = await mainRepo()
  mkdirSync(join(src, 'p'))
  writeFileSync(join(src, 'p', 'f'), 'one\ntwo\nthree\n')
  await git(src, ['add', '.'])
  await commit(src, 'base')
  const { call } = await hostd()
  const pr = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: pr.id, mode: 'worktree' })
  await git(w.dir, ['rm', '-rq', 'p'])
  writeFileSync(join(w.dir, 'p'), 'something\nelse\nentirely\n')
  await git(w.dir, ['add', 'p'])
  const d = await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })
  expect(d.stat.map((x) => [x.path, x.from ?? null, x.revertable])).toEqual([
    ['p', null, false],
    ['p/f', null, false],
  ])
  await expect(revert(call, w.id, 'p')).rejects.toThrow('p is a directory at the base')
})

// A restore failing midway (a required smudge filter erroring on the old path) once left both sides of a rename gone.
test('workspace.revert: a rename whose restore fails midway is put back as it was', async () => {
  const src = await mainRepo()
  writeFileSync(join(src, 'z-old'), 'old\n')
  writeFileSync(join(src, '.gitattributes'), 'z-old filter=bad\n')
  await git(src, ['add', '.'])
  await commit(src, 'base')
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  await git(w.dir, ['mv', 'z-old', 'a-new'])
  await git(w.dir, ['config', 'filter.bad.smudge', 'false'])
  await git(w.dir, ['config', 'filter.bad.required', 'true'])
  const e = await revert(call, w.id, 'a-new', undefined, 'z-old').catch((x: Error) => x)
  expect([
    existsSync(join(w.dir, 'a-new')) && readFileSync(join(w.dir, 'a-new'), 'utf8'),
    existsSync(join(w.dir, 'z-old')),
  ]).toEqual(['old\n', false])
  expect((await git(w.dir, ['status', '--porcelain'])).trim()).toBe('R  z-old -> a-new')
  expect(String(e)).toContain('smudge filter bad failed; nothing reverted')
})

// The lines around a change (file-view.html 4): a diff names its two trees, and workspace.blob reads a file of either,
// whole; a working tree's side is its snapshot. A path into .git or out of the workspace, or a ref, is refused.
test('workspace.diff names its trees; workspace.blob reads a file of each side, never .git or outside', async () => {
  const { src } = await prOrigin()
  await gh(PR_VIEWS)
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', pr: 7 })
  const blob = (tree: string, path: string) =>
    call<Result<'workspace.blob'>>('workspace.blob', { id: w.id, tree, path })
  writeFileSync(join(w.dir, 'README.md'), 'changed\n')
  writeFileSync(join(w.dir, 'bin.dat'), Buffer.from([0, 1, 2]))
  renameSync(join(w.dir, 'a.txt'), join(w.dir, 'moved.txt')) // a rename: its old side read at its old path
  const { sides, stat } = await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id })
  expect(stat.find((x) => x.path === 'moved.txt')?.from).toBe('a.txt')
  expect((await blob(sides!.from, 'a.txt')).text).toBe('a.txt\n')
  expect([(await blob(sides!.from, 'README.md')).text, (await blob(sides!.to, 'README.md')).text]).toEqual([
    'hi\n',
    'changed\n',
  ])
  expect((await blob(sides!.to, 'bin.dat')).text).toBeNull()
  // one commit's diff: its parent's tree and its own
  await git(w.dir, ['add', 'README.md'])
  await commit(w.dir, 'readme')
  const sha = (await git(w.dir, ['rev-parse', 'HEAD'])).trim()
  const one = await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id, commit: sha })
  expect((await blob(one.sides!.to, 'README.md')).text).toBe('changed\n')
  await expect(blob(sides!.to, 'nope.txt')).rejects.toThrow('no file nope.txt')
  for (const path of ['.git/config', '../outside', '/etc/hosts'])
    await expect(blob(sides!.to, path)).rejects.toThrow('path must be relative to the workspace, outside .git')
  await expect(blob('HEAD', 'README.md')).rejects.toThrow('a git object id in hex')
})
