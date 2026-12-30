// An attachment stands in a message's text as its tag ("[Image #1]", "[File #2]"), as in Claude Code: the text is the
// truth. One whose tag is gone is dropped; a typed tag with no attachment is plain text. The app shows a tag as a chip
// with the file's name, the TUI as a coloured label; both send the text with its tags, the agent reads them as such.
import type { FileRef, ImageRef } from '../../protocol.ts'

type Tagged = { n: number; mime?: string }
export const tag = (p: Tagged) => (p.mime ? `[Image #${p.n}]` : `[File #${p.n}]`)
const ATTACHMENT_TAG = /\[(Image|File) #(\d+)\]/g

export function replaceAttachmentTags(text: string, atts: Tagged[], tags: string[]) {
  const byTag = new Map(atts.map((a, i) => [tag(a), tags[i]]))
  return text.replace(ATTACHMENT_TAG, (s) => byTag.get(s) ?? s)
}

// The ones the text still references, in the order their tags first appear (the order they are sent in).
export function kept<T extends Tagged>(text: string, xs: T[]): T[] {
  return xs
    .map((p) => ({ p, at: text.indexOf(tag(p)) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.p)
}
// The next number from n that the text does not already show (a pasted "[Image #3]" stays text).
export function freeN(n: number, text: string): number {
  while (text.includes(tag({ n, mime: 'image' })) || text.includes(tag({ n }))) n++
  return n
}
// The live tag (an attachment's or a chip's) right before offset at (⌫) or right after it (Delete), else none: the key
// removes it whole, in the app and the TUI.
export const tagBeside = (text: string, at: number, tags: string[], back: boolean) =>
  tags.find((s) => (back ? at >= s.length && text.startsWith(s, at - s.length) : text.startsWith(s, at)))

// A sent message's text cut at its tags: a tag is the attachment of its number (ImageRef.n, FileRef.n); refs with no
// number (claude.ai's) go by order, the k-th image tag to appear images[k]. Refs no tag names come back in rest.
export type Seg = string | { image: ImageRef } | { file: FileRef }
export function segments(text: string, images: ImageRef[] = [], files: FileRef[] = []) {
  const out: Seg[] = [],
    used = new Set<ImageRef | FileRef>(),
    byOrder = { Image: images.filter((x) => !x.n), File: files.filter((x) => !x.n) },
    seen = new Map<string, Seg>()
  let at = 0
  for (const m of text.matchAll(ATTACHMENT_TAG)) {
    const kind = m[1] as 'Image' | 'File'
    let s = seen.get(m[0])
    if (!s) {
      const ref =
        (kind === 'Image' ? images : files).find((x) => x.n === Number(m[2])) ?? byOrder[kind].find((x) => !used.has(x))
      if (!ref) continue
      used.add(ref)
      s = kind === 'Image' ? { image: ref as ImageRef } : { file: ref as FileRef }
      seen.set(m[0], s)
    }
    out.push(text.slice(at, m.index), s)
    at = m.index + m[0].length
  }
  out.push(text.slice(at))
  return {
    segs: out.filter((s) => s !== ''),
    rest: { images: images.filter((x) => !used.has(x)), files: files.filter((x) => !used.has(x)) },
  }
}
