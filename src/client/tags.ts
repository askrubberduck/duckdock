// An attachment stands in a message's text as its tag ("[Image #1]", "[File #2]"), as in Claude Code: the text is the
// truth. One whose tag is gone is dropped; a typed tag with no attachment is plain text. The app shows a tag as a chip
// with the file's name, the TUI as a coloured label; both send the text with its tags, the agent reads them as such.
import type { FileRef, ImageRef } from '../protocol.ts'

export type Tagged = { n: number; mime?: string }
export const tag = (p: Tagged) => (p.mime ? `[Image #${p.n}]` : `[File #${p.n}]`)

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
// The length of a live tag the text before the cursor ends with, else 0: ⌫ removes it whole.
export const tagBefore = (before: string, xs: Tagged[]) => xs.map(tag).find((s) => before.endsWith(s))?.length ?? 0

// A sent message's text cut at its tags: the k-th image tag to appear is images[k], the k-th file tag files[k] (the
// order kept sent them in). Refs no tag names (a message of claude.ai's, a tag edited by hand) come back in rest.
export type Seg = string | { image: ImageRef } | { file: FileRef }
export function segments(text: string, images: ImageRef[] = [], files: FileRef[] = []) {
  const out: Seg[] = [],
    seen = new Map<string, Seg>()
  let i = 0,
    f = 0,
    at = 0
  for (const m of text.matchAll(/\[(Image|File) #\d+\]/g)) {
    let s = seen.get(m[0])
    if (!s) {
      const ref = m[1] === 'Image' ? images[i] : files[f]
      if (!ref) continue
      s = m[1] === 'Image' ? (i++, { image: ref as ImageRef }) : (f++, { file: ref as FileRef })
      seen.set(m[0], s)
    }
    out.push(text.slice(at, m.index), s)
    at = m.index + m[0].length
  }
  out.push(text.slice(at))
  return { segs: out.filter((s) => s !== ''), rest: { images: images.slice(i), files: files.slice(f) } }
}
