// A host's archive pull (protocol.ts archive.list, archive.read) into dest, one dir per host: the files under their path
// relative to the host's $HOME (an absolute one under _root/), and archive.json. A file gone from the host stays here. A
// file is written in full under .part and renamed, so a cut run leaves the last one whole; a tail grows in place, as a
// prefix of the host's file is a sound state too. A blocks file (a SQLite snapshot), and a file the host shrank or
// rewrote, keeps DAILY dated copies beside it.
import { createHash } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

import { ARCHIVE_BLOCK, type ArchiveFile, type ArchiveMeta, type Method, type Params, type Result } from './protocol.ts'

export type HostCall = <M extends Method>(method: M, params: Params<M>) => Promise<Result<M>>

const TAIL_CHECK = 4096 // a tail's last bytes here that must be the host's at that offset
const CHUNK = 1 << 20 // archive.read's most
const DAILY = 7
const POOL = 8 // files pulled at once
const DATED = /\.\d{4}-\d\d-\d\d$/ // a dated copy's suffix (daily)

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

// The archive's own files, by their path in a host's dir: archive.json and .lock at its top, a dated copy, a .part.
// No host file is one: a pull refuses it, a restore sends none.
export const archiveOwn = (rel: string) =>
  DATED.test(rel) || rel.endsWith('.part') || ['archive.json', '.lock'].includes(rel)

export async function pullHost(call: HostCall, dest: string, paths?: string[]): Promise<ArchiveMeta> {
  const info = await call('host.info', {})
  const { files, list, roots, cut } = await call('archive.list', { ...(paths?.length && { paths }) })
  const root = resolve(dest)
  // Its owner's alone: transcripts may hold keys.
  mkdirSync(root, { recursive: true, mode: 0o700 })
  chmodSync(root, 0o700)
  const local = (p: string) => {
    const f = resolve(root, p.startsWith('/') ? `_root${p}` : p)
    if (!f.startsWith(root + '/') || archiveOwn(relative(root, f)))
      throw new Error(`refused archive path ${JSON.stringify(p)}`)
    return f
  }
  // length bytes of path from offset, chunk by chunk, each to put (at its offset in the file).
  const read: Read = async (path, offset, length, put) => {
    for (let at = offset; at < offset + length;) {
      const b = Buffer.from(
        (await call('archive.read', { path, offset: at, length: Math.min(CHUNK, offset + length - at), list })).data,
        'base64',
      )
      if (!b.length) throw new Error(`${path} shrank during the pull`)
      put(b, at)
      at += b.length
    }
  }
  // Every worker ends before the run does: none writes once the caller drops its lock. A file that fails is left as
  // it was here; the others still come.
  const queue = [...files]
  const failed: string[] = []
  await Promise.all(
    Array.from({ length: POOL }, async () => {
      for (let f = queue.shift(); f; f = queue.shift())
        await Promise.resolve()
          .then(() => pullFile(f, local(f.path), read))
          .catch((e: unknown) => failed.push(`${f.path}: ${(e as Error)?.message ?? e}`))
    }),
  )
  const meta: ArchiveMeta = {
    home: info.home ?? '',
    version: info.version,
    at: Date.now(),
    files: files.length,
    size: files.reduce((n, f) => n + f.size, 0),
    roots,
    ...(failed.length
      ? { error: `${failed.length} not pulled; ${failed[0]}` }
      : cut && { error: `not all taken: ${cut}` }),
  }
  writeFileSync(join(root, 'archive.json'), JSON.stringify(meta, null, 2) + '\n')
  return meta
}

type Read = (path: string, offset: number, length: number, put: (b: Buffer, at: number) => void) => Promise<void>

async function pullFile(f: ArchiveFile, to: string, read: Read) {
  mkdirSync(dirname(to), { recursive: true })
  const st = statOf(to)
  if (f.kind === 'blocks') return pullBlocks(f, to, st?.size, read)
  // ms on the host, as utimes wrote them here: a float's rounding may take one off.
  if (st && st.size === f.size && Math.abs(st.mtimeMs - f.mtime) < 1) return
  if (f.kind === 'tail' && st && st.size > 0 && st.size <= f.size) {
    const k = Math.min(TAIL_CHECK, st.size)
    const theirs = Buffer.alloc(k)
    await read(f.path, st.size - k, k, (b, at) => b.copy(theirs, at - (st.size - k)))
    if (theirs.equals(readAt(to, st.size - k, k))) {
      if (f.size > st.size) await withFd(to, (fd) => read(f.path, st.size, f.size - st.size, put(fd)))
      return touch(to, f.mtime)
    }
  }
  // A file that shrank or was rewritten here keeps what it held beside it (daily): an emptied transcript on the host
  // does not take the archive's with it.
  if (st && (f.kind === 'tail' || f.size < st.size)) daily(to)
  const part = `${to}.part`
  writeFileSync(part, '')
  await withFd(part, (fd) => read(f.path, 0, f.size, put(fd)))
  touch(part, f.mtime)
  renameSync(part, to)
}

// The blocks whose sha256 differs from the host's, fetched and checked against it: a snapshot taken again meanwhile
// fails the file (the next run starts from it).
async function pullBlocks(f: ArchiveFile, to: string, size: number | undefined, read: Read) {
  const want = f.blocks ?? []
  const have = size === undefined ? [] : blocksOf(to, size)
  if (size === f.size && want.every((h, i) => have[i] === h)) return
  if (size !== undefined) daily(to)
  const part = `${to}.part`
  if (size === undefined) writeFileSync(part, '')
  else copyFileSync(to, part)
  await withFd(part, async (fd) => {
    for (let i = 0; i < want.length; i++) {
      if (have[i] === want[i]) continue
      const at = i * ARCHIVE_BLOCK
      const b = Buffer.alloc(Math.min(ARCHIVE_BLOCK, f.size - at))
      await read(f.path, at, b.length, (c, o) => c.copy(b, o - at))
      if (sha(b) !== want[i]) throw new Error('changed during the pull')
      writeSync(fd, b, 0, b.length, at)
    }
  })
  truncateSync(part, f.size)
  renameSync(part, to)
}

// One copy a day, named by the day of what it holds, before a pull overwrites it: a broken DB on the host replaces
// the current copy, not the week before it. The DAILY newest stay.
function daily(file: string) {
  const day = new Date(statSync(file).mtimeMs).toISOString().slice(0, 10)
  if (!existsSync(`${file}.${day}`)) copyFileSync(file, `${file}.${day}`)
  const old = readdirSync(dirname(file))
    .filter((n) => n.startsWith(basename(file) + '.') && DATED.test(n) && n.length === basename(file).length + 11)
    .toSorted()
  for (const n of old.slice(0, -DAILY)) rmSync(join(dirname(file), n), { force: true })
}

function statOf(f: string) {
  try {
    return statSync(f)
  } catch {
    return undefined
  }
}
function readAt(f: string, offset: number, length: number) {
  const fd = openSync(f, 'r')
  try {
    const b = Buffer.alloc(length)
    return b.subarray(0, readSync(fd, b, 0, length, offset))
  } finally {
    closeSync(fd)
  }
}
async function withFd<T>(f: string, fn: (fd: number) => Promise<T>) {
  const fd = openSync(f, 'r+')
  try {
    return await fn(fd)
  } finally {
    closeSync(fd)
  }
}
const put = (fd: number) => (b: Buffer, at: number) => void writeSync(fd, b, 0, b.length, at)
// A file's sha256, read by chunk: a file of gigabytes is never in memory whole.
export function fileSha(f: string) {
  const h = createHash('sha256'),
    fd = openSync(f, 'r'),
    b = Buffer.alloc(CHUNK)
  try {
    for (let n; (n = readSync(fd, b, 0, b.length, null)) > 0;) h.update(b.subarray(0, n))
    return h.digest('hex')
  } finally {
    closeSync(fd)
  }
}
function blocksOf(f: string, size: number) {
  const out: string[] = []
  for (let at = 0; at < size; at += ARCHIVE_BLOCK) out.push(sha(readAt(f, at, ARCHIVE_BLOCK)))
  return out
}
const touch = (f: string, mtime: number) => utimesSync(f, new Date(), new Date(mtime))
