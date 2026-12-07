/** @jsxImportSource react */
// A chat on screen, any chat row: its own chat state (useChat), acts, composer and the keys of what waits in it. App's
// (the selected chat's) holds the new-chat form and the banners over the main area; a workspace's chat in its pane (top)
// shows its /btw cards and its ⑂ list, the selected one its lane too; a child's (panes/sub.tsx) shows beside it.
import { useEffect, useRef } from 'react'

import { asidesOf, subchatsOf } from '../../client/children.ts'
import { key, notify, state, subagentBrief, type Key } from '../../client/store.ts'
import { planOf } from '../../client/tools.ts'
import { t, tn } from '../../i18n/index.ts'
import { canSubchat, type PermissionMode, type Session } from '../../protocol.ts'
import { chatActs, type ChatDeps } from '../acts/chat.ts'
import type { TabActs } from '../acts/tabs.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { Row } from '../app-types.ts'
import { openTool } from '../chat.tsx'
import type { TextBox } from '../chip-text.tsx'
import { useChat, type ChatState } from '../hooks/use-chat.ts'
import type { useChildren } from '../hooks/use-children.ts'
import type { ChatKeys } from '../hooks/use-keys.ts'
import { subchatMenu } from '../items/subchats.tsx'
import { lab } from '../models.tsx'
import { prefs } from '../prefs.ts'
import type { QuoteActs } from '../sel-pop.tsx'
import { MenuButton, type MenuItems } from '../ui/menu.tsx'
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
import type { ChildDeps } from './sub.tsx'

type ChatArgs = Parameters<typeof useChat>[0]
// The new-chat form (App's): App's chat holds it, a top chat's pane a form that does nothing, a child's none.
type ChatForm = Pick<ChatArgs, 'compose' | 'setCompose' | 'setPerm' | 'plan' | 'setPlan' | 'sel' | 'setSel'> & {
  perm: '' | PermissionMode
}
// What App lends every chat pane's state: the open workspace's context, and the acts that pick and create.
export type ChatPaneDeps = {
  chat: Omit<ChatArgs, 'input' | keyof ChatForm | 'cur' | 'attach'>
  acts: Omit<
    ChatDeps,
    keyof ChatState | 'cur' | 'wsRow' | 'setSel' | 'thePlan' | 'hist' | 'input' | 'perm' | 'plan' | 'form'
  > & { form?: ChatDeps['form'] } // a child's: the new-chat form's (a plan handed off there); none: its own
}
const none = () => {}
const NO_FORM: ChatForm = {
  compose: false,
  setCompose: none,
  setPerm: none,
  plan: '',
  setPlan: none,
  sel: null,
  setSel: none,
  perm: '',
}

// A chat's state, acts and keys. attach: dropped and pasted files come to its composer.
export function useChatPane(row: Row | undefined, attach: boolean, d: ChatPaneDeps, form?: ChatForm) {
  const input = useRef<TextBox>(null)
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: '', shown: '' }) // see histKey
  const f = form ?? NO_FORM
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
    plan: f.plan,
    form: d.acts.form ?? s,
  })
  const keys: ChatKeys = {
    ...(!form && { view: 'chat' }),
    compose: f.compose,
    input,
    cur: row,
    composing: s.composing,
    text: s.text,
    pending: s.pending,
    held: s.held,
    hostDown: s.hostDown,
    thePlan,
    retry: s.retry,
    approve: acts.approve,
    askAlways: acts.askAlways,
    planAct: acts.planAct,
  }
  return { row, form, input, s, acts, keys }
}
type ChatPaneState = ReturnType<typeof useChatPane>

// What App lends every chat pane's view: the main area's context, and the acts that a chat's body shares.
export type ChatViewModel = Pick<ComposerPaneModel, 'client' | 'overlay' | 'phone' | 'noted' | 'wsRow' | 'project'>
  & Pick<
    ChatBodyModel,
    'bare' | 'lane' | 'waiting' | 'curHost' | 'noProjects' | 'noHosts' | 'connecting' | 'localSt'
  > & {
    replyEdit: (NonNullable<QuoteActs['editing']> & { k: string }) | null // a reply chip clicked, the composer's it is in
  }
export type ChatViewActions = Pick<ComposerPaneActions, 'setOverlay' | 'setNoted' | 'call' | 'settings' | 'mcpLogin'>
  & Pick<ChatBodyActions, 'showChanges' | 'openFile' | 'addProject' | 'newWsIn' | 'addHost'>
  & Pick<ChatBannersActions, 'restoreWs' | 'showPanel'> & {
    install: ToolActs['install']
    openEvent: TabActs['openEvent']
    endEdit: () => void // the reply's edit saved
    open: ReturnType<typeof useChildren>['open'] // a chat's child, beside it
  }

// A chat pane's elements: its composer (the selected chat's goes under All changes too), its body, and the banners over
// the main area (view: the main area's).
export function chatView(p: ChatPaneState, m: ChatViewModel, a: ChatViewActions) {
  const { row: cur, form, input, s, acts } = p
  const f = form ?? NO_FORM
  const r = m.replyEdit
  const replyEdit = r && r.k === s.draftFor && s.quotes.replies.includes(r.c) ? r : null // a sent one: none
  const composerEl = composerOf(
    {
      ...m,
      ...s,
      perm: f.perm,
      cur,
      composer: {
        warn: agentMissing({ ...s, wsRow: m.wsRow }, a),
        slash: s.slash,
        att: s.att,
        quotes: s.quotes,
        input,
        text: s.text,
        setText: s.setText,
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
      setPlan: f.setPlan,
      setSel: f.setSel,
      ...(form && {
        openSub: (x: Session) => cur && a.open(cur.key, { sub: key(cur.host.name, x.id) }),
        openNative: (call: string) => cur && lab('subagents') && a.open(cur.key, { parent: cur.key, call }),
      }),
    },
  )
  const body = chatBody(
    {
      ...m,
      view: 'chat',
      cur,
      composing: s.composing,
      pending: s.pending,
      quest: s.quest,
      hostDown: s.hostDown,
      composerEl,
      pendingSend: s.pendingSend,
      ...(form
        ? {
            asides:
              cur
              && asideCards(
                { host: cur.host.name, asides: asidesOf(cur.host, cur.session.id), connected: cur.host.connected },
                { call: a.call, open: (k) => a.open(cur.key, { sub: k }) },
              ),
          }
        : { beside: true, lane: null, waiting: [] }), // the open chat's asides, not a child's
      // another chat on screen than the selected one: seen as that (store.ts seeBeside), the selected one's lane not its
      ...(form && cur && cur.key !== state.selected && { beside: true, lane: null, waiting: [] }),
    },
    {
      ...a,
      retry: s.retry,
      chatLink: acts.chatLink,
      nextWaiting: acts.nextWaiting,
      answer: acts.answer,
      planAct: acts.planAct,
      handPlan: acts.handPlan,
      forkAt: acts.forkAt,
      openEvent: (seq) => a.openEvent(seq, cur),
      quote: {
        add: s.quotes.add,
        reply: (quote, text, at) => s.quotes.reply({ quote, text, ...(at !== undefined && { at }) }),
        pending: s.quotes.replies,
        editing: replyEdit,
        edit: (c, text) => (s.quotes.retext(c, text), a.endEdit()),
        // no selection asks a child's subchat: a subchat has none
        ...(form && cur && canSubchat(cur.session) && { sub: (q: string) => acts.subAt(cur, undefined, q) }),
      },
      setText: s.setText,
    },
  )
  const sub =
    form
    && cur
    && !s.composing
    && subButton(subchatsOf(cur.host, cur.session.id), () =>
      subchatMenu(
        { host: cur.host, chat: cur.session, subagents: prefs().subagents !== false },
        {
          open: (x) => a.open(cur.key, { sub: key(cur.host.name, x.id) }),
          create: () => acts.subAt(cur),
          show: (x) => openTool(cur.key, x) || notify(t('sub.notLoaded')),
          cont: (x) => acts.subAt(cur, undefined, subagentBrief(state.events.get(cur.key) ?? [], x)),
        },
      ),
    )
  return {
    composerEl,
    body: form ? (
      <>
        {sub}
        {body}
      </>
    ) : (
      body
    ),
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
export type ChildChats = Map<string, Pick<ChatState, 'quotes' | 'draftFor'> & { keys: ChatKeys }>

// A chat in its pane, a child's or a workspace's (top): its own state, its keys live while its pane has the focus.
export function ChatPane({ row, id, d, top }: { row: Row; id: string; d: ChildDeps; top?: boolean }) {
  const p = useChatPane(row, (top ? d.top : d.focus) === id, d.pane, top ? NO_FORM : undefined)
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

// The ⑂ button: how many subchats the chat has, its list on a click; none: no button.
const subButton = (subs: Session[], items: () => MenuItems) =>
  subs.length > 0 && (
    <div className="subfloat">
      <MenuButton
        className="chip"
        label={t('sub.list')}
        items={items}
      >
        ⑂ {tn('sub.n', subs.length)} ▾
      </MenuButton>
    </div>
  )
