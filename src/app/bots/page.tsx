/** @jsxImportSource react */
// A bot's page: its one conversation in place of a chat, what waits for the human in it, and the panel about the bot
// (bots/about.tsx). Its rows are bots/talk.tsx's.
import { type ReactNode, useEffect, useState } from 'react'

import {
  answerNeed,
  askLines,
  askTitle,
  botStatus,
  firstCard,
  type HelperRow,
  helperAt,
  taskAsks,
} from '../../client/bots/helpers.ts'
import { answerParams, approvalQuestion, planOf } from '../../client/chat/tools.ts'
import { run } from '../../client/notices.ts'
import { key, rows as chats } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { hasJob, type Helper, type HelperAsk, type HelperId, type Session } from '../../protocol.ts'
import type { Row, WsClient } from '../app-types.ts'
import { AskCard } from '../chat/cards.tsx'
import { AskButtons, AskPreview, QuestionCard } from '../chat/chat-composer.tsx'
import type { Confirm } from '../files/changes.tsx'
import type { Child } from '../hooks/panes-area.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { Dialog } from '../overlay.ts'
import { ChatPane } from '../panes/chat-pane.tsx'
import { windowBanners } from '../panes/chat.tsx'
import { ChildPane, BOT_SIDE, type ChatPaneDeps } from '../panes/sub.tsx'
import { isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { Loading } from '../ui/ui.tsx'
import { BotAbout, BotForm, Fact } from './about.tsx'
import { Talk } from './talk.tsx'

// The page's composers among the chat panes (ChatPaneDeps.owner): the conversation's, and its task's beside it.
export const BOT_PANE = 'bot'

export function BotPage({
  client,
  rows,
  host,
  id,
  d,
  nav,
  dialog,
  openChat,
  toMcp,
  confirm,
  left,
}: {
  client: WsClient
  rows: readonly HelperRow[]
  host: string
  id: HelperId
  d: ChatPaneDeps
  nav?: ReactNode
  dialog: Dialog | null
  openChat: (host: string, s: Session) => void
  toMcp: () => void // where the human connects a service on that host
  confirm: Confirm
  left: () => void
}) {
  const row = helperAt(rows, host, id),
    [picked, setAbout] = useState<boolean>(),
    about = picked ?? (!!row && hasJob(row.x) && matchMedia('(min-width: 1200px)').matches), // who it is, beside its words
    [side, setSide] = useState<Child | null>(null),
    lacks = !!row && row.up && !!row.state && !row.state.talk
  // its first opening makes its conversation; the host then says so to every client
  useEffect(() => void (lacks && run(client.call(host, 'helper.talk', { id }))), [lacks, host, id])
  // to the task's own workspace, with its changes and its pull request
  const beside = side && chats().find((x) => x.key === keyOf(side) && !x.session.archivedAt),
    besideWs = beside && wsRowOf(beside),
    asChat = () => beside && openChat(host, beside.session)
  useEffect(() => {
    if (!side || beside) return
    setSide(null)
    d.setFocus(null)
  }, [side, !!beside])
  const talk = row?.talk && chats().find((r) => r.key === key(host, row.talk!.id)),
    wsRow = talk && wsRowOf(talk)
  return (
    <section
      className="work bot-page"
      aria-label={row ? row.x.name : t('helper.title')}
    >
      <header
        className="topbar bot-head"
        data-tauri-drag-region
      >
        {nav}
        <h1 className="title trunc">{row ? row.x.name : t('helper.title')}</h1>
        <span className="xs muted grow trunc">{row ? botStatus(row) : ''}</span>
        {row?.state && (
          <button
            type="button"
            className={`btn ghost sm${about ? ' on' : ''}`}
            aria-expanded={about}
            onClick={() => (setAbout(!about || !!side), setSide(null))}
          >
            {t('helper.about')}
          </button>
        )}
      </header>
      <div className="bot-body">
        <div
          className="bot-chat"
          onPointerDownCapture={() => d.setFocus(null)}
          onFocusCapture={() => d.setFocus(null)}
        >
          {!row ? (
            <p className="muted bot-note">{t('helper.gone')}</p>
          ) : !row.state ? (
            <p className="muted bot-note">{t('helper.old', { host })}</p>
          ) : talk && wsRow ? (
            <Talk.Provider
              value={{
                client,
                row,
                open: (s) => setSide({ sub: key(host, s.id) }),
                cards: (
                  <TalkCards
                    {...{ client, row, rows, toMcp }}
                    beside={side && 'sub' in side ? side.sub : ''}
                    open={(s) => setSide({ sub: key(host, s.id) })}
                  />
                ),
              }}
            >
              {windowBanners({ client, wsRow, hostDown: !talk.host.connected }, { restoreWs: () => Promise.resolve() })}
              <ChatPane
                key={talk.key}
                row={talk}
                id={BOT_PANE}
                d={paneAt(d, wsRow, dialog, setSide)}
                top
              />
            </Talk.Provider>
          ) : (
            <Loading />
          )}
        </div>
        {side && besideWs && (
          <ChildPane
            c={side}
            place={BOT_SIDE}
            d={{
              ...paneAt(d, besideWs, dialog, setSide, asChat),
              behind: false,
              close: () => setSide(null),
              detach: asChat,
            }}
          />
        )}
        {row?.state && about && !side && <BotAbout {...{ client, row, rows, openChat, confirm, left }} />}
      </div>
    </section>
  )
}

const keyOf = (c: Child) => ('sub' in c ? c.sub : c.parent)
const wsRowOf = ({ host, session }: Row): WsRow | undefined => {
  const ws = host.workspaces.find((w) => w.id === session.workspace.id)
  return ws && { host, ws }
}
// App's chat panes work in the open workspace, these in their chat's own. The page has no tab for a file or the changes:
// leave opens the chat where they are. The bot's own folder has none.
const paneAt = (
  d: ChatPaneDeps,
  wsRow: WsRow,
  dialog: Dialog | null,
  open: (c: Child) => void,
  leave: () => void = () => {},
): ChatPaneDeps => {
  const at = {
    wsRow,
    bare: undefined,
    project: wsRow.host.projects.find((p) => p.id === wsRow.ws.projectId),
  }
  return {
    ...d,
    pane: {
      chat: { ...d.pane.chat, ...at, wsKey: key(wsRow.host.name, wsRow.ws.id) },
      acts: { ...d.pane.acts, project: at.project },
    },
    viewActs: { ...d.viewActs, open: (_, c) => open(c), tab: open, showChanges: leave, openFile: leave },
    view: { ...d.view, ...at, lane: null, waiting: [], overlay: dialog },
  }
}

// What waits for the human: the change that the bot asks for, and its tasks' questions and approvals. The answer goes
// to the task.
function TalkCards({
  client,
  row,
  rows,
  open,
  beside,
  toMcp,
}: {
  client: WsClient
  row: HelperRow
  beside: string
  rows: readonly HelperRow[]
  open: (s: Session) => void
  toMcp: () => void
}) {
  return (
    <>
      {taskAsks(row)
        .filter((s) => key(row.host, s.id) !== beside)
        .map((s) => (
          <TaskAsk
            key={`${s.id}/${(s.approval ?? s.question)!.id}`}
            {...{ client, s, open }}
            host={row.host}
          />
        ))}
      {row.state?.ask && (
        <ChangeAsk
          key={row.state.ask.at}
          {...{ client, row, rows, toMcp }}
          ask={row.state.ask}
        />
      )}
    </>
  )
}

function TaskAsk({
  client,
  host,
  s,
  open,
}: {
  client: WsClient
  host: string
  s: Session
  open: (s: Session) => void
}) {
  const name = s.title.trim() || s.id,
    ask = s.approval
  const go = (
    <button
      type="button"
      className="btn ghost sm"
      onClick={() => open(s)}
    >
      {t('helper.openTask')}
    </button>
  )
  if (!ask)
    return (
      <QuestionCard
        q={s.question!}
        from={{ name, open: go }}
        answer={(answers) =>
          void run(client.call(host, 'session.answer', { session: s.id, id: s.question!.id, answers }))
        }
      />
    )
  const plan = planOf(ask) !== undefined // read and answered in its task
  return (
    <AskCard
      head={name}
      aside={go}
      foot={
        !plan && (
          <AskButtons
            ask={ask}
            approve={(d, id) =>
              void run(client.call(host, 'session.approve', { session: s.id, id, ...answerParams(d) }))
            }
          />
        )
      }
    >
      <b>{approvalQuestion(ask)}</b>
      {!plan && <AskPreview ask={ask} />}
    </AskCard>
  )
}

function ChangeAsk({
  client,
  row,
  rows,
  ask,
  toMcp,
}: {
  client: WsClient
  row: HelperRow
  rows: readonly HelperRow[]
  ask: HelperAsk
  toMcp: () => void
}) {
  const { host, x } = row,
    [edit, setEdit] = useState(false)
  const decide = (helper?: Helper) =>
    client.call(host, 'helper.decide', { id: x.id, at: ask.at, ...(helper && { helper, rules: true }) })
  const button = (label: string, act: () => void, look = 'ghost') => (
    <button
      type="button"
      className={`btn ${look} sm`}
      disabled={!row.up}
      onClick={act}
    >
      {label}
    </button>
  )
  const there = isRemote && <p className="xs muted">{t('helper.answerThere')}</p>
  const form = edit && (
    <BotForm
      {...{ client, rows, host }}
      x={ask.helper}
      close={() => setEdit(false)}
      save={decide}
      go={ask.first && t('helper.begin')}
    />
  )
  if (ask.needs) {
    const answer = (yes: boolean) => run(answerNeed(client.call, row, ask, yes))
    return (
      <AskCard
        head={askTitle(ask)}
        foot={
          !isRemote && (
            <>
              {button(t('helper.connect'), toMcp, 'solid')}
              {button(t('helper.connected'), () => void answer(true))}
              {button(t('helper.without'), () => void answer(false))}
            </>
          )
        }
      >
        <p>{ask.needs.why}</p>
        {there}
      </AskCard>
    )
  }
  if (ask.first) {
    const card = firstCard(row, ask)
    return (
      <AskCard
        head={ask.helper.name}
        foot={
          !isRemote && (
            <>
              {button(t('helper.begin'), () => void run(decide(ask.helper)), 'solid')}
              {button(t('helper.change'), () => setEdit(true))}
            </>
          )
        }
      >
        <p className="bot-what">{card.job}</p>
        <div className="vstack gap-snug">
          {[...card.does.map((x) => ['check', x] as const), ['messageSquare', card.asks] as const].map(([icon, x]) => (
            <div
              key={x}
              className="hstack gap-2"
            >
              <Icon name={icon} />
              <span>{x}</span>
            </div>
          ))}
        </div>
        <p className="xs muted">{card.foot}</p>
        {there}
        {form}
      </AskCard>
    )
  }
  return (
    <AskCard
      head={askTitle(ask)}
      foot={
        !isRemote && (
          <>
            {button(t(ask.merged ? 'helper.mergeYes' : 'helper.allow'), () => void run(decide(ask.helper)), 'solid')}
            {!ask.merged && button(t('helper.editMay'), () => setEdit(true))}
            {button(t(ask.merged ? 'helper.mergeNo' : 'helper.refuse'), () => void run(decide()))}
          </>
        )
      }
    >
      {ask.merged && <p>{t('helper.mergeWhy', { n: ask.merged })}</p>}
      <div className="vstack gap-snug">
        {(ask.merged ? [] : askLines(row, ask)).map(([name, value]) => (
          <Fact
            key={name}
            {...{ name, value }}
          />
        ))}
      </div>
      {there}
      {form}
    </AskCard>
  )
}
