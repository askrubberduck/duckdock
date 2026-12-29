/** @jsxImportSource react */
// A chat on screen, any chat row: its own chat state (useChat), acts, composer and the keys of what waits in it. App's
// (the selected chat's) holds the new-chat form and the banners over the main area; a workspace's chat in its pane (top)
// shows its /btw cards and its ⑂ list, the selected one its lane too; a child's (child, panes/sub.tsx) shows beside it.
import { useEffect, useRef } from 'react'

import { boxProjects, type BoxPick } from '../../client/box.ts'
import { asidesOf } from '../../client/children.ts'
import { FOLDER, placeRepos, type Placed } from '../../client/new-ws.ts'
import { notify } from '../../client/notices.ts'
import { key, state, subagentBrief, type Key } from '../../client/store.ts'
import { planOf } from '../../client/tools.ts'
import { t } from '../../i18n/index.ts'
import { canSubchat, type HelperId, type PermissionMode } from '../../protocol.ts'
import { type Ticket, ticketId } from '../../tickets-shared.ts'
import { chatActs, type ChatDeps } from '../acts/chat.ts'
import type { TabActs } from '../acts/tabs.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { Row } from '../app-types.ts'
import { openTool } from '../chat.tsx'
import type { TextBox } from '../chip-text.tsx'
import { draftOf } from '../drafts.ts'
import type { Child } from '../hooks/panes-area.ts'
import { useChat, type ChatState } from '../hooks/use-chat.ts'
import type { useChildren } from '../hooks/use-children.ts'
import type { ChatKeys } from '../hooks/use-keys.ts'
import { NewPlace } from '../new-place.tsx'
import type { QuoteActs } from '../sel-pop.tsx'
import { asideCards } from './aside.tsx'
import {
  chatBanners,
  chatBody,
  windowBanners,
  type ChatBannersActions,
  type ChatBodyActions,
  type ChatBodyModel,
} from './chat.tsx'
import { agentMissing, composerOf, type ComposerPaneActions, type ComposerPaneModel } from './composer.tsx'
import type { ChatPaneDeps } from './sub.tsx'

type ChatArgs = Parameters<typeof useChat>[0]
// The new-chat form (App's): App's chat holds it, every chat pane a form that does nothing.
// place, preset: the New workspace screen's (a project without a workspace): where the chat runs, Start work's ticket.
type ChatForm = Pick<
  ChatArgs,
  | 'compose'
  | 'setCompose'
  | 'setPerm'
  | 'setBox'
  | 'plan'
  | 'setPlan'
  | 'sel'
  | 'setSel'
  | 'setHelper'
  | 'setPlace'
  | 'setPreset'
> & {
  perm: '' | PermissionMode
  box: BoxPick | null // null: the host's default
  helper?: HelperId
  place: Placed
  preset: Ticket | null
}
// What App lends every chat pane's state: the open workspace's context, and the acts that pick and create.
export type ChatStateDeps = {
  chat: Omit<ChatArgs, 'input' | keyof ChatForm | 'cur' | 'attach'>
  acts: Omit<
    ChatDeps,
    | keyof ChatState
    | 'cur'
    | 'wsRow'
    | 'setSel'
    | 'text'
    | 'thePlan'
    | 'hist'
    | 'input'
    | 'perm'
    | 'box'
    | 'plan'
    | 'helper'
    | 'place'
    | 'setPlace'
    | 'form'
  > & { form?: ChatDeps['form'] } // a chat pane's: the new-chat form's (a plan handed off there); none: its own
}
const none = () => {}
const NO_FORM: ChatForm = {
  compose: false,
  setCompose: none,
  setPerm: none,
  setBox: none,
  plan: '',
  setPlan: none,
  sel: null,
  setSel: none,
  setHelper: none,
  setPlace: none,
  setPreset: none,
  perm: '',
  box: null,
  place: FOLDER,
  preset: null,
}

// A chat's state, acts and keys. attach: dropped and pasted files come to its composer. child: a chat's child's (no
// asides, no ⑂ list, no subchat from a selection).
export function useChatPane(
  row: Row | undefined,
  attach: boolean,
  d: ChatStateDeps,
  child: boolean,
  f: ChatForm = NO_FORM,
) {
  const input = useRef<TextBox>(null)
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: '', shown: '' }) // see histKey
  const s = useChat({ ...d.chat, ...f, input, cur: row, attach })
  // A plan's answer takes the composer's text with it; a hand-off opens the chat it starts.
  const thePlan = planOf(s.pending)
  const acts = chatActs({
    ...d.acts,
    ...s,
    cur: row,
    wsRow: d.chat.wsRow,
    setSel: f.setSel,
    thePlan,
    hist,
    input,
    perm: f.perm,
    box: f.box,
    plan: f.plan,
    helper: f.helper,
    place: f.place,
    setPlace: f.setPlace,
    form: d.acts.form ?? s,
    // as the act runs: a letter re-renders the field alone
    get text() {
      return draftOf(s.draftFor)
    },
  })
  const keys: ChatKeys = {
    ...(child && { view: 'chat' }),
    compose: f.compose,
    input,
    cur: row,
    composing: s.composing,
    get text() {
      return draftOf(s.draftFor)
    },
    pending: s.pending,
    held: s.held,
    hostDown: s.hostDown,
    thePlan,
    retry: s.retry,
    approve: acts.approve,
    askAlways: acts.askAlways,
    planAct: acts.planAct,
  }
  return { row, child, f, input, s, acts, keys }
}
type ChatPaneState = ReturnType<typeof useChatPane>

// What App lends every chat pane's view: the main area's context, and the acts that a chat's body shares.
export type ChatViewModel = Pick<ComposerPaneModel, 'client' | 'overlay' | 'phone' | 'wsRow' | 'project'>
  & Pick<
    ChatBodyModel,
    'bare' | 'lane' | 'waiting' | 'curHost' | 'noProjects' | 'noHosts' | 'connecting' | 'localSt'
  > & {
    replyEdit: (NonNullable<QuoteActs['editing']> & { k: string }) | null // a reply chip clicked, the composer's it is in
  }
export type ChatViewActions = Pick<
  ComposerPaneActions,
  'setScreen' | 'setDialog' | 'call' | 'settings' | 'mcpLogin' | 'login'
>
  & Pick<ChatBodyActions, 'showChanges' | 'openFile' | 'addProject' | 'addHost'>
  & Pick<ChatBannersActions, 'restoreWs' | 'showPanel'> & {
    install: ToolActs['install']
    pickWs: WorkspaceActs['pickWs'] // the New workspace screen's live workspace
    openEvent: TabActs['openEvent']
    endEdit: () => void // the reply's edit saved
    open: ReturnType<typeof useChildren>['open'] // a chat's child, beside it
    tab: (c: Child) => void // a chat's child, in a tab of its own
  }

// A chat pane's elements: its composer (the selected chat's goes under All changes too), its body, and the banners over
// the main area (view: the main area's).
export function chatView(p: ChatPaneState, m: ChatViewModel, a: ChatViewActions) {
  const { row: cur, child, f, input, s, acts } = p
  const r = m.replyEdit
  const replyEdit = r && r.k === s.draftFor && s.quotes.replies.includes(r.c) ? r : null // a sent one: none
  const composerEl = composerOf(
    {
      ...m,
      ...s,
      perm: f.perm,
      box: f.box ?? s.defBox,
      projects: m.wsRow
        ? boxProjects(m.wsRow.host, m.wsRow.ws.id)
        : [...(s.at ? [s.at.project.id] : []), ...placeRepos(f.place)],
      helper: f.helper,
      cur,
      composer: {
        warn: agentMissing({ ...s, host: s.at?.host }, a),
        slash: s.slash,
        att: s.att,
        quotes: s.quotes,
        input,
        draftFor: s.draftFor,
        send: acts.send,
        sendOff: s.noSend,
        sendTip: s.sendTip,
        sending: s.sending,
        sentPulse: s.sentPulse,
        why: s.offline ? s.sendTip : undefined, // a down host: the banner over the chat
      },
    },
    {
      ...a,
      ...s,
      ...acts,
      setPerm: f.setPerm,
      setBox: f.setBox,
      setPlan: f.setPlan,
      setSel: f.setSel,
      setHelper: f.setHelper,
      ...(!child
        && cur
        && !s.composing && {
          children: {
            open: (c: Child) => a.open(cur.key, c),
            tab: a.tab,
            archive: (x) => acts.archiveChat(cur.host, x),
            archiveDone: (rows, step) => acts.archiveDone(cur.host, cur.key, rows, step),
            show: (call) => openTool(cur.key, { tool: call }) || notify(t('sub.notLoaded')),
            cont: (x) => acts.subAt(cur, undefined, subagentBrief(state.events.get(cur.key) ?? [], x)),
            stop: (x) =>
              a.setDialog({
                k: 'confirm',
                text: t('tasks.stopAsk', { name: x.description }),
                label: t('tasks.stop'),
                act: () => a.call(cur.host.name, 'session.stopTask', { session: cur.session.id, task: x.id }),
              }),
            create: () => acts.subAt(cur),
          },
        }),
    },
  )
  const bare = !child && s.composing && !m.wsRow ? m.bare : undefined
  const body = chatBody(
    {
      ...m,
      cur,
      composing: s.composing,
      place: bare && (
        <NewPlace
          key={`${key(bare.h.name, bare.p.id)}/${f.preset ? ticketId(f.preset) : ''}`} // Start work's ticket opens its list
          client={m.client}
          host={bare.h}
          p={bare.p}
          value={f.place}
          set={f.setPlace}
          preset={f.preset}
          open={(w) => a.pickWs(bare.h.name, w.id)}
          setText={s.setText}
        />
      ),
      pending: s.pending,
      quest: s.quest,
      hostDown: s.hostDown,
      composerEl,
      pendingSend: s.pendingSend,
      // the open chat's asides, not a child's
      ...(!child && {
        asides:
          cur
          && asideCards(
            { host: cur.host.name, asides: asidesOf(cur.host, cur.session.id), connected: cur.host.connected },
            { call: a.call, open: (k) => a.open(cur.key, { sub: k }), setDialog: a.setDialog },
          ),
      }),
      // a child, or another chat on screen than the selected one: seen as that (store.ts seeBeside), the selected one's
      // lane not its
      ...((child || (cur && cur.key !== state.selected)) && { beside: true, lane: null, waiting: [] }),
    },
    {
      ...a,
      retry: s.retry,
      chatLink: acts.chatLink,
      nextWaiting: acts.nextWaiting,
      approve: acts.approve,
      planAct: acts.planAct,
      handPlan: acts.handPlan,
      forkAt: acts.forkAt,
      native: acts.native,
      openEvent: (seq) => a.openEvent(seq, cur),
      quote: {
        add: s.quotes.add,
        reply: (quote, text, at) => s.quotes.reply({ quote, text, ...(at !== undefined && { at }) }),
        pending: s.quotes.replies,
        editing: replyEdit,
        edit: (c, text) => (s.quotes.retext(c, text), a.endEdit()),
        // no selection asks a child's subchat: a subchat has none
        ...(!child && cur && canSubchat(cur.session) && { sub: (q: string) => acts.subAt(cur, undefined, q) }),
      },
      setText: s.setText,
    },
  )
  return {
    composerEl,
    body,
    banners: {
      // the window's (App's: once over the groups), and the chat's own (view: the main area's)
      window: windowBanners({ client: m.client, wsRow: m.wsRow, hostDown: s.hostDown }, a),
      chat: (view: string) =>
        chatBanners(
          { client: m.client, view, wsRow: m.wsRow, cur, composing: s.composing, draftFor: s.draftFor, lane: m.lane },
          { restoreChat: acts.restoreChat, showPanel: a.showPanel, chatLink: acts.chatLink },
        ),
    },
  }
}

// Each chat pane's keys and drafts, by its focus id (SLOT, or its pane's key): App's keys read the focused one's, a reply
// chip's click finds its composer (use-chip-go.ts).
export type ChatPanes = Map<string, Pick<ChatState, 'quotes' | 'draftFor'> & { keys: ChatKeys }>

// A chat in its pane, a child's or a workspace's (top): its own state, its keys live while it owns the composer focus.
export function ChatPane({ row, id, d, top }: { row: Row; id: string; d: ChatPaneDeps; top?: boolean }) {
  const p = useChatPane(row, d.owner === id, d.pane, !top)
  useEffect(
    () => (
      d.chats.set(id, { quotes: p.s.quotes, draftFor: p.s.draftFor, keys: p.keys }),
      () => void d.chats.delete(id)
    ),
  )
  // opened by an act: its composer takes the focus, after App's effect has put it on the open chat's (a parent effect
  // runs after its children's)
  useEffect(() => {
    if (top) return
    if (d.typeIn.current) (setTimeout(() => p.input.current?.focus()), d.setFocus(id))
    d.typeIn.current = false
  }, [row.key])
  const v = chatView(p, d.view, d.viewActs)
  // a workspace's chat is full where it shows: its own banners over it (archived, lost draft, pins), the window's once
  // over the groups (layout/main-area.tsx)
  return top ? (
    <>
      {v.banners.chat('chat')}
      {v.body}
    </>
  ) : (
    v.body
  )
}
