// Commands on another host: the source, a chat's host, sends a command and a copy of the project to the executor, which
// gives it processor, memory and disk. Its network, names and logins stay the source's (hostd/lend-link.ts). Free of
// zod and node imports.
import type { LendSettings, MachineId } from '../settings-schema.ts'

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
// Whether this host's human lets a machine run commands here.
export const letsIn = (s: LendSettings | undefined, m: MachineId) => !!s?.on && !!s.from?.some((x) => x.machine === m)

// An environment that this host keeps for another one. name: the source's own word for it. from: the source's name.
// at: its last use. disk: bytes. idle: it is up with no command; stopped: its files stay, it takes no CPU or memory.
export type LendRow = {
  machine: MachineId
  name: string
  from: string
  project: string
  state: 'run' | 'idle' | 'stopped'
  at: number
  disk: number
}

// What a command on another host did (remote.run). host: that one's name. ms: files: both ways, with what the
// environment needed. back: the files that came into the workspace, up to 50 of them named; conflicts: those that changed
// here meanwhile and stay as they are, aside: the folder with the other version; refused: no path for a file here.
export type RemoteRun = {
  state: 'done' | 'timeout' | 'stopped'
  host: string
  code: number | null
  output: string
  ms: { command: number; files: number }
  back: { count: number; paths: string[] }
  conflicts?: { paths: string[]; aside: string }
  refused?: string[]
  held?: string[]
}
