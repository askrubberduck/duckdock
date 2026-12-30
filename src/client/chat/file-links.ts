import { isDoc } from '../../protocol.ts'

const LINE = /(?::\d+(?:[-:]\d+)?|#L\d+(?:-L?\d+)?)$/
const NOT_PATH = /[\s*<>{}|"'`$]|^\/\/|:/
// The path that a chat's code span or link names, its line number dropped: relative to the workspace, absolute or
// under ~. With a folder it needs an extension, alone it is a document (isDoc). Whether the file exists is the read's
// to say.
export function fileRef(text: string): string | undefined {
  const path = text.replace(LINE, '')
  if (NOT_PATH.test(path)) return
  return /\/[^/]*\.[a-z][a-z\d]*$/i.test(path) || (!path.includes('/') && isDoc(path)) ? path : undefined
}
// A link's target as fileRef's text: a name's spaces and letters come percent-encoded.
export function linkRef(href: string): string | undefined {
  if (!fileRef(href)) return
  try {
    return decodeURIComponent(fileRef(href)!)
  } catch {
    return fileRef(href)
  }
}
// A file of the workspace by one name, however the chat spelled it: relative to dir, without ./. home: the host's, for
// ~. A path with .. stays as it is.
export function inWorkspace(dir: string, path: string, home?: string) {
  const abs = home && path.startsWith('~/') ? home + path.slice(1) : path
  return abs.startsWith(`${dir}/`) && !abs.includes('/../') ? abs.slice(dir.length + 1) : path.replace(/^(?:\.\/)+/, '')
}
// A URL whole, else a run that no quote, bracket, list mark or = cuts.
const WORD = /\w+:\/\/\S+|[^\s`'"()[\]{},;=«»<>|]+/g
// Plain text cut at the paths it names (fileRef): its text runs, and each path as typed with the file it opens.
export function fileSpans(text: string): (string | { raw: string; path: string })[] {
  const out: (string | { raw: string; path: string })[] = []
  let at = 0
  for (const m of text.matchAll(WORD)) {
    // the rest of a longer path (app/[id]/x.ts, "$DIR"/x.sh): not a path of its own
    if (m[0].startsWith('/') && /[)\]}>]$|[^\s(]["'`]$/.test(text.slice(0, m.index))) continue
    const raw = m[0].replace(/[.:!?…]+$/, ''),
      path = fileRef(raw)
    if (!path) continue
    if (m.index > at) out.push(text.slice(at, m.index))
    out.push({ raw, path })
    at = m.index + raw.length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}
