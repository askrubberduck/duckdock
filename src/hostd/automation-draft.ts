// The MCP server's automation_draft (mcp.ts): an ordinary chat's agent puts a draft into the library, and the human turns
// it on.
import { randomUUID } from 'node:crypto'

import { asAutomationId } from '../ids.ts'
import { automation } from '../params-automation-schema.ts'
import { type AutomationPlace, HostError, type Params, type Result, type Session } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import type { createKitLibrary } from './kit-library.ts'

export function createAutomationDraft(o: {
  library: ReturnType<typeof createKitLibrary>
  caller: (token: string) => Session // the token's chat, if it may write to the library (kit-agent.ts)
  readOnly: (s: Session) => boolean
  place: (s: Session) => AutomationPlace // its project's
  on: () => boolean // the lab
}) {
  // On this host alone, a chat of its in auto: the human widens it as they turn it on.
  return (p: Params<'automation.agent_draft'>): Result<'automation.agent_draft'> => {
    const s = o.caller(p.token)
    if (!o.on()) throw new HostError('refused', 'automations are off: turn them on in Settings, Automations')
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
