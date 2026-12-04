/** @jsxImportSource react */
// App's overlays: the full-screen boards (Work, Factory, a view, the usage report) and the dialogs, menus and asks
// over them.
import type { JSX, Dispatch, ReactNode, SetStateAction } from 'react'

import { localUrl } from '../../client/loopback.ts'
import { key, wsLabel, run } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { split } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { Workspace, Project, ProjectId, PullRequest } from '../../protocol.ts'
import type { LinkActs } from '../acts/links.ts'
import type { ToolActs } from '../acts/tools.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import { AddHost } from '../add-host.tsx'
import { AddProject } from '../add-project.tsx'
import type { WsClient } from '../app-types.ts'
import { BoardAll } from '../board-all.tsx'
import { Board } from '../board.tsx'
import { Factory, type FactoryCounts } from '../factory.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import { ImportModal } from '../import-modal.tsx'
import type { FileMenus } from '../items/files.tsx'
import { paletteItems, type Cmd } from '../items/palette.tsx'
import { Keymap } from '../keymap.tsx'
import { Labs } from '../labs.tsx'
import { Notices, InstallLog, ViewLog } from '../log-dialogs.tsx'
import type { AddProject as AddProjectAct, MenuOn, OpenFactory, OpenSettings } from '../main.tsx'
import { links } from '../markdown.tsx'
import { lab } from '../models.tsx'
import { MoveModal } from '../move-modal.tsx'
import { NewChat } from '../new-chat.tsx'
import { NewWorkspace } from '../new-workspace.tsx'
import { ok } from '../notices.ts'
import { OpenAsk, linkVia } from '../open-ask.tsx'
import type { Overlay, SignInAsk } from '../overlay.ts'
import { AllMatches, Decisions, Palette } from '../palette.tsx'
import { Settings } from '../settings.tsx'
import { shelfOp } from '../shared.ts'
import { WsPeek } from '../side.tsx'
import { SignInDialog } from '../sign-in.tsx'
import { copy, tauri } from '../tauri.ts'
import { Menu, type Anchor, type MenuItems } from '../ui/menu.tsx'
import { Boundary, ConfirmDialog, Dialog } from '../ui/ui.tsx'
import { UsagePage } from '../usage-page.tsx'
import { Work } from '../work.tsx'
export type BoardsModel = {
  client: WsClient
  overlay: Overlay | null
  nav?: ReactNode
}
export type BoardsActions = {
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setFacN: Dispatch<SetStateAction<FactoryCounts>>
  setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems } | null>>
  pickChat: WorkspaceActs['pickChat']
  archiveWs: WorkspaceActs['archiveWs']
  facSetUp: (host: string, id?: string) => void
  facProject: (host: string, id: ProjectId) => void // the project's settings page
  openFactory: OpenFactory
  menuOn: MenuOn
  dots: (items: () => MenuItems) => JSX.Element
}
export type DialogsModel = {
  client: WsClient
  overlay: Overlay | null
  ctx: { at: Anchor; items: MenuItems } | null
  card: { k: string; at: DOMRect } | null
  wsRow: WsRow | undefined
  curStack: PullRequest[] | null
  asks: { url: string; host?: string; pty?: number }[]
  signin: SignInAsk | null
  hostNames: string[]
  curHost: string
  cmds: Cmd[]
  peekAt: { h: HostState; w: Workspace } | null | undefined
}
export type DialogsActions = {
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setCtx: Dispatch<SetStateAction<{ at: Anchor; items: MenuItems } | null>>
  call: WsClient['call']
  pickWs: WorkspaceActs['pickWs']
  pickChat: WorkspaceActs['pickChat']
  prsOf: (host: string, projectId: ProjectId) => PullRequest[]
  prFor: (host: string, w: Workspace) => PullRequest | undefined
  switchPr: WorkspaceActs['switchPr']
  createWs: WorkspaceActs['createWs']
  fillTicket: WorkspaceActs['fillTicket']
  openEditor: LinkActs['openEditor']
  editorItems: FileMenus['editorItems']
  setAsks: Dispatch<SetStateAction<{ url: string; host?: string; pty?: number }[]>>
  setSignin: (s: SignInAsk | null) => void
  settings: OpenSettings
  projectSettings: (host: string, p: Project) => void
  login: ToolActs['login']
  logout: ToolActs['logout']
  install: ToolActs['install']
  kitTerm: ToolActs['kitTerm']
  addProject: AddProjectAct
  addProjectAt: WorkspaceActs['addProjectAt']
  openProject: WorkspaceActs['openProject']
  newWsIn: WorkspaceActs['newWsIn']
  addHost: () => void
  unpeek: () => void
}

export const boards = (
  { client, overlay, nav }: BoardsModel,
  { setOverlay, setFacN, setCtx, pickChat, archiveWs, facSetUp, facProject, openFactory, menuOn, dots }: BoardsActions,
) => (
  <>
    {overlay?.k === 'work' && (
      <Boundary
        key="work"
        className="work"
        close={() => setOverlay(null)}
      >
        <Work
          client={client}
          item={overlay.item}
          setItem={(item) => setOverlay({ k: 'work', item })}
          close={() => setOverlay(null)}
          nav={nav}
          openChat={pickChat}
          start={(host, project, ticket) => setOverlay({ k: 'workspace', host, project, ticket })}
          factory={(pre) => openFactory(undefined, pre)}
          archive={archiveWs}
          menu={{ on: menuOn, dots, at: (at, items) => setCtx({ at, items }) }}
        />
      </Boundary>
    )}
    {overlay?.k === 'factory' && lab('factory') && (
      <Boundary
        key="factory"
        className="work"
        close={() => setOverlay(null)}
      >
        <Factory
          client={client}
          pre={overlay.pre}
          item={overlay.item}
          fv={overlay.fv}
          go={(fv) => openFactory(fv)}
          close={() => setOverlay(null)}
          nav={nav}
          openChat={pickChat}
          openTicket={(item) => setOverlay({ k: 'work', item })}
          setUp={facSetUp}
          openProject={facProject}
          onCounts={setFacN}
        />
      </Boundary>
    )}
    {overlay?.k === 'board' && lab('board') && (
      <Boundary
        key="board"
        className="work"
        close={() => setOverlay(null)}
      >
        {overlay.all ? (
          <BoardAll
            client={client}
            host={overlay.host}
            project={overlay.project}
            close={() => setOverlay(null)}
            nav={nav}
            go={(o) => setOverlay({ k: 'board', ...o })}
            openTicket={(item) => setOverlay({ k: 'work', item })}
          />
        ) : (
          <Board
            key={`${overlay.host}/${overlay.project}/${overlay.at ?? ''}`}
            go={(o) => setOverlay({ k: 'board', ...o })}
            client={client}
            host={overlay.host}
            project={overlay.project}
            at={overlay.at}
            close={() => setOverlay(null)}
            nav={nav}
            openTicket={(item) => setOverlay({ k: 'work', item })}
            openChat={(h, s) => (setOverlay(null), pickChat(h, s))}
            openFactory={
              lab('factory')
                ? (key) => openFactory(undefined, undefined, `${overlay.host}/${overlay.project}/${key}`)
                : undefined
            }
          />
        )}
      </Boundary>
    )}
    {(overlay?.k === 'report' || overlay?.k === 'accounts') && (
      <Boundary
        key="usage-page"
        className="work"
        close={() => setOverlay(null)}
      >
        <UsagePage
          client={client}
          tab={overlay.k}
          setTab={(k) => setOverlay({ k })}
          close={() => setOverlay(null)}
          nav={nav}
          toHost={(agent, host) => setOverlay({ k: 'settings', tab: 'agents', host, agent, row: true })}
        />
      </Boundary>
    )}
  </>
)

export const dialogs = (
  { client, overlay, ctx, card, wsRow, curStack, asks, signin, hostNames, curHost, cmds, peekAt }: DialogsModel,
  {
    setOverlay,
    setCtx,
    call,
    pickWs,
    pickChat,
    prsOf,
    prFor,
    switchPr,
    createWs,
    fillTicket,
    openEditor,
    editorItems,
    setAsks,
    setSignin,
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
    unpeek,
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
    {overlay?.k === 'palette' && (
      <Dialog
        className="palette"
        onClose={() => setOverlay(null)}
      >
        <Palette
          call={call}
          q={overlay.q}
          setQ={(q) => setOverlay({ k: 'palette', q })}
          close={() => setOverlay(null)}
          pickChat={pickChat}
          all={() => setOverlay({ k: 'search', q: overlay.q })}
          names={(msgs) =>
            paletteItems(
              overlay.q,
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
    {overlay?.k === 'search' && (
      <Dialog
        className="palette"
        onClose={() => setOverlay({ k: 'palette', q: overlay.q })}
      >
        <AllMatches
          call={call}
          q={overlay.q}
          setQ={(q) => setOverlay({ k: 'search', q })}
          close={() => setOverlay(null)}
          pickChat={pickChat}
        />
      </Dialog>
    )}
    {overlay?.k === 'decisions' && (
      <Dialog
        className="palette"
        onClose={() => setOverlay(null)}
      >
        <Decisions
          call={call}
          q={overlay.q}
          setQ={(q) => setOverlay({ k: 'decisions', q })}
        />
      </Dialog>
    )}
    {overlay?.k === 'keys' && (
      <Keymap
        cmds={cmds}
        close={() => setOverlay(null)}
      />
    )}
    {overlay?.k === 'notices' && <Notices close={() => setOverlay(null)} />}
    {overlay?.k === 'labs' && <Labs close={() => setOverlay(null)} />}
    {overlay?.k === 'installLog' && (
      <InstallLog
        id={overlay.key}
        close={() => setOverlay(null)}
      />
    )}
    {overlay?.k === 'viewLog' && (
      <ViewLog
        title={overlay.title}
        log={overlay.log}
        close={() => setOverlay(null)}
      />
    )}
    {overlay?.k === 'settings' && (
      <Boundary
        key="settings"
        className="settings-screen"
        close={() => setOverlay(null)}
      >
        <Settings
          client={client}
          tickets={client.tickets}
          init={overlay}
          close={() => setOverlay(null)}
          login={login}
          logout={logout}
          install={install}
          kitTerm={kitTerm}
          kitAgent={{
            open: (host, s) => (setOverlay(null), pickChat(host, s)),
            addProject: (host) => addProject(host),
          }}
          toAccounts={() => setOverlay({ k: 'accounts' })}
          addHost={addHost}
          reconnect={(h) => run(client.reconnectHost(h))}
          openFile={(host, path) => openEditor(host, ...split(path))}
          fileItems={(host, path) => editorItems(host, ...split(path))}
        />
      </Boundary>
    )}
    {overlay?.k === 'confirm' && (
      <ConfirmDialog
        text={overlay.text}
        label={overlay.label}
        danger={overlay.danger}
        act={() => run(overlay.act())}
        alt={overlay.alt && { label: overlay.alt.label, act: () => run(overlay.alt!.act()) }}
        close={() => setOverlay(null)}
      />
    )}
    {overlay?.k === 'project' && (
      <AddProject
        call={call}
        host={overlay.host}
        q={overlay.q}
        mode={overlay.mode}
        set={(host, q, mode) => setOverlay({ k: 'project', host, q, mode })}
        add={addProjectAt}
        open={openProject}
        openWs={(host, id) => (setOverlay(null), pickWs(host, id))}
        close={() => setOverlay(null)}
      />
    )}
    {overlay?.k === 'workspace' && (
      <NewWorkspace
        client={client}
        host={overlay.host}
        p={overlay.project}
        ticket={overlay.ticket}
        close={() => setOverlay(null)}
        create={(v) => createWs(overlay.host, overlay.project, v)}
        jump={(w) => pickWs(overlay.host, w.id)}
        filled={(w, x, b) => void fillTicket(overlay.host, overlay.project, w, x, b)}
      />
    )}
    {overlay?.k === 'chat' && (
      <NewChat
        client={client}
        host={overlay.host}
        p={overlay.project}
        close={() => setOverlay(null)}
        done={(s) => pickChat(overlay.host, s)}
        settings={settings}
      />
    )}
    {overlay?.k === 'move' && (
      <MoveModal
        client={client}
        host={overlay.host}
        w={overlay.ws}
        to={overlay.to}
        close={() => setOverlay(null)}
        done={(to, w, warn) => (
          shelfOp({ t: 'rekey', from: key(overlay.host, overlay.ws.id), to: key(to, w.id) }),
          setOverlay(null),
          ok([t('move.done', { name: wsLabel(overlay.ws), host: to }), ...warn].join(' · ')),
          pickWs(to, w.id)
        )}
      />
    )}
    {overlay?.k === 'import' && (
      <ImportModal
        call={call}
        hosts={hostNames}
        host={curHost}
        close={() => setOverlay(null)}
        done={(h, s) => pickChat(h, s)}
      />
    )}
    {overlay?.k === 'host' && (
      <AddHost
        client={client}
        close={() => setOverlay(null)}
        open={(host, tab) => setOverlay({ k: 'settings', tab, host })}
      />
    )}
    {signin && (
      <SignInDialog
        key={`${signin.host}/${signin.agent}`}
        client={client}
        host={signin.host}
        agent={signin.agent}
        device={signin.device}
        open={(url) => links.host(url, signin.host)}
        close={() => setSignin(null)}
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
// opens through a forward of its port (client/loopback.ts).
export function sysOpen(client: WsClient, url: string, host?: string) {
  const open = (u: string) => (tauri ? void run(client.openUrl(u)) : void window.open(u, '_blank', 'noopener'))
  const forwarded = localUrl(url, linkVia(host), (h, p, v6) => client.forwardPort(h, p, v6))
  if (!forwarded) return open(url)
  // serve opens it once the forward is up: a window.open after that wait is no longer the click's, and may be blocked
  void run(forwarded.then((u) => client.openUrl(u)))
}
