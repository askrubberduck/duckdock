// A message's attachments reach the host through blobs (blob.write, a chunk a call), so a message takes any number
// of them and a file up to MAX_FILE_BYTES, not one frame's worth. A sent file comes back through a blob too
// (session.file, then blob.read).
import {
  type FileRef,
  type ImageMime,
  type ImageRef,
  MAX_MOVE_BYTES,
  type QueuedMessage,
  type SessionId,
} from '../../protocol.ts'
import type { Client, Key } from '../types.ts'
import type { LocalAtt } from './clip-files.ts'
import { segments, tag } from './tags.ts'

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

// ↑ in an empty composer takes the newest queued message back to the draft (edit), before it recalls a sent one. Not
// one that hostd is sending now. One at a time for each chat: true while it comes back too. held: a repeat of the
// pressed ↑, which goes no further than its press: a recall would replace the text just taken back.
const takingBack = new Set<Key>()
let took = false // the last press
export function takeQueued(
  r: { key: Key; host: { connected: boolean }; session: { queue?: readonly QueuedMessage[] } },
  { held, empty }: { held: boolean; empty: boolean },
  edit: (id: string) => unknown,
) {
  if (held) return took
  took = empty && takeNewest(r, edit)
  return took
}
function takeNewest(r: Parameters<typeof takeQueued>[0], edit: (id: string) => unknown) {
  if (!r.host.connected) return false
  if (takingBack.has(r.key)) return true
  const id = r.session.queue?.findLast((x) => !x.sending)?.id
  if (!id) return false
  takingBack.add(r.key)
  void Promise.resolve(edit(id)).finally(() => takingBack.delete(r.key))
  return true
}

// A queued message taken back to the composer (session.queue edit): refs, its images and files, and text(ns): its text
// with their tags numbered ns where the old ones stood (one it does not tag goes at its end).
type BackRef = { image: ImageRef } | { file: FileRef }
export function takenBack(m: { text: string; images?: ImageRef[]; files?: FileRef[] }) {
  const { segs, rest } = segments(m.text, m.images, m.files)
  const tagged = [...new Set(segs.filter((x) => typeof x !== 'string'))]
  const refs: BackRef[] = [
    ...tagged,
    ...rest.images.map((image) => ({ image })),
    ...rest.files.map((file) => ({ file })),
  ]
  const text = (ns: number[]) => {
    const tags = refs.map((x, i) => tag({ n: ns[i]!, ...('image' in x && { mime: x.image.mime }) }))
    return [
      segs.map((x) => (typeof x === 'string' ? x : tags[tagged.indexOf(x)])).join(''),
      ...tags.slice(tagged.length),
    ]
      .filter(Boolean)
      .join(' ')
  }
  return { refs, text }
}
// Each ref's bytes read again from the host, one at a time, given to got as they come; how many could not be read.
export async function readBack(
  call: Client['call'],
  host: string,
  session: SessionId,
  refs: BackRef[],
  got: (i: number, a: LocalAtt) => void,
) {
  let lost = 0
  for (const [i, x] of refs.entries())
    try {
      if ('image' in x) {
        const { mime, data } = await call(host, 'session.image', { session, id: x.image.id })
        got(i, { mime, data, bytes: x.image.bytes, ...(x.image.name && { name: x.image.name }) })
      } else {
        const { token } = await call(host, 'session.file', { session, id: x.file.id })
        const b = await new Blob((await download(call, host, token)) as BlobPart[]).arrayBuffer()
        got(i, { name: x.file.name, data: new Uint8Array(b).toBase64(), bytes: x.file.bytes })
      }
    } catch {
      lost++
    }
  return lost
}
