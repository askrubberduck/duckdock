// The MCP server's automation_draft (mcp/mcp.ts): an ordinary chat's agent puts a draft into the library, and the human turns
// it on.
import { randomUUID } from 'node:crypto'

import { type AutomationPlace, type Params, type Result, type Session } from '../../protocol.ts'
import { asAutomationId } from '../../protocol/ids.ts'
import { automation } from '../../schema/params/automation.ts'
import { parse } from '../../schema/settings.ts'
import type { createKitLibrary } from '../kits/library.ts'

export function createAutomationDraft(o: {
  library: ReturnType<typeof createKitLibrary>
  caller: (token: string) => Session // the token's chat, if it may write to the library (kits/agent.ts)
  readOnly: (s: Session) => boolean
  place: (s: Session) => AutomationPlace // its project's
}) {
  // On this host alone, a chat of its in auto: the human widens it as they turn it on.
  return (p: Params<'automation.agent_draft'>): Result<'automation.agent_draft'> => {
    const s = o.caller(p.token)
    if (o.readOnly(s)) throw new Error('a read-only chat drafts no automation')
    const { list, put } = o.library.automations,
      old = list().automations.find((a) => a.draft && a.name === p.name),
      x = p.action
    const draft = {
      id: old?.id ?? asAutomationId(randomUUID()),
      name: p.name,
      on: false,
      draft: s.id,
      sources: [{ kind: 'schedule', cron: p.cron, tz: p.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone }],
      hosts: { kind: 'machines', ids: [o.library.state().id] },
      places: [x.kind === 'send' || p.where === 'own' ? { kind: 'own' } : o.place(s)],
      ...(p.check && { check: p.check }),
      action:
        x.kind === 'chat'
          ? { ...x, agent: s.agent, permission: 'auto' }
          : x.kind === 'send'
            ? { ...x, session: s.id }
            : x,
    }
    put({ automation: parse(automation, draft, 'automation') })
    return { replaced: !!old }
  }
}
