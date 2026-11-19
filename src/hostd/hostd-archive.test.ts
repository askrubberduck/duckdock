import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { type HostCall, pullHost } from '../archive.ts'
import type { ArchiveFile } from '../protocol.ts'
import { cleanup, client, repo, start, temp, withClaudeDir } from './hostd-harness.ts'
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

        const { files } = await c.call<{ files: ArchiveFile[] }>('archive.list', { paths: ['~/notes'] })
        const by = Object.fromEntries(files.map((f) => [f.path, f]))
        expect(by['.duckdock/state.db']?.kind).toBe('blocks')
        expect(by['.claude/projects/-x/a.jsonl']?.kind).toBe('tail')
        expect(by['notes/n.md']?.kind).toBe('whole')
        expect(by['secret.txt']).toBeUndefined()
        await expect(c.call('archive.read', { path: 'secret.txt', offset: 0, length: 10 })).rejects.toThrow(
          'not in the archive set',
        )
        await expect(c.call('archive.read', { path: join(user, 'secret.txt'), offset: 0, length: 10 })).rejects.toThrow(
          'not in the archive set',
        )

        const dest = await temp()
        const call = ((m: string, p: unknown) => c.call(m, p)) as HostCall
        await pullHost(call, dest, ['~/notes'])
        const db = new Database(join(dest, '.duckdock/state.db'), { readonly: true })
        expect((db.query('SELECT count(*) AS n FROM projects').get() as { n: number }).n).toBe(1)
        db.close()
        expect(await Bun.file(join(dest, 'notes/n.md')).text()).toBe('note')
        expect(await Bun.file(join(dest, '.claude/projects/-x/a.jsonl')).text()).toBe('{"a":1}\n')
      }),
    )
  } finally {
    process.env.HOME = saved
  }
})
