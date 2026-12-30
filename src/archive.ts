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

import { sha256 } from './kits/kit.ts'
import { Duration } from './lib/time.ts'
import {
  ARCHIVE_BLOCK,
  ARCHIVE_CLEAN_MAX,
  type ArchiveFile,
  type ArchiveMeta,
  type Method,
  type Params,
  type Result,
} from './protocol.ts'

export type HostCall = <M extends Method>(method: M, params: Params<M>) => Promise<Result<M>>

const TAIL_CHECK = 4096 // a tail's first and last bytes here that must be the host's at those offsets
const CHUNK = 1 << 20 // archive.read's most
const DAILY = 7
const POOL = 8 // files pulled at once
const DATED = /\.\d{4}-\d\d-\d\d$/ // a dated copy's suffix (daily)

// The archive's own files, by their path in a host's dir: archive.json and .lock at its top, a dated copy, a .part.
// No host file is one: a pull refuses it, a restore sends none.
export const archiveOwn = (rel: string) =>
  DATED.test(rel) || rel.endsWith('.part') || ['archive.json', '.lock'].includes(rel)

// clean: days (ArchiveSettings clean): after a whole pull, the host deletes the transcripts past them that this copy
// holds as the host has them (archive.clean decides which it may).
export async function pullHost(call: HostCall, dest: string, paths?: string[], clean?: number): Promise<ArchiveMeta> {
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
  const cleaned = clean && !failed.length && !cut ? await cleanHost(call, files, clean, local) : undefined
  const meta: ArchiveMeta = {
    home: info.home,
    version: info.version,
    at: Date.now(),
    files: files.length,
    size: files.reduce((n, f) => n + f.size, 0),
    roots,
    ...(cleaned && { cleaned }),
    ...(failed.length
      ? { error: `${failed.length} not pulled; ${failed[0]}` }
      : cut && { error: `not all taken: ${cut}` }),
  }
  writeFileSync(join(root, 'archive.json'), JSON.stringify(meta, null, 2) + '\n')
  return meta
}

type Read = (path: string, offset: number, length: number, put: (b: Buffer, at: number) => void) => Promise<void>

// The transcripts past days that this copy holds as the host listed them (size; mtime, as a pull sets it), each with
// its sha256 here, sent to the host in calls of ARCHIVE_CLEAN_MAX: the host deletes one only if its own sha256 matches
// (a pull checks a tail's last bytes alone). What it deleted, all calls.
async function cleanHost(call: HostCall, files: ArchiveFile[], days: number, local: (p: string) => string) {
  const cut = Date.now() - days * Duration.Day
  const held = files.filter((f) => {
    if (f.kind !== 'tail' || f.mtime >= cut) return false
    const st = statOf(local(f.path))
    return !!st && st.size === f.size && Math.abs(st.mtimeMs - f.mtime) < 1
  })
  let out = { files: 0, bytes: 0 }
  for (let i = 0; i < held.length; i += ARCHIVE_CLEAN_MAX) {
    const part = []
    for (const { path, size, mtime } of held.slice(i, i + ARCHIVE_CLEAN_MAX))
      part.push({ path, size, mtime, sha256: await fileShaAsync(local(path)) })
    const r = await call('archive.clean', { days, files: part })
    out = { files: out.files + r.files, bytes: out.bytes + r.bytes }
  }
  return out
}

async function pullFile(f: ArchiveFile, to: string, read: Read) {
  mkdirSync(dirname(to), { recursive: true })
  const st = statOf(to)
  if (f.kind === 'blocks') return pullBlocks(f, to, st?.size, read)
  // ms on the host, as utimes wrote them here: a float's rounding may take one off.
  if (st && st.size === f.size && Math.abs(st.mtimeMs - f.mtime) < 1) return
  if (f.kind === 'tail' && st && st.size > 0 && st.size <= f.size) {
    const k = Math.min(TAIL_CHECK, st.size)
    // Its start too: a file rewritten from its start under the same end is no longer this copy's.
    const same = async (at: number) => {
      const theirs = Buffer.alloc(k)
      await read(f.path, at, k, (b, o) => b.copy(theirs, o - at))
      return theirs.equals(readAt(to, at, k))
    }
    if ((await same(st.size - k)) && (st.size <= k || (await same(0)))) {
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
      if (sha256(b) !== want[i]) throw new Error('changed during the pull')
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
// A file's sha256 as a stream: the event loop runs between its chunks (a hostd hashing gigabytes keeps serving).
export async function fileShaAsync(f: string) {
  const h = new Bun.CryptoHasher('sha256')
  for await (const c of Bun.file(f).stream()) h.update(c)
  return h.digest('hex')
}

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
  for (let at = 0; at < size; at += ARCHIVE_BLOCK) out.push(sha256(readAt(f, at, ARCHIVE_BLOCK)))
  return out
}
const touch = (f: string, mtime: number) => utimesSync(f, new Date(), new Date(mtime))
