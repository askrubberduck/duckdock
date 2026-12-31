// Claude Code's own word on its sessions, for the terminals (hostd/term-agents.ts). It reports OSC 7501 only to a terminal
// that answers its query before the device attributes, and tmux answers those at once.
import { homedir } from 'node:os'
import { join } from 'node:path'

import { runFile } from '../node/proc.ts'
import type { AgentLive, ProgramStatus } from '../protocol.ts'
import { claudeSessions } from '../schema/external/external.ts'
import { configDir } from './claude-channel.ts'
import { mustExe } from './claude-exe.ts'

const KIND: Record<string, ProgramStatus['kind']> = {
  'permission prompt': 'permission',
  'sandbox request': 'permission',
  'worker request': 'permission',
  'input needed': 'question',
  'dialog open': 'question',
}
const statusOf = (status?: string | null, waitingFor?: string | null): ProgramStatus | undefined => {
  if (status === 'busy') return { state: 'working' }
  if (status === 'idle') return { state: 'idle' }
  if (status !== 'waiting') return undefined
  const kind = KIND[waitingFor ?? '']
  return { state: 'blocked', ...(kind && { kind }) }
}

export const live: AgentLive = {
  dir: (env) => join(configDir(env), 'sessions'),
  list: async (o) => {
    const r = await runFile([mustExe(o), 'agents', '--json'], { cwd: homedir(), timeoutMs: 10_000 })
    if (r.code !== 0) throw new Error(`claude agents: exit ${r.code ?? 'timeout'}`) // an older one has no --json
    return claudeSessions.parse(JSON.parse(r.stdout)).flatMap((x) => {
      const status = statusOf(x.status, x.waitingFor)
      return x.pid && status ? [{ pid: x.pid, status }] : []
    })
  },
}
