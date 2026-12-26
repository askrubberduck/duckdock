// The MCP server's kit tools (mcp.ts kit_list, kit_read, kit_save) over the kit library: an ordinary chat's agent reads
// kits and saves one from a folder of its workspace. What it saves waits for the human's kit.approve (kit-library.ts
// hold), so a chat whose agent asks nobody (bypass) puts nothing on a host. A read-only chat lists and reads, and saves
// nothing; a line's and a reviewer's chat gets none of it. Its automation_draft puts a draft beside the kits, by the same
// rule: the human turns it on.
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { join } from 'node:path'

import { KIT_AGENTS } from '../agents.ts'
import {
  SETUP_ITEMS,
  type SetupCmds,
  type SetupId,
  setupIn,
  setupLine,
  setupPlan,
  toolsWith,
} from '../client/setup-kit.ts'
import { asAutomationId } from '../ids.ts'
import { editKit, filesOf, type Kit, kitOf, kitTools, showKit } from '../kit.ts'
import { automation } from '../params-automation-schema.ts'
import { type AutomationPlace, HostError, type Params, type Result, type Session } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import type { createKitLibrary } from './kit-library.ts'

const TEXT = 256 << 10 // a file's bytes an agent reads whole

export function createKitAgent(o: {
  library: ReturnType<typeof createKitLibrary>
  chat: (token: string) => Session // the token's chat; a line's is refused
  opts: (s: Session) => { reviewOf?: unknown; readOnly?: boolean }
  at: (s: Session, path: string) => string // a path of its workspace, real; one out of it is refused
  place: (s: Session) => AutomationPlace // its project's
  automationsOn: () => boolean
  hubbed: () => boolean // this host has a hub: the library is there
}) {
  const caller = (token: string) => {
    const s = o.chat(token)
    if (o.opts(s).reviewOf) throw new Error('a reviewer chat has no kit tools')
    if (o.hubbed())
      throw new HostError('hub', "the kit library is on this host's hub: ask the human to open a chat there")
    // ponytail: the folder is the sign. One left by an old hub or a Mac whose hub is elsewhere passes; kits saved there
    // go nowhere. The client would have to tell each host where the source is.
    if (!o.library.here())
      throw new HostError(
        'hub',
        'the kit library is not on this host: ask the human to open a chat on their own computer or their hub',
      )
    return s
  }
  const need = (name: string) => {
    const k = o.library.kit(name)
    if (!k) throw new Error(`no kit ${name} in the library`)
    return k
  }
  // items in place of the kit's: [tools] and [commands] as the editor makes them.
  const withItems = (k: Kit, items: SetupId[]) => {
    const m = k.manifest,
      had = setupIn(kitTools(m))
    const commands: SetupCmds = Object.fromEntries(
      setupPlan(items).items.map((i) => [
        i,
        m.commands?.[i] ?? (had.includes(i) ? {} : { setup: setupLine(i, m.agents ?? KIT_AGENTS) }),
      ]),
    )
    const next = toolsWith(m.tools, items, m.name, commands)
    return editKit(
      k,
      {
        name: m.name,
        base: k.version,
        tools: next.tools,
        commands: next.commands,
      },
      () => null,
    )
  }
  return {
    list: (p: Params<'kit.agent_list'>): Result<'kit.agent_list'> => {
      caller(p.token)
      const g = o.library.groups().groups
      return {
        ...o.library.list(),
        items: Object.keys(SETUP_ITEMS),
        groups: Object.fromEntries(Object.entries(g).map(([id, x]) => [id, x.name])),
      }
    },
    read: (p: Params<'kit.agent_read'>): Result<'kit.agent_read'> => {
      caller(p.token)
      const k = need(p.name)
      if (p.path === undefined) return { kit: showKit(k) }
      const f = k.files.get(p.path)
      if (!f) throw new Error(`no ${p.path} in kit ${p.name}`)
      if (f.data.length > TEXT) throw new Error(`${p.path} is over ${TEXT >> 10} KB`)
      try {
        return { version: k.version, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(f.data) }
      } catch {
        throw new Error(`${p.path} is not text`)
      }
    },
    save: (p: Params<'kit.agent_save'>): Result<'kit.agent_save'> => {
      const s = caller(p.token)
      if (o.opts(s).readOnly) throw new Error('a read-only chat saves no kit')
      if (p.drop && p.base === undefined) throw new Error('drop needs base: a new kit has nothing to drop')
      // A folder swapped for a link after its check: each file opened is the one at its path now, in the workspace. A
      // hard link may be a file from anywhere.
      const files = filesOf(o.at(s, p.folder), (path, st) => {
        const now = statSync(o.at(s, join(p.folder, path)))
        if (now.dev !== st.dev || now.ino !== st.ino) throw new Error(`${path} changed while it was read`)
        if (st.nlink > 1) throw new Error(`${path} is a hard link: a kit holds regular files only`)
      })
      let k: Kit
      if (p.base === undefined) k = kitOf(files)
      else {
        const was = need(p.name)
        const put = [...files].map(([path, f]) => ({ path, data: Buffer.from(f.data).toString('base64'), x: f.x }))
        k = editKit(was, { name: p.name, base: p.base, drop: p.drop, put }, () => null)
      }
      if (p.items) k = withItems(k, p.items)
      return o.library.save(k.files, p.name, p.base ?? null)
    },
    // On this host alone, a chat of its in auto: the human widens it as they turn it on.
    draft: (p: Params<'automation.agent_draft'>): Result<'automation.agent_draft'> => {
      const s = caller(p.token)
      if (!o.automationsOn()) throw new HostError('refused', 'automations are off in the Labs')
      if (o.opts(s).readOnly) throw new Error('a read-only chat drafts no automation')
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
    },
  }
}
