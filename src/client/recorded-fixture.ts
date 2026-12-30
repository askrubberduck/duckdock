// Tests' shared fixtures: a recorded agent stream (src/adapters/fixtures/*.jsonl) as its adapter maps it and hostd logs
// it, one second apart from ts 1000.
import { join } from 'node:path'

import { mapClaudeMessage } from '../adapters/claude-events.ts'
import { mapCodexNotification } from '../adapters/codex-events.ts'
import { mapOpencodeEvent, newState } from '../adapters/opencode-events.ts'
import type { AdapterEvent, AgentEvent, SessionEvent } from '../protocol.ts'
import { asSessionId } from '../protocol/ids.ts'

const lines = async (name: string): Promise<any[]> =>
  (await Bun.file(join(import.meta.dir, '../adapters/fixtures', name)).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

export const logged = (es: (AdapterEvent | AgentEvent)[]) =>
  es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: (i + 1) * 1000 }) as SessionEvent)

// Messages as claude's SDK and codex's app server send them (notifications only), mapped by their adapter.
export const fromClaude = (ms: any[]) => {
  const cost = { total: 0 }
  return ms.flatMap((m) => mapClaudeMessage(m, cost))
}
export const fromCodex = (ms: { method: string; params: unknown; id?: number }[]) => {
  const started = new Set<string>()
  return ms.filter((m) => m.id === undefined).flatMap((m) => mapCodexNotification(m.method, m.params, started))
}

// The adapter events of fixtures/<name>.jsonl: claude-*, codex-* or opencode-v2-*.
export async function mapped(name: string): Promise<AdapterEvent[]> {
  const ms = await lines(`${name}.jsonl`)
  if (name.startsWith('claude-')) return fromClaude(ms)
  if (name.startsWith('codex-')) return fromCodex(ms)
  const st = newState(ms.find((e) => e.type === 'session.execution.started')!.data.sessionID)
  return ms.flatMap((e) => mapOpencodeEvent(e, st))
}

export const recorded = async (name: string) => logged(await mapped(name))
