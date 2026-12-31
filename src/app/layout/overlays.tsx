/** @jsxImportSource react */
// App's overlays: the full-screen boards (Work, Factory, a view, the usage report) and the dialogs, menus and asks
// over them.
import type { JSX, Dispatch, ReactNode, SetStateAction } from 'react'

import type { Automations } from '../../client/automations/reads.ts'
import type { Helpers } from '../../client/bots/helpers.ts'
import type { Feedback } from '../../client/feedback.ts'
import { movingName } from '../../client/hosts/move-project.ts'
import { run, notify } from '../../client/notices.ts'
import { localUrl } from '../../client/ports/loopback.ts'
import { key } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { split } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Workspace, ProjectId, PullRequest } from '../../protocol.ts'
import type { AwayActs } from '../acts/away.ts'
import type { LinkActs } from '../acts/links.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import { Accounts } from '../agents/accounts.tsx'
import type { WsClient } from '../app-types.ts'
import { AutomationsPage } from '../automations/automations.tsx'
import { BoardAll } from '../board/all.tsx'
import { Board } from '../board/board.tsx'
import { BotPage } from '../bots/page.tsx'
import { links } from '../chat/markdown.tsx'
import { AddProject } from '../dialogs/add-project.tsx'
import { ImportModal } from '../dialogs/import.tsx'
import { Keymap } from '../dialogs/keymap.tsx'
import { Notices, InstallLog } from '../dialogs/logs.tsx'
import { MoveModal } from '../dialogs/move.tsx'
import { OpenAsk, linkVia } from '../dialogs/open-ask.tsx'
import { AllMatches, Decisions, Palette } from '../dialogs/palette.tsx'
import { SignInDialog } from '../dialogs/sign-in.tsx'
import { SnoozeDialog } from '../dialogs/snooze.tsx'
import { Factory } from '../factory/factory.tsx'
import type { Confirm } from '../files/changes.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import { AddHost } from '../hosts/add-host.tsx'
import type { FileMenus } from '../items/files.tsx'
import { paletteItems, type Cmd } from '../items/palette.tsx'
import type {
  AddProject as AddProjectAct,
  MenuOn,
  OpenFactory,
  OpenForeman,
  OpenSettings,
  Dialog as Dialogs,
  Screen,
  SetDialog,
  SetScreen,
} from '../overlay.ts'
import type { ChatPaneDeps } from '../panes/sub.tsx'
import { Report } from '../report.tsx'
import { Labs } from '../settings/labs.tsx'
import { Settings } from '../settings/settings.tsx'
import { lab } from '../shared-prefs.ts'
import { shelfOp } from '../shared.ts'
import { WsPeek } from '../sidebar/row.tsx'
import { copy, tauri } from '../tauri.ts'
import { Menu, type Anchor, type MenuItems } from '../ui/menu.tsx'
import { Boundary, ConfirmDialog, Dialog } from '../ui/ui.tsx'
import { Work } from '../work/work.tsx'
import { WorkspaceTicketDialog } from '../work/workspace-ticket.tsx'
export type BoardsModel = {
  client: WsClient
  bots: Helpers
  chatPanes: ChatPaneDeps
  dialog: Dialogs | null
  autos: Automations
  screen: Screen | null
  nav?: ReactNode
}
export type BoardsActions = {
  setScreen: SetScreen
  setDialog: SetDialog
  openForeman: OpenForeman
  setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems } | null>>
  pickChat: WorkspaceActs['pickChat']
  archiveWs: WorkspaceActs['archiveWs']
  newWsIn: WorkspaceActs['newWsIn']
  facSetUp: (host: string, id?: string) => void
  projectSettings: (host: string, id: ProjectId, sec?: string) => void
  settings: OpenSettings
  confirm: Confirm
  openFactory: OpenFactory
  menuOn: MenuOn
  dots: (items: () => MenuItems) => JSX.Element
  login: ToolActs['login']
}
export type DialogsModel = {
  client: WsClient
  screen: Screen | null
  dialog: Dialogs | null
  ctx: { at: Anchor; items: MenuItems } | null
  card: { k: string; at: DOMRect } | null
  wsRow: WsRow | undefined
  curStack: PullRequest[] | null
  asks: { url: string; host?: string; pty?: number }[]
  hostNames: string[]
  curHost: string
  cmds: Cmd[]
  peekAt: { h: HostState; w: Workspace } | null | undefined
}
export type DialogsActions = {
  setScreen: SetScreen
  setDialog: SetDialog
  setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems } | null>>
  call: WsClient['call']
  pickWs: WorkspaceActs['pickWs']
  pickChat: WorkspaceActs['pickChat']
  prsOf: (host: string, projectId: ProjectId) => PullRequest[]
  prFor: (host: string, w: Workspace) => PullRequest | undefined
  switchPr: WorkspaceActs['switchPr']
  createWs: WorkspaceActs['createWs']
  openEditor: LinkActs['openEditor']
  editorItems: FileMenus['editorItems']
  setAsks: Dispatch<SetStateAction<{ url: string; host?: string; pty?: number }[]>>
  settings: OpenSettings
  projectSettings: (host: string, id: ProjectId) => void
  login: ToolActs['login']
  logout: ToolActs['logout']
  install: ToolActs['install']
  kitTerm: ToolActs['kitTerm']
  addProject: AddProjectAct
  addProjectAt: WorkspaceActs['addProjectAt']
  openProject: WorkspaceActs['openProject']
  newWsIn: WorkspaceActs['newWsIn']
  addHost: () => void
  feedback: (kind: Feedback) => void
  unpeek: () => void
  putChats: AwayActs['put']
}

export const boards = (
  { client, autos, bots, chatPanes, dialog, screen, nav }: BoardsModel,
  {
    setScreen,
    setDialog,
    openForeman,
    setCtx,
    pickChat,
    archiveWs,
    newWsIn,
    facSetUp,
    projectSettings,
    settings,
    confirm,
    openFactory,
    menuOn,
    dots,
    login,
  }: BoardsActions,
) => (
  <>
    {screen?.k === 'work' && (
      <Boundary
        key="work"
        className="work"
        close={() => setScreen(null)}
      >
        <Work
          client={client}
          item={screen.item}
          setItem={(item) => setScreen({ k: 'work', item })}
          close={() => setScreen(null)}
          nav={nav}
          openChat={pickChat}
          start={(host, project, ticket) => (setScreen(null), newWsIn(host, project, ticket))}
          factory={(pre) => openFactory(undefined, pre)}
          archive={archiveWs}
          confirm={confirm}
          menu={{ on: menuOn, dots, at: (at, items) => setCtx({ at, items }) }}
        />
      </Boundary>
    )}
    {(screen?.k === 'factory' || screen?.k === 'foreman') && lab('factory') && (
      <Boundary
        key={screen.k}
        className="work"
        close={() => setScreen(null)}
      >
        <Factory
          key={screen.k === 'foreman' ? screen.at : undefined}
          client={client}
          {...(screen.k === 'foreman'
            ? { boss: true, item: screen.at }
            : { pre: screen.pre, item: screen.item, fv: screen.fv })}
          go={(fv) => openFactory(fv)}
          toForeman={openForeman}
          close={() => setScreen(null)}
          nav={nav}
          openChat={pickChat}
          openTicket={(item) => setScreen({ k: 'work', item })}
          setUp={facSetUp}
          openProject={projectSettings}
        />
      </Boundary>
    )}
    {screen?.k === 'board' && lab('board') && (
      <Boundary
        key="board"
        className="work"
        close={() => setScreen(null)}
      >
        {screen.all ? (
          <BoardAll
            client={client}
            host={screen.host}
            project={screen.project}
            close={() => setScreen(null)}
            nav={nav}
            go={(o) => setScreen({ k: 'board', ...o })}
            openTicket={(item) => setScreen({ k: 'work', item })}
          />
        ) : (
          <Board
            key={`${screen.host}/${screen.project}/${screen.at ?? ''}`}
            go={(o) => setScreen({ k: 'board', ...o })}
            client={client}
            host={screen.host}
            project={screen.project}
            at={screen.at}
            view={screen.view}
            close={() => setScreen(null)}
            nav={nav}
            openTicket={(item) => setScreen({ k: 'work', item })}
            openChat={(h, s) => (setScreen(null), pickChat(h, s))}
            openFactory={
              lab('factory')
                ? (key) => openFactory(undefined, undefined, `${screen.host}/${screen.project}/${key}`)
                : undefined
            }
          />
        )}
      </Boundary>
    )}
    {screen?.k === 'report' && (
      <Boundary
        key="report"
        className="work"
        close={() => setScreen(null)}
      >
        <Report
          client={client}
          close={() => setScreen(null)}
          nav={nav}
        />
      </Boundary>
    )}
    {screen?.k === 'automations' && (
      <Boundary
        key="automations"
        className="work"
        close={() => setScreen(null)}
      >
        <AutomationsPage
          client={client}
          autos={autos}
          id={screen.id}
          setId={(id) => setScreen({ k: 'automations', ...(id && { id }) })}
          close={() => setScreen(null)}
          nav={nav}
          openChat={(h, s) => (setScreen(null), pickChat(h, s))}
          openLabs={() => setDialog({ k: 'labs' })}
          confirm={confirm}
          login={login}
        />
      </Boundary>
    )}
    {screen?.k === 'bot' && lab('bots') && (
      <Boundary
        key={`bot/${screen.host}/${screen.id}`}
        className="work"
        close={() => setScreen(null)}
      >
        <BotPage
          client={client}
          rows={bots.rows}
          host={screen.host}
          id={screen.id}
          d={chatPanes}
          nav={nav}
          dialog={dialog}
          openChat={(h, s) => (setScreen(null), pickChat(h, s))}
          toMcp={() => settings('mcp', { host: screen.host })}
          confirm={confirm}
          left={() => setScreen(null)}
        />
      </Boundary>
    )}
    {screen?.k === 'accounts' && (
      <Boundary
        key="accounts"
        className="work"
        close={() => setScreen(null)}
      >
        <Accounts
          client={client}
          close={() => setScreen(null)}
          nav={nav}
          toHost={(agent, host) => settings('agents', { host, agent, row: true })}
        />
      </Boundary>
    )}
  </>
)

export const dialogs = (
  { client, screen, dialog, ctx, card, wsRow, curStack, asks, hostNames, curHost, cmds, peekAt }: DialogsModel,
  {
    setScreen,
    setDialog,
    setCtx,
    call,
    pickWs,
    pickChat,
    prsOf,
    prFor,
    switchPr,
    createWs,
    openEditor,
    editorItems,
    setAsks,
    settings,
    projectSettings,
    login,
    logout,
    install,
    kitTerm,
    addProject,
    addProjectAt,
    openProject,
    newWsIn,
    addHost,
    feedback,
    unpeek,
    putChats,
  }: DialogsActions,
) => (
  <>
    {ctx && (
      <Menu
        anchor={ctx.at}
        items={ctx.items}
        close={() => setCtx(null)}
      />
    )}
    {card && peekAt && (
      <WsPeek
        h={peekAt.h}
        w={peekAt.w}
        pr={prFor(peekAt.h.name, peekAt.w)}
        at={card.at}
        close={unpeek}
      />
    )}
    {dialog?.k === 'palette' && (
      <Dialog
        className="palette"
        onClose={() => setDialog(null)}
      >
        <Palette
          call={call}
          q={dialog.q}
          setQ={(q) => setDialog({ k: 'palette', q })}
          close={() => setDialog(null)}
          pickChat={pickChat}
          all={() => setDialog({ k: 'search', q: dialog.q })}
          names={(msgs) =>
            paletteItems(
              dialog.q,
              { curHost, wsRow, curStack, cmds, msgs },
              {
                addProject,
                pickWs,
                pickChat,
                switchPr,
                createWs,
                newWsIn,
                projectSettings,
                settings,
                login,
                hostBrowser: (host) => run(client.openUrl(undefined, { host })),
                prsOf,
              },
            )
          }
        />
      </Dialog>
    )}
    {dialog?.k === 'search' && (
      <Dialog
        className="palette"
        onClose={() => setDialog({ k: 'palette', q: dialog.q })}
      >
        <AllMatches
          call={call}
          q={dialog.q}
          setQ={(q) => setDialog({ k: 'search', q })}
          close={() => setDialog(null)}
          pickChat={pickChat}
        />
      </Dialog>
    )}
    {dialog?.k === 'decisions' && (
      <Dialog
        className="palette"
        onClose={() => setDialog(null)}
      >
        <Decisions
          call={call}
          q={dialog.q}
          setQ={(q) => setDialog({ k: 'decisions', q })}
        />
      </Dialog>
    )}
    {dialog?.k === 'keys' && (
      <Keymap
        cmds={cmds}
        close={() => setDialog(null)}
      />
    )}
    {dialog?.k === 'notices' && <Notices close={() => setDialog(null)} />}
    {dialog?.k === 'labs' && <Labs close={() => setDialog(null)} />}
    {dialog?.k === 'installLog' && (
      <InstallLog
        id={dialog.key}
        close={() => setDialog(null)}
      />
    )}
    {screen?.k === 'settings' && (
      <Boundary
        key="settings"
        className="settings-screen"
        close={() => setScreen(null)}
      >
        <Settings
          client={client}
          tickets={client.tickets}
          init={screen}
          close={() => setScreen(null)}
          login={login}
          logout={logout}
          install={install}
          kitTerm={kitTerm}
          kitAgent={{
            open: (host, s) => (setScreen(null), pickChat(host, s)),
            addProject: (host) => addProject(host),
          }}
          toAccounts={() => setScreen({ k: 'accounts' })}
          addHost={addHost}
          feedback={feedback}
          reconnect={(h) => run(client.reconnectHost(h))}
          openFile={(host, path) => openEditor(host, ...split(path))}
          fileItems={(host, path) => editorItems(host, ...split(path))}
        />
      </Boundary>
    )}
    {dialog?.k === 'confirm' && (
      <ConfirmDialog
        text={dialog.text}
        label={dialog.label}
        danger={dialog.danger}
        act={() => run(dialog.act())}
        alt={dialog.alt && { label: dialog.alt.label, act: () => run(dialog.alt!.act()) }}
        close={() => setDialog(null)}
      />
    )}
    {dialog?.k === 'snooze' && (
      <SnoozeDialog
        put={dialog.put}
        save={(until) => void putChats(dialog.put, until)}
        close={() => setDialog(null)}
      />
    )}
    {dialog?.k === 'project' && (
      <AddProject
        call={call}
        host={dialog.host}
        q={dialog.q}
        mode={dialog.mode}
        set={(host, q, mode) => setDialog({ k: 'project', host, q, mode })}
        add={addProjectAt}
        open={openProject}
        openWs={(host, id) => (setScreen(null), pickWs(host, id))}
        close={() => setDialog(null)}
      />
    )}
    {dialog?.k === 'workspaceTicket' && (
      <WorkspaceTicketDialog
        key={key(dialog.host, dialog.ws.id)}
        {...dialog}
        client={client}
        close={() => setDialog(null)}
      />
    )}
    {dialog?.k === 'move' && (
      <MoveModal
        client={client}
        host={dialog.host}
        what={dialog.what}
        to={dialog.to}
        close={() => setDialog(null)}
        moved={(to, a, b) => shelfOp({ t: 'rekey', from: key(dialog.host, a.id), to: key(to, b.id) })}
        done={(to, last, warn) => {
          setDialog(null)
          notify([t('move.done', { name: movingName(dialog.what), host: to }), ...warn].join(' · '), 'ok')
          if (last) 'workspace' in last ? pickChat(to, last) : pickWs(to, last.id)
        }}
      />
    )}
    {dialog?.k === 'import' && (
      <ImportModal
        call={call}
        hosts={hostNames}
        host={curHost}
        close={() => setDialog(null)}
        done={(h, s) => pickChat(h, s)}
      />
    )}
    {dialog?.k === 'host' && (
      <AddHost
        client={client}
        close={() => setDialog(null)}
        open={(host, tab) => settings(tab, { host })}
      />
    )}
    {dialog?.k === 'signIn' && (
      <SignInDialog
        key={`${dialog.host}/${dialog.agent}`}
        client={client}
        host={dialog.host}
        agent={dialog.agent}
        device={dialog.device}
        open={(url) => links.host(url, dialog.host)}
        close={() => setDialog(null)}
      />
    )}
    {asks[0]
      && (() => {
        const a = asks[0]
        return (
          <OpenAsk
            key={`${a.pty}:${a.url}`}
            {...a}
            close={() => setAsks((x) => x.slice(1))}
            go={(how) =>
              how === 'copy'
                ? copy(a.url)
                : how === 'host'
                  ? run(client.openUrl(a.url, { host: a.host, pty: a.pty }))
                  : sysOpen(client, a.url, a.host)
            }
          />
        )
      })()}
  </>
)

// Tauri ignores target=_blank: serve opens links in the system browser. host: the link's; a remote one's loopback link
// opens through a forward of its port (client/ports/loopback.ts).
export function sysOpen(client: WsClient, url: string, host?: string) {
  const open = (u: string) => (tauri ? void run(client.openUrl(u)) : void window.open(u, '_blank', 'noopener'))
  const forwarded = localUrl(url, linkVia(host), (h, p, v6) => client.forwardPort(h, p, v6))
  if (!forwarded) return open(url)
  // serve opens it once the forward is up: a window.open after that wait is no longer the click's, and may be blocked
  void run(forwarded.then((u) => client.openUrl(u)))
}
