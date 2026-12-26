// Commands on another host: the source, a chat's host, sends a command and a copy of the project to the executor, which
// gives it processor, memory and disk. Its network, names and logins stay the source's (hostd/lend-link.ts). Free of
// zod and node imports.
import type { LendSettings } from '../settings-schema.ts'

// HostSettings.lend's values where the human set none. memory: GB.
export const LEND_DEFAULTS = { memory: 8, cpus: 4, max: 1, battery: false, keepDays: 7 } as const
export type LendLimits = { memory: number; cpus: number; max: number; battery: boolean; keepDays: number }
export const lendLimits = (s: LendSettings | undefined): LendLimits => ({
  memory: s?.memory ?? LEND_DEFAULTS.memory,
  cpus: s?.cpus ?? LEND_DEFAULTS.cpus,
  max: s?.max ?? LEND_DEFAULTS.max,
  battery: s?.battery ?? LEND_DEFAULTS.battery,
  keepDays: s?.keepDays ?? LEND_DEFAULTS.keepDays,
})
