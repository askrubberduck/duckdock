// A host's archive restored onto another (client/archive-restore.ts, hostd/restore.ts): A pulled, A gone, B takes it.
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type HostCall, pullHost } from '../archive.ts'
import { archiveRestore } from '../client/archive-restore.ts'
import type { Project, Session, Workspace } from '../protocol.ts'
import { git } from './git.ts'
import { cleanup, client, moveRig, servers, start, temp, until, withClaudeDir } from './hostd-harness.ts'
import { withVendorData } from './usage-fixtures.ts'

afterEach(cleanup)

const asCall = (c: Awaited<ReturnType<typeof client>>) => ((m: string, p: unknown) => c.call(m, p)) as HostCall

test('A pulled, then gone: B takes its archive held, its chats and transcripts back, its repo and worktree cloned', async () => {
  const user = await temp()
  const saved = process.env.HOME
  process.env.HOME = user
  try {
    await withVendorData(user, () =>
      withClaudeDir(user, async () => {
        const { src } = await moveRig()
        const home = join(user, '.duckdock') // A's and B's: the archive's paths are under $HOME
        const sa = await start(home)
        const a = await client(sa.path)
        const p = await a.call<Project>('project.add', { path: src })
        const w = await a.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
        await git(w.dir, ['push', '-q', 'origin', `HEAD:refs/heads/${w.branch}`])
        const chat = await a.call<Session>('session.create', { workspace: w.id, agent: 'claude' })
        mkdirSync(join(user, '.claude/projects/-x'), { recursive: true })
        writeFileSync(join(user, '.claude/projects/-x/t.jsonl'), '{"a":1}\n')
        const dest = await temp()
        await pullHost(asCall(a), dest)

        a.close()
        await servers.splice(servers.indexOf(sa), 1)[0]!.stop()
        rmSync(src, { recursive: true, force: true })
        rmSync(w.dir, { recursive: true, force: true })
        rmSync(join(user, '.claude/projects/-x/t.jsonl'))
        rmSync(home, { recursive: true, force: true }) // B: a fresh host

        const b = await client((await start(home)).path)
        await b.call('project.add', { path: await temp() }) // B's own history, moved aside
        // The archive's home must be B's: one of another user is refused before anything is sent.
        writeFileSync(join(dest, 'archive.json'), JSON.stringify({ home: '/home/else' }))
        await expect(archiveRestore(dest, asCall(b))).rejects.toThrow("the archive's home is /home/else")
        writeFileSync(join(dest, 'archive.json'), JSON.stringify({ home: user }))
        // A stage cut before its archive.restore: dropped at the next start, nothing of it in place.
        await b.call('archive.write', { stamp: '1', path: '.claude/projects/-x/cut.jsonl', offset: 0, data: 'eA==' })
        mkdirSync(join(dest, 'notes'), { recursive: true })
        writeFileSync(join(dest, 'notes/n.md'), 'an extra path') // outside the set's roots: skipped
        expect(await archiveRestore(dest, asCall(b))).toEqual({ skipped: ['notes/n.md'] })
        await until(() => b.closed())
        servers.splice(0) // stopped by its archive.restore

        const b2 = await client((await start(home)).path)
        const chats = await b2.call<Session[]>('session.list', {})
        expect(chats.map((s) => [s.id, s.status])).toEqual([[chat.id, 'idle']])
        const before = readdirSync(join(home, 'restore')).find((n) => n.startsWith('before-'))!
        expect(existsSync(join(home, 'restore', before, '.duckdock/state.db'))).toBe(true)
        expect(await Bun.file(join(user, '.claude/projects/-x/t.jsonl')).text()).toBe('{"a":1}\n')
        expect(existsSync(join(user, '.claude/projects/-x/cut.jsonl'))).toBe(false)
        expect(readdirSync(join(home, 'restore')).filter((n) => !n.startsWith('before-'))).toEqual([])
        await until(() => existsSync(join(w.dir, '.git')), 20_000)
        expect(existsSync(join(src, '.git'))).toBe(true)
        expect((await git(w.dir, ['branch', '--show-current'])).trim()).toBe(w.branch!)
      }),
    )
  } finally {
    process.env.HOME = saved
  }
}, 60_000)
