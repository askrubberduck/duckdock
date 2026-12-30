// Remote Control: claude itself links its session to claude.ai and reads its own login; duckdock switches the link and
// takes in what the human does there. The SDK has the call (Query.enableRemoteControl) but does not type it: package.json
// pins its exact version.
import type { PermissionMode as SdkPermissionMode, Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk'

import { type AdapterEvent, HostError, type ImageInput } from '../protocol.ts'
import { claudeAiContent, claudeAnswered, claudeRemoteOn, claudeRemoteSays } from '../schema/external/external.ts'
import { parse } from '../schema/settings.ts'

type RemoteQuery = Query & {
  enableRemoteControl(on: boolean, name?: string, o?: { reattachSessionId?: string }): Promise<unknown>
}

// An ask that claude.ai answered is withdrawn here at once, and its call's result says how. A call that runs this long
// was allowed: a refused one ends at once.
const ANSWER_MS = 2000

export function claudeRemote(o: {
  q: () => Query // RemoteQuery, as the pinned SDK makes it
  emit: (e: AdapterEvent) => void
  work: () => SdkPermissionMode // the chat's own mode outside plan
  inPlan: () => boolean
  planDone: () => void // a plan approved on claude.ai: the chat is out of plan mode
  idleSaid: () => void // a message from claude.ai, about to open its turn
  model?: string
}) {
  let on = false,
    final = false, // the CLI's last word on a link that did not come up: not without the human
    model = o.model
  const granted = new Set<string>(['plan', 'default']) // default asks for all: never wider than the chat's
  const held = new Map<string, { timer: Timer; plan: boolean }>()
  const settle = (id: string, allowed: boolean) => {
    const h = held.get(id)
    if (!h) return
    clearTimeout(h.timer)
    held.delete(id)
    o.emit({ type: 'ask_closed', id, ...(allowed && { allowed: true }) })
    if (!h.plan || !allowed) return
    // The CLI leaves plan mode for a mode of its own choice: the chat's, as an approval in duckdock does
    o.planDone()
    restore()
  }
  const settleAll = (allowed: boolean) => {
    for (const id of held.keys()) settle(id, allowed)
  }
  const restore = () =>
    void o
      .q()
      .setPermissionMode(o.inPlan() ? 'plan' : o.work())
      .catch((e: Error) => o.emit({ type: 'error', message: `claude: permission mode: ${e.message}` }))
  // The human picks a permission in duckdock: claude.ai may tighten it, never widen it.
  const foreign = (mode: string | undefined) => on && !!mode && mode !== o.work() && !granted.has(mode)

  const pickModel = async (id: string) => {
    const rows = await o
      .q()
      .supportedModels()
      .catch(() => [])
    const def = rows.find((r) => r.value === 'default'),
      is = (r: (typeof rows)[number]) => r.value === id || r.resolvedModel === id
    if (model ? rows.some((r) => r.value === model && is(r)) || model === id : def && is(def)) return // as it is
    model = rows.find((r) => r !== def && is(r))?.value ?? id
    o.emit({ type: 'model', model })
  }

  function said(raw: unknown) {
    const c = claudeAiContent.safeParse(raw),
      blocks = !c.success ? [] : typeof c.data === 'string' ? [{ type: 'text' as const, text: c.data }] : c.data
    const text = blocks.flatMap((x) => (x?.type === 'text' ? [x.text] : [])).join('\n'),
      images = blocks.flatMap((x): ImageInput[] =>
        x?.type === 'image' ? [{ mime: x.source.media_type, data: x.source.data }] : [],
      )
    if (text.trim() || images.length) o.emit({ type: 'said', text, ...(images.length && { images }) })
    else o.emit({ type: 'error', message: 'Remote Control: a message from claude.ai could not be read' })
  }

  return {
    foreign,
    grant: (mode: string) => void granted.add(mode),
    model: (m: string | undefined) => void (model = m),
    // The CLI withdrew an ask: a stop, or an answer on claude.ai. stopped: the human stopped the turn here.
    withdrawn(id: string, plan: boolean, stopped: boolean) {
      if (!on || stopped) return o.emit({ type: 'ask_closed', id })
      held.set(id, { plan, timer: setTimeout(() => settle(id, true), ANSWER_MS) })
      o.emit({ type: 'ask_away', id })
    },
    // Each message of the CLI's, before it is mapped. true: a mode claude.ai set, already set back.
    read(m: SDKMessage): boolean {
      if (m.type === 'user') {
        // claude.ai's messages carry an origin; the replay of duckdock's own sends has none
        if (!m.parent_tool_use_id && 'isReplay' in m && m.isReplay && m.origin?.kind === 'human') {
          o.idleSaid()
          said(m.message.content)
        }
        if (held.size)
          for (const x of claudeAnswered.safeParse(m).data?.tool_result_meta ?? [])
            settle(x.id, x.permission_decision?.decision === 'accept')
      }
      if (m.type === 'result') settleAll(false)
      if (m.type !== 'system') return false
      if ((m.subtype === 'init' || m.subtype === 'status') && foreign(m.permissionMode)) {
        restore()
        return true
      }
      const x = claudeRemoteSays.safeParse(m).data
      if (x?.subtype === 'bridge_state' && x.state === 'failed') {
        final = x.failure_kind === 'terminal'
        if (on) {
          on = false
          o.emit({ type: 'remote_lost', message: x.detail || 'the link to claude.ai failed', ...(final && { final }) })
        }
      }
      if (on && x?.subtype === 'session_metadata' && x.metadata.model) void pickModel(x.metadata.model)
      if (on && x?.subtype === 'session_title_changed') o.emit({ type: 'title', title: x.title })
      return false
    },
    async link({ name, session }: { name: string; session?: string }) {
      final = false
      try {
        const again = session ? { reattachSessionId: session } : undefined
        const r = await (o.q() as RemoteQuery).enableRemoteControl(true, name, again)
        const { bridge_session_id: id, session_url: url } = parse(claudeRemoteOn, r, "claude's Remote Control answer")
        on = true
        return { id, url }
      } catch (e) {
        await Bun.sleep(0) // the CLI says the kind of failure in a message of its own, read beside this answer
        throw final ? new HostError('refused', (e as Error).message) : e
      }
    },
    async unlink() {
      on = false
      settleAll(true) // not refused so far
      await (o.q() as RemoteQuery).enableRemoteControl(false)
    },
  }
}
