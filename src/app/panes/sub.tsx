/** @jsxImportSource react */
// A chat's child on screen (panes-split.html 4): a subchat, a checker or its agent's built-in subagent, in its parent's
// slot beside the chat (a narrow window: over it, with a way back) or moved out as a pane of its own. One head for every
// kind, its mark and chip; then its body: a chat pane (chat-pane.tsx), or a subagent's steps.
import { useEffect, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'

import { checkOf, checkTitle, parentOf } from '../../client/chat/children.ts'
import { callRuns } from '../../client/chat/steps.ts'
import { subagentOf } from '../../client/chat/subagents.ts'
import type { OpenKey } from '../../client/chat/transcript.ts'
import { subMarks, agentName } from '../../client/look.ts'
import { notify, run } from '../../client/notices.ts'
import { key, rows, select, sessionOf, taskRuns, type Key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { midTurn, type Session } from '../../protocol.ts'
import type { WsClient, Row } from '../app-types.ts'
import { ChatKey, LiveRows, Opens } from '../chat/rows.tsx'
import { ItemView } from '../factory/item-body.tsx'
import type { Child } from '../hooks/panes-area.ts'
import { SLOT } from '../hooks/use-children.ts'
import { useRow, useTranscript } from '../hooks/use-slice.ts'
import type { SetDialog } from '../overlay.ts'
import { prefs, setPrefs } from '../prefs.ts'
import { Icon } from '../ui/icons.tsx'
import { Confirm, IconButton, Resizer } from '../ui/ui.tsx'
import { ChatPane, type ChatStateDeps, type ChatViewActions, type ChatViewModel, type ChatPanes } from './chat-pane.tsx'
import { ChatScope } from './chat.tsx'

export const BOT_SIDE = 'bot-side' // the focus of a bot's task beside its conversation (bots/page.tsx)
// What App lends each chat pane (chat-pane.tsx ChatPane, a child's here): its state's deps, the composer focus and keys,
// and the acts on children.
export type ChatPaneDeps = {
  pane: ChatStateDeps
  view: ChatViewModel
  viewActs: ChatViewActions
  chats: ChatPanes
  behind: boolean
  owner: string // the chat pane whose composer has the keys and the files: SLOT, a pane's key, or 'app' (App's own)
  setFocus: Dispatch<SetStateAction<string | null>>
  typeIn: MutableRefObject<boolean>
  call: WsClient['call']
  setDialog: SetDialog
  pin: (k: Key) => void
  detach: (c: Child) => void // out of the slot, a pane of the layout
  close: () => void // the slot's
  toChat: (k: Key) => void // a moved-out child's way back: its parent chat, selected and focused
}

// Writes are the human's to allow, once (the subchat shares its parent's files); read-only again at once.
function readOnlyChip(
  { s, host, parent }: Pick<HeadModel, 's' | 'host' | 'parent'>,
  { call, setDialog }: Pick<ChatPaneDeps, 'call' | 'setDialog'>,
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
          ? setDialog({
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
type HeadActions = Pick<ChatPaneDeps, 'call' | 'setDialog'> & {
  close: () => void
  back: () => void // a moved-out child's: to its parent
  detach: () => void
  pin: () => void
}
// The one head of a child (frame 4d): the way back to the parent (a narrow window's slot, a tab), its mark (⑂ a subchat or a subagent,
// ◇ a checker), kind and name, its chip, Move out and Pin (in the slot; Pin a chat's), close (the slot's; a pane's is its tab).
export function childHead(m: HeadModel, a: HeadActions) {
  const { s } = m,
    check = !m.call && !!checkOf(s),
    task = !m.call && !!m.parent?.talk // a bot's: its rights are the bot's
  const name = m.call
    ? m.what
    : check
      ? [checkTitle(s, m.parent), agentName(s.agent)]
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
    <div
      className="topbar subhead"
      data-tauri-drag-region
    >
      <span className="hstack trunc">
        {(m.slot || m.parent) && (
          <button
            className={`btn ghost sm back sub-back${m.slot ? '' : ' in-tab'}`}
            onClick={m.slot ? a.close : a.back}
          >
            <Icon name="arrowLeft" />
            <span className="trunc">{m.parent?.title.trim() || m.parent?.id}</span>
          </button>
        )}
        <span className="trunc sub-name">
          {check ? <span className="t-6 child-mark">◇</span> : '⑂'}{' '}
          <b>{t(m.call ? 'sub.nativeTitle' : check ? 'review.action' : task ? 'helper.task' : 'sub.title')}</b>
          <span className="meta">{name.map((x) => ` · ${x}`)}</span>
        </span>
      </span>
      <span className="hrow flex-none">
        {!task && chip}
        {m.slot && !(m.call && m.parent?.talk) && (
          <button
            className="btn sm"
            onClick={a.detach}
          >
            {t(task ? 'helper.asChat' : 'pane.detach')}
          </button>
        )}
        {m.slot && !m.call && !task && (
          <button
            className="btn sm"
            onClick={a.pin}
          >
            {t('menu.pin')}
          </button>
        )}
        {m.slot && (
          <IconButton
            icon="x"
            label={t(task ? 'settings.close' : 'sub.close')}
            onClick={a.close}
          />
        )}
      </span>
    </div>
  )
}

// A built-in subagent (spawn.native), read-only: its own steps laid out as a chat's, and in place of a composer a
// note and Stop, where its task can stop. k: its parent's chat; scope: its rows' host, as a chat's (a read's image).
export function NativeBody({
  k,
  parent,
  call,
  n,
  stop,
  scope,
}: {
  k: Key
  parent: Session
  call: string // its Agent (or Workflow) call
  n: ReturnType<typeof subagentOf>
  stop: (task: string) => Promise<unknown>
  scope: Omit<Parameters<typeof ChatScope>[0], 'children'>
}) {
  const [open, setOpen] = useState(new Map<OpenKey, boolean>())
  const running = !!n && callRuns(n.x.result, midTurn(parent.status), { bg: taskRuns(k, call) }),
    task = parent.tasks?.find((x) => x.tool === call && x.status === 'running')
  return (
    <>
      <div className="chat">
        <div className="chat-col">
          <ChatScope {...scope}>
            <ChatKey.Provider value={k}>
              <Opens.Provider
                value={{
                  isOpen: (at, dflt) => open.get(at) ?? dflt,
                  toggle: (at, shown) => setOpen((m) => new Map(m).set(at, !shown)),
                }}
              >
                {n ? (
                  <section className="turn">
                    <div className="muted">{n.line}</div>
                    {n.why && <div className="muted">{n.why}</div>}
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
                  </section>
                ) : (
                  <p className="muted">{t('sub.notLoaded')}</p>
                )}
              </Opens.Provider>
            </ChatKey.Provider>
          </ChatScope>
        </div>
      </div>
      <div className="info-strip native-box">
        <span className="muted">{t('sub.nativeNote')}</span>
        {task && (
          <Confirm
            danger
            label={t('tasks.stop')}
            act={() => stop(task.id).catch((e: Error) => notify(e))}
          />
        )}
      </div>
    </>
  )
}

// A child where it shows: place SLOT (beside its parent) or its pane's key (moved out). Its chat's row (a subagent: its
// parent's) re-read on each change; gone (archived, removed), nothing: the slot closes, the pane goes (use-panes.ts).
export function ChildPane({ c, place, d }: { c: Child; place: string; d: ChatPaneDeps }) {
  const k = 'sub' in c ? c.sub : c.parent
  useRow(k)
  const { events } = useTranscript('sub' in c ? undefined : k) // a subagent's steps are its parent's events
  useEffect(() => () => d.setFocus((f) => (f === place ? null : f)), [place])
  const row = rows().find((x) => x.key === k && !x.session.archivedAt)
  if (!row) return null
  const s = row.session,
    host = row.host.name
  const slot = place === SLOT || place === BOT_SIDE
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
      setDialog: d.setDialog,
      close: d.close,
      back: () => parent && d.toChat(key(host, parent.id)),
      detach: () => d.detach(c),
      pin: () => (d.pin(k), d.close(), select(k)),
    },
  )
  const body =
    'sub' in c ? (
      <ChatPane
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
        scope={{ call: d.call, host, ws: s.workspace.id, openFile: d.viewActs.openFile }}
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

// A moved-out child's tab (frame 4b): its mark before its name; null once its chat is gone.
export function childTab(c: Child): { mark: string; title: string } | null {
  const k = 'sub' in c ? c.sub : c.parent
  const s = rows().find((x) => x.key === k)?.session
  if (!s) return null
  if ('call' in c)
    return { mark: '⑂', title: s.tasks?.find((x) => x.tool === c.call)?.description || t('sub.nativeTitle') }
  return { mark: checkOf(s) ? '◇' : '⑂', title: checkOf(s) ? checkTitle(s) : s.title.trim() || s.id }
}
