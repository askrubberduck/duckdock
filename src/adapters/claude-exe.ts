import { which } from '../hostd/proc.ts'

// The SDK wants a path: the setting, else a lookup in the PATH the agent runs with (an env PATH set in duckdock's
// layers wins over hostd's, as for codex and opencode, which are spawned by name).
export const claudeExe = (o: { binary?: string; env?: Record<string, string> }) =>
  o.binary ?? which('claude', o.env?.PATH)
export const mustExe = (o: { binary?: string; env?: Record<string, string> }) => {
  const exe = claudeExe(o)
  if (!exe) throw new Error('claude executable not found on PATH')
  return exe
}
