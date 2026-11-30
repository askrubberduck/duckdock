/** @jsxImportSource react */
// The right column: the panel over the dock (dock.tsx Side).
import type { ComponentProps, JSX, Dispatch, SetStateAction } from 'react'

import { loadPrs, wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project, WorkspaceStatus, PullRequest, ScriptState, WorkspacePort } from '../../protocol.ts'
import type { TicketList } from '../../tickets-shared.ts'
import type { LinkActs } from '../acts/links.ts'
import type { WorkspaceActs } from '../acts/workspace.ts'
import type { useChanges, Confirm } from '../changes.tsx'
import { Side, scriptTitle, type useDock } from '../dock.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { FileMenus } from '../items/files.tsx'
import type { Cmd } from '../items/palette.tsx'
import { kbd } from '../keys.ts'
import { LaneSide, type Lane } from '../lane.tsx'
import type { MenuOn, ShowChanges } from '../main.tsx'
import { run, type Client, type Row, type Overlay } from '../modals.tsx'
import { Panel, type PanelTab } from '../panel.tsx'
import { Icon } from '../ui/icons.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { Boundary, IconButton } from '../ui/ui.tsx'
export type SidePaneModel = {
  client: Client
  panel: PanelTab
  artifact: string | null
  rightOpen: boolean
  phone: boolean
  tick: number
  ports: WorkspacePort[] // the workspace's listening ports (main.tsx reads them while the column shows)
  wsKey: string | null
  wsRow: WsRow | undefined
  project: Project | undefined
  cur: Row | undefined
  tl: TicketList | undefined
  curTicket: string | undefined
  lane: Lane | null
  wst: WorkspaceStatus | null
  wstErr: unknown
  liveBranch: string | null
  prList: { prs: PullRequest[]; error?: string; fetchedAt: number } | undefined
  thePr: PullRequest | undefined
  thePrStack: PullRequest[] | null
  changes: ReturnType<typeof useChanges>
  dock: ReturnType<typeof useDock>
  defScript: ScriptState | undefined
  behind: boolean
}
export type SidePaneActions = {
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setPanel: Dispatch<SetStateAction<PanelTab>>
  setArtifact: (path: string | null) => void
  artComment: NonNullable<ComponentProps<typeof Panel>['comment']>
  closeSide: () => void
  setTick: Dispatch<SetStateAction<number>>
  call: Client['call']
  pickWs: WorkspaceActs['pickWs']
  switchPr: WorkspaceActs['switchPr']
  archiveWs: WorkspaceActs['archiveWs']
  confirm: Confirm
  showChanges: ShowChanges
  openEditor: LinkActs['openEditor']
  fileMenu: FileMenus['fileMenu']
  cmd: (id: string) => Cmd
  menuOn: MenuOn
  dots: (items: () => MenuItems) => JSX.Element
}

export const sidePane = (
  {
    client,
    panel,
    artifact,
    rightOpen,
    phone,
    tick,
    ports,
    wsKey,
    wsRow,
    project,
    cur,
    tl,
    curTicket,
    lane,
    wst,
    wstErr,
    liveBranch,
    prList,
    thePr,
    thePrStack,
    changes,
    dock,
    defScript,
    behind,
  }: SidePaneModel,
  {
    setOverlay,
    setPanel,
    setArtifact,
    artComment,
    closeSide,
    setTick,
    call,
    pickWs,
    switchPr,
    archiveWs,
    confirm,
    showChanges,
    openEditor,
    fileMenu,
    cmd,
    menuOn,
    dots,
  }: SidePaneActions,
) => (
  <>
    <Side
      client={client}
      d={dock}
      host={wsRow?.host.name}
      ws={wsRow?.ws}
      ports={ports}
      tick={tick}
      inert={behind}
      open={rightOpen}
      head={
        phone && rightOpen && wsRow ? (
          <div className="bar phone-side-bar">
            <IconButton
              icon="arrowLeft"
              className="phone-back"
              label={t('phone.backChat')}
              onClick={closeSide}
            />
            <span className="tt">
              {project && wsLabel(wsRow.ws) !== project.name
                ? `${project.name} / ${wsLabel(wsRow.ws)}`
                : wsLabel(wsRow.ws)}
            </span>
          </div>
        ) : undefined
      }
      acts={
        defScript && (
          <button
            className="x"
            title={`${t('bar.runTip', { name: scriptTitle(defScript), command: defScript.command })} (${kbd('r')})`}
            aria-label={cmd('run').label}
            onClick={cmd('run').run}
          >
            {defScript.running ? (
              <span className="ok">
                <Icon
                  name="stop"
                  size={12}
                />
              </span>
            ) : (
              <Icon
                name="play"
                size={12}
              />
            )}
          </button>
        )
      }
      panel={
        wsRow && (
          <Boundary key={wsKey}>
            <Panel
              client={client}
              host={wsRow.host.name}
              ws={wsRow.ws}
              tick={tick}
              tab={panel}
              setTab={setPanel}
              artifact={artifact}
              setArtifact={setArtifact}
              comment={artComment}
              git={!!project?.git}
              editor={(file) => openEditor(wsRow.host.name, wsRow.ws.dir, file)}
              confirm={confirm}
              st={wst}
              stErr={wstErr}
              branch={liveBranch}
              thePr={thePr}
              stack={thePrStack}
              changes={changes}
              open={showChanges}
              menu={{ on: menuOn, dots, file: fileMenu }}
              refresh={() => (
                setTick((n) => n + 1),
                project?.git && loadPrs(client, wsRow.host.name, project.id, true)
              )}
              pr={{
                list: prList,
                others: wsRow.host.workspaces.filter((w) => w.projectId === wsRow.ws.projectId),
                switchTo: (x) => run(switchPr(wsRow.host, wsRow.ws, x)),
                jump: (w) => pickWs(wsRow.host.name, w.id),
                archive: () => archiveWs(wsRow.host, wsRow.ws),
                fix:
                  cur && wsRow.host.connected
                    ? (text) => call(cur.host.name, 'session.send', { session: cur.session.id, text })
                    : undefined,
              }}
              ticket={
                curTicket && tl && !tl.unset
                  ? { key: curTicket, view: () => client.tickets.view(curTicket, project?.approvedOrigin ?? undefined) }
                  : undefined
              }
              work={curTicket ? { key: curTicket, open: () => setOverlay({ k: 'work', item: curTicket }) } : undefined}
              lane={
                lane && (
                  <LaneSide
                    lane={lane}
                    page={curTicket ? () => setOverlay({ k: 'work', item: curTicket }) : undefined}
                  />
                )
              }
            />
          </Boundary>
        )
      }
    />
  </>
)
