import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type HostCall, pullHost } from './archive.ts'
import { ARCHIVE_BLOCK, type ArchiveFile } from './protocol.ts'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'dd-archive-'))
  dirs.push(d)
  return d
}

// A host of files in memory; reads counts the bytes each path served; failAt: a read of that path throws.
function host(files: Record<string, { data: Buffer; kind: ArchiveFile['kind']; mtime?: number }>) {
  const reads: Record<string, number> = {}
  const cleans: { files: { path: string }[] }[] = []
  let failAt: string | undefined
  const call = (async (
    method: string,
    p: { path: string; offset: number; length: number; files?: { path: string }[] },
  ) => {
    if (method === 'host.info') return { home: '/home/u', version: '1' }
    if (method === 'archive.list')
      return {
        files: Object.entries(files).map(([path, f]) => ({
          path,
          size: f.data.length,
          mtime: f.mtime ?? 1000,
          kind: f.kind,
          ...(f.kind === 'blocks' && {
            blocks: Array.from({ length: Math.ceil(f.data.length / ARCHIVE_BLOCK) }, (_, i) =>
              createHash('sha256')
                .update(f.data.subarray(i * ARCHIVE_BLOCK, (i + 1) * ARCHIVE_BLOCK))
                .digest('hex'),
            ),
          }),
        })),
      }
    if (method === 'archive.clean') return (cleans.push({ files: p.files ?? [] }), { files: 1, bytes: 2 })
    if (p.path === failAt) throw new Error('connection lost')
    const b = files[p.path]!.data.subarray(p.offset, p.offset + p.length)
    reads[p.path] = (reads[p.path] ?? 0) + b.length
    return { data: b.toString('base64') }
  }) as HostCall
  return { call, reads, files, cleans, fail: (p?: string) => (failAt = p) }
}

test('a second pull reads only the tail and the changed block; a file gone from the host stays', async () => {
  const db = Buffer.alloc(3 * ARCHIVE_BLOCK, 1)
  const h = host({
    '.claude/projects/-x/a.jsonl': { data: Buffer.from('{"a":1}\n'.repeat(1000)), kind: 'tail' },
    '.duckdock/state.db': { data: db, kind: 'blocks' },
    '.duckdock/files/s/x.png': { data: Buffer.from('png'), kind: 'whole' },
  })
  const dest = tmp()
  const meta = await pullHost(h.call, dest)
  expect(meta).toMatchObject({ home: '/home/u', files: 3 })
  expect(statSync(dest).mode & 0o777).toBe(0o700) // transcripts may hold keys
  expect(JSON.parse(readFileSync(join(dest, 'archive.json'), 'utf8')).home).toBe('/home/u')
  expect(readFileSync(join(dest, '.duckdock/state.db')).equals(db)).toBe(true)

  for (const k of Object.keys(h.reads)) delete h.reads[k]
  const t = h.files['.claude/projects/-x/a.jsonl']!
  t.data = Buffer.concat([t.data, Buffer.from('{"b":2}\n')])
  t.mtime = 2000
  const db2 = Buffer.from(db)
  db2[ARCHIVE_BLOCK + 5] = 9
  h.files['.duckdock/state.db']!.data = db2
  delete h.files['.duckdock/files/s/x.png']
  await pullHost(h.call, dest)
  expect(h.reads['.claude/projects/-x/a.jsonl']).toBe(4096 + 4096 + 8) // the end and start checks, and the new line
  expect(h.reads['.duckdock/state.db']).toBe(ARCHIVE_BLOCK)
  expect(readFileSync(join(dest, '.claude/projects/-x/a.jsonl'), 'utf8').endsWith('{"b":2}\n')).toBe(true)
  expect(readFileSync(join(dest, '.duckdock/state.db')).equals(db2)).toBe(true)
  expect(readFileSync(join(dest, '.duckdock/files/s/x.png'), 'utf8')).toBe('png')

  for (const k of Object.keys(h.reads)) delete h.reads[k]
  await pullHost(h.call, dest)
  expect(h.reads).toEqual({}) // nothing changed: nothing read
})

test('a rewritten or emptied tail comes whole, its old copy kept; a file that fails leaves its copy, the rest come', async () => {
  const h = host({
    'a.jsonl': { data: Buffer.from('one\n'), kind: 'tail' },
    'b.txt': { data: Buffer.from('v1'), kind: 'whole' },
    'c.txt': { data: Buffer.from('c1'), kind: 'whole' },
  })
  const dest = tmp()
  await pullHost(h.call, dest)
  h.files['a.jsonl'] = { data: Buffer.from(''), kind: 'tail', mtime: 2000 }
  await pullHost(h.call, dest)
  expect(readFileSync(join(dest, 'a.jsonl'), 'utf8')).toBe('')
  const kept = readdirSync(dest).filter((n) => n.startsWith('a.jsonl.'))
  expect(kept.map((n) => readFileSync(join(dest, n), 'utf8'))).toEqual(['one\n'])

  h.files['b.txt'] = { data: Buffer.from('v2'), kind: 'whole', mtime: 2000 }
  h.files['c.txt'] = { data: Buffer.from('c2'), kind: 'whole', mtime: 2000 }
  h.fail('b.txt')
  const meta = await pullHost(h.call, dest)
  expect(meta.error).toBe('1 not pulled; b.txt: connection lost')
  expect(readFileSync(join(dest, 'b.txt'), 'utf8')).toBe('v1')
  expect(readFileSync(join(dest, 'c.txt'), 'utf8')).toBe('c2')
  h.fail()
  expect((await pullHost(h.call, dest)).error).toBeUndefined()
  expect(readFileSync(join(dest, 'b.txt'), 'utf8')).toBe('v2')
})

test('a DB keeps 7 daily copies; a path off the archive dir is refused', async () => {
  const h = host({ 'state.db': { data: Buffer.from('day0'), kind: 'blocks' } })
  const dest = tmp()
  await pullHost(h.call, dest)
  for (let d = 1; d <= 8; d++) {
    // what the archive held, as of day d-1
    utimesSync(join(dest, 'state.db'), new Date(), new Date(Date.UTC(2026, 10, d)))
    h.files['state.db']!.data = Buffer.from(`day${d}`)
    await pullHost(h.call, dest)
  }
  const copies = readdirSync(dest).filter((n) => n.startsWith('state.db.'))
  expect(copies).toHaveLength(7)
  expect(copies).not.toContain('state.db.2026-11-01')
  expect(readFileSync(join(dest, 'state.db.2026-11-08'), 'utf8')).toBe('day7')
  expect(readFileSync(join(dest, 'state.db'), 'utf8')).toBe('day8')

  const bad = host({
    '../escape': { data: Buffer.from('x'), kind: 'whole' },
    'archive.json': { data: Buffer.from('x'), kind: 'whole' },
    './archive.json': { data: Buffer.from('x'), kind: 'whole' },
    'a/../.lock': { data: Buffer.from('x'), kind: 'whole' },
  })
  expect((await pullHost(bad.call, dest)).error).toStartWith('4 not pulled; ../escape: refused archive path')
  expect(existsSync(join(dest, '..', 'escape'))).toBe(false)
  writeFileSync(join(dest, 'x'), '') // dest still usable
})

test('with clean, a whole pull asks the host to delete the old transcripts it now holds; a pull with a failure asks nothing', async () => {
  const h = host({
    'old.jsonl': { data: Buffer.from('a\n'), kind: 'tail' }, // mtime 1000: long past
    'new.jsonl': { data: Buffer.from('b\n'), kind: 'tail', mtime: Date.now() },
    'x.png': { data: Buffer.from('p'), kind: 'whole' },
  })
  const dest = tmp()
  expect((await pullHost(h.call, dest, undefined, 7)).cleaned).toEqual({ files: 1, bytes: 2 })
  expect(h.cleans.map((c) => c.files.map((f) => f.path))).toEqual([['old.jsonl']])
  h.files['x.png'] = { data: Buffer.from('q'), kind: 'whole', mtime: 2000 }
  h.fail('x.png')
  expect((await pullHost(h.call, dest, undefined, 7)).cleaned).toBeUndefined()
  expect(h.cleans).toHaveLength(1)
})

test('a tail rewritten from its start under the same end comes whole, its old copy kept', async () => {
  const end = Buffer.from('e'.repeat(5000))
  const h = host({ 'a.jsonl': { data: Buffer.concat([Buffer.from('OLD-START\n'), end]), kind: 'tail' } })
  const dest = tmp()
  await pullHost(h.call, dest)
  const now = Buffer.concat([Buffer.from('NEW-START\n'), end, Buffer.from('more\n')])
  h.files['a.jsonl'] = { data: now, kind: 'tail', mtime: 2000 }
  await pullHost(h.call, dest)
  expect(readFileSync(join(dest, 'a.jsonl')).equals(now)).toBe(true)
  expect(readdirSync(dest).filter((n) => n.startsWith('a.jsonl.'))).toHaveLength(1)
})
