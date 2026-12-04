/** @jsxImportSource react */
// App's window keys: the keymap's commands, ⌘1…9 (workspaces, a chats-layout project's chats), the loadout's slots,
// Esc, ⌥↑/↓ and the approval keys.
import { useEffect, type RefObject, type Dispatch, type SetStateAction } from 'react'

import { rows, state, run } from '../../client/store.ts'
import { planOf } from '../../client/tools.ts'
import type { Ev } from '../../client/transcript.ts'
import type { HostState } from '../../client/types.ts'
import type { Project, Session, Workspace } from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { Row, WsClient } from '../app-types.ts'
import type { TextBox } from '../chip-text.tsx'
import type { Cmd } from '../items/palette.tsx'
import { approvalKey, imeKey, isMod, keyChar, keyOf, MAC } from '../keys.ts'
import { boardDialogEsc, type Overlay } from '../overlay.ts'
import { focusComposer } from '../phone.tsx'
import type { ChatState } from './use-chat.ts'
import type { useSub } from './use-sub.ts'
export type KeysModel = {
  view: string
  onChanges: boolean
  overlay: Overlay | null
  compose: boolean
  input: RefObject<TextBox | null>
  cur: Row | undefined
  composing: boolean
  text: string
  pending: Ev<'approval_request'> | undefined
  held: Ev<'message'> | undefined
  hostDown: boolean
  thePlan: string | undefined
  wsOrder: { h: HostState; p: Project; w: Workspace; s?: Session }[] // s: a chats-layout project's chat row
  cmds: Cmd[]
}
export type KeysActions = {
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setCompose: Dispatch<SetStateAction<boolean>>
  call: WsClient['call']
  retry: (() => void) | undefined
  toChat: () => void
  pickWs: WorkspaceActs['pickWs']
  pickChat: WorkspaceActs['pickChat']
  pickSlot: ChatActs['pickSlot']
  nextWaiting: ChatActs['nextWaiting']
  approve: ChatActs['approve']
  askAlways: ChatActs['askAlways']
  planAct: ChatActs['planAct']
  cmd: (id: string) => Cmd
}

function useKeys(
  {
    view,
    onChanges,
    overlay,
    compose,
    input,
    cur,
    composing,
    text,
    pending,
    held,
    hostDown,
    thePlan,
    wsOrder,
    cmds,
  }: KeysModel,
  {
    setOverlay,
    setCompose,
    call,
    retry,
    toChat,
    pickWs,
    pickChat,
    pickSlot,
    nextWaiting,
    approve,
    askAlways,
    planAct,
    cmd,
  }: KeysActions,
) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (imeKey(e)) return // Enter/Escape confirm or cancel the IME, wherever its field sits
      const t = e.target as HTMLElement
      if (t.closest?.('.menu, .open-ask')) return // the open menu (an ask) has the keys
      const inTerm = !!t.closest?.('.xterm')
      const mod = isMod(e, MAC, inTerm)
      const editable = t.isContentEditable || !!t.matches?.('input, textarea, select')
      const typing = t !== input.current && editable
      if (e.key === 'Backspace' && (typing || (t === input.current && text))) return // ⌘⌫ edits text there
      const k = keyOf(e)
      // The usage popover is no modal: Esc closes it, other shortcuts close it and act (⌘U toggles it).
      const usage = overlay?.k === 'usage'
      const ov = usage ? null : overlay
      if (usage && e.key === 'Escape') return setOverlay(null)
      if (usage && (mod || e.altKey) && !['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) {
        setOverlay(null)
        if (mod && !e.altKey && k === 'u') return e.preventDefault()
      }
      // ^⌘1…8 (Ctrl+Alt off Mac): a loadout slot, while the composer or a chat is in view.
      if ((MAC ? e.ctrlKey && e.metaKey : e.ctrlKey && e.altKey) && /^Digit[1-8]$/.test(e.code)) {
        e.preventDefault()
        if (!ov && !inTerm && view === 'chat') pickSlot(Number(e.code.slice(5)) - 1)
        return
      }
      const c = mod && !e.altKey ? cmds.find((x) => x.key === k) : undefined
      // open settings take ⌘, (to close); Add project takes ⌘N (a new folder)
      if (c && !(c.id === 'settings' && ov?.k === 'settings') && !(ov?.k === 'project' && k === 'n')) {
        e.preventDefault()
        e.stopPropagation()
        if ((!ov || c.over) && !c.off) c.run()
        return
      }
      if (mod && !e.altKey && !(e.ctrlKey && e.metaKey) && !ov && /^[1-9]$/.test(k)) {
        const x = wsOrder[Number(k) - 1]
        if (x?.s) pickChat(x.h.name, x.s)
        else if (x) pickWs(x.h.name, x.w.id)
        return e.preventDefault()
      }
      // settings guards its draft; a form waits for its submit; the report's rename field and the charge date cancel only themselves
      if (e.key === 'Escape' && boardDialogEsc(ov, t)) return
      if (e.key === 'Escape' && ov?.k === 'work' && ov.item) return setOverlay({ k: 'work' }) // an item: back to the board
      if (
        e.key === 'Escape'
        && ov
        && ov.k !== 'settings'
        && !document.querySelector('.modal[aria-busy=true], .ff-drawer')
        && !t.closest?.('.report-table input, .plan-card input, .q-card, .add-new')
      )
        return setOverlay(null) // a question card's Esc declines it; the Factory's ticket card closes itself; a new folder's name cancels it
      if (ov || inTerm) return
      // 1–9 with no field focused: the open question card's option; a focused card takes its own keys (chat-composer.tsx)
      const n = keyChar(e)
      if (view === 'chat' && !editable && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(n)) {
        const o = t.closest?.('.q-card') ? null : document.querySelectorAll<HTMLElement>('.q-card button.q-opt')[+n - 1]
        if (o) return (e.preventDefault(), o.click())
      }
      if (e.key === 'F2' && !editable && !cmd('rename').off) return (e.preventDefault(), cmd('rename').run())
      // a comment box's Esc is its own; so is a field's and an open comment box's in the PR tab
      const own =
        (onChanges && editable) || t.closest?.('.pr-page :is(input, textarea:not(.folded *), .pr-write:not(.folded))')
      if (e.key === 'Escape' && view !== 'chat') return own ? undefined : toChat()
      if (e.key === 'Escape' && compose && cur) return setCompose(false)
      if (mod && e.altKey && e.key === 'ArrowDown') return (nextWaiting(), e.preventDefault())
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if (editable && (t as HTMLTextAreaElement).value) return // typing there: the text's own ⌥↑ / ⌥↓ (macOS paragraphs)
        const all = rows()
        const i = all.findIndex((x) => x.key === state.selected) + (e.key === 'ArrowUp' ? -1 : 1)
        const r = all[(i + all.length) % all.length]
        if (r) pickChat(r.host.name, r.session)
        return e.preventDefault()
      }
      const answer =
        view === 'chat' && !composing && (pending || held) && !hostDown
          ? approvalKey(e, editable, !!pending?.always)
          : null
      // s and a answer an approval that is no plan alone (a held message takes y and n)
      if (answer && !((answer === 'stop' || answer === 'askAlways') && (held || thePlan !== undefined))) {
        e.preventDefault()
        if (answer === 'askAlways') return askAlways(pending!)
        if (held)
          void run(
            call(cur!.host.name, 'session.deliver', {
              session: cur!.session.id,
              id: held.id,
              deliver: answer === 'allow',
            }),
          )
        else if (thePlan !== undefined) planAct(answer === 'allow' ? 'approve' : 'deny')
        else void approve(answer)
        focusComposer(input.current, composing)
      } else if (view === 'chat' && !composing && retry && !hostDown && approvalKey(e, editable, false) === 'allow')
        (e.preventDefault(), retry())
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
}

// The panel focused: y, n and a answer what waits in the subchat.
export function useAppKeys(
  model: KeysModel,
  acts: KeysActions,
  sub: Pick<ReturnType<typeof useSub>, 'row' | 'focus' | 'input'>,
  subState: Pick<ChatState, 'text' | 'pending' | 'held' | 'hostDown' | 'retry'>,
  subActs: Pick<ChatActs, 'approve' | 'askAlways' | 'planAct'>,
) {
  const subKeys = sub.focus && sub.row
  useKeys(
    subKeys
      ? {
          ...model,
          input: sub.input,
          cur: sub.row,
          text: subState.text,
          pending: subState.pending,
          held: subState.held,
          hostDown: subState.hostDown,
          thePlan: planOf(subState.pending),
        }
      : model,
    subKeys
      ? {
          ...acts,
          retry: subState.retry,
          approve: subActs.approve,
          askAlways: subActs.askAlways,
          planAct: subActs.planAct,
        }
      : acts,
  )
}
