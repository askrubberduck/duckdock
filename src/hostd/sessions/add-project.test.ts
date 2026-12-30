import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { git } from '../../node/git.ts'
import { isKind, type Project, type Result } from '../../protocol.ts'
import { cleanup, client, fakeGh, repo, start, temp } from '../hostd-harness.ts'

afterEach(cleanup)
const { ghCalls, ghFile, ghReset } = fakeGh()
const SECRET = 'tok-s3cr3t-7731'

// A hostd whose host env holds a secret and a git identity (none: no identity at all).
async function rig(identity = true) {
  const home = await temp()
  const cfg = join(home, 'gitconfig')
  writeFileSync(cfg, identity ? '[user]\n\tname = t\n\temail = t@t\n' : '')
  const c = await client((await start(home)).path)
  await c.call('secret.set', { name: 'GH', value: SECRET })
  await c.call('settings.setHost', {
    patch: { env: { GH_TOKEN: '${secret:GH}', GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' } },
  })
  ghReset()
  return { c, dir: await temp() }
}
const fails = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('resolved')
    },
    (e: Error) => e,
  )

test('fs.mkdir: makes one folder in an existing one, refuses one there, a missing parent and ../x', async () => {
  const { c, dir } = await rig()
  expect(await c.call('fs.mkdir', { path: join(dir, 'a') })).toEqual({ path: realpathSync(join(dir, 'a')) })
  await expect(c.call('fs.mkdir', { path: join(dir, 'a') })).rejects.toThrow(/exists already/)
  await expect(c.call('fs.mkdir', { path: join(dir, 'no', 'b') })).rejects.toThrow(/no such directory/)
  await expect(c.call('fs.mkdir', { path: '../x' })).rejects.toThrow(/absolute/)
  await expect(c.call('fs.mkdir', { path: `${dir}/a/..` })).rejects.toThrow(/folder name/)
  c.close()
})

test('project.clone: owner/repo by gh, a URL by git; an option for a URL and an existing path are refused; a failed one removes its folder alone', async () => {
  const { c, dir } = await rig()
  const p = await c.call<Project>('project.clone', { url: 'me/app', path: join(dir, 'app') })
  expect(p).toMatchObject({ path: realpathSync(join(dir, 'app')), git: true })
  expect(ghCalls()).toEqual([`repo clone me/app ${join(dir, 'app')}`])
  const src = await repo()
  expect(await c.call<Project>('project.clone', { url: src, path: join(dir, 'b') })).toMatchObject({ git: true })
  expect(ghCalls()).toHaveLength(1) // not by gh
  await expect(c.call('project.clone', { url: src, path: join(dir, 'b') })).rejects.toThrow(/exists already/)
  await expect(c.call('project.clone', { url: '--upload-pack=x', path: join(dir, 'x') })).rejects.toThrow(/git URL/)
  ghFile('clone-fail', `fatal: auth ${SECRET} refused`)
  const e = await fails(c.call('project.clone', { url: 'me/gone', path: join(dir, 'new', 'deep', 'gone') }))
  expect(e.message).toMatch(/auth/)
  expect(e.message).not.toContain(SECRET)
  expect(existsSync(join(dir, 'new', 'deep', 'gone'))).toBe(false)
  mkdirSync(join(dir, 'new', 'deep', 'sibling')) // another clone's, landed in the same parent meanwhile
  await expect(c.call('project.clone', { url: 'me/gone', path: join(dir, 'new', 'deep', 'gone') })).rejects.toThrow()
  expect(existsSync(join(dir, 'new', 'deep', 'sibling'))).toBe(true)
  await expect(c.call('project.clone', { url: join(src, 'nope'), path: join(dir, 'c') })).rejects.toThrow()
  expect(existsSync(join(dir, 'c'))).toBe(false)
  c.close()
})

test('project.clone: a github.com URL git cannot clone goes through gh; both failing say both', async () => {
  const { c, dir } = await rig()
  await c.call('settings.setHost', { patch: { env: { GIT_SSH_COMMAND: 'false' } } }) // no ssh to GitHub
  const p = await c.call<Project>('project.clone', { url: 'git@github.com:me/app.git', path: join(dir, 'app') })
  expect(p).toMatchObject({ git: true })
  expect(ghCalls()).toEqual([`repo clone github.com/me/app ${join(dir, 'app')}`])
  ghFile('clone-fail', 'fatal: gh refused')
  const e = await fails(c.call('project.clone', { url: 'git@github.com:me/gone.git', path: join(dir, 'gone') }))
  expect(e.message).toMatch(/Could not read from remote repository[\s\S]*gh refused/)
  expect(existsSync(join(dir, 'gone'))).toBe(false)
  c.close()
})

test('project.create: one empty commit on main and a project; refuses ../x, a path there and no git identity', async () => {
  const { c, dir } = await rig()
  const r = await c.call<Result<'project.create'>>('project.create', { name: 'fresh', parent: dir })
  const at = realpathSync(join(dir, 'fresh'))
  expect(r).toEqual({ project: expect.objectContaining({ path: at, git: true }) })
  expect((await git(at, ['log', '--format=%s %D'])).trim()).toBe('chore: init HEAD -> main')
  expect((await c.call<Project[]>('project.list')).map((x) => x.path)).toContain(at)
  await expect(c.call('project.create', { name: 'fresh', parent: dir })).rejects.toThrow(/exists already/)
  await expect(c.call('project.create', { name: '../x', parent: dir })).rejects.toThrow(/folder name/)
  c.close()
  const bare = await rig(false)
  await expect(bare.c.call('project.create', { name: 'x', parent: bare.dir })).rejects.toThrow(/user\.name/)
  expect(existsSync(join(bare.dir, 'x'))).toBe(false)
  bare.c.close()
})

test("project.create with forge: refused when the repo is there; made and pushed when not; gh's failure keeps the project", async () => {
  const { c, dir } = await rig()
  ghFile('repos', 'me/taken\n')
  await expect(
    c.call('project.create', { name: 'taken', parent: dir, forge: { kind: 'github', owner: 'me' } }),
  ).rejects.toThrow(/exists on GitHub/)
  expect(existsSync(join(dir, 'taken'))).toBe(false)
  const r = await c.call<Result<'project.create'>>('project.create', {
    name: 'new',
    parent: dir,
    forge: { kind: 'github', owner: 'me' },
  })
  expect(r.repo).toEqual({ url: 'https://github.com/me/new' })
  expect(ghCalls()).toContain(
    `repo create me/new --private --source=${realpathSync(join(dir, 'new'))} --remote=origin --push`,
  )
  ghFile('create-fail', `remote: token ${SECRET} rejected`)
  const f = await c.call<Result<'project.create'>>('project.create', {
    name: 'kept',
    parent: dir,
    forge: { kind: 'github', owner: 'me' },
  })
  expect(f.project.path).toBe(realpathSync(join(dir, 'kept')))
  expect(f.repo).toEqual({ error: expect.stringContaining('rejected') })
  expect(JSON.stringify(f)).not.toContain(SECRET)
  c.close()
})

test("forge.repos: the login and its orgs, the owner's repos; without gh kind gh, no secret", async () => {
  const { c } = await rig()
  ghFile('orgs', JSON.stringify([{ login: 'acme' }]))
  ghFile(
    'repo-list',
    JSON.stringify([
      { nameWithOwner: 'me/app', isPrivate: true, updatedAt: '2026-11-01T00:00:00Z', description: null },
    ]),
  )
  expect(await c.call('forge.repos', { forge: 'github' })).toEqual({
    owners: ['me', 'acme'],
    repos: [{ name: 'me/app', source: 'me/app', private: true, updatedAt: '2026-11-01T00:00:00Z', description: '' }],
  })
  expect(ghCalls()).toContain('repo list me --limit 200 --json nameWithOwner,isPrivate,updatedAt,description')
  await c.call('settings.setHost', { patch: { env: { GH_TOKEN: '${secret:GH}', PATH: '/usr/bin:/bin' } } })
  const e = await fails(c.call('forge.repos', { forge: 'github', owner: 'acme' }))
  expect(isKind(e, 'gh')).toBe(true)
  expect(e.message).not.toContain(SECRET)
  c.close()
})
