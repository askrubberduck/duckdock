// The words that the factory's models read and write, and what hostd takes of an answer. No I/O.
import type { z } from 'zod'

import { isoDay } from '../../../lib/time.ts'
import { cut } from './policy.ts'

export const line = (s: string, n: number) => cut(s.replace(/\s+/g, ' ').trim(), n)

// A task's title whole, without its key: the human's card has no codes.
export const headOf = (r: { key: string; prompt: string | null }) => {
  const s = (r.prompt ?? '').split('\n', 1)[0]!.trim()
  return s.startsWith(`${r.key}: `) ? s.slice(r.key.length + 2) : s
}

export const parsed = <T>(text: string, schema: z.ZodType<T>, clean: <V>(v: V) => V = (v) => v): T | null => {
  try {
    return clean(schema.safeParse(JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? '')).data ?? null)
  } catch {
    return null
  }
}
// The end of the day that an answer names; null: it has passed, or there is no such day.
export const endOfDay = (day: string, now: number) => {
  const at = Date.parse(`${day}T23:59:59`)
  return at > now && isoDay(at) === day ? at : null
}
export const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
