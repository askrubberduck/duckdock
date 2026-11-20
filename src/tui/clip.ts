// Images and files for the composer from the client machine: its clipboard (ctrl+v) or a file path a terminal pasted.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute } from 'node:path'

import { sniff } from '../hostd/images.ts'
import { runFile } from '../hostd/proc.ts'
import { t } from '../i18n/index.ts'
import { cleanFileName, type ImageMime, MAX_FILE_BYTES, MAX_IMAGE_BYTES } from '../protocol.ts'
import { urlArgv } from '../serve/main.ts'

export type TuiImage = { mime: ImageMime; data: string; bytes: number }
// An attachment: an image the agents take, else a file (name, base64 data) hostd writes into the worktree.
export type TuiAtt = TuiImage | { mime?: undefined; name: string; data: string; bytes: number }

// Linux: Wayland's wl-paste, else X11's xclip.
const LINUX_IMG = `if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null; then wl-paste --type image/png; else xclip -selection clipboard -t image/png -o; fi`
const LINUX_TEXT = `if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null; then wl-paste --no-newline; else xclip -selection clipboard -o; fi`

// null: not an image we take. Throws (the message for the user) when over the size cap.
function image(buf: Buffer, name: string): TuiImage | null {
  const mime = buf.length ? sniff(buf) : undefined
  if (!mime) return null
  if (buf.length > MAX_IMAGE_BYTES) throw new Error(t('attach.big', { name, mb: MAX_IMAGE_BYTES >> 20 }))
  return { mime, data: buf.toString('base64'), bytes: buf.length }
}

// (macOS) a file copied in Finder, else a PNG on the clipboard, else null. Throws as fileAtt. The file first: Finder
// puts its icon on the clipboard too, as an image.
export async function clipAtt(): Promise<TuiAtt | null> {
  if (process.platform === 'darwin') {
    const f = await runFile(['osascript', '-e', 'POSIX path of (the clipboard as «class furl»)'], {
      timeoutMs: 10_000,
    }).catch(() => null)
    const p = f?.code === 0 ? f.stdout.trim() : ''
    if (p && statSync(p, { throwIfNoEntry: false })?.isFile()) return fileAtt(p)
    // AppleScript prints the bytes as «data PNGf<hex>»; no PNG on the clipboard is an error.
    const r = await runFile(['osascript', '-e', 'the clipboard as «class PNGf»'], { timeoutMs: 10_000 }).catch(
      () => null,
    )
    const hex = r?.code === 0 ? /«data PNGf([0-9A-Fa-f]*)»/.exec(r.stdout)?.[1] : undefined
    return hex ? image(Buffer.from(hex, 'hex'), 'clipboard') : null
  }
  // runFile reads stdout as text: the bytes come base64'd.
  const r = await runFile(['sh', '-c', `(${LINUX_IMG}) 2>/dev/null | base64`], { timeoutMs: 10_000 }).catch(() => null)
  return image(Buffer.from(r?.stdout ?? '', 'base64'), 'clipboard')
}

export async function clipText(): Promise<string> {
  const r = await runFile(process.platform === 'darwin' ? ['pbpaste'] : ['sh', '-c', LINUX_TEXT], {
    timeoutMs: 10_000,
  }).catch(() => null)
  return r?.code === 0 ? r.stdout : ''
}

// Text onto the system clipboard: pbcopy, else Wayland's wl-copy, else X11's xclip. Throws when none took it.
export async function copyText(s: string) {
  const argv =
    process.platform === 'darwin'
      ? ['pbcopy']
      : [
          'sh',
          '-c',
          'if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null; then wl-copy; else xclip -selection clipboard; fi',
        ]
  const r = await runFile(argv, { stdin: s, timeoutMs: 5_000 })
  if (r.code !== 0) throw new Error(r.stderr.trim() || `${argv[0]} ${r.code}`)
}

// A link in the browser of the machine running the TUI (open, xdg-open): http(s) only, no shell. False when no
// opener ran or it failed. opener.argv: a test's stand-in (app-chat.test.tsx), never the real browser.
export const opener = { argv: urlArgv }
export async function openUrl(url: string) {
  try {
    return (await Bun.spawn(opener.argv(url), { env: process.env, stdio: ['ignore', 'ignore', 'ignore'] }).exited) === 0
  } catch {
    return false
  }
}

// Shell-like words: whitespace splits outside quotes; a backslash escapes the next character (not inside '').
function words(s: string): string[] | null {
  const out: string[] = []
  let w: string | null = null,
    q = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (q) {
      if (c === q) q = ''
      else if (c === '\\' && q === '"' && i + 1 < s.length) w = (w ?? '') + s[++i]
      else w = (w ?? '') + c
    } else if (/\s/.test(c)) {
      if (w !== null) (out.push(w), (w = null))
    } else if (c === "'" || c === '"') ((q = c), (w ??= ''))
    else if (c === '\\' && i + 1 < s.length) w = (w ?? '') + s[++i]
    else w = (w ?? '') + c
  }
  if (q) return null // unclosed quote
  if (w !== null) out.push(w)
  return out
}

// Text that is nothing but file paths, as terminals paste dragged files: each quoted, spaces backslash-escaped, or
// a file:// URL (or one path as is); ~ is home. null: anything else (a missing file or a directory too).
export function filePaths(s: string): string[] | null {
  if (s.includes('\n')) return null
  const whole = filePath(s.trim()) // one path pasted as is, spaces and all
  if (whole) return [whole]
  const ws = words(s)
  if (!ws?.length) return null
  const ps = ws.map(filePath)
  return ps.every((p) => p !== null) ? (ps as string[]) : null
}

function filePath(word: string): string | null {
  let p = word
  if (p.startsWith('file://')) {
    try {
      p = decodeURIComponent(new URL(p).pathname)
    } catch {
      return null
    }
  }
  if (p === '~' || p.startsWith('~/')) p = homedir() + p.slice(1)
  if (!isAbsolute(p)) return null
  try {
    return statSync(p).isFile() ? p : null
  } catch {
    return null
  }
}

// The file at path: an image the agents take (its bytes say so, within MAX_IMAGE_BYTES), else a file; throws (the
// message for the user) when over MAX_FILE_BYTES.
export function fileAtt(path: string): TuiAtt {
  const name = basename(path),
    size = statSync(path).size
  if (size > MAX_FILE_BYTES) throw new Error(t('attach.big', { name, mb: MAX_FILE_BYTES >> 20 }))
  const buf = readFileSync(path)
  return (
    (size <= MAX_IMAGE_BYTES && image(buf, name)) || {
      name: cleanFileName(name),
      data: buf.toString('base64'),
      bytes: buf.length,
    }
  )
}

// An attachment is referenced in the composer's text by its placeholder, as in Claude Code; the text is the truth:
// one whose placeholder is gone is dropped, and a typed placeholder with no attachment is plain text.
export type Pic = TuiAtt & { n: number }
export const tag = (p: { n: number; mime?: string }) => (p.mime ? `[Image #${p.n}]` : `[File #${p.n}]`)
// The pics the text still references, in the order their placeholders first appear (the order they are sent in).
export function kept(text: string, pics: Pic[]): Pic[] {
  return pics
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
// The length of a live placeholder the text before the cursor ends with, else 0: ⌫ removes it whole.
export const tagBefore = (before: string, pics: Pic[]) => pics.map(tag).find((s) => before.endsWith(s))?.length ?? 0
