// The open chat as App shows it: the composer's draft, model, plan and permission, what waits for an answer (an
// approval, a question, a held message), the turn's retry, and whether Send can go.
import { useEffect, type RefObject } from 'react'

import { boxDefault, traitsOf } from '../../agents.ts'
import { agentGap } from '../../client/agents/models.ts'
import { pickOf } from '../../client/box/box.ts'
import { chatAt } from '../../client/chat/complete.ts'
import { heldMessages } from '../../client/chat/transcript.ts'
import { retryOf, retrySend } from '../../client/chat/turns.ts'
import { agentName } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { loadModels, peekStatus, readModels } from '../../client/scope.ts'
import { canInterrupt, key, pendingApproval, pendingQuestion, state, type Slice } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, isAcpId, planOn, settled, type Project } from '../../protocol.ts'
import { type Slot, useAvailability } from '../agents/models.tsx'
import type { WsClient, Row } from '../app-types.ts'
import type { TextBox } from '../chat/chip-text.tsx'
import { defaultPerm, type PlanPick, useHostSettingsValue, hasReviewer, usePlanDefault } from '../chat/perm-plan.tsx'
import type { SlashOf } from '../chat/slash.tsx'
import type { Screen } from '../overlay.ts'
import { loadout } from '../shared-prefs.ts'
import { useComposer } from './use-composer.ts'
import { useSelect } from './use-slice.ts'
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
  screen,
  compose,
  plan,
  sel,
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
  screen: Screen | null
  compose: boolean
  plan: PlanPick
  sel: Slot | null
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
  const composer = useComposer({
    client,
    draftFor,
    attachTo: attach ? draftFor : undefined,
    input,
  })
  const { bang, handoff } = composer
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
  const defBox = handoff?.sandbox ? { sandbox: true } : pickOf(boxDefault(hostView?.pool))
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
    ...composer,
    pending,
    quest,
    held,
    lastEnd,
    stoppable,
    retry,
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
    noSend,
    sendTip,
  }
}
export type ChatState = ReturnType<typeof useChat>
