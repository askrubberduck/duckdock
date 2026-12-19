// The call that started each of claude's tasks. The CLI names a subagent it resumes by two calls: its steps by the
// Agent call that started it, its task by the SendMessage that resumed it. A task keeps its first call here, so its
// steps, progress and end all go under one.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { claudeAgentMeta } from '../external-transcript-schema.ts'

export type TaskCalls = ReturnType<typeof taskCalls>
// saved: the first call of an agent this process did not start (hostd restarted since).
export function taskCalls(saved?: (task: string) => string | undefined) {
  const first = new Map<string, string>()
  return (task: string | undefined, named: string | undefined, agent = false) => {
    if (!task) return named
    const known = first.get(task)
    if (known || !named) return known
    const call = (agent && saved?.(task)) || named
    first.set(task, call)
    return call
  }
}

// What the CLI saved of a session's subagent, beside its transcript; none readable: undefined.
export function savedCall(home: string, session: string, task: string) {
  if (![session, task].every((x) => /^[\w-]+$/.test(x))) return
  const projects = join(home, 'projects')
  try {
    const [file] = new Bun.Glob(`*/${session}/subagents/agent-${task}.meta.json`).scanSync(projects)
    return (
      file && (claudeAgentMeta.parse(JSON.parse(readFileSync(join(projects, file), 'utf8'))).toolUseId ?? undefined)
    )
  } catch {
    return
  }
}
