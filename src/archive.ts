// A host's archive pull (protocol.ts archive.list, archive.read) into dest, one dir per host: the files under their path
// relative to the host's $HOME (an absolute one under _root/), and archive.json. A file gone from the host stays here. A
// file is written in full under .part and renamed, so a cut run leaves the last one whole; a tail grows in place, as a
// prefix of the host's file is a sound state too. A blocks file (a SQLite snapshot) keeps DAILY dated copies beside it.
import { createHash } from 'node:crypto'
import {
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
import { basename, dirname, join, resolve } from 'node:path'

import { ARCHIVE_BLOCK, type ArchiveFile, type Method, type Params, type Result } from './protocol.ts'

export type HostCall = <M extends Method>(method: M, params: Params<M>) => Promise<Result<M>>
// What archive.json keeps: the host's home and duckdock (a restore checks the home), the last pull's end and size.
export type ArchiveMeta = { home: string; version: string; at: number; files: number; size: number }

const TAIL_CHECK = 4096 // a tail's last bytes here that must be the host's at that offset
const CHUNK = 1 << 20 // archive.read's most
const DAILY = 7
const POOL = 8 // files pulled at once

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

export async function pullHost(call: HostCall, dest: string, paths?: string[]): Promise<ArchiveMeta> {
  const info = await call('host.info', {})
  const { files } = await call('archive.list', { ...(paths?.length && { paths }) })
  const root = resolve(dest)
  mkdirSync(root, { recursive: true })
  const local = (p: string) => {
    const f = resolve(root, p.startsWith('/') ? `_root${p}` : p)
    if (!f.startsWith(root + '/') || f.endsWith('.part')) throw new Error(`refused archive path ${JSON.stringify(p)}`)
    return f
  }
  const read = async (path: string, offset: number, length: number) => {
    const parts: Buffer[] = []
    for (let at = offset; at < offset + length;) {
      const b = Buffer.from(
        (await call('archive.read', { path, offset: at, length: Math.min(CHUNK, offset + length - at) })).data,
        'base64',
      )
      if (!b.length) throw new Error(`${path} shrank during the pull`)
      parts.push(b)
      at += b.length
    }
    return Buffer.concat(parts)
  }
  const queue = [...files]
  await Promise.all(
    Array.from({ length: POOL }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) await pullFile(f, local(f.path), read)
    }),
  )
  const meta: ArchiveMeta = {
    home: info.home ?? '',
    version: info.version,
    at: Date.now(),
    files: files.length,
    size: files.reduce((n, f) => n + f.size, 0),
  }
  writeFileSync(join(root, 'archive.json'), JSON.stringify(meta, null, 2) + '\n')
  return meta
}

type Read = (path: string, offset: number, length: number) => Promise<Buffer>

async function pullFile(f: ArchiveFile, to: string, read: Read) {
  mkdirSync(dirname(to), { recursive: true })
  const st = statOf(to)
  const same = st && st.size === f.size && Math.floor(st.mtimeMs) === f.mtime
  if (f.kind === 'blocks') return pullBlocks(f, to, st?.size, read)
  if (same) return
  if (f.kind === 'tail' && st && st.size > 0 && st.size <= f.size) {
    const k = Math.min(TAIL_CHECK, st.size)
    if ((await read(f.path, st.size - k, k)).equals(readAt(to, st.size - k, k))) {
      if (f.size > st.size) appendAt(to, st.size, await read(f.path, st.size, f.size - st.size))
      return touch(to, f.mtime)
    }
  }
  const part = `${to}.part`
  writeFileSync(part, await read(f.path, 0, f.size))
  touch(part, f.mtime)
  renameSync(part, to)
}

// The blocks whose sha256 differs from the host's, fetched and checked against it: a snapshot taken again meanwhile
// fails the run (the next one starts from it).
async function pullBlocks(f: ArchiveFile, to: string, size: number | undefined, read: Read) {
  const want = f.blocks ?? []
  const have = size === undefined ? [] : blocksOf(to, size)
  if (size === f.size && want.every((h, i) => have[i] === h)) return
  if (size !== undefined) daily(to)
  const part = `${to}.part`
  if (size === undefined) writeFileSync(part, '')
  else copyFileSync(to, part)
  const fd = openSync(part, 'r+')
  try {
    for (let i = 0; i < want.length; i++) {
      if (have[i] === want[i]) continue
      const at = i * ARCHIVE_BLOCK
      const b = await read(f.path, at, Math.min(ARCHIVE_BLOCK, f.size - at))
      if (sha(b) !== want[i]) throw new Error(`${f.path} changed during the pull`)
      writeSync(fd, b, 0, b.length, at)
    }
  } finally {
    closeSync(fd)
  }
  truncateSync(part, f.size)
  renameSync(part, to)
}

// One copy a day, named by the day of what it holds, before a pull overwrites it: a broken DB on the host replaces
// the current copy, not the week before it. The DAILY newest stay.
function daily(file: string) {
  const day = new Date(statSync(file).mtimeMs).toISOString().slice(0, 10)
  if (!existsSync(`${file}.${day}`)) copyFileSync(file, `${file}.${day}`)
  const re = new RegExp(`^${basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.\\d{4}-\\d\\d-\\d\\d$`)
  const old = readdirSync(dirname(file))
    .filter((n) => re.test(n))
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
function appendAt(f: string, offset: number, b: Buffer) {
  const fd = openSync(f, 'r+')
  try {
    writeSync(fd, b, 0, b.length, offset)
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
