// Sandboxes: a disposable container for each workspace, where a chat runs code without the host's logins, keys and
// private network (hostd/sessions-sandbox.ts). The agent itself stays on the host. Free of zod and node imports.
import type { ProjectId, WorkspaceId } from '../params-schema.ts'
import type { HostSettings } from '../settings-schema.ts'

// HostSettings.sandbox's values where the human set none. memory: GB; max: sandboxes that run at one time.
export const SANDBOX_DEFAULTS = { memory: 4, cpus: 4, max: 3, network: true } as const
export type SandboxLimits = { memory: number; cpus: number; max: number; network: boolean }
export const sandboxLimits = (s: HostSettings['sandbox']): SandboxLimits => ({
  memory: s?.memory ?? SANDBOX_DEFAULTS.memory,
  cpus: s?.cpus ?? SANDBOX_DEFAULTS.cpus,
  max: s?.max ?? SANDBOX_DEFAULTS.max,
  network: s?.network ?? SANDBOX_DEFAULTS.network,
})
// What a project that names no image gets: git, a compiler, Python, Node and npm.
export const SANDBOX_IMAGE = 'node:26.13.0-trixie'

// Whether the engine can run a sandbox. gvisor: Docker answers, but the runtime that isolates is not there; docker: no
// Docker, or it does not answer (error says why).
export type SandboxEngineState = { state: 'ready' | 'gvisor' | 'docker'; version?: string; error?: string }
// prepare: files go in, or the project's setup runs; run: a command runs in it; idle: it is up with none; stopped: its files stay, it takes no CPU or memory.
export type SandboxRow = {
  workspace: WorkspaceId
  state: 'prepare' | 'run' | 'idle' | 'stopped'
  cpu: number
  rss: number
}
export type SandboxBuild = { project: ProjectId; cpu: number; rss: number }
