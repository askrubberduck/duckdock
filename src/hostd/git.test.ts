import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  checkpoint,
  diffRefs,
  diffWorking,
  gitSigning,
  head,
  hasRef,
  pastBase,
  refSha,
  statWorking,
  symRef,
} from './git.ts'
import { limits } from './limits.ts'

const temps: string[] = []
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true })
})

const gitIn =
  (cwd: string) =>
  (...a: string[]) =>
    Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd })

// They read git's files, so each state that git writes must read as git reads it.
test('refs: a branch, its worktree, a packed, missing, unborn and detached one read as git says', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-git-')),
    wt = join(dir, 'wt')
  temps.push(dir)
  const git = gitIn(dir)
  const same = async (at: string) => {
    const ask = (...a: string[]) =>
      gitIn(at)(...a)
        .stdout.toString()
        .trim() || null
    for (const r of ['HEAD', 'refs/heads/main', 'refs/heads/a/b', 'refs/heads/a', 'refs/remotes/o/HEAD', 'refs/tags/t'])
      expect([r, await refSha(at, r)]).toEqual([r, ask('rev-parse', '-q', '--verify', r)])
    for (const r of ['HEAD', 'refs/remotes/o/HEAD'])
      expect([r, await symRef(at, r)]).toEqual([r, ask('symbolic-ref', '-q', r)])
  }
  git('init', '-q', '-b', 'main')
  await same(dir)
  git('commit', '-q', '--allow-empty', '-m', 'one')
  git('tag', '-am', 't', 't')
  git('update-ref', 'refs/remotes/o/main', 'HEAD')
  git('symbolic-ref', 'refs/remotes/o/HEAD', 'refs/remotes/o/main')
  git('worktree', 'add', '-q', '-b', 'a/b', wt)
  for (const at of [dir, wt]) await same(at)
  git('pack-refs', '--all')
  for (const at of [dir, wt]) await same(at)
  gitIn(wt)('commit', '-q', '--allow-empty', '-m', 'two') // loose again, over the packed one
  gitIn(dir)('checkout', '-q', '--detach')
  for (const at of [dir, wt]) await same(at)
  expect([await hasRef(wt, 'refs/heads/a/b'), await hasRef(wt, 'refs/heads/a')]).toEqual([true, false])
})

test('diff stat: renames name the new path; spaces, tabs and untracked files survive', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-git-'))
  temps.push(dir)
  const git = gitIn(dir)
  git('init', '-q')
  writeFileSync(join(dir, 'old.txt'), 'a\nb\nc\n')
  writeFileSync(join(dir, 'sp ace.txt'), 'x\n')
  writeFileSync(join(dir, 'tab\tname'), 'x\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  git('mv', 'old.txt', 'new.txt')
  writeFileSync(join(dir, 'new.txt'), 'a\nb\nc\nd\n')
  writeFileSync(join(dir, 'sp ace.txt'), 'x\ny\n')
  writeFileSync(join(dir, 'tab\tname'), 'x\ny\n')
  writeFileSync(join(dir, 'new\tone'), 'one\n')
  writeFileSync(join(dir, 'untracked.txt'), 'n\n')
  const d = await diffWorking(dir, await head(dir), tmpdir())
  expect(d.stat).toEqual([
    { path: 'new\tone', added: 1, removed: 0 },
    { path: 'new.txt', from: 'old.txt', added: 1, removed: 0 },
    { path: 'sp ace.txt', added: 1, removed: 0 },
    { path: 'tab\tname', added: 1, removed: 0 },
    { path: 'untracked.txt', added: 1, removed: 0 },
  ])
  expect(d.patch).toContain('rename from old.txt')
})

// A lockfile or generated file: its header alone (no hunks) and stat cut, so the reply stays small; once the total
// is spent, every later file too. The stat still counts every file's lines.
test('diff: a file past diffFileBytes, and files past diffBytes, are sent as their header alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-git-'))
  temps.push(dir)
  const git = gitIn(dir)
  git('init', '-q')
  for (const f of ['a.txt', 'big.lock', 'c.txt', 'd.txt']) writeFileSync(join(dir, f), 'x\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  writeFileSync(join(dir, 'a.txt'), 'y\n'.repeat(10))
  writeFileSync(join(dir, 'big.lock'), 'z\n'.repeat(5000))
  writeFileSync(join(dir, 'c.txt'), 'y\n'.repeat(10))
  writeFileSync(join(dir, 'd.txt'), 'w\n'.repeat(400))
  const saved = { ...limits }
  Object.assign(limits, { diffFileBytes: 2000, diffBytes: 1000 })
  try {
    const d = await diffWorking(dir, await head(dir), tmpdir())
    expect(d.stat.map((s) => [s.path, s.added, !!s.cut])).toEqual([
      ['a.txt', 10, false],
      ['big.lock', 5000, true],
      ['c.txt', 10, false],
      ['d.txt', 400, true],
    ])
    const parts = d.patch.split(/^(?=diff --git )/m)
    expect(parts.map((p) => /^@@/m.test(p))).toEqual([true, false, true, false])
    expect(parts[1]).toContain('+++ b/big.lock')
    expect(d.patch.length).toBeLessThan(1500)
  } finally {
    Object.assign(limits, saved)
  }
})

test("git.signing: commit.gpgsign, gpg.format and user.signingkey from the host's config", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-sign-'))
  temps.push(dir)
  const cfg = join(dir, 'gitconfig'),
    env = { GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' }
  writeFileSync(cfg, '')
  expect(await gitSigning(env)).toEqual({ on: false, format: 'openpgp', key: null })
  writeFileSync(cfg, '[commit]\n\tgpgsign = yes\n[gpg]\n\tformat = ssh\n[user]\n\tsigningkey = ~/.ssh/id_ed25519.pub\n')
  expect(await gitSigning(env)).toEqual({ on: true, format: 'ssh', key: '~/.ssh/id_ed25519.pub' })
})

test("turn diff: a rebase onto a moved base counts the turn's own edits only", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-git-'))
  temps.push(dir)
  const g = gitIn(dir)
  g('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.txt'), 'a\n')
  g('add', '.')
  g('commit', '-qm', 'init')
  g('checkout', '-qb', 'work')
  await checkpoint(dir, 's-1-start', tmpdir())
  // main moves elsewhere: another worktree
  const other = join(dir, '.git', 'other')
  g('worktree', 'add', '-q', other, 'main')
  const o = gitIn(other)
  const moved = (file: string) => {
    writeFileSync(join(other, file), 'from main\n')
    o('add', '.')
    o('commit', '-qm', 'main moved')
  }
  moved('base.txt')
  g('rebase', '-q', 'main')
  writeFileSync(join(dir, 'own.txt'), 'mine\n')
  await checkpoint(dir, 's-1-end', tmpdir())
  const paths = async (base?: string[]) =>
    (await diffRefs(dir, 's-1-start', 's-1-end', async () => base ?? [])).stat.map((d) => d.path)
  expect(await paths(['refs/heads/main'])).toEqual(['own.txt'])
  expect(await paths()).toEqual(['base.txt', 'own.txt']) // no base known: the plain diff
  // the turn still running: the same, against the working tree
  const from = await pastBase(dir, 'refs/duckdock-checkpoints/s-1-start', await head(dir), async () => [
    'refs/heads/main',
  ])
  expect((await statWorking(dir, from, tmpdir()))?.map((d) => d.path)).toEqual(['own.txt'])
  // DD-253: the turn's commits, its merge of a moved main too, stay its own once main has them
  g('add', '.')
  g('commit', '-qm', 'own (work): it')
  moved('base2.txt')
  g('merge', '-q', '--no-edit', 'main')
  await checkpoint(dir, 's-1-end', tmpdir())
  o('merge', '-q', '--ff-only', 'work')
  expect(await paths(['refs/heads/main'])).toEqual(['own.txt'])
  // main moved on top of them and came back: the base's file stays out
  moved('base3.txt')
  g('merge', '-q', '--ff-only', 'main')
  await checkpoint(dir, 's-1-end', tmpdir())
  expect(await paths(['refs/heads/main'])).toEqual(['own.txt'])
  // on main itself: a pull's files are the base's, a commit's the turn's
  g('checkout', '-q', '--detach')
  o('checkout', '-q', '-b', 'theirs')
  g('checkout', '-q', 'main')
  await checkpoint(dir, 's-2-start', tmpdir())
  moved('base4.txt')
  g('merge', '-q', '--ff-only', 'theirs')
  writeFileSync(join(dir, 'own2.txt'), 'mine\n')
  g('add', '.')
  g('commit', '-qm', 'on main')
  await checkpoint(dir, 's-2-end', tmpdir())
  expect(
    (await diffRefs(dir, 's-2-start', 's-2-end', async () => ['refs/heads/main'])).stat.map((d) => d.path),
  ).toEqual(['own2.txt'])
  // merge commits land the turn's branch, then one older than the turn's start: only the turn's file counts
  g('checkout', '-qb', 'work2')
  o('checkout', '-qb', 'old', 'main~2')
  moved('old.txt')
  o('checkout', '-q', 'main')
  await checkpoint(dir, 's-3-start', tmpdir())
  writeFileSync(join(dir, 'own3.txt'), 'mine\n')
  g('add', '.')
  g('commit', '-qm', 'own3')
  // main adds a file and takes it back, and old grows from between the two
  moved('gone.txt')
  o('checkout', '-q', 'old')
  o('merge', '-q', '--no-edit', 'main')
  o('checkout', '-q', 'main')
  o('revert', '--no-edit', 'HEAD')
  o('merge', '-q', '--no-ff', '--no-edit', 'work2')
  o('merge', '-q', '--no-ff', '--no-edit', 'old')
  g('merge', '-q', '--ff-only', 'main')
  await checkpoint(dir, 's-3-end', tmpdir())
  const third = await diffRefs(dir, 's-3-start', 's-3-end', async () => ['refs/heads/main'])
  expect(third.stat.map((d) => d.path)).toEqual(['own3.txt'])
  // DD-254: a squash of the turn's branch, between two commits of others, and the turn goes on from main
  g('checkout', '-qb', 'work4')
  await checkpoint(dir, 's-4-start', tmpdir())
  for (const file of ['own4.txt', 'own5.txt']) {
    writeFileSync(join(dir, file), 'mine\n')
    g('add', '.')
    g('commit', '-qm', file)
  }
  moved('before.txt')
  o('merge', '-q', '--squash', 'work4')
  o('commit', '-qm', 'squashed')
  moved('after.txt')
  g('reset', '-q', '--hard', 'main')
  await checkpoint(dir, 's-4-end', tmpdir())
  const fourth = await diffRefs(dir, 's-4-start', 's-4-end', async () => ['refs/heads/main'])
  expect(fourth.stat.map((d) => d.path)).toEqual(['own4.txt', 'own5.txt'])
  // a commit of others on the same file, which the turn merged, is no squash of the turn's; nor is one it picked
  await checkpoint(dir, 's-5-start', tmpdir())
  writeFileSync(join(dir, 'theirs.txt'), 'mine\n')
  g('add', '.')
  g('commit', '-qm', 'try')
  g('revert', '--no-edit', 'HEAD')
  moved('theirs.txt')
  moved('picked.txt')
  await Bun.sleep(1100) // git's times have whole seconds
  g('cherry-pick', 'main')
  g('merge', '-q', '--no-edit', 'main')
  await checkpoint(dir, 's-5-end', tmpdir())
  const fifth = await diffRefs(dir, 's-5-start', 's-5-end', async () => ['refs/heads/main'])
  expect(fifth.stat).toEqual([])
})
