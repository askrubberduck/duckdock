import { download, uploaded } from '../client/attach.ts'
import type { Ev } from '../client/transcript.ts'
import type { Client } from '../client/types.ts'
import type { ImageMime, SessionEvent } from '../protocol.ts'

// The last turn failed (an error after its user message, no turn_end since): that message, for Retry to send again.
// A delivered message (relay) is not the user's to resend.
export function retryOf(events: SessionEvent[]): Ev<'user'> | undefined {
  let failed = false
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!
    if (e.type === 'turn_end') return
    if (e.type === 'error') failed = true
    else if (e.type === 'user') return failed && !e.relay && !e.origin ? e : undefined
  }
}
// Retry: the failed message sent again, its images and files too (a file's blob from session.file as it is). Its rid is the failed message's own, so a second
// Retry of that failure (a double press, an answer lost) sends it once.
export async function retrySend(call: Client['call'], host: string, m: Ev<'user'>) {
  // one at a time, each blob read to its end (gone then): any number of files holds no more than one
  const images: { mime: ImageMime; data: string; name?: string; n?: number }[] = [],
    files: { name: string; data: string; n?: number }[] = []
  for (const x of m.images ?? []) {
    const r = await call(host, 'session.image', { session: m.session, id: x.id })
    images.push({ mime: r.mime, data: r.data, ...(x.name && { name: x.name }), ...(x.n && { n: x.n }) })
  }
  for (const x of m.files ?? []) {
    const r = await call(host, 'session.file', { session: m.session, id: x.id })
    const bytes = await download(call, host, r.token)
    files.push({ name: r.name, data: joined(bytes).toBase64(), ...(x.n && { n: x.n }) })
  }
  return call(host, 'session.send', {
    rid: `retry:${m.session}:${m.seq}`,
    session: m.session,
    text: m.text,
    ...(await uploaded(call, host, { images, files })),
  })
}
const joined = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0)
  return out
}
