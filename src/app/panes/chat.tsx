/** @jsxImportSource react */
// The main area under the bar: the banners, the chat or the new-chat composer, All changes, and the terminal tabs.
import { useState, type ComponentProps, type JSX, type ReactNode } from 'react'

import { awayNote } from '../../client/away.ts'
import { botRows, helperAt } from '../../client/bots/helpers.ts'
import { download } from '../../client/chat/attach.ts'
import { atEnd } from '../../client/chat/quotes.ts'
import type { Ev } from '../../client/chat/transcript.ts'
import type { PendingSend } from '../../client/domains/composer.ts'
import { doAct } from '../../client/factory/act.ts'
import { foremanOf } from '../../client/factory/foreman.ts'
import { kindLine, type KindLine } from '../../client/factory/kind-line.ts'
import type { LineRange, LineThread } from '../../client/line-threads.ts'
import { usageLimitText } from '../../client/look.ts'
import { run } from '../../client/notices.ts'
import { addHostRule } from '../../client/settings/rules-edit.ts'
import { canResume, openApprovals, wsLabel, tilde } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  AGENTS,
  type Project,
  type ProjectId,
  type Session,
  type SessionEvent,
  type SessionId,
  type HostStatus,
  needOf,
} from '../../protocol.ts'
import { sessionLink } from '../../trackers/shared.ts'
import type { AwayActs } from '../acts/away.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { LinkActs } from '../acts/links.ts'
import type { TermTab, TabActs } from '../acts/tabs.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { WsClient, Row } from '../app-types.ts'
import { HostDown, SaveRule } from '../chat/cards.tsx'
import { ApprovalStrip, QuestionCard } from '../chat/chat-composer.tsx'
import { Chat } from '../chat/chat.tsx'
import { LineItem } from '../chat/item.tsx'
import { LinkHost, OpenFile, TicketScope } from '../chat/markdown.tsx'
import { ReviewAct } from '../chat/rows-review.tsx'
import { ChatFiles, Deliver, OpenEvent, PendingBubble, QuestionShown } from '../chat/rows.tsx'
import type { QuoteActs } from '../chat/sel-pop.tsx'
import { KindPin, laneFeed, LanePin, type Lane } from '../factory/lane.tsx'
import type { useChanges } from '../files/changes.tsx'
import type { Focus } from '../files/diff.tsx'
import type { FileView, TabFile } from '../files/file-view.tsx'
import { useRow, useTranscript } from '../hooks/use-slice.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { FileMenus } from '../items/files.tsx'
import { hostActs, type HostActions } from '../items/host.tsx'
import { kbd, MOD } from '../keys.ts'
import type { AddProject, OpenBot, OpenSettings, Overlay, ShowChanges } from '../overlay.ts'
import { isPhone } from '../phone/phone.tsx'
import type { PrActs } from '../pr/parts.tsx'
import { dismissLost, lostOf } from '../shared.ts'
import { copy, isRemote } from '../tauri.ts'
import { Icon } from '../ui/icons.tsx'
import { MenuButton, type MenuItems } from '../ui/menu.tsx'
import { Boundary } from '../ui/ui.tsx'
import { LinkBanner } from './link-banner.tsx'
import { NativePane } from './native-pane.tsx'
import { mainPane, type PanelTab } from './registry.tsx'
function UsageLimitStrip({
  row,
  call,
  openEvent,
}: {
  row: Row
  call: WsClient['call']
  openEvent: ChatBodyActions['openEvent']
}) {
  const { events } = useTranscript(row.key)
  const [details, setDetails] = useState<number>()
  const limit = row.session.limit
  if (!limit) return null
  const event = events.findLast((e): e is Ev<'usage_limit'> => e.type === 'usage_limit' && e.seq === limit.seq)
  const params = { session: row.session.id, seq: limit.seq }
  const disabled = !canResume(row.host, row.session)
  return (
    <div className="usage-limit">
      <span
        className="usage-limit-status"
        role="status"
      >
        <span aria-hidden="true">◷</span> {usageLimitText(limit)}
      </span>
      <div className="usage-limit-actions">
        <button
          type="button"
          className="btn sm"
          disabled={disabled}
          onClick={() => run(call(row.host.name, 'session.resumeLimit', params))}
        >
          {t('usageLimit.resume')}
        </button>
        <MenuButton
          label={t('menu.more')}
          className="btn sm ghost"
          items={() => [
            {
              label: t('usageLimit.details'),
              act: () =>
                event ? setDetails(details === limit.seq ? undefined : limit.seq) : void run(openEvent(limit.seq)),
            },
            limit.scheduled || limit.canSchedule
              ? {
                  label: t(limit.scheduled ? 'usageLimit.cancel' : 'usageLimit.schedule'),
                  disabled,
                  act: () => run(call(row.host.name, 'session.scheduleLimit', { ...params, on: !limit.scheduled })),
                }
              : null,
          ]}
        >
          <Icon name="more" />
        </MenuButton>
      </div>
      {details === limit.seq && event && <pre>{event.message}</pre>}
    </div>
  )
}

type ChatBannersModel = {
  client: WsClient
  view: string
  wsRow: WsRow | undefined
  cur: Row | undefined
  composing: boolean
  draftFor: string | undefined
  hostDown: boolean
  lane: Lane | null
}
export type ChatBannersActions = {
  openBot: OpenBot
  restoreWs: WorkspaceActs['restoreWs']
  restoreChat: ChatActs['restoreChat']
  backChat: AwayActs['back']
  showPanel: (x: PanelTab) => void
  chatLink: ChatActs['chatLink']
  setDialog: HostActions['setDialog']
}
export type ChatBodyModel = {
  client: WsClient
  overlay: Overlay | null
  bare: { h: HostState; p: Project } | undefined
  wsRow: WsRow | undefined
  cur: Row | undefined
  composing: boolean
  pending: Ev<'approval_request'> | undefined
  quest: Ev<'question'> | undefined
  hostDown: boolean
  lane: Lane | null
  waiting: Row[]
  curHost: string
  noProjects: boolean
  noHosts: boolean // every host off: Settings › Hosts turns one back on
  connecting: boolean
  localSt: HostStatus | null | undefined
  composerEl: ReactNode
  place?: ReactNode // the New workspace screen's place (chat/new-place.tsx): a project without a workspace
  pendingSend?: PendingSend | null
  beside?: boolean // a child's (panes/sub.tsx): its chat is on screen beside the open one
  asides?: ReactNode // the open chat's /btw cards (aside.tsx)
}
export type ChatBodyActions = {
  call: WsClient['call']
  retry: (() => void) | undefined
  showChanges: ShowChanges
  openFile: (f: TabFile) => void // a file or a published document in a main-area tab
  chatLink: ChatActs['chatLink']
  nextWaiting: ChatActs['nextWaiting']
  approve: ChatActs['approve']
  planAct: ChatActs['planAct']
  handPlan: ChatActs['handPlan']
  openEvent: TabActs['openEvent']
  forkAt: ChatActs['forkAt']
  native: ChatActs['native']
  settings: OpenSettings
  addProject: AddProject
  addHost: () => void
  quote: QuoteActs // a selection in the transcript: Add to chat, Reply, Ask in a subchat
  setText: (v: string | ((was: string) => string)) => void // the composer's draft: a returned answer's Edit
}
export type ChangesAndTermsModel = {
  client: WsClient
  tabs: TermTab[]
  phone: boolean
  wsKey: string | null
  wsRow: WsRow | undefined
  changes: ReturnType<typeof useChanges>
  on: (x: TermTab) => boolean // its group shows it
  composerEl: ReactNode
  tick: number
  // a PR tab's workspace and acts, by its project: a task has several (its own repository's worktree)
  prAt: (project: ProjectId) => { row: WsRow; acts: PrActs } | undefined
  noRepo: boolean // a task with no repository picked: All changes has nothing to show
  drafts: { diff: LineThread[]; file: LineThread[] } // the composer's line comments, as cards on their lines
  prThreads: LineThread[] // the held PR's review threads on their lines (hooks/use-pr-threads.ts)
  focus: Focus // a card to scroll to and open to edit (a chip's click)
  ports: string[] // the workspace's listening ports as addresses on its host (its screen offers them)
}
export type ChangesAndTermsActions = {
  comment: (path: string, r: LineRange, text: string, file?: true) => void
  artComment: (a: { session?: SessionId }) => ComponentProps<typeof FileView>['comment']
  openEditor: LinkActs['openEditor']
  patchTab: TabActs['patchTab']
  closeTab: TabActs['closeTab']
  pinTab: TabActs['pinTab']
  setView: (v: string) => void
  fileMenu: FileMenus['fileMenu']
  dots: (items: () => MenuItems) => JSX.Element
  install: ToolActs['install']
  settings: OpenSettings
}

// The window's: the connection, the workspace's host, the workspace archived. Once, over the main area's groups.
export const windowBanners = (
  { client, wsRow, hostDown }: Pick<ChatBannersModel, 'client' | 'wsRow' | 'hostDown'>,
  { restoreWs }: Pick<ChatBannersActions, 'restoreWs'>,
) => (
  <>
    {!client.connected() && <LinkBanner client={client} />}
    {client.connected() && hostDown && (
      <div
        className="banner warn flat host-down"
        role="status"
      >
        <span className="grow">{t('chat.hostDown', { host: wsRow!.host.name })}</span>
        <button
          className="btn sm"
          onClick={() => run(client.reconnectHost(wsRow!.host.name))}
        >
          {t('menu.reconnect')}
        </button>
      </div>
    )}
    {wsRow?.ws.archivedAt && (
      <div className="banner warn flat">
        <span className="grow">
          {wsRow.ws.movedTo ? t('move.archivedNote', { host: wsRow.ws.movedTo.host }) : t('side.archivedNote')}
        </span>
        <button
          className="btn sm"
          disabled={!wsRow.host.connected}
          title={wsRow.host.connected ? undefined : t('chat.hostOffline', { host: wsRow.host.name })}
          onClick={() => restoreWs(wsRow.host, wsRow.ws)}
        >
          {t('side.restore')}
        </button>
      </div>
    )}
  </>
)
// A chat's own: archived, its lost draft, its kind line and pins. Over the chat in its pane.
export const chatBanners = (
  { client, view, wsRow, cur, composing, draftFor, lane }: Omit<ChatBannersModel, 'hostDown'>,
  { restoreChat, backChat, showPanel, chatLink, openBot, setDialog }: Omit<ChatBannersActions, 'restoreWs'>,
) => (
  <>
    {cur?.session.archivedAt && !wsRow?.ws.archivedAt && (
      <div className="banner warn flat">
        <span className="grow">
          {cur.session.movedTo
            ? t('move.chatArchivedNote', { host: cur.session.movedTo.host })
            : t('side.chatArchivedNote')}
        </span>
        <button
          className="btn sm"
          disabled={!cur.host.connected}
          title={cur.host.connected ? undefined : t('chat.hostOffline', { host: cur.host.name })}
          onClick={() => restoreChat(cur.host, cur.session)}
        >
          {t('side.restore')}
        </button>
      </div>
    )}
    {cur?.session.away && !composing && (
      <div className="banner flat">
        <span className="grow">{awayNote(cur.session.away)}</span>
        <button
          className="btn sm"
          disabled={!cur.host.connected}
          title={cur.host.connected ? undefined : t('chat.hostOffline', { host: cur.host.name })}
          onClick={() => void backChat(cur.host.name, cur.session)}
        >
          {t('away.back')}
        </button>
      </div>
    )}
    {view === 'chat'
      && lostOf(draftFor)
        .slice(0, 1)
        .map((x) => (
          <div
            key={x.id}
            className="banner warn flat"
            role="status"
          >
            <span className="grow">{t('lost.notice')}</span>
            <button
              className="btn sm"
              onClick={() => run(client.lostText(x.id).then((r) => r.text !== null && copy(r.text)))}
            >
              {t('lost.copy')}
            </button>
            <button
              className="btn sm"
              onClick={() => dismissLost(x.id)}
            >
              {t('lost.dismiss')}
            </button>
          </div>
        ))}
    {view === 'chat' && !composing && cur?.session.helper && !cur.session.talk && (
      <BotTask
        s={cur.session}
        host={cur.host.name}
        open={openBot}
      />
    )}
    {view === 'chat'
      && !composing
      && cur
      && pins(
        kindLine(cur.session, cur.host.sessions, lane, cur.host.outdated),
        lane,
        chatLink,
        () => showPanel('ticket'),
        () => hostActs(cur.host, { client, setDialog }).restart(),
        wsRow && wsLabel(wsRow.ws),
      )}
  </>
)
// A bot's task names its bot, and goes back to the conversation.
function BotTask({ s, host, open }: { s: Session; host: string; open: OpenBot }) {
  const bot = helperAt(botRows(), host, s.helper)
  return (
    bot && (
      <button
        type="button"
        className="btn ghost sm bot-of"
        onClick={() => open(host, bot.x.id)}
      >
        <Icon name="arrowLeft" />
        {t('helper.taskOf', { name: bot.x.name })}
      </button>
    )
  )
}
// A line chat's kind line in its pin's place; a human chat's checkers above its ticket's pin. ticket: the Ticket tab.
function pins(
  line: KindLine | null,
  lane: Lane | null,
  chatLink: ChatActs['chatLink'],
  ticket: () => void,
  restart: () => void,
  heading?: string,
) {
  return (
    <>
      {line && (
        <KindPin
          line={line}
          open={(id) => chatLink(id).open?.()}
          mine={!!lane?.mine}
          ticket={ticket}
          restart={restart}
        />
      )}
      {lane && !line?.glyph && (
        <LanePin
          pin={lane.pin}
          heading={heading}
          mine={lane.mine}
          open={ticket}
        />
      )}
    </>
  )
}

// What a chat's rows read from where they show: its host's files (a read's image), links and a file's tab. The chat
// pane and a built-in subagent's pane (sub.tsx NativeBody) share it.
export function ChatScope({
  call,
  host,
  ws,
  openFile,
  children,
}: {
  call: WsClient['call']
  host: string
  ws: Session['workspace']['id']
  openFile: ChatBodyActions['openFile']
  children: ReactNode
}) {
  return (
    <ChatFiles.Provider value={{ call, host, ws }}>
      <OpenFile.Provider value={openFile}>
        <LinkHost.Provider value={host}>{children}</LinkHost.Provider>
      </OpenFile.Provider>
    </ChatFiles.Provider>
  )
}

export const chatBody = (
  {
    overlay,
    wsRow,
    cur,
    composing,
    pending,
    quest,
    hostDown,
    lane,
    waiting,
    curHost,
    noProjects,
    noHosts,
    connecting,
    localSt,
    composerEl,
    place,
    pendingSend,
    beside,
    asides,
    client,
  }: ChatBodyModel,
  {
    call,
    retry,
    showChanges,
    openFile,
    chatLink,
    nextWaiting,
    approve,
    planAct,
    handPlan,
    openEvent,
    forkAt,
    native,
    settings,
    addProject,
    addHost,
    quote,
    setText,
  }: ChatBodyActions,
) => {
  // the item of its open question, as the lane draws it: the foreman's draft goes with the advice it is from
  const q = cur?.session?.asking,
    asked = q && lane?.item && needOf(lane.item)?.id === q.id ? lane.item : undefined
  return (
    <>
      {composing ? (
        <div className="compose">
          {/* an open chat's transcript: the hint where an empty chat shows its own, the composer at the bottom. The New
              workspace screen (new-chat-ws.html) has only the place over the composer */}
          {(pendingSend || !place) && (
            <div className="chat-wrap">
              <div className="chat">
                <div className="chat-col">
                  {pendingSend ? (
                    <PendingBubble p={pendingSend} />
                  ) : (
                    <div className="empty-chat">
                      <span className="xs muted">{t('chat.listening')}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
          {!pendingSend && place}
          {composerEl}
        </div>
      ) : cur?.session.status === 'released'
        && !cur.session.archivedAt
        && !cur.session.workspace.archivedAt
        && !isRemote ? (
        <Boundary key={cur.key}>
          <NativePane
            row={cur}
            client={client}
            active={!overlay}
            back={() => native(cur)}
          />
        </Boundary>
      ) : cur ? (
        <Boundary key={cur.key}>
          <HostDown.Provider value={hostDown}>
            <SaveRule.Provider value={(r) => addHostRule(call, cur.host.name, r)}>
              <ChatScope
                call={call}
                host={cur.host.name}
                ws={cur.session.workspace.id}
                openFile={openFile}
              >
                <QuestionShown.Provider value={quest?.id}>
                  <TicketScope
                    items={lane?.items}
                    origin={cur.host.projects.find((p) => p.id === cur.session.workspace.projectId)?.approvedOrigin}
                    of={sessionLink(cur.session)}
                  >
                    <LineItem.Provider value={lane?.item}>
                      <OpenEvent.Provider value={isRemote ? undefined : (seq) => void run(openEvent(seq))}>
                        <ReviewAct.Provider
                          value={{
                            open: (path) => showChanges(path),
                            dismiss: (finding, reason) =>
                              run(
                                call(cur.host.name, 'workspace.review_dismiss', {
                                  session: cur.session.id,
                                  finding,
                                  reason,
                                }),
                              ),
                          }}
                        >
                          <ChatLive
                            row={cur}
                            pending={!!pending}
                          >
                            {({ events, held, session }) => (
                              <Deliver.Provider
                                value={{
                                  keyed: held?.id,
                                  act: (id, deliver) =>
                                    run(
                                      call(cur.host.name, 'session.deliver', {
                                        session: cur.session.id,
                                        id,
                                        deliver,
                                      }),
                                    ),
                                  edit: (id, text) =>
                                    run(
                                      call(cur.host.name, 'session.deliver', {
                                        session: cur.session.id,
                                        id,
                                        deliver: false,
                                      }).then(() => setText((was) => atEnd(was, text))),
                                    ),
                                }}
                              >
                                <Chat
                                  key={cur.key}
                                  k={cur.key}
                                  lane={lane ? laneFeed(lane, events) : undefined}
                                  events={events}
                                  loading={!events.length && session.lastSeq > 0}
                                  agent={cur.session.agent}
                                  status={cur.session.status}
                                  ws={lane && lane.pin.title === wsLabel(wsRow!.ws) ? '' : wsLabel(wsRow!.ws)}
                                  dir={tilde(cur.host.name, cur.session.workspace.dir)}
                                  changes={(n) => showChanges(undefined, beside ? undefined : `t:${n}`)} // Changes lists the open chat's turns, not a subchat's
                                  link={chatLink}
                                  from={cur.session.handoffFrom}
                                  host={cur.host.name}
                                  session={session}
                                  pendingSend={pendingSend}
                                  asides={asides}
                                  fork={cur.session.talk ? undefined : forkAt(cur)} // a bot has one conversation
                                  retry={retry}
                                  image={(id) => call(cur.host.name, 'session.image', { session: cur.session.id, id })}
                                  file={(id) =>
                                    call(cur.host.name, 'session.file', { session: cur.session.id, id }).then((r) =>
                                      download(call, cur.host.name, r.token),
                                    )
                                  }
                                  quote={quote}
                                  hidden={!!overlay && overlay.k !== 'usage'}
                                  beside={beside}
                                  asking={cur.session.asking}
                                  advised={asked && foremanOf(asked)}
                                  answerAsk={(text) => {
                                    // the card's the call itself (refused: its text stays), the error shown aside
                                    const at = asked ?? cur.session.asking
                                    const a = at
                                      ? doAct(call, cur.host.name, at, { do: 'answer', text })
                                      : Promise.reject(new Error(t('factory.answerGone')))
                                    void run(a)
                                    return a
                                  }}
                                />
                              </Deliver.Provider>
                            )}
                          </ChatLive>
                        </ReviewAct.Provider>
                      </OpenEvent.Provider>
                    </LineItem.Provider>
                  </TicketScope>
                </QuestionShown.Provider>
                {pending && (
                  <PendingApprovals
                    key={cur.key}
                    chatKey={cur.key}
                    latest={pending}
                    approve={approve}
                    plan={{ act: planAct, handOff: handPlan, hosts: forkAt(cur).hosts }}
                    waiting={waiting.length ? { n: waiting.length, jump: () => nextWaiting() } : undefined}
                    stopped={cur.session.autoStop}
                  />
                )}
                {quest && (
                  <QuestionCard
                    key={`${cur.key}/${quest.id}`}
                    q={quest}
                    answer={(answers) =>
                      cur.host.connected
                      && run(call(cur.host.name, 'session.answer', { session: cur.session.id, id: quest.id, answers }))
                    }
                  />
                )}
              </ChatScope>
            </SaveRule.Provider>
          </HostDown.Provider>
          {cur.session.limit && (
            <UsageLimitStrip
              key={cur.key}
              row={cur}
              call={call}
              openEvent={openEvent}
            />
          )}
          {composerEl}
        </Boundary>
      ) : (
        noChat({ curHost, noProjects, noHosts, connecting, localSt }, { settings, addProject, addHost })
      )}
    </>
  )
}

// The main area with no chat and no workspace: the first run, else what to open.
const noChat = (
  {
    curHost,
    noProjects,
    noHosts,
    connecting,
    localSt,
  }: Pick<ChatBodyModel, 'curHost' | 'noProjects' | 'noHosts' | 'connecting' | 'localSt'>,
  { settings, addProject, addHost }: Pick<ChatBodyActions, 'settings' | 'addProject' | 'addHost'>,
) => {
  // an agent installed and signed in on this computer
  const signedIn = !!localSt && AGENTS.some((a) => localSt.tools[a] && localSt.agents[a]?.auth === 'ok')
  return noProjects && !noHosts && !connecting ? (
    // first run (onboarding.html): the host, an agent signed in, a project
    <div className="empty">
      <div className="card first-run">
        <div className="first-run-head">
          <span className="mono">duckdock</span>
          <div>
            <h2 className="title">{t('first.title')}</h2>
            <span className="xs muted">{t('first.lead')}</span>
          </div>
        </div>
        <div>
          <div className="step-row">
            <span>
              <span className="ok">✓</span> <b>{t('first.host', { host: curHost })}</b>
            </span>
          </div>
          {signedIn ? (
            <div className="step-row">
              <span>
                <span className="ok">✓</span> <b>{t('first.agentDone')}</b>
              </span>
            </div>
          ) : (
            <div className="step-row">
              <span>
                <span className="dot accent" /> <b>{t('first.agent')}</b>
              </span>
              <button
                className="btn solid sm"
                onClick={() => settings('agents', { host: 'local' })}
              >
                {t('first.signIn')}
              </button>
            </div>
          )}
          <div className="step-row">
            <span className={signedIn ? undefined : 'muted'}>
              <span className="dot hollow" /> {signedIn ? <b>{t('first.project')}</b> : t('first.project')}
            </span>
            <button
              className={signedIn ? 'btn solid sm' : 'btn sm'}
              autoFocus={signedIn}
              title={kbd('O')}
              onClick={() => addProject(curHost)}
            >
              {t('first.add')}
            </button>
          </div>
        </div>
        <div className="spread">
          {!isPhone() && <span className="xs muted">{t('empty.paletteHint', { mod: MOD })}</span>}
          {!isRemote && (
            <button
              className="btn ghost sm"
              onClick={addHost}
            >
              {t('cmd.addHost')}
            </button>
          )}
        </div>
      </div>
    </div>
  ) : (
    <div className="empty">
      {noHosts ? (
        <p>{t('empty.noHosts')}</p>
      ) : connecting ? (
        <p className="muted">{t('side.connectingTo', { host: curHost })}</p>
      ) : (
        <p className="muted">{t('chat.pick')}</p>
      )}
      <div className="actions">
        {noHosts ? (
          <button
            className="btn solid"
            autoFocus
            onClick={() => settings()}
          >
            {t('empty.openHosts')}
          </button>
        ) : (
          <button
            className="btn solid"
            onClick={() => addProject(curHost)}
          >
            {t('empty.addOn', { host: curHost })} <kbd>{kbd('O')}</kbd>
          </button>
        )}
        {!isRemote && (
          <button
            className="btn"
            onClick={addHost}
          >
            {t('cmd.addHost')}
          </button>
        )}
      </div>
      {!isPhone() && <p className="muted">{t('empty.paletteHint', { mod: MOD })}</p>}
    </div>
  )
}

// Each tab's body, by its pane key ("t<id>"), every workspace's: layout/main-area.tsx keeps them mounted in their groups.
export const tabBodies = (m: ChangesAndTermsModel, acts: ChangesAndTermsActions) =>
  m.tabs.map((x): [string, ReactNode] => [
    `t${x.id}`,
    <Boundary
      // a preview tab's next file, the PR tab's next PR, starts clean, its error too
      key={x.file ? `${x.id}:${x.file.path}` : x.pr ? `${x.id}:${x.pr.project}#${x.pr.number}` : x.id}
      close={() => acts.closeTab(x.id)}
      hidden={!m.on(x)}
    >
      {mainPane(x, m, acts, x.ws === m.wsKey ? m.wsRow : undefined, m.on(x))}
    </Boundary>,
  ])

// A tab's note under its body (an exited command), with its Retry.
export const tabNote = (x: TermTab | undefined) =>
  x?.code !== undefined && (
    <div className="banner warn flat">
      <span className="grow">{t('tab.exited', { code: x.code })}</span>
      {x.retry && (
        <button
          className="btn sm"
          onClick={x.retry}
        >
          {t('tab.retry')}
        </button>
      )}
    </div>
  )

function PendingApprovals({
  chatKey,
  latest,
  approve,
  plan,
  waiting,
  stopped,
}: {
  chatKey: Row['key']
  latest: Ev<'approval_request'>
  approve: ComponentProps<typeof ApprovalStrip>['approve']
  plan?: ComponentProps<typeof ApprovalStrip>['plan']
  waiting?: ComponentProps<typeof ApprovalStrip>['waiting']
  stopped?: ComponentProps<typeof ApprovalStrip>['stopped']
}) {
  const { events } = useTranscript(chatKey)
  const list = openApprovals(events, latest)
  const [pick, setPick] = useState<string | null>(null)
  const i = list.findIndex((a) => a.id === pick)
  const at = i < 0 ? list.length - 1 : i
  const ask = list[at] ?? latest
  return (
    <ApprovalStrip
      key={ask.id}
      ask={ask}
      approve={approve}
      plan={plan}
      waiting={waiting}
      more={
        list.length > 1
          ? {
              i: at,
              n: list.length,
              step: (d) => setPick(list[(at + d + list.length) % list.length]!.id),
            }
          : undefined
      }
      stopped={stopped}
    />
  )
}

// The open chat's transcript and row, read here (chat:k, row:k): a reply re-renders the chat, not App. pending: an
// approval waits, so no message shows as held.
function ChatLive({
  row,
  pending,
  children,
}: {
  row: Row
  pending: boolean
  children: (live: { events: SessionEvent[]; held: Ev<'message'> | undefined; session: Session }) => ReactNode
}) {
  const { events, lastHeld } = useTranscript(row.key)
  const session = useRow(row.key) ?? row.session
  return children({ events, held: pending ? undefined : lastHeld, session })
}
