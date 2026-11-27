// Images sent with a message: checked, then kept at <home>/images/<session>/<sha256>.<ext> until the chat goes.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  type AdapterImage,
  IMAGE_MIMES,
  type ImageInput,
  type ImageMime,
  type ImageRef,
  MAX_IMAGE_BYTES,
} from '../protocol.ts'

const EXT: Record<ImageMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}
const MAGIC: Record<ImageMime, (b: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => /^GIF8[79]a/.test(b.subarray(0, 6).toString('latin1')),
  'image/webp': (b) =>
    b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
}
// The image type its bytes say, if it is one we take.
export const sniff = (b: Buffer) => IMAGE_MIMES.find((m) => MAGIC[m](b))
export const B64 = /^[A-Za-z0-9+/]*={0,2}$/

// size bytes of a blob from at, null when size is over max (the blob is removed once the message's attachments are
// checked, either way); throws when the blob is gone or shorter.
export type TakeBlob = (token: string, at: number, size: number, max: number) => Buffer | null
type Bytes = { data?: string; token?: string; at?: number; size?: number }
// An attachment's bytes, inline or from its blob; throws naming it (what: "image 2") when not base64 or over max.
export function bytesOf(x: Bytes, what: string, max: number, take: TakeBlob): Buffer {
  const over = () => new Error(`${what} is over ${max >> 20} MB`)
  if (x.token !== undefined) {
    const buf = take(x.token, x.at!, x.size!, max)
    if (!buf) throw over()
    return buf
  }
  const d = x.data ?? ''
  if (d.length % 4 || !B64.test(d)) throw new Error(`${what}: data must be base64`)
  if ((d.length / 4) * 3 > max + 2) throw over()
  const buf = Buffer.from(d, 'base64')
  if (buf.length > max) throw over()
  return buf
}

// Decoded and checked, before anything is stored; throws naming the first bad one (1-based).
export function checkImages(
  v: ImageInput[] | undefined,
  take: TakeBlob,
): { mime: ImageMime; buf: Buffer; name?: string; n?: number }[] {
  return (v ?? []).map((x, i) => {
    const buf = bytesOf(x, `image ${i + 1}`, MAX_IMAGE_BYTES, take)
    if (!buf.length) throw new Error(`image ${i + 1} is empty`)
    if (!MAGIC[x.mime](buf)) throw new Error(`image ${i + 1} is not a ${x.mime}`)
    return { mime: x.mime, buf, ...(x.name && { name: x.name }), ...(x.n && { n: x.n }) }
  })
}

export function createImages(home: string) {
  const dirOf = (session: string) => join(home, 'images', session)
  return {
    // Writes each (same bytes: same file); refs for the user event, images for the adapter.
    store(
      session: string,
      xs: { mime: ImageMime; buf: Buffer; name?: string; n?: number }[],
    ): {
      refs: ImageRef[]
      images: AdapterImage[]
    } {
      if (!xs.length) return { refs: [], images: [] }
      const dir = dirOf(session)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const refs: ImageRef[] = [],
        images: AdapterImage[] = []
      for (const { mime, buf, name, n } of xs) {
        const id = createHash('sha256').update(buf).digest('hex')
        const path = join(dir, `${id}.${EXT[mime]}`)
        if (!existsSync(path)) writeFileSync(path, buf, { mode: 0o600 })
        refs.push({ id, mime, bytes: buf.length, ...(name && { name }), ...(n && { n }) })
        images.push({ mime, data: buf.toString('base64'), path })
      }
      return { refs, images }
    },
    // id is checked here: only a sha256 name under the session's own dir is ever read.
    read(session: string, id: unknown): { mime: ImageMime; data: string } {
      if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new Error('image id must be 64 hex characters')
      for (const mime of IMAGE_MIMES) {
        const path = join(dirOf(session), `${id}.${EXT[mime]}`)
        if (existsSync(path)) return { mime, data: readFileSync(path).toString('base64') }
      }
      throw new Error(`no image ${id} in session ${session}`)
    },
    load(session: string, refs: ImageRef[]): AdapterImage[] {
      return refs.map((r) => {
        if (!/^[0-9a-f]{64}$/.test(r.id)) throw new Error('image id must be 64 hex characters')
        const path = join(dirOf(session), `${r.id}.${EXT[r.mime]}`)
        if (!existsSync(path)) throw new Error(`no image ${r.id} in session ${session}`)
        return { mime: r.mime, data: readFileSync(path).toString('base64'), path }
      })
    },
    remove(session: string, id: string) {
      if (!/^[0-9a-f]{64}$/.test(id)) return
      for (const mime of IMAGE_MIMES) rmSync(join(dirOf(session), `${id}.${EXT[mime]}`), { force: true })
    },
    drop: (session: string) => rmSync(dirOf(session), { recursive: true, force: true }),
  }
}
