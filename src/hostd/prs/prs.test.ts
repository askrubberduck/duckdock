import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { listPrs } from '../../forges/gh.ts'
import { git } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import type { Project, PullRequest, Result, Session, SessionEvent, Workspace, WorkspaceStatus } from '../../protocol.ts'
import {
  addCommit,
  cleanup,
  client,
  commit,
  ghFixture,
  mainRepo,
  PR_VIEWS,
  prOrigin,
  prView,
  realTemp,
  start,
  until,
  waitStatus,
} from '../hostd-harness.ts'

afterEach(cleanup)

const gh = ghFixture()

const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t']

// gh's --json shape of an open PR.
const ghPr = (number: number, head: string, base: string, o: object = {}) => ({
  number,
  title: `pr ${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  author: { login: 'me' },
  headRefName: head,
  baseRefName: base,
  isDraft: false,
  isCrossRepository: false,
  reviewDecision: '',
  statusCheckRollup: [],
  mergeStateStatus: 'CLEAN',
  updatedAt: '2026-10-01T00:00:00Z',
  ...o,
})

const hostd = async () => client((await start(await realTemp())).path)

type Hostd = Awaited<ReturnType<typeof hostd>>

const statusOf = async (call: Hostd['call'], id: string) =>
  (await call<Session[]>('session.list')).find((s) => s.id === id)?.status

// A trusted project whose setup/teardown append to marks, with a run script; scripts run in plain sh.
async function scripted(call: Hostd['call'], src: string) {
  const marks = join(await realTemp(), 'marks')
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(
    join(src, '.duckdock/settings.toml'),
    `[scripts]\nsetup = "echo setup >> ${marks}"\nteardown = "echo teardown >> ${marks}"\nrun.hi = { command = "echo hi", default = true }\n`,
  )
  await call('settings.setHost', { patch: { shell: '/bin/sh' } })
  const p = await call<Project>('project.add', { path: src })
  await call('project.setTrust', { project: p.id, mode: 'trusted' })
  return { p, marks: () => (existsSync(marks) ? readFileSync(marks, 'utf8') : '') }
}

test('gh output not of its shape fails naming the field; absent optional fields still map', async () => {
  const d = await realTemp()
  await gh({ open: [ghPr(1, 'a', 'main', { headRefName: 5 })] })
  await expect(listPrs(d, {})).rejects.toThrow('gh pr list[0].headRefName must be a string')
  await gh({ open: [{ number: 2, headRefName: 'b', baseRefName: 'main' }] })
  expect(await listPrs(d, {})).toMatchObject([
    { number: 2, title: '', author: '', review: null, checks: null, mergeable: 'unknown' },
  ])
})

test("listPrs: GitHub's stack entries go onto their PRs; a repository without stacks leaves them off", async () => {
  const d = await realTemp()
  const entry = (number: number, position: number) => ({
    number,
    stackEntry: { position, stack: { number: 30, size: 2, baseRefName: 'main' } },
  })
  const open = [ghPr(21, 'b', 'a'), ghPr(22, 'c', 'main')]
  const merged = [{ ...ghPr(20, 'a', 'main'), mergedAt: '2026-12-01T00:00:00Z' }]
  await gh({
    open,
    merged,
    graphql: {
      data: { repository: { open: { nodes: [entry(21, 2), { number: 22 }] }, merged: { nodes: [entry(20, 1)] } } },
    },
  })
  const prs = await listPrs(d, {})
  expect(prs.map((p) => [p.number, p.stack?.position ?? null])).toEqual([
    [21, 2],
    [22, null],
    [20, 1],
  ])
  expect(prs[0]!.stack).toEqual({ number: 30, position: 2, size: 2, base: 'main' })
  await gh({ open, merged, graphqlFail: true }) // GHES without stacks
  expect((await listPrs(d, {})).map((p) => [p.number, p.stack])).toEqual([
    [21, undefined],
    [22, undefined],
    [20, undefined],
  ])
})

test("pr.list: maps gh's fields, caches per project, refresh refetches", async () => {
  const src = await mainRepo()
  const log = await gh({
    open: [
      ghPr(7, 'feat-a', 'main', {
        reviewDecision: 'APPROVED',
        statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }],
      }),
      ghPr(8, 'feat-b', 'feat-a', {
        isDraft: true,
        mergeStateStatus: 'DIRTY',
        statusCheckRollup: [{ state: 'PENDING' }],
      }),
    ],
    merged: [
      {
        number: 5,
        title: 'old',
        url: 'u',
        author: { login: 'x' },
        headRefName: 'old',
        baseRefName: 'main',
        isCrossRepository: false,
        updatedAt: 't',
        mergedAt: '2026-09-01T00:00:00Z',
      },
    ],
  })
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const r = await call<Result<'pr.list'>>('pr.list', { project: p.id })
  expect(r.error).toBeUndefined()
  expect(r.prs.map((x) => [x.number, x.state, x.checks, x.review, x.draft, x.mergeable])).toEqual([
    [7, 'open', 'fail', 'approved', false, 'clean'],
    [8, 'open', 'pending', null, true, 'conflict'],
    [5, 'merged', null, null, false, 'unknown'],
  ])
  expect(r.prs[0]).toMatchObject({
    author: 'me',
    head: 'feat-a',
    base: 'main',
    crossRepo: false,
  } satisfies Partial<PullRequest>)
  expect(r.prs[2]!.mergedAt).toBe('2026-09-01T00:00:00Z')
  expect(log().length).toBe(3)
  const [a, b] = await Promise.all([call('pr.list', { project: p.id }), call('pr.list', { project: p.id })])
  expect(a).toEqual(r)
  expect(b).toEqual(r)
  expect(log().length).toBe(3)
  await call('pr.list', { project: p.id, refresh: true })
  expect(log().length).toBe(6)
  expect(log().map((x) => x.slice(0, 4))).toContainEqual(['pr', 'list', '--state', 'merged'])
})

test('pr.list: gh missing or logged out is an error result, never a throw', async () => {
  const src = await mainRepo()
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  process.env.PATH = '/usr/bin:/bin'
  expect(await call('pr.list', { project: p.id })).toMatchObject({
    prs: [],
    error: 'gh not found on this host; install GitHub CLI',
  })
  await gh({})
  process.env.FAKE_GH_AUTH = 'none'
  expect(await call('pr.list', { project: p.id, refresh: true })).toMatchObject({
    prs: [],
    error: 'gh is not logged in; run `gh auth login` on this host',
  })
  await expect(call('pr.list', { project: 'nope' })).rejects.toThrow(/no project/)
})

test('workspace.create {pr}: same-repo head tracks origin, fork as pr/<n>, occupied heads refused or jumped to', async () => {
  const { src } = await prOrigin()
  const log = await gh(PR_VIEWS)
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w7 = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', pr: 7 })
  expect(w7).toMatchObject({ name: 'pr-7', branch: 'feat-b' })
  expect((await call<WorkspaceStatus>('workspace.status', { id: w7.id })).branch).toBe('feat-b')
  expect((await git(w7.dir, ['rev-parse', '--abbrev-ref', '@{u}'])).trim()).toBe('origin/feat-b')
  expect(w7.baseBranch).toBe('feat-a')

  const again = await call('workspace.create', { project: p.id, mode: 'worktree', pr: 7 })
  expect(again).toMatchObject({ id: w7.id, existing: true })
  expect((await call<Workspace[]>('workspace.list')).length).toBe(1)

  const w8 = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', pr: 8 })
  expect(w8.branch).toBe('pr/8')
  expect(readFileSync(join(w8.dir, 'f.txt'), 'utf8')).toBe('f.txt\n')
  expect(await git(w8.dir, ['rev-parse', '--abbrev-ref', '@{u}']).catch(() => 'none')).toBe('none')

  await expect(call('workspace.create', { project: p.id, mode: 'worktree', pr: 11 })).rejects.toThrow(
    `branch main is checked out in ${src}`,
  )
  await expect(call('workspace.create', { project: p.id, mode: 'worktree', pr: 10 })).rejects.toThrow(
    'PR #10 is merged',
  )
  const views = () => log().filter((a) => a[1] === 'view').length
  const before = views()
  for (const pr of [-1, 0, 1.5, '7'])
    await expect(call('workspace.create', { project: p.id, mode: 'worktree', pr })).rejects.toThrow(/positive integer/)
  expect(views()).toBe(before)
  await expect(call('workspace.create', { project: p.id, mode: 'worktree', pr: 9 })).rejects.toThrow(
    'invalid branch name "-x"',
  )
  await expect(call('workspace.create', { project: p.id, mode: 'worktree', pr: 7, branch: 'x' })).rejects.toThrow(
    /no branch/,
  )

  // A branch only on origin tracks it (before: a new branch off HEAD, no upstream).
  const wr = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'feat-r' })
  expect((await git(wr.dir, ['rev-parse', '--abbrev-ref', '@{u}'])).trim()).toBe('origin/feat-r')
  expect(readFileSync(join(wr.dir, 'r.txt'), 'utf8')).toBe('r.txt\n')

  for (const w of [w7, w8, wr]) await call('workspace.remove', { id: w.id })
  expect((await git(src, ['branch', '--format=%(refname:short)'])).split('\n').filter(Boolean).sort()).toEqual([
    'feat-b',
    'feat-r',
    'main',
    'pr/8',
  ])
})

test("project.branches: local and origin's; fetch picks up new ones; a failed fetch still lists", async () => {
  const { src, seed } = await prOrigin()
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const r = await call<Result<'project.branches'>>('project.branches', { project: p.id })
  expect(r.local).toEqual(['main'])
  expect(r.remote.sort()).toEqual(['feat-a', 'feat-b', 'feat-r', 'main'])
  await git(seed, ['checkout', '-qb', 'late', 'main'])
  await addCommit(seed, 'late.txt')
  await git(seed, ['push', '-q', 'origin', 'late'])
  const f = await call<Result<'project.branches'>>('project.branches', { project: p.id, fetch: true })
  expect(f.error).toBeUndefined()
  expect(f.remote).toContain('late') // order: committer date, all within this second here
  await git(src, ['remote', 'set-url', 'origin', join(src, 'nowhere')])
  const bad = await call<Result<'project.branches'>>('project.branches', { project: p.id, fetch: true })
  expect(bad.error).toBeString()
  expect(bad.remote).toContain('late')
})

test('archive keeps branch, chats and uncommitted work; restore brings them back in the same dir', async () => {
  const src = await mainRepo()
  await addCommit(src, 'keep.txt')
  await addCommit(src, 'gone.txt')
  const { call } = await hostd()
  const { p, marks } = await scripted(call, src)
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  await until(() => marks() === 'setup\n', 5000, 'setup ran')
  const s = await call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'one',
  })
  await waitStatus({ call }, s.id, 'idle', 5000)
  writeFileSync(join(w.dir, 'keep.txt'), 'edited\n')
  rmSync(join(w.dir, 'gone.txt'))
  writeFileSync(join(w.dir, 'new.txt'), 'new\n')
  const status = async () => (await git(w.dir, ['status', '--porcelain'])).split('\n').filter(Boolean).sort()
  const before = await status()
  expect(before).toEqual([' D gone.txt', ' M keep.txt', '?? fake.txt', '?? new.txt'])

  const a = await call<Workspace>('workspace.archive', { id: w.id })
  expect(a.archivedAt).toBeNumber()
  expect(a.port).toBeUndefined()
  expect(existsSync(w.dir)).toBe(false)
  expect(await git(src, ['rev-parse', '--verify', '-q', `refs/heads/${w.branch}`])).toBeTruthy()
  expect(marks()).toBe('setup\nteardown\n')
  expect((await call<Session[]>('session.list')).map((x) => [x.id, x.workspace.archivedAt])).toEqual([
    [s.id, a.archivedAt],
  ])
  expect(
    (await call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).some((e) => e.type === 'turn_end'),
  ).toBe(true)
  await expect(call('session.send', { session: s.id, text: 'x' })).rejects.toThrow(/archived; restore it first/)
  await expect(call('session.create', { workspace: w.id, agent: 'claude' })).rejects.toThrow(/archived/)
  await expect(call('script.run', { workspace: w.id })).rejects.toThrow(/archived/)
  await expect(call('workspace.archive', { id: w.id })).rejects.toThrow(/archived already/)

  const r = await call<Workspace>('workspace.restore', { id: w.id })
  expect(r).toMatchObject({ id: w.id, dir: w.dir, branch: w.branch })
  expect(r.archivedAt).toBeUndefined()
  expect(r.port).toBeNumber()
  expect(await status()).toEqual(before)
  expect(readFileSync(join(w.dir, 'keep.txt'), 'utf8')).toBe('edited\n')
  expect(await git(src, ['for-each-ref', 'refs/duckdock-checkpoints/archive-*'])).toBe('')
  await until(() => marks() === 'setup\nteardown\nsetup\n', 5000, 'setup ran again')
  expect(await call('script.run', { workspace: w.id })).toMatchObject({ name: 'hi', running: true })
  await call('session.send', { session: s.id, text: 'two' })
  await until(
    async () =>
      (await statusOf(call, s.id)) === 'idle' && readFileSync(join(w.dir, 'fake.txt'), 'utf8') === 'one\ntwo\n',
    5000,
    'chat resumed',
  )
})

test('restore finishes a restore that died half way: worktree added, or saved work already put back', async () => {
  const src = await mainRepo()
  await addCommit(src, 'keep.txt')
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  writeFileSync(join(w.dir, 'keep.txt'), 'edited\n')
  const saved = `refs/duckdock-checkpoints/archive-${w.id}`
  for (const applied of [false, true]) {
    await call('workspace.archive', { id: w.id })
    // what the dead restore got done
    await git(src, ['worktree', 'add', w.dir, w.branch!])
    if (applied) await git(w.dir, ['read-tree', '-u', '-m', `${saved}^{tree}`])
    const r = await call<Workspace>('workspace.restore', { id: w.id })
    expect(r.archivedAt).toBeUndefined()
    expect((await git(w.dir, ['status', '--porcelain'])).trim()).toBe('M keep.txt')
    expect((await git(src, ['for-each-ref', '--format=%(refname)', saved])).trim()).toBe(applied ? saved : '') // kept dirty: the ref stays
  }
})

test('archive: busy refused unless force; restore of a deleted branch; folder refused; archive and remove serialize', async () => {
  const src = await mainRepo()
  const { call, notes } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  const s = await call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'ask',
    prompt: 'wait',
  })
  await waitStatus({ call }, s.id, 'needs-approval', 5000)
  await expect(call('workspace.archive', { id: w.id })).rejects.toThrow(
    'workspace busy: 1 chat(s) working; pass force to archive anyway',
  )
  await call('workspace.archive', { id: w.id, force: true })
  expect(await statusOf(call, s.id)).toBe('idle')
  await git(src, ['branch', '-D', w.branch!])
  await expect(call('workspace.restore', { id: w.id })).rejects.toThrow(`branch ${w.branch} no longer exists`)

  const f = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  await expect(call('workspace.archive', { id: f.id })).rejects.toThrow(/folder workspace/)
  await expect(call('workspace.restore', { id: f.id })).rejects.toThrow(/folder workspace/)

  const w2 = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  expect(
    await Promise.all([call('workspace.archive', { id: w2.id }), call('workspace.remove', { id: w2.id })]),
  ).toMatchObject([{ id: w2.id }, {}])
  expect((await call<Workspace[]>('workspace.list')).map((x) => x.id).sort()).toEqual([w.id, f.id].sort())
  expect(existsSync(w2.dir)).toBe(false)
  await Bun.sleep(20)
  expect(notes.filter((n) => n.method === 'workspaceRemoved').length).toBe(1)
  await call('workspace.remove', { id: w.id }) // archived rows remove too
  expect((await call<Workspace[]>('workspace.list')).map((x) => x.id)).toEqual([f.id])
})

test("workspace.switch: checks out a PR's head in place; chats are told; refusals leave the tree alone", async () => {
  const { src } = await prOrigin()
  await gh(PR_VIEWS)
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'dd-a' })
  const s = await call<Session>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'one',
  })
  await waitStatus({ call }, s.id, 'idle', 5000)
  await git(w.dir, ['add', '-A'])
  await commit(w.dir, "A's work")

  const sw = await call<Workspace>('workspace.switch', { id: w.id, pr: 7 })
  expect(sw).toMatchObject({ id: w.id, branch: 'feat-b', dir: w.dir, baseBranch: 'feat-a' })
  expect((await call<Workspace[]>('workspace.list'))[0]!.branch).toBe('feat-b')
  expect((await call<WorkspaceStatus>('workspace.status', { id: w.id })).branch).toBe('feat-b')
  expect((await call('workspace.diff', { id: w.id })).stat.map((d: { path: string }) => d.path)).toEqual(['b.txt'])
  const evs = await call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(evs.at(-1)).toMatchObject({ type: 'branch_switch', from: 'dd-a', to: 'feat-b' })
  expect(await call('workspace.switch', { id: w.id, pr: 7 })).toMatchObject({ id: w.id, branch: 'feat-b' }) // already there

  await call('session.send', { session: s.id, text: 'two' })
  await waitStatus({ call }, s.id, 'idle', 5000)
  const told = (await call<SessionEvent[]>('session.events', { session: s.id, since: evs.length })).filter(
    (e) => e.type === 'assistant_text' || e.type === 'user',
  )
  expect(told.map((e) => (e as { text: string }).text)).toEqual([
    'two',
    'echo: [duckdock: workspace switched from branch dd-a to feat-b; files changed]\n\ntwo',
  ])
  await git(w.dir, ['checkout', '-q', '--', '.'])
  await call('session.send', { session: s.id, text: 'three' })
  await waitStatus({ call }, s.id, 'idle', 5000)
  expect(
    (await call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast(
      (e) => e.type === 'assistant_text',
    ),
  ).toMatchObject({ text: 'echo: three' })

  // Dirty: refused untouched; force saves a checkpoint and switches.
  const other = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'dd-c' })
  expect(await call('workspace.switch', { id: other.id, branch: 'feat-b' })).toMatchObject({
    id: w.id,
    existing: true,
  })
  writeFileSync(join(other.dir, 'README.md'), 'changed\n')
  await expect(call('workspace.switch', { id: other.id, branch: 'feat-r' })).rejects.toMatchObject({
    kind: 'dirty',
    message: 'uncommitted changes; commit or archive first',
  })
  expect((await git(other.dir, ['symbolic-ref', '--short', 'HEAD'])).trim()).toBe('dd-c')
  expect(readFileSync(join(other.dir, 'README.md'), 'utf8')).toBe('changed\n')
  await call('workspace.switch', { id: other.id, branch: 'feat-r', force: true })
  expect((await git(other.dir, ['symbolic-ref', '--short', 'HEAD'])).trim()).toBe('feat-r')
  expect((await git(other.dir, ['rev-parse', '--abbrev-ref', '@{u}'])).trim()).toBe('origin/feat-r')
  expect(
    await git(src, ['for-each-ref', '--format=%(refname)', `refs/duckdock-checkpoints/switch-${other.id}-*`]),
  ).toMatch(/switch-/)

  // A rebase under way: refused even with force. A working chat: refused.
  const gitDir = (await git(other.dir, ['rev-parse', '--absolute-git-dir'])).trim()
  mkdirSync(join(gitDir, 'rebase-merge'))
  await expect(call('workspace.switch', { id: other.id, branch: 'feat-a', force: true })).rejects.toThrow(
    /rebase is under way/,
  )
  rmSync(join(gitDir, 'rebase-merge'), { recursive: true })
  const asking = await call<Session>('session.create', {
    workspace: other.id,
    agent: 'claude',
    permission: 'ask',
    prompt: 'wait',
  })
  await waitStatus({ call }, asking.id, 'needs-approval', 5000)
  await expect(call('workspace.switch', { id: other.id, branch: 'feat-a' })).rejects.toThrow(
    'workspace busy: 1 chat(s) working',
  )
  await expect(call('workspace.switch', { id: other.id })).rejects.toThrow('pass branch or pr')

  // A slash command goes alone; the switch note waits for the next plain message.
  await call('workspace.switch', { id: w.id, branch: 'dd-a', force: true })
  const before = (await call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).length
  await call('session.send', { session: s.id, text: '/review x' })
  const echoes = async () =>
    (await call<SessionEvent[]>('session.events', { session: s.id, since: before })).flatMap((e) =>
      e.type === 'assistant_text' ? [e.text] : [],
    )
  await until(async () => (await echoes()).length === 1 && (await statusOf(call, s.id)) === 'idle', 5000, 'command')
  await call('session.send', { session: s.id, text: 'next' })
  await until(async () => (await echoes()).length === 2 && (await statusOf(call, s.id)) === 'idle', 5000, 'note')
  expect(await echoes()).toEqual([
    'echo: /review x',
    'echo: [duckdock: workspace switched from branch feat-b to dd-a; files changed]\n\nnext',
  ])

  // Neither the branch a workspace left nor the one it took is deleted with it.
  for (const x of [w, other]) await call('workspace.remove', { id: x.id, force: true }) // other's chat awaits approval
  const branches = (await git(src, ['branch', '--format=%(refname:short)'])).split('\n').filter(Boolean)
  expect(branches).toEqual(expect.arrayContaining(['dd-a', 'feat-b', 'dd-c', 'feat-r']))
  // Only uncommitted work the removal saved is left (the chats' fake.txt).
  expect(
    (await git(src, ['for-each-ref', '--format=%(refname)', 'refs/duckdock-checkpoints/']))
      .split('\n')
      .filter(Boolean)
      .every((r) => /\/removed-/.test(r)),
  ).toBe(true)
}, 30_000) // ~5 s alone, many git calls: past 15 s under the parallel run

test("autoArchiveOnMerge: a clean, idle workspace on a merged PR's branch is archived; dirty ones get a notice; merged before it was created: kept; off: nothing", async () => {
  const { src } = await prOrigin()
  const merged = (number: number, head: string, mergedAt = 't') => ({
    number,
    title: 't',
    url: 'u',
    author: { login: 'x' },
    headRefName: head,
    baseRefName: 'main',
    isCrossRepository: false,
    updatedAt: 't',
    mergedAt,
  })
  await gh({
    open: [],
    merged: [merged(7, 'feat-b'), merged(9, 'feat-r'), merged(3, 'feat-old', '2020-01-01T00:00:00Z')],
  })
  const { call, notes } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const clean = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'feat-b' })
  const messy = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'feat-r' })
  writeFileSync(join(messy.dir, 'wip.txt'), 'wip\n')
  await call('workspace.create', { project: p.id, mode: 'worktree', branch: 'feat-old' }) // a reused name
  const archived = async () => (await call<Workspace[]>('workspace.list')).filter((w) => w.archivedAt).map((w) => w.id)

  await call('pr.list', { project: p.id })
  await Bun.sleep(300)
  expect(await archived()).toEqual([])

  await call('settings.setLocal', { project: p.id, patch: { autoArchiveOnMerge: true } })
  await call('pr.list', { project: p.id }) // a cache hit: no fetch, no check
  await Bun.sleep(300)
  expect(await archived()).toEqual([])
  await call('pr.list', { project: p.id, refresh: true })
  await until(async () => (await archived()).length, 5000, 'archived')
  expect(await archived()).toEqual([clean.id])
  expect(await git(src, ['rev-parse', '--verify', '-q', 'refs/heads/feat-b'])).toBeTruthy()
  await until(() => notes.some((n) => n.method === 'notice'), 5000, 'notice')
  expect(notes.filter((n) => n.method === 'notice').map((n) => n.params)).toEqual([
    { workspace: messy.id, text: 'PR #9 merged; not archived: uncommitted changes' },
  ])
  await expect(call('settings.setLocal', { project: p.id, patch: { autoArchiveOnMerge: 'yes' } })).rejects.toThrow(
    /true or false/,
  )
})

test('autoArchiveOnMerge with no client listing PRs: hostd polls; a gh failure is logged once', async () => {
  const saved = { ...limits }
  Object.assign(limits, { prPollMs: 100, prsTtl: 0 })
  const warn = console.warn
  const warns: string[] = []
  console.warn = (s: string) => void warns.push(s)
  try {
    const { src } = await prOrigin()
    const log = await gh({
      open: [],
      merged: [
        {
          number: 7,
          title: 't',
          url: 'u',
          author: { login: 'x' },
          headRefName: 'feat-b',
          baseRefName: 'main',
          isCrossRepository: false,
          updatedAt: 't',
          mergedAt: 't',
        },
      ],
    })
    process.env.FAKE_GH_AUTH = 'none'
    const { call } = await hostd()
    const p = await call<Project>('project.add', { path: src })
    const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'feat-b' })
    await Bun.sleep(300)
    expect(log()).toEqual([]) // off: gh never runs
    await call('settings.setLocal', { project: p.id, patch: { autoArchiveOnMerge: true } })
    await until(() => log().length >= 6, 5000, 'three failing polls')
    expect(warns.filter((s) => s.includes('PR poll'))).toEqual([
      `duckdock hostd: PR poll of ${p.name}: gh is not logged in; run \`gh auth login\` on this host`,
    ])
    delete process.env.FAKE_GH_AUTH
    await until(
      async () => (await call<Workspace[]>('workspace.list')).find((x) => x.id === w.id)?.archivedAt,
      5000,
      'archived',
    )
  } finally {
    console.warn = warn
    Object.assign(limits, saved)
  }
})

test('pr.view: the PR in full (checks: runs and statuses: state, times, link, Actions; notes; threads), cached as pr.list; pr.ready, pr.merge and pr.edit run gh and drop the caches', async () => {
  const src = await mainRepo()
  const log = await gh({
    open: [ghPr(8, 'feat-b', 'main', { isDraft: true })],
    view: {
      8: {
        title: 'Fix it',
        author: { login: 'me', name: 'Me' },
        createdAt: '2026-10-01T00:00:00Z',
        body: 'Fixes **it**.',
        labels: [{ id: 'LA_1', name: 'bug', description: '', color: 'd73a4a' }],
        reviewRequests: [
          { __typename: 'User', login: 'cat' },
          { __typename: 'Team', name: 'core', slug: 'core' },
        ],
        latestReviews: [
          { author: { login: 'bob' }, state: 'APPROVED' },
          { author: { login: 'cat' }, state: 'COMMENTED' }, // asked again since
          { author: { login: 'dan' }, state: 'DISMISSED' },
        ],
        commits: [
          {
            oid: 'a'.repeat(40),
            messageHeadline: 'Start it',
            committedDate: '2026-09-30T00:00:00Z',
            authors: [{ email: 'me@x', id: 'U_1', login: 'me', name: 'Me' }],
          },
          {
            oid: 'b'.repeat(40),
            messageHeadline: 'Fix it',
            committedDate: '2026-09-30T01:00:00Z',
            authors: [{ email: 'g@x', id: '', login: '', name: 'Git Only' }],
          },
        ],
        files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
        statusCheckRollup: [
          {
            __typename: 'CheckRun',
            name: 'test',
            status: 'COMPLETED',
            conclusion: 'SUCCESS',
            startedAt: '2026-10-01T00:00:00Z',
            completedAt: '2026-10-01T00:02:00Z',
            detailsUrl: 'https://ci/1',
          },
          {
            __typename: 'CheckRun',
            name: 'lint',
            status: 'IN_PROGRESS',
            conclusion: '',
            startedAt: '2026-10-01T00:00:00Z',
            completedAt: '0001-01-01T00:00:00Z',
          },
          // cancelled, then run again: left out
          {
            __typename: 'CheckRun',
            name: 'e2e',
            workflowName: 'CI',
            status: 'COMPLETED',
            conclusion: 'CANCELLED',
            startedAt: '2026-09-30T00:00:00Z',
          },
          {
            __typename: 'CheckRun',
            name: 'e2e',
            workflowName: 'CI',
            status: 'COMPLETED',
            conclusion: 'FAILURE',
            startedAt: '2026-10-01T00:00:00Z',
            completedAt: '2026-10-01T00:00:06Z',
            detailsUrl: 'https://github.com/o/r/actions/runs/11/job/22',
          },
          // the same job for another event: it hides no failure
          {
            __typename: 'CheckRun',
            name: 'e2e',
            workflowName: 'CI',
            status: 'COMPLETED',
            conclusion: 'SUCCESS',
            startedAt: '2026-10-01T00:00:01Z',
          },
          { __typename: 'CheckRun', name: 'deploy', status: 'COMPLETED', conclusion: 'SKIPPED' },
          { __typename: 'StatusContext', context: 'ci/legacy', state: 'PENDING', targetUrl: 'https://ci/2' },
          {
            __typename: 'CheckRun',
            name: 'odd',
            status: 'COMPLETED',
            conclusion: 'SUCCESS',
            detailsUrl: 'javascript:alert(1)',
          },
        ],
        // listed oldest first, as gh does
        comments: [{ id: 'IC_1', author: { login: 'ann' }, body: 'Looks close.', createdAt: '2026-10-01T00:05:00Z' }],
        reviews: [
          { id: 'PRR_1', author: { login: 'bob' }, body: '', state: 'APPROVED', submittedAt: '2026-10-01T00:10:00Z' },
          { author: { login: 'dan' }, body: 'Moot now.', state: 'DISMISSED', submittedAt: '2026-10-01T00:12:00Z' },
          { author: { login: 'cat' }, body: '', state: 'COMMENTED', submittedAt: '2026-10-01T00:20:00Z' }, // a thread's
          { author: { login: 'eve' }, body: 'Draft.', state: 'PENDING', submittedAt: null },
        ],
      },
    },
    graphql: {
      data: {
        viewer: { login: 'me' },
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [
                {
                  id: 'PRRT_1',
                  isResolved: false,
                  isOutdated: true,
                  path: 'src/a.ts',
                  line: null,
                  comments: {
                    nodes: [
                      {
                        id: 'PRRC_1',
                        author: { login: 'cat' },
                        createdAt: '2026-10-01T00:20:00Z',
                        body: 'Why?',
                        diffHunk: '@@ -1 +1 @@\n-a\n+b',
                      },
                      { id: 'PRRC_2', author: { login: 'me' }, createdAt: '2026-10-01T00:21:00Z', body: 'See #7.' },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    },
  })
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const v = await call<Result<'pr.view'>>('pr.view', { project: p.id, number: 8 })
  expect(v.error).toBeUndefined()
  expect(v).toMatchObject({
    title: 'Fix it',
    author: 'me',
    createdAt: '2026-10-01T00:00:00Z',
    body: 'Fixes **it**.',
    labels: [{ name: 'bug', color: 'd73a4a' }],
    // the latest review of each login; a request reads requested; a dismissed review drops
    reviewers: [
      { login: 'bob', state: 'approved' },
      { login: 'cat', state: 'requested' },
      { login: 'core', state: 'requested' },
    ],
    // oldest first; a commit by no GitHub login: its git author's name
    commits: [
      { sha: 'a'.repeat(40), headline: 'Start it', author: 'me', at: '2026-09-30T00:00:00Z' },
      { sha: 'b'.repeat(40), headline: 'Fix it', author: 'Git Only', at: '2026-09-30T01:00:00Z' },
    ],
    files: [{ path: 'src/a.ts', added: 3, removed: 1 }],
    threads: [
      {
        id: 'PRRT_1',
        path: 'src/a.ts',
        hunk: '@@ -1 +1 @@\n-a\n+b',
        resolved: false,
        outdated: true,
        comments: [
          { id: 'PRRC_1', author: 'cat', at: '2026-10-01T00:20:00Z', body: 'Why?' },
          { id: 'PRRC_2', author: 'me', at: '2026-10-01T00:21:00Z', body: 'See #7.' },
        ],
      },
    ],
    viewer: 'me',
  })
  expect(v.threads[0]).not.toHaveProperty('line') // an outdated thread has no line
  expect(v.checks).toEqual([
    {
      name: 'test',
      state: 'pass',
      startedAt: '2026-10-01T00:00:00Z',
      completedAt: '2026-10-01T00:02:00Z',
      url: 'https://ci/1',
    },
    { name: 'lint', state: 'pending', startedAt: '2026-10-01T00:00:00Z' },
    {
      name: 'e2e',
      state: 'fail',
      startedAt: '2026-10-01T00:00:00Z',
      completedAt: '2026-10-01T00:00:06Z',
      url: 'https://github.com/o/r/actions/runs/11/job/22',
      actions: true,
    },
    { name: 'e2e', state: 'pass', startedAt: '2026-10-01T00:00:01Z' },
    { name: 'deploy', state: 'skipped' },
    { name: 'ci/legacy', state: 'pending', url: 'https://ci/2' },
    { name: 'odd', state: 'pass' }, // only http(s) links are kept
  ])
  // pending, dismissed and a thread's bodiless review drop; newest first
  expect(v.notes).toEqual([
    { kind: 'review', id: 'PRR_1', author: 'bob', at: '2026-10-01T00:10:00Z', body: '', review: 'approved' },
    { kind: 'comment', id: 'IC_1', author: 'ann', at: '2026-10-01T00:05:00Z', body: 'Looks close.' },
  ])
  expect(log().length).toBe(2)
  expect(log()).toContainEqual([
    'pr',
    'view',
    '8',
    '--json',
    'title,author,createdAt,body,labels,reviewRequests,latestReviews,statusCheckRollup,comments,reviews,commits,files',
  ])
  expect(
    log()
      .find((a) => a[0] === 'api')
      ?.slice(0, 8),
  ).toEqual(['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', 'n=8'])
  await call('pr.view', { project: p.id, number: 8 })
  expect(log().length).toBe(2) // cached
  await call('pr.list', { project: p.id })
  const n = log().length

  expect(await call('pr.ready', { project: p.id, number: 8 })).toEqual({})
  expect(log().at(-1)).toEqual(['pr', 'ready', '8'])
  await call('pr.view', { project: p.id, number: 8 })
  await call('pr.list', { project: p.id })
  expect(log().length).toBe(n + 1 + 5) // ready, then a fresh view (pr view + threads) and listing (open, merged, stacks)

  expect(await call('pr.merge', { project: p.id, number: 8 })).toEqual({})
  expect(log().at(-1)).toEqual(['pr', 'merge', '8', '--squash'])
  await call('pr.list', { project: p.id })
  expect(log().length).toBe(n + 6 + 1 + 3) // merge, then a fresh listing
  expect(await call('pr.mergeStack', { project: p.id, number: 8 })).toEqual({})
  expect(log().at(-1)).toEqual(['stack', 'merge', '8', '--yes', '--squash'])

  // the body goes on stdin, not in an argument
  await call('pr.view', { project: p.id, number: 8 })
  expect(await call('pr.edit', { project: p.id, number: 8, title: 'Fix it all', body: '-x\nmore' })).toEqual({})
  expect(log().at(-1)).toEqual(['pr', 'edit', '8', '--title', 'Fix it all', '--body-file', '-'])
  expect(readFileSync(`${process.env.FAKE_GH_LOG}.in`, 'utf8')).toBe('-x\nmore')
  const m = log().length
  await call('pr.view', { project: p.id, number: 8 })
  expect(log().length).toBe(m + 2) // fetched fresh
  expect(await call('pr.comment', { project: p.id, number: 8, body: '--admin $(x)' })).toEqual({})
  expect(log().at(-1)).toEqual(['pr', 'comment', '8', '--body-file', '-'])
  expect(readFileSync(`${process.env.FAKE_GH_LOG}.in`, 'utf8')).toBe('--admin $(x)')
  await expect(call('pr.edit', { project: p.id, number: 8 })).rejects.toThrow('title, body or base must be given')
  // a stack layer retargeted onto the layer below
  expect(await call('pr.edit', { project: p.id, number: 8, base: 'low' })).toEqual({})
  expect(log().at(-1)).toEqual(['pr', 'edit', '8', '--base', 'low'])

  expect(await call('pr.view', { project: p.id, number: 99 })).toMatchObject({
    title: '',
    body: '',
    reviewers: [],
    checks: [],
    notes: [],
    threads: [],
    commits: [],
    files: [],
    viewer: '',
    error: 'no pull requests found for 99',
  })
  await expect(call('pr.ready', { project: p.id, number: 99 })).rejects.toThrow('no pull requests found for 99')
  await expect(call('pr.merge', { project: p.id, number: 99 })).rejects.toThrow('no pull requests found for 99')
  await expect(call('pr.edit', { project: p.id, number: 99, title: 'x' })).rejects.toThrow(
    'no pull requests found for 99',
  )
  await expect(call('pr.view', { project: p.id, number: -1 })).rejects.toThrow('number must be a positive integer')
})

test("pr.checkLog: the last 8 lines of gh run view --log-failed, by the check's job or run url; a url that is no CI job of the PR refused", async () => {
  const src = await mainRepo()
  const upstream = 'https://github.com/up/r/actions/runs/31/job/32'
  const job = (detailsUrl: string) => ({
    __typename: 'CheckRun',
    name: 'unit',
    status: 'COMPLETED',
    conclusion: 'FAILURE',
    detailsUrl,
  })
  const log = await gh({
    view: {
      8: { body: '', statusCheckRollup: [job('https://github.com/o/r/actions/runs/11/job/22'), job('https://ci/1')] },
      9: { body: '', statusCheckRollup: [job(upstream)] }, // a fork's PR: its jobs run in the upstream
    },
    log: Array.from({ length: 12 }, (_, i) => `test\tRun tests\tline ${i + 1}`).join('\n') + '\n\n',
  })
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const r = await call<Result<'pr.checkLog'>>('pr.checkLog', {
    project: p.id,
    number: 8,
    url: 'https://github.com/o/r/actions/runs/11/job/22',
  })
  expect(r.tail.split('\n')).toEqual(Array.from({ length: 8 }, (_, i) => `test\tRun tests\tline ${i + 5}`))
  expect(log().at(-1)).toEqual(['run', 'view', '--job', '22', '-R', 'o/r', '--log-failed'])
  await call('pr.checkLog', { project: p.id, number: 8, url: 'https://github.com/o/r/actions/runs/11' })
  expect(log().at(-1)).toEqual(['run', 'view', '11', '-R', 'o/r', '--log-failed'])
  await call('pr.checkLog', { project: p.id, number: 9, url: upstream })
  expect(log().at(-1)).toEqual(['run', 'view', '--job', '32', '-R', 'up/r', '--log-failed'])
  // another repository of the same login, another run, another PR's job, another CI: no log and no rerun of them
  const asked = () => log().filter((a) => a[0] === 'run').length
  const n = asked()
  for (const url of [
    'https://github.com/o/secret/actions/runs/11/job/22',
    'https://github.com/o/r/actions/runs/12',
    upstream,
    'https://ci/1',
  ])
    for (const m of ['pr.checkLog', 'pr.rerun'] as const) {
      const e = await call(m, { project: p.id, number: 8, url }).catch((x: Error) => x)
      expect(e).toMatchObject({ message: expect.stringContaining('not a CI job of this PR') })
    }
  expect(asked()).toBe(n)
})

test("pr.rerun: gh run rerun by the check's job or run url, else each failed Actions run once; a rerun check reads pending until GitHub starts it", async () => {
  const src = await mainRepo()
  const run = (name: string, conclusion: string, url: string, startedAt = '2026-10-01T00:00:00Z') => ({
    __typename: 'CheckRun',
    name,
    status: 'COMPLETED',
    conclusion,
    startedAt,
    completedAt: '2026-10-01T00:01:00Z',
    detailsUrl: url,
  })
  // two jobs named unit, in runs 11 and 12; rerunFail: gh refuses those runs
  const checks = (unitStart?: string, rerunFail: string[] = []) => ({
    rerunFail,
    view: {
      8: {
        body: '',
        statusCheckRollup: [
          run('unit', 'FAILURE', 'https://github.com/o/r/actions/runs/11/job/22', unitStart),
          run('lint', 'FAILURE', 'https://github.com/o/r/actions/runs/11/job/23'),
          run('e2e', 'FAILURE', 'https://github.com/o/r/actions/runs/12/job/31'),
          run('unit', 'FAILURE', 'https://github.com/o/r/actions/runs/12/job/32'),
          run('build', 'SUCCESS', 'https://github.com/o/r/actions/runs/11/job/24'),
          run('ext', 'FAILURE', 'https://ci/1'),
        ],
      },
    },
  })
  const log = await gh(checks())
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const states = async (refresh?: boolean) =>
    (await call<Result<'pr.view'>>('pr.view', { project: p.id, number: 8, refresh })).checks.map((c) => c.state)
  const reruns = () => log().filter((a) => a[0] === 'run' && a[1] === 'rerun')
  const fixture = (o: object) => writeFileSync(process.env.FAKE_GH_PRS!, JSON.stringify(o))

  // a job: only that job, not the other run's unit
  await call('pr.rerun', { project: p.id, number: 8, url: 'https://github.com/o/r/actions/runs/11/job/22' })
  expect(reruns()).toEqual([['run', 'rerun', '--job', '22', '-R', 'o/r']])
  expect(await states()).toEqual(['pending', 'fail', 'fail', 'fail', 'pass', 'fail']) // gh still shows the old attempt
  // a run: its failed jobs
  await call('pr.rerun', { project: p.id, number: 8, url: 'https://github.com/o/r/actions/runs/11' })
  expect(reruns().at(-1)).toEqual(['run', 'rerun', '11', '--failed', '-R', 'o/r'])
  expect(await states()).toEqual(['pending', 'pending', 'fail', 'fail', 'pass', 'fail'])
  await expect(call('pr.rerun', { project: p.id, number: 8, url: 'https://ci/1' })).rejects.toThrow(
    'not a CI job of this PR',
  )

  // every failed run once; run 12 refused: run 11's jobs still read pending, run 12's fail
  fixture(checks(undefined, ['12']))
  let n = reruns().length
  await expect(call('pr.rerun', { project: p.id, number: 8 })).rejects.toThrow('run 12 cannot be rerun')
  expect(reruns().slice(n)).toEqual([
    ['run', 'rerun', '11', '--failed', '-R', 'o/r'],
    ['run', 'rerun', '12', '--failed', '-R', 'o/r'],
  ])
  expect(await states()).toEqual(['pending', 'pending', 'fail', 'fail', 'pass', 'fail'])
  fixture(checks())
  n = reruns().length
  await call('pr.rerun', { project: p.id, number: 8 })
  expect(reruns().slice(n)).toEqual([
    ['run', 'rerun', '11', '--failed', '-R', 'o/r'],
    ['run', 'rerun', '12', '--failed', '-R', 'o/r'],
  ])
  expect(await states()).toEqual(['pending', 'pending', 'pending', 'pending', 'pass', 'fail'])
  // run 11's unit started its new attempt and failed: its real state
  fixture(checks('2026-10-01T00:30:00Z'))
  expect((await states(true))[0]).toBe('fail')

  // the listing says what the view says: a rerun pending in both, then a newer listing outdates the cached view
  const one = (conclusion: string, startedAt?: string) => {
    const statusCheckRollup = [run('unit', conclusion, 'https://github.com/o/r/actions/runs/11/job/22', startedAt)]
    return { open: [ghPr(8, 'feat-b', 'main', { statusCheckRollup })], view: { 8: { body: '', statusCheckRollup } } }
  }
  const listed = async (refresh?: boolean) =>
    (await call<Result<'pr.list'>>('pr.list', { project: p.id, refresh })).prs.map((x) => x.checks)
  fixture(one('FAILURE'))
  expect(await listed(true)).toEqual(['fail'])
  await call('pr.rerun', { project: p.id, number: 8 })
  expect(await states()).toEqual(['pending'])
  expect(await listed()).toEqual(['pending'])
  expect(await listed(true)).toEqual(['pending']) // gh still lists the old attempt
  fixture(one('SUCCESS', '2026-10-01T00:30:00Z'))
  expect(await listed(true)).toEqual(['pass'])
  expect(await states()).toEqual(['pass'])
})

test("workspace.diff base: vs where HEAD left a stack's lower branch or the default branch; uncommitted work counts", async () => {
  const { src } = await prOrigin()
  await gh(PR_VIEWS)
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', pr: 7 }) // feat-b on feat-a
  writeFileSync(join(w.dir, 'c.txt'), 'c\n')
  const paths = async (o: object) =>
    (await call('workspace.diff', { id: w.id, ...o })).stat.map((d: { path: string }) => d.path)
  expect(await paths({})).toEqual(['b.txt', 'c.txt'])
  expect(await paths({ base: 'feat-a' })).toEqual(['b.txt', 'c.txt'])
  expect(await paths({ base: 'main' })).toEqual(['a.txt', 'b.txt', 'c.txt'])
  await expect(call('workspace.diff', { id: w.id, base: 'nope' })).rejects.toThrow('no branch nope here or on origin')
  await expect(call('workspace.diff', { id: w.id, base: '--all' })).rejects.toThrow('invalid branch name')
})

test("workspace.diff pr: a merged PR's own changes, squashed or merged, its branch gone and HEAD past it; an open PR refused", async () => {
  const { src, seed } = await prOrigin()
  const sha = async (r: string) => (await git(seed, ['rev-parse', r])).trim()
  // #20 squashed onto main, #21 merged with a merge commit after main moved on; neither branch on origin.
  ;(await git(seed, ['checkout', '-qb', 's', 'main']), await addCommit(seed, 's.txt'))
  ;(await git(seed, ['checkout', '-qb', 'm', 'main']), await addCommit(seed, 'm.txt'))
  ;(await git(seed, ['checkout', '-q', 'main']),
    await git(seed, ['merge', '-q', '--squash', 's']),
    await commit(seed, 's (#20)'))
  const squash = await sha('HEAD')
  await addCommit(seed, 'c.txt')
  await git(seed, [...ident, 'merge', '-q', '--no-ff', '-m', 'merge #21', 'm'])
  const merge = await sha('HEAD')
  await addCommit(seed, 'release.txt')
  await git(seed, ['push', '-q', 'origin', 'main', 's:refs/pull/20/head', 'm:refs/pull/21/head'])
  const merged = (head: string, oid: string) => ({
    state: 'MERGED',
    headRefOid: head,
    mergeCommit: { oid },
    baseRefName: 'main',
  })
  await gh({
    view: { 7: prView('feat-b', 'feat-a'), 20: merged(await sha('s'), squash), 21: merged(await sha('m'), merge) },
  })
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'dd-p' })
  ;(await git(w.dir, ['fetch', '-q', 'origin']), await git(w.dir, ['checkout', '-q', '--detach', 'origin/main']))
  const paths = async (o: object) =>
    (await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id, ...o })).stat.map((d) => d.path)
  expect(await paths({})).toEqual([])
  expect(await paths({ pr: 20 })).toEqual(['s.txt']) // its head fetched from pull/20/head
  expect(await paths({ pr: 21 })).toEqual(['m.txt'])
  await expect(call('workspace.diff', { id: w.id, pr: 7 })).rejects.toThrow('PR #7 is open, not merged')
  for (const pr of [0, 1.5, '20'])
    await expect(call('workspace.diff', { id: w.id, pr })).rejects.toThrow('pr must be a positive integer')
  await expect(call('workspace.diff', { id: w.id, pr: 20, uncommitted: true })).rejects.toThrow('at most')
}, 30_000)

test('workspace.diff pr: a merged PR whose base branch is gone from origin, its merge commit fetched by sha', async () => {
  const { src, seed } = await prOrigin()
  const sha = async (r: string) => (await git(seed, ['rev-parse', r])).trim()
  // #22 merged into rel, then rel deleted on origin; the objects stay there, served by sha as GitHub does.
  ;(await git(seed, ['checkout', '-qb', 'rel', 'main']), await addCommit(seed, 'rel.txt'))
  ;(await git(seed, ['checkout', '-qb', 'x', 'rel']), await addCommit(seed, 'x.txt'))
  ;(await git(seed, ['checkout', '-q', 'rel']),
    await git(seed, [...ident, 'merge', '-q', '--no-ff', '-m', 'merge #22', 'x']))
  ;(await git(seed, ['push', '-q', 'origin', 'rel', 'x:refs/pull/22/head']),
    await git(seed, ['push', '-q', 'origin', ':rel']))
  const origin = (await git(seed, ['remote', 'get-url', 'origin'])).trim()
  await git(origin, ['config', 'uploadpack.allowAnySHA1InWant', 'true'])
  await gh({
    view: {
      22: { state: 'MERGED', headRefOid: await sha('x'), mergeCommit: { oid: await sha('rel') }, baseRefName: 'rel' },
    },
  })
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'dd-p' })
  const r = await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id, pr: 22 })
  expect(r.stat.map((d) => d.path)).toEqual(['x.txt'])
})

test("workspace.diff: the whole branch, uncommitted, or one commit; the branch's commits newest first; a folder on a branch is its branch", async () => {
  const src = await mainRepo()
  const { call } = await hostd()
  const p = await call<Project>('project.add', { path: src })
  const w = await call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', branch: 'dd-c' })
  for (const f of ['one', 'two'])
    (writeFileSync(join(w.dir, `${f}.txt`), `${f}\n`), await git(w.dir, ['add', '.']), await commit(w.dir, `add ${f}`))
  writeFileSync(join(w.dir, 'README.md'), 'edited\n')
  const paths = async (o: object) =>
    (await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id, ...o })).stat.map((d) => d.path)
  expect(await paths({})).toEqual(['README.md', 'one.txt', 'two.txt'])
  expect(await paths({ uncommitted: true })).toEqual(['README.md'])
  const { commits, at } = await call<Result<'workspace.diff'>>('workspace.diff', { id: w.id, uncommitted: true })
  expect(at).toBeUndefined() // no revert there
  expect(commits.map((c) => c.subject)).toEqual(['add two', 'add one'])
  expect(await paths({ commit: commits[0]!.sha })).toEqual(['two.txt'])
  expect(await paths({ commit: commits[1]!.sha.slice(0, 8) })).toEqual(['one.txt'])
  const other = (
    await git(src, ['commit-tree', '-m', 'x', (await git(src, ['rev-parse', 'HEAD^{tree}'])).trim()])
  ).trim() // in the repo, not on the branch
  for (const bad of [other, '--all', 'HEAD', '0'.repeat(40)])
    await expect(call('workspace.diff', { id: w.id, commit: bad })).rejects.toThrow(/^no commit .* on this branch/)
  await expect(call('workspace.diff', { id: w.id, commit: 7 })).rejects.toThrow('commit must be a string')
  await expect(call('workspace.diff', { id: w.id, commit: commits[0]!.sha, uncommitted: true })).rejects.toThrow(
    'one of base, commit, uncommitted, turn and pr at most',
  )

  // A folder on the default branch: what is not committed, its last commits; on another branch: that branch's own.
  const f = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  writeFileSync(join(src, 'x.txt'), 'x\n')
  const fd = async (o: object = {}) => call<Result<'workspace.diff'>>('workspace.diff', { id: f.id, ...o })
  expect((await fd()).stat.map((d) => d.path)).toEqual(['x.txt'])
  expect((await fd()).commits.map((c) => c.subject)).toEqual(['init'])
  ;(await git(src, ['checkout', '-qb', 'topic']), await git(src, ['add', '.']), await commit(src, 'add x'))
  writeFileSync(join(src, 'y.txt'), 'y\n')
  expect((await fd()).stat.map((d) => d.path)).toEqual(['x.txt', 'y.txt'])
  expect((await fd()).commits.map((c) => c.subject)).toEqual(['add x'])
  expect((await fd({ uncommitted: true })).stat.map((d) => d.path)).toEqual(['y.txt'])
}, 30_000)
