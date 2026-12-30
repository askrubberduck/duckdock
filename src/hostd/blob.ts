// blob.read / blob.write: temp files a move or a message's attachments relay through the client in chunks (see
// protocol.ts).
import { randomBytes } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { Duration } from '../lib/time.ts'
import { type BlobInfo, MAX_MOVE_BYTES, type Params, type Result } from '../protocol.ts'

const TOKEN = /^[0-9a-f]{32}$/
const CHUNK = 1 << 20
export const MAX_LIVE = 256 // blobs at once: each move holds two, a message one per attachment; read ones are gone
// A blob untouched this long belongs to a move that died half way; the next create drops it.
const BLOB_TTL_MS = Duration.Hour

// tmp: hostd's <home>/tmp, wiped at start.
export function createBlobs(tmp: string) {
  // Only a token makes a path: nothing else reaches the file system.
  const path = (token: unknown) => {
    if (typeof token !== 'string' || !TOKEN.test(token)) throw new Error('invalid blob token')
    return join(tmp, `blob-${token}`)
  }
  const must = (token: unknown) => {
    const f = path(token)
    if (!existsSync(f)) throw new Error('no such blob (hostd restarted, or it was read to the end)')
    return f
  }
  // An empty blob for hostd itself to fill (export).
  const create = () => {
    const old = Date.now() - BLOB_TTL_MS
    for (const f of readdirSync(tmp)) {
      if (!f.startsWith('blob-')) continue
      try {
        if (statSync(join(tmp, f)).mtimeMs < old) rmSync(join(tmp, f), { force: true })
      } catch {} // gone meanwhile
    }
    if (readdirSync(tmp).filter((f) => f.startsWith('blob-')).length >= MAX_LIVE)
      throw new Error(`${MAX_LIVE} blobs pending already; finish or retry the moves and sends under way`)
    const token = randomBytes(16).toString('hex')
    writeFileSync(path(token), '', { mode: 0o600 })
    return token
  }
  return {
    create,
    path: must,
    async info(token: string): Promise<BlobInfo> {
      const f = must(token)
      const h = new Bun.CryptoHasher('sha256')
      for await (const c of Bun.file(f).stream()) h.update(c)
      return { token, size: statSync(f).size, sha256: h.digest('hex') }
    },
    remove: (token: string) => rmSync(path(token), { force: true }),
    // A message's attachments: take reads their slices (TakeBlob), done removes every blob they name (tokens), at
    // the end of their check whatever its result: one refused first leaves none of the others behind.
    reader(tokens: string[]) {
      const read = new Set<string>(tokens.filter((t) => TOKEN.test(t)).map((t) => join(tmp, `blob-${t}`)))
      return {
        take(token: string, at: number, size: number, max: number): Buffer | null {
          const f = must(token)
          read.add(f)
          if (size > max) return null
          if (at + size > statSync(f).size) throw new Error('an attachment runs past its blob')
          const fd = openSync(f, 'r'),
            buf = Buffer.alloc(size)
          try {
            readSync(fd, buf, 0, size, at)
          } finally {
            closeSync(fd)
          }
          return buf
        },
        done: () => read.forEach((f) => rmSync(f, { force: true })),
      }
    },
    // A blob holding these bytes, for the client to read (session.file).
    hold(buf: Buffer) {
      const token = create()
      writeFileSync(path(token), buf, { mode: 0o600 })
      return token
    },
    read(p: Params<'blob.read'>): Result<'blob.read'> {
      const f = must(p.token)
      const offset = p.offset
      const fd = openSync(f, 'r')
      let n: number
      const buf = Buffer.alloc(CHUNK)
      try {
        n = readSync(fd, buf, 0, CHUNK, offset)
      } finally {
        closeSync(fd)
      }
      const eof = offset + n >= statSync(f).size
      if (eof) rmSync(f, { force: true })
      return { data: buf.subarray(0, n).toString('base64'), eof }
    },
    write(p: Params<'blob.write'>): Result<'blob.write'> {
      // Checked before a new blob's file exists, so a bad first write leaves nothing behind.
      const offset = p.offset
      if (p.token === undefined && offset !== 0) throw new Error('a new blob starts at offset 0')
      const data = Buffer.from(p.data, 'base64')
      if (offset + data.length > MAX_MOVE_BYTES) throw new Error(`blob over ${MAX_MOVE_BYTES >> 20} MB`)
      const token = p.token === undefined ? create() : p.token
      const f = must(token)
      const size = statSync(f).size
      if (offset !== size) throw new Error(`offset ${offset} is not the blob's end (${size})`)
      appendFileSync(f, data)
      return { token, path: f }
    },
  }
}
export type Blobs = ReturnType<typeof createBlobs>
