// What wakes a chat after its turn (the agent's wake_me, hostd/alarms.ts). Free of zod and node imports: the app bundles it.
import { Duration } from '../lib/time.ts'

// at: the time that it set, or the longest wait for the checks of prs.
export type Alarm = { at: number; prs?: number[] }
export const ALARM_MAX_MIN = Duration.Day / Duration.Minute
export const ALARM_PRS = 10
export const ALARM_NOTE = 1000 // characters of the agent's note to itself
// The longest wait for checks with no time given.
export const ALARM_CHECKS_MIN = 60
