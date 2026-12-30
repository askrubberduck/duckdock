// Durations in milliseconds, and the calendar days of this machine's time zone. A field that a test or a
// setting may change is `1 * Duration.Minute`: a bare member has the enum's type, which takes no other number.
export enum Duration {
  Second = 1000,
  Minute = 60 * Second,
  Hour = 60 * Minute,
  Day = 24 * Hour,
  Week = 7 * Day,
}

// A calendar day lasts 23 or 25 hours when the clocks change, so never add Duration.Day to find the next one.
export const startOfDay = (ts: number) => new Date(ts).setHours(0, 0, 0, 0)
export const daysBetween = (from: number, to: number) => Math.round((startOfDay(to) - startOfDay(from)) / Duration.Day)
export const sameDay = (a: number, b: number) => startOfDay(a) === startOfDay(b)
// A local day as "2026-12-30".
export const isoDay = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
