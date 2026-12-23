// A task on real git: one folder with a worktree of each of its repositories (workspace.create's mode task). Its
// refusals and rows are parity-cases.ts's.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Project, Result, Session, SessionEvent, Workspace } from '../protocol.ts'
import { git } from './git.ts'
import { cleanup, client, commit, realTemp, repo, start, until, waitStatus } from './hostd-harness.ts'
import { diffLimits } from './sessions-diff.ts'

const { delayMs } = diffLimits
beforeAll(() => void (diffLimits.delayMs = 50))
afterAll(() => void (diffLimits.delayMs = delayMs))
afterEach(cleanup)

async function acme() {
  const path = await realTemp()
  writeFileSync(join(path, 'AGENTS.md'), 'Ship both.\n')
  const dirs = {
    api: await repo({ 'a.txt': 'a\n', 'AGENTS.md': 'api rules\n' }, join(path, 'api')),
    web: await repo({ 'w.txt': 'w\n' }, join(path, 'services/web')),
  }
  const home = await realTemp()
  const c = await client((await start(home)).path)
  const add = async (p: string) => (await c.call<Project>('project.add', { path: p })).id
  const project = await add(path),
    repos = [await add(dirs.api), await add(dirs.web)]
  const make = (extra: object = {}) => c.call<Workspace>('workspace.create', { project, mode: 'task', repos, ...extra })
  const trees = async (t: Workspace) => {
    const all = (await c.call<Workspace[]>('workspace.list')).filter((w) => w.parent === t.id)
    return repos.map((r) => all.find((w) => w.projectId === r)!) as [Workspace, Workspace]
  }
  return { home, c, dirs, repos, make, trees }
}
const failed = (p: Promise<unknown>) =>
  p.then(
    () => 'no refusal',
    (e: Error) => e.message,
  )
const branches = (d: string) => git(d, ['branch', '--format=%(refname:short)'])

test("two tasks at once: each edits its own copies; an archive cut short goes on, and restore brings both repositories' work back", async () => {
  const { c, dirs, make, trees } = await acme()
  const [one, two] = await Promise.all([make(), make()])
  const [api, web] = await trees(one)
  expect([api.dir, web.dir]).toEqual([join(one.dir, 'api'), join(one.dir, 'services/web')])
  expect([api.branch, web.branch]).toEqual([`duckdock/${one.name}`, `duckdock/${one.name}`])
  expect(readFileSync(join(one.dir, 'AGENTS.md'), 'utf8')).toMatch(/^Ship both\.\n\n.*\n\n- api\/AGENTS\.md\n$/)

  const s = await c.call<Session>('session.create', { workspace: one.id, agent: 'claude', permission: 'bypass' })
  await c.call('session.send', { session: s.id, text: '!edit go' })
  const ask = await until(async () =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).find((e) => e.type === 'question'),
  )
  writeFileSync(join(api.dir, 'a.txt'), 'edited\n')
  rmSync(join(web.dir, 'w.txt'))
  writeFileSync(join(web.dir, 'new.txt'), 'new\n')
  // the turn's changes, running and ended: each repository's under its folder in the task
  const turn = () => c.call<Result<'workspace.diff'>>('workspace.diff', { id: one.id, sessionId: s.id, turn: 1 })
  const paths = ['api/a.txt', 'services/web/new.txt', 'services/web/w.txt']
  const running = await turn()
  await c.call('session.answer', { session: s.id, id: ask.id, answers: [['yes']] })
  await waitStatus(c, s.id, 'idle')
  const ended = await turn()
  for (const d of [running, ended]) expect(d.stat.map((x) => x.path)).toEqual(paths)
  expect(ended.patch).toContain('diff --git a/services/web/new.txt b/services/web/new.txt')
  // the turn's end counts the lines of each worktree
  await until(async () => (await trees(one)).every((w) => w.diff?.added === 1))
  const [api2, web2] = await trees(two)
  expect([readFileSync(join(api2.dir, 'a.txt'), 'utf8'), existsSync(join(web2.dir, 'new.txt'))]).toEqual(['a\n', false])

  // web's checkpoint cannot be written: api is archived, the task is not; the next archive ends it
  const block = join(dirs.web, `.git/refs/duckdock-checkpoints/archive-${web.id}.lock`)
  writeFileSync(block, '')
  expect(await failed(c.call('workspace.archive', { id: one.id }))).not.toBe('no refusal')
  expect((await trees(one)).map((w) => !!w.archivedAt)).toEqual([true, false])
  expect(existsSync(join(web.dir, 'new.txt'))).toBe(true)
  expect(await failed(c.call('session.send', { session: s.id, text: 'go' }))).toMatch(/archive it again/)
  rmSync(block)
  await c.call('workspace.archive', { id: one.id })
  expect([existsSync(api.dir), existsSync(web.dir), existsSync(api2.dir)]).toEqual([false, false, true])

  await c.call('workspace.restore', { id: one.id })
  const status = async (d: string) => (await git(d, ['status', '--porcelain'])).trimEnd()
  expect([await status(api.dir), await status(web.dir)]).toEqual([' M a.txt', ' D w.txt\n?? new.txt'])
  await c.call('session.send', { session: s.id, text: 'again' })
  await waitStatus(c, s.id, 'idle')
  // a repository that an agent cloned beside them: nothing is removed, forced too, till it is moved out
  const cloned = join(one.dir, 'tools/lib')
  await git(one.dir, ['clone', '-q', dirs.web, cloned])
  for (const gone of [
    c.call('workspace.remove', { id: one.id, force: true }),
    c.call('project.remove', { id: one.projectId, force: true }),
  ])
    expect(await failed(gone)).toContain(cloned)
  expect([existsSync(api.dir), (await c.call<Session[]>('session.list')).length]).toEqual([true, 1])
  rmSync(cloned, { recursive: true })
  await c.call('workspace.remove', { id: one.id })
  expect([existsSync(one.dir), existsSync(two.dir)]).toEqual([false, true])
  expect(await branches(dirs.web)).not.toContain(one.name)
})

test("a repository that fails takes the whole task back, and leaves the branches and worktrees that are not the task's", async () => {
  const { home, c, dirs, repos, make } = await acme()
  await git(dirs.api, ['branch', 'duckdock/pay'])
  const own = await c.call<Workspace>('workspace.create', { project: repos[1], mode: 'worktree', name: 'pay' })
  const before = [await branches(dirs.api), await branches(dirs.web)]
  expect(await failed(make({ name: 'pay' }))).toBe("web: branch duckdock/pay is workspace pay's")
  expect((await c.call<Workspace[]>('workspace.list')).map((w) => w.id)).toEqual([own.id])
  expect([await branches(dirs.api), await branches(dirs.web)]).toEqual(before)
  expect(await git(dirs.api, ['worktree', 'list'])).not.toContain(join(home, 'wt'))
  expect(existsSync(own.dir)).toBe(true)
  // web's hook fails after git made the branch and the worktree
  writeFileSync(join(dirs.web, '.git/hooks/post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  expect(await failed(make({ name: 'hooked' }))).toMatch(/^web: /)
  expect([await branches(dirs.api), await branches(dirs.web)]).toEqual(before)
  expect((await git(dirs.web, ['worktree', 'list'])).trim().split('\n')).toHaveLength(2) // web's own and pay's
})

test('an op in one worktree holds the chats of its task', async () => {
  const { c, dirs, make, trees } = await acme()
  const task = await make(),
    [api] = await trees(task)
  const s = await c.call<Session>('session.create', { workspace: task.id, agent: 'claude', permission: 'bypass' })
  // a pull that runs till the test lets it end
  const origin = await realTemp(),
    gate = join(origin, 'go')
  await git(origin, ['clone', '-q', '--bare', dirs.api, 'o.git'])
  await git(api.dir, ['remote', 'add', 'origin', join(origin, 'o.git')])
  await git(api.dir, ['push', '-q', '-u', 'origin', 'HEAD'])
  await commit(api.dir, 'mine', '--allow-empty')
  await git(api.dir, [
    'config',
    'remote.origin.uploadpack',
    `sh -c 'until [ -e "${gate}" ]; do sleep 0.02; done; git-upload-pack "$0"'`,
  ])
  const pull = c.call('workspace.git', { id: api.id, op: 'pull' })
  const held = await failed(c.call('session.send', { session: s.id, text: 'go' }))
  writeFileSync(gate, '')
  await pull
  expect(held).toMatch(/try again/)
  await c.call('session.send', { session: s.id, text: 'go' })
  await waitStatus(c, s.id, 'idle')
})
