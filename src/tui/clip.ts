// The client machine's clipboard text, links in its browser, and file paths a terminal pasted (client/clip-files.ts
// reads the files).
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'

import type { LocalAtt } from '../client/clip-files.ts'
import { runFile } from '../hostd/proc.ts'
import { urlArgv } from '../serve/main.ts'

// Linux: Wayland's wl-paste, else X11's xclip.
const LINUX_TEXT = `if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null; then wl-paste --no-newline; else xclip -selection clipboard -o; fi`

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

// An attachment in the composer, its tag's number with it (client/tags.ts).
export type Pic = LocalAtt & { n: number }
