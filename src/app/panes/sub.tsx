/** @jsxImportSource react */
// The subchat panel beside the open chat (a narrow window: over it, with a way back), and the ⑂ button over the chat
// that lists its subchats.
import { useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'

import { subMarks } from '../../client/look.ts'
import { nativeOf } from '../../client/running.ts'
import { callRuns } from '../../client/steps.ts'
import { key, notifyError, run, taskRuns } from '../../client/store.ts'
import type { OpenKey } from '../../client/transcript.ts'
import { t, tn } from '../../i18n/index.ts'
import { midTurn, type Session } from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { TabActs } from '../acts/tabs.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { WsClient, Row } from '../app-types.ts'
import { ChatKey, LiveRows, Opens } from '../chat-rows.tsx'
import type { TextBox } from '../chip-text.tsx'
import type { ChatState } from '../hooks/use-chat.ts'
import { useTranscript } from '../hooks/use-slice.ts'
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
  state: ChatState // the subchat's useChat
  body: ChatBodyModel // the open chat's, the subchat's in its place
  replyEdit: QuoteActs['editing'] // a reply chip of its composer, clicked: open to edit over its mark
}
type SubChatActions = Pick<ComposerPaneActions, 'setOverlay' | 'setNoted' | 'call'> & {
  acts: ChatActs // the subchat's chatActs
  body: ChatBodyActions
  openEvent: TabActs['openEvent']
  settings: OpenSettings
  install: ToolActs['install']
  mcpLogin: ToolActs['mcpLogin']
  endEdit: () => void // the edit saved
}

// The subchat's chat in the panel: the open chat's body and composer, of the subchat. No selection asks a subchat of
// it: a subchat has none.
export function subChat(m: SubChatModel, a: SubChatActions) {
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
      asides: undefined, // the open chat's, not the subchat's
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

type SubPaneModel = { sub: Row; parent: Session; body: ReactNode; behind: boolean }
type SubPaneActions = {
  close: () => void
  focus: (on: boolean) => void
  call: WsClient['call']
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
}

// Writes are the human's to allow, once (the subchat shares its parent's files); read-only again at once.
function readOnlyChip(sub: Row, parent: Session, { call, setOverlay }: SubPaneActions) {
  const ro = !!sub.session.readOnly,
    set = (readOnly: boolean) => call(sub.host.name, 'session.configure', { session: sub.session.id, readOnly })
  return (
    <button
      className={`chip${ro ? '' : ' warn'}`}
      disabled={!sub.host.connected}
      title={t(ro ? 'sub.writeTip' : 'sub.readTip')}
      onClick={() =>
        ro
          ? setOverlay({
              k: 'confirm',
              text: t('sub.writeAsk', { title: parent.title.trim() || parent.id }),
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

// A built-in subagent (Labs' subagents) in the subchat panel, read-only: its head, its model and the chat's, its own
// steps as its Agent card shows them, and in place of a composer a note and Stop, where its task can stop.
export function NativePane({
  host,
  parent,
  call,
  behind,
  close,
  focus,
  stop,
}: {
  host: string
  parent: Session
  call: string // its Agent (or Workflow) call
  behind: boolean
  close: () => void
  focus: (on: boolean) => void
  stop: (task: string) => Promise<unknown>
}) {
  const k = key(host, parent.id),
    { events } = useTranscript(k)
  const [open, setOpen] = useState(new Map<OpenKey, boolean>())
  const n = nativeOf(parent, events, call, host)
  const running = !!n && callRuns(n.x.result, midTurn(parent.status), false, taskRuns(k, call)),
    task = parent.tasks?.find((x) => x.tool === call && x.status === 'running')
  return (
    <aside
      className="subpane"
      inert={behind}
      onPointerDownCapture={() => focus(true)}
      style={{ width: prefs().subWidth }}
      onFocusCapture={() => focus(true)}
    >
      <Resizer
        edge="left"
        set={(w) => setPrefs({ subWidth: w })}
        min={320}
        max={() => innerWidth * 0.6}
        label={t('sub.resize')}
      />
      <div className="subhead">
        <button
          className="link sub-back"
          onClick={close}
        >
          ← {parent.title.trim() || parent.id}
        </button>
        <span className="sub-name trunc">
          ↳ <b>{t('sub.nativeTitle')}</b>
          {[n?.who, n?.what].filter(Boolean).map((x) => ` · ${x}`)}
        </span>
        <span className="grow" />
        <span
          className="chip"
          title={t('sub.nativeTip')}
        >
          {t('sub.native')}
        </span>
        <IconButton
          icon="x"
          label={t('sub.close')}
          onClick={close}
        />
      </div>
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
                <div className="dim small">
                  {[n.model, n.by && t('sub.nativeBy', { model: n.by }), tn('count.toolUses', n.uses)]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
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
    </aside>
  )
}

export const subPane = ({ sub, parent, body, behind }: SubPaneModel, a: SubPaneActions) => (
  <aside
    className="subpane"
    inert={behind}
    onPointerDownCapture={() => a.focus(true)}
    style={{ width: prefs().subWidth }}
    onFocusCapture={() => a.focus(true)}
  >
    <Resizer
      edge="left"
      set={(w) => setPrefs({ subWidth: w })}
      min={320}
      max={() => innerWidth * 0.6}
      label={t('sub.resize')}
    />
    <div className="subhead">
      <button
        className="link sub-back"
        onClick={a.close}
      >
        ← {parent.title.trim() || parent.id}
      </button>
      <span className="sub-name trunc">
        ↳ <b>{t('sub.title')}</b> ·{' '}
        {[sub.session.title.trim() || sub.session.id, subMarks(sub.session)].filter(Boolean).join(' · ')}
      </span>
      <span className="grow" />
      {readOnlyChip(sub, parent, a)}
      <IconButton
        icon="x"
        label={t('sub.close')}
        onClick={a.close}
      />
    </div>
    {body}
  </aside>
)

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
