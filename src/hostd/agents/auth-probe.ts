import type { AgentAuth } from '../../protocol.ts'

// Mutable for tests, and free of imports a preload must not load early: an in-process hostd finds this machine's agent
// CLIs on PATH, so test-setup.ts gives host.status one answer for every status command it would run.
export const authProbe: { fixed?: AgentAuth } = {}
