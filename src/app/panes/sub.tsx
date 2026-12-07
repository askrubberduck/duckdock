/** @jsxImportSource react */
// A chat's child on screen (panes-split.html 4): a subchat, a checker or its agent's built-in subagent, in its parent's
// slot beside the chat (a narrow window: over it, with a way back) or moved out as a pane of its own. One head for every
// kind, its mark and chip; then its body: a chat with its own composer, or a subagent's steps. And the ⑂ button over
// the chat that lists its subchats.
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from 'react'

import { checkOf, checkTitle, parentOf } from '../../client/children.ts'
import { AGENT_NAME, subMarks } from '../../client/look.ts'
import { callRuns } from '../../client/steps.ts'
import { key, notifyError, rows, run, select, sessionOf, taskRuns, type Key } from '../../client/store.ts'
import { subagentOf } from '../../client/subagents.ts'
import { planOf } from '../../client/tools.ts'
import type { OpenKey } from '../../client/transcript.ts'
import { t, tn } from '../../i18n/index.ts'
import { midTurn, type Session } from '../../protocol.ts'
import { chatActs, type ChatDeps } from '../acts/chat.ts'
import type { TabActs } from '../acts/tabs.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { WsClient, Row } from '../app-types.ts'
import { ChatKey, LiveRows, Opens } from '../chat-rows.tsx'
import type { TextBox } from '../chip-text.tsx'
import { useChat, type ChatState } from '../hooks/use-chat.ts'
import { SLOT } from '../hooks/use-children.ts'
import { useKeys, type KeysActions, type KeysModel } from '../hooks/use-keys.ts'
import type { Child } from '../hooks/use-panes.ts'
import { useRow, useTranscript } from '../hooks/use-slice.ts'
import { ItemView } from '../item-body.tsx'
import type { OpenSettings } from '../main.tsx'
import type { Overlay } from '../overlay.ts'
import { prefs, setPrefs } from '../prefs.ts'
import type { QuoteActs } from '../sel-pop.tsx'
import { MenuButton, type MenuItems } from '../ui/menu.tsx'
import { Confirm, IconButton, Resizer } from '../ui/ui.tsx'
import { type ChatBodyActions, type ChatBodyModel, chatBody } from './chat.tsx'
import { agentMissing, type ComposerPaneActions, type ComposerPaneModel, composerOf } from './composer.tsx'

type SubChatModel = Pick<ComposerPaneModel, 'client' | 'overlay' | 'phone' | 'noted' | 'wsRow' | 'project'> & {
  row: Row
  input: RefObject<TextBox | null>
  state: ChatState // the child's useChat
  body: ChatBodyModel // the open chat's, the child's in its place
  replyEdit: QuoteActs['editing'] // a reply chip of its composer, clicked: open to edit over its mark
}
type SubChatActions = Pick<ComposerPaneActions, 'setOverlay' | 'setNoted' | 'call'> & {
  acts: ReturnType<typeof chatActs> // the child's chatActs
  body: ChatBodyActions
  openEvent: TabActs['openEvent']
  settings: OpenSettings
  install: ToolActs['install']
  mcpLogin: ToolActs['mcpLogin']
  endEdit: () => void // the edit saved
}

// The child's chat: the open chat's body and composer, of the child. No selection asks a subchat of it: a subchat has
// none.
function subChat(m: SubChatModel, a: SubChatActions) {
  const { row, state: s, input } = m,
    { acts, settings, install } = a
  const none = () => {}
  const composerEl = composerOf(
    {
      ...m,
      ...s,
      perm: '',
      cur: row,
      composing: false,
      composer: {
        warn: agentMissing({ ...s, wsRow: m.wsRow }, { settings, install }),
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
        why: s.offline ? s.sendTip : undefined,
      },
    },
    { ...a, ...s, ...acts, setPerm: none, setPlan: none, setSel: none, settings },
  )
  return chatBody(
    {
      ...m.body,
      view: 'chat',
      cur: row,
      composing: false,
      pending: s.pending,
      quest: s.quest,
      lane: null,
      waiting: [],
      composerEl,
      pendingSend: s.pendingSend,
      beside: true,
      asides: undefined, // the open chat's, not the child's
    },
    {
      ...a.body,
      retry: s.retry,
      chatLink: acts.chatLink,
      answer: acts.answer,
      planAct: acts.planAct,
      handPlan: acts.handPlan,
      forkAt: acts.forkAt,
      openEvent: a.openEvent,
      quote: {
        add: s.quotes.add,
        reply: (quote, text, at) => s.quotes.reply({ quote, text, ...(at !== undefined && { at }) }),
        pending: s.quotes.replies,
        editing: m.replyEdit,
        edit: (c, text) => (s.quotes.retext(c, text), a.endEdit()),
      },
      setText: s.setText,
    },
  )
}

type Draft = Pick<ChatState, 'quotes' | 'draftFor'>
type ChatArgs = Parameters<typeof useChat>[0]
// What App lends each child pane: the open chat's context, its key map, and the acts on children.
export type ChildDeps = {
  chat: Omit<
    ChatArgs,
    'input' | 'compose' | 'setCompose' | 'setPerm' | 'plan' | 'setPlan' | 'sel' | 'setSel' | 'cur' | 'attach'
  >
  acts: Omit<ChatDeps, keyof ChatState | 'cur' | 'wsRow' | 'setSel' | 'thePlan' | 'hist' | 'input' | 'perm' | 'plan'>
  view: Omit<SubChatModel, 'row' | 'input' | 'state' | 'replyEdit'>
  viewActs: Omit<SubChatActions, 'acts' | 'openEvent' | 'endEdit'>
  openEvent: (seq: number, row: Row) => Promise<void>
  replyEdit: (NonNullable<QuoteActs['editing']> & { k: string }) | null
  endEdit: () => void
  keys: { model: KeysModel; acts: KeysActions }
  drafts: Map<string, Draft> // each child composer's, for a reply chip's click (use-chip-go.ts)
  behind: boolean
  focus: string | null // the child pane with the focus (SLOT, or a moved-out child's pane)
  setFocus: Dispatch<SetStateAction<string | null>>
  typeIn: MutableRefObject<boolean>
  call: WsClient['call']
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  pin: (k: Key) => void
  detach: (c: Child) => void // out of the slot, a pane of the layout
  close: () => void // the slot's
}

// A child chat in its pane: its own useChat, acts and window keys (while its pane has the focus).
function ChildChat({ row, id, d }: { row: Row; id: string; d: ChildDeps }) {
  const input = useRef<TextBox>(null)
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: '', shown: '' })
  const on = d.focus === id
  const none = () => {}
  const s = useChat({
    ...d.chat,
    input,
    compose: false,
    setCompose: none,
    setPerm: none,
    plan: '',
    setPlan: none,
    sel: null,
    setSel: none,
    cur: row,
    attach: on,
  })
  const thePlan = planOf(s.pending)
  const acts = chatActs({
    ...d.acts,
    ...s,
    cur: row,
    wsRow: d.chat.wsRow,
    setSel: none,
    thePlan,
    hist,
    input,
    perm: '',
    plan: '',
  })
  useKeys(
    {
      ...d.keys.model,
      view: 'chat', // its chat is in view wherever its pane is
      compose: false,
      composing: false,
      input,
      cur: row,
      text: s.text,
      pending: s.pending,
      held: s.held,
      hostDown: s.hostDown,
      thePlan,
    },
    { ...d.keys.acts, retry: s.retry, approve: acts.approve, askAlways: acts.askAlways, planAct: acts.planAct },
    on,
  )
  useEffect(() => (d.drafts.set(id, s), () => void d.drafts.delete(id)))
  // opened by an act: its composer takes the focus, after App's effect has put it on the open chat's (a parent effect
  // runs after its children's)
  useEffect(() => {
    if (d.typeIn.current) (setTimeout(() => input.current?.focus()), d.setFocus(id))
    d.typeIn.current = false
  }, [row.key])
  const r = d.replyEdit
  return subChat(
    {
      ...d.view,
      row,
      input,
      state: s,
      replyEdit: r && r.k === s.draftFor && s.quotes.replies.includes(r.c) ? r : null,
    },
    { ...d.viewActs, acts, openEvent: (seq) => d.openEvent(seq, row), endEdit: d.endEdit },
  )
}

// Writes are the human's to allow, once (the subchat shares its parent's files); read-only again at once.
function readOnlyChip(
  { s, host, parent }: Pick<HeadModel, 's' | 'host' | 'parent'>,
  { call, setOverlay }: Pick<ChildDeps, 'call' | 'setOverlay'>,
) {
  const ro = !!s.readOnly,
    set = (readOnly: boolean) => call(host.name, 'session.configure', { session: s.id, readOnly })
  return (
    <button
      className={`chip${ro ? '' : ' warn'}`}
      disabled={!host.connected}
      title={t(ro ? 'sub.writeTip' : 'sub.readTip')}
      onClick={() =>
        ro
          ? setOverlay({
              k: 'confirm',
              text: t('sub.writeAsk', { title: parent?.title.trim() || parent?.id || '' }),
              label: t('sub.writeOk'),
              danger: false,
              act: () => set(false),
            })
          : void run(set(true))
      }
    >
      {t(ro ? 'sub.readOnly' : 'sub.write')}
    </button>
  )
}

type HeadModel = {
  s: Session // the child's chat; a subagent's: its parent's
  host: Pick<Row['host'], 'name' | 'connected'>
  parent: Session | undefined
  call?: string // a subagent's call
  what: string[] // a subagent's who and what (subagentOf)
  slot: boolean
}
type HeadActions = Pick<ChildDeps, 'call' | 'setOverlay'> & {
  close: () => void
  detach: () => void
  pin: () => void
}
// The one head of a child (frame 4d): the way back to the parent (a narrow window), its mark (⑂ a subchat or a subagent,
// ◇ a checker), kind and name, its chip, Move out and Pin (in the slot; Pin a chat's), close (the slot's; a pane's is its tab).
export function childHead(m: HeadModel, a: HeadActions) {
  const { s } = m,
    check = !m.call && !!checkOf(s)
  const name = m.call
    ? m.what
    : check
      ? [checkTitle(s, m.parent), AGENT_NAME[s.agent]]
      : [s.title.trim() || s.id, subMarks(s)].filter(Boolean)
  const chip = m.call ? (
    <span
      className="chip"
      title={t('sub.nativeTip')}
    >
      {t('sub.native')}
    </span>
  ) : check ? (
    <span className="chip">{t(`status.${s.status}`)}</span>
  ) : (
    readOnlyChip(m, a)
  )
  return (
    <div className="subhead">
      {m.slot && (
        <button
          className="link sub-back trunc"
          onClick={a.close}
        >
          ← {m.parent?.title.trim() || m.parent?.id}
        </button>
      )}
      <span className="sub-name trunc">
        {check ? <span className="t-6 child-mark">◇</span> : '⑂'}{' '}
        <b>{t(m.call ? 'sub.nativeTitle' : check ? 'review.action' : 'sub.title')}</b>
        {name.map((x) => ` · ${x}`)}
      </span>
      <span className="grow" />
      {chip}
      {m.slot && (
        <button
          className="link"
          onClick={a.detach}
        >
          {t('pane.detach')}
        </button>
      )}
      {m.slot && !m.call && (
        <button
          className="link"
          onClick={a.pin}
        >
          {t('menu.pin')}
        </button>
      )}
      {m.slot && (
        <IconButton
          icon="x"
          label={t('sub.close')}
          onClick={a.close}
        />
      )}
    </div>
  )
}

// A built-in subagent (Labs' subagents), read-only: its own steps as its Agent card shows them, and in place of a
// composer a note and Stop, where its task can stop. k: its parent's chat.
export function NativeBody({
  k,
  parent,
  call,
  n,
  stop,
}: {
  k: Key
  parent: Session
  call: string // its Agent (or Workflow) call
  n: ReturnType<typeof subagentOf>
  stop: (task: string) => Promise<unknown>
}) {
  const [open, setOpen] = useState(new Map<OpenKey, boolean>())
  const running = !!n && callRuns(n.x.result, midTurn(parent.status), false, taskRuns(k, call)),
    task = parent.tasks?.find((x) => x.tool === call && x.status === 'running')
  return (
    <>
      <div className="chat native-body">
        <ChatKey.Provider value={k}>
          <Opens.Provider
            value={{
              isOpen: (at, dflt) => open.get(at) ?? dflt,
              toggle: (at, shown) => setOpen((m) => new Map(m).set(at, !shown)),
            }}
          >
            {n ? (
              <div className="group-body">
                <div className="dim small">{n.line}</div>
                {n.why && <div className="dim small">{n.why}</div>}
                {n.sub.map((i) => (
                  <ItemView
                    key={i.seq}
                    i={i}
                    running={running}
                  />
                ))}
                {running && (
                  <LiveRows
                    k={k}
                    parent={call}
                  />
                )}
              </div>
            ) : (
              <p className="dim small">{t('sub.notLoaded')}</p>
            )}
          </Opens.Provider>
        </ChatKey.Provider>
      </div>
      <div className="native-box">
        <span className="dim">{t('sub.nativeNote')}</span>
        <span className="grow" />
        {task && (
          <Confirm
            danger
            label={t('tasks.stop')}
            act={() => stop(task.id).catch((e: Error) => notifyError(e))}
          />
        )}
      </div>
    </>
  )
}

// A child where it shows: place SLOT (beside its parent) or its pane's key (moved out). Its chat's row (a subagent: its
// parent's) re-read on each change; gone (archived, removed), nothing: the slot closes, the pane goes (use-panes.ts).
export function ChildPane({ c, place, d }: { c: Child; place: string; d: ChildDeps }) {
  const k = 'sub' in c ? c.sub : c.parent
  useRow(k)
  const { events } = useTranscript('sub' in c ? undefined : k) // a subagent's steps are its parent's events
  useEffect(() => () => d.setFocus((f) => (f === place ? null : f)), [place])
  const row = rows().find((x) => x.key === k && !x.session.archivedAt)
  if (!row) return null
  const s = row.session,
    host = row.host.name
  const slot = place === SLOT
  const p = 'sub' in c ? parentOf(s) : undefined
  const parent = 'sub' in c ? (p ? sessionOf(key(host, p)) : undefined) : s
  const n = 'sub' in c ? undefined : subagentOf(s, events, c.call, host) // each render: it reads the model list and the language too
  const head = childHead(
    {
      s,
      host: row.host,
      parent,
      ...('call' in c && { call: c.call }),
      what: [n?.who, n?.what].filter((x): x is string => !!x),
      slot,
    },
    // pinned: out of the slot into its tab, opened there (Pin and Move out exclude each other)
    {
      call: d.call,
      setOverlay: d.setOverlay,
      close: d.close,
      detach: () => d.detach(c),
      pin: () => (d.pin(k), d.close(), select(k)),
    },
  )
  const body =
    'sub' in c ? (
      <ChildChat
        row={row}
        id={place}
        d={d}
      />
    ) : (
      <NativeBody
        k={k}
        parent={s}
        call={c.call}
        n={n}
        stop={(task) => d.call(host, 'session.stopTask', { session: s.id, task })}
      />
    )
  const into = () => d.setFocus('sub' in c ? place : null) // a subagent has no composer to take the keys
  return slot ? (
    <aside
      className="subpane"
      inert={d.behind}
      onPointerDownCapture={into}
      style={{ width: prefs().subWidth }}
      onFocusCapture={into}
    >
      <Resizer
        edge="left"
        set={(w) => setPrefs({ subWidth: w })}
        min={320}
        max={() => innerWidth * 0.6}
        label={t('sub.resize')}
      />
      {head}
      {body}
    </aside>
  ) : (
    <div
      className="child-pane"
      onPointerDownCapture={into}
      onFocusCapture={into}
    >
      {head}
      {body}
    </div>
  )
}

// The ⑂ button: how many subchats the chat has, its list on a click; none: no button.
export const subButton = (subs: Session[], items: () => MenuItems) =>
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

// A moved-out child's tab (frame 4b): its mark before its name; null once its chat is gone.
export function childTab(c: Child): { mark: string; title: string } | null {
  const k = 'sub' in c ? c.sub : c.parent
  const s = rows().find((x) => x.key === k)?.session
  if (!s) return null
  if ('call' in c)
    return { mark: '⑂', title: s.tasks?.find((x) => x.tool === c.call)?.description || t('sub.nativeTitle') }
  return { mark: checkOf(s) ? '◇' : '⑂', title: s.title.trim() || s.id }
}
