// A message's attachments reach the host through blobs (blob.write, a chunk a call), so a message takes any number
// of them and a file up to MAX_FILE_BYTES, not one frame's worth. A sent file comes back through a blob too
// (session.file, then blob.read).
import type { ImageMime } from '../protocol.ts'
import type { Client } from './types.ts'

const CHUNK = 1 << 20 // base64 characters a blob.write carries (768 KiB): a multiple of 4, so a chunk has no padding

// base64 data into a new blob on host; its token.
async function upload(call: Client['call'], host: string, data: string) {
  let token: string | undefined
  for (let at = 0; at < data.length || token === undefined; at += CHUNK)
    ({ token } = await call(host, 'blob.write', {
      ...(token && { token }),
      offset: (at / 4) * 3,
      data: data.slice(at, at + CHUNK),
    }))
  return token
}

// What session.send and session.create take of a message's attachments (data: base64), each through its blob.
export async function uploaded(
  call: Client['call'],
  host: string,
  a: { images?: { mime: ImageMime; data: string; name?: string }[]; files?: { name: string; data: string }[] },
) {
  const images: { mime: ImageMime; token: string; name?: string }[] = [],
    files: { name: string; token: string }[] = []
  for (const x of a.images ?? [])
    images.push({ mime: x.mime, token: await upload(call, host, x.data), ...(x.name && { name: x.name }) })
  for (const x of a.files ?? []) files.push({ name: x.name, token: await upload(call, host, x.data) })
  return { ...(images.length && { images }), ...(files.length && { files }) }
}

// A sent file's bytes (session.file's blob, read to its end: the host removes it then).
export async function download(call: Client['call'], host: string, token: string) {
  const parts: Uint8Array[] = []
  for (let off = 0, eof = false; !eof;) {
    const r = await call(host, 'blob.read', { token, offset: off })
    const b = Uint8Array.fromBase64(r.data)
    ;(parts.push(b), (off += b.length), (eof = r.eof))
  }
  return parts
}
