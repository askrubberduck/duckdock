import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { asWorkspaceId } from '../ids.ts'
import type { Project, Session, SessionEvent, Workspace, WorkspaceStatus } from '../protocol.ts'
import { cleanOrigin, git, originKey } from './git.ts'
import {
  cleanup,
  temp,
  repo,
  start,
  client,
  waitStatus,
  types,
  chat,
  commit,
  moveRig,
  dirtyTree,
  readBlob,
  sha256,
  carry,
  status,
  twoHosts,
} from './hostd-harness.ts'

afterEach(cleanup)

test('origin URLs: forms of one repo match, credentials are stripped', () => {
  const k = originKey('git@github.com:Me/r.git')
  expect(k).toBe('github.com/me/r')
  for (const u of ['https://github.com/me/r', 'https://tok:x@github.com/me/r.git/', 'ssh://git@github.com:22/me/r.git'])
    expect(originKey(u)).toBe(k)
  expect(originKey('/srv/git/r.git')).toBe('/srv/git/r')
  expect(originKey('git@github.com:me/other.git')).not.toBe(k)
  expect(cleanOrigin('https://user:ghp_secret@github.com/me/r.git')).toBe('https://github.com/me/r.git')
  expect(cleanOrigin('ssh://git:pw@host/me/r.git')).toBe('ssh://git@host/me/r.git')
  expect(cleanOrigin('git@github.com:me/r.git')).toBe('git@github.com:me/r.git')
})

test('workspace.export: thin bundle of the checkpoint, secret names, refusals; project.match', async () => {
  const { src, origin } = await moveRig()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree', { permission: 'ask' })
  const w = s.workspace
  await dirtyTree(w.dir)
  await c.call('settings.setHost', {
    patch: { env: { GH: '${secret:GH_TOKEN}' }, agents: { codex: { env: { K: 'x ${secret:OPENAI_KEY}' } } } },
  })
  for (const name of ['GH_TOKEN', 'OPENAI_KEY']) await c.call('secret.set', { name, value: `value-of-${name}` })

  await c.call('session.send', { session: s.id, text: 'x' })
  await waitStatus(c, s.id, 'needs-approval')
  await expect(c.call('workspace.export', { id: w.id })).rejects.toThrow(/busy: 1 chat/)
  await c.call('session.interrupt', { session: s.id })
  await waitStatus(c, s.id, 'idle')

  const r = await c.call('workspace.export', { id: w.id })
  const head = (await git(w.dir, ['rev-parse', 'HEAD'])).trim()
  expect(r.meta).toMatchObject({
    workspace: w.id,
    name: w.name,
    branch: w.branch,
    headSha: head,
    origin,
    ownsBranch: true,
    secretNames: ['GH_TOKEN', 'OPENAI_KEY'],
  })
  expect((await git(src, ['rev-parse', `${r.meta.checkpoint}^`])).trim()).toBe(head)
  const files = (await git(src, ['ls-tree', '-r', '--name-only', r.meta.checkpoint])).split('\n')
  expect(files).toContain('new.txt')
  expect(files).toContain('local.txt')
  expect(files).not.toContain('gone.txt')
  expect(files).not.toContain('.env')
  const bundle = await readBlob(c, r.bundle.token)
  expect({ size: bundle.length, sha256: sha256(bundle) }).toEqual({ size: r.bundle.size, sha256: r.bundle.sha256 })
  const f = join(await temp(), 'b.bundle')
  writeFileSync(f, bundle)
  const clone = await temp()
  await git(clone, ['clone', '-q', origin, '.'])
  await git(clone, ['bundle', 'verify', '-q', f]) // its prerequisites are in origin
  const empty = await temp()
  await git(empty, ['init', '-q'])
  await expect(git(empty, ['bundle', 'verify', f])).rejects.toThrow(/lacks|prerequisite/i) // thin
  const chats = JSON.parse((await readBlob(c, r.chats.token)).toString())
  expect(chats).toHaveLength(1)
  expect(chats[0]).toMatchObject({ id: s.id, agent: 'claude', permission: 'ask' })
  expect(types(chats[0].events)).toContain('approval_request')

  // A branch fully pushed and a clean tree still bundle: the checkpoint is always a new commit.
  const p = (await c.call<Project[]>('project.list'))[0]!
  const w2 = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
  await git(w2.dir, ['push', '-q', 'origin', `HEAD:refs/heads/${w2.branch}`])
  await git(src, ['fetch', '-q', 'origin'])
  const r2 = await c.call('workspace.export', { id: w2.id, chats: false })
  writeFileSync(f, await readBlob(c, r2.bundle.token))
  await git(clone, ['bundle', 'verify', '-q', f])
  expect(JSON.parse((await readBlob(c, r2.chats.token)).toString())).toEqual([])

  // A trusted project file that fails validation: no secret names, the export goes on.
  mkdirSync(join(src, '.duckdock'))
  writeFileSync(join(src, '.duckdock', 'settings.toml'), '[env]\nNODE_OPTIONS = "x"\n')
  await c.call('project.setTrust', { project: p.id, mode: 'trusted' })
  expect((await c.call('workspace.export', { id: w2.id })).meta.secretNames).toEqual([])

  await git(w2.dir, ['checkout', '-q', '--detach'])
  await expect(c.call('workspace.export', { id: w2.id })).rejects.toThrow(/detached HEAD/)
  const folder = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  await expect(c.call('workspace.export', { id: folder.id })).rejects.toThrow(/folder workspace/)
  await c.call('workspace.archive', { id: w.id })
  await expect(c.call('workspace.export', { id: w.id })).rejects.toThrow(/archived/)

  // project.match: by the approved origin, whatever its form; status shows origin without credentials.
  const match = async (o: string) => (await c.call<Project[]>('project.match', { origin: o })).map((x) => x.id)
  expect(await match(origin)).toEqual([p.id])
  await git(src, ['remote', 'set-url', 'origin', 'https://ci:tok12345@example.com/o/r.git'])
  expect([await match(origin), await match('git@example.com:o/r.git')]).toEqual([[p.id], []]) // till the human confirms
  await c.call('settings.approveOrigin', { project: p.id, now: 'https://example.com/o/r.git' })
  expect([await match(origin), await match('git@example.com:o/r.git')]).toEqual([[], [p.id]])
  expect((await c.call<WorkspaceStatus>('workspace.status', { id: w2.id })).origin).toBe('https://example.com/o/r.git')
  c.close()
})

test('project.clone: clones with the host env, adds the project, refuses an existing path', async () => {
  const { origin } = await moveRig()
  const server = await start(await temp())
  const c = await client(server.path)
  const dst = join(await temp(), 'r')
  const p = await c.call<Project>('project.clone', { url: origin, path: dst })
  expect(p).toMatchObject({ path: realpathSync(dst), git: true })
  await expect(c.call('project.clone', { url: origin, path: dst })).rejects.toThrow(/exists already/)
  await expect(c.call('project.clone', { url: '--upload-pack=x', path: join(dst, 'x') })).rejects.toThrow(/git URL/)
  await expect(c.call('project.clone', { url: join(origin, 'nope'), path: join(dst, '..', 'y') })).rejects.toThrow(
    /git clone|not|does not/i,
  )
  c.close()
})

test('projects report their origin (credentials stripped); a repo without one and a folder report null', async () => {
  const { origin } = await moveRig()
  const server = await start(await temp())
  const c = await client(server.path)
  const cloned = await c.call<Project>('project.clone', { url: origin, path: join(await temp(), 'r') })
  expect(cloned.origin).toBe(origin)
  const tok = await repo()
  await git(tok, ['remote', 'add', 'origin', 'https://ci:tok12345@example.com/o/r.git'])
  const bare = await c.call<Project>('project.add', { path: await repo() })
  const folder = await c.call<Project>('project.add', { path: await temp() })
  await c.call('project.add', { path: tok })
  const list = await c.call<Project[]>('project.list', {})
  expect(Object.fromEntries(list.map((x) => [x.path, x.origin]))).toEqual({
    [cloned.path]: origin,
    [realpathSync(tok)]: 'https://example.com/o/r.git',
    [bare.path]: null,
    [folder.path]: null,
  })
  c.close()
})

test('workspace.import: tree with a tracked deletion, chats with their events, transcript on the first send', async () => {
  const { a, b } = await twoHosts()
  const { src: other, origin } = await moveRig()
  const dst = await temp()
  await git(dst, ['clone', '-q', origin, '.']) // the same origin
  const pb = await b.call<Project>('project.add', { path: dst })
  writeFileSync(join(other, 'other.txt'), 'x\n')
  await git(other, ['add', '.'])
  await commit(other, 'only on a')
  await git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
  await git(other, ['fetch', '-q', 'origin'])
  const sa = await chat(a, other, 'worktree')
  // origin drops it again (a force-push): a still takes it for origin's, so its bundle leaves it out; b cannot fetch it
  await git(origin, ['update-ref', 'refs/heads/main', 'refs/heads/main~1'])
  await a.call('session.send', { session: sa.id, text: 'hello' })
  await waitStatus(a, sa.id, 'idle')
  const w = sa.workspace
  await dirtyTree(w.dir)
  const before = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })

  const r = await a.call('workspace.export', { id: w.id })
  // The thin bundle lacks prerequisites here even after fetching origin.
  const thin = await carry(a, b, r)
  await expect(b.call('workspace.import', { project: pb.id, ...thin, fromHost: 'a' })).rejects.toThrow(/^bundle: /)
  expect(await git(dst, ['for-each-ref', 'refs/duckdock-move'])).toBe('')
  await expect(b.call('blob.read', { token: thin.bundle.token, offset: 0 })).rejects.toThrow(/no such blob/)
  const full = await carry(a, b, await a.call('workspace.export', { id: w.id, full: true }))
  const wb = await b.call<Workspace>('workspace.import', { project: pb.id, ...full, fromHost: 'a' })
  expect(wb).toMatchObject({
    projectId: pb.id,
    name: w.name,
    branch: w.branch,
    movedFrom: { host: 'a', workspace: w.id },
  })
  expect(wb.archivedAt).toBeUndefined()
  expect(wb.port).toBeNumber()
  expect(await status(wb.dir)).toEqual(await status(w.dir))
  expect(await status(wb.dir)).toContain(' D gone.txt')
  expect(existsSync(join(wb.dir, 'gone.txt'))).toBe(false)
  expect(existsSync(join(wb.dir, '.env'))).toBe(false) // ignored files never travel
  expect((await git(wb.dir, ['rev-parse', 'HEAD'])).trim()).toBe(full.meta.headSha)
  expect(await git(dst, ['for-each-ref', 'refs/duckdock-move', 'refs/duckdock-checkpoints'])).toBe('')

  const [sb] = (await b.call<Session[]>('session.list')).filter((x) => x.workspace.id === wb.id)
  expect(sb).toMatchObject({
    status: 'idle',
    agentSessionId: null,
    movedFrom: { host: 'a', session: sa.id },
    title: 'hello',
  }) // titled by its first send on a
  expect(sb!.context).toBeUndefined()
  const evs = await b.call<SessionEvent[]>('session.events', { session: sb!.id, since: 0 })
  expect(evs.slice(0, -1).map(({ session: _, ...e }) => e)).toEqual(before.map(({ session: _, ...e }) => e))
  expect(evs.at(-1)).toMatchObject({ type: 'moved', fromHost: 'a', seq: before.length + 1 })

  await b.call('session.send', { session: sb!.id, text: 'next' })
  await waitStatus(b, sb!.id, 'idle')
  const once = readFileSync(join(wb.dir, 'fake.txt'), 'utf8')
  expect(once.match(/=== transcript /g)).toHaveLength(1)
  expect(once).toContain('HUMAN: hello')
  expect(once).toContain('[workspace moved here from host a]')
  await b.call('session.send', { session: sb!.id, text: 'third' })
  await waitStatus(b, sb!.id, 'idle')
  expect(readFileSync(join(wb.dir, 'fake.txt'), 'utf8')).toBe(`${once}third\n`)
  a.close()
  b.close()
})

test("workspace.import: what comes in is new text, redacted with this host's secrets: events, title, label, name", async () => {
  const { src, a, b, pb, bPath } = await twoHosts()
  const raw = '${secret:OTHER:1234567890}' // no secret on a; on b, TOKEN's value inside a placeholder of OTHER's name
  const project = await a.call<Project>('project.add', { path: src })
  const w = await a.call<Workspace>('workspace.create', {
    project: project.id,
    mode: 'worktree',
    name: `w-1234567890`,
  })
  const sa = await a.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
  await a.call('session.send', { session: sa.id, text: `say ${raw}` })
  await waitStatus(a, sa.id, 'idle')
  await a.call('session.rename', { session: sa.id, title: `t ${raw}` })
  await a.call('workspace.rename', { id: w.id, label: `l ${raw}` })
  await b.call('secret.set', { name: 'TOKEN', value: '1234567890' })
  await b.call('secret.set', { name: 'OTHER', value: 'other-value-12' })
  const wb = await b.call<Workspace>('workspace.import', {
    project: pb.id,
    ...(await carry(a, b, await a.call('workspace.export', { id: w.id, full: true }))),
    fromHost: 'a',
  })
  const [sb] = (await b.call<Session[]>('session.list')).filter((x) => x.workspace.id === wb.id)
  const evs = await b.call<SessionEvent[]>('session.events', { session: sb!.id, since: 0 })
  expect(sb!.title).toBe('t ${secret:OTHER:${secret:TOKEN}}')
  expect((await b.call<Workspace[]>('workspace.list')).find((x) => x.id === wb.id)).toMatchObject({
    name: 'w-${secret:TOKEN}',
    label: 'l ${secret:OTHER:${secret:TOKEN}}',
  })
  expect(evs.find((e) => e.type === 'user')).toMatchObject({ text: 'say ${secret:OTHER:${secret:TOKEN}}' })
  const db = new Database(join(dirname(bPath), 'state.db'), { readonly: true })
  expect(
    JSON.stringify([
      db.query('select * from events').all(),
      db.query('select * from sessions').all(),
      db.query('select name, label from workspaces').all(),
      evs,
    ]),
  ).not.toContain('1234567890')
  db.close()
  a.close()
  b.close()
})

test('workspace.import: a diverged branch is refused without a trace; rename and overwrite', async () => {
  const { src, a, b, dst, pb } = await twoHosts()
  const sa = await chat(a, src, 'worktree')
  const w = sa.workspace
  const br = w.branch!
  await dirtyTree(w.dir)
  await git(dst, ['checkout', '-q', '-b', br])
  writeFileSync(join(dst, 'theirs.txt'), 'x\n')
  await git(dst, ['add', '.'])
  await commit(dst, 'theirs')
  const theirs = (await git(dst, ['rev-parse', 'HEAD'])).trim()
  const go = async (extra: object = {}) =>
    b.call<Workspace>('workspace.import', {
      project: pb.id,
      ...(await carry(a, b, await a.call('workspace.export', { id: w.id }))),
      fromHost: 'a',
      ...extra,
    })

  await expect(go()).rejects.toThrow(/^diverged: branch /)
  await expect(go({ onDiverged: 'overwrite' })).rejects.toThrow(/checked out/) // dst has it checked out
  expect(await b.call('workspace.list')).toEqual([])
  expect(await git(dst, ['for-each-ref', 'refs/duckdock-move', 'refs/duckdock'])).toBe('')
  expect((await git(dst, ['rev-parse', br])).trim()).toBe(theirs)
  await git(dst, ['checkout', '-q', '-'])

  const renamed = await go({ onDiverged: 'rename' })
  expect(renamed.branch).toBe(`${br}-moved-1`)
  expect(await status(renamed.dir)).toEqual(await status(w.dir))
  expect((await git(dst, ['rev-parse', br])).trim()).toBe(theirs)

  const over = await go({ onDiverged: 'overwrite' })
  expect(over.branch).toBe(br)
  const saved = (
    await git(dst, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/duckdock/overwritten'])
  ).trim()
  expect(saved).toMatch(new RegExp(`^refs/duckdock/overwritten/${br}-\\d+ ${theirs}$`))
  expect((await git(dst, ['rev-parse', br])).trim()).toBe((await git(w.dir, ['rev-parse', 'HEAD'])).trim())
  a.close()
  b.close()
})

test('workspace.archive with expectTree/expectHead refuses a changed tree; movedTo until restore', async () => {
  const { src } = await moveRig()
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  const w = s.workspace
  await dirtyTree(w.dir)
  const { meta } = await c.call('workspace.export', { id: w.id })
  const expect_ = {
    expectTree: meta.tree,
    expectHead: meta.headSha,
    movedTo: { host: 'b', workspace: asWorkspaceId('beef0001') },
  }
  writeFileSync(join(w.dir, 'new.txt'), 'edited during the transfer\n')
  await expect(c.call('workspace.archive', { id: w.id, ...expect_ })).rejects.toThrow(/changed since it was exported/)
  writeFileSync(join(w.dir, 'new.txt'), 'untracked\n')
  await commit(w.dir, 'empty', '--allow-empty')
  await expect(c.call('workspace.archive', { id: w.id, ...expect_ })).rejects.toThrow(/changed since/) // same tree, new HEAD
  await git(w.dir, ['reset', '-q', '--soft', 'HEAD^'])
  const ws = (await c.call<Workspace[]>('workspace.list'))[0]!
  expect(ws.archivedAt).toBeUndefined()
  expect(existsSync(w.dir)).toBe(true)
  expect((await c.call<Session[]>('session.list'))[0]!.workspace.archivedAt).toBeUndefined()

  await c.call('session.send', { session: s.id, text: 'after the export' })
  await waitStatus(c, s.id, 'idle')
  await expect(c.call('workspace.archive', { id: w.id, expectSeqs: meta.lastSeqs })).rejects.toThrow(
    /went on since it was exported/,
  )
  const again = (await c.call('workspace.export', { id: w.id })).meta
  Object.assign(expect_, { expectTree: again.tree, expectHead: again.headSha, expectSeqs: again.lastSeqs })
  const archived = await c.call<Workspace>('workspace.archive', { id: w.id, ...expect_ })
  expect(archived.movedTo).toEqual(expect_.movedTo)
  expect(c.notes.some((n) => n.method === 'workspace' && n.params.movedTo?.workspace === 'beef0001')).toBe(true)
  expect((await c.call<Session[]>('session.list'))[0]!.workspace.movedTo).toEqual(expect_.movedTo)
  expect((await c.call<Workspace>('workspace.restore', { id: w.id })).movedTo).toBeUndefined()
  c.close()
})
