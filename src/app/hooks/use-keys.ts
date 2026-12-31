/** @jsxImportSource react */
// App's window keys: the keymap's commands, ⌘1…9 (workspaces, a chats-layout project's chats), the loadout's slots,
// Esc, ⌥↑/↓ and the approval keys.
import { useEffect, type RefObject, type Dispatch, type SetStateAction } from 'react'

import type { BoxPick } from '../../client/box/box.ts'
import type { Ev } from '../../client/chat/transcript.ts'
import { run } from '../../client/notices.ts'
import { rows, state } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import type { Project, Session, Workspace } from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { Row, WsClient } from '../app-types.ts'
import type { TextBox } from '../chat/chip-text.tsx'
import type { Cmd } from '../items/palette.tsx'
import { approvalKey, imeKey, isMod, keyChar, keyOf, MAC, spaceKey, type SpaceKey } from '../keys.ts'
import type { Screen, Dialog, SetDialog, SetScreen } from '../overlay.ts'
import { focusComposer } from '../phone/phone.tsx'
type KeysModel = {
  view: string
  onChanges: boolean
  screen: Screen | null
  dialog: Dialog | null
  wsOrder: { h: HostState; p: Project; w: Workspace; s?: Session }[] // s: a chats-layout project's chat row
  cmds: Cmd[]
}
type KeysActions = {
  setScreen: SetScreen
  setDialog: SetDialog
  setCompose: Dispatch<SetStateAction<boolean>>
  setBox: (p: BoxPick | null) => void
  call: WsClient['call']
  toChat: () => void
  pickWs: WorkspaceActs['pickWs']
  pickChat: WorkspaceActs['pickChat']
  pickSlot: ChatActs['pickSlot']
  nextWaiting: ChatActs['nextWaiting']
  nextUnread: ChatActs['nextUnread']
  stepTab: (d: -1 | 1) => void
  closeActiveTab: () => boolean
  navBack: () => void
  navForward: () => void
  cmd: (id: string) => Cmd
  onSpace: (k: SpaceKey, quick: boolean) => void // on the terminals' page, or in the quick terminal (use-spaces.ts)
}
// The keys' reads of the chat whose pane has the focus (panes/chat-pane.tsx): its composer and what waits in it.
// view: a child's, its chat in view wherever its pane is.
export type ChatKeys = {
  view?: string
  compose: boolean
  input: RefObject<TextBox | null>
  cur: Row | undefined
  composing: boolean
  text: string
  pending: Ev<'approval_request'> | undefined
  held: Ev<'message'> | undefined
  hostDown: boolean
  thePlan: string | undefined
  retry: (() => void) | undefined
  approve: ChatActs['approve']
  askAlways: ChatActs['askAlways']
  planAct: ChatActs['planAct']
}

// The window's keys, one listener: App's, the chat keys of the pane with the focus (chat: none, no keys), so y, n and a
// answer what waits in the chat whose composer has the focus.
export function useKeys(
  { onChanges, screen, dialog, wsOrder, cmds, ...m }: KeysModel,
  {
    setScreen,
    setDialog,
    setCompose,
    setBox,
    call,
    toChat,
    pickWs,
    pickChat,
    pickSlot,
    nextWaiting,
    nextUnread,
    stepTab,
    closeActiveTab,
    navBack,
    navForward,
    cmd,
    onSpace,
  }: KeysActions,
  chat: () => ChatKeys | undefined,
) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ck = chat()
      if (!ck) return
      const {
          input,
          cur,
          compose,
          composing,
          text,
          pending,
          held,
          hostDown,
          thePlan,
          retry,
          approve,
          askAlways,
          planAct,
        } = ck,
        view = ck.view ?? m.view
      if (imeKey(e)) return // Enter/Escape confirm or cancel the IME, wherever its field sits
      const t = e.target as HTMLElement
      if (t.closest?.('.menu, .open-ask')) return // the open menu (an ask) has the keys
      const inTerm = !!t.closest?.('.xterm, .screen-keys') // a workspace's screen too: its page has the keys
      const modal = document.querySelector('.modal, .lightbox')
      const mod = isMod(e, MAC, inTerm)
      const editable = t.isContentEditable || !!t.matches?.('input, textarea, select')
      const typing = t !== input.current && editable
      if (e.key === 'Backspace' && (typing || (t === input.current && text))) return // ⌘⌫ edits text there
      const k = keyOf(e)
      // The usage popover is no modal: Esc closes it, other shortcuts close it and act (⌘U toggles it).
      const usage = dialog?.k === 'usage'
      const ov = usage ? screen : (dialog ?? screen)
      if (usage && e.key === 'Escape') return setDialog(null)
      if (usage && (mod || e.altKey) && !['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) {
        setDialog(null)
        if (mod && !e.altKey && k === 'u') return e.preventDefault()
      }
      // ^⌘1…8 (Ctrl+Alt off Mac): a loadout slot, while the composer or a chat is in view.
      if ((MAC ? e.ctrlKey && e.metaKey : e.ctrlKey && e.altKey) && /^Digit[1-8]$/.test(e.code)) {
        e.preventDefault()
        if (!ov && !inTerm && view === 'chat') pickSlot(Number(e.code.slice(5)) - 1)
        return
      }
      // ⌃`, a program's too: the quick terminal, over any page
      if (
        e.code === 'Backquote'
        && e.ctrlKey
        && !e.metaKey
        && !e.altKey
        && !e.shiftKey
        && !modal
        && !cmd('quickTerm').off
      )
        return (e.preventDefault(), e.stopPropagation(), void (e.repeat || cmd('quickTerm').run()))
      // the quick terminal's keys never act on the page under it
      const quick = !!t.closest?.('.quick-term')
      const sk = (quick || ov?.k === 'term') && !modal && (inTerm || !editable) ? spaceKey(e, MAC) : undefined
      if (sk) return (e.preventDefault(), e.stopPropagation(), onSpace(sk, quick))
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
      if (e.key === 'Escape' && modal) return // the dialog's (ui.tsx Dialog)
      if (e.key === 'Escape' && t.closest?.('.wi-edit')) return // the ticket form's own
      if (e.key === 'Escape' && ov?.k === 'work' && ov.item) return setScreen({ k: 'work' }) // an item: back to the board
      if (
        e.key === 'Escape'
        && ov
        && !quick
        && ov.k !== 'settings'
        && !(ov.k === 'bot' && view === 'chat') // a chat of its own: its Esc is the composer's
        && !(ov.k === 'term' && (inTerm || t.closest?.('.term-find'))) // its program's, its find line's
        && !document.querySelector('.ff-drawer')
        && !t.closest?.('.report-table input, .acc-bill input, .q-card, .add-new')
      )
        return dialog ? setDialog(null) : setScreen(null) // a question card's Esc declines it; the Factory's ticket card closes itself; a new folder's name cancels it
      if ((ov && ov.k !== 'bot') || quick || inTerm || modal) return // y in a dialog never answers the chat under it; a bot's page is one
      // 1–9 with no field focused: the open question card's option; a focused card takes its own keys (chat/chat-composer.tsx)
      const n = keyChar(e)
      if (view === 'chat' && !editable && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(n)) {
        const at = ov ? '.bot-page ' : '', // the chat under it stays in the document
          o = t.closest?.('.q-card')
            ? null
            : document.querySelectorAll<HTMLElement>(`${at}.q-card button.q-opt`)[+n - 1]
        if (o) return (e.preventDefault(), o.focus(), o.click())
      }
      if (e.key === 'F2' && !editable && !ov && !cmd('rename').off) return (e.preventDefault(), cmd('rename').run())
      // a comment box's Esc is its own; so is a field's and an open comment box's in the PR tab
      const own =
        (onChanges && editable) || t.closest?.('.pr-page :is(input, textarea:not(.folded *), .pr-write:not(.folded))')
      if (e.key === 'Escape' && view !== 'chat') return own ? undefined : toChat()
      if (e.key === 'Escape' && compose && cur) return (setCompose(false), setBox(null))
      if (mod && !e.altKey && !ov && e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
        stepTab(e.code === 'BracketLeft' ? -1 : 1)
        return e.preventDefault()
      }
      if (mod && !e.altKey && !e.shiftKey && !ov && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
        if (e.code === 'BracketLeft') navBack()
        else navForward()
        return e.preventDefault()
      }
      if (mod && !e.altKey && !e.shiftKey && !ov && k === 'w' && closeActiveTab()) return e.preventDefault()
      const from = ov?.k === 'bot' ? cur?.key : undefined // a bot's page is over the selected chat
      if (mod && e.altKey && e.key === 'ArrowDown') return (nextWaiting(from), e.preventDefault())
      if (mod && e.altKey && e.key === 'ArrowUp') return (nextUnread(from), e.preventDefault())
      if (e.altKey && !ov && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        if (editable && (t as HTMLTextAreaElement).value) return // typing there: the text's own ⌥↑ / ⌥↓ (macOS paragraphs)
        const all = rows().filter(
          (x) =>
            !x.session.archivedAt
            && !x.session.away
            && !x.session.parent
            && !x.session.talk
            && (!cur || x.host.name === cur.host.name),
        )
        if (!all.length) return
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
    window.addEventListener('keydown', menuKey)
    return () => (window.removeEventListener('keydown', onKey, true), window.removeEventListener('keydown', menuKey))
  })
}

// ⇧F10 on a focused element opens its right-click menu: the key sends the element the contextmenu that a mouse sends, at
// its lower left. After the element's own handlers, so one with its own ⇧F10 (a Work card) keeps it. A text field keeps
// the key for its own menu.
function menuKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.key !== 'F10' || !e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
  const el = document.activeElement
  if (!(el instanceof HTMLElement) || el === document.body || el.matches('input, textarea, [contenteditable]')) return
  const r = el.getBoundingClientRect()
  // only a menu of ours takes the key: without one the browser keeps its own
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.bottom })
  if (!el.dispatchEvent(ev)) e.preventDefault()
}
