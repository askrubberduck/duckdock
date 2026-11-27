// A message's attachments reach the host through blobs (blob.write, a chunk a call), so a message takes any number
// of them and a file up to MAX_FILE_BYTES, not one frame's worth. A sent file comes back through a blob too
// (session.file, then blob.read).
import { type ImageMime, MAX_MOVE_BYTES } from '../protocol.ts'
import type { Client } from './types.ts'

const CHUNK = 1 << 20 // base64 characters a blob.write carries (768 KiB): a multiple of 4, so only a file's last chunk pads

type Out = { data: string; n?: number }
// What session.send and session.create take of a message's attachments (data: base64): packed into blobs on host,
// each its slice (at, size), a new blob when one would pass MAX_MOVE_BYTES: a blob slot per 200 MB, not per file.
export async function uploaded(
  call: Client['call'],
  host: string,
  a: { images?: (Out & { mime: ImageMime; name?: string })[]; files?: (Out & { name: string })[] },
  onProgress?: (done: number, total: number) => void,
) {
  const total = [...(a.images ?? []), ...(a.files ?? [])].reduce((n, x) => n + x.data.length, 0)
  let sent = 0
  if (total > 0) onProgress?.(0, total)
  let token: string | undefined,
    end = 0
  const put = async ({ data, n }: Out) => {
    if (token !== undefined && end + (data.length / 4) * 3 > MAX_MOVE_BYTES) ((token = undefined), (end = 0)) // full: the next blob
    const at = end
    for (let i = 0; i < data.length; i += CHUNK) {
      const part = data.slice(i, i + CHUNK)
      ;({ token } = await call(host, 'blob.write', { ...(token && { token }), offset: end, data: part }))
      end += (part.length / 4) * 3 - (part.endsWith('==') ? 2 : part.endsWith('=') ? 1 : 0)
      sent += part.length
      if (total > 0) onProgress?.(sent, total)
    }
    if (!data.length && token === undefined) ({ token } = await call(host, 'blob.write', { offset: 0, data: '' }))
    return { token: token!, at, size: end - at, ...(n && { n }) }
  }
  const images: ({ mime: ImageMime; name?: string } & Awaited<ReturnType<typeof put>>)[] = [],
    files: ({ name: string } & Awaited<ReturnType<typeof put>>)[] = []
  for (const x of a.images ?? []) images.push({ mime: x.mime, ...(x.name && { name: x.name }), ...(await put(x)) })
  for (const x of a.files ?? []) files.push({ name: x.name, ...(await put(x)) })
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
