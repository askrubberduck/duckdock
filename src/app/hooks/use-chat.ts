import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'

import { boxDefault, traitsOf } from '../../agents.ts'
import { type BoxPick, pickOf } from '../../client/box.ts'
import { chatAt } from '../../client/complete.ts'
import { agentName } from '../../client/look.ts'
import { agentGap } from '../../client/models.ts'
import { FOLDER, type Placed } from '../../client/new-ws.ts'
import { run } from '../../client/notices.ts'
import { loadModels, peekStatus, readModels } from '../../client/scope.ts'
import { canInterrupt, key, pendingApproval, pendingQuestion, state, type Slice } from '../../client/store.ts'
import { heldMessages } from '../../client/transcript.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type Helper, isAcpId, planOn, settled, type PermissionMode, type Project } from '../../protocol.ts'
import type { Ticket } from '../../tickets-shared.ts'
import type { WsClient, Row } from '../app-types.ts'
import { retryOf, retrySend } from '../chat-turns.ts'
import type { TextBox } from '../chip-text.tsx'
import { loadout, type Slot, useAvailability } from '../models.tsx'
import type { Screen } from '../overlay.ts'
import { defaultPerm, type PlanPick, useHostSettingsValue, hasReviewer, usePlanDefault } from '../perm-plan.tsx'
import type { SlashOf } from '../slash.tsx'
import { useComposer } from './use-composer.ts'
import { useSelect } from './use-slice.ts'
// The open chat as App shows it: the composer's draft, model, plan and permission, what waits for an answer (an
// approval, a question, a held message), the turn's retry, and whether Send can go.
import type { WorkspaceState, WsRow } from './use-workspace.ts'

// App's composer is the new chat's form: asked for, or no chat is open in a workspace; a project picked without one
// (bare): its New workspace screen.
export const composingOf = (
  wsRow: WsRow | undefined,
  compose: boolean,
  cur: Row | undefined,
  bare: WorkspaceState['bare'],
) => (wsRow ? compose || !cur : !!bare)

export function useChat({
  client,
  setView,
  screen,
  compose,
  setCompose,
  setPerm,
  setBox,
  plan,
  setPlan,
  sel,
  setSel,
  setHelper,
  setPlace,
  setPreset,
  call,
  wsKey,
  wsRow,
  bare,
  project: wsProject,
  cur,
  input,
  attach,
}: {
  client: WsClient
  setView: Dispatch<SetStateAction<string>>
  screen: Screen | null
  compose: boolean
  setCompose: Dispatch<SetStateAction<boolean>>
  setPerm: Dispatch<SetStateAction<'' | PermissionMode>>
  setBox: (p: BoxPick | null) => void
  plan: PlanPick
  setPlan: Dispatch<SetStateAction<PlanPick>>
  sel: Slot | null
  setSel: Dispatch<SetStateAction<Slot | null>>
  setHelper: (x?: Helper) => void
  setPlace: Dispatch<SetStateAction<Placed>>
  setPreset: Dispatch<SetStateAction<Ticket | null>>
  call: WsClient['call']
  wsKey: string | null
  wsRow: WsRow | undefined
  bare: WorkspaceState['bare']
  project: Project | undefined
  cur: Row | undefined
  input: RefObject<TextBox | null>
  attach: boolean // dropped and pasted files come here (false: hidden, or another composer has the focus)
}) {
  const composing = composingOf(wsRow, compose, cur, bare)
  // the new chat's host and project: the workspace's, else the bare project's (its New workspace screen)
  const host = wsRow?.host ?? bare?.h,
    project = wsProject ?? bare?.p
  const draftFor = wsRow ? (composing ? `new:${wsKey}` : cur?.key) : bare && `new:${key(bare.h.name, bare.p.id)}`
  const {
    setDraft,
    setText,
    draftNow,
    att,
    quotes,
    bang,
    sending,
    pendingSend,
    handoff,
    setHandoff,
    sentPulse,
    isSending,
    setSending,
    setPendingSend,
    pulseSend,
  } = useComposer({
    client,
    draftFor,
    attachTo: attach ? draftFor : undefined,
    input,
  })
  const pending = cur && pendingApproval(cur.key)
  const quest = cur && !pending ? pendingQuestion(cur.key) : undefined
  // App's own reads of the transcript, each a value of chat:k that re-renders App only when it changes (useSelect):
  // its views read theirs (use-slice.ts useTranscript). held: with no approval pending, the latest message from
  // another chat still held (the keys' y and n); lastEnd: the palette's Fork forks there; failedMsg: the last turn
  // failed, Retry (y) sends its message again (retrySend); stoppable: the palette's interrupt.
  const ck: Slice = `chat:${cur?.key ?? ''}`,
    evs = () => (cur && state.events.get(cur.key)) || []
  const held = useSelect(ck, () => (cur && !pending ? heldMessages(evs()).at(-1) : undefined))
  const lastEnd = useSelect(ck, () => evs().findLast((e) => e.type === 'turn_end'))
  const failedMsg = useSelect(ck, () => (cur?.session.status === 'error' ? retryOf(evs()) : undefined))
  const stoppable = useSelect(ck, () => !!cur && canInterrupt(cur.key, cur.session))
  const retry = cur && failedMsg && (() => void run(retrySend(call, cur.host.name, failedMsg)))
  const toChat = () => setView('chat')
  const wsRef = useRef(wsKey)
  wsRef.current = wsKey
  const hostView = useHostSettingsValue(call, host?.name, screen?.k === 'settings')
  const why = useAvailability(call, host?.name, !!host?.connected, project?.id)
  // The composer's model: the pick, else the first loadout slot this host can run, else the host's agent default.
  const pickSel: Slot = sel ?? loadout().find((s) => !why(s)) ?? { agent: 'claude', model: '' }
  // The composer's command menu: the chat's commands, or in the new-chat composer the picked agent's.
  const slash: SlashOf = {
    call,
    host: host?.name,
    src: composing
      ? handoff
        ? undefined // its message is the plan: no command
        : { agent: pickSel.agent, ...(project && { project: project.id }) }
      : cur && {
          session: cur.session.id,
          btw: canSubchat(cur.session),
          note: traitsOf(cur.session.agent).compactNote,
        },
    dest: composing
      ? project && { project: project.id, ...(wsRow && { ws: wsRow.ws.id }) }
      : cur && chatAt(cur.session),
  }
  const agent = pickSel.agent
  const defPerm = defaultPerm(hostView, agent, project?.trustMode === 'unsafe')
  const defBox = pickOf(boxDefault(agent, hostView?.pool))
  const reviewer = hasReviewer(hostView) // an auto chat's (null: loading)
  const defPlan = usePlanDefault(call, host?.name, project?.id, screen?.k === 'settings')
  // what a new chat gets: the pick, else the project's setting (unread: hostd's default); a plan handed off, none
  const newPlan = !handoff && (plan ? plan === 'on' : (defPlan ?? planOn()))
  const chatPlan = (on: boolean) =>
    cur && run(call(cur.host.name, 'session.configure', { session: cur.session.id, plan: on }))
  // Send is refused up front, with why: the agent is not on this host (else the send makes the chat, then fails), or
  // serve is gone. Unknown status counts as installed.
  const sendAgent = composing ? agent : cur?.session.agent
  const st = host && peekStatus(host.name)
  // An agent over ACP says in its models' listing whether it waits for a sign-in.
  useEffect(() => {
    if (host?.connected && sendAgent && isAcpId(sendAgent)) loadModels(call, host.name, sendAgent)
  }, [host?.name, host?.connected, sendAgent])
  const gap = host && sendAgent ? agentGap(sendAgent, host.name, st, sendAgent) : null
  const missing = gap === 'notInstalled',
    signInDue = gap === 'notSignedIn' && !!sendAgent && isAcpId(sendAgent)
  // signed in elsewhere (a terminal, another client): a turn's end asks again
  const status = cur?.session.status
  useEffect(() => {
    if (signInDue && host?.connected && status && settled(status))
      void readModels(call, host.name, sendAgent!).catch(() => {})
  }, [status])
  const offline = !client.connected(),
    hostDown = !!host && !host.connected

  // Composer choices are per visit: a bypass picked here must not carry into an unsafe project.
  function resetComposer() {
    setCompose(false)
    setPerm('')
    setBox(null)
    setPlan('')
    setSel(null)
    setHelper()
    setPlace(FOLDER)
    setPreset(null)
  }
  const noSend = (missing && !bang) || offline || hostDown
  const sendTip = offline
    ? t('chat.sendOffline')
    : hostDown
      ? t('chat.sendHostDown', { host: host!.name })
      : noSend
        ? t('loadout.notInstalled', { agent: agentName(sendAgent!), host: host!.name })
        : undefined
  return {
    composing,
    at: host && project && { host, project }, // the new chat's host and project
    draftFor,
    setDraft,
    setText,
    draftNow,
    sending,
    pendingSend,
    handoff,
    setHandoff,
    sentPulse,
    isSending,
    setSending,
    setPendingSend,
    pulseSend,
    pending,
    quest,
    held,
    lastEnd,
    stoppable,
    retry,
    att,
    quotes,
    bang,
    toChat,
    wsRef,
    why,
    pickSel,
    slash,
    agent,
    defPerm,
    defBox,
    reviewer,
    newPlan,
    chatPlan,
    sendAgent,
    missing,
    signInDue,
    offline,
    hostDown,
    resetComposer,
    noSend,
    sendTip,
  }
}
export type ChatState = ReturnType<typeof useChat>
