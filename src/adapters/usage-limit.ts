import { Duration } from '../lib/time.ts'
import type { AdapterEvent, UsageWindow } from '../protocol.ts'

type Limit = Extract<AdapterEvent, { type: 'usage_limit' }>

export function limitReset(windows: readonly UsageWindow[], now = Date.now()): number | null {
  const full = windows.filter((w) => w.status === 'rejected' || (w.usedPercent ?? 0) >= 100)
  if (full.some((w) => w.resetsAt === null)) return null
  return Math.max(0, ...full.map((w) => w.resetsAt ?? 0).filter((at) => at > now)) || null
}

const QUOTA =
  /\brate[\s_-]*limit(?:ed|ing|_exceeded)?\b|\busage[\s_-]+limit\b|\b(?:weekly|daily|monthly|five.hour|5.hour) limit\b|\b(?:quota|insufficient_quota|quota_exceeded)\b|\btoo many requests\b|\b(?:HTTP|API error)\s*:?\s*429\b|\b(?:out of credits|credits required|credit balance is too low)\b/i
const OTHER_LIMIT =
  /\b(?:context (?:window|length|limit)|input (?:length|limit)|(?:max(?:imum)?|too many) (?:output )?tokens|billing quota configuration)\b/i

// A throttle that names tokens (Bedrock's "429 Too many tokens, please wait") is a rate limit all the same.
const THROTTLE = /\b429\b|please wait|throttl/i
// Not a usage limit, nor an outage that waiting mends: the context, the tokens, the account's billing setup. The
// factory judges such a turn (outage below), as the session shows it as an error.
const notALimit = (message: string) => OTHER_LIMIT.test(message) && !THROTTLE.test(message)

// A rate limit by its type or class name too (rate_limit_error, RateLimitError), and an overload.
const OVERLOAD = /\brate[\s_-]*limit|\b(?:overloaded(?:_error)?|capacity|429|529|503)\b/i

// A turn that failed at the provider, not at the task: a usage limit or an overload. Waiting mends it.
export const outage = (message: string) => !notALimit(message) && (QUOTA.test(message) || OVERLOAD.test(message))

const UNIT: Record<string, number> = { h: Duration.Hour, m: Duration.Minute, s: 1000 }

export function usageLimit(
  message: string,
  { resetAt, confirmed, retry }: { resetAt?: number | null; confirmed?: boolean; retry?: true } = {},
): Limit | undefined {
  if (!confirmed && (notALimit(message) || !QUOTA.test(message))) return
  const iso =
    /\b(?:resets?(?:\s+at)?|try again (?:at|after))\s*:?\s*(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))/i.exec(
      message,
    )
  // agy: "Resets in 1h18m4s"
  const rel = /\bresets? in\s+((?:\d+[hms]\s*)+)/i.exec(message)?.[1]
  const ms = rel ? [...rel.matchAll(/(\d+)([hms])/gi)].reduce((s, [, n, u]) => s + +n! * UNIT[u!.toLowerCase()]!, 0) : 0
  const at = resetAt ?? (iso?.[1] ? Date.parse(iso[1]) : ms ? Date.now() + ms : 0)
  return {
    type: 'usage_limit',
    message,
    resetAt: Number.isFinite(at) && at > Date.now() ? at : null,
    ...(retry && { retry }),
  }
}

export const limitOrError = (
  message: string,
  opts?: Parameters<typeof usageLimit>[1],
): Limit | Extract<AdapterEvent, { type: 'error' }> => usageLimit(message, opts) ?? { type: 'error', message }
