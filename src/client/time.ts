// Time in words, for the app and the TUI: a duration, an age, a time of day, a day. It reads no state. Durations and
// calendar days themselves are src/lib/time.ts.
import { locale, t } from '../i18n/index.ts'
import { daysBetween, Duration } from '../lib/time.ts'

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

const fmt = (o: Intl.DateTimeFormatOptions, ts: number) => new Intl.DateTimeFormat(locale(), o).format(ts)
// A day and time, as "Dec 20, 05:24 PM"; none: empty.
export const when = (ms?: number) =>
  ms
    ? new Date(ms).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : ''
// A time of day and a date in the interface language (en 2:32 PM, ru 09:32): the app, the TUI and the factory's. A 24 h
// clock keeps two hour digits. clockWidth: its widest, for a column (the TUI board's).
export const clock = (ts: number) => {
  const h12 = new Intl.DateTimeFormat(locale(), { hour: 'numeric' }).resolvedOptions().hour12
  return fmt({ hour: h12 ? 'numeric' : '2-digit', minute: '2-digit' }, ts)
}
export const clockWidth = () => Math.max(...[23, 12].map((h) => clock(new Date(2026, 0, 1, h, 59).getTime()).length))
// A time of day with its seconds, for a log: 2:32:05 PM, 14:32:05.
export const clockSec = (ts: number) => new Date(ts).toLocaleTimeString(locale())
export const dateText = (ts: number) => new Date(ts).toLocaleDateString(locale())
// A day in words: December 21, and the year when it is far.
export const dayText = (ts: number) =>
  fmt(
    {
      day: 'numeric',
      month: 'long',
      ...(Math.abs(ts - Date.now()) > 300 * Duration.Day && { year: 'numeric' }),
    },
    ts,
  )
// Today: 14:32; within a week: Wed 14:32; else Oct 14, 14:32 (+ year when it differs).
export function fmtTime(ts: number, now = Date.now()) {
  const time = clock(ts)
  const days = daysBetween(ts, now)
  if (days === 0) return time
  if (days > 0 && days < 7) return `${fmt({ weekday: 'short' }, ts)} ${time}`
  const year = new Date(ts).getFullYear() !== new Date(now).getFullYear()
  return `${fmt({ day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) }, ts)}, ${time}`
}
// A day and its month alone: 21 December, 21 Dec, 21 Dec 2026.
export const dayMonth = (ts: number, month: 'long' | 'short' = 'long', year?: 'numeric') =>
  fmt({ day: 'numeric', month, year }, ts)
export const dateTimeText = (ts: number) => new Date(ts).toLocaleString(locale())
export const fullTime = (ts: number) => fmt({ dateStyle: 'full', timeStyle: 'medium' }, ts)
// Over the first message of a day: Today, Friday, December 12.
export function dayLine(ts: number, now = Date.now()) {
  const days = daysBetween(ts, now)
  const text =
    days < 2
      ? new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' }).format(-days, 'day')
      : days < 7
        ? new Intl.DateTimeFormat(locale(), { weekday: 'long' }).format(ts)
        : dayText(ts)
  return text.charAt(0).toUpperCase() + text.slice(1)
}
export const inText = (at: number, now = Date.now()) =>
  t('auto.in', { time: span(Math.max(Duration.Minute, at - now), ' ') })
// Today's time alone, another day's with its date.
export function atText(at: number, now = Date.now()) {
  const days = daysBetween(now, at)
  if (!days) return clock(at)
  const day = new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(at)
  return `${day}, ${clock(at)}`
}
// A time to come, as short as it goes: 18:00 today, Thu 9:00 within a week, else as atText.
export function soonText(at: number, now = Date.now()) {
  const days = daysBetween(now, at)
  return days > 0 && days < 7 ? `${fmt({ weekday: 'short' }, at)} ${clock(at)}` : atText(at, now)
}
// Local time; relative under a day.
export function resetText(at: number, now = Date.now()) {
  const d = at - now
  if (d < 0) return t('usage.resetsPast')
  if (d < Duration.Day) {
    const rtf = new Intl.RelativeTimeFormat(locale(), { style: 'short' })
    return t('usage.resets', {
      when:
        d < Duration.Hour
          ? rtf.format(Math.max(1, Math.round(d / Duration.Minute)), 'minute')
          : rtf.format(Math.round(d / Duration.Hour), 'hour'),
    })
  }
  return t('usage.resets', {
    when: new Date(at).toLocaleString(locale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }),
  })
}
