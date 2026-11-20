// Attachments from the machine the client runs on: a file at a path, the files copied in Finder (or a file manager),
// else a picture on the clipboard. The TUI reads them itself; the desktop app through serve (clip.files), since a
// webview gets no Finder file on a paste.
import { readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'

import { sniff } from '../hostd/images.ts'
import { runFile } from '../hostd/proc.ts'
import { t } from '../i18n/index.ts'
import { cleanFileName, type ImageMime, MAX_FILE_BYTES, MAX_IMAGE_BYTES } from '../protocol.ts'

// An image the agents take, else a file (name, base64 data) hostd writes into the worktree.
export type LocalAtt =
  | { mime: ImageMime; name?: string; data: string; bytes: number }
  | { mime?: undefined; name: string; data: string; bytes: number }

// null: not an image we take. Throws (the message for the human) when over the size cap.
function image(buf: Buffer, name?: string): LocalAtt | null {
  const mime = buf.length ? sniff(buf) : undefined
  if (!mime) return null
  if (buf.length > MAX_IMAGE_BYTES)
    throw new Error(t('attach.big', { name: name ?? 'clipboard', mb: MAX_IMAGE_BYTES >> 20 }))
  return { mime, data: buf.toString('base64'), bytes: buf.length, ...(name && { name }) }
}

// The file at path: an image the agents take (its bytes say so, within MAX_IMAGE_BYTES), else a file; throws (the
// message for the human) when over MAX_FILE_BYTES.
export function fileAtt(path: string): LocalAtt {
  const name = cleanFileName(basename(path)),
    size = statSync(path).size
  if (size > MAX_FILE_BYTES) throw new Error(t('attach.big', { name, mb: MAX_FILE_BYTES >> 20 }))
  const buf = readFileSync(path)
  return (size <= MAX_IMAGE_BYTES && image(buf, name)) || { name, data: buf.toString('base64'), bytes: buf.length }
}

// The files on the clipboard: macOS NSPasteboard's file URLs (all of a Finder copy), else a text/uri-list.
const MAC_FILES = `ObjC.import("AppKit"); const u = $.NSPasteboard.generalPasteboard.readObjectsForClassesOptions($([$.NSURL]), $.NSDictionary.dictionary); const o = []; for (let i = 0; i < u.count; i++) { const x = u.objectAtIndex(i); if (x.isFileURL) o.push(x.path.js) } JSON.stringify(o)`
const LINUX_URIS = `if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null; then wl-paste --type text/uri-list; else xclip -selection clipboard -t text/uri-list -o; fi`
const LINUX_IMG = `if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null; then wl-paste --type image/png; else xclip -selection clipboard -t image/png -o; fi`
async function clipPaths(): Promise<string[]> {
  if (process.platform === 'darwin') {
    const r = await runFile(['osascript', '-l', 'JavaScript', '-e', MAC_FILES], { timeoutMs: 10_000 }).catch(() => null)
    try {
      return r?.code === 0 ? (JSON.parse(r.stdout) as string[]) : []
    } catch {
      return []
    }
  }
  const r = await runFile(['sh', '-c', `(${LINUX_URIS}) 2>/dev/null`], { timeoutMs: 10_000 }).catch(() => null)
  return (r?.stdout ?? '').split(/\r?\n/).flatMap((l) => {
    try {
      return l.startsWith('file://') ? [decodeURIComponent(new URL(l).pathname)] : []
    } catch {
      return []
    }
  })
}

// The clipboard's files (folders skipped), else its picture. why: what was left out and why. The files first: Finder
// puts the first one's icon on the clipboard too, as an image.
export async function clipAtts(): Promise<{ atts: LocalAtt[]; why: string }> {
  const ps = (await clipPaths()).filter((p) => statSync(p, { throwIfNoEntry: false })?.isFile())
  if (ps.length) {
    let why = ''
    const atts = ps.flatMap((p) => {
      try {
        return [fileAtt(p)]
      } catch (e) {
        return ((why = (e as Error).message), [])
      }
    })
    return { atts, why }
  }
  if (process.platform === 'darwin') {
    // AppleScript prints the bytes as «data PNGf<hex>»; no PNG on the clipboard is an error.
    const r = await runFile(['osascript', '-e', 'the clipboard as «class PNGf»'], { timeoutMs: 10_000 }).catch(
      () => null,
    )
    const hex = r?.code === 0 ? /«data PNGf([0-9A-Fa-f]*)»/.exec(r.stdout)?.[1] : undefined
    return { atts: (hex && [image(Buffer.from(hex, 'hex'))].flatMap((x) => x ?? [])) || [], why: '' }
  }
  // runFile reads stdout as text: the bytes come base64'd.
  const r = await runFile(['sh', '-c', `(${LINUX_IMG}) 2>/dev/null | base64`], { timeoutMs: 10_000 }).catch(() => null)
  const img = image(Buffer.from(r?.stdout ?? '', 'base64'))
  return { atts: img ? [img] : [], why: '' }
}
