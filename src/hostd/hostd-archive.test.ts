import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type HostCall, pullHost } from '../archive.ts'
import { ARCHIVE_BLOCK, type ArchiveFile, type Session } from '../protocol.ts'
import {
  CL1,
  CL2,
  claudeTranscript,
  cleanup,
  client,
  repo,
  said,
  sha256,
  start,
  temp,
  withClaudeDir,
} from './hostd-harness.ts'
import { withVendorData } from './usage-fixtures.ts'

afterEach(cleanup)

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
