// A host's archive restored onto another (client/archive-restore.ts, hostd/restore.ts): A pulled, A gone, B takes it.
import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { type HostCall, pullHost } from '../archive.ts'
import { archiveRestore } from '../client/archive-restore.ts'
import { HostError, type Project, type Session, type Workspace } from '../protocol.ts'
import { openDb } from './db.ts'
import { git, tryGit } from './git.ts'
import { cleanup, client, moveRig, servers, start, temp, until, withClaudeDir } from './hostd-harness.ts'
import { limits } from './limits.ts'
import { restoreTrees } from './restore.ts'
import { withVendorData } from './usage-fixtures.ts'

afterEach(cleanup)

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
        await b.call('archive.write', { stamp: '2', path: '.duckdock/state.db', offset: 0, data: 'IQ==', sha256: sha })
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
