// A workspace carried between hosts: export, its blobs, import, move and copy, move back, the archive, restore
// and its checkpoints.
import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

import { fakeForks } from '../../adapters/fake.ts'
import { type HostCall, pullHost } from '../../archive.ts'
import { archiveRestore } from '../../client/archive/restore.ts'
import { type Call, copyChat, moveChat, moveLimits, moveWorkspace } from '../../client/move.ts'
import { cleanOrigin, git, originKey, tryGit } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import {
  ARCHIVE_BLOCK,
  type ArchiveFile,
  HostError,
  type Project,
  type Session,
  type SessionEvent,
  type Workspace,
  type WorkspaceStatus,
} from '../../protocol.ts'
import { asGroupId, asWorkspaceId } from '../../protocol/ids.ts'
import { MAX_LIVE } from '../blob.ts'
import { openDb } from '../db.ts'
import {
  caller,
  carry,
  chat,
  CL1,
  CL2,
  claudeTranscript,
  cleanup,
  client,
  commit,
  dirtyTree,
  moveRig,
  readBlob,
  repo,
  said,
  servers,
  sha256,
  start,
  status,
  temp,
  twoHosts,
  types,
  until,
  waitStatus,
  withClaudeDir,
} from '../hostd-harness.ts'
import { autoRef, dropAuto, restoreRef } from '../sessions/checkpoints.ts'
import { withVendorData } from '../usage/fixtures.ts'
import { restoreTrees } from './restore.ts'

afterEach(cleanup)

describe('origins', () => {
  test('origin URLs: forms of one repo match, credentials are stripped', () => {
    const k = originKey('git@github.com:Me/r.git')
    expect(k).toBe('github.com/me/r')
    for (const u of [
      'https://github.com/me/r',
      'https://tok:x@github.com/me/r.git/',
      'ssh://git@github.com:22/me/r.git',
    ])
      expect(originKey(u)).toBe(k)
    expect(originKey('/srv/git/r.git')).toBe('/srv/git/r')
    expect(originKey('git@github.com:me/other.git')).not.toBe(k)
    expect(cleanOrigin('https://user:ghp_secret@github.com/me/r.git')).toBe('https://github.com/me/r.git')
    expect(cleanOrigin('ssh://git:pw@host/me/r.git')).toBe('ssh://git@host/me/r.git')
    expect(cleanOrigin('git@github.com:me/r.git')).toBe('git@github.com:me/r.git')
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
})

describe('export and import', () => {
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
    expect((await c.call<WorkspaceStatus>('workspace.status', { id: w2.id })).origin).toBe(
      'https://example.com/o/r.git',
    )
    c.close()
  })

  test("export carries a chat's ${secret:…} env only; literal values stay and are named", async () => {
    const { src } = await moveRig()
    const c = await client((await start(await temp())).path)
    await c.call('secret.set', { name: 'TOK', value: 'tok-value-123' })
    const s = await chat(c, src, 'worktree', { env: { LIT: 'sk-pasted-key-123', REF: 'Bearer ${secret:TOK}' } } as any)
    const r = await c.call('workspace.export', { id: s.workspace.id })
    expect(r.meta).toMatchObject({ envDropped: ['LIT'], secretNames: ['TOK'], lastSeqs: { [s.id]: 0 } })
    const chats = JSON.parse((await readBlob(c, r.chats.token)).toString())
    expect(chats[0].opts.env).toEqual({ REF: 'Bearer ${secret:TOK}' })
    expect(JSON.stringify(chats)).not.toContain('sk-pasted')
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

  test('workspace.import: a baseBranch that is no branch is not taken (the default instead)', async () => {
    const { src, a, b, pb } = await twoHosts()
    const sa = await chat(a, src, 'worktree')
    const call = caller(a, b)
    const bent = ((host: string, method: string, params: any) =>
      call(
        host as never,
        method as never,
        (method === 'workspace.import' ? { ...params, meta: { ...params.meta, baseBranch: '-x' } } : params) as never,
      )) as Call
    const r = await moveWorkspace(bent, 'a', 'b', { workspace: sa.workspace.id, project: pb.id })
    expect((r as { workspace: Workspace }).workspace.baseBranch).toBeNull()
    a.close()
    b.close()
  })
})

describe('blobs', () => {
  test('blob.write / blob.read: chunked round trip, offsets, tokens, restart', async () => {
    const home = await temp()
    let server = await start(home)
    let c = await client(server.path)
    const data = crypto.getRandomValues(new Uint8Array(3 << 20))
    let token: string | undefined
    for (let off = 0; off < data.length; off += 1 << 20) {
      ;({ token } = await c.call('blob.write', {
        token,
        offset: off,
        data: Buffer.from(data.subarray(off, off + (1 << 20))).toString('base64'),
      }))
    }
    await expect(c.call('blob.write', { token, offset: 5, data: 'AA==' })).rejects.toThrow(/offset 5/)
    await expect(c.call('blob.read', { token: '../state.db', offset: 0 })).rejects.toThrow(/invalid blob token/)
    await expect(c.call('blob.write', { token: '../../x', offset: 0, data: '' })).rejects.toThrow(/invalid blob token/)
    expect(sha256(await readBlob(c, token!))).toBe(sha256(data))
    await expect(c.call('blob.read', { token, offset: 0 })).rejects.toThrow(/no such blob/) // gone after eof
    ;({ token } = await c.call('blob.write', { offset: 0, data: 'aGk=' }))
    c.close()
    await server.stop()
    server = await start(home)
    c = await client(server.path)
    await expect(c.call('blob.read', { token, offset: 0 })).rejects.toThrow(/no such blob/)
    c.close()
  })

  test('blob.write: a bad first write leaves no file; at most MAX_LIVE blobs at once', async () => {
    const home = await temp()
    const c = await client((await start(home)).path)
    const blobs = () =>
      require('node:fs')
        .readdirSync(join(home, 'tmp'))
        .filter((f: string) => f.startsWith('blob-')).length
    await expect(c.call('blob.write', { offset: 3, data: '' })).rejects.toThrow(/offset 0/)
    await expect(c.call('blob.write', { offset: 0, data: 5 })).rejects.toThrow(/base64/)
    expect(blobs()).toBe(0)
    for (let i = 0; i < MAX_LIVE; i++) await c.call('blob.write', { offset: 0, data: '' })
    await expect(c.call('blob.write', { offset: 0, data: '' })).rejects.toThrow(new RegExp(`${MAX_LIVE} blobs`))
    expect(blobs()).toBe(MAX_LIVE)
    c.close()
  })
})

describe('move and copy', () => {
  test('move: chats carried, source archived with movedTo, full bundle when the target lacks the base', async () => {
    const { a, b } = await twoHosts()
    const { src: other, origin } = await moveRig()
    const dst = await temp()
    await git(dst, ['clone', '-q', origin, '.']) // the same origin
    const pb = await b.call<Project>('project.add', { path: dst })
    writeFileSync(join(other, 'other.txt'), 'x\n')
    await git(other, ['add', '.'])
    await commit(other, 'only in the other origin')
    await git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
    await git(other, ['fetch', '-q', 'origin'])
    const sa = await chat(a, other, 'worktree')
    // origin drops it again (a force-push): a still takes it for origin's, so its bundle leaves it out; b cannot fetch it
    await git(origin, ['update-ref', 'refs/heads/main', 'refs/heads/main~1'])
    await a.call('session.send', { session: sa.id, text: 'hello' })
    await waitStatus(a, sa.id, 'idle')
    await dirtyTree(sa.workspace.dir)
    await a.call('settings.setHost', { patch: { env: { GH: '${secret:GH_TOKEN}' } } })
    const was = await status(sa.workspace.dir)
    const log: string[] = []
    const r = await moveWorkspace(caller(a, b), 'a', 'b', { workspace: sa.workspace.id, project: pb.id }, (l) =>
      log.push(l),
    )
    if (!('workspace' in r)) throw new Error('diverged')
    expect(r.missingSecrets).toEqual(['GH_TOKEN'])
    expect(log).toContain('b lacks commits the bundle builds on; sending the whole history')
    expect(log).toContain('missing on b: GH_TOKEN')
    expect(await status(r.workspace.dir)).toEqual(was)
    expect(sa.workspace.baseBranch).toBeString()
    expect(r.workspace.baseBranch).toBe(sa.workspace.baseBranch)
    const src = (await a.call<Workspace[]>('workspace.list'))[0]!
    expect(src).toMatchObject({ archivedAt: expect.any(Number), movedTo: { host: 'b', workspace: r.workspace.id } })
    expect(existsSync(sa.workspace.dir)).toBe(false)
    expect((await b.call<Session[]>('session.list')).map((s) => s.movedFrom)).toEqual([{ host: 'a', session: sa.id }])
    expect((await b.call<Workspace[]>('workspace.list')).find((w) => w.id === r.workspace.id)?.label).toBe('hello') // its first chat's, carried
    a.close()
    b.close()
  })

  // A copy is a move that keeps the source: a new workspace on its own branch there, the one chat up to seq, a forked
  // event naming the source host; its first send takes the transcript as text, never a native fork of a session that
  // lives on the source machine.
  // The copy is a new chat there: b's default permission, b's check of the model (refused: the agent's defaults), only
  // the env refs whose secrets b has (the rest reported).
  test('copy: one chat up to seq to a new workspace on another host; the source stays; a folder outside git and another origin are refused', async () => {
    const { src, a, b, pb } = await twoHosts()
    await a.call('secret.set', { name: 'ONLY_A', value: 'only-a-1234' })
    // fake-big has no effort "bogus": a has no cached listing to check it against, b has
    const sa = await chat(a, src, 'worktree', { model: 'fake-big', effort: 'bogus', env: { K: '${secret:ONLY_A}' } })
    await b.call('agent.models', { agent: 'claude', project: pb.id })
    await b.call('settings.setHost', { patch: { agents: { claude: { defaultPermission: 'ask' } } } })
    for (const text of ['one', 'two']) {
      await a.call('session.send', { session: sa.id, text })
      await waitStatus(a, sa.id, 'idle')
    }
    await dirtyTree(sa.workspace.dir)
    const evs = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })
    const cut = evs.find((e) => e.type === 'turn_end')!.seq // the first turn's end: a native fork would take it
    const named = (await a.call<Session[]>('session.list')).find((s) => s.id === sa.id)!.title
    const r = await copyChat(caller(a, b), 'a', 'b', {
      workspace: sa.workspace.id,
      session: sa.id,
      seq: cut,
      project: pb.id,
    })

    expect(await git(src, ['for-each-ref', 'refs/duckdock-checkpoints/'])).not.toContain(`move-${sa.workspace.id}`)
    expect(r.envDropped).toEqual(['K'])
    expect(r.missingSecrets).toContain('ONLY_A')
    expect(r.session).toMatchObject({ agent: 'claude', permission: 'ask' })
    expect(r.session.model).toBeUndefined()
    expect(r.session.effort).toBeUndefined()
    const there = await b.call<Workspace[]>('workspace.list')
    expect(there.map((w) => w.id)).toEqual([r.session.workspace.id])
    expect(there[0]!.branch).not.toBe(sa.workspace.branch)
    expect(there[0]!.movedFrom).toBeUndefined()
    expect(readFileSync(join(there[0]!.dir, 'local.txt'), 'utf8')).toBe('local\n')
    expect(readFileSync(join(there[0]!.dir, 'new.txt'), 'utf8')).toBe('untracked\n')
    expect((await b.call<Session[]>('session.list')).map((s) => s.id)).toEqual([r.session.id])
    const copied = await b.call<SessionEvent[]>('session.events', { session: r.session.id, since: 0 })
    const kept = evs.filter((e) => e.seq <= cut).map((e) => [e.seq, e.type])
    expect(copied.slice(0, kept.length).map((e) => [e.seq, e.type])).toEqual(kept)
    expect(copied.filter((e) => e.seq > cut).map((e) => e.type)).toEqual(['forked'])
    expect(copied.at(-1)).toMatchObject({
      type: 'forked',
      from: sa.id,
      at: cut,
      agent: 'claude',
      fromHost: 'a',
      title: named,
    })
    expect(copied.some((e) => e.type === 'moved')).toBe(false)

    const home = (await a.call<Workspace[]>('workspace.list')).find((w) => w.id === sa.workspace.id)!
    expect(home.archivedAt).toBeUndefined()
    expect(home.movedTo).toBeUndefined()
    expect(await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })).toEqual(evs)

    fakeForks.calls.length = 0
    await b.call('session.send', { session: r.session.id, text: 'three' }) // stored with its context once it returns
    const u = (await b.call<SessionEvent[]>('session.events', { session: r.session.id, since: 0 })).findLast(
      (e): e is Extract<SessionEvent, { type: 'user' }> => e.type === 'user',
    )!
    expect(u.text).toBe('three')
    expect(u.context).toStartWith('You continue a chat that claude')
    expect(u.native).toBeUndefined()
    expect(fakeForks.calls).toEqual([])

    const elsewhere = await b.call<Project>('project.add', { path: (await moveRig()).src })
    const from = (await a.call<Project[]>('project.list', {})).find((x) => x.id === sa.workspace.projectId)!.origin
    await expect(
      copyChat(caller(a, b), 'a', 'b', { workspace: sa.workspace.id, session: sa.id, seq: cut, project: elsewhere.id }),
    ).rejects.toThrow(
      `project ${elsewhere.name} here is ${elsewhere.approvedOrigin}, not ${from}; pick the project of that origin`,
    )

    const plain = await chat(a, await temp(), 'folder')
    await expect(
      copyChat(caller(a, b), 'a', 'b', { workspace: plain.workspace.id, session: plain.id, seq: 1, project: pb.id }),
    ).rejects.toThrow(`workspace ${plain.workspace.name} is not in git; a copy to another host takes a git repository`)
    a.close()
    b.close()
  })

  // A copy taken mid-turn, a message waiting at the cut, the source's agent off on the target, a chat that cannot be made.
  test('copy: mid-turn up to seq, the source going on; a waiting message closed; another agent; a failed chat rolled back', async () => {
    const { src, a: first, aHostd, b, pb } = await twoHosts()
    const sa = await chat(first, src, 'worktree', { permission: 'ask' })
    // A message waiting for its user, as session.start leaves one (sessions/peers.ts queue(), the same row), written
    // while a is down. Not through session.start itself: that call makes its own new chat on a ticket's worktree,
    // through a tracker and a calling agent's token, and this copy needs the waiting message in the chat it set up.
    first.close()
    await servers.splice(servers.indexOf(aHostd), 1)[0]!.stop()
    const db = openDb(dirname(aHostd.path))
    db.appendEvent(sa.id, { type: 'message', id: 'm1', from: sa.id, fromTitle: 't', workspace: 'w', text: 'later' })
    db.close()
    const a = await client((await start(dirname(aHostd.path))).path)
    await a.call('session.send', { session: sa.id, text: '?pick' }) // a question: the turn stays open
    const evs = await until(async () => {
      const xs = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })
      return xs.some((e) => e.type === 'question') ? xs : null
    })
    const cut = evs.at(-1)!.seq
    const was = (await a.call<Session[]>('session.list')).find((s) => s.id === sa.id)!
    const o = { workspace: sa.workspace.id, session: sa.id, seq: cut, project: pb.id }

    await b.call('settings.setHost', { patch: { env: { X: '${secret:NOPE}' } } })
    await expect(copyChat(caller(a, b), 'a', 'b', o)).rejects.toThrow(/missing secret NOPE/)
    expect(await b.call<Workspace[]>('workspace.list')).toEqual([])
    await b.call('settings.setHost', { patch: { env: null, agents: { claude: { off: true } } } })

    const r = await copyChat(caller(a, b), 'a', 'b', o)
    expect(r.session.agent).toBe('codex')
    expect(r.session.permission).toBe('bypass') // b's default, not the source's
    const copied = await b.call<SessionEvent[]>('session.events', { session: r.session.id, since: 0 })
    expect(copied.filter((e) => e.seq <= cut).map((e) => [e.seq, e.type])).toEqual(evs.map((e) => [e.seq, e.type]))
    expect(copied.filter((e) => e.seq > cut).map(({ seq: _, ts: __, session: ___, ...e }) => e)).toEqual([
      { type: 'message_resolved', id: 'm1', delivered: false },
      { type: 'forked', from: sa.id, at: cut, agent: 'claude', fromHost: 'a', title: was.title },
    ])
    const now = (await a.call<Session[]>('session.list')).find((s) => s.id === sa.id)!
    expect(now.status).toBe(was.status)
    expect((await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })).slice(0, evs.length)).toEqual(
      evs,
    )
    a.close()
    b.close()
  })

  test('move: a target dropped mid-upload leaves both sides as they were; a refused archive removes the copy', async () => {
    const { src, a, b, bPath, dst, pb } = await twoHosts()
    const sa = await chat(a, src, 'worktree')
    const w = sa.workspace
    await dirtyTree(w.dir)
    writeFileSync(join(w.dir, 'big.bin'), crypto.getRandomValues(new Uint8Array(3 << 20))) // incompressible: chunks
    const was = await status(w.dir)
    let writes = 0
    const drop = caller(a, b, (host, method) => {
      if (host === 'b' && method === 'blob.write' && ++writes === 2) {
        b.close()
        throw new HostError('disconnected', 'b is disconnected')
      }
    })
    await expect(moveWorkspace(drop, 'a', 'b', { workspace: w.id, project: pb.id })).rejects.toThrow(/disconnected/)
    expect((await a.call<Workspace[]>('workspace.list'))[0]!.archivedAt).toBeUndefined()
    expect(await status(w.dir)).toEqual(was)
    const b2 = await client(bPath)
    expect(await b2.call('workspace.list')).toEqual([])

    // dst has the branch at an ancestor: the import fast-forwards it, and the rollback puts it back.
    await git(dst, ['branch', w.branch!, 'origin/main'])
    const before = (await git(dst, ['rev-parse', w.branch!])).trim()
    const edit = caller(a, b2, (host, method) => {
      if (host === 'a' && method === 'workspace.archive') writeFileSync(join(w.dir, 'new.txt'), 'edited meanwhile\n')
    })
    await expect(moveWorkspace(edit, 'a', 'b', { workspace: w.id, project: pb.id })).rejects.toThrow(
      /a kept the workspace: .*changed since it was exported/,
    )
    expect(await b2.call('workspace.list')).toEqual([])
    expect((await git(dst, ['rev-parse', w.branch!])).trim()).toBe(before)
    // A branch the import created goes with the rollback.
    await git(dst, ['branch', '-D', w.branch!])
    writeFileSync(join(w.dir, 'new.txt'), 'untracked\n')
    await expect(moveWorkspace(edit, 'a', 'b', { workspace: w.id, project: pb.id })).rejects.toThrow(
      /a kept the workspace/,
    )
    expect(await git(dst, ['branch', '--list', w.branch!])).toBe('')
    expect((await a.call<Workspace[]>('workspace.list'))[0]!.archivedAt).toBeUndefined()
    a.close()
    b2.close()
  })

  test('move: a lost import reply never archives the source; it says whether the target shows a copy', async () => {
    const { src, a, b, pb } = await twoHosts()
    const saved = { ...moveLimits }
    moveLimits.landedMs = 300
    const lost = (after: boolean): Call =>
      (async (host: string, method: string, params: unknown) => {
        if (host !== 'b' || method !== 'workspace.import') return (host === 'a' ? a : b).call(method, params)
        if (after) await b.call(method, params)
        throw new HostError('disconnected', 'b is disconnected')
      }) as Call
    const archived = async (id: string) =>
      (await a.call<Workspace[]>('workspace.list')).find((w) => w.id === id)!.archivedAt
    try {
      const kept = (await chat(a, src, 'worktree')).workspace
      await expect(moveWorkspace(lost(false), 'a', 'b', { workspace: kept.id, project: pb.id })).rejects.toThrow(
        `b did not show ${kept.name} within 0.3 s; check b before retrying`,
      )
      expect(await archived(kept.id)).toBeUndefined()
      const w = (await chat(a, src, 'worktree')).workspace
      await expect(moveWorkspace(lost(true), 'a', 'b', { workspace: w.id, project: pb.id })).rejects.toThrow(
        `b now has a copy of ${w.name}; check it there, then archive it here`,
      )
      expect(await archived(w.id)).toBeUndefined()
      expect((await b.call<Workspace[]>('workspace.list')).map((x) => x.movedFrom)).toEqual([
        { host: 'a', workspace: w.id },
      ])
      // The checks after it: one that never answers is bounded; another error is itself.
      const after = (list: () => Promise<unknown>): Call => {
        let lost = false
        return (async (host: string, method: string, params: unknown) => {
          if (host === 'b' && method === 'workspace.import')
            throw ((lost = true), new HostError('disconnected', 'b is disconnected'))
          if (host === 'b' && method === 'workspace.list' && lost) return list()
          return (host === 'a' ? a : b).call(method, params)
        }) as Call
      }
      await expect(
        moveWorkspace(
          after(() => new Promise(() => {})),
          'a',
          'b',
          { workspace: kept.id, project: pb.id },
        ),
      ).rejects.toThrow(`b did not show ${kept.name} within 0.3 s`)
      await expect(
        moveWorkspace(
          after(async () => {
            throw new Error('b: no such project')
          }),
          'a',
          'b',
          { workspace: kept.id, project: pb.id },
        ),
      ).rejects.toThrow(/^b: no such project$/)
      expect(await archived(kept.id)).toBeUndefined()
    } finally {
      Object.assign(moveLimits, saved)
    }
    a.close()
    b.close()
  })

  test('move while another chat on the source streams events', async () => {
    const { src, a, b, pb } = await twoHosts()
    const busy = await chat(a, src, 'worktree')
    await a.call('session.events', { session: busy.id, since: 0 }) // a gets its live events alongside the blob replies
    const sa = await chat(a, src, 'worktree')
    writeFileSync(join(sa.workspace.dir, 'big.bin'), crypto.getRandomValues(new Uint8Array(6 << 20)))
    let stop = false
    const chatter = (async () => {
      for (let i = 0; !stop; i++) {
        await a.call('session.send', { session: busy.id, text: `${i} ${'y'.repeat(200_000)}` })
        await waitStatus(a, busy.id, 'idle')
      }
    })()
    const r = await moveWorkspace(caller(a, b), 'a', 'b', { workspace: sa.workspace.id, project: pb.id })
    stop = true
    await chatter
    expect('workspace' in r).toBe(true)
    expect(readFileSync(join((r as { workspace: Workspace }).workspace.dir, 'big.bin')).length).toBe(6 << 20)
    // The connection never dropped: every event live, from the first to the stored last. Not against a session.events
    // backlog: that is the newest 4 MB, and a slow move lets the 200 kB sends pass it.
    const last = (await a.call<SessionEvent[]>('session.events', { session: busy.id, since: 0 })).at(-1)!.seq
    expect(a.events(busy.id).map((e) => e.seq)).toEqual(Array.from({ length: last }, (_, i) => i + 1))
    a.close()
    b.close()
  })
})

describe('a chat of a folder', () => {
  // Two plain folders, one a host, and a chat with a subchat and one turn in a's.
  async function rig() {
    const { a, b } = await twoHosts()
    const s = await chat(a, await temp(), 'folder')
    await a.call('session.send', { session: s.id, text: 'hello' })
    await waitStatus(a, s.id, 'idle')
    const seq = (await a.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).at(-1)!.seq
    const sub = await a.call<Session>('session.fork', { session: s.id, seq, sub: true })
    const pb = await b.call<Project>('project.add', { path: await temp() })
    const row = async (c: typeof a, id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
    const texts = async (c: typeof a, id: string) =>
      (await c.call<SessionEvent[]>('session.events', { session: id, since: 0 })).flatMap((e) =>
        e.type === 'user' ? [e.text] : [],
      )
    return { a, b, s, sub, pb, row, texts }
  }

  test('it moves with its subchat, archived here; the way back revives it with only the new events', async () => {
    const { a, b, s, sub, pb, row, texts } = await rig()
    const { session: there } = await moveChat(caller(a, b), 'a', 'b', { session: s.id, project: pb.id })
    expect(there).toMatchObject({ movedFrom: { host: 'a', session: s.id }, workspace: { mode: 'folder' } })
    expect((await b.call<Session[]>('session.list')).find((x) => x.parent)).toMatchObject({
      parent: there.id,
      movedFrom: { host: 'a', session: sub.id },
    })
    for (const id of [s.id, sub.id])
      expect(await row(a, id)).toMatchObject({ archivedAt: expect.any(Number), movedTo: { host: 'b' } })

    await b.call('session.send', { session: there.id, text: 'more' })
    await waitStatus(b, there.id, 'idle')
    const { session: back } = await moveChat(caller(a, b), 'b', 'a', {
      session: there.id,
      project: s.workspace.projectId,
    })
    expect(back.id).toBe(s.id)
    expect(back).not.toHaveProperty('archivedAt')
    expect(back).not.toHaveProperty('movedTo')
    expect(await texts(a, s.id)).toEqual(['hello', 'more'])
    expect((await row(a, sub.id)).archivedAt).toBeUndefined()
    expect(await a.call<Session[]>('session.list')).toHaveLength(2)
    a.close()
    b.close()
  })

  test('a target that refuses gives the chat back; a lost reply leaves it in the archive', async () => {
    const { a, b, s, sub, pb, row } = await rig()
    const move = (e: Error) =>
      moveChat(
        caller(a, b, (_, method) => {
          if (method === 'session.land') throw e
        }),
        'a',
        'b',
        { session: s.id, project: pb.id },
      )
    await expect(move(new HostError('unknown_method', 'unknown method session.land'))).rejects.toThrow(
      'duckdock on b is too old for this move; update it',
    )
    expect(await b.call<Session[]>('session.list')).toEqual([])
    for (const id of [s.id, sub.id]) {
      expect(await row(a, id)).not.toHaveProperty('archivedAt')
      expect(await row(a, id)).not.toHaveProperty('movedTo')
    }
    await expect(move(new HostError('disconnected', 'b is disconnected'))).rejects.toThrow(
      'The chat is in the archive on a',
    )
    expect((await row(a, s.id)).movedTo).toEqual({ host: 'b' })
    a.close()
    b.close()
  })
})

describe('a subchat in a worktree', () => {
  // As session.start with write makes one: a parent in the project's folder, the subchat in a worktree of its own.
  async function rig() {
    const { src, a: first, aHostd, b, pb } = await twoHosts()
    const s = await chat(first, src, 'folder'),
      sub = await chat(first, src, 'worktree')
    first.close()
    await servers.splice(servers.indexOf(aHostd), 1)[0]!.stop()
    const db = new Database(join(dirname(aHostd.path), 'state.db'))
    db.run("UPDATE sessions SET opts = json_set(opts, '$.parent', ?) WHERE id = ?", [s.id, sub.id])
    db.close()
    const a = await client((await start(dirname(aHostd.path))).path)
    return { a, b, pb, s, sub, o: { session: s.id, project: pb.id } }
  }

  test('its parent does not move while that worktree is live, then goes without it: one copy there', async () => {
    const { a, b, pb, s, sub, o } = await rig()
    await expect(moveChat(caller(a, b), 'a', 'b', o)).rejects.toThrow(
      `is in workspace ${sub.workspace.name}; move or archive that workspace first`,
    )
    expect((await a.call<Session[]>('session.list')).some((x) => x.archivedAt)).toBe(false)
    await moveWorkspace(caller(a, b), 'a', 'b', { workspace: sub.workspace.id, project: pb.id })
    // refused there: the parent comes back, the subchat stays with its archived worktree
    const refuse = caller(a, b, (_, method) => {
      if (method === 'session.land') throw new Error('no room')
    })
    await expect(moveChat(refuse, 'a', 'b', o)).rejects.toThrow(/^no room$/)
    expect((await a.call<Session[]>('session.list')).find((x) => x.id === s.id)!.archivedAt).toBeUndefined()
    await moveChat(caller(a, b), 'a', 'b', o)
    const there = await b.call<Session[]>('session.list')
    const modes = Object.fromEntries(there.map((x) => [x.movedFrom!.session, x.workspace.mode]))
    expect(there).toHaveLength(2)
    expect(modes).toEqual({ [s.id]: 'folder', [sub.id]: 'worktree' })
    a.close()
    b.close()
  })
})

describe('move back', () => {
  test('move back revives the source: same id and dir, branch fast-forwarded, chat events merged once', async () => {
    const { src, a, b, pb } = await twoHosts()
    const sa = await chat(a, src, 'worktree')
    const wa = sa.workspace
    await a.call('session.send', { session: sa.id, text: 'on a' })
    await waitStatus(a, sa.id, 'idle')
    await dirtyTree(wa.dir)
    const original = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })
    const there = await moveWorkspace(caller(a, b), 'a', 'b', { workspace: wa.id, project: pb.id })
    if (!('workspace' in there)) throw new Error('diverged')
    const wb = there.workspace
    const sb = (await b.call<Session[]>('session.list'))[0]!
    for (const text of ['on b 1', 'on b 2']) {
      await b.call('session.send', { session: sb.id, text })
      await waitStatus(b, sb.id, 'idle')
      if (text === 'on b 1') await b.call('session.configure', { session: sb.id, agent: 'codex' })
    }
    await git(wb.dir, ['add', '-A'])
    await commit(wb.dir, 'committed on b')
    writeFileSync(join(wb.dir, 'after.txt'), 'uncommitted on b\n')
    const onB = await status(wb.dir)
    const headB = (await git(wb.dir, ['rev-parse', 'HEAD'])).trim()
    const evB = await b.call<SessionEvent[]>('session.events', { session: sb.id, since: 0 })
    const pa = (await a.call<Project[]>('project.list'))[0]!

    const back = await moveWorkspace(caller(a, b), 'b', 'a', { workspace: wb.id, project: pa.id })
    if (!('workspace' in back)) throw new Error('diverged')
    expect(back.workspace).toMatchObject({ id: wa.id, dir: wa.dir, revived: true, port: expect.any(Number) })
    expect(back.workspace.archivedAt).toBeUndefined()
    expect(back.workspace.movedTo).toBeUndefined()
    expect((await git(wa.dir, ['rev-parse', 'HEAD'])).trim()).toBe(headB)
    expect(await status(wa.dir)).toEqual(onB)
    expect(await git(src, ['for-each-ref', 'refs/duckdock-checkpoints/archive-*', 'refs/duckdock-move'])).toBe('')
    const chats = await a.call<Session[]>('session.list')
    expect(chats.map((s) => s.id)).toEqual([sa.id])
    expect(chats[0]).toMatchObject({ agent: 'codex', agentSessionId: null, status: 'idle' }) // its agent there
    const merged = await a.call<SessionEvent[]>('session.events', { session: sa.id, since: 0 })
    const strip = (es: SessionEvent[]) => es.map(({ session: _, ...e }) => e)
    // original + moved (on b) + b's two turns, then moved (back here); every seq once.
    expect(strip(merged.slice(0, -1))).toEqual(strip(evB))
    expect(strip(merged.slice(0, original.length))).toEqual(strip(original))
    expect(types(merged.slice(original.length))).toEqual([
      'moved',
      ...types(original).slice(0, 6),
      'model_switch',
      ...types(original).slice(0, 6),
      'moved',
    ])
    expect(merged.map((e) => e.seq)).toEqual(merged.map((_, i) => i + 1))
    expect((await b.call<Workspace[]>('workspace.list'))[0]).toMatchObject({
      archivedAt: expect.any(Number),
      movedTo: { host: 'a', workspace: wa.id },
    })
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
})

describe('the archive', () => {
  test('archive.list names the set with a state.db that opens; archive.read serves nothing else; a pull mirrors it', async () => {
    const user = await temp()
    const saved = process.env.HOME
    process.env.HOME = user
    try {
      await withVendorData(user, () =>
        withClaudeDir(user, async () => {
          const home = join(user, '.duckdock')
          mkdirSync(join(user, '.claude/projects/-x'), { recursive: true })
          writeFileSync(join(user, '.claude/projects/-x/a.jsonl'), '{"a":1}\n')
          mkdirSync(join(user, 'notes'), { recursive: true })
          writeFileSync(join(user, 'notes/n.md'), 'note')
          writeFileSync(join(user, 'secret.txt'), 'no')
          const s = await start(home)
          const c = await client(s.path)
          await c.call('project.add', { path: await repo() })

          // ~/.duckdock as an extra path: state.db stays the list's snapshot, its WAL is not a file of the set.
          const first = await c.call<{ files: ArchiveFile[]; list: string }>('archive.list', {
            paths: ['~/notes', '~/.duckdock'],
          })
          const files = first.files
          const by = Object.fromEntries(files.map((f) => [f.path, f]))
          expect(by['.duckdock/state.db']?.kind).toBe('blocks')
          expect(files.filter((f) => /state\.db-(wal|shm)$/.test(f.path) || f.path.includes('.duckdock/tmp/'))).toEqual(
            [],
          )
          expect(by['.claude/projects/-x/a.jsonl']?.kind).toBe('tail')
          expect(by['notes/n.md']?.kind).toBe('whole')
          expect(by['secret.txt']).toBeUndefined()
          const list = first.list
          await expect(c.call('archive.read', { path: 'secret.txt', offset: 0, length: 10, list })).rejects.toThrow(
            'not in the archive set',
          )
          await expect(
            c.call('archive.read', { path: join(user, 'secret.txt'), offset: 0, length: 10, list }),
          ).rejects.toThrow('not in the archive set')

          // A later list, the DB changed meanwhile: a read of the first list still gets the first list's snapshot.
          await c.call('project.add', { path: await repo() })
          await c.call('archive.list', {})
          const db0 = by['.duckdock/state.db']!
          const b = Buffer.from(
            (
              await c.call<{ data: string }>('archive.read', {
                path: db0.path,
                offset: 0,
                length: Math.min(db0.size, ARCHIVE_BLOCK),
                list,
              })
            ).data,
            'base64',
          )
          expect(createHash('sha256').update(b).digest('hex')).toBe(db0.blocks![0]!)

          const dest = await temp()
          const call = ((m: string, p: unknown) => c.call(m, p)) as HostCall
          await pullHost(call, dest, ['~/notes'])
          const db = new Database(join(dest, '.duckdock/state.db'), { readonly: true })
          expect((db.query('SELECT count(*) AS n FROM projects').get() as { n: number }).n).toBe(2)
          db.close()
          expect(await Bun.file(join(dest, 'notes/n.md')).text()).toBe('note')
          expect(await Bun.file(join(dest, '.claude/projects/-x/a.jsonl')).text()).toBe('{"a":1}\n')

          // A dir the walk cannot read: the pull says the copy is not whole.
          mkdirSync(join(user, 'notes/locked'))
          chmodSync(join(user, 'notes/locked'), 0)
          try {
            expect((await pullHost(call, dest, ['~/notes'])).error).toStartWith('not all taken: cannot read')
          } finally {
            chmodSync(join(user, 'notes/locked'), 0o755)
          }
        }),
      )
    } finally {
      process.env.HOME = saved
    }
  })

  test("archive.clean deletes the old transcripts the archive holds as they are, never a kept chat's or a changed one", async () => {
    const user = await temp()
    const saved = process.env.HOME
    process.env.HOME = user
    try {
      await withVendorData(user, () =>
        withClaudeDir(user, async () => {
          const dir = await repo()
          const NEW = 'c1a0de00-0000-4000-8000-000000000003',
            ODD = 'c1a0de00-0000-4000-8000-000000000004'
          for (const id of [CL1, CL2, NEW, ODD]) claudeTranscript(user, id, dir, [said(`hi ${id}`)])
          const old = new Date(Date.now() - 30 * 86_400_000)
          for (const id of [CL1, CL2, ODD]) utimesSync(join(user, `.claude/projects/-x/${id}.jsonl`), old, old)
          const c = await client((await start(join(user, '.duckdock'))).path)
          const chat = await c.call<Session>('session.import', { agent: 'claude', agentSessionId: CL1 }) // a kept chat
          const { files } = await c.call<{ files: ArchiveFile[] }>('archive.list', {})
          const of = (id: string) => files.find((f) => f.path.endsWith(`${id}.jsonl`))!
          const pick = ({ path, size, mtime }: ArchiveFile) => ({ path, size, mtime })
          const sha = (id: string) => sha256(readFileSync(join(user, `.claude/projects/-x/${id}.jsonl`)))
          const send = [CL1, CL2, NEW].map((id) => ({ ...pick(of(id)), sha256: sha(id) }))
          // ODD: the same size and mtime, other content (a start rewritten under the same tail): the archive's is no copy.
          const odd = { ...pick(of(ODD)), sha256: sha256(Buffer.from('another')) }
          expect(await c.call('archive.clean', { days: 7, files: [...send, odd] })).toEqual({
            files: 1,
            bytes: of(CL2).size,
          })
          const there = (id: string) => existsSync(join(user, `.claude/projects/-x/${id}.jsonl`))
          expect([CL1, CL2, NEW, ODD].map(there)).toEqual([true, false, true, true])
          // Archived, the chat keeps its transcript no more.
          await c.call('session.archive', { session: chat.id })
          expect((await c.call<{ files: number }>('archive.clean', { days: 7, files: send })).files).toBe(1)
          expect(there(CL1)).toBe(false)
        }),
      )
    } finally {
      process.env.HOME = saved
    }
  })
})

// A host's archive restored onto another (client/archive/restore.ts, hostd/archive/restore.ts): A pulled, A gone, B takes it.
// The host's checkpoints (sessions/checkpoints.ts): a push that failed is tried again, the tree unchanged.
describe('restore', () => {
  const asCall = (c: Awaited<ReturnType<typeof client>>) => ((m: string, p: unknown) => c.call(m, p)) as HostCall

  test('A pulled, then gone: B takes its archive held, its chats and transcripts back, its repo and worktree cloned', async () => {
    const user = await temp()
    const saved = process.env.HOME,
      tick = limits.checkpointTickMs
    process.env.HOME = user
    try {
      await withVendorData(user, () =>
        withClaudeDir(user, async () => {
          limits.checkpointTickMs = 100
          const { src, origin } = await moveRig()
          const home = join(user, '.duckdock') // A's and B's: the archive's paths are under $HOME
          const sa = await start(home)
          const a = await client(sa.path)
          const p = await a.call<Project>('project.add', { path: src })
          const w = await a.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
          await git(w.dir, ['push', '-q', 'origin', `HEAD:refs/heads/${w.branch}`])
          const chat = await a.call<Session>('session.create', { workspace: w.id, agent: 'claude' })
          // A second worktree whose branch never reached origin: a local commit, a change and a new file, kept by the
          // host's checkpoints alone.
          const w2 = await a.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
          writeFileSync(join(w2.dir, 'kept.txt'), 'committed\n')
          await git(w2.dir, ['add', 'kept.txt'])
          await git(w2.dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'local only'])
          writeFileSync(join(w2.dir, 'kept.txt'), 'changed\n')
          writeFileSync(join(w2.dir, 'new.txt'), 'untracked\n')
          rmSync(join(w2.dir, 'README.md')) // a deletion, uncommitted
          await a.call('settings.setHost', { patch: { checkpoints: { on: true, every: 0.001 } } })
          await until(
            async () =>
              !!(await tryGit(origin, ['rev-parse', '-q', '--verify', `refs/duckdock-checkpoints/auto-${w2.id}`])),
            20_000,
          )
          mkdirSync(join(user, '.claude/projects/-x'), { recursive: true })
          writeFileSync(join(user, '.claude/projects/-x/t.jsonl'), '{"a":1}\n')
          // A's hub for its folders, and one open there: the human let A, not B. Written past A's hostd, which would dial it.
          const kept = openDb(home)
          kept.setSettings('folderHub', { alias: 'hub' })
          kept.setSettings('folderHosts', { hosts: [{ host: 'box' }] })
          kept.setSettings('folderSync', { here: ['x'] })
          kept.setSettings('folders', {
            open: [
              {
                group: asGroupId(crypto.randomUUID()),
                folder: 'src',
                path: '~/src',
                id: 'x',
                real: join(user, 'src'),
                dir: '1',
              },
            ],
          })
          kept.close()
          // codex in a home of A's own: only A's state.db names it, and B's fresh one does not.
          await a.call('settings.setHost', { patch: { env: { CODEX_HOME: join(user, 'codex-alt') } } })
          mkdirSync(join(user, 'codex-alt/sessions'), { recursive: true })
          writeFileSync(join(user, 'codex-alt/sessions/s.jsonl'), '{"c":1}\n')
          const dest = await temp()
          await pullHost(asCall(a), dest)

          a.close()
          await servers.splice(servers.indexOf(sa), 1)[0]!.stop()
          rmSync(src, { recursive: true, force: true })
          rmSync(w.dir, { recursive: true, force: true })
          rmSync(w2.dir, { recursive: true, force: true })
          rmSync(join(user, '.claude/projects/-x/t.jsonl'))
          rmSync(join(user, 'codex-alt'), { recursive: true, force: true })
          rmSync(home, { recursive: true, force: true }) // B: a fresh host

          const b = await client((await start(home)).path)
          await b.call('project.add', { path: await temp() }) // B's own history, moved aside
          // The archive's home must be B's: one of another user is refused before anything is sent.
          const meta = await Bun.file(join(dest, 'archive.json')).text()
          writeFileSync(join(dest, 'archive.json'), JSON.stringify({ ...JSON.parse(meta), home: '/home/else' }))
          await expect(archiveRestore(dest, asCall(b))).rejects.toThrow("the archive's home is /home/else")
          writeFileSync(join(dest, 'archive.json'), meta)
          // A state.db not written whole (no sha256 checked) is refused: the next start would take it in place of B's.
          // Checked, then written again without its sha256: the check no longer holds.
          const sha = createHash('sha256').update('!').digest('hex')
          await b.call('archive.write', {
            stamp: '2',
            path: '.duckdock/state.db',
            offset: 0,
            data: 'IQ==',
            sha256: sha,
          })
          await b.call('archive.write', { stamp: '2', path: '.duckdock/state.db', offset: 0, data: 'IQ==' })
          await expect(b.call('archive.restore', { stamp: '2' })).rejects.toThrow('its state.db is not written whole')
          // What an old restore replaced goes after a week; a newer one stays.
          mkdirSync(join(home, 'restore/before-1'), { recursive: true })
          // A stage cut before its archive.restore: dropped at the next start, nothing of it in place.
          await b.call('archive.write', { stamp: '1', path: '.claude/projects/-x/cut.jsonl', offset: 0, data: 'eA==' })
          mkdirSync(join(dest, 'notes'), { recursive: true })
          writeFileSync(join(dest, 'notes/n.md'), 'an extra path') // outside the set's roots: skipped
          // The restore is done once B's next start says it took it: the call follows B through its restart.
          // An archive.restore lost before it reached B: no success, and the stage waits for B's next start, which drops it.
          const lost = ((m: string, p: unknown) =>
            m === 'archive.restore'
              ? Promise.reject(new HostError('disconnected', 'b is disconnected'))
              : b.call(m, p)) as HostCall
          await expect(archiveRestore(dest, lost, 1500)).rejects.toThrow('the target did not confirm the restore')
          let cur = b
          const done = archiveRestore(dest, ((m: string, p: unknown) => cur.call(m, p)) as HostCall)
          await until(() => b.closed())
          servers.splice(0) // stopped by its archive.restore
          const b2 = await client((await start(home)).path)
          cur = b2
          expect(await done).toEqual({ skipped: ['notes/n.md'] })
          expect((await b2.call<{ restored?: string }>('host.info', {})).restored).toMatch(/^\d+$/)
          const took = openDb(home)
          for (const k of ['folderHub', 'folderHosts', 'folderSync'] as const) expect(took.settings(k)).toEqual({})
          expect(took.settings('folders')).toEqual({})
          took.close()
          const chats = await b2.call<Session[]>('session.list', {})
          expect(chats.map((s) => [s.id, s.status])).toEqual([[chat.id, 'idle']])
          expect(existsSync(join(home, 'restore/before-1'))).toBe(false)
          const before = readdirSync(join(home, 'restore')).find((n) => n.startsWith('before-'))!
          expect(existsSync(join(home, 'restore', before, '.duckdock/state.db'))).toBe(true)
          expect(await Bun.file(join(user, '.claude/projects/-x/t.jsonl')).text()).toBe('{"a":1}\n')
          expect(await Bun.file(join(user, 'codex-alt/sessions/s.jsonl')).text()).toBe('{"c":1}\n')
          expect(existsSync(join(user, '.claude/projects/-x/cut.jsonl'))).toBe(false)
          expect(readdirSync(join(home, 'restore')).filter((n) => !n.startsWith('before-'))).toEqual([])
          await until(() => existsSync(join(w.dir, '.git')), 20_000)
          expect(existsSync(join(src, '.git'))).toBe(true)
          expect((await git(w.dir, ['branch', '--show-current'])).trim()).toBe(w.branch!)
          await until(() => existsSync(join(w2.dir, 'new.txt')), 20_000)
          expect((await git(w2.dir, ['branch', '--show-current'])).trim()).toBe(w2.branch!)
          expect((await git(w2.dir, ['log', '-1', '--format=%s'])).trim()).toBe('local only')
          expect(await Bun.file(join(w2.dir, 'kept.txt')).text()).toBe('changed\n')
          expect((await git(w2.dir, ['status', '--porcelain'])).split('\n').filter(Boolean).toSorted()).toEqual([
            ' D README.md',
            ' M kept.txt',
            '?? new.txt',
          ])
        }),
      )
    } finally {
      limits.checkpointTickMs = tick
      process.env.HOME = saved
    }
  }, 60_000)

  test("a restore's trees come back on a later run once their origin answers; a half made tree is made again", async () => {
    const { src, origin } = await moveRig()
    const home = await temp()
    const s = await start(home)
    const a = await client(s.path)
    const p = await a.call<Project>('project.add', { path: src })
    const w = await a.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
    await git(w.dir, ['push', '-q', 'origin', `HEAD:refs/heads/${w.branch}`])
    a.close()
    await servers.splice(servers.indexOf(s), 1)[0]!.stop()
    rmSync(src, { recursive: true, force: true })
    rmSync(w.dir, { recursive: true, force: true })

    const db = openDb(home)
    try {
      const logs: string[] = []
      renameSync(origin, `${origin}.away`) // the origin does not answer: the clone fails, nothing of it stays
      expect(await restoreTrees(db, (m) => logs.push(m), {})).toBe(1)
      expect(existsSync(src) || readdirSync(dirname(src)).some((n) => n.includes('.duckdock-restoring-'))).toBe(false)
      renameSync(`${origin}.away`, origin)
      expect(await restoreTrees(db, (m) => logs.push(m), {})).toBe(0)
      expect((await git(w.dir, ['branch', '--show-current'])).trim()).toBe(w.branch!)
      // A stop between its worktree add and its files: the dir is there, marked half made; the next run makes it again.
      writeFileSync(join(w.dir, 'half.txt'), 'x')
      db.setSettings('trees', { on: true, half: [w.id] })
      expect(await restoreTrees(db, (m) => logs.push(m), {})).toBe(0)
      expect(existsSync(join(w.dir, 'half.txt'))).toBe(false)
      expect(db.settings('trees').half).toEqual([])
    } finally {
      db.raw.close()
    }
  }, 60_000)

  test('a checkpoint whose push failed reaches the remote once it answers again', async () => {
    const tick = limits.checkpointTickMs
    limits.checkpointTickMs = 100
    try {
      const { src, origin } = await moveRig()
      const a = await client((await start(await temp())).path)
      const p = await a.call<Project>('project.add', { path: src })
      const w = await a.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
      writeFileSync(join(w.dir, 'work.txt'), 'unsaved\n')
      const ref = `refs/duckdock-checkpoints/auto-${w.id}`
      await git(src, ['remote', 'set-url', 'origin', `${origin}.away`]) // the remote unreachable: the push fails
      // every host's checkpoints, none of the host's own (settings/settings.ts checkpoints)
      await a.call('settings.dock', { dock: { checkpoints: { on: true, every: 0.001 } } })
      await until(async () => !!(await tryGit(src, ['rev-parse', '-q', '--verify', ref])), 20_000) // a round tried it
      await git(src, ['remote', 'set-url', 'origin', origin])
      await until(async () => !!(await tryGit(origin, ['rev-parse', '-q', '--verify', ref])), 20_000)
      expect(await tryGit(origin, ['rev-parse', '-q', '--verify', ref])).toBeTruthy()
    } finally {
      limits.checkpointTickMs = tick
    }
  }, 60_000)

  test("a workspace a restore brought back drops its checkpoint on the remote too, with no ref of this host's own", async () => {
    const { src, origin } = await moveRig()
    const w = asWorkspaceId('w-restored')
    await git(src, ['update-ref', autoRef(w), 'HEAD'])
    await git(src, ['push', '-q', 'origin', `${autoRef(w)}:${autoRef(w)}`])
    await git(src, ['update-ref', '-d', autoRef(w)])
    await git(src, ['update-ref', restoreRef(w), 'HEAD']) // as restoreTrees fetches it
    await dropAuto(src, w, () => ({}), 'origin')
    expect(await tryGit(origin, ['rev-parse', '-q', '--verify', autoRef(w)])).toBeNull()
    expect(await tryGit(src, ['rev-parse', '-q', '--verify', restoreRef(w)])).toBeNull()
  })
})
