// Values as the text that both frontends show: a duration, an age, a size, a cut line. It reads no state.
import { t } from '../i18n/index.ts'
import { shownCommand } from '../lib/shell-words.ts'
import { Duration } from '../lib/time.ts'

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
// A duration, two units at most: "37m", "3h46m", "2d4h".
export function span(ms: number, separator = '') {
  const m = Math.max(0, Math.round(ms / Duration.Minute)),
    h = Math.floor(m / 60)
  const u = (k: 'dur.m' | 'dur.h' | 'dur.d', n: number) => (n ? t(k, { n }) : '')
  return m < 60
    ? t('dur.m', { n: m })
    : m < 1440
      ? [u('dur.h', h), u('dur.m', m % 60)].filter(Boolean).join(separator)
      : [u('dur.d', Math.floor(h / 24)), u('dur.h', h % 24)].filter(Boolean).join(separator)
}

// A running or finished step's or turn's time, one format everywhere: "35.2s", "2m 35.2s", "1h 2m". tenths: off
// with reduced motion (whole seconds). Rounds once, so 59.96 s reads "1m 0.0s", never "60.0s".
export function timer(ms: number, tenths = true) {
  const per = tenths ? 10 : 1,
    x = Math.max(0, Math.round((ms / 1000) * per)),
    min = 60 * per
  const s = (k: number) => (tenths ? (k / 10).toFixed(1) : String(k))
  if (x < min) return t('dur.s', { s: s(x) })
  if (x < 60 * min) return t('dur.ms', { m: Math.floor(x / min), s: s(x % min) })
  return t('dur.hm', { h: Math.floor(x / (60 * min)), m: Math.floor(x / min) % 60 })
}
// Since when, in one unit: "now", "3m", "2h", "5d".
export function ago(ms: number) {
  const m = Math.floor(ms / Duration.Minute),
    h = Math.floor(m / 60)
  return m < 1
    ? t('dur.now')
    : m < 60
      ? t('dur.m', { n: m })
      : h < 24
        ? t('dur.h', { n: h })
        : t('dur.d', { n: Math.floor(h / 24) })
}
// The last n lines of a task's output tail, as plain text.
export const lastLines = (s: string, n = 20) => s.replace(ANSI, '').trimEnd().split('\n').slice(-n).join('\n')
// A size in bytes as both frontends show it. byteParts: the figure and its unit apart, the app sets the
// unit in a lighter face.
export const byteParts = (n: number): [string, string] =>
  n >= 2 ** 30 ? [(n / 2 ** 30).toFixed(1), 'GB'] : [(n / 2 ** 20).toFixed(1), 'MB']
export const bytes = (n: number) => byteParts(n).join(' ')
