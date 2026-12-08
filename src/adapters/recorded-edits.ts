// Tests' shared fixtures: each agent's recorded edit turn (fixtures/*-edit.jsonl) as its adapter maps it. Real
// sessions: claude, opencode and antigravity edit a.txt ("three" to "THREE") and write b.txt; codex also deletes
// c.txt in the same call.
import { join } from 'node:path'

import type { AdapterEvent } from '../protocol.ts'
import { newAcpState } from './acp.ts'
import { mapAgyUpdate } from './antigravity.ts'
import { mapClaudeMessage } from './claude-events.ts'
import { mapCodexNotification } from './codex-events.ts'
import { mapOpencodeEvent, newState } from './opencode-events.ts'

export const lines = async (name: string): Promise<any[]> =>
  (await Bun.file(join(import.meta.dir, 'fixtures', name)).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

export async function recordedEdits(): Promise<
  Record<'claude' | 'codex' | 'opencode' | 'antigravity', AdapterEvent[]>
> {
  const cost = { total: 0 },
    started = new Set<string>()
  const oc = await lines('opencode-v2-edit.jsonl'),
    st = newState(oc.find((e) => e.type === 'session.execution.started')!.data.sessionID)
  const agy = newAcpState()
  return {
    claude: (await lines('claude-edit.jsonl')).flatMap((m) => mapClaudeMessage(m, cost)),
    codex: (await lines('codex-edit.jsonl')).flatMap((m) => mapCodexNotification(m.method, m.params, started)),
    opencode: oc.flatMap((e) => mapOpencodeEvent(e, st)),
    antigravity: (await lines('antigravity-edit.jsonl'))
      .filter((m) => m.method === 'session/update')
      .flatMap((m) => mapAgyUpdate(m.params, agy)),
  }
}
