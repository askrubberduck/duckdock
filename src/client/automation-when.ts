// An automation's schedule: cron and the fields that the form shows of it, and its words.
import { locale, t } from '../i18n/index.ts'
import { type Automation, BOTS, type ForgeSource } from '../protocol.ts'
import { clock } from './look.ts'
import { span } from './store.ts'

// A schedule as the form shows it; cron: the rest. n divides the hour, or the last step of each hour is short.
export const EVERY = [5, 10, 15, 20, 30] as const
export const PERIODS = ['every', 'hourly', 'daily', 'weekdays', 'weekly', 'cron'] as const
export type Period = (typeof PERIODS)[number]
export type When = { k: Period; n: number; minute: number; time: string; day: number; cron: string }
export const WHEN: When = { k: 'daily', n: 15, minute: 0, time: '09:00', day: 1, cron: '0 9 * * *' }
const two = (n: number) => String(n).padStart(2, '0')
export function whenOf(cron: string): When {
  const f = cron.trim().split(/\s+/),
    [m = '', h = '', dom, mon, dow = ''] = f,
    n = Number(/^\*\/(\d+)$/.exec(m)?.[1])
  const was = { ...WHEN, cron }
  if (f.length !== 5 || dom !== '*' || mon !== '*') return { ...was, k: 'cron' }
  if (h === '*' && dow === '*' && EVERY.some((x) => x === n)) return { ...was, k: 'every', n }
  if (!/^\d+$/.test(m)) return { ...was, k: 'cron' }
  if (h === '*' && dow === '*') return { ...was, k: 'hourly', minute: Number(m) }
  if (!/^\d+$/.test(h)) return { ...was, k: 'cron' }
  const time = `${two(Number(h))}:${two(Number(m))}`
  if (dow === '*') return { ...was, k: 'daily', time }
  if (dow === '1-5') return { ...was, k: 'weekdays', time }
  return /^[0-6]$/.test(dow) ? { ...was, k: 'weekly', time, day: Number(dow) } : { ...was, k: 'cron' }
}
// '' while a field is empty.
export function cronOf(w: When): string {
  if (w.k === 'cron') return w.cron.trim()
  if (w.k === 'every') return `*/${w.n} * * * *`
  if (w.k === 'hourly') return w.minute >= 0 && w.minute < 60 ? `${w.minute} * * * *` : ''
  const [h, m] = w.time.split(':').map(Number)
  if (h === undefined || m === undefined || Number.isNaN(h + m)) return ''
  return `${m} ${h} * * ${w.k === 'daily' ? '*' : w.k === 'weekdays' ? '1-5' : w.day}`
}
export function weekday(day: number) {
  const d = new Intl.DateTimeFormat(locale(), { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2026, 0, 4 + day)) // the 4th: a Sunday
  return d[0]!.toUpperCase() + d.slice(1)
}
const whenText = (w: When) =>
  w.k === 'every'
    ? t('auto.when.everyN', { n: w.n })
    : w.k === 'hourly'
      ? w.minute
        ? t('auto.when.hourlyAt', { m: two(w.minute) })
        : t('auto.when.hourly')
      : w.k === 'daily'
        ? t('auto.when.dailyAt', { time: w.time })
        : w.k === 'weekdays'
          ? t('auto.when.weekdaysAt', { time: w.time })
          : w.k === 'weekly'
            ? t('auto.when.weeklyAt', { day: weekday(w.day), time: w.time })
            : w.cron
export const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const zoned = (tz: string) => (tz === myZone() ? '' : ` · ${tz}`)
export function scheduleText({ sources: [s] }: Pick<Automation, 'sources'>) {
  if (!s) return t('auto.when.never')
  if (s.kind === 'bot') return t('auto.when.bot', { name: BOTS[s.bot].name })
  return s.kind === 'schedule'
    ? whenText(whenOf(s.cron)) + zoned(s.tz)
    : [t(`auto.event.${s.event}`), ...(s.kind === 'forge' ? conditions(s) : [])].filter(Boolean).join(' · ')
}
// What a forge's event asks for beyond the default.
const conditions = ({ event, author, branch, label }: ForgeSource) => [
  label && t('auto.if.label', { label }),
  branch && t('auto.if.branch', { branch }),
  author !== 'team' && event !== 'release-new' && t(`auto.who.${author}`),
]
export const inText = (at: number, now = Date.now()) => t('auto.in', { time: span(Math.max(60_000, at - now), ' ') })
// Today's time alone, another day's with its date.
export function atText(at: number, now = Date.now()) {
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000)
  if (!days) return clock(at)
  const day = new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(at)
  return `${day}, ${clock(at)}`
}
