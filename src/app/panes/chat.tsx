/** @jsxImportSource react */
// The main area under the bar: the banners, the chat or the new-chat composer, All changes, and the terminal tabs.
import { useState, type ComponentProps, type JSX, Suspense, lazy, type ReactNode } from 'react'

import { artName } from '../../client/artifacts.ts'
import { download } from '../../client/attach.ts'
import { kindLine, type KindLine } from '../../client/kind-line.ts'
import type { LineRange, LineThread } from '../../client/line-threads.ts'
import { usageLimitText } from '../../client/look.ts'
import { addHostRule } from '../../client/rules-edit.ts'
import { openTodos } from '../../client/steps.ts'
import { wsLabel, run, tilde } from '../../client/store.ts'
import type { Ev } from '../../client/transcript.ts'
import type { HostState } from '../../client/types.ts'
import { split } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  AGENTS,
  settled,
  type Project,
  type Session,
  type SessionEvent,
  type SessionId,
  type HostStatus,
} from '../../protocol.ts'
import type { ChatActs } from '../acts/chat.ts'
import type { LinkActs } from '../acts/links.ts'
import type { TermTab, TabActs } from '../acts/tabs.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { WsClient, Row } from '../app-types.ts'
import { loadDiff, type useChanges } from '../changes.tsx'
import { HostDown, SaveRule } from '../chat-cards.tsx'
import { ApprovalStrip, QuestionCard, TodoStrip } from '../chat-composer.tsx'
import { LineItem } from '../chat-rows-board.tsx'
import { ReviewAct } from '../chat-rows-review.tsx'
import { Deliver, OpenEvent, PendingBubble } from '../chat-rows.tsx'
import { Chat } from '../chat.tsx'
import type { Focus } from '../diff.tsx'
import { FileView, type TabFile } from '../file-view.tsx'
import type { PendingSend } from '../hooks/use-composer.ts'
import { useRow, useTranscript } from '../hooks/use-slice.ts'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { FileMenus } from '../items/files.tsx'
import { canAddWs } from '../items/palette.tsx'
import { kbd } from '../keys.ts'
import { KindPin, laneFeed, LanePin, type Lane } from '../lane.tsx'
import type { AddProject, OpenSettings, ShowChanges } from '../main.tsx'
import { LinkHost, OpenFile, TicketScope } from '../markdown.tsx'
import type { Overlay } from '../overlay.ts'
import type { PanelTab } from '../panel.tsx'
import { PrPage } from '../pr-page.tsx'
import type { PrActs } from '../pr-parts.tsx'
import type { QuoteActs } from '../sel-pop.tsx'
import { dismissLost, lostOf } from '../shared.ts'
import { copy, isRemote } from '../tauri.ts'
import { Term } from '../term.tsx'
import { Icon } from '../ui/icons.tsx'
import { MenuButton, type MenuItems } from '../ui/menu.tsx'
import { Boundary, Empty, Tab, Tabs } from '../ui/ui.tsx'
import { ViewPane } from '../view.tsx'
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
  const disabled = !row.host.connected || !settled(row.session.status) || limit.resuming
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
          className="sm"
          disabled={disabled}
          onClick={() => run(call(row.host.name, 'session.resumeLimit', params))}
        >
          {t('usageLimit.resume')}
        </button>
        <MenuButton
          label={t('menu.more')}
          className="sm ghost"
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

export type ChatBannersModel = {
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
  restoreWs: WorkspaceActs['restoreWs']
  restoreChat: ChatActs['restoreChat']
  showPanel: (x: PanelTab) => void
  chatLink: ChatActs['chatLink']
}
export type ChatBodyModel = {
  view: string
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
  pendingSend?: PendingSend | null
  beside?: boolean // the subchat panel's: its chat is on screen beside the open one
  asides?: ReactNode // the open chat's /btw cards (aside.tsx)
}
export type ChatBodyActions = {
  call: WsClient['call']
  retry: (() => void) | undefined
  showChanges: ShowChanges
  openFile: (f: TabFile) => void // a file or a published document in a main-area tab
  chatLink: ChatActs['chatLink']
  nextWaiting: ChatActs['nextWaiting']
  answer: ChatActs['answer']
  planAct: ChatActs['planAct']
  handPlan: ChatActs['handPlan']
  openEvent: TabActs['openEvent']
  forkAt: ChatActs['forkAt']
  settings: OpenSettings
  addProject: AddProject
  newWsIn: WorkspaceActs['newWsIn']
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
  activeTab: TermTab | undefined
  composerEl: ReactNode
  tick: number
  prActs: PrActs | undefined
  drafts: { diff: LineThread[]; file: LineThread[] } // the composer's line comments, as cards on their lines
  prThreads: LineThread[] // the held PR's review threads on their lines (hooks/use-pr-threads.ts)
  focus: Focus // a card to scroll to and open to edit (a chip's click)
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
}

export const chatBanners = (
  { client, view, wsRow, cur, composing, draftFor, hostDown, lane }: ChatBannersModel,
  { restoreWs, restoreChat, showPanel, chatLink }: ChatBannersActions,
) => (
  <>
    {!client.connected() && (
      <div
        className="banner warn flat"
        role="status"
      >
        <span className="grow">{t('bar.disconnected')}</span>
        {isRemote && (
          <button
            className="sm"
            onClick={() => void client.reconnect()}
          >
            {t('menu.reconnect')}
          </button>
        )}
      </div>
    )}
    {client.connected() && hostDown && (
      <div
        className="banner warn flat"
        role="status"
      >
        <span className="grow">{t('chat.hostDown', { host: wsRow!.host.name })}</span>
        <button
          className="sm"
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
          className="sm"
          disabled={!wsRow.host.connected}
          onClick={() => restoreWs(wsRow.host, wsRow.ws)}
        >
          {t('side.restore')}
        </button>
      </div>
    )}
    {cur?.session.archivedAt && !wsRow?.ws.archivedAt && (
      <div className="banner warn flat">
        <span className="grow">{t('side.chatArchivedNote')}</span>
        <button
          className="sm"
          disabled={!cur.host.connected}
          onClick={() => restoreChat(cur.host, cur.session)}
        >
          {t('side.restore')}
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
              className="sm"
              onClick={() => run(client.lostText(x.id).then((r) => r.text !== null && copy(r.text)))}
            >
              {t('lost.copy')}
            </button>
            <button
              className="sm"
              onClick={() => dismissLost(x.id)}
            >
              {t('lost.dismiss')}
            </button>
          </div>
        ))}
    {view === 'chat'
      && !composing
      && cur
      && pins(kindLine(cur.session, cur.host.sessions, lane), lane, chatLink, () => showPanel('ticket'))}
  </>
)
// A line chat's kind line in its pin's place; a human chat's checkers above its ticket's pin. ticket: the Ticket tab.
function pins(line: KindLine | null, lane: Lane | null, chatLink: ChatActs['chatLink'], ticket: () => void) {
  return (
    <>
      {line && (
        <KindPin
          line={line}
          open={(id) => chatLink(id).open?.()}
          mine={!!lane?.mine}
          ticket={ticket}
        />
      )}
      {lane && !line?.glyph && (
        <LanePin
          pin={lane.pin}
          mine={lane.mine}
          open={ticket}
        />
      )}
    </>
  )
}

export const chatBody = (
  {
    view,
    overlay,
    bare,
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
    pendingSend,
    beside,
    asides,
  }: ChatBodyModel,
  {
    call,
    retry,
    showChanges,
    openFile,
    chatLink,
    nextWaiting,
    answer,
    planAct,
    handPlan,
    openEvent,
    forkAt,
    settings,
    addProject,
    newWsIn,
    addHost,
    quote,
    setText,
  }: ChatBodyActions,
) => (
  <>
    {view === 'chat'
      && (composing ? (
        <div className="compose">
          {pendingSend ? (
            <div className="chat-wrap">
              <div className="chat">
                <div className="chat-col">
                  <PendingBubble p={pendingSend} />
                </div>
              </div>
            </div>
          ) : (
            <div className="empty-chat">
              <span
                className="logo"
                role="img"
                aria-label="duckdock"
              />
              <p>{t('chat.listening')}</p>
            </div>
          )}
          {composerEl}
        </div>
      ) : cur ? (
        <Boundary key={cur.key}>
          <HostDown.Provider value={hostDown}>
            <SaveRule.Provider value={(r) => addHostRule(call, cur.host.name, r)}>
              <OpenFile.Provider value={openFile}>
                <LinkHost.Provider value={cur.host.name}>
                  <TicketScope items={lane?.items}>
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
                                      call(cur.host.name, 'session.deliver', { session: cur.session.id, id, deliver }),
                                    ),
                                  edit: (id, text) =>
                                    run(
                                      call(cur.host.name, 'session.deliver', {
                                        session: cur.session.id,
                                        id,
                                        deliver: false,
                                      }).then(() =>
                                        setText((was) => (was.trim() ? `${was.trimEnd()}\n\n${text}` : text)),
                                      ),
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
                                  ws={wsLabel(wsRow!.ws)}
                                  dir={tilde(cur.host.name, cur.session.workspace.dir)}
                                  approve={answer}
                                  changes={(n) => showChanges(undefined, beside ? undefined : `t:${n}`)} // Changes lists the open chat's turns, not a subchat's
                                  link={chatLink}
                                  from={cur.session.handoffFrom}
                                  turnStat={cur.session.turnStat}
                                  pendingSend={pendingSend}
                                  asides={asides}
                                  fork={forkAt(cur)}
                                  retry={retry || undefined}
                                  image={(id) => call(cur.host.name, 'session.image', { session: cur.session.id, id })}
                                  file={(id) =>
                                    call(cur.host.name, 'session.file', { session: cur.session.id, id }).then((r) =>
                                      download(call, cur.host.name, r.token),
                                    )
                                  }
                                  strip={pending?.id}
                                  quote={quote}
                                  hidden={!!overlay && overlay.k !== 'usage'}
                                  beside={beside}
                                  asking={cur.session.asking}
                                  answerAsk={(text) => {
                                    // the card's the call itself (refused: its text stays), the error shown aside
                                    const a = cur.session.asking
                                      ? call(cur.host.name, 'factory.answer', {
                                          project: cur.session.asking.project,
                                          key: cur.session.asking.key,
                                          text,
                                        })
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
                </LinkHost.Provider>
                {pending && (
                  <ApprovalStrip
                    key={pending.id}
                    ask={pending}
                    approve={answer}
                    plan={{ act: planAct, handOff: handPlan, hosts: forkAt(cur).hosts }}
                    waiting={waiting.length ? { n: waiting.length, jump: nextWaiting } : undefined}
                    stopped={cur?.session.autoStop}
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
              </OpenFile.Provider>
            </SaveRule.Provider>
          </HostDown.Provider>
          <TodosLive row={cur} />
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
        <div className="empty">
          {bare ? (
            <>
              <p>
                <b>{bare.p.name}</b>{' '}
                <span className="dim">
                  {bare.h.name}:{bare.p.path}
                </span>
              </p>
              <p className="dim">{t('empty.noWs')}</p>
              <div className="actions">
                <button
                  className="primary"
                  disabled={!bare.h.connected || !canAddWs(bare.h, bare.p)}
                  onClick={() => newWsIn(bare.h.name, bare.p)}
                >
                  <Icon
                    name="plus"
                    size={12}
                  />{' '}
                  {t('empty.newWs')} <kbd>{kbd('N')}</kbd>
                </button>
              </div>
            </>
          ) : noHosts ? (
            <p>{t('empty.noHosts')}</p>
          ) : connecting ? (
            <p className="dim">{t('side.connectingTo', { host: curHost })}</p>
          ) : noProjects ? (
            <p>{t('empty.noProjects')}</p>
          ) : (
            <p className="dim">{t('chat.pick')}</p>
          )}
          {!bare && (
            <div className="actions">
              {noHosts ? (
                <button
                  className="primary"
                  autoFocus
                  onClick={() => settings()}
                >
                  {t('empty.openHosts')}
                </button>
              ) : (
                <button
                  className="primary"
                  autoFocus={noProjects}
                  onClick={() => addProject(curHost)}
                >
                  {t('empty.addOn', { host: curHost })} <kbd>{kbd('O')}</kbd>
                </button>
              )}
              {!isRemote && <button onClick={addHost}>{t('cmd.addHost')}</button>}
            </div>
          )}
          {noProjects && localSt && !AGENTS.some((a) => localSt.tools[a]) && (
            <p className="dim agents-none">
              {t('empty.noAgents')}{' '}
              <button
                className="link"
                onClick={() => settings('agents', { host: 'local' })}
              >
                {t('chat.agentSettings')}
              </button>
            </p>
          )}
          <p className="dim">{t('empty.paletteHint')}</p>
        </div>
      ))}
  </>
)

// The workspace's file tabs (file-tabs.html A): the row under the bar's one Files tab, in their open order (the preview
// tab last, openFile's), the shown one's header. A name two files share gets its folder.
function fileStrip(
  files: TermTab[],
  activeTab: TermTab | undefined,
  { setView, closeTab, pinTab }: Pick<ChangesAndTermsActions, 'setView' | 'closeTab' | 'pinTab'>,
) {
  const name = (f: TabFile) => artName(f) ?? f.path
  const dup = new Set(files.map((x) => name(x.file!)).filter((n, i, ns) => ns.indexOf(n) !== i))
  return (
    <Tabs>
      {files.map((x) => {
        const f = x.file!,
          n = name(f),
          dir = dup.has(n) ? (f.path.split('/').slice(-2, -1)[0] ?? '.') : undefined
        return (
          <Tab
            key={x.id}
            on={x === activeTab}
            onClick={() => setView(`t${x.id}`)}
            onDoubleClick={() => x.preview && pinTab(x.id)}
            close={() => closeTab(x.id)}
            className={`file${x.preview ? ' preview' : ''}`}
            title={f.path}
          >
            {n}
            {dir && <span className="dim"> {dir}</span>}
          </Tab>
        )
      })}
    </Tabs>
  )
}

export const changesAndTerms = (
  {
    client,
    tabs,
    phone,
    wsKey,
    wsRow,
    changes,
    activeTab,
    composerEl,
    tick,
    prActs,
    drafts,
    prThreads,
    focus,
  }: ChangesAndTermsModel,
  acts: ChangesAndTermsActions,
) => {
  const { comment, artComment, openEditor, patchTab, closeTab, fileMenu, dots } = acts
  const strip =
    activeTab?.file
    && fileStrip(
      tabs.filter((x) => x.file && x.ws === wsKey),
      activeTab,
      acts,
    )
  return (
    <>
      {activeTab?.changes && wsRow && (
        <>
          <Boundary key={wsKey}>
            <Suspense fallback={<Empty>{t('panel.loadingDiff')}</Empty>}>
              <ChangesView
                c={changes}
                menu={{ dots, items: (f) => fileMenu(f.path, f) }}
                comment={comment}
                threads={prThreads.length ? [...drafts.diff, ...prThreads] : drafts.diff}
                focus={focus}
              />
            </Suspense>
          </Boundary>
          {!phone && composerEl /* a phone's screen is the diff's */}
        </>
      )}
      <div
        className="terms"
        style={{ display: activeTab && !activeTab.changes ? 'flex' : 'none' }}
      >
        {tabs.map((x) => {
          const here = x.ws === wsKey ? wsRow : undefined
          return (
            <Boundary
              // a preview tab's next file, the PR tab's next PR, starts clean, its error too
              key={x.file ? `${x.id}:${x.file.path}` : x.pr ? `${x.id}:${x.pr.number}` : x.id}
              close={() => closeTab(x.id)}
              hidden={x !== activeTab}
            >
              {
                x.file ? (
                  // its workspace's tabs stay mounted, a hidden one with its scroll and drafts (file-view.tsx active);
                  // another workspace's unmount
                  here && (
                    <FileView
                      client={client}
                      host={here.host.name}
                      ws={here.ws}
                      path={x.file.path}
                      tick={tick}
                      editor={(file, real) =>
                        openEditor(here.host.name, ...(real ? split(real) : ([here.ws.dir, file] as const)))
                      }
                      close={() => closeTab(x.id)}
                      note={x.file.art?.note}
                      url={x.file.art?.url}
                      comment={x.file.art && artComment(x.file.art)}
                      artifact={!!x.file.art}
                      active={x === activeTab}
                      strip={x === activeTab && strip}
                      // an artifact's goes to its own chat or nowhere
                      lineComment={x.file.art ? undefined : (path, r, text) => comment(path, r, text, true)}
                      drafts={x.file.art ? undefined : drafts.file}
                      focus={focus}
                      pin={() => x.preview && acts.pinTab(x.id)}
                    />
                  )
                ) : x.pr ? (
                  // its workspace's tabs stay mounted, as a file's: a hidden one keeps its scroll and reads nothing
                  here
                  && prActs && (
                    <PrPage
                      active={x === activeTab}
                      client={client}
                      host={here.host.name}
                      ws={here.ws}
                      others={here.host.workspaces}
                      tick={tick}
                      project={x.pr.project}
                      number={x.pr.number}
                      acts={prActs}
                    />
                  )
                ) : x.view ? (
                  <ViewPane
                    client={client}
                    v={x.view}
                    active={x === activeTab}
                  />
                ) : x.argv ? (
                  <Term
                    client={client}
                    host={x.host}
                    argv={x.argv}
                    relay={x.relay}
                    active={x === activeTab}
                    onExit={(code) => (patchTab(x.id, { note: x.note ?? ['tab.exited', { code }] }), x.onExit?.(code))}
                  />
                ) : null /* All changes: above */
              }
            </Boundary>
          )
        })}
        {activeTab?.note && (
          <div className="banner warn flat">
            <span className="grow">{t(...activeTab.note)}</span>
            {activeTab.retry && (
              <button
                className="sm"
                onClick={activeTab.retry}
              >
                {t('tab.retry')}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  )
}

const ChangesView = lazy(loadDiff)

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
// The chat's todo list, from its row now (row:k).
function TodosLive({ row }: { row: Row }) {
  const s = useRow(row.key) ?? row.session
  return (
    openTodos(s) && (
      <TodoStrip
        key={row.key}
        items={s.todos!}
      />
    )
  )
}
