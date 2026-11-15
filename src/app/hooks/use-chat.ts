import { useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'

import { pendingApproval, pendingQuestion, state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { PermissionMode, Project, SessionEvent } from '../../protocol.ts'
import { useAttachments } from '../attach.tsx'
import { retryOf } from '../chat-turns.ts'
import { putDraft, useDrafts } from '../drafts.ts'
import {
  type Client,
  defaultPerm,
  type Overlay,
  type PlanPick,
  type Row,
  run,
  useHostSettings,
  usePlanDefault,
} from '../modals.tsx'
import { loadout, peekStatus, type Slot, useAvailability } from '../models.tsx'
import { useSlash } from '../slash.tsx'
import { isRemote } from '../tauri.ts'
// The open chat as App shows it: the composer's draft, model, plan and permission, what waits for an answer (an
// approval, a question, a held message), the turn's cost and retry, and whether Send can go.
import type { WsRow } from './use-workspace.ts'

export function useChat({
  client,
  view,
  setView,
  overlay,
  compose,
  setCompose,
  setPerm,
  plan,
  setPlan,
  sel,
  setSel,
  call,
  wsKey,
  wsRow,
  project,
  cur,
}: {
  client: Client
  view: string
  setView: Dispatch<SetStateAction<string>>
  overlay: Overlay | null
  compose: boolean
  setCompose: Dispatch<SetStateAction<boolean>>
  setPerm: Dispatch<SetStateAction<'' | PermissionMode>>
  plan: PlanPick
  setPlan: Dispatch<SetStateAction<PlanPick>>
  sel: Slot | null
  setSel: Dispatch<SetStateAction<Slot | null>>
  call: Client['call']
  wsKey: string | null
  wsRow: WsRow | undefined
  project: Project | undefined
  cur: Row | undefined
}) {
  const composing = !!wsRow && (compose || !cur)
  // Each chat keeps its own draft, as does each workspace's new-chat composer ("new:" + the workspace). They outlive a
  // quit and a reload (a restarted serve, desktop/src-tauri main.rs, whose error page shows the open one's text).
  const draftFor = !wsRow ? undefined : composing ? `new:${wsKey}` : cur?.key
  const [drafts, setDrafts] = useDrafts(draftFor)
  const text = (draftFor && drafts.get(draftFor)) || ''
  const setDraft = (k: string | undefined, v: string | ((was: string) => string)) =>
    k && setDrafts((m) => putDraft(m, k, typeof v === 'function' ? v(m.get(k) ?? '') : v))
  const setText = (v: string | ((was: string) => string)) => setDraft(draftFor, v)
  const pending = cur && pendingApproval(cur.key)
  const quest = cur && !pending ? pendingQuestion(cur.key) : undefined
  const events = cur ? (state.events.get(cur.key) ?? []) : []
  // With no approval pending, the latest message from another chat still held: y delivers it, n discards it.
  // length: the store may append in place.
  const lastHeld = useMemo(() => {
    const resolved = new Set(events.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
    return events.findLast(
      (e): e is Extract<SessionEvent, { type: 'message' }> => e.type === 'message' && !resolved.has(e.id),
    )
  }, [events, events.length])
  const held = cur && !pending ? lastHeld : undefined
  // The chat's cost so far: its turns' (hostd's Status panel sums the same); undefined until one reports it. Per new
  // event, not per render (length: the store may append in place).
  const cost = useMemo(
    () =>
      events.reduce<number | undefined>(
        (n, e) => (e.type === 'turn_end' && e.costUsd !== undefined ? (n ?? 0) + e.costUsd : n),
        undefined,
      ),
    [events, events.length],
  )
  const lastEnd = events.findLast((e) => e.type === 'turn_end') // the palette's Fork forks here
  // The last turn failed: Retry (y) sends its message again, images and files too. Its rid is the failed message's: a
  // second Retry of the same failure (a double press, an answer lost) sends it once.
  const failedMsg = cur?.session.status === 'error' ? retryOf(events) : undefined
  const retry =
    cur
    && failedMsg
    && (() =>
      void run(
        Promise.all([
          Promise.all(
            (failedMsg.images ?? []).map((x) =>
              call(cur.host.name, 'session.image', { session: cur.session.id, id: x.id }),
            ),
          ),
          Promise.all(
            (failedMsg.files ?? []).map((x) =>
              call(cur.host.name, 'session.file', { session: cur.session.id, id: x.id }),
            ),
          ),
        ]).then(([images, files]) =>
          call(cur.host.name, 'session.send', {
            rid: `retry:${cur.session.id}:${failedMsg.seq}`,
            session: cur.session.id,
            text: failedMsg.text,
            ...(images.length && { images }),
            ...(files.length && { files }),
          }),
        ),
      ))
  const att = useAttachments(view === 'chat' || view === 'changes' ? draftFor : undefined) // the composer is under All changes too
  const bang = !isRemote && /^!\S/.test(text) // runs as session.shell (never from a paired device)
  const toChat = () => setView('chat')
  const wsRef = useRef(wsKey)
  wsRef.current = wsKey
  const hostSettings = useHostSettings(call, wsRow?.host.name, overlay?.k === 'settings')
  const why = useAvailability(call, wsRow?.host.name, !!wsRow?.host.connected, project?.id)
  // The composer's model: the pick, else the first loadout slot this host can run, else the host's agent default.
  const pickSel: Slot = sel ?? loadout().find((s) => !why(s)) ?? { agent: 'claude', model: '' }
  // the new chat's agent options, kept while its host, project and agent stay the picked ones (a project's agents differ)
  const optsKey = `${wsRow?.host.name}\0${project?.id}\0${pickSel.agent}`
  const [newOpts, setNewOpts] = useState<{ key: string; v: Record<string, string> } | null>(null)
  const pickOpts = newOpts?.key === optsKey ? newOpts.v : {}
  // The composer's command menu: the chat's commands, or in the new-chat composer the picked agent's.
  const slash = useSlash(
    call,
    wsRow?.host.name,
    composing ? { agent: pickSel.agent, ...(project && { project: project.id }) } : cur && { session: cur.session.id },
    text,
    setText,
  )
  const agent = pickSel.agent
  const defPerm = defaultPerm(hostSettings, agent, project?.trustMode === 'unsafe')
  const defPlan = usePlanDefault(call, wsRow?.host.name, project?.id, overlay?.k === 'settings')
  const newPlan = plan ? plan === 'on' : !!defPlan // what a new chat gets: the pick, else the project's setting
  const chatPlan = (on: boolean) =>
    cur && run(call(cur.host.name, 'session.configure', { session: cur.session.id, plan: on }))
  // Send is refused up front, with why: the agent is not on this host (else the send makes the chat, then fails), or
  // serve is gone. Unknown status counts as installed.
  const sendAgent = composing ? agent : cur?.session.agent
  const st = wsRow && peekStatus(wsRow.host.name)
  const missing = !!st && !!sendAgent && !st.tools[sendAgent]
  const offline = !client.connected(),
    hostDown = !!wsRow && !wsRow.host.connected

  // Composer choices are per visit: a bypass picked here must not carry into an unsafe project.
  function resetComposer() {
    setCompose(false)
    setPerm('')
    setPlan('')
    setSel(null)
  }
  const noSend = (missing && !bang) || offline || hostDown
  const sendTip = offline
    ? t('chat.sendOffline')
    : hostDown
      ? t('chat.sendHostDown', { host: wsRow!.host.name })
      : noSend
        ? t('loadout.notInstalled', { agent: sendAgent!, host: wsRow!.host.name })
        : undefined
  return {
    composing,
    draftFor,
    text,
    setDraft,
    setText,
    pending,
    quest,
    events,
    held,
    cost,
    lastEnd,
    retry,
    att,
    bang,
    toChat,
    wsRef,
    hostSettings,
    why,
    pickSel,
    optsKey,
    setNewOpts,
    pickOpts,
    slash,
    agent,
    defPerm,
    newPlan,
    chatPlan,
    sendAgent,
    missing,
    offline,
    hostDown,
    resetComposer,
    noSend,
    sendTip,
  }
}
export type ChatState = ReturnType<typeof useChat>
