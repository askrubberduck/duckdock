// Values as the text that both frontends show: a size, a count, a cut line. It reads no state.
import { shownCommand } from '../lib/shell-words.ts'

// A tool input's one line, cut at 60 characters with "…" as toolArg's.
const cut60 = (s: string) => s.replace(/^(.{60}).+/s, '$1…')
export function summary(input: unknown): string {
  if (typeof input === 'string') return cut60(input)
  if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>
    const v =
      o.command
      ?? o.file_path
      ?? o.path
      ?? o.pattern
      ?? o.url
      ?? o.description
      ?? Object.values(o).find((x) => typeof x === 'string')
    if (typeof v === 'string') return cut60((v === o.command ? shownCommand(v) : v).split('\n')[0]!)
  }
  return ''
}

// Script output: the last 200 KB, cut at a line's start (a cut escape sequence would show as text).
export const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]|\r/g
const CAP = 200_000
export const tail = (s: string) => (s.length > CAP ? s.slice(s.indexOf('\n', s.length - CAP) + 1) : s)
// At most n characters, the last one an ellipsis when cut.
export const capped = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
// An image chip's parts: "png", "340 KB".
export const imgExt = (mime: string) => mime.slice(6).replace('jpeg', 'jpg')
export const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`

// 693000 -> "693k", 1000000 -> "1M", 1050000 -> "1.1M"
export const tokens = (n: number) =>
  n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
// The last n lines of a task's output tail, as plain text.
export const lastLines = (s: string, n = 20) => s.replace(ANSI, '').trimEnd().split('\n').slice(-n).join('\n')
// A size in bytes as both frontends show it. byteParts: the figure and its unit apart, the app sets the
// unit in a lighter face.
export const byteParts = (n: number): [string, string] =>
  n >= 2 ** 30 ? [(n / 2 ** 30).toFixed(1), 'GB'] : [(n / 2 ** 20).toFixed(1), 'MB']
export const bytes = (n: number) => byteParts(n).join(' ')
